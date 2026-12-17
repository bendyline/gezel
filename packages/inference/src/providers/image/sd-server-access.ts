/**
 * Locks down an sd-server we launch, where the build supports it.
 *
 * From master-1254 sd-server runs Diffusion Graph Language programs posted
 * to `/sdcpp/v1/dgl/jobs`, and a program may read any image, video, audio or
 * `.npy` file the engine's account can open and return it as its output.
 * Browsers are already refused: the build allows no cross-origin callers by
 * default and checks `Host` against its listen address. Any other process on
 * the computer can still open a loopback port. Under the machine service that
 * reads the service account's files; anywhere, it is a way out of a script
 * sandbox. So a build that takes `--api-key-file` gets the daemon's engine
 * key, the same one llama-server is given, and every request we make carries
 * it (`withEngineApiKey`; sd-server leaves `GET /`, our readiness probe,
 * open). `--no-media-view` closes its output viewer, which nothing of ours
 * uses.
 *
 * The key travels in a file because sd-server reads keys from its command
 * line or a file only, and a command line is readable by every account
 * through `ps`. The file is 0600 in a fresh 0700 temp folder.
 *
 * master-1050 rejects both flags with "unknown argument", and code ships
 * against the pinned native release, so a flag is passed only when the
 * binary's `--help` lists it.
 */

import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { lstat, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel/base';
import { engineApiKey } from '../native/engine-api-key.js';

const log = createLogger('sd-server');

export interface SdServerAccessSupport {
  apiKeyFile: boolean;
  noMediaView: boolean;
}

const NONE: SdServerAccessSupport = { apiKeyFile: false, noMediaView: false };
const KEY_FILE = 'sd-server.key';

const probes = new Map<string, Promise<SdServerAccessSupport>>();
let keyDir: string | undefined;

/** Which of the lock-down flags this binary takes, read from its `--help` once per build on disk. */
export async function probeSdServerAccess(binary: string): Promise<SdServerAccessSupport> {
  let cacheKey: string;
  try {
    const s = await stat(binary);
    cacheKey = `${binary}\0${s.size}\0${s.mtimeMs}`;
  } catch {
    return NONE;
  }
  let probe = probes.get(cacheKey);
  if (!probe) {
    probe = readHelp(binary).then((help) => ({
      apiKeyFile: /^\s*--api-key-file\b/m.test(help),
      noMediaView: /^\s*--no-media-view\b/m.test(help),
    }));
    probes.set(cacheKey, probe);
  }
  return probe;
}

function readHelp(binary: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      binary,
      ['--help'],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        // The help goes to stdout and stderr alike; a build that exits non-zero
        // after printing it still told us its flags.
        const text = `${stdout}\n${stderr}`;
        if (err && !text.trim()) {
          log.warn(
            `could not read ${binary} --help (${err.message}); launching it without an API key`,
          );
        }
        resolve(text);
      },
    );
  });
}

/**
 * The launch flags that lock this sd-server down, writing the key file when
 * the build takes one. Empty for a build that has neither flag.
 */
export async function sdServerAccessArgs(binary: string): Promise<string[]> {
  const support = await probeSdServerAccess(binary);
  const args: string[] = [];
  if (support.apiKeyFile) args.push('--api-key-file', await writeEngineKeyFile());
  if (support.noMediaView) args.push('--no-media-view');
  return args;
}

/**
 * Writes the engine key where sd-server can read it, on every launch: the OS
 * may sweep a temp folder that a long-idle daemon has not touched in days.
 */
async function writeEngineKeyFile(): Promise<string> {
  const key = `${engineApiKey()}\n`;
  if (keyDir && (await stillPrivate(keyDir))) {
    const path = join(keyDir, KEY_FILE);
    await writeFile(path, key, { mode: 0o600 });
    return path;
  }
  const dir = await mkdtemp(join(tmpdir(), 'gezel-engine-'));
  if (!keyDir) {
    process.once('exit', () => {
      if (keyDir) rmSync(keyDir, { recursive: true, force: true });
    });
  }
  keyDir = dir;
  const path = join(dir, KEY_FILE);
  await writeFile(path, key, { mode: 0o600, flag: 'wx' });
  return path;
}

async function stillPrivate(dir: string): Promise<boolean> {
  try {
    const s = await lstat(dir);
    if (!s.isDirectory()) return false;
    if (process.platform === 'win32') return true;
    return (s.mode & 0o077) === 0 && s.uid === process.getuid?.();
  } catch {
    return false;
  }
}

/** Test seam: forget probed builds and the key folder. */
export function resetSdServerAccessForTests(): void {
  probes.clear();
  if (keyDir) rmSync(keyDir, { recursive: true, force: true });
  keyDir = undefined;
}
