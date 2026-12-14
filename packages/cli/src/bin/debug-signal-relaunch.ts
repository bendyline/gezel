import { spawn } from 'node:child_process';

/** Same flag as core's `DISABLE_DEBUG_SIGNAL_FLAG`; this module stays import-free. */
const DISABLE_DEBUG_SIGNAL_FLAG = '--disable-sigusr1';

/** Set on the relaunched child, so it can never relaunch again. */
const RELAUNCHED_ENV = 'GEZEL_CLI_DEBUG_SIGNAL_RELAUNCH';

interface LaunchingProcess {
  platform: NodeJS.Platform;
  argv: readonly string[];
  execArgv: readonly string[];
  env: NodeJS.ProcessEnv;
  allowedNodeEnvironmentFlags?: ReadonlySet<string>;
}

/** Root options that take a value, so the word after them is not the command. */
const ROOT_VALUE_OPTIONS = new Set(['--connect', '--token', '--home']);
/** Root options whose value is optional: commander takes the next word unless it is a flag. */
const ROOT_OPTIONAL_VALUE_OPTIONS = new Set(['--project']);

/**
 * Whether these command-line arguments name a command that can host the
 * service in this process when none is running: `run`, `doctor`, `native list`
 * and `native status` (`connectForRun` in connection.ts). Every other command
 * spawns its daemon with the flag already, or starts none.
 */
export function hostsServiceInProcess(args: readonly string[]): boolean {
  const words: string[] = [];
  for (let i = 0; i < args.length && words.length < 2; i++) {
    const arg = args[i] as string;
    if (arg === '--') break;
    if (arg.startsWith('-')) {
      if (ROOT_VALUE_OPTIONS.has(arg)) i++;
      else if (ROOT_OPTIONAL_VALUE_OPTIONS.has(arg) && !args[i + 1]?.startsWith('-')) i++;
      continue;
    }
    words.push(arg);
  }
  const [command, sub] = words;
  if (command === 'run' || command === 'doctor') return true;
  return command === 'native' && (sub === 'list' || sub === 'status');
}

/**
 * Whether the CLI must start again under `--disable-sigusr1` before it loads.
 *
 * WHY: with no service running, `gezel run` and the diagnostics host the
 * service in this process. Without the flag any process of the account, a
 * sandboxed script included, can open that service's inspector with
 * `process._debugProcess(pid)` and run code inside it. On macOS and Linux the
 * service takes SIGUSR1 with a listener instead; Windows has no such remedy,
 * and every cold run logged "started without --disable-sigusr1" (2026-12-11
 * and 2026-12-13 npm ship audits). The flag must be on the command line, so
 * the launcher starts Node again with it, for those commands only: a second
 * Node costs about 260 ms on Windows, too much for every `gezel status`.
 */
export function needsDebugSignalRelaunch(proc: LaunchingProcess = process): boolean {
  if (proc.platform !== 'win32') return false;
  if (proc.env[RELAUNCHED_ENV] === '1') return false;
  if (!hostsServiceInProcess(proc.argv.slice(2))) return false;
  const args = [...proc.execArgv, ...(proc.env.NODE_OPTIONS?.split(/\s+/) ?? [])];
  if (args.includes(DISABLE_DEBUG_SIGNAL_FLAG)) return false;
  // Someone debugging the CLI on purpose already has an inspector open.
  if (args.some((arg) => /^--inspect(?:-brk|-wait)?(?:=|$)/.test(arg))) return false;
  // Node before 22.14 refuses the flag outright; the version check stops those first.
  return proc.allowedNodeEnvironmentFlags?.has(DISABLE_DEBUG_SIGNAL_FLAG) === true;
}

/** The command line for the relaunched child: the flag, then everything this process got. */
export function relaunchArgs(proc: Pick<NodeJS.Process, 'execArgv' | 'argv'> = process): string[] {
  return [DISABLE_DEBUG_SIGNAL_FLAG, ...proc.execArgv, ...proc.argv.slice(1)];
}

/**
 * Run this command again in a child that has the flag, with the same streams,
 * and take its exit code. Resolves false when the child could not be started,
 * so the caller runs the command here rather than not at all.
 */
export function relaunchWithDebugSignalLock(): Promise<boolean> {
  return new Promise((resolve) => {
    // Ctrl+C reaches every process attached to the console. The child owns the
    // cleanup (it may be stopping an in-process service), so this one waits.
    const keepWaiting = () => {};
    process.on('SIGINT', keepWaiting);
    process.on('SIGBREAK', keepWaiting);
    const settle = (relaunched: boolean) => {
      process.off('SIGINT', keepWaiting);
      process.off('SIGBREAK', keepWaiting);
      resolve(relaunched);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, relaunchArgs(), {
        stdio: 'inherit',
        env: { ...process.env, [RELAUNCHED_ENV]: '1' },
      });
    } catch {
      settle(false);
      return;
    }
    let started = false;
    child.once('spawn', () => {
      started = true;
    });
    child.once('error', () => {
      if (!started) settle(false);
    });
    child.once('exit', (code, signal) => {
      process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
      settle(true);
    });
  });
}
