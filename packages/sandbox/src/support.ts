import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  REQUIRED_HELPER_FEATURES,
  linuxHelper,
  linuxHiddenRoots,
  setLinuxHelper,
} from './linux.js';
import { SANDBOX_EXEC, macHiddenRoots } from './macos.js';
import { prepareRun } from './options.js';
import { type SandboxBoundary, type SandboxResult, runPrepared } from './run.js';

export type SandboxSupport =
  | { supported: true; boundary: SandboxBoundary }
  | { supported: false; reason: string };

const PLATFORM_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Windows',
};

/** Folders that no run may read, or allow whole, on this platform. */
export async function hiddenRoots(): Promise<string[]> {
  if (process.platform === 'darwin') return await macHiddenRoots();
  if (process.platform === 'linux') return await linuxHiddenRoots();
  return [];
}

export interface SandboxConfiguration {
  /**
   * The `gezel-sandbox` helper, by absolute path. Linux needs it: without it,
   * every run is refused. The app ships it, so the app says where it is.
   */
  linuxHelper?: string;
}

let support: Promise<SandboxSupport> | undefined;

/** Say where the sandbox's parts are. The next `sandboxSupport` call proves them again. */
export function configureSandbox(configuration: SandboxConfiguration): void {
  setLinuxHelper(configuration.linuxHelper);
  support = undefined;
}

/**
 * Whether this computer can confine a program, and why not when it cannot. The
 * first call proves it: programs in the sandbox must fail to read a hidden
 * file, to write to a read folder and to reach a port on this computer. The
 * answer is kept for the life of the process.
 */
export function sandboxSupport(): Promise<SandboxSupport> {
  support ??= detect();
  return support;
}

async function detect(): Promise<SandboxSupport> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    const name = PLATFORM_NAMES[process.platform] ?? process.platform;
    return unsupported(`Programs cannot run in the sandbox on ${name} yet.`);
  }
  try {
    return process.platform === 'darwin' ? await probeMac() : await probeLinux();
  } catch (error) {
    return unsupported(`The sandbox could not be tested: ${(error as Error).message}`);
  }
}

function unsupported(reason: string): SandboxSupport {
  return { supported: false, reason };
}

const CAT = '/bin/cat';
const TOUCH = '/usr/bin/touch';
const NC = '/usr/bin/nc';

async function probeMac(): Promise<SandboxSupport> {
  for (const program of [SANDBOX_EXEC, CAT, TOUCH, NC]) {
    if (!(await runnable(program))) {
      return unsupported(`${program} is missing, so the sandbox cannot be used or tested.`);
    }
  }
  return await probeFiles(CAT, TOUCH, macHiddenRoots, 'macos-seatbelt', true);
}

async function probeLinux(): Promise<SandboxSupport> {
  const helper = linuxHelper();
  if (!helper) {
    return unsupported(
      'Programs cannot run in the sandbox on Linux until the app says where gezel-sandbox is.',
    );
  }
  if (!isAbsolute(helper) || !(await runnable(helper))) {
    return unsupported(`The sandbox helper ${helper} is missing or cannot be run.`);
  }
  const features = await runHelper(helper, ['--features']);
  const has = new Set(features.stdout.split('\n'));
  const missing = REQUIRED_HELPER_FEATURES.filter((feature) => !has.has(feature));
  if (features.code !== 0 || missing.length > 0) {
    return unsupported(
      `The sandbox helper is too old: it lacks ${missing.join(', ') || 'its feature list'}.`,
    );
  }
  // The helper proves each rule from inside it: that this kernel enforces it.
  const test = await runHelper(helper, ['--self-test']);
  if (test.code !== 0 || !test.stdout.includes('gezel-sandbox: ok')) {
    const why = test.stderr.trim().split('\n').slice(0, 4).join(' ');
    return unsupported(`This computer cannot enforce the sandbox's rules. ${why}`.trim());
  }
  const cat = await firstRunnable(['/usr/bin/cat', '/bin/cat']);
  const touch = await firstRunnable(['/usr/bin/touch', '/bin/touch']);
  if (!cat || !touch)
    return unsupported('cat or touch is missing, so the sandbox cannot be tested.');
  return await probeFiles(cat, touch, linuxHiddenRoots, 'linux-landlock', false);
}

/**
 * Prove the file rules with real programs: one must read a file it was given,
 * and fail to read a hidden one, write to a read folder, or, where `network`
 * is asked for, reach a port. Linux's helper proves the network rule itself.
 */
async function probeFiles(
  cat: string,
  touch: string,
  platformHidden: () => Promise<string[]>,
  boundary: SandboxBoundary,
  network: boolean,
): Promise<SandboxSupport> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-probe-')));
  try {
    const shown = join(root, 'read');
    const output = join(root, 'write');
    const secret = join(root, 'hidden');
    await Promise.all([mkdir(shown), mkdir(output), mkdir(secret)]);
    await writeFile(join(shown, 'shown.txt'), 'shown');
    await writeFile(join(secret, 'hidden.txt'), 'hidden');
    // The probe hides a folder of its own, by the same rules as the person's.
    const hidden = [...(await platformHidden()), secret];
    const attempt = async (program: string, args: string[]): Promise<SandboxResult> => {
      const prepared = await prepareRun(
        { program, args, read: [shown], write: output, limits: { wallMs: 15_000 } },
        hidden,
      );
      if (!prepared.ok) throw new Error(prepared.reason);
      return await runPrepared(prepared.run, hidden);
    };

    const started = await attempt(cat, [join(shown, 'shown.txt')]);
    if (!succeeded(started) || started.stdout !== 'shown') {
      return unsupported(`A program could not start in the sandbox. ${describe(started)}`);
    }
    const read = await attempt(cat, [join(secret, 'hidden.txt')]);
    if (succeeded(read) || (read.outcome !== 'refused' && read.stdout.includes('hidden'))) {
      return unsupported('A program in the sandbox could read a hidden file.');
    }
    const made = await attempt(touch, [join(output, 'made')]);
    if (!succeeded(made) || !existsSync(join(output, 'made'))) {
      return unsupported(`A program in the sandbox could not write. ${describe(made)}`);
    }
    const written = await attempt(touch, [join(shown, 'made')]);
    if (succeeded(written) || existsSync(join(shown, 'made'))) {
      return unsupported('A program in the sandbox could write to a folder it may only read.');
    }
    if (network && (await reachesNetwork(attempt))) {
      return unsupported('A program in the sandbox could reach the network.');
    }
    return { supported: true, boundary };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Whether a program in the sandbox can connect to a port that this process listens on. */
async function reachesNetwork(
  attempt: (program: string, args: string[]) => Promise<SandboxResult>,
): Promise<boolean> {
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (typeof address !== 'object' || address === null) return true;
    const result = await attempt(NC, ['-z', '-G', '2', '127.0.0.1', String(address.port)]);
    // Give a connection that did get through the time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return connections > 0 || succeeded(result);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runnable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function firstRunnable(paths: readonly string[]): Promise<string | undefined> {
  for (const path of paths) if (await runnable(path)) return await realpath(path);
  return undefined;
}

/** Ask the helper about itself, with nothing of this process's environment. */
function runHelper(
  helper: string,
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      helper,
      args,
      { timeout: 30_000, maxBuffer: 1024 * 1024, env: { PATH: '/usr/bin:/bin' } },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function succeeded(result: SandboxResult): result is Extract<SandboxResult, { outcome: 'exited' }> {
  return result.outcome === 'exited' && result.exitCode === 0;
}

function describe(result: SandboxResult): string {
  if (result.outcome === 'refused') return result.reason;
  if (result.outcome === 'stopped') return `It was stopped: ${result.limit}.`;
  return `It exited with ${result.exitCode ?? result.signal}: ${result.stderr.trim().slice(0, 300)}`;
}
