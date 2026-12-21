/**
 * ProviderPool — owns the lifecycle of every local-engine
 * {@link LLMProvider} instance, keyed by `{provider, modelId,
 * replicaIdx}`. Replaces the singleton "one supervisor per provider"
 * model with a fleet so different gezels can run different models
 * without cold-reload between turns.
 *
 * Capacity is enforced through {@link CapacityBroker}: every `ensure`
 * reserves the model's `residentBytes`; when the budget is exhausted
 * the pool LRU-evicts entries (shutting them down, releasing
 * capacity, flushing any disk-cache work in the provider's
 * `shutdown`) until the new entry fits.
 *
 * The pool is intentionally provider-agnostic — it doesn't know how
 * to launch a llama-server or a Python MLX runtime. Callers inject a
 * builder per `LocalProviderName`; tests inject a `MockProviderBuilder`
 * that produces no-op LLMProviders.
 */

import { createLogger } from '@bendyline/gezel';
import type { ProviderQueueDescription } from '@bendyline/gezel/queue-status';
import { AbortedWhileQueuedError } from '../queue.js';
import type { LLMProvider } from '../types.js';
import {
  type CapacityBroker,
  CapacityDeniedError,
  EngineBusyError,
  forgetAvailableRamReading,
  formatCapacityDenial,
} from './capacity-broker.js';
import {
  type LocalProviderName,
  type ParsedEngineKey,
  makeEngineKey,
  parseEngineKey,
} from './engine-key.js';
import type { GpuSpawnGuard } from './gpu-panic-guard.js';
import type { NativeEngineLifecycleSnapshot } from './supervisor.js';

const log = createLogger('provider-pool');

/**
 * The stable, machine-shaped denial log line. Its shape is a contract
 * with the eval harness — evals/src/failure-class.ts:118,
 * evals/src/preflight.ts:196, and evals/src/runner.ts:981 all grep the
 * daemon log for `capacity broker denied <key>: budget exhausted: …`
 * to classify capacity denials as infra (not model) failures. Do not
 * reword either side without updating the other.
 */
export function capacityDenialLogLine(key: string, reason: string): string {
  return `capacity broker denied ${key}: ${reason}`;
}

/**
 * Slack allowed between the card's measured free memory and what a new engine
 * needs on it. Covers the display framebuffer, driver allocations, and the lag
 * between a `shutdown()` returning and the driver actually handing the memory
 * back — all of which make a fresh reading pessimistic by a fraction of a GB.
 * Large enough that only an unambiguous shortfall denies.
 */
const MEASURED_VRAM_TOLERANCE_BYTES = 1024 ** 3;

/**
 * A native child can be gone before a discrete-GPU driver publishes the
 * released allocation as free again. Only pay this bounded wait after this
 * pool actually evicted one of its own engines; a genuinely foreign tenant
 * must still fail fast instead of adding latency to every denial.
 */
const MEASURED_VRAM_RECLAIM_POLL_MS = 1_000;
const MEASURED_VRAM_RECLAIM_WAIT_MS = 5_000;

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * Raw reason for a denial the device reading made, not the ledger. Keeps the
 * `budget exhausted: would commit N against M` shape {@link capacityDenialLogLine}
 * carries into the eval harness — this IS a capacity denial, measured rather
 * than reserved, and any other shape would be reported as a model failure.
 */
export function measuredVramDenialReason(requiredBytes: number, freeBytes: number): string {
  const required = Math.round(requiredBytes);
  const free = Math.round(freeBytes);
  return `budget exhausted: would commit ${required} against ${free} (measured free graphics memory)`;
}

export interface ProviderBuilderArgs {
  modelId: string;
  replicaIdx: number;
}

/**
 * A builder produces a fully-initialized provider (after
 * `provider.initialize()`) plus the working-set bytes the broker
 * should reserve. Builders are responsible for any per-replica
 * isolation (unique ports, isolated cache dirs).
 */
export type ProviderBuilder = (args: ProviderBuilderArgs) => Promise<{
  provider: LLMProvider;
  residentBytes: number;
  /** Installed parameter payload resident for this replica, when known. */
  modelWeightsBytes?: number;
}>;

export interface ProviderPoolOptions {
  broker: CapacityBroker;
  builders: Partial<Record<LocalProviderName, ProviderBuilder>>;
  /**
   * Test seam — defaults to `Date.now`. Drives the LRU's
   * `lastUsedAt` so tests can advance time without `vi.useFakeTimers`.
   */
  now?: () => number;
  /**
   * Optional hook fired after a successful `ensure` (hit or miss).
   * Used by the surrounding chat layer for telemetry / status pings.
   */
  onChange?: (snapshot: PoolSnapshot) => void;
  /**
   * How long a non-forced {@link evict} waits for a busy engine to
   * drain its in-flight turns before giving up with a "model is busy"
   * error, for a caller that does not choose its own
   * {@link EngineWaitOpts.drainWaitMs}. Deliberately short: an indefinite
   * wait can deadlock via cross-model ask-specialist chains (a turn on
   * engine X blocks on a consultation that needs engine Y, whose spawn is
   * waiting for X to go idle). Only a caller that knows no running turn
   * is waiting on it may wait longer. Default 30s.
   */
  drainWaitMs?: number;
  /** Test seam for the drain poll — defaults to a real setTimeout sleep. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Optional GPU-panic guard. When present, consulted before spawning a new
   * local GPU engine; a `blocked` decision denies the spawn (same throw path
   * as a capacity denial) so gezel doesn't re-trigger an Apple GPU-driver
   * kernel panic right after one. Off macOS / when omitted, no-op.
   */
  gpuPanicGuard?: GpuSpawnGuard;
  /**
   * Serialize local GPU model LOADS so at most one model maps onto the GPU at
   * a time (never two `builder()` spawns concurrently). The macOS GPU-driver
   * kernel panic we defend against is a memory-refcount *underflow*
   * (`IOGPUMemory` "prepare count underflow") — a concurrency-sensitive bug
   * that interleaved GPU allocate/free from two simultaneous model loads can
   * race into. Serializing removes that class of churn. Bounded, deadlock-free
   * (the lock is held only for the load, which always completes). Default: on
   * for macOS (`GEZEL_SERIALIZE_GPU_LOADS=off` to disable); off elsewhere.
   */
  serializeGpuLoads?: boolean;
  /**
   * Optional measured free-accelerator-memory probe, consulted before spawning
   * a new engine on a discrete card.
   *
   * The broker is a reservation ledger, and a per-process one: it is authority
   * on what THIS daemon has loaded and blind to everything else on the card.
   * On a captured night a second gezel install read its own empty ledger as
   * "the whole 12 GB is free" and loaded a model onto a card that already had
   * 0.3 GB left; both engines then ran ~40x slower for eight hours as the
   * driver paged GPU memory over PCIe, and no layer ever said why. A device
   * reading is the only thing that sees a tenant the ledger cannot.
   */
  vramHeadroom?: () => Promise<{ freeBytes?: number; totalBytes?: number }>;
}

/**
 * How one caller waits when the model it needs must replace a busy one.
 * Each caller waits on its own terms: two requests can wait on the same
 * engine with different patience, and the engine stays draining while
 * either still waits.
 */
export interface EngineWaitOpts {
  /**
   * How long to wait for the busy engine's turns to finish. Infinity waits
   * for the engine's next idle moment — a turn boundary, since a turn holds
   * its queue slot for its whole tool loop. Defaults to the pool's
   * `drainWaitMs`.
   */
  drainWaitMs?: number;
  /** Ends the wait with {@link AbortedWhileQueuedError}: the caller gave up. */
  signal?: AbortSignal;
  /** Fired when the wait begins and every few seconds while it lasts. */
  onDrainWait?: (wait: EngineDrainWait) => void;
  /**
   * Work no person or task is waiting on: index summaries, memory extraction,
   * digests. It gets an engine only by waiting for one, never by taking it
   * from foreground work. It never evicts an engine foreground work was handed
   * within {@link FOREGROUND_HOLD_MS}, never makes a bound turn step aside
   * (see {@link ProviderPool.isDraining}), and never starts loading a model
   * while a foreground request is still making room for its own.
   *
   * Without this, a night-shift summary stream won every model swap: each time
   * a waiting task drained the summarizer's model, a queued summary reloaded
   * it before the task's model could reserve, and once the task's model did
   * load, the next summary evicted it as idle before its turn was sent. The
   * turn failed with "provider disposed (engine was evicted)".
   */
  background?: boolean;
}

/** The engine a caller is waiting on, and whose turns it is waiting for. */
export interface EngineDrainWait {
  engineKey: string;
  modelId: string;
  holders: Array<{ sessionId?: string; gezelId?: string; job?: string; actorLabel?: string }>;
}

export interface PoolEntrySnapshot {
  key: string;
  provider: LocalProviderName;
  modelId: string;
  replicaIdx: number;
  residentBytes: number;
  /** Installed parameter payload resident for this replica, when known. */
  modelWeightsBytes?: number;
  lastUsedAt: number;
  createdAt: number;
  /** True while a non-forced eviction is waiting for in-flight turns to finish. */
  draining: boolean;
  /** Native process state; absent for external/non-supervised providers. */
  lifecycle?: NativeEngineLifecycleSnapshot;
}

/** What one replica does now. See {@link ProviderPool.engineLoads}. */
export interface EngineLoad {
  provider: LocalProviderName;
  modelId: string;
  /** 0 for a replica still being built, whose size is not settled. */
  residentBytes: number;
  lifecycle?: NativeEngineLifecycleSnapshot;
  /** On its way into memory, so nothing it was asked has begun. */
  isLoading: boolean;
  running: number;
  waiting: number;
  /** Requests it can serve at once; 0 while that is not known. */
  slots: number;
}

export interface PoolSnapshot {
  entries: PoolEntrySnapshot[];
  committedBytes: number;
  budgetBytes: number;
  enforced: boolean;
  /** Physical RAM — the Settings slider's ceiling. */
  systemRamBytes: number;
  /** What the host would auto-derive; the slider's "Auto" mark. */
  autoBudgetBytes: number;
  /** True when `localEngineMemoryGb` is overriding the auto value. */
  overridden: boolean;
  /** Which pools back the budget — see {@link CapacityCommitted.pools}. */
  pools: import('./capacity-broker.js').CapacityCommitted['pools'];
  /** Whether co-resident models may spill into system RAM, and the ceiling if not. */
  ramSpillover: import('./capacity-broker.js').CapacityCommitted['ramSpillover'];
}

/**
 * Live queue state for one local provider, folded across every
 * resident replica of that provider. Shape mirrors a single provider's
 * `queue.describe()` plus `maxConcurrency`, so `/api/queues` can surface
 * it in the same slot it uses for singleton providers. See
 * {@link ProviderPool.queueSummaries}.
 */
export type PooledQueueSummary = ProviderQueueDescription & {
  maxConcurrency: number;
  /**
   * Task sessions worth holding open across this provider's replicas, set
   * only when a replica asks for fewer than its background lane admits
   * (see `BatchCapability.taskConcurrency`).
   */
  taskConcurrency?: number;
};

function emptyPooledQueueSummary(): PooledQueueSummary {
  return {
    running: 0,
    runningInteractive: 0,
    runningBackground: 0,
    queuedInteractive: 0,
    queuedBackground: 0,
    ambientHeld: 0,
    concurrency: 0,
    interactiveConcurrency: 0,
    backgroundConcurrency: 0,
    maxConcurrency: 0,
    active: [],
    pending: [],
  };
}

function positiveConcurrency(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined;
  return Math.floor(value);
}

/**
 * Concurrent generation width the provider can serve right now.
 *
 * A supervised native launch is the strongest source: its retained `slots`
 * diagnostic is the exact `--parallel` / server-width value of the live
 * process. Older or wrapper providers may expose only `batch` or the queue's
 * interactive cap, so use the widest of those compatible signals as the
 * fallback. Never use total queue concurrency here — local queues carry an
 * extra logical background lease that is not a native generation slot.
 */
export function liveProviderConcurrency(provider: LLMProvider): number {
  const launchedSlots = positiveConcurrency(provider.engineLaunchSnapshot?.()?.diagnostics?.slots);
  if (launchedSlots !== undefined) return launchedSlots;

  return Math.max(
    1,
    positiveConcurrency(provider.batch?.maxConcurrency) ?? 0,
    positiveConcurrency(provider.queue?.interactiveConcurrency) ?? 0,
  );
}

interface PoolEntry {
  parsed: ParsedEngineKey;
  provider: LLMProvider;
  residentBytes: number;
  modelWeightsBytes?: number;
  lastUsedAt: number;
  createdAt: number;
  /** See {@link PoolEntrySnapshot.draining}. */
  draining: boolean;
  /** Callers currently waiting for this entry to drain; the last to give up clears `draining`. */
  drainClaims: number;
  /** The subset of {@link drainClaims} that are foreground; see {@link ProviderPool.isDraining}. */
  foregroundDrainClaims: number;
  /**
   * When foreground work was last handed this engine. A caller holds the
   * provider for a moment before its turn reaches the queue, and an engine
   * with an empty queue looks idle; background work must not take it then.
   */
  foregroundAt: number;
  /**
   * Recent use timestamps (pruned to {@link DEMAND_WINDOW_MS}). Drives
   * demand-weighted eviction: under memory pressure the pool evicts the
   * LEAST-recently-DEMANDED idle model first (not merely the oldest), so a
   * model several tenants hit intermittently isn't dropped out from under
   * them. Multi-tenant remote serving benefits most.
   */
  recentHits: number[];
}

/** Window over which {@link PoolEntry.recentHits} counts toward demand. */
const DEMAND_WINDOW_MS = 60_000;

const DEFAULT_DRAIN_WAIT_MS = 30_000;
const DRAIN_POLL_MS = 500;
/**
 * How long an engine handed to foreground work stays off-limits to background
 * work while its queue is still empty. Covers the gap between a bind and the
 * turn reaching the queue: session construction, retrieval, prompt assembly.
 * Captured at 1.4 s; a cold embedder or MCP spawn adds seconds.
 */
const FOREGROUND_HOLD_MS = 30_000;
/** Matches the provider queue's wait-notice cadence. */
const DRAIN_NOTICE_REPEAT_MS = 5_000;

/**
 * In-flight work check, via the provider's own queue. A provider
 * without a queue (cloud providers, test fakes) is treated as idle.
 * Known blind spot: turns sent with `bypassQueue: true` (ask-specialist
 * sub-sessions) never appear in the snapshot, so a drain can complete
 * while one of those is still streaming — bounded harm, since those
 * turns are short consultations with their own timeouts.
 */
function isBusy(entry: PoolEntry): boolean {
  const snap = entry.provider.queue?.snapshot();
  if (!snap) return false;
  return snap.running + snap.queuedInteractive + snap.queuedBackground > 0;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AbortedWhileQueuedError();
}

function drainWaitInfo(key: string, entry: PoolEntry): EngineDrainWait {
  const queue = entry.provider.queue;
  const active = typeof queue?.describe === 'function' ? queue.describe().active : [];
  return {
    engineKey: key,
    modelId: entry.parsed.modelId,
    holders: active.map((a) => ({
      ...(a.sessionId !== undefined ? { sessionId: a.sessionId } : {}),
      ...(a.gezelId !== undefined ? { gezelId: a.gezelId } : {}),
      ...(a.job !== undefined ? { job: a.job } : {}),
      ...(a.actorLabel !== undefined ? { actorLabel: a.actorLabel } : {}),
    })),
  };
}

/** Native-child state for providers backed by a supervised local engine. */
function engineLifecycle(entry: PoolEntry): NativeEngineLifecycleSnapshot | undefined {
  return (
    entry.provider as LLMProvider & {
      engineLifecycleSnapshot?: () => NativeEngineLifecycleSnapshot | undefined;
    }
  ).engineLifecycleSnapshot?.();
}

/** Drop recent-hit timestamps older than the demand window. */
function pruneHits(entry: PoolEntry, now: number): void {
  const cutoff = now - DEMAND_WINDOW_MS;
  if (entry.recentHits.length === 0 || entry.recentHits[0]! >= cutoff) return;
  entry.recentHits = entry.recentHits.filter((t) => t >= cutoff);
}

export class ProviderPool {
  private readonly broker: CapacityBroker;
  private readonly builders: Partial<Record<LocalProviderName, ProviderBuilder>>;
  private readonly now: () => number;
  private readonly onChange?: (snapshot: PoolSnapshot) => void;
  private readonly drainWaitMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly gpuPanicGuard?: GpuSpawnGuard;
  private readonly vramHeadroom?: ProviderPoolOptions['vramHeadroom'];
  private readonly serializeGpuLoads: boolean;
  /** Tail of the serialized-load chain; each load awaits the previous. */
  private gpuLoadChain: Promise<void> = Promise.resolve();
  private readonly entries = new Map<string, PoolEntry>();
  // Lock per key so two parallel `ensure` calls don't race to build
  // the same engine. Hit path stays lock-free (Map.get).
  private readonly buildLocks = new Map<string, Promise<LLMProvider>>();
  /** Builds started for foreground callers; background builds wait for these. */
  private readonly foregroundBuilds = new Set<Promise<LLMProvider>>();
  // In-flight evictions per key — parallel evict() calls join the
  // same teardown instead of double-shutting-down the provider.
  private readonly evicting = new Map<string, Promise<void>>();
  /** Closed permanently once this user daemon adopts the machine broker. */
  private retiring = false;
  private retirementPromise: Promise<void> | null = null;

  constructor(opts: ProviderPoolOptions) {
    this.broker = opts.broker;
    this.builders = opts.builders;
    this.now = opts.now ?? Date.now;
    if (opts.onChange) this.onChange = opts.onChange;
    this.drainWaitMs = opts.drainWaitMs ?? DEFAULT_DRAIN_WAIT_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (opts.gpuPanicGuard) this.gpuPanicGuard = opts.gpuPanicGuard;
    if (opts.vramHeadroom) this.vramHeadroom = opts.vramHeadroom;
    this.serializeGpuLoads =
      opts.serializeGpuLoads ??
      (process.platform === 'darwin' && process.env.GEZEL_SERIALIZE_GPU_LOADS !== 'off');
  }

  /**
   * Run a model-LOAD (a `builder()` call, which maps weights onto the GPU)
   * either immediately or serialized behind any in-flight load, per
   * {@link ProviderPoolOptions.serializeGpuLoads}. Deadlock-free: the chain
   * only ever waits for a load to finish, never for a turn or an eviction, and
   * a load's failure doesn't wedge the chain (prior errors are swallowed).
   */
  private async withGpuLoadSlot<T>(load: () => Promise<T>): Promise<T> {
    if (!this.serializeGpuLoads) return load();
    const prior = this.gpuLoadChain;
    let release!: () => void;
    this.gpuLoadChain = new Promise<void>((r) => {
      release = r;
    });
    await prior.catch(() => {});
    try {
      return await load();
    } finally {
      release();
    }
  }

  /**
   * Resolve an engine key to a live, initialized provider. Hits the
   * cache; on miss, evicts LRU as needed to clear `residentBytes`,
   * then builds via the injected builder. The cost of eviction
   * (provider.shutdown) is awaited so the caller never returns to a
   * partially-spawned state.
   */
  async ensure(
    provider: LocalProviderName,
    modelId: string,
    replicaIdx: number,
    residentBytes: number,
    opts: EngineWaitOpts = {},
  ): Promise<LLMProvider> {
    if (this.retiring) {
      throw new Error('local engine pool retired after machine engine adoption');
    }
    await this.sweepFailedStarts();
    const key = makeEngineKey(provider, modelId, replicaIdx);
    let foregroundWaitDeadline: number | undefined;
    for (;;) {
      const hit = this.entries.get(key);
      // A background drain only waits for a turn boundary: foreground work
      // keeps the engine, and that drain gives up at its own deadline.
      if (hit && (!hit.draining || (!opts.background && hit.foregroundDrainClaims === 0))) {
        return this.handOut(hit, opts);
      }
      if (hit?.draining) {
        // The entry is being torn down to make room elsewhere. Handing
        // it out would keep it busy forever (starvation); instead wait,
        // on this caller's terms, for the eviction to settle, then
        // rebuild below. If every drain gave up, or this caller's own
        // wait ran out first, the entry survives — return it rather
        // than double-building over a still-reserved key.
        await this.waitForDrainToSettle(key, hit, opts);
        const survived = this.entries.get(key);
        if (survived) return this.handOut(survived, opts);
        // Retirement may have started while this ensure was parked behind the
        // drain. Never resurrect a user-owned engine after broker adoption.
        if (this.retiring) {
          throw new Error('local engine pool retired after machine engine adoption');
        }
      }
      if (this.retiring) {
        throw new Error('local engine pool retired after machine engine adoption');
      }
      // The entry can be gone while its engine is still shutting down, and
      // that process holds its graphics memory until it exits. A task whose
      // next step wanted the model its last step had just lost built here,
      // read a full card, and was refused 0.7 s before the card emptied.
      const tearingDown = this.entries.has(key) ? undefined : this.evicting.get(key);
      if (tearingDown) {
        await tearingDown;
        continue;
      }
      const pending = this.buildLocks.get(key);
      if (pending) return this.joinBuild(key, pending, opts);
      // A foreground request that drained an engine must load into the room
      // it made. Starting a background load now would take that room, often
      // by reloading the very model just drained for it.
      if (opts.background && this.foregroundBuilds.size > 0) {
        foregroundWaitDeadline ??= this.now() + (opts.drainWaitMs ?? this.drainWaitMs);
        await this.waitForForegroundBuilds(key, foregroundWaitDeadline, opts);
        continue;
      }
      break;
    }
    const build = this.buildEntry(provider, modelId, replicaIdx, residentBytes, opts).finally(
      () => {
        // Identity-guarded like `evicting` below: a retry build started after
        // this one settled must not be evicted by this one's cleanup.
        if (this.buildLocks.get(key) === build) this.buildLocks.delete(key);
        this.foregroundBuilds.delete(build);
      },
    );
    this.buildLocks.set(key, build);
    if (!opts.background) this.foregroundBuilds.add(build);
    return build;
  }

  /** Give `entry` to a caller, holding it for foreground work until the turn queues. */
  private handOut(entry: PoolEntry, opts: EngineWaitOpts): LLMProvider {
    const now = this.now();
    entry.lastUsedAt = now;
    if (!opts.background) entry.foregroundAt = now;
    return entry.provider;
  }

  /** Share a build already under way; a foreground joiner holds the result like its builder. */
  private async joinBuild(
    key: string,
    pending: Promise<LLMProvider>,
    opts: EngineWaitOpts,
  ): Promise<LLMProvider> {
    const provider = await pending;
    const entry = this.entries.get(key);
    if (entry?.provider === provider) this.handOut(entry, opts);
    return provider;
  }

  /**
   * Park a background build until no foreground build is in flight, within the
   * caller's own deadline and signal. Waiting out a foreground swap can take a
   * whole turn of the model it drains; background work fails instead.
   */
  private async waitForForegroundBuilds(
    key: string,
    deadline: number,
    opts: EngineWaitOpts,
  ): Promise<void> {
    log.info(`${key}: background request waits for a foreground model load to finish`);
    while (this.foregroundBuilds.size > 0) {
      throwIfAborted(opts.signal);
      if (this.now() >= deadline) {
        throw new EngineBusyError(
          `engine ${key} was not loaded: another model is loading for foreground work. Background work retries later.`,
        );
      }
      const settled = Promise.race([...this.foregroundBuilds].map((b) => b.catch(() => {})));
      await Promise.race([settled, this.sleep(DRAIN_POLL_MS)]);
    }
  }

  /**
   * Whether `entry` must not be taken for this caller. Background work also
   * leaves alone an engine foreground work was just handed: that caller's turn
   * may not have reached the queue yet.
   */
  private occupiedFor(entry: PoolEntry, opts: EngineWaitOpts): boolean {
    if (isBusy(entry)) return true;
    return opts.background === true && this.now() - entry.foregroundAt < FOREGROUND_HOLD_MS;
  }

  private async buildEntry(
    provider: LocalProviderName,
    modelId: string,
    replicaIdx: number,
    residentBytes: number,
    opts: EngineWaitOpts,
  ): Promise<LLMProvider> {
    const builder = this.builders[provider];
    if (!builder) {
      throw new Error(`no ProviderBuilder registered for '${provider}'`);
    }
    // GPU-panic guard: refuse to spawn a fresh local GPU engine right after a
    // macOS GPU-driver kernel panic so we don't re-trigger the crash loop.
    // Denied the same way as a capacity denial (throw a user-readable reason);
    // no-op off macOS / when no guard is wired. See gpu-panic-guard.ts.
    const panicDecision = this.gpuPanicGuard?.check(provider);
    if (panicDecision?.blocked) {
      throw new Error(
        panicDecision.reason ?? 'Local models are paused after a recent GPU kernel panic.',
      );
    }
    const key = makeEngineKey(provider, modelId, replicaIdx);
    const backgroundDeadline = this.now() + (opts.drainWaitMs ?? this.drainWaitMs);
    let evictedOwnEngine = await this.makeRoom(residentBytes, opts);
    // A foreground request that began while this one was making room needs
    // that room more; let it load first, then make room again.
    while (opts.background && this.foregroundBuilds.size > 0) {
      await this.waitForForegroundBuilds(key, backgroundDeadline, opts);
      evictedOwnEngine = (await this.makeRoom(residentBytes, opts)) || evictedOwnEngine;
    }
    // A caller may wait a whole turn for room; the service can begin
    // shutting down in that time, and must not get a new engine for it.
    if (this.retiring) {
      throw new Error('local engine pool retired after machine engine adoption');
    }
    // Pre-flight: makeRoom evicts what it can, but on a memory-tight
    // machine a model larger than the whole budget can never fit (no
    // amount of eviction helps). Deny BEFORE spawning so we don't load
    // gigabytes of weights only to immediately tear them down — and
    // surface a human-readable reason instead of a raw byte comparison.
    if (!this.broker.canReserve(residentBytes)) {
      const c = this.broker.committed();
      log.error(capacityDenialLogLine(key, this.broker.denialReason(residentBytes)));
      throw new CapacityDeniedError(
        formatCapacityDenial({
          modelLabel: modelId,
          requestedBytes: residentBytes,
          budgetBytes: c.budgetBytes,
          committedBytes: c.committedBytes,
          systemRamBytes: c.systemRamBytes,
          pools: c.pools,
          coResidencyBytes: c.ramSpillover.coResidencyBytes,
        }),
      );
    }
    // A model larger than the card streams part of itself from system RAM,
    // and how much stays on the card is the build's plan. Checked against
    // the whole card instead, it was refused whenever anything else used the
    // GPU, so it is checked after the build, against the plan.
    const pools = this.broker.committed().pools;
    const largerThanCard = pools.kind === 'discrete-gpu' && residentBytes > pools.fastBytes;
    if (!largerThanCard) {
      const measured = await this.freeCardFor(modelId, residentBytes, evictedOwnEngine, opts);
      if (measured) {
        log.error(capacityDenialLogLine(key, measured.reason));
        throw new CapacityDeniedError(measured.message);
      }
    }
    const build = () => this.withGpuLoadSlot(() => builder({ modelId, replicaIdx }));
    let built: Awaited<ReturnType<ProviderBuilder>>;
    try {
      built = await build();
    } catch (err) {
      if (!(err instanceof CapacityDeniedError)) throw err;

      // A supervised child may have released its physical memory while its
      // provider entry deliberately retained a worst-case reservation for a
      // lazy restart. Usually that paper guarantee is harmless. It must not,
      // however, make a NEW model's context planner conclude the machine is
      // full before ProviderPool gets the builder's context-inclusive byte
      // estimate and can run its ordinary makeRoom pass.
      //
      // Reclaim stopped, idle entries only after a real capacity denial, then
      // retry the non-binding build once. That alone leaves running engines
      // intact; buildAfterMakingRoom unloads those when the denial says the
      // model fits without them.
      const reclaimed = await this.reclaimReleasedReservations();
      if (reclaimed <= 0) {
        built = await this.buildAfterMakingRoom(key, err, build, opts);
      } else {
        log.info(
          `reclaimed ${gb(reclaimed)} of released model reservations for ${key}; retrying admission`,
        );
        try {
          built = await build();
        } catch (retryErr) {
          if (!(retryErr instanceof CapacityDeniedError)) throw retryErr;
          built = await this.buildAfterMakingRoom(key, retryErr, build, opts);
        }
      }
    }
    if (largerThanCard) {
      const gpuNeed = built.provider.plannedGpuBytes?.() ?? residentBytes;
      const measured = await this.measuredVramDenial(modelId, gpuNeed, evictedOwnEngine);
      if (measured) {
        await built.provider.shutdown().catch((err) => {
          log.warn(`shutdown after a graphics-memory denial for ${key}: ${err}`);
        });
        log.error(capacityDenialLogLine(key, measured.reason));
        throw new CapacityDeniedError(measured.message);
      }
    }
    // The builder's actual residentBytes wins if it differs from the
    // pre-flight estimate (e.g. catalog override). Reserve the truth.
    const finalBytes = built.residentBytes;
    const r = this.broker.reserve(key, finalBytes);
    if (!r.granted) {
      // Reservation race: another concurrent build consumed budget
      // between our makeRoom and reserve. Shut down what we just
      // built, retry one more makeRoom + reserve loop.
      await built.provider.shutdown().catch((err) => {
        log.warn(`shutdown after failed reserve for ${key}: ${err}`);
      });
      await this.makeRoom(finalBytes, opts);
      const r2 = this.broker.reserve(key, finalBytes);
      if (!r2.granted) {
        const c = this.broker.committed();
        log.error(capacityDenialLogLine(key, r2.reason ?? this.broker.denialReason(finalBytes)));
        throw new CapacityDeniedError(
          formatCapacityDenial({
            modelLabel: modelId,
            requestedBytes: finalBytes,
            budgetBytes: c.budgetBytes,
            committedBytes: c.committedBytes,
            systemRamBytes: c.systemRamBytes,
            pools: c.pools,
            coResidencyBytes: c.ramSpillover.coResidencyBytes,
          }),
        );
      }
      // Re-build under the now-clear budget.
      const rebuilt = await this.withGpuLoadSlot(() => builder({ modelId, replicaIdx }));
      this.installEntry(
        key,
        provider,
        modelId,
        replicaIdx,
        rebuilt.provider,
        rebuilt.residentBytes,
        rebuilt.modelWeightsBytes,
        opts,
      );
      return rebuilt.provider;
    }
    this.installEntry(
      key,
      provider,
      modelId,
      replicaIdx,
      built.provider,
      finalBytes,
      built.modelWeightsBytes,
      opts,
    );
    return built.provider;
  }

  /**
   * Build once more after making room for what the builder found it needs.
   *
   * The estimate that sized the first {@link makeRoom} leaves the context
   * window out, so a model can clear it beside a resident engine and then be
   * refused by its own plan. The refusal is not about this machine: waiting
   * for the other engine's turn, as a larger estimate would have, is enough.
   * Captured: a background summary loaded a 26B model while a 31B model's task
   * steps were queued. Eight steps were refused with 57 GB free, spent their
   * retries within ten seconds, and paused for help.
   *
   * A refusal that names no size, or one the whole budget could not hold,
   * stands: unloading for it would cost warm engines and change nothing.
   */
  private async buildAfterMakingRoom(
    key: string,
    denial: CapacityDeniedError,
    build: () => Promise<Awaited<ReturnType<ProviderBuilder>>>,
    opts: EngineWaitOpts,
  ): Promise<Awaited<ReturnType<ProviderBuilder>>> {
    const needed = denial.neededBytes;
    if (needed === undefined || needed > this.broker.committed().budgetBytes) throw denial;
    if (this.broker.canReserve(needed)) throw denial;
    log.info(`${key} needs ${gb(needed)} with its context window; making room and retrying`);
    if (!(await this.makeRoom(needed, opts))) throw denial;
    // Waiting out a busy engine can outlast the pool.
    if (this.retiring) {
      throw new Error('local engine pool retired after machine engine adoption');
    }
    forgetAvailableRamReading();
    return build();
  }

  /**
   * Make room on the card itself when the ledger already said yes.
   *
   * The ledger counts a model larger than the card against a budget that
   * includes system RAM, while its engine fills the card. A second model then
   * clears the ledger and finds the card full. This unloads what the caller may
   * take, as makeRoom does — idle engines first, then (for foreground work) a
   * busy one at its turn boundary — and reads the card again after each.
   * Captured: a task step routed to a 4.6 GB model was refused with 3.1 GB free
   * while an idle 31B held the card, and the denial blamed another program.
   */
  private async freeCardFor(
    modelId: string,
    required: number,
    evictedOwnEngine: boolean,
    opts: EngineWaitOpts,
  ): Promise<{ reason: string; message: string } | null> {
    let measured = await this.measuredVramDenial(modelId, required, evictedOwnEngine);
    while (measured) {
      // Unload only what is on the card, and only when it could make the room.
      // Another program's memory is not this pool's to free: unloading every
      // model, draining a busy task turn with no limit, and still failing cost
      // the person their warm engines for nothing (1.26313.105 audit). An
      // engine whose process already stopped frees nothing on the card either.
      const freeable = this.cardBytesFreeable(opts);
      const victim =
        freeable < measured.shortBytes
          ? null
          : (this.idleByEvictionOrder(opts).find((v) => this.holdsCard(v.key))?.key ??
            (opts.background ? null : this.busyCardHolder(opts)));
      if (!victim && freeable < measured.shortBytes && this.evicting.size === 0) {
        log.info(
          `graphics card short ${gb(measured.shortBytes)} for ${modelId}; Gezel's engines ` +
            `hold ${gb(freeable)} of it there, so none is unloaded`,
        );
      }
      if (!victim) {
        // Nothing left to unload, but an engine this pool is still shutting
        // down keeps its memory until it exits. Let it finish and read again.
        if (this.evicting.size === 0) break;
        await Promise.all([...this.evicting.values()]);
        measured = await this.measuredVramDenial(modelId, required, true);
        continue;
      }
      log.info(`graphics card short for ${modelId}; unloading ${victim} to make room on the card`);
      await this.evict(victim, opts);
      measured = await this.measuredVramDenial(modelId, required, true);
    }
    if (measured && opts.background && this.entries.size > 0) {
      return {
        reason: measured.reason,
        message: `Not enough graphics memory to load ${modelId} while Gezel's other models are in use. Background work waits for them and retries later.`,
      };
    }
    return measured;
  }

  private installEntry(
    key: string,
    provider: LocalProviderName,
    modelId: string,
    replicaIdx: number,
    instance: LLMProvider,
    residentBytes: number,
    modelWeightsBytes: number | undefined,
    opts: EngineWaitOpts,
  ): void {
    const at = this.now();
    this.entries.set(key, {
      parsed: { provider, modelId, replicaIdx },
      provider: instance,
      residentBytes,
      ...(typeof modelWeightsBytes === 'number' && Number.isFinite(modelWeightsBytes)
        ? { modelWeightsBytes: Math.max(0, modelWeightsBytes) }
        : {}),
      lastUsedAt: at,
      createdAt: at,
      draining: false,
      drainClaims: 0,
      foregroundDrainClaims: 0,
      foregroundAt: opts.background ? Number.NEGATIVE_INFINITY : at,
      recentHits: [at],
    });
    // Registration is lazy: most providers do not launch their native child
    // until the first request. Calling this "spawned" made preflight logs
    // claim an engine existed when only a pool entry had been installed.
    log.info(`registered provider ${key} (${residentBytes} bytes)`);
    this.fireChange();
  }

  /**
   * Mark a key as touched. Called by ChatManager after each turn
   * so the LRU evictor doesn't kill the engine the user is
   * actively using.
   */
  touch(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const now = this.now();
    entry.lastUsedAt = now;
    entry.recentHits.push(now);
    pruneHits(entry, now);
  }

  /** Returns true if the pool currently holds an entry for `key`. */
  has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * True while a waiting foreground request is draining `key` so another
   * model can load. A turn bound to it that can rebind should step aside
   * rather than start — see `SendAndWaitOpts.queue.yieldToSwap`. A background
   * drain does not count: it only waits for a turn boundary, and a person's or
   * a task's turn never steps aside for a chore.
   */
  isDraining(key: string): boolean {
    const entry = this.entries.get(key);
    return entry?.draining === true && entry.foregroundDrainClaims > 0;
  }

  /**
   * Drop entries whose engine failed to start, releasing the budget they hold.
   *
   * The reservation is taken when the builder returns — before the engine
   * process exists, because the engine starts lazily on the first turn. A
   * start that then fails (memory admission refused, spawn error, panic
   * guard) leaves an entry that owns its whole `residentBytes` while running
   * nothing, and it is never reclaimed on its own: the idle timer that would
   * eventually release it is only ever armed by an engine that reached
   * `running`. Observed as a 9.7 GB reservation on a machine whose engine
   * process count was zero, against an 11.2 GB budget.
   *
   * Eviction is the whole repair. The next `ensure` rebuilds, which re-plans
   * the context window against memory as it stands then rather than handing
   * back a provider that will fail the same way.
   */
  private async sweepFailedStarts(): Promise<void> {
    const dead: string[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.draining || isBusy(entry)) continue;
      const lifecycle = engineLifecycle(entry);
      if (lifecycle?.startFailedAt !== undefined && !lifecycle.running) dead.push(key);
    }
    for (const key of dead) {
      try {
        log.info(`releasing ${key}: engine never started`);
        await this.evict(key);
      } catch (err) {
        // A racing turn made it busy — the next sweep gets it.
        log.warn(
          `sweepFailedStarts: ${key} not released: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Evict pool entries whose supervised native child has already stopped.
   * Their bytes are capacity guarantees, not physical residency. Keeping the
   * wrapper cached is useful until another model actually needs that promise;
   * a capacity denial is the pressure signal that makes the released entries
   * expendable.
   */
  private async reclaimReleasedReservations(): Promise<number> {
    const candidates: Array<{ key: string; bytes: number }> = [];
    for (const [key, entry] of this.entries) {
      if (entry.draining || isBusy(entry)) continue;
      const lifecycle = engineLifecycle(entry);
      if (lifecycle && !lifecycle.running) {
        candidates.push({ key, bytes: entry.residentBytes });
      }
    }
    if (candidates.length === 0) return 0;

    const reclaimed = await Promise.all(
      candidates.map(async ({ key, bytes }) => {
        try {
          return (await this.unloadIdle(key)) ? bytes : 0;
        } catch (err) {
          // A new turn may have claimed the provider after the lifecycle
          // sample. Never drain that racing work merely to repair accounting;
          // leave the entry resident and let the retried denial describe what
          // is still unavailable.
          log.warn(
            `released reservation ${key} could not be reclaimed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          return 0;
        }
      }),
    );
    return reclaimed.reduce((sum, bytes) => sum + bytes, 0);
  }

  /**
   * Immediately unload one resident engine, but only while it is idle.
   *
   * This is the user-triggered counterpart to the idle-retention timer. It
   * deliberately refuses a busy engine instead of entering the ordinary
   * bounded drain path: an "Unload now" click must never turn into a delayed
   * teardown of work that started just after the status surface was sampled.
   * Returns false when the engine has already gone away.
   */
  async unloadIdle(key: string): Promise<boolean> {
    const existingEviction = this.evicting.get(key);
    if (existingEviction) {
      await existingEviction;
      return true;
    }
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (isBusy(entry)) {
      throw new EngineBusyError(
        `engine ${key} is currently serving requests and cannot be unloaded yet. Wait for current turns to finish.`,
      );
    }
    await this.evict(key);
    return true;
  }

  /**
   * Unload every resident engine that is idle right now, leaving busy ones
   * running. Returns the keys that stayed resident because they were serving
   * a turn — the caller reports them; the ordinary LRU / idle-retention path
   * collects them once they go quiet.
   *
   * This is what a live config reset uses. {@link shutdown} is the other
   * shape — it force-evicts busy engines too — and is only correct when the
   * process is going away (service shutdown, emergency stop), because a
   * forced eviction kills whatever turn is streaming.
   */
  async releaseIdle(): Promise<string[]> {
    const busy: string[] = [];
    for (const key of [...this.entries.keys()]) {
      try {
        await this.unloadIdle(key);
      } catch (err) {
        if (err instanceof EngineBusyError) {
          busy.push(key);
          continue;
        }
        log.warn(
          `releaseIdle: ${key} failed to unload: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return busy;
  }

  /**
   * Evict a specific entry. Awaits the provider's `shutdown` so the
   * disk-cache flush (Tier 1 prior plan) completes before the broker
   * releases capacity.
   *
   * When the engine has in-flight or queued turns and `force` is not
   * set, the entry is marked `draining` (no new `ensure` hits, no new
   * binds) and the eviction waits up to the caller's `drainWaitMs` for
   * the queue to empty. On timeout it throws a "model is busy" error
   * instead of killing live work — the caller (typically `makeRoom` on
   * behalf of a request for a *different* model) surfaces that as a
   * clear temporary-failure to its own caller. `force: true` (service
   * shutdown) skips the wait entirely.
   *
   * Parallel `evict` calls for the same key wait independently, each
   * with its own deadline and signal, and join the same teardown.
   */
  async evict(key: string, opts: EngineWaitOpts & { force?: boolean } = {}): Promise<void> {
    if (opts.force) {
      const entry = this.entries.get(key);
      return entry ? this.teardown(key, entry) : this.evicting.get(key);
    }
    const waitMs = opts.drainWaitMs ?? this.drainWaitMs;
    const deadline = this.now() + waitMs;
    const entry = this.entries.get(key);
    if (!entry) {
      await this.evicting.get(key);
      return;
    }
    // Idle check and teardown share a tick, so no turn can start between them.
    if (!this.occupiedFor(entry, opts)) return this.teardown(key, entry);
    return this.drainFor(key, entry, waitMs, deadline, opts);
  }

  /**
   * Hold `entry` draining until its queue empties, then tear it down; or stop
   * when the entry is replaced, or this caller's deadline or signal ends the
   * wait. The last caller to give up clears `draining`, so the engine serves
   * hits again.
   */
  private async drainFor(
    key: string,
    entry: PoolEntry,
    waitMs: number,
    deadline: number,
    opts: EngineWaitOpts,
  ): Promise<void> {
    entry.drainClaims += 1;
    if (!opts.background) entry.foregroundDrainClaims += 1;
    if (!entry.draining) {
      entry.draining = true;
      this.fireChange();
    }
    log.info(
      `evict ${key}: engine busy — draining (${Number.isFinite(waitMs) ? `cap ${waitMs}ms` : 'until idle'}${
        opts.background ? ', background' : ''
      })`,
    );
    const notice = this.drainNotifier(key, entry, opts);
    let drained = false;
    try {
      while (this.occupiedFor(entry, opts)) {
        // A force-evict (service shutdown) may have torn the entry
        // down underneath this drain — if our entry is no longer the
        // resident one, the eviction is done.
        if (this.entries.get(key) !== entry) return;
        throwIfAborted(opts.signal);
        if (this.now() >= deadline) {
          throw new EngineBusyError(
            `engine ${key} is busy serving requests and did not drain within ${Math.round(
              waitMs / 1000,
            )}s — not evicting. Retry shortly, or wait for current turns to finish.`,
          );
        }
        notice();
        await this.sleep(DRAIN_POLL_MS);
      }
      drained = true;
    } finally {
      entry.drainClaims -= 1;
      if (!opts.background) entry.foregroundDrainClaims -= 1;
      if (!drained && entry.drainClaims === 0 && this.entries.get(key) === entry) {
        entry.draining = false;
        this.fireChange();
      }
    }
    // Same tick as the idle check that ended the loop. Returning to the caller
    // first would leave a moment in which a hit could be handed this engine
    // just before it is shut down.
    await this.teardown(key, entry);
  }

  /**
   * Wait for someone else's drain of `entry` to end — evicted, or given
   * up — within this caller's own deadline and signal. Returning while
   * the entry is still draining is the deadline: the caller takes the
   * resident engine as it is.
   */
  private async waitForDrainToSettle(
    key: string,
    entry: PoolEntry,
    opts: EngineWaitOpts,
  ): Promise<void> {
    const deadline = this.now() + (opts.drainWaitMs ?? this.drainWaitMs);
    const notice = this.drainNotifier(key, entry, opts);
    while (this.entries.get(key) === entry && entry.draining) {
      throwIfAborted(opts.signal);
      if (this.now() >= deadline) return;
      notice();
      await this.sleep(DRAIN_POLL_MS);
    }
    await this.evicting.get(key);
  }

  /** Rate-limited {@link EngineWaitOpts.onDrainWait}: once at the start, then every few seconds. */
  private drainNotifier(key: string, entry: PoolEntry, opts: EngineWaitOpts): () => void {
    const notify = opts.onDrainWait;
    if (!notify) return () => {};
    let lastAt = Number.NEGATIVE_INFINITY;
    return () => {
      const now = this.now();
      if (now - lastAt < DRAIN_NOTICE_REPEAT_MS) return;
      lastAt = now;
      try {
        notify(drainWaitInfo(key, entry));
      } catch (err) {
        log.warn(`onDrainWait threw: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
  }

  /**
   * Remove `entry` and shut its provider down. The removal is synchronous,
   * so nothing can bind to it once this is called; the shutdown is shared
   * by every caller evicting the same entry.
   */
  private teardown(key: string, entry: PoolEntry): Promise<void> {
    if (this.entries.get(key) !== entry) return this.evicting.get(key) ?? Promise.resolve();
    this.entries.delete(key);
    const prior = this.evicting.get(key);
    const run = (async () => {
      await prior;
      try {
        await entry.provider.shutdown();
      } catch (err) {
        log.warn(`shutdown threw for ${key}: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.broker.release(key);
      log.info(`evicted ${key}`);
      this.fireChange();
    })().finally(() => {
      if (this.evicting.get(key) === run) this.evicting.delete(key);
    });
    this.evicting.set(key, run);
    return run;
  }

  /**
   * Deny a spawn the card cannot physically take, whatever the ledger says.
   *
   * Runs after `makeRoom`, so everything this daemon was willing to release is
   * already gone and the reading reflects what is genuinely left. Discrete
   * cards only: on a unified host there is one pool, the RAM share already
   * governs it, and the OS pages normally rather than falling off a cliff.
   *
   * A model larger than the card is deliberately streamed from system RAM, so
   * the requirement is capped at the fast pool — otherwise this would refuse
   * exactly the big-MoE case the two-pool budget was built to allow.
   */
  private async measuredVramDenial(
    modelId: string,
    residentBytes: number,
    waitForOwnedReclaim: boolean,
  ): Promise<{ reason: string; message: string; shortBytes: number } | null> {
    const vramHeadroom = this.vramHeadroom;
    if (!vramHeadroom) return null;
    const committed = this.broker.committed();
    if (!committed.enforced || committed.pools.kind !== 'discrete-gpu') return null;
    const required = Math.min(residentBytes, committed.pools.fastBytes);
    if (required <= 0) return null;

    const probe = async () =>
      await vramHeadroom().catch((err) => {
        log.debug(
          `vram headroom probe failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
    let reading = await probe();
    let freeBytes = reading?.freeBytes;
    if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes)) return null;
    if (freeBytes + MEASURED_VRAM_TOLERANCE_BYTES >= required) return null;

    if (waitForOwnedReclaim) {
      const attempts = Math.ceil(MEASURED_VRAM_RECLAIM_WAIT_MS / MEASURED_VRAM_RECLAIM_POLL_MS);
      log.info(
        `graphics memory still reports ${gb(freeBytes)} free after an owned engine eviction; ` +
          `waiting up to ${MEASURED_VRAM_RECLAIM_WAIT_MS / 1_000}s for driver reclamation`,
      );
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        await this.sleep(MEASURED_VRAM_RECLAIM_POLL_MS);
        reading = await probe();
        freeBytes = reading?.freeBytes;
        // Preserve the guard's fail-open behavior when the device probe stops
        // producing a usable reading during the reclaim window.
        if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes)) return null;
        if (freeBytes + MEASURED_VRAM_TOLERANCE_BYTES >= required) {
          log.info(
            `graphics memory reclaimed after ${attempt * MEASURED_VRAM_RECLAIM_POLL_MS}ms ` +
              `(${gb(freeBytes)} free)`,
          );
          return null;
        }
      }
    }

    const total = reading?.totalBytes;
    const reason = measuredVramDenialReason(required, freeBytes);
    const capacity = [
      `Not enough graphics memory to load ${modelId} (about ${gb(required)} on the card). `,
      `The graphics card has ${gb(freeBytes)} free`,
      typeof total === 'number' && Number.isFinite(total) ? ` of ${gb(total)}` : '',
      '. ',
    ].join('');
    const message = waitForOwnedReclaim
      ? [
          capacity,
          `Gezel unloaded its previous model and waited ${MEASURED_VRAM_RECLAIM_WAIT_MS / 1_000} seconds, `,
          'but the graphics driver has not made enough memory available yet. Wait a few seconds ',
          'and try again. If this keeps happening, another program or a second Gezel engine may ',
          'also be using the graphics card.',
        ].join('')
      : [
          capacity,
          'Gezel has no other idle model in this engine left to unload, so another program, a ',
          'second Gezel engine, or the graphics driver may be holding that memory. Close the other ',
          'graphics-card workload, or wait a few seconds and try again.',
        ].join('');
    return { reason, message, shortBytes: required - freeBytes - MEASURED_VRAM_TOLERANCE_BYTES };
  }

  /**
   * Evict entries until the broker reports headroom for `needed`
   * bytes (or the pool is empty). Victim order: oldest *idle* entries
   * first; only when every candidate is busy does it pick a busy one —
   * one already draining for another caller first — whose eviction
   * then drains on this caller's terms rather than killing in-flight
   * turns. Pool-internal; callers never invoke directly.
   *
   * Idle victims are evicted *concurrently* (a model switch on a
   * memory-tight box often has to clear several idle resident models
   * to fit the incoming one): idle `shutdown()` doesn't drain, so the
   * per-engine disk-cache flush of N victims runs in parallel instead
   * of paying each one serially before the new model can spawn. The
   * busy path stays serial to preserve the bounded-drain semantics.
   */
  private async makeRoom(needed: number, opts: EngineWaitOpts = {}): Promise<boolean> {
    let evictedOwnEngine = false;
    // A teardown in flight still holds its reservation, so the loop also runs
    // when the pool is empty but an engine has not finished shutting down.
    while (!this.broker.canReserve(needed) && (this.entries.size > 0 || this.evicting.size > 0)) {
      const idleBatch = this.idleVictimsFor(needed, opts);
      if (idleBatch.length > 0) {
        const evicted = await Promise.all(
          idleBatch.map(async (k) => {
            try {
              await this.evict(k);
              return true;
            } catch (err) {
              // Idle evictions shouldn't throw (no drain wait), but a
              // shutdown() rejection must not abort the sibling evicts
              // or the whole makeRoom — log and let the loop re-check.
              log.warn(
                `makeRoom: idle evict ${k} failed: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
              return false;
            }
          }),
        );
        evictedOwnEngine ||= evicted.some(Boolean);
        continue;
      }
      // No idle candidates — evict a single busy/draining victim. This
      // path waits on the caller's terms (and may throw on a busy engine
      // that won't drain in time, which propagates to the caller).
      const victim = this.lruKey(opts);
      if (!victim) {
        // Only teardowns are left in flight — wait for one to release
        // its memory and re-check the budget.
        if (this.evicting.size === 0) break;
        await Promise.race([...this.evicting.values()]).catch(() => {});
        evictedOwnEngine = true;
        continue;
      }
      await this.evict(victim, opts);
      evictedOwnEngine = true;
    }
    return evictedOwnEngine;
  }

  /**
   * The idle (non-busy, non-draining) eviction victims — oldest-first —
   * whose combined `residentBytes`, once released, would give `needed`
   * room to fit under the budget. Returns `[]` when there are no idle
   * candidates (the caller then falls back to a single busy eviction)
   * or when no eviction is required. Lets {@link makeRoom} batch idle
   * evictions in parallel instead of one-at-a-time.
   */
  private idleVictimsFor(needed: number, opts: EngineWaitOpts): string[] {
    // The broker owns the arithmetic: two constraints bind here (the total
    // budget and, when RAM spillover is off, the co-residency ceiling) and
    // sizing the batch against only the first left this returning no victims
    // while `canReserve` stayed false — makeRoom would then fall through to
    // evicting a BUSY engine instead of the idle ones sitting right there.
    let deficit = this.broker.shortfallFor(needed);
    if (deficit <= 0) return [];
    const out: string[] = [];
    for (const v of this.idleByEvictionOrder(opts)) {
      if (deficit <= 0) break;
      out.push(v.key);
      deficit -= v.bytes;
    }
    return out;
  }

  /** Engines this caller may unload without waiting, in the order to unload them. */
  private idleByEvictionOrder(opts: EngineWaitOpts): Array<{ key: string; bytes: number }> {
    const now = this.now();
    const idle: Array<{ key: string; at: number; bytes: number; demand: number }> = [];
    for (const [key, entry] of this.entries) {
      if (entry.draining) continue;
      if (this.occupiedFor(entry, opts)) continue;
      pruneHits(entry, now);
      idle.push({
        key,
        at: entry.lastUsedAt,
        bytes: entry.residentBytes,
        demand: entry.recentHits.length,
      });
    }
    // Demand-weighted LRU: evict the LEAST-recently-DEMANDED idle model first
    // (fewest hits in the window), breaking ties by oldest `lastUsedAt`. Keeps
    // a model that several tenants hit intermittently resident instead of
    // dropping it just because one caller idled. Falls back to pure-oldest
    // when demand is uniform (e.g. all single-hit), preserving prior behavior.
    idle.sort((a, b) => a.demand - b.demand || a.at - b.at);
    return idle;
  }

  private lruKey(opts: EngineWaitOpts): string | null {
    let oldestIdle: { key: string; at: number } | null = null;
    let draining: string | null = null;
    let oldestBusy: { key: string; at: number } | null = null;
    for (const [key, entry] of this.entries) {
      // Joining a drain already under way frees memory that is leaving
      // anyway; starting a second one would unload more than needed.
      if (entry.draining) {
        draining ??= key;
        continue;
      }
      if (this.occupiedFor(entry, opts)) {
        if (oldestBusy === null || entry.lastUsedAt < oldestBusy.at) {
          oldestBusy = { key, at: entry.lastUsedAt };
        }
      } else if (oldestIdle === null || entry.lastUsedAt < oldestIdle.at) {
        oldestIdle = { key, at: entry.lastUsedAt };
      }
    }
    return oldestIdle?.key ?? draining ?? oldestBusy?.key ?? null;
  }

  /** Whether `key`'s engine process is up (or starting) and so holds graphics memory. */
  private holdsCard(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    const lifecycle = engineLifecycle(entry);
    return lifecycle === undefined || lifecycle.running;
  }

  /** The busy engine to drain for card room: one already draining first, else the oldest. */
  private busyCardHolder(opts: EngineWaitOpts): string | null {
    let draining: string | null = null;
    let oldest: { key: string; at: number } | null = null;
    for (const [key, entry] of this.entries) {
      if (!this.holdsCard(key)) continue;
      if (entry.draining) {
        draining ??= key;
        continue;
      }
      if (!this.occupiedFor(entry, opts)) continue;
      if (oldest === null || entry.lastUsedAt < oldest.at) oldest = { key, at: entry.lastUsedAt };
    }
    return draining ?? oldest?.key ?? null;
  }

  /**
   * At most how much graphics memory this caller could free by unloading: the
   * card share of every running engine it may take (background work never
   * takes a busy one). An upper bound, so room is never given up on early.
   */
  private cardBytesFreeable(opts: EngineWaitOpts): number {
    const pools = this.broker.committed().pools;
    const cap = pools.kind === 'discrete-gpu' ? pools.fastBytes : Number.POSITIVE_INFINITY;
    let total = 0;
    for (const [key, entry] of this.entries) {
      if (!this.holdsCard(key)) continue;
      if (opts.background && (entry.draining || this.occupiedFor(entry, opts))) continue;
      total += Math.min(entry.residentBytes, cap);
    }
    return total;
  }

  /**
   * Shut down everything the pool owns. Used at service shutdown —
   * forces eviction without waiting for busy engines to drain.
   */
  async shutdown(): Promise<void> {
    this.retiring = true;
    const keys = [...this.entries.keys()];
    await Promise.all(keys.map((k) => this.evict(k, { force: true })));
  }

  /**
   * Permanently close the pool to new work, wait for builds already admitted,
   * then drain every interactive and background queue before shutdown. Unlike
   * service shutdown this never force-kills a turn and has no turn-length cap.
   */
  async retire(): Promise<void> {
    if (this.retirementPromise) return this.retirementPromise;
    this.retiring = true;
    const run = (async () => {
      while (this.buildLocks.size > 0) {
        await Promise.allSettled(Array.from(this.buildLocks.values()));
      }
      while (this.entries.size > 0) {
        const keys = [...this.entries.keys()];
        await Promise.all(
          keys.map((key) => this.evict(key, { drainWaitMs: Number.POSITIVE_INFINITY })),
        );
      }
    })();
    this.retirementPromise = run;
    try {
      await run;
    } catch (error) {
      if (this.retirementPromise === run) this.retirementPromise = null;
      throw error;
    }
  }

  /**
   * Reconcile the resident set toward `target` — a map of
   * `(provider, modelId) → desiredReplicaCount`. Spawns missing
   * replicas (subject to capacity) and evicts replicas at indices
   * `>= count`. Used by the UX layer when the user changes the
   * clone-count picker.
   *
   * `ensureRes` resolves residentBytes for `(provider, modelId)`;
   * typically a closure over the catalog.
   */
  async reconcile(
    target: Array<{ provider: LocalProviderName; modelId: string; clones: number }>,
    ensureRes: (provider: LocalProviderName, modelId: string) => number,
  ): Promise<void> {
    // 1. Evict replicas at indices >= desired clone count.
    const wanted = new Set<string>();
    for (const { provider, modelId, clones } of target) {
      for (let i = 0; i < clones; i++) {
        wanted.add(makeEngineKey(provider, modelId, i));
      }
    }
    // Be careful: only evict entries whose (provider, modelId)
    // appears in `target` at all. Entries the caller didn't enumerate
    // are pre-existing and left alone (typical chat-driven spawns).
    const namedSet = new Set(target.map((t) => `${t.provider}:${t.modelId}`));
    const toEvict: string[] = [];
    for (const [key, entry] of this.entries) {
      const fp = `${entry.parsed.provider}:${entry.parsed.modelId}`;
      if (namedSet.has(fp) && !wanted.has(key)) toEvict.push(key);
    }
    for (const key of toEvict) {
      try {
        await this.evict(key);
      } catch (err) {
        // Busy engine that didn't drain in time — leave it resident
        // and carry on; the user can re-apply the clone change once
        // its turns finish.
        log.warn(
          `reconcile: could not evict ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 2. Spawn missing replicas (best-effort under capacity).
    for (const { provider, modelId, clones } of target) {
      for (let i = 0; i < clones; i++) {
        const key = makeEngineKey(provider, modelId, i);
        if (this.entries.has(key)) continue;
        try {
          await this.ensure(provider, modelId, i, ensureRes(provider, modelId));
        } catch (err) {
          log.warn(
            `reconcile: failed to spawn ${key}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  /**
   * Pick a replica index to bind a new session to. Returns the
   * least-loaded existing replica of `(provider, modelId)` based on
   * an external `sessionsPerKey` map (the chat manager owns the
   * tally; the pool stays state-free about sessions). If no replica
   * exists, returns 0 so the caller spawns the first one.
   */
  pickReplicaForBind(
    provider: LocalProviderName,
    modelId: string,
    sessionsPerKey: ReadonlyMap<string, number>,
  ): number {
    let bestIdx = -1;
    let bestLoad = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.entries) {
      if (entry.parsed.provider !== provider) continue;
      if (entry.parsed.modelId !== modelId) continue;
      if (entry.draining) continue; // being evicted — don't bind new sessions to it
      const load = sessionsPerKey.get(key) ?? 0;
      if (load < bestLoad) {
        bestLoad = load;
        bestIdx = entry.parsed.replicaIdx;
      }
    }
    return bestIdx >= 0 ? bestIdx : 0;
  }

  /**
   * Enumerate `(provider, modelId, replicaIdx)` triples currently
   * resident. The chat layer uses this to validate a session's
   * persisted `engineKey` after restart.
   */
  resolveExisting(key: string): ParsedEngineKey | null {
    const entry = this.entries.get(key);
    if (entry) return entry.parsed;
    return parseEngineKey(key);
  }

  /**
   * Existing replica indices for a `(provider, modelId)` pair,
   * sorted ascending. Used to discover "is replica 1 already
   * resident?" without scanning the whole pool from the outside.
   */
  existingReplicas(provider: LocalProviderName, modelId: string): number[] {
    const out: number[] = [];
    for (const entry of this.entries.values()) {
      if (entry.parsed.provider === provider && entry.parsed.modelId === modelId) {
        out.push(entry.parsed.replicaIdx);
      }
    }
    return out.sort((a, b) => a - b);
  }

  snapshot(): PoolSnapshot {
    const committed = this.broker.committed();
    const entries: PoolEntrySnapshot[] = [];
    for (const [key, e] of this.entries) {
      const lifecycle = engineLifecycle(e);
      entries.push({
        key,
        provider: e.parsed.provider,
        modelId: e.parsed.modelId,
        replicaIdx: e.parsed.replicaIdx,
        residentBytes: e.residentBytes,
        ...(e.modelWeightsBytes !== undefined ? { modelWeightsBytes: e.modelWeightsBytes } : {}),
        lastUsedAt: e.lastUsedAt,
        createdAt: e.createdAt,
        draining: e.draining,
        ...(lifecycle ? { lifecycle } : {}),
      });
    }
    return {
      entries: entries.sort((a, b) => a.key.localeCompare(b.key)),
      committedBytes: committed.committedBytes,
      budgetBytes: committed.budgetBytes,
      enforced: committed.enforced,
      systemRamBytes: committed.systemRamBytes,
      autoBudgetBytes: committed.autoBudgetBytes,
      overridden: committed.overridden,
      pools: committed.pools,
      ramSpillover: committed.ramSpillover,
    };
  }

  /**
   * Return already-created replicas for one exact model without allocating,
   * initializing, touching LRU state, or evicting anything. Cache warming and
   * telemetry use this peek so a read-like request cannot cold-start an engine.
   */
  peekProvidersForModel(provider: LocalProviderName, modelId: string): LLMProvider[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !entry.draining && entry.parsed.provider === provider && entry.parsed.modelId === modelId,
      )
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .map((entry) => entry.provider);
  }

  /**
   * Fold every resident replica's live queue into one summary per
   * {@link LocalProviderName}. Under the pool architecture local
   * providers aren't seeded as singletons in `ChatManager.providers`, so
   * `/api/queues` — which reads only `getProviderIfReady(name).queue` —
   * otherwise misses ALL pooled work: chat turns and background one-shots
   * alike (weekly digest, about.md drafts, memory extraction). That blind
   * spot is what made the engine pill read "Idle" while a one-shot decoded
   * on the GPU.
   *
   * Counts sum across a provider's replicas; `active` / `pending` (with
   * their job labels) concatenate. Draining replicas are included — they
   * can still be finishing in-flight turns. Replicas whose provider
   * exposes no queue (cloud, test fakes) contribute nothing.
   */
  /**
   * Launch provenance of every pooled provider whose engine process is
   * live right now — provider + model attribution from the pool key, the
   * snapshot (pid, start time, granted context) from the provider's
   * supervisor. Providers without a supervised engine contribute nothing.
   */
  /** Give every pooled engine a new "keep model loaded" window, without a restart. */
  applyEngineIdleTimeout(idleMs: number): void {
    for (const entry of this.entries.values()) entry.provider.setEngineIdleTimeout?.(idleMs);
  }

  engineLaunchSnapshots(): Array<{
    provider: LocalProviderName;
    modelId: string;
    snapshot: import('../types.js').EngineLaunchSnapshot;
  }> {
    const out: Array<{
      provider: LocalProviderName;
      modelId: string;
      snapshot: import('../types.js').EngineLaunchSnapshot;
    }> = [];
    for (const entry of this.entries.values()) {
      const snapshot = entry.provider.engineLaunchSnapshot?.();
      if (!snapshot) continue;
      out.push({ provider: entry.parsed.provider, modelId: entry.parsed.modelId, snapshot });
    }
    return out;
  }

  /**
   * What each replica does now, one by one, where {@link queueSummaries} adds
   * up a provider's replicas. A replica being built is here too. One whose
   * process has stopped is not: its reservation is a promise, not memory.
   */
  engineLoads(): EngineLoad[] {
    const loads: EngineLoad[] = [];
    for (const entry of this.entries.values()) {
      const lifecycle = engineLifecycle(entry);
      const queue = entry.provider.queue?.snapshot();
      const running = queue?.running ?? 0;
      const waiting = queue ? queue.queuedInteractive + queue.queuedBackground : 0;
      const isStopped = lifecycle?.running === false;
      if (isStopped && running + waiting === 0) continue;
      loads.push({
        provider: entry.parsed.provider,
        modelId: entry.parsed.modelId,
        residentBytes: entry.residentBytes,
        ...(lifecycle ? { lifecycle } : {}),
        isLoading: isStopped || lifecycle?.starting === true,
        running,
        waiting,
        slots: liveProviderConcurrency(entry.provider),
      });
    }
    for (const key of this.buildLocks.keys()) {
      const parsed = this.entries.has(key) ? null : parseEngineKey(key);
      if (!parsed) continue;
      loads.push({
        provider: parsed.provider,
        modelId: parsed.modelId,
        residentBytes: 0,
        isLoading: true,
        running: 0,
        waiting: 0,
        slots: 0,
      });
    }
    return loads;
  }

  queueSummaries(): Map<LocalProviderName, PooledQueueSummary> {
    const out = new Map<LocalProviderName, PooledQueueSummary>();
    const taskWidths = new Map<LocalProviderName, { width: number; declared: boolean }>();
    for (const entry of this.entries.values()) {
      const q = entry.provider.queue;
      if (!q) continue;
      const d = q.describe();
      const name = entry.parsed.provider;
      const declaredWidth = positiveConcurrency(entry.provider.batch?.taskConcurrency);
      const taskWidth = taskWidths.get(name) ?? { width: 0, declared: false };
      taskWidth.width += Math.min(
        d.backgroundConcurrency,
        declaredWidth ?? Number.MAX_SAFE_INTEGER,
      );
      taskWidth.declared ||= declaredWidth !== undefined;
      taskWidths.set(name, taskWidth);
      const cur = out.get(name) ?? emptyPooledQueueSummary();
      cur.running += d.running;
      cur.runningInteractive += d.runningInteractive;
      cur.runningBackground += d.runningBackground;
      cur.queuedInteractive += d.queuedInteractive;
      cur.queuedBackground += d.queuedBackground;
      cur.ambientHeld += d.ambientHeld;
      cur.concurrency += d.concurrency;
      cur.interactiveConcurrency += d.interactiveConcurrency;
      cur.backgroundConcurrency += d.backgroundConcurrency;
      cur.maxConcurrency += liveProviderConcurrency(entry.provider);
      cur.active.push(...d.active);
      cur.pending.push(...d.pending);
      out.set(name, cur);
    }
    for (const [name, taskWidth] of taskWidths) {
      const summary = out.get(name);
      if (summary && taskWidth.declared) summary.taskConcurrency = Math.max(1, taskWidth.width);
    }
    return out;
  }

  /**
   * Cancel a pending queue entry on whichever resident replica of
   * `provider` holds it — the write side of {@link queueSummaries},
   * which the singleton `getProviderIfReady` path can't reach for
   * pool-routed local engines. Queue ids are replica-local (each
   * {@link ProviderQueue} counts from 1), so we cancel on the first
   * replica of this provider whose queue knows the id; in the common
   * single-replica case that is unambiguous, and a stale id simply
   * matches nothing. Returns true when an entry was removed.
   */
  cancelPendingQueueItem(provider: string, id: number): boolean {
    for (const entry of this.entries.values()) {
      if (entry.parsed.provider !== provider) continue;
      if (entry.provider.queue?.cancelPending(id)) return true;
    }
    return false;
  }

  /** Reorder a pending queue entry across this provider's replicas. See
   *  {@link cancelPendingQueueItem} for the id-matching contract. */
  movePendingQueueItem(provider: string, id: number, direction: 'up' | 'down'): boolean {
    for (const entry of this.entries.values()) {
      if (entry.parsed.provider !== provider) continue;
      if (entry.provider.queue?.movePending(id, direction)) return true;
    }
    return false;
  }

  private fireChange(): void {
    if (!this.onChange) return;
    try {
      this.onChange(this.snapshot());
    } catch (err) {
      log.warn(`onChange listener threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
