/**
 * TaskRunner
 *
 * Paces step-handoff dispatches so a voorman advancing 50 tasks at
 * once doesn't blast 50 simultaneous LLM requests at the provider.
 * Sits between `TaskManager.completeStep` (which fires
 * `onStepActivated`) and `ChatManager.startHandoffSession` (which
 * spawns a session + sends).
 *
 * ## Flow
 *
 * Before this layer: the `onStepActivated` hook called
 * `chat.startHandoffSession` directly, producing one HTTP send per
 * advancement. Fine for 1–5 advancements, disastrous for 50.
 *
 * After this layer:
 *   1. Advancement fires → `enqueueHandoff(...)` appends a
 *      `PendingHandoff` to an in-memory queue.
 *   2. A ticker (default 5s) walks the queue in FIFO order and
 *      dispatches anything whose target provider has a free slot
 *      (`provider.queue.hasCapacity('background')`).
 *   3. Dispatched handoffs call `startHandoffSession` as before —
 *      but because that path now goes through the ProviderQueue,
 *      the actual LLM turn just inherits a normal slot reservation.
 *
 * ## Cancellation
 *
 * When a task transitions to `paused` / `complete` / `canceled`
 * while still queued, the next tick filters it out. No sessions
 * are spawned for work the user decided to abandon.
 *
 * ## Startup rehydration
 *
 * The queue is in-memory, but tasks are canonical on disk. On
 * service boot, `rehydrateFromStore` scans all `active` tasks and
 * enqueues a handoff for any whose current phase has an assignee
 * and no open session yet. This backfills pending work the
 * previous process was supposed to do before it stopped. The final
 * dispatch boundary prepares any unmarked `onEnter` setup first, so a
 * process that stopped between activation and setup cannot hand a worker
 * incomplete inputs after restart.
 */

import {
  type ModelTier,
  type Task,
  type TaskCraftbookStep,
  type TaskWaitReason,
  type TaskWaitState,
  createLogger,
  effectiveCapabilityFloor,
  getEngagementMode,
  isTaskWorkAllowed,
  parseTaskRef,
  projectAllowsUnattendedWork,
  stepRoutesLight,
  taskEffectiveStatus,
} from '@bendyline/gezel';
import { isLocalProvider as isPooledLocalProvider } from '@bendyline/gezel-inference/internal/providers/native/engine-key';
import type {
  LLMProvider,
  ProviderName,
} from '@bendyline/gezel-inference/internal/providers/types';
import type { TaskHandoffHoldReason } from '@bendyline/gezel/queue-status';
import type { Store } from '../fs/store.js';
import { readTaskWithEffectiveStatus } from './effective-status.js';
import { pausesForPausedCrew } from './fanout-barrier.js';
import { mainBookSource, stepOwnerGezelId } from './manager.js';
import type { QuotaReserveHold } from './night-quota-gate.js';

const log = createLogger('tasks');

export interface PendingHandoff {
  /** `{projectId}/{num}` ref of the task. */
  taskRef: string;
  stepId: string;
  /** Gezel the step is assigned to. */
  gezelId: string;
  projectId: string;
  /** Display name of the previous step's gezel, if any — used in the seed prompt. */
  fromGezelName?: string;
  /**
   * Id of the previous step's gezel, if any. Carried alongside the name so
   * the seed can tell a real handoff from a same-gezel step advance — a
   * craftbook whose steps collapse onto one specialist would otherwise
   * read "Koray has handed step report to you" to Koray.
   */
  fromGezelId?: string;
  /**
   * `'entry'` for a fresh launch (no prior step), `'retry'` for a
   * user-driven "try again" on a task that paused for help; defaults to
   * `'handoff'`.
   */
  kind?: 'handoff' | 'entry' | 'retry';
  /** Step activation timestamp captured when this handoff was enqueued. */
  activationAt?: string;
  /** Reuse the latest persisted session for this task step after a service restart. */
  resumeExisting?: boolean;
  enqueuedAt: number;
  /** Monotonic id for stable sort + debugging. */
  id: number;
  /**
   * Why this item is still on the queue, recomputed every tick.
   * `undefined` means "ready — it goes out as soon as a slot frees".
   *
   * Seeded at enqueue from the caller's `nightShift` flag so a night task
   * activated during the day is filed as scheduled work immediately,
   * rather than counting as a backlog item for the up-to-one-tick window
   * before the first `tick` reads it back off disk.
   *
   * `'night-quota'` — the shift is ON but this handoff's resolved provider
   * is inside the configured cloud quota reserve; re-checked every tick so
   * a mid-window quota reset releases it.
   */
  heldFor?: 'night-shift' | 'night-quota' | 'provider-busy';
  /** Which rule holds it, with `heldFor: 'night-quota'`. */
  quotaRule?: QuotaReserveHold['rule'];
  /**
   * Start of this handoff's current unbroken run of provider-capacity holds.
   * Cleared on dispatch. Drives the starvation bound — see
   * {@link DEFAULT_PROVIDER_BUSY_STARVATION_MS}.
   */
  providerBusySince?: number;
}

/**
 * How long a handoff may wait for a free provider slot before it is admitted
 * behind the work already there.
 *
 * Holding while the engine is busy is right for a moment: it keeps cancellable
 * work off the provider and leaves the foreground slot to typed chat. It is
 * wrong without a bound. On a one-slot local engine, a steady stream of chat
 * turns — gezel-to-gezel handoffs, coordinator nudges — rarely leaves an idle
 * instant for a tick to land on, and the pooled summary counts queued turns as
 * occupancy too. Wild-caught on 2026-09-23 (gemma4-31b): four craftbooks sat
 * with their next step queued here for 7 to 55 minutes, the scheduler reading
 * "already queued or in flight" every 30 s, until the run was declared stuck
 * with the deliverables otherwise done. An admitted handoff still waits its
 * turn — the provider queue runs interactive work first — so the bound costs
 * foreground chat nothing.
 */
const DEFAULT_PROVIDER_BUSY_STARVATION_MS = 60_000;

/** One side of the pending split — see {@link TaskRunner.snapshot}. */
export interface TaskHandoffBucket {
  count: number;
  byGezel: Record<string, number>;
}

export interface TaskRehydrationResult {
  /** Active gezel-owned tasks eligible for reconciliation. */
  taskRefs: string[];
  /** Eligible work subject to Night Shift admission. */
  nightShiftTaskRefs: string[];
  /**
   * Tasks NOT resumed because the step has already been resumed past its
   * restart budget without finishing — each is paused for a human. Named
   * separately so a boot that resumes less than it found says so instead
   * of reporting a shorter list with no explanation.
   */
  heldTaskRefs: string[];
}

export interface TaskRunnerDispatcher {
  /**
   * Actually kick off the handoff. Called by the runner when a slot
   * frees up on the target provider. In production this wraps
   * `ChatManager.startHandoffSession`.
   */
  startHandoffSession(args: {
    gezelId: string;
    projectId: string;
    taskRef: string;
    stepId: string;
    fromGezelName?: string;
    fromGezelId?: string;
    kind?: 'handoff' | 'entry' | 'retry';
    /** Naming presentation pinned by the task that owns this handoff. */
    roleBasedNameOnlyMode?: boolean;
    /**
     * Queue lane for the dispatched turn. Task handoffs travel
     * `'background'` so a typed chat always drains first; Night Shift also
     * marks its turns ambient so they wait for the configured quiet window.
     */
    lane?: 'interactive' | 'background';
    /**
     * Apply the install's Night Shift provider/model defaults, and hold the
     * turn for the quiet window (see `EnqueueRequest.ambient`).
     */
    nightShift?: boolean;
    /**
     * Effective capability floor of a light step (see
     * `effectiveCapabilityFloor`): the lowest tier its lighter model may
     * have under Efficiency mode.
     */
    capabilityFloor?: ModelTier;
    /**
     * The step is light work: under Efficiency mode ChatManager may run it
     * on a lighter model (chat/model-routing.ts). Absent: the Default model.
     */
    lightWork?: boolean;
    /** Book join key for per-model gate evidence in the routing ranker. */
    bookCatalogId?: string;
    /** Continue the latest persisted task-step session instead of opening a duplicate. */
    resumeExisting?: boolean;
  }): Promise<{ sessionId: string }>;

  /**
   * Cancel a dispatched handoff whose task/activation is no longer current.
   * `pass` names the dispatch when the task is still live, so a session that
   * has since moved on to another of the task's steps or passes can keep its
   * live turn; it is omitted when the task itself stopped.
   */
  cancelHandoffSession?(
    sessionId: string,
    pass?: { taskRef: string; stepId: string; activationAt?: string },
  ): Promise<{ cancelled: boolean }>;

  /** True while the dispatched handoff's first turn is queued or running. */
  isHandoffSessionActive?(sessionId: string): boolean | Promise<boolean>;

  /**
   * Look up the provider name the target gezel resolves to — the runner
   * needs this to pick the right queue for backpressure decisions.
   */
  resolveProviderName(gezelId: string, opts?: { nightShift?: boolean }): Promise<ProviderName>;

  /** Fetch an already-initialized provider so the runner can read its queue. */
  getProvider(name: ProviderName): LLMProvider | null;

  /**
   * Initialize a cold provider before admission. Production supplies this so
   * a boot-time fanout cannot mistake "not initialized yet" for unlimited
   * capacity. Native engines defer model selection to dispatch and use the
   * conservative one-wide admission fallback. Optional for test dispatchers.
   */
  ensureProvider?(name: ProviderName): Promise<LLMProvider | null>;

  /**
   * Read-only capacity for pool-routed local providers. Their model-specific
   * provider queues are not addressable through `getProvider(name)`, but the
   * resident pool can fold those queues into one provider-level summary.
   */
  getPooledProviderQueueSummary?(name: ProviderName): {
    running: number;
    runningBackground: number;
    queuedInteractive: number;
    queuedBackground: number;
    backgroundConcurrency: number;
    maxConcurrency: number;
    /** See `BatchCapability.taskConcurrency`; absent means the background width. */
    taskConcurrency?: number;
    active: Array<{ sessionId?: string }>;
    pending: Array<{ sessionId?: string }>;
  } | null;
}

/**
 * How many task sessions the runner holds open on a provider at once, when
 * its engine asks for fewer than the background lane admits. Undefined
 * leaves admission to the lane caps.
 */
export function taskSessionWidth(
  provider: Pick<LLMProvider, 'batch'> | null | undefined,
  pooled: { taskConcurrency?: number } | null | undefined,
): number | undefined {
  const declared = provider?.batch?.taskConcurrency ?? pooled?.taskConcurrency;
  if (typeof declared !== 'number' || !Number.isFinite(declared)) return undefined;
  return Math.max(1, Math.floor(declared));
}

export interface TaskRunnerOptions {
  store: Store;
  dispatcher: TaskRunnerDispatcher;
  /**
   * Prepare a current step's deterministic `onEnter` work before dispatch.
   * Optional for lightweight runner tests; production wires TaskManager's
   * durable preparation path here.
   */
  prepareActiveStep?: (
    projectId: string,
    num: number,
  ) => Promise<{
    status: 'ready' | 'advanced' | 'failed' | 'not-active';
    task: Task;
  }>;
  /**
   * Count (and bound) restart resumes of one active step. Production wires
   * `TaskManager.noteRestartResume`, which pauses the task once a step has
   * been resumed past its budget without finishing. Optional for
   * lightweight runner tests; absent means resume without bookkeeping.
   */
  noteRestartResume?: (
    projectId: string,
    num: number,
    stepId: string,
  ) => Promise<{ count: number; exhausted: boolean }>;
  /**
   * Pause a task for help after its dispatch failed permanently. The
   * dispatcher has spent its own bounded retries by the time it rejects, so
   * dropping the handoff left the task active with nothing queued — and the
   * stall sweep will not nudge into a session whose last turn aborted. An
   * invoice-run task sat dead like that for ninety minutes (2026-09-18).
   */
  pauseAfterFailedDispatch?: (args: {
    projectId: string;
    num: number;
    stepId: string;
    taskRef: string;
    detail: string;
  }) => Promise<void>;
  /**
   * Tick cadence. 5000ms is plenty — a tick too fast is noise; too
   * slow and the queue feels sluggish after a provider drains.
   */
  tickIntervalMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Override for {@link DEFAULT_PROVIDER_BUSY_STARVATION_MS}. */
  providerBusyStarvationMs?: number;
  /**
   * Synchronous read of Night Shift active state. While OFF, handoffs for
   * night-shift tasks are held on the queue rather than dispatched.
   * Defaults to always-off.
   */
  isNightShiftActive?: () => boolean;
  /**
   * Whether a night-shift task still has work to do TODAY — false for a
   * `onceADay` task that already ran (its `lastRunDay` is today). Lets a
   * self-looping daily task (e.g. the meester oversight) be held after its
   * single daily run instead of re-dispatching in a tight loop. Defaults
   * to "always pending" (only the active-shift gate applies).
   */
  isNightShiftPending?: (task: Task) => boolean;
  /**
   * True while the night-shift index catch-up sweep runs. Night-shift
   * handoffs stay held on the queue until it finishes, so batch work starts
   * against a current static + AI index instead of racing the indexer for
   * the engine. Defaults to never-active.
   */
  isIndexCatchUpActive?: () => boolean;
  /**
   * Quota-reserve verdict for a night handoff's resolved provider. A
   * non-null hold keeps the handoff on the queue (`heldFor: 'night-quota'`)
   * without touching in-flight turns — admission-only, like every other
   * gate here. Defaults to always-allow.
   */
  nightQuotaHold?: (provider: ProviderName) => Promise<QuotaReserveHold | null>;
  /**
   * Whether a task parked for tonight is also waiting for the person to let
   * night work use an API key. Answers from the night shift's last look, so
   * asking costs nothing. Defaults to no.
   */
  nightNeedsKeyPermission?: (taskRef: string) => boolean;
}

export class TaskRunner {
  private readonly store: Store;
  private readonly dispatcher: TaskRunnerDispatcher;
  private readonly prepareActiveStep: TaskRunnerOptions['prepareActiveStep'];
  private readonly noteRestartResume: TaskRunnerOptions['noteRestartResume'];
  private readonly pauseAfterFailedDispatch: TaskRunnerOptions['pauseAfterFailedDispatch'];
  private readonly tickIntervalMs: number;
  private readonly now: () => number;
  private readonly providerBusyStarvationMs: number;
  private readonly isNightShiftActive: () => boolean;
  private readonly isNightShiftPending: (task: Task) => boolean;
  private readonly isIndexCatchUpActive: () => boolean;
  private readonly nightQuotaHold: (provider: ProviderName) => Promise<QuotaReserveHold | null>;
  private readonly nightNeedsKeyPermission: (taskRef: string) => boolean;
  private readonly pending: PendingHandoff[] = [];
  private readonly activeDispatches = new Map<
    string,
    {
      sessionId: string;
      taskRef: string;
      stepId: string;
      gezelId: string;
      providerName?: ProviderName;
      activationAt?: string;
      /** When the handoff left the queue — the `since` a UI counts up from. */
      dispatchedAt: number;
    }
  >();
  /**
   * Child tasks admitted into one declarative-fanout cohort. Admission lasts
   * for the child's whole task, not one step, so a two-step shard completes
   * read → review before the scheduler opens another sibling and displaces
   * its local-model prefix cache. Keyed by parent + provider because those
   * are the resources whose live background width defines the window.
   */
  private readonly fanoutAdmissions = new Map<string, Set<string>>();
  private nextId = 1;
  /** Why `dispatchable` work isn't moving, as of the last tick. */
  private holdReason: TaskHandoffHoldReason | undefined;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** Resolves while a tick is in flight — prevents overlapping ticks. */
  private tickInFlight: Promise<void> | null = null;

  constructor(opts: TaskRunnerOptions) {
    this.store = opts.store;
    this.dispatcher = opts.dispatcher;
    this.prepareActiveStep = opts.prepareActiveStep;
    this.noteRestartResume = opts.noteRestartResume;
    this.pauseAfterFailedDispatch = opts.pauseAfterFailedDispatch;
    this.tickIntervalMs = opts.tickIntervalMs ?? 5_000;
    this.now = opts.now ?? Date.now;
    this.providerBusyStarvationMs =
      opts.providerBusyStarvationMs ?? DEFAULT_PROVIDER_BUSY_STARVATION_MS;
    this.isNightShiftActive = opts.isNightShiftActive ?? (() => false);
    this.isNightShiftPending = opts.isNightShiftPending ?? (() => true);
    this.isIndexCatchUpActive = opts.isIndexCatchUpActive ?? (() => false);
    this.nightQuotaHold = opts.nightQuotaHold ?? (async () => null);
    this.nightNeedsKeyPermission = opts.nightNeedsKeyPermission ?? (() => false);
  }

  start(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      void this.wake();
    }, this.tickIntervalMs);
    // Node's `setInterval` keeps the event loop alive — unref so this
    // doesn't block process shutdown in CLI contexts.
    this.ticker.unref?.();
  }

  async stop(): Promise<void> {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    if (this.tickInFlight) await this.tickInFlight;
  }

  enqueueHandoff(
    handoff: Omit<PendingHandoff, 'enqueuedAt' | 'id' | 'heldFor'> & {
      /**
       * Whether the task carries `nightShift.enabled`. Callers have the task
       * in hand; passing it lets the snapshot classify the item as scheduled
       * work from the moment it lands instead of one tick later.
       */
      nightShift?: boolean;
    },
  ): void {
    const key = handoffKey(handoff);
    const existing = this.pending.find((candidate) => handoffKey(candidate) === key);
    if (existing) {
      // Retrying a paused task reactivates it, and that status change
      // reconciles the project first, queuing a restart-resume for the same
      // activation. Suppressing the retry behind it ran the step under the
      // restart seed ("The service restarted…") instead of "read your notes,
      // take a different approach" (Nemotron Cascade author-fanout,
      // 2026-12-31). The retry also decides whether its thread resumes.
      if (handoff.kind === 'retry' && existing.kind !== 'retry') {
        existing.kind = 'retry';
        if (handoff.resumeExisting) existing.resumeExisting = true;
        else delete existing.resumeExisting;
        log.debug(`[task-runner] pending handoff became the retry that duplicated it: ${key}`);
        return;
      }
      log.debug(`[task-runner] duplicate pending handoff suppressed: ${key}`);
      return;
    }
    const { nightShift, ...rest } = handoff;
    this.pending.push({
      ...rest,
      ...(nightShift && !this.isNightShiftActive() ? { heldFor: 'night-shift' as const } : {}),
      enqueuedAt: this.now(),
      id: this.nextId++,
    });
  }

  /**
   * True while this step already has a handoff queued (for example, held by
   * fanout admission or provider backpressure) or a dispatch in flight. The
   * stuck-step sweep consults this before re-driving: a queued handoff is
   * work the runner will start on its own schedule, not a stall — re-driving
   * it through `messageGezel` bypasses admission and starts N concurrent
   * turns on a one-slot engine (wild-caught: five fanout children of
   * `fanout-stories` blasted at once onto MLX at the 8-minute stall bar).
   */
  hasHandoffFor(taskRef: string, stepId: string): boolean {
    if (this.pending.some((h) => h.taskRef === taskRef && h.stepId === stepId)) return true;
    for (const dispatch of this.activeDispatches.values()) {
      if (dispatch.taskRef === taskRef && dispatch.stepId === stepId) return true;
    }
    return false;
  }

  /**
   * True while any task step in this project has a handoff in flight, or
   * queued to go out on the runner's own schedule. A handoff held for the
   * Night Shift or its quota is scheduled work, not live work, so it does
   * not count. The Meester's check-in consults this: between two steps
   * nobody is mid-turn, and a check-in fired into that gap took the engine
   * ahead of the next step and set the lead re-briefing the worker in a
   * second session (pull-request-review, 2026-11-29, twice in five runs).
   */
  hasLiveHandoffInProject(projectId: string): boolean {
    const live = (h: PendingHandoff) =>
      h.projectId === projectId && h.heldFor !== 'night-shift' && h.heldFor !== 'night-quota';
    if (this.pending.some(live)) return true;
    for (const dispatch of this.activeDispatches.values()) {
      if (parseTaskRef(dispatch.taskRef)?.projectId === projectId) return true;
    }
    return false;
  }

  /**
   * True while the Night Shift gate holds this task: the shift is off, or a
   * `onceADay` task already ran tonight. The stuck-step sweep consults this
   * too. A self-looping daily task (the Meester's oversight review) sits
   * active on its re-armed step until tomorrow by design, and re-driving it
   * re-ran a finished night's review three times into a session whose pass
   * was over (2026-10-08).
   */
  isHeldForNightShift(task: Task): boolean {
    return (
      task.nightShift?.enabled === true &&
      (!this.isNightShiftActive() || !this.isNightShiftPending(task))
    );
  }

  /**
   * Transfer an already-running dispatch to a fresh activation of the same
   * task step. Completion-gate self-loops driven by the active model turn do
   * not enqueue a replacement handoff—the current turn consumes the verdict
   * and repairs the deliverable—so the dispatch must follow the new
   * `lastActivatedAt`. Otherwise `pruneActiveDispatches` treats it as
   * superseded and aborts the healthy recovery turn.
   *
   * Returns true when a matching live dispatch was found. Sessions started
   * outside TaskRunner are intentionally a no-op.
   */
  adoptActiveDispatchActivation(args: {
    taskRef: string;
    stepId: string;
    gezelId: string;
    activationAt: string;
  }): boolean {
    let adopted = false;
    for (const [key, dispatch] of [...this.activeDispatches]) {
      if (
        dispatch.taskRef !== args.taskRef ||
        dispatch.stepId !== args.stepId ||
        dispatch.gezelId !== args.gezelId
      ) {
        continue;
      }
      const next = { ...dispatch, activationAt: args.activationAt };
      const nextKey = handoffKey({
        taskRef: next.taskRef,
        stepId: next.stepId,
        gezelId: next.gezelId,
        activationAt: next.activationAt,
      });
      if (nextKey !== key) this.activeDispatches.delete(key);
      this.activeDispatches.set(nextKey, next);
      adopted = true;
      log.debug(
        `[task-runner] active dispatch ${dispatch.sessionId} adopted ` +
          `${args.taskRef}/${args.stepId} activation ${args.activationAt}`,
      );
    }
    return adopted;
  }

  /**
   * Current queue state. Useful for tests and for the nudge-
   * suppression check that wants to ask "is there handoff work
   * already queued for this voorman?"
   *
   * `pending*` are the totals — every item on the queue, whatever is
   * holding it. They are split into two buckets because the two mean
   * very different things to a user:
   *
   *   - `dispatchable` — work waiting on a free provider slot. This is a
   *     real backlog and is what the header's Tasks chip counts.
   *   - `scheduled` — night-shift work parked until the next window. It
   *     is not waiting on anything and nobody needs to act on it, so
   *     surfacing it as a pending count all day reads as a stuck queue.
   *     Belongs in the Night Shift menu, not in a badge.
   */
  snapshot(): {
    pendingCount: number;
    pendingByGezel: Record<string, number>;
    pendingByProject: Record<string, number>;
    dispatchable: TaskHandoffBucket;
    scheduled: TaskHandoffBucket;
    holdReason?: TaskHandoffHoldReason;
  } {
    const byGezel: Record<string, number> = {};
    const byProject: Record<string, number> = {};
    const dispatchable: TaskHandoffBucket = { count: 0, byGezel: {} };
    const scheduled: TaskHandoffBucket = { count: 0, byGezel: {} };
    for (const h of this.pending) {
      byGezel[h.gezelId] = (byGezel[h.gezelId] ?? 0) + 1;
      byProject[h.projectId] = (byProject[h.projectId] ?? 0) + 1;
      const bucket =
        h.heldFor === 'night-shift' || h.heldFor === 'night-quota' ? scheduled : dispatchable;
      bucket.count += 1;
      bucket.byGezel[h.gezelId] = (bucket.byGezel[h.gezelId] ?? 0) + 1;
    }
    return {
      pendingCount: this.pending.length,
      pendingByGezel: byGezel,
      pendingByProject: byProject,
      dispatchable,
      scheduled,
      ...(dispatchable.count > 0 && this.holdReason ? { holdReason: this.holdReason } : {}),
    };
  }

  /**
   * Per-task queue state, for surfaces that must explain why an `active`
   * task has produced no chat yet — the chat timeline's "queued" card
   * above all. Deliberately reports only what the runner is *actually*
   * holding: an active task the runner has never seen (no entry gezel,
   * a dispatch that failed) is absent here rather than described as
   * pending, so a stuck task reads as stuck instead of as imminent.
   *
   * A queue item and a dispatch can coexist for one ref (the next step
   * enqueues while the current one still streams). The dispatch wins:
   * it is the newer, more specific state.
   */
  waitingStates(): TaskWaitState[] {
    const byRef = new Map<string, TaskWaitState>();
    for (const handoff of this.pending) {
      // Per-item `heldFor` is recomputed each tick and is the precise
      // answer; the runner-wide `holdReason` only explains the
      // dispatchable bucket, so it may not be applied to parked work.
      const held: TaskWaitReason = handoff.heldFor ?? this.holdReason ?? 'queued';
      // "Starts tonight" would be untrue of work the night will not run.
      const needsKeyPermission =
        held === 'night-quota'
          ? handoff.quotaRule === 'needs-permission'
          : held === 'night-shift' && this.nightNeedsKeyPermission(handoff.taskRef);
      const reason: TaskWaitReason = needsKeyPermission ? 'night-quota' : held;
      byRef.set(handoff.taskRef, {
        ref: handoff.taskRef,
        reason,
        gezelId: handoff.gezelId,
        stepId: handoff.stepId,
        since: new Date(handoff.enqueuedAt).toISOString(),
        ...(reason === 'night-quota' && handoff.quotaRule === 'no-limit'
          ? { needsSpendingLimit: true }
          : {}),
        ...(needsKeyPermission ? { needsKeyPermission: true } : {}),
      });
    }
    for (const dispatch of this.activeDispatches.values()) {
      byRef.set(dispatch.taskRef, {
        ref: dispatch.taskRef,
        reason: 'dispatching',
        gezelId: dispatch.gezelId,
        stepId: dispatch.stepId,
        sessionId: dispatch.sessionId,
        since: new Date(dispatch.dispatchedAt).toISOString(),
      });
    }
    return [...byRef.values()];
  }

  /** Task refs represented by the runner right now. */
  workSnapshot(): { queuedTaskRefs: string[]; dispatchedTaskRefs: string[] } {
    return {
      queuedTaskRefs: [...new Set(this.pending.map((handoff) => handoff.taskRef))],
      dispatchedTaskRefs: [...new Set([...this.activeDispatches.values()].map((d) => d.taskRef))],
    };
  }

  /** Run one serialized dispatch pass now, sharing the interval's overlap guard. */
  async wake(): Promise<void> {
    if (this.tickInFlight) return this.tickInFlight;
    this.tickInFlight = this.tickOnce().finally(() => {
      this.tickInFlight = null;
    });
    return this.tickInFlight;
  }

  /**
   * Public test/operator entry point. Keep it serialized with the interval:
   * callers may drive a real, already-started service whose ticker is active.
   */
  async tick(): Promise<void> {
    return this.wake();
  }

  /** Resume can uncover dormant descendants; closing/pausing only prunes work.
   * Only the changed task's own subtree can have changed, so only it is
   * re-read: rescanning the project held every resume of a 115k-task batch
   * open for minutes. Waking is detached because a transition can originate
   * inside our own tick. */
  async reconcileStatusChange(task: Pick<Task, 'projectId' | 'status' | 'ref'>): Promise<void> {
    if (task.status === 'active' || task.status === 'draft') {
      await this.rehydrateFromStore({ projectId: task.projectId, rootTaskRef: task.ref });
    }
    void this.wake();
  }

  /**
   * Scan every `active` task and enqueue a handoff for any whose
   * current step has an effective gezel owner. Call on service boot and
   * whenever Night Shift opens to backfill work lost across a restart or an
   * earlier failed send.
   *
   * Safe to call more than once — duplicates are filtered via the
   * (taskRef, stepId, gezelId) triple before dispatch inside
   * `tick`, so a double-enqueue won't produce two handoff sessions.
   *
   * `rootTaskRef` (with `projectId`) limits the pass to that task and its
   * descendants, and reads only the live ones: the store's status and lineage
   * indexes name them.
   */
  async rehydrateFromStore(
    opts: {
      nightShiftOnly?: boolean;
      projectId?: string;
      rootTaskRef?: string;
      afterRestart?: boolean;
    } = {},
  ): Promise<TaskRehydrationResult> {
    const result: TaskRehydrationResult = {
      taskRefs: [],
      nightShiftTaskRefs: [],
      heldTaskRefs: [],
    };
    const projects = await this.store.listProjects();
    for (const proj of projects) {
      if (opts.projectId && proj.id !== opts.projectId) continue;
      // Skip projects whose status gates ambient work. Prevents stale
      // pending handoffs from an inactive project auto-resuming after
      // the service restarts.
      if (!projectAllowsUnattendedWork(proj)) continue;
      // Status-change hooks call this for every completion, not just boot.
      // Concurrent reconciliations must retain live work, not all history.
      const tasks: Task[] = [];
      const hostsWithPausedChild = new Set<string>();
      try {
        const candidates =
          opts.rootTaskRef && opts.projectId
            ? this.iterateLiveTaskTree(proj.id, opts.rootTaskRef)
            : this.store.iterateProjectTasks(proj.id);
        for await (const stored of candidates) {
          if (stored.status === 'paused' && stored.parentTaskRef) {
            hostsWithPausedChild.add(stored.parentTaskRef);
          }
          if (stored.status !== 'active') continue;
          const task = await readTaskWithEffectiveStatus(this.store, proj.id, stored.num);
          if (task && taskEffectiveStatus(task) === 'active') tasks.push(task);
        }
      } catch {
        // Match the previous best-effort listing: never dispatch a partial
        // project graph when storage failed partway through the scan.
        tasks.length = 0;
      }
      const resumable: Array<{ task: Task; step: TaskCraftbookStep; assigneeId: string }> = [];
      for (const task of tasks) {
        if (taskEffectiveStatus(task) !== 'active') continue;
        // Cron/fanout records are schedule hosts, not worker tasks. Their
        // children dispatch through the scheduler's spawn path; rehydrating
        // the host itself would make its inert "wait" step run as real work.
        if (task.cron || task.fanout) continue;
        // A system job's work runs inside the service; its step is a control
        // surface. Homes created by builds that pinned a gezel on that step
        // would otherwise dispatch it as a model turn on every boot.
        if (task.origin?.kind === 'system-job') continue;
        if (opts.nightShiftOnly && task.nightShift?.enabled !== true) continue;
        if (!task.activeStepId) continue;
        const step = task.craftbook.steps.find((s) => s.id === task.activeStepId);
        if (!step) continue;
        // Preserve the fanout barrier enforced by product-service's normal
        // activation hook. Reconciliation is a second entrance to the same
        // lifecycle and must not enqueue the parent collect/report step while
        // its children are still producing the shards that make the gate
        // satisfiable. The last child's settle hook redispatches the parent.
        // A child paused for help holds it too: the barrier check pauses the
        // host for help naming that child (fanout-barrier.ts).
        if (
          task.spawnsCraftbook &&
          !step.spawnFanout &&
          (tasks.some(
            (candidate) =>
              candidate.parentTaskRef === task.ref && taskEffectiveStatus(candidate) === 'active',
          ) ||
            (hostsWithPausedChild.has(task.ref) && pausesForPausedCrew(task, step)))
        ) {
          continue;
        }
        const assigneeId = stepOwnerGezelId(task, step);
        if (!assigneeId) continue;
        // Only a real restart counts. The night-shift and per-project
        // callers rehydrate a running process's queue — charging those to
        // the budget would pause a healthy task for being looked at.
        //
        // Nor does a boot that only re-queues a step the Night Shift gate
        // will hold: nothing is resumed and no context is re-read. The
        // Meester's oversight task waits active all day, so charging it
        // paused it after the fourth daytime launch and asked the user for
        // help with a task that had never run.
        const heldForNightShift = this.isHeldForNightShift(task);
        if (opts.afterRestart && this.noteRestartResume && !heldForNightShift) {
          const { count, exhausted } = await this.noteRestartResume(
            proj.id,
            task.num,
            step.id,
          ).catch(() => ({ count: 0, exhausted: false }));
          if (exhausted) {
            log.warn(
              `[task-runner] ${task.ref} step "${step.id}" not resumed: ${count - 1} restarts without finishing — task paused for help`,
            );
            result.heldTaskRefs.push(task.ref);
            continue;
          }
        }
        resumable.push({ task, step, assigneeId });
      }
      for (const { task, step, assigneeId } of await this.inResumeOrder(
        resumable,
        opts.afterRestart === true,
      )) {
        result.taskRefs.push(task.ref);
        if (task.nightShift?.enabled === true) result.nightShiftTaskRefs.push(task.ref);
        // No process-local turn survives a restart, but the persisted task
        // session still contains useful tool calls, observations, and provider
        // state. Re-enqueue the work and tell ChatManager to continue that
        // exact thread rather than manufacturing another empty session.
        this.enqueueHandoff({
          taskRef: task.ref,
          stepId: step.id,
          gezelId: assigneeId,
          projectId: proj.id,
          ...(task.nightShift?.enabled === true ? { nightShift: true as const } : {}),
          ...(step.lastActivatedAt ? { activationAt: step.lastActivatedAt } : {}),
          resumeExisting: true,
        });
      }
    }
    return result;
  }

  /**
   * Yield the tasks in a subtree that bear on resuming it: the active ones,
   * which may have work to queue, then the paused ones, which hold a host.
   */
  private async *iterateLiveTaskTree(projectId: string, rootRef: string): AsyncGenerator<Task> {
    yield* this.store.iterateTaskTreeWithStatus(projectId, rootRef, 'active');
    yield* this.store.iterateTaskTreeWithStatus(projectId, rootRef, 'paused');
  }

  /**
   * The order rehydration queues work in: after a restart, steps that were
   * already running (a session holds their progress) go first; otherwise
   * oldest task first, the order the runner queued them in originally. The
   * store lists newest first, and queued that way a fanout's untouched shards
   * took the admission window ahead of the shards the restart interrupted,
   * which then waited 7 to 36 minutes on every engine (pull-request-review,
   * 2026-12-02).
   */
  private async inResumeOrder<
    T extends { task: Task; step: TaskCraftbookStep; assigneeId: string },
  >(items: T[], afterRestart: boolean): Promise<T[]> {
    const byAge = [...items].sort((a, b) => a.task.num - b.task.num);
    if (!afterRestart) return byAge;
    const interrupted: T[] = [];
    const untouched: T[] = [];
    for (const item of byAge) {
      const sessions = await this.store
        .listTaskSessions(item.task.ref, {
          gezelId: item.assigneeId,
          projectId: item.task.projectId,
        })
        .catch(() => []);
      const started = sessions.some(
        (session) => !session.archived && session.stepId === item.step.id,
      );
      (started ? interrupted : untouched).push(item);
    }
    return [...interrupted, ...untouched];
  }

  /**
   * Whether a capacity-held handoff has waited past the starvation bound and
   * goes out anyway. Only while the runner has no turn of its own in flight on
   * that provider: the bound guarantees progress, it must not reopen the
   * burst a fanout would otherwise send at a one-slot engine.
   */
  private starvedPastBound(
    handoff: PendingHandoff,
    providerName: ProviderName,
    inFlight: number,
  ): boolean {
    if (handoff.providerBusySince === undefined) return false;
    if (this.now() - handoff.providerBusySince < this.providerBusyStarvationMs) return false;
    if (inFlight > 0) return false;
    for (const dispatch of this.activeDispatches.values()) {
      if (dispatch.providerName === providerName) return false;
    }
    return true;
  }

  /**
   * Record a capacity hold. Logged once per unbroken run of holds — the
   * scheduler's "already queued or in flight" line was the only trace of a
   * 55-minute hold, and it named neither the provider nor what filled it.
   */
  private holdProviderBusy(
    handoff: PendingHandoff,
    providerName: ProviderName,
    occupancy: string,
  ): void {
    if (handoff.providerBusySince === undefined) {
      handoff.providerBusySince = this.now();
      log.info(
        `[task-runner] ${handoff.taskRef}/${handoff.stepId} held: ${providerName} at capacity (${occupancy})`,
      );
    }
    handoff.heldFor = 'provider-busy';
  }

  /**
   * One dispatch pass. Walks pending in FIFO order; dispatches any
   * whose target provider has a free slot; skips items for tasks
   * that are no longer active.
   */
  private async tickOnce(): Promise<void> {
    await this.pruneActiveDispatches();
    if (this.pending.length === 0) {
      this.holdReason = undefined;
      return;
    }
    // Every dispatch here starts an LLM turn nobody asked for in the
    // moment, so this gate is `isTaskWorkAllowed`, not
    // `isEngagementAllowed`: `reactive` promises "AI replies to your
    // messages; nothing else", and a chaining craftbook kept talking
    // straight through it. Items stay on the queue either way and pick
    // back up the moment the user raises the mode — including the
    // user-launched entry handoffs, which stall rather than pass
    // through, because a launch that runs step 1 and then silently
    // stops mid-craftbook reads as broken, not as paused.
    const config = await this.store.readConfig().catch(() => ({}));
    if (!isTaskWorkAllowed(config)) {
      this.holdReason =
        getEngagementMode(config) === 'off' ? 'engagement-off' : 'engagement-paused';
      return;
    }

    // Work on a snapshot: mutating `pending` mid-loop from async
    // dispatches would thrash the iteration.
    const snapshot = this.pending.slice();
    const snapshotIds = new Set(snapshot.map((handoff) => handoff.id));
    const keep: PendingHandoff[] = [];
    // Dispatches within this tick haven't acquired queue slots yet
    // (startHandoffSession spawns a session; sendAndWait-via-queue
    // fires in the background). `snapshot().running` therefore
    // lags until those sends acquire. Count our own dispatches per
    // provider so we don't over-dispatch within a single tick.
    const inTickDispatches = new Map<ProviderName, number>();
    // A pooled local provider may be intentionally absent from the singleton
    // registry even after initialization. Cache the admission handle for this
    // pass so a 21-item fanout binds/probes that provider once, not 21 times.
    const admissionProviders = new Map<ProviderName, LLMProvider | null>();
    const admissionFailures = new Set<ProviderName>();

    // Pre-pass: validate each handoff (still active, step current) and
    // partition into normal vs. night-shift work. Reading the task here
    // also lets the dispatch loop reuse it (no second read). Night-shift
    // handoffs are dispatched LAST so a queued interactive handoff always
    // wins a free provider slot ahead of deferrable batch work.
    const nightShiftOn = this.isNightShiftActive();
    const normalItems: PendingHandoff[] = [];
    const nightItems: PendingHandoff[] = [];
    const taskByHandoffId = new Map<number, Task>();
    const seenSnapshotKeys = new Set<string>();
    // One quota verdict per provider per tick: several night handoffs on
    // the same provider shouldn't each re-read config / re-probe a CLI.
    const quotaVerdicts = new Map<ProviderName, QuotaReserveHold | null>();
    for (const handoff of snapshot) {
      // Status check: has the task moved out of 'active' while we
      // waited? Or been deleted entirely? Drop it either way.
      const [projectId, numStr] = handoff.taskRef.split('/');
      const num = Number(numStr);
      if (!projectId || !Number.isFinite(num)) {
        continue; // malformed — drop.
      }
      let task: Task | null;
      try {
        task = await readTaskWithEffectiveStatus(this.store, projectId, num, {
          throwIfUnreadable: true,
        });
      } catch {
        // Its file would not open just now, which does not make it deleted.
        // Dropped here, the step would never start.
        keep.push(handoff);
        continue;
      }
      if (!task || taskEffectiveStatus(task) !== 'active' || task.activeStepId !== handoff.stepId) {
        continue;
      }
      let currentStep = task.craftbook.steps.find((step) => step.id === handoff.stepId);
      const activationAt = currentStep?.lastActivatedAt ?? currentStep?.createdAt;
      const needsPreparation =
        currentStep?.onEnter !== undefined && currentStep.onEnterCompletedAt !== activationAt;
      if (needsPreparation && this.prepareActiveStep) {
        try {
          const entrance = await this.prepareActiveStep(projectId, num);
          if (entrance.status === 'failed' || entrance.status === 'not-active') continue;
          // Auto-advance invalidates this queued handoff. The normal step
          // activation hook enqueues the successor during preparation.
          if (entrance.status === 'advanced') continue;
          task = entrance.task;
          currentStep = task.craftbook.steps.find((step) => step.id === handoff.stepId);
          if (
            taskEffectiveStatus(task) !== 'active' ||
            task.activeStepId !== handoff.stepId ||
            !currentStep
          ) {
            continue;
          }
        } catch (err) {
          // A transient preparation exception must not fall open. Keep the
          // handoff queued so the next tick can retry; handled script failures
          // return `failed` above after TaskManager pauses the task.
          log.error(
            `[task-runner] step preparation failed for ${handoff.taskRef}/${handoff.stepId}:`,
            err instanceof Error ? err.message : err,
          );
          keep.push(handoff);
          continue;
        }
      }
      if (
        handoff.activationAt &&
        currentStep?.lastActivatedAt &&
        currentStep.lastActivatedAt !== handoff.activationAt
      ) {
        continue;
      }
      const key = handoffKey({
        ...handoff,
        activationAt: handoff.activationAt ?? currentStep?.lastActivatedAt,
      });
      if (seenSnapshotKeys.has(key) || this.activeDispatches.has(key)) continue;
      seenSnapshotKeys.add(key);
      taskByHandoffId.set(handoff.id, task);
      if (task.nightShift?.enabled === true) nightItems.push(handoff);
      else normalItems.push(handoff);
    }

    for (const handoff of [...normalItems, ...nightItems]) {
      const task = taskByHandoffId.get(handoff.id)!;
      const isNight = nightItems.includes(handoff);
      // Night-shift task: hold on the queue unless the shift is ON, the
      // index catch-up sweep has finished (activation brings static + AI
      // indexes current BEFORE batch work), and the task still has work to
      // do today (a `onceADay` task that already ran is held until
      // tomorrow). Already-dispatched night turns are unaffected — the
      // runner only controls queue admission — so in-flight work wraps up
      // while queued night work waits for the shift / interactive work to
      // drain.
      if (
        isNight &&
        (!nightShiftOn || this.isIndexCatchUpActive() || !this.isNightShiftPending(task))
      ) {
        handoff.heldFor = 'night-shift';
        keep.push(handoff);
        continue;
      }

      // Backpressure check: does the target provider have room? If
      // not, put the handoff back on the queue and move on — the
      // next tick will revisit.
      const providerName = await this.dispatcher
        .resolveProviderName(handoff.gezelId, isNight ? { nightShift: true } : undefined)
        .catch(() => {
          // If resolution fails (e.g., gezel deleted), drop silently.
          return null;
        });
      if (!providerName) continue;
      if (admissionFailures.has(providerName)) {
        handoff.heldFor = 'provider-busy';
        keep.push(handoff);
        continue;
      }

      // Quota reserve: the shift may be ON while this handoff's cloud
      // provider sits inside the user's configured reserve. Hold ONLY this
      // item — local and other-provider night work keeps flowing — and only
      // at admission: a turn already dispatched is never interrupted.
      if (isNight) {
        let quotaHold = quotaVerdicts.get(providerName);
        if (quotaHold === undefined) {
          quotaHold = await this.nightQuotaHold(providerName).catch(() => null);
          quotaVerdicts.set(providerName, quotaHold);
        }
        if (quotaHold) {
          handoff.heldFor = 'night-quota';
          handoff.quotaRule = quotaHold.rule;
          keep.push(handoff);
          continue;
        }
      }

      let provider = admissionProviders.get(providerName) ?? null;
      if (!admissionProviders.has(providerName)) {
        provider = this.dispatcher.getProvider(providerName);
      }
      // Native model selection belongs to the step dispatch. Initializing
      // the install default here can evict the different model doing the work.
      if (
        !admissionProviders.has(providerName) &&
        !provider &&
        !isPooledLocalProvider(providerName) &&
        this.dispatcher.ensureProvider
      ) {
        let initializationFailed = false;
        provider = await this.dispatcher.ensureProvider(providerName).catch((err) => {
          initializationFailed = true;
          log.error(
            `[task-runner] provider initialization failed for ${providerName}:`,
            err instanceof Error ? err.message : err,
          );
          return null;
        });
        if (initializationFailed) {
          admissionFailures.add(providerName);
          handoff.heldFor = 'provider-busy';
          keep.push(handoff);
          continue;
        }
      }
      admissionProviders.set(providerName, provider);
      const lane = 'background' as const;
      const pooled = provider
        ? null
        : (this.dispatcher.getPooledProviderQueueSummary?.(providerName) ?? null);
      const taskWidth = taskSessionWidth(provider, pooled);

      // Keep a fanout child admitted across ALL of its steps. ProviderQueue
      // already limits simultaneous turns, but without this cohort window a
      // breadth-first fanout opens a session for every sibling's first step
      // before any sibling reaches its terminal review step. On local models
      // that multiplies prefixes and forces LRU churn. The window uses the
      // provider's actual background lane width; cold/unknown providers stay
      // conservatively one-wide until they can report capacity.
      const parentRef = task.parentTaskRef;
      let fanoutAdmissionKey: string | undefined;
      let fanoutAdmission: Set<string> | undefined;
      if (parentRef) {
        fanoutAdmissionKey = `${parentRef}\u0000${providerName}`;
        fanoutAdmission = this.fanoutAdmissions.get(fanoutAdmissionKey) ?? new Set<string>();
        for (const admittedRef of [...fanoutAdmission]) {
          const [admittedProjectId, admittedNumText] = admittedRef.split('/');
          const admittedNum = Number(admittedNumText);
          let admittedTask: Task | null = null;
          if (admittedProjectId && Number.isFinite(admittedNum)) {
            try {
              admittedTask = await readTaskWithEffectiveStatus(
                this.store,
                admittedProjectId,
                admittedNum,
                { throwIfUnreadable: true },
              );
            } catch {
              // Still counted: a sibling whose file would not open just now
              // is most likely still at work.
              continue;
            }
          }
          if (
            !admittedTask ||
            admittedTask.parentTaskRef !== parentRef ||
            taskEffectiveStatus(admittedTask) !== 'active'
          ) {
            fanoutAdmission.delete(admittedRef);
          }
        }
        if (fanoutAdmission.size === 0) this.fanoutAdmissions.delete(fanoutAdmissionKey);
        else this.fanoutAdmissions.set(fanoutAdmissionKey, fanoutAdmission);
        const backgroundWidth =
          provider?.queue?.backgroundConcurrency ?? pooled?.backgroundConcurrency ?? 1;
        const fanoutWidth = Math.min(backgroundWidth, taskWidth ?? backgroundWidth);
        if (!fanoutAdmission.has(task.ref) && fanoutAdmission.size >= fanoutWidth) {
          handoff.heldFor = 'provider-busy';
          keep.push(handoff);
          continue;
        }
      }
      // An engine that serves task sessions one generation at a time gains
      // nothing from a second one: each waits out the other's generations.
      // Counted from the runner's own dispatches, which already include this
      // tick's, so the cap holds before any send has reached the queue. A
      // task's own earlier step never holds its next one: that session is
      // closing, and the chat layer already waits for it to go idle.
      if (taskWidth !== undefined) {
        const openTaskSessions = [...this.activeDispatches.values()].filter(
          (dispatch) =>
            dispatch.providerName === providerName && dispatch.taskRef !== handoff.taskRef,
        ).length;
        if (openTaskSessions >= taskWidth) {
          this.holdProviderBusy(
            handoff,
            providerName,
            `task-sessions=${openTaskSessions} task=${taskWidth}`,
          );
          keep.push(handoff);
          continue;
        }
      }
      let admittedByBound = false;
      if (provider?.queue) {
        const inFlight = inTickDispatches.get(providerName) ?? 0;
        // Hold off when either the provider's total cap or its background
        // cap is full. Keeping the handoff pending here lets status-change
        // cancellation (paused/canceled tasks) drop work cleanly before a
        // session is ever created, and preserves any reserved foreground
        // capacity for typed chat.
        const full = !provider.queue.hasCapacity(lane, inFlight);
        admittedByBound = full && this.starvedPastBound(handoff, providerName, inFlight);
        if (full && !admittedByBound) {
          const snap = provider.queue.snapshot();
          this.holdProviderBusy(
            handoff,
            providerName,
            `running=${snap.running} queued=${snap.queuedInteractive}i+${snap.queuedBackground}b`,
          );
          keep.push(handoff);
          continue;
        }
      } else if (this.dispatcher.ensureProvider) {
        // Pool-routed local engines cannot expose a singleton queue by provider
        // name, but a live pool can report its folded capacity. Use that safe
        // engine width (including its foreground reservation) instead of
        // hard-clamping every large fanout to one serial turn. Before the pool
        // exists, or for a remote without a summary, retain the conservative
        // one-wide cold-start fallback.
        const activeForProvider = [...this.activeDispatches.values()].filter(
          (dispatch) => dispatch.providerName === providerName,
        );
        const inFlight = inTickDispatches.get(providerName) ?? 0;
        let atCapacity: boolean;
        let occupancy = `runner=${activeForProvider.length}`;
        if (pooled && pooled.maxConcurrency > 0 && pooled.backgroundConcurrency > 0) {
          const reflectedSessionIds = new Set(
            [...pooled.active, ...pooled.pending]
              .map((entry) => entry.sessionId)
              .filter((id): id is string => typeof id === 'string'),
          );
          const unreflectedReservations = activeForProvider.filter(
            (dispatch) => !reflectedSessionIds.has(dispatch.sessionId),
          ).length;
          // Every successful dispatch is inserted into activeDispatches before
          // this loop considers the next item, including dispatches made in
          // the current tick. `inFlight` therefore overlaps this count; adding
          // both would halve a three-wide background lane to two.
          const reservations = unreflectedReservations;
          const totalOccupied = pooled.running + pooled.queuedInteractive + pooled.queuedBackground;
          const backgroundOccupied = pooled.runningBackground + pooled.queuedBackground;
          atCapacity =
            totalOccupied + reservations >= pooled.maxConcurrency ||
            backgroundOccupied + reservations >= pooled.backgroundConcurrency;
          occupancy =
            `running=${pooled.running} queued=${pooled.queuedInteractive}i+${pooled.queuedBackground}b ` +
            `max=${pooled.maxConcurrency} bg=${pooled.backgroundConcurrency} runner=${reservations}`;
        } else {
          atCapacity = activeForProvider.length + inFlight >= 1;
        }
        admittedByBound = atCapacity && this.starvedPastBound(handoff, providerName, inFlight);
        if (atCapacity && !admittedByBound) {
          this.holdProviderBusy(handoff, providerName, occupancy);
          keep.push(handoff);
          continue;
        }
      }
      if (handoff.providerBusySince !== undefined) {
        const heldMs = this.now() - handoff.providerBusySince;
        const bound = admittedByBound
          ? ' — starvation bound reached; it waits behind the provider queue instead'
          : '';
        log.info(
          `[task-runner] ${handoff.taskRef}/${handoff.stepId} admitted after ${Math.round(heldMs / 1000)}s held for ${providerName}${bound}`,
        );
        handoff.providerBusySince = undefined;
      }
      handoff.heldFor = undefined;

      // Efficiency mode, decided at dispatch (not enqueue) so it covers every
      // enqueue source — activation hook, command launcher, and boot
      // rehydration — and reads the PERSISTED step. Only a step marked light
      // may move, and never on a person's Retry or after its route was handed
      // back; its effective floor bounds how low it goes. A generalist task
      // never routes per step: the dispatcher refuses to share a transcript
      // across a model change, so per-step moves would turn "one session
      // across every step" back into a session per step. Its whole-task
      // route, when it has one, was decided at create (`Task.modelRoute`).
      const step = task.craftbook?.steps.find((s) => s.id === handoff.stepId);
      const lightWork =
        step !== undefined &&
        task.executionMode !== 'generalist' &&
        stepRoutesLight({ step, book: task.craftbook, handoffKind: handoff.kind });
      const floor =
        lightWork && step
          ? (effectiveCapabilityFloor(step, task.craftbook) ?? undefined)
          : undefined;

      // Dispatch. `startHandoffSession` is itself fire-and-forget
      // internally (spawns a session, detaches the first send), so
      // it returns quickly and we can move on to the next pending.
      try {
        const started = await this.dispatcher.startHandoffSession({
          gezelId: handoff.gezelId,
          projectId: handoff.projectId,
          taskRef: handoff.taskRef,
          stepId: handoff.stepId,
          ...(handoff.fromGezelName ? { fromGezelName: handoff.fromGezelName } : {}),
          ...(handoff.fromGezelId ? { fromGezelId: handoff.fromGezelId } : {}),
          ...(handoff.kind ? { kind: handoff.kind } : {}),
          ...(task.roleBasedNameOnlyMode !== undefined
            ? { roleBasedNameOnlyMode: task.roleBasedNameOnlyMode }
            : {}),
          lane,
          ...(isNight ? { nightShift: true } : {}),
          ...(lightWork ? { lightWork: true, bookCatalogId: mainBookSource(task).catalogId } : {}),
          ...(floor ? { capabilityFloor: floor } : {}),
          ...(handoff.resumeExisting ? { resumeExisting: true } : {}),
        });
        const activationAt =
          handoff.activationAt ??
          task.craftbook.steps.find((candidate) => candidate.id === handoff.stepId)
            ?.lastActivatedAt;
        const key = handoffKey({ ...handoff, activationAt });
        this.activeDispatches.set(key, {
          sessionId: started.sessionId,
          taskRef: handoff.taskRef,
          stepId: handoff.stepId,
          gezelId: handoff.gezelId,
          providerName,
          dispatchedAt: this.now(),
          ...(activationAt ? { activationAt } : {}),
        });
        if (fanoutAdmissionKey && fanoutAdmission) {
          fanoutAdmission.add(task.ref);
          this.fanoutAdmissions.set(fanoutAdmissionKey, fanoutAdmission);
        }
        inTickDispatches.set(providerName, (inTickDispatches.get(providerName) ?? 0) + 1);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log.error(
          `[task-runner] dispatch failed for ${handoff.taskRef}/${handoff.stepId}:`,
          detail,
        );
        // On failure we drop — retrying indefinitely would loop on a
        // permanent fault (deleted gezel, bad config). The dispatcher has
        // spent its own bounded retries by now, so the task is paused for
        // help with the reason on record rather than left active with
        // nothing queued; a user retries via `advance_task_step` or by
        // setting it active again.
        if (this.pauseAfterFailedDispatch) {
          const current = await this.store.readTask(task.projectId, task.num).catch(() => null);
          if (current && current.status === 'active' && current.activeStepId === handoff.stepId) {
            await this.pauseAfterFailedDispatch({
              projectId: task.projectId,
              num: task.num,
              stepId: handoff.stepId,
              taskRef: handoff.taskRef,
              detail,
            }).catch((pauseErr: unknown) => {
              log.warn(
                `[task-runner] could not pause ${handoff.taskRef} after its failed dispatch:`,
                pauseErr instanceof Error ? pauseErr.message : pauseErr,
              );
            });
          }
        }
      }
    }

    // Replace only the snapshot portion with its non-dispatched leftovers.
    // Handoffs enqueued while this async pass was running were not examined
    // and must remain behind the older FIFO work. Replacing the whole array
    // here used to erase those mid-tick enqueues.
    const enqueuedDuringTick = this.pending.filter((handoff) => !snapshotIds.has(handoff.id));
    this.pending.length = 0;
    this.pending.push(...keep, ...enqueuedDuringTick);
    this.holdReason = keep.some((handoff) => handoff.heldFor === 'provider-busy')
      ? 'provider-busy'
      : undefined;
  }

  private async pruneActiveDispatches(): Promise<void> {
    for (const [key, dispatch] of this.activeDispatches) {
      const [projectId, numText] = dispatch.taskRef.split('/');
      const num = Number(numText);
      let task: Task | null = null;
      if (projectId && Number.isFinite(num)) {
        try {
          task = await readTaskWithEffectiveStatus(this.store, projectId, num, {
            throwIfUnreadable: true,
          });
        } catch {
          // A task file that would not open says nothing about the work under
          // way. Only a task that is gone or has moved on stops its turn.
          continue;
        }
      }
      const step = task?.craftbook.steps.find((candidate) => candidate.id === dispatch.stepId);
      const stale =
        !task ||
        taskEffectiveStatus(task) !== 'active' ||
        task.activeStepId !== dispatch.stepId ||
        (dispatch.activationAt !== undefined && step?.lastActivatedAt !== dispatch.activationAt);
      if (stale) {
        // Distinguish WHY the dispatch went stale. The case to get right
        // is the dispatched worker finishing its OWN step: it called
        // `advance_task_step`, which flipped the task to `complete` (or
        // moved `activeStepId` past this step), and is now streaming its
        // closing words. Force-cancelling THAT aborts a healthy turn — the
        // worker self-cancels, the manager records an empty `turn-aborted`
        // message, and the tool calls it already committed vanish from the
        // session. So when staleness is the worker's own forward progress
        // AND its turn is still in flight, we don't cancel: we let the turn
        // finish and retire the tracking entry once it goes idle.
        //
        // Every other stale cause is a genuine supersession where the
        // displaced worker SHOULD stop, so we cancel it even mid-turn: the
        // task was paused or canceled out from under it, the task was
        // deleted, or the step was re-activated under a newer dispatch
        // (activation mismatch). An unrecognized status falls through to
        // cancel — the conservative default matching the prior behavior.
        const activationCurrent =
          dispatch.activationAt === undefined || step?.lastActivatedAt === dispatch.activationAt;
        const selfAdvanced =
          !!task &&
          activationCurrent &&
          (task.status === 'complete' ||
            (task.status === 'active' && task.activeStepId !== dispatch.stepId));
        if (selfAdvanced) {
          const stillInFlight = this.dispatcher.isHandoffSessionActive
            ? await this.dispatcher.isHandoffSessionActive(dispatch.sessionId)
            : false;
          if (!stillInFlight) this.activeDispatches.delete(key);
          continue;
        }
        // A task that stopped stops every turn on it. A newer pass of a live
        // task stops only the turn still serving this dispatch's pass.
        const supersededPass =
          task && taskEffectiveStatus(task) === 'active'
            ? {
                taskRef: dispatch.taskRef,
                stepId: dispatch.stepId,
                ...(dispatch.activationAt !== undefined
                  ? { activationAt: dispatch.activationAt }
                  : {}),
              }
            : undefined;
        await this.dispatcher
          .cancelHandoffSession?.(dispatch.sessionId, supersededPass)
          .catch((err: unknown) => {
            log.warn(
              `[task-runner] failed to cancel stale handoff session ${dispatch.sessionId}:`,
              err instanceof Error ? err.message : err,
            );
          });
        this.activeDispatches.delete(key);
        continue;
      }
      if (this.dispatcher.isHandoffSessionActive) {
        const active = await this.dispatcher.isHandoffSessionActive(dispatch.sessionId);
        if (!active) this.activeDispatches.delete(key);
      }
    }
  }
}

function handoffKey(
  handoff: Pick<PendingHandoff, 'taskRef' | 'stepId' | 'gezelId' | 'activationAt'>,
): string {
  return `${handoff.taskRef}\u0000${handoff.stepId}\u0000${handoff.gezelId}\u0000${handoff.activationAt ?? ''}`;
}
