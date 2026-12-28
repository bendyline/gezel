import {
  type Craftbook,
  type CraftbookStep,
  CraftbookStepSchema,
  type Task,
  type TaskCraftbookStep,
  interpolateStepsContext,
  restoreContextTokens,
  taskInterpolationContext,
  withoutTerminalContractGate,
} from '@bendyline/gezel';

export interface PlanFromTask {
  book: Craftbook;
  /**
   * Inputs the task's plan asks for and this one does not: their values are
   * written into steps that changed since the launch, so an answer to them
   * would do nothing.
   */
  droppedInputs: string[];
}

/**
 * The reusable plan inside a task: `source` is the plan the task was launched
 * from, or null for a task made step by step (or whose plan is gone).
 *
 * A launch writes the answers, the task's own folder and the contract's checks
 * into its copy of the steps. Kept as they are, a plan exported from a task
 * about cats is about cats for good, and its checks look in that task's folder.
 * So what nobody edited since the launch gets its `{{tokens}}` back from
 * `source`. Everything else is carried over whole: a list of fields here
 * dropped the scripts, inputs, tools, fan-out and goal the steps relied on.
 */
export function planFromTask(
  task: Task,
  source: Craftbook | null,
  identity: { id: string; name: string; now: string },
): PlanFromTask {
  const {
    steps: taskSteps,
    entryStepId: taskEntry,
    sourceSteps,
    renderedAs,
    renderedForTier: _renderedForTier,
    // Names a module of the repository its own book travels with.
    cliWorkflow: _cliWorkflow,
    ...rest
  } = task.craftbook;
  const context = taskInterpolationContext(task);

  // An outcome run folds the recipe into one step and sets the recipe aside,
  // with the fan-out's own steps after it.
  const folded = renderedAs === 'outcome' && taskSteps.length === 1 ? sourceSteps : undefined;
  const fanoutIds = new Set(source?.spawn?.steps.map((step) => `each-${step.id}`));
  const recipe = folded?.filter((step) => !fanoutIds.has(step.id)) ?? taskSteps;

  const authored = new Map(source?.steps.map((step) => [step.id, step]));
  const launched = (source?.steps ?? []).map(
    (step): TaskCraftbookStep => ({ ...step, createdAt: identity.now }),
  );
  interpolateStepsContext(launched, context);
  const steps = withoutTerminalContractGate(recipe, rest.contract, launched).map((step) =>
    asAuthored(CraftbookStepSchema.parse(step), authored.get(step.id), context),
  );

  const entryStepId = [taskEntry, source?.entryStepId].find((id) => steps.some((s) => s.id === id));
  const spawn = rest.spawn ?? (folded ? source?.spawn : undefined);
  const scripts = rest.scripts ?? source?.scripts;
  // Each item's own draft folder is filled in when the item starts.
  const spawnContext = Object.fromEntries(
    Object.entries(context).filter(([key]) => !key.startsWith('diffpack.')),
  );
  const book: Craftbook = {
    ...rest,
    // A task does not carry what decides whether a plan is offered at all.
    ...(source?.requirements ? { requirements: source.requirements } : {}),
    ...(source?.runModes ? { runModes: source.runModes } : {}),
    ...(source?.models ? { models: source.models } : {}),
    ...(source?.services ? { services: source.services } : {}),
    ...(scripts ? { scripts } : {}),
    ...(rest.contract
      ? { contract: restoreContextTokens(rest.contract, source?.contract, context) }
      : {}),
    ...(spawn ? { spawn: restoreContextTokens(spawn, source?.spawn, spawnContext) } : {}),
    id: identity.id,
    name: identity.name,
    version: '1.0.0',
    steps,
    entryStepId: entryStepId ?? steps[0]!.id,
    createdAt: identity.now,
    updatedAt: identity.now,
  };

  const properties = book.paramSchema?.properties;
  const inputs = properties && typeof properties === 'object' ? Object.keys(properties) : [];
  const used = tokensIn(book);
  const usedBySource = source ? tokensIn(source) : null;
  // An input its own plan never wrote into a step reaches the work another
  // way, through a script or the task's list of parameters.
  const droppedInputs = inputs.filter(
    (input) => !used.has(input) && (!usedBySource || usedBySource.has(input)),
  );
  if (droppedInputs.length > 0) {
    const paramSchema = withoutInputs(book.paramSchema!, droppedInputs);
    if (paramSchema) book.paramSchema = paramSchema;
    else delete book.paramSchema;
  }
  return { book, droppedInputs };
}

function asAuthored(
  step: CraftbookStep,
  authored: CraftbookStep | undefined,
  context: Record<string, string>,
): CraftbookStep {
  if (!authored) return step;
  const restored = restoreContextTokens(step, authored, context);
  // A run writes the gezel it picked into the step. The plan names a role, so
  // the next run picks its own.
  if (!authored.suggestedGezelId) delete restored.suggestedGezelId;
  if (!authored.assignee && restored.assignee?.kind === 'gezel') delete restored.assignee;
  // The launch adds this when an earlier run left the file behind.
  if (
    restored.advanceWhen?.requireChange === true &&
    authored.advanceWhen &&
    authored.advanceWhen.requireChange === undefined
  ) {
    const { requireChange: _requireChange, ...advanceWhen } = restored.advanceWhen;
    return { ...restored, advanceWhen };
  }
  return restored;
}

/** The names of every `{{token}}` in a plan, in the form a launch fills in. */
function tokensIn(value: unknown): Set<string> {
  return new Set(
    [...JSON.stringify(value).matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)].map((m) => m[1]!),
  );
}

type ParamSchema = NonNullable<Craftbook['paramSchema']>;

/** The schema without these inputs, or undefined when it has no others. */
function withoutInputs(schema: ParamSchema, dropped: string[]): ParamSchema | undefined {
  const gone = new Set(dropped);
  const properties = Object.fromEntries(
    Object.entries(schema.properties as Record<string, unknown>).filter(([key]) => !gone.has(key)),
  );
  if (Object.keys(properties).length === 0) return undefined;
  const { required, anyOf, ...rest } = schema;
  const needs = (branch: unknown): string[] => {
    const keys = (branch as { required?: unknown } | null)?.required;
    return Array.isArray(keys) ? keys : [];
  };
  return {
    ...rest,
    properties,
    ...(Array.isArray(required) ? { required: required.filter((key) => !gone.has(key)) } : {}),
    // "One of these" is answered for good once one of them is written in.
    ...(Array.isArray(anyOf) && !anyOf.some((branch) => needs(branch).some((key) => gone.has(key)))
      ? { anyOf }
      : {}),
  };
}
