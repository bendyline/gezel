import { composeFitnessBadge } from '@bendyline/gezel';
import type { TurnStatsEvent } from '@bendyline/gezel-inference/internal/providers/streaming-session';
import type {
  ExternalToolCall,
  LLMProvider,
  LLMSession,
} from '@bendyline/gezel-inference/internal/providers/types';
import { describe, expect, it } from 'vitest';
import { type FitnessProbeDeps, runFitnessProbe } from './probe.js';

/**
 * One scripted probe turn. `hang` never settles (drives the hard-cap
 * path); `fail` rejects; otherwise resolves `text` after firing the
 * scripted turn stats.
 */
interface ScriptedTurn {
  text?: string;
  tokensPerSec?: number;
  promptTokens?: number;
  completionTokens?: number;
  durationMs?: number;
  ttftMs?: number;
  promptTokensPerSec?: number;
  cachedPromptTokens?: number;
  reasoning?: string;
  calls?: ExternalToolCall[];
  fail?: string;
  hang?: boolean;
  /**
   * Stream these chunks — advancing the shared clock by `gapMs` between each,
   * so the probe sees real elapsed time — then reject the way a native engine
   * reports its own deadline. The healthy-but-slow model the probe used to
   * call broken.
   */
  streamThenTimeout?: { chunks: string[]; gapMs: number };
  /** Stream these chunks, then reject with `error` (a provider-side abort). */
  streamThenFail?: { chunks: string[]; error: string };
}

/** A reply long enough to read as language, for turns whose text is beside the point. */
const STORY =
  'The journeyman planed the last board, fitted the drawer, and stood back to see the masterpiece the guild would judge.';

/** Test clock the probe and the fake session share, so delta spans are real. */
class FakeClock {
  ms = 1_700_000_000_000;
  readonly now = (): number => this.ms;
  advance(by: number): void {
    this.ms += by;
  }
}

class FakeSession {
  disconnected = false;
  prompts: string[] = [];
  /** Per-turn `timeoutMs` the probe asked for — the budget-scaling assertion. */
  timeouts: Array<number | undefined> = [];
  /** Per-turn prompt-cache key — every turn must land on one engine slot. */
  cacheKeys: Array<string | undefined> = [];
  private turnIdx = 0;
  private lastTurn: ScriptedTurn | undefined;
  private statsHandlers: Array<(ev: TurnStatsEvent) => void> = [];
  private deltaHandlers: Array<(chunk: string) => void> = [];

  constructor(
    private readonly turns: ScriptedTurn[],
    private readonly clock?: FakeClock,
  ) {}

  onTurnStats(handler: (ev: TurnStatsEvent) => void): () => void {
    this.statsHandlers.push(handler);
    return () => {};
  }

  onDelta(handler: (chunk: string) => void): () => void {
    this.deltaHandlers.push(handler);
    return () => {
      this.deltaHandlers = this.deltaHandlers.filter((h) => h !== handler);
    };
  }

  async sendAndWait(
    prompt: string,
    opts?: { timeoutMs?: number; cacheKey?: string },
  ): Promise<string> {
    this.prompts.push(prompt);
    this.timeouts.push(opts?.timeoutMs);
    this.cacheKeys.push(opts?.cacheKey);
    const turn = this.turns[this.turnIdx++];
    if (!turn) throw new Error('unscripted turn');
    this.lastTurn = turn;
    if (turn.hang) return new Promise<string>(() => {});
    if (turn.streamThenTimeout) {
      for (const chunk of turn.streamThenTimeout.chunks) {
        for (const h of this.deltaHandlers) h(chunk);
        this.clock?.advance(turn.streamThenTimeout.gapMs);
      }
      throw new Error('[llama-cpp] timed out after 576s');
    }
    if (turn.streamThenFail) {
      for (const chunk of turn.streamThenFail.chunks) {
        for (const h of this.deltaHandlers) h(chunk);
      }
      throw new Error(turn.streamThenFail.error);
    }
    if (turn.fail) throw new Error(turn.fail);
    if (turn.tokensPerSec != null) {
      for (const h of this.statsHandlers) {
        h({
          provider: 'llama-cpp',
          promptTokens: turn.promptTokens ?? 100,
          completionTokens: turn.completionTokens ?? 100,
          durationMs: turn.durationMs ?? 1_000,
          tokensPerSec: turn.tokensPerSec,
          ...(turn.ttftMs !== undefined ? { ttftMs: turn.ttftMs } : {}),
          ...(turn.promptTokensPerSec !== undefined
            ? { promptTokensPerSec: turn.promptTokensPerSec }
            : {}),
          ...(turn.cachedPromptTokens !== undefined
            ? { cachedPromptTokens: turn.cachedPromptTokens }
            : {}),
        });
      }
    }
    return turn.text ?? '';
  }

  capturedToolCalls(): ExternalToolCall[] {
    return this.lastTurn?.calls ?? [];
  }

  getLastTurnReasoning(): string | undefined {
    return this.lastTurn?.reasoning;
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }
}

function fakeProvider(session: FakeSession): LLMProvider {
  return {
    name: 'llama-cpp',
    async initialize() {},
    async shutdown() {},
    async createSession() {
      return session as unknown as LLMSession;
    },
    async listModels() {
      return [];
    },
  } as unknown as LLMProvider;
}

function deps(overrides: Partial<FitnessProbeDeps> = {}): FitnessProbeDeps {
  return {
    getProviderForModel: async () => {
      throw new Error('getProviderForModel not scripted');
    },
    resolveInstalled: async () => ({
      sha256: 'abc123',
      catalogVersion: '1.2.0',
      contextWindow: 32_768,
    }),
    resolveReasoningBudget: async () => 6144,
    detectMemory: async () => ({
      totalRamBytes: 128 * 1024 ** 3,
      gpuVramBytes: null,
      source: 'test',
    }),
    configuredNumCtx: async () => undefined,
    env: { GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '0' },
    ...overrides,
  };
}

const VALID_CALL: ExternalToolCall = {
  id: 'call_1',
  name: 'write_file',
  arguments: '{"path":"proeve.txt","content":"PROEVE OK"}',
};

describe('runFitnessProbe', () => {
  it('happy path: two turns, admitted record with measured t/s and staleness keys', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 25.2 }, { calls: [VALID_CALL] }]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'gemma4-e4b-q4', trigger: 'manual' },
    );
    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(true);
    expect(record.genTokensPerSec).toBeCloseTo(25.2);
    expect(record.sha256).toBe('abc123');
    expect(record.catalogVersion).toBe('1.2.0');
    expect(record.contextWindow).toBe(32_768);
    expect(record.trigger).toBe('manual');
    for (const check of Object.values(record.checks)) expect(check.ok).toBe(true);
    expect(session.disconnected).toBe(true);
  });

  it('keeps every turn on one prompt cache so the tool turn does not reread the context', async () => {
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 25 },
      { text: STORY, tokensPerSec: 20 },
      { calls: [VALID_CALL] },
    ]);
    await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        env: { GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '2000' },
      }),
      { provider: 'llama-cpp', modelId: 'spark-x2.6-4b-q4', trigger: 'manual' },
    );
    expect(session.cacheKeys).toHaveLength(3);
    expect(session.cacheKeys[0]).toMatch(/^fitness:llama-cpp:spark-x2\.6-4b-q4:/);
    expect(new Set(session.cacheKeys).size).toBe(1);
  });

  it('records warm short-prompt speed plus practical 20K-context TTFT, prefill, and decode', async () => {
    const session = new FakeSession([
      {
        text: STORY,
        tokensPerSec: 130,
        promptTokens: 349,
        completionTokens: 180,
        durationMs: 2_000,
        ttftMs: 400,
      },
      {
        text: STORY,
        tokensPerSec: 25,
        promptTokens: 19_804,
        completionTokens: 160,
        durationMs: 37_000,
        ttftMs: 31_000,
        promptTokensPerSec: 635,
        cachedPromptTokens: 420,
      },
      { calls: [VALID_CALL] },
    ]);
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        env: { GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '64' },
      }),
      { provider: 'llama-cpp', modelId: 'qwen3.6-27b-q4', trigger: 'manual' },
    );

    expect(record.genTokensPerSec).toBe(25);
    expect(record.shortPromptGenTokensPerSec).toBe(130);
    expect(record.representativeContext).toEqual({
      targetPromptTokens: 64,
      promptTokens: 19_804,
      cachedPromptTokens: 420,
      completionTokens: 160,
      durationMs: 37_000,
      ttftMs: 31_000,
      promptTokensPerSec: 635,
      genTokensPerSec: 25,
    });
    expect(session.prompts).toHaveLength(3);
    expect(session.prompts[1]).toContain('neutral workshop ledger');
    expect(record.checks.throughput.detail).toContain('25.0 t/s');
  });

  // Regression: native engines start lazily on the FIRST TURN, not in
  // createSession, so a launch failure arrives as a turn rejection. Filed
  // under `throughput` it left `spawn` reading "engine spawned and served
  // the probe session" — which is what the badge shows as the failure
  // reason. Every packaged machine-service install reported an engine that
  // had never started as a healthy spawn.
  it('lazy engine-launch failure lands on spawn, not the turn that surfaced it', async () => {
    const session = new FakeSession([
      {
        fail:
          '[llama-server] could not launch gezel-llama-server.exe (EPERM). ' +
          'Executable: C:\\native-bin\\win32-x64-cuda\\gezel-llama-server.exe. spawn EPERM',
      },
    ]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'gemma4-e4b-q4', trigger: 'install' },
    );
    expect(record.status).toBe('failed');
    expect(record.checks.spawn.ok).toBe(false);
    expect(record.checks.spawn.detail).toContain('could not launch');
    expect(record.checks.throughput.detail).toBe('not reached — an earlier probe stage failed');
  });

  it('spawn throw (capacity denial) → status failed with the denial in spawn.detail', async () => {
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => {
          throw new Error('Not enough memory to run gemma4-31b: it needs about 25 GB');
        },
      }),
      { provider: 'llama-cpp', modelId: 'gemma4-31b-q4', trigger: 'install' },
    );
    expect(record.status).toBe('failed');
    expect(record.admitted).toBe(false);
    expect(record.checks.spawn.ok).toBe(false);
    expect(record.checks.spawn.detail).toContain('Not enough memory');
  });

  it('engine-busy contention (typed code) → status blocked, not failed', async () => {
    const busy = Object.assign(
      new Error('engine llama-cpp:gemma4-12b-q4:0 is busy serving requests — not evicting'),
      { code: 'engine-busy' },
    );
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => {
          throw busy;
        },
      }),
      { provider: 'llama-cpp', modelId: 'gemma4-12b-q4', trigger: 'manual' },
    );
    expect(record.status).toBe('blocked');
    expect(record.admitted).toBe(false);
    expect(record.checks.spawn.ok).toBe(false);
  });

  it('engine-busy contention (message fallback) → status blocked', async () => {
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => {
          throw new Error('engine is busy serving requests and did not drain within 30s');
        },
      }),
      { provider: 'llama-cpp', modelId: 'gemma4-12b-q4', trigger: 'manual' },
    );
    expect(record.status).toBe('blocked');
  });

  it('invalid tool args → probed but not admitted (toolRoundTrip fails)', async () => {
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 20 },
      { calls: [{ id: 'c', name: 'write_file', arguments: '{broken proeve' }] },
    ]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'm', trigger: 'manual' },
    );
    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(false);
    expect(record.checks.toolRoundTrip.ok).toBe(false);
    expect(record.checks.throughput.ok).toBe(true);
    expect(session.disconnected).toBe(true);
  });

  it('prose instead of a call → probed, toolRoundTrip fail quoting the prose', async () => {
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 20 },
      { text: 'I am unable to create files.' },
    ]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'm', trigger: 'manual' },
    );
    expect(record.status).toBe('probed');
    expect(record.checks.toolRoundTrip.ok).toBe(false);
    expect(record.checks.toolRoundTrip.detail).toContain('unable to create files');
  });

  it('a ramble abort on the tool turn is a verdict about the model, not a failed probe', async () => {
    // Wild-caught on an imported Qwen2.5-0.5B (2026-11-11): every other axis
    // passed, the model wrote its call as text, and the ramble guard ended
    // the turn. Filed as machinery, the badge read "fitness check failed /
    // Could not complete basic tasks" over a model that just cannot call.
    const rambleAbort =
      '[llama-cpp] aborting — the gezel emitted 2400 characters of prose this turn without calling any action tool. Stop planning. Your next message must START with a single tool call.';
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 236.8 },
      {
        streamThenFail: {
          chunks: ['write_file(proeve.txt, "PROEVE OK")', ' The turn is complete.'.repeat(80)],
          error: rambleAbort,
        },
      },
    ]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'hf-qwen2.5-0.5b', trigger: 'install' },
    );

    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(false);
    expect(record.checks.spawn.ok).toBe(true);
    expect(record.checks.toolRoundTrip.ok).toBe(false);
    expect(record.checks.toolRoundTrip.detail).toContain('instead of calling write_file');
    expect(record.checks.toolRoundTrip.detail).toContain('write_file(proeve.txt, "PROEVE OK")');
    expect(record.checks.toolRoundTrip.detail).not.toContain('Stop planning');
    expect(session.disconnected).toBe(true);

    const badge = composeFitnessBadge({
      fitness: { record, stale: false, hardwareChanged: false },
    });
    expect(badge.label).toBe('tool calls failed');
    expect(badge.reason).toContain('instead of calling write_file');
  });

  it('no call through every corrective nudge is the same verdict', async () => {
    // What the same model does once forced tool choice no longer traps it:
    // it writes the call as text, stops, and repeats that past both nudges.
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 236.8 },
      {
        streamThenFail: {
          chunks: ["write_file(proeve.txt, 'PROEVE OK')", 'write_file(proeve.txt)'],
          error:
            'File turn ended without a successful workspace mutation after 2 corrective nudge(s).',
        },
      },
    ]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'hf-qwen2.5-0.5b', trigger: 'install' },
    );

    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(false);
    expect(record.checks.toolRoundTrip.detail).toContain("write_file(proeve.txt, 'PROEVE OK')");
    expect(record.checks.toolRoundTrip.detail).not.toContain('corrective nudge');
  });

  it('generation-turn failure → status failed, disconnect still runs', async () => {
    const session = new FakeSession([{ fail: 'timeout waiting for completion' }]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'm', trigger: 'manual' },
    );
    expect(record.status).toBe('failed');
    expect(record.checks.throughput.detail).toMatch(/generation turn failed: timeout/);
    expect(session.disconnected).toBe(true);
  });

  it('hard cap fires on a hung turn → status failed with the cap in the detail', async () => {
    const session = new FakeSession([{ hang: true }]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      {
        provider: 'llama-cpp',
        modelId: 'm',
        trigger: 'manual',
        timeouts: { hardCapMs: 40 },
      },
    );
    expect(record.status).toBe('failed');
    expect(record.admitted).toBe(false);
    expect(record.checks.throughput.detail).toMatch(/hard cap/);
  });

  it('observed thinking with no manifest budget fails the reasoningBudget check', async () => {
    const session = new FakeSession([
      { text: STORY, tokensPerSec: 20, reasoning: 'let me think…' },
      { calls: [VALID_CALL] },
    ]);
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveReasoningBudget: async () => undefined,
      }),
      { provider: 'llama-cpp', modelId: 'm', trigger: 'manual' },
    );
    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(false);
    expect(record.checks.reasoningBudget.ok).toBe(false);
  });

  it('mlx probes ask for the mlx launch ctx and ignore GEZEL_LLAMA_NUM_CTX', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 42 }, { calls: [VALID_CALL] }]);
    const asked: string[] = [];
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveInstalled: async () =>
          ({ catalogVersion: '2.0.0', contextWindow: 256_000 }) as never,
        configuredNumCtx: async (engine) => {
          asked.push(engine);
          return 40_960;
        },
        // Only the llama.cpp supervisor reads this; MLX never does.
        env: {
          GEZEL_LLAMA_NUM_CTX: '8192',
          GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '0',
        },
      }),
      { provider: 'mlx', modelId: 'gemma4-12b-q4', trigger: 'manual' },
    );
    expect(asked).toEqual(['mlx']);
    expect(record.provider).toBe('mlx');
    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(true);
    expect(record.genTokensPerSec).toBeCloseTo(42);
    expect(record.checks.contextFit.detail).toContain('40,960');
  });

  it('ds4 probes use the ds4 launch ctx and ignore GEZEL_LLAMA_NUM_CTX', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 42 }, { calls: [VALID_CALL] }]);
    const asked: string[] = [];
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveInstalled: async () => ({ catalogVersion: '1.0.0', contextWindow: 65_536 }) as never,
        configuredNumCtx: async (engine) => {
          asked.push(engine);
          return 32_768;
        },
        env: {
          GEZEL_LLAMA_NUM_CTX: '8192',
          GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '0',
        },
      }),
      { provider: 'ds4', modelId: 'glm-5.2-754b-q2', trigger: 'manual' },
    );
    expect(asked).toEqual(['ds4']);
    expect(record.provider).toBe('ds4');
    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(true);
    expect(record.checks.contextFit.detail).toContain('32,768');
  });

  it('context fit uses min(GGUF ctx, launch ctx): small GGUF window fails the floor', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 20 }, { calls: [VALID_CALL] }]);
    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveInstalled: async () => ({ contextWindow: 8192, approxSizeBytes: 1 }) as never,
      }),
      { provider: 'llama-cpp', modelId: 'm', trigger: 'manual' },
    );
    expect(record.checks.contextFit.ok).toBe(false);
    expect(record.admitted).toBe(false);
  });
});

describe('runFitnessProbe — a slow model that never finishes', () => {
  it('reports a verdict, not a probe failure, when a turn runs out of budget mid-stream', async () => {
    // Wild-caught on qwen3.8-27b-q2: a 4096-token thinking budget at ~8 t/s
    // needs ~512s to finish THINKING, against a flat 360s turn. The engine
    // decoded happily the whole time and the log proved it, but the probe
    // filed the timeout as machinery breakage — so a working model reached
    // its owner as "fitness check failed" with no reason and no numbers.
    const clock = new FakeClock();
    const session = new FakeSession(
      [
        {
          streamThenTimeout: {
            chunks: Array.from({ length: 40 }, () => 'x'.repeat(320)),
            gapMs: 1_000,
          },
        },
      ],
      clock,
    );

    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session), now: clock.now }),
      { provider: 'llama-cpp', modelId: 'qwen3.8-27b-q2', trigger: 'manual' },
    );

    expect(record.status).toBe('probed');
    expect(record.admitted).toBe(false);
    // 40 × 320 chars ≈ 3,200 tokens over the 39s the deltas spanned.
    expect(record.genTokensPerSec).toBeGreaterThan(50);
    expect(record.genTokensPerSecSource).toBe('stream-estimate');
    expect(record.checks.throughput.ok).toBe(false);
    expect(record.checks.throughput.detail).toContain('still writing');
    expect(record.checks.throughput.detail).toContain('~');
    // The tool turn never ran, so it must not be mistaken for the reason.
    expect(record.checks.toolRoundTrip.reached).toBe(false);
  });

  it('scales turn budgets by the reasoning allowance the model was licensed', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 8 }, { calls: [VALID_CALL] }]);
    await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveReasoningBudget: async () => 4096,
      }),
      { provider: 'llama-cpp', modelId: 'qwen3.8-27b-q2', trigger: 'manual' },
    );

    // (4096 think + 512 answer) / 8 t/s = 576s — comfortably past the 360s
    // floor that made this model's first turn unwinnable.
    expect(session.timeouts[0]).toBe(576_000);
  });

  it('leaves the floor alone for a model with no reasoning budget', async () => {
    const session = new FakeSession([{ text: STORY, tokensPerSec: 40 }, { calls: [VALID_CALL] }]);
    await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        resolveReasoningBudget: async () => undefined,
      }),
      { provider: 'llama-cpp', modelId: 'gemma4-e4b-q4', trigger: 'manual' },
    );

    expect(session.timeouts[0]).toBe(360_000);
  });

  it('keeps the engine-reported rate when a later turn is the one that overruns', async () => {
    const clock = new FakeClock();
    const session = new FakeSession(
      [
        { text: STORY, tokensPerSec: 12 },
        {
          streamThenTimeout: {
            chunks: Array.from({ length: 20 }, () => 'y'.repeat(400)),
            gapMs: 1_000,
          },
        },
      ],
      clock,
    );

    const record = await runFitnessProbe(
      deps({
        getProviderForModel: async () => fakeProvider(session),
        now: clock.now,
        env: { GEZEL_FITNESS_REPRESENTATIVE_TOKENS: '64' },
      }),
      { provider: 'llama-cpp', modelId: 'qwen3.8-27b-q2', trigger: 'manual' },
    );

    expect(record.status).toBe('probed');
    // A measured rate outranks an estimate — the estimate is the fallback for
    // when nothing completed, not a replacement for engine truth.
    expect(record.genTokensPerSec).toBe(12);
    expect(record.genTokensPerSecSource).toBe('engine');
    expect(record.checks.throughput.ok).toBe(false);
  });
});

describe('runFitnessProbe — engine contention', () => {
  it('records a busy engine as blocked even when it surfaces on the first turn', async () => {
    // Native engines start lazily, so the pool's busy error arrives as a TURN
    // failure. Only getProviderForModel tested for it, so a transient conflict
    // was persisted as a failure of the MODEL — which is both wrong and
    // sticky, since the routing gate reads a `probed`/`failed` record forever
    // while it ignores `blocked`.
    const session = new FakeSession([
      {
        fail: 'engine llama-cpp:gemma4-12b-q4:0 is busy serving requests and did not drain within 30s',
      },
    ]);

    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'gemma4-12b-q4', trigger: 'manual' },
    );

    expect(record.status).toBe('blocked');
    expect(record.admitted).toBe(false);
  });

  it('still calls a genuine engine fault a failure', async () => {
    const session = new FakeSession([{ fail: 'llama-server exited with code 1' }]);
    const record = await runFitnessProbe(
      deps({ getProviderForModel: async () => fakeProvider(session) }),
      { provider: 'llama-cpp', modelId: 'gemma4-12b-q4', trigger: 'manual' },
    );
    expect(record.status).toBe('failed');
  });
});
