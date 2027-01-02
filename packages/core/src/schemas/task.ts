import { z } from 'zod';
import { MIN_TASK_DESCRIPTION_LENGTH } from '../craftbook-launch.js';
import { TASK_EXECUTION_MODES } from '../generalist-mode.js';
import { parseTaskRef } from '../task-ref.js';
import { TASK_STRATEGIES } from '../task-strategy.js';
import { TaskAssigneeSchema } from './assignee.js';
import { CraftbookContractSchema } from './craftbook-contract.js';
import {
  AdvanceWhenSchema,
  CraftbookBasedOnSchema,
  CraftbookBranchSchema,
  CraftbookCliWorkflowSchema,
  CraftbookCommandNeedSchema,
  CraftbookConnectorNeedSchema,
  CraftbookRecommendationSchema,
  CraftbookSchema,
  CraftbookScriptsSchema,
  CraftbookSpawnSchema,
  CraftbookStepInputSchema,
  CraftbookStepPromptProfileSchema,
  CraftbookStepSchema,
  CraftbookStepToolPolicySchema,
  type CraftbookStepZodSchema,
  CraftbookToolsetNeedSchema,
  ModelNeedSchema,
  ModelTierSchema,
  NewCraftbookStepSchema,
  StepGateUnionSchema,
  StepRunWhenSchema,
} from './craftbook.js';
import { HookSpecSchema } from './hook.js';
import { ReferencedFileSchema, TaskDeliverableSchema } from './referenced-file.js';
import { RetrievalPolicySchema } from './retrieval.js';
import { ScriptRefListSchema } from './script.js';
import { TaskInputRecordSchema, TaskInputSourceSchema } from './task-inputs.js';

// Re-export so existing consumers of `TaskAssignee` from this module keep working.
export { TaskAssigneeSchema };
export type { TaskAssignee } from './assignee.js';

/** Wire twin of `TaskExecutionMode` (core/generalist-mode.ts). */
export const TaskExecutionModeSchema = z.enum(TASK_EXECUTION_MODES);

/** Wire twin of `TaskStrategy` (core/task-strategy.ts). */
export const TaskStrategySchema = z.enum(TASK_STRATEGIES);

/** Variants of the outcome strategy. See `TaskStrategyOptions`. */
export const TaskStrategyOptionsSchema = z
  .object({
    procedure: z.enum(['advisory', 'none']).optional(),
    subagents: z.boolean().optional(),
    contract: z.enum(['enforced', 'shown', 'hidden']).optional(),
    review: z.enum(['self', 'fresh']).optional(),
  })
  .strict();

/**
 * Task workflow status. "Active" tasks are what the scheduler ticks.
 * "Draft" tasks (e.g. a plan being authored) exist and are editable but
 * are inert — never ticked, never dispatched, and not counted as pending
 * "active" work — until activated (draft → active via `TaskManager.activate`).
 * The remaining three are terminal-ish and do not get revisit pings.
 */
export const TaskStatusSchema = z.enum(['draft', 'paused', 'active', 'complete', 'canceled']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/**
 * When a cron fires while an earlier child instance is still running:
 *   - skip:       don't spawn a new child if a non-terminal one exists
 *   - queue:      always spawn; let the handoff runner throttle
 *   - concurrent: always spawn; no overlap guard
 */
export const TaskCronOverlapSchema = z.enum(['skip', 'queue', 'concurrent']);
export type TaskCronOverlap = z.infer<typeof TaskCronOverlapSchema>;

export const TaskCronSchema = z.object({
  expression: z.string(),
  lastTickAt: z.string().optional(),
  nextTickAt: z.string().optional(),
  overlap: TaskCronOverlapSchema.optional(),
});
export type TaskCron = z.infer<typeof TaskCronSchema>;

/**
 * Optional per-child overrides applied on top of the cloned spawn
 * craftbook. Plain string substitution only — no templating engine.
 */
export const TaskVariationSchema = z.object({
  title: z.string().optional(),
  plan: z.string().optional(),
  description: z.string().optional(),
  context: z.record(z.string(), z.string()).optional(),
});
export type TaskVariation = z.infer<typeof TaskVariationSchema>;

/**
 * Declarative fanout: on create, materialize `count` children from the
 * parent's spawn craftbook. Idempotent via `materializedAt`.
 */
export const TaskFanoutSchema = z.object({
  count: z.number().int().positive(),
  variations: z.array(TaskVariationSchema).optional(),
  materializedAt: z.string().optional(),
});
export type TaskFanout = z.infer<typeof TaskFanoutSchema>;

export const NewTaskFanoutSchema = z.object({
  count: z.number().int().positive(),
  variations: z.array(TaskVariationSchema).optional(),
});
export type NewTaskFanout = z.infer<typeof NewTaskFanoutSchema>;

/**
 * Night-shift deferral. A task with `enabled` only gets its handoffs
 * dispatched/advanced while Night Shift mode is ON (configured nightly
 * window or a manual shift) — see `NightShiftManager`. Interactive and
 * scheduled work always preempts it.
 *
 * `onceADay` adds a run-once-per-night guard that composes with
 * `enabled` (the bundled meester oversight task is `{enabled, onceADay}`
 * with no cron). `lastRunDay` is the 'YYYY-MM-DD' night-window day key
 * of the last run. It is stamped from two disjoint sites that can never
 * collide: workable tasks stamp on step completion (they never spawn),
 * and night-shift spawn hosts stamp at child-spawn time in the scheduler
 * (their placeholder step never completes) — giving hosts "at most one
 * spawn per night window" semantics.
 */
export const TaskNightShiftSchema = z.object({
  enabled: z.boolean(),
  onceADay: z.boolean().optional(),
  lastRunDay: z.string().optional(),
});
export type TaskNightShift = z.infer<typeof TaskNightShiftSchema>;

/* ─── Task-embedded craftbook ─────────────────────────────────────────── */

/**
 * A craftbook step embedded in a task carries per-instance lifecycle
 * fields (`createdAt`, optional `completedAt`) on top of the recipe
 * shape. Edge fields are snapshotted from the source craftbook at
 * task-create time — advancement reads from this snapshot, so editing
 * the source craftbook does NOT affect a running task.
 *
 * `attemptCount` / `lastActivatedAt` track how many times the step has
 * been *activated* (handed off to an assignee). A linear run touches
 * each step once (attemptCount 1); a looping craftbook (e.g. build-loop's
 * `evaluate → build` cycle) re-activates a step on every pass, so the
 * count climbs. This is what lets a voorman see "we've poked the dev
 * step 3 times" and decide to re-poke vs. escalate — and what the eval
 * harness reads to confirm a model actually looped and recovered rather
 * than one-shotting.
 */
/**
 * How many times boot rehydration may resume one active step before the
 * task pauses for a human. Each resume re-prefills the whole step context,
 * so an unbounded ladder spends a full model turn on every app start and
 * shows nothing for it. Reset by any activation — see
 * `restartResumeCount`.
 */
export const MAX_RESTART_RESUMES = 3;

/**
 * The lighter model Efficiency mode moved light work to: one step's session,
 * or a whole task under one owner. Stamped by the service at dispatch (a
 * step) or at create (a task), never accepted from a request. `releasedAt`
 * marks the work handed back to the Default model after its one try: a
 * failed check, or a person's Retry.
 */
export const ModelRouteSchema = z.object({
  provider: z.string(),
  model: z.string(),
  at: z.string(),
  /** Why this model, from the ranker or the hosted ladder. */
  reason: z.string().optional(),
  releasedAt: z.string().optional(),
  releaseReason: z.string().optional(),
});
export type ModelRoute = z.infer<typeof ModelRouteSchema>;

const TaskCraftbookStepLifecycleShape = {
  createdAt: z.string(),
  completedAt: z.string().optional(),
  attemptCount: z.number().int().nonnegative().optional(),
  lastActivatedAt: z.string().optional(),
  /**
   * Where this step's evidence checks start reading receipts, when that is
   * earlier than `lastActivatedAt`. A gate that routes its rejections back
   * to its own step starts a fresh pass each time; the step is still the
   * same piece of work, so a test run or source read from an earlier pass
   * still counts. Unset means `lastActivatedAt`.
   */
  evidenceSince: z.string().optional(),
  /**
   * Activation timestamp whose `onEnter` hooks completed successfully.
   * Compared to `lastActivatedAt` so overlapping kickoff/retry paths can
   * distinguish an already-prepared activation from one that still needs
   * its deterministic setup.
   */
  onEnterCompletedAt: z.string().optional(),
  /**
   * Completion-gate rejections since this step last activated. Distinct
   * from `attemptCount` (which counts ACTIVATIONS — loop-backs): a
   * rejection holds the step active without re-activating it. Reset by
   * `bumpStepActivation` so a loop-back grants a fresh budget.
   */
  gateAttempts: z.number().int().nonnegative().optional(),
  /**
   * Rejections that MEASURABLY CONVERGED — the same checks failed on
   * strictly fewer outstanding items than the attempt before (see
   * `gateAttemptHistory[].remaining`). These are what a bounded batch
   * loop produces on every pass but the last, so they are budgeted
   * separately from `gateAttempts`: charging them to the same budget made
   * `maxAttempts` a ceiling on CORPUS SIZE rather than on stalling, and a
   * PR one batch larger than the budget could never finish however well
   * the reviewer worked.
   *
   * Bounded by `GATE_MAX_PROGRESS_ATTEMPTS`. Strict convergence already
   * guarantees termination (the count is a non-negative integer that must
   * fall each pass), but "converging one item per pass across 200 items"
   * is a runaway to whoever is paying for the sessions, so it still ends
   * in a pause-for-help. Reset by `bumpStepActivation` alongside
   * `gateAttempts`, and preserved by the same self-loop carve-out.
   */
  gateProgressAttempts: z.number().int().nonnegative().optional(),
  /**
   * Repeat-reject damper. When the gated deliverable is byte-identical
   * to what the gate last rejected, the runtime returns this cached
   * rejection instead of re-running gate scripts, and the chat nudge
   * dedupes on `messageFingerprint`.
   */
  lastGateReject: z
    .object({
      contentHash: z.string().optional(),
      messageFingerprint: z.string(),
      message: z.string(),
      at: z.string(),
    })
    .optional(),
  /**
   * Anti-stall re-drive bookkeeping for the idle step supervisor
   * (`TaskScheduler.sweepStuckSteps`). `redriveCount` = how many times the
   * supervisor has re-poked THIS active step after it went idle without
   * advancing; `lastRedriveAt` = when it last did (also the cooldown
   * anchor so a re-drive isn't itself read as fresh progress). Distinct
   * from `attemptCount` (activations) and `gateAttempts` (gate
   * rejections), which count model-driven events — these count autonomous
   * re-pokes of a silent assignee. Reset by `bumpStepActivation` so a
   * fresh activation / loop-back grants a fresh re-drive budget.
   */
  redriveCount: z.number().int().nonnegative().optional(),
  lastRedriveAt: z.string().optional(),
  /**
   * Review rounds an outcome task's step has spent (`strategyOptions.review`).
   * A round starts once the contract checks pass; a rejection holds the step
   * without re-activating it, so this survives the fixes the round asks for.
   */
  outcomeReviewRounds: z.number().int().nonnegative().optional(),
  /**
   * Restart-resume bookkeeping. `restartResumeCount` = how many times this
   * step has been re-dispatched by boot rehydration after the process died
   * with it still active; `lastRestartResumeAt` = when it last was.
   *
   * Deliberately NOT charged to `redriveCount`, which counts re-pokes of a
   * SILENT assignee: a step killed by a restart was working, and spending
   * the anti-stall budget on the app quitting would shorten the ladder for
   * the stalls it exists to catch. The two also end differently — a stall
   * escalates to the keurmeester ladder, a restart loop just needs to stop
   * re-running.
   *
   * Reset by `bumpStepActivation`, so any advance or loop-back grants a
   * fresh budget: the count only ever means "resumed this many times
   * WITHOUT finishing this step". Bounded because each resume re-prefills
   * the whole step context — measured at 48k tokens and ~10 minutes on a
   * 27B — so a step that cannot survive a restart quietly burns an engine
   * on every boot forever.
   */
  restartResumeCount: z.number().int().nonnegative().optional(),
  lastRestartResumeAt: z.string().optional(),
  /**
   * Work time of this pass, kept by `accrueTaskWork`: awake time the task
   * spent active on this step while the computer ran it. Reset on
   * re-activation, so a step a gate sent back counts its final pass.
   */
  workMs: z.number().nonnegative().optional(),
  /**
   * Efficiency mode's route for this light step (see {@link ModelRouteSchema}).
   * Survives loop-backs, so a released step stays on the Default model for
   * the rest of the task.
   */
  modelRoute: ModelRouteSchema.optional(),
  /**
   * Rolling reject trail (capped at 8 entries, oldest dropped). One entry
   * per real completion-gate rejection PLUS one per damped byte-identical
   * resubmit (`frozen: true`). `signatureHash` hashes the failing-check
   * IDENTITY set (GateCheckOutcome labels) plus any outstanding-item
   * count those checks report, not prose or bytes — byte churn with an
   * unmoved failure set IS a plateau; a cleared check, or a falling
   * item count, changes the signature and resets the ladder.
   *
   * Deliberately NOT stripped by `bumpStepActivation`: `onReject: <self>`
   * loop gates reset `gateAttempts`/`lastGateReject` on every pass, so
   * this trail is the only cross-activation plateau memory. Self-healing
   * — real progress changes the trailing signature.
   */
  gateAttemptHistory: z
    .array(
      z.object({
        at: z.string(),
        attempt: z.number().int().nonnegative(),
        contentHash: z.string().optional(),
        signatureHash: z.string(),
        messageFingerprint: z.string(),
        /** Failing GateCheckOutcome labels (or `script:<name>`). */
        failedChecks: z.array(z.string()).optional(),
        /**
         * Outstanding-item count summed over the failing checks that
         * report one (`GateCheckOutcome.remaining`); absent when no
         * failing check counts in items. Read against the next
         * rejection's count so a bounded batch loop can say "25 cleared,
         * 18 to go" instead of repeating the same bullets under a
         * "your last edits did not move the gate" opener.
         */
        remaining: z.number().int().nonnegative().optional(),
        /** True when this entry records a damped byte-identical resubmit. */
        frozen: z.boolean().optional(),
      }),
    )
    .optional(),
};
/**
 * Named for the reason {@link CraftbookStepZodSchema} is: every task embeds
 * its steps several times over (`steps`, `sourceSteps`, the task craftbook),
 * and each copy wrote the whole step shape out again.
 */
export interface TaskCraftbookStepZodSchema
  extends z.ZodObject<
    z.core.util.Extend<CraftbookStepZodSchema['shape'], typeof TaskCraftbookStepLifecycleShape>
  > {}
export const TaskCraftbookStepSchema: TaskCraftbookStepZodSchema = CraftbookStepSchema.extend(
  TaskCraftbookStepLifecycleShape,
);
export type TaskCraftbookStep = z.infer<typeof TaskCraftbookStepSchema>;
export type GateAttemptRecord = NonNullable<TaskCraftbookStep['gateAttemptHistory']>[number];

/**
 * The full embedded craftbook copy on a task. Identical structure to
 * `Craftbook` except that steps carry per-instance lifecycle fields.
 *
 * `triggers`, `hooks`, `toolsets`, and `connectors` are snapshotted from
 * the source craftbook at task-create time so live tasks remain insulated
 * from edits to the catalog template. `toolsets` is needed here so the chat
 * session's auto-allow derivation can read it without re-resolving the
 * catalog book; `connectors` records the corpus the task was launched
 * against.
 */
export const TaskCraftbookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  version: z.string().optional(),
  basedOn: CraftbookBasedOnSchema.optional(),
  plan: z.string().optional(),
  defaultAssignee: TaskAssigneeSchema.optional(),
  steps: z.array(TaskCraftbookStepSchema).min(1),
  entryStepId: z.string().min(1),
  triggers: z.array(z.string()).optional(),
  hooks: z.array(HookSpecSchema).optional(),
  /** Invocation schema retained with the task snapshot for audit/UI context. */
  paramSchema: z.record(z.string(), z.unknown()).optional(),
  cliWorkflow: CraftbookCliWorkflowSchema.optional(),
  toolsets: z.array(CraftbookToolsetNeedSchema).optional(),
  connectors: z.array(CraftbookConnectorNeedSchema).optional(),
  /** Soft "works better with" hints snapshotted for UI copy — see CraftbookRecommendationSchema. */
  recommends: z.array(CraftbookRecommendationSchema).optional(),
  /** Command needs snapshotted for kickoff approval — see CraftbookCommandNeedSchema. */
  commands: z.array(CraftbookCommandNeedSchema).optional(),
  /**
   * Embedded script sources snapshotted from the source craftbook, so the
   * task's gate/lifecycle scripts execute from its own copy — `scope:
   * 'craftbook'` refs resolve here first, project-installed copy second.
   */
  scripts: CraftbookScriptsSchema.optional(),
  /**
   * Declarative per-item fanout config, snapshotted from the source
   * craftbook so the runtime reads it at fanout time (the `spawnFanout`
   * step's activation reads `spawn.overFile` from the workspace). See
   * {@link CraftbookSpawnSchema}.
   */
  spawn: CraftbookSpawnSchema.optional(),
  /**
   * Snapshotted from the source craftbook: this book is authored
   * mode-agnostic and an invocation may run it in drafting mode. See
   * `CraftbookSchema.diffpackCapable`; whether THIS run actually drafts is
   * `TaskSchema.diffpackId`, resolved at create.
   */
  diffpackCapable: z.boolean().optional(),
  /** Whole-book model-tier floor snapshotted from the source craftbook. */
  capabilityFloor: ModelTierSchema.optional(),
  /** Whole-book model need snapshotted from the source craftbook. */
  modelNeed: ModelNeedSchema.optional(),
  /** The book's contract, snapshotted so the task is held to the bar it launched with. */
  contract: CraftbookContractSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /**
   * Tier the embedded book was collapse-rendered for (D3). Stamped by
   * the tier-collapse pass at handoff dispatch; presence means "already
   * rendered — do not re-collapse". One-way in v1: gates are carried
   * verbatim, so a later re-route to a bigger model just walks fewer
   * steps.
   */
  renderedForTier: ModelTierSchema.optional(),
  /**
   * Set when the book was folded into one outcome step for the `outcome`
   * strategy. A reader that does not know it sees a one-step book.
   */
  renderedAs: z.enum(['outcome']).optional(),
  /**
   * The recipe's own steps (and fanout template steps), kept by the outcome
   * render so the tools its procedure names stay on the session's surface.
   * Never walked: `steps` is the book the task runs.
   */
  sourceSteps: z.array(TaskCraftbookStepSchema).optional(),
});
export type TaskCraftbook = z.infer<typeof TaskCraftbookSchema>;

/**
 * Provenance for a task's embedded craftbooks — which catalog template
 * and version each was copied from. `role: 'main'` corresponds to
 * `task.craftbook` (the recipe this task walks); `role: 'spawn'`
 * corresponds to `task.spawnsCraftbook` (the template cloned into
 * children for schedule-hosts and fanouts). Inline-steps tasks have an
 * empty array — they're task-native content with no source.
 */
export const TaskCraftbookSourceSchema = z.object({
  role: z.enum(['main', 'spawn']),
  catalogId: z.string(),
  version: z.string().optional(),
  /** Source identifier from the catalog (e.g. "bundled", "local"). */
  sourceId: z.string().optional(),
});
export type TaskCraftbookSource = z.infer<typeof TaskCraftbookSourceSchema>;

/* ─── Task outcomes ───────────────────────────────────────────────────── */

/**
 * A single expected outcome of a task: prose stating what should be
 * created or updated at successful completion (e.g. "An `index.html`
 * containing a playable snake game with score and a game-over screen").
 *
 * Structured as a list so each outcome can be individually verified — the
 * task's terminal verification step stamps `met` + `evidence` (an artifact
 * path or note) per outcome, and a completion gate (`checkOutcomesMet`)
 * can require every outcome to be met before the task closes.
 */
export const OutcomeSchema = z.object({
  id: z.string(),
  text: z.string().min(1),
  met: z.boolean().optional(),
  evidence: z.string().optional(),
  verifiedAt: z.string().optional(),
});
export type Outcome = z.infer<typeof OutcomeSchema>;

/* ─── Reference list ──────────────────────────────────────────────────── */

/** Size limits on a reference list: it is rendered into every step's system prompt. */
export const TASK_REFERENCE_LIMITS = {
  items: 5,
  titleChars: 160,
  snippetChars: 240,
} as const;

/**
 * One indexed reference entry that matched a craftbook task's subject at
 * launch: a knowledge-catalog document (cited by its `knowledge://` URI) or
 * a shared-library document (by path). Citation plus a short snippet — never
 * the document body.
 */
export const TaskReferenceSchema = z.object({
  source: z.enum(['knowledge', 'shared']),
  title: z.string().min(1).max(TASK_REFERENCE_LIMITS.titleChars),
  /** `knowledge://` citation URI; opens with `read_document`. */
  uri: z.string().optional(),
  /** Shared-library path; opens with `read_document`. */
  path: z.string().optional(),
  catalogId: z.string().optional(),
  catalogVersion: z.string().optional(),
  snippet: z.string().max(TASK_REFERENCE_LIMITS.snippetChars).optional(),
});
export type TaskReference = z.infer<typeof TaskReferenceSchema>;

/**
 * The reference list a craftbook task was launched with. Searched once for
 * the task's subject when a person or the Meester starts a book from the
 * get-go, frozen on the task, and named in every step's prompt as untrusted
 * evidence. Service-stamped only — never part of a create request.
 */
export const TaskReferencesSchema = z.object({
  /** The subject that was searched (the book's main content param). */
  subject: z.string(),
  gatheredAt: z.string(),
  items: z.array(TaskReferenceSchema).max(TASK_REFERENCE_LIMITS.items),
  /** How the items were chosen from the search's candidates — counts only. */
  selection: z
    .object({
      method: z.enum(['lexical', 'relevance-model', 'mixed']),
      modelId: z.string().optional(),
      /** What the relevance model did when one was on: scored, partial, cold, timeout, … */
      modelStatus: z.string().optional(),
      candidates: z.number().int().nonnegative(),
      /** Rejected candidates per decision reason (`RETRIEVAL_DECISION_REASONS`). */
      rejected: z.record(z.string(), z.number().int().nonnegative()),
      ms: z.number().int().nonnegative(),
    })
    .optional(),
});
export type TaskReferences = z.infer<typeof TaskReferencesSchema>;

/**
 * Code checked out for one run to read instead of the project's workspace.
 * Today only a pull request's head: a review that verifies its findings in
 * the project's own folder reads whatever branch the person has checked
 * out, with whatever they have not committed, which is not the pull request.
 *
 * Holds identity only. The folder is derived from the project's repository
 * and `ownerNum` (git/pull-checkouts.ts), so a task record never carries a
 * path a later reader would trust.
 */
export const TaskCheckoutSchema = z.object({
  kind: z.literal('pull-request'),
  number: z.number().int().positive(),
  /** The commit checked out. */
  headSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  /**
   * The task whose launch made the checkout, which names its folder. Fanout
   * children inherit the record verbatim and read the same folder; only the
   * owner settling removes it.
   */
  ownerNum: z.number().int().positive(),
});
export type TaskCheckout = z.infer<typeof TaskCheckoutSchema>;

/* ─── Task ────────────────────────────────────────────────────────────── */

/**
 * Task aggregate shape. `description` is permissive on read; the create
 * request enforces the min-40 length. `plan` is the voorman's evolving
 * approach — distinct from per-step notes and not every task needs one.
 * Derived API fields such as `effectiveStatus` are stripped before
 * persistence; every other field is the durable task record.
 *
 * Three shapes, derived from fields:
 *   - Regular task: `craftbook` set with own steps; `spawnsCraftbook` unset; `activeStepId` set.
 *   - Schedule host / pure spawn: `craftbook` is a minimal placeholder
 *     (e.g. one "wait for tick" step); `spawnsCraftbook` is the template
 *     cloned into children; `cron` set.
 *   - Coordinator: own `craftbook` AND `spawnsCraftbook` both meaningful.
 *
 * A child instance has `parentTaskRef` set to its host's ref.
 */
export const TaskSchema = z.object({
  /** Optimistic concurrency token for the persisted task aggregate. Legacy records start at zero. */
  revision: z.number().int().nonnegative().optional(),
  projectId: z.string(),
  num: z.number().int().positive(),
  ref: z.string(),
  title: z.string(),
  description: z.string().optional(),
  plan: z.string().optional(),
  /**
   * Expected outcomes — prose of what should be created/updated at
   * successful completion, each individually verifiable. Authored during
   * planning; checked by the terminal verification step. See `OutcomeSchema`.
   */
  outcomes: z.array(OutcomeSchema).optional(),
  status: TaskStatusSchema,
  /**
   * Runtime lifecycle after parent inheritance. A child whose parent (or
   * any ancestor) is paused, complete, or canceled implicitly has that
   * status without overwriting its own durable `status`. Omitted on disk and
   * on legacy callers; task read/list surfaces populate it.
   */
  effectiveStatus: TaskStatusSchema.optional(),
  /** Portable runner snapshot, never persisted. An active step may be idle. */
  foregroundState: z.enum(['working', 'waiting', 'idle']).optional(),
  assignee: TaskAssigneeSchema,
  /**
   * The assignee was derived, not chosen — it mirrors whoever the ENTRY
   * step's `suggestedRole` resolved to. Set when a task is created
   * without a named assignee; cleared the moment anyone pins one.
   *
   * A draft carries the flag with an interim `{kind:'user'}` assignee:
   * drafts resolve no roles (that would create gezels for a task that
   * may never run), so `activate()` is the first moment a concrete
   * specialist exists to point at.
   */
  assigneeAuto: z.boolean().optional(),
  /**
   * How this task executes — resolved ONCE from `config.generalistMode`
   * and the executing provider when the task was created (or activated
   * from a draft), inherited verbatim by fanout children, never
   * re-evaluated. `generalist`: one owner gezel pinned on every step, one
   * continuous session across steps, the union of every step's tools.
   * `stepwise` (and absent, for records that predate the field): a
   * specialist per `suggestedRole`, a fresh session per gezel change.
   */
  executionMode: TaskExecutionModeSchema.optional(),
  /**
   * The strategy this task runs under, resolved with `executionMode` and
   * never re-evaluated. `outcome` runs with `executionMode: 'generalist'`
   * and an outcome-rendered book. Absent on records that predate it, where
   * `executionMode` is the strategy.
   */
  strategy: TaskStrategySchema.optional(),
  /**
   * The strategy the creator asked for, when they named one; absent under
   * `auto`. A schedule host's own `strategy` was resolved against its
   * one-step placeholder, so its runs inherit this instead and otherwise
   * resolve their own, as a change to the model or the setting should reach.
   */
  requestedStrategy: TaskStrategySchema.optional(),
  strategyOptions: TaskStrategyOptionsSchema.optional(),
  /**
   * Efficiency mode moved this whole task to a lighter model: decided at
   * create when one owner runs a book whose every step is light, and
   * inherited by fanout children. A released route runs on the Default
   * model from the next dispatch. See {@link ModelRouteSchema}.
   */
  modelRoute: ModelRouteSchema.optional(),
  craftbook: TaskCraftbookSchema,
  spawnsCraftbook: TaskCraftbookSchema.optional(),
  sourceCraftbookIds: z.array(TaskCraftbookSourceSchema).optional(),
  /**
   * Invocation-time parameter values supplied when this task was
   * launched from a parameterized craftbook (the command launcher).
   * Stringified for the CLI round-trip; the declared types live on the
   * craftbook's `paramSchema`. Surfaced directly in every task-scoped
   * prompt so later specialists retain the authoritative inputs even when
   * an invocation path did not also stamp an entry-step note.
   */
  craftbookParams: z.record(z.string(), z.string()).optional(),
  /**
   * The resolved craftbook inputs — the files this run works on — keyed by
   * param. Stamped by the service at create and inherited verbatim by fanout
   * children; each param's resolved path is also in `craftbookParams`. See
   * docs/craftbook-inputs.md.
   */
  inputs: z.record(z.string(), TaskInputRecordSchema).optional(),
  /**
   * Indexed reference material that matched this task's subject at launch.
   * Stamped by the service at create and inherited verbatim by fanout
   * children, like `inputs`.
   */
  references: TaskReferencesSchema.optional(),
  /** Exact script sources trusted by an explicit CLI launch; immutable through task edits. */
  cliTrustedScriptHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  /**
   * Invocation parameters for a schedule/fanout host's child template.
   * Copied to each spawned child's `craftbookParams`.
   */
  spawnsCraftbookParams: z.record(z.string(), z.string()).optional(),
  activeStepId: z.string().optional(),
  parentTaskRef: z.string().optional(),
  /** Chat session whose turn launched this task, when one exists. */
  launchSessionId: z.string().optional(),
  /**
   * The person's message this task is working on: the thread and the
   * message's timestamp (with its id when the host stamped one). Every task a
   * request causes carries the same ref, so a request's progress reads as one
   * tracker however many tasks and sessions the crew used. Stamped by the
   * service at create (`deriveTaskRequestRef`) and inherited by fanout
   * children; never set by callers. Absent on older tasks, which derive it at
   * read time.
   */
  requestRef: z
    .object({
      sessionId: z.string(),
      at: z.string(),
      messageId: z.string().optional(),
    })
    .optional(),
  /**
   * This task's working folder inside the project's ARTIFACTS drawer
   * (e.g. `tasks/12`). Stamped by the service at create time — never by
   * callers — and inherited verbatim by fanout children: shards write
   * into the host's folder so collect-barrier gates interpolated with
   * the host's number keep resolving. Absent on tasks created before
   * the convention existed; readers fall back to `tasks/<num>`.
   */
  artifactDir: z.string().optional(),
  /**
   * When set, this task drafts a diffpack instead of editing the workspace:
   * its session's workspace-write tools are re-rooted at
   * `artifacts/diffpacks/<diffpackId>/after/`, reads fall through to the real
   * file, and `apply_patch` is withheld so the model never hand-authors a
   * hunk. Stamped by the service at create / fanout-materialize time — never
   * by callers, because it is a capability boundary, not a preference.
   */
  diffpackId: z.string().optional(),
  /**
   * The code this task reads in place of the project's workspace: a pull
   * request's head, checked out read-only for the run. While set, workspace
   * reads by this task's sessions (`read_file`, `grep_files`, `list_dir`,
   * `stat`, `find_files`) see that tree, and workspace writes are refused.
   * Stamped by the service at create from connector prep, never by callers,
   * and inherited verbatim by fanout children. See `TaskCheckoutSchema`.
   */
  checkout: TaskCheckoutSchema.optional(),
  /**
   * Provenance for service-materialized tasks (today: project-type
   * schedule hosts). The dedup key that makes re-applying a type
   * idempotent — apply scans for a matching origin instead of creating a
   * second host. Deliberately absent from `CreateTaskRequestSchema`:
   * models and HTTP callers can't stamp it; only the service does, via
   * `TaskManager.create` extras.
   */
  origin: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('project-type-schedule'),
        typeId: z.string(),
        /** Schedule identity within the type — craftbook id, `#N`-suffixed on repeats. */
        scheduleKey: z.string(),
      }),
      z.object({
        /**
         * A durable control surface for work executed by the service
         * itself. `managedByGezelId` is presentation/provenance only:
         * the user assignee remains in place so TaskRunner never opens
         * a duplicate model session for the system loop.
         */
        kind: z.literal('system-job'),
        jobId: z.string(),
        managedByGezelId: z.string().optional(),
      }),
      z.object({
        /** A fix task linked back to one durable project-local BW issue. */
        kind: z.literal('boekwachter-issue'),
        issueRef: z.string().regex(/^BW-[1-9]\d*$/),
        path: z.string().min(1),
      }),
      z.object({
        /**
         * An invoke_craftbook call keyed to one persisted root chat turn.
         * The HTTP task boundary uses this opaque digest to return the first
         * still-active task when a provider continuation repeats the call.
         */
        kind: z.literal('craftbook-invocation'),
        key: z.string().regex(/^craftbook-root-v1:[a-f0-9]{64}$/),
      }),
      z.object({
        /** Durable workflow request identity, including completed and canceled tasks. */
        kind: z.literal('workflow-invocation'),
        key: z.string().regex(/^workflow-v1:[a-f0-9]{64}$/),
        requestHash: z.string().regex(/^[a-f0-9]{64}$/),
      }),
      z.object({
        /**
         * A host materialized from a gezel template's `suggestedCraftbooks`
         * entry via the suggested-work layer. `suggestionKey` is the
         * entry's key within the template (`<craftbookId>` or
         * `<craftbookId>#N` on repeats) — together with `templateId` it is
         * the toggle identity: enable resurrects a matching paused host
         * instead of creating a second one.
         */
        kind: z.literal('gezel-suggested-craftbook'),
        templateId: z.string(),
        suggestionKey: z.string(),
      }),
      z.object({
        /**
         * A run a person's lookout started when its camera saw what it was
         * told to watch for. Unattended by definition: it never asks
         * questions, and at most one live run per lookout exists.
         */
        kind: z.literal('lookout'),
        lookoutId: z.string(),
        firingId: z.string(),
        episodeId: z.string(),
      }),
    ])
    .optional(),
  cron: TaskCronSchema.optional(),
  nightShift: TaskNightShiftSchema.optional(),
  fanout: TaskFanoutSchema.optional(),
  /**
   * Handoff payload stamped by the most recent approving gate script.
   * Injected verbatim into the next step's handoff seed prompt (and
   * readable by scripts via `tasks.read`); replaced on each approval.
   */
  lastGateHandoff: z
    .object({
      fromStepId: z.string(),
      toStepId: z.string().optional(),
      message: z.string(),
      params: z.record(z.string(), z.unknown()).optional(),
      at: z.string(),
    })
    .optional(),
  /**
   * Naming presentation inherited from the session that launched this
   * workflow. Task handoffs create fresh sessions (and may be rehydrated
   * after restart), so they cannot rely on the launcher's session record
   * still being available when the next step starts.
   */
  roleBasedNameOnlyMode: z.boolean().optional(),
  /**
   * Work time, kept by `accrueTaskWork` on every write: awake time the task
   * spent active while the computer ran it. Pauses, a closed laptop and
   * sleep add nothing, so duration estimates assume the computer stays on.
   * Absent on tasks created before it was kept; `workedThrough` is when it
   * was last brought up to date.
   */
  workMs: z.number().nonnegative().optional(),
  workedThrough: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  createdBy: TaskAssigneeSchema,
});
export type Task = z.infer<typeof TaskSchema>;

const PARENT_OWNED_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'paused',
  'complete',
  'canceled',
]);

/** Read the runtime status when present, with a safe fallback for old data. */
export function taskEffectiveStatus(task: Pick<Task, 'status' | 'effectiveStatus'>): TaskStatus {
  return task.effectiveStatus ?? task.status;
}

/**
 * Decorate a task collection with parent-aware runtime statuses.
 *
 * The parent's own effective status is used, so inheritance is recursive.
 * Active/draft ancestors do not mask a child's own status. Missing parents
 * and malformed cycles fail closed to each task's durable status.
 */
export function withEffectiveTaskStatuses(tasks: readonly Task[]): Task[] {
  const byRef = new Map(tasks.map((task) => [task.ref, task]));
  const memo = new Map<string, TaskStatus>();
  const resolving = new Set<string>();

  const resolve = (task: Task): TaskStatus => {
    const cached = memo.get(task.ref);
    if (cached) return cached;
    if (resolving.has(task.ref)) return task.status;

    resolving.add(task.ref);
    const parent = task.parentTaskRef ? byRef.get(task.parentTaskRef) : undefined;
    const parentStatus = parent ? resolve(parent) : undefined;
    const effective =
      parentStatus && PARENT_OWNED_TASK_STATUSES.has(parentStatus) ? parentStatus : task.status;
    resolving.delete(task.ref);
    memo.set(task.ref, effective);
    return effective;
  };

  return tasks.map((task) => ({ ...task, effectiveStatus: resolve(task) }));
}

/* ─── Create / update requests ────────────────────────────────────────── */

/**
 * `description` is required at creation (min 40 chars). The idea is the
 * caller (usually the Meester) forces itself to state the job-to-be-done
 * in terms of what success looks like for the user — a voorman landing
 * on the task later can read it and actually know what they're solving.
 *
 * Exactly one of `craftbookId` (resolved from the catalog) or `steps`
 * (inline blueprint baked into an embedded ad-hoc craftbook) must be
 * provided for the main craftbook. The spawn-side is optional and
 * follows the same XOR; only meaningful when `cron` or `fanout` is
 * supplied.
 */
export const CreateTaskRequestSchema = z
  .object({
    title: z.string().min(1),
    description: z.string().min(MIN_TASK_DESCRIPTION_LENGTH),
    plan: z.string().optional(),
    outcomes: z.array(OutcomeSchema).optional(),
    /**
     * Who owns the task. Omit it on a craftbook whose entry step names a
     * `suggestedRole` and the resolved specialist becomes the assignee —
     * naming one here would only be an arbitrary pick that the role
     * resolution overrides at step level anyway. Falls back to the user
     * when nothing resolves. See `TaskSchema.assigneeAuto`.
     */
    assignee: TaskAssigneeSchema.optional(),
    /**
     * Initial status. Defaults to 'active'. Pass 'draft' to create an
     * inert task (e.g. a plan being authored) that won't tick or dispatch
     * until `activate`d. Drafts may not be schedule hosts.
     */
    status: z.enum(['draft', 'active']).optional(),
    /** Resolve the main craftbook from the catalog by id. */
    craftbookId: z.string().optional(),
    /** Catalog source id, when distinguishing local from bundled etc. */
    craftbookSourceId: z.string().optional(),
    /** Specific catalog version of the main craftbook. */
    craftbookVersion: z.string().optional(),
    /** Inline blueprint for the main craftbook (mutually exclusive with craftbookId). */
    steps: z.array(NewCraftbookStepSchema).optional(),
    /** Optional entry step id when supplying inline steps; defaults to first step. */
    entryStepId: z.string().optional(),
    /** Invocation-time param values for the main craftbook (launcher). */
    craftbookParams: z.record(z.string(), z.string()).optional(),
    /**
     * Sources for the main craftbook's input params, keyed by param. An input
     * param absent here falls back to its `craftbookParams` string, read as a
     * workspace path (or an artifacts path when prefixed `artifacts:`).
     */
    inputs: z.record(z.string(), TaskInputSourceSchema).optional(),
    /** Owner/CLI opt-in to best-effort network isolation for this recipe's script snapshot. */
    trustScripts: z.boolean().optional(),
    /** Invocation-time param values copied to each spawned child. */
    spawnsCraftbookParams: z.record(z.string(), z.string()).optional(),
    /** Spawn-side (for schedule hosts and fanouts): catalog reference. */
    spawnsCraftbookId: z.string().optional(),
    spawnsCraftbookSourceId: z.string().optional(),
    spawnsCraftbookVersion: z.string().optional(),
    spawnsSteps: z.array(NewCraftbookStepSchema).optional(),
    spawnsEntryStepId: z.string().optional(),
    parentTaskRef: z.string().optional(),
    /**
     * Chat session launching this task. The MCP runtime stamps its own
     * session id so the entry worker can be represented as a child thread.
     */
    launchSessionId: z.string().optional(),
    cron: z
      .object({
        expression: z.string(),
        overlap: TaskCronOverlapSchema.optional(),
      })
      .optional(),
    nightShift: z
      .object({
        enabled: z.boolean(),
        onceADay: z.boolean().optional(),
      })
      .optional(),
    fanout: NewTaskFanoutSchema.optional(),
    createdBy: TaskAssigneeSchema.optional(),
    /** Preserve the launcher's naming presentation across task handoffs. */
    roleBasedNameOnlyMode: z.boolean().optional(),
    /**
     * How the run's file edits land, for a `diffpackCapable` craftbook:
     * `'edit'` writes the workspace directly, `'propose'` drafts a diffpack
     * change proposal the user reviews and applies, and `'auto'` (the
     * default when absent) proposes for unattended runs (night-shift/cron,
     * or a workspace the crew cannot write) and edits otherwise.
     * `'propose'` on a book that is not `diffpackCapable` is rejected —
     * the book's gates would judge the wrong tree. `'edit'` never overrides
     * a service-internal `draftsDiffpack` binding: that flag is a capability
     * boundary owned by the caller that knows the run's intent (see
     * `TaskSchema.diffpackId`).
     */
    deliveryMode: z.enum(['auto', 'edit', 'propose']).optional(),
    /**
     * Per-invocation override of `config.generalistMode` for this task:
     * `generalist` / `stepwise` force the execution mode, `auto` (the
     * default when absent) resolves it from the install setting and the
     * executing provider. A launcher's lever (evals, the task composer) —
     * deliberately not exposed on the model-facing MCP tool schemas, since a
     * model must not pick its own mode.
     */
    executionMode: z.enum(['auto', 'generalist', 'stepwise']).optional(),
    /**
     * Per-invocation strategy, outranking `executionMode`. A launcher's lever
     * like `executionMode`, never on a model-facing tool schema. Asking for
     * `outcome` on a book that cannot be folded into one step is an error.
     */
    strategy: z.enum(['auto', ...TASK_STRATEGIES]).optional(),
    strategyOptions: TaskStrategyOptionsSchema.optional(),
    /**
     * Enqueue the entry-step handoff immediately after create — the
     * single-channel kickoff (there is no "tell a gezel about work"
     * separate from "hand a gezel the work"). The worker starts in a
     * task-scoped session with the step prompt + gate contract
     * in-prompt. Invalid on drafts (they kick off via `activate`) and
     * on cron/fanout hosts (their children dispatch via their own
     * activation hooks — flag-dispatching the host would double-engage).
     */
    dispatchEntry: z.boolean().optional(),
    /**
     * Internal invoke_craftbook idempotency digest. The task route converts
     * it into service-owned Task.origin provenance; ordinary create_task
     * callers omit it.
     */
    /** CLI workflow replay identity; reuse never resets task state or gates. */
    workflowInvocationKey: z
      .string()
      .regex(/^workflow-v1:[a-f0-9]{64}$/)
      .optional(),
    craftbookInvocationKey: z
      .string()
      .regex(/^craftbook-root-v1:[a-f0-9]{64}$/)
      .optional(),
  })
  .refine((v) => !(v.workflowInvocationKey && v.craftbookInvocationKey), {
    message: 'Use only one invocation key',
    path: ['workflowInvocationKey'],
  })
  .refine((v) => !!v.craftbookId !== !!(v.steps && v.steps.length > 0), {
    message: 'exactly one of craftbookId or steps must be provided for the main craftbook',
    path: ['craftbookId'],
  })
  .refine(
    (v) => {
      const hasSpawnRef = !!v.spawnsCraftbookId;
      const hasSpawnInline = !!(v.spawnsSteps && v.spawnsSteps.length > 0);
      // Both unset is fine (no spawn side). One set is fine. Both set is not.
      return !(hasSpawnRef && hasSpawnInline);
    },
    {
      message: 'spawnsCraftbookId and spawnsSteps are mutually exclusive',
      path: ['spawnsCraftbookId'],
    },
  )
  .refine(
    (v) => {
      const hasSpawn = !!v.spawnsCraftbookId || !!(v.spawnsSteps && v.spawnsSteps.length > 0);
      // spawn-side only makes sense when this task spawns children.
      if (!hasSpawn) return true;
      return !!v.cron || !!v.fanout;
    },
    {
      message: 'spawn craftbook only valid when cron or fanout is set',
      path: ['spawnsCraftbookId'],
    },
  )
  .refine(
    (v) =>
      !v.spawnsCraftbookParams ||
      !!v.spawnsCraftbookId ||
      !!(v.spawnsSteps && v.spawnsSteps.length > 0),
    {
      message: 'spawn craftbook params require spawnsCraftbookId or spawnsSteps',
      path: ['spawnsCraftbookParams'],
    },
  )
  .refine((v) => v.status !== 'draft' || (!v.cron && !v.fanout), {
    message: 'a draft task cannot have a cron schedule or fanout',
    path: ['status'],
  })
  .refine((v) => v.dispatchEntry !== true || (v.status !== 'draft' && !v.cron && !v.fanout), {
    message:
      'dispatchEntry is only valid on an immediately-active, non-spawning task (drafts kick off via activate; cron/fanout children dispatch themselves)',
    path: ['dispatchEntry'],
  });
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const UpdateTaskRequestSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  plan: z.string().optional(),
  /** Expected outcomes. `null` clears them. See `OutcomeSchema`. */
  outcomes: z.array(OutcomeSchema).nullable().optional(),
  assignee: TaskAssigneeSchema.optional(),
  cron: z
    .object({
      expression: z.string(),
      overlap: TaskCronOverlapSchema.optional(),
    })
    .nullable()
    .optional(),
  nightShift: z
    .object({
      enabled: z.boolean(),
      onceADay: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  fanout: NewTaskFanoutSchema.nullable().optional(),
  /**
   * Replace a host's child-invocation params (copied to each spawned
   * child's `craftbookParams`). Only meaningful on spawn hosts; `null`
   * clears them.
   */
  spawnsCraftbookParams: z.record(z.string(), z.string()).nullable().optional(),
});
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

export const SpawnTaskInstancesRequestSchema = z.object({
  count: z.number().int().positive().optional(),
  variations: z.array(TaskVariationSchema).optional(),
});
export type SpawnTaskInstancesRequest = z.infer<typeof SpawnTaskInstancesRequestSchema>;

export const SetTaskStatusRequestSchema = z.object({ status: TaskStatusSchema });
export type SetTaskStatusRequest = z.infer<typeof SetTaskStatusRequestSchema>;

export const CompleteStepRequestSchema = z.object({
  next: z.string().optional(),
  /**
   * Bypass the step's completion gate. User-only affordance (the UI's
   * "Complete anyway"); the MCP tool deliberately does not expose it.
   */
  force: z.boolean().optional(),
});
export type CompleteStepRequest = z.infer<typeof CompleteStepRequestSchema>;

/**
 * Result of a held completion attempt. When the gate rejects or an `onExit`
 * hook fails, `task` retains the active step and `gate` carries the
 * prescriptive failure for the caller to surface. The field remains named
 * `gate` for wire compatibility with older clients.
 */
export const CompleteStepGateInfoSchema = z.object({
  decision: z.literal('reject'),
  message: z.string(),
  /** Zero means the gate infrastructure failed before judging the deliverable. */
  attempt: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  paused: z.boolean(),
  infrastructureError: z.boolean().optional(),
  /** Present when an onExit hook, rather than the declarative gate, held completion. */
  hook: z.literal('onExit').optional(),
  /** Present when an outcome review, rather than a failed check, held completion. */
  review: z.enum(['self', 'fresh']).optional(),
  scriptRuns: z
    .array(
      z.object({
        scriptName: z.string(),
        runId: z.string().optional(),
        error: z.string().optional(),
        logsTail: z.string().optional(),
      }),
    )
    .optional(),
});
export type CompleteStepGateInfo = z.infer<typeof CompleteStepGateInfoSchema>;

// Preserve schema references in declarations instead of expanding the full
// task shape again for every response that embeds it.
export const CompleteStepResponseSchema: z.ZodObject<{
  task: typeof TaskSchema;
  gate: z.ZodOptional<typeof CompleteStepGateInfoSchema>;
}> = z.object({
  task: TaskSchema,
  gate: CompleteStepGateInfoSchema.optional(),
});
export type CompleteStepResponse = z.infer<typeof CompleteStepResponseSchema>;

/**
 * Patch a single embedded step's mutable fields. `undefined` leaves a
 * field untouched; `null` (on the nullable fields) clears it. Mirrors
 * `UpdateTaskRequest`'s nullable-vs-undefined semantics.
 *
 * Covers the FULL craftbook-step surface (not just description/prompt/
 * assignee) so the shared craftbook editor can drive a task's embedded
 * craftbook exactly like a standalone template — relabel, re-role, and
 * rewire routing/gates/auto-advance. Edits that touch edges
 * (`next`/`branches`/`gate`/`terminal`/`advanceWhen`) are graph-validated
 * after merge.
 */
export const UpdateTaskStepRequestSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  prompt: z.string().optional(),
  suggestedRole: z.string().nullable().optional(),
  /** Per-step indexed-context policy. `null` restores inherited behavior. */
  retrieval: RetrievalPolicySchema.nullable().optional(),
  /** Reduced prompt context for bounded procedure-only work. `null` restores the full prompt. */
  promptProfile: CraftbookStepPromptProfileSchema.nullable().optional(),
  /** Per-step subtractive tool/output policy. `null` restores inherited behavior. */
  toolPolicy: CraftbookStepToolPolicySchema.nullable().optional(),
  assignee: TaskAssigneeSchema.nullable().optional(),
  suggestedGezelId: z.string().nullable().optional(),
  /** Step automation hooks (single ref or ordered list). `null` detaches. */
  onEnter: ScriptRefListSchema.nullable().optional(),
  onExit: ScriptRefListSchema.nullable().optional(),
  /** Required file inputs for the step. `null` clears the declaration. */
  consumes: z.array(CraftbookStepInputSchema).min(1).nullable().optional(),
  /** Auto-advance contract. `null` clears it. */
  advanceWhen: AdvanceWhenSchema.nullable().optional(),
  /** Run only when an earlier owner answer asked for it. `null` clears it. */
  runWhen: StepRunWhenSchema.nullable().optional(),
  /** The end-of-step gate (current or legacy shape). `null` clears it. */
  gate: StepGateUnionSchema.nullable().optional(),
  /** Default outgoing edge (step id). `null` clears it. */
  next: z.string().nullable().optional(),
  /** Conditional routing. `null` clears it. */
  branches: z.array(CraftbookBranchSchema).nullable().optional(),
  /** Whether this step ends the craftbook. */
  terminal: z.boolean().optional(),
});
export type UpdateTaskStepRequest = z.infer<typeof UpdateTaskStepRequestSchema>;

export const UpdateTaskStepResponseSchema: z.ZodObject<{
  task: typeof TaskSchema;
}> = z.object({
  task: TaskSchema,
});
export type UpdateTaskStepResponse = z.infer<typeof UpdateTaskStepResponseSchema>;

/**
 * Patch the overall metadata of a task's embedded craftbook (its
 * name/description/plan/defaultAssignee) and its `entryStepId`. The
 * craftbook *structure* (steps) is edited via the step routes; this is
 * the book-level surface. `undefined` leaves a field untouched; `null`
 * clears the nullable ones.
 */
export const UpdateTaskCraftbookRequestSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  plan: z.string().nullable().optional(),
  defaultAssignee: TaskAssigneeSchema.nullable().optional(),
  entryStepId: z.string().optional(),
});
export type UpdateTaskCraftbookRequest = z.infer<typeof UpdateTaskCraftbookRequestSchema>;

export const NewTaskStepSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  prompt: z.string().optional(),
  suggestedGezelId: z.string().optional(),
  assignee: TaskAssigneeSchema.optional(),
});
export type NewTaskStep = z.infer<typeof NewTaskStepSchema>;

/**
 * Why a task that is `active` and assigned still has not produced any
 * chat. Ordered from "moving shortly" to "parked on purpose".
 *
 * `'dispatching'` means the runner has handed the handoff to a provider.
 * It holds for as long as that session is in flight, not just until the
 * first message lands — so a surface that reads it as "nothing to show
 * yet" must check `sessionId` against what it can already see.
 */
export const TaskWaitReasonSchema = z.enum([
  'dispatching',
  'provider-busy',
  'night-shift',
  'night-quota',
  'engagement-off',
  'engagement-paused',
  'queued',
]);
export type TaskWaitReason = z.infer<typeof TaskWaitReasonSchema>;

/**
 * Runtime queue position for one task, as the TaskRunner sees it right
 * now. Deliberately NOT part of {@link TaskSchema}: unlike its stable
 * aggregate fields (including the recomputable `effectiveStatus`), this
 * exists only while a daemon is running.
 *
 * Carried as a sibling of `tasks` for the same reason `terminalEntries`
 * rides beside `messages` on the timeline response — chat-only consumers
 * shouldn't pay for runner-shaped optional fields on every task record.
 */
export const TaskWaitStateSchema = z.object({
  // Plain string, not `TaskRefSchema`: that helper is declared further
  // down this module and would be in its temporal dead zone here. This
  // field is outbound-only — the daemon builds it from a task it just
  // read, so there is no untrusted ref to validate.
  ref: z.string(),
  reason: TaskWaitReasonSchema,
  /** Gezel the queued step belongs to. */
  gezelId: z.string(),
  stepId: z.string().optional(),
  /**
   * The handoff session the dispatch is running in. Only ever set for
   * `'dispatching'` — queued work has no session yet. It is what lets a
   * chat surface tell "handed off, nothing to show" apart from "handed
   * off and already talking": a brand-new handoff session's live rows
   * carry no `taskRef` until the first canonical refresh, so the session
   * id is the only correlation available while the turn is in flight.
   */
  sessionId: z.string().optional(),
  /** ISO time the handoff went onto the queue. */
  since: z.string(),
  /**
   * With `'night-quota'`: what it waits for is a spending limit on the
   * person's OpenRouter key, which only they can set.
   */
  needsSpendingLimit: z.boolean().optional(),
  /**
   * With `'night-quota'`: what it waits for is the person letting night work
   * use their OpenAI or Anthropic API key. Known by day too, so they hear it
   * before the night the work was meant for.
   */
  needsKeyPermission: z.boolean().optional(),
});
export type TaskWaitState = z.infer<typeof TaskWaitStateSchema>;

export const ListTasksResponseSchema: z.ZodObject<{
  tasks: z.ZodArray<typeof TaskSchema>;
  waiting: z.ZodOptional<z.ZodArray<typeof TaskWaitStateSchema>>;
}> = z.object({
  tasks: z.array(TaskSchema),
  /**
   * Queue state for whichever of `tasks` the runner is currently holding
   * or dispatching. Absent on daemons with no runner wired.
   */
  waiting: z.array(TaskWaitStateSchema).optional(),
});
export type ListTasksResponse = z.infer<typeof ListTasksResponseSchema>;

export const TaskResponseSchema: typeof TaskSchema = TaskSchema;
export type TaskResponse = z.infer<typeof TaskResponseSchema>;

/* ─── Task notes ──────────────────────────────────────────────────────── */

export const TaskNoteAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('gezel'), gezelId: z.string(), name: z.string() }),
  z.object({ kind: z.literal('user') }),
  /**
   * Written by Gezel itself: gate verdicts, pauses, setup and script failures.
   * These were once stored as `user`, so the app showed a gate's rejection as
   * "You" and the model read it as the person's instruction. An older build
   * drops a note line it cannot parse, so it hides these instead of failing.
   */
  z.object({ kind: z.literal('workflow') }),
]);
export type TaskNoteAuthor = z.infer<typeof TaskNoteAuthorSchema>;

export const TaskNoteSchema = z.object({
  id: z.string(),
  at: z.string(),
  author: TaskNoteAuthorSchema,
  stepId: z.string().optional(),
  text: z.string(),
  /**
   * Real project files the note names, resolved when notes are read — never
   * persisted, so a file written after the note still links. Same resolver
   * and same meaning as `ChatMessage.referencedFiles`.
   */
  referencedFiles: z.array(ReferencedFileSchema).optional(),
});
export type TaskNote = z.infer<typeof TaskNoteSchema>;

export const ListTaskNotesResponseSchema = z.object({
  notes: z.array(TaskNoteSchema),
});
export type ListTaskNotesResponse = z.infer<typeof ListTaskNotesResponseSchema>;

/**
 * `GET /api/projects/:id/tasks/:num/outputs` — what a task has made so far.
 * Read live, so an in-flight task shows its deliverable the moment it lands.
 */
export const TaskOutputsResponseSchema = z.object({
  /** The finished file, or null while the task has not made one. */
  deliverable: TaskDeliverableSchema.nullable(),
  /** Every file the task made that still exists, the deliverable first. */
  outputs: z.array(ReferencedFileSchema),
});
export type TaskOutputsResponse = z.infer<typeof TaskOutputsResponseSchema>;

export const AppendTaskNoteRequestSchema = z.object({
  text: z.string().min(1),
  stepId: z.string().optional(),
});
export type AppendTaskNoteRequest = z.infer<typeof AppendTaskNoteRequestSchema>;

export const AppendTaskNoteResponseSchema = z.object({
  note: TaskNoteSchema,
});
export type AppendTaskNoteResponse = z.infer<typeof AppendTaskNoteResponseSchema>;

export const UpdateTaskNoteRequestSchema = z.object({
  text: z.string().min(1),
});
export type UpdateTaskNoteRequest = z.infer<typeof UpdateTaskNoteRequestSchema>;

export const UpdateTaskNoteResponseSchema = z.object({
  note: TaskNoteSchema,
});
export type UpdateTaskNoteResponse = z.infer<typeof UpdateTaskNoteResponseSchema>;

/* ─── Helpers ─────────────────────────────────────────────────────────── */

export { parseTaskRef, taskRef } from '../task-ref.js';

/** Canonical `projectId/num` task reference accepted at API/tool boundaries. */
export const TaskRefSchema = z.string().refine((ref) => parseTaskRef(ref) !== null, {
  message: 'task ref must use projectId/num form',
});

/**
 * A schedule host is a task whose primary purpose is spawning children
 * — it has a `spawnsCraftbook` template and a `cron` schedule.
 */
export function isScheduleHost(task: Task): boolean {
  return !!task.spawnsCraftbook && !!task.cron;
}

/**
 * A draft task: created but inert. Not ticked by the scheduler, never
 * dispatches a handoff, and not counted as pending "active" work — until
 * activated (draft → active via `TaskManager.activate`).
 */
export function isDraftTask(task: { status: TaskStatus }): boolean {
  return task.status === 'draft';
}

/**
 * A task that spawns children via cron or fanout (regardless of whether
 * it has its own meaningful main work).
 */
export function spawnsChildren(task: Task): boolean {
  return !!task.spawnsCraftbook && (!!task.cron || !!task.fanout);
}

/** A task deferred to Night Shift mode (only dispatches while the shift is ON). */
export function isNightShiftTask(task: Task): boolean {
  return task.nightShift?.enabled === true;
}

/**
 * Whether a night-shift task still has work to do on `today` (a local
 * 'YYYY-MM-DD' date). Drives the manager's "are there pending night-shift
 * tasks?" sweep and its drain-then-latch decision. A `onceADay` task that
 * already ran today is no longer pending.
 */
export function isPendingNightShiftTask(task: Task, today: string): boolean {
  if (task.status !== 'active') return false;
  if (!isNightShiftTask(task)) return false;
  // A cron/fanout schedule host isn't itself workable — its spawned
  // children are the night-shift work. Counting the host as "pending"
  // would keep the shift from ever latching off (the host stays active
  // forever), so exclude it.
  if (spawnsChildren(task)) return false;
  if (task.nightShift?.onceADay && task.nightShift.lastRunDay === today) return false;
  return true;
}
