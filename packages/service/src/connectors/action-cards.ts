/**
 * Cards for held connector actions. A send or post a gezel commits waits in
 * the connection's outbox (actions.ts) and also gets a permission card, so it
 * shows in Activity and Home and earns a notification, instead of waiting
 * unseen in the project's Connections. The card's "Send it" commits as the
 * person's own click, through the same consent check. What the night shift
 * prepares on its own gets its cards when the shift ends: a question earns a
 * notification, and the morning is when the person looks.
 */

import { randomUUID } from 'node:crypto';
import type { ProjectDetail, Question } from '@bendyline/gezel';
import type { ChatEventBus } from '../chat/events.js';
import type { Store } from '../fs/store.js';
import type { ConnectorActionManager, PendingAction } from './actions.js';

const PREVIEW_CHARS = 600;

export interface ActionCardDeps {
  store: Pick<Store, 'writeQuestion' | 'listProjectQuestions' | 'updateProjectQuestions'>;
  chatEvents: Pick<ChatEventBus, 'publish' | 'publishProjectEvent'>;
  connectorActions: Pick<ConnectorActionManager, 'list'>;
}

function clip(text: string): string {
  const t = text.trim();
  return t.length > PREVIEW_CHARS ? `${t.slice(0, PREVIEW_CHARS)}…` : t;
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string')
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

/** Who it goes to and what it says, from an action's input, as the card shows them. */
export function describeHeldAction(pending: Pick<PendingAction, 'input'>): {
  recipients?: string[];
  preview?: string;
} {
  const input =
    pending.input && typeof pending.input === 'object'
      ? (pending.input as Record<string, unknown>)
      : {};
  const recipients = [...stringList(input.to), ...stringList(input.cc), ...stringList(input.bcc)];
  const text =
    typeof input.text === 'string'
      ? input.text
      : [
          typeof input.subject === 'string' ? `Subject: ${input.subject}` : '',
          typeof input.body === 'string' ? input.body : '',
        ]
          .filter(Boolean)
          .join('\n\n');
  const preview = text ? clip(text) : clip(JSON.stringify(pending.input ?? {}, null, 2));
  return {
    ...(recipients.length ? { recipients } : {}),
    ...(preview && preview !== '{}' ? { preview } : {}),
  };
}

/** File the card for a held action, once per draft. */
export async function fileHeldActionCard(
  deps: ActionCardDeps,
  project: ProjectDetail,
  draftId: string,
  asker: { sessionId: string; gezelId: string },
): Promise<Question | null> {
  const existing = await deps.store.listProjectQuestions(project.id).catch(() => []);
  if (
    existing.some(
      (q) =>
        !q.answer && q.intent?.kind === 'connector-action-approval' && q.intent.draftId === draftId,
    )
  ) {
    return null;
  }
  const { pending } = await deps.connectorActions.list(project);
  const held = pending.find((p) => p.draftId === draftId && p.status === 'queued');
  if (!held) return null;
  const binding = (project.connectors ?? []).find((b) => b.id === held.bindingId);
  const connection = binding?.displayName ?? held.connectorType;
  const { recipients, preview } = describeHeldAction(held);
  const question: Question = {
    id: randomUUID(),
    projectId: project.id,
    gezelId: asker.gezelId,
    sessionId: asker.sessionId,
    prompt: `A gezel wants to ${held.action} through ${connection}. It waits until you say so.`,
    choices: ['Send it', 'Not now'],
    allowWriteIn: false,
    multiSelect: false,
    intent: {
      kind: 'connector-action-approval',
      bindingId: held.bindingId,
      connectorType: held.connectorType,
      connection,
      action: held.action,
      draftId,
      ...(recipients ? { recipients } : {}),
      ...(preview ? { preview } : {}),
    },
    createdAt: new Date().toISOString(),
  };
  await deps.store.writeQuestion(question);
  if (asker.sessionId) {
    deps.chatEvents.publish(
      { sessionId: asker.sessionId, gezelId: asker.gezelId, projectId: project.id },
      { type: 'question_asked', question },
    );
  } else {
    deps.chatEvents.publishProjectEvent(project.id, { type: 'question_asked', question });
  }
  return question;
}

/**
 * When the night shift ends: one card for every send still waiting in an
 * outbox, so what the night prepared is in front of the person in the
 * morning, not only in the project's Connections.
 */
export async function fileMorningActionCards(
  deps: ActionCardDeps,
  projects: readonly ProjectDetail[],
): Promise<number> {
  let filed = 0;
  for (const project of projects) {
    if (!project.connectors?.length) continue;
    const { pending } = await deps.connectorActions.list(project).catch(() => ({ pending: [] }));
    for (const held of pending) {
      if (held.status !== 'queued') continue;
      const card = await fileHeldActionCard(deps, project, held.draftId, {
        sessionId: '',
        gezelId: '',
      }).catch(() => null);
      if (card) filed++;
    }
  }
  return filed;
}

/** Close a draft's card: it was sent or discarded somewhere else. */
export async function withdrawHeldActionCards(
  deps: ActionCardDeps,
  projectId: string,
  draftId: string,
): Promise<void> {
  const at = new Date().toISOString();
  const closed: Question[] = [];
  await deps.store
    .updateProjectQuestions(projectId, (questions) => {
      for (const [index, q] of questions.entries()) {
        if (q.answer || q.intent?.kind !== 'connector-action-approval') continue;
        if (q.intent.draftId !== draftId) continue;
        const withdrawn: Question = { ...q, answer: { silentSkip: true, withdrawn: true, at } };
        questions[index] = withdrawn;
        closed.push(withdrawn);
      }
      return closed.length > 0;
    })
    .catch(() => {});
  for (const question of closed) {
    deps.chatEvents.publishProjectEvent(projectId, { type: 'question_answered', question });
  }
}
