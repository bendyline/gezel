import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SandboxLimit, SandboxLimits } from './limits.js';
import { LINUX_LIMIT_EXITS, linuxHelper, linuxHelperArgs } from './linux.js';
import { SANDBOX_EXEC, macPolicy } from './macos.js';
import type { PreparedRun } from './options.js';
import { folderBytes, listProcesses, treeOf } from './watch.js';

/** What confined a run. */
export type SandboxBoundary = 'macos-seatbelt' | 'linux-landlock';

interface Output {
  /** What the program printed, up to its limit, as UTF-8. */
  stdout: string;
  stderr: string;
  durationMs: number;
  boundary: SandboxBoundary;
}

export type SandboxResult =
  /** The program ended by itself. */
  | ({ outcome: 'exited'; exitCode: number | null; signal: NodeJS.Signals | null } & Output)
  /**
   * The run was stopped: it passed a limit, the caller cancelled it, or it could
   * no longer be measured, so that its limits could not be kept.
   */
  | ({ outcome: 'stopped'; limit: StopReason } & Output)
  /** The run did not start: the sandbox is missing, or the options are not valid. */
  | { outcome: 'refused'; reason: string };

export type StopReason = SandboxLimit | 'cancelled' | 'unmeasured';

/** How often memory, processor time and the write folder are measured. */
const WATCH_INTERVAL_MS = 250;
/** Measurements in a row that may fail before the run is stopped. */
const MAX_MISSED_MEASUREMENTS = 4;

/** Run a checked run. The caller has made sure that this computer can confine it. */
export async function runPrepared(
  run: PreparedRun,
  hidden: readonly string[],
  signal?: AbortSignal,
): Promise<SandboxResult> {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-')));
  try {
    const home = join(scratch, 'home');
    const temp = join(scratch, 'tmp');
    await mkdir(home);
    await mkdir(temp);
    const env: Record<string, string> = {
      PATH: '/usr/bin:/bin',
      ...run.env,
      HOME: home,
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
    };
    const launch = await launchFor(run, scratch, hidden);
    if (!launch) return { outcome: 'refused', reason: 'No sandbox is set up on this computer.' };
    return await supervise(launch.command, launch.args, {
      cwd: run.cwd,
      env,
      limits: run.limits,
      write: run.write,
      signal,
      boundary: launch.boundary,
      limitExits: launch.limitExits,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

interface Launch {
  command: string;
  args: string[];
  boundary: SandboxBoundary;
  /** Exit codes that mean the kernel stopped the program at a limit. */
  limitExits?: Readonly<Record<number, SandboxLimit>>;
}

/** The command that starts the program inside this platform's sandbox. */
async function launchFor(
  run: PreparedRun,
  scratch: string,
  hidden: readonly string[],
): Promise<Launch | undefined> {
  if (process.platform === 'darwin') {
    const policy = macPolicy({ ...run, scratch, hidden });
    return {
      command: SANDBOX_EXEC,
      args: ['-p', policy, run.program, ...run.args],
      boundary: 'macos-seatbelt',
    };
  }
  const helper = linuxHelper();
  if (process.platform === 'linux' && helper) {
    return {
      command: helper,
      args: await linuxHelperArgs({ ...run, scratch }),
      boundary: 'linux-landlock',
      limitExits: LINUX_LIMIT_EXITS,
    };
  }
  return undefined;
}

interface Supervision {
  cwd: string;
  env: Record<string, string>;
  limits: SandboxLimits;
  write: string;
  signal?: AbortSignal;
  boundary: SandboxBoundary;
  limitExits?: Readonly<Record<number, SandboxLimit>>;
}

function supervise(command: string, args: string[], ctx: Supervision): Promise<SandboxResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const output = (stdout: Capture, stderr: Capture): Output => ({
      stdout: stdout.text(),
      stderr: stderr.text(),
      durationMs: Date.now() - started,
      boundary: ctx.boundary,
    });
    const stdout = new Capture(ctx.limits.stdoutBytes);
    const stderr = new Capture(ctx.limits.stderrBytes);
    if (ctx.signal?.aborted) {
      resolve({ outcome: 'stopped', limit: 'cancelled', ...output(stdout, stderr) });
      return;
    }

    // Its own process group, so that the whole run can be ended at once.
    const child = spawn(command, args, {
      cwd: ctx.cwd,
      env: ctx.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stopped: StopReason | undefined;
    let ended = false;
    let exited = false;
    let missed = 0;
    const root = child.pid;
    // Every process measured in the run. One that left the process group is
    // found again when the run ends, even after its parent is gone.
    const seen = new Set<number>();
    const stop = (limit: StopReason) => {
      if (stopped || ended) return;
      stopped = limit;
      if (root !== undefined) void endTree(root, seen);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (!stdout.add(chunk)) stop('stdoutBytes');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!stderr.add(chunk)) stop('stderrBytes');
    });
    const wall = setTimeout(() => stop('wallMs'), ctx.limits.wallMs);
    const cancel = () => stop('cancelled');
    ctx.signal?.addEventListener('abort', cancel, { once: true });

    let measuring = false;
    const watch = setInterval(() => {
      if (measuring || stopped || exited || root === undefined) return;
      measuring = true;
      void measure(root, ctx, seen)
        .then((over) => {
          // A limit that cannot be measured cannot be kept.
          missed = over === 'unmeasured' ? missed + 1 : 0;
          if (over === 'unmeasured') {
            if (missed >= MAX_MISSED_MEASUREMENTS && !exited) stop('unmeasured');
          } else if (over) stop(over);
        })
        .finally(() => {
          measuring = false;
        });
    }, WATCH_INTERVAL_MS);

    const finish = (result: SandboxResult) => {
      clearTimeout(wall);
      clearInterval(watch);
      ctx.signal?.removeEventListener('abort', cancel);
      resolve(result);
    };
    child.once('error', (error) => {
      ended = true;
      finish({ outcome: 'refused', reason: `The sandbox could not start: ${error.message}` });
    });
    // The run ends with its program: whatever it started ends too.
    child.once('exit', () => {
      exited = true;
      if (root !== undefined) void endTree(root, seen);
    });
    child.once('close', (exitCode, exitSignal) => {
      ended = true;
      const finished = root === undefined ? Promise.resolve() : endTree(root, seen);
      // The kernel's own limit stopped it before a measurement did.
      if (!stopped && exitCode !== null) stopped = ctx.limitExits?.[exitCode];
      void finished
        .then(async () => {
          // A program can write past its limit between two measurements, and end.
          if (!stopped && (await folderBytes(ctx.write)) > ctx.limits.writeBytes) {
            stopped = 'writeBytes';
          }
        })
        .then(() => {
          finish(
            stopped
              ? { outcome: 'stopped', limit: stopped, ...output(stdout, stderr) }
              : { outcome: 'exited', exitCode, signal: exitSignal, ...output(stdout, stderr) },
          );
        });
    });
  });
}

async function measure(
  root: number,
  ctx: Supervision,
  seen: Set<number>,
): Promise<SandboxLimit | 'unmeasured' | undefined> {
  const rows = await listProcesses();
  if (!rows.some((row) => row.pid === root)) return 'unmeasured';
  const tree = treeOf(rows, root);
  let memory = 0;
  let cpu = 0;
  for (const row of tree) {
    seen.add(row.pid);
    memory += row.rssBytes;
    cpu += row.cpuMs;
  }
  if (memory > ctx.limits.memoryBytes) return 'memoryBytes';
  if (cpu > ctx.limits.cpuMs) return 'cpuMs';
  if ((await folderBytes(ctx.write)) > ctx.limits.writeBytes) return 'writeBytes';
  return undefined;
}

/**
 * Kill the run's process group, whatever descends from its first process, and
 * every process that was measured in the run and is still there.
 */
async function endTree(root: number, seen: ReadonlySet<number>): Promise<void> {
  kill(-root);
  const rows = await listProcesses();
  for (const row of treeOf(rows, root)) kill(row.pid);
  for (const row of rows) if (seen.has(row.pid) && row.pid !== process.pid) kill(row.pid);
}

function kill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Gone already.
  }
}

/** Collects output up to a limit, and says when it was passed. */
class Capture {
  readonly #chunks: Buffer[] = [];
  #bytes = 0;
  constructor(readonly limit: number) {}

  /** False once the output passed the limit. What fits is kept. */
  add(chunk: Buffer): boolean {
    const room = this.limit - this.#bytes;
    if (room > 0) this.#chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
    this.#bytes += chunk.length;
    return this.#bytes <= this.limit;
  }

  text(): string {
    return Buffer.concat(this.#chunks).toString('utf8');
  }
}
