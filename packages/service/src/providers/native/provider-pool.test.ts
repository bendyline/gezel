import {
  CapacityBroker,
  CapacityDeniedError,
} from '@bendyline/gezel-inference/internal/providers/native/capacity-broker';
import { makeEngineKey } from '@bendyline/gezel-inference/internal/providers/native/engine-key';
import {
  type EngineDrainWait,
  type ProviderBuilder,
  ProviderPool,
  capacityDenialLogLine,
  measuredVramDenialReason,
} from '@bendyline/gezel-inference/internal/providers/native/provider-pool';
import type { ProviderQueue as InferenceProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import { AbortedWhileQueuedError } from '@bendyline/gezel-inference/internal/providers/queue';
import type { BatchCapability as InferenceBatchCapability } from '@bendyline/gezel-inference/internal/providers/types';
import type {
  LLMProvider,
  LLMSession,
  ModelInfo,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import { describe, expect, it, vi } from 'vitest';

const GB = 1024 ** 3;

class FakeProvider implements LLMProvider {
  readonly name = 'mlx';
  shutdownCalls = 0;
  constructor(public readonly label: string) {}
  async initialize(): Promise<void> {}
  async shutdown(): Promise<void> {
    this.shutdownCalls += 1;
  }
  async createSession(_opts: SessionOpts): Promise<LLMSession> {
    throw new Error('not used in tests');
  }
  async listModels(): Promise<ModelInfo[]> {
    return [];
  }
}

function mkBuilder(bytes: number, modelWeightsBytes?: number): ProviderBuilder {
  return async ({ modelId, replicaIdx }) => ({
    provider: new FakeProvider(`${modelId}:${replicaIdx}`),
    residentBytes: bytes,
    ...(modelWeightsBytes !== undefined ? { modelWeightsBytes } : {}),
  });
}

/**
 * Fake with a controllable queue snapshot — flips the pool's busy
 * check. Mirrors how real providers expose `queue.snapshot()`.
 */
class BusyFakeProvider extends FakeProvider {
  busy = false;
  readonly queue = {
    snapshot: () => ({
      running: this.busy ? 1 : 0,
      queuedInteractive: 0,
      queuedBackground: 0,
    }),
  } as unknown as InferenceProviderQueue;
}

function mkBusyBuilder(bytes: number, made: BusyFakeProvider[]): ProviderBuilder {
  return async ({ modelId, replicaIdx }) => {
    const p = new BusyFakeProvider(`${modelId}:${replicaIdx}`);
    made.push(p);
    return { provider: p, residentBytes: bytes };
  };
}

type Describe = ReturnType<InferenceProviderQueue['describe']>;

function mkDesc(partial: Partial<Describe>): Describe {
  return {
    running: 0,
    runningInteractive: 0,
    runningBackground: 0,
    queuedInteractive: 0,
    queuedBackground: 0,
    ambientHeld: 0,
    concurrency: 1,
    interactiveConcurrency: 1,
    backgroundConcurrency: 1,
    active: [],
    pending: [],
    ...partial,
  };
}

/**
 * Fake exposing the richer `queue.describe()` (plus `batch`) that
 * {@link ProviderPool.queueSummaries} folds across replicas. `desc` and
 * `batchWidth` are mutable so a test can stage a running/queued state
 * after the replica is built — same pattern as {@link BusyFakeProvider}.
 */
class QueueFakeProvider extends FakeProvider {
  desc: Describe = mkDesc({});
  batchWidth = 1;
  taskWidth: number | undefined;
  launchedSlots: number | undefined;
  readonly queue = {
    describe: () => this.desc,
    snapshot: () => ({
      running: this.desc.running,
      queuedInteractive: this.desc.queuedInteractive,
      queuedBackground: this.desc.queuedBackground,
    }),
    cancelPending: (id: number) => {
      const before = this.desc.pending.length;
      this.desc.pending = this.desc.pending.filter((p) => p.id !== id);
      return this.desc.pending.length < before;
    },
    movePending: (id: number, _direction: 'up' | 'down') =>
      this.desc.pending.some((p) => p.id === id),
  } as unknown as InferenceProviderQueue;
  get batch(): InferenceBatchCapability {
    return {
      maxConcurrency: this.batchWidth,
      ...(this.taskWidth !== undefined ? { taskConcurrency: this.taskWidth } : {}),
    } as unknown as InferenceBatchCapability;
  }
  engineLaunchSnapshot() {
    return this.launchedSlots === undefined
      ? undefined
      : {
          startedAt: 1_700_000_000_000,
          diagnostics: { slots: this.launchedSlots },
        };
  }
}

function mkQueueBuilder(bytes: number, made: QueueFakeProvider[]): ProviderBuilder {
  return async ({ modelId, replicaIdx }) => {
    const p = new QueueFakeProvider(`${modelId}:${replicaIdx}`);
    made.push(p);
    return { provider: p, residentBytes: bytes };
  };
}

class LaunchFakeProvider extends FakeProvider {
  engineLaunchSnapshot() {
    return {
      pid: 4242,
      startedAt: 1_700_000_000_000,
      diagnostics: { model: this.label, contextPerSlot: 65_536, slots: 1 },
    };
  }
}

describe('ProviderPool', () => {
  it('engineLaunchSnapshots() attributes live launches to provider + model, skipping engines without one', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: {
        mlx: async ({ modelId, replicaIdx }) => ({
          provider: new LaunchFakeProvider(`${modelId}:${replicaIdx}`),
          residentBytes: 10 * GB,
        }),
        'llama-cpp': mkBuilder(10 * GB),
      },
    });

    await pool.ensure('mlx', 'gemma4-26b', 0, 10 * GB);
    await pool.ensure('llama-cpp', 'qwen3.5-4b-q4', 0, 10 * GB);

    const snapshots = pool.engineLaunchSnapshots();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      provider: 'mlx',
      modelId: 'gemma4-26b',
      snapshot: { pid: 4242, diagnostics: { contextPerSlot: 65_536 } },
    });
  });

  it('ensure() builds on miss and hits cache on second call', async () => {
    const builder = vi.fn(mkBuilder(10 * GB, 8 * GB));
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });

    const a = await pool.ensure('mlx', 'gemma4-26b', 0, 10 * GB);
    const b = await pool.ensure('mlx', 'gemma4-26b', 0, 10 * GB);
    expect(a).toBe(b);
    expect(pool.peekProvidersForModel('mlx', 'gemma4-26b')).toEqual([a]);
    expect(pool.peekProvidersForModel('mlx', 'other')).toEqual([]);
    expect(builder).toHaveBeenCalledTimes(1);
    const snapshot = pool.snapshot();
    expect(snapshot.committedBytes).toBe(10 * GB);
    expect(snapshot.entries[0]).toMatchObject({
      residentBytes: 10 * GB,
      modelWeightsBytes: 8 * GB,
    });
  });

  it('LRU-evicts the oldest entry when budget is exhausted', async () => {
    const t = { now: 1000 };
    const broker = new CapacityBroker({ budgetBytes: 25 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(10 * GB) },
      now: () => t.now,
    });

    await pool.ensure('mlx', 'a', 0, 10 * GB);
    t.now += 1000;
    await pool.ensure('mlx', 'b', 0, 10 * GB);
    // Touch 'a' so it stays warmer than 'b'.
    t.now += 1000;
    pool.touch(makeEngineKey('mlx', 'a', 0));
    t.now += 1000;
    // Now spawn 'c'. Budget = 25 GB, two 10 GB engines = 20 GB
    // committed; a third doesn't fit. LRU victim is 'b'.
    await pool.ensure('mlx', 'c', 0, 10 * GB);

    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'c', 0))).toBe(true);
  });

  it('serializes instead of spilling when a second model would leave the card', async () => {
    // 64 GB host / 32 GB card with spillover off: usable VRAM ~30.4 GB, so
    // 20 + 20 fits the BUDGET (68 GB) but not the card. The co-residency
    // rule must reach the pool as an eviction, not a hard denial — and it
    // must be the idle-victim path, since falling through to the busy path
    // is how this shows up as a torn-down in-flight turn.
    const t = { now: 1000 };
    const broker = new CapacityBroker({
      systemRamBytes: () => 64 * GB,
      gpuVramBytes: 32 * GB,
      unifiedMemory: false,
      allowRamSpillover: false,
    });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(20 * GB) },
      now: () => t.now,
    });

    await pool.ensure('mlx', 'a', 0, 20 * GB);
    t.now += 1000;
    await pool.ensure('mlx', 'b', 0, 20 * GB);

    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(true);
    expect(broker.committedBytes()).toBe(20 * GB);
  });

  it('keeps both models resident when spillover is allowed', async () => {
    const broker = new CapacityBroker({
      systemRamBytes: () => 64 * GB,
      gpuVramBytes: 32 * GB,
      unifiedMemory: false,
      allowRamSpillover: true,
    });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(20 * GB) } });

    await pool.ensure('mlx', 'a', 0, 20 * GB);
    await pool.ensure('mlx', 'b', 0, 20 * GB);

    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(true);
  });

  it('still loads a single model larger than the card with spillover off', async () => {
    const broker = new CapacityBroker({
      systemRamBytes: () => 64 * GB,
      gpuVramBytes: 32 * GB,
      unifiedMemory: false,
      allowRamSpillover: false,
    });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(40 * GB) } });

    await pool.ensure('mlx', 'big-moe', 0, 40 * GB);

    expect(pool.has(makeEngineKey('mlx', 'big-moe', 0))).toBe(true);
  });

  it('demand-weighted eviction keeps a frequently-hit model over a newer idle one', async () => {
    const t = { now: 1000 };
    const broker = new CapacityBroker({ budgetBytes: 25 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(10 * GB) },
      now: () => t.now,
    });

    // 'a' loaded first, then hit repeatedly → high recent demand (3 hits).
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    t.now = 1100;
    pool.touch(makeEngineKey('mlx', 'a', 0));
    t.now = 1200;
    pool.touch(makeEngineKey('mlx', 'a', 0));
    // 'b' loaded LATER (newer lastUsedAt) but hit only once → low demand.
    t.now = 2000;
    await pool.ensure('mlx', 'b', 0, 10 * GB);

    // Spawn 'c' — one of a/b must be evicted. Pure-LRU would drop 'a' (older
    // lastUsedAt); demand-weighting drops the low-demand 'b' and keeps the
    // hot 'a'. This test fails under the old pure-oldest ordering.
    t.now = 2001;
    await pool.ensure('mlx', 'c', 0, 10 * GB);

    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'c', 0))).toBe(true);
  });

  it('release on broker happens after provider.shutdown', async () => {
    const broker = new CapacityBroker({ budgetBytes: 20 * GB });
    let shutdownAtCommitted = -1;
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      const p = new FakeProvider(`${modelId}:${replicaIdx}`);
      const origShutdown = p.shutdown.bind(p);
      p.shutdown = async () => {
        shutdownAtCommitted = broker.committedBytes();
        return origShutdown();
      };
      return { provider: p, residentBytes: 10 * GB };
    };
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });
    await pool.ensure('mlx', 'x', 0, 10 * GB);
    await pool.evict(makeEngineKey('mlx', 'x', 0));
    // shutdown was observed while the broker still showed 10 GB committed.
    expect(shutdownAtCommitted).toBe(10 * GB);
    // After evict, broker is clear.
    expect(broker.committedBytes()).toBe(0);
  });

  it('unloadIdle() immediately releases an idle model', async () => {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 20 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
    });
    const key = makeEngineKey('mlx', 'idle-model', 0);
    await pool.ensure('mlx', 'idle-model', 0, 10 * GB);

    await expect(pool.unloadIdle(key)).resolves.toBe(true);
    expect(pool.has(key)).toBe(false);
    expect(made[0]?.shutdownCalls).toBe(1);
    expect(broker.committedBytes()).toBe(0);
  });

  it('unloadIdle() refuses a model that became busy', async () => {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 20 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
    });
    const key = makeEngineKey('mlx', 'busy-model', 0);
    await pool.ensure('mlx', 'busy-model', 0, 10 * GB);
    made[0]!.busy = true;

    await expect(pool.unloadIdle(key)).rejects.toThrow(/currently serving requests/);
    expect(pool.has(key)).toBe(true);
    expect(made[0]?.shutdownCalls).toBe(0);
    expect(broker.committedBytes()).toBe(10 * GB);
  });

  it('releaseIdle() frees idle models and leaves a busy one streaming', async () => {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 60 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
    });
    await pool.ensure('mlx', 'idle-a', 0, 10 * GB);
    await pool.ensure('mlx', 'mid-turn', 0, 10 * GB);
    await pool.ensure('mlx', 'idle-b', 0, 10 * GB);
    const busyKey = makeEngineKey('mlx', 'mid-turn', 0);
    made[1]!.busy = true;

    const stillResident = await pool.releaseIdle();

    expect(stillResident).toEqual([busyKey]);
    expect(pool.has(makeEngineKey('mlx', 'idle-a', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'idle-b', 0))).toBe(false);
    expect(pool.has(busyKey)).toBe(true);
    // The turn on the busy engine is untouched — that is the whole point.
    expect(made[1]?.shutdownCalls).toBe(0);
    expect(broker.committedBytes()).toBe(10 * GB);
  });

  it('parallel ensure() on the same key collapses to a single build', async () => {
    let buildCount = 0;
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      buildCount += 1;
      // Force a real microtask gap so two awaits actually overlap.
      await new Promise((r) => setTimeout(r, 5));
      return { provider: new FakeProvider(`${modelId}:${replicaIdx}`), residentBytes: 4 * GB };
    };
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });
    const [a, b, c] = await Promise.all([
      pool.ensure('mlx', 'q', 0, 4 * GB),
      pool.ensure('mlx', 'q', 0, 4 * GB),
      pool.ensure('mlx', 'q', 0, 4 * GB),
    ]);
    expect(buildCount).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('denies (without building) a model larger than the whole budget, with a friendly message', async () => {
    const broker = new CapacityBroker({ budgetBytes: 10 * GB });
    const builder = vi.fn(mkBuilder(14 * GB));
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });

    const err = await pool.ensure('mlx', 'gemma4-12b-q4', 0, 14 * GB).then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    // Human-readable: names the model, uses GB, and points at a fix.
    expect(err?.message).toContain('gemma4-12b-q4');
    expect(err?.message).toMatch(/14\.0 GB/);
    expect(err?.message).toMatch(/raise the memory budget in Settings/);
    // No raw byte dump.
    expect(err?.message).not.toMatch(/\d{10}/);
    // Pre-flight denial: the model was never built/spawned.
    expect(builder).not.toHaveBeenCalled();
    expect(pool.has(makeEngineKey('mlx', 'gemma4-12b-q4', 0))).toBe(false);
  });

  it('capacityDenialLogLine matches the eval-harness regexes as-written', () => {
    const broker = new CapacityBroker({ budgetBytes: 10 * GB });
    const line = capacityDenialLogLine('llama-cpp:big-model:0', broker.denialReason(14 * GB));
    // Copied verbatim from evals/src/runner.ts readCapacityDenialFromLog —
    // the strictest of the three eval-side regexes.
    expect(line).toMatch(
      /capacity broker denied [^\n]+: budget exhausted: would commit \d+ against \d+/,
    );
    // The looser classifier/preflight shape (evals/src/failure-class.ts,
    // evals/src/preflight.ts).
    expect(line).toMatch(/capacity broker denied [^\n]*budget exhausted/);
  });

  it('logs the denial line at the pre-check deny site while still throwing user prose', async () => {
    const broker = new CapacityBroker({ budgetBytes: 10 * GB });
    const builder = vi.fn(mkBuilder(14 * GB));
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(pool.ensure('mlx', 'big-model', 0, 14 * GB)).rejects.toThrow(
        /raise the memory budget in Settings/,
      );
      const logged = write.mock.calls.map((c) => String(c[0])).join('');
      expect(logged).toMatch(
        /capacity broker denied mlx:big-model:0: budget exhausted: would commit \d+ against \d+/,
      );
    } finally {
      write.mockRestore();
    }
  });

  it('logs the denial line at the reserve-race deny site (builder outgrows the estimate)', async () => {
    // Pre-flight estimate fits (5 GB < 10 GB budget) but the builder's
    // actual working set (14 GB) can never be reserved — the second
    // reserve after makeRoom fails and must log before throwing.
    const broker = new CapacityBroker({ budgetBytes: 10 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(14 * GB) } });
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(pool.ensure('mlx', 'grower', 0, 5 * GB)).rejects.toThrow(
        /raise the memory budget in Settings/,
      );
      const logged = write.mock.calls.map((c) => String(c[0])).join('');
      expect(logged).toMatch(
        /capacity broker denied mlx:grower:0: budget exhausted: would commit \d+ against \d+/,
      );
    } finally {
      write.mockRestore();
    }
  });

  it('evicts multiple idle victims concurrently to make room for a big model', async () => {
    // Instrument shutdown to record peak concurrency. If makeRoom evicts
    // serially, peak stays at 1; the parallel idle-batch path drives it
    // above 1.
    let active = 0;
    let peak = 0;
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      const p = new FakeProvider(`${modelId}:${replicaIdx}`);
      p.shutdown = async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
      };
      return { provider: p, residentBytes: modelId === 'big' ? 30 * GB : 10 * GB };
    };
    const t = { now: 1000 };
    const broker = new CapacityBroker({ budgetBytes: 35 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: builder }, now: () => t.now });

    // Three idle 10 GB models = 30 GB committed (fits under 35).
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    t.now += 1;
    await pool.ensure('mlx', 'b', 0, 10 * GB);
    t.now += 1;
    await pool.ensure('mlx', 'c', 0, 10 * GB);

    // A 30 GB model needs 25 GB freed (30 + 30 - 35) → evict all three
    // idle victims. They should tear down in parallel, not serially.
    t.now += 1;
    await pool.ensure('mlx', 'big', 0, 30 * GB);

    expect(peak).toBeGreaterThan(1);
    expect(pool.has(makeEngineKey('mlx', 'big', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'c', 0))).toBe(false);
    expect(broker.committedBytes()).toBe(30 * GB);
  });

  it('evicts only as many idle victims as needed to fit', async () => {
    const t = { now: 1000 };
    const broker = new CapacityBroker({ budgetBytes: 35 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(10 * GB) },
      now: () => t.now,
    });
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    t.now += 1;
    await pool.ensure('mlx', 'b', 0, 10 * GB);
    t.now += 1;
    await pool.ensure('mlx', 'c', 0, 10 * GB);
    // A 10 GB model needs just 5 GB freed (30 + 10 - 35) → evict only
    // the single oldest idle victim ('a'), leaving 'b' and 'c' resident.
    t.now += 1;
    await pool.ensure('mlx', 'd', 0, 10 * GB);
    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'c', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'd', 0))).toBe(true);
  });

  it('throws when no builder is registered for a provider', async () => {
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({ broker, builders: {} });
    await expect(pool.ensure('mlx', 'a', 0, 1 * GB)).rejects.toThrow(/no ProviderBuilder/);
  });

  it('shutdown evicts every entry', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(5 * GB) } });
    await pool.ensure('mlx', 'a', 0, 5 * GB);
    await pool.ensure('mlx', 'b', 0, 5 * GB);
    await pool.ensure('mlx', 'c', 0, 5 * GB);
    expect(pool.snapshot().entries).toHaveLength(3);
    await pool.shutdown();
    expect(pool.snapshot().entries).toHaveLength(0);
    expect(broker.committedBytes()).toBe(0);
  });

  it('reconcile spawns missing replicas up to clone count', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(10 * GB) } });
    await pool.reconcile([{ provider: 'mlx', modelId: 'gemma4-26b', clones: 2 }], () => 10 * GB);
    expect(pool.has(makeEngineKey('mlx', 'gemma4-26b', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'gemma4-26b', 1))).toBe(true);
    expect(pool.existingReplicas('mlx', 'gemma4-26b')).toEqual([0, 1]);
  });

  it('reconcile evicts replicas above the new clone count', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(10 * GB) } });
    await pool.ensure('mlx', 'gemma4-26b', 0, 10 * GB);
    await pool.ensure('mlx', 'gemma4-26b', 1, 10 * GB);
    await pool.ensure('mlx', 'gemma4-26b', 2, 10 * GB);
    await pool.reconcile([{ provider: 'mlx', modelId: 'gemma4-26b', clones: 1 }], () => 10 * GB);
    expect(pool.existingReplicas('mlx', 'gemma4-26b')).toEqual([0]);
    expect(broker.committedBytes()).toBe(10 * GB);
  });

  it('reconcile leaves models not enumerated in target alone', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(5 * GB) } });
    await pool.ensure('mlx', 'qwen3.6', 0, 5 * GB);
    await pool.reconcile([{ provider: 'mlx', modelId: 'gemma4-26b', clones: 1 }], () => 5 * GB);
    expect(pool.has(makeEngineKey('mlx', 'qwen3.6', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'gemma4-26b', 0))).toBe(true);
  });

  it('reconcile is best-effort under capacity pressure', async () => {
    // Budget allows only 1 clone of 30 GB.
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(30 * GB) } });
    await pool.reconcile([{ provider: 'mlx', modelId: 'gemma4-26b', clones: 2 }], () => 30 * GB);
    // One spawns; the second triggers LRU eviction of the first
    // (only candidate), then spawns. Net result: 1 resident, idx 1
    // (the latest spawn won). The pool is best-effort about
    // pre-spawning when capacity is tight.
    expect(pool.existingReplicas('mlx', 'gemma4-26b').length).toBe(1);
    expect(broker.committedBytes()).toBe(30 * GB);
  });

  it('pickReplicaForBind returns least-loaded existing replica', async () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(10 * GB) } });
    await pool.ensure('mlx', 'g', 0, 10 * GB);
    await pool.ensure('mlx', 'g', 1, 10 * GB);

    const loads = new Map<string, number>([
      [makeEngineKey('mlx', 'g', 0), 3],
      [makeEngineKey('mlx', 'g', 1), 1],
    ]);
    expect(pool.pickReplicaForBind('mlx', 'g', loads)).toBe(1);
  });

  it('pickReplicaForBind returns 0 when no replicas exist', () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: { mlx: mkBuilder(10 * GB) } });
    expect(pool.pickReplicaForBind('mlx', 'g', new Map())).toBe(0);
  });

  it('makeRoom prefers an idle victim over an older busy one', async () => {
    const t = { now: 1000 };
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 25 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
    });

    await pool.ensure('mlx', 'a', 0, 10 * GB); // oldest…
    made[0]!.busy = true; // …but mid-turn
    t.now += 1000;
    await pool.ensure('mlx', 'b', 0, 10 * GB); // newer and idle
    t.now += 1000;
    await pool.ensure('mlx', 'c', 0, 10 * GB); // needs room

    // Strict LRU would kill busy 'a'; busy-aware selection kills idle 'b'.
    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'b', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'c', 0))).toBe(true);
  });

  it('evict on a busy entry drains, then completes once the queue empties', async () => {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      // Each drain poll "finishes" the in-flight turn.
      sleep: async () => {
        made[0]!.busy = false;
      },
    });
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    made[0]!.busy = true;

    await pool.evict(makeEngineKey('mlx', 'a', 0));
    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(false);
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(broker.committedBytes()).toBe(0);
  });

  it('evict on a busy entry throws after the drain cap, leaving the engine resident', async () => {
    const t = { now: 1000 };
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
      drainWaitMs: 30_000,
      sleep: async () => {
        t.now += 31_000; // blow past the cap; turn never finishes
      },
    });
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    made[0]!.busy = true;

    await expect(pool.evict(makeEngineKey('mlx', 'a', 0))).rejects.toMatchObject({
      code: 'engine-busy',
      message: expect.stringMatching(/busy/),
    });
    // Engine untouched: still resident, never shut down, capacity kept.
    expect(pool.has(makeEngineKey('mlx', 'a', 0))).toBe(true);
    expect(made[0]!.shutdownCalls).toBe(0);
    expect(broker.committedBytes()).toBe(10 * GB);
    // Draining flag cleared so the entry serves hits again.
    expect(pool.snapshot().entries[0]!.draining).toBe(false);
  });

  it('can defer a busy model swap immediately for an upstream queue', async () => {
    const made: BusyFakeProvider[] = [];
    const sleep = vi.fn(async () => {});
    const broker = new CapacityBroker({ budgetBytes: 10 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep,
    });
    await pool.ensure('mlx', 'resident', 0, 10 * GB);
    made[0]!.busy = true;

    await expect(
      pool.ensure('mlx', 'waiting', 0, 10 * GB, { drainWaitMs: 0 }),
    ).rejects.toMatchObject({ code: 'engine-busy' });
    expect(sleep).not.toHaveBeenCalled();
    expect(pool.has(makeEngineKey('mlx', 'resident', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'waiting', 0))).toBe(false);
  });

  it('ensure on a draining key waits for the eviction, then rebuilds fresh', async () => {
    const made: BusyFakeProvider[] = [];
    let releaseDrain!: () => void;
    const gate = new Promise<void>((r) => {
      releaseDrain = r;
    });
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: () => gate,
    });
    const key = makeEngineKey('mlx', 'a', 0);
    const original = await pool.ensure('mlx', 'a', 0, 10 * GB);
    made[0]!.busy = true;

    const evicting = pool.evict(key); // parks in the drain loop
    await new Promise((r) => setTimeout(r, 5));
    const reEnsure = pool.ensure('mlx', 'a', 0, 10 * GB); // must NOT hand out the draining entry

    made[0]!.busy = false;
    releaseDrain();
    await evicting;
    const rebuilt = await reEnsure;

    expect(rebuilt).not.toBe(original);
    expect(made).toHaveLength(2);
    expect(pool.has(key)).toBe(true);
  });

  it('a caller with no deadline waits out a long turn, then swaps at its end', async () => {
    const t = { now: 1000 };
    const made: QueueFakeProvider[] = [];
    const residentKey = makeEngineKey('mlx', 'busy-model', 0);
    let polls = 0;
    let drainingWhileWaiting = false;
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkQueueBuilder(10 * GB, made) },
      now: () => t.now,
      drainWaitMs: 30_000,
      sleep: async () => {
        // Each poll is a minute of the other model's tool loop; it ends after ten.
        t.now += 60_000;
        polls += 1;
        drainingWhileWaiting ||= pool.isDraining(residentKey);
        if (polls === 10) made[0]!.desc = mkDesc({});
      },
    });
    await pool.ensure('mlx', 'busy-model', 0, 10 * GB);
    made[0]!.desc = mkDesc({
      running: 1,
      active: [{ gezelId: 'vendula', sessionId: 's-task', job: 'atari/3 · plan', runningForMs: 0 }],
    });

    const waits: EngineDrainWait[] = [];
    const swapped = await pool.ensure('mlx', 'wanted-model', 0, 10 * GB, {
      drainWaitMs: Number.POSITIVE_INFINITY,
      onDrainWait: (wait) => waits.push(wait),
    });

    expect(swapped).toBe(made[1]);
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(pool.has(residentKey)).toBe(false);
    expect(drainingWhileWaiting).toBe(true);
    expect(waits.length).toBeGreaterThan(1);
    expect(waits[0]).toEqual({
      engineKey: residentKey,
      modelId: 'busy-model',
      holders: [{ gezelId: 'vendula', sessionId: 's-task', job: 'atari/3 · plan' }],
    });
  });

  it('a stopped swap wait leaves the busy engine resident and serving', async () => {
    const made: BusyFakeProvider[] = [];
    const stop = new AbortController();
    const residentKey = makeEngineKey('mlx', 'busy-model', 0);
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: async () => {
        stop.abort();
      },
    });
    await pool.ensure('mlx', 'busy-model', 0, 10 * GB);
    made[0]!.busy = true;

    await expect(
      pool.ensure('mlx', 'wanted-model', 0, 10 * GB, {
        drainWaitMs: Number.POSITIVE_INFINITY,
        signal: stop.signal,
      }),
    ).rejects.toBeInstanceOf(AbortedWhileQueuedError);
    expect(pool.isDraining(residentKey)).toBe(false);
    expect(made[0]!.shutdownCalls).toBe(0);
    expect(await pool.ensure('mlx', 'busy-model', 0, 10 * GB)).toBe(made[0]);
  });

  it('keeps draining for a waiting caller after a less patient one gives up', async () => {
    const t = { now: 0 };
    const made: BusyFakeProvider[] = [];
    const residentKey = makeEngineKey('mlx', 'resident', 0);
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
      sleep: async () => {
        t.now += 1_000;
        if (t.now >= 120_000) made[0]!.busy = false;
      },
    });
    await pool.ensure('mlx', 'resident', 0, 10 * GB);
    made[0]!.busy = true;

    const patient = pool.ensure('mlx', 'patient', 0, 10 * GB, {
      drainWaitMs: Number.POSITIVE_INFINITY,
    });
    const hasty = pool.ensure('mlx', 'hasty', 0, 10 * GB, { drainWaitMs: 30_000 });

    await expect(hasty).rejects.toMatchObject({ code: 'engine-busy' });
    expect(pool.isDraining(residentKey)).toBe(true);
    await patient;
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(pool.has(makeEngineKey('mlx', 'patient', 0))).toBe(true);
  });

  it('a caller still waiting for room when the pool shuts down never loads its model', async () => {
    const made: BusyFakeProvider[] = [];
    let wake!: () => void;
    const gate = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: () => gate,
    });
    await pool.ensure('mlx', 'resident', 0, 10 * GB);
    made[0]!.busy = true;

    const waiting = pool.ensure('mlx', 'wanted', 0, 10 * GB, {
      drainWaitMs: Number.POSITIVE_INFINITY,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await pool.shutdown();
    wake();

    await expect(waiting).rejects.toThrow(/retired/);
    expect(made).toHaveLength(1);
  });

  it('shutdown force-evicts busy entries without draining', async () => {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: async () => {
        throw new Error('shutdown must not enter the drain loop');
      },
    });
    await pool.ensure('mlx', 'a', 0, 10 * GB);
    made[0]!.busy = true;

    await pool.shutdown();
    expect(pool.snapshot().entries).toHaveLength(0);
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(broker.committedBytes()).toBe(0);
  });

  it('broker retirement drains background work without a deadline and blocks new ensures', async () => {
    const made: BusyFakeProvider[] = [];
    let releaseDrain!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseDrain = resolve;
    });
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: () => gate,
    });
    await pool.ensure('mlx', 'background-model', 0, 10 * GB);
    made[0]!.busy = true;

    const retirement = pool.retire();
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(made[0]!.shutdownCalls).toBe(0);
    await expect(pool.ensure('mlx', 'other-model', 0, 10 * GB)).rejects.toThrow(/retired/);

    made[0]!.busy = false;
    releaseDrain();
    await retirement;

    expect(made[0]!.shutdownCalls).toBe(1);
    expect(pool.snapshot().entries).toHaveLength(0);
    expect(broker.committedBytes()).toBe(0);
  });

  it('does not rebuild an ensure that was parked on a drain when retirement begins', async () => {
    const made: BusyFakeProvider[] = [];
    let releaseDrain!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseDrain = resolve;
    });
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: () => gate,
    });
    const key = makeEngineKey('mlx', 'adopting-model', 0);
    await pool.ensure('mlx', 'adopting-model', 0, 10 * GB);
    made[0]!.busy = true;

    const evicting = pool.evict(key);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const parkedEnsure = pool.ensure('mlx', 'adopting-model', 0, 10 * GB);
    const retirement = pool.retire();

    made[0]!.busy = false;
    releaseDrain();
    await evicting;
    await expect(parkedEnsure).rejects.toThrow(/retired/);
    await retirement;

    expect(made).toHaveLength(1);
    expect(pool.snapshot().entries).toHaveLength(0);
  });

  it('pickReplicaForBind skips draining replicas', async () => {
    const made: BusyFakeProvider[] = [];
    let releaseDrain!: () => void;
    const gate = new Promise<void>((r) => {
      releaseDrain = r;
    });
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      sleep: () => gate,
    });
    await pool.ensure('mlx', 'g', 0, 10 * GB);
    await pool.ensure('mlx', 'g', 1, 10 * GB);
    made[0]!.busy = true;
    const evicting = pool.evict(makeEngineKey('mlx', 'g', 0)); // replica 0 now draining
    await new Promise((r) => setTimeout(r, 5));

    // Replica 0 is less loaded but draining — bind must pick 1.
    const loads = new Map<string, number>([
      [makeEngineKey('mlx', 'g', 0), 0],
      [makeEngineKey('mlx', 'g', 1), 5],
    ]);
    expect(pool.pickReplicaForBind('mlx', 'g', loads)).toBe(1);

    made[0]!.busy = false;
    releaseDrain();
    await evicting;
  });

  it('queueSummaries folds running/queued + job labels across a providers replicas', async () => {
    const made: QueueFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { 'llama-cpp': mkQueueBuilder(5 * GB, made) },
    });
    await pool.ensure('llama-cpp', 'qwen', 0, 5 * GB);
    await pool.ensure('llama-cpp', 'qwen', 1, 5 * GB);

    // Replica 0 is decoding a background one-shot (the digest case that
    // read "Idle"); replica 1 has two more background jobs queued behind it.
    made[0]!.desc = mkDesc({
      running: 1,
      active: [{ job: 'digest · client-project', runningForMs: 1200 }],
    });
    made[0]!.batchWidth = 3;
    made[1]!.desc = mkDesc({
      queuedBackground: 2,
      pending: [{ id: 7, lane: 'background', job: 'memory', waitedMs: 300 }],
    });
    made[1]!.batchWidth = 3;

    const s = pool.queueSummaries().get('llama-cpp')!;
    expect(s.running).toBe(1);
    expect(s.queuedBackground).toBe(2);
    // Summed across the two resident replicas (3 + 3).
    expect(s.maxConcurrency).toBe(6);
    expect(s.active.map((a) => a.job)).toEqual(['digest · client-project']);
    expect(s.pending.map((p) => p.job)).toEqual(['memory']);
  });

  it('queueSummaries reports the live launch width instead of a stale serial batch fallback', async () => {
    const made: QueueFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { 'llama-cpp': mkQueueBuilder(5 * GB, made) },
    });
    await pool.ensure('llama-cpp', 'qwen', 0, 5 * GB);

    made[0]!.batchWidth = 1;
    made[0]!.desc = mkDesc({
      concurrency: 5,
      interactiveConcurrency: 4,
      backgroundConcurrency: 3,
    });
    made[0]!.launchedSlots = 4;

    expect(pool.queueSummaries().get('llama-cpp')!.maxConcurrency).toBe(4);
  });

  it('queueSummaries reports a task width only when a replica asks for a narrower one', async () => {
    const made: QueueFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkQueueBuilder(5 * GB, made) },
    });
    await pool.ensure('mlx', 'qwen', 0, 5 * GB);
    made[0]!.batchWidth = 3;
    made[0]!.desc = mkDesc({ concurrency: 4, interactiveConcurrency: 3, backgroundConcurrency: 2 });

    expect(pool.queueSummaries().get('mlx')!.taskConcurrency).toBeUndefined();

    made[0]!.taskWidth = 1;
    const narrowed = pool.queueSummaries().get('mlx')!;
    expect(narrowed.taskConcurrency).toBe(1);
    // The lanes themselves are untouched: a chat still has its slot, and a
    // turn's own one-shot still has the second background lease.
    expect(narrowed.backgroundConcurrency).toBe(2);
    expect(narrowed.maxConcurrency).toBe(3);

    // A second replica without a drafter adds its whole background lane.
    await pool.ensure('mlx', 'qwen', 1, 5 * GB);
    made[1]!.batchWidth = 3;
    made[1]!.desc = mkDesc({ concurrency: 4, interactiveConcurrency: 3, backgroundConcurrency: 2 });
    expect(pool.queueSummaries().get('mlx')!.taskConcurrency).toBe(3);
  });

  it('engineLoads tells loading, working and idle engines apart, and leaves out stopped ones', async () => {
    const made: QueueFakeProvider[] = [];
    let finishBuild = () => {};
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 200 * GB }),
      builders: {
        'llama-cpp': async ({ modelId }) => {
          if (modelId === 'slow') {
            await new Promise<void>((resolve) => {
              finishBuild = resolve;
            });
          }
          const provider = new QueueFakeProvider(modelId);
          made.push(provider);
          return { provider, residentBytes: 10 * GB };
        },
      },
    });
    await pool.ensure('llama-cpp', 'a', 0, 10 * GB);
    const [provider] = made;
    const setEngine = (engine: object) =>
      Object.assign(provider!, { engineLifecycleSnapshot: () => engine });

    // The process starts with the first request, and cannot answer it yet.
    setEngine({ running: false });
    expect(pool.engineLoads()).toEqual([]);
    provider!.desc = mkDesc({ running: 1, queuedBackground: 2 });
    expect(pool.engineLoads()).toMatchObject([{ isLoading: true, running: 1, waiting: 2 }]);
    setEngine({ running: true, starting: true });
    expect(pool.engineLoads()).toMatchObject([{ isLoading: true }]);

    provider!.launchedSlots = 4;
    setEngine({ running: true, pid: 7 });
    expect(pool.engineLoads()).toEqual([
      {
        provider: 'llama-cpp',
        modelId: 'a',
        residentBytes: 10 * GB,
        lifecycle: { running: true, pid: 7 },
        isLoading: false,
        running: 1,
        waiting: 2,
        slots: 4,
      },
    ]);

    const build = pool.ensure('llama-cpp', 'slow', 0, 10 * GB);
    await vi.waitFor(() => expect(pool.engineLoads()).toHaveLength(2));
    expect(pool.engineLoads()[1]).toMatchObject({
      modelId: 'slow',
      isLoading: true,
      residentBytes: 0,
      slots: 0,
    });
    finishBuild();
    await build;
    expect(pool.engineLoads()).toHaveLength(2);
  });

  it('queueSummaries returns an empty map for an empty pool', () => {
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({ broker, builders: {} });
    expect(pool.queueSummaries().size).toBe(0);
  });

  it('cancelPendingQueueItem cancels on the replica that holds the id', async () => {
    const made: QueueFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { 'llama-cpp': mkQueueBuilder(5 * GB, made) },
    });
    await pool.ensure('llama-cpp', 'qwen', 0, 5 * GB);
    await pool.ensure('llama-cpp', 'qwen', 1, 5 * GB);
    made[1]!.desc = mkDesc({
      queuedBackground: 1,
      pending: [{ id: 7, lane: 'background', job: 'memory', waitedMs: 300 }],
    });

    expect(pool.cancelPendingQueueItem('llama-cpp', 7)).toBe(true);
    expect(made[1]!.desc.pending).toHaveLength(0);
    // A second cancel of the same id finds nothing on any replica.
    expect(pool.cancelPendingQueueItem('llama-cpp', 7)).toBe(false);
    // A different provider name never matches these llama-cpp replicas.
    made[1]!.desc = mkDesc({ pending: [{ id: 9, lane: 'background', waitedMs: 10 }] });
    expect(pool.cancelPendingQueueItem('mlx', 9)).toBe(false);
    expect(pool.movePendingQueueItem('llama-cpp', 9, 'up')).toBe(true);
  });

  it('onChange fires on spawn and evict', async () => {
    const events: number[] = [];
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(5 * GB) },
      onChange: (s) => events.push(s.entries.length),
    });
    await pool.ensure('mlx', 'a', 0, 5 * GB);
    await pool.ensure('mlx', 'b', 0, 5 * GB);
    await pool.evict(makeEngineKey('mlx', 'a', 0));
    expect(events).toEqual([1, 2, 1]);
  });

  // A builder that reports how many loads overlap — the observable the GPU
  // load serializer controls. macOS's IOGPUMemory "prepare count underflow"
  // is a refcount race two concurrent GPU maps can trip; serializing keeps
  // maxOverlap at 1.
  function mkOverlapBuilder(
    bytes: number,
    state: { active: number; maxOverlap: number },
  ): ProviderBuilder {
    return async ({ modelId, replicaIdx }) => {
      state.active += 1;
      state.maxOverlap = Math.max(state.maxOverlap, state.active);
      await new Promise((r) => setTimeout(r, 15));
      state.active -= 1;
      return { provider: new FakeProvider(`${modelId}:${replicaIdx}`), residentBytes: bytes };
    };
  }

  it('serializes GPU model loads (never two builders overlap) when enabled', async () => {
    const state = { active: 0, maxOverlap: 0 };
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkOverlapBuilder(5 * GB, state) },
      serializeGpuLoads: true,
    });
    await Promise.all([
      pool.ensure('mlx', 'model-a', 0, 5 * GB),
      pool.ensure('mlx', 'model-b', 0, 5 * GB),
    ]);
    expect(state.maxOverlap).toBe(1);
  });

  it('loads concurrently when serialization is disabled (proves the flag matters)', async () => {
    const state = { active: 0, maxOverlap: 0 };
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkOverlapBuilder(5 * GB, state) },
      serializeGpuLoads: false,
    });
    await Promise.all([
      pool.ensure('mlx', 'model-a', 0, 5 * GB),
      pool.ensure('mlx', 'model-b', 0, 5 * GB),
    ]);
    expect(state.maxOverlap).toBe(2);
  });

  it('a failed serialized load does not wedge the chain', async () => {
    let calls = 0;
    const broker = new CapacityBroker({ budgetBytes: 64 * GB });
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      calls += 1;
      if (calls === 1) throw new Error('first load fails');
      return { provider: new FakeProvider(`${modelId}:${replicaIdx}`), residentBytes: 5 * GB };
    };
    const pool = new ProviderPool({ broker, builders: { mlx: builder }, serializeGpuLoads: true });
    await expect(pool.ensure('mlx', 'boom', 0, 5 * GB)).rejects.toThrow('first load fails');
    // The next load still proceeds — the chain wasn't left rejected.
    const p = await pool.ensure('mlx', 'ok', 0, 5 * GB);
    expect(p).toBeDefined();
  });
});

describe('measured accelerator headroom', () => {
  const discreteBroker = () =>
    new CapacityBroker({
      systemRamBytes: () => 64 * GB,
      gpuVramBytes: 12 * GB,
      unifiedMemory: false,
    });

  it('refuses a spawn onto a card another process has filled', async () => {
    // The ledger is empty and the budget is tens of GB, so every in-process
    // check says yes. Only the device reading knows the card is full — this is
    // the second-daemon case, where a per-process broker is structurally blind.
    const broker = discreteBroker();
    const sleep = vi.fn(async () => {});
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkBuilder(7 * GB) },
      vramHeadroom: async () => ({ freeBytes: 0.3 * GB, totalBytes: 12 * GB }),
      sleep,
    });
    expect(broker.canReserve(7 * GB)).toBe(true);
    await expect(pool.ensure('mlx', 'big', 0, 7 * GB)).rejects.toThrow(
      /Not enough graphics memory to load big/,
    );
    // Nothing owned by this pool was evicted, so a foreign tenant still
    // produces an immediate denial rather than an unconditional 5s delay.
    expect(sleep).not.toHaveBeenCalled();
  });

  // An engine keeps its graphics memory until its process exits, which is
  // after the pool has dropped its entry. A task's next step asked for the
  // model its last step had just lost, 0.7 s before that shutdown finished,
  // and was refused on a card that was about to be empty.
  function slowShutdownPool() {
    const broker = discreteBroker();
    let alive = 0;
    let finishShutdown!: () => void;
    const shutdownGate = new Promise<void>((resolve) => {
      finishShutdown = resolve;
    });
    class SlowShutdownProvider extends FakeProvider {
      override async shutdown(): Promise<void> {
        await shutdownGate;
        alive -= 1;
        await super.shutdown();
      }
    }
    const made: FakeProvider[] = [];
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      alive += 1;
      const provider = new SlowShutdownProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return { provider, residentBytes: 7 * GB };
    };
    const pool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      vramHeadroom: async () => ({
        freeBytes: alive > 0 ? 1 * GB : 12 * GB,
        totalBytes: 12 * GB,
      }),
      sleep: async () => {},
    });
    return { pool, made, finishShutdown };
  }

  it('waits for a model that is still shutting down before loading it again', async () => {
    const { pool, made, finishShutdown } = slowShutdownPool();
    const key = makeEngineKey('mlx', 'writer', 0);
    const first = await pool.ensure('mlx', 'writer', 0, 7 * GB);

    const evicting = pool.evict(key);
    expect(pool.has(key)).toBe(false);
    const again = pool.ensure('mlx', 'writer', 0, 7 * GB);
    await new Promise((resolve) => setTimeout(resolve, 5));
    finishShutdown();
    await evicting;

    await expect(again).resolves.not.toBe(first);
    expect(made).toHaveLength(2);
    expect(pool.has(key)).toBe(true);
  });

  it('waits for another model that is still shutting down before reading the card', async () => {
    const { pool, made, finishShutdown } = slowShutdownPool();
    await pool.ensure('mlx', 'previous', 0, 7 * GB);

    const evicting = pool.evict(makeEngineKey('mlx', 'previous', 0));
    const next = pool.ensure('mlx', 'next', 0, 7 * GB);
    await new Promise((resolve) => setTimeout(resolve, 5));
    finishShutdown();
    await evicting;

    await expect(next).resolves.toBeDefined();
    expect(made[0]?.shutdownCalls).toBe(1);
    expect(pool.has(makeEngineKey('mlx', 'next', 0))).toBe(true);
  });

  it('waits for the driver to publish VRAM reclaimed from an evicted model', async () => {
    const broker = discreteBroker();
    const made: FakeProvider[] = [];
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      const provider = new FakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return {
        provider,
        residentBytes: modelId === 'previous' ? 6 * GB : 7 * GB,
      };
    };
    // Initial load sees an empty card. The model switch evicts `previous`, but
    // two device samples still report its allocation before the third observes
    // the release — the Windows/WDDM shape from the captured hand-off.
    const readings = [12 * GB, 3 * GB, 3 * GB, 8 * GB];
    const vramHeadroom = vi.fn(async () => ({
      freeBytes: readings.shift() ?? 8 * GB,
      totalBytes: 12 * GB,
    }));
    const sleep = vi.fn(async () => {});
    const pool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      vramHeadroom,
      sleep,
    });

    await pool.ensure('mlx', 'previous', 0, 6 * GB);
    await expect(pool.ensure('mlx', 'next', 0, 7 * GB)).resolves.toBeDefined();

    expect(made[0]?.shutdownCalls).toBe(1);
    expect(pool.has(makeEngineKey('mlx', 'previous', 0))).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'next', 0))).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 1_000);
    expect(vramHeadroom).toHaveBeenCalledTimes(4);
  });

  it('bounds the owned-model reclaim wait and reports the transient accurately', async () => {
    const broker = discreteBroker();
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => ({
      provider: new FakeProvider(`${modelId}:${replicaIdx}`),
      residentBytes: modelId === 'previous' ? 6 * GB : 7 * GB,
    });
    let firstProbe = true;
    const sleep = vi.fn(async () => {});
    const pool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      vramHeadroom: async () => {
        if (firstProbe) {
          firstProbe = false;
          return { freeBytes: 12 * GB, totalBytes: 12 * GB };
        }
        return { freeBytes: 3 * GB, totalBytes: 12 * GB };
      },
      sleep,
    });

    await pool.ensure('mlx', 'previous', 0, 6 * GB);
    await expect(pool.ensure('mlx', 'next', 0, 7 * GB)).rejects.toThrow(
      /unloaded its previous model and waited 5 seconds/,
    );
    expect(sleep).toHaveBeenCalledTimes(5);
  });

  it('keeps the denial in the shape the eval harness classifies as infra', () => {
    // A measured denial is still a capacity denial: the run reports must not
    // read it as the model failing. Same regexes as the ledger-side test above.
    const line = capacityDenialLogLine(
      'llama-cpp:big-model:0',
      measuredVramDenialReason(7 * GB, 0.3 * GB),
    );
    expect(line).toMatch(
      /capacity broker denied [^\n]+: budget exhausted: would commit \d+ against \d+/,
    );
    expect(line).toMatch(/capacity broker denied [^\n]*budget exhausted/);
  });

  it('admits when the card has the room', async () => {
    const pool = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: mkBuilder(7 * GB) },
      vramHeadroom: async () => ({ freeBytes: 11 * GB, totalBytes: 12 * GB }),
    });
    await expect(pool.ensure('mlx', 'fits', 0, 7 * GB)).resolves.toBeDefined();
  });

  // The ledger counts a model larger than the card against a budget that
  // includes system RAM, so a second model clears the ledger while the first
  // one's engine fills the card. Captured: a 4.6 GB task model refused with
  // 3.1 GB free while an idle 31B held the card, blaming "another program".
  const cardFullOfIdleModel = (made: FakeProvider[]) => {
    const broker = discreteBroker();
    broker.setAllowRamSpillover(true);
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      const provider = new FakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return { provider, residentBytes: modelId === 'big' ? 9 * GB : 4 * GB };
    };
    const bigKey = makeEngineKey('mlx', 'big', 0);
    const pool: ProviderPool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      vramHeadroom: async () => ({
        freeBytes: pool.has(bigKey) ? 1 * GB : 11 * GB,
        totalBytes: 12 * GB,
      }),
      sleep: async () => {},
    });
    return { broker, pool, bigKey };
  };

  it('unloads an idle model of its own when the ledger fits but the card is full', async () => {
    const made: FakeProvider[] = [];
    const { broker, pool, bigKey } = cardFullOfIdleModel(made);
    await pool.ensure('mlx', 'big', 0, 9 * GB);
    expect(broker.canReserve(4 * GB)).toBe(true);

    const small = await pool.ensure('mlx', 'small', 0, 4 * GB);
    expect(small).toBe(made[1]);
    expect(made[0]?.shutdownCalls).toBe(1);
    expect(pool.has(bigKey)).toBe(false);
    expect(pool.has(makeEngineKey('mlx', 'small', 0))).toBe(true);
  });

  it('leaves a model foreground work holds on the card for background work', async () => {
    const made: FakeProvider[] = [];
    const { pool, bigKey } = cardFullOfIdleModel(made);
    await pool.ensure('mlx', 'big', 0, 9 * GB);

    await expect(pool.ensure('mlx', 'small', 0, 4 * GB, { background: true })).rejects.toThrow(
      /while Gezel's other models are in use/,
    );
    expect(made[0]?.shutdownCalls).toBe(0);
    expect(pool.has(bigKey)).toBe(true);
  });

  // The 1.26313.105 audit: with the card held by another program, a load
  // unloaded every model this pool had, drained a busy task turn with no
  // limit, and was refused anyway.
  const cardHeldElsewhere = (made: FakeProvider[], lifecycle = false) => {
    const broker = discreteBroker();
    const builder: ProviderBuilder = async ({ modelId, replicaIdx }) => {
      const provider = lifecycle
        ? new LifecycleFakeProvider(`${modelId}:${replicaIdx}`)
        : new FakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return { provider, residentBytes: modelId === 'resident' ? 2 * GB : 7 * GB };
    };
    const sleep = vi.fn(async () => {});
    const pool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      // Another program holds 9 GB of the 12 GB card whatever this pool does.
      vramHeadroom: async () => ({ freeBytes: 3 * GB, totalBytes: 12 * GB }),
      sleep,
    });
    return { pool, sleep };
  };

  it('keeps its warm models when unloading them could not make the room', async () => {
    const made: FakeProvider[] = [];
    const { pool, sleep } = cardHeldElsewhere(made);
    await pool.ensure('mlx', 'resident', 0, 2 * GB);

    await expect(pool.ensure('mlx', 'big', 0, 7 * GB)).rejects.toThrow(
      /Not enough graphics memory to load big/,
    );
    expect(made[0]?.shutdownCalls).toBe(0);
    expect(pool.has(makeEngineKey('mlx', 'resident', 0))).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('does not unload an engine whose process already stopped for card room', async () => {
    const made: FakeProvider[] = [];
    const { pool, sleep } = cardHeldElsewhere(made, true);
    await pool.ensure('mlx', 'resident', 0, 2 * GB);
    // Its idle timer stopped the process: the card holds none of it.
    expect((made[0] as LifecycleFakeProvider).running).toBe(false);

    await expect(pool.ensure('mlx', 'big', 0, 7 * GB)).rejects.toThrow(
      /Not enough graphics memory to load big/,
    );
    expect(made[0]?.shutdownCalls).toBe(0);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('never blocks a spawn on an unusable reading', async () => {
    const noReading = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: mkBuilder(7 * GB) },
      vramHeadroom: async () => ({}),
    });
    await expect(noReading.ensure('mlx', 'a', 0, 7 * GB)).resolves.toBeDefined();

    const throws = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: mkBuilder(7 * GB) },
      vramHeadroom: async () => {
        throw new Error('nvidia-smi missing');
      },
    });
    await expect(throws.ensure('mlx', 'b', 0, 7 * GB)).resolves.toBeDefined();
  });

  it('does not apply on a unified host', async () => {
    // One pool, already governed by the RAM share, and an over-committed
    // unified host degrades through compressed memory rather than falling off
    // a PCIe cliff. A free-memory reading there would deny normal work.
    const pool = new ProviderPool({
      broker: new CapacityBroker({
        systemRamBytes: () => 64 * GB,
        gpuVramBytes: null,
        unifiedMemory: true,
      }),
      builders: { mlx: mkBuilder(7 * GB) },
      vramHeadroom: async () => ({ freeBytes: 0, totalBytes: 64 * GB }),
    });
    await expect(pool.ensure('mlx', 'unified', 0, 7 * GB)).resolves.toBeDefined();
  });

  it('caps the requirement at the fast pool so an offloaded model still loads', async () => {
    // A 40 GB MoE on a 12 GB card is meant to stream its experts from system
    // RAM. Requiring its whole working set on the card would refuse exactly
    // the case the two-pool budget exists to allow.
    const pool = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: mkBuilder(40 * GB) },
      vramHeadroom: async () => ({ freeBytes: 11 * GB, totalBytes: 12 * GB }),
    });
    await expect(pool.ensure('mlx', 'moe', 0, 40 * GB)).resolves.toBeDefined();
  });

  // A desktop and a browser holding 2 GB of a 12 GB card refused every
  // offloaded MoE, though the plan kept only 6 GB on the card (2026-10-11).
  it('checks an offloaded model against the graphics memory its plan uses', async () => {
    const plannedOnCard =
      (gpuBytes: number): ProviderBuilder =>
      async ({ modelId }) => {
        const provider = Object.assign(new FakeProvider(modelId), {
          plannedGpuBytes: () => gpuBytes,
        });
        return { provider, residentBytes: 24 * GB };
      };
    const fits = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: plannedOnCard(6 * GB) },
      vramHeadroom: async () => ({ freeBytes: 9 * GB, totalBytes: 12 * GB }),
    });
    await expect(fits.ensure('mlx', 'qwen-moe', 0, 24 * GB)).resolves.toBeDefined();

    const shutdown = vi.fn(async () => {});
    const tooBig: ProviderBuilder = async ({ modelId }) => {
      const provider = Object.assign(new FakeProvider(modelId), {
        plannedGpuBytes: () => 10 * GB,
        shutdown,
      });
      return { provider, residentBytes: 24 * GB };
    };
    const refused = new ProviderPool({
      broker: discreteBroker(),
      builders: { mlx: tooBig },
      vramHeadroom: async () => ({ freeBytes: 4 * GB, totalBytes: 12 * GB }),
    });
    await expect(refused.ensure('mlx', 'qwen-moe', 0, 24 * GB)).rejects.toThrow(
      /about 10\.0 GB on the card/,
    );
    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});

/** Reports a lifecycle the way every supervised native provider does. */
class LifecycleFakeProvider extends FakeProvider {
  startFailedAt: number | undefined;
  running = false;
  engineLifecycleSnapshot() {
    return {
      running: this.running,
      active: false,
      lastUsedAt: null,
      unloadAt: null,
      idleTimeoutMs: 300_000,
      releaseReason: null,
      ...(this.startFailedAt !== undefined
        ? { startFailedAt: this.startFailedAt, startFailure: 'memory admission refused' }
        : {}),
    };
  }
}

describe('ProviderPool failed-start reclamation', () => {
  const mkLifecycleBuilder = (
    bytesFor: (modelId: string) => number,
    made: LifecycleFakeProvider[],
  ): ProviderBuilder => {
    return async ({ modelId, replicaIdx }) => {
      const p = new LifecycleFakeProvider(`${modelId}:${replicaIdx}`);
      made.push(p);
      return { provider: p, residentBytes: bytesFor(modelId) };
    };
  };

  it('releases the budget an engine that never started is holding', async () => {
    const made: LifecycleFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 11 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkLifecycleBuilder((m) => (m === 'big' ? 9 * GB : 1 * GB), made) },
    });

    await pool.ensure('mlx', 'big', 0, 9 * GB);
    expect(broker.committed().committedBytes).toBe(9 * GB);

    // The engine's lazy start fails at memory admission: the entry survives,
    // the reservation with it, and no idle timer is ever armed for it.
    made[0]!.startFailedAt = Date.now();

    // Any later ensure — for this model or another — reclaims it.
    await pool.ensure('mlx', 'small', 0, 1 * GB);
    expect(pool.has(makeEngineKey('mlx', 'big', 0))).toBe(false);
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(broker.committed().committedBytes).toBe(1 * GB);
  });

  it('rebuilds rather than handing back a provider that failed to start', async () => {
    const made: LifecycleFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 11 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkLifecycleBuilder(() => 9 * GB, made) },
    });

    const first = await pool.ensure('mlx', 'big', 0, 9 * GB);
    made[0]!.startFailedAt = Date.now();
    const second = await pool.ensure('mlx', 'big', 0, 9 * GB);

    expect(second).not.toBe(first);
    expect(made).toHaveLength(2);
    expect(broker.committed().committedBytes).toBe(9 * GB);
  });

  it('keeps a running engine and one that never failed', async () => {
    const made: LifecycleFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 32 * GB });
    const pool = new ProviderPool({
      broker,
      builders: { mlx: mkLifecycleBuilder(() => 4 * GB, made) },
    });

    await pool.ensure('mlx', 'healthy', 0, 4 * GB);
    made[0]!.running = true;
    await pool.ensure('mlx', 'idle-retained', 0, 4 * GB);

    await pool.ensure('mlx', 'third', 0, 4 * GB);
    expect(pool.has(makeEngineKey('mlx', 'healthy', 0))).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'idle-retained', 0))).toBe(true);
    expect(broker.committed().committedBytes).toBe(12 * GB);
  });
});

describe('ProviderPool released-reservation reclamation', () => {
  it('evicts released engines and retries a new model denied by their paper reservations', async () => {
    const made: LifecycleFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 12 * GB });
    const builder = vi.fn<ProviderBuilder>(async ({ modelId, replicaIdx }) => {
      if (modelId === 'new' && broker.committed().committedBytes > 0) {
        throw new CapacityDeniedError('released reservations leave too little context memory');
      }
      const provider = new LifecycleFakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return {
        provider,
        residentBytes: modelId === 'released' ? 10 * GB : 5 * GB,
      };
    });
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });

    await pool.ensure('mlx', 'released', 0, 10 * GB);
    expect(pool.snapshot().entries[0]?.lifecycle?.running).toBe(false);

    // The router's preliminary 1 GB estimate fits, but the builder's exact
    // context plan does not. This is the ordering that stranded Gemma behind
    // four already-released MLX reservations on a 128 GB Mac.
    await expect(pool.ensure('mlx', 'new', 0, 1 * GB)).resolves.toBeDefined();

    expect(pool.has(makeEngineKey('mlx', 'released', 0))).toBe(false);
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(builder).toHaveBeenCalledTimes(3); // released + denied new + retried new
    expect(broker.committed().committedBytes).toBe(5 * GB);
  });

  it('does not reclaim or retry against a running engine', async () => {
    const made: LifecycleFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 12 * GB });
    const builder = vi.fn<ProviderBuilder>(async ({ modelId, replicaIdx }) => {
      if (modelId === 'new') throw new CapacityDeniedError('still genuinely occupied');
      const provider = new LifecycleFakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return { provider, residentBytes: 10 * GB };
    });
    const pool = new ProviderPool({ broker, builders: { mlx: builder } });

    await pool.ensure('mlx', 'running', 0, 10 * GB);
    made[0]!.running = true;

    await expect(pool.ensure('mlx', 'new', 0, 1 * GB)).rejects.toThrow('still genuinely occupied');
    expect(pool.has(makeEngineKey('mlx', 'running', 0))).toBe(true);
    expect(made[0]!.shutdownCalls).toBe(0);
    expect(builder).toHaveBeenCalledTimes(2); // running + one denied new attempt
  });

  // Captured 2026-12-19: a background summary had just started a 26B model
  // (22 GB held) when a 31B model's queued task steps came back for it. The
  // 31B's 20-odd GB estimate fits beside it; with its context window it does not.
  function mkContextRefusal(neededBytes: number) {
    const made: BusyFakeProvider[] = [];
    const broker = new CapacityBroker({ budgetBytes: 48 * GB });
    const builder = vi.fn<ProviderBuilder>(async ({ modelId, replicaIdx }) => {
      const others = broker.committed().committedBytes;
      if (modelId === 'new' && others + neededBytes > 48 * GB) {
        throw new CapacityDeniedError('too little context memory', { neededBytes });
      }
      const provider = new BusyFakeProvider(`${modelId}:${replicaIdx}`);
      made.push(provider);
      return { provider, residentBytes: modelId === 'new' ? 34 * GB : 22 * GB };
    });
    const t = { now: 0, polls: 0 };
    const pool = new ProviderPool({
      broker,
      builders: { mlx: builder },
      now: () => t.now,
      sleep: async () => {
        t.now += 1_000;
        t.polls += 1;
        if (t.polls === 5) made[0]!.busy = false;
      },
    });
    return { made, broker, builder, pool, t };
  }

  it('waits out a busy engine when the refusal says the model fits without it', async () => {
    const { made, broker, builder, pool, t } = mkContextRefusal(35 * GB);
    await pool.ensure('mlx', 'resident', 0, 22 * GB);
    made[0]!.busy = true;

    await expect(pool.ensure('mlx', 'new', 0, 20 * GB)).resolves.toBeDefined();

    expect(t.polls).toBeGreaterThanOrEqual(5); // its turn was never cut short
    expect(made[0]!.shutdownCalls).toBe(1);
    expect(pool.has(makeEngineKey('mlx', 'resident', 0))).toBe(false);
    expect(builder).toHaveBeenCalledTimes(3); // resident + denied new + retried new
    expect(broker.committed().committedBytes).toBe(34 * GB);
  });

  it('unloads an idle warm engine for such a refusal', async () => {
    const { made, pool, t } = mkContextRefusal(35 * GB);
    await pool.ensure('mlx', 'resident', 0, 22 * GB);

    await expect(pool.ensure('mlx', 'new', 0, 20 * GB)).resolves.toBeDefined();

    expect(t.polls).toBe(0);
    expect(made[0]!.shutdownCalls).toBe(1);
  });

  it('keeps every engine when the model could not fit in an empty budget', async () => {
    const { made, builder, pool } = mkContextRefusal(49 * GB);
    await pool.ensure('mlx', 'resident', 0, 22 * GB);

    await expect(pool.ensure('mlx', 'new', 0, 20 * GB)).rejects.toThrow('too little context');

    expect(made[0]!.shutdownCalls).toBe(0);
    expect(pool.has(makeEngineKey('mlx', 'resident', 0))).toBe(true);
    expect(builder).toHaveBeenCalledTimes(2);
  });

  it('keeps every engine when something outside the pool holds the memory', async () => {
    const broker = new CapacityBroker({ budgetBytes: 48 * GB });
    const made: FakeProvider[] = [];
    const pool = new ProviderPool({
      broker,
      builders: {
        mlx: async ({ modelId }) => {
          // The budget has room for this one; the machine's free RAM has not.
          if (modelId === 'new') {
            throw new CapacityDeniedError('too little free RAM', { neededBytes: 10 * GB });
          }
          const provider = new FakeProvider(modelId);
          made.push(provider);
          return { provider, residentBytes: 22 * GB };
        },
      },
    });
    await pool.ensure('mlx', 'resident', 0, 22 * GB);

    await expect(pool.ensure('mlx', 'new', 0, 8 * GB)).rejects.toThrow('too little free RAM');
    expect(made[0]!.shutdownCalls).toBe(0);
  });

  it('does not let background work stop a busy engine for such a refusal', async () => {
    const { made, pool, t } = mkContextRefusal(35 * GB);
    await pool.ensure('mlx', 'resident', 0, 22 * GB);
    made[0]!.busy = true;
    t.polls = 10; // past the poll that frees it: busy throughout

    await expect(
      pool.ensure('mlx', 'new', 0, 20 * GB, { background: true, drainWaitMs: 30_000 }),
    ).rejects.toThrow();

    expect(made[0]!.shutdownCalls).toBe(0);
    expect(pool.has(makeEngineKey('mlx', 'resident', 0))).toBe(true);
  });
});

describe('ProviderPool background work', () => {
  it('never evicts an engine foreground work was just handed', async () => {
    // Captured: the task's model loaded, and before its turn reached the
    // queue a night-shift summary evicted it as idle. The turn failed with
    // "provider disposed (engine was evicted)".
    const t = { now: 0 };
    const made: BusyFakeProvider[] = [];
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
      sleep: async () => {
        t.now += 1_000;
      },
    });
    await pool.ensure('mlx', 'task', 0, 10 * GB);

    await expect(
      pool.ensure('mlx', 'summarizer', 0, 10 * GB, { background: true, drainWaitMs: 10_000 }),
    ).rejects.toMatchObject({ code: 'engine-busy' });
    expect(pool.has(makeEngineKey('mlx', 'task', 0))).toBe(true);
    expect(made[0]!.shutdownCalls).toBe(0);
    expect(made).toHaveLength(1);
    expect(pool.snapshot().entries[0]!.draining).toBe(false);
  });

  it('may unload an engine foreground work has left idle', async () => {
    const t = { now: 0 };
    const made: BusyFakeProvider[] = [];
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
    });
    await pool.ensure('mlx', 'task', 0, 10 * GB);
    t.now += 60_000;

    const summarizer = await pool.ensure('mlx', 'summarizer', 0, 10 * GB, { background: true });
    expect(summarizer).toBe(made[1]);
    expect(made[0]!.shutdownCalls).toBe(1);
  });

  it('neither makes a turn step aside nor keeps foreground work off its engine', async () => {
    const t = { now: 0 };
    const made: BusyFakeProvider[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
      sleep: () => gate,
    });
    const taskKey = makeEngineKey('mlx', 'task', 0);
    await pool.ensure('mlx', 'task', 0, 10 * GB);
    made[0]!.busy = true;

    const summary = pool.ensure('mlx', 'summarizer', 0, 10 * GB, {
      background: true,
      drainWaitMs: 10_000,
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(pool.snapshot().entries[0]!.draining).toBe(true);
    expect(pool.isDraining(taskKey)).toBe(false);
    // The task's next turn binds its engine at once instead of waiting.
    await expect(pool.ensure('mlx', 'task', 0, 10 * GB)).resolves.toBe(made[0]);

    t.now += 11_000;
    release();
    await expect(summary).rejects.toMatchObject({ code: 'engine-busy' });
    expect(made[0]!.shutdownCalls).toBe(0);
    expect(pool.snapshot().entries[0]!.draining).toBe(false);
  });

  it('waits behind a foreground swap instead of reloading the model it drained', async () => {
    // Captured: each time a task drained the summarizer's model, a queued
    // summary reloaded it before the task's model could reserve its room.
    const t = { now: 0 };
    const made: BusyFakeProvider[] = [];
    let steppedAside = false;
    const taskKey = makeEngineKey('mlx', 'task', 0);
    const pool: ProviderPool = new ProviderPool({
      broker: new CapacityBroker({ budgetBytes: 10 * GB }),
      builders: { mlx: mkBusyBuilder(10 * GB, made) },
      now: () => t.now,
      sleep: async () => {
        t.now += 1_000;
        if (t.now >= 5_000) made[0]!.busy = false; // the summary in flight finishes
        steppedAside ||= pool.isDraining(taskKey);
      },
    });
    await pool.ensure('mlx', 'summarizer', 0, 10 * GB, { background: true });
    made[0]!.busy = true;

    const task = pool.ensure('mlx', 'task', 0, 10 * GB, {
      drainWaitMs: Number.POSITIVE_INFINITY,
    });
    const summary = pool.ensure('mlx', 'summarizer', 0, 10 * GB, {
      background: true,
      drainWaitMs: 20_000,
    });

    const [taskResult, summaryResult] = await Promise.allSettled([task, summary]);
    expect(taskResult).toEqual({ status: 'fulfilled', value: made[1] });
    expect(summaryResult).toMatchObject({ status: 'rejected', reason: { code: 'engine-busy' } });
    expect(made).toHaveLength(2);
    expect(made[1]!.shutdownCalls).toBe(0);
    expect(pool.has(taskKey)).toBe(true);
    expect(pool.has(makeEngineKey('mlx', 'summarizer', 0))).toBe(false);
    expect(steppedAside).toBe(false);
  });
});
