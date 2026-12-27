import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  type Craftbook,
  type CraftbookToolsetNeed,
  KeyedLock,
  type PlanToolsApprovalIntent,
  type PreApprovedToolset,
  PreApprovedToolsetSchema,
  type Question,
  type QuestionAnswer,
  type Task,
  type TaskCraftbookSource,
  createLogger,
  nowIso,
  parseTaskRef,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import { projectPlanApprovalsFile } from '@bendyline/gezel/paths';
import { z } from 'zod';
import type { ChatEventBus } from '../chat/events.js';
import { readJsonToUpdate } from '../fs/state-file.js';
import type { Store } from '../fs/store.js';
import { leftOutOfPreApproval, preApprovalKey } from './auto-allow.js';

/**
 * Which tools the person lets a project's own plans use without asking.
 *
 * A plan under `<workspace>/.gezel/craftbooks/` is a file any gezel that may
 * edit the project can write, and one can arrive with a folder from someone
 * else. Its `autoAllow` is therefore a request, not a permission: launches,
 * copies and exports drop it until the person confirms it on a card. Their
 * answer is kept in the project's private folder, outside the workspace, and
 * is bound to the plan's id and the exact toolsets the card listed.
 */

const log = createLogger('plan-approvals');

/** The provenance `makeCraftbookResolver` gives a plan from the project folder. */
export const PROJECT_PLAN_SOURCE = 'project';

const PlanDecisionsSchema = z.object({
  approved: z.array(PreApprovedToolsetSchema).default([]),
  declined: z.array(PreApprovedToolsetSchema).default([]),
});
export type PlanDecisions = z.infer<typeof PlanDecisionsSchema>;

const PlanApprovalsFileSchema = z.object({
  version: z.literal(1),
  plans: z.record(z.string(), PlanDecisionsSchema),
});
type PlanApprovalsFile = z.infer<typeof PlanApprovalsFileSchema>;

const NO_DECISIONS: PlanDecisions = { approved: [], declined: [] };

const writeLocks = new KeyedLock();

/** Every decision on file. One that cannot be read counts as none, so the person is asked again. */
export async function readPlanApprovals(
  home: string,
  projectId: string,
): Promise<Record<string, PlanDecisions>> {
  try {
    const raw = await readFile(projectPlanApprovalsFile(home, projectId), 'utf8');
    return parseFile(JSON.parse(raw)).plans;
  } catch {
    return {};
  }
}

function parseFile(value: unknown): PlanApprovalsFile {
  return PlanApprovalsFileSchema.parse(value);
}

async function decisionsFor(
  home: string,
  projectId: string,
  craftbookId: string,
): Promise<PlanDecisions> {
  const plans = await readPlanApprovals(home, projectId);
  return Object.hasOwn(plans, craftbookId) ? plans[craftbookId]! : NO_DECISIONS;
}

function keysOf(toolsets: readonly PreApprovedToolset[]): Set<string> {
  return new Set(toolsets.map(preApprovalKey));
}

export async function recordPlanDecision(
  home: string,
  projectId: string,
  intent: Pick<PlanToolsApprovalIntent, 'craftbookId' | 'toolsets'>,
  decision: 'approved' | 'declined',
): Promise<void> {
  const path = projectPlanApprovalsFile(home, projectId);
  await writeLocks.run(path, async () => {
    const plans = { ...(await readJsonToUpdate(path, parseFile))?.plans };
    const before = Object.hasOwn(plans, intent.craftbookId)
      ? plans[intent.craftbookId]!
      : NO_DECISIONS;
    const answered = keysOf(intent.toolsets);
    const others = (toolsets: PreApprovedToolset[]) =>
      toolsets.filter((toolset) => !answered.has(preApprovalKey(toolset)));
    const next: PlanDecisions = {
      approved: others(before.approved),
      declined: others(before.declined),
    };
    next[decision].push(...intent.toolsets);
    plans[intent.craftbookId] = next;
    await mkdir(dirname(path), { recursive: true });
    const file: PlanApprovalsFile = { version: 1, plans };
    await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`);
  });
}

/** A plan from the project folder, pre-approving only the tools the person confirmed for it. */
export async function withConfirmedPreApprovals(
  store: Pick<Store, 'homePath'>,
  projectId: string,
  book: Craftbook,
): Promise<Craftbook> {
  if (!book.toolsets?.some((need) => need.autoAllow)) return book;
  const approved = keysOf((await decisionsFor(store.homePath, projectId, book.id)).approved);
  return {
    ...book,
    toolsets: book.toolsets.map((need) => {
      if (!need.autoAllow || approved.has(preApprovalKey(need))) return need;
      const { autoAllow: _unconfirmed, ...asking } = need;
      return asking;
    }),
  };
}

/**
 * The toolsets of a running task's plan, with what the person has confirmed
 * since the launch marked as pre-approved. The task's own copy was made before
 * they could answer.
 */
export async function preApprovedToolsets(
  store: Pick<Store, 'homePath' | 'readTask'>,
  task: Task,
): Promise<CraftbookToolsetNeed[] | undefined> {
  const { toolsets } = task.craftbook;
  if (!toolsets?.some((need) => !need.autoAllow)) return toolsets;
  const craftbookId = await projectPlanOf(store, task);
  if (!craftbookId) return toolsets;
  const { approved } = await decisionsFor(store.homePath, task.projectId, craftbookId);
  if (approved.length === 0) return toolsets;
  const confirmed = keysOf(approved);
  return toolsets.map((need) =>
    confirmed.has(preApprovalKey(need)) ? { ...need, autoAllow: true } : need,
  );
}

/** The project-folder plan a task runs, itself or as a share of a task that fanned out. */
async function projectPlanOf(
  store: Pick<Store, 'readTask'>,
  task: Task,
): Promise<string | undefined> {
  const main = task.sourceCraftbookIds?.find((source) => source.role === 'main');
  if (main) return main.sourceId === PROJECT_PLAN_SOURCE ? main.catalogId : undefined;
  // A share of a plan's own fan-out records no source. It is told apart from a
  // subtask a gezel made up by running the very template its parent holds.
  const parentRef = task.parentTaskRef ? parseTaskRef(task.parentTaskRef) : null;
  if (!parentRef || parentRef.projectId !== task.projectId) return undefined;
  const parent = await store.readTask(parentRef.projectId, parentRef.num).catch(() => null);
  if (!parent || parent.spawnsCraftbook?.id !== task.craftbook.id) return undefined;
  const source = parent.sourceCraftbookIds?.find((entry) => entry.role === 'main');
  return source?.sourceId === PROJECT_PLAN_SOURCE ? source.catalogId : undefined;
}

/** What the person's answer decides, or null when they only put the card away. */
export function planToolsDecision(answer: QuestionAnswer): 'approved' | 'declined' | null {
  if (answer.silentSkip) return null;
  const [choice, ...more] = answer.selectedChoices ?? [];
  return choice === 0 && more.length === 0 && !answer.declined ? 'approved' : 'declined';
}

/**
 * Ask the person about the tools a just-launched plan from the project folder
 * wants to use without asking, once per plan and set of toolsets. The run does
 * not wait: until they answer, its tools ask as usual.
 */
export async function askAboutPlanTools(
  deps: {
    store: Pick<Store, 'homePath' | 'getProjectCraftbook' | 'updateProjectQuestions'>;
    catalog: Pick<CatalogService, 'get'>;
    chatEvents: Pick<ChatEventBus, 'publishProjectEvent'>;
  },
  projectId: string,
  sources: readonly TaskCraftbookSource[],
): Promise<void> {
  const plans = new Map(
    sources
      .filter((source) => source.sourceId === PROJECT_PLAN_SOURCE)
      .map((source) => [source.catalogId, source.version]),
  );
  for (const [craftbookId, version] of plans) {
    const book = await deps.store.getProjectCraftbook(projectId, craftbookId, version);
    const decisions = await decisionsFor(deps.store.homePath, projectId, craftbookId);
    const decided = keysOf([...decisions.approved, ...decisions.declined]);
    const asked = (book?.toolsets ?? []).filter(
      (need) => need.autoAllow && !decided.has(preApprovalKey(need)),
    );
    if (!book || asked.length === 0) continue;
    await fileCard(deps, projectId, await planToolsQuestion(deps.catalog, projectId, book, asked));
  }
}

async function fileCard(
  deps: Parameters<typeof askAboutPlanTools>[0],
  projectId: string,
  question: Question & { intent: PlanToolsApprovalIntent },
): Promise<void> {
  const wanted = sameToolsets(question.intent);
  const closed: Question[] = [];
  let filed = false;
  await deps.store.updateProjectQuestions(projectId, (questions) => {
    const pending = questions.flatMap(({ answer, intent }, index) =>
      !answer &&
      intent?.kind === 'plan-tools-approval' &&
      intent.craftbookId === question.intent.craftbookId
        ? [{ index, same: sameToolsets(intent) === wanted }]
        : [],
    );
    if (pending.some(({ same }) => same)) return false;
    // The plan asks for something else now. The old card is closed rather than
    // changed, so nobody allows a list they were not looking at.
    for (const { index } of pending) {
      const outdated: Question = {
        ...questions[index]!,
        answer: { silentSkip: true, withdrawn: true, at: question.createdAt },
      };
      questions[index] = outdated;
      closed.push(outdated);
    }
    questions.push(question);
    filed = true;
    return true;
  });
  for (const outdated of closed) {
    deps.chatEvents.publishProjectEvent(projectId, {
      type: 'question_answered',
      question: outdated,
    });
  }
  if (!filed) return;
  deps.chatEvents.publishProjectEvent(projectId, { type: 'question_asked', question });
  log.info(
    `[plan-approvals] "${question.intent.craftbookId}" in ${projectId} waits for the person to allow ${question.intent.toolsets.map((toolset) => toolset.toolsetId).join(', ')}`,
  );
}

function sameToolsets(intent: PlanToolsApprovalIntent): string {
  return [...keysOf(intent.toolsets)].sort().join('\n');
}

async function planToolsQuestion(
  catalog: Pick<CatalogService, 'get'>,
  projectId: string,
  book: Craftbook,
  asked: readonly CraftbookToolsetNeed[],
): Promise<Question & { intent: PlanToolsApprovalIntent }> {
  const names = await Promise.all(
    asked.map(async (need) => {
      const detail = await catalog
        .get('toolset', need.toolsetId, need.sourceId, need.minVersion)
        .catch(() => null);
      const name = asCode(detail?.manifest.name ?? need.toolsetId);
      const leftOut = leftOutOfPreApproval(need.toolsetId);
      return leftOut ? `${name}, but not for ${leftOut}` : name;
    }),
  );
  return {
    id: randomUUID(),
    projectId,
    gezelId: '',
    sessionId: '',
    prompt: `The plan ${asCode(book.name)} is saved in this project's folder. It asks to use these tools without checking with you each time:\n\n${[...new Set(names)].map((name) => `- ${name}`).join('\n')}\n\nAnything that can change files in this folder can change the plan, so allow this only if you trust it. Until then, Gezel asks you as usual.`,
    choices: ['Allow without asking', 'Keep asking me'],
    allowWriteIn: false,
    multiSelect: false,
    intent: {
      kind: 'plan-tools-approval',
      craftbookId: book.id,
      craftbookName: book.name,
      toolsets: asked.map(({ toolsetId, sourceId, minVersion }) => ({
        toolsetId,
        ...(sourceId ? { sourceId } : {}),
        ...(minVersion ? { minVersion } : {}),
      })),
    },
    createdAt: nowIso(),
  };
}

/** The plan's own words on a card about trusting it: shown as text, never as markdown. */
function asCode(text: string): string {
  const line = text.replace(/[`\s]+/g, ' ').trim();
  return `\`${line.length > 80 ? `${line.slice(0, 79)}…` : line || '?'}\``;
}
