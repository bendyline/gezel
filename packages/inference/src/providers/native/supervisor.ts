/**
 * NativeEngineSupervisor — lifecycle for a native engine child process
 * (e.g. `sd-server`, `llama-server`).
 *
 * Responsibilities:
 *   - **Lazy start** the engine on the first `ensureRunning()` call, not
 *     at service boot. No VRAM is held until something actually asks
 *     for work.
 *   - **Idle timeout**: after `idleTimeoutMs` with no activity the
 *     engine is SIGTERM'd to free GPU/VRAM. Fresh activity lazy-starts
 *     again.
 *   - **Health watch**: every `healthIntervalMs` probe `/health`. After
 *     three consecutive failures the process is killed and a restart
 *     is attempted. Restart budget is 3 attempts in 60s, matching the
 *     gezeld supervisor's policy.
 *
 * Intentionally engine-agnostic — callers (`StableDiffusionCppProvider`,
 * `LlamaCppProvider`, future STT/TTS providers) ask `ensureRunning()`
 * before each request, mark activity via `markUsed()`, and otherwise
 * know nothing about subprocess plumbing. Tests inject a `spawn` hook
 * so we can drive the lifecycle without a real binary.
 */

import type { NativeEngineExitSnapshot, NativeEnginePanicKind } from '@bendyline/gezel/local-loop';

// The exit snapshot is part of the local loop's engine contract.
export type { NativeEngineExitSnapshot, NativeEnginePanicKind } from '@bendyline/gezel/local-loop';
import type { ChildProcess } from 'node:child_process';
import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { awakeNow, createLogger } from '@bendyline/gezel';
import { listProcessSnapshots } from '@bendyline/gezel-client/node';
import {
  diagnoseDllLoadFailure,
  nativeEngineEnv,
  windowsHeadlessSpawnOptions,
} from '@bendyline/gezel/native';
import {
  type NativeCapacityLease,
  type NativeCapacityOptions,
  acquireNativeCapacity,
} from './device-capacity.js';

const log = createLogger('native');

export interface NativeEngineLaunch {
  /** Args passed to the binary. The binary path is opaque to this class. */
  command: string;
  args: string[];
  /** Extra env injected into the child; PATH/HOME/etc. flow through by default. */
  env?: Record<string, string>;
  /**
   * Working directory for the child. Defaults to the parent's cwd. Set when
   * the binary resolves runtime assets relative to cwd — e.g. ds4-server
   * loads its Metal shader sources from `./metal/*.metal`, so its launch
   * points cwd at the bundle dir that holds them.
   */
  cwd?: string;
  /** Base URL the provider will use to talk to the engine. */
  baseUrl: string;
  /**
   * Safe, request-independent launch facts copied into structured lifecycle
   * logs and crash snapshots. Never place prompts, tool arguments, secrets,
   * or other user content here.
   */
  diagnostics?: Record<string, string | number | boolean>;
}

/**
 * Convert Electron's virtual `app.asar` paths to the real files staged by
 * electron-builder under `app.asar.unpacked`. Electron patches `fs`, so an
 * existence check in the main process can succeed through the virtual path,
 * but the OS receives native spawn paths unchanged and rejects them with
 * ENOTDIR. Normalize again at the service's final launch boundary so embedded
 * mode is safe even when a pre-set env var bypassed the Electron resolver.
 */
export function normalizeNativeEngineLaunch(launch: NativeEngineLaunch): NativeEngineLaunch {
  const redirect = (value: string): string =>
    value.replace(/(^|[\\/])app\.asar(?=[\\/]|$)/g, '$1app.asar.unpacked');

  return {
    ...launch,
    command: redirect(launch.command),
    args: launch.args.map(redirect),
    ...(launch.cwd ? { cwd: redirect(launch.cwd) } : {}),
    ...(launch.env
      ? {
          env: Object.fromEntries(
            Object.entries(launch.env).map(([key, value]) => [key, redirect(value)]),
          ),
        }
      : {}),
  };
}

export interface NativeProcessSnapshot {
  pid: number;
  /** Parent pid from ps. Optional only for injected legacy test seams. */
  ppid?: number;
  command: string;
}

export interface NativeEngineLifecycleSnapshot {
  running: boolean;
  /** Set while the process loads its model and cannot answer yet. */
  starting?: true;
  active: boolean;
  pid?: number;
  lastUsedAt: number | null;
  unloadAt: number | null;
  idleTimeoutMs: number;
  releaseReason: 'idle' | 'memory-pressure' | null;
  /**
   * When the last start attempt failed, and why. Cleared by the next start
   * that reaches ready. An engine that never started still holds its pool
   * reservation, and no idle timer is armed for it (the timer is only ever
   * reset by a RUNNING engine), so nothing would ever give that memory back
   * — see `ProviderPool.sweepFailedStarts`.
   */
  startFailedAt?: number;
  startFailure?: string;
}

export interface NativeEngineSupervisorOptions {
  capacity?: NativeCapacityOptions;
  /**
   * Resolves to the launch spec on demand. Called each time the
   * supervisor needs to start the engine, so the caller can observe
   * config changes (active model, GPU backend, etc.) without recreating
   * the supervisor.
   */
  resolveLaunch: () => Promise<NativeEngineLaunch>;
  idleTimeoutMs?: number;
  /**
   * Stage-1 idle timeout in ms. When set and < idleTimeoutMs, the
   * supervisor fires `onFreeze` after this much inactivity but does
   * NOT stop the child — the model stays resident, ready to serve
   * the next request without a cold reload. The `onFreeze` callback
   * is the provider's chance to persist transient state (prompt
   * caches, slot files) to disk so a SIGKILL between Stage 1 and
   * Stage 2 doesn't lose anything. If activity resumes before
   * Stage 2, both timers reset cleanly. Unset = single-stage idle
   * (the legacy behavior).
   */
  freezeTimeoutMs?: number;
  /**
   * Called when the Stage-1 freeze timer fires. Best-effort; errors
   * are caught + logged so a misbehaving callback can't take down
   * the supervisor. Returns a promise the supervisor awaits before
   * resetting state — the freeze is intentionally a one-shot per
   * idle window, so callbacks do their work in one pass and the next
   * `markUsed` re-arms.
   */
  onFreeze?: () => void | Promise<void>;
  /**
   * Called right before a deliberate stop SIGTERMs a child that reached
   * ready, with the engine still serving. The engine's own shutdown hook
   * gets only the SIGTERM-to-SIGKILL grace (three seconds) to persist
   * state — not enough to write a long session's KV cache, which is what
   * made a restart re-prefill 55k tokens. Bounded by
   * `beforeStopTimeoutMs`; a failure or timeout never blocks the stop.
   * Skipped for health restarts: an engine that failed its health probe
   * cannot be trusted to answer.
   */
  beforeStop?: (ctx: { reason: string; baseUrl: string }) => void | Promise<void>;
  /** Bound on {@link beforeStop}. Default 30s. */
  beforeStopTimeoutMs?: number;
  /**
   * Busy predicate consulted at the Stage-2 idle deadline: when it returns
   * true, the supervisor does NOT stop the engine — it reschedules the idle
   * timer for another full window. Prevents idle-unloading an engine that a
   * turn still needs (the "engine idle-stopped mid-turn → next request fails
   * with `unreachable / fetch failed`" bug). The idle timer resets on every
   * request via `markUsed`. This must describe the supervised engine's
   * physical request gate, not a whole logical chat turn: tool calls and
   * questions parked on a person do not touch the GPU and should not pin it.
   */
  isBusy?: () => boolean;
  /**
   * Optional low-free-accelerator signal. A pressured engine that has been
   * physically idle for `pressureIdleTimeoutMs` flushes its cache and stops,
   * even when the ordinary warm-retention window is longer.
   */
  memoryPressure?: () =>
    | Promise<{ pressured: boolean; detail?: string }>
    | { pressured: boolean; detail?: string };
  pressureIdleTimeoutMs?: number;
  healthIntervalMs?: number;
  /** Poll budget for the post-spawn readiness probe. Defaults to 60s. */
  startupTimeoutMs?: number;
  spawn?: typeof nodeSpawn;
  fetchImpl?: typeof fetch;
  onLog?: (line: string) => void;
  /** Called for both expected and unexpected exits after a snapshot is sealed. */
  onExit?: (snapshot: NativeEngineExitSnapshot) => void | Promise<void>;
  /**
   * Called each time a start reaches readiness. Errors are caught and logged;
   * a failing hook never fails the start.
   */
  onReady?: (launch: NativeEngineLaunch) => void;
  /**
   * Consulted after a start attempt fails (child died or never became
   * ready — not spawn errors, and not crashes after readiness). Return
   * true to re-resolve the launch spec and try again in the same
   * `ensureRunning` call; the owner degrades its plan first (e.g. the
   * MoE offload ladder after a GPU OOM). Capped at
   * {@link MAX_STARTUP_RECOVERIES} retries per start, on top of the
   * one-shot singleton-conflict retry.
   */
  recoverStartup?: (info: {
    panicKind?: NativeEnginePanicKind | undefined;
    attempt: number;
  }) => boolean | Promise<boolean>;
  /**
   * Called on every raw stdout/stderr line BEFORE `onLog`. Optional —
   * when set, callers can parse the engine's log output and emit
   * structured signals (e.g. llama-server's startup-phase classifier).
   * Return value is ignored; errors are caught + logged so a bad
   * classifier can't take down the supervisor. Runs synchronously on
   * every line, so keep the work bounded.
   */
  onRawLine?: (line: string) => void;
  /**
   * Prefix prepended to stdout/stderr log lines and lifecycle events
   * (idle-stop, restart, exit). Identifies the engine in shared log
   * streams. Defaults to `[native]`.
   */
  logPrefix?: string;
  /**
   * Path the readiness probe hits, relative to the launch baseUrl.
   * Defaults to `/health` — llama-server convention. Engines without a
   * dedicated health endpoint (sd-server treats the root as either a
   * served HTML file or a 404) override to `/` and pair with
   * {@link readyOnAnyResponse}.
   */
  readinessPath?: string;
  /**
   * When true, ANY successful HTTP response counts as ready — even a
   * 404. Useful for engines that don't implement a health endpoint:
   * the act of returning HTTP status bytes proves the port is open
   * and the request loop is alive. Defaults to `false` (2xx only),
   * preserving the strict semantics for engines like llama-server
   * whose `/health` returns 503 during model load and 200 once ready.
   */
  readyOnAnyResponse?: boolean;
  /**
   * Test seam: produce the `(pid, ppid, command)` snapshot used by the
   * orphan-reaper. Defaults to running `ps -axo pid=,ppid=,command=` and
   * parsing the output. `ppid` is optional only for backwards-compatible
   * test seams; the real runner always supplies it. Tests inject a
   * deterministic list so we can assert reap behavior without spawning
   * real processes.
   */
  psRunner?: () => Promise<NativeProcessSnapshot[]>;
  /** Platform seam for Windows owner-liveness semantics in orphan tests. */
  platform?: NodeJS.Platform;
  /**
   * The kernel's running count of out-of-memory kills, or null when it
   * cannot be read. Compared across a child's life to tell Linux's
   * out-of-memory killer from any other SIGKILL. Defaults to `oom_kill` in
   * `/proc/vmstat` on Linux (any account can read it) and null elsewhere.
   */
  readOomKillCount?: () => number | null;
  /**
   * Test seam paired with `psRunner` — invoked instead of
   * `process.kill(pid, 'SIGKILL')`. Lets unit tests assert which pids
   * were targeted without actually delivering signals. Defaults to
   * `process.kill`.
   */
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
}

type State =
  | { kind: 'stopped' }
  | {
      kind: 'starting';
      launch: NativeEngineLaunch;
      child: ChildProcess;
      readyPromise: Promise<void>;
    }
  | { kind: 'running'; launch: NativeEngineLaunch; child: ChildProcess; healthFails: number }
  | { kind: 'restart-budget-exhausted'; at: number };

const RESTART_BUDGET = 3;
const RESTART_WINDOW_MS = 60_000;
/**
 * Ceiling on `recoverStartup` retries within one start. Two covers the
 * full MoE degradation ladder (partial split → all experts to RAM →
 * engine-owned fit), or one slot and one offload rung; a hook that keeps
 * asking past that is looping. Every failed start also spends the restart
 * budget, which refuses a fourth start inside its window anyway.
 */
const MAX_STARTUP_RECOVERIES = 2;
const HEALTH_FAIL_THRESHOLD = 3;
/**
 * How often to restate that the accelerator is under pressure and this engine
 * cannot do anything about it. Long, because on a card sized to one model the
 * condition is ordinary and steady — the point is a trail, not an alarm.
 */
const PRESSURE_HELD_LOG_INTERVAL_MS = 5 * 60_000;
const RECENT_OUTPUT_MAX_BYTES = 64 * 1024;
const EXIT_ATTRIBUTION_WAIT_MS = 250;
/**
 * After SIGKILLing reaped orphans, how long to wait for them to actually leave
 * the process table before spawning the replacement. SIGKILL is asynchronous
 * and a model-loaded engine holding tens of GB of wired GPU memory (ds4-server
 * especially) takes a beat to die. ds4-server enforces a HARD singleton, so
 * spawning into a still-dying orphan races straight into its "another ds4
 * process is already running; refusing to start".
 */
const ORPHAN_REAP_WAIT_MS = 10_000;

/**
 * Process-wide set of engine child PIDs currently owned by a LIVE
 * supervisor in this daemon. The orphan reaper consults it so a freshly
 * constructed supervisor never reaps a *sibling* engine that another
 * live supervisor is actively driving.
 *
 * This is the fix for a real outage: a model switch (or any second
 * engine) spins up a new supervisor whose once-per-instance orphan
 * sweep matches every process sharing the engine's script path —
 * including the engine still mid-agentic-turn for another session. The
 * old reaper SIGKILL'd it, dropping the in-flight HTTP stream, which
 * surfaced to the user as a bare "terminated". A live, owned engine is
 * never an orphan: its supervisor manages its lifecycle (idle stop,
 * eviction, health restart) and can drain a turn cleanly. The reaper is
 * only for engines whose owner is *gone* (force-quit, OS-reaped
 * Electron), which by definition aren't in this set.
 *
 * Shared module singleton: every supervisor in the process registers
 * its child here on spawn and removes it on exit.
 */
const liveEnginePids = new Set<number>();

/** Test-only: clear the live-engine registry between cases so a pid
 *  registered by one test can't suppress an orphan reap in the next. */
export function __resetLiveEnginePidsForTest(): void {
  liveEnginePids.clear();
}

/**
 * How long an image, speech-to-text or video engine stays loaded after its
 * last request. These models hold gigabytes for work that comes in bursts; a
 * second picture inside the window reuses the engine, one after it waits for
 * a reload. Chat engines follow the person's "keep model loaded" setting.
 */
export const MEDIA_ENGINE_IDLE_TIMEOUT_MS = 10 * 60_000;

export class NativeEngineSupervisor {
  private readonly capacity?: NativeCapacityOptions;
  private capacityLease: NativeCapacityLease | undefined;
  private capacityAbort: AbortController | undefined;
  private startFlight: Promise<void> | undefined;
  private activeRequests = 0;
  private stopFlight: Promise<void> | undefined;
  private yieldFlight: Promise<void> | undefined;

  get coordinatesCapacity(): boolean {
    return this.capacity !== undefined;
  }

  async withRequest<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.yieldForWaitingCapacity(signal);
    signal?.throwIfAborted();
    this.activeRequests++;
    try {
      return await run();
    } finally {
      this.activeRequests--;
      this.markUsed();
    }
  }

  /** Stop accepting fresh GPU work while an older memory claim needs this model to drain. */
  async yieldForWaitingCapacity(signal?: AbortSignal): Promise<void> {
    if (this.yieldFlight) return this.yieldFlight;
    if (!this.capacityLease) return;
    const flight = (async () => {
      if (!(await this.capacityLease?.shouldYield())) return;
      const started = awakeNow();
      while (this.engineBusy() && this.state.kind === 'running') {
        signal?.throwIfAborted();
        if (awakeNow() - started > 5 * 60_000)
          throw new Error('Engine is busy serving requests while another model waits for memory.');
        await sleep(100);
      }
      signal?.throwIfAborted();
      if (this.state.kind !== 'running') return;
      this.onLog(`${this.logPrefix} releasing idle engine for a waiting memory request`);
      await this.runFreeze();
      await this.stop('memory-pressure');
    })().finally(() => {
      if (this.yieldFlight === flight) this.yieldFlight = undefined;
    });
    this.yieldFlight = flight;
    return flight;
  }
  private state: State = { kind: 'stopped' };
  private readonly resolveLaunch: () => Promise<NativeEngineLaunch>;
  private idleTimeoutMs: number;
  private freezeTimeoutMs: number;
  private readonly onFreeze?: () => void | Promise<void>;
  private readonly beforeStop?: (ctx: { reason: string; baseUrl: string }) => void | Promise<void>;
  private readonly beforeStopTimeoutMs: number;
  private readonly isBusy?: () => boolean;
  private readonly memoryPressure?: NativeEngineSupervisorOptions['memoryPressure'];
  private readonly pressureIdleTimeoutMs: number;
  private pressureCheckInFlight = false;
  private pressureDeadlineAt?: number;
  /** Awake ms at which the current unbroken stretch of pressure began. */
  private pressureHeldSince?: number;
  /** Awake ms of the last "still pressured, cannot act" log line. */
  private pressureHeldLoggedAt?: number;
  private freezeTimer?: NodeJS.Timeout;
  /** True once the current idle window has fired its Stage-1 freeze.
   *  Reset on next `markUsed` so subsequent idle windows re-fire. */
  private freezeFired = false;
  private readonly healthIntervalMs: number;
  private readonly startupTimeoutMs: number;
  private readonly spawn: typeof nodeSpawn;
  private readonly fetchImpl: typeof fetch;
  private readonly onLog: (line: string) => void;
  private readonly onExit?: (snapshot: NativeEngineExitSnapshot) => void | Promise<void>;
  private readonly onReady?: (launch: NativeEngineLaunch) => void;
  private readonly recoverStartup?: (info: {
    panicKind?: NativeEnginePanicKind | undefined;
    attempt: number;
  }) => boolean | Promise<boolean>;
  private readonly onRawLine?: (line: string) => void;
  private readonly logPrefix: string;
  private readonly readinessPath: string;
  private readonly readyOnAnyResponse: boolean;
  private readonly psRunner: () => Promise<NativeProcessSnapshot[]>;
  private readonly killProcess: (pid: number, signal: NodeJS.Signals) => void;
  private readonly platform: NodeJS.Platform;
  private readonly readOomKillCount: () => number | null;
  /** `oom_kill` when the current child spawned; null where it cannot be read. */
  private currentOomKills: number | null = null;
  // Ad-hoc log listeners attached at runtime (vs. the construction-time
  // `onLog` / `onRawLine` hooks). Used by the owning provider to
  // subscribe to engine log lines for the duration of a single request
  // — e.g. `StableDiffusionCppProvider.generate` parses sd-server's
  // sampling progress from each line and republishes it as chat
  // events. Listeners receive the SAME prefixed line (`[sd-server] …`)
  // that `onLog` would; supervisor errors thrown from a listener are
  // swallowed so a buggy parser can't take down the supervisor.
  private readonly logListeners = new Set<(line: string) => void>();
  private recentStarts: number[] = [];
  /**
   * The {@link recentStarts} entry for the child running now. A child that
   * became ready and was then stopped on purpose (idle, memory pressure, a
   * model swap) was not a crash, so its start is returned to the budget.
   * Otherwise an engine asked to swap models or yield memory three times in
   * a minute would refuse the fourth start as a crash loop.
   */
  private currentStartAt: number | undefined;
  private lastUsedAt = 0;
  /**
   * The same mark on the awake clock. Every idle/pressure DECISION reads this
   * one; {@link lastUsedAt} stays wall-clock because it is rendered to the
   * user. A host suspension advances wall clock without giving the engine any
   * time, and charging that against idleness unloaded resident models on every
   * dark-wake cycle — the next turn then paid a full cold load.
   */
  private lastUsedAwakeAt = 0;
  /** PID of the engine child this supervisor currently owns, registered
   *  in {@link liveEnginePids} so a sibling supervisor's orphan reaper
   *  leaves it alone. Set on spawn, cleared on exit. */
  private ownedPid?: number;
  // Tracks whether we've already done the once-per-process orphan
  // sweep. Reaping runs ONLY before the first spawn — during restarts
  // we'd risk killing our own freshly-launched child.
  private didOrphanSweep = false;
  // When the owning provider detects a fatal error in the child's
  // stdout (e.g. MLX's `ValueError: Received N parameters not in
  // model`), it calls `abortStartup(err)` to short-circuit the
  // `waitForReady` poll loop — otherwise the supervisor would keep
  // pinging `/health` for the full startup-timeout window even
  // though the worker thread has already died. Cleared on each
  // fresh start.
  private startupAbort: AbortController | null = null;
  private idleTimer?: NodeJS.Timeout;
  private lastStartFailureAt?: number;
  private lastStartFailure?: string;
  private healthTimer?: NodeJS.Timeout;
  private currentStartedAt = 0;
  private currentPid?: number;
  /** Sticky for the current child; remains true while an expected stop moves
   * state to `stopped` before the OS exit event arrives. */
  private currentReachedReady = false;
  private currentDiagnostics?: Record<string, string | number | boolean>;
  private currentOutput = '';
  private currentPanic?: {
    kind: NativeEnginePanicKind;
    line: string;
  };
  private expectedExitReason?: string;
  private lastExit?: NativeEngineExitSnapshot;
  private readonly exitListeners = new Set<(snapshot: NativeEngineExitSnapshot) => void>();

  constructor(opts: NativeEngineSupervisorOptions) {
    this.capacity = opts.capacity;
    this.resolveLaunch = opts.resolveLaunch;
    // 30 min when a caller names nothing. The idle deadline never stops a
    // request in flight (armIdleTimer defers while engineBusy()), so this is
    // how long an UNUSED engine stays resident. Chat engines pass the
    // person's "keep model loaded" setting, media engines
    // MEDIA_ENGINE_IDLE_TIMEOUT_MS. A 10-min default once killed llama-server
    // mid-stream (tankcombat trial, T+10:27) because the busy check did not
    // exist yet; it does now.
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 30 * 60 * 1000;
    // Default freeze = half of idle when both are set. Operators get
    // the staged behavior automatically without further config; legacy
    // callers that pass explicit idleTimeoutMs and don't want a freeze
    // can pass freezeTimeoutMs:0 to disable it explicitly.
    if (opts.freezeTimeoutMs !== undefined) {
      this.freezeTimeoutMs = opts.freezeTimeoutMs;
    } else {
      this.freezeTimeoutMs = 0; // disabled by default
    }
    if (opts.onFreeze) this.onFreeze = opts.onFreeze;
    if (opts.beforeStop) this.beforeStop = opts.beforeStop;
    this.beforeStopTimeoutMs = opts.beforeStopTimeoutMs ?? 30_000;
    if (opts.isBusy) this.isBusy = opts.isBusy;
    if (opts.memoryPressure) this.memoryPressure = opts.memoryPressure;
    this.pressureIdleTimeoutMs = opts.pressureIdleTimeoutMs ?? 60_000;
    this.healthIntervalMs = opts.healthIntervalMs ?? 15_000;
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 60_000;
    this.spawn = opts.spawn ?? nodeSpawn;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.onLog = opts.onLog ?? ((line) => log.info(line));
    if (opts.onExit) this.onExit = opts.onExit;
    if (opts.onReady) this.onReady = opts.onReady;
    if (opts.recoverStartup) this.recoverStartup = opts.recoverStartup;
    if (opts.onRawLine) this.onRawLine = opts.onRawLine;
    this.logPrefix = opts.logPrefix ?? '[native]';
    this.readinessPath = opts.readinessPath ?? '/health';
    this.readyOnAnyResponse = opts.readyOnAnyResponse ?? false;
    this.platform = opts.platform ?? process.platform;
    this.readOomKillCount =
      opts.readOomKillCount ?? (this.platform === 'linux' ? readLinuxOomKillCount : () => null);
    this.psRunner = opts.psRunner ?? (() => defaultPsRunner(this.platform));
    this.killProcess = opts.killProcess ?? ((pid, sig) => process.kill(pid, sig));
  }

  /** URL the provider should hit. Only meaningful while running. */
  currentBaseUrl(): string | undefined {
    if (this.state.kind === 'running' || this.state.kind === 'starting') {
      return this.state.launch.baseUrl;
    }
    return undefined;
  }

  /**
   * PID of the supervised child when running. Used by providers that
   * want to poll the child's resource usage (e.g. resident-set size
   * for an "engine memory" telemetry event) — the supervisor owns
   * the lifetime of the pid, so consumers don't have to track
   * restarts themselves.
   */
  currentChildPid(): number | undefined {
    if (this.state.kind === 'running' || this.state.kind === 'starting') {
      return this.state.child.pid ?? undefined;
    }
    return undefined;
  }

  /** Stable status shape for the engine pool and once-a-second memory UI. */
  lifecycleSnapshot(): NativeEngineLifecycleSnapshot {
    const running = this.state.kind === 'running' || this.state.kind === 'starting';
    const active = running && this.engineBusy();
    const idleDeadline =
      running && !active && this.lastUsedAwakeAt > 0 && this.idleTimeoutMs > 0
        ? this.wallClockFor(this.lastUsedAwakeAt + this.idleTimeoutMs)
        : null;
    const pressureDeadline =
      running && !active && this.pressureDeadlineAt !== undefined
        ? this.wallClockFor(this.pressureDeadlineAt)
        : null;
    const usePressure =
      pressureDeadline !== null && (idleDeadline === null || pressureDeadline < idleDeadline);
    const pid = this.currentChildPid();
    return {
      running,
      ...(this.state.kind === 'starting' ? { starting: true as const } : {}),
      active,
      ...(pid !== undefined ? { pid } : {}),
      lastUsedAt: this.lastUsedAt > 0 ? this.lastUsedAt : null,
      unloadAt: usePressure ? pressureDeadline : idleDeadline,
      idleTimeoutMs: this.idleTimeoutMs,
      releaseReason: usePressure ? 'memory-pressure' : idleDeadline !== null ? 'idle' : null,
      ...(this.lastStartFailureAt !== undefined
        ? {
            startFailedAt: this.lastStartFailureAt,
            ...(this.lastStartFailure ? { startFailure: this.lastStartFailure } : {}),
          }
        : {}),
    };
  }

  /** Most recently sealed child exit, including expected idle/shutdown exits. */
  lastExitSnapshot(): NativeEngineExitSnapshot | undefined {
    return this.lastExit
      ? {
          ...this.lastExit,
          ...(this.lastExit.diagnostics ? { diagnostics: { ...this.lastExit.diagnostics } } : {}),
        }
      : undefined;
  }

  /**
   * Launch provenance of the LIVE child: pid, start time, and the
   * request-independent launch facts the spawner attached (granted context
   * window, slots, KV dtype, backend — the payload behind the
   * `launch {...}` log line). Undefined when no child is up, so callers
   * (Settings → About, `/api/system/diagnostics`) never show a stale grant
   * for an engine that already exited.
   */
  launchSnapshot():
    | { pid?: number; startedAt: number; diagnostics?: Record<string, string | number | boolean> }
    | undefined {
    if (this.state.kind !== 'running' && this.state.kind !== 'starting') return undefined;
    const pid = this.currentChildPid();
    return {
      ...(pid !== undefined ? { pid } : {}),
      startedAt: this.currentStartedAt,
      ...(this.currentDiagnostics ? { diagnostics: { ...this.currentDiagnostics } } : {}),
    };
  }

  /**
   * Wait briefly for an unexpected exit attributable to a request that began
   * at `sinceMs`. Fetch/stream teardown can race Node's child `exit` event by
   * a few milliseconds; this bounded wait prevents CUDA SIGABRTs from being
   * flattened into a generic undici "terminated" error.
   */
  async waitForUnexpectedExitSince(
    sinceMs: number,
    timeoutMs = EXIT_ATTRIBUTION_WAIT_MS,
  ): Promise<NativeEngineExitSnapshot | undefined> {
    const matches = (snapshot: NativeEngineExitSnapshot): boolean =>
      !snapshot.expected && snapshot.exitedAt >= sinceMs;
    if (this.lastExit && matches(this.lastExit)) return { ...this.lastExit };
    if (timeoutMs <= 0) return undefined;

    return await new Promise((resolve) => {
      const listener = (snapshot: NativeEngineExitSnapshot) => {
        if (!matches(snapshot)) return;
        clearTimeout(timer);
        this.exitListeners.delete(listener);
        resolve({ ...snapshot });
      };
      this.exitListeners.add(listener);
      const timer = setTimeout(() => {
        this.exitListeners.delete(listener);
        resolve(undefined);
      }, timeoutMs);
      timer.unref?.();
    });
  }

  /**
   * Ensure the engine is running and reachable. If it's stopped, spawn
   * it; if it's starting, await the in-flight readiness probe; if it's
   * already running, no-op. Rejects if the restart budget is exhausted.
   */
  async ensureRunning(): Promise<NativeEngineLaunch> {
    if (this.stopFlight) await this.stopFlight;
    this.lastUsedAt = Date.now();
    this.lastUsedAwakeAt = awakeNow();
    this.pressureDeadlineAt = undefined;
    if (this.startFlight) await this.startFlight;
    if (this.state.kind === 'running') {
      this.resetIdleTimer();
      return this.state.launch;
    }
    if (this.state.kind === 'starting') {
      await this.state.readyPromise;
      const current = this.state as State;
      if (current.kind === 'running') return current.launch;
      throw new Error(`${this.logPrefix} failed to start`);
    }
    if (this.state.kind === 'restart-budget-exhausted') {
      if (Date.now() - this.state.at < RESTART_WINDOW_MS) {
        throw new Error(
          `${this.logPrefix} failed repeatedly. Wait a minute and try again, or check logs in Settings.`,
        );
      }
      this.recentStarts = [];
      this.state = { kind: 'stopped' };
    }
    await this.startFresh();
    const current = this.state as State;
    if (current.kind === 'running') return current.launch;
    throw new Error(`${this.logPrefix} did not reach running state`);
  }

  /**
   * Attach a transient log listener that receives every prefixed
   * stdout/stderr line (`[sd-server] …`) for the duration of the
   * returned unsubscribe call. Used by the owning provider to parse
   * engine progress for a single in-flight request — e.g. sd-server's
   * `|==> | 3/20 - 18.20s/it` sampling lines — and translate them
   * into structured progress events for the UI.
   *
   * Listeners are independent of `onLog` / `onRawLine` (which are
   * construction-time hooks for log routing + classification). Adding
   * one does not suppress either.
   */
  subscribeLogLines(listener: (line: string) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }

  /** Update the last-used clock without triggering a start. */
  markUsed(): void {
    this.lastUsedAt = Date.now();
    this.lastUsedAwakeAt = awakeNow();
    this.pressureDeadlineAt = undefined;
    this.resetIdleTimer();
    if (this.capacityLease) void this.pressureProbe();
  }

  /**
   * Apply a new idle window without restarting the engine: the person changed
   * "keep model loaded". A pending deadline moves at once, so a shorter window
   * can release an idle engine on the next check. A freeze stage keeps its
   * half-of-idle shape only where one was configured.
   */
  setIdleTimeouts(next: { idleMs: number; freezeMs?: number }): void {
    if (!Number.isFinite(next.idleMs) || next.idleMs < 0) return;
    this.idleTimeoutMs = next.idleMs;
    if (
      next.freezeMs !== undefined &&
      Number.isFinite(next.freezeMs) &&
      next.freezeMs >= 0 &&
      this.freezeTimeoutMs > 0
    ) {
      this.freezeTimeoutMs = next.freezeMs;
    }
    if (this.state.kind === 'running' && this.idleTimer) {
      const since = awakeNow() - this.lastUsedAwakeAt;
      this.armIdleTimer(Math.max(0, this.idleTimeoutMs - since));
    }
  }

  async stop(
    reason: 'stop' | 'idle' | 'memory-pressure' | 'health-restart' = 'stop',
  ): Promise<void> {
    if (this.stopFlight) return this.stopFlight;
    const flight = this.stopChild(reason).finally(() => {
      if (this.stopFlight === flight) this.stopFlight = undefined;
    });
    this.stopFlight = flight;
    return flight;
  }

  private async stopChild(reason: string): Promise<void> {
    this.capacityAbort?.abort(new Error(`${this.logPrefix} engine start cancelled`));
    this.startupAbort?.abort(new Error(`${this.logPrefix} engine start cancelled`));
    await this.startFlight?.catch(() => {});
    this.clearIdleTimer();
    this.clearFreezeTimer();
    this.clearHealthTimer();
    if (this.state.kind === 'stopped' || this.state.kind === 'restart-budget-exhausted') return;
    const { child } = this.state;
    if (this.state.kind === 'running' && reason !== 'health-restart') {
      await this.runBeforeStop(reason, this.state.launch.baseUrl);
      const index =
        this.currentStartAt === undefined ? -1 : this.recentStarts.indexOf(this.currentStartAt);
      if (index >= 0) this.recentStarts.splice(index, 1);
    }
    this.currentStartAt = undefined;
    this.pressureDeadlineAt = undefined;
    this.expectedExitReason = reason;
    this.state = { kind: 'stopped' };
    await killGracefully(child);
  }

  private async runBeforeStop(reason: string, baseUrl: string): Promise<void> {
    if (!this.beforeStop) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve(this.beforeStop({ reason, baseUrl })),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.onLog(
              `${this.logPrefix} pre-stop hook still running after ${this.beforeStopTimeoutMs}ms — stopping anyway`,
            );
            resolve();
          }, this.beforeStopTimeoutMs);
          timer.unref?.();
        }),
      ]);
      this.onLog(`${this.logPrefix} pre-stop hook done in ${Date.now() - started}ms (${reason})`);
    } catch (err) {
      this.onLog(
        `${this.logPrefix} pre-stop hook failed (${reason}): ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async startFresh(): Promise<void> {
    if (this.startFlight) return this.startFlight;
    this.capacityAbort = new AbortController();
    const flight = this.startFreshAttempt()
      .then((result) => {
        this.lastStartFailureAt = undefined;
        this.lastStartFailure = undefined;
        return result;
      })
      .catch((err: unknown) => {
        this.lastStartFailureAt = Date.now();
        this.lastStartFailure = err instanceof Error ? err.message : String(err);
        throw err;
      })
      .finally(() => {
        if (this.startFlight === flight) this.startFlight = undefined;
        this.capacityAbort = undefined;
      });
    this.startFlight = flight;
    return flight;
  }

  private async startFreshAttempt(isRetry = false, recoveryAttempt = 0): Promise<void> {
    const now = Date.now();
    this.recentStarts = this.recentStarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.recentStarts.length >= RESTART_BUDGET) {
      this.state = { kind: 'restart-budget-exhausted', at: now };
      throw new Error(
        `${this.logPrefix} crashed too many times; stopping restart attempts for a minute`,
      );
    }
    const launch = normalizeNativeEngineLaunch(await this.resolveLaunch());
    // First spawn of this process? Sweep up any matching orphans from
    // previous app launches that didn't get a chance to clean up
    // (force-quit, OS reaped Electron, before-quit handler crashed,
    // etc.). Match is anchored on the binary path so we don't touch
    // unrelated processes; restarts skip the sweep so we don't shoot
    // our own foot.
    if (!this.didOrphanSweep) {
      this.didOrphanSweep = true;
      await this.reapOrphansMatching(launch).catch((err) => {
        this.onLog(
          `${this.logPrefix} orphan sweep failed (continuing): ${err instanceof Error ? err.message : err}`,
        );
      });
    }
    this.capacityAbort?.signal.throwIfAborted();
    if (this.capacity) {
      this.capacityLease = await acquireNativeCapacity(
        this.capacity,
        launch,
        this.capacityAbort!.signal,
        (message) => {
          const line = `${this.logPrefix} memory-admission: ${message}`;
          this.onLog(line);
          try {
            this.onRawLine?.(line);
          } catch {
            /* progress cannot abort admission */
          }
          for (const listener of this.logListeners) {
            try {
              listener(line);
            } catch {
              /* progress cannot abort admission */
            }
          }
        },
      );
    }
    const startedAt = Date.now();
    this.recentStarts.push(startedAt);
    this.currentStartAt = startedAt;
    let child: ChildProcess;
    try {
      child = this.spawn(launch.command, launch.args, {
        env: nativeEngineEnv(launch.env),
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        // The supervisor owns this engine for its entire lifetime. Keep the
        // Windows console hidden without detaching the process from its
        // owner; detachment is what surfaces a new terminal window.
        ...windowsHeadlessSpawnOptions(),
      });
    } catch (err) {
      await this.releaseCapacity();
      throw nativeSpawnError(this.logPrefix, launch, err);
    }
    // Register the child as a live, owned engine so no sibling
    // supervisor's orphan reaper can SIGKILL it mid-turn. Cleared in
    // handleExit. `pid` is undefined only if the spawn itself failed —
    // handleExit will fire and tear the state down regardless.
    this.ownedPid = typeof child.pid === 'number' ? child.pid : undefined;
    if (this.ownedPid !== undefined) liveEnginePids.add(this.ownedPid);

    this.currentStartedAt = Date.now();
    this.currentPid = typeof child.pid === 'number' ? child.pid : undefined;
    this.currentReachedReady = false;
    this.currentDiagnostics = launch.diagnostics ? { ...launch.diagnostics } : undefined;
    this.currentOutput = '';
    this.currentPanic = undefined;
    this.currentOomKills = this.readOomKillCount();
    this.expectedExitReason = undefined;
    this.onLog(
      `${this.logPrefix} launch ${JSON.stringify({
        pid: this.currentPid ?? null,
        command: basename(launch.command),
        ...(this.currentDiagnostics ?? {}),
      })}`,
    );

    const emitLine = (line: string) => {
      if (!line) return;
      const prefixed = `${this.logPrefix} ${line}`;
      this.appendRecentOutput(prefixed);
      this.onLog(prefixed);
      if (this.onRawLine) {
        try {
          this.onRawLine(prefixed);
        } catch (err) {
          // Never let a bad classifier take down the supervisor.
          log.warn(
            `${this.logPrefix} onRawLine threw: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
      if (this.logListeners.size > 0) {
        for (const listener of this.logListeners) {
          try {
            listener(prefixed);
          } catch (err) {
            log.warn(
              `${this.logPrefix} log listener threw: ${err instanceof Error ? err.message : err}`,
            );
          }
        }
      }
    };
    const chunkReader = () => {
      let pending = '';
      const onChunk = (buf: Buffer) => {
        const text = pending + buf.toString();
        // Split on CR *and* LF so the optional line classifier sees one
        // logical record at a time. Most engines emit line-buffered
        // output (\n), but tqdm-style progress bars — notably mlx's
        // chunked-prefill `Prefill: NN%|…` meter — repaint a single line
        // in place with a bare `\r` and emit no `\n` until the bar hits
        // 100%. Splitting on `\n` alone buffers the entire prefill arc
        // into one unterminated record that only flushes at completion,
        // so the classifier never sees per-step progress and the mlx
        // idle watchdog kills the turn mid-prefill (it never gets the
        // progress events that reset its per-chunk budget). Treating each
        // `\r` repaint as its own line lets progress flow. A partial
        // final line is retained across chunks and flushed on process exit.
        const lines = text.split(/\r\n?|\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) emitLine(line);
      };
      return {
        onChunk,
        flush: () => {
          if (pending) emitLine(pending);
          pending = '';
        },
      };
    };
    const stdout = chunkReader();
    const stderr = chunkReader();
    this.startupAbort = new AbortController();
    let spawnFailed = false;
    child.stdout?.on('data', stdout.onChunk);
    child.stderr?.on('data', stderr.onChunk);
    child.on('exit', (code, signal) => {
      stdout.flush();
      stderr.flush();
      this.handleExit(code, signal);
    });
    // `child_process.spawn` reports missing/non-traversable executables through
    // the child's `error` event on most Node/platform combinations. Without a
    // listener this can escape as an opaque process-level exception; abort the
    // readiness wait with the same actionable detail as a synchronous throw.
    child.once('error', (err) => {
      spawnFailed = true;
      this.startupAbort?.abort(nativeSpawnError(this.logPrefix, launch, err));
    });

    const readyPromise = this.waitForReady(launch, this.startupAbort.signal);
    this.state = { kind: 'starting', launch, child, readyPromise };

    try {
      const lease = this.capacityLease;
      await Promise.all([
        readyPromise,
        child.pid !== undefined ? lease?.bind(child.pid) : Promise.resolve(),
      ]);
      await lease?.ready();
      this.startupAbort?.signal.throwIfAborted();
      this.capacityAbort?.signal.throwIfAborted();
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`${this.logPrefix} child exited before becoming ready`);
      this.currentReachedReady = true;
      this.state = { kind: 'running', launch, child, healthFails: 0 };
      this.resetIdleTimer();
      this.startHealthWatch();
      try {
        this.onReady?.(launch);
      } catch (hookErr) {
        this.onLog(
          `${this.logPrefix} onReady hook threw: ${hookErr instanceof Error ? hookErr.message : hookErr}`,
        );
      }
    } catch (err) {
      // The panic classifier state is cleared by handleExit — read it now,
      // before killGracefully drives the exit, so the recovery hook below
      // sees the fatal line however the failure was surfaced (stdout abort
      // vs. child death vs. readiness timeout). Cast because TS narrows the
      // field to `undefined` from the pre-spawn reset above and cannot see
      // the stdout-callback writes in between.
      const panicAtFailure = this.currentPanic as
        | { kind: NativeEnginePanicKind; line: string }
        | undefined;
      const attemptStartedAt = this.currentStartedAt;
      // A child that failed before the OS assigned a pid cannot be signalled
      // and may never emit `exit`; waiting for killGracefully would wedge the
      // chat turn while reporting the original spawn failure.
      if (!spawnFailed) {
        this.expectedExitReason ??= 'startup-abort';
        await killGracefully(child);
      }
      await this.releaseCapacity();
      this.state = { kind: 'stopped' };
      // Singleton-conflict recovery: a hard-singleton engine (ds4-server)
      // refuses to start while an owner-less orphan from a prior launch still
      // holds the lock, surfaced as "child exited ... before becoming ready".
      // On the first such failure, sweep orphans again — the first-spawn sweep
      // may have raced one, or this is a RESTART (which skips the sweep) and the
      // engine's own prior child lingered. Only retry if the sweep actually
      // cleared a blocking process; a failure with nothing to clear is a real
      // startup error (bad model, OOM), not a lock conflict, so don't burn a
      // retry on it. `isRetry` caps recovery at a single extra attempt.
      if (!isRetry && err instanceof Error && err.message.includes('before becoming ready')) {
        const cleared = await this.reapOrphansMatching(launch).catch(() => 0);
        if (cleared > 0) {
          this.onLog(
            `${this.logPrefix} cleared ${cleared} blocking orphan(s) after a failed start — retrying once`,
          );
          this.startupAbort = null;
          return await this.startFreshAttempt(true, recoveryAttempt);
        }
      }
      // Owner-driven recovery: give the launch resolver a chance to degrade
      // its plan (the MoE offload ladder after a GPU OOM) and try again.
      // Spawn failures are excluded — a missing binary cannot be planned
      // around, and the child never produced a diagnosable panic.
      if (!spawnFailed && this.recoverStartup && recoveryAttempt < MAX_STARTUP_RECOVERIES) {
        const exit = this.lastExit;
        const panicKind =
          panicAtFailure?.kind ??
          (exit && exit.exitedAt >= attemptStartedAt ? exit.panicKind : undefined);
        let retry = false;
        try {
          retry = await this.recoverStartup({ panicKind, attempt: recoveryAttempt });
        } catch (hookErr) {
          this.onLog(
            `${this.logPrefix} recoverStartup hook threw (not retrying): ${hookErr instanceof Error ? hookErr.message : hookErr}`,
          );
        }
        if (retry) {
          this.onLog(
            `${this.logPrefix} start failed (${panicKind ?? 'no panic classified'}) — owner degraded the launch plan, retrying (${recoveryAttempt + 1}/${MAX_STARTUP_RECOVERIES})`,
          );
          this.startupAbort = null;
          return await this.startFreshAttempt(isRetry, recoveryAttempt + 1);
        }
      }
      throw err;
    } finally {
      this.startupAbort = null;
    }
  }

  /**
   * Abort an in-flight `startFresh` with a concrete error. Called by
   * the owning provider when the child's stdout reveals a fatal
   * condition (model-arch mismatch, OOM, missing dependency) that
   * won't resolve by waiting longer — without this, the `waitForReady`
   * poll would keep hitting `/health` for the full startup-timeout
   * window even though the worker thread has already died.
   */
  abortStartup(err: Error): void {
    const ac = this.startupAbort;
    if (!ac) return;
    ac.abort(err);
  }

  /**
   * Find and SIGKILL any owner-less engine process from a prior gezel
   * launch that matches this engine. Best-effort: any error during the
   * sweep is logged and swallowed so the spawn-on-startup path never
   * aborts because of cleanup.
   *
   * Crucially, a process whose parent is still alive is NOT an orphan and
   * is skipped. The process-local {@link liveEnginePids} registry protects
   * sibling supervisors inside this daemon; the PPID check protects engines
   * owned by a different live gezeld process/home. This matters for two
   * concurrent isolated eval daemons: each uses the same engine binary, so a
   * command-path-only sweep would otherwise SIGKILL the other's in-flight
   * child and surface a bare `terminated` fetch error.
   *
   * Match strategy — anchor on every install-specific absolute path we
   * can find in the launch spec, then check whether each `ps` row
   * contains any of them:
   *
   *   1. `launch.command` — works directly when the binary is
   *      install-specific (llama-server, sd-server: a path under
   *      `~/.gezel/native/bin/`).
   *   2. Any absolute-path argument that looks like a script or
   *      executable (`*.py`, `*.js`, etc.). For Python engines this is
   *      the case that *actually* fires: `launch.command` is the venv's
   *      `bin/python`, but that's typically a symlink chain to the
   *      system framework Python (e.g. `/Library/Frameworks/Python.../
   *      MacOS/Python`) — and macOS `ps` reports the resolved path, so
   *      the binary-path match never hits. The script path
   *      (`gezel_mlx_server.py` under the dist folder) appears verbatim
   *      in the ps command line and is unique to this install.
   *
   * `didOrphanSweep` gates this to one execution per supervisor instance
   * (so we don't re-sweep on our own restarts). A real orphan is reparented
   * to launchd/systemd (PPID 1) after its daemon exits. Any matching child
   * with PPID > 1 still has a live owner and is conservatively left alone.
   * Injected legacy `psRunner` rows may omit PPID and retain the historical
   * match behavior; the production runner always includes it.
   *
   * macOS + Linux use `ps -axo pid=,ppid=,command=`. Windows uses the
   * Win32_Process CIM snapshot; because Windows retains a dead creator's pid
   * instead of reparenting to pid 1, absence of that ppid proves orphanhood.
   */
  private async reapOrphansMatching(launch: NativeEngineLaunch): Promise<number> {
    const anchors = this.buildOrphanAnchors(launch);
    if (anchors.command.length === 0 && anchors.args.length === 0) return 0;
    const procs = await this.psRunner();
    const livePids = new Set(procs.map(({ pid }) => pid));
    const normalizedCommandAnchors = anchors.command.map((anchor) =>
      normalizeProcessMatch(anchor, this.platform),
    );
    const normalizedArgAnchors = anchors.args.map((anchor) =>
      normalizeProcessMatch(anchor, this.platform),
    );
    const ourPid = process.pid;
    const targets: number[] = [];
    for (const { pid, ppid, command } of procs) {
      if (pid === ourPid) continue;
      // Never reap an engine a live supervisor in this process owns —
      // it may be mid-turn for another session. Only owner-less orphans
      // (force-quit / OS-reaped prior launches) are ours to clean up.
      if (liveEnginePids.has(pid)) continue;
      // Cross-daemon ownership: command-path matching alone cannot
      // distinguish isolated homes that share a native binary. Unix reparents
      // a true orphan to pid 1. Windows leaves the creator pid on the child,
      // so it is an orphan only when that pid is absent from this same atomic-
      // enough snapshot. PID reuse can cause a conservative false negative,
      // never a live-process kill. Missing PPID preserves legacy test seams.
      if (ppid !== undefined && !isOwnerlessProcess(ppid, livePids, this.platform)) continue;
      const normalizedCommand = normalizeProcessMatch(command, this.platform);
      const matched =
        normalizedCommandAnchors.some(
          (anchor) =>
            normalizedCommand === anchor ||
            normalizedCommand.startsWith(`${anchor} `) ||
            normalizedCommand.startsWith(`"${anchor}"`),
        ) || normalizedArgAnchors.some((anchor) => normalizedCommand.includes(anchor));
      if (!matched) continue;
      targets.push(pid);
    }
    if (targets.length === 0) return 0;
    this.onLog(
      `${this.logPrefix} reaping ${targets.length} orphan(s) from prior app launches: ${targets.join(', ')}`,
    );
    for (const pid of targets) {
      try {
        this.killProcess(pid, 'SIGKILL');
      } catch (err) {
        // Already dead, or not ours to kill — either way, ignore.
        this.onLog(
          `${this.logPrefix} reap pid=${pid} failed (ignored): ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    // SIGKILL only *requests* termination — block until the reaped pids are
    // actually gone, so a hard-singleton engine isn't spawned while a just-
    // killed orphan still holds the lock. Without this wait the new ds4-server
    // saw the dying orphan and refused to start (the trial then stalled).
    await this.waitForPidsGone(targets, ORPHAN_REAP_WAIT_MS);
    return targets.length;
  }

  /**
   * Poll the process table until none of `pids` remain, or `timeoutMs`
   * elapses. Best-effort: a still-present pid after the timeout is logged (the
   * subsequent spawn may then fail a singleton check, surfaced normally) rather
   * than thrown, so cleanup never wedges startup.
   */
  private async waitForPidsGone(pids: number[], timeoutMs: number): Promise<void> {
    if (pids.length === 0) return;
    const deadline = Date.now() + timeoutMs;
    let remaining = pids;
    while (remaining.length > 0 && Date.now() < deadline) {
      await sleep(150);
      const alive = new Set((await this.psRunner()).map((p) => p.pid));
      remaining = remaining.filter((pid) => alive.has(pid));
    }
    if (remaining.length > 0) {
      this.onLog(
        `${this.logPrefix} reaped orphan(s) still present after ${timeoutMs}ms: ${remaining.join(', ')} — spawn may hit the engine's singleton guard`,
      );
    }
  }

  /**
   * Pull every install-specific absolute path out of the launch spec.
   * Used by the orphan reaper to match against `ps` output. The
   * filtering is deliberately conservative: only paths that look like a
   * concrete file (have an extension) qualify, so flag values like
   * `--port 12345` or directory paths passed via `--model` don't get
   * promoted to anchors. Absolute model dirs would still be
   * install-specific in practice, but matching on a directory path
   * could collide with any tool that happens to have it on its command
   * line (e.g. a `du -sh` invocation), so we leave them out.
   */
  private buildOrphanAnchors(launch: NativeEngineLaunch): {
    command: string[];
    args: string[];
  } {
    const command: string[] = [];
    const args: string[] = [];
    const seen = new Set<string>();
    const add = (bucket: string[], p: string): void => {
      if (!p || seen.has(p)) return;
      seen.add(p);
      bucket.push(p);
    };
    if (isAbsoluteProcessPath(launch.command)) add(command, launch.command);
    for (const arg of launch.args) {
      if (!isAbsoluteProcessPath(arg)) continue;
      // File-shaped: ends with a dot-extension whose tail contains at
      // least one letter (`gezel_mlx_server.py`, `model.bin`). Skips
      // bare directory paths (`/Users/me/.gezel/.../models/qwen3.6`),
      // including ones whose final segment looks like a version
      // number — `.6`, `1.0.0`, `3.14` would all sneak through a
      // letter-or-digit regex but none describe a real file extension.
      if (!/\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]{0,7}$/.test(arg)) continue;
      add(args, arg);
    }
    return { command, args };
  }

  private async waitForReady(launch: NativeEngineLaunch, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      if (signal.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new Error(`${this.logPrefix} startup aborted`);
      }
      try {
        const res = await this.fetchImpl(`${launch.baseUrl}${this.readinessPath}`, { signal });
        if (res.ok || this.readyOnAnyResponse) {
          // For engines without a dedicated health endpoint, returning
          // any HTTP status proves the port is open and accepting work
          // — that's the readiness signal we care about. Drain the body
          // so the connection isn't left half-open.
          void res.body?.cancel?.().catch(() => {});
          return;
        }
        lastError = new Error(`${this.readinessPath} returned ${res.status}`);
      } catch (err) {
        if (signal.aborted) {
          throw signal.reason instanceof Error
            ? signal.reason
            : new Error(`${this.logPrefix} startup aborted`);
        }
        lastError = err;
      }
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 500);
        const onAbort = () => {
          clearTimeout(t);
          reject(signal.reason instanceof Error ? signal.reason : new Error('startup aborted'));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new Error(
      `${this.logPrefix} did not become ready within ${this.startupTimeoutMs / 1000}s: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  private appendRecentOutput(line: string): void {
    this.currentOutput += `${line}\n`;
    const bytes = Buffer.byteLength(this.currentOutput, 'utf8');
    if (bytes > RECENT_OUTPUT_MAX_BYTES) {
      const trimmed = Buffer.from(this.currentOutput, 'utf8')
        .subarray(bytes - RECENT_OUTPUT_MAX_BYTES)
        .toString('utf8');
      const firstNewline = trimmed.indexOf('\n');
      this.currentOutput = firstNewline >= 0 ? trimmed.slice(firstNewline + 1) : trimmed;
    }
    const panic = classifyNativeEnginePanic(line);
    if (
      panic &&
      (!this.currentPanic || panicPriority(panic.kind) >= panicPriority(this.currentPanic.kind))
    ) {
      this.currentPanic = panic;
    }
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    void this.releaseCapacity();
    const priorState = this.state;
    const exitedAt = Date.now();
    // A crashing engine drops its requests first and can take seconds to exit,
    // so it looks idle and a stop may be decided in between. It died of what it
    // printed, with a status of its own and not by our signal. Calling that
    // expected left the requests it took down with a bare "terminated"
    // (Liniebench, 2026-12-19: CUDA out of memory, then "releasing idle engine").
    const diedFirst = this.currentPanic !== undefined && signal === null && !!code;
    const expectedReason = diedFirst ? undefined : this.expectedExitReason;
    const expected = !diedFirst && (priorState.kind === 'stopped' || expectedReason !== undefined);
    const pid = this.currentPid;
    // A SIGILL is a classification in its own right. Only claim it when
    // the output didn't already explain the death more precisely: an
    // engine that printed `CUDA error: …` and then took SIGILL on the
    // way down is a CUDA fault, not an unrunnable build.
    // An out-of-memory kill outranks anything the engine printed: a CUDA or
    // Vulkan allocation line on the way there is a symptom of the same
    // shortage, and the GPU-to-RAM ladder those lines trigger cannot help
    // when RAM is what ran out.
    const oomKilled =
      signal === 'SIGKILL' && !expected ? this.oomKillsSince(this.currentOomKills) : null;
    // Windows reports a DLL the engine could not load only as a status, before
    // the engine prints a word. Name the DLL. A missing machine-wide runtime is
    // a panic of its own, so no build is quarantined for it (missing-dll.ts).
    const dllFailure =
      process.platform === 'win32' &&
      priorState.kind === 'starting' &&
      !expected &&
      !this.currentReachedReady &&
      !this.currentPanic
        ? diagnoseDllLoadFailure(
            code,
            priorState.launch.command,
            nativeEngineEnv(priorState.launch.env),
          )
        : null;
    if (dllFailure) this.onLog(`${this.logPrefix} startup DLL check: ${dllFailure.reason}`);
    const panic = oomKilled
      ? {
          kind: 'host-out-of-memory' as const,
          line: `engine killed by the Linux out-of-memory killer (oom_kill ${oomKilled.before} -> ${oomKilled.after})`,
        }
      : (this.currentPanic ??
        (signal === 'SIGILL'
          ? {
              kind: 'illegal-instruction' as const,
              line: 'engine terminated by SIGILL (illegal instruction) with no diagnostic output',
            }
          : dllFailure?.machineWide
            ? { kind: 'missing-runtime' as const, line: dllFailure.summary }
            : undefined));
    const snapshot: NativeEngineExitSnapshot = {
      incidentId: `native-${pid ?? 'unknown'}-${exitedAt}`,
      ...(pid !== undefined ? { pid } : {}),
      startedAt: this.currentStartedAt || exitedAt,
      exitedAt,
      uptimeMs: Math.max(0, exitedAt - (this.currentStartedAt || exitedAt)),
      code,
      signal,
      expected,
      reachedReady: this.currentReachedReady,
      ...(expectedReason ? { expectedReason } : {}),
      ...(panic ? { panicKind: panic.kind, panicLine: panic.line } : {}),
      ...(dllFailure
        ? {
            dllLoadFailure: {
              kind: dllFailure.kind,
              ...(dllFailure.dll ? { dll: dllFailure.dll } : {}),
              summary: dllFailure.summary,
            },
          }
        : {}),
      outputTail: this.currentOutput,
      ...(this.currentDiagnostics ? { diagnostics: { ...this.currentDiagnostics } } : {}),
    };
    this.lastExit = snapshot;
    this.onLog(
      `${this.logPrefix} exit ${JSON.stringify({
        incidentId: snapshot.incidentId,
        pid: snapshot.pid ?? null,
        code,
        signal: signal ?? null,
        expected,
        ...(expectedReason ? { expectedReason } : {}),
        uptimeMs: snapshot.uptimeMs,
        reachedReady: snapshot.reachedReady,
        ...(snapshot.panicKind ? { panicKind: snapshot.panicKind } : {}),
        ...(snapshot.panicLine ? { panicLine: snapshot.panicLine } : {}),
        ...(snapshot.diagnostics ?? {}),
      })}`,
    );
    try {
      const callbackResult = this.onExit?.({ ...snapshot });
      if (callbackResult) {
        void Promise.resolve(callbackResult).catch((err) => {
          log.warn(
            `${this.logPrefix} onExit rejected: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    } catch (err) {
      log.warn(
        `${this.logPrefix} onExit threw: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    for (const listener of this.exitListeners) listener(snapshot);

    // Deregister before any early-return: this owned engine is gone, so
    // it's free for a future reaper to clean up if it somehow outlives us.
    if (this.ownedPid !== undefined) {
      liveEnginePids.delete(this.ownedPid);
      this.ownedPid = undefined;
    }
    this.clearIdleTimer();
    this.clearFreezeTimer();
    this.clearHealthTimer();
    this.currentPid = undefined;
    this.currentStartedAt = 0;
    this.currentReachedReady = false;
    this.currentDiagnostics = undefined;
    this.currentOutput = '';
    this.currentPanic = undefined;
    this.currentOomKills = null;
    this.expectedExitReason = undefined;
    if (priorState.kind === 'stopped') return;
    this.onLog(`${this.logPrefix} exited (code=${code} signal=${signal ?? 'none'})`);
    // If the child died while we were still waiting for /health to come
    // up, abort the startup wait immediately. Otherwise `waitForReady`
    // would keep polling a dead port for the full startup-timeout
    // budget (default 180s) — observed as a 3-minute wedge in chat
    // when an unclassified Python exception kills the engine before
    // ready. The provider's stdout classifier may still produce a
    // better-typed error a moment later via `abortStartup(err)`; that
    // call wins because it lands first (the classifier sees the leaf
    // exception line slightly before the kernel reports the exit).
    if (this.startupAbort && priorState.kind === 'starting') {
      this.startupAbort.abort(
        dllFailure
          ? Object.assign(new Error(`${this.logPrefix} could not start: ${dllFailure.summary}`), {
              // The engine never came up, and the summary says what to do, so
              // callers pass it through unchanged.
              code: ENGINE_LAUNCH_ERROR_CODE,
              isActionable: true,
              ...(panic?.kind === 'missing-runtime' ? { panicKind: panic.kind } : {}),
            })
          : new Error(
              `${this.logPrefix} child exited (code=${code} signal=${signal ?? 'none'}) before becoming ready`,
            ),
      );
    }
    this.state = { kind: 'stopped' };
  }

  private startHealthWatch(): void {
    this.clearHealthTimer();
    this.healthTimer = setInterval(() => {
      void this.healthProbe();
      void this.pressureProbe();
    }, this.healthIntervalMs);
    this.healthTimer.unref?.();
  }

  /**
   * Accelerator pressure this engine is currently sitting inside, or null when
   * there is none. Read by callers that want to explain a symptom the engine
   * itself cannot see — a turn whose throughput collapsed has no way to know
   * the card is oversubscribed, and "the engine is slow" is the wrong story.
   */
  memoryPressureHeld(): { sinceAwakeMs: number; heldMs: number } | null {
    if (this.pressureHeldSince === undefined) return null;
    return {
      sinceAwakeMs: this.pressureHeldSince,
      heldMs: Math.max(0, awakeNow() - this.pressureHeldSince),
    };
  }

  private engineBusy(): boolean {
    try {
      return this.activeRequests > 0 || this.isBusy?.() === true;
    } catch (error) {
      this.onLog(
        `${this.logPrefix} busy predicate failed: ${error instanceof Error ? error.message : error}`,
      );
      return true;
    }
  }

  private async pressureProbe(): Promise<void> {
    if (
      (!this.memoryPressure && !this.capacityLease) ||
      this.pressureCheckInFlight ||
      this.state.kind !== 'running'
    )
      return;
    this.pressureCheckInFlight = true;
    try {
      const requested = (await this.capacityLease?.shouldYield()) ?? false;
      if (requested && this.yieldFlight) return;
      const pressure = requested
        ? { pressured: true, detail: 'another engine is waiting for memory' }
        : ((await this.memoryPressure?.()) ?? { pressured: false });
      if (!pressure.pressured || this.state.kind !== 'running') {
        this.pressureDeadlineAt = undefined;
        this.pressureHeldSince = undefined;
        this.pressureHeldLoggedAt = undefined;
        return;
      }
      const now = awakeNow();
      if (this.pressureHeldSince === undefined) this.pressureHeldSince = now;
      this.pressureDeadlineAt = this.lastUsedAwakeAt + this.pressureIdleTimeoutMs;
      const busy = this.engineBusy();
      if ((!requested && now < this.pressureDeadlineAt) || busy) {
        // The only lever here is "stop MY engine once MY engine is idle", and
        // a busy one is out of reach of it. Saying so beats the silence that
        // preceded it: a four-hour turn on an oversubscribed card ran this
        // probe about 960 times and emitted nothing at all, so the machine
        // state that made every other tenant unusable left no trace in the
        // log. Rate-limited because pressure is normal and steady on a card
        // sized to one model.
        if (
          this.pressureHeldLoggedAt === undefined ||
          now - this.pressureHeldLoggedAt >= PRESSURE_HELD_LOG_INTERVAL_MS
        ) {
          this.pressureHeldLoggedAt = now;
          const held = Math.round((now - this.pressureHeldSince) / 1000);
          const why = busy ? 'engine is serving a turn' : 'still inside the warm-retention grace';
          const detail = pressure.detail ? ` (${pressure.detail})` : '';
          this.onLog(
            `${this.logPrefix} memory pressure${detail} held ${held}s — ${why}, not releasing`,
          );
        }
        return;
      }
      if (requested) {
        // Use the same gate as incoming requests, including while flushing.
        // A new request must not enter the engine between idle detection and
        // the awaited cache flush that precedes releasing its memory.
        await this.yieldForWaitingCapacity();
        return;
      }
      this.onLog(
        `${this.logPrefix} memory pressure${pressure.detail ? ` (${pressure.detail})` : ''} — flushing and stopping idle engine`,
      );
      await this.runFreeze();
      if (this.engineBusy()) return;
      await this.stop('memory-pressure');
    } catch (error) {
      this.onLog(
        `${this.logPrefix} memory-pressure check failed: ${error instanceof Error ? error.message : error}`,
      );
    } finally {
      this.pressureCheckInFlight = false;
    }
  }

  private async releaseCapacity(): Promise<void> {
    const lease = this.capacityLease;
    this.capacityLease = undefined;
    await lease
      ?.release()
      .catch((error) => this.onLog(`${this.logPrefix} memory lease release failed: ${error}`));
  }

  private async healthProbe(): Promise<void> {
    if (this.state.kind !== 'running') return;
    const launch = this.state.launch;
    try {
      const res = await this.fetchImpl(`${launch.baseUrl}${this.readinessPath}`);
      if (res.ok || this.readyOnAnyResponse) {
        void res.body?.cancel?.().catch(() => {});
        if (this.state.kind === 'running') this.state.healthFails = 0;
        return;
      }
    } catch {
      /* treat as failure below */
    }
    if (this.state.kind !== 'running') return;
    // A busy engine can be too busy to answer: a 12-image vision prefill held
    // the MLX server's event loop, three probes went unanswered, and the
    // restart threw away a 20-minute powerpoint-deck evaluate turn
    // (qwen3.8-27b, 2026-09-23). A turn in flight has its own awake-time
    // deadlines that end a genuinely wedged engine, so only an idle engine's
    // silence counts here.
    if (this.engineBusy()) return;
    this.state.healthFails++;
    if (this.state.healthFails >= HEALTH_FAIL_THRESHOLD) {
      this.onLog(`${this.logPrefix} ${HEALTH_FAIL_THRESHOLD} health failures — restarting`);
      await this.stop('health-restart');
      try {
        await this.ensureRunning();
      } catch (err) {
        this.onLog(`${this.logPrefix} restart failed: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    this.clearFreezeTimer();
    this.freezeFired = false;
    // Stage 1 (freeze): persist transient state to disk while the
    // child is still healthy. Doesn't stop the engine. Skipped when
    // freezeTimeoutMs is unset/0 (legacy single-stage behavior) or
    // when no onFreeze callback was supplied.
    if (this.freezeTimeoutMs > 0 && this.onFreeze && this.freezeTimeoutMs < this.idleTimeoutMs) {
      this.freezeTimer = setTimeout(() => {
        // Fire-and-forget; supervisor logs + swallows any error so a
        // bad callback can't crash the host.
        void this.runFreeze();
      }, this.freezeTimeoutMs + 50);
      this.freezeTimer.unref?.();
    }
    // Stage 2 (idle): full SIGTERM. Existing behavior — runs after
    // idleTimeoutMs regardless of whether Stage 1 fired.
    this.armIdleTimer(this.idleTimeoutMs);
  }

  /**
   * Arm the VRAM-release timer to fire `delayMs` from now, then re-check
   * against the AWAKE clock when it does.
   *
   * The re-check is the load-bearing part. A host suspension fires every
   * overdue timer the instant the machine resumes, so a nap longer than the
   * idle timeout used to read as "this engine has been idle that long" and
   * unload it — observed unloading a resident 27B model on each ~16 min
   * dark-wake cycle, so the next turn paid a full cold load for idleness
   * nobody could have avoided. Re-arming for the shortfall matters just as
   * much: an early return with no re-arm would leave the engine resident for
   * good, trading a spurious unload for a permanent leak.
   */
  private armIdleTimer(delayMs: number): void {
    this.clearIdleTimer();
    if (this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      const since = awakeNow() - this.lastUsedAwakeAt;
      if (since < this.idleTimeoutMs) {
        this.armIdleTimer(this.idleTimeoutMs - since);
        return;
      }
      // Don't interrupt an actual native request. Logical turns parked on a
      // tool or a person are intentionally not busy here; a later iteration
      // can lazy-start the engine again from its flushed disk cache.
      if (this.engineBusy()) {
        this.onLog(
          `${this.logPrefix} idle deadline reached but an engine request is active — deferring VRAM stop`,
        );
        this.resetIdleTimer();
        return;
      }
      this.onLog(`${this.logPrefix} idle timeout — stopping to free VRAM`);
      void this.stop('idle');
    }, delayMs + 50);
    this.idleTimer.unref?.();
  }

  /**
   * Project an awake-clock instant onto the wall clock for display. The UI
   * renders a countdown, and a deadline held in awake time would otherwise
   * show as an already-past timestamp after any suspension.
   */
  private wallClockFor(awakeInstant: number): number {
    return Date.now() + (awakeInstant - awakeNow());
  }

  /**
   * Run the user-supplied onFreeze hook with proper guarding. Marks
   * `freezeFired` so subsequent ticks within this idle window don't
   * re-fire (idempotency for callers, e.g. a re-entrant flush would
   * double-write the same content).
   */
  private async runFreeze(): Promise<void> {
    if (this.freezeFired) return;
    // Cache endpoints share the native server with inference; do not flush a
    // slot while that engine is actively reading or writing it. The next idle
    // deadline (or pressure probe) gets another chance.
    if (this.engineBusy()) return;
    this.freezeFired = true;
    if (!this.onFreeze) return;
    this.onLog(`${this.logPrefix} idle freeze — flushing caches to disk (model stays resident)`);
    try {
      await this.onFreeze();
    } catch (err) {
      this.onLog(
        `${this.logPrefix} freeze callback threw: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  /**
   * The counter's movement since `before`, when it rose. Another process
   * killed in the same window would also move it, but a child that died by a
   * SIGKILL this supervisor did not send while the counter rose is, in
   * practice, the one the killer chose.
   */
  private oomKillsSince(before: number | null): { before: number; after: number } | null {
    if (before === null) return null;
    const after = this.readOomKillCount();
    return after !== null && after > before ? { before, after } : null;
  }

  private clearFreezeTimer(): void {
    if (this.freezeTimer) {
      clearTimeout(this.freezeTimer);
      this.freezeTimer = undefined;
    }
  }

  private clearHealthTimer(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = undefined;
    }
  }
}

/**
 * High-precision fatal signatures; attribution happens only if the child exits.
 *
 * The `cuda-*` kinds also cover ROCm builds: ggml's ROCm backend is its CUDA
 * code compiled with HIP, and it prints the same errors under the name `ROCm`
 * (`ROCm error: out of memory`). The kinds are wire values, so they keep their
 * names rather than growing a ROCm twin each.
 */
export function classifyNativeEnginePanic(
  line: string,
): { kind: NativeEnginePanicKind; line: string } | undefined {
  const clipped = line.trim().slice(0, 1_000);
  if (/(?:CUDA|ROCm) error:\s*invalid (?:configuration )?argument/i.test(line)) {
    return { kind: 'cuda-invalid-argument', line: clipped };
  }
  if (/(?:CUDA|ROCm) error:\s*(?:out of memory|memory allocation)/i.test(line)) {
    return { kind: 'cuda-out-of-memory', line: clipped };
  }
  // Vulkan's spellings of the same condition — the backend a non-CUDA
  // discrete card (or a CUDA card without nvidia-smi) runs on.
  if (
    /ErrorOutOfDeviceMemory|OutOfDeviceMemoryError|ggml_vulkan:.*(?:allocation|memory).*failed/i.test(
      line,
    )
  ) {
    return { kind: 'vulkan-out-of-memory', line: clipped };
  }
  if (/(?:CUDA|ROCm) error:\s*(?:an )?illegal memory access/i.test(line)) {
    return { kind: 'cuda-illegal-memory-access', line: clipped };
  }
  if (/(?:CUDA|ROCm) error:.*device-side assert/i.test(line)) {
    return { kind: 'cuda-device-assert', line: clipped };
  }
  if (
    /(?:CUDA|ROCm) error:\s*(?:no kernel image is available|invalid device function|the provided PTX was compiled with an unsupported toolchain)/i.test(
      line,
    ) ||
    // rocBLAS names the architecture it has no kernel library for, then aborts.
    /rocBLAS error: Cannot read .*TensileLibrary.*for GPU arch/i.test(line)
  ) {
    return { kind: 'cuda-unsupported-device', line: clipped };
  }
  if (/(?:CUDA|ROCm) error:/i.test(line)) return { kind: 'cuda-error', line: clipped };
  if (/assert(?:ion)? failed|GGML_ASSERT/i.test(line)) {
    return { kind: 'assertion-failed', line: clipped };
  }
  return undefined;
}

/** `oom_kill` from `/proc/vmstat` (Linux 4.13+), or null when it cannot be read. */
export function readLinuxOomKillCount(): number | null {
  try {
    const match = /^oom_kill (\d+)$/m.exec(readFileSync('/proc/vmstat', 'utf8'));
    return match?.[1] ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function panicPriority(kind: NativeEnginePanicKind): number {
  if (kind === 'cuda-error') return 1;
  if (kind === 'assertion-failed') return 2;
  return 3;
}

/**
 * Default process snapshot. PPID is load-bearing: command paths identify
 * which engine a row belongs to, while the parent snapshot distinguishes an
 * owner-less prior-launch orphan from an engine actively owned by another
 * gezeld process. Errors remain best-effort so cleanup cannot block startup.
 */
async function defaultPsRunner(platform: NodeJS.Platform): Promise<NativeProcessSnapshot[]> {
  try {
    return await listProcessSnapshots({ platform });
  } catch {
    return [];
  }
}

function isOwnerlessProcess(
  ppid: number,
  livePids: ReadonlySet<number>,
  platform: NodeJS.Platform,
): boolean {
  return platform === 'win32' ? !livePids.has(ppid) : ppid <= 1;
}

function normalizeProcessMatch(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? value.replaceAll('/', '\\').toLowerCase() : value;
}

function isAbsoluteProcessPath(value: string): boolean {
  // Accept both syntaxes independent of the host running the test/build. The
  // launch value itself is authoritative, and cross-platform fixtures exercise
  // Windows paths on Unix CI and Unix paths on Windows CI.
  return value.startsWith('/') || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value);
}

/** Parse the portable `ps -axo pid=,ppid=,command=` shape. */
export function parseNativeProcessSnapshot(stdout: string): NativeProcessSnapshot[] {
  const out: NativeProcessSnapshot[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trimStart();
    if (!line) continue;
    const m = line.match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number.parseInt(m[1]!, 10);
    const ppid = Number.parseInt(m[2]!, 10);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    out.push({ pid, ppid, command: m[3]! });
  }
  return out;
}

/** `code` stamped on every engine-launch failure. See {@link isEngineLaunchError}. */
export const ENGINE_LAUNCH_ERROR_CODE = 'engine-launch';

/**
 * True when the engine binary itself never started, however deep the error
 * was rewrapped. Matches the code first, then falls back to the stable
 * message so a rewrapped error still classifies right (same belt-and-braces
 * shape as the pool's `engine-busy` matcher).
 */
export function isEngineLaunchError(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    (err as { code?: unknown }).code === ENGINE_LAUNCH_ERROR_CODE
  ) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /could not launch /.test(message);
}

function nativeSpawnError(logPrefix: string, launch: NativeEngineLaunch, cause: unknown): Error {
  const code =
    cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
      ? cause.code
      : undefined;
  const detail = cause instanceof Error ? cause.message : String(cause);
  const err = new Error(
    `${logPrefix} could not launch ${basename(launch.command)}${code ? ` (${code})` : ''}. ` +
      `Executable: ${launch.command}${launch.cwd ? `; cwd: ${launch.cwd}` : ''}. ${detail}`,
    { cause },
  );
  // Consumers that report *why* a model failed need to tell "the engine
  // never came up" apart from "the model answered badly". The engine starts
  // lazily on the first turn, so without this marker a launch failure looks
  // like a generation failure — which is how the fitness proeve came to
  // report "engine spawned and served the probe session" for a model whose
  // engine had never started.
  return Object.assign(err, { code: ENGINE_LAUNCH_ERROR_CODE });
}

async function killGracefully(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  try {
    child.kill('SIGTERM');
  } catch {
    /* already dead */
  }
  const timeout = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* */
    }
  }, 3_000);
  timeout.unref?.();
  await exited;
  clearTimeout(timeout);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}
