import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type DiscoverInput,
  cudaArchiveCarries,
  discoverNativeBinaries,
  isCudaArchivePath,
} from './discover.js';
import { duckdbInstallDir } from './duckdb-pin.js';
import { recordLlamaQuarantine } from './llama-quarantine.js';

let home: string;
let nativeBinDir: string;

/**
 * Every case here describes its host through probe overrides, so the real
 * NVIDIA driver of the machine running the suite must not decide a CUDA case.
 */
const discover = (input: DiscoverInput) =>
  discoverNativeBinaries({ cudaBlockerFor: () => null, ...input });

const ENGINE_ENV_VARS = [
  'GEZEL_LLAMA_SERVER_BIN',
  'GEZEL_LLAMA_SERVER_BACKEND',
  'GEZEL_LLAMA_DETECTED_BACKEND',
  'GEZEL_LLAMA_DETECTED_VENDOR',
  'GEZEL_LLAMA_QUARANTINED',
  'GEZEL_LLAMA_CUDA_BLOCKER',
  'GEZEL_DS4_SERVER_BIN',
  'GEZEL_SD_SERVER_BIN',
  'GEZEL_WHISPER_SERVER_BIN',
  'GEZEL_DEVICE_HEALTH_BIN',
  'GEZEL_SANDBOX_BIN',
  'GEZEL_UV_BIN',
  'GEZEL_DUCKDB_BIN',
  'GEZEL_SQLITE_VEC_PATH',
  'GEZEL_NATIVE_BIN_DIR',
] as const;

function clearEnv() {
  for (const v of ENGINE_ENV_VARS) delete process.env[v];
}

/** Stage a fake binary file under `<root>/<subdir>/<name>[.exe]`. */
function stageBinary(
  root: string,
  subdir: string,
  name: string,
  platform: NodeJS.Platform,
): string {
  const ext = platform === 'win32' ? '.exe' : '';
  const dir = join(root, subdir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}${ext}`);
  writeFileSync(path, '');
  return path;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gezel-discover-home-'));
  nativeBinDir = mkdtempSync(join(tmpdir(), 'gezel-discover-bin-'));
  clearEnv();
});
afterEach(() => {
  clearEnv();
  rmSync(home, { recursive: true, force: true });
  rmSync(nativeBinDir, { recursive: true, force: true });
});

describe('discoverNativeBinaries — Windows + NVIDIA (system service case)', () => {
  it("finds the helper in the engine's own archive, but prefers the general one", () => {
    const find = () => {
      clearEnv();
      discover({
        home,
        nativeBinDirOverride: nativeBinDir,
        platform: 'win32',
        arch: 'x64',
        llamaProbeOverride: { fileExists: (p) => p.endsWith('nvcuda.dll') },
      });
      return process.env.GEZEL_DEVICE_HEALTH_BIN;
    };
    stageBinary(nativeBinDir, 'win32-x64-cuda', 'llama-server', 'win32');
    expect(find()).toBeUndefined();
    const beside = stageBinary(nativeBinDir, 'win32-x64-cuda', 'gezel-device-health', 'win32');
    expect(find()).toBe(beside);
    const general = stageBinary(nativeBinDir, 'win32-x64', 'gezel-device-health', 'win32');
    expect(find()).toBe(general);
  });

  it('probes CUDA, resolves the cuda llama-server, and stamps env vars', () => {
    const llamaBin = stageBinary(nativeBinDir, 'win32-x64-cuda', 'llama-server', 'win32');
    const sdBin = stageBinary(nativeBinDir, 'win32-x64', 'sd-server', 'win32');
    const healthBin = stageBinary(nativeBinDir, 'win32-x64', 'gezel-device-health', 'win32');
    const uvBin = stageBinary(nativeBinDir, 'win32-x64', 'uv', 'win32');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p.endsWith('nvcuda.dll'),
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(llamaBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cuda');
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(process.env.GEZEL_LLAMA_DETECTED_VENDOR).toBe('nvidia');
    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(sdBin);
    expect(process.env.GEZEL_DEVICE_HEALTH_BIN).toBe(healthBin);
    expect(process.env.GEZEL_UV_BIN).toBe(uvBin);
    expect(process.env.GEZEL_WHISPER_SERVER_BIN).toBeUndefined();
    expect(result.llamaBackend?.backend).toBe('cuda');
    expect(result.binaries.find((b) => b.name === 'llama-server')?.source).toBe('discovered');
    expect(result.binaries.find((b) => b.name === 'whisper-server')?.source).toBe('not-found');
  });
});

describe('discoverNativeBinaries — gezel- prefixed binaries (post-rename)', () => {
  it('discovers the gezel- prefixed binary that current build scripts emit', () => {
    const sdBin = stageBinary(nativeBinDir, 'linux-x64', 'gezel-sd-server', 'linux');
    const whisperBin = stageBinary(nativeBinDir, 'linux-x64', 'gezel-whisper-server', 'linux');
    const uvBin = stageBinary(nativeBinDir, 'linux-x64', 'uv', 'linux'); // uv stays unprefixed
    // DuckDB is vendored too, but it is NOT in native-bin: it ships as a
    // bundled runtime beside node and pnpm and installs into its own
    // version-keyed directory under the home, so discovery must find it there.
    const duckBin = join(duckdbInstallDir(home), 'duckdb');
    mkdirSync(dirname(duckBin), { recursive: true });
    writeFileSync(duckBin, '');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: { fileExists: () => false }, // no GPU → cpu, deterministic
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(sdBin);
    expect(process.env.GEZEL_WHISPER_SERVER_BIN).toBe(whisperBin);
    expect(process.env.GEZEL_UV_BIN).toBe(uvBin);
    expect(process.env.GEZEL_DUCKDB_BIN).toBe(duckBin);
    expect(result.binaries.find((b) => b.name === 'sd-server')?.source).toBe('discovered');
    expect(result.binaries.find((b) => b.name === 'duckdb')?.source).toBe('discovered');
  });

  it('prefers the gezel- name over a stale legacy bare-named binary', () => {
    // A box that fetched a post-rename release next to a leftover pre-rename
    // build: the gezel- prefixed binary must win the resolution.
    stageBinary(nativeBinDir, 'linux-x64', 'sd-server', 'linux'); // legacy
    const gezelBin = stageBinary(nativeBinDir, 'linux-x64', 'gezel-sd-server', 'linux');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: { fileExists: () => false },
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(gezelBin);
  });
});

describe('discoverNativeBinaries — short-circuits', () => {
  it('is a no-op when env vars are already set by the supervisor', () => {
    process.env.GEZEL_LLAMA_SERVER_BIN = '/already/set/llama-server';
    process.env.GEZEL_DS4_SERVER_BIN = '/already/set/ds4-server';
    process.env.GEZEL_SD_SERVER_BIN = '/already/set/sd-server';
    process.env.GEZEL_WHISPER_SERVER_BIN = '/already/set/whisper-server';
    process.env.GEZEL_DEVICE_HEALTH_BIN = '/already/set/gezel-device-health';
    process.env.GEZEL_SANDBOX_BIN = '/already/set/gezel-sandbox';
    process.env.GEZEL_UV_BIN = '/already/set/uv';
    process.env.GEZEL_DUCKDB_BIN = '/already/set/duckdb';
    process.env.GEZEL_SQLITE_VEC_PATH = '/already/set/vec0.so';

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe('/already/set/llama-server');
    expect(process.env.GEZEL_SD_SERVER_BIN).toBe('/already/set/sd-server');
    for (const entry of result.binaries) {
      expect(entry.source).toBe('pre-set');
    }
    expect(result.llamaBackend).toBeUndefined();
  });

  it('publishes the backend a pre-set llama-server records beside itself', () => {
    const bin = stageBinary(nativeBinDir, 'custom', 'llama-server', 'linux');
    writeFileSync(
      join(dirname(bin), 'gezel-llama-build.json'),
      JSON.stringify({ engine: 'llama-cpp', backend: 'cuda' }),
    );
    process.env.GEZEL_LLAMA_SERVER_BIN = bin;

    discover({ home, platform: 'linux', arch: 'x64' });

    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cuda');
  });

  it('keeps a backend the supervisor set, and stays silent about an unlabeled build', () => {
    const bin = stageBinary(nativeBinDir, 'custom', 'llama-server', 'linux');
    process.env.GEZEL_LLAMA_SERVER_BIN = bin;
    discover({ home, platform: 'linux', arch: 'x64' });
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBeUndefined();

    writeFileSync(
      join(dirname(bin), 'gezel-llama-build.json'),
      JSON.stringify({ engine: 'llama-cpp', backend: 'cuda' }),
    );
    process.env.GEZEL_LLAMA_SERVER_BACKEND = 'vulkan';
    discover({ home, platform: 'linux', arch: 'x64' });
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('vulkan');
  });

  it('still publishes detected backend + vendor even when no binary is bundled', () => {
    // Linux NVIDIA host, but no native-bin dir mounted — happens in
    // bare CLI launches (the CLI doesn't stamp GEZEL_NATIVE_BIN_DIR).
    // The Settings dropdown still needs detected-backend / vendor so
    // the user can see what hardware they're on.
    const result = discover({
      home,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
        readDir: (p) => (p === '/sys/class/drm' ? ['card0'] : []),
        readFileText: (p) => (p === '/sys/class/drm/card0/device/vendor' ? '0x10de\n' : undefined),
      },
    });

    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(process.env.GEZEL_LLAMA_DETECTED_VENDOR).toBe('nvidia');
    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBeUndefined();
    expect(result.binaries.find((b) => b.name === 'llama-server')?.source).toBe(
      'no-native-bin-dir',
    );
  });

  it('returns no-platform-key entries on unsupported platforms', () => {
    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'freebsd' as NodeJS.Platform,
      arch: 'x64',
    });

    for (const entry of result.binaries) {
      expect(entry.source).toBe('no-platform-key');
    }
    expect(result.llamaBackend).toBeUndefined();
  });
});

describe('discoverNativeBinaries — Apple Silicon', () => {
  it('picks Metal and resolves the variant-less darwin-arm64 subdir', () => {
    // Mac ships one llama-server binary (Metal); the discover code's
    // variant fallback resolves <root>/darwin-arm64/ when the
    // -metal subdir is missing.
    const llamaBin = stageBinary(nativeBinDir, 'darwin-arm64', 'llama-server', 'darwin');
    const uvBin = stageBinary(nativeBinDir, 'darwin-arm64', 'uv', 'darwin');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'darwin',
      arch: 'arm64',
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(llamaBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('metal');
    expect(process.env.GEZEL_UV_BIN).toBe(uvBin);
    expect(result.llamaBackend?.backend).toBe('metal');
  });
});

describe('discoverNativeBinaries — Linux + AMD Vulkan', () => {
  it('probes Vulkan and resolves the vulkan llama-server', () => {
    const llamaBin = stageBinary(nativeBinDir, 'linux-x64-vulkan', 'llama-server', 'linux');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        // No CUDA, has Vulkan loader.
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libvulkan.so.1',
        readDir: (p) => (p === '/sys/class/drm' ? ['card0'] : []),
        readFileText: (p) => (p === '/sys/class/drm/card0/device/vendor' ? '0x1002\n' : undefined),
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(llamaBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('vulkan');
    expect(process.env.GEZEL_LLAMA_DETECTED_VENDOR).toBe('amd');
    expect(result.llamaBackend?.backend).toBe('vulkan');
  });
});

describe('discoverNativeBinaries — Linux ARM64 packaging fallback', () => {
  it('uses the CPU build when Vulkan is detected but no ARM64 Vulkan build is bundled', () => {
    const cpuBin = stageBinary(nativeBinDir, 'linux-arm64-cpu', 'gezel-llama-server', 'linux');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'arm64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/aarch64-linux-gnu/libvulkan.so.1',
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(cpuBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cpu');
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('vulkan');
    expect(result.llamaBackend).toMatchObject({
      backend: 'cpu',
      detectedBackend: 'vulkan',
    });
    expect(result.llamaBackend?.reason).toContain('no bundled vulkan binary, using cpu');
    expect(result.binaries.find((b) => b.name === 'llama-server')).toMatchObject({
      source: 'discovered',
      path: cpuBin,
      variant: 'cpu',
    });
  });

  it('does not silently replace an explicit Vulkan override with CPU', () => {
    stageBinary(nativeBinDir, 'linux-arm64-cpu', 'gezel-llama-server', 'linux');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'arm64',
      llamaCppBackendOverride: 'vulkan',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/aarch64-linux-gnu/libvulkan.so.1',
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBeUndefined();
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBeUndefined();
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('vulkan');
    expect(result.binaries.find((b) => b.name === 'llama-server')).toMatchObject({
      source: 'not-found',
      variant: 'vulkan',
    });
  });
});

describe('discoverNativeBinaries — automatic backend cascade', () => {
  it('falls back from CUDA to Vulkan before CPU when the CUDA build is absent', () => {
    const vulkanBin = stageBinary(nativeBinDir, 'linux-x64-vulkan', 'gezel-llama-server', 'linux');
    stageBinary(nativeBinDir, 'linux-x64-cpu', 'gezel-llama-server', 'linux');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(vulkanBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('vulkan');
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(result.llamaBackend).toMatchObject({
      backend: 'vulkan',
      detectedBackend: 'cuda',
    });
    expect(result.binaries.find((b) => b.name === 'llama-server')).toMatchObject({
      source: 'discovered',
      path: vulkanBin,
      variant: 'vulkan',
    });
  });

  it('falls through a missing Vulkan build to CPU when CUDA is also absent', () => {
    const cpuBin = stageBinary(nativeBinDir, 'linux-x64-cpu', 'gezel-llama-server', 'linux');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(cpuBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cpu');
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(result.llamaBackend).toMatchObject({
      backend: 'cpu',
      detectedBackend: 'cuda',
    });
  });
});

describe('discoverNativeBinaries — override', () => {
  it('honours config.llamaCppBackendOverride for the chosen variant', () => {
    // CUDA driver present, but user pinned CPU. Should resolve the
    // CPU binary, not the CUDA one.
    const cpuBin = stageBinary(nativeBinDir, 'win32-x64-cpu', 'llama-server', 'win32');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'x64',
      llamaCppBackendOverride: 'cpu',
      llamaProbeOverride: {
        fileExists: (p) => p.endsWith('nvcuda.dll'),
      },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(cpuBin);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cpu');
    // detected stays cuda — the dropdown still needs to offer the upgrade.
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(result.llamaBackend?.backend).toBe('cpu');
    expect(result.llamaBackend?.detectedBackend).toBe('cuda');
  });
});

describe('discoverNativeBinaries — a bundled build that cannot run here', () => {
  /**
   * Reproduces the shape of the field incident: an NVIDIA box where the
   * probe correctly says CUDA, the CUDA binary is present, and the CUDA
   * binary dies on launch. Before the quarantine existed, resolution kept
   * handing back the same unrunnable build on every request while the
   * working Vulkan build sat in the next directory.
   */
  function stageAllVariants() {
    return {
      cuda: stageBinary(nativeBinDir, 'linux-x64-cuda', 'gezel-llama-server', 'linux'),
      vulkan: stageBinary(nativeBinDir, 'linux-x64-vulkan', 'gezel-llama-server', 'linux'),
      cpu: stageBinary(nativeBinDir, 'linux-x64-cpu', 'gezel-llama-server', 'linux'),
    };
  }

  const cudaProbe = { fileExists: (p: string) => p.endsWith('libcuda.so.1') };

  it('demotes to the next backend and says so', () => {
    const bins = stageAllVariants();
    recordLlamaQuarantine(home, {
      backend: 'cuda',
      binaryPath: bins.cuda,
      signal: 'SIGILL',
      reason: 'crashed with SIGILL before the engine became ready',
    });
    const warnings: string[] = [];

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: cudaProbe,
      logger: { warn: (m) => void warnings.push(m) },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(bins.vulkan);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('vulkan');
    // The dropdown must still offer CUDA — the hardware has it, and the
    // user needs a way back after fixing the cause.
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(result.llamaBackend?.backend).toBe('vulkan');
    expect(result.llamaBackend?.quarantined).toEqual(['cuda']);
    expect(result.llamaBackend?.reason).toContain('quarantined');
    expect(warnings.some((w) => w.includes('quarantined') && w.includes('SIGILL'))).toBe(true);
  });

  it('passes over a CUDA build the NVIDIA driver cannot run, without quarantining it', () => {
    const bins = stageAllVariants();
    const warnings: string[] = [];

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: cudaProbe,
      cudaBlockerFor: () => ({
        kind: 'restart-required',
        installed: '580.95.05',
        loaded: '570.86.10',
        detail: 'NVIDIA driver library 580.95.05 does not match the loaded kernel module 570.86.10',
      }),
      logger: { warn: (m) => void warnings.push(m) },
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(bins.vulkan);
    expect(process.env.GEZEL_LLAMA_DETECTED_BACKEND).toBe('cuda');
    expect(result.llamaBackend?.cudaBlocker?.kind).toBe('restart-required');
    expect(JSON.parse(process.env.GEZEL_LLAMA_CUDA_BLOCKER ?? '{}').kind).toBe('restart-required');
    // A driver state is not a crash: nothing is written down, nothing to lift.
    expect(result.llamaBackend?.quarantined).toBeUndefined();
    expect(process.env.GEZEL_LLAMA_QUARANTINED).toBeUndefined();
    expect(result.llamaBackend?.reason).toContain('cuda passed over (restart-required)');
    expect(warnings.some((w) => w.includes('passed over') && w.includes('570.86.10'))).toBe(true);
  });

  it('re-enables the backend once the binary is replaced', () => {
    const bins = stageAllVariants();
    recordLlamaQuarantine(home, {
      backend: 'cuda',
      binaryPath: bins.cuda,
      signal: 'SIGILL',
      reason: 'crashed with SIGILL before the engine became ready',
    });
    // A native release lands a repaired build at the same path.
    writeFileSync(bins.cuda, 'rebuilt with portable CPU dispatch');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: cudaProbe,
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(bins.cuda);
    expect(result.llamaBackend?.backend).toBe('cuda');
    expect(result.llamaBackend?.quarantined).toBeUndefined();
  });

  it('respects an explicit pin rather than overriding the user', () => {
    const bins = stageAllVariants();
    recordLlamaQuarantine(home, {
      backend: 'cuda',
      binaryPath: bins.cuda,
      signal: 'SIGILL',
      reason: 'crashed with SIGILL before the engine became ready',
    });

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaCppBackendOverride: 'cuda',
      llamaProbeOverride: cudaProbe,
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(bins.cuda);
    expect(result.llamaBackend?.backend).toBe('cuda');
  });
});

describe('discoverNativeBinaries — sd-server CUDA preference', () => {
  // sd-cpp ships BOTH a portable build in the bare key and a CUDA build in
  // the `-cuda` key, and installers stage every variant — so the choice is a
  // host-capability question, not a fact about where the archive lives.
  it('prefers the CUDA sd-server when this host resolves the CUDA backend', () => {
    stageBinary(nativeBinDir, 'linux-x64-cuda', 'gezel-llama-server', 'linux');
    const cudaSd = stageBinary(nativeBinDir, 'linux-x64-cuda', 'gezel-sd-server', 'linux');
    stageBinary(nativeBinDir, 'linux-x64', 'gezel-sd-server', 'linux');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
      },
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(cudaSd);
  });

  // The load-bearing negative. A CUDA-linked binary dies at exec on a host
  // with no CUDA runtime, and the `-cuda` directory is present there because
  // the installer stages every variant — so "the file exists" must not be
  // enough to pick it.
  it('takes the portable sd-server when the host cannot run CUDA', () => {
    stageBinary(nativeBinDir, 'linux-x64-cpu', 'gezel-llama-server', 'linux');
    stageBinary(nativeBinDir, 'linux-x64-cuda', 'gezel-sd-server', 'linux');
    const portableSd = stageBinary(nativeBinDir, 'linux-x64', 'gezel-sd-server', 'linux');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: { fileExists: () => false },
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(portableSd);
  });

  it('falls back to the bare key on a CUDA host whose tree predates the CUDA sd leg', () => {
    stageBinary(nativeBinDir, 'linux-x64-cuda', 'gezel-llama-server', 'linux');
    const portableSd = stageBinary(nativeBinDir, 'linux-x64', 'gezel-sd-server', 'linux');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'linux',
      arch: 'x64',
      llamaProbeOverride: {
        fileExists: (p) => p === '/usr/lib/x86_64-linux-gnu/libcuda.so.1',
      },
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(portableSd);
  });
});

describe('discoverNativeBinaries — sqlite-vec', () => {
  const discoverWindowsArm = () =>
    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: { fileExists: () => false },
    });

  it('stamps the native release extension, which keeps its upstream file name', () => {
    mkdirSync(join(nativeBinDir, 'win32-arm64'), { recursive: true });
    const extension = join(nativeBinDir, 'win32-arm64', 'vec0.dll');
    writeFileSync(extension, '');

    const result = discoverWindowsArm();

    expect(process.env.GEZEL_SQLITE_VEC_PATH).toBe(extension);
    expect(result.binaries.find((b) => b.name === 'sqlite-vec')).toEqual({
      name: 'sqlite-vec',
      source: 'discovered',
      path: extension,
    });
  });

  it('leaves the variable unset where the native release has no extension', () => {
    const result = discoverWindowsArm();

    expect(process.env.GEZEL_SQLITE_VEC_PATH).toBeUndefined();
    expect(result.binaries.find((b) => b.name === 'sqlite-vec')?.source).toBe('not-found');
  });

  it('keeps an operator-set path', () => {
    process.env.GEZEL_SQLITE_VEC_PATH = '/opt/custom/vec0.dll';

    const result = discoverWindowsArm();

    expect(process.env.GEZEL_SQLITE_VEC_PATH).toBe('/opt/custom/vec0.dll');
    expect(result.binaries.find((b) => b.name === 'sqlite-vec')?.source).toBe('pre-set');
  });
});

describe('discoverNativeBinaries — Windows on ARM with an NVIDIA GPU (RTX Spark)', () => {
  const nvidiaDriver = { fileExists: (p: string) => p.endsWith('nvcuda.dll') };

  it('runs the CUDA llama-server', () => {
    stageBinary(nativeBinDir, 'win32-arm64-cpu', 'gezel-llama-server', 'win32');
    const cuda = stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-llama-server', 'win32');

    const result = discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(cuda);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cuda');
    expect(result.llamaBackend?.detectedBackend).toBe('cuda');
  });

  it('falls back to the CPU build when the native release carries no CUDA archive', () => {
    const cpu = stageBinary(nativeBinDir, 'win32-arm64-cpu', 'gezel-llama-server', 'win32');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(cpu);
    expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe('cpu');
  });

  it('runs the CUDA sd-server the same archive carries', () => {
    stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-llama-server', 'win32');
    const cudaSd = stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-sd-server', 'win32');
    stageBinary(nativeBinDir, 'win32-arm64', 'gezel-sd-server', 'win32');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(cudaSd);
    expect(isCudaArchivePath(cudaSd)).toBe(true);
  });

  it('runs the CUDA whisper-server the same archive carries', () => {
    stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-llama-server', 'win32');
    const cudaWhisper = stageBinary(
      nativeBinDir,
      'win32-arm64-cuda',
      'gezel-whisper-server',
      'win32',
    );
    stageBinary(nativeBinDir, 'win32-arm64', 'gezel-whisper-server', 'win32');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_WHISPER_SERVER_BIN).toBe(cudaWhisper);
  });

  // native-v0.1.52's win32-arm64-cuda archive predates the CUDA whisper-server.
  it('keeps the CPU whisper-server when the CUDA archive has none', () => {
    stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-llama-server', 'win32');
    const portableWhisper = stageBinary(
      nativeBinDir,
      'win32-arm64',
      'gezel-whisper-server',
      'win32',
    );

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_WHISPER_SERVER_BIN).toBe(portableWhisper);
  });

  it('keeps the CPU sd-server on Windows on ARM without the NVIDIA driver', () => {
    stageBinary(nativeBinDir, 'win32-arm64-cpu', 'gezel-llama-server', 'win32');
    stageBinary(nativeBinDir, 'win32-arm64-cuda', 'gezel-sd-server', 'win32');
    const portableSd = stageBinary(nativeBinDir, 'win32-arm64', 'gezel-sd-server', 'win32');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'arm64',
      llamaProbeOverride: { fileExists: () => false },
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(portableSd);
    expect(isCudaArchivePath(portableSd)).toBe(false);
  });

  it('says which CUDA archives carry which engines', () => {
    expect(cudaArchiveCarries('sd-server', 'linux', 'x64')).toBe(true);
    expect(cudaArchiveCarries('sd-server', 'win32', 'arm64')).toBe(true);
    expect(cudaArchiveCarries('sd-server', 'win32', 'x64')).toBe(false);
    expect(cudaArchiveCarries('whisper-server', 'win32', 'arm64')).toBe(true);
    expect(cudaArchiveCarries('whisper-server', 'linux', 'arm64')).toBe(false);
    expect(cudaArchiveCarries('uv', 'win32', 'arm64')).toBe(false);
  });

  it('leaves Windows x64 on its portable sd-server, which its CUDA archive lacks', () => {
    stageBinary(nativeBinDir, 'win32-x64-cuda', 'gezel-llama-server', 'win32');
    stageBinary(nativeBinDir, 'win32-x64-cuda', 'gezel-sd-server', 'win32');
    const portableSd = stageBinary(nativeBinDir, 'win32-x64', 'gezel-sd-server', 'win32');

    discover({
      home,
      nativeBinDirOverride: nativeBinDir,
      platform: 'win32',
      arch: 'x64',
      llamaProbeOverride: nvidiaDriver,
    });

    expect(process.env.GEZEL_SD_SERVER_BIN).toBe(portableSd);
  });
});
