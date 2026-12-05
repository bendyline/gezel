import type { TaskOpenQuestion } from '../schemas/api.js';
import type { TaskAssignee, TaskCraftbookStep, TaskStatus } from '../schemas/task.js';
import { type TaskOwnershipFields, taskActiveAssignee } from '../task-execution.js';

/**
 * The plain status a gezel reads before a task's record: where it stands, who
 * holds the active step, and what the person still has to answer.
 *
 * Without it a coordinator read 20 KB of task JSON, trimmed to its head and
 * tail, and never learned that the step was parked on the person's question.
 * Wild-caught 2026-12-04 (inkling2-mini-26b, a Meester overseeing a deck in
 * Default): the outline step waited on "How should I handle the Century
 * Series source?" while the Meester messaged its owner (a separate chat that
 * never reached the step), reassigned the task (the step kept its owner), and
 * sent a second gezel to write a file only the step could write.
 */
export interface TaskStatusLeadFields extends Omit<TaskOwnershipFields, 'craftbook'> {
  status: TaskStatus;
  effectiveStatus?: TaskStatus | undefined;
  craftbook: {
    steps: ReadonlyArray<Pick<TaskCraftbookStep, 'id' | 'name' | 'assignee' | 'suggestedGezelId'>>;
  };
}

const MAX_QUESTIONS = 3;
const MAX_PROMPT_CHARS = 160;

export function taskStatusLead(
  task: TaskStatusLeadFields,
  opts: {
    openQuestions?: readonly TaskOpenQuestion[];
    /** Display names by gezel id, where the caller has them. */
    names?: ReadonlyMap<string, string>;
  } = {},
): string[] {
  const nameOf = (id: string) => {
    const name = opts.names?.get(id);
    return name && name.toLowerCase() !== id.toLowerCase() ? `${name} (${id})` : (name ?? id);
  };
  const holder = (assignee: TaskAssignee) =>
    assignee.kind === 'gezel' ? nameOf(assignee.gezelId) : 'the person';
  const status = task.effectiveStatus ?? task.status;
  const step = task.activeStepId
    ? task.craftbook.steps.find((candidate) => candidate.id === task.activeStepId)
    : undefined;
  const lines: string[] = [];
  if (!step) {
    lines.push(`Status: ${status}. No active step.`);
  } else {
    const owner = taskActiveAssignee(task);
    lines.push(
      `Status: ${status}. Active step: "${step.name}" (${step.id}), held by ${holder(owner)}.`,
    );
    if (task.assignee.kind === 'gezel' && !sameAssignee(task.assignee, owner)) {
      lines.push(
        `The task is assigned to ${holder(task.assignee)}, but each step keeps its own owner, so ${holder(owner)} still works this one.`,
      );
    }
  }
  const waiting = (opts.openQuestions ?? []).filter(
    (q) => !q.stepId || !task.activeStepId || q.stepId === task.activeStepId,
  );
  if (waiting.length > 0) {
    const askers = [...new Set(waiting.map((q) => q.gezelName ?? q.gezelId))];
    const asked = waiting
      .slice(0, MAX_QUESTIONS)
      .map((q) => `"${oneLine(q.prompt)}"`)
      .join('; ');
    const more = waiting.length > MAX_QUESTIONS ? ` (+${waiting.length - MAX_QUESTIONS} more)` : '';
    lines.push(
      `Waiting on the person: ${askers.join(', ')} asked ${asked}${more}. The task does not move until they answer in Gezel, so tell them that. A message to ${askers.length === 1 ? askers[0] : 'the asker'} or to anyone else opens a separate chat that does not reach this step.`,
    );
  }
  return lines;
}

function sameAssignee(a: TaskAssignee, b: TaskAssignee): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== 'gezel' || (b.kind === 'gezel' && a.gezelId === b.gezelId);
}

function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_PROMPT_CHARS
    ? `${collapsed.slice(0, MAX_PROMPT_CHARS - 1)}…`
    : collapsed;
}
