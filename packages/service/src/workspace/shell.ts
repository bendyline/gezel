import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { stat } from 'node:fs/promises';
import { constants as osConstants, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, win32 as winPath } from 'node:path';
import type { ChatSession, Project } from '@bendyline/gezel';
import {
  createAwakeTimeout,
  createLogger,
  egressIndicatorRefusal,
  findEgressIndicatorsInValue,
  parseTaskRef,
  resolveSecurityPolicy,
  toolCallBlockedHistoryEntry,
} from '@bendyline/gezel';
import { realpathContained, safeJoin } from '@bendyline/gezel-inference/internal/fs/safe-paths';
import { windowsHeadlessSpawnOptions } from '@bendyline/gezel/native';
import { OutputRingBuffer } from '../fs/ring.js';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import { agentCliEnv } from '../providers/agent-cli-env.js';
import { killProcessTree } from '../utils/kill-process-tree.js';
import { CombinedOutput, readLogSince } from './command-output.js';
import { WorkspaceWriteDeniedError } from './errors.js';
import { processStopRefusal } from './shell-guards.js';
import {
  COMMAND_RUNS_PER_SESSION,
  type CommandRun,
  liveCommandRuns,
  registerCommandRun,
} from './shell-runs.js';

/**
 * `run_command`: a gezel's own shell (ADR 0039). It runs as the person, with
 * the network, outside the script sandbox, so it has a switch of its own,
 * "Run commands as you" (`allowAgentShell`, ADR 0040): on at Unrestricted,
 * off at every other level, and the same switch that lets Claude Code and
 * Codex keep their own shells. The fences that remain are
 * the ones the CLI agents' shells have too: the env carries none of Gezel's
 * variables and no secret-shaped names, the egress tripwire reads the command
 * first, and every run leaves a History receipt.
 */

const log = createLogger('shell');

export const SHELL_DEFAULT_TIMEOUT_MS = 5 * 60_000;
export const SHELL_MIN_TIMEOUT_MS = 1_000;
export const SHELL_MAX_TIMEOUT_MS = 60 * 60_000;
const OUTPUT_CAP_CHARS = 200_000;
/**
 * How long to wait for the output pipes to close after the shell exits. A
 * background process started without redirecting its output keeps them open
 * for as long as it lives; past this the run is reported and the pipes are
 * let go, and the process keeps running.
 */
const PIPE_GRACE_MS = 500;
/** Last N chars of each stream kept on the receipt, like the script runners. */
const RECEIPT_TAIL_CHARS = 2000;
const RECEIPT_COMMAND_CHARS = 2000;

export const AGENT_SHELL_DISABLED =
  'Gezels may run shell commands only where the person turned on "Run commands as you" (Settings → Security & compliance; on at the Unrestricted level). Do not retry; use the other tools you have, or tell the person which command you need run.';

export interface ShellCommandResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  durationMs: number;
  error?: string;
  /** Damage the command did that later commands would trip over, and the repair. */
  notice?: string;
  /** Still running when the call stopped waiting, kept as this run (shell-runs.ts). */
  running?: true;
  runId?: string;
}

/** A command still running when its call stops waiting, handed to whoever keeps it. */
export interface LiveShellCommand {
  child: ChildProcess;
  /** Everything it printed, in order, and what it prints from now on. */
  output: CombinedOutput;
  startedAt: number;
  /** Settles with the exit code when the process ends. */
  ended: Promise<number>;
  stop(): void;
}

export interface RunShellCommandOptions {
  command: string;
  /** Absolute folder the shell starts in. */
  cwd: string;
  timeoutMs?: number;
  /** Stops the command, and everything it started, when the caller goes away. */
  signal?: AbortSignal;
  /** The environment; the agent shell's own by default. */
  env?: Record<string, string>;
  /**
   * When the wait runs out, keep the command running instead of stopping it:
   * return a run id to keep it under, or null to stop it as usual.
   */
  keepRunning?: (live: LiveShellCommand) => string | null;
  /**
   * With `keepRunning`: stop waiting, and keep the command, once it has
   * printed nothing for this long, before the wait runs out. A test runner
   * left in watch mode, or a command waiting on input that never comes, used
   * to hold its call for the whole five-minute wait, and a check that ran it
   * again waited another five (Qwen 3.5 9B, 2026-12-09).
   */
  quietReturnMs?: number;
  /** For tests: the platform whose shell to use. */
  platform?: NodeJS.Platform;
  /** For tests: whether /dev/null is still the null device. */
  devNullCheck?: () => boolean | null;
}

/**
 * How long a command may print nothing before a call that named no wait of
 * its own returns with it still running. Long enough for a quiet build step,
 * short enough that a hung one costs a minute and a half, not five.
 */
export const SHELL_QUIET_RETURN_MS = 90_000;

/**
 * Commands whose shell is still running, each with the way to stop it. Gezel
 * stops them when it shuts down, because each leads its own process group and
 * would otherwise outlive it: a timed-out benchmark run left an `apt-get`
 * holding the dpkg lock while the task was graded, so the grader could not
 * install its own tools (polyglot-c-py, Terminal-Bench, 2026-12-08). A
 * background server whose shell already exited is not here and keeps running,
 * as it does when a run ends normally.
 */
const runningShells = new Map<ChildProcess, () => void>();

/** Stop every command whose shell is still running. Returns how many. */
export function stopRunningShellCommands(): number {
  const stops = [...runningShells.values()];
  runningShells.clear();
  for (const stop of stops) stop();
  return stops.length;
}

/**
 * Whether /dev/null is still the null device (POSIX only; null elsewhere).
 * `rustc -o /dev/null` run as root writes a temporary file and renames it over
 * its output, which replaces the device with a regular file; every later
 * `> /dev/null` then writes into it, and a process without root cannot open
 * it at all. polyglot-rust-c was graded that way: apt's sandboxed user failed
 * on /dev/null, so the grader could not install its tools (Terminal-Bench,
 * 2026-12-08).
 */
function devNullIsDevice(): boolean | null {
  if (process.platform === 'win32') return null;
  try {
    return lstatSync('/dev/null').isCharacterDevice();
  } catch {
    return false;
  }
}

export const DEV_NULL_REPLACED_NOTICE =
  'This command replaced /dev/null with a regular file (rustc does this for `-o /dev/null` when run as root), which breaks every later command that writes to it. Restore it now: `rm -f /dev/null && mknod -m 666 /dev/null c 1 3`. To discard compiler output, write it to a file under /tmp instead.';

/** Run one command in a fresh shell. Never throws. */
export async function runShellCommand(opts: RunShellCommandOptions): Promise<ShellCommandResult> {
  const platform = opts.platform ?? process.platform;
  const timeoutMs = clampShellTimeout(opts.timeoutMs);
  const startedAt = Date.now();
  const stdoutRing = new OutputRingBuffer(OUTPUT_CAP_CHARS);
  const stderrRing = new OutputRingBuffer(OUTPUT_CAP_CHARS);
  const env = opts.env ?? agentShellEnv(process.env, platform);
  const shell = shellInvocation(opts.command, platform, resolveAgentShell(platform, env));

  if (opts.signal?.aborted) {
    return failed('The command was stopped before it started.', startedAt);
  }
  if (shell.scriptFile) {
    try {
      writeFileSync(shell.scriptFile.path, `${UTF8_BOM}${shell.scriptFile.text}`, 'utf8');
    } catch (err) {
      return failed(
        `Could not write the command to a script file: ${err instanceof Error ? err.message : String(err)}`,
        startedAt,
      );
    }
  }
  const removeScriptFile = () => {
    if (!shell.scriptFile) return;
    try {
      rmSync(shell.scriptFile.path, { force: true });
    } catch {
      // A temp file left behind is the OS's to clean.
    }
  };
  const devNullCheck = opts.devNullCheck ?? devNullIsDevice;
  const devNullBefore = devNullCheck();

  return await new Promise<ShellCommandResult>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell.command, shell.args, {
        cwd: opts.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        // Its own process group on POSIX, so a timeout takes everything the
        // command started with it; `taskkill /T` walks the tree on Windows.
        detached: platform !== 'win32',
        ...windowsHeadlessSpawnOptions(),
      });
    } catch (err) {
      removeScriptFile();
      resolve(failed(err instanceof Error ? err.message : String(err), startedAt));
      return;
    }

    let timedOut = false;
    let stopped: string | null = null;
    let settled = false;
    let keptAs: string | null = null;
    const combined = new CombinedOutput(OUTPUT_CAP_CHARS);
    let markEnded: (code: number) => void = () => {};
    const ended = new Promise<number>((resolveEnded) => {
      markEnded = resolveEnded;
    });
    const timeout = createAwakeTimeout(timeoutMs, { pollMs: Math.min(1_000, timeoutMs) });
    const stop = (reason: string) => {
      stopped ??= reason;
      killProcessTree(child);
    };
    const onAbort = () => stop('The command was stopped because the request was cancelled.');
    let quietFor: number | null = null;
    const keep = (): boolean => {
      const runId =
        opts.keepRunning?.({
          child,
          output: combined,
          startedAt,
          ended,
          stop: () => stop('The command was stopped.'),
        }) ?? null;
      if (!runId) return false;
      // It goes on without this call; the caller going away no longer stops it.
      keptAs = runId;
      opts.signal?.removeEventListener('abort', onAbort);
      void ended.then(removeScriptFile);
      finish(-1);
      return true;
    };
    const onTimeout = () => {
      if (settled || keep()) return;
      timedOut = true;
      killProcessTree(child);
    };
    timeout.signal.addEventListener('abort', onTimeout, { once: true });
    let lastOutputAt = Date.now();
    const quietMs = opts.keepRunning ? opts.quietReturnMs : undefined;
    const quietWatch =
      quietMs !== undefined && quietMs < timeoutMs
        ? setInterval(
            () => {
              if (settled || Date.now() - lastOutputAt < quietMs) return;
              quietFor = Date.now() - lastOutputAt;
              if (!keep()) quietFor = null;
            },
            Math.min(1_000, quietMs),
          )
        : null;
    quietWatch?.unref?.();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    runningShells.set(child, () => stop('The command was stopped because Gezel shut down.'));

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      lastOutputAt = Date.now();
      stdoutRing.append(text);
      combined.append(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      lastOutputAt = Date.now();
      stderrRing.append(text);
      combined.append(text);
    });

    const finish = (code: number, error?: string) => {
      if (settled) return;
      settled = true;
      if (quietWatch) clearInterval(quietWatch);
      timeout.signal.removeEventListener('abort', onTimeout);
      timeout.dispose();
      opts.signal?.removeEventListener('abort', onAbort);
      if (!keptAs) {
        child.stdout?.destroy();
        child.stderr?.destroy();
        removeScriptFile();
      }
      const stdout = stdoutRing.value();
      const stderr = stderrRing.value();
      const reason = keptAs
        ? `${
            quietFor !== null
              ? `The command has printed nothing for ${describeWait(Math.round(quietFor / 1_000) * 1_000)}: it may be waiting for input, or watching for changes, or just slow`
              : `The command is still running after ${describeWait(timeoutMs)}`
          }. It keeps running as "${keptAs}": read_command_output waits for it and shows what it prints next; stop_command stops it.`
        : timedOut
          ? `The command ran past its ${formatSeconds(timeoutMs)} limit and was stopped, with everything it started.`
          : (stopped ?? error);
      resolve({
        ok: code === 0 && !timedOut && !stopped && !error && !keptAs,
        code,
        stdout: stdout.text,
        stderr: stderr.text,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...(reason ? { error: reason } : {}),
        ...(keptAs ? { running: true as const, runId: keptAs } : {}),
        ...(devNullBefore === true && devNullCheck() === false
          ? { notice: DEV_NULL_REPLACED_NOTICE }
          : {}),
      });
    };

    child.once('error', (err) => {
      runningShells.delete(child);
      markEnded(-1);
      finish(-1, err.message);
    });
    // `exit` comes when the shell ends; `close` only once every holder of its
    // output pipes has, which a background server never does.
    child.once('exit', (code, signal) => {
      runningShells.delete(child);
      const exit = code ?? signalExitCode(signal);
      markEnded(exit);
      const grace = setTimeout(() => finish(exit), PIPE_GRACE_MS);
      grace.unref?.();
      child.once('close', () => {
        clearTimeout(grace);
        finish(exit);
      });
    });
  });
}

export interface RunAgentShellOptions {
  store: Store;
  projectId: string;
  command: string;
  /** A folder inside the workspace to start in; the workspace root by default. */
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  history?: HistoryManager;
  gezelId?: string;
  sessionId?: string;
  /** Receipt attribution, from the MCP server's env, never from model arguments. */
  taskRef?: string;
  stepId?: string;
  /** Start it and return at once; read it later with `read_command_output`. */
  background?: boolean;
}

export interface AgentShellOutcome extends Omit<ShellCommandResult, 'durationMs'> {
  durationMs?: number;
  /** The folder it ran in, relative to the workspace ('.' for the root). */
  cwd?: string;
}

/**
 * Run a gezel's shell command in its project's workspace, after the checks
 * every caller needs: the security level, the workspace's write contract, the
 * starting folder, and the egress tripwire. Throws `WorkspaceWriteDeniedError`
 * for a workspace gezels may not change, as the other workspace runners do.
 */
export async function runAgentShellCommand(opts: RunAgentShellOptions): Promise<AgentShellOutcome> {
  const config = await opts.store.readConfig();
  if (!resolveSecurityPolicy(config).allowAgentShell) return refusal(AGENT_SHELL_DISABLED);
  const gate = await opts.store.assertWorkspaceWritable(opts.projectId, { initiatedByGezel: true });
  if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);

  const cwd = await resolveShellCwd(gate.workspaceDir, opts.cwd);
  if (!cwd.ok) return refusal(cwd.error);

  const indicators = findEgressIndicatorsInValue(opts.command);
  if (indicators.length > 0) {
    const entry = toolCallBlockedHistoryEntry({
      tool: 'run_command',
      surface: 'gezel-tool',
      indicators,
      projectId: opts.projectId,
      ...(opts.gezelId ? { gezelId: opts.gezelId } : {}),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    });
    log.warn(`${entry.summary} (project ${opts.projectId})`);
    await opts.history?.log(entry).catch(() => undefined);
    return refusal(egressIndicatorRefusal(indicators));
  }
  const stopRefusal = processStopRefusal(opts.command);
  if (stopRefusal) {
    log.warn(
      `Blocked a run_command call that stops a program by name (project ${opts.projectId}): ${oneLine(opts.command, 120)}`,
    );
    return refusal(stopRefusal);
  }

  const shownCwd = relative(gate.workspaceDir, cwd.dir).split('\\').join('/') || '.';
  const sessionId = opts.sessionId;
  const roomForRun = !sessionId || liveCommandRuns(sessionId) < COMMAND_RUNS_PER_SESSION;
  if (opts.background) {
    if (!sessionId)
      return refusal('Only a gezel conversation can start a command in the background.');
    if (!roomForRun) return refusal(TOO_MANY_RUNS);
    const started = startBackgroundShellCommand({
      command: withoutTrailingAmpersand(opts.command),
      cwd: cwd.dir,
      shownCwd,
      sessionId,
      projectId: opts.projectId,
    });
    if ('error' in started) return refusal(started.error);
    await logShellReceipt(opts, shownCwd, { ...started.result, durationMs: 0 });
    return { ...started.result, cwd: shownCwd };
  }

  const res = await runShellCommand({
    command: opts.command,
    cwd: cwd.dir,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(sessionId && roomForRun
      ? {
          keepRunning: (live: LiveShellCommand) =>
            keepWaitedOutCommand(live, {
              command: opts.command,
              shownCwd,
              sessionId,
              projectId: opts.projectId,
            }),
          // A wait the model named is its own; otherwise a silent command
          // comes back early, still running.
          ...(opts.timeoutMs ? {} : { quietReturnMs: SHELL_QUIET_RETURN_MS }),
        }
      : {}),
  });
  log.debug(
    `${opts.projectId}: ran a command (exit ${res.code}, ${res.durationMs}ms${res.timedOut ? ', timed out' : ''})`,
  );
  await logShellReceipt(opts, shownCwd, res);
  return { ...res, cwd: shownCwd };
}

const TOO_MANY_RUNS = `This conversation already has ${COMMAND_RUNS_PER_SESSION} commands running. Stop one with stop_command before starting another.`;

/** Written first in a script file, so Windows PowerShell 5.1 reads it as UTF-8. */
const UTF8_BOM = String.fromCharCode(0xfeff);

let runCounter = 0;
function newRunId(): string {
  runCounter += 1;
  return `cmd-${Date.now().toString(36)}-${runCounter}`;
}

/**
 * Start a command and return at once (`run_command` with `background`). Its
 * output goes to a log file, not a pipe to Gezel, so it keeps running and
 * keeps its output if Gezel stops first: a server started this way is still
 * serving after the run, as one started with `&` is. Not stopped at shutdown.
 */
export function startBackgroundShellCommand(input: {
  command: string;
  cwd: string;
  shownCwd: string;
  sessionId: string;
  projectId: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string>;
}): { result: ShellCommandResult } | { error: string } {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? agentShellEnv(process.env, platform);
  const shell = shellInvocation(input.command, platform, resolveAgentShell(platform, env));
  const id = newRunId();
  const logDir = join(tmpdir(), 'gezel-command-logs');
  const logPath = join(logDir, `${id}.log`);
  let fd: number;
  try {
    mkdirSync(logDir, { recursive: true });
    if (shell.scriptFile) {
      writeFileSync(shell.scriptFile.path, `${UTF8_BOM}${shell.scriptFile.text}`, 'utf8');
    }
    fd = openSync(logPath, 'a');
  } catch (err) {
    return {
      error: `Could not start the command: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let child: ChildProcess;
  try {
    child = spawn(shell.command, shell.args, {
      cwd: input.cwd,
      stdio: ['ignore', fd, fd],
      env,
      detached: platform !== 'win32',
      ...windowsHeadlessSpawnOptions(),
    });
  } catch (err) {
    return {
      error: `Could not start the command: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    closeSync(fd);
  }
  child.unref();
  const removeScriptFile = () => {
    if (shell.scriptFile) rmSync(shell.scriptFile.path, { force: true });
  };
  const run: CommandRun = {
    id,
    sessionId: input.sessionId,
    projectId: input.projectId,
    command: input.command,
    cwd: input.shownCwd,
    startedAt: Date.now(),
    background: true,
    logPath,
    read: (offset, maxChars) => readLogSince(logPath, offset, maxChars),
    cursor: 0,
    exit: null,
    ended: Promise.resolve(),
    stop: () => killProcessTree(child),
  };
  run.ended = new Promise<void>((resolve) => {
    const end = (code: number) => {
      run.exit ??= { code, endedAt: Date.now() };
      try {
        removeScriptFile();
      } catch {
        // A temp file left behind is the OS's to clean.
      }
      resolve();
    };
    child.once('exit', (code, signal) => end(code ?? signalExitCode(signal)));
    child.once('error', () => end(-1));
  });
  registerCommandRun(run);
  return {
    result: {
      ok: true,
      code: 0,
      stdout: '',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false,
      durationMs: 0,
      running: true,
      runId: id,
      notice: `Started in the background as "${id}". read_command_output shows what it prints and whether it has finished; stop_command stops it. Unless stopped, it keeps running after this conversation ends.`,
    },
  };
}

/** Keep a command its call stopped waiting for, under this conversation. */
function keepWaitedOutCommand(
  live: LiveShellCommand,
  meta: { command: string; shownCwd: string; sessionId: string; projectId: string },
): string {
  const id = newRunId();
  const run: CommandRun = {
    id,
    sessionId: meta.sessionId,
    projectId: meta.projectId,
    command: meta.command,
    cwd: meta.shownCwd,
    startedAt: live.startedAt,
    background: false,
    read: (offset, maxChars) => live.output.since(offset, maxChars),
    // The call that stopped waiting returned everything printed so far.
    cursor: live.output.total,
    exit: null,
    ended: Promise.resolve(),
    stop: live.stop,
  };
  // A command kept this way was not asked to outlive its conversation, as a
  // background one is: a watcher nobody reads again stops after an hour
  // awake, and at shutdown with the other running shells.
  const cap = createAwakeTimeout(KEPT_RUN_MAX_MS, { pollMs: 30_000 });
  cap.signal.addEventListener('abort', () => live.stop(), { once: true });
  run.ended = live.ended.then((code) => {
    cap.dispose();
    run.exit = { code, endedAt: Date.now() };
  });
  registerCommandRun(run);
  return id;
}

/** The longest a command kept after its wait ran out may go on. */
const KEPT_RUN_MAX_MS = 60 * 60_000;

/**
 * A background command with a trailing `&` of its own is backgrounded twice.
 * In bash the shell then exits at once and the run reads as finished while
 * the real process goes on untracked; in PowerShell 7 `&` starts a job that
 * dies with the shell, so a server started that way was gone the moment it
 * started (Qwen 3.5 9B, Windows, 2026-12-09). The run is already in the
 * background, so the `&` goes. `&&` stays.
 */
export function withoutTrailingAmpersand(command: string): string {
  return command.replace(/(?<!&)\s*&\s*$/, '');
}

/**
 * Why a session may not have a shell in this project, or null. The chat
 * manager decides the same when it wires the tool (`sessionShell` in
 * `buildSessionOpts`); the route asks again because a session token can call
 * it without the tool.
 */
export async function sessionShellRefusal(input: {
  store: Store;
  session: ChatSession | null;
  project: Project | null;
}): Promise<string | null> {
  const { session, project } = input;
  if (!session || !project || session.projectId !== project.id) {
    return 'Shell commands run only for a gezel conversation in this project.';
  }
  if (session.visitorAccess) return 'A visitor conversation may not run shell commands.';
  if (session.reviewFocus) {
    return 'This conversation is a read-only review, so it may not run shell commands.';
  }
  if (project.storageScope === 'machine-shared') {
    return 'Projects shared by everyone on this computer may not run shell commands.';
  }
  const ref = session.taskRef ? parseTaskRef(session.taskRef) : null;
  if (ref) {
    const task = await input.store.readTask(ref.projectId, ref.num).catch(() => null);
    if (task?.diffpackId) {
      return 'This task drafts a change proposal and may not change the workspace, so it may not run shell commands.';
    }
  }
  return null;
}

/** The environment of a gezel's shell: a CLI agent's, plus no pagers or prompts. */
export function agentShellEnv(
  src: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env = agentCliEnv(src, []);
  env.PATH = shellPath(env.PATH ?? env.Path ?? '', src, platform);
  if (platform === 'win32' && env.Path !== undefined) delete env.Path;
  env.PAGER = 'cat';
  env.GIT_PAGER = 'cat';
  env.GIT_TERMINAL_PROMPT = '0';
  if (platform === 'linux') env.DEBIAN_FRONTEND = 'noninteractive';
  return env;
}

/**
 * The person's PATH, then what a daemon started outside a login shell would
 * miss: the bundled Node, and on macOS the Homebrew folders a packaged app's
 * minimal PATH leaves out. Appended, so the person's own tools win.
 */
function shellPath(current: string, src: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const sep = platform === 'win32' ? ';' : delimiter;
  const parts = current.split(sep).filter(Boolean);
  const extra: string[] = [];
  if (src.GEZEL_NODE_PATH) extra.push(dirname(src.GEZEL_NODE_PATH));
  if (platform === 'darwin') extra.push('/opt/homebrew/bin', '/usr/local/bin');
  for (const dir of extra) {
    if (!parts.includes(dir) && existsSync(dir)) parts.push(dir);
  }
  return parts.join(sep);
}

/**
 * Which shell runs a gezel's commands. The tool's description names it,
 * because what a command may contain depends on it: Windows PowerShell 5.1
 * has no `&&` or `||`, which PowerShell 7 and bash do.
 */
export type AgentShellKind = 'bash' | 'sh' | 'pwsh' | 'powershell';

export interface AgentShell {
  kind: AgentShellKind;
  /** The program to start: a full path, or a name found on PATH. */
  command: string;
}

const resolvedShells = new Map<string, AgentShell>();

/**
 * The shell for this platform: bash (else sh) on POSIX; on Windows,
 * PowerShell 7 when it is installed, else Windows PowerShell 5.1, which every
 * Windows has. Looked up once per PATH.
 */
export function resolveAgentShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv | Record<string, string> = process.env,
): AgentShell {
  if (platform !== 'win32') {
    return existsSync('/bin/bash')
      ? { kind: 'bash', command: '/bin/bash' }
      : { kind: 'sh', command: '/bin/sh' };
  }
  const path = env.PATH ?? env.Path ?? '';
  const key = `${path}\0${env.ProgramFiles ?? ''}`;
  const cached = resolvedShells.get(key);
  if (cached) return cached;
  const candidates = path
    .split(';')
    .filter(Boolean)
    .map((dir) => winPath.join(dir, 'pwsh.exe'));
  if (env.ProgramFiles)
    candidates.push(winPath.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'));
  const pwsh = candidates.find(isPresent);
  const shell: AgentShell = pwsh
    ? { kind: 'pwsh', command: pwsh }
    : { kind: 'powershell', command: 'powershell.exe' };
  resolvedShells.set(key, shell);
  return shell;
}

/**
 * `lstat`, not `existsSync`: a Microsoft Store install puts `pwsh.exe` on
 * PATH as an app execution alias, which `stat` refuses (EACCES) although
 * Windows starts it.
 */
function isPresent(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * The longest base64 `-EncodedCommand` Gezel passes on a command line. Windows
 * limits a command line to 32,767 characters, and the encoding takes about
 * 2.7 of them per character of script, so a script of more than about 11,000
 * characters goes through a file instead.
 */
const WINDOWS_ENCODED_COMMAND_MAX = 30_000;

export interface ShellInvocation {
  command: string;
  args: string[];
  /** A script the caller writes before starting the shell and removes after. */
  scriptFile?: { path: string; text: string };
}

/** The shell and its arguments for one command. */
export function shellInvocation(
  command: string,
  platform: NodeJS.Platform = process.platform,
  shell: AgentShell = resolveAgentShell(platform),
  tempDir: string = tmpdir(),
): ShellInvocation {
  if (platform === 'win32') {
    // A script block passed whole, so no quoting rule of cmd.exe or
    // PowerShell's own command line ever applies to it. The tail makes a
    // failed last command fail the run, as it would in bash.
    const script = [
      "$ProgressPreference = 'SilentlyContinue'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      command,
      'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }',
    ].join('\n');
    const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    if (encoded.length <= WINDOWS_ENCODED_COMMAND_MAX) {
      return { command: shell.command, args: [...flags, '-EncodedCommand', encoded] };
    }
    const path = join(tempDir, `gezel-command-${randomUUID()}.ps1`);
    return {
      command: shell.command,
      args: [...flags, '-File', path],
      scriptFile: { path, text: script },
    };
  }
  return { command: shell.command, args: ['-c', command] };
}

export function clampShellTimeout(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return SHELL_DEFAULT_TIMEOUT_MS;
  return Math.min(SHELL_MAX_TIMEOUT_MS, Math.max(SHELL_MIN_TIMEOUT_MS, Math.floor(raw)));
}

async function resolveShellCwd(
  workspaceDir: string,
  cwd: string | undefined,
): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
  const rel = (cwd ?? '').trim();
  if (rel === '' || rel === '.') return { ok: true, dir: workspaceDir };
  const full = safeJoin(workspaceDir, rel);
  if (!full || !(await realpathContained(workspaceDir, full))) {
    return {
      ok: false,
      error: `cwd "${rel}" is not a folder inside the project workspace. Give a path relative to the workspace root, or cd inside the command.`,
    };
  }
  const info = await stat(full).catch(() => null);
  if (!info?.isDirectory()) {
    return { ok: false, error: `cwd "${rel}" is not an existing folder in the workspace.` };
  }
  return { ok: true, dir: full };
}

async function logShellReceipt(
  opts: RunAgentShellOptions,
  cwd: string,
  res: ShellCommandResult,
): Promise<void> {
  if (!opts.history) return;
  const shown = oneLine(opts.command, 80);
  const summary = res.running
    ? opts.background
      ? `Started in the background: \`${shown}\``
      : `Still running: \`${shown}\``
    : res.ok
      ? `Ran \`${shown}\` (exit ${res.code}, ${Math.round(res.durationMs)}ms)`
      : res.timedOut
        ? `Timed out: \`${shown}\``
        : `Failed: \`${shown}\` (exit ${res.code})`;
  await opts.history
    .log({
      kind: 'workspace.command.run',
      projectId: opts.projectId,
      ...(opts.gezelId ? { gezelId: opts.gezelId } : {}),
      summary,
      details: {
        command: opts.command.slice(0, RECEIPT_COMMAND_CHARS),
        cwd,
        exitCode: res.code,
        durationMs: res.durationMs,
        timedOut: res.timedOut,
        ...(res.runId ? { runId: res.runId, stillRunning: true } : {}),
        ...(opts.taskRef ? { taskRef: opts.taskRef } : {}),
        ...(opts.stepId ? { stepId: opts.stepId } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(res.stdout ? { stdoutTail: res.stdout.slice(-RECEIPT_TAIL_CHARS) } : {}),
        ...(res.stderr ? { stderrTail: res.stderr.slice(-RECEIPT_TAIL_CHARS) } : {}),
      },
    })
    .catch(() => undefined);
}

function refusal(message: string): AgentShellOutcome {
  return {
    ok: false,
    code: -1,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    timedOut: false,
    error: message,
  };
}

function failed(message: string, startedAt: number): ShellCommandResult {
  return { ...refusal(message), durationMs: Date.now() - startedAt } as ShellCommandResult;
}

/** A shell reports death by signal N as exit 128 + N. */
function signalExitCode(signal: NodeJS.Signals | null): number {
  if (!signal) return -1;
  const n = (osConstants.signals as Record<string, number>)[signal];
  return typeof n === 'number' ? 128 + n : -1;
}

function formatSeconds(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000}-minute` : `${Math.round(ms / 1000)}-second`;
}

function describeWait(ms: number): string {
  if (ms % 60_000 === 0) return ms === 60_000 ? 'a minute' : `${ms / 60_000} minutes`;
  return `${Math.round(ms / 1000)} seconds`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
