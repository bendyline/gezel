import {
  type ModelRoute,
  type ModelTier,
  type OutcomeReviewMode,
  type TaskCraftbook,
  type TaskExecutionMode,
  type TaskReviewSetting,
  type TaskStrategy,
  type TaskStrategyOptions,
  type TaskStrategySetting,
  bookLightRouteFloor,
  bookRunsLight,
  createLogger,
  executionModeForStrategy,
  outcomeRenderGap,
  renderCraftbookAsOutcome,
  resolveOutcomeReview,
  withTerminalContractGate,
} from '@bendyline/gezel';
import { pinCraftbookOwner } from './craftbook-instantiation.js';

const log = createLogger('tasks');

/**
 * What the execution-mode resolver decided for a task. `ownerGezelId` is the
 * Generalist gezel to pin on every step of an auto-assigned generalist task;
 * absent when the caller pinned an owner (that gezel is the owner) or the
 * mode is stepwise. `strategy` is absent when it is just `mode`. The
 * remaining fields only feed the log marker the eval harness reads
 * (`generalist-mode resolved=…`).
 */
export interface ExecutionModeResolution {
  mode: TaskExecutionMode;
  strategy?: TaskStrategy;
  /** Options the strategy pick carries (a model measured on outcome without a recipe). */
  options?: TaskStrategyOptions;
  /**
   * What `auto` runs when an outcome pick cannot render for this book.
   * Absent: generalist, the fallback an install-wide outcome setting gets.
   */
  fallback?: TaskStrategy;
  /** `auto`'s source: the model's measured strategy, or the tier rule. */
  source?: 'model' | 'tier';
  ownerGezelId?: string;
  /** `config.taskReview`, for the review decision. */
  reviewSetting?: TaskReviewSetting;
  /** The review the owner's model was measured to gain from (`tuning.taskStrategy.review`). */
  measuredReview?: OutcomeReviewMode;
  setting?: string;
  providerName?: string;
  tier?: string;
  /**
   * Efficiency mode moves this whole task to a lighter model: set only for a
   * single-owner task whose every step is light (see `lightWork`).
   */
  modelRoute?: { provider: string; model: string; reason: string };
}

/** A task whose every step is light, and the floor its lighter model must clear. */
export interface LightWork {
  floor: ModelTier | null;
}

/**
 * Efficiency mode's pick for one owner running light work (a fanout child of
 * a one-owner host), or null to stay on the Default model. Wired by
 * task-creation.ts over `ChatManager.resolveEfficiencyRoute`.
 */
export type LightRouteResolver = (args: {
  projectId: string;
  gezelId?: string;
  nightShift?: boolean;
  floor: ModelTier | null;
}) => Promise<{ provider: string; model: string; reason: string } | null>;

/**
 * Turns the install settings (`config.taskStrategy`, `config.generalistMode`),
 * a per-invocation request, and the executing provider into the task's
 * strategy. Wired by `product-service.ts`; see `core/task-strategy.ts`. When
 * unset, an explicit request is honored as-is (no owner is minted) and `auto`
 * means stepwise. Errors are caught and treated as stepwise so a
 * misconfigured wiring never blocks task creation.
 */
export type ExecutionModeResolver = (args: {
  projectId: string;
  /** The caller's explicit owner, when the request pinned one. */
  assigneeGezelId?: string;
  nightShift?: boolean;
  requested: TaskStrategySetting;
  /**
   * Present when every step a model works on is light. The resolver reads
   * the strategy for the lighter model that will run the task, and returns
   * `modelRoute` when one owner runs it.
   */
  lightWork?: LightWork;
}) => Promise<ExecutionModeResolution>;

export interface ApplyExecutionModeArgs {
  projectId: string;
  ref: string;
  craftbook: TaskCraftbook;
  spawnsCraftbook?: TaskCraftbook | undefined;
  requested: TaskStrategySetting;
  /**
   * The caller named this task's strategy. An outcome render that cannot run
   * is then an error; under an install setting it falls back to generalist.
   */
  explicit?: boolean;
  strategyOptions?: TaskStrategyOptions | undefined;
  assigneeGezelId?: string;
  nightShift?: boolean;
  now: string;
}

export interface AppliedExecutionMode {
  mode: TaskExecutionMode;
  strategy: TaskStrategy;
  /** The options to stamp on the task: the request's over the pick's. */
  strategyOptions?: TaskStrategyOptions;
  craftbook: TaskCraftbook;
  spawnsCraftbook?: TaskCraftbook | undefined;
  /** Efficiency mode's lighter model for this whole task, stamped as `Task.modelRoute`. */
  modelRoute?: ModelRoute;
}

/**
 * Resolve a task's strategy and shape its book for it: an outcome task gets
 * the one-step outcome render, any other task with a contract gets the
 * contract on its terminal step. A generalist or outcome task then has its
 * owner pinned on every step of the main book and the spawn template, so no
 * specialist is recruited at any later activation. Callers run this BEFORE
 * activating the entry step (the render replaces it) and before the entry
 * step's role resolution (resolving the role first would mint a specialist
 * the pin then discards). A resolver failure resolves to stepwise, the
 * behavior every task had before generalist mode existed.
 */
export async function applyExecutionMode(
  resolver: ExecutionModeResolver | undefined,
  args: ApplyExecutionModeArgs,
): Promise<AppliedExecutionMode> {
  // Checked before resolving, so a refused request recruits no owner.
  if (args.explicit && args.requested === 'outcome') {
    const gap = outcomeRenderGap(args.craftbook, args.spawnsCraftbook);
    if (gap) throw new Error(`task ${args.ref} cannot run as an outcome: ${gap}`);
  }
  // Read from the book as authored: the outcome render folds the steps into
  // one and keeps their marks only in `sourceSteps`.
  const lightWork: LightWork | undefined = bookRunsLight(args.craftbook, args.spawnsCraftbook)
    ? { floor: bookLightRouteFloor(args.craftbook, args.spawnsCraftbook) }
    : undefined;
  let resolution: ExecutionModeResolution;
  try {
    resolution = resolver
      ? await resolver({
          projectId: args.projectId,
          requested: args.requested,
          ...(args.assigneeGezelId ? { assigneeGezelId: args.assigneeGezelId } : {}),
          ...(args.nightShift ? { nightShift: true } : {}),
          ...(lightWork ? { lightWork } : {}),
        })
      : {
          mode: args.requested === 'auto' ? 'stepwise' : executionModeForStrategy(args.requested),
          ...(args.requested === 'auto' ? {} : { strategy: args.requested }),
        };
  } catch (err) {
    log.warn(
      `[tasks] ${args.ref} execution-mode resolution failed; running stepwise:`,
      err instanceof Error ? err.message : err,
    );
    resolution = { mode: 'stepwise' };
  }
  let strategy: TaskStrategy = resolution.strategy ?? resolution.mode;
  const options: TaskStrategyOptions | undefined =
    resolution.options || args.strategyOptions
      ? { ...resolution.options, ...args.strategyOptions }
      : undefined;
  let craftbook = args.craftbook;
  let spawnsCraftbook = args.spawnsCraftbook;
  if (strategy === 'outcome') {
    const rendered = renderCraftbookAsOutcome(craftbook, {
      spawnsCraftbook,
      options,
      now: args.now,
    });
    if (rendered.ok) {
      craftbook = rendered.craftbook;
      spawnsCraftbook = undefined;
    } else if (args.explicit) {
      throw new Error(`task ${args.ref} cannot run as an outcome: ${rendered.reason}`);
    } else {
      strategy = resolution.fallback ?? 'generalist';
      // A plan someone wrote or a built-in job never has a contract, and the
      // nightly review logged this at every fresh start. Only a contract that
      // exists and cannot be used is worth a warning.
      const line = `[tasks] ${args.ref} runs ${strategy}: ${rendered.reason}`;
      if (args.craftbook.contract) log.warn(line);
      else log.info(line);
    }
  }
  if (strategy !== 'outcome' && (options?.contract ?? 'enforced') === 'enforced') {
    craftbook = withTerminalContractGate(craftbook);
    if (spawnsCraftbook) spawnsCraftbook = withTerminalContractGate(spawnsCraftbook);
  }
  // A request that names a review keeps it; otherwise the book, the model
  // and the install setting decide, after any fallback settled the strategy.
  const review =
    options?.review ??
    resolveOutcomeReview({
      setting: resolution.reviewSetting,
      strategy,
      contract: args.craftbook.contract,
      measured: resolution.measuredReview,
    });
  const strategyOptions =
    strategy === 'outcome'
      ? options || review
        ? { ...options, ...(review ? { review } : {}) }
        : undefined
      : options?.contract
        ? { contract: options.contract }
        : undefined;
  const mode = executionModeForStrategy(strategy);
  const owner =
    mode === 'generalist' ? (args.assigneeGezelId ?? resolution.ownerGezelId) : undefined;
  if (owner) {
    pinCraftbookOwner(craftbook.steps, owner);
    if (spawnsCraftbook) pinCraftbookOwner(spawnsCraftbook.steps, owner);
  }
  // A stepwise task (including a fallback from an outcome pick) moves step
  // by step at dispatch instead; one owner keeps one model for the run.
  const modelRoute: ModelRoute | undefined =
    mode === 'generalist' && resolution.modelRoute
      ? { ...resolution.modelRoute, at: args.now }
      : undefined;
  // Stable marker: the eval harness reads `resolved=`/`setting=`/`strategy=`
  // into its continuity facts. Keep the shape if you reword the rest.
  log.info(
    `[tasks] ${args.ref} generalist-mode resolved=${mode} setting=${resolution.setting ?? 'auto'} provider=${resolution.providerName ?? 'unknown'} tier=${resolution.tier ?? 'unknown'} requested=${args.requested}${owner ? ` owner=${owner}` : ''} strategy=${strategy}${resolution.source ? ` source=${resolution.source}` : ''}${strategyOptions?.procedure ? ` procedure=${strategyOptions.procedure}` : ''}${strategyOptions?.contract ? ` contract=${strategyOptions.contract}` : ''}${strategyOptions?.review ? ` review=${strategyOptions.review}` : ''}${modelRoute ? ` route=${modelRoute.provider}/${modelRoute.model}` : ''}`,
  );
  return {
    mode,
    strategy,
    ...(strategyOptions ? { strategyOptions } : {}),
    craftbook,
    ...(spawnsCraftbook ? { spawnsCraftbook } : {}),
    ...(modelRoute ? { modelRoute } : {}),
  };
}
