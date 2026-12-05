import type { ChatSession } from './schemas/session.js';
import type { Task, TaskAssignee, TaskCraftbookStep } from './schemas/task.js';

/**
 * Pin one gezel as the owner of every step (generalist mode). For each step
 * that is not explicitly a human's (`assignee.kind === 'user'`) and not
 * explicitly another gezel's, drop any role-resolved `suggestedGezelId` and
 * set `assignee` to the owner. `suggestedRole` is deliberately KEPT: it still
 * carries the step's capability floor, research intent and gate kit, and
 * `maybeResolveStepRole` short-circuits on the explicit assignee, so no
 * specialist is recruited. Mutates in place, like `interpolateStepsContext`.
 *
 * This is the solo-project `collapseToGezelId` transform (mcp `server.ts`)
 * minus its overwrite of user steps — a human-in-the-loop step stays one.
 */
export function pinCraftbookOwner(steps: TaskCraftbookStep[], ownerGezelId: string): void {
  for (const step of steps) {
    if (step.assignee?.kind === 'user') continue;
    if (step.assignee?.kind === 'gezel' && step.assignee.gezelId !== ownerGezelId) continue;
    delete step.suggestedGezelId;
    step.assignee = { kind: 'gezel', gezelId: ownerGezelId };
  }
}

/**
 * The prompt did not fit the model's context. Covers the desktop engines and
 * every on-device provider: the native llama.cpp bridge, Apple's system model
 * (`CONTEXT_LIMIT`), and Android's ML Kit model, which reports by message only:
 * our bridge's own check, and ML Kit's when its token count disagrees with
 * ours ("Input text length exceeds the limit", Galaxy S26+, 2026-10-06).
 * Also the Anthropic Messages API, which replays its whole transcript from
 * this side and answers one that outgrew the window "prompt is too long".
 */
export function isContextOverflowError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: string }).code;
  if (code === 'context-overflow' || code === 'CONTEXT_LIMIT') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /ran out of working memory|exceeds the available context size|prompt plus requested output exceeds the context|exceeds apple on-device ai's context budget|too long for (?:apple|android's) on-device ai|input text length exceeds the limit|prompt is too long|no longer fits the model's context window/i.test(
    msg,
  );
}

/**
 * True when a session's most recent turn ended because its accumulated
 * context was the problem — a compaction-loop halt (the per-send compaction
 * budget ran out without progress) or a context overflow. Resuming such a
 * transcript replays the failure; a generalist retry starts fresh instead.
 */
export function sessionContextPoisoned(record: ChatSession): boolean {
  if (record.lastTurnError && isContextOverflowError(record.lastTurnError)) return true;
  for (let i = record.messages.length - 1; i >= 0; i -= 1) {
    const message = record.messages[i]!;
    if (message.role === 'assistant') return message.synthetic === 'context-loop-halt';
  }
  return false;
}

/** A step the owner does themselves: review, approval, sign-off. */
export function isOwnerStep(step: Pick<TaskCraftbookStep, 'assignee'> | undefined): boolean {
  return step?.assignee?.kind === 'user';
}

/**
 * The gezel accountable for a step, or undefined when no gezel is. An owner
 * step has none even when a role resolved to a gezel or the task itself is a
 * gezel's: falling through to either handed "Owner Review" to a model, which
 * did the review and advanced the task.
 */
export function stepOwnerGezelId(task: Task, step: TaskCraftbookStep): string | undefined {
  if (isOwnerStep(step)) return undefined;
  if (step.assignee?.kind === 'gezel') return step.assignee.gezelId;
  if (step.suggestedGezelId) return step.suggestedGezelId;
  return task.assignee.kind === 'gezel' ? task.assignee.gezelId : undefined;
}

export interface TaskReassignment {
  steps: TaskCraftbookStep[];
  /** Steps whose owner changed, in craftbook order. */
  movedStepIds: string[];
  /**
   * The gezel the ACTIVE step moved away from. Set only when it had one, so
   * that step must start again under its new owner: the previous owner's
   * session is still bound to it. An active step nobody owned is left to
   * entry dispatch.
   */
  activeMovedFrom?: string;
}

/**
 * The steps after a task is reassigned to `to`: the work the previous owner
 * held moves with the task. That is the active step, and in a one-owner task
 * (`executionMode: 'generalist'`, outcome included) every unfinished step
 * that owner held. A stepwise task's later steps keep their own roles. A
 * person's step and a runtime fanout step never move, and assigning the task
 * to the person moves no step.
 *
 * Before this, reassigning changed only `task.assignee`, which a step that
 * already had an owner never reads: on 2026-12-04 a Meester reassigned a
 * deck's outline step from Daouda to Agathe, the tool said "assigned to
 * agathe", and Daouda kept the step while Agathe was told to write a file
 * only the step could write.
 */
export function reassignTaskSteps(task: Task, to: TaskAssignee): TaskReassignment {
  const unchanged: TaskReassignment = { steps: task.craftbook.steps, movedStepIds: [] };
  // A schedule or fanout host never runs its own steps; its runs do.
  if (to.kind !== 'gezel' || task.cron || task.fanout) return unchanged;
  const movable = (step: TaskCraftbookStep) => !isOwnerStep(step) && !step.spawnFanout;
  const active = task.craftbook.steps.find((step) => step.id === task.activeStepId);
  const activeFrom = active && movable(active) ? stepOwnerGezelId(task, active) : undefined;
  const previous = new Set<string>();
  if (task.assignee.kind === 'gezel') previous.add(task.assignee.gezelId);
  if (activeFrom) previous.add(activeFrom);
  const oneOwner = task.executionMode === 'generalist';
  const movedStepIds: string[] = [];
  const steps = task.craftbook.steps.map((step) => {
    if (!movable(step)) return step;
    const owner = stepOwnerGezelId(task, step);
    if (owner === to.gezelId) return step;
    const isActive = step.id === task.activeStepId;
    const followsOwner =
      oneOwner && !step.completedAt && owner !== undefined && previous.has(owner);
    if (!isActive && !followsOwner) return step;
    movedStepIds.push(step.id);
    const { suggestedGezelId: _role, ...rest } = step;
    return { ...rest, assignee: { kind: 'gezel' as const, gezelId: to.gezelId } };
  });
  if (movedStepIds.length === 0) return unchanged;
  const activeMoved = active !== undefined && movedStepIds.includes(active.id);
  return {
    steps,
    movedStepIds,
    ...(activeMoved && activeFrom ? { activeMovedFrom: activeFrom } : {}),
  };
}

/** The fields {@link taskActiveAssignee} reads; a whole `Task` satisfies it. */
export interface TaskOwnershipFields {
  activeStepId?: string | undefined;
  assignee: TaskAssignee;
  craftbook: {
    steps: ReadonlyArray<Pick<TaskCraftbookStep, 'id' | 'assignee' | 'suggestedGezelId'>>;
  };
}

/** Same step-first ownership on both hosts; an explicit human handoff stays human. */
export function taskActiveAssignee(task: TaskOwnershipFields): TaskAssignee {
  const step = task.craftbook.steps.find((candidate) => candidate.id === task.activeStepId);
  return (
    step?.assignee ??
    (step?.suggestedGezelId ? { kind: 'gezel', gezelId: step.suggestedGezelId } : task.assignee)
  );
}

export interface TaskSessionContinuation {
  task: Task;
  gezelId: string;
  providerName: string;
  model?: string;
  roleBasedNameOnlyMode?: boolean;
  nightShift?: boolean;
}
/** Transcript compatibility is independent of platform/native engine ownership. */
export function taskTranscriptCompatible(
  prior: ChatSession,
  next: Omit<TaskSessionContinuation, 'task' | 'gezelId'>,
): boolean {
  return (
    prior.providerName === next.providerName &&
    (next.model === undefined || prior.model === next.model) &&
    Boolean(prior.nightShift) === Boolean(next.nightShift) &&
    Boolean(prior.roleBasedNameOnlyMode) === Boolean(next.roleBasedNameOnlyMode)
  );
}
/** Called only after the previous foreground turn has settled. It grants no authority. */
export function taskSessionCanContinue(prior: ChatSession, next: TaskSessionContinuation): boolean {
  const owner = taskActiveAssignee(next.task);
  return (
    next.task.status === 'active' &&
    !!next.task.activeStepId &&
    owner.kind === 'gezel' &&
    owner.gezelId === next.gezelId &&
    !prior.archived &&
    !prior.turnStartedAt &&
    prior.taskRef === next.task.ref &&
    prior.projectId === next.task.projectId &&
    prior.gezelId === next.gezelId &&
    (next.task.executionMode === 'generalist' || prior.stepId !== next.task.activeStepId) &&
    taskTranscriptCompatible(prior, next) &&
    !sessionContextPoisoned(prior)
  );
}
