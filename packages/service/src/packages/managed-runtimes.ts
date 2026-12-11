import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, posix, win32 } from 'node:path';

export interface ManagedScriptRuntimeDeps {
  execPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

/**
 * Windows Task Scheduler cannot declare per-action environment variables.
 * When the daemon itself was launched by the exact managed Node path, recover
 * the two runtime variables from the pinned Gezel home. macOS launchd and
 * Linux systemd set them explicitly, but this remains an idempotent backstop.
 */
export function discoverManagedScriptRuntimes(
  home: string,
  deps: ManagedScriptRuntimeDeps = {},
): void {
  const platform = deps.platform ?? process.platform;
  const execPath = deps.execPath ?? process.execPath;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const path = platform === 'win32' ? win32 : posix;
  const managedNode = path.join(home, 'bin', platform === 'win32' ? 'node.exe' : 'node');
  const launchedPath = path.resolve(execPath);
  const expectedPath = path.resolve(managedNode);
  const sameNode =
    platform === 'win32'
      ? launchedPath.toLowerCase() === expectedPath.toLowerCase()
      : launchedPath === expectedPath;
  if (!sameNode || !exists(managedNode)) return;
  env.GEZEL_NODE_PATH ??= managedNode;

  const managedPnpm = path.join(home, 'bin', 'pnpm-runtime', 'bin', 'pnpm.mjs');
  if (exists(managedPnpm)) env.GEZEL_PNPM_PATH ??= managedPnpm;
}

export interface PackagedPnpmDeps {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  /** Path of the `pnpm` package's package.json beside this service, if any. */
  resolvePackageJson?: () => string | undefined;
  readVersion?: (packageJsonPath: string) => string | undefined;
}

/**
 * An npm install of the CLI carries the pinned pnpm the desktop app bundles,
 * as an ordinary dependency beside this service. Its daemon has no supervisor
 * to set `GEZEL_PNPM_PATH`, so the toolset install fell back to whatever pnpm
 * was on PATH, and with none failed without telling anyone (2026-12-05 ship
 * audit). Adopt that copy when no launcher chose one. It also wins over a pnpm
 * on PATH, which may be too old for the flags the managed trees need. pnpm's
 * `exports` maps the package root to its package.json; `bin/pnpm.mjs` sits
 * beside it.
 */
export function adoptPackagedPnpm(deps: PackagedPnpmDeps = {}): string | undefined {
  const env = deps.env ?? process.env;
  if (env.GEZEL_PNPM_PATH) return undefined;
  const exists = deps.exists ?? existsSync;
  const packageJson = (deps.resolvePackageJson ?? resolvePnpmPackageJson)();
  if (!packageJson) return undefined;
  const major = Number.parseInt((deps.readVersion ?? readPackageVersion)(packageJson) ?? '', 10);
  if (!Number.isFinite(major) || major < 10) return undefined;
  const entry = join(dirname(packageJson), 'bin', 'pnpm.mjs');
  if (!exists(entry)) return undefined;
  env.GEZEL_PNPM_PATH = entry;
  return entry;
}

function resolvePnpmPackageJson(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve('pnpm');
  } catch {
    return undefined;
  }
}

function readPackageVersion(packageJsonPath: string): string | undefined {
  try {
    const version = (JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: unknown })
      .version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

export interface BundledNodePathDeps {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

/**
 * Prepend the bundled Node directory to `PATH` for child processes that run
 * through shell shims. Internal code can use `GEZEL_NODE_PATH` directly, but
 * a shim such as `node_modules/.bin/playwright` resolves `node` through PATH.
 * Packaged service launchers provide only a minimal PATH, so leaving this out
 * makes those shims fail with `node: not found`.
 */
export function ensureBundledNodeOnPath(deps: BundledNodePathDeps = {}): void {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const nodePath = env.GEZEL_NODE_PATH;
  if (!nodePath || !exists(nodePath)) return;
  const dir = dirname(nodePath);
  const current = env.PATH ?? '';
  const parts = current.split(delimiter).filter(Boolean);
  if (parts.includes(dir)) return;
  env.PATH = current.length === 0 ? dir : `${dir}${delimiter}${current}`;
}

export interface ChildNodeCommandDeps {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  isElectron?: boolean;
  exists?: (path: string) => boolean;
}

/**
 * The Node that runs Gezel's own child processes (its tool server, npm
 * toolsets): the runtime a launcher pinned in `GEZEL_NODE_PATH`, else the
 * Node running this daemon, else `node` from PATH (an Electron daemon with no
 * bundled runtime, as in a development launch, where `process.execPath` is
 * the app). A bare `node` used to be the only answer, and an npm install
 * started by its full path (nvm without shell setup, a service unit, a
 * container) has none on PATH: every session there ran without tools on
 * `spawn node ENOENT` (Harbor trial, 2026-12-07). The daemon's own Node also
 * meets Gezel's version floor, which an older `node` on PATH may not.
 */
export function childNodeCommand(deps: ChildNodeCommandDeps = {}): string {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const pinned = env.GEZEL_NODE_PATH?.trim();
  if (pinned && exists(pinned)) return pinned;
  const isElectron = deps.isElectron ?? Boolean(process.versions.electron);
  if (!isElectron) return deps.execPath ?? process.execPath;
  return 'node';
}
