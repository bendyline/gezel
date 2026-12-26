/**
 * Shaping a task's book for its strategy around the book's contract.
 *
 * The contract (goal, deliverables, quality bar) is the same bar under every
 * strategy, so the comparison measures the strategy and not the gates:
 *
 *  - `outcome` folds the recipe into one terminal step whose only gate is the
 *    contract ({@link renderCraftbookAsOutcome}).
 *  - `stepwise` and `generalist` keep the recipe and add the contract to the
 *    terminal step's completion gate, looping back to the step that produces
 *    the deliverable when it fails ({@link withTerminalContractGate}).
 *
 * Contract checks read evidence across the whole task (`window: 'task'`):
 * what an earlier step, an earlier attempt or a teammate read still counts.
 */
import { checkedFiles } from './craftbook-contract-lint.js';
import { canonicalizeInvocation } from './craftbook-invocation-key.js';
import {
  type CraftbookContract,
  contractGateChecks,
  deliverableRole,
} from './schemas/craftbook-contract.js';
import type { CraftbookStep } from './schemas/craftbook.js';
import {
  GATE_DEFAULT_MAX_ATTEMPTS,
  type GateCheck,
  type StepGate,
  normalizeStepGate,
} from './schemas/gate.js';
import type { TaskCraftbook, TaskCraftbookStep } from './schemas/task.js';
import { isOwnerStep } from './task-execution.js';
import type { TaskStrategyOptions } from './task-strategy.js';

/** Id of the one step an outcome render produces. */
export const OUTCOME_STEP_ID = 'outcome';

/** The contract's gate checks, reading evidence task-wide unless a check says otherwise. */
export function contractChecksForTask(contract: CraftbookContract): GateCheck[] {
  return contractGateChecks(contract).map((check) =>
    (check.kind === 'researchEvidence' || check.kind === 'commandEvidence') && !check.window
      ? { ...check, window: 'task' as const }
      : check,
  );
}

/**
 * Why a book cannot be folded into one outcome step, or null when it can.
 * A step the person does themselves, a conditional step, script routing, an
 * activation gate and a script that runs between steps all depend on the
 * recipe's order, which an outcome render gives up. The entry step's
 * `onEnter` is kept: it runs before any work, which is where it ran before.
 *
 * A book with `hooks` guards the project for as long as its task is open
 * (a write freeze, a check before anything destructive). An outcome task
 * finishes once its deliverable is in place, which would take the guard away.
 */
export function outcomeRenderGap(
  craftbook: Pick<TaskCraftbook, 'steps' | 'entryStepId' | 'contract' | 'hooks'>,
  spawnsCraftbook?: Pick<TaskCraftbook, 'steps'>,
): string | null {
  if (!craftbook.contract)
    return 'the book has no contract, so it states no outcome to hold the work to';
  if (contractGateChecks(craftbook.contract).length === 0) {
    return 'the book’s contract has no checked criteria, so nothing would gate the outcome';
  }
  if (craftbook.hooks?.length) {
    return 'the book guards the project until the person ends it, so it has no outcome to finish on';
  }
  const steps: Array<{ step: TaskCraftbookStep; entry: boolean }> = [
    ...craftbook.steps.map((step) => ({ step, entry: step.id === craftbook.entryStepId })),
    ...(spawnsCraftbook?.steps ?? []).map((step) => ({ step, entry: false })),
  ];
  for (const { step, entry } of steps) {
    if (isOwnerStep(step)) return `step "${step.id}" is done by the person`;
    if (step.runWhen) return `step "${step.id}" runs only under a condition`;
    if (step.branches?.length) return `step "${step.id}" routes on a script result`;
    if (step.gate && normalizeStepGate(step.gate).at === 'activation') {
      return `step "${step.id}" has an activation gate`;
    }
    if (!entry && step.onEnter) return `step "${step.id}" runs a script when it starts`;
    if (step.onExit) return `step "${step.id}" runs a script when it ends`;
  }
  return null;
}

export type OutcomeRenderResult =
  | { ok: true; craftbook: TaskCraftbook }
  | { ok: false; reason: string };

/**
 * Fold a task's book into one terminal step held to the book's contract.
 * The recipe's prompts become an advisory approach (or are left out with
 * `procedure: 'none'`), a fanout is done inline, and the original steps are
 * kept in `sourceSteps` so the tools they name stay callable. Never falls
 * back: a caller that asked for outcome on a book that cannot be rendered
 * gets the reason.
 */
export function renderCraftbookAsOutcome(
  craftbook: TaskCraftbook,
  opts: {
    spawnsCraftbook?: TaskCraftbook | undefined;
    options?: TaskStrategyOptions | undefined;
    now: string;
  },
): OutcomeRenderResult {
  const gap = outcomeRenderGap(craftbook, opts.spawnsCraftbook);
  if (gap) return { ok: false, reason: gap };
  const contract = craftbook.contract!;
  const entry = craftbook.steps.find((step) => step.id === craftbook.entryStepId);
  const primary = contract.deliverables.find((d) => deliverableRole(d) === 'primary');
  const producer = primary
    ? craftbook.steps[producerIndex(craftbook.steps, primary.path, primary.artifact === true)]
    : undefined;
  // Finishing rides on the primary deliverable, as it did for the step that
  // wrote it: a small model that does the work rarely calls the advance tool.
  const producerAdvance =
    producer?.advanceWhen &&
    primary &&
    normalizePath(producer.advanceWhen.file) === normalizePath(primary.path) &&
    (producer.advanceWhen.artifact === true) === (primary.artifact === true)
      ? (({ goto: _goto, ...rest }) => rest)(producer.advanceWhen)
      : undefined;
  const libraries = [
    ...new Set(
      [...craftbook.steps, ...(opts.spawnsCraftbook?.steps ?? [])].flatMap(
        (step) => step.libraries ?? [],
      ),
    ),
  ];
  const authoring =
    producer?.authoring ?? craftbook.steps.find((step) => step.authoring)?.authoring;
  // The same number of tries at the contract a stepwise run gets on its
  // terminal step: there, the plateau pause ends the loop on the fourth
  // identical rejection however many loop-backs reset the attempt count.
  // An eval arm that shows or hides the contract checks nothing: the turn
  // that ends with the primary deliverable written finishes the task.
  const contractMode = opts.options?.contract ?? 'enforced';
  const gate: StepGate | undefined =
    contractMode === 'enforced'
      ? {
          at: 'completion',
          checks: contractChecksForTask(contract),
          maxAttempts: GATE_DEFAULT_MAX_ATTEMPTS,
        }
      : undefined;
  const step: TaskCraftbookStep = {
    id: OUTCOME_STEP_ID,
    name: 'Deliver the outcome',
    description: contractMode === 'hidden' ? 'Deliver what the request asks for' : contract.goal,
    prompt: renderOutcomeStepPrompt(craftbook, opts.spawnsCraftbook, opts.options ?? {}),
    ...(entry?.suggestedRole ? { suggestedRole: entry.suggestedRole } : {}),
    ...(entry?.assignee ? { assignee: entry.assignee } : {}),
    ...(entry?.suggestedGezelId ? { suggestedGezelId: entry.suggestedGezelId } : {}),
    ...(entry?.retrieval ? { retrieval: entry.retrieval } : {}),
    ...(entry?.consumes ? { consumes: entry.consumes } : {}),
    ...(entry?.onEnter ? { onEnter: entry.onEnter } : {}),
    ...(authoring ? { authoring } : {}),
    ...(libraries.length ? { libraries } : {}),
    ...(producerAdvance ? { advanceWhen: producerAdvance } : {}),
    ...(gate ? { gate } : {}),
    ...(leavesProjectFolderAlone(craftbook, opts.spawnsCraftbook)
      ? { toolPolicy: { disallowBuiltinToolsets: ['workspace-fs-write'] } }
      : {}),
    terminal: true,
    createdAt: opts.now,
  };
  const spawnSteps = (opts.spawnsCraftbook?.steps ?? []).map((s) => ({ ...s, id: `each-${s.id}` }));
  const { spawn: _spawn, ...rest } = craftbook;
  return {
    ok: true,
    craftbook: {
      ...rest,
      steps: [step],
      entryStepId: OUTCOME_STEP_ID,
      renderedAs: 'outcome',
      sourceSteps: [...craftbook.steps, ...spawnSteps],
      updatedAt: opts.now,
    },
  };
}

/**
 * Whether the recipe never writes to the person's project folder: every step
 * withholds the workspace writers and every deliverable is in the artifacts
 * drawer. The one outcome step replaces those steps, so it has to keep the
 * limit they shared. Without it a month close, told to leave the folder as it
 * was, left `compute_totals.js` beside the ledger (2026-12-22).
 */
function leavesProjectFolderAlone(
  craftbook: TaskCraftbook,
  spawnsCraftbook: TaskCraftbook | undefined,
): boolean {
  return (
    (craftbook.contract?.deliverables ?? []).every((d) => d.artifact === true) &&
    [...craftbook.steps, ...(spawnsCraftbook?.steps ?? [])].every((step) =>
      step.toolPolicy?.disallowBuiltinToolsets?.includes('workspace-fs-write'),
    )
  );
}

function renderOutcomeStepPrompt(
  craftbook: TaskCraftbook,
  spawnsCraftbook: TaskCraftbook | undefined,
  options: TaskStrategyOptions,
): string {
  const contractMode = options.contract ?? 'enforced';
  const parts = [
    contractMode === 'enforced'
      ? 'Deliver the outcome the **Task contract** describes. You own all of it, in this one conversation, and you choose how to get there: work directly toward deliverables that meet the bar.'
      : contractMode === 'shown'
        ? 'Deliver the outcome the **Task contract** describes. You own all of it, in this one conversation, and you choose how to get there.'
        : 'Deliver what the request asks for. You own all of it, in this one conversation, and you choose how to get there.',
  ];
  if (options.subagents !== false) {
    parts.push(
      'When teammate tools (`consult_<role>`) are among your tools, you may hand a self-contained piece of the work to a teammate: say exactly which files to read and which to write. They work in this project and answer within your turn. You stay responsible for the deliverables, so check what they wrote.',
    );
  }
  parts.push(
    contractMode === 'enforced'
      ? 'When every deliverable is in place, call advance_task_step once. The runtime checks the contract and names anything unmet; fix exactly that and call it again.'
      : 'When the work is done, call advance_task_step once.',
  );
  if (options.procedure === 'none') return parts.join('\n\n');
  const listedBy =
    contractMode === 'hidden' ? 'the request asks for them' : 'the contract lists them';
  const recipe: string[] = [
    '#### Recommended approach (advisory)',
    `The recipe this outcome usually follows. Use what helps; reorder, merge or skip parts when you can reach the outcome more directly. Files it writes along the way are optional unless ${listedBy}. Where it says to advance a step, move on to the next part; advance the task only once, at the end.`,
  ];
  craftbook.steps.forEach((step, i) => {
    recipe.push(
      `##### ${i + 1}. ${step.name}\n\n${(step.prompt ?? step.description ?? '').trim()}`,
    );
    if (step.spawnFanout && craftbook.spawn && spawnsCraftbook) {
      const items = craftbook.spawn.itemsPath
        ? `the \`${craftbook.spawn.itemsPath}\` array in \`${craftbook.spawn.overFile}\``
        : `\`${craftbook.spawn.overFile}\``;
      const drawer = craftbook.spawn.overArtifact ? ' (artifacts drawer)' : '';
      const each = spawnsCraftbook.steps
        .map((child) => `- **${child.name}**: ${(child.prompt ?? child.description ?? '').trim()}`)
        .join('\n');
      recipe.push(
        `##### For each item in ${items}${drawer}\n\nThe recipe gives every item to its own worker here. Handle the items yourself (or hand them to teammates). Placeholders like \`{{name}}\` stand for the item's fields.\n\n${each}`,
      );
    }
  });
  return [...parts, recipe.join('\n\n')].join('\n\n');
}

/**
 * Index of the step that writes `path`: the last one that auto-advances on
 * it, gates on it, or names it in its procedure. -1 when none does.
 */
function producerIndex(steps: TaskCraftbookStep[], path: string, artifact: boolean): number {
  const target = normalizePath(path);
  const names = (file: string | undefined) => file !== undefined && normalizePath(file) === target;
  const score = (step: TaskCraftbookStep): number => {
    if (
      step.advanceWhen &&
      names(step.advanceWhen.file) &&
      (step.advanceWhen.artifact === true) === artifact
    ) {
      return 3;
    }
    const checks = step.gate ? normalizeStepGate(step.gate).checks : [];
    if (checks.some((check) => checkedFiles(check).some(names))) return 2;
    if ((step.prompt ?? '').includes(path)) return 1;
    return 0;
  };
  let best = -1;
  let bestScore = 0;
  steps.forEach((step, i) => {
    const s = score(step);
    if (s > 0 && s >= bestScore) {
      best = i;
      bestScore = s;
    }
  });
  return best;
}

/**
 * Add the book's contract to its terminal step's completion gate, so a
 * stepwise or generalist run is held to the bar an outcome run is. A failed
 * contract loops back to the step that writes the primary deliverable.
 * Only the terminal steps a successful run reaches are gated; escalation
 * exits, steps the person does themselves, and steps gated at activation are
 * left alone. No contract, or no checked criteria: unchanged.
 */
export function withTerminalContractGate(craftbook: TaskCraftbook): TaskCraftbook {
  if (!craftbook.contract || craftbook.renderedAs === 'outcome') return craftbook;
  const checks = contractChecksForTask(craftbook.contract);
  if (checks.length === 0) return craftbook;
  const terminalIds = new Set(finishingSteps(craftbook.steps).map((step) => step.id));
  const primary = craftbook.contract.deliverables.find((d) => deliverableRole(d) === 'primary');
  const producerAt = primary
    ? producerIndex(craftbook.steps, primary.path, primary.artifact === true)
    : -1;
  const producer = producerAt >= 0 ? craftbook.steps[producerAt] : undefined;
  let changed = false;
  const steps = craftbook.steps.map((step) => {
    if (!terminalIds.has(step.id) || isOwnerStep(step)) return step;
    if (!step.gate) {
      changed = true;
      const loopBack = producer && producer.id !== step.id ? { onReject: producer.id } : {};
      return { ...step, gate: { at: 'completion' as const, checks, ...loopBack } };
    }
    const gate = normalizeStepGate(step.gate);
    if (gate.at !== 'completion' || gate.legacy) return step;
    const present = new Set(gate.checks.map((check) => JSON.stringify(check)));
    const added = checks.filter((check) => !present.has(JSON.stringify(check)));
    if (added.length === 0) return step;
    changed = true;
    return { ...step, gate: { ...(step.gate as StepGate), checks: [...gate.checks, ...added] } };
  });
  return changed ? { ...craftbook, steps } : craftbook;
}

/**
 * Undo {@link withTerminalContractGate}, for a task's recipe that leaves the
 * task. The next launch adds the contract's checks again, for its own values;
 * left in place, the checks of this launch would hold every later run to its
 * files. A check the recipe's author wrote (in `source`, as this task was
 * launched with it) stays.
 */
export function withoutTerminalContractGate<S extends CraftbookStep>(
  steps: readonly S[],
  contract: CraftbookContract | undefined,
  source: readonly CraftbookStep[] = [],
): S[] {
  // A gate read back from disk has its keys in the schema's order.
  const keyOf = (check: GateCheck) => JSON.stringify(canonicalizeInvocation(check));
  const added = new Set(contract ? contractChecksForTask(contract).map(keyOf) : []);
  if (added.size === 0) return [...steps];
  return steps.map((step) => {
    if (!step.gate) return step;
    const gate = normalizeStepGate(step.gate);
    if (gate.at !== 'completion' || gate.legacy) return step;
    const authored = source.find((s) => s.id === step.id)?.gate;
    const own = new Set(authored ? normalizeStepGate(authored).checks.map(keyOf) : []);
    const checks = gate.checks.filter((check) => own.has(keyOf(check)) || !added.has(keyOf(check)));
    if (checks.length === gate.checks.length) return step;
    if (checks.length === 0 && gate.scripts.length === 0) {
      const { gate: _gate, ...rest } = step;
      return rest as S;
    }
    return { ...step, gate: { ...(step.gate as StepGate), checks } };
  });
}

/**
 * The terminal steps a run reaches when it succeeds: those some step routes to
 * by default (`next`, an auto-advance `goto`, a gate's `onApprove`, or array
 * order). An escalation exit such as `needs-user` is reached only by an
 * explicit jump; gating it would turn "stop and ask" into a pause for help.
 */
function finishingSteps(steps: readonly TaskCraftbookStep[]): TaskCraftbookStep[] {
  const terminals = steps.filter((step) => step.terminal);
  if (terminals.length === 0) return steps.slice(-1);
  const defaultTargets = new Set<string>();
  steps.forEach((step, i) => {
    if (step.terminal) return;
    if (step.next) defaultTargets.add(step.next);
    else if (!step.branches?.length && steps[i + 1]) defaultTargets.add(steps[i + 1]!.id);
    if (step.advanceWhen?.goto) defaultTargets.add(step.advanceWhen.goto);
    const approve = step.gate ? normalizeStepGate(step.gate).onApprove : undefined;
    if (approve) defaultTargets.add(approve);
  });
  const reached = terminals.filter((step) => defaultTargets.has(step.id));
  return reached.length > 0 ? reached : terminals;
}

function normalizePath(path: string): string {
  return path.trim().replace(/^\.\//, '').toLowerCase();
}
