/**
 * Connector publish for a finished task: hand a file the task produced to a
 * connection's write action. The counterpart of launch prep (task-prep.ts):
 * prep pulls a corpus down before the first step, publish sends a result out
 * after the last one.
 *
 * A craftbook declares it on a connector need (`publish: { action, file }`).
 * When the task completes, the runtime reads that file, which the task's
 * gates have already judged, asks the connection type's publisher what to
 * send, then drafts and commits the action through the ordinary write-back
 * path (actions.ts): the consent scope runs, and the commit holds for the
 * person's approval unless the publisher reports a standing approval the
 * connection's owner gave. No model retypes or edits what is published, and
 * none chooses where it goes.
 *
 * Nothing here may fail the task: it is already complete. Every outcome,
 * held, sent, skipped or failed, is written to the task as a note.
 */

import {
  type CraftbookConnectorNeed,
  type ProjectConnectorBinding,
  type ProjectDetail,
  type Task,
  createLogger,
  interpolateContext,
  resolveSecurityPolicy,
} from '@bendyline/gezel';
import type { Store } from '../fs/store.js';
import type { ConnectorActionManager } from './actions.js';

const log = createLogger('connectors');

type PublishNeed = CraftbookConnectorNeed & { publish: { action: string; file: string } };

export interface ConnectorTaskPublishContext {
  project: ProjectDetail;
  binding: ProjectConnectorBinding;
  need: PublishNeed;
  task: Task;
  /** The file the need names, as the task left it. */
  file: { path: string; text: string };
}

export type ConnectorTaskPublishPlan =
  | {
      /** The action input the draft carries. */
      input: unknown;
      /**
       * The connection's owner approved this commit in advance. Waives the
       * hold only (see `ConnectorActionManager.commit`).
       */
      standingApproval: boolean;
      /** What is being published, in a person's words ("the review of pull request #12"). */
      subject: string;
      /** Why a standing approval does not cover this one, when it does not. */
      heldBecause?: string;
      /** A sentence about what the sent action returned, for the task note. */
      describeResult?: (result: unknown) => string | undefined;
    }
  | { skip: string };

export type ConnectorTaskPublisher = (
  ctx: ConnectorTaskPublishContext,
) => Promise<ConnectorTaskPublishPlan>;

const PUBLISHERS = new Map<string, ConnectorTaskPublisher>();

/** Register what a connector type publishes for a finished task. */
export function registerConnectorTaskPublisher(
  typeId: string,
  publisher: ConnectorTaskPublisher,
): void {
  PUBLISHERS.set(typeId, publisher);
}

/** Test seam. */
export function clearConnectorTaskPublishers(): void {
  PUBLISHERS.clear();
}

export interface ConnectorTaskPublishDeps {
  store: Pick<Store, 'getProject' | 'readProjectArtifact' | 'readConfig'>;
  actions: Pick<ConnectorActionManager, 'draft' | 'commit'>;
  /** A note on the finished task, saying what happened. */
  note(task: Task, text: string): Promise<void>;
  /** Ask the person about a held action (the approval card), when it is time to. */
  fileCard?(project: ProjectDetail, draftId: string): Promise<void>;
}

export type ConnectorTaskPublishOutcome =
  | { typeId: string; status: 'committed' | 'held'; draftId: string; subject: string }
  | { typeId: string; status: 'skipped' | 'failed'; reason: string };

function publishNeeds(task: Task): PublishNeed[] {
  return (task.craftbook.connectors ?? []).filter((need): need is PublishNeed =>
    Boolean(need.publish),
  );
}

/** The artifact path a need names, with the task's params filled in; null if any are left. */
export function publishFilePath(task: Task, file: string): string | null {
  const context: Record<string, string> = {
    ...(task.craftbookParams ?? {}),
    'task.num': String(task.num),
    'task.ref': task.ref,
    'task.dir': task.artifactDir ?? `tasks/${task.num}`,
  };
  const path = interpolateContext(interpolateContext(file, context), context)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  return path.includes('{{') || path.split('/').includes('..') ? null : path;
}

/**
 * Publish what a completed task's craftbook declares. Returns one outcome per
 * declared need, for the caller's log; the task's notes say the same.
 */
export async function runConnectorTaskPublish(
  deps: ConnectorTaskPublishDeps,
  task: Task,
): Promise<ConnectorTaskPublishOutcome[]> {
  const needs = publishNeeds(task);
  if (needs.length === 0) return [];
  const project = await deps.store.getProject(task.projectId);
  if (!project) return [];
  const outcomes: ConnectorTaskPublishOutcome[] = [];

  for (const need of needs) {
    const binding = (project.connectors ?? []).find((b) => b.type === need.typeId && !b.disabled);
    // No connection, nothing to publish to: the book declared it optional.
    if (!binding) continue;
    const name = binding.displayName ?? need.typeId;
    const publisher = PUBLISHERS.get(need.typeId);
    try {
      if (!publisher) throw new Error(`this build cannot publish to ${need.typeId}`);
      const path = publishFilePath(task, need.publish.file);
      const text = path ? await deps.store.readProjectArtifact(project.id, path) : null;
      if (!path || text === null || text.trim() === '') {
        throw new Error(`the task left nothing at ${path ?? need.publish.file} to publish`);
      }
      const plan = await publisher({ project, binding, need, task, file: { path, text } });
      if ('skip' in plan) {
        outcomes.push({ typeId: need.typeId, status: 'skipped', reason: plan.skip });
        await deps.note(task, `Nothing was published to ${name}: ${plan.skip}`);
        continue;
      }
      // A standing approval covers what gezels may post at this security
      // level, and no more: below it the person approves each one.
      const policy = resolveSecurityPolicy(await deps.store.readConfig());
      const standingApproval = plan.standingApproval && policy.allowModelGit;
      const { draftId } = await deps.actions.draft(project, {
        bindingId: binding.id,
        action: need.publish.action,
        input: plan.input,
      });
      const result = await deps.actions.commit(project, draftId, { standingApproval });
      if (result.status === 'committed') {
        outcomes.push({
          typeId: need.typeId,
          status: 'committed',
          draftId,
          subject: plan.subject,
        });
        const more = plan.describeResult?.(result.result);
        await deps.note(task, `Published ${plan.subject} to ${name}.${more ? ` ${more}` : ''}`);
        continue;
      }
      outcomes.push({ typeId: need.typeId, status: 'held', draftId, subject: plan.subject });
      const why =
        plan.heldBecause ??
        (plan.standingApproval && !policy.allowModelGit
          ? 'the security level keeps gezels from posting on their own'
          : `${name} asks before each one`);
      await deps.note(
        task,
        `${upperFirst(plan.subject)} waits for your approval before it goes to ${name} (${why}). Approve it from the card, or from the connection's outbox in Connections.`,
      );
      await deps.fileCard?.(project, draftId).catch(() => {});
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log.warn(`[connectors] publish to ${binding.id} for ${task.ref} failed: ${reason}`);
      outcomes.push({ typeId: need.typeId, status: 'failed', reason });
      await deps.note(task, `Could not publish to ${name}: ${reason}`).catch(() => {});
    }
  }
  return outcomes;
}

function upperFirst(text: string): string {
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;
}
