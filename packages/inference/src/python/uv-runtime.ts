/**
 * UvRuntime — provisions Python virtualenvs for Gezel features that
 * need to run Python tools (MLX, future Whisper / STT engines, etc.).
 *
 * Detection order on first `ensureVenv`:
 *
 *   1. **Bundled uv** at `process.env.GEZEL_UV_BIN` — packaged Gezel
 *      owns the Python bootstrap and never invokes the macOS
 *      `/usr/bin/python3` developer-tools shim.
 *   2. **System `uv`** on PATH — development / bare-service fallback
 *      when no bundled binary is available. uv installs its own Python.
 *   3. **System `python3`** (or `python`) on PATH with version ≥
 *      `minPythonVersion` (default 3.10) — create the venv with
 *      stock `python -m venv` + pip. This is a last-resort fallback
 *      for non-packaged installs only.
 *
 * The selected source is recorded per-venv in `uv.json`; subsequent
 * `ensureVenv` calls for the same name with the same package list
 * reuse the existing venv without re-probing.
 *
 * Storage layout:
 *
 *   <home>/engines/uv/
 *   ├── cache/                         (uv's download cache, UV_CACHE_DIR)
 *   └── venvs/
 *       └── <name>/
 *           ├── uv.json                (this module's manifest)
 *           ├── bin/python | Scripts\python.exe
 *           └── lib/python3.x/...      (standard venv contents)
 *
 * Intentionally engine-agnostic — callers ask `ensureVenv('mlx',
 * ['mlx-lm==X'])` and get a `VenvHandle` with the Python binary path
 * and a `binPath(name)` helper for console scripts. How the venv got
 * there is hidden behind the `source` field for Settings to display.
 */

import { type ChildProcess, exec as nodeExec, spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { KeyedLock, createLogger, resolveDistributionProfile } from '@bendyline/gezel';
import { windowsHeadlessSpawnOptions } from '@bendyline/gezel/native';
import { killProcessTree } from '../utils/kill-process-tree.js';

const log = createLogger('uv');

/** Source-of-truth for where the Python interpreter came from. */
export type UvRuntimeSource = 'system-uv' | 'system-python' | 'bundled-uv';

export interface VenvHandle {
  /** Venv name as passed to `ensureVenv` (and the directory basename). */
  name: string;
  /** Absolute path to the venv root directory. */
  venvRoot: string;
  /** Absolute path to the venv's `python` binary (correct per platform). */
  pythonPath: string;
  /** The installer route that provisioned this venv. */
  source: UvRuntimeSource;
  /** Python version inside the venv, e.g. '3.11.7'. */
  pythonVersion: string;
  /** uv version that created this venv (only when `source` used uv). */
  uvVersion?: string;
  /** Packages requested at install/ensure time. */
  packages: string[];
  /** ISO timestamp of the last install (create or package refresh). */
  installedAt: string;
  /**
   * Resolve the path to a console script installed into this venv
   * (e.g. `binPath('mlx_lm.server')`). Handles the bin/ vs Scripts/
   * split and the `.exe` suffix on Windows. Does not check that the
   * script exists — callers that care should `existsSync` the result.
   */
  binPath(name: string): string;
}

export interface EnsureVenvOptions {
  /** Short identifier used as the venv directory name. Must match `/^[a-z0-9][a-z0-9._-]{0,63}$/i`. */
  name: string;
  /**
   * Pip-style package specs — ideally pinned (`mlx-lm==0.25.3`) for
   * reproducibility. Unpinned specs are allowed but log a warning.
   */
  packages: string[];
  /**
   * Wheels installed after {@link packages} with `--no-deps`: the caller
   * names every dependency itself. For a wheel whose declared dependencies
   * cannot be installed as published — oMLX pins git commits, and resolving
   * a git dependency makes uv shell out to `git`, which on a Mac without the
   * developer tools opens the install dialog. Only the wheel built for the
   * venv's Python is installed, tried from each source in order. Part of the
   * fast-path key by name, file and digest, never by source, so adding or
   * reordering sources reinstalls nothing.
   */
  pinnedWheels?: PinnedWheel[];
  /**
   * Minimum acceptable Python version as `major.minor`. Default `3.10`.
   * Checked against both system Python (for the system-python branch)
   * and the venv's Python (reported after creation).
   */
  minPythonVersion?: string;
  /**
   * Exact Python version to request from uv (the `--python` flag) when
   * uv is the installer. Ignored on the system-python branch —
   * there's no way to tell `python -m venv` to download a different
   * version. Default `3.11`.
   */
  preferredPythonVersion?: string;
  /**
   * Replace the primary package index (the `--index-url` flag). Rarely
   * needed — prefer {@link extraIndexUrls} so PyPI stays the default.
   */
  indexUrl?: string;
  /**
   * Additional package indexes searched alongside PyPI (one
   * `--extra-index-url` per entry). The video engine uses this to pull
   * the platform-matched PyTorch CUDA wheel from
   * `https://download.pytorch.org/whl/cu124` while keeping PyPI primary
   * for `diffusers`/`transformers`/etc. Folded into the manifest
   * fast-path key so switching accelerators (cpu → cuda) reinstalls
   * instead of silently reusing the wrong torch build.
   */
  extraIndexUrls?: string[];
}

/**
 * One wheel pinned by its file name and SHA-256. The digest pins the bytes
 * wherever they come from, so a copy Gezel hosts and the publisher's own
 * release are interchangeable sources.
 */
export interface PinnedWheel {
  /** Distribution name, e.g. `omlx`. */
  name: string;
  /** The wheel's file name, served at `<source>/<file>`. */
  file: string;
  sha256: string;
  /** The CPython `major.minor` it was built for; omit for a pure wheel. */
  python?: string;
  /** Base URLs tried in order until one installs. */
  sources: readonly string[];
}

export interface UvRuntimeOptions {
  /** GEZEL_HOME — venvs land under `<home>/engines/uv/venvs/`. */
  home: string;
  /**
   * Override the bundled-uv binary path lookup. Real code reads
   * `process.env.GEZEL_UV_BIN`; tests can inject without touching env.
   * Pass `null` to disable bundled-uv fallback entirely.
   */
  bundledUvBin?: string | null;
  /** Test seam — defaults to node's `child_process.spawn`. */
  spawn?: typeof nodeSpawn;
  /** Test seam — defaults to node's `child_process.exec`. */
  exec?: typeof nodeExec;
  onLog?: (line: string) => void;
}

const INSTALL_STOPPED = 'The Python install was stopped because Gezel is shutting down.';
const DEFAULT_MIN_PY = '3.10';
const DEFAULT_PREFERRED_PY = '3.11';

/** uv's download cache for this home, beside the venvs it fills. */
export function uvCacheDir(home: string): string {
  return join(home, 'engines', 'uv', 'cache');
}

/**
 * The environment a uv run gets. Left alone, uv caches downloaded wheels in
 * `~/.cache/uv` (1.4 GB on one Mac), outside the Gezel home
 * where storage accounting and `gezel cleanup` never saw it (2026-11-11 npm
 * ship audit). A UV_CACHE_DIR the person set stays theirs. Inside the home
 * the cache also shares a volume with the venvs, so uv can link files from
 * it instead of copying them.
 */
export function uvChildEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  if (env.UV_CACHE_DIR?.trim()) return env;
  return { ...env, UV_CACHE_DIR: uvCacheDir(home) };
}

export class UvRuntime {
  private readonly home: string;
  private readonly venvsRoot: string;
  private readonly bundledUvBinOverride: string | null;
  private readonly readBundledUvFromEnv: boolean;
  private readonly spawn: typeof nodeSpawn;
  private readonly exec: (
    cmd: string,
    opts?: { timeout?: number; windowsHide?: boolean },
  ) => Promise<{ stdout: string; stderr: string }>;
  private readonly onLog: (line: string) => void;
  /** Cached probe result so repeated `ensureVenv` calls skip the re-probe. */
  private probed: {
    source: UvRuntimeSource;
    installerPath: string;
    uvVersion?: string;
    pythonVersion?: string;
  } | null = null;
  /**
   * Per-venv-name serialization tail. The MLX venv is now provisioned
   * by two concurrent callers — the parallel warm fired when a model
   * install starts, and the lazy first-chat `ensureVenv` — and on a
   * cold machine both can miss the manifest fast-path and call
   * `createVenv()`, which `rm -rf`s the venv dir. Two of those racing
   * clobber each other's install. We chain same-name calls so the
   * second observes the first's finished venv via the fast-path
   * instead of rebuilding it.
   */
  private readonly venvLocks = new KeyedLock();
  /** Installer runs in progress, ended by {@link shutdown}. */
  private readonly running = new Set<ChildProcess>();
  private closed = false;

  constructor(opts: UvRuntimeOptions) {
    this.home = opts.home;
    this.venvsRoot = join(opts.home, 'engines', 'uv', 'venvs');
    this.readBundledUvFromEnv = opts.bundledUvBin === undefined;
    this.bundledUvBinOverride = opts.bundledUvBin ?? null;
    this.spawn = opts.spawn ?? nodeSpawn;
    const execFn = opts.exec ?? nodeExec;
    this.exec = promisify(execFn) as typeof this.exec;
    this.onLog = opts.onLog ?? ((line) => log.info(line));
  }

  /**
   * Idempotent: return a handle to the named venv with the requested
   * packages installed. Creates the venv if missing; installs/upgrades
   * packages when the recorded set differs from the request.
   */
  async ensureVenv(opts: EnsureVenvOptions): Promise<VenvHandle> {
    if (!isSafeVenvName(opts.name)) {
      throw new Error(`unsafe venv name: ${opts.name}`);
    }
    // Serialize per-name so a background warm and the lazy first-chat
    // call for the same venv don't both run createVenv() concurrently
    // (see `venvLocks`). The second caller, chained after the first,
    // hits the manifest fast-path and returns the already-built venv.
    return this.venvLocks.run(opts.name, () => this.ensureVenvSerial(opts));
  }

  private async ensureVenvSerial(opts: EnsureVenvOptions): Promise<VenvHandle> {
    const minPy = opts.minPythonVersion ?? DEFAULT_MIN_PY;
    const preferredPy = opts.preferredPythonVersion ?? DEFAULT_PREFERRED_PY;
    const packages = [...opts.packages].sort();
    const pinnedWheels = [...(opts.pinnedWheels ?? [])];
    const wheelKeys = pinnedWheels.map((w) => `${w.name} ${w.file} sha256=${w.sha256}`).sort();
    const indexConfig: IndexConfig = {
      ...(opts.indexUrl ? { indexUrl: opts.indexUrl } : {}),
      ...(opts.extraIndexUrls && opts.extraIndexUrls.length > 0
        ? { extraIndexUrls: [...opts.extraIndexUrls].sort() }
        : {}),
    };

    const venvRoot = join(this.venvsRoot, opts.name);
    const manifestPath = join(venvRoot, 'uv.json');
    const pythonPath = venvPythonPath(venvRoot);

    const existing = await readManifest(manifestPath);
    if (
      existing &&
      existsSync(pythonPath) &&
      packageListsEqual(existing.packages, packages) &&
      packageListsEqual(existing.pinnedWheels ?? [], wheelKeys) &&
      indexConfigEqual(existing, indexConfig)
    ) {
      return toHandle(existing, venvRoot);
    }

    const probe = await this.resolveInstaller(minPy);
    await mkdir(this.venvsRoot, { recursive: true });

    if (!existsSync(pythonPath)) {
      try {
        await this.createVenv(probe, venvRoot, preferredPy);
      } catch (err) {
        // A venv stopped halfway already has its python, so the next call
        // would take it for a finished one and fail on the missing pip.
        await rm(venvRoot, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
    }
    if (packages.length > 0) {
      await this.installPackages(probe, venvRoot, packages, indexConfig);
    }
    const pythonVersion = await this.readPythonVersion(venvPythonPath(venvRoot));
    if (pinnedWheels.length > 0) {
      await this.installPinnedWheels(probe, venvRoot, pinnedWheels, pythonVersion);
    }
    const now = new Date().toISOString();
    const manifest: StoredManifest = {
      version: 1,
      name: opts.name,
      source: probe.source,
      pythonVersion,
      ...(probe.uvVersion ? { uvVersion: probe.uvVersion } : {}),
      packages,
      ...(wheelKeys.length > 0 ? { pinnedWheels: wheelKeys } : {}),
      ...(indexConfig.indexUrl ? { indexUrl: indexConfig.indexUrl } : {}),
      ...(indexConfig.extraIndexUrls ? { extraIndexUrls: indexConfig.extraIndexUrls } : {}),
      installedAt: now,
      installerPath: probe.installerPath,
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return toHandle(manifest, venvRoot);
  }

  /**
   * End every install under way and refuse new ones. A child process does not
   * end with its parent: without this, `uv pip install` kept downloading for
   * minutes after `gezel stop` said the service had stopped. The manifest is
   * written last, so the next start redoes an install ended here, from uv's
   * download cache.
   */
  shutdown(): void {
    this.closed = true;
    for (const child of this.running) killProcessTree(child);
  }

  /** Delete a venv entirely. No-op when it doesn't exist. */
  async removeVenv(name: string): Promise<void> {
    if (!isSafeVenvName(name)) {
      throw new Error(`unsafe venv name: ${name}`);
    }
    await rm(join(this.venvsRoot, name), { recursive: true, force: true });
  }

  /** List every venv with a valid manifest under `venvs/`. Sorted by name. */
  async listVenvs(): Promise<VenvHandle[]> {
    let entries: string[] = [];
    try {
      entries = await readdir(this.venvsRoot);
    } catch {
      return [];
    }
    const out: VenvHandle[] = [];
    for (const name of entries.sort()) {
      const manifest = await readManifest(join(this.venvsRoot, name, 'uv.json'));
      if (manifest) {
        out.push(toHandle(manifest, join(this.venvsRoot, name)));
      }
    }
    return out;
  }

  /**
   * Report on the current runtime without creating a venv — powers the
   * Settings "Python runtime" status block.
   *   - `source`: `null` when no suitable runtime exists on this host.
   *   - `pythonVersion`: the interpreter version we'd use (system Python
   *     or uv-managed; empty string for uv when no venv created yet).
   */
  async describeRuntime(minPythonVersion = DEFAULT_MIN_PY): Promise<{
    source: UvRuntimeSource | null;
    installerPath?: string;
    uvVersion?: string;
    pythonVersion?: string;
    bundledUvAvailable: boolean;
    reason?: string;
  }> {
    const bundledUvBin = this.resolveBundledUvBin();
    const bundledUvAvailable = bundledUvBin != null && existsSync(bundledUvBin);
    try {
      const probe = await this.resolveInstaller(minPythonVersion);
      const out: Awaited<ReturnType<UvRuntime['describeRuntime']>> = {
        source: probe.source,
        installerPath: probe.installerPath,
        bundledUvAvailable,
      };
      if (probe.uvVersion) out.uvVersion = probe.uvVersion;
      if (probe.pythonVersion) out.pythonVersion = probe.pythonVersion;
      return out;
    } catch (err) {
      return {
        source: null,
        bundledUvAvailable,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async resolveInstaller(minPy: string): Promise<ProbedInstaller> {
    // ── 0. Builds that may not provision Python at all ────────────
    // Every rung below ends in creating a venv and installing wheels, which
    // is downloading executable code. A store build must refuse here rather
    // than probe successfully and fail later: finding a system interpreter it
    // is then forbidden to install into produces a confusing failure deep in
    // a model load instead of a sentence the user can act on.
    //
    // The frozen-runtime rung a packaged Python will resolve through belongs
    // directly above this check, and turns the refusal into a resolution.
    const distribution = resolveDistributionProfile();
    if (distribution.pythonProvisioning === 'frozen-only') {
      const err = new Error(distribution.refusalReason('python'));
      (err as Error & { isActionable: boolean }).isActionable = true;
      throw err;
    }

    const bundledUvBin = this.resolveBundledUvBin();
    // A runtime download can stamp GEZEL_UV_BIN after this manager was
    // constructed (the CLI first-run bootstrap does exactly that). Prefer the
    // newly available pinned binary even if an earlier call cached a system
    // fallback, so the same daemon can continue without a restart.
    if (bundledUvBin && existsSync(bundledUvBin) && this.probed?.installerPath !== bundledUvBin) {
      this.probed = null;
    }
    if (this.probed) return this.probed;

    // ── 1. Bundled uv ────────────────────────────────────────────
    // Packaged builds always take this branch. In particular, do not
    // probe `python3` first on macOS: Apple's stub opens the intrusive
    // "install Command Line Developer Tools" dialog just to answer
    // `--version`, even though Gezel already ships everything needed to
    // provision an isolated Python under GEZEL_HOME.
    if (bundledUvBin && existsSync(bundledUvBin)) {
      const version = await this.probeCommandVersion(
        `"${bundledUvBin}" --version`,
        /uv\s+(\d[\w.+-]*)/i,
      );
      this.probed = {
        source: 'bundled-uv',
        installerPath: bundledUvBin,
        ...(version ? { uvVersion: version } : {}),
      };
      this.onLog(`[uv-runtime] using bundled uv ${version ?? '?'} at ${bundledUvBin}`);
      return this.probed;
    }

    // ── 2. System uv on PATH ──────────────────────────────────────
    const sysUv = await this.probeCommandVersion('uv --version', /uv\s+(\d[\w.+-]*)/i);
    if (sysUv) {
      this.probed = {
        source: 'system-uv',
        installerPath: 'uv',
        uvVersion: sysUv,
      };
      this.onLog(`[uv-runtime] using system uv ${sysUv}`);
      return this.probed;
    }

    // ── 3. System Python ≥ minPy ─────────────────────────────────
    for (const candidate of systemPythonCandidates()) {
      const version = await this.probeCommandVersion(
        `${candidate} --version`,
        /Python\s+(\d+\.\d+(?:\.\d+)?)/i,
      );
      if (version && versionGte(version, minPy)) {
        this.probed = {
          source: 'system-python',
          installerPath: candidate,
          pythonVersion: version,
        };
        this.onLog(`[uv-runtime] using system Python ${version} (${candidate})`);
        return this.probed;
      }
    }

    const err = new Error(
      "Python runtime unavailable: the uv helper from Gezel's native toolkit is missing. Run `gezel native install`, reinstall the Gezel app, or install uv or Python 3.11.",
    );
    (err as Error & { isActionable: boolean }).isActionable = true;
    throw err;
  }

  private resolveBundledUvBin(): string | null {
    return this.readBundledUvFromEnv
      ? (process.env.GEZEL_UV_BIN ?? null)
      : this.bundledUvBinOverride;
  }

  private async createVenv(
    probe: ProbedInstaller,
    venvRoot: string,
    preferredPy: string,
  ): Promise<void> {
    await rm(venvRoot, { recursive: true, force: true });
    if (probe.source === 'system-python') {
      await this.run(probe.installerPath, ['-m', 'venv', venvRoot]);
      return;
    }
    // uv path (system or bundled) — uv picks/downloads Python itself.
    await this.run(probe.installerPath, ['venv', '--python', preferredPy, venvRoot]);
  }

  private async installPackages(
    probe: ProbedInstaller,
    venvRoot: string,
    packages: string[],
    indexConfig: IndexConfig = {},
    opts: { noDeps?: boolean } = {},
  ): Promise<void> {
    const pythonPath = venvPythonPath(venvRoot);
    const indexArgs = [...indexInstallArgs(indexConfig), ...(opts.noDeps ? ['--no-deps'] : [])];
    if (probe.source === 'system-python') {
      // Use the venv's own pip, pinned against its python.
      await this.run(pythonPath, [
        '-m',
        'pip',
        'install',
        '--disable-pip-version-check',
        ...indexArgs,
        ...packages,
      ]);
      return;
    }
    await this.run(probe.installerPath, [
      'pip',
      'install',
      '--python',
      pythonPath,
      ...indexArgs,
      ...packages,
    ]);
  }

  /**
   * Install each distribution's wheel for the venv's Python, from the first
   * source that serves it. Any failure moves on to the next source: uv checks
   * the digest, so a source can only ever supply the pinned bytes.
   */
  private async installPinnedWheels(
    probe: ProbedInstaller,
    venvRoot: string,
    wheels: readonly PinnedWheel[],
    pythonVersion: string,
  ): Promise<void> {
    const minor = pythonVersion.split('.').slice(0, 2).join('.');
    for (const name of new Set(wheels.map((w) => w.name))) {
      const builds = wheels.filter((w) => w.name === name);
      const wheel = builds.find((w) => !w.python || w.python === minor);
      if (!wheel) {
        const pythons = builds.map((w) => w.python).join(', ');
        throw new Error(
          `${name} has no wheel for Python ${minor || '(unknown)'}; it is published for ${pythons}.`,
        );
      }
      const failures: string[] = [];
      let installed = false;
      for (const source of wheel.sources) {
        const url = `${source.replace(/\/+$/, '')}/${wheel.file}#sha256=${wheel.sha256}`;
        try {
          await this.installPackages(
            probe,
            venvRoot,
            [`${wheel.name} @ ${url}`],
            {},
            {
              noDeps: true,
            },
          );
          installed = true;
          break;
        } catch (err) {
          failures.push(`${source}: ${err instanceof Error ? err.message : String(err)}`);
          this.onLog(`[uv-runtime] ${wheel.file} did not install from ${source}`);
        }
      }
      if (!installed) {
        throw new Error(`Could not install ${wheel.file} from any source. ${failures.join(' | ')}`);
      }
    }
  }

  private async readPythonVersion(pythonPath: string): Promise<string> {
    const out = await this.exec(`"${pythonPath}" --version`, windowsHeadlessSpawnOptions()).catch(
      () => ({
        stdout: '',
        stderr: '',
      }),
    );
    const m = `${out.stdout}\n${out.stderr}`.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/i);
    return m?.[1] ?? '';
  }

  private async probeCommandVersion(cmd: string, pattern: RegExp): Promise<string | undefined> {
    try {
      const { stdout, stderr } = await this.exec(cmd, {
        timeout: 5_000,
        ...windowsHeadlessSpawnOptions(),
      });
      const m = `${stdout}\n${stderr}`.match(pattern);
      return m?.[1];
    } catch {
      return undefined;
    }
  }

  /**
   * Run a command inheriting env + piping output through onLog.
   * Rejects on non-zero exit. Uses the injected `spawn` so tests can
   * drive the lifecycle without real subprocesses.
   */
  private run(command: string, args: string[]): Promise<void> {
    if (this.closed) return Promise.reject(new Error(INSTALL_STOPPED));
    return new Promise((resolve, reject) => {
      const child = this.spawn(command, args, {
        env: uvChildEnv(process.env, this.home),
        stdio: ['ignore', 'pipe', 'pipe'],
        // Its own process group, so shutdown also ends what the installer
        // started, such as a package's build step.
        detached: process.platform !== 'win32',
        ...windowsHeadlessSpawnOptions(),
      });
      this.running.add(child);
      // Keep a ring buffer of the most recent meaningful (non-noise)
      // lines so a non-zero exit can surface WHY it failed (e.g.
      // "ERROR: Could not find a version that satisfies torch==2.5.1")
      // instead of a bare "exited with code 1" that gives the user
      // nothing actionable.
      const recent: string[] = [];
      const remember = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        recent.push(trimmed);
        if (recent.length > 12) recent.shift();
      };
      const emit = (line: string) => {
        if (!line) return;
        remember(line);
        if (isPipNoiseLine(line)) return;
        this.onLog(`[uv-runtime] ${line}`);
      };
      child.stdout?.on('data', (buf: Buffer) => {
        for (const line of buf.toString().split('\n')) emit(line);
      });
      child.stderr?.on('data', (buf: Buffer) => {
        for (const line of buf.toString().split('\n')) emit(line);
      });
      child.on('error', (err) => {
        this.running.delete(child);
        reject(err);
      });
      child.on('exit', (code) => {
        this.running.delete(child);
        if (code === 0) {
          resolve();
          return;
        }
        if (this.closed) {
          reject(new Error(INSTALL_STOPPED));
          return;
        }
        // Prefer the actual error lines (pip prints `ERROR:` / `error:`)
        // over the whole tail, falling back to the last few lines.
        const errLines = recent.filter((l) => /^(error|ERROR|×|error:)/.test(l));
        const detail = (errLines.length > 0 ? errLines : recent.slice(-4)).join(' | ');
        reject(
          new Error(
            `${command} ${args.join(' ')} exited with code ${code}${detail ? `: ${detail}` : ''}`,
          ),
        );
      });
    });
  }
}

/**
 * Pip emits one line per transitive dep when it's already installed
 * ("Requirement already satisfied: …") and one per wheel pulled from
 * the local cache ("Using cached …"). Both are noise on a healthy
 * install — failures surface through "ERROR:", "Could not find", and
 * stderr tracebacks, none of which match these prefixes.
 */
function isPipNoiseLine(line: string): boolean {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('Requirement already satisfied:')) return true;
  if (trimmed.startsWith('Using cached ')) return true;
  return false;
}

interface ProbedInstaller {
  source: UvRuntimeSource;
  installerPath: string;
  uvVersion?: string;
  pythonVersion?: string;
}

/** Normalized package-index overrides; `extraIndexUrls` is pre-sorted. */
interface IndexConfig {
  indexUrl?: string;
  extraIndexUrls?: string[];
}

/**
 * Build the `--index-url` / `--extra-index-url` flags shared by both
 * the pip and uv install branches (both accept the same flag names).
 */
function indexInstallArgs(cfg: IndexConfig): string[] {
  const args: string[] = [];
  if (cfg.indexUrl) args.push('--index-url', cfg.indexUrl);
  for (const url of cfg.extraIndexUrls ?? []) args.push('--extra-index-url', url);
  return args;
}

/** Manifest fast-path: the recorded index config must match the request. */
function indexConfigEqual(a: IndexConfig, b: IndexConfig): boolean {
  if ((a.indexUrl ?? '') !== (b.indexUrl ?? '')) return false;
  const ax = a.extraIndexUrls ?? [];
  const bx = b.extraIndexUrls ?? [];
  if (ax.length !== bx.length) return false;
  return ax.every((v, i) => v === bx[i]);
}

interface StoredManifest {
  version: 1;
  name: string;
  source: UvRuntimeSource;
  pythonVersion: string;
  uvVersion?: string;
  packages: string[];
  /** `<name> <file> sha256=<digest>` per pinned wheel. */
  pinnedWheels?: string[];
  indexUrl?: string;
  extraIndexUrls?: string[];
  installedAt: string;
  installerPath: string;
}

async function readManifest(path: string): Promise<StoredManifest | null> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  let parsed: Partial<StoredManifest>;
  try {
    parsed = JSON.parse(raw) as Partial<StoredManifest>;
  } catch {
    return null;
  }
  if (
    parsed.version !== 1 ||
    typeof parsed.name !== 'string' ||
    typeof parsed.source !== 'string' ||
    typeof parsed.pythonVersion !== 'string' ||
    !Array.isArray(parsed.packages)
  ) {
    return null;
  }
  return parsed as StoredManifest;
}

function toHandle(manifest: StoredManifest, venvRoot: string): VenvHandle {
  return {
    name: manifest.name,
    venvRoot,
    pythonPath: venvPythonPath(venvRoot),
    source: manifest.source,
    pythonVersion: manifest.pythonVersion,
    ...(manifest.uvVersion ? { uvVersion: manifest.uvVersion } : {}),
    packages: manifest.packages,
    installedAt: manifest.installedAt,
    binPath: (scriptName) => venvBinPath(venvRoot, scriptName),
  };
}

function venvPythonPath(venvRoot: string): string {
  return process.platform === 'win32'
    ? join(venvRoot, 'Scripts', 'python.exe')
    : join(venvRoot, 'bin', 'python');
}

function venvBinPath(venvRoot: string, scriptName: string): string {
  if (process.platform === 'win32') {
    const name = scriptName.endsWith('.exe') ? scriptName : `${scriptName}.exe`;
    return join(venvRoot, 'Scripts', name);
  }
  return join(venvRoot, 'bin', scriptName);
}

function systemPythonCandidates(): string[] {
  if (process.platform === 'win32') {
    return ['python', 'py -3'];
  }
  return ['python3', 'python'];
}

function packageListsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}

function isSafeVenvName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name);
}

export function versionGte(actual: string, minimum: string): boolean {
  const a = actual.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const m = minimum.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, m.length); i++) {
    const av = a[i] ?? 0;
    const mv = m[i] ?? 0;
    if (av > mv) return true;
    if (av < mv) return false;
  }
  return true;
}
