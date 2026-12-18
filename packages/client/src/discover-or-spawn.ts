/**
 * Discover or start the single Gezel daemon for a user home, then verify its
 * authenticated health before returning a client. Attached hosts own shutdown;
 * detached CLI callers leave the daemon running. GEZEL_WASM_BASELINE=1 opts
 * spawned daemons into V8 baseline WebAssembly compilation as a workaround for
 * optimizing-compiler memory failures; adopting a daemon never changes it.
 */
import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  debugSignalLockArgs,
  foreignHolderMessage,
  windowsHeadlessSpawnOptions,
} from '@bendyline/gezel/native';
import { gezelHome, gezelPaths } from '@bendyline/gezel/paths';
import { GezelClient } from './client.js';
import {
  type ForeignLockHolder,
  type RuntimeInfo,
  isProcessAlive as defaultIsProcessAlive,
  readForeignLockHolder as defaultReadForeignLockHolder,
  readRuntime as defaultReadRuntime,
} from './discovery.js';
import { createTrustingFetch } from './node-tls.js';
import { terminateWindowsProcessTree } from './processes.js';

export type DiscoverOrSpawnOutcome = 'adopted' | 'spawned';

export class LiveDaemonUnhealthyError extends Error {
  constructor(
    public readonly pid: number,
    public readonly baseUrl: string,
    options?: ErrorOptions,
  ) {
    super(
      `gezeld pid=${pid} is alive but did not pass its health check at ${baseUrl}; refusing to spawn another daemon for the same home`,
      options,
    );
    this.name = 'LiveDaemonUnhealthyError';
  }
}

/**
 * This home is served by a live daemon in another pid namespace, typically
 * another container on the same volume. It cannot be adopted from here (its
 * loopback port is not ours) and must not get a second writer beside it.
 */
export class DaemonInAnotherNamespaceError extends Error {
  constructor(
    public readonly pid: number,
    public readonly hostname: string | undefined,
  ) {
    super(foreignHolderMessage({ pid, hostname }));
    this.name = 'DaemonInAnotherNamespaceError';
  }
}

export class DaemonNotRunningError extends Error {
  constructor() {
    super('Gezel is not running for this user. Start it from the Gezel app, or run `gezel start`.');
    this.name = 'DaemonNotRunningError';
  }
}

/** A spawned daemon exited before it published its runtime files. */
export class SpawnedDaemonExitedError extends Error {
  constructor(
    public readonly code: number | null,
    public readonly signal: NodeJS.Signals | null,
    /** The home's log folder, which holds the daemon's own account of the exit. */
    public readonly logsDir?: string,
  ) {
    super(
      `gezeld exited (${signal ? `signal ${signal}` : `code ${code}`}) before it started; another daemon may already be running for this home. Check ${logsDir ?? '~/.gezel/logs/'}.`,
    );
    this.name = 'SpawnedDaemonExitedError';
  }
}

/**
 * The daemon this call spawned exited before publishing its runtime. A live
 * `holderPid` means it lost the single-instance race to another daemon — one
 * this call did not start and has not version-checked, so adopting it is the
 * caller's decision, never this function's.
 */
export class DaemonExitedDuringStartupError extends SpawnedDaemonExitedError {
  /** Why it stopped, in plain words, when its log said. */
  public readonly startupFailure: string | undefined;
  constructor(
    public readonly exitCode: number | null,
    signal: NodeJS.Signals | null,
    public readonly holderPid: number | null,
    detail: {
      /** The home's log folder. */
      logsDir?: string;
      /** Why it stopped, in plain words, from the daemon's own log ({@link readStartupFailure}). */
      cause?: string;
    } = {},
  ) {
    super(exitCode, signal, detail.logsDir);
    const how = signal ? `signal ${signal}` : `exit code ${exitCode ?? 'unknown'}`;
    const logs = detail.logsDir ?? '~/.gezel/logs/';
    this.startupFailure = detail.cause;
    this.message =
      holderPid !== null
        ? `gezeld exited during startup (${how}): another daemon (pid ${holderPid}) already owns this home`
        : detail.cause
          ? `The Gezel service could not start: ${detail.cause}. Its log is in ${logs}`
          : `gezeld exited during startup (${how}). Its log is in ${logs}`;
    this.name = 'DaemonExitedDuringStartupError';
  }
}

/** The line `gezeld` writes to stderr, and so to its log, when startup fails. */
const STARTUP_FAILURE_PREFIX = 'gezeld startup: ';

/**
 * Why a daemon that just exited during startup stopped, read from the home's
 * service log, or undefined when it says nothing usable.
 *
 * WHY: the CLI printed `DaemonExitedDuringStartupError … Check ~/.gezel/logs/.`
 * with a stack trace, for a home that was not `~/.gezel`, while that home's
 * log already said `listen EADDRINUSE: address already in use 127.0.0.1:6228`
 * (2026-12-13 npm ship audit). Only a log written since `sinceMs` counts, so
 * an old failure is never reported as this one.
 */
export async function readStartupFailure(
  logsDir: string,
  sinceMs: number,
): Promise<string | undefined> {
  const tail = await readNewestServiceLogTail(logsDir, sinceMs);
  const line = tail
    ?.split(/\r?\n/)
    .reverse()
    .find((text) => text.startsWith(STARTUP_FAILURE_PREFIX));
  return line ? describeStartupFailure(line.slice(STARTUP_FAILURE_PREFIX.length)) : undefined;
}

/**
 * What a daemon that never answered was doing when the CLI gave up: the last
 * line of the home's service log, in a phrase for the timeout message, or
 * undefined when that log says nothing.
 *
 * WHY: a home whose device key sits in the OS keychain under another build or
 * another home's identity (a cloned home, 2026-12-18) stops at that read while
 * macOS shows a permission dialog. The CLI waited its 20 s, stopped the daemon
 * (closing the dialog) and said only "Check ~/.gezel/logs/", which was not
 * even that home's folder.
 */
export async function readStartupStall(
  logsDir: string,
  sinceMs: number,
): Promise<string | undefined> {
  const tail = await readNewestServiceLogTail(logsDir, sinceMs);
  const last = tail
    ?.split(/\r?\n/)
    .map((text) => text.trim())
    .filter(Boolean)
    .at(-1);
  if (!last) return undefined;
  if (last.includes(KEYCHAIN_READ_MARKER)) {
    return 'it was reading its device key from the OS keychain, which may be waiting for you to allow it in a dialog';
  }
  const message = last.replace(/^\S+\s+(?:INFO|WARN|ERROR|DEBUG)\s+/, '');
  return `its log ends with "${message.length > 160 ? `${message.slice(0, 157)}...` : message}"`;
}

/** The service's log line before it reads its device key from the OS keychain. */
export const KEYCHAIN_READ_MARKER = 'reading the device key from the OS keychain';

/** The last 64 KiB of the newest service log written since `sinceMs`. */
async function readNewestServiceLogTail(
  logsDir: string,
  sinceMs: number,
): Promise<string | undefined> {
  let newest: { file: string; mtimeMs: number } | undefined;
  try {
    for (const name of await readdir(logsDir)) {
      if (!/^service-\d{4}-\d{2}-\d{2}(?:-\d+)?\.log$/.test(name)) continue;
      const info = await stat(join(logsDir, name));
      if (info.mtimeMs < sinceMs) continue;
      if (!newest || info.mtimeMs > newest.mtimeMs) {
        newest = { file: join(logsDir, name), mtimeMs: info.mtimeMs };
      }
    }
    if (!newest) return undefined;
    const handle = await open(newest.file, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, 64 * 1024);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** A startup error in the words a person needs: a taken port by its number. */
export function describeStartupFailure(error: string): string {
  const portInUse = /EADDRINUSE\b.*?:(\d+)\s*$/.exec(error);
  if (portInUse) return `port ${portInUse[1]} is already in use by another program`;
  return error.replace(/^(?:[A-Z]\w*)?Error:\s*/, '').trim();
}

export interface DiscoverOrSpawnResult {
  client: GezelClient;
  baseUrl: string;
  token: string;
  pid: number;
  /**
   * The daemon's TLS cert PEM, when it's serving HTTPS. `null` when the
   * daemon is on HTTP/1.1 (legacy / `GEZEL_INSECURE_TRANSPORT=1`). Callers
   * that need their own client (separate from the one returned in `client`)
   * can use this with `createTrustingFetch` to talk to the daemon.
   */
  cert: string | null;
  outcome: DiscoverOrSpawnOutcome;
  /** Child handle — set only when we spawned and `detached` was false. */
  child?: ChildProcess;
}

/**
 * Minimal spawn surface — just enough for the CLI's detached "fire-and-forget"
 * spawn plus the supervisor's attached "I own this child" spawn. Exposed as
 * an option so tests can inject a fake without hijacking `child_process`.
 */
export type SpawnLike = (
  command: string,
  args: string[],
  options: {
    detached: boolean;
    stdio: 'ignore' | 'pipe' | 'inherit';
    env?: NodeJS.ProcessEnv;
    windowsHide?: boolean;
  },
) => ChildProcess;

export interface DiscoverOrSpawnOptions {
  /** Path to a file that, when run with `node`, starts `gezeld`. */
  daemonEntry: string;
  /**
   * Fire-and-forget (CLI) vs attached (supervisor). When `false`, the returned
   * `child` is the live handle the caller must manage; when `true`, we
   * `unref()` it and don't return a handle.
   */
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
  /**
   * Stdio mode for the spawned child. Defaults to `'ignore'` when detached
   * (the CLI fire-and-forget case) or `'pipe'` when attached (the
   * supervisor case). Override with `'inherit'` to wire the child's output
   * to the caller's terminal — useful for `gezel start --foreground`.
   */
  stdio?: 'ignore' | 'pipe' | 'inherit';
  /**
   * Ask the daemon to keep its own output in
   * `<home>/logs/service-YYYY-MM-DD.log`, rotated like the desktop app's.
   * Defaults to true when `stdio` is `'ignore'`, the one mode where nothing
   * else can see that output. A caller that pipes and persists the output
   * (the Electron supervisor) leaves it off, or every line lands twice; one
   * that pipes and discards it (the TUI) turns it on.
   */
  writeLogFile?: boolean;
  /** Max total time to wait for the daemon to come up. Default 5000 ms. */
  timeoutMs?: number;
  /**
   * Maximum time for one `/api/health` request. Defaults to the smaller of
   * 5000 ms and `timeoutMs`. A health request is part of the overall startup
   * deadline; it can never extend that deadline.
   *
   * Loopback requests normally return immediately, but the daemon and caller
   * can both be briefly descheduled while the host is under load. One second
   * produced false "live but unhealthy" results for otherwise responsive
   * daemons, especially when several package test workers were active.
   */
  healthTimeoutMs?: number;
  /** Poll interval for runtime-file + health check. Default 100 ms. */
  pollIntervalMs?: number;
  /**
   * Skip the "adopt a running daemon" check and always spawn a fresh one.
   * Used by `gezel start --port` / `--web`, which need a daemon launched
   * with specific flags rather than whatever happens to be running.
   *
   * Note: do NOT force this by overriding `readRuntimeFn` to return null —
   * the readiness poll below uses the same function, so a null override
   * would blind the poll and time out while the daemon is actually coming
   * up. `forceSpawn` skips only the adopt check and leaves the poll intact.
   *
   * The poll then accepts only runtime files the spawned process wrote, and
   * fails as soon as that process exits. It used to accept any live daemon's
   * files: with one already running, the fresh daemon lost the home lock and
   * exited, and `gezel start --web` reported the old daemon as the one it had
   * started — on its old port, without a web UI.
   */
  forceSpawn?: boolean;
  /** `GEZEL_HOME` — forwarded to `readRuntime` for per-test isolation. */
  home?: string;
  /**
   * Whether discovery may start a daemon when this user's runtime is absent
   * or stale. Defaults to `true` for the historical first-party behavior.
   * Public app integrations set this to `false` unless they deliberately ship
   * a compatible daemon entry of their own.
   */
  spawnIfMissing?: boolean;
  logger?: {
    info?: (msg: string) => void;
    warn?: (msg: string) => void;
    error?: (msg: string) => void;
  };
  // Test-only injection points. Defaults wire to the real implementations.
  spawnFn?: SpawnLike;
  readRuntimeFn?: (home?: string) => Promise<RuntimeInfo | null>;
  isProcessAliveFn?: (pid: number) => boolean;
  readForeignLockHolderFn?: (home?: string) => Promise<ForeignLockHolder | null>;
  /**
   * Override the client factory for tests — lets us assert health() behavior.
   * The factory now receives the daemon's `cert` (when present) so it can
   * build a trust-anchored fetch. Production default builds the trust path
   * automatically; tests typically ignore it.
   */
  clientFactory?: (opts: { baseUrl: string; token: string; cert: string | null }) => GezelClient;
}

/**
 * Either adopt an already-running gezeld (if the runtime files point at a
 * live process) or spawn a fresh one and wait for it to bind its port and
 * write its runtime files.
 *
 * Factored out of the CLI's `ensureDaemon` so the Electron supervisor can
 * share the same adopt/spawn/health-wait logic without duplicating the
 * polling loop.
 */
export async function discoverOrSpawn(
  opts: DiscoverOrSpawnOptions,
): Promise<DiscoverOrSpawnResult> {
  const {
    daemonEntry,
    detached = true,
    env,
    stdio = detached ? 'ignore' : 'pipe',
    writeLogFile = stdio === 'ignore',
    timeoutMs = 5000,
    pollIntervalMs = 100,
    healthTimeoutMs = Math.min(5000, timeoutMs),
    forceSpawn = false,
    home,
    spawnIfMissing = true,
    logger,
    spawnFn = nodeSpawn,
    readRuntimeFn = defaultReadRuntime,
    isProcessAliveFn = defaultIsProcessAlive,
    readForeignLockHolderFn = defaultReadForeignLockHolder,
    clientFactory = defaultClientFactory,
  } = opts;

  const deadline = Date.now() + timeoutMs;

  // A daemon in another container on this volume can be neither adopted (its
  // loopback port is not ours) nor joined by a second writer. `readRuntime`
  // already ignores its runtime files; a dead one's lock is reclaimed by the
  // daemon spawned below.
  const foreign = await readForeignLockHolderFn(home);
  if (foreign?.alive) {
    throw new DaemonInAnotherNamespaceError(foreign.holder.pid, foreign.holder.hostname);
  }
  const existing = forceSpawn ? null : await readRuntimeFn(home);
  if (existing && isProcessAliveFn(existing.pid)) {
    const client = clientFactory({
      baseUrl: existing.baseUrl,
      token: existing.token,
      cert: existing.cert,
    });
    // A live pid alone isn't enough to adopt — a daemon mid-shutdown, with a
    // crashed listener, or wedged event loop still has a live pid but won't
    // answer. Adopting it would hand the caller a baseUrl that refuses
    // connections (the ERR_CONNECTION_REFUSED / green-window failure). Probe
    // health first; only adopt if it actually responds, otherwise fall
    // through and spawn a fresh one.
    try {
      await boundedHealth(client, Math.min(healthTimeoutMs, remainingMs(deadline)));
      logger?.info?.(`[gezel] adopting existing daemon pid=${existing.pid}`);
      return {
        client,
        baseUrl: existing.baseUrl,
        token: existing.token,
        cert: existing.cert,
        pid: existing.pid,
        outcome: 'adopted',
      };
    } catch (err) {
      // A live-but-unhealthy pid is not proof that the process no longer owns
      // this home. Spawning beside it would violate the single-writer
      // invariant. The caller may explicitly stop/repair that daemon, but
      // discovery must fail loudly rather than manufacture a second writer.
      throw new LiveDaemonUnhealthyError(existing.pid, existing.baseUrl, { cause: err });
    }
  }

  if (!spawnIfMissing) {
    throw new DaemonNotRunningError();
  }

  logger?.info?.(`[gezel] spawning daemon from ${daemonEntry}`);
  const daemonEnv = env ?? process.env;
  const logsDir = gezelPaths(home ?? gezelHome(daemonEnv)).logs;
  // Log mtimes are whole seconds on some file systems.
  const spawnedAt = Date.now() - 2_000;
  // V8 compiler-zone OOM aborts the entire daemon, outside JS error handling.
  // Keep this opt-in: baseline WASM may run slower, but avoids that compiler.
  const runtimeArgs = [
    // Under Electron this is the app binary run as Node, which honors the
    // inspector signal whatever the app's fuses say.
    ...debugSignalLockArgs(),
    ...(daemonEnv.GEZEL_WASM_BASELINE === '1' ? ['--liftoff-only', '--no-wasm-tier-up'] : []),
  ];
  const child = spawnFn(process.execPath, [...runtimeArgs, daemonEntry], {
    detached,
    stdio,
    env: daemonSpawnEnv(daemonEnv, {
      shutdownOnStdinEof: !detached && stdio === 'pipe',
      writeLogFile,
    }),
    // A detached Windows child gets its own console by default. The CLI uses
    // detachment so a background daemon can outlive it, but that must not
    // surface a blank terminal window. Attached Electron-owned daemons are
    // hidden for the same reason.
    ...windowsHeadlessSpawnOptions(),
  });
  if (detached) child.unref();

  // Only the runtime our own child publishes counts. A daemon that wins the
  // single-instance lock first (an autostart unit relaunched by its service
  // manager, a second `gezel start`) also publishes a healthy runtime, and
  // accepting it handed the caller a daemon of unknown version that it
  // believed it had just spawned.
  const startup: { exit?: { code: number | null; signal: NodeJS.Signals | null }; error?: Error } =
    {};
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    startup.exit = { code, signal };
  };
  const onError = (error: Error) => {
    startup.error = error;
  };
  child.once('exit', onExit);
  child.once('error', onError);
  try {
    while (Date.now() < deadline) {
      await wait(Math.min(pollIntervalMs, remainingMs(deadline)));
      if (startup.error) throw startup.error;
      const runtime = await readRuntimeFn(home);
      if (startup.exit) {
        const holderPid =
          runtime && runtime.pid !== child.pid && isProcessAliveFn(runtime.pid)
            ? runtime.pid
            : null;
        const cause =
          holderPid === null && writeLogFile
            ? await readStartupFailure(logsDir, spawnedAt)
            : undefined;
        throw new DaemonExitedDuringStartupError(
          startup.exit.code,
          startup.exit.signal,
          holderPid,
          { logsDir, ...(cause ? { cause } : {}) },
        );
      }
      if (runtime && runtime.pid === child.pid && isProcessAliveFn(runtime.pid)) {
        const client = clientFactory({
          baseUrl: runtime.baseUrl,
          token: runtime.token,
          cert: runtime.cert,
        });
        try {
          await boundedHealth(client, Math.min(healthTimeoutMs, remainingMs(deadline)));
          return {
            client,
            baseUrl: runtime.baseUrl,
            token: runtime.token,
            cert: runtime.cert,
            pid: runtime.pid,
            outcome: 'spawned',
            child: detached ? undefined : child,
          };
        } catch {
          // Keep polling — the server may not have bound yet.
        }
      }
    }
  } finally {
    child.off('exit', onExit);
    child.off('error', onError);
  }

  const stall = await readStartupStall(logsDir, spawnedAt);
  await terminateFailedSpawn(child, logger);
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for gezeld to start${stall ? `: ${stall}` : ''}. Check ${logsDir}.`,
  );
}

/**
 * Environment for the spawned daemon.
 *
 * We launch `process.execPath`, and under Electron that is the *app* binary,
 * not node. Without `ELECTRON_RUN_AS_NODE` Electron ignores the script
 * argument and boots a second copy of Gezel, which never writes runtime files
 * — so the caller waits out its entire startup budget, kills the child, and
 * falls back to embedded. Worse, that second app reaches this same branch and
 * spawns a third, leaving orphans behind when the parent gives up. Electron
 * reads the variable at launch, so it has to be in the child's environment;
 * there is no command-line equivalent.
 *
 * `ELECTRON_RUN_AS_NODE` is keyed off `process.versions.electron`; the stdin
 * EOF contract is keyed off an attached spawn with a dedicated pipe. Detached
 * daemons and foreground/inherited-stdio daemons must not treat the caller's
 * terminal EOF as an ownership signal.
 *
 * Always build a fresh object: `env` is usually
 * `process.env` itself, and mutating that would leak ownership semantics into
 * later detached/foreground spawns.
 *
 * The macOS LaunchDaemon sets exactly this for the installed service, so the
 * daemon and its own children are already proven to run under it.
 */
function daemonSpawnEnv(
  env: NodeJS.ProcessEnv,
  options: { shutdownOnStdinEof: boolean; writeLogFile: boolean },
): NodeJS.ProcessEnv {
  // The log-file flag is decided here, never inherited: a caller's env that
  // already carries it (a daemon's own children, a shell that exported it)
  // must not make a supervisor-owned daemon write every line a second time.
  const { GEZEL_DAEMON_LOG_FILE: _inherited, ...rest } = env;
  return {
    ...rest,
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...(options.shutdownOnStdinEof ? { GEZEL_SHUTDOWN_ON_STDIN_EOF: '1' } : {}),
    ...(options.writeLogFile ? { GEZEL_DAEMON_LOG_FILE: '1' } : {}),
  };
}

function remainingMs(deadline: number): number {
  return Math.max(1, deadline - Date.now());
}

/**
 * Bound a health request even when an injected/custom fetch ignores abort.
 * The abort still matters for real fetch implementations (it closes the
 * socket); the explicit rejection race is what makes the wall-clock contract
 * deterministic for every implementation.
 */
async function boundedHealth(client: GezelClient, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      const reason = controller.signal.reason;
      reject(reason instanceof Error ? reason : new Error('Health check aborted'));
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () => {
        controller.abort(new Error(`Health check timed out after ${timeoutMs}ms`));
      },
      Math.max(1, timeoutMs),
    );
  });
  try {
    await Promise.race([client.health(controller.signal), aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}

async function terminateFailedSpawn(
  child: ChildProcess,
  logger?: DiscoverOrSpawnOptions['logger'],
): Promise<void> {
  logger?.warn?.('[gezel] daemon startup timed out; terminating the spawned child');
  await stopOwnedDaemon(child, logger, { graceMs: 250, forceMs: 250 });
}

export interface StopOwnedDaemonOptions {
  /** Time allowed for stdin EOF (or POSIX SIGTERM) cleanup. Defaults to 3 seconds. */
  graceMs?: number;
  /** Time allowed for the hard-stop fallback to become observable. */
  forceMs?: number;
  platform?: NodeJS.Platform;
  /** Test seam for Windows process-tree termination. */
  terminateWindowsTree?: (pid: number) => Promise<void>;
}

/**
 * Stop a daemon spawned in attached `stdio: 'pipe'` mode.
 *
 * Closing stdin is the primary channel on every platform. In particular,
 * Windows maps Node's SIGTERM to abrupt TerminateProcess, so a signal cannot
 * run `gezeld`'s shutdown hooks. The spawn path opts the child into stdin EOF
 * shutdown, and the OS also closes the same pipe if the owning Electron/eval
 * process dies unexpectedly. If graceful shutdown stalls, Windows uses
 * `taskkill /T /F` so the daemon and native-engine descendants are contained;
 * POSIX retains the SIGTERM -> SIGKILL ladder.
 */
export async function stopOwnedDaemon(
  child: ChildProcess | undefined,
  logger?: DiscoverOrSpawnOptions['logger'],
  options: StopOwnedDaemonOptions = {},
): Promise<void> {
  if (!child) return;
  if (childHasExited(child)) {
    logger?.info?.(`[gezel] owned daemon already exited; ${childStopState(child)}`);
    return;
  }
  const platform = options.platform ?? process.platform;
  const graceMs = options.graceMs ?? 3_000;
  const forceMs = options.forceMs ?? 3_000;
  let requestedGraceful = false;
  let gracefulExit: Promise<boolean> | undefined;
  let gracefulChannel = 'none';

  logger?.info?.(
    `[gezel] stopping owned daemon platform=${platform} graceMs=${graceMs} forceMs=${forceMs}; ${childStopState(child)}`,
  );

  if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
    try {
      // Register before end(): a test double or very small child can report
      // exit synchronously from the EOF request.
      gracefulExit = waitForExit(child, graceMs);
      child.stdin.end();
      requestedGraceful = true;
      gracefulChannel = 'stdin-EOF';
      logger?.info?.(
        `[gezel] requested graceful daemon shutdown through stdin EOF; ${childStopState(child)}`,
      );
    } catch (error) {
      logger?.warn?.(
        `[gezel] stdin EOF shutdown request failed: ${stopErrorMessage(error)}; ${childStopState(child)}`,
      );
      // Fall through to the platform hard-stop ladder.
    }
  }

  if (!requestedGraceful && platform !== 'win32') {
    try {
      gracefulExit = waitForExit(child, graceMs);
      const accepted = child.kill('SIGTERM');
      requestedGraceful = true;
      gracefulChannel = 'SIGTERM';
      logger?.info?.(
        `[gezel] sent SIGTERM to owned daemon accepted=${accepted}; ${childStopState(child)}`,
      );
    } catch (error) {
      logger?.warn?.(
        `[gezel] SIGTERM shutdown request failed: ${stopErrorMessage(error)}; ${childStopState(child)}`,
      );
      /* process may have exited between the predicate and signal */
    }
  }

  if (requestedGraceful && gracefulExit && (await gracefulExit)) {
    logger?.info?.(
      `[gezel] owned daemon confirmed exit after ${gracefulChannel}; ${childStopState(child)}`,
    );
    return;
  }
  if (childHasExited(child)) {
    logger?.info?.(
      `[gezel] owned daemon exited at the graceful deadline after ${gracefulChannel}; ${childStopState(child)}`,
    );
    return;
  }
  logger?.warn?.(
    `[gezel] owned daemon did not confirm exit within ${graceMs}ms after ${gracefulChannel}; escalating; ${childStopState(child)}`,
  );

  const forcedExit = waitForExit(child, forceMs);
  if (platform === 'win32' && Number.isInteger(child.pid) && (child.pid ?? 0) > 0) {
    logger?.warn?.(
      `[gezel] daemon pid=${child.pid} did not exit gracefully; terminating its Windows process tree`,
    );
    try {
      await (options.terminateWindowsTree ?? terminateWindowsProcessTree)(child.pid!);
    } catch (error) {
      logger?.warn?.(
        `[gezel] Windows process-tree termination failed; falling back to direct kill: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        child.kill('SIGKILL');
      } catch {
        /* process may already be gone */
      }
    }
  } else {
    try {
      const accepted = child.kill('SIGKILL');
      logger?.warn?.(
        `[gezel] sent SIGKILL to owned daemon accepted=${accepted}; ${childStopState(child)}`,
      );
    } catch (error) {
      logger?.warn?.(
        `[gezel] SIGKILL request failed: ${stopErrorMessage(error)}; ${childStopState(child)}`,
      );
      /* process may have exited immediately before escalation */
    }
  }
  const forceConfirmed = await forcedExit;
  if (forceConfirmed || childHasExited(child)) {
    logger?.info?.(
      `[gezel] owned daemon confirmed exit after forced stop; ${childStopState(child)}`,
    );
  } else {
    logger?.error?.(
      `[gezel] owned daemon did not confirm exit within ${forceMs}ms after forced stop; ${childStopState(child)}`,
    );
  }
}

function childStopState(child: ChildProcess): string {
  return `pid=${child.pid ?? 'unknown'} killed=${child.killed ?? false} exitCode=${child.exitCode ?? 'null'} signalCode=${child.signalCode ?? 'null'}`;
}

function stopErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.replace(/[\r\n\t]+/g, ' ') : String(error);
}

function childHasExited(child: ChildProcess): boolean {
  return child.exitCode != null || child.signalCode != null;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childHasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(childHasExited(child)), timeoutMs);
    child.once('exit', onExit);
  });
}

/**
 * Production-default client builder: when the daemon is serving HTTPS,
 * wire a fetch that trusts the per-launch cert; otherwise plain `fetch`.
 * Centralised here so the supervisor + CLI + tests all get the same
 * behaviour without each having to remember to thread the cert through.
 */
function defaultClientFactory(o: {
  baseUrl: string;
  token: string;
  cert: string | null;
}): GezelClient {
  if (o.cert) {
    return new GezelClient({
      baseUrl: o.baseUrl,
      token: o.token,
      fetch: createTrustingFetch({ cert: o.cert }),
    });
  }
  return new GezelClient({ baseUrl: o.baseUrl, token: o.token });
}

/**
 * Resolve the path to the bundled `gezeld.js` entry using Node's module
 * resolution. The service package explicitly exports this subpath from
 * its `exports` map (see packages/service/package.json) — do not remove
 * that entry or this resolve silently breaks spawn mode everywhere.
 */
export function resolveDaemonEntry(parentUrl: string): string {
  return createRequire(parentUrl).resolve('@bendyline/gezel-service/dist/bin/gezeld.js');
}
