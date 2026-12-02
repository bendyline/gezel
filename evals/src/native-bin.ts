import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Walk up from this file to find the repo root (the directory containing
 * `pnpm-workspace.yaml`). Robust to ever moving the evals package.
 */
export function repoRoot(): string {
  const root = tryRepoRoot();
  if (!root) throw new Error('could not locate repo root');
  return root;
}

/**
 * The gezel checkout this harness runs from, or null when it runs compiled
 * inside an installed service (the in-app runner). Callers that only use the
 * checkout as one lookup location among several take this form, so an
 * installed harness skips the checkout instead of failing.
 */
export function tryRepoRoot(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  return null;
}

const LLAMA_BACKEND_PRECEDENCE = ['cuda', 'vulkan', 'metal', 'cpu'] as const;
export type LlamaBackend = (typeof LLAMA_BACKEND_PRECEDENCE)[number];

/**
 * Windows shows a modal loader error before a CUDA executable can print
 * anything when the NVIDIA driver DLL is absent. `windowsHide` suppresses a
 * console window, but it does not suppress that hard-error dialog on every
 * supported Node/Windows combination. Avoid launching an auto-discovered
 * CUDA candidate when the driver cannot possibly load it. Explicit binary
 * overrides still go through the normal probe because the caller chose that
 * exact executable.
 */
export function shouldProbeLlamaBackend(
  backend: LlamaBackend,
  platform: NodeJS.Platform = process.platform,
  windowsRoot: string | undefined = process.env.SystemRoot ?? process.env.WINDIR,
): boolean {
  if (platform !== 'win32' || backend !== 'cuda') return true;
  if (!windowsRoot) return false;
  return existsSync(join(windowsRoot, 'System32', 'nvcuda.dll'));
}

/** Whether this machine has an NVIDIA driver loaded. */
export function nvidiaGpuPresent(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'linux') {
    return existsSync('/proc/driver/nvidia/version') || existsSync('/dev/nvidiactl');
  }
  if (platform === 'win32') return shouldProbeLlamaBackend('cuda', platform);
  return false;
}

/**
 * Why an override must not run, or null. A CPU-only llama-server passed by
 * `--llama-bin` on a GPU box is accepted silently by everything downstream:
 * the gemma4-12b craftbook sweeps of 2026-09-26/27 ran 41 trials on the GB10's
 * CPU build at 3-30 t/s prefill, failed 34, and read as a model floor until a
 * history review found `linux-arm64-cpu` in the trial logs.
 */
export function cpuOverrideRefusal(
  build: EngineBuild | null | undefined,
  gpuPresent: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (build?.backend !== 'cpu' || !gpuPresent) return null;
  if (env.GEZEL_EVAL_ALLOW_CPU_BACKEND === '1') return null;
  return 'it is a CPU-only llama-server, and this machine has an NVIDIA GPU. Results from it measure the CPU, not the model. Set GEZEL_EVAL_ALLOW_CPU_BACKEND=1 to run it anyway.';
}

/**
 * Build identity of a resolved engine binary. A trial record that names only
 * the *path* cannot distinguish two different builds staged at the same
 * location, which is how a stale engine survives a re-fetch unnoticed.
 */
export interface EngineBuild {
  /** llama.cpp build number from the `--version` banner, e.g. `10099`. */
  buildNumber: string | null;
  /**
   * Upstream commit. Prefers the 40-char sha from the `gezel-llama-build.json`
   * sidecar; falls back to the short sha in the banner.
   */
  revision: string | null;
  /** Backend the archive was built for (`cuda`/`cpu`/`metal`/`vulkan`). */
  backend: string | null;
  /** CUDA architectures baked into the binary, when the sidecar records them. */
  cudaArchitectures: string[] | null;
  /**
   * Whether `gezel-llama-build.json` was found beside the binary. Only fetched
   * or CI-staged trees carry one, so its absence marks a hand-built engine
   * whose build configuration nothing records.
   */
  sidecarPresent: boolean;
}

export interface ResolvedBinary {
  path: string;
  variant: string | null;
  /** Null for engines with no version banner or sidecar to read. */
  build: EngineBuild | null;
  /**
   * Provenance problems worth surfacing in the trial log: a build that
   * disagrees with the checkout's pin, an override nobody probed, or a
   * silent fall back to a less capable backend. Never throws on these —
   * every one of them is legitimate in some workflow — but a run that
   * doesn't say which engine produced its numbers is a run you cannot
   * attribute later.
   */
  warnings: string[];
}

/** Sidecar written next to every fetched/built llama binary by `build.sh`. */
const BUILD_SIDECAR = 'gezel-llama-build.json';

function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

/**
 * Candidate on-disk filenames for a logical engine binary, most-preferred
 * first. Build scripts now emit a `gezel-` prefixed binary (the process shows
 * as `gezel-llama-server` in Task Manager / GPU listings — Gezel attribution,
 * upstream lineage kept in the suffix). The bare upstream name is retained as
 * a fallback so binaries fetched or built BEFORE the rename still resolve.
 */
function exeCandidates(binaryName: string): string[] {
  const ext = process.platform === 'win32' ? '.exe' : '';
  return [`gezel-${binaryName}${ext}`, `${binaryName}${ext}`];
}

/**
 * Lookup roots in priority order:
 *   1. `<repo>/packages/app/native-bin/` (release-electron CI populates this).
 *   2. `<repo>/native/build/` (dev-local engine builds land here).
 *
 * Mirrors `packages/app/src/supervisor/native-bin.ts` precedence + variant
 * fallback, without importing Electron deps.
 */
function lookupRoots(): string[] {
  const root = tryRepoRoot();
  if (!root) return [];
  return [join(root, 'packages', 'app', 'native-bin'), join(root, 'native', 'build')];
}

/**
 * Fallback roots that point at an *installed* Gezel desktop app's bundled
 * engines. Used when neither the CI nor dev-build roots are populated — the
 * common case on a dev machine (notably an Apple Silicon Mac) that runs the
 * packaged app but has never built llama.cpp locally. Before this fallback,
 * `pnpm eval:run … --provider llama-cpp` there required an explicit
 * `--llama-bin` pointing into the app bundle.
 *
 * The packaged app ships binaries under
 * `…/Gezel.app/Contents/Resources/app.asar.unpacked/native-bin/<platform>-<variant>/`
 * on macOS and `…\Gezel\resources\app.asar.unpacked\native-bin\<platform>-<variant>\`
 * on Windows (the machine-wide install and the per-user one) — the SAME
 * `<platform>-<variant>` layout as the dev/CI roots, so the existing
 * capability walk applies unchanged. Linux installs use a different layout;
 * honor `GEZEL_LLAMA_SERVER_BIN` there instead.
 *
 * Note: deliberately not `~/.gezel-dev` — that home stores model *weights*,
 * not the engine binary.
 */
export function installedAppRoots(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'darwin') {
    const rel = join('Gezel.app', 'Contents', 'Resources', 'app.asar.unpacked', 'native-bin');
    const bases = ['/Applications', join(homedir(), 'Applications')];
    return bases.map((base) => join(base, rel));
  }
  if (platform === 'win32') {
    const rel = win32.join('Gezel', 'resources', 'app.asar.unpacked', 'native-bin');
    const bases = [
      env.ProgramFiles ?? 'C:\\Program Files',
      ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, 'Programs')] : []),
    ];
    return bases.map((base) => win32.join(base, rel));
  }
  return [];
}

/**
 * Resolve the most-capable `llama-server` binary present. Resolution order:
 *
 *   1. `explicitPath` (the `--llama-bin` flag), then `GEZEL_LLAMA_SERVER_BIN`
 *      — an absolute path override. Lets a run on a machine with no local
 *      build work flag-free, and matches the env var the trial daemon itself
 *      reads ({@link import('./spawn.ts')}).
 *   2. The dev/CI roots, then an installed app bundle, each walked by variant
 *      precedence (CUDA → Vulkan → Metal → CPU) so we always pick the most
 *      capable backend regardless of which root carries it.
 *
 * Overrides are probed for build identity like any other candidate but are
 * not rejected for it: pointing them at a hand-built engine is their whole
 * purpose. The one exception is a CPU-only build on a machine with an NVIDIA
 * GPU ({@link cpuOverrideRefusal}), which measures the wrong thing.
 * Anything suspicious lands in `warnings` for the caller to log.
 *
 * Throws when nothing is found.
 */
export function resolveLlamaBinary(explicitPath?: string): ResolvedBinary {
  const flagBin = explicitPath?.trim();
  const envBin = process.env.GEZEL_LLAMA_SERVER_BIN?.trim();
  const override = flagBin || envBin;
  if (override) {
    const source = flagBin ? '--llama-bin' : 'GEZEL_LLAMA_SERVER_BIN';
    if (!existsSync(override)) {
      // A set-but-missing override is almost always a typo worth surfacing
      // loudly rather than silently falling through to a different binary.
      throw new Error(`${source} is set to "${override}" but no file exists there.`);
    }
    const probe = probeBinary(override);
    const resolved: ResolvedBinary = {
      path: override,
      variant: flagBin ? 'flag' : 'env',
      build: describeBuild(override, probe),
      warnings: [],
    };
    const refusal = cpuOverrideRefusal(resolved.build, nvidiaGpuPresent());
    if (refusal) throw new Error(`${source} points at "${override}", but ${refusal}`);
    if (!probe.ok) {
      resolved.warnings.push(
        `${source} points at "${override}", which exists but did not respond to --version. An override bypasses the capability walk entirely, so nothing else will be tried.`,
      );
    }
    resolved.warnings.push(...pinWarnings(resolved, source));
    return resolved;
  }

  const roots = [...lookupRoots(), ...installedAppRoots()];
  const pin = pinnedLlamaRevision();
  const tried: string[] = [];
  const skipped: string[] = [];
  for (const variant of LLAMA_BACKEND_PRECEDENCE) {
    const launchable: LaunchableEngine[] = [];
    for (const root of roots) {
      for (const exe of exeCandidates('llama-server')) {
        const path = join(root, `${platformKey()}-${variant}`, exe);
        tried.push(path);
        if (!existsSync(path)) continue;
        if (!shouldProbeLlamaBackend(variant)) {
          tried[tried.length - 1] =
            `${path} (exists but the NVIDIA driver is unavailable — skipped)`;
          skipped.push(`${variant} (${path}; NVIDIA driver unavailable)`);
          continue;
        }
        const probe = probeBinary(path);
        if (probe.ok) {
          launchable.push({ path, revision: describeBuild(path, probe).revision, probe });
          continue;
        }
        tried[tried.length - 1] = `${path} (exists but failed to launch — skipped)`;
        skipped.push(`${variant} (${path})`);
      }
    }
    const pick = pickPinnedEngine(launchable, pin);
    if (pick) {
      for (const stale of pick.passedOver) {
        skipped.push(
          `${variant} (${stale.path}; built from ${stale.revision?.slice(0, 8) ?? 'an unknown revision'}, not the pinned ${pin?.slice(0, 8)})`,
        );
      }
      return finish(pick.chosen.path, variant, pick.chosen.probe, skipped);
    }
  }
  // Variant-less fallback, mirroring the supervisor's native-bin.ts: on
  // platforms with a single shippable backend (macOS Metal), the local
  // `native/engines/llama-cpp/build.sh` stages into `<root>/<platform>/`
  // with no `-<backend>` suffix. Without this probe, a dev-built engine
  // resolves in the app but not in evals.
  for (const root of roots) {
    for (const exe of exeCandidates('llama-server')) {
      const path = join(root, platformKey(), exe);
      tried.push(path);
      if (!existsSync(path)) continue;
      const probe = probeBinary(path);
      if (probe.ok) return finish(path, null, probe, skipped);
      tried[tried.length - 1] = `${path} (exists but failed to launch — skipped)`;
      skipped.push(`variant-less (${path})`);
    }
  }
  const summary = tried.join('\n  ');
  throw new Error(
    `No llama-server binary found. Tried:\n  ${summary}\nBuild the engine into native/build/, install the Gezel desktop app, or set GEZEL_LLAMA_SERVER_BIN / pass --llama-bin.`,
  );
}

/**
 * Assemble the resolution result, turning any variant we walked past into a
 * warning. A CUDA build that exists but won't load is skipped silently by the
 * precedence walk and the trial then runs on CPU — plausible numbers, wrong
 * backend, roughly a 4x decode cliff on a GPU box. That has happened here
 * before (a mixed-`.so` CUDA bundle dying on spawn with `undefined symbol`),
 * and the only trace was a path in a log nobody re-read.
 */
function finish(
  path: string,
  variant: string | null,
  probe: LaunchProbe,
  skipped: string[],
): ResolvedBinary {
  const resolved: ResolvedBinary = {
    path,
    variant,
    build: describeBuild(path, probe),
    warnings: [],
  };
  if (skipped.length > 0) {
    resolved.warnings.push(
      `resolved the ${variant ?? 'variant-less'} engine only after skipping ${skipped.join(', ')} — those binaries exist but were passed over (unlaunchable here, or built from another revision than the pin), so this run is on the first usable one.`,
    );
  }
  resolved.warnings.push(...pinWarnings(resolved, null));
  return resolved;
}

interface LaunchProbe {
  ok: boolean;
  buildNumber: string | null;
  revision: string | null;
}

export interface LaunchableEngine {
  path: string;
  revision: string | null;
  probe: LaunchProbe;
}

/**
 * Among one backend variant's launchable builds, in root order, the first
 * built from the pinned revision; the first one at all when none is. A stale
 * build still answers `--version`, so launching alone cannot tell it apart:
 * a September copy of `packages/app/native-bin` (llama.cpp v0.3.0) won the
 * walk over the installed app's v0.6.0 build, and every trial died at launch
 * on a flag v0.3.0 does not know (`--kv-unified-per-slot`, 2026-10-16).
 * `passedOver` is the stale builds ahead of the pick, for the warning.
 */
export function pickPinnedEngine(
  launchable: readonly LaunchableEngine[],
  pin: string | null,
): { chosen: LaunchableEngine; passedOver: LaunchableEngine[] } | null {
  const first = launchable[0];
  if (!first) return null;
  if (!pin) return { chosen: first, passedOver: [] };
  const index = launchable.findIndex((e) => e.revision && revisionsMatch(pin, e.revision));
  if (index < 0) return { chosen: first, passedOver: [] };
  return { chosen: launchable[index]!, passedOver: launchable.slice(0, index) };
}

/**
 * A variant can exist on disk yet be unloadable on this machine — the
 * canonical case is the CI-staged CUDA build on a box with no NVIDIA
 * driver, which dies at load time with STATUS_DLL_NOT_FOUND (0xC0000135,
 * "nvcuda.dll was not found") before printing anything. Existence alone
 * therefore isn't enough: probe `--version` once per path and fall
 * through to the next variant on failure, so a Vulkan/CPU machine that
 * carries the CUDA folder still resolves a binary that actually starts.
 *
 * The probe goes through Node's spawn: libuv sets SEM_FAILCRITICALERRORS
 * / SEM_NOOPENFILEERRORBOX and children inherit it, so a load failure
 * returns an exit code instead of popping the blocking Windows
 * hard-error dialog. Results are memoized — resolution runs per trial
 * and the answer can't change mid-matrix.
 *
 * The banner this already pays for is also the binary's identity, so we
 * keep it rather than discarding it to `stdio: 'ignore'`.
 */
const launchProbeCache = new Map<string, LaunchProbe>();

export function parseLlamaVersionBanner(banner: string): {
  buildNumber: string | null;
  revision: string | null;
} {
  const semver = /^version:\s*\S+\s+\(build\s+(\d+),\s*commit\s+([0-9a-f]{7,40})\)/m.exec(banner);
  const legacy = /^version:\s*(\d+)\s+\(([0-9a-f]{7,40})\)/m.exec(banner);
  const match = semver ?? legacy;
  return { buildNumber: match?.[1] ?? null, revision: match?.[2] ?? null };
}

function probeBinary(path: string): LaunchProbe {
  const cached = launchProbeCache.get(path);
  if (cached !== undefined) return cached;
  const result = spawnSync(path, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 15_000,
  });
  // llama-server prints its version on stderr. Scan both so a stream change doesn't blank
  // the field — a null revision disables the pin check rather than failing it.
  const banner = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  const probe: LaunchProbe = {
    ok: result.status === 0,
    ...parseLlamaVersionBanner(banner),
  };
  launchProbeCache.set(path, probe);
  return probe;
}

/**
 * Merge the `--version` banner with the `gezel-llama-build.json` sidecar that
 * `native/engines/llama-cpp/build.sh` writes beside every binary it stages.
 * The sidecar carries the full 40-char commit plus the backend and CUDA
 * architectures, none of which the banner exposes.
 */
function describeBuild(path: string, probe: LaunchProbe): EngineBuild {
  let revision: string | null = null;
  let backend: string | null = null;
  let cudaArchitectures: string[] | null = null;
  let sidecarPresent = false;
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dirname(path), BUILD_SIDECAR), 'utf8'));
    if (raw && typeof raw === 'object') {
      sidecarPresent = true;
      const sidecar = raw as Record<string, unknown>;
      if (typeof sidecar.revision === 'string') revision = sidecar.revision;
      if (typeof sidecar.backend === 'string') backend = sidecar.backend;
      if (Array.isArray(sidecar.cudaArchitectures)) {
        cudaArchitectures = sidecar.cudaArchitectures.filter(
          (arch): arch is string => typeof arch === 'string',
        );
      }
    }
  } catch {
    // No sidecar (pre-rename build, hand-copied binary, unreadable JSON).
    // The banner alone still identifies the revision, but not the build config.
  }
  return {
    buildNumber: probe.buildNumber,
    revision: revision ?? probe.revision,
    backend,
    cudaArchitectures,
    sidecarPresent,
  };
}

/**
 * The upstream commit this checkout expects, from
 * `native/engines/llama-cpp/VERSION`. Returns null when the file is missing or
 * malformed, which disables the drift check rather than failing resolution.
 */
export function pinnedLlamaRevision(): string | null {
  try {
    const raw = readFileSync(join(repoRoot(), 'native', 'engines', 'llama-cpp', 'VERSION'), 'utf8');
    return /^commit=([0-9a-f]{7,40})\s*$/m.exec(raw)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Compare on the shorter of the two, so the sidecar's 40-char sha and the
 * banner's 8-char prefix are interchangeable.
 */
function revisionsMatch(a: string, b: string): boolean {
  const len = Math.min(a.length, b.length);
  return len >= 7 && a.slice(0, len) === b.slice(0, len);
}

function pinWarnings(resolved: ResolvedBinary, source: string | null): string[] {
  const pin = pinnedLlamaRevision();
  const via = source ? ` Selected via ${source}.` : '';
  const revision = resolved.build?.revision ?? null;

  if (!revision) {
    const against = pin ? `, so it cannot be checked against the pin ${pin.slice(0, 8)}` : '';
    return [
      `could not determine the build identity of ${resolved.path} (no --version banner, no ${BUILD_SIDECAR} beside it)${against}.${via}`,
    ];
  }
  if (pin && !revisionsMatch(pin, revision)) {
    return [
      `engine at ${resolved.path} was built from ${revision.slice(0, 8)} but this checkout pins ${pin.slice(0, 8)} (native/engines/llama-cpp/VERSION) — measurements from this run describe a different engine than the source tree.${via}`,
    ];
  }
  // A matching revision is not a matching binary. The sidecar is the only
  // record of the build *configuration*, and a release can change nothing but
  // cmake flags — 0.1.31 did exactly that (GGML_NATIVE=OFF, BACKEND_DL,
  // CPU_ALL_VARIANTS) at the same upstream commit as 0.1.29. A hand-built tree
  // sitting on the pinned commit therefore looks current by revision while
  // being compiled entirely differently.
  if (!resolved.build?.sidecarPresent) {
    return [
      `no ${BUILD_SIDECAR} beside ${resolved.path} — a hand-built or hand-copied engine. Its revision matches the pin, but the build configuration it was compiled with is unrecorded and may not match the released one.${via}`,
    ];
  }
  return [];
}

/**
 * Resolve the `sd-server` binary. Single-variant engine, so we look
 * directly under `<root>/<platform>/sd-server[.exe]`. Honors
 * GEZEL_SD_SERVER_BIN first — the same env var `spawnTrialDaemon` already
 * hands the daemon — because the packaged-app fallback is macOS-only and
 * `bin/scorecard.ts` spawns `eval:all` with no `--image-bin`. Without the
 * env door a Linux box that has the engine installed still fails every
 * image-gate scenario in 2ms with "no sd-server binary found", which reads
 * as a model failure and silently zeroes petshop across a whole sweep.
 * Returns null when missing (image gen is optional for scenarios that
 * don't need it).
 */
export function resolveSdBinary(): ResolvedBinary | null {
  const envBin = process.env.GEZEL_SD_SERVER_BIN?.trim();
  if (envBin) {
    if (existsSync(envBin)) return { path: envBin, variant: 'env', build: null, warnings: [] };
    throw new Error(`GEZEL_SD_SERVER_BIN is set to "${envBin}" but no file exists there.`);
  }
  // Prefer the CUDA build where one is staged. sd-cpp ships a CUDA binary in
  // the `-cuda` key on Linux (beside llama-server and ds4) and a portable one
  // in the bare key; on a GPU box the portable build is the CPU/Vulkan build,
  // and CPU SDXL is slow enough to change eval OUTCOMES, not just timings —
  // petshop's repair allowance is attempt-based, so a CPU render that never
  // lands inside it fails FAST models while slow ones idle long enough to
  // survive. That reads as a capability difference and is not one.
  //
  // Unlike the product resolvers this does not probe the driver: a dev box
  // with a `-cuda` tree staged is a box that fetched CUDA archives, and
  // `shouldProbeLlamaBackend` already guards the one case (Windows without
  // the NVIDIA driver) where launching a CUDA binary is worse than not
  // finding one. A CUDA binary that cannot load simply fails to launch here,
  // which a trial log shows plainly.
  for (const variant of ['cuda', null] as const) {
    for (const root of lookupRoots()) {
      for (const exe of exeCandidates('sd-server')) {
        const dir = variant ? `${platformKey()}-${variant}` : platformKey();
        const path = join(root, dir, exe);
        if (existsSync(path)) return { path, variant, build: null, warnings: [] };
      }
    }
  }
  return null;
}

/** A local Whisper server for trials with a real recording. Prefer the portable
 * build so transcription can run beside the chat model on smaller GPUs. */
export function resolveWhisperBinary(): string {
  const override = process.env.GEZEL_WHISPER_SERVER_BIN?.trim();
  if (override) {
    if (existsSync(override)) return override;
    throw new Error(`Whisper server does not exist at GEZEL_WHISPER_SERVER_BIN: ${override}`);
  }
  for (const variant of ['', '-metal', '-cuda']) {
    if (variant === '-cuda' && !shouldProbeLlamaBackend('cuda')) continue;
    for (const root of [...lookupRoots(), ...installedAppRoots()]) {
      for (const exe of exeCandidates('whisper-server')) {
        const path = join(root, platformKey() + variant, exe);
        if (existsSync(path)) return path;
      }
    }
  }
  throw new Error(
    'This trial needs local speech recognition. Install whisper-server or set GEZEL_WHISPER_SERVER_BIN.',
  );
}

/**
 * Resolve the `ds4-server` (DeepSeek-V4 / DwarfStar) binary. The staged
 * `metal/` shader dir sits beside it, which `buildDs4Provider` relies on (it
 * launches with cwd = the binary's dir so ds4 finds `./metal/*.metal`).
 * Honors GEZEL_DS4_SERVER_BIN first. Returns null when missing (ds4 is opt-in
 * per trial).
 *
 * Probes the BACKEND-VARIANT directories as well as the bare platform dir.
 * This used to look only under `<root>/<platform>/` on the theory that ds4
 * ships one backend per platform — but on Linux both the local `build.sh` and
 * the shipped release stage it at `<root>/<platform>-cuda/`, so the resolver
 * returned null for a binary sitting right there. `installedAppRoots()` is
 * searched too, matching `resolveLlamaBinary`: a machine with the desktop app
 * installed has a usable engine even with no local build tree.
 */
export function ds4HelpSupportsVision(help: string): boolean {
  return /(?:^|\s)--vision(?:\s|$)/m.test(help);
}

function ds4BinarySupportsVision(path: string): boolean {
  const result = spawnSync(path, ['--help'], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });
  return ds4HelpSupportsVision(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
}

export function resolveDs4Binary(options: { requireVision?: boolean } = {}): ResolvedBinary | null {
  const envBin = process.env.GEZEL_DS4_SERVER_BIN?.trim();
  if (envBin) {
    if (existsSync(envBin)) {
      if (options.requireVision && !ds4BinarySupportsVision(envBin))
        throw new Error(
          `GEZEL_DS4_SERVER_BIN is set to "${envBin}", but that binary does not advertise the required --vision option.`,
        );
      return { path: envBin, variant: 'env', build: null, warnings: [] };
    }
    throw new Error(`GEZEL_DS4_SERVER_BIN is set to "${envBin}" but no file exists there.`);
  }
  const roots = [...lookupRoots(), ...installedAppRoots()];
  let staleVisionCandidate: string | undefined;
  for (const variant of [null, ...LLAMA_BACKEND_PRECEDENCE] as const) {
    const dir = variant ? `${platformKey()}-${variant}` : platformKey();
    for (const root of roots) {
      for (const exe of exeCandidates('ds4-server')) {
        const path = join(root, dir, exe);
        if (!existsSync(path)) continue;
        if (options.requireVision && !ds4BinarySupportsVision(path)) {
          staleVisionCandidate ??= path;
          continue;
        }
        return { path, variant, build: null, warnings: [] };
      }
    }
  }
  if (options.requireVision && staleVisionCandidate)
    throw new Error(
      `Found ds4-server at "${staleVisionCandidate}", but no discovered DS4 binary advertises the required --vision option. Rebuild or fetch the pinned native engine before running this vision eval.`,
    );
  return null;
}
