import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { constants as osConstants } from 'node:os';
import { delimiter, dirname, relative } from 'node:path';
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
import { WorkspaceWriteDeniedError } from './errors.js';

/**
 * `run_command`: a gezel's own shell (ADR 0039). It runs as the person, with
 * the network, outside the script sandbox, which is what "Unrestricted" says
 * and why it exists only there (`allowAgentShell`, the same switch that lets
 * Claude Code and Codex keep their own shells). The fences that remain are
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
  'Gezels may run shell commands only at the Unrestricted security level (Settings → Security & compliance). Do not retry; use the other tools you have, or tell the person which command you need run.';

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
  /** For tests: the platform whose shell to use. */
  platform?: NodeJS.Platform;
  /** For tests: whether /dev/null is still the null device. */
  devNullCheck?: () => boolean | null;
}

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
  const shell = shellInvocation(opts.command, platform);
  const env = opts.env ?? agentShellEnv(process.env, platform);

  if (opts.signal?.aborted) {
    return failed('The command was stopped before it started.', startedAt);
  }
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
      resolve(failed(err instanceof Error ? err.message : String(err), startedAt));
      return;
    }

    let timedOut = false;
    let stopped: string | null = null;
    let settled = false;
    const timeout = createAwakeTimeout(timeoutMs, { pollMs: Math.min(1_000, timeoutMs) });
    const onTimeout = () => {
      timedOut = true;
      killProcessTree(child);
    };
    const stop = (reason: string) => {
      stopped ??= reason;
      killProcessTree(child);
    };
    const onAbort = () => stop('The command was stopped because the request was cancelled.');
    timeout.signal.addEventListener('abort', onTimeout, { once: true });
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    runningShells.set(child, () => stop('The command was stopped because Gezel shut down.'));

    child.stdout?.on('data', (chunk: Buffer) => stdoutRing.append(chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => stderrRing.append(chunk.toString('utf8')));

    const finish = (code: number, error?: string) => {
      if (settled) return;
      settled = true;
      timeout.signal.removeEventListener('abort', onTimeout);
      timeout.dispose();
      opts.signal?.removeEventListener('abort', onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const stdout = stdoutRing.value();
      const stderr = stderrRing.value();
      const reason = timedOut
        ? `The command ran past its ${formatSeconds(timeoutMs)} limit and was stopped, with everything it started.`
        : (stopped ?? error);
      resolve({
        ok: code === 0 && !timedOut && !stopped && !error,
        code,
        stdout: stdout.text,
        stderr: stderr.text,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...(reason ? { error: reason } : {}),
        ...(devNullBefore === true && devNullCheck() === false
          ? { notice: DEV_NULL_REPLACED_NOTICE }
          : {}),
      });
    };

    child.once('error', (err) => {
      runningShells.delete(child);
      finish(-1, err.message);
    });
    // `exit` comes when the shell ends; `close` only once every holder of its
    // output pipes has, which a background server never does.
    child.once('exit', (code, signal) => {
      runningShells.delete(child);
      const exit = code ?? signalExitCode(signal);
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

  const res = await runShellCommand({
    command: opts.command,
    cwd: cwd.dir,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const shownCwd = relative(gate.workspaceDir, cwd.dir).split('\\').join('/') || '.';
  log.debug(
    `${opts.projectId}: ran a command (exit ${res.code}, ${res.durationMs}ms${res.timedOut ? ', timed out' : ''})`,
  );
  await logShellReceipt(opts, shownCwd, res);
  return { ...res, cwd: shownCwd };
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

/** The shell and its arguments for one command. */
export function shellInvocation(
  command: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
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
    return {
      command: 'powershell.exe',
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
    };
  }
  return { command: existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', args: ['-c', command] };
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
  const summary = res.ok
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

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
