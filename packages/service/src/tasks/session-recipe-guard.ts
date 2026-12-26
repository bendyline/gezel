/**
 * What a gezel's session may change in a task's recipe. The person's own
 * steps (review, approval, sign-off) are theirs, and once a task has started,
 * the checks and routing it started with are the bar its work is judged by.
 * A model under pressure that could edit either would approve its own work
 * or route around the gate it keeps failing, so a session may add to a
 * started recipe but not weaken it. First-party callers are not limited.
 */

import {
  type CraftbookContract,
  type StepPatch,
  type Task,
  type TaskCraftbookStep,
  applyStepPatch,
  isOwnerStep,
  normalizeStepGate,
  removeStepAndCleanEdges,
} from '@bendyline/gezel';

interface Recipe {
  steps: TaskCraftbookStep[];
  entryStepId: string;
  /**
   * The book's embedded scripts after the change: absent when the change
   * leaves them alone, null when it drops them all.
   */
  scripts?: Record<string, string> | null;
  /** The book's contract after the change; absent when the change leaves it alone. */
  contract?: CraftbookContract;
}

/** The checks a step's work is held to. A session may add one, never change or drop it. */
const CHECK_FIELDS = ['gate', 'advanceWhen', 'toolPolicy'] as const;
/** Where a step leads. Changing it can route the work around a check or the person's step. */
const ROUTING_FIELDS = ['next', 'branches', 'terminal', 'runWhen'] as const;

function stable(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
}

/**
 * Said after every refusal of a started task's recipe. A refusal turns down the
 * whole write, and a model that is not told the rest would pass resends the
 * same write: Inkling 2 Mini sent one four times in craftbook-edit-midtask,
 * where only its new routing was refused and its prompt fix never landed;
 * Qwen 3.8 kept the routing on its second try and passed (2026-11-27).
 */
const REST_OF_CHANGE =
  'Everything else in this change is allowed, so send it again with that part left as it was: step prompts, names and descriptions can change, and new steps can go between existing ones if they neither end the task nor jump elsewhere.';

/**
 * A started task's gate runs its book's script from the task's own copy, so
 * that source is as much the check as the gate that names it: a session that
 * could rewrite it could make any gate pass.
 */
function gateScriptChange(
  task: Task,
  next: Recipe,
): { step: TaskCraftbookStep; name: string } | null {
  if (next.scripts === undefined) return null;
  for (const step of task.craftbook.steps) {
    if (!step.gate) continue;
    for (const ref of normalizeStepGate(step.gate).scripts) {
      if (ref.scope !== 'craftbook') continue;
      if (task.craftbook.scripts?.[ref.name] !== next.scripts?.[ref.name]) {
        return { step, name: ref.name };
      }
    }
  }
  return null;
}

/** Where a step leads, in the fields a write uses, so a resend can copy it. */
function routingWords(step: TaskCraftbookStep): string {
  const parts: string[] = [];
  if (step.terminal) parts.push('terminal: true, it ends the task');
  if (step.next !== undefined) parts.push(`next: "${step.next}"`);
  if (step.branches?.length) {
    parts.push(`branches to ${step.branches.map((b) => `"${b.goto}"`).join(', ')}`);
  }
  if (step.runWhen !== undefined) parts.push(`runWhen: ${stable(step.runWhen)}`);
  return parts.length > 0 ? parts.join('; ') : 'no next, it continues to the step after it';
}

/** Why a session may not turn `current` into `next`, or null when it may. */
export function sessionRecipeRefusal(task: Task, next: Recipe): string | null {
  const current = task.craftbook;
  const nextById = new Map(next.steps.map((s) => [s.id, s]));
  const ownerSteps = current.steps.filter((s) => isOwnerStep(s));
  for (const step of ownerSteps) {
    const after = nextById.get(step.id);
    if (!after) {
      return `"${step.name}" is the person's own step; a gezel cannot remove it. ${REST_OF_CHANGE}`;
    }
    if (stable(after) !== stable(step)) {
      return `"${step.name}" is the person's own step; a gezel cannot change it. ${REST_OF_CHANGE}`;
    }
  }
  // A draft nobody started, with no step of the person's, is still being written.
  if (task.status === 'draft' && ownerSteps.length === 0) return null;

  if (next.entryStepId !== current.entryStepId) {
    return `a started task keeps its first step ("${current.entryStepId}"); a gezel cannot change it. ${REST_OF_CHANGE}`;
  }
  // Before routing: removing a step rewires the edge into it, and that edge
  // used to be reported as the problem instead of the removal.
  for (const step of current.steps) {
    if (!nextById.has(step.id)) {
      return `a started task keeps its steps; a gezel cannot remove "${step.name}". ${REST_OF_CHANGE}`;
    }
  }
  const kept = current.steps.map((s) => s.id);
  const keptInNext = next.steps.filter((s) => kept.includes(s.id)).map((s) => s.id);
  if (kept.join('\n') !== keptInNext.join('\n')) {
    return `a started task keeps the order of its steps; a gezel can add steps but not move them. ${REST_OF_CHANGE}`;
  }
  for (const step of current.steps) {
    const after = nextById.get(step.id)!;
    for (const field of ROUTING_FIELDS) {
      if (stable(after[field]) !== stable(step[field])) {
        return `a started task keeps where "${step.name}" leads (${routingWords(step)}); a gezel cannot change it. ${REST_OF_CHANGE}`;
      }
    }
    for (const field of CHECK_FIELDS) {
      if (step[field] !== undefined && stable(after[field]) !== stable(step[field])) {
        return `"${step.name}" keeps the checks it started with (its ${field}); a gezel can give checks to a step that has none, but cannot change or remove one. ${REST_OF_CHANGE}`;
      }
    }
  }
  if (current.contract && next.contract && stable(next.contract) !== stable(current.contract)) {
    return `a started task keeps the contract it started with; a gezel cannot change it. ${REST_OF_CHANGE}`;
  }
  const script = gateScriptChange(task, next);
  if (script) {
    return `"${script.step.name}" keeps the checks it started with, including the script "${script.name}" its gate runs; a gezel cannot change or remove that script on a started task. To fix the script, change it in the book with craftbook_write and start a fresh run. ${REST_OF_CHANGE}`;
  }
  const currentIds = new Set(current.steps.map((s) => s.id));
  for (const step of next.steps) {
    if (currentIds.has(step.id)) continue;
    if (step.terminal || step.next !== undefined || (step.branches?.length ?? 0) > 0) {
      return `a step added to a started task follows the steps around it; "${step.name}" cannot end the task or jump elsewhere. Send it again without terminal, next or branches on "${step.name}"; the rest of the change is allowed.`;
    }
  }
  return null;
}

export function stepPatchRefusal(task: Task, stepId: string, patch: StepPatch): string | null {
  const steps = task.craftbook.steps.map((s) => (s.id === stepId ? applyStepPatch(s, patch) : s));
  return sessionRecipeRefusal(task, { steps, entryStepId: task.craftbook.entryStepId });
}

export function stepRemovalRefusal(task: Task, stepId: string): string | null {
  if (!task.craftbook.steps.some((s) => s.id === stepId)) return null;
  let steps: TaskCraftbookStep[];
  try {
    steps = removeStepAndCleanEdges(task.craftbook.steps, stepId);
  } catch {
    return null;
  }
  return sessionRecipeRefusal(task, { steps, entryStepId: task.craftbook.entryStepId });
}

export function stepOrderRefusal(task: Task, order: string[]): string | null {
  const byId = new Map(task.craftbook.steps.map((s) => [s.id, s]));
  const steps = order.map((id) => byId.get(id)).filter((s): s is TaskCraftbookStep => Boolean(s));
  if (steps.length !== task.craftbook.steps.length) return null;
  return sessionRecipeRefusal(task, { steps, entryStepId: task.craftbook.entryStepId });
}
