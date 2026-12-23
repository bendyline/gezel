import { createHash, randomUUID } from 'node:crypto';
import {
  type BookGateScriptFault,
  type ChatSessionSummary,
  type Craftbook,
  type CraftbookCategory,
  type CraftbookConnectorNeed,
  type CreateTaskRequest,
  DEFAULT_NIGHT_SHIFT_WINDOW,
  GATE_MAX_PROGRESS_ATTEMPTS,
  type GateAttemptRecord,
  type GateScriptRef,
  type GezelConfig,
  MAX_RESTART_RESUMES,
  type ModelRoute,
  type NewCraftbookStep,
  type NormalizedStepGate,
  OUTCOME_REVIEW_MAX_ROUNDS,
  OUTCOME_STEP_ID,
  type ScriptRef,
  type ScriptRun,
  type StepPosition,
  type Task,
  type TaskAssignee,
  type TaskCraftbook,
  type TaskCraftbookStep,
  type TaskExecutionMode,
  type TaskFanout,
  type TaskInputPreviewResponse,
  type TaskInputSource,
  type TaskNote,
  type TaskNoteAuthor,
  type TaskReassignment,
  type TaskReferences,
  type TaskStatus,
  type TaskStrategy,
  type TaskStrategySetting,
  type TaskVariation,
  type UpdateTaskRequest,
  type UpdateTaskStepRequest,
  applyGateRejection,
  applyStepPatch,
  assertCraftbookGraph,
  assignOwnerApprovalSteps,
  bookGateScriptFault,
  bookGateScriptFaultRemedy,
  bookLightRouteFloor,
  bookRunsLight,
  taskRef as buildTaskRef,
  createLogger,
  executionModeForStrategy,
  expandStepDeliverable,
  explicitStepJump,
  gateHandoffNoteText,
  hasReviewWaiting,
  isEngagementAllowed,
  isOutcomeTask,
  isScheduleHost,
  launchNeedsWaitingReview,
  missingReviewMessage,
  nightShiftDayKey,
  normalizeScriptRefs,
  normalizeStepGate,
  nowIso,
  parseTaskRef,
  planGuardrails,
  projectManagedWorkspaceWritable,
  reassignTaskSteps,
  removeStepAndCleanEdges,
  reorderStepsArray,
  requestedTaskStrategy,
  resolveNextStep,
  resolveSecurityPolicy,
  resolveSteps,
  runWhenVerdict,
  stampGateHandoff,
  stepEditsArtifacts,
  stepInsertionIndex,
  summarizePlanDocument,
  taskEffectiveStatus,
  taskNeedsWaitingReview,
  uniqueStepId,
  unmetConnectors,
  withEffectiveTaskStatuses,
} from '@bendyline/gezel';
import { collapseCraftbookForTier as collapseCraftbookPass } from '@bendyline/gezel';
import { PROJECT_OUTCOME_REVIEW_DIR_NAME } from '@bendyline/gezel/paths';
import { evaluateDeliverableGate } from '../chat/deliverable-gate.js';
import { KeptLocalData, taskArtifactFolder } from '../connectors/kept-local.js';
import type { DraftOverlayReader } from '../diffpack/draft-store.js';
import type { Store } from '../fs/store.js';
import { TaskWriteConflictError } from '../fs/task-files-store.js';
import type { HistoryManager } from '../history/manager.js';
import type { ScriptRunner } from '../scripts/runner.js';
import {
  assertCraftbookParamRequirements,
  craftbookParamDefaults,
  interpolateContext,
  interpolateContextDeep,
  interpolateLaunchRecipes,
  interpolateStepsContext,
  pinCraftbookOwner,
  resolveCraftbookParamDefaults,
  resolveRuntimeTokensInParams,
  snapshotCraftbookForTask,
  taskInterpolationContext,
} from './craftbook-instantiation.js';
import { nextCronFire, parseCron } from './cron.js';
import {
  type ExecutionModeResolver,
  type LightRouteResolver,
  applyExecutionMode,
} from './execution-mode.js';
import { carryFanoutLoopGateAttempts } from './fanout-revision.js';
import { gateDampingHash } from './gate-damping.js';
import {
  type DeliverableSurface,
  type EscalationStage,
  appendGateAttempt,
  buildPlateauDiagnosisNote,
  buildProgressExhaustionNote,
  buildProgressPreamble,
  buildStageOneNudge,
  buildStageTwoNudge,
  deliverableSurface,
  escalationDisabled,
  gateFailureSignature,
  gateRemaining,
  plateauScore,
  routesRejectionAway,
  stageForPlateau,
  withMissingDeliverableHint,
} from './gate-escalation.js';
import {
  type GateCheckOutcome,
  type GateWorkspaceReader,
  taskGivenText,
  taskSuppliedCitationPaths,
} from './gate-eval.js';
import { type StepGatedEvent, gateHistoryEvidence, recordStepGateOutcome } from './gate-history.js';
import {
  type CraftbookSampleReader,
  inputsHistoryDetails,
  planLaunchInputs,
  previewTaskInput,
  writeTaskWithInputs,
} from './inputs/resolve.js';
import type { InputStagingManager } from './inputs/staging.js';
import { resolveLaunchCraftbooks } from './launch-craftbooks.js';
import { ConnectorSetupRequiredError } from './launch-errors.js';
import type {
  ConnectorPrepHook,
  CurrentTurnStepReactivatedHook,
  GateScriptFaultHook,
  RequestRefResolver,
  RoleResolver,
  StepActivatedHook,
  TaskCreatedHook,
  TaskNeedsHelpHook,
  TaskNeedsHelpReason,
  TaskSettledHook,
  TaskStatusChangedHook,
} from './manager-hooks.js';
import { execNodeRunsInSandbox } from './node-runs-exec.js';
import { referencesHistoryDetails } from './references.js';
import {
  buildSpawnedChildTask,
  inheritedChildAssignee,
  instanceContextNoteText,
  snapshotSpawnCraftbook,
} from './spawn-child.js';
import {
  StepCompletionBlockedError,
  formatGateScriptDiagnostics,
} from './step-completion-errors.js';
import { type StepGateOutcome, evaluateStepGate, gateMessageFingerprint } from './step-gate.js';
export { StepCompletionBlockedError };
import { holdUnsatisfiableGate, pauseIfStepUnsatisfiable } from './policy-blocked-step.js';
import {
  bumpStepActivation,
  findBranchGoto,
  isOwnerStep,
  mainBookSource,
  shouldAutoAdvance,
  stepOwnerGezelId,
} from './step-runtime.js';
import { allActiveStepsBlockedByWorkspaceWrites } from './writes-off-deliverables.js';

export { mainBookSource, stepOwnerGezelId };

export type {
  ConnectorPrepHook,
  ConnectorPrepResult,
  CurrentTurnStepReactivatedHook,
  GateScriptFaultHook,
  RequestRefResolver,
  RoleResolver,
  StepActivatedHook,
  TaskCreatedHook,
  TaskNeedsHelpHook,
  TaskNeedsHelpReason,
  TaskSettledHook,
  TaskStatusChangedHook,
} from './manager-hooks.js';

const log = createLogger('tasks');

/**
 * Resolves a craftbook id to a runtime `Craftbook`. Implementation lives
 * in `service.ts` and bridges to the local Store + the `CatalogService`
 * — keeping the TaskManager itself catalog-unaware lets unit tests pass
 * a tiny stub.
 */
export interface CraftbookResolver {
  resolve(
    id: string,
    opts?: { version?: string; sourceId?: string; projectId?: string },
  ): Promise<{
    craftbook: Craftbook;
    sourceId: string;
    version?: string;
    /** The catalog shelf; unknown for project and local books. */
    category?: CraftbookCategory;
  } | null>;
}

/**
 * Completion must wait until the task and its ancestors are active.
 *
 * Keep the task metadata used by the HTTP response while sharing the
 * step-completion error contract used by every refused state transition.
 */
export class TaskNotActiveError extends StepCompletionBlockedError {
  readonly responseCode = 'TASK_NOT_ACTIVE' as const;

  constructor(
    readonly taskRef: string,
    readonly stepId: string,
    readonly effectiveStatus: TaskStatus,
  ) {
    super(
      `task ${taskRef}: cannot complete step "${stepId}" while its effective status is ${effectiveStatus}. A ${effectiveStatus} task takes no step completions; if the runtime paused it for help, record the blocker in a task note and end your turn rather than reactivating it.`,
      'task_not_active',
    );
  }
}

function describeAssignee(
  a: TaskAssignee,
  resolveGezelName: (id: string) => string | undefined,
): string {
  if (a.kind === 'user') return 'the user';
  return resolveGezelName(a.gezelId) ?? a.gezelId;
}

/** Who wrote or changed a task note, as History says it. */
function taskNoteActorName(author: TaskNoteAuthor): string {
  if (author.kind === 'gezel') return author.name;
  return author.kind === 'workflow' ? 'Gezel' : 'the user';
}

/**
 * The surface a step's gate rejection should speak to. Consults the gate
 * itself, not `advanceWhen` alone: a step can carry a gate without ever
 * declaring an `advanceWhen` deliverable, and reading only `advanceWhen`
 * classified every one of those as 'workspace' — which is how a task-note
 * script gate came to demand `replace_in_file`.
 *
 * `failedChecks` is this attempt's failing-check labels when the caller
 * has them — a step whose declarative deliverable passes while only a
 * script rejects must not be told to rewrite that deliverable.
 */
function stepDeliverableSurface(
  step: Pick<TaskCraftbookStep, 'advanceWhen' | 'gate'>,
  failedChecks?: readonly string[],
): DeliverableSurface {
  const gate = step.gate ? normalizeStepGate(step.gate) : undefined;
  return deliverableSurface({
    advanceWhen: step.advanceWhen,
    checks: gate?.checks as ReadonlyArray<Record<string, unknown>> | undefined,
    scripts: gate?.scripts,
    ...(failedChecks ? { failedChecks } : {}),
  });
}

export type { ExecutionModeResolution, ExecutionModeResolver } from './execution-mode.js';
export { ConnectorSetupRequiredError, CraftbookSetupRequiredError } from './launch-errors.js';

/**
 * The gezel a step is bound to on its OWN terms — an explicit assignee,
 * else the gezel its `suggestedRole` resolved into. Deliberately does not
 * consult the task-level assignee: this is the function that feeds it.
 *
 * Mirrors the precedence the handoff paths use (`onStepActivated` reads
 * the step binding, never the task assignee), so a derived task owner and
 * the gezel actually holding the step can't disagree.
 */
function stepOwnAssignee(
  craftbook: { steps: TaskCraftbookStep[] },
  stepId: string | undefined,
): TaskAssignee | null {
  if (!stepId) return null;
  const step = craftbook.steps.find((s) => s.id === stepId);
  if (!step) return null;
  if (step.assignee) return step.assignee;
  if (step.suggestedGezelId) return { kind: 'gezel', gezelId: step.suggestedGezelId };
  return null;
}

/**
 * Maximum number of steps that can auto-advance in a single
 * `completeStep` call chain. Protects against a script whose
 * `autoAdvanceOnSuccess` (or branch predicate) fires every time but
 * never converges — the task pauses when the cap trips.
 */
const STEP_CASCADE_CAP = 10;

/**
 * Attempts {@link TaskManager.mutateTask} makes before surfacing a revision
 * conflict. Each conflict means another write committed, so the bound only
 * trips under sustained contention on one task.
 */
const TASK_MUTATION_ATTEMPTS = 5;

/**
 * The pass a gate verdict was computed against: the step's activation and
 * the gate bookkeeping the verdict extends. When either moved while the gate
 * ran (a re-entry, a Keurmeester or Try-again budget reset, another
 * evaluation), the verdict's attempt count and trail describe a pass that no
 * longer exists.
 */
function gatePassKey(step: TaskCraftbookStep): string {
  const trail = step.gateAttemptHistory;
  return JSON.stringify([
    step.lastActivatedAt ?? null,
    step.gateAttempts ?? 0,
    step.gateProgressAttempts ?? 0,
    step.lastGateReject?.at ?? null,
    trail?.length ?? 0,
    trail?.at(-1)?.at ?? null,
  ]);
}

/** Fields {@link TaskManager.updateCraftbookMeta} patches; `null` clears. */
interface CraftbookMetaPatch {
  name?: string;
  description?: string | null;
  plan?: string | null;
  defaultAssignee?: TaskAssignee | null;
  entryStepId?: string;
}

export interface CompleteStepOpts {
  /** Bypass the step's completion gate (user-only affordance). */
  force?: boolean;
  /**
   * Who initiated the completion. `'gate'` marks runtime routing that is
   * itself a CONSEQUENCE of a gate decision — the guard must not re-fire
   * on it. `'auto'` marks onEnter-cascade advances (still gate-guarded).
   * `'sweep'` marks the idle-step supervisor's evidence-based retry —
   * gate-guarded, but it must not climb the escalation ladder (nobody is
   * resubmitting; the sweep is just re-checking a stale deliverable).
   */
  cause?: 'gate' | 'user' | 'model' | 'auto' | 'sweep';
}

type CompleteStepInternalOpts = CompleteStepOpts & {
  /** The create route will dispatch the returned current step itself. */
  suppressHandoff?: boolean;
};

export interface GateHoldInfo {
  /** The prescriptive rejection text for the working session. */
  message: string;
  /** Stable fingerprint of `message` for nudge dedup. */
  messageFingerprint: string;
  attempt: number;
  maxAttempts: number;
  /** True when the rejection budget is exhausted and the task paused. */
  paused: boolean;
  /** True when this is the damped replay of an earlier rejection. */
  cached: boolean;
  /** The gate runtime/configuration failed; no deliverable attempt was charged. */
  infrastructureError?: true;
  /**
   * The rejection cannot be repaired by any assignee under current policy
   * (a failing workspace-tree check while gezel workspace writes are off
   * for the project). No deliverable attempt was charged; the task paused
   * for a human decision instead of climbing the escalation ladder.
   */
  unsatisfiable?: true;
  /** Script-run identifiers and redacted log tails for gate infrastructure failures. */
  scriptRuns?: StepGateOutcome['runs'];
  /**
   * Present when completion was held by a lifecycle hook rather than the
   * step's declarative completion gate. Omission means the gate.
   */
  hook?: 'onExit';
  /** Per-check structured outcomes from the gate's declarative floor. */
  checkResults?: GateCheckOutcome[];
  /**
   * Plateau-escalation rung this hold was delivered at (1 targeted-edit,
   * 2 full-rewrite, 3 paused-with-diagnosis). Absent/0 = plain rejection.
   * When ≥1 the `message` IS the stage directive — deliver it raw.
   */
  escalationStage?: EscalationStage;
  /** An outcome review, rather than a failed check, held completion. */
  review?: 'self' | 'fresh';
}

/**
 * Runs an outcome task's review once its contract checks pass
 * (`strategyOptions.review`, decided at create by `resolveOutcomeReview`). `hold` keeps the step open with a message for
 * the owner; `pass` lets it finish. Wired by product-service, which owns the
 * chat handle a fresh reviewer needs.
 */
export type OutcomeReviewer = (args: {
  projectId: string;
  task: Task;
  step: TaskCraftbookStep;
  round: number;
  mode: 'self' | 'fresh';
}) => Promise<{ kind: 'hold'; message: string } | { kind: 'pass' }>;

/**
 * Sets aside the revision an outcome review led to and puts back the
 * deliverables as they stood before that review round, which had passed the
 * contract checks. `undo` puts the revision back. Refuses, changing nothing,
 * when it cannot restore faithfully. Wired by product-service.
 */
export type OutcomeReviewRestore = (args: {
  projectId: string;
  task: Task;
  round: number;
}) => Promise<
  { restored: string[]; removed: string[]; undo: () => Promise<void> } | { refused: string }
>;

export type CompleteStepOutcome =
  | { status: 'advanced'; task: Task }
  | { status: 'held'; task: Task; gate: GateHoldInfo };

export type StepEntranceOutcome = {
  status: 'ready' | 'advanced' | 'failed' | 'not-active';
  task: Task;
};

/** Thrown by the legacy `completeStep` wrapper when completion is held. */
export class GateRejectionError extends Error {
  constructor(
    readonly gate: GateHoldInfo,
    readonly task: Task,
  ) {
    super(
      `step completion held by ${gate.hook === 'onExit' ? 'onExit script failure' : 'gate'}: ${gate.message.split('\n')[0] ?? ''}`,
    );
    this.name = 'GateRejectionError';
  }
}

export class TaskManager {
  private onStepActivated?: StepActivatedHook;
  private onCurrentTurnStepReactivated?: CurrentTurnStepReactivatedHook;
  private onTaskCreated?: TaskCreatedHook;
  private onTaskSettled?: TaskSettledHook;
  private onTaskStatusChanged?: TaskStatusChangedHook;
  private onTaskNeedsHelp?: TaskNeedsHelpHook;
  private onGateScriptFault?: GateScriptFaultHook;
  private onConnectorPrep?: ConnectorPrepHook;
  private inputStaging?: InputStagingManager;
  private sampleReader?: CraftbookSampleReader;
  private readonly autoPreparedConnectorTypes = new Set<string>();
  private scriptRunner?: ScriptRunner;
  private craftbookResolver?: CraftbookResolver;
  private roleResolver?: RoleResolver;
  private executionModeResolver?: ExecutionModeResolver;
  private lightRouteResolver?: LightRouteResolver;
  private outcomeReviewer?: OutcomeReviewer;
  private outcomeReviewRestore?: OutcomeReviewRestore;
  private requestRefResolver?: RequestRefResolver;
  /**
   * Join concurrent replays of the same step transition. Local models can
   * retry an MCP call when its response is slow; without single-flight both
   * requests read the same active step and independently run gates, scripts,
   * recruitment, and handoff hooks before either write becomes visible.
   */
  private readonly inFlightStepCompletions = new Map<string, Promise<CompleteStepOutcome>>();

  constructor(
    private readonly store: Store,
    private readonly history?: HistoryManager,
  ) {}

  /**
   * Wake a project that was resting in `stable` because live work just
   * happened on it (a task created, resumed, reassigned, advanced to a
   * new step, or edited — anything that ISN'T closing/completing). Per
   * the lifecycle rule: any such op flips the project back to `active`.
   *
   * Deliberately ONLY touches `stable`. `readonly` / `inactive` are
   * explicit user pauses — a task edit must not silently override the
   * user's "I parked this project" choice. `stable` is the soft,
   * lifecycle-owned state, so it's ours to clear.
   */
  private async reactivateProject(projectId: string): Promise<void> {
    try {
      const project = await this.store.getProject(projectId);
      if (project?.status === 'stable') {
        await this.store.updateProject(projectId, { status: 'active' });
      }
    } catch (err) {
      log.error('[tasks] reactivateProject failed:', err);
    }
  }

  /**
   * A task just went terminal (complete/canceled). If the project is
   * otherwise live (`active`/unset) and has no remaining `active` tasks,
   * it has come to rest — mark it `stable` so the scheduler stops firing
   * "anything stuck?" check-ins at a finished project (the qwen3.6
   * "Space Shooter Arcade" spin: nagged a closed-and-verified project
   * until the model melted down). Reversible via {@link reactivateProject}.
   *
   * Leaves `readonly`/`inactive` alone (deliberate user pauses) and is a
   * no-op when any task is still `active` (the project still has work).
   *
   * Public (not just a `setStatus` hook) because the nudge scheduler
   * also calls it to self-heal projects stuck `active` with no active
   * tasks — see `TaskScheduler.maybeNudge`.
   */
  async maybeStabilizeProject(projectId: string, knownParentRef?: string): Promise<void> {
    try {
      const project = await this.store.getProject(projectId);
      const status = project?.status ?? 'active';
      if (status !== 'active') return;
      // A live parent is already proof that this project has unfinished work.
      // In large CLI batches the collection root is one of the oldest tasks;
      // finding it by walking newest-first history can take minutes.
      if (knownParentRef) {
        const parent = await this.getByRef(knownParentRef);
        if (
          parent?.projectId === projectId &&
          ['active', 'draft'].includes(taskEffectiveStatus(parent))
        )
          return;
      }
      // Task completion is frequent in bulk workflows: read only the tasks the
      // status index holds as active or draft, never the completed history.
      // A draft is pending work and blocks stabilization just like an active task.
      for (const status of ['active', 'draft'] as const) {
        for await (const task of this.store.iterateProjectTasksWithStatus(projectId, status)) {
          if (taskEffectiveStatus(await this.withEffectiveStatus(task)) === status) return;
        }
      }
      const { taskCount } = await this.store.projectTaskSummary(projectId);
      if (taskCount > 0) await this.store.updateProject(projectId, { status: 'stable' });
    } catch (err) {
      log.error('[tasks] maybeStabilizeProject failed:', err);
    }
  }

  /**
   * Inject the ScriptRunner after construction to avoid a circular
   * dependency at service boot time. Scripts attached to steps via
   * `onEnter` / `onExit` are only executed when this has been set.
   */
  setScriptRunner(runner: ScriptRunner): void {
    this.scriptRunner = runner;
  }

  /**
   * Inject a craftbook resolver. When unset, `create()` only accepts
   * inline `steps` — `craftbookId` lookups will fail with a clear
   * error. Tests that don't exercise the catalog can skip this.
   */
  setCraftbookResolver(resolver: CraftbookResolver): void {
    this.craftbookResolver = resolver;
  }

  /** Register the auto-handoff hook. Only one hook is supported. */
  setStepActivatedHook(fn: StepActivatedHook): void {
    this.onStepActivated = fn;
  }

  /** Register the current-turn gate-loop ownership hook. */
  setCurrentTurnStepReactivatedHook(fn: CurrentTurnStepReactivatedHook): void {
    this.onCurrentTurnStepReactivated = fn;
  }

  /**
   * Wire the Keurmeester supervision engine. Set by service.ts after
   * both exist (cycle avoidance, same as setScriptRunner). When set,
   * the completion gate consults it before pausing an exhausted step,
   * and step completions close its open intervention cases.
   */
  setKeurmeester(keurmeester: import('../keurmeester/manager.js').KeurmeesterManager): void {
    this.keurmeester = keurmeester;
  }
  private keurmeester?: import('../keurmeester/manager.js').KeurmeesterManager;

  /**
   * Resolves `knowledge://` citations for the `citationsResolve` gate. Set by
   * product-service once knowledge catalogs are mounted; without it those
   * citations are counted as unchecked URLs.
   */
  setKnowledgeCitationResolver(resolve: (uri: string) => Promise<boolean>): void {
    this.knowledgeCitationResolver = resolve;
  }
  private knowledgeCitationResolver?: (uri: string) => Promise<boolean>;

  /**
   * Wire the diffpack draft overlay. Set by service.ts after the
   * DiffpackManager exists (same cycle-avoidance as setKeurmeester). When a
   * task drafts a change proposal (`task.diffpackId`), its gates and
   * deliverable checks must judge the PROPOSED tree — drafted copies first,
   * live files as fallback, tombstoned paths as absent. Without this, a
   * drafting task's workspace-path gate reads the untouched real file:
   * it rejects a newly-created deliverable forever, and worse, approves a
   * stale original the draft has already rewritten.
   */
  setDraftReader(reader: DraftOverlayReader): void {
    this.draftReader = reader;
  }
  private draftReader?: DraftOverlayReader;

  /**
   * The workspace view a gate evaluates against for `task`. For ordinary
   * tasks this is the live workspace + artifacts drawer. For a drafting task
   * it is the draft overlay: `read`/`readBytes` resolve drafted content
   * first, and `list` is (workspace − proposed deletions) ∪ drafted paths.
   * Artifact methods are never overlaid — the artifacts drawer is real in
   * both modes. Public so the activation-gate hook in service.ts evaluates
   * against the same view as completion gates.
   */
  gateWorkspaceReader(
    projectId: string,
    task: Pick<Task, 'ref' | 'diffpackId'>,
  ): GateWorkspaceReader {
    const packId = task.diffpackId;
    const drafts = this.draftReader;
    if (packId && !drafts) {
      log.warn(
        `${task.ref} drafts diffpack ${packId} but no draft reader is wired — gates read the real workspace`,
      );
    }
    const overlay = packId && drafts ? { packId, drafts } : undefined;
    return {
      read: (f) =>
        overlay
          ? overlay.drafts.read(projectId, overlay.packId, f).catch(() => null)
          : this.store.readProjectWorkspaceFile(projectId, f).catch(() => null),
      list: async () => {
        const entries = await this.store.listProjectWorkspaceRecursive(projectId).catch(() => []);
        const files = entries.filter((e) => !e.isDirectory).map((e) => e.path);
        if (!overlay) return files;
        const [drafted, deletions] = await Promise.all([
          overlay.drafts.listDraftedPaths(projectId, overlay.packId).catch(() => [] as string[]),
          overlay.drafts.listDeletions(projectId, overlay.packId).catch(() => [] as string[]),
        ]);
        const deleted = new Set(deletions);
        const out = new Set(files.filter((f) => !deleted.has(f)));
        for (const path of drafted) out.add(path);
        return [...out];
      },
      // Byte reader for image-signature checks (fileCount.verifyImageBytes).
      readBytes: (f) =>
        overlay
          ? overlay.drafts.readBinary(projectId, overlay.packId, f).catch(() => null)
          : this.store.readProjectWorkspaceBinary(projectId, f).catch(() => null),
      readArtifact: (f) => this.store.readProjectArtifact(projectId, f).catch(() => null),
      readArtifactBytes: async (f) =>
        (await this.store.readProjectArtifactBinary(projectId, f).catch(() => null))?.data ?? null,
      listArtifacts: async () =>
        (await this.store.listProjectArtifactsRecursive(projectId).catch(() => []))
          .filter((e) => !e.isDirectory)
          .map((e) => e.path),
    };
  }
  /**
   * Per-(task, step) judge-call budget for `judge` gate checks — a
   * reject-loop must not burn frontier spend on every attempt. Reset
   * on gate approve.
   */
  private readonly judgeCallCounts = new Map<string, number>();

  /** Register the task-created hook (script install lives here). */
  setTaskCreatedHook(fn: TaskCreatedHook): void {
    this.onTaskCreated = fn;
  }

  setTaskSettledHook(fn: TaskSettledHook): void {
    this.onTaskSettled = fn;
  }

  setTaskStatusChangedHook(fn: TaskStatusChangedHook): void {
    this.onTaskStatusChanged = fn;
  }

  setTaskNeedsHelpHook(fn: TaskNeedsHelpHook): void {
    this.onTaskNeedsHelp = fn;
  }

  setGateScriptFaultHook(fn: GateScriptFaultHook): void {
    this.onGateScriptFault = fn;
  }

  /**
   * What a launcher needs before creating a task from a craftbook: its name
   * for the default title, the paramSchema its params and inputs resolve
   * against, and its catalog shelf when it has one. Null when the book does
   * not resolve for this project.
   */
  async describeCraftbook(
    projectId: string,
    craftbookId: string,
    opts: { version?: string; sourceId?: string } = {},
  ): Promise<{
    name: string;
    paramSchema: Craftbook['paramSchema'];
    category?: CraftbookCategory;
  } | null> {
    const resolved = await this.craftbookResolver?.resolve(craftbookId, { ...opts, projectId });
    if (!resolved) return null;
    return {
      name: resolved.craftbook.name,
      paramSchema: resolved.craftbook.paramSchema ?? {},
      ...(resolved.category ? { category: resolved.category } : {}),
    };
  }

  /**
   * A dry run of one input source, read with the same store, staging and
   * samples a launch uses. Null when the book does not resolve here.
   */
  async previewInput(
    projectId: string,
    args: { craftbookId: string; param: string; source: TaskInputSource; version?: string },
  ): Promise<TaskInputPreviewResponse | null> {
    const resolved = await this.craftbookResolver?.resolve(args.craftbookId, {
      ...(args.version ? { version: args.version } : {}),
      projectId,
    });
    if (!resolved) return null;
    const book = resolved.craftbook;
    return previewTaskInput(
      { store: this.store, staging: this.inputStaging, samples: this.sampleReader },
      {
        projectId,
        craftbookId: args.craftbookId,
        paramSchema: book.paramSchema ?? {},
        param: args.param,
        source: args.source,
        ...(book.samples ? { samples: book.samples } : {}),
        ...(book.version ? { version: book.version } : {}),
        ...(resolved.sourceId ? { sourceId: resolved.sourceId } : {}),
      },
    );
  }

  /** Where "from your computer" inputs are adopted from; unset → uploads are refused. */
  setInputStaging(staging: InputStagingManager): void {
    this.inputStaging = staging;
  }

  /** Where a book's samples are read from; unset → sample sources are refused. */
  setSampleReader(reader: CraftbookSampleReader): void {
    this.sampleReader = reader;
  }

  /**
   * Wire the connector-prep hook — pulls a craftbook's declared connector
   * data down before its first step runs. Unset = connector needs are
   * still enforced (a required, unbound connector fails the launch), but
   * nothing syncs.
   */
  setConnectorPrepHook(
    fn: ConnectorPrepHook,
    opts: { autoPreparedTypes?: readonly string[] } = {},
  ): void {
    this.onConnectorPrep = fn;
    this.autoPreparedConnectorTypes.clear();
    for (const typeId of opts.autoPreparedTypes ?? []) {
      this.autoPreparedConnectorTypes.add(typeId);
    }
  }

  /**
   * Fire the needs-help hook (fire-and-forget, errors logged). Public so
   * the scheduler's stalled-step escalation can report through the same
   * channel as the gate pauses.
   */
  async emitNeedsHelp(ctx: {
    projectId: string;
    task: Task;
    stepId?: string;
    reason: TaskNeedsHelpReason;
    detail: string;
  }): Promise<void> {
    // A stable line for anything reading the log after the fact: evals class
    // an unrecovered pause from it rather than burying it in "model-default".
    log.info(
      `[tasks] ${ctx.task.ref} paused for help (${ctx.reason})${ctx.stepId ? ` at step "${ctx.stepId}"` : ''}`,
    );
    if (!this.onTaskNeedsHelp) return;
    try {
      await this.onTaskNeedsHelp(ctx);
    } catch (err) {
      log.warn(
        `[tasks] needs-help hook failed for ${ctx.task.ref}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async emitGateScriptFault(ctx: {
    projectId: string;
    task: Task;
    fault: BookGateScriptFault;
  }): Promise<void> {
    if (!this.onGateScriptFault) return;
    try {
      await this.onGateScriptFault(ctx);
    } catch (err) {
      log.warn(
        `[tasks] gate-script-fault hook failed for ${ctx.task.ref}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async notifyTaskSettled(task: Task, outcome: 'complete' | 'canceled'): Promise<void> {
    if (!this.onTaskSettled) return;
    try {
      await this.onTaskSettled({ projectId: task.projectId, task, outcome });
    } catch (err) {
      log.warn(
        `[tasks] terminal hook failed for ${task.ref}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async notifyTaskStatusChanged(task: Task, previousStatus: TaskStatus): Promise<void> {
    if (!this.onTaskStatusChanged) return;
    try {
      await this.onTaskStatusChanged({ projectId: task.projectId, task, previousStatus });
    } catch (err) {
      log.error(`[tasks] status-changed hook failed for ${task.ref}:`, err);
    }
  }

  /**
   * Wire the role resolver — turns a step's `suggestedRole` into a
   * concrete gezel id at step-activation time. When unset, role-based
   * auto-assignment is a no-op (steps with `suggestedRole` but no
   * `suggestedGezelId` / `assignee` fall through to the task-level
   * assignee). `service.ts` calls this with a wrapper around
   * `ensureGezel`.
   */
  setRoleResolver(fn: RoleResolver): void {
    this.roleResolver = fn;
  }

  /** Wire the execution-mode resolver (generalist vs stepwise). See {@link ExecutionModeResolver}. */
  setExecutionModeResolver(fn: ExecutionModeResolver): void {
    this.executionModeResolver = fn;
  }

  /** Wire Efficiency mode's whole-task pick for fanout children. See {@link LightRouteResolver}. */
  setLightRouteResolver(fn: LightRouteResolver): void {
    this.lightRouteResolver = fn;
  }

  /**
   * The lighter model a fanout child runs on: its host's route while that
   * route was not handed back, else, for a one-owner child whose every step
   * is light, a fresh pick for its owner. A stepwise child moves step by
   * step at dispatch instead.
   */
  private async childModelRoute(
    parent: Task,
    craftbook: TaskCraftbook,
    assignee: TaskAssignee,
    now: string,
  ): Promise<ModelRoute | undefined> {
    if (parent.modelRoute && !parent.modelRoute.releasedAt) return parent.modelRoute;
    if (parent.modelRoute || parent.executionMode !== 'generalist') return undefined;
    if (!this.lightRouteResolver || !bookRunsLight(craftbook)) return undefined;
    try {
      const route = await this.lightRouteResolver({
        projectId: parent.projectId,
        ...(assignee.kind === 'gezel' ? { gezelId: assignee.gezelId } : {}),
        ...(parent.nightShift?.enabled ? { nightShift: true } : {}),
        floor: bookLightRouteFloor(craftbook),
      });
      return route ? { ...route, at: now } : undefined;
    } catch (err) {
      log.warn(
        `[tasks] efficiency route for a child of ${parent.ref} failed; it runs on the Default model:`,
        err instanceof Error ? err.message : err,
      );
      return undefined;
    }
  }

  /** Wire the outcome review. See {@link OutcomeReviewer}. */
  setOutcomeReviewer(fn: OutcomeReviewer): void {
    this.outcomeReviewer = fn;
  }

  /** Wire the fallback to the work from before a review. See {@link OutcomeReviewRestore}. */
  setOutcomeReviewRestore(fn: OutcomeReviewRestore): void {
    this.outcomeReviewRestore = fn;
  }

  /** Wire the request resolver that stamps `Task.requestRef`. See {@link RequestRefResolver}. */
  setRequestRefResolver(fn: RequestRefResolver): void {
    this.requestRefResolver = fn;
  }

  private async resolveRequestRef(
    task: Pick<Task, 'parentTaskRef' | 'launchSessionId' | 'createdAt'>,
  ): Promise<Task['requestRef']> {
    if (!this.requestRefResolver) return undefined;
    try {
      return await this.requestRefResolver(task);
    } catch (err) {
      log.warn('[tasks] request lookup failed:', err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  /**
   * Mutating helper: if the named step has `suggestedRole` set and no
   * higher-precedence assignment (`assignee.kind === 'gezel'` or
   * `suggestedGezelId`), resolve the role into a gezel id and stamp it
   * onto the step. Mutates the step in-place (the embedded craftbook
   * snapshot lives on the task and is rewritten by the caller).
   *
   * Resolution errors are logged + swallowed — a misconfigured resolver
   * leaves the step alone, which falls back to the task-level assignee.
   * Better than blocking step activation.
   */
  private async maybeResolveStepRole(
    craftbook: { steps: TaskCraftbookStep[] },
    stepId: string,
    projectId: string,
  ): Promise<void> {
    if (!this.roleResolver) return;
    const step = craftbook.steps.find((s) => s.id === stepId);
    if (!step || !step.suggestedRole) return;
    // Explicit override: caller already pinned an assignee (either via
    // step.assignee or step.suggestedGezelId). Respect it. An owner step is
    // pinned to the person; its role only says who would help them.
    if (step.assignee || step.suggestedGezelId) return;
    try {
      const resolved = await this.roleResolver(step.suggestedRole, projectId);
      if (resolved?.gezelId) {
        step.suggestedGezelId = resolved.gezelId;
        log.info(
          `[tasks] resolved step "${step.id}" suggestedRole="${step.suggestedRole}" → gezel ${resolved.gezelId}`,
        );
      }
    } catch (err) {
      log.warn(
        `[tasks] role resolution failed for step "${step.id}" role="${step.suggestedRole}":`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  /**
   * Resolve a just-activated step's role and persist the pick. This runs
   * after the transition committed, so it must never strand the step.
   *
   * A pick that no longer applies (someone pinned the step meanwhile, or the
   * task left it) returns the stored task so the caller sees the newer state.
   * Only when the write itself fails is the pick returned as `unsaved`: the
   * task carries it in memory, and the caller re-applies it to the dispatch
   * after any later re-read, so this handoff still reaches the resolved gezel.
   */
  private async resolveActivatedStepRole(
    projectId: string,
    task: Task,
    stepId: string,
  ): Promise<{ task: Task; unsavedGezelId?: string }> {
    // Resolve on a copy: `maybeResolveStepRole` writes into the step it is
    // handed, and the persisted mutation below must see the step unresolved.
    const scratch = {
      steps: task.craftbook.steps.map((s) => (s.id === stepId ? { ...s } : s)),
    };
    await this.maybeResolveStepRole(scratch, stepId, projectId);
    const resolved = scratch.steps.find((s) => s.id === stepId)?.suggestedGezelId;
    const before = task.craftbook.steps.find((s) => s.id === stepId)?.suggestedGezelId;
    if (!resolved || resolved === before) return { task };
    const withRole = (current: Task): Task => ({
      ...current,
      craftbook: {
        ...current.craftbook,
        steps: current.craftbook.steps.map((s) =>
          s.id === stepId ? { ...s, suggestedGezelId: resolved } : s,
        ),
      },
    });
    try {
      const result = await this.mutateTask(
        projectId,
        task.num,
        (current) => {
          const step = current.craftbook.steps.find((s) => s.id === stepId);
          if (current.activeStepId !== stepId || !step) return null;
          if (step.assignee || step.suggestedGezelId) return null;
          return withRole(current);
        },
        { initial: task },
      );
      return { task: result?.task ?? task };
    } catch (err) {
      log.warn(
        `[tasks] ${task.ref}: could not persist the gezel resolved for step "${stepId}":`,
        err instanceof Error ? err.message : err,
      );
      return { task: withRole(task), unsavedGezelId: resolved };
    }
  }

  // ── CRUD ─────────────────────────────────────────────────────────

  /** Refuses a reply batch when its project has no review waiting for one. */
  private async requireReviews(projectId: string) {
    const project = await this.store.getProject(projectId);
    const waiting = await hasReviewWaiting(project?.projectType?.id, () =>
      this.store.readProjectWorkspaceFile(projectId, 'feedback.json'),
    );
    if (!waiting) throw new Error(missingReviewMessage);
  }

  /**
   * `CreateTaskRequest` requires `description` (≥40 chars) at the MCP /
   * HTTP boundary — callers from Zod-parsed bodies always supply it.
   * We loosen the internal signature so service-level tests that
   * exercise task mechanics without caring about the description
   * requirement don't have to thread boilerplate through every scenario.
   */
  async create(
    projectId: string,
    input: Omit<CreateTaskRequest, 'description'> & { description?: string },
    extras?: {
      /**
       * Service-only provenance stamp (see `Task.origin`). Not part of
       * `CreateTaskRequest` on purpose — HTTP/MCP callers cannot forge it.
       */
      origin?: Task['origin'];
      /**
       * This task drafts a change proposal: its workspace-write tools re-root
       * at `artifacts/diffpacks/<task.num>/after/` and the project files are
       * never touched. Service-only for the same reason as `origin` — it is a
       * capability boundary, not something a prompt should be able to set.
       */
      draftsDiffpack?: boolean;
      /**
       * The reference list gathered for a book started from the get-go (see
       * `TaskLauncher`). Service-only: a caller that could set it could put
       * arbitrary text into every step's prompt.
       */
      references?: TaskReferences;
      /**
       * The person's message this task answers, when the caller just wrote
       * it (the composer's launch). Service-only like `origin`; otherwise
       * the request resolver derives it from the launching session.
       */
      requestRef?: Task['requestRef'];
      /**
       * Script hashes the owner already vouched for, carried from a schedule
       * host to its runs. The hashes, never `trustScripts`: a run launches the
       * book's current version, and re-hashing that would trust scripts
       * changed since the owner vouched for them.
       */
      trustedScriptHashes?: readonly string[];
      /**
       * The owner when nothing else names one: no assignee given and the
       * entry step resolved to nobody. A schedule host's gezel reaches its
       * runs this way, so it never overrides a step's role or the owner
       * generalist mode picks.
       */
      defaultAssignee?: TaskAssignee;
    },
  ): Promise<Task> {
    const project = await this.store.getProject(projectId);
    if (!project) throw new Error(`project ${projectId} not found`);
    if (launchNeedsWaitingReview(input.craftbookId) && input.status !== 'draft')
      await this.requireReviews(projectId);
    const num = await this.store.nextProjectTaskNum(projectId);
    const now = nowIso();
    // A draft is created inert — no entry-step activation, no role
    // resolution, no fanout, no handoff — until `activate()` runs it.
    const isDraft = input.status === 'draft';

    const { mainBook, mainBookSourceId, spawnBook, sources } = await resolveLaunchCraftbooks(
      { resolver: this.craftbookResolver, store: this.store },
      projectId,
      num,
      input,
    );

    let cron: Task['cron'];
    if (input.cron?.expression) {
      const schedule = parseCron(input.cron.expression);
      cron = {
        expression: input.cron.expression,
        nextTickAt: nextCronFire(schedule, new Date()).toISOString(),
        ...(input.cron.overlap ? { overlap: input.cron.overlap } : {}),
      };
    }

    if (input.fanout && !spawnBook) {
      throw new Error('fanout requires a spawn craftbook (spawnsCraftbookId or spawnsSteps)');
    }
    const fanout = input.fanout
      ? ({
          count: input.fanout.count,
          ...(input.fanout.variations ? { variations: input.fanout.variations } : {}),
        } satisfies TaskFanout)
      : undefined;

    const nightShift = input.nightShift?.enabled
      ? {
          enabled: true,
          ...(input.nightShift.onceADay ? { onceADay: true } : {}),
        }
      : undefined;

    let craftbook = snapshotCraftbookForTask(mainBook, now);
    // Land invocation params in the recipe itself, exactly like fanout
    // children do with their per-item context: `{{reviewId}}` in step
    // prompts and gate/advanceWhen file paths becomes concrete BEFORE
    // the snapshot is written, so gates and observable-progress see the
    // resolved paths. Unknown placeholders survive untouched; books
    // without `{{}}` are unaffected.
    const declaredCraftbookDefaults = craftbookParamDefaults(mainBook.paramSchema);
    const craftbookParamOverrides = { ...(input.craftbookParams ?? {}) };
    let effectiveCraftbookParams = {
      ...declaredCraftbookDefaults,
      ...craftbookParamOverrides,
    };
    // Connector prep runs BEFORE interpolation, which is the whole reason
    // it lives at launch rather than at step activation: the corpus paths
    // it resolves (`{{corpusScope}}`, a selected PR number) have to be
    // concrete before they are baked into step prompts and gate paths,
    // and interpolation happens exactly once, here.
    let connectorPrepNote: string | undefined;
    let checkout: Task['checkout'];
    if (!isDraft && mainBook.connectors && mainBook.connectors.length > 0) {
      const bound = new Set(
        ((await this.store.getProject(projectId).catch(() => null))?.connectors ?? [])
          .filter((b) => !b.disabled)
          .map((b) => b.type),
      );
      // Some native connectors need no new account/configuration and can be
      // provisioned by launch prep itself. GitHub Pulls is the motivating
      // case: the project is already GitHub-linked and the adapter reuses
      // that credential chain, so a setup dialog would add ceremony without
      // adding authority.
      for (const typeId of this.autoPreparedConnectorTypes) bound.add(typeId);
      const missing = unmetConnectors(mainBook.connectors, bound);
      if (missing.length > 0) {
        throw new ConnectorSetupRequiredError(input.craftbookId ?? mainBook.id, missing);
      }
      if (this.onConnectorPrep) {
        // A prep failure (auth, rate limit, posture) fails the launch —
        // better than creating a task whose first step reads an empty
        // corpus and reports the source as having nothing in it.
        const prep = await this.onConnectorPrep({
          projectId,
          craftbookId: input.craftbookId ?? mainBook.id,
          connectors: mainBook.connectors,
          params: effectiveCraftbookParams,
          taskNum: num,
        });
        Object.assign(craftbookParamOverrides, prep.params ?? {});
        effectiveCraftbookParams = {
          ...declaredCraftbookDefaults,
          ...craftbookParamOverrides,
        };
        connectorPrepNote = prep.note;
        // Only a checkout made for THIS task: its folder is named for `num`.
        if (prep.checkout?.ownerNum === num) checkout = prep.checkout;
      }
    }
    const artifactDir = `tasks/${num}`;
    // ── Delivery-mode resolution ───────────────────────────────────────
    // `extras.draftsDiffpack` (service callers — night fix, Boekwachter
    // routes) is absolute: it is a capability boundary owned by the caller
    // that knows the run's intent, and a request-level `deliveryMode:
    // 'edit'` never overrides it. A `diffpackCapable` book additionally
    // lets the INVOCATION elect drafting: explicitly (`'propose'`), or via
    // `'auto'` for runs nobody attends (night-shift/cron) and for
    // workspaces the crew holds no write grant for — where drafting is the
    // difference between a proposal in the morning and a hard write
    // failure. The book itself never knows the mode.
    const requestedDeliveryMode = input.deliveryMode ?? 'auto';
    if (
      requestedDeliveryMode === 'propose' &&
      !mainBook.diffpackCapable &&
      !extras?.draftsDiffpack
    ) {
      throw new Error(
        `craftbook "${mainBook.id}" is not diffpackCapable, so it cannot run in propose mode — its gates and prompts are not authored to evaluate through a draft overlay. Launch it with deliveryMode "edit" (or omit deliveryMode).`,
      );
    }
    const unattendedRun = Boolean(input.nightShift?.enabled || input.cron);
    const draftsDiffpack =
      Boolean(extras?.draftsDiffpack) ||
      (Boolean(mainBook.diffpackCapable) &&
        (requestedDeliveryMode === 'propose' ||
          (requestedDeliveryMode === 'auto' &&
            (unattendedRun || !projectManagedWorkspaceWritable(project)))));
    const runtimeCraftbookContext = {
      'task.num': String(num),
      'task.ref': buildTaskRef(projectId, num),
      'task.projectId': projectId,
      'task.dir': artifactDir,
      // Resolved for drafting tasks so older content that addresses the
      // pack folder keeps working. v2 mode-agnostic books must NOT use
      // these — their deliverables live at mode-neutral locations.
      ...(draftsDiffpack ? { 'diffpack.id': String(num), 'diffpack.dir': `diffpacks/${num}` } : {}),
    };
    // Inputs resolve here for the same reason connector prep does: the task
    // number is known and interpolation is just below. Nothing is written
    // until the task write commits the plan.
    const inputsPlan = await planLaunchInputs(
      { store: this.store, staging: this.inputStaging, samples: this.sampleReader },
      {
        projectId,
        num,
        book: mainBook,
        ...(mainBookSourceId ? { bookSourceId: mainBookSourceId } : {}),
        request: input,
        params: effectiveCraftbookParams,
      },
    );
    if (inputsPlan) Object.assign(craftbookParamOverrides, inputsPlan.params);
    Object.assign(
      craftbookParamOverrides,
      resolveRuntimeTokensInParams(craftbookParamOverrides, runtimeCraftbookContext),
    );
    effectiveCraftbookParams = {
      ...resolveCraftbookParamDefaults(
        declaredCraftbookDefaults,
        craftbookParamOverrides,
        runtimeCraftbookContext,
      ),
      ...craftbookParamOverrides,
    };
    assertCraftbookParamRequirements(
      input.craftbookId ?? mainBook.id,
      mainBook.paramSchema,
      effectiveCraftbookParams,
    );
    const craftbookInterpolationContext = {
      ...effectiveCraftbookParams,
      // Reserved runtime values win if a caller tries to spoof one as a
      // craftbook param. They are interpolation context, not invocation
      // params, so they are not persisted in `craftbookParams` below.
      ...runtimeCraftbookContext,
    };
    let spawnsCraftbook = spawnBook ? snapshotCraftbookForTask(spawnBook, now) : undefined;
    interpolateLaunchRecipes(craftbook, spawnsCraftbook, craftbookInterpolationContext);
    // A previous run may have left the same deliverable path behind. An
    // existence-only observable gate would then advance this brand-new task
    // before its assignee changed anything. Preserve explicit author intent
    // (`requireChange: true` or `false`), but make the safe behavior the
    // default whenever the snapshotted path already exists at create time.
    await Promise.all(
      craftbook.steps.map(async (step) => {
        const advanceWhen = step.advanceWhen;
        if (!advanceWhen || advanceWhen.requireChange !== undefined) return;
        const existing = await (advanceWhen.artifact
          ? this.store.readProjectArtifact(projectId, advanceWhen.file)
          : this.store.readProjectWorkspaceFile(projectId, advanceWhen.file)
        ).catch(() => null);
        if (existing !== null) {
          step.advanceWhen = { ...advanceWhen, requireChange: true };
        }
      }),
    );
    // A system job's step is a control surface the service runs itself; no
    // model ever takes it. Under `auto` the resolver still minted the
    // Generalist and pinned it on that step, and a pinned step is one the
    // stuck-step sweep re-drives and then pauses. The 1.26270 release
    // candidate paused the Boekwachter's indexing job 34 minutes after first
    // boot that way (2026-09-26).
    const requestedStrategy: TaskStrategySetting =
      extras?.origin?.kind === 'system-job' ? 'stepwise' : requestedTaskStrategy(input);
    // A draft resolves nothing yet (like roles) — `activate()` does, reading
    // an explicit request back off the stamp. Everything else resolves now.
    let strategy: TaskStrategy | undefined =
      isDraft && requestedStrategy !== 'auto' ? requestedStrategy : undefined;
    let executionMode: TaskExecutionMode | undefined = strategy
      ? executionModeForStrategy(strategy)
      : undefined;
    let strategyOptions =
      strategy === 'outcome' || input.strategyOptions?.contract ? input.strategyOptions : undefined;
    let modelRoute: ModelRoute | undefined;
    if (!isDraft) {
      const applied = await applyExecutionMode(this.executionModeResolver, {
        projectId,
        ref: buildTaskRef(projectId, num),
        craftbook,
        spawnsCraftbook,
        requested: requestedStrategy,
        explicit: requestedStrategy !== 'auto',
        strategyOptions: input.strategyOptions,
        ...(input.assignee?.kind === 'gezel' ? { assigneeGezelId: input.assignee.gezelId } : {}),
        ...(input.nightShift?.enabled ? { nightShift: true } : {}),
        now,
      });
      executionMode = applied.mode;
      strategy = applied.strategy;
      strategyOptions = applied.strategyOptions;
      craftbook = applied.craftbook;
      spawnsCraftbook = applied.spawnsCraftbook;
      modelRoute = applied.modelRoute;
    }
    const activeStepId = craftbook.entryStepId;
    if (!isDraft) {
      // First activation of the entry step → attemptCount 1.
      craftbook.steps = bumpStepActivation(craftbook.steps, activeStepId, now);

      // Resolve the entry step's `suggestedRole` (if any) into a concrete
      // gezel id BEFORE writing the task. Without this the very first
      // turn lands on whoever the task assignee is, which often doesn't
      // match the step's intended role (a Developer assigned to a
      // /review craftbook). See `RoleResolver` docs. A draft defers both
      // to `activate()`, so it sits truly inert until the user runs it.
      await this.maybeResolveStepRole(craftbook, activeStepId, projectId);
    }

    // No assignee named: mirror the entry step's binding, so the owner is
    // the gezel actually holding step 1 rather than an arbitrary roster
    // pick that every role-annotated step would override anyway. Only the
    // ENTRY step feeds this — re-pointing the owner at each step's
    // specialist as the task advances would churn the owner column for no
    // one's benefit. A draft resolved nothing above; `activate()` restamps.
    const assigneeAuto = input.assignee === undefined;
    const assignee: TaskAssignee = input.assignee ??
      stepOwnAssignee(craftbook, activeStepId) ??
      extras?.defaultAssignee ?? { kind: 'user' };

    const requestRef =
      extras?.requestRef ??
      (await this.resolveRequestRef({
        ...(input.parentTaskRef ? { parentTaskRef: input.parentTaskRef } : {}),
        ...(input.launchSessionId ? { launchSessionId: input.launchSessionId } : {}),
        createdAt: now,
      }));

    const task: Task = {
      projectId,
      num,
      ref: buildTaskRef(projectId, num),
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      ...(input.plan ? { plan: input.plan } : {}),
      ...(input.outcomes && input.outcomes.length > 0 ? { outcomes: input.outcomes } : {}),
      status: isDraft ? 'draft' : 'active',
      assignee,
      ...(assigneeAuto ? { assigneeAuto: true } : {}),
      ...(executionMode ? { executionMode } : {}),
      ...(strategy ? { strategy } : {}),
      ...(requestedStrategy !== 'auto' ? { requestedStrategy } : {}),
      ...(strategyOptions ? { strategyOptions } : {}),
      ...(modelRoute ? { modelRoute } : {}),
      craftbook,
      ...(input.trustScripts || extras?.trustedScriptHashes?.length
        ? {
            cliTrustedScriptHashes: [
              ...new Set([
                ...(extras?.trustedScriptHashes ?? []),
                ...(input.trustScripts
                  ? [
                      ...Object.values(craftbook.scripts ?? {}),
                      ...Object.values(spawnsCraftbook?.scripts ?? {}),
                    ].map((source) => createHash('sha256').update(source).digest('hex'))
                  : []),
              ]),
            ],
          }
        : {}),
      ...(spawnsCraftbook ? { spawnsCraftbook } : {}),
      ...(sources.length > 0 ? { sourceCraftbookIds: sources } : {}),
      ...(Object.keys(effectiveCraftbookParams).length > 0
        ? { craftbookParams: effectiveCraftbookParams }
        : {}),
      ...(inputsPlan ? { inputs: inputsPlan.records } : {}),
      ...(extras?.references ? { references: extras.references } : {}),
      ...(input.spawnsCraftbookParams && Object.keys(input.spawnsCraftbookParams).length > 0
        ? { spawnsCraftbookParams: input.spawnsCraftbookParams }
        : {}),
      ...(draftsDiffpack ? { diffpackId: String(num) } : {}),
      ...(checkout ? { checkout } : {}),
      activeStepId,
      ...(input.parentTaskRef ? { parentTaskRef: input.parentTaskRef } : {}),
      ...(input.launchSessionId ? { launchSessionId: input.launchSessionId } : {}),
      ...(requestRef ? { requestRef } : {}),
      artifactDir,
      ...(extras?.origin ? { origin: extras.origin } : {}),
      ...(cron ? { cron } : {}),
      ...(nightShift ? { nightShift } : {}),
      ...(fanout ? { fanout } : {}),
      ...(input.roleBasedNameOnlyMode !== undefined
        ? { roleBasedNameOnlyMode: input.roleBasedNameOnlyMode }
        : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: input.createdBy ?? { kind: 'user' },
    };

    // A manifest lists its input's file names, and a connection's name its
    // events and subjects. Noted first, so no step opens it unjudged.
    for (const record of Object.values(inputsPlan?.records ?? {})) {
      if (record.drawer !== 'artifacts') continue;
      const keptLocal = new KeptLocalData(this.store);
      const touched = keptLocal.areasTouching(await keptLocal.areas(projectId), record.path);
      await keptLocal.remember(
        projectId,
        [taskArtifactFolder(num), artifactDir],
        touched.map((area) => area.source),
      );
    }
    await writeTaskWithInputs(inputsPlan, () => this.store.createTask(task));
    // Pre-create the task's artifact folder so it shows in the artifacts
    // browser from minute one. Purely a UX affordance — `write_artifact`
    // mkdir -p's on its own — so a failure must never block the task.
    await this.store
      .createProjectArtifactFolder(projectId, artifactDir)
      .catch((err) => log.warn('[tasks] could not pre-create task artifact folder:', err));
    // New work on the project — wake it if it had gone stable.
    await this.reactivateProject(projectId);

    await this.history?.log({
      kind: 'task.created',
      projectId,
      ...(task.assignee.kind === 'gezel' ? { gezelId: task.assignee.gezelId } : {}),
      summary: `Created task ${task.ref} — "${task.title}"`,
      details: {
        ref: task.ref,
        title: task.title,
        status: task.status,
        steps: craftbook.steps.map((s) => ({ id: s.id, name: s.name })),
        assignee: task.assignee,
        ...(executionMode ? { executionMode } : {}),
        ...(strategy ? { strategy } : {}),
        ...(modelRoute
          ? { modelRoute: { provider: modelRoute.provider, model: modelRoute.model } }
          : {}),
        ...(spawnsCraftbook ? { spawnSteps: spawnsCraftbook.steps.length } : {}),
        ...(fanout ? { fanout: { count: fanout.count } } : {}),
        ...(sources.length > 0 ? { sourceCraftbookIds: sources } : {}),
        ...(task.inputs ? { inputs: inputsHistoryDetails(task.inputs) } : {}),
        ...(task.references ? { references: referencesHistoryDetails(task.references) } : {}),
      },
    });

    // Roster: assigning a gezel to a task pulls them onto the project.
    if (task.assignee.kind === 'gezel') {
      await this.store.addGezelToProject(projectId, task.assignee.gezelId, { source: 'task' });
    }

    // Record what the connector actually pulled down, so the first step's
    // assignee (and anyone auditing later) can see the corpus it is
    // reading and when it was fetched.
    if (connectorPrepNote) {
      await this.appendNote(projectId, num, {
        text: connectorPrepNote,
        author: { kind: 'workflow' },
        stepId: activeStepId,
      }).catch(() => {});
    }

    if (this.onTaskCreated) {
      try {
        await this.onTaskCreated({ projectId, task, sources });
      } catch (err) {
        log.error('[tasks] onTaskCreated hook failed:', err);
      }
    }

    let activatedTask = task;
    if (!isDraft && !fanout) {
      const entryStep = activatedTask.craftbook.steps.find((s) => s.id === activeStepId);
      if (entryStep) {
        const entrance = await this.runActivatedStepOnEnter(
          projectId,
          activatedTask,
          entryStep,
          0,
          true,
        );
        activatedTask = entrance.task;
        if (entrance.status === 'failed') {
          return this.withEffectiveStatus(activatedTask);
        }
      }
    }

    if (!isDraft && fanout && spawnsCraftbook) {
      const materialized = await this.materializeFanout(projectId, num);
      return materialized.parent;
    }

    // Entry steps never reach the activation hook (kickoff runs through
    // `dispatchTaskEntry`), so the unsatisfiable check has to happen here
    // too. Returning the paused task is what stops the dispatch: it
    // guards on `status === 'active'`.
    if (!isDraft && !fanout) {
      const entryStep = activatedTask.craftbook.steps.find(
        (s) => s.id === activatedTask.activeStepId,
      );
      if (
        entryStep &&
        (await pauseIfStepUnsatisfiable(this, this.store, projectId, activatedTask, entryStep))
      ) {
        return this.withEffectiveStatus({ ...activatedTask, status: 'paused' });
      }
    }
    return this.withEffectiveStatus(activatedTask);
  }

  async get(projectId: string, num: number): Promise<Task | null> {
    const task = await this.store.readTask(projectId, num);
    return task ? this.withEffectiveStatus(task) : null;
  }

  async getByRef(ref: string): Promise<Task | null> {
    const parsed = parseTaskRef(ref);
    if (!parsed) return null;
    return this.get(parsed.projectId, parsed.num);
  }

  async list(
    filter: {
      projectId?: string;
      status?: TaskStatus;
      assigneeGezelId?: string;
    } = {},
  ): Promise<Task[]> {
    let tasks: Task[];
    if (filter.status === 'active' || filter.status === 'draft') {
      // Ancestors can only mask a child with paused/complete/canceled, so the
      // tasks whose own status matches are the only candidates. The status
      // index names them: a scheduler asking for active work reads those, not
      // the project's whole history (132k tasks, 17-minute ticks: 2026-10-27).
      tasks = [];
      const source = filter.projectId
        ? this.store.iterateProjectTasksWithStatus(filter.projectId, filter.status)
        : this.store.iterateAllTasksWithStatus(filter.status);
      for await (const task of source) tasks.push(await this.withEffectiveStatus(task));
      if (!filter.projectId) tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } else {
      const stored = filter.projectId
        ? await this.store.listProjectTasks(filter.projectId)
        : await this.store.listAllTasks();
      tasks = withEffectiveTaskStatuses(stored);
    }
    return tasks.filter((t) => {
      if (filter.status && taskEffectiveStatus(t) !== filter.status) return false;
      if (filter.assigneeGezelId) {
        if (
          t.origin?.kind === 'system-job' &&
          t.origin.managedByGezelId === filter.assigneeGezelId
        ) {
          return true;
        }
        if (t.assignee.kind !== 'gezel') return false;
        if (t.assignee.gezelId !== filter.assigneeGezelId) return false;
      }
      return true;
    });
  }

  async update(projectId: string, num: number, patch: UpdateTaskRequest): Promise<Task> {
    return this.retryTaskMutation(() => this.updateOnce(projectId, num, patch));
  }

  private async updateOnce(
    projectId: string,
    num: number,
    patch: UpdateTaskRequest,
  ): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    if (task.origin?.kind === 'system-job' && patch.assignee !== undefined) {
      throw new Error(
        `task ${task.ref}: system jobs are managed by their designated owner and cannot be reassigned`,
      );
    }
    const changed: string[] = [];
    const now = nowIso();
    const next: Task = { ...task, updatedAt: now };
    let reassignment: TaskReassignment | undefined;
    if (patch.title !== undefined && patch.title !== task.title) {
      next.title = patch.title;
      changed.push('title');
    }
    if (patch.description !== undefined && patch.description !== task.description) {
      const trimmed = patch.description.trim();
      if (trimmed.length === 0) delete next.description;
      else next.description = patch.description;
      changed.push('description');
    }
    if (patch.plan !== undefined && patch.plan !== task.plan) {
      if (patch.plan === '') delete next.plan;
      else next.plan = patch.plan;
      changed.push('plan');
    }
    if (patch.outcomes !== undefined) {
      if (patch.outcomes === null || patch.outcomes.length === 0) {
        delete next.outcomes;
      } else {
        next.outcomes = patch.outcomes;
      }
      changed.push('outcomes');
    }
    if (patch.assignee !== undefined) {
      next.assignee = patch.assignee;
      // Pinned by hand — stop mirroring the entry step.
      delete next.assigneeAuto;
      changed.push('assignee');
      // The work moves with the task (core `reassignTaskSteps`).
      const moved = reassignTaskSteps(task, patch.assignee);
      if (moved.movedStepIds.length > 0) {
        reassignment = moved;
        next.craftbook = {
          ...task.craftbook,
          // Same pass, new owner: a fresh activation retires the previous
          // owner's session, while the setup and gate budget stay.
          steps: moved.activeMovedFrom
            ? bumpStepActivation(moved.steps, task.activeStepId!, now, {
                preserveGateBudget: true,
                keepSetup: true,
              })
            : moved.steps,
          updatedAt: now,
        };
      }
    }
    if (patch.cron !== undefined) {
      if (patch.cron === null) {
        delete next.cron;
      } else {
        const schedule = parseCron(patch.cron.expression);
        next.cron = {
          expression: patch.cron.expression,
          ...(task.cron?.lastTickAt ? { lastTickAt: task.cron.lastTickAt } : {}),
          nextTickAt: nextCronFire(schedule, new Date()).toISOString(),
          ...(patch.cron.overlap
            ? { overlap: patch.cron.overlap }
            : task.cron?.overlap
              ? { overlap: task.cron.overlap }
              : {}),
        };
      }
      changed.push('cron');
    }
    if (patch.nightShift !== undefined) {
      if (patch.nightShift === null || !patch.nightShift.enabled) {
        delete next.nightShift;
      } else {
        next.nightShift = {
          enabled: true,
          ...(patch.nightShift.onceADay ? { onceADay: true } : {}),
          // Preserve the run guard across edits so re-flagging mid-day
          // doesn't grant a fresh run.
          ...(task.nightShift?.lastRunDay ? { lastRunDay: task.nightShift.lastRunDay } : {}),
        };
      }
      changed.push('nightShift');
    }
    if (patch.fanout !== undefined) {
      if (patch.fanout === null) {
        delete next.fanout;
      } else if (task.fanout?.materializedAt) {
        throw new Error(
          `task ${task.ref}: fanout has already materialized (${task.fanout.materializedAt})`,
        );
      } else {
        next.fanout = {
          count: patch.fanout.count,
          ...(patch.fanout.variations ? { variations: patch.fanout.variations } : {}),
        };
      }
      changed.push('fanout');
    }
    if (patch.spawnsCraftbookParams !== undefined) {
      if (patch.spawnsCraftbookParams === null) {
        delete next.spawnsCraftbookParams;
      } else {
        next.spawnsCraftbookParams = patch.spawnsCraftbookParams;
      }
      changed.push('spawnsCraftbookParams');
    }
    if (changed.length === 0) return this.withEffectiveStatus(task);
    await this.store.writeTask(next);
    // Editing a task (retitle, re-plan, reassign, cron/fanout) is live
    // work that isn't closing/completing — wake a stable project.
    await this.reactivateProject(projectId);

    if (changed.includes('assignee')) {
      await this.history?.log({
        kind: 'task.assignee.changed',
        projectId,
        ...(next.assignee.kind === 'gezel' ? { gezelId: next.assignee.gezelId } : {}),
        summary: `Reassigned task ${next.ref}`,
        details: {
          ref: next.ref,
          assignee: next.assignee,
          previous: task.assignee,
          ...(reassignment ? { movedSteps: reassignment.movedStepIds } : {}),
        },
      });
      if (next.assignee.kind === 'gezel') {
        await this.store.addGezelToProject(projectId, next.assignee.gezelId, { source: 'task' });
      }
    }
    if (reassignment?.activeMovedFrom) await this.handActiveStepToNewOwner(task, next);
    const otherChanged = changed.filter((c) => c !== 'assignee');
    if (changed.includes('description')) {
      await this.history?.log({
        kind: 'task.about.updated',
        projectId,
        ...(next.assignee.kind === 'gezel' ? { gezelId: next.assignee.gezelId } : {}),
        summary: `Updated description on task ${next.ref}`,
        details: {
          ref: next.ref,
          length: (next.description ?? '').length,
        },
      });
    }
    const remainingChanged = otherChanged.filter((c) => c !== 'description');
    if (remainingChanged.length > 0) {
      await this.history?.log({
        kind: 'task.updated',
        projectId,
        summary: `Updated task ${next.ref} (${remainingChanged.join(', ')})`,
        details: { ref: next.ref, changed: remainingChanged, patch },
      });
    }
    return this.withEffectiveStatus(next);
  }

  /**
   * Start the active step again under the owner a reassignment gave it. The
   * write already bumped its activation, so the previous owner's session is
   * stale: the runner retires a turn it is still running, its task moves are
   * refused, and the activation hook withdraws the questions it left open
   * before handing the step on. A paused task waits: resuming dispatches the
   * step's owner, who is now the new one.
   */
  private async handActiveStepToNewOwner(before: Task, after: Task): Promise<void> {
    const newStep = after.craftbook.steps.find((s) => s.id === after.activeStepId);
    const priorStep = before.craftbook.steps.find((s) => s.id === before.activeStepId);
    if (!newStep || !priorStep || !this.onStepActivated) return;
    if ((await this.effectiveStatusFor(after)) !== 'active') return;
    log.info(
      `[tasks] ${after.ref}: step "${newStep.id}" reassigned to ${stepOwnerGezelId(after, newStep) ?? 'nobody'}; starting it again`,
    );
    try {
      await this.onStepActivated({
        projectId: after.projectId,
        task: after,
        newStep,
        // The prior owner is who the handoff comes from.
        completedStep: priorStep,
        kind: 'redispatch',
      });
    } catch (err) {
      log.error(`[tasks] reassignment hand-off failed for ${after.ref}:`, err);
    }
  }

  // ── Workflow ────────────────────────────────────────────────────

  async setStatus(projectId: string, num: number, status: TaskStatus): Promise<Task> {
    return this.retryTaskMutation(() => this.setStatusOnce(projectId, num, status));
  }

  private async setStatusOnce(projectId: string, num: number, status: TaskStatus): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    if (task.origin?.kind === 'system-job' && status !== 'active' && status !== 'paused') {
      throw new Error(`task ${task.ref}: system jobs can only be active or paused`);
    }
    // A draft is an authoring state, not a workflow transition: it is
    // either ACTIVATED (use `activate`, which kicks off the entry step) or
    // CANCELED. Nothing else may leave draft, and nothing may move back to it.
    if (task.status === 'draft' && status !== 'draft' && status !== 'canceled') {
      throw new Error(
        `task ${task.ref}: a draft must be activated (use activate), not set to ${status}`,
      );
    }
    if (status === 'draft' && task.status !== 'draft') {
      throw new Error(`task ${task.ref}: cannot move a ${task.status} task back to draft`);
    }
    if (task.status === status) {
      // No transition, but a re-close is still a stabilization
      // opportunity: a project can be stuck `active` with all-terminal
      // tasks (the original close raced, or predates the stable
      // lifecycle), and the unconditional early-return here meant a
      // voorman re-closing the task could never bring it to rest — the
      // meester kept nudging a finished project (wild-caught,
      // qwen3.6 "Space Shooter Arcade").
      if (status === 'complete' || status === 'canceled') {
        await this.maybeStabilizeProject(projectId);
      }
      return this.withEffectiveStatus(task);
    }
    const now = nowIso();
    let craftbook = task.craftbook;
    // Legacy task snapshots predate the create-time stale-deliverable guard.
    // On resume, protect the active step if its existence-only deliverable is
    // already present; otherwise the first post-resume turn can advance on
    // yesterday's unchanged file. Explicit `requireChange: false` remains an
    // author-controlled opt-out.
    if (task.status === 'paused' && status === 'active' && task.activeStepId) {
      const activeIndex = task.craftbook.steps.findIndex((step) => step.id === task.activeStepId);
      const activeStep = activeIndex >= 0 ? task.craftbook.steps[activeIndex] : undefined;
      const advanceWhen = activeStep?.advanceWhen;
      if (advanceWhen && advanceWhen.requireChange === undefined) {
        const existing = await (advanceWhen.artifact
          ? this.store.readProjectArtifact(projectId, advanceWhen.file)
          : this.store.readProjectWorkspaceFile(projectId, advanceWhen.file)
        ).catch(() => null);
        if (existing !== null) {
          const steps = [...task.craftbook.steps];
          steps[activeIndex] = {
            ...activeStep,
            advanceWhen: { ...advanceWhen, requireChange: true },
          };
          craftbook = { ...task.craftbook, steps, updatedAt: now };
        }
      }
    }
    const next: Task = { ...task, status, craftbook, updatedAt: now };
    await this.store.writeTask(next);
    // Drive the project lifecycle: closing/completing may bring the
    // project to rest; reopening/pausing is live work that wakes it.
    if (status === 'complete' || status === 'canceled') {
      await this.maybeStabilizeProject(projectId, task.parentTaskRef);
    } else {
      await this.reactivateProject(projectId);
    }
    await this.notifyTaskStatusChanged(next, task.status);
    await this.history?.log({
      kind: status === 'canceled' ? 'task.canceled' : 'task.status.changed',
      projectId,
      ...(task.assignee.kind === 'gezel' ? { gezelId: task.assignee.gezelId } : {}),
      summary: `Task ${next.ref} → ${status}`,
      details: { ref: next.ref, status, previous: task.status },
    });
    if (status === 'complete' || status === 'canceled') {
      await this.notifyTaskSettled(next, status);
    }
    return this.withEffectiveStatus(next);
  }

  /**
   * Activate a draft task: flip it to `active` and kick off its entry step
   * exactly as a freshly-created live task would — bump the entry step,
   * resolve its role, wake the project, and fire the auto-handoff hook.
   *
   * Refuses a non-draft task, and (unless `force`) a structurally-incomplete
   * plan — the same readiness warnings the UI surfaces — so a half-authored
   * plan can't silently start running. Tasks whose main craftbook came from
   * the catalog are exempt from the readiness check: the guardrails exist
   * for hand-authored plan drafts, and a curated book (steps, gates, and
   * verification authored in the template) would trip the "thin about /
   * few outcomes" heuristics on every launch.
   */
  async activate(projectId: string, num: number, opts: { force?: boolean } = {}): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    if (task.status !== 'draft') {
      throw new Error(`task ${task.ref}: only a draft can be activated (status is ${task.status})`);
    }
    if (taskNeedsWaitingReview(task)) await this.requireReviews(projectId);
    const curatedBook = task.sourceCraftbookIds?.some((s) => s.role === 'main') ?? false;
    if (!opts.force && !curatedBook) {
      const problems = planGuardrails(summarizePlanDocument(task));
      if (problems.length > 0) {
        throw new Error(
          `task ${task.ref} is not ready to activate: ${problems.join('; ')}. Fix these or activate with force.`,
        );
      }
    }
    const now = nowIso();
    const requested: TaskStrategySetting = task.strategy ?? task.executionMode ?? 'auto';
    const applied = await applyExecutionMode(this.executionModeResolver, {
      projectId,
      ref: task.ref,
      craftbook: task.craftbook,
      spawnsCraftbook: task.spawnsCraftbook,
      requested,
      explicit: requested !== 'auto',
      strategyOptions: task.strategyOptions,
      ...(!task.assigneeAuto && task.assignee.kind === 'gezel'
        ? { assigneeGezelId: task.assignee.gezelId }
        : {}),
      ...(task.nightShift?.enabled ? { nightShift: true } : {}),
      now,
    });
    const entry = applied.craftbook.entryStepId;
    const craftbook: TaskCraftbook = {
      ...applied.craftbook,
      steps: bumpStepActivation(applied.craftbook.steps, entry, now),
      updatedAt: now,
    };
    const {
      spawnsCraftbook: _priorSpawn,
      strategyOptions: _requestedOptions,
      ...withoutSpawn
    } = task;
    const next: Task = {
      ...withoutSpawn,
      ...(applied.spawnsCraftbook ? { spawnsCraftbook: applied.spawnsCraftbook } : {}),
      status: 'active',
      executionMode: applied.mode,
      strategy: applied.strategy,
      ...(requested !== 'auto' ? { requestedStrategy: requested } : {}),
      ...(applied.strategyOptions ? { strategyOptions: applied.strategyOptions } : {}),
      ...(applied.modelRoute ? { modelRoute: applied.modelRoute } : {}),
      craftbook,
      activeStepId: entry,
      updatedAt: now,
    };
    await this.maybeResolveStepRole(next.craftbook, entry, projectId);
    // A draft created without a named owner has been carrying an interim
    // `{kind:'user'}` assignee — the entry step's role only just resolved,
    // so this is the first point a real specialist exists to point at.
    if (next.assigneeAuto) {
      const derived = stepOwnAssignee(next.craftbook, entry);
      if (derived) next.assignee = derived;
    }
    await this.store.writeTask(next);
    await this.reactivateProject(projectId);
    await this.notifyTaskStatusChanged(next, task.status);
    await this.history?.log({
      kind: 'task.activated',
      projectId,
      ...(next.assignee.kind === 'gezel' ? { gezelId: next.assignee.gezelId } : {}),
      summary: `Activated draft task ${next.ref} — "${next.title}"`,
      details: { ref: next.ref, entryStepId: entry },
    });
    const entryStep = next.craftbook.steps.find((s) => s.id === entry);
    const entrance = entryStep
      ? await this.runActivatedStepOnEnter(projectId, next, entryStep, 0)
      : ({ status: 'ready', task: next } satisfies StepEntranceOutcome);
    if (entrance.status !== 'ready') return entrance.task;
    const preparedStep = entrance.task.craftbook.steps.find((s) => s.id === entry);
    if (preparedStep && this.onStepActivated) {
      try {
        await this.onStepActivated({
          projectId,
          task: entrance.task,
          newStep: preparedStep,
          completedStep: preparedStep,
        });
      } catch (err) {
        log.error('[tasks] onStepActivated hook failed on activate:', err);
      }
    }
    return entrance.task;
  }

  async setAssignee(projectId: string, num: number, assignee: TaskAssignee): Promise<Task> {
    return this.update(projectId, num, { assignee });
  }

  // The craftbook edits below share update()'s concurrency contract: each
  // reads, computes, and writes before any side effect, so a revision
  // conflict re-runs the whole edit against the fresh task.

  async addStep(
    projectId: string,
    num: number,
    input: NewCraftbookStep,
    pos?: StepPosition,
  ): Promise<Task> {
    return this.retryTaskMutation(() => this.addStepOnce(projectId, num, input, pos));
  }

  private async addStepOnce(
    projectId: string,
    num: number,
    input: NewCraftbookStep,
    pos?: StepPosition,
  ): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    // Map the full blueprint surface (incl. suggestedRole/advanceWhen/gate)
    // via the shared resolver, then mint a unique id against this task.
    // Deliverable expansion happens AFTER the mint — the expanded gate
    // loops back with `onReject: <id>`, so it must see the final id.
    const base = resolveSteps(assignOwnerApprovalSteps([input]))[0]!;
    const id = uniqueStepId(task.craftbook.steps, base.name, base.id);
    const expanded = input.deliverable
      ? expandStepDeliverable({ ...base, id }, input.deliverable)
      : { ...base, id };
    const newStep: TaskCraftbookStep = { ...expanded, createdAt: nowIso() };
    // create() interpolated the original recipe; late-added steps get the
    // same treatment (after deliverable expansion, so the expanded gate is
    // covered) or their `{{task.dir}}`/param tokens hard-fail at the gate.
    interpolateStepsContext([newStep], taskInterpolationContext(task));
    const steps = [...task.craftbook.steps];
    steps.splice(stepInsertionIndex(steps, pos), 0, newStep);
    assertCraftbookGraph({ steps, entryStepId: task.craftbook.entryStepId });
    const next: Task = {
      ...task,
      craftbook: { ...task.craftbook, steps, updatedAt: nowIso() },
      // If the parent had no active step yet, the first added step becomes
      // active so the task has something to track.
      ...(task.activeStepId ? {} : { activeStepId: id }),
      updatedAt: nowIso(),
    };
    await this.store.writeTask(next);
    // Adding a step is live work — wake a stable project.
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.step.added',
      projectId,
      summary: `Added step "${newStep.name}" to ${next.ref}`,
      details: { ref: next.ref, stepId: newStep.id, name: newStep.name },
    });
    return next;
  }

  /**
   * Patch a single step's mutable fields (`description`, `prompt`,
   * `consumes`, `assignee`, `suggestedGezelId`). `undefined` means "leave alone";
   * explicit `null` on the optional fields means "clear it." Returns
   * the updated task. Returns `null` when the step id doesn't exist.
   */
  async updateStep(
    projectId: string,
    num: number,
    stepId: string,
    patch: UpdateTaskStepRequest,
  ): Promise<Task | null> {
    return this.retryTaskMutation(() => this.updateStepOnce(projectId, num, stepId, patch));
  }

  private async updateStepOnce(
    projectId: string,
    num: number,
    stepId: string,
    patch: UpdateTaskStepRequest,
  ): Promise<Task | null> {
    const task = await this.requireTask(projectId, num);
    const idx = task.craftbook.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return null;
    const current = task.craftbook.steps[idx] as TaskCraftbookStep;
    // Interpolate the incoming fields only — untouched step text keeps
    // whatever create() (or a previous patch) resolved. `null` means
    // "clear" and passes through untouched.
    const ctx = taskInterpolationContext(task);
    const resolvedPatch: UpdateTaskStepRequest = {
      ...patch,
      ...(typeof patch.name === 'string' ? { name: interpolateContext(patch.name, ctx) } : {}),
      ...(typeof patch.description === 'string'
        ? { description: interpolateContext(patch.description, ctx) }
        : {}),
      ...(typeof patch.prompt === 'string'
        ? { prompt: interpolateContext(patch.prompt, ctx) }
        : {}),
      ...(patch.consumes ? { consumes: interpolateContextDeep(patch.consumes, ctx) } : {}),
      ...(patch.advanceWhen ? { advanceWhen: interpolateContextDeep(patch.advanceWhen, ctx) } : {}),
      ...(patch.gate ? { gate: interpolateContextDeep(patch.gate, ctx) } : {}),
      ...(patch.onEnter ? { onEnter: interpolateContextDeep(patch.onEnter, ctx) } : {}),
      ...(patch.onExit ? { onExit: interpolateContextDeep(patch.onExit, ctx) } : {}),
    };
    // Shared field-merge semantics (preserves lifecycle fields via the generic).
    const updated: TaskCraftbookStep = applyStepPatch(current, resolvedPatch);
    const steps = [...task.craftbook.steps];
    steps[idx] = updated;
    // Edits that touch edges must keep the graph resolvable.
    assertCraftbookGraph({ steps, entryStepId: task.craftbook.entryStepId });
    const next: Task = {
      ...task,
      craftbook: { ...task.craftbook, steps, updatedAt: nowIso() },
      updatedAt: nowIso(),
    };
    await this.store.writeTask(next);
    // Editing a step is live work — wake a stable project.
    await this.reactivateProject(projectId);
    const changedKeys = Object.keys(patch).filter(
      (k) => patch[k as keyof UpdateTaskStepRequest] !== undefined,
    );
    await this.history?.log({
      kind: 'task.step.updated',
      projectId,
      summary: `Updated step "${updated.name}" on ${next.ref} (${changedKeys.join(', ')})`,
      details: { ref: next.ref, stepId, fields: changedKeys },
    });
    return next;
  }

  /**
   * Remove a step from a task's embedded craftbook, cleaning any dangling
   * edges that pointed at it. Repoints `entryStepId`/`activeStepId` when
   * they referenced the removed step. Returns `null` when the step id
   * doesn't exist; throws when it's the last remaining step.
   */
  async removeStep(projectId: string, num: number, stepId: string): Promise<Task | null> {
    return this.retryTaskMutation(() => this.removeStepOnce(projectId, num, stepId));
  }

  private async removeStepOnce(
    projectId: string,
    num: number,
    stepId: string,
  ): Promise<Task | null> {
    const task = await this.requireTask(projectId, num);
    if (!task.craftbook.steps.some((s) => s.id === stepId)) return null;
    const removedName = task.craftbook.steps.find((s) => s.id === stepId)?.name ?? stepId;
    const steps = removeStepAndCleanEdges(task.craftbook.steps, stepId);
    const entryStepId =
      task.craftbook.entryStepId === stepId ? steps[0]!.id : task.craftbook.entryStepId;
    assertCraftbookGraph({ steps, entryStepId });
    const now = nowIso();
    const activeStepId = task.activeStepId === stepId ? entryStepId : task.activeStepId;
    const next: Task = {
      ...task,
      craftbook: { ...task.craftbook, steps, entryStepId, updatedAt: now },
      ...(activeStepId ? { activeStepId } : {}),
      updatedAt: now,
    };
    await this.store.writeTask(next);
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.step.removed',
      projectId,
      summary: `Removed step "${removedName}" from ${next.ref}`,
      details: { ref: next.ref, stepId },
    });
    return next;
  }

  /**
   * Reorder a task's embedded craftbook steps. `order` must be a
   * permutation of the existing step ids (throws otherwise). Lifecycle
   * fields and edges are preserved — only the array order changes.
   */
  async reorderSteps(projectId: string, num: number, order: string[]): Promise<Task> {
    return this.retryTaskMutation(() => this.reorderStepsOnce(projectId, num, order));
  }

  private async reorderStepsOnce(projectId: string, num: number, order: string[]): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    const steps = reorderStepsArray(task.craftbook.steps, order);
    assertCraftbookGraph({ steps, entryStepId: task.craftbook.entryStepId });
    const now = nowIso();
    const next: Task = {
      ...task,
      craftbook: { ...task.craftbook, steps, updatedAt: now },
      updatedAt: now,
    };
    await this.store.writeTask(next);
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.craftbook.reordered',
      projectId,
      summary: `Reordered steps on ${next.ref}`,
      details: { ref: next.ref, order },
    });
    return next;
  }

  /**
   * Patch the overall metadata of a task's embedded craftbook —
   * `name`/`description`/`plan`/`defaultAssignee` and the `entryStepId`.
   * `undefined` leaves a field untouched; `null` clears the nullable ones.
   */
  async updateCraftbookMeta(
    projectId: string,
    num: number,
    patch: CraftbookMetaPatch,
  ): Promise<Task> {
    return this.retryTaskMutation(() => this.updateCraftbookMetaOnce(projectId, num, patch));
  }

  private async updateCraftbookMetaOnce(
    projectId: string,
    num: number,
    patch: CraftbookMetaPatch,
  ): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    const cb: TaskCraftbook = { ...task.craftbook };
    if (patch.name !== undefined) cb.name = patch.name;
    if (patch.description !== undefined) {
      if (patch.description === null || patch.description === '') delete cb.description;
      else cb.description = patch.description;
    }
    if (patch.plan !== undefined) {
      if (patch.plan === null || patch.plan === '') delete cb.plan;
      else cb.plan = patch.plan;
    }
    if (patch.defaultAssignee !== undefined) {
      if (patch.defaultAssignee === null) delete cb.defaultAssignee;
      else cb.defaultAssignee = patch.defaultAssignee;
    }
    if (patch.entryStepId !== undefined && cb.steps.some((s) => s.id === patch.entryStepId)) {
      cb.entryStepId = patch.entryStepId;
    }
    assertCraftbookGraph(cb);
    const now = nowIso();
    cb.updatedAt = now;
    const next: Task = { ...task, craftbook: cb, updatedAt: now };
    await this.store.writeTask(next);
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.craftbook.updated',
      projectId,
      summary: `Updated plan details on ${next.ref}`,
      details: { ref: next.ref, fields: Object.keys(patch) },
    });
    return next;
  }

  /**
   * Replace a task's embedded craftbook wholesale from a runtime
   * `Craftbook` — the whole-document write path (`craftbook_write` on a
   * task target). Per-step lifecycle fields (`createdAt`, `attemptCount`,
   * gate bookkeeping…) are preserved for steps whose ids survive the
   * rewrite; `activeStepId` is re-pointed to the entry step when its
   * step vanished. The incoming book must already be graph-valid.
   */
  async replaceCraftbook(projectId: string, num: number, book: Craftbook): Promise<Task> {
    return this.retryTaskMutation(() => this.replaceCraftbookOnce(projectId, num, book));
  }

  private async replaceCraftbookOnce(
    projectId: string,
    num: number,
    book: Craftbook,
  ): Promise<Task> {
    const task = await this.requireTask(projectId, num);
    assertCraftbookGraph(book);
    const now = nowIso();
    const prior = new Map(task.craftbook.steps.map((s) => [s.id, s]));
    const steps: TaskCraftbookStep[] = book.steps.map((s) => {
      const existing = prior.get(s.id);
      return {
        ...s,
        createdAt: existing?.createdAt ?? now,
        ...(existing?.completedAt ? { completedAt: existing.completedAt } : {}),
        ...(existing?.attemptCount !== undefined ? { attemptCount: existing.attemptCount } : {}),
        ...(existing?.lastActivatedAt ? { lastActivatedAt: existing.lastActivatedAt } : {}),
        ...(existing?.gateAttempts !== undefined ? { gateAttempts: existing.gateAttempts } : {}),
        ...(existing?.lastGateReject ? { lastGateReject: existing.lastGateReject } : {}),
        ...(existing?.redriveCount !== undefined ? { redriveCount: existing.redriveCount } : {}),
        ...(existing?.lastRedriveAt ? { lastRedriveAt: existing.lastRedriveAt } : {}),
        ...(existing?.restartResumeCount !== undefined
          ? { restartResumeCount: existing.restartResumeCount }
          : {}),
        ...(existing?.lastRestartResumeAt
          ? { lastRestartResumeAt: existing.lastRestartResumeAt }
          : {}),
      };
    });
    const craftbook: TaskCraftbook = {
      id: book.id,
      name: book.name,
      ...(book.description ? { description: book.description } : {}),
      ...(book.version ? { version: book.version } : {}),
      ...(book.basedOn ? { basedOn: book.basedOn } : {}),
      ...(book.plan ? { plan: book.plan } : {}),
      ...(book.defaultAssignee ? { defaultAssignee: book.defaultAssignee } : {}),
      steps,
      entryStepId: book.entryStepId,
      ...(book.triggers ? { triggers: book.triggers } : {}),
      ...(book.hooks ? { hooks: book.hooks } : {}),
      ...(book.toolsets ? { toolsets: book.toolsets } : {}),
      ...(book.recommends ? { recommends: book.recommends } : {}),
      ...(book.connectors ? { connectors: book.connectors } : {}),
      ...(book.scripts ? { scripts: book.scripts } : {}),
      createdAt: task.craftbook.createdAt,
      updatedAt: now,
    };
    const activeStepId =
      task.activeStepId && steps.some((s) => s.id === task.activeStepId)
        ? task.activeStepId
        : book.entryStepId;
    const next: Task = { ...task, craftbook, activeStepId, updatedAt: now };
    await this.store.writeTask(next);
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.craftbook.updated',
      projectId,
      summary: `Replaced the craftbook on ${next.ref} (${steps.length} steps)`,
      details: { ref: next.ref, stepCount: steps.length },
    });
    return next;
  }

  /**
   * Record the lighter model Efficiency mode ran a light step on. Never
   * replaces a route that was handed back to the Default model.
   */
  async recordStepModelRoute(
    projectId: string,
    num: number,
    stepId: string,
    route: ModelRoute,
  ): Promise<void> {
    await this.mutateTask(projectId, num, (task) => {
      const idx = task.craftbook.steps.findIndex((s) => s.id === stepId);
      const step = idx >= 0 ? task.craftbook.steps[idx] : undefined;
      if (!step || step.modelRoute?.releasedAt) return null;
      if (step.modelRoute?.provider === route.provider && step.modelRoute.model === route.model) {
        return null;
      }
      const steps = [...task.craftbook.steps];
      steps[idx] = { ...step, modelRoute: route };
      return { ...task, craftbook: { ...task.craftbook, steps }, updatedAt: nowIso() };
    });
  }

  /**
   * Hand light work back to the Default model after its one try. With a
   * step, releases that step's route; without one, the whole task's route.
   * Returns false when nothing was routed or it was already released, so
   * the caller knows whether a fresh dispatch on the Default model is due.
   */
  async releaseModelRoute(
    projectId: string,
    num: number,
    opts: { stepId?: string; reason: string },
  ): Promise<boolean> {
    const at = nowIso();
    let released: ModelRoute | undefined;
    await this.mutateTask(projectId, num, (task) => {
      released = undefined;
      if (opts.stepId === undefined) {
        if (!task.modelRoute || task.modelRoute.releasedAt) return null;
        released = task.modelRoute;
        return {
          ...task,
          modelRoute: { ...task.modelRoute, releasedAt: at, releaseReason: opts.reason },
          updatedAt: at,
        };
      }
      const idx = task.craftbook.steps.findIndex((s) => s.id === opts.stepId);
      const step = idx >= 0 ? task.craftbook.steps[idx] : undefined;
      if (!step?.modelRoute || step.modelRoute.releasedAt) return null;
      released = step.modelRoute;
      const steps = [...task.craftbook.steps];
      steps[idx] = {
        ...step,
        modelRoute: { ...step.modelRoute, releasedAt: at, releaseReason: opts.reason },
      };
      return { ...task, craftbook: { ...task.craftbook, steps }, updatedAt: at };
    });
    const route = released as ModelRoute | undefined;
    if (!route) return false;
    const ref = buildTaskRef(projectId, num);
    const where = opts.stepId ? `${ref}/${opts.stepId}` : ref;
    log.info(
      `[tasks] ${where} efficiency route released from ${route.provider}/${route.model}: ${opts.reason}`,
    );
    await this.history
      ?.log({
        kind: 'task.route.released',
        projectId,
        summary: opts.stepId
          ? `Step ${opts.stepId} of ${ref} goes back to the Default model: ${opts.reason}`
          : `Task ${ref} goes back to the Default model: ${opts.reason}`,
        details: {
          ref,
          ...(opts.stepId ? { stepId: opts.stepId } : {}),
          provider: route.provider,
          model: route.model,
          reason: opts.reason,
        },
      })
      .catch((err) => log.warn(`[tasks] route-release history event failed: ${err}`));
    return true;
  }

  /**
   * D3 tier-collapse at handoff dispatch: render this task's embedded
   * craftbook for a TINY executor (merge to a ≤3-step gated chain) and
   * persist it. Returns the dispatched step's id mapped through the
   * collapse (its merge anchor), or null when nothing changed —
   * already rendered, kill switch, multi-assignee book, or the pass
   * failed open. Never throws into the dispatch path.
   */
  async collapseCraftbookForTier(
    projectId: string,
    num: number,
    opts: {
      tier: import('@bendyline/gezel').ModelTier;
      dispatchGezelId: string;
      dispatchStepId: string;
    },
  ): Promise<{ stepId: string } | null> {
    if (process.env.GEZEL_DISABLE_TIER_COLLAPSE === '1') return null;
    const now = nowIso();
    const pass: {
      skipped?: string;
      fromSteps: number;
      result?: { steps: TaskCraftbookStep[]; entryStepId: string; stepIdMap: Map<string, string> };
    } = { fromSteps: 0 };
    const collapse = await this.mutateExistingTask(projectId, num, (task) => {
      pass.skipped = undefined;
      if (task.craftbook.renderedForTier) return null;
      // Single-assignee guard: a tiny model relaying a multi-owner crew
      // book is out of scope for v1 — every step must resolve to the
      // dispatched gezel.
      const foreign = task.craftbook.steps.find(
        (step) => stepOwnerGezelId(task, step) !== opts.dispatchGezelId,
      );
      if (foreign) {
        pass.skipped = `step "${foreign.id}" is not owned by the dispatched gezel`;
        return null;
      }
      const result = collapseCraftbookPass(task.craftbook, { tier: opts.tier });
      if (!result.changed) {
        pass.skipped = result.skippedReason;
        return null;
      }
      pass.result = result;
      pass.fromSteps = task.craftbook.steps.length;
      const craftbook: TaskCraftbook = {
        ...task.craftbook,
        steps: result.steps,
        entryStepId: result.entryStepId,
        renderedForTier: opts.tier,
        updatedAt: now,
      };
      const activeStepId = task.activeStepId
        ? (result.stepIdMap.get(task.activeStepId) ?? result.entryStepId)
        : task.activeStepId;
      return { ...task, craftbook, activeStepId, updatedAt: now };
    });
    const task = collapse.task;
    if (!collapse.written || !pass.result) {
      if (pass.skipped) log.info(`[tasks] tier-collapse skipped for ${task.ref}: ${pass.skipped}`);
      return null;
    }
    const result = pass.result;
    const fromSteps = pass.fromSteps;
    log.info(
      `[tasks] tier-collapse rendered ${task.ref} for ${opts.tier}: ${fromSteps} → ${result.steps.length} steps`,
    );
    await this.history
      ?.log({
        kind: 'task.craftbook.tier-collapsed',
        projectId,
        gezelId: opts.dispatchGezelId,
        summary: `Rendered ${task.ref} craftbook for ${opts.tier} (${fromSteps} → ${result.steps.length} steps)`,
        details: {
          ref: task.ref,
          fromSteps,
          toSteps: result.steps.length,
          tier: opts.tier,
        },
      })
      .catch(() => {});
    return { stepId: result.stepIdMap.get(opts.dispatchStepId) ?? result.entryStepId };
  }

  async activateStep(projectId: string, num: number, stepId: string): Promise<Task> {
    const now = nowIso();
    const activation = await this.mutateExistingTask(projectId, num, (task) => {
      if (!task.craftbook.steps.some((s) => s.id === stepId)) {
        throw new Error(`task ${task.ref}: no step "${stepId}"`);
      }
      if (task.activeStepId === stepId) return null;
      return {
        ...task,
        craftbook: {
          ...task.craftbook,
          steps: bumpStepActivation(task.craftbook.steps, stepId, now),
          updatedAt: now,
        },
        activeStepId: stepId,
        updatedAt: now,
      };
    });
    if (!activation.written) return activation.task;
    const next = activation.task;
    const activatedStep = next.craftbook.steps.find((candidate) => candidate.id === stepId)!;
    // Re-activating a step is live work — wake a stable project.
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.step.activated',
      projectId,
      summary: `Activated step "${activatedStep.name}" on ${next.ref}`,
      details: { ref: next.ref, stepId },
    });
    return (await this.runActivatedStepOnEnter(projectId, next, activatedStep, 0)).task;
  }

  /**
   * Legacy completion surface: advances or THROWS {@link GateRejectionError}
   * when a completion gate holds the step. Callers that can render a
   * rejection (MCP tool, HTTP route, chat auto-advance) use
   * {@link completeStepChecked} instead — a caller that doesn't know about
   * gates must never mistake "held" for "advanced".
   */
  async completeStep(
    projectId: string,
    num: number,
    stepId: string,
    next?: string,
    opts?: CompleteStepOpts,
  ): Promise<Task> {
    const outcome = await this.completeStepChecked(projectId, num, stepId, next, opts);
    if (outcome.status === 'held') throw new GateRejectionError(outcome.gate, outcome.task);
    return outcome.task;
  }

  async completeStepChecked(
    projectId: string,
    num: number,
    stepId: string,
    next?: string,
    opts?: CompleteStepOpts,
  ): Promise<CompleteStepOutcome> {
    const key = `${projectId}\u0000${num}\u0000${stepId}`;
    const existing = this.inFlightStepCompletions.get(key);
    if (existing) {
      // Share an advance, never a rejection. A completion that arrives while
      // another is still being judged may follow a write the earlier one
      // never saw: a Codex turn fired `advance_task_step` beside a write
      // that failed, wrote the deliverable again and advanced again, and both
      // calls got the first verdict, "output.json not found" (2026-11-13). The
      // step then idled until the stall sweep paused the task. Judge it anew.
      const earlier = await existing.catch(() => null);
      if (earlier && earlier.status !== 'held') return earlier;
      return this.completeStepChecked(projectId, num, stepId, next, opts);
    }

    const pending = this.completeStepInternal(projectId, num, stepId, next, 0, opts ?? {});
    this.inFlightStepCompletions.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.inFlightStepCompletions.get(key) === pending) {
        this.inFlightStepCompletions.delete(key);
      }
    }
  }

  /**
   * Idle-time twin of `maybeAutoAdvanceOnObservableProgress` (chat/observable-progress.ts).
   * That hook only fires when the assignee actually FINISHES a turn — so a
   * step whose deliverable already clears `advanceWhen` but whose assignee
   * went idle without ever calling `advance_task_step` (turn parked on a
   * consultation, crashed before the hook, or simply stopped) sits forever.
   * The scheduler calls this on a stale step to advance it on the strength
   * of the deliverable alone, routing through the same `completeStepChecked`
   * machinery a model-driven advance would. Returns:
   *
   *   - `'advanced'`  — deliverable cleared `advanceWhen` AND the completion
   *      gate approved; the step moved on (the handoff for the next step
   *      already fired via the normal `onStepActivated` path).
   *   - `'held'`      — `advanceWhen` cleared but the completion gate
   *      rejected (a gate attempt was consumed, possibly pausing the task);
   *      the caller must NOT then re-drive — the gap is the deliverable's
   *      quality, not the assignee's silence.
   *   - `'not-ready'` — no qualifying deliverable yet; caller should
   *      re-drive the assignee.
   *
   * `requireChange` steps never auto-advance from idle: their gate needs a
   * write DURING the triggering turn, and there is none from a sweep.
   */
  async tryIdleAutoAdvance(
    projectId: string,
    num: number,
  ): Promise<'advanced' | 'held' | 'held-frozen' | 'not-ready'> {
    const task = await this.get(projectId, num).catch(() => null);
    if (!task || taskEffectiveStatus(task) !== 'active' || !task.activeStepId) {
      return 'not-ready';
    }
    const step = task.craftbook.steps.find((s) => s.id === task.activeStepId);
    const adv = step?.advanceWhen;
    if (!step || step.terminal || !adv || adv.requireChange) return 'not-ready';
    // A file existing is not the owner's approval.
    if (isOwnerStep(step)) return 'not-ready';

    const content = await (adv.artifact
      ? this.store.readProjectArtifact(projectId, adv.file)
      : this.store.readProjectWorkspaceFile(projectId, adv.file)
    ).catch(() => null);
    // `writes: []` — no turn drove this, so the presence/size/sniff floor is
    // all that can be judged (and `requireChange` is excluded above).
    const observed = evaluateDeliverableGate({ content, spec: adv, writes: [] });
    if (!observed.satisfied) return 'not-ready';

    const outcome = await this.completeStepChecked(projectId, num, step.id, adv.goto, {
      // 'sweep', not 'auto': nobody resubmitted anything — the supervisor
      // is re-checking a stale deliverable, so the escalation ladder must
      // not climb on these evaluations.
      cause: 'sweep',
    }).catch((err) => {
      log.error('[tasks] idle auto-advance failed:', err);
      return null;
    });
    if (!outcome) return 'not-ready';
    // Distinguish a fresh rejection (assignee just heard the verdict)
    // from a frozen replay (deliverable byte-identical to the last
    // reject) — the scheduler redrives on the latter instead of waiting
    // forever on a damper that will never move.
    if (outcome.status === 'held') return outcome.gate.cached ? 'held-frozen' : 'held';
    log.info(
      `[tasks] idle auto-advance: ${task.ref} step "${step.id}" deliverable satisfied ` +
        `(${observed.reason}) — advanced without a model turn`,
    );
    return 'advanced';
  }

  /**
   * Record that the supervisor re-poked a silently-stalled active step:
   * bump `redriveCount` and stamp `lastRedriveAt`. Returns the NEW count so
   * the scheduler can decide poke-again vs escalate. A no-op (returns the
   * current count) if the task/step moved on between the sweep's read and
   * this write — the next sweep re-evaluates from fresh state.
   */
  /**
   * Reset a step's recovery counters after an applied Keurmeester
   * intervention, so the revised step gets a real second chance instead
   * of instantly re-tripping the exhaustion triggers. `redriveCount`
   * set explicitly (the scheduler passes maxRedrives-1 — one more
   * re-drive, then pause for real); `clearGateAttempts` wipes the
   * completion-gate attempt count + last rejection; `clearRestartResumes`
   * wipes the restart-resume count, without which a step paused by that
   * budget re-pauses on the very next boot. A no-op when the task or step
   * moved on between the trigger's read and this write.
   */
  async resetStepRecoveryBudget(
    projectId: string,
    num: number,
    stepId: string,
    opts: { redriveCount?: number; clearGateAttempts?: boolean; clearRestartResumes?: boolean },
  ): Promise<void> {
    const at = nowIso();
    await this.mutateTask(projectId, num, (task) => {
      if (!task.craftbook.steps.some((s) => s.id === stepId)) return null;
      const steps = task.craftbook.steps.map((s) => {
        if (s.id !== stepId) return s;
        const next = { ...s };
        if (opts.redriveCount !== undefined) next.redriveCount = opts.redriveCount;
        if (opts.clearGateAttempts) {
          delete next.gateAttempts;
          delete next.lastGateReject;
          // Also drop the plateau trail: a fresh gate budget with a stale
          // trail would recompute stage 3 on the very next rejection and
          // instantly re-pause, defeating the "real second chance" the
          // applied consult earned.
          delete next.gateAttemptHistory;
        }
        if (opts.clearRestartResumes) {
          delete next.restartResumeCount;
          delete next.lastRestartResumeAt;
        }
        return next;
      });
      return {
        ...task,
        craftbook: { ...task.craftbook, steps, updatedAt: at },
        updatedAt: at,
      };
    });
  }

  /**
   * Count one boot rehydration of an active step, and stop the loop when
   * the step has burned its budget without ever finishing.
   *
   * Resuming a step the process died on is right the first few times — the
   * work was interrupted, not failed. But every resume re-prefills the
   * whole step context (48k tokens / ~10 minutes on a 27B in the case this
   * was written for), so a step that never survives a restart pays that on
   * every boot forever and nothing on the path remembers the last three
   * attempts died the same way. Past the budget the task pauses with a note
   * saying exactly that, which also stops the boot from re-running it.
   *
   * Returns `exhausted: true` when the caller should NOT resume.
   */
  async noteRestartResume(
    projectId: string,
    num: number,
    stepId: string,
  ): Promise<{ count: number; exhausted: boolean }> {
    const at = nowIso();
    const resume = { count: 0 };
    const result = await this.mutateTask(projectId, num, (current) => {
      const live = current.craftbook.steps.find((s) => s.id === stepId);
      if (current.activeStepId !== stepId || !live) return null;
      resume.count = (live.restartResumeCount ?? 0) + 1;
      return {
        ...current,
        craftbook: {
          ...current.craftbook,
          steps: current.craftbook.steps.map((s) =>
            s.id === stepId
              ? { ...s, restartResumeCount: resume.count, lastRestartResumeAt: at }
              : s,
          ),
          updatedAt: at,
        },
        updatedAt: at,
      };
    });
    if (!result?.written) return { count: 0, exhausted: false };
    const task = result.task;
    const step = task.craftbook.steps.find((s) => s.id === stepId)!;
    const count = resume.count;
    if (count <= MAX_RESTART_RESUMES) return { count, exhausted: false };

    const assignee = stepOwnerGezelId(task, step) ?? 'the assignee';
    await this.appendNote(projectId, num, {
      text: `# Step keeps being interrupted — paused for help

Step "${step.name}" (\`${step.id}\`) has been resumed ${count - 1}× after the app or service restarted, and has never finished. Each resume re-reads the whole step context before any new work happens, so this now costs a full model turn on every start with nothing to show for it.

Pausing so it stops re-running unattended. Check what ${assignee} has already written for this step — the work may be nearly done — then set the task active again, split the step smaller, or hand it to a model that can finish it inside one sitting.`,
      author: { kind: 'workflow' },
      stepId,
    }).catch(() => {});
    await this.setStatus(projectId, num, 'paused').catch(() => {});
    await this.emitNeedsHelp({
      projectId,
      task,
      stepId,
      reason: 'step_stalled',
      detail: `Step "${step.name}" was resumed ${count - 1}x after restarts without finishing.`,
    }).catch(() => {});
    await this.history
      ?.log({
        kind: 'task.step.stalled',
        projectId,
        gezelId: assignee,
        summary: `Paused ${task.ref}: step "${step.name}" never survived a restart (${count - 1} resumes)`,
        details: { ref: task.ref, stepId, restartResumes: count - 1 },
      })
      .catch(() => {});
    return { count, exhausted: true };
  }

  async recordStepRedrive(projectId: string, num: number, stepId: string): Promise<number> {
    const at = nowIso();
    const redrive = { count: 0 };
    const result = await this.mutateTask(projectId, num, (task) => {
      if (task.activeStepId !== stepId) return null;
      redrive.count = 0;
      const steps = task.craftbook.steps.map((s) => {
        if (s.id !== stepId) return s;
        redrive.count = (s.redriveCount ?? 0) + 1;
        return { ...s, redriveCount: redrive.count, lastRedriveAt: at };
      });
      return {
        ...task,
        craftbook: { ...task.craftbook, steps, updatedAt: at },
        updatedAt: at,
      };
    });
    return result?.written ? redrive.count : 0;
  }

  /**
   * Edge resolution order, in priority:
   *   1. explicit `next` arg ("jump" — user/model agency wins after all
   *      onExit scripts succeed)
   *   2. an approving completion-gate script's `goto`
   *   3. the completion gate's `onApprove`
   *   4. `step.terminal === true` → no further activation; mark complete
   *   5. `step.branches`: evaluate predicates against the LAST onExit
   *      ref's output, first match wins (`goto`) — legacy routing
   *   6. `step.next` → that step
   *   7. fallback: array index +1 (preserves linear behavior)
   *
   * A COMPLETION gate (see schemas/gate.ts) is evaluated before any of
   * this: a reject returns `held` without stamping `completedAt` — the
   * step stays active and the prescriptive message flows back to the
   * caller. `onExit` is the step's `finally`: it runs on every approved
   * completion (including jumps and terminal), never on a reject. A missing,
   * thrown, or non-OK exit script holds the step incomplete and pauses the
   * task before any edge is resolved.
   */
  private async completeStepInternal(
    projectId: string,
    num: number,
    stepId: string,
    nextArg: string | undefined,
    cascadeDepth: number,
    opts: CompleteStepInternalOpts,
  ): Promise<CompleteStepOutcome> {
    const task = await this.requireTask(projectId, num);
    const idx = task.craftbook.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) throw new Error(`task ${task.ref}: no step "${stepId}"`);
    const completedStep = task.craftbook.steps[idx]!;

    // Step completion is an idempotent transition. Local models can emit the
    // same `advance_task_step` call twice while consuming the first call's
    // tool result. Once the first call has moved the task forward, replaying
    // the stale call must not re-run the old gate/onExit hooks or bump the
    // successor's activation timestamp: TaskRunner keys the live successor
    // handoff by that timestamp and would otherwise cancel it as superseded.
    //
    // A real loop-back remains valid. `bumpStepActivation` clears the old
    // `completedAt` and makes the step active again, so it passes this guard.
    if (task.activeStepId !== stepId) {
      if (completedStep.completedAt) {
        log.info(
          `[tasks] duplicate completion ignored for ${task.ref} step "${stepId}" ` +
            `(active step: "${task.activeStepId ?? '(none)'}")`,
        );
        return { status: 'advanced', task };
      }
      throw new StepCompletionBlockedError(
        `task ${task.ref}: step "${stepId}" is not active ` +
          `(active step: "${task.activeStepId ?? '(none)'}")`,
        'step_not_active',
      );
    }

    const effectiveStatus = await this.effectiveStatusFor(task);
    if (effectiveStatus !== 'active') {
      throw new TaskNotActiveError(task.ref, stepId, effectiveStatus);
    }

    // ── Completion gate guard ─────────────────────────────────────────
    // Skipped when: no gate / activation-moment gate (the service hook
    // owns that), the user forced completion, or the runtime itself is
    // routing as a CONSEQUENCE of a gate decision (no re-fire).
    let gateOutcome: StepGateOutcome | null = null;
    let gateOnApprove: string | undefined;
    if (completedStep.gate && !opts.force && opts.cause !== 'gate') {
      const gate = normalizeStepGate(completedStep.gate);
      if (gate.at === 'completion') {
        const result = await this.runCompletionGate(
          projectId,
          task,
          completedStep,
          gate,
          opts.cause,
        );
        if (result.kind === 'held') {
          return { status: 'held', task: result.task, gate: result.info };
        }
        gateOutcome = result.outcome;
        gateOnApprove = gate.onApprove;
      }
    }

    if (!opts.force && opts.cause !== 'gate' && opts.cause !== 'user') {
      const review = await this.holdForOutcomeReview(projectId, task, completedStep);
      if (review) return review;
    }

    // ── onExit: the step's `finally` ──────────────────────────────────
    // Runs on every approved completion — jumps and terminal steps
    // included — in declared order. Every ref must succeed before the
    // transition is constructed; the LAST ref's output feeds the legacy
    // branch predicates below.
    let exitRun: ScriptRun | null = null;
    for (const ref of normalizeScriptRefs(completedStep.onExit)) {
      try {
        exitRun = await this.runStepScript(projectId, task, completedStep, 'exit', ref);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return this.holdForStepExitFailure(projectId, task, completedStep, ref, detail);
      }
      if (!exitRun) {
        return this.holdForStepExitFailure(
          projectId,
          task,
          completedStep,
          ref,
          'The script runner is unavailable or current engagement policy does not allow this script.',
        );
      }
      if (exitRun.status !== 'ok') {
        const detail = exitRun.error ?? `The script finished with status "${exitRun.status}".`;
        return this.holdForStepExitFailure(projectId, task, completedStep, ref, detail, exitRun);
      }
    }

    // Build completion state only after every exit hook succeeds. Keeping
    // this below the hook loop makes it structurally impossible for a
    // failed hook to stamp completion or activate an explicit jump target.
    const completedAt = nowIso();

    // Once-a-day night-shift task finishing a run: stamp the run day (the
    // window-start local date, so a single overnight window counts as one
    // run) so dispatch won't pick it up again until the next day. Stamped
    // on ANY step completion — the bundled oversight task is a single step
    // that loops back to itself, re-arming each day via this guard rather
    // than ever going terminal. Only read config in the rare path needed.
    let nightShiftDay: string | undefined;
    if (task.nightShift?.onceADay) {
      const cfg = await this.store.readConfig().catch(() => ({}) as GezelConfig);
      const window = cfg.nightShift?.window ?? DEFAULT_NIGHT_SHIFT_WINDOW;
      nightShiftDay = nightShiftDayKey(new Date(), window);
    }

    // Handoff payload from an approving gate script: persisted on the
    // task (the handoff seed prompt injects it) and noted on the next
    // step below (durable, readable via read_task_notes).
    const handoff = gateOutcome?.handoff;

    // Commit the state-machine transition BEFORE recruitment. Role resolution
    // may consult a catalog, touch the roster, or (under custom wiring) block;
    // none of that may leave the completed step looking active to an MCP retry.
    // If the process stops after this write, the durable task is still on the
    // correct next step and the runner's recovery sweep can pick it up.
    //
    // The transition is applied to the task as it stands NOW, not to the copy
    // read before the gate and exit scripts ran: a script holding `tasks.write`
    // may update this very task, and building from the stale read turned every
    // such completion into a revision conflict, so the step could never
    // advance. Concurrent edits are kept. Only a task that has left this
    // activation (paused, canceled, moved on, or re-entered) refuses it.
    const transition = {
      duplicate: false,
      terminating: false,
      newActive: undefined as string | undefined,
      finalSteps: [] as TaskCraftbookStep[],
    };
    const committed = await this.mutateExistingTask(projectId, num, (current) => {
      const live = current.craftbook.steps.find((s) => s.id === stepId);
      // Only a completion stamped on this same pass since this call read the
      // task counts as a concurrent duplicate. removeStep, replaceCraftbook
      // and tier collapse can re-point the task at a step without bumping it,
      // so an older pass's `completedAt` proves nothing about this one.
      transition.duplicate =
        current.activeStepId !== stepId &&
        live !== undefined &&
        live.completedAt !== undefined &&
        live.completedAt !== completedStep.completedAt &&
        live.lastActivatedAt === completedStep.lastActivatedAt;
      if (transition.duplicate) return null;
      if (
        !live ||
        current.activeStepId !== stepId ||
        current.status !== 'active' ||
        live.lastActivatedAt !== completedStep.lastActivatedAt
      ) {
        throw new TaskWriteConflictError(current.ref);
      }
      const steps = current.craftbook.steps;
      // Decide next active step: the shared precedence both hosts follow.
      const route = resolveNextStep({
        steps,
        currentId: stepId,
        ...(nextArg !== undefined ? { override: nextArg } : {}),
        ...(gateOutcome?.goto !== undefined ? { gateGoto: gateOutcome.goto } : {}),
        ...(gateOnApprove !== undefined ? { gateOnApprove } : {}),
        branchOutput: exitRun?.output,
      });
      if (route.kind === 'invalid' && explicitStepJump(nextArg) !== undefined)
        throw new Error(`task ${current.ref}: no step "${nextArg}" to activate`);
      const terminating = route.kind === 'terminate';
      const newActive = route.kind === 'terminate' ? undefined : route.to;
      const updatedSteps = steps.map((s) => (s.id === stepId ? { ...s, completedAt } : s));
      // Stamp the activation onto the newly-active step so loops expose
      // their re-entry count (build-loop's `evaluate → build`, etc.).
      const finalSteps =
        newActive && !terminating
          ? carryFanoutLoopGateAttempts(
              current,
              updatedSteps,
              bumpStepActivation(updatedSteps, newActive, completedAt),
              newActive,
            )
          : updatedSteps;
      Object.assign(transition, { terminating, newActive, finalSteps });
      const next: Task = {
        ...current,
        craftbook: { ...current.craftbook, steps: finalSteps, updatedAt: nowIso() },
        ...(newActive ? { activeStepId: newActive } : {}),
        ...(terminating ? { status: 'complete' as TaskStatus } : {}),
        ...(nightShiftDay && current.nightShift?.onceADay
          ? { nightShift: { ...current.nightShift, lastRunDay: nightShiftDay } }
          : {}),
        ...(handoff
          ? { lastGateHandoff: stampGateHandoff(stepId, newActive, handoff, nowIso()) }
          : {}),
        updatedAt: nowIso(),
      };
      if (terminating || !newActive) {
        delete (next as { activeStepId?: string }).activeStepId;
      }
      return next;
    });
    if (transition.duplicate) {
      log.info(
        `[tasks] duplicate completion ignored for ${task.ref} step "${stepId}" ` +
          `(active step: "${committed.task.activeStepId ?? '(none)'}")`,
      );
      return { status: 'advanced', task: committed.task };
    }
    const { terminating, newActive, finalSteps } = transition;
    let updated = committed.task;

    // A route that names no step used to be silently accepted here: the task
    // was written with an `activeStepId` matching nothing, so no handoff
    // fired, no gate ran, no auto-advance was possible, and the stuck-step
    // sweep returned at its `if (!step)` guard. Write-time validation now
    // rejects the shape (including inside `spawn.steps`, which was never
    // graph-checked at all); this makes any survivor from an older snapshot
    // loud instead of leaving a task that merely looks active forever.
    if (newActive && !terminating && !finalSteps.some((s) => s.id === newActive)) {
      log.error(
        `[tasks] ${task.ref}: step "${stepId}" routes to "${newActive}", which is not a step on this task (steps: ${finalSteps.map((s) => s.id).join(', ')}). The task will sit active on a step that does not exist — fix the craftbook's routing.`,
      );
    }

    // Resolve the newly-activated step's `suggestedRole` for the handoff, then
    // persist that enrichment separately. Production task routing uses a
    // deterministic template/static resolver, but the split also protects the
    // transition from slow or third-party resolver implementations.
    let unsavedGezelId: string | undefined;
    if (newActive && !terminating) {
      const role = await this.resolveActivatedStepRole(projectId, updated, newActive);
      updated = role.task;
      unsavedGezelId = role.unsavedGezelId;
    }
    // Terminal step closed the task → the project may have come to rest;
    // advancing to a new step is live work → keep/make it active.
    if (terminating) {
      await this.maybeStabilizeProject(projectId, task.parentTaskRef);
    } else {
      await this.reactivateProject(projectId);
    }
    const completedByGezelId = stepOwnerGezelId(updated, completedStep);
    await this.history?.log({
      kind: 'task.step.completed',
      projectId,
      ...(completedByGezelId ? { gezelId: completedByGezelId } : {}),
      summary: `Completed step "${completedStep.name}" on ${updated.ref}`,
      details: { ref: updated.ref, stepId, nextStepId: newActive ?? null },
    });
    // Close any open Keurmeester intervention case watching this step —
    // an advance after an applied consult is the "unblocked" outcome.
    this.keurmeester?.noteStepAdvanced(updated.ref, stepId);

    // Durable copy of the gate handoff on the receiving step's notes.
    if (handoff && newActive) {
      await this.appendNote(projectId, num, {
        text: gateHandoffNoteText(completedStep.name, handoff),
        author: { kind: 'workflow' },
        stepId: newActive,
      }).catch(() => {});
    }

    // If we set status to complete because the step was terminal, no
    // further activation work to do. The task lifecycle is over.
    if (terminating) {
      await this.history?.log({
        kind: 'task.status.changed',
        projectId,
        summary: `Task ${updated.ref} → complete`,
        details: { ref: updated.ref, status: 'complete', previous: task.status },
      });
      await this.notifyTaskStatusChanged(updated, task.status);
      await this.notifyTaskSettled(updated, 'complete');
      return { status: 'advanced', task: updated };
    }

    if (newActive && newActive !== task.activeStepId) {
      const newStep = updated.craftbook.steps.find((s) => s.id === newActive);
      await this.history?.log({
        kind: 'task.step.activated',
        projectId,
        summary: `Activated step "${newStep?.name ?? newActive}" on ${updated.ref}`,
        details: { ref: updated.ref, stepId: newActive },
      });

      // The role lookup may have read newer state. A task that already left
      // the step it just entered (a jump, a pause) must not run that step's
      // setup or hand it to anyone.
      if (updated.activeStepId !== newActive || updated.status !== 'active') {
        log.info(
          `[tasks] ${updated.ref} left step "${newActive}" before its handoff — not dispatching it`,
        );
        return { status: 'advanced', task: updated };
      }

      // A step that runs only when the owner asked for it is decided from
      // their recorded answer, before any hook or model turn. "Queue to
      // Bluesky (only when asked)" used to spend a two-minute turn finding
      // out nobody had asked.
      if (newStep?.runWhen && cascadeDepth + 1 <= STEP_CASCADE_CAP) {
        const questions = await this.store.listProjectQuestions(projectId).catch(() => []);
        const verdict = runWhenVerdict(newStep.runWhen, questions, updated.ref);
        if (!verdict.run) {
          await this.appendNote(projectId, num, {
            text: `Skipped "${newStep.name}": ${verdict.reason}.`,
            author: { kind: 'workflow' },
            stepId: newStep.id,
          }).catch(() => {});
          log.info(`[tasks] ${updated.ref} skipped "${newStep.id}" (runWhen): ${verdict.reason}`);
          return this.completeStepInternal(
            projectId,
            num,
            newStep.id,
            undefined,
            cascadeDepth + 1,
            { force: true, cause: 'auto' },
          );
        }
      }

      if (newStep) {
        const entrance = await this.runActivatedStepOnEnter(
          projectId,
          updated,
          newStep,
          cascadeDepth,
          opts.suppressHandoff,
        );
        if (entrance.status === 'failed' || entrance.status === 'advanced') {
          return { status: 'advanced', task: entrance.task };
        }
        const preparedTask = entrance.task;
        const storedStep = preparedTask.craftbook.steps.find((s) => s.id === newStep.id)!;
        // A role pick that could not be saved lives only in memory, and the
        // onEnter stamp may have re-read the task without it.
        const preparedStep =
          unsavedGezelId && !storedStep.assignee && !storedStep.suggestedGezelId
            ? { ...storedStep, suggestedGezelId: unsavedGezelId }
            : storedStep;
        if (opts.suppressHandoff) {
          return { status: 'advanced', task: preparedTask };
        }

        // No auto-advance → fire the handoff hook so a gezel picks up,
        // unless nobody could satisfy the step under current policy.
        if (
          await pauseIfStepUnsatisfiable(this, this.store, projectId, preparedTask, preparedStep)
        ) {
          return { status: 'advanced', task: { ...preparedTask, status: 'paused' } };
        }
        if (this.onStepActivated) {
          try {
            await this.onStepActivated({
              projectId,
              task: preparedTask,
              newStep: preparedStep,
              completedStep: completedStep as TaskCraftbookStep,
            });
          } catch (err) {
            log.error('[tasks] onStepActivated hook failed:', err);
          }
        }
        // The activation hook may itself advance the task (notably a
        // runtime-owned spawnFanout step). Return the durable post-hook
        // state so create-time callers do not dispatch a stale step.
        return {
          status: 'advanced',
          task: (await this.get(projectId, preparedTask.num)) ?? preparedTask,
        };
      }
    } else if (
      newActive &&
      updated.activeStepId === newActive &&
      (opts.cause === 'model' || opts.cause === 'auto')
    ) {
      // A step that routes to itself (`next` names its own id, as the
      // night-shift oversight re-arm does) was re-activated by the turn that
      // completed it. Hand that dispatch the fresh activation now, exactly as
      // a gate hold does, or the runner's stale sweep reads the new
      // `lastActivatedAt` as a superseding dispatch, cancels the turn while
      // it is still streaming its close, and re-runs the whole step (Opus
      // oversight, 2026-09-19).
      const newStep = updated.craftbook.steps.find((s) => s.id === newActive);
      if (newStep) {
        this.onCurrentTurnStepReactivated?.({
          projectId,
          task: updated,
          newStep,
          gatedStep: newStep,
          previousActivationAt: completedStep.lastActivatedAt,
        });
      }
    }
    return { status: 'advanced', task: updated };
  }

  /**
   * Append one `task.step.gated` history event per REAL gate evaluation
   * (approve or reject; damped byte-identical replays don't emit). The
   * details carry the per-book join key + failing check kinds — the raw
   * material for never-fires/always-holds calibration (aggregated by
   * `aggregateGateStats` in gate-telemetry.ts).
   */
  private async logStepGated(opts: StepGatedEvent): Promise<void> {
    await recordStepGateOutcome(this.store, this.history, opts);
  }

  /**
   * Record a rejection's bookkeeping on the step the gate judged, applied to
   * the task as it stands now so a gate script's own task edit survives.
   * Refuses with {@link TaskWriteConflictError} when the task left that pass
   * while the gate ran (paused, moved, re-entered, or its gate budget reset):
   * the verdict's attempt count and trail would overwrite the newer state,
   * and the pause it might trigger would undo a resume. Nothing is stamped,
   * the same 409 the transition gives a completion that lost its pass.
   */
  /**
   * The outcome review, once the contract checks have passed and while the
   * task has review rounds left. The round is charged before the review runs,
   * so a turn that resubmits while a reviewer is still reading cannot start a
   * second one. A review that fails to run lets the step finish: the
   * instrument must never be what stops the task.
   */
  private async holdForOutcomeReview(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
  ): Promise<CompleteStepOutcome | null> {
    const mode = task.strategyOptions?.review;
    if (!mode || !this.outcomeReviewer || !isOutcomeTask(task) || step.id !== OUTCOME_STEP_ID) {
      return null;
    }
    const round = (step.outcomeReviewRounds ?? 0) + 1;
    if (round > OUTCOME_REVIEW_MAX_ROUNDS) return null;
    let charged: Task;
    try {
      charged = await this.stampGatePass(projectId, task, step, nowIso(), (s) => ({
        ...s,
        outcomeReviewRounds: round,
      }));
    } catch (err) {
      if (err instanceof TaskWriteConflictError) return null;
      throw err;
    }
    const chargedStep = charged.craftbook.steps.find((s) => s.id === step.id) ?? step;
    const verdict = await this.outcomeReviewer({
      projectId,
      task: charged,
      step: chargedStep,
      round,
      mode,
    }).catch((err: unknown) => {
      log.warn(
        `[tasks] ${task.ref} outcome review round ${round} failed to run: ${err instanceof Error ? err.message : err}`,
      );
      return { kind: 'pass' as const };
    });
    log.info(
      `[tasks] ${task.ref} outcome review round ${round} (${mode}): ${verdict.kind === 'hold' ? 'held for fixes' : 'pass'}`,
    );
    if (verdict.kind !== 'hold') return null;
    return {
      status: 'held',
      task: charged,
      gate: {
        message: verdict.message,
        messageFingerprint: gateMessageFingerprint(verdict.message),
        attempt: round,
        maxAttempts: OUTCOME_REVIEW_MAX_ROUNDS,
        paused: false,
        cached: false,
        review: mode,
      },
    };
  }

  /**
   * The last resort before a gate pause on a reviewed outcome task: the
   * revision a review led to fails checks the work had passed, and the gate
   * has no attempts left. Put the deliverables back as they stood before the
   * review and finish on them, when they still pass. A review must not turn
   * finished work into a paused task: on Gemma 4 E4B an owner answered one
   * right and one wrong finding by rewriting a retrospective, lost its
   * required headings, and the task paused (review confirmation, 2026-11-12).
   */
  private async finishOnPreReviewWork(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    gate: NormalizedStepGate,
  ): Promise<StepGateOutcome | null> {
    const round = step.outcomeReviewRounds ?? 0;
    if (
      !this.outcomeReviewRestore ||
      round < 1 ||
      !isOutcomeTask(task) ||
      step.id !== OUTCOME_STEP_ID ||
      task.diffpackId
    ) {
      return null;
    }
    const restore = await this.outcomeReviewRestore({ projectId, task, round }).catch(
      (err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }),
    );
    if ('refused' in restore) {
      log.info(
        `[gate] ${task.ref} step "${step.id}": not restoring the work from before review round ${round}: ${restore.refused}`,
      );
      return null;
    }
    const outcome = await this.evaluateCompletionGate(projectId, task, step, gate).catch(
      () => null,
    );
    if (outcome?.decision === 'approve' && !outcome.infrastructureError) {
      log.info(
        `[gate] ${task.ref} step "${step.id}": the revision after review round ${round} failed its checks with no attempts left — finishing on the work from before the review (${restore.restored.length} file(s) restored, ${restore.removed.length} removed)`,
      );
      await this.appendNote(projectId, task.num, {
        text: `# Finished on the work from before the review\n\nThe changes made after the review failed checks the work had already passed, and no attempts were left. The deliverables are back as they were before the review. The changed version is kept in \`${PROJECT_OUTCOME_REVIEW_DIR_NAME}/${task.num}/round-${round}/revision/\`.`,
        author: { kind: 'workflow' },
        stepId: step.id,
      }).catch(() => {});
      return outcome;
    }
    await restore
      .undo()
      .catch((err: unknown) =>
        log.error(
          `[gate] ${task.ref} step "${step.id}": could not put the revision back: ${err instanceof Error ? err.message : err}`,
        ),
      );
    log.warn(
      `[gate] ${task.ref} step "${step.id}": the work from before review round ${round} no longer passes either — pausing as usual`,
    );
    return null;
  }

  private async stampGatePass(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    at: string,
    patch: (live: TaskCraftbookStep) => TaskCraftbookStep,
  ): Promise<Task> {
    const pass = gatePassKey(step);
    const result = await this.mutateExistingTask(
      projectId,
      task.num,
      (current) => {
        const live = current.craftbook.steps.find((s) => s.id === step.id);
        if (current.activeStepId !== step.id || current.status !== 'active') return null;
        if (!live || gatePassKey(live) !== pass) return null;
        return {
          ...current,
          craftbook: {
            ...current.craftbook,
            steps: current.craftbook.steps.map((s) => (s.id === step.id ? patch(s) : s)),
            updatedAt: at,
          },
          updatedAt: at,
        };
      },
      { initial: task },
    );
    if (!result.written) {
      log.info(
        `[gate] ${task.ref} step "${step.id}" changed while its gate ran — discarding the stale verdict`,
      );
      throw new TaskWriteConflictError(task.ref);
    }
    return result.task;
  }

  /** Run a completion gate's checks and scripts against the task's current work. */
  private evaluateCompletionGate(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    gate: NormalizedStepGate,
  ): ReturnType<typeof evaluateStepGate> {
    // For a drafting task this is the draft overlay, so the gate judges the
    // proposed tree rather than the untouched workspace.
    const ws = this.gateWorkspaceReader(projectId, task);
    return evaluateStepGate({
      gate,
      ws,
      steps: task.craftbook.steps,
      taskDir: task.artifactDir ?? `tasks/${task.num}`,
      runScript: (ref) => this.runGateScript(projectId, task, step, ref),
      deps: {
        // Paths the task itself handed the assignee (invocation params,
        // the step prompt's own path tokens). `citationsResolve` forgives
        // these when unresolvable — a sources packet transcribing its own
        // work folder or future output path is not fabricating a citation.
        knownCitationPaths: taskSuppliedCitationPaths({
          ...(step.prompt !== undefined ? { stepPrompt: step.prompt } : {}),
          ...(task.craftbookParams !== undefined ? { params: task.craftbookParams } : {}),
          artifactDir: task.artifactDir ?? `tasks/${task.num}`,
          steps: task.craftbook.steps,
        }),
        ...(this.knowledgeCitationResolver
          ? { resolveKnowledge: this.knowledgeCitationResolver }
          : {}),
        // The nodeRuns executor — same security fence as user scripts:
        // when the policy disables script execution, the check rejects
        // with the policy message (fail-closed) instead of running.
        sandboxExec: async (file, timeoutMs) => {
          const config = await this.store.readConfig();
          if (!resolveSecurityPolicy(config).allowScriptExecution) {
            return {
              exitCode: 1,
              stderrTail:
                'Security policy: script execution is disabled, so this execution gate cannot run. Raise the security level in Settings → Security & compliance, or replace the nodeRuns check.',
              timedOut: false,
              denied: true,
            };
          }
          return execNodeRunsInSandbox({ read: ws.read, file, timeoutMs });
        },
        judgeExec: async (prompt, timeoutMs, paths) => {
          if (!this.keurmeester) return { unavailable: 'keurmeester not armed' };
          const budgetKey = `${task.ref}:${step.id}`;
          const used = this.judgeCallCounts.get(budgetKey) ?? 0;
          if (used >= 3) {
            return { unavailable: 'per-step judge budget exhausted (3 calls)' };
          }
          this.judgeCallCounts.set(budgetKey, used + 1);
          return this.keurmeester.judgeOneShot(prompt, timeoutMs, {
            projectId,
            num: task.num,
            paths,
          });
        },
        ...gateHistoryEvidence(this.history, projectId, task, step, ws),
        givenText: taskGivenText(task, new Date()),
      },
    });
  }

  /**
   * Evaluate a step's COMPLETION gate. Approve → return the outcome so
   * routing/handoff use it. Reject → persist `gateAttempts` +
   * `lastGateReject` on the step, append the prescriptive note, pause at
   * maxAttempts, optionally loop back (`goto`/`onReject`) — and report
   * `held`. The step is NOT completed on reject.
   */
  private async runCompletionGate(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    gate: NormalizedStepGate,
    cause?: CompleteStepOpts['cause'],
  ): Promise<
    | { kind: 'approved'; outcome: StepGateOutcome }
    | { kind: 'held'; task: Task; info: GateHoldInfo }
  > {
    const priorAttempts = step.gateAttempts ?? 0;
    // The ladder climbs only on model-driven completion attempts ('model'
    // = advance_task_step / HTTP, 'auto' = the observable-progress
    // auto-advancer reacting to a model's write). Sweep re-checks and
    // user/gate routing must not escalate at nobody.
    const modelDriven =
      !escalationDisabled() && (cause === 'model' || cause === 'auto' || cause === undefined);
    const logGated = (
      decision: 'approve' | 'reject',
      attempt: number,
      paused: boolean,
      outcome?: StepGateOutcome,
      extra?: { escalationStage?: EscalationStage; frozen?: boolean },
    ) =>
      this.logStepGated({
        projectId,
        task,
        step,
        gateAt: 'completion',
        decision,
        attempt,
        maxAttempts: gate.maxAttempts,
        paused,
        ...(outcome ? { outcome } : {}),
        ...(extra ? { extra } : {}),
      });

    // Repeat-reject damping: when every file the gate reads is byte-identical
    // to what it last rejected, skip the re-evaluation — zero sandbox spawns,
    // no attempt bump. Legacy behavior returned the cached rejection whose
    // fingerprint the chat layer then deduped into SILENCE — a frozen
    // resubmitter stopped being nudged entirely (the verified gap).
    // Model-driven frozen resubmits now climb the escalation ladder instead:
    // fresh stage directive, fresh fingerprint, so the nudge actually
    // delivers. Which inputs are hashed, and why scripted gates and
    // multi-input checks are never damped, is gate-damping.ts's contract.
    // A review gate is never damped: an unchanged FAIL verdict means the
    // work still falls short, so it must route back like any other, not
    // earn a nudge to change the verdict.
    const contentHash = routesRejectionAway(step.id, gate.onReject)
      ? undefined
      : await gateDampingHash(gate, step, (file, artifact) =>
          (artifact
            ? this.store.readProjectArtifact(projectId, file)
            : this.store.readProjectWorkspaceFile(projectId, file)
          ).catch(() => null),
        );
    if (
      contentHash !== undefined &&
      step.lastGateReject?.contentHash !== undefined &&
      step.lastGateReject.contentHash === contentHash
    ) {
      const cachedInfo: GateHoldInfo = {
        message: step.lastGateReject.message,
        messageFingerprint: step.lastGateReject.messageFingerprint,
        attempt: Math.max(priorAttempts, 1),
        maxAttempts: gate.maxAttempts,
        paused: false,
        cached: true,
      };
      if (!modelDriven) {
        return { kind: 'held', task, info: cachedInfo };
      }

      // Escalator: a frozen resubmit extends the trailing plateau run.
      const trail = step.gateAttemptHistory;
      const lastEntry = trail?.at(-1);
      const signature = lastEntry?.signatureHash ?? step.lastGateReject.messageFingerprint;
      const score = plateauScore(trail, signature);
      let stage = stageForPlateau(score);
      const frozenSurface = stepDeliverableSurface(step, lastEntry?.failedChecks);
      // A note-surface rejection has nothing on disk to replace whole,
      // and its declarative deliverable is passing — naming that file in
      // a stage directive sends the repair at the wrong artifact.
      const deliverableFile =
        frozenSurface === 'note' || frozenSurface === 'evidence' || frozenSurface === 'script'
          ? undefined
          : step.advanceWhen?.file;
      if (stage === 2 && !deliverableFile) stage = 1;
      const frozenEntry: GateAttemptRecord = {
        at: nowIso(),
        attempt: Math.max(priorAttempts, 1),
        contentHash,
        signatureHash: signature,
        messageFingerprint: step.lastGateReject.messageFingerprint,
        ...(lastEntry?.failedChecks ? { failedChecks: lastEntry.failedChecks } : {}),
        // Byte-identical content ⇒ the same outstanding count. Carrying it
        // keeps the next real rejection able to measure progress against
        // this entry instead of losing the baseline to a frozen resubmit.
        ...(lastEntry?.remaining !== undefined ? { remaining: lastEntry.remaining } : {}),
        frozen: true,
      };
      const newTrail = appendGateAttempt(trail, frozenEntry);
      const persistTrail = (extraStep: Partial<TaskCraftbookStep> = {}) =>
        this.stampGatePass(projectId, task, step, nowIso(), (s) => ({
          ...s,
          gateAttemptHistory: newTrail,
          ...extraStep,
        }));

      if (stage === 3) {
        const updated = await persistTrail();
        const restored = await this.finishOnPreReviewWork(projectId, task, step, gate);
        if (restored) {
          await logGated('approve', cachedInfo.attempt, false, restored);
          return { kind: 'approved', outcome: restored };
        }
        // Keurmeester escalation: the frozen-resubmit ladder is spent —
        // the model keeps handing back the SAME bytes against the same
        // verdict. Consult before pausing; an applied verdict earns a
        // fresh ladder (budget + trail reset), stand_down/misses pause
        // with the diagnosis exactly as before.
        const plateauAssignee = stepOwnerGezelId(task, step);
        if (this.keurmeester && plateauAssignee) {
          const consult = await this.keurmeester
            .consultTaskStall({
              trigger: 'deliverable_plateau',
              triggerSummary: `frozen resubmit plateau: the model resubmitted byte-identical content ${score}× against the same gate verdict; the task is about to pause for help`,
              projectId,
              taskNum: task.num,
              taskRef: task.ref,
              stepId: step.id,
              assigneeGezelId: plateauAssignee,
              gateSummary: `Frozen resubmits: ${score}. Unmoved verdict: ${step.lastGateReject.message}`,
              signals: {
                plateauScore: score,
                frozen: true,
                ...(lastEntry?.failedChecks ? { failedChecks: lastEntry.failedChecks } : {}),
              },
            })
            .catch((err: unknown) => {
              log.warn(
                `[gate] keurmeester plateau consult threw: ${err instanceof Error ? err.message : err}`,
              );
              return null;
            });
          if (consult?.applied && consult.action === 'takeover_step' && consult.takeoverAdvanced) {
            await logGated('reject', cachedInfo.attempt, false, undefined, {
              escalationStage: 3,
              frozen: true,
            });
            return { kind: 'held', task: updated, info: { ...cachedInfo, escalationStage: 3 } };
          }
          if (consult?.applied && consult.action !== 'takeover_step') {
            await this.resetStepRecoveryBudget(projectId, task.num, step.id, {
              clearGateAttempts: true,
            });
            log.info(
              `[gate] ${task.ref} step "${step.id}": keurmeester ${consult.action} applied on frozen plateau — ladder reset, task stays active`,
            );
            await logGated('reject', cachedInfo.attempt, false, undefined, {
              escalationStage: 3,
              frozen: true,
            });
            return { kind: 'held', task: updated, info: { ...cachedInfo, escalationStage: 3 } };
          }
          // Failed takeover or stand_down: fall through to the pause.
        }
        const diagnosis = buildPlateauDiagnosisNote({
          stepName: step.name,
          stepId: step.id,
          trail: newTrail,
          lastMessage: step.lastGateReject.message,
        });
        await this.appendNote(projectId, task.num, {
          text: diagnosis,
          author: { kind: 'workflow' },
          stepId: step.id,
        }).catch(() => {});
        await this.setStatus(projectId, task.num, 'paused').catch(() => {});
        log.warn(
          `[gate] ${task.ref} step "${step.id}" plateaued (${score} identical rejections, frozen deliverable) — pausing with diagnosis`,
        );
        await logGated('reject', cachedInfo.attempt, true, undefined, {
          escalationStage: 3,
          frozen: true,
        });
        await this.emitNeedsHelp({
          projectId,
          task,
          stepId: step.id,
          reason: 'gate_plateau',
          detail: `${score} byte-identical resubmits against the same gate verdict: ${step.lastGateReject.message.split('\n')[0] ?? ''}`,
        });
        return {
          kind: 'held',
          task: { ...updated, status: 'paused' },
          info: { ...cachedInfo, paused: true, escalationStage: 3 },
        };
      }

      const nudge =
        stage === 2 && deliverableFile
          ? buildStageTwoNudge({
              file: deliverableFile,
              failingBullets: step.lastGateReject.message,
              repeats: score,
              surface: frozenSurface,
            })
          : buildStageOneNudge({
              ...(deliverableFile ? { file: deliverableFile } : {}),
              failingBullets: step.lastGateReject.message,
              frozen: true,
              surface: frozenSurface,
              artifactEdit: stepEditsArtifacts(step),
            });
      const updated = await persistTrail();
      log.info(
        `[gate] ${task.ref} step "${step.id}": frozen resubmit ${score}× — escalating to stage ${stage}`,
      );
      await logGated('reject', cachedInfo.attempt, false, undefined, {
        escalationStage: stage,
        frozen: true,
      });
      return {
        kind: 'held',
        task: updated,
        info: {
          ...cachedInfo,
          message: nudge,
          messageFingerprint: gateMessageFingerprint(nudge),
          escalationStage: stage,
        },
      };
    }

    const outcome = await this.evaluateCompletionGate(projectId, task, step, gate);

    if (outcome.infrastructureError) {
      const message = outcome.message ?? 'The completion gate could not run.';
      const scriptRuns = outcome.runs.filter((run) => run.error || run.logsTail);
      const diagnostics = formatGateScriptDiagnostics(scriptRuns);
      const bookFault = bookGateScriptFault({ task, step, runs: outcome.runs, message });
      const remedy = bookFault
        ? bookGateScriptFaultRemedy(bookFault)
        : 'Fix the gate or runtime, then set the task active and retry.';
      const paused = await this.setStatus(projectId, task.num, 'paused').catch(() => ({
        ...task,
        status: 'paused' as const,
      }));
      await this.appendNote(projectId, task.num, {
        text: `# Gate unavailable — task paused\n\n${message}${diagnostics ? `\n\n## Script diagnostics\n\n${diagnostics}` : ''}\n\nThis is a gate/runtime problem, not a failed deliverable check. No completion attempt was consumed. ${remedy}`,
        author: { kind: 'workflow' },
        stepId: step.id,
      }).catch(() => {});
      log.error(
        `[gate] ${task.ref} step "${step.id}" could not be evaluated — pausing without consuming an attempt: ${message}${diagnostics ? ` diagnostics=${JSON.stringify(diagnostics)}` : ''}`,
      );
      await logGated('reject', priorAttempts, true, outcome);
      await this.emitNeedsHelp({
        projectId,
        task,
        stepId: step.id,
        reason: 'gate_infrastructure',
        detail: message.split('\n')[0] ?? message,
      });
      if (bookFault) await this.emitGateScriptFault({ projectId, task, fault: bookFault });
      return {
        kind: 'held',
        task: paused,
        info: {
          message,
          messageFingerprint: gateMessageFingerprint(message),
          attempt: priorAttempts,
          maxAttempts: gate.maxAttempts,
          paused: true,
          cached: false,
          infrastructureError: true,
          ...(scriptRuns.length > 0 ? { scriptRuns } : {}),
          ...(outcome.checkResults ? { checkResults: outcome.checkResults } : {}),
        },
      };
    }

    if (outcome.decision === 'approve') {
      this.judgeCallCounts.delete(`${task.ref}:${step.id}`);
      // Advisory judge opinions ride the APPROVE — visible to the user
      // and the next session without holding the step. This is the
      // false-reject dataset for the promote-to-fail-closed decision.
      const advisoryLines = (outcome.checkResults ?? [])
        .filter((c) => {
          const judge = (c.evidence as { judge?: { advisory?: boolean; verdict?: string } })?.judge;
          return judge?.advisory === true && judge.verdict === 'fail';
        })
        .map((c) => `- ${c.detail}`);
      if (advisoryLines.length > 0) {
        await this.appendNote(projectId, task.num, {
          text: `# Advisory judge notes\n\nThe step was approved; a judge check would have flagged:\n\n${advisoryLines.join('\n')}`,
          author: { kind: 'workflow' },
          stepId: step.id,
        }).catch(() => {});
      }
      if (outcome.skipped.length > 0) {
        await this.appendNote(projectId, task.num, {
          text: `# Gate scripts skipped\n\nScript execution is disabled by the current security/engagement settings, so these gate scripts did not run: ${outcome.skipped.join(', ')}. The step was approved on the remaining checks (fail-open).`,
          author: { kind: 'workflow' },
          stepId: step.id,
        }).catch(() => {});
      }
      await logGated('approve', priorAttempts, false, outcome);
      return { kind: 'approved', outcome };
    }

    // A rejection no assignee can repair under current policy pauses
    // without charging an attempt (policy-blocked-step.ts).
    const blocked = await holdUnsatisfiableGate(this, this.store, {
      projectId,
      task,
      step,
      gate,
      outcome,
      attempt: priorAttempts,
      recordVerdict: () => logGated('reject', priorAttempts, true, outcome),
    });
    if (blocked) return { kind: 'held', ...blocked };

    const rawMessage = outcome.message ?? 'Gate rejected the step.';
    // Plateau scoring: same failing-check identity set as the trailing
    // attempts = no progress. Stage directives replace the raw verdict so
    // the model gets a strategy CHANGE, not the same bullets again.
    const signature = gateFailureSignature(outcome.checkResults, outcome.runs);
    const score = plateauScore(step.gateAttemptHistory, signature);
    const failedLabels = (outcome.checkResults ?? [])
      .filter((c) => !c.ok)
      .map((c) => c.label)
      .slice(0, 8);
    const rejectingScript = outcome.runs.find((r) => r.decision === 'reject' || r.error);
    // Surface classification needs the WHOLE failing set — declarative
    // and scripted — because the trail entry below records only the
    // declarative half when both exist.
    const rejectSurface = stepDeliverableSurface(step, [
      ...failedLabels,
      ...outcome.runs
        .filter((r) => r.decision === 'reject' || r.error)
        .map((r) => `script:${r.scriptName}`),
    ]);
    let stage: EscalationStage = modelDriven ? stageForPlateau(score) : 0;
    const loopTarget = outcome.goto ?? gate.onReject;
    const reviewLoop = routesRejectionAway(step.id, loopTarget);
    if (reviewLoop && stage < 3) stage = 0;
    // See the frozen path: a passing deliverable is not the thing to
    // rewrite, and notes, read evidence, and opaque scripts have no file to name.
    const deliverableFile =
      rejectSurface === 'note' || rejectSurface === 'evidence' || rejectSurface === 'script'
        ? undefined
        : step.advanceWhen?.file;
    if (stage === 2 && !deliverableFile) stage = 1;
    // Converging-loop rejection: the same checks fail, but on fewer
    // outstanding items than last attempt. `signature` already carries the
    // count so the ladder is at stage 0 here; this only replaces the
    // silence with an explicit "keep going" the assignee can act on.
    const remaining = gateRemaining(outcome.checkResults);
    const previousAttempt = step.gateAttemptHistory?.at(-1);
    const previousRemaining = previousAttempt?.remaining;
    const sameFailures =
      previousAttempt?.failedChecks !== undefined &&
      [...previousAttempt.failedChecks].sort().join('\n') === [...failedLabels].sort().join('\n');
    const converging =
      stage === 0 &&
      remaining !== undefined &&
      previousRemaining !== undefined &&
      sameFailures &&
      remaining < previousRemaining;
    // A converging pass spends the progress budget, not the stall budget.
    // Charging both to `maxAttempts` turned it into a ceiling on corpus
    // size: Pull Request Review's scan step burns one per 25-file batch,
    // so a PR needing more batches than the budget could never finish no
    // matter how well the reviewer worked.
    const plan = applyGateRejection({
      step,
      gate,
      verdict: { converging, ...(outcome.goto !== undefined ? { goto: outcome.goto } : {}) },
      steps: task.craftbook.steps,
    });
    const { attempt, progressAttempts, progressExhausted } = plan;
    const message =
      stage === 1
        ? buildStageOneNudge({
            ...(deliverableFile ? { file: deliverableFile } : {}),
            failingBullets: rawMessage,
            frozen: false,
            surface: rejectSurface,
            artifactEdit: stepEditsArtifacts(step),
          })
        : stage === 2 && deliverableFile
          ? buildStageTwoNudge({
              file: deliverableFile,
              failingBullets: rawMessage,
              repeats: score,
              surface: rejectSurface,
            })
          : converging
            ? `${buildProgressPreamble({ previousRemaining: previousRemaining!, remaining: remaining! })}\n\n${rawMessage}`
            : withMissingDeliverableHint(rawMessage, deliverableFile, rejectSurface);
    const fingerprint = gateMessageFingerprint(message);
    const now = nowIso();
    const trailEntry: GateAttemptRecord = {
      at: now,
      attempt,
      ...(contentHash !== undefined ? { contentHash } : {}),
      signatureHash: signature,
      messageFingerprint: fingerprint,
      ...(remaining !== undefined ? { remaining } : {}),
      ...(failedLabels.length > 0
        ? { failedChecks: failedLabels }
        : rejectingScript
          ? { failedChecks: [`script:${rejectingScript.scriptName}`] }
          : {}),
    };
    const newTrail = appendGateAttempt(step.gateAttemptHistory, trailEntry);
    // Throws when the task left this pass while the gate ran, so a stale
    // verdict neither pauses, loops back, nor raises needs-help below.
    let updated = await this.stampGatePass(projectId, task, step, now, (s) => ({
      ...s,
      gateAttempts: attempt,
      ...(progressAttempts > 0 ? { gateProgressAttempts: progressAttempts } : {}),
      gateAttemptHistory: newTrail,
      lastGateReject: {
        ...(contentHash !== undefined ? { contentHash } : {}),
        messageFingerprint: fingerprint,
        message,
        at: now,
      },
    }));
    // A converging pass is the loop working, not a failure — heading the
    // note "not yet met (attempt 2/6)" reads as a warning and pushed
    // reviewers toward clearing the check rather than doing the next
    // batch. Name it for what it is and count the passes, not the budget.
    // The work step reads this note on its next pass; telling it to "advance
    // again" on the review's file sent it after the verdict.
    const reworkStep = reviewLoop
      ? task.craftbook.steps.find((s) => s.id === loopTarget)
      : undefined;
    // A review that finds gaps is the loop working, so its note says where the
    // work went rather than "not yet met", which read as a failed review.
    const noteHeading = converging
      ? `# Gate — batch accepted, corpus incomplete (pass ${progressAttempts}/${GATE_MAX_PROGRESS_ATTEMPTS})`
      : reworkStep
        ? `# Gate — sent back to "${reworkStep.name}" (round ${attempt}/${gate.maxAttempts})`
        : `# Gate — not yet met (attempt ${attempt}/${gate.maxAttempts})`;
    const noteTail = reworkStep
      ? `The task goes back to "${reworkStep.name}" to fix the gaps the review named.`
      : 'Address these specifically, then advance again — the gate re-checks automatically.';
    await this.appendNote(projectId, task.num, {
      text: `${noteHeading}\n\n${message}\n\n${noteTail}`,
      author: { kind: 'workflow' },
      stepId: step.id,
    }).catch(() => {});
    if (stage > 0) {
      log.info(
        `[gate] ${task.ref} step "${step.id}": ${score} identical-signature rejections — escalating to stage ${stage}`,
      );
    }
    if (converging) {
      log.info(
        `[gate] ${task.ref} step "${step.id}": converging — ${previousRemaining} → ${remaining} outstanding ` +
          `(progress pass ${progressAttempts}/${GATE_MAX_PROGRESS_ATTEMPTS}, attempt budget untouched at ${attempt}/${gate.maxAttempts})`,
      );
    }

    if (plan.paused || stage === 3) {
      const restored = await this.finishOnPreReviewWork(projectId, task, step, gate);
      if (restored) {
        await logGated('approve', attempt, false, restored);
        return { kind: 'approved', outcome: restored };
      }
      // Keurmeester escalation point: the gate budget is spent and the
      // pause-for-help is imminent. Consult first — an applied verdict
      // (corrective message, step/craftbook rewrite, or takeover) keeps
      // the task active with a fresh gate budget; stand_down, predicate
      // misses, and consult failures pause exactly as before.
      const gateAssignee = stepOwnerGezelId(task, step);
      if (this.keurmeester && gateAssignee) {
        // Stage-3 before the attempt budget is spent = a busy plateau
        // (same failing checks, content churning) — a distinct trigger
        // kind so case records separate it from plain budget exhaustion.
        const plateaued = stage === 3 && attempt < gate.maxAttempts;
        const consult = await this.keurmeester
          .consultTaskStall({
            trigger: plateaued ? 'deliverable_plateau' : 'gate_exhausted',
            triggerSummary: plateaued
              ? `gate plateau: ${score} rejections with the identical failing-check signature; the task is about to pause for help`
              : progressExhausted
                ? // Converging but far too slowly to be worth more sessions —
                  // a batch-size problem, not a stuck assignee, and the
                  // summary has to say so or the verdict repairs the wrong
                  // thing.
                  `gate progress budget spent: ${progressAttempts} converging passes with ${remaining} item(s) still outstanding — the loop advances but too slowly to finish; the task is about to pause for help`
                : `completion gate rejected the deliverable ${attempt}/${gate.maxAttempts} times; the task is about to pause for help`,
            projectId,
            taskNum: task.num,
            taskRef: task.ref,
            stepId: step.id,
            assigneeGezelId: gateAssignee,
            gateSummary: `Attempt ${attempt}/${gate.maxAttempts}. Latest rejection: ${rawMessage}`,
            signals: {
              attempt,
              maxAttempts: gate.maxAttempts,
              escalationStage: stage,
              plateauScore: score,
              ...(failedLabels.length > 0 ? { failedChecks: failedLabels } : {}),
            },
          })
          .catch((err: unknown) => {
            log.warn(
              `[gate] keurmeester consult threw: ${err instanceof Error ? err.message : err}`,
            );
            return null;
          });
        if (consult?.applied) {
          if (consult.action === 'takeover_step' && consult.takeoverAdvanced) {
            // The takeover completed the step through its own gated
            // completion path — this (stale) attempt must not also
            // write or pause. Report held-without-pause; the task has
            // already moved on.
            await logGated('reject', attempt, false, outcome);
            return {
              kind: 'held',
              task: updated,
              info: {
                message,
                messageFingerprint: fingerprint,
                attempt,
                maxAttempts: gate.maxAttempts,
                paused: false,
                cached: false,
                ...(outcome.checkResults ? { checkResults: outcome.checkResults } : {}),
              },
            };
          }
          if (consult.action !== 'takeover_step') {
            // Corrective message or rewrite: fresh gate budget so the
            // revised step gets a real second chance, then keep going.
            await this.resetStepRecoveryBudget(projectId, task.num, step.id, {
              clearGateAttempts: true,
            });
            log.info(
              `[gate] ${task.ref} step "${step.id}": keurmeester ${consult.action} applied — gate budget reset, task stays active`,
            );
            await logGated('reject', attempt, false, outcome);
            return {
              kind: 'held',
              task: updated,
              info: {
                message,
                messageFingerprint: fingerprint,
                attempt,
                maxAttempts: gate.maxAttempts,
                paused: false,
                cached: false,
                ...(outcome.checkResults ? { checkResults: outcome.checkResults } : {}),
              },
            };
          }
          // Failed takeover: its inner gate evaluation may already have
          // paused the task — fall through to the pause path, which is
          // idempotent and correct (the whole ladder is spent).
        }
      }
      await this.setStatus(projectId, task.num, 'paused').catch(() => {});
      log.warn(
        progressExhausted
          ? `[gate] ${task.ref} step "${step.id}" converged ${progressAttempts}× with ${remaining} still outstanding — progress budget spent, pausing the task for help`
          : `[gate] ${task.ref} step "${step.id}" rejected ${attempt}× — pausing the task for help`,
      );
      // Pause WITH the investigation done: the trail note tells whoever
      // resumes (user or a stronger model) what was tried and what the
      // gate said each time, instead of a bare "paused" status.
      if (progressExhausted) {
        // The plateau note would be a lie here — every pass DID move the
        // gate. Say what actually went wrong so the resumer changes the
        // batch size instead of hunting a defect in the deliverable.
        await this.appendNote(projectId, task.num, {
          text: buildProgressExhaustionNote({
            stepName: step.name,
            stepId: step.id,
            passes: progressAttempts,
            remaining: remaining ?? 0,
            lastMessage: rawMessage,
          }),
          author: { kind: 'workflow' },
          stepId: step.id,
        }).catch(() => {});
      } else if (newTrail.length >= 2) {
        await this.appendNote(projectId, task.num, {
          text: buildPlateauDiagnosisNote({
            stepName: step.name,
            stepId: step.id,
            trail: newTrail,
            lastMessage: rawMessage,
          }),
          author: { kind: 'workflow' },
          stepId: step.id,
        }).catch(() => {});
      }
      await logGated(
        'reject',
        attempt,
        true,
        outcome,
        stage > 0 ? { escalationStage: 3 } : undefined,
      );
      await this.emitNeedsHelp({
        projectId,
        task,
        stepId: step.id,
        reason: stage === 3 && attempt < gate.maxAttempts ? 'gate_plateau' : 'gate_exhausted',
        detail: progressExhausted
          ? `Gate advanced on all ${progressAttempts} passes but ${remaining} item(s) remain — too slow to finish: ${rawMessage.split('\n')[0] ?? ''}`
          : `Gate rejected ${attempt}/${gate.maxAttempts}: ${rawMessage.split('\n')[0] ?? ''}`,
      });
      return {
        kind: 'held',
        task: { ...updated, status: 'paused' },
        info: {
          message,
          messageFingerprint: fingerprint,
          attempt,
          maxAttempts: gate.maxAttempts,
          paused: true,
          cached: false,
          ...(outcome.checkResults ? { checkResults: outcome.checkResults } : {}),
          ...(stage > 0 ? { escalationStage: 3 as EscalationStage } : {}),
        },
      };
    }

    // Efficiency mode gives light work one try on its lighter model. A real
    // failure (a converging pass is the loop working) hands it back to the
    // Default model, and a repair on the gated step itself runs in a fresh
    // session there instead of the live turn on the lighter model.
    const freshRepair = converging
      ? false
      : await this.releaseLightWorkOnReject(projectId, updated, step.id, loopTarget);
    if (freshRepair) updated = (await this.store.readTask(projectId, task.num)) ?? updated;
    if (loopTarget || freshRepair) {
      updated = await this.reactivateStepForGate(
        projectId,
        updated,
        loopTarget ?? step.id,
        step,
        cause,
        { freshDispatch: freshRepair },
      );
    }
    await logGated(
      'reject',
      attempt,
      false,
      outcome,
      stage > 0 ? { escalationStage: stage } : undefined,
    );
    return {
      kind: 'held',
      task: updated,
      info: {
        message,
        messageFingerprint: fingerprint,
        attempt,
        maxAttempts: gate.maxAttempts,
        paused: false,
        cached: false,
        ...(outcome.checkResults ? { checkResults: outcome.checkResults } : {}),
        ...(stage > 0 ? { escalationStage: stage } : {}),
      },
    };
  }

  /** See the free function in writes-off-deliverables.ts; the scheduler reaches it here. */
  allActiveStepsBlockedByWorkspaceWrites(projectId: string, tasks: Task[]): Promise<boolean> {
    return allActiveStepsBlockedByWorkspaceWrites(this.store, projectId, tasks);
  }

  /**
   * Light work whose turn failed on its lighter model: hand it back to the
   * Default model and start the step again there, in a fresh session (a new
   * activation, so the runner retires the failed one). Returns false when
   * the step had no live route; the caller then retries as usual.
   */
  async retryStepOnDefaultModel(
    projectId: string,
    num: number,
    stepId: string,
    reason: string,
  ): Promise<boolean> {
    const task = await this.get(projectId, num);
    if (!task || taskEffectiveStatus(task) !== 'active' || task.activeStepId !== stepId) {
      return false;
    }
    const releasedTask = await this.releaseModelRoute(projectId, num, { reason });
    const releasedStep = await this.releaseModelRoute(projectId, num, { stepId, reason });
    if (!releasedTask && !releasedStep) return false;
    const current = (await this.store.readTask(projectId, num)) ?? task;
    const step = current.craftbook.steps.find((s) => s.id === stepId);
    if (!step) return false;
    await this.reactivateStepForGate(projectId, current, stepId, step, undefined, {
      freshDispatch: true,
      summary: `${current.ref} starts "${step.name}" again on the Default model: ${reason}`,
    });
    return true;
  }

  /**
   * Hand light work back to the Default model after a failed check. The
   * whole task's route goes; on a repair of the gated step itself, so does
   * that step's route. A review that sends the work to an earlier step
   * judged that step's output, so the earlier step goes back instead.
   * Returns true when the gated step's repair must leave the live session.
   */
  private async releaseLightWorkOnReject(
    projectId: string,
    task: Task,
    gatedStepId: string,
    loopTarget: string | undefined,
  ): Promise<boolean> {
    const reason = 'its check failed';
    let fresh = false;
    if (task.modelRoute && !task.modelRoute.releasedAt) {
      fresh = (await this.releaseModelRoute(projectId, task.num, { reason })) || fresh;
    }
    if (!loopTarget || loopTarget === gatedStepId) {
      fresh =
        (await this.releaseModelRoute(projectId, task.num, { stepId: gatedStepId, reason })) ||
        fresh;
    } else {
      await this.releaseModelRoute(projectId, task.num, {
        stepId: loopTarget,
        reason: 'a later check sent its work back',
      });
    }
    return fresh;
  }

  /**
   * Gate-driven loop-back: re-activate `targetId` WITHOUT completing the
   * gated step. Unlike `activateStep`, this bumps + fires the handoff
   * hook even when the target IS the gated step itself — `onReject:
   * <self>` deliberately produces a fresh activation + handoff session
   * each rejection (the loop shape that carries small models).
   *
   * A fresh SESSION is not a fresh BUDGET, though: when the route points
   * back at the gated step, the rejection count has to survive the
   * re-activation or `maxAttempts` is unreachable and the loop never
   * escalates. See the self-loop carve-out in {@link bumpStepActivation}.
   */
  private async reactivateStepForGate(
    projectId: string,
    task: Task,
    targetId: string,
    gatedStep: TaskCraftbookStep,
    cause?: CompleteStepOpts['cause'],
    opts: {
      /**
       * Dispatch the target afresh even when the live turn could carry the
       * repair: light work handed back to the Default model must leave the
       * lighter model's session, which the runner then retires as stale.
       */
      freshDispatch?: boolean;
      /** History summary, when the re-activation is not a gate's loop-back. */
      summary?: string;
    } = {},
  ): Promise<Task> {
    const target = task.craftbook.steps.find((s) => s.id === targetId);
    if (!target) {
      log.error(`[gate] ${task.ref}: reject route "${targetId}" missing — staying on step`);
      return task;
    }
    const now = nowIso();
    const prior = { activationAt: target.lastActivatedAt };
    const loopBack = await this.mutateExistingTask(
      projectId,
      task.num,
      (current) => {
        // The loop-back answers a rejection of the gated step's current pass.
        // A task that has since moved on, paused, or closed carries a newer
        // decision, and routing it back would overwrite that decision.
        if (current.activeStepId !== gatedStep.id || current.status !== 'active') return null;
        const liveTarget = current.craftbook.steps.find((s) => s.id === targetId);
        if (!liveTarget) return null;
        prior.activationAt = liveTarget.lastActivatedAt;
        return {
          ...current,
          craftbook: {
            ...current.craftbook,
            steps: bumpStepActivation(current.craftbook.steps, targetId, now, {
              preserveGateBudget: targetId === gatedStep.id,
            }),
            updatedAt: now,
          },
          activeStepId: targetId,
          updatedAt: now,
        };
      },
      { initial: task },
    );
    if (!loopBack.written) {
      log.info(
        `[gate] ${task.ref}: task left step "${gatedStep.id}" during the gate — not looping back to "${targetId}"`,
      );
      return loopBack.task;
    }
    const next = loopBack.task;
    const newStep = next.craftbook.steps.find((s) => s.id === targetId);
    // Model/tool and observable-progress attempts already have a live chat
    // turn that receives the gate verdict and continues the repair loop.
    // Claim the fresh activation for that dispatch immediately after the
    // durable task write. Without this handoff, TaskRunner sees the changed
    // `lastActivatedAt` on its next prune and cancels the healthy turn as a
    // stale activation.
    const currentTurnOwnsRecovery = (cause === 'model' || cause === 'auto') && !opts.freshDispatch;
    if (newStep && currentTurnOwnsRecovery && this.onCurrentTurnStepReactivated) {
      try {
        this.onCurrentTurnStepReactivated({
          projectId,
          task: next,
          newStep,
          gatedStep,
          previousActivationAt: prior.activationAt,
        });
      } catch (err) {
        log.error('[tasks] current-turn step reactivation hook failed:', err);
      }
    }
    await this.reactivateProject(projectId);
    await this.history?.log({
      kind: 'task.step.activated',
      projectId,
      summary: opts.summary ?? `Gate looped ${next.ref} back to "${target.name}"`,
      details: { ref: next.ref, stepId: targetId },
    });
    // A self-route stays with the live turn: it already holds the verdict and
    // the step's procedure, and a second handoff would mean two workers on
    // one activation. A route to a DIFFERENT step cannot: that turn is pinned
    // to the gated step's procedure and the step-scope write guard refuses
    // its writes, so the target needs its own dispatch — a same-owner
    // continuity re-pin once this turn ends, or a handoff to the other gezel
    // (Opus codemod-sweep: a REVISE left the owner idle for 22 minutes,
    // 2026-09-19). Non-chat drivers (idle sweep/user/runtime routing) always
    // need a fresh handoff because no current model turn can consume it.
    const routesElsewhere = targetId !== gatedStep.id;
    if (newStep && this.onStepActivated && (!currentTurnOwnsRecovery || routesElsewhere)) {
      try {
        await this.onStepActivated({ projectId, task: next, newStep, completedStep: gatedStep });
      } catch (err) {
        log.error('[tasks] onStepActivated hook failed:', err);
      }
    }
    return next;
  }

  /**
   * Execute one gate script. Policy: `standard`-scope scripts are packed
   * into the app and trusted — they run even when engagement/security
   * settings disable user script execution. Everything else returns
   * `'skipped'` under those settings (fail-open; the engine reports the
   * skip so a note makes it visible).
   */
  private async runGateScript(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    ref: GateScriptRef,
  ): Promise<ScriptRun | 'skipped'> {
    if (!this.scriptRunner) return 'skipped';
    if (ref.scope !== 'standard') {
      const config = await this.store.readConfig();
      if (!isEngagementAllowed(config)) return 'skipped';
    }
    return this.scriptRunner.run({
      projectId,
      scriptName: ref.name,
      ...(ref.scope ? { scope: ref.scope } : {}),
      ...(this.embeddedScriptSource(task, ref) ?? {}),
      inputs: ref.inputs,
      trigger: { kind: 'step', taskRef: task.ref, stepId: step.id, moment: 'gate' },
    });
  }

  /**
   * A `scope: 'craftbook'` ref resolves against the task snapshot's
   * embedded scripts map first — the task carries its own sources, so a
   * template edit never reshapes a running gate. Absent from the map (or
   * a legacy snapshot with no map at all) → undefined, and the runner
   * falls back to the project-installed copy (scripts/install.ts).
   */
  private embeddedScriptSource(
    task: Task,
    ref: { name: string; scope?: string },
  ): { inlineSource: string } | undefined {
    if (ref.scope !== 'craftbook') return undefined;
    const source = task.craftbook.scripts?.[ref.name];
    return source !== undefined ? { inlineSource: source } : undefined;
  }

  /**
   * Execute a step-attached script with the right trigger metadata.
   * Returns `null` when the runner isn't wired or engagement mode is off.
   * Lifecycle callers treat that as an infrastructure failure and pause the
   * task; a declared hook is never silently skipped.
   */
  private async runStepScript(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    moment: 'enter' | 'exit',
    ref: ScriptRef,
  ): Promise<ScriptRun | null> {
    if (!this.scriptRunner) return null;
    // Standard scripts are trusted product code and must be able to prepare
    // deterministic step inputs even when autonomous/model work is paused.
    // This mirrors runGateScript; project/craftbook scripts retain the
    // engagement-policy ceiling.
    if (ref.scope !== 'standard') {
      const config = await this.store.readConfig();
      if (!isEngagementAllowed(config)) return null;
    }
    return this.scriptRunner.run({
      projectId,
      scriptName: ref.name,
      ...(ref.scope ? { scope: ref.scope } : {}),
      ...(this.embeddedScriptSource(task, ref) ?? {}),
      inputs: ref.inputs,
      trigger: { kind: 'step', taskRef: task.ref, stepId: step.id, moment },
    });
  }

  /**
   * Hold a completion whose `onExit` lifecycle script could not finish.
   * This deliberately uses the existing structured completion-hold envelope
   * so older clients also fail closed; `hook: 'onExit'` lets current callers
   * report the lifecycle failure instead of mislabelling it as a bad gate.
   */
  private async holdForStepExitFailure(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    ref: ScriptRef,
    detail: string,
    run?: ScriptRun,
  ): Promise<Extract<CompleteStepOutcome, { status: 'held' }>> {
    const logs = run?.logs.trim() ?? '';
    const logsTail = logs.length > 1_500 ? logs.slice(-1_500) : logs;
    const diagnostic = {
      scriptName: ref.name,
      ...(run?.id ? { runId: run.id } : {}),
      error: run?.error ?? detail,
      ...(logsTail ? { logsTail } : {}),
    };
    log.error(
      `[tasks] step onExit script failed for ${task.ref}/${step.id} (${ref.name}): ${detail}`,
    );

    const current = await this.requireTask(projectId, task.num);
    const heldTask =
      current.status === 'active' && current.activeStepId === step.id
        ? await this.setStatus(projectId, task.num, 'paused')
        : current;
    const paused = heldTask.status === 'paused';
    const message = `The onExit script "${ref.name}" could not complete step "${step.name}" (${step.id}). The step was not marked complete and no successor was activated.${paused ? ' The task is paused for help.' : ''}`;
    const diagnostics = formatGateScriptDiagnostics([diagnostic]);
    await this.appendNote(projectId, task.num, {
      text: `# Step completion script failed — task paused\n\nThe \`onExit\` script \`${ref.name}\` could not finish step "${step.name}" (\`${step.id}\`). The step remains incomplete and no successor was activated, including any explicit jump requested by the caller.\n\n${detail}${diagnostics ? `\n\n## Script diagnostics\n\n${diagnostics}` : ''}\n\nFix the script/runtime problem, set the task active again, then retry the step completion. If this step declares multiple \`onExit\` scripts, earlier scripts may already have run and must be safe to retry.`,
      author: { kind: 'workflow' },
      stepId: step.id,
    }).catch(() => {});
    if (paused) {
      await this.emitNeedsHelp({
        projectId,
        task: heldTask,
        stepId: step.id,
        reason: 'step_exit_infrastructure',
        detail: `The onExit script "${ref.name}" failed before step "${step.name}" could complete.`,
      });
    }

    return {
      status: 'held',
      task: heldTask,
      gate: {
        message,
        messageFingerprint: gateMessageFingerprint(message),
        attempt: 0,
        maxAttempts: 1,
        paused,
        cached: false,
        infrastructureError: true,
        hook: 'onExit',
        scriptRuns: [diagnostic],
      },
    };
  }

  /**
   * Run one freshly-activated step's deterministic setup before its handoff.
   * A successful marker is persisted before dispatch, so overlapping kickoff
   * paths cannot repeat a completed setup. A failed setup pauses the task with
   * a durable diagnosis instead of dispatching a model against inputs the
   * prompt falsely claims already exist.
   */
  private async runActivatedStepOnEnter(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    cascadeDepth: number,
    suppressHandoff = false,
  ): Promise<StepEntranceOutcome> {
    const refs = normalizeScriptRefs(step.onEnter);
    if (refs.length === 0) return { status: 'ready', task };
    const activationAt = step.lastActivatedAt ?? step.createdAt;
    if (step.onEnterCompletedAt === activationAt) {
      return { status: 'ready', task };
    }

    let autoAdvance = false;
    for (const ref of refs) {
      let run: ScriptRun | null;
      try {
        run = await this.runStepScript(projectId, task, step, 'enter', ref);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const paused = await this.pauseForStepEntranceFailure(projectId, task, step, ref, detail);
        return { status: 'failed', task: paused };
      }
      if (!run) {
        const paused = await this.pauseForStepEntranceFailure(
          projectId,
          task,
          step,
          ref,
          'The script runner is unavailable or current engagement policy does not allow this script.',
        );
        return { status: 'failed', task: paused };
      }
      if (run.status !== 'ok') {
        const logs = run.logs.trim();
        const logTail = logs.length > 1_500 ? logs.slice(-1_500) : logs;
        const detail = [
          run.error ?? 'The script reported an error.',
          `Run ID: ${run.id}`,
          ...(logTail ? [`Log tail:\n${logTail}`] : []),
        ].join('\n\n');
        const paused = await this.pauseForStepEntranceFailure(projectId, task, step, ref, detail);
        return { status: 'failed', task: paused };
      }
      if (shouldAutoAdvance(ref, run.output)) autoAdvance = true;
    }

    const now = nowIso();
    const { task: prepared } = await this.mutateExistingTask(
      projectId,
      task.num,
      (current) => ({
        ...current,
        craftbook: {
          ...current.craftbook,
          steps: current.craftbook.steps.map((candidate) =>
            candidate.id === step.id
              ? { ...candidate, onEnterCompletedAt: activationAt }
              : candidate,
          ),
          updatedAt: now,
        },
        updatedAt: now,
      }),
      { initial: task },
    );

    if (!autoAdvance) return { status: 'ready', task: prepared };
    if (!(await this.setupDeliverablePassesGate(projectId, prepared, step.id))) {
      return { status: 'ready', task: prepared };
    }
    if (cascadeDepth + 1 > STEP_CASCADE_CAP) {
      log.warn(`[tasks] cascade cap (${STEP_CASCADE_CAP}) hit for ${prepared.ref}; pausing task.`);
      const paused = await this.setStatus(projectId, prepared.num, 'paused');
      return { status: 'failed', task: paused };
    }
    const cascaded = await this.completeStepInternal(
      projectId,
      prepared.num,
      step.id,
      undefined,
      cascadeDepth + 1,
      // `suppressHandoff` applies only to the entry activation that the
      // create route will dispatch. Once setup auto-advances, the new step
      // must use the ordinary activation lifecycle: it may be a runtime
      // fanout/barrier rather than a model handoff. dispatchTaskEntry also
      // refuses a non-entry step, preventing duplicate model dispatch.
      { cause: 'auto' },
    );
    return { status: 'advanced', task: cascaded.task };
  }

  /**
   * Whether a step's setup may advance it: true unless its completion gate
   * would reject what the setup produced. Judged before completing, because
   * a rejection there is answered as if a live turn heard it: the gate loops
   * the step back to itself and dispatches nobody, so the task sat active
   * with no one working on it. A step that fails here goes to its worker as
   * if the setup had not offered to advance, with no gate attempt spent.
   */
  private async setupDeliverablePassesGate(
    projectId: string,
    task: Task,
    stepId: string,
  ): Promise<boolean> {
    const step = task.craftbook.steps.find((candidate) => candidate.id === stepId);
    if (!step?.gate) return true;
    const gate = normalizeStepGate(step.gate);
    if (gate.at !== 'completion') return true;
    const outcome = await this.evaluateCompletionGate(projectId, task, step, gate).catch(
      (err: unknown) => {
        log.warn(
          `[tasks] ${task.ref} step "${stepId}": gate check after setup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      },
    );
    if (outcome?.decision === 'approve') return true;
    log.info(
      `[tasks] ${task.ref} step "${stepId}": setup offered to advance but the gate would reject — handing the step to its worker`,
    );
    return false;
  }

  private async pauseForStepEntranceFailure(
    projectId: string,
    task: Task,
    step: TaskCraftbookStep,
    ref: ScriptRef,
    detail: string,
  ): Promise<Task> {
    // Whether earlier steps ran tells a reader (and the eval classifier) if the
    // script choked on runtime-owned setup or on work a model produced: a
    // later step's hook can merge files fanout workers wrote.
    const after = task.craftbook.steps.some((s) => s.id !== step.id && s.completedAt)
      ? 'after completed steps'
      : 'before any step completed';
    log.error(
      `[tasks] step onEnter script failed for ${task.ref}/${step.id} (${ref.name}, ${after}): ${detail}`,
    );
    await this.appendNote(projectId, task.num, {
      text: `# Step setup failed — task paused\n\nThe \`onEnter\` script \`${ref.name}\` could not prepare step "${step.name}" (\`${step.id}\`). The assignee was not dispatched because the step's promised inputs may be missing.\n\n${detail}\n\nFix the script/runtime problem, then use Try again so setup runs before the next handoff.`,
      author: { kind: 'workflow' },
      stepId: step.id,
    }).catch(() => {});
    const current = await this.requireTask(projectId, task.num);
    if (current.status !== 'active' || current.activeStepId !== step.id) return current;
    return this.setStatus(projectId, task.num, 'paused');
  }

  /** Prepare the current activation before a retry or another dispatch path. */
  async ensureActiveStepEntered(projectId: string, num: number): Promise<StepEntranceOutcome> {
    const task = await this.requireTask(projectId, num);
    if ((await this.effectiveStatusFor(task)) !== 'active' || !task.activeStepId) {
      return { status: 'not-active', task };
    }
    const step = task.craftbook.steps.find((candidate) => candidate.id === task.activeStepId);
    if (!step) return { status: 'not-active', task };
    return this.runActivatedStepOnEnter(projectId, task, step, 0);
  }

  // ── Notes / sessions ───────────────────────────────────────────

  async listNotes(projectId: string, num: number, stepId?: string): Promise<TaskNote[]> {
    return this.store.listTaskNotes(projectId, num, stepId);
  }

  async appendNote(
    projectId: string,
    num: number,
    input: { text: string; author: TaskNoteAuthor; stepId?: string },
  ): Promise<TaskNote> {
    const note: TaskNote = {
      id: randomUUID().slice(0, 12),
      at: nowIso(),
      author: input.author,
      ...(input.stepId ? { stepId: input.stepId } : {}),
      text: input.text,
    };
    await this.store.appendTaskNote(projectId, num, note);
    const ref = buildTaskRef(projectId, num);
    const authorName = taskNoteActorName(note.author);
    const firstLine = note.text.split('\n')[0]?.slice(0, 80) ?? '';
    await this.history?.log({
      kind: 'tasknote.appended',
      projectId,
      ...(note.author.kind === 'gezel' ? { gezelId: note.author.gezelId } : {}),
      summary: `${authorName} noted on ${ref}: ${firstLine}`,
      details: {
        ref,
        noteId: note.id,
        ...(note.stepId ? { stepId: note.stepId } : {}),
      },
    });
    return note;
  }

  async deleteNote(
    projectId: string,
    num: number,
    noteId: string,
    actor: TaskNoteAuthor,
  ): Promise<TaskNote | null> {
    const removed = await this.store.deleteTaskNote(projectId, num, noteId);
    if (!removed) return null;
    const ref = buildTaskRef(projectId, num);
    const actorName = taskNoteActorName(actor);
    await this.history?.log({
      kind: 'tasknote.deleted',
      projectId,
      ...(actor.kind === 'gezel' ? { gezelId: actor.gezelId } : {}),
      summary: `${actorName} removed a note from ${ref}`,
      details: { ref, noteId },
    });
    return removed;
  }

  async updateNote(
    projectId: string,
    num: number,
    noteId: string,
    text: string,
    actor: TaskNoteAuthor,
  ): Promise<TaskNote | null> {
    const updated = await this.store.updateTaskNote(projectId, num, noteId, text);
    if (!updated) return null;
    const ref = buildTaskRef(projectId, num);
    const actorName = taskNoteActorName(actor);
    const firstLine = text.split('\n')[0]?.slice(0, 80) ?? '';
    await this.history?.log({
      kind: 'tasknote.updated',
      projectId,
      ...(actor.kind === 'gezel' ? { gezelId: actor.gezelId } : {}),
      summary: `${actorName} edited a note on ${ref}: ${firstLine}`,
      details: { ref, noteId },
    });
    return updated;
  }

  async listSessions(projectId: string, num: number): Promise<ChatSessionSummary[]> {
    return this.store.listTaskSessions(buildTaskRef(projectId, num), { projectId });
  }

  // ── Children / spawn / fanout ──────────────────────────────────

  async listChildren(
    parentRef: string,
    opts: { status?: TaskStatus; limit?: number } = {},
  ): Promise<Task[]> {
    const parsed = parseTaskRef(parentRef);
    if (!parsed) return [];
    let children: Task[] = [];
    // The lineage index names the children; each is re-read and must still
    // name this parent, since an entry can outlive its task.
    for (const num of await this.store.listChildTaskNums(parsed.projectId, parentRef)) {
      const task = await this.store.readTask(parsed.projectId, num);
      if (task?.parentTaskRef !== parentRef) continue;
      if ((opts.status === 'active' || opts.status === 'draft') && task.status !== opts.status)
        continue;
      const child = await this.withEffectiveStatus(task);
      if (!opts.status || taskEffectiveStatus(child) === opts.status) children.push(child);
    }
    children.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (opts.limit && opts.limit > 0) children = children.slice(0, opts.limit);
    return children;
  }

  /**
   * Re-fire {@link onStepActivated} for the task's CURRENT active step
   * without moving the step or touching its attempt bookkeeping.
   *
   * Exists for the fanout barrier. A post-fanout step's gate depends on
   * files only the children can write, so `service.ts` declines to
   * dispatch a worker turn into it while children are still active. That
   * hold needs a release: nothing else pokes a spawn host when its last
   * child settles, and without this the parent would sit active forever
   * with a satisfiable gate and nobody to call it.
   *
   * Deliberately NOT `activateStep` — the step is already active, so that
   * method early-returns and never reaches the hook, and re-entering it
   * would re-run `onEnter` and re-stamp `lastActivatedAt` (which the task
   * runner reads as superseding work).
   */
  async redispatchActiveStep(
    projectId: string,
    num: number,
    reason: string,
    opts: { rerunOnEnter?: boolean } = {},
  ): Promise<void> {
    if (!this.onStepActivated) return;
    let task = await this.get(projectId, num);
    if (!task || taskEffectiveStatus(task) !== 'active' || !task.activeStepId) return;
    let step = task.craftbook.steps.find((s) => s.id === task!.activeStepId);
    if (!step) return;
    // A step held behind a fanout barrier ran its setup when it was
    // activated, before any part had finished, so a merge hook merged
    // nothing. Clearing its marker makes the runner run that setup again
    // before the handoff, now that the parts are back. Without it a pull
    // request review's coverage ledger stayed empty after all five batches
    // finished, its gate rejected "reviewed 0 paths" twice, and the run
    // paused (2026-11-29).
    if (opts.rerunOnEnter && step.onEnter !== undefined && step.onEnterCompletedAt) {
      const stepId = step.id;
      const { task: rearmed } = await this.mutateExistingTask(
        projectId,
        num,
        (current) => ({
          ...current,
          craftbook: {
            ...current.craftbook,
            steps: current.craftbook.steps.map((candidate) => {
              if (candidate.id !== stepId) return candidate;
              const { onEnterCompletedAt: _entered, ...rest } = candidate;
              return rest;
            }),
          },
        }),
        { initial: task },
      );
      task = rearmed;
      step = task.craftbook.steps.find((s) => s.id === stepId) ?? step;
    }
    log.info(`[tasks] ${task.ref}: re-dispatching active step "${step.id}" — ${reason}`);
    try {
      await this.onStepActivated({
        projectId,
        task,
        newStep: step,
        completedStep: step,
        kind: 'redispatch',
      });
    } catch (err) {
      log.error(`[tasks] re-dispatch hook failed for ${task.ref}:`, err);
    }
  }

  /**
   * One fire of a schedule host. A host whose spawn template came from a
   * catalog craftbook launches that book as a task of its own through
   * `create()`, like any other launch; only an inline template is cloned
   * by `spawnChild`.
   *
   * The clone skipped everything a launch resolves, because the host's own
   * book is the placeholder step and declares no parameters. Every
   * scheduled run of a book with `workPath: { default: '{{task.dir}}' }`
   * carried a literal `{{workPath}}` into its prompts and gate paths, and
   * paused at its first gate after the gezel had done the work (squisq/22
   * and squisq/23, 2026-10-31). The clone also shared the host's folder
   * across runs, never derived a book's own fanout, and never drafted a
   * proposal for a `diffpackCapable` book that nobody was watching.
   *
   * `runNow` is the person's Run now. A night-shift host's run would
   * otherwise be held until the next shift, which is not what a click
   * asked for, so it drops the night flag. It never stamps `lastRunDay`, so
   * the night's own run still happens (unless the overlap rule finds this
   * one still going).
   */
  async launchScheduledRun(parentRef: string, opts: { runNow?: boolean } = {}): Promise<Task> {
    const parent = await this.getByRef(parentRef);
    if (!parent) throw new Error(`task ${parentRef} not found`);
    const source = parent.sourceCraftbookIds?.find((s) => s.role === 'spawn');
    if (!source) return this.spawnChild(parentRef, undefined, { runNow: opts.runNow === true });
    if (taskEffectiveStatus(parent) !== 'active') {
      throw new Error(
        `task ${parentRef}: cannot launch a scheduled run while its effective status is ${taskEffectiveStatus(parent)}`,
      );
    }
    const template = parent.spawnsCraftbook;
    // The current book, not the host's snapshot: that snapshot was
    // interpolated with the host's context, and a fix to the book should
    // reach the next scheduled run.
    const run = await this.create(
      parent.projectId,
      {
        title: parent.title,
        ...(template?.description ? { description: template.description } : {}),
        craftbookId: source.catalogId,
        ...(source.sourceId ? { craftbookSourceId: source.sourceId } : {}),
        ...(parent.spawnsCraftbookParams ? { craftbookParams: parent.spawnsCraftbookParams } : {}),
        // Only what the host's creator asked for carries: the host's own
        // strategy was resolved against its placeholder step, and on-device it
        // forced every run stepwise past the model's measured strategy. An
        // outcome request fails the launch when the run's book cannot render
        // as one, so an outcome host's runs resolve their strategy afresh.
        ...(parent.requestedStrategy && parent.requestedStrategy !== 'outcome'
          ? { strategy: parent.requestedStrategy }
          : {}),
        ...(parent.strategyOptions ? { strategyOptions: parent.strategyOptions } : {}),
        // A cron fire is as unattended as a night-shift one.
        ...(template?.diffpackCapable ? { deliveryMode: 'propose' as const } : {}),
        ...(parent.nightShift?.enabled && !opts.runNow ? { nightShift: { enabled: true } } : {}),
        ...(parent.roleBasedNameOnlyMode !== undefined
          ? { roleBasedNameOnlyMode: parent.roleBasedNameOnlyMode }
          : {}),
        parentTaskRef: parent.ref,
        createdBy: parent.createdBy,
      },
      {
        ...(parent.cliTrustedScriptHashes
          ? { trustedScriptHashes: parent.cliTrustedScriptHashes }
          : {}),
        // Without the host's gezel a book whose entry step names no role
        // started with nobody on it, and the default overlap rule then skipped
        // every later fire behind that idle run. As a default it fills only
        // what nothing names: an explicit assignee was pinned on every step
        // under generalist and outcome strategies, so a suggested-work host's
        // Crew Lead did all of every run.
        ...(parent.assignee.kind === 'gezel' ? { defaultAssignee: parent.assignee } : {}),
      },
    );
    // `create()` hands only an auto-advanced entry to the activation hook;
    // an ordinary entry is dispatched here, as `spawnChild` does.
    const entryStep =
      run.status === 'active' && run.activeStepId === run.craftbook.entryStepId
        ? run.craftbook.steps.find((step) => step.id === run.activeStepId)
        : undefined;
    if (entryStep && this.onStepActivated) {
      try {
        await this.onStepActivated({
          projectId: run.projectId,
          task: run,
          newStep: entryStep,
          completedStep: entryStep,
          kind: 'entry',
        });
      } catch (err) {
        log.error('[tasks] onStepActivated hook failed on launchScheduledRun:', err);
      }
    }
    return run;
  }

  /**
   * Clone the parent's spawn craftbook into a fresh child task. Child
   * starts at `status: 'active'` with the spawn craftbook's entry step
   * active, which fires the `onStepActivated` hook. `opts.notes` land on the
   * entry step before that dispatch, so the child's first prompt carries them.
   * `opts.runNow` is a person's Run now of an inline-template schedule: see
   * {@link launchScheduledRun}.
   */
  async spawnChild(
    parentRef: string,
    variation?: TaskVariation,
    opts: { notes?: string[]; runNow?: boolean } = {},
  ): Promise<Task> {
    const parent = await this.getByRef(parentRef);
    if (!parent) throw new Error(`task ${parentRef} not found`);
    if (taskEffectiveStatus(parent) !== 'active') {
      throw new Error(
        `task ${parentRef}: cannot spawn a child while its effective status is ${taskEffectiveStatus(parent)}`,
      );
    }
    if (!parent.spawnsCraftbook) {
      throw new Error(`task ${parentRef} has no spawn craftbook`);
    }
    if (parent.spawnsCraftbook.steps.length === 0) {
      throw new Error(`task ${parentRef} spawn craftbook has no steps`);
    }
    const now = nowIso();
    const num = await this.store.nextProjectTaskNum(parent.projectId);

    const { craftbook: childCraftbook, entryStep: firstStep } = snapshotSpawnCraftbook(
      parent,
      parent.spawnsCraftbook,
      num,
      variation,
      now,
    );
    const activeStepId = childCraftbook.entryStepId;
    const inheritedAssignee = inheritedChildAssignee(firstStep, childCraftbook, parent);

    // A child dispatches off its ENTRY STEP's binding — `onStepActivated`
    // reads the step's assignee/suggestedGezelId, never the task assignee.
    // A role-only or binding-less spawn step therefore clones into a child
    // that never gets a turn, and the whole fanout silently stalls
    // (wild-caught: a per-client invoice fanout where role-only children
    // sat idle). `create()` resolves the entry step's role for exactly
    // this reason; mirror it here, then fall back to the inherited assignee
    // so the entry step always carries a concrete gezel to dispatch to.
    await this.maybeResolveStepRole(childCraftbook, activeStepId, parent.projectId);
    if (!firstStep.assignee && !firstStep.suggestedGezelId && inheritedAssignee.kind === 'gezel') {
      firstStep.suggestedGezelId = inheritedAssignee.gezelId;
    }

    const child = buildSpawnedChildTask({
      parent,
      num,
      craftbook: childCraftbook,
      assignee: inheritedAssignee,
      variation,
      now,
      runNow: opts.runNow === true,
      modelRoute: await this.childModelRoute(parent, childCraftbook, inheritedAssignee, now),
    });
    await this.store.createTask(child);

    const contextNote = instanceContextNoteText(variation);
    for (const text of [...(contextNote ? [contextNote] : []), ...(opts.notes ?? [])]) {
      try {
        await this.appendNote(child.projectId, child.num, {
          text,
          author: { kind: 'user' },
          stepId: activeStepId,
        });
      } catch (err) {
        log.warn(
          `[tasks] failed to write spawn notes for ${child.ref}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    await this.history?.log({
      kind: 'task.instance.spawned',
      projectId: parent.projectId,
      ...(child.assignee.kind === 'gezel' ? { gezelId: child.assignee.gezelId } : {}),
      summary: `Spawned ${child.ref} from ${parent.ref}`,
      details: { parentRef: parent.ref, childRef: child.ref, title: child.title },
    });

    const entrance = await this.runActivatedStepOnEnter(child.projectId, child, firstStep, 0);
    if (entrance.status !== 'ready') return this.withEffectiveStatus(entrance.task);
    const preparedChild = entrance.task;
    const preparedFirstStep = preparedChild.craftbook.steps.find(
      (step) => step.id === activeStepId,
    );

    if (preparedFirstStep && this.onStepActivated) {
      try {
        await this.onStepActivated({
          projectId: preparedChild.projectId,
          task: preparedChild,
          newStep: preparedFirstStep,
          completedStep: preparedFirstStep,
          kind: 'entry',
        });
      } catch (err) {
        log.error('[tasks] onStepActivated hook failed on spawnChild:', err);
      }
    }
    return this.withEffectiveStatus(preparedChild);
  }

  /**
   * Create declarative-fanout children from the parent's `fanout` config
   * (if unmaterialized). Idempotent: once `materializedAt` is set,
   * calling again is a no-op.
   */
  async materializeFanout(
    projectId: string,
    num: number,
  ): Promise<{ parent: Task; children: Task[] }> {
    const parent = await this.requireTask(projectId, num);
    if (!parent.fanout) return { parent, children: [] };
    if (parent.fanout.materializedAt) return { parent, children: [] };
    if (!parent.spawnsCraftbook) {
      throw new Error(`task ${parent.ref}: fanout requires a spawn craftbook`);
    }
    const { count, variations } = parent.fanout;
    const children: Task[] = [];
    for (let i = 0; i < count; i++) {
      const variation = variations?.[i];
      children.push(await this.spawnChild(parent.ref, variation));
    }
    const fanout = parent.fanout;
    const { task: withStamp } = await this.mutateExistingTask(projectId, num, (current) => ({
      ...current,
      fanout: { ...fanout, materializedAt: nowIso() },
      updatedAt: nowIso(),
    }));
    await this.history?.log({
      kind: 'task.fanout.materialized',
      projectId,
      summary: `Materialized ${children.length} instance(s) of ${parent.ref}`,
      details: {
        ref: parent.ref,
        count: children.length,
        childRefs: children.map((c) => c.ref),
      },
    });
    return { parent: withStamp, children };
  }

  /**
   * Imperative fanout: spawn N children on demand. Used by the
   * `spawn_task_instances` MCP tool and the task page's Run now key.
   *
   * On a schedule host, a spawn without variations is one more fire of the
   * schedule and goes through {@link launchScheduledRun}, like the scheduler's.
   * Cloning the host's snapshot instead was the squisq/22 failure all over
   * again: a literal `{{workPath}}` in every prompt and gate, and the run
   * writing into the host's folder. Only a spawn that names its variations
   * is an imperative fanout and clones the template.
   */
  async spawnInstances(
    parentRef: string,
    count: number,
    variations?: TaskVariation[],
  ): Promise<Task[]> {
    if (!variations?.length) {
      const parent = await this.getByRef(parentRef);
      if (parent && isScheduleHost(parent)) {
        const runs: Task[] = [];
        for (let i = 0; i < count; i++) {
          runs.push(await this.launchScheduledRun(parentRef, { runNow: true }));
        }
        return runs;
      }
    }
    const children: Task[] = [];
    for (let i = 0; i < count; i++) {
      const variation = variations?.[i];
      children.push(await this.spawnChild(parentRef, variation));
    }
    return children;
  }

  // ── Scheduler hook ─────────────────────────────────────────────

  async recordCronTick(task: Task): Promise<Task> {
    if (!task.cron) return task;
    const now = new Date();
    // The scheduler hands in the task from its sweep, which may predate a
    // user edit; the tick is re-applied to the stored task on conflict.
    const result = await this.mutateTask(
      task.projectId,
      task.num,
      (current) => {
        if (!current.cron) return null;
        return {
          ...current,
          cron: {
            expression: current.cron.expression,
            lastTickAt: now.toISOString(),
            nextTickAt: nextCronFire(parseCron(current.cron.expression), now).toISOString(),
            ...(current.cron.overlap ? { overlap: current.cron.overlap } : {}),
          },
          updatedAt: now.toISOString(),
        };
      },
      { initial: task },
    );
    const updated = result?.written ? result.task : undefined;
    if (!updated?.cron) return result?.task ?? task;
    const activeStep = updated.craftbook.steps.find((s) => s.id === updated.activeStepId);
    await this.history?.log({
      kind: 'task.tick',
      projectId: updated.projectId,
      ...(updated.assignee.kind === 'gezel' ? { gezelId: updated.assignee.gezelId } : {}),
      summary: `Tick on ${updated.ref} — "${updated.title}" (step: ${activeStep?.name ?? updated.activeStepId})`,
      details: {
        ref: updated.ref,
        activeStepId: updated.activeStepId,
        expression: updated.cron.expression,
      },
    });
    return updated;
  }

  /**
   * Stamp a night-shift spawn host's `lastRunDay` with the current night
   * window's day key. Called by the scheduler at child-spawn time — the
   * host's placeholder step never completes, so the step-completion
   * stamping path can't reach it. Together with the scheduler's guard
   * this gives `onceADay` hosts "at most one spawn per night window".
   */
  async recordNightShiftSpawn(ref: string, dayKey: string): Promise<void> {
    const parsed = parseTaskRef(ref);
    if (!parsed) return;
    const at = new Date().toISOString();
    await this.mutateTask(parsed.projectId, parsed.num, (task) =>
      task.nightShift
        ? { ...task, nightShift: { ...task.nightShift, lastRunDay: dayKey }, updatedAt: at }
        : null,
    );
  }

  describeAssignee = describeAssignee;

  private async requireTask(projectId: string, num: number): Promise<Task> {
    const task = await this.store.readTask(projectId, num);
    if (!task) throw new Error(`task ${buildTaskRef(projectId, num)} not found`);
    return task;
  }

  private async retryTaskMutation<T>(mutate: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await mutate();
      } catch (err) {
        if (!(err instanceof TaskWriteConflictError) || attempt >= 2) throw err;
      }
    }
  }

  /**
   * Read-modify-write one task under its optimistic revision. `mutate` maps
   * the task it is handed to the next version, or returns null when that
   * task no longer qualifies (nothing is written). On a revision conflict the
   * task is re-read and `mutate` re-applied, so the concurrent writer's change
   * survives alongside ours: a user edit, or a gate/onExit script calling
   * `task.update` on its own task, would otherwise fail every runtime write
   * that read the task before it.
   *
   * `mutate` may run more than once, so it must be a pure function of its
   * argument. History, notes, hooks and scripts belong after this returns,
   * driven by the task actually written; retrying them would duplicate
   * events and re-run work. Throwing from `mutate` aborts without retry.
   * `initial` seeds the first attempt with a task the caller already read.
   * Returns null when the task does not exist.
   */
  private async mutateTask(
    projectId: string,
    num: number,
    mutate: (current: Task) => Task | null,
    opts: { initial?: Task } = {},
  ): Promise<{ task: Task; written: boolean } | null> {
    let current = opts.initial ?? (await this.store.readTask(projectId, num));
    for (let attempt = 1; current; attempt++) {
      const next = mutate(current);
      if (!next) return { task: current, written: false };
      try {
        await this.store.writeTask(next);
        return { task: next, written: true };
      } catch (err) {
        if (!(err instanceof TaskWriteConflictError) || attempt >= TASK_MUTATION_ATTEMPTS) {
          throw err;
        }
      }
      current = await this.store.readTask(projectId, num);
    }
    return null;
  }

  /** {@link mutateTask} for callers that require the task to exist. */
  private async mutateExistingTask(
    projectId: string,
    num: number,
    mutate: (current: Task) => Task | null,
    opts: { initial?: Task } = {},
  ): Promise<{ task: Task; written: boolean }> {
    const result = await this.mutateTask(projectId, num, mutate, opts);
    if (!result) throw new Error(`task ${buildTaskRef(projectId, num)} not found`);
    return result;
  }

  private async withEffectiveStatus(task: Task): Promise<Task> {
    let effectiveStatus = task.status;
    let parentRef = task.parentTaskRef;
    const visited = new Set([task.ref]);
    while (parentRef && !visited.has(parentRef)) {
      visited.add(parentRef);
      const parsed = parseTaskRef(parentRef);
      if (!parsed) break;
      const parent = await this.store.readTask(parsed.projectId, parsed.num);
      if (!parent) break;
      if (
        parent.status === 'paused' ||
        parent.status === 'complete' ||
        parent.status === 'canceled'
      ) {
        effectiveStatus = parent.status;
      }
      parentRef = parent.parentTaskRef;
    }
    return { ...task, effectiveStatus };
  }

  private async effectiveStatusFor(task: Task): Promise<TaskStatus> {
    return taskEffectiveStatus(await this.withEffectiveStatus(task));
  }
}
