import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EVAL_MODEL_ROOTS_ENV,
  adoptHistoricalLlamaCppAlias,
  assertMlxSourceComplete,
  cloneModelDirIntoTrial,
  ensureWarmModel,
  findReadOnlyModelDir,
  isModelInstalled,
  linkModelIntoTrial,
  readOnlyModelRoots,
  shouldHardLinkModelFile,
  staleInstallReason,
} from './model-cache.ts';
import { _resetSourceIndexCache } from './model-sources.ts';

const spawnMocks = vi.hoisted(() => ({
  spawnTrialDaemon: vi.fn(),
  shutdownTrialDaemon: vi.fn(),
}));

vi.mock('./spawn.ts', () => spawnMocks);

function makeDir(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'gezel-mlx-src-'));
  for (const f of files) writeFileSync(join(dir, f), 'x');
  return dir;
}

// Staleness is defined against the catalog index, so these tests pin a
// synthetic one rather than the committed content — otherwise a routine
// gilde bump would rewrite the expectations.
const originalGildeDataDir = process.env.GEZEL_GILDE_DATA_DIR;
let syntheticDataDir: string | undefined;

function useSyntheticIndex(manifests: Array<Record<string, unknown>>): void {
  syntheticDataDir = mkdtempSync(join(tmpdir(), 'gezel-model-cache-catalog-'));
  const chatModelsDir = join(syntheticDataDir, 'chat-models');
  mkdirSync(chatModelsDir, { recursive: true });
  writeFileSync(
    join(chatModelsDir, 'index.json'),
    JSON.stringify({ entries: manifests.map((manifest) => ({ manifest })) }),
  );
  process.env.GEZEL_GILDE_DATA_DIR = syntheticDataDir;
  _resetSourceIndexCache();
}

/** Install-side manifest as the install pipeline writes it. */
function writeInstall(
  root: string,
  modelId: string,
  manifest: Record<string, unknown>,
  extraFiles: string[] = [],
  engine: 'llama-cpp' | 'ds4' | 'mlx' = 'llama-cpp',
): string {
  const dir = join(root, 'engines', engine, 'models', modelId);
  mkdirSync(dir, { recursive: true });
  if (manifest.weightsFilename)
    writeFileSync(join(dir, String(manifest.weightsFilename)), 'weights');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  for (const f of extraFiles) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), 'draft');
  }
  return dir;
}

afterEach(() => {
  spawnMocks.spawnTrialDaemon.mockReset();
  spawnMocks.shutdownTrialDaemon.mockReset();
  if (originalGildeDataDir === undefined) delete process.env.GEZEL_GILDE_DATA_DIR;
  else process.env.GEZEL_GILDE_DATA_DIR = originalGildeDataDir;
  _resetSourceIndexCache();
  if (syntheticDataDir) rmSync(syntheticDataDir, { recursive: true, force: true });
  syntheticDataDir = undefined;
});

describe('ensureWarmModel', () => {
  it('forwards cancellation, suppresses product companions, and exposes any unexpected one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-warm-'));
    const modelId = 'warm-test-model';
    const modelDir = join(root, 'engines', 'llama-cpp', 'models', modelId);
    const controller = new AbortController();
    const logs: string[] = [];
    const install = vi.fn(
      async (
        _id: string,
        onEvent: (event: Record<string, unknown>) => void,
        _signal?: AbortSignal,
        _options?: { skipCompanion?: boolean },
      ) => {
        onEvent({
          type: 'companion',
          kind: 'image-recognition',
          id: 'vision-test',
          name: 'Vision Test',
          bytesWritten: 50,
          totalBytes: 100,
        });
        mkdirSync(modelDir, { recursive: true });
        writeFileSync(join(modelDir, 'weights.gguf'), 'weights');
        writeFileSync(
          join(modelDir, 'manifest.json'),
          JSON.stringify({ weightsFilename: 'weights.gguf' }),
        );
        onEvent({ type: 'done', id: modelId });
      },
    );
    spawnMocks.spawnTrialDaemon.mockResolvedValue({
      client: {
        updateConfig: vi.fn().mockResolvedValue(undefined),
        installLlamaCppModel: install,
      },
    });
    spawnMocks.shutdownTrialDaemon.mockResolvedValue(undefined);

    try {
      await ensureWarmModel({
        cacheRoot: root,
        engine: 'llama-cpp',
        modelId,
        llamaBin: 'fake-llama-server',
        signal: controller.signal,
        log: (line) => logs.push(line),
      });

      expect(install).toHaveBeenCalledWith(modelId, expect.any(Function), controller.signal, {
        skipCompanion: true,
      });
      expect(logs.join('\n')).toContain(
        'unexpected companion Vision Test: 50% (50/100) despite skipCompanion',
      );
      expect(spawnMocks.shutdownTrialDaemon).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not spawn a warm daemon when cancellation already fired', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      ensureWarmModel({
        cacheRoot: join(tmpdir(), 'gezel-model-warm-aborted'),
        engine: 'llama-cpp',
        modelId: 'warm-test-model',
        llamaBin: 'fake-llama-server',
        signal: controller.signal,
        log: () => {},
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(spawnMocks.spawnTrialDaemon).not.toHaveBeenCalled();
  });

  it('fails closed offline when the requested model is not installed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-offline-missing-'));
    try {
      await expect(
        ensureWarmModel({
          cacheRoot: root,
          engine: 'llama-cpp',
          modelId: 'offline-missing-model',
          llamaBin: 'fake-llama-server',
          offline: true,
          log: () => {},
        }),
      ).rejects.toThrow('offline mode requires a complete current local install');
      expect(spawnMocks.spawnTrialDaemon).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed offline without evicting a stale installed model', async () => {
    const modelId = 'offline-stale-model';
    useSyntheticIndex([
      {
        id: modelId,
        name: 'Offline Stale Model',
        version: '2.0.0',
        llamaCpp: {
          huggingfaceRepo: 'example/offline-stale-model',
          filename: 'current.gguf',
          sha256: 'a'.repeat(64),
          approxSizeBytes: 7,
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-offline-stale-'));
    const modelDir = writeInstall(root, modelId, { weightsFilename: 'old.gguf' });
    const oldWeightsPath = join(modelDir, 'old.gguf');
    try {
      await expect(
        ensureWarmModel({
          cacheRoot: root,
          engine: 'llama-cpp',
          modelId,
          llamaBin: 'fake-llama-server',
          offline: true,
          log: () => {},
        }),
      ).rejects.toThrow('offline mode refuses to refresh stale');
      expect(existsSync(oldWeightsPath)).toBe(true);
      expect(spawnMocks.spawnTrialDaemon).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('tops up a missing sidecar without evicting the weights already on disk', async () => {
    const modelId = 'glm-5.3-flash-320b-q2';
    useSyntheticIndex([
      {
        id: modelId,
        name: 'GLM 5.3 Flash',
        version: '1.0.0',
        ds4: {
          huggingfaceRepo: 'antirez/glm-5.3-flash-gguf',
          filename: 'weights.gguf',
          sha256: 'a'.repeat(64),
          approxSizeBytes: 96505816384,
          visionEncoder: {
            filename: 'vision.gguf',
            sha256: 'b'.repeat(64),
            sizeBytes: 1127280960,
          },
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-ds4-topup-'));
    // A complete, identity-correct install that predates the catalog growing
    // a vision encoder — exactly the state a 96 GiB GLM download lands in.
    const modelDir = writeInstall(root, modelId, { weightsFilename: 'weights.gguf' }, [], 'ds4');
    const weightsPath = join(modelDir, 'weights.gguf');
    writeFileSync(weightsPath, 'the-expensive-bytes');

    const installDs4Model = vi.fn(async (_id: string, onEvent: (event: object) => void) => {
      // The whole point of the fix: the weights survive to be reused by
      // `planReusableFiles` instead of being deleted and refetched.
      expect(readFileSync(weightsPath, 'utf8')).toBe('the-expensive-bytes');
      writeFileSync(join(modelDir, 'vision.gguf'), 'vision');
      writeFileSync(
        join(modelDir, 'manifest.json'),
        JSON.stringify({ weightsFilename: 'weights.gguf', visionEncoderFilename: 'vision.gguf' }),
      );
      onEvent({ type: 'done', id: modelId });
    });
    spawnMocks.spawnTrialDaemon.mockResolvedValue({
      client: { updateConfig: vi.fn().mockResolvedValue(undefined), installDs4Model },
    });
    spawnMocks.shutdownTrialDaemon.mockResolvedValue(undefined);

    const logs: string[] = [];
    try {
      await ensureWarmModel({
        cacheRoot: root,
        engine: 'ds4',
        modelId,
        log: (line) => logs.push(line),
      });
      expect(readFileSync(weightsPath, 'utf8')).toBe('the-expensive-bytes');
      expect(logs.join('\n')).toContain('topping up in place');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('still evicts when the catalog repoints at different weights', async () => {
    const modelId = 'glm-5.3-flash-320b-q2';
    useSyntheticIndex([
      {
        id: modelId,
        name: 'GLM 5.3 Flash',
        version: '1.0.0',
        ds4: {
          huggingfaceRepo: 'antirez/glm-5.3-flash-gguf',
          filename: 'requantized.gguf',
          sha256: 'c'.repeat(64),
          approxSizeBytes: 96505816384,
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-ds4-evict-'));
    const modelDir = writeInstall(root, modelId, { weightsFilename: 'weights.gguf' }, [], 'ds4');
    writeFileSync(join(modelDir, 'weights.gguf'), 'superseded-bytes');

    const installDs4Model = vi.fn(async (_id: string, onEvent: (event: object) => void) => {
      // Wrong bytes must not survive into a measurement.
      expect(existsSync(join(modelDir, 'weights.gguf'))).toBe(false);
      // The eviction removed the directory itself, as the real install path
      // then recreates it.
      mkdirSync(modelDir, { recursive: true });
      writeFileSync(join(modelDir, 'requantized.gguf'), 'fresh');
      writeFileSync(
        join(modelDir, 'manifest.json'),
        JSON.stringify({ weightsFilename: 'requantized.gguf' }),
      );
      onEvent({ type: 'done', id: modelId });
    });
    spawnMocks.spawnTrialDaemon.mockResolvedValue({
      client: { updateConfig: vi.fn().mockResolvedValue(undefined), installDs4Model },
    });
    spawnMocks.shutdownTrialDaemon.mockResolvedValue(undefined);

    const logs: string[] = [];
    try {
      await ensureWarmModel({
        cacheRoot: root,
        engine: 'ds4',
        modelId,
        log: (line) => logs.push(line),
      });
      expect(logs.join('\n')).toContain('evicting and refetching');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('warms ds4 through its own install route, including declared vision sidecars', async () => {
    const modelId = 'glm-5.3-flash-320b-q2';
    // Pin the catalog, per this file's convention. Without it the test read
    // the committed content, where it passed only because the id was absent
    // and the identity lookup returned nothing to compare against — so the
    // post-install check the test's own name describes was never exercised.
    useSyntheticIndex([
      {
        id: modelId,
        name: 'GLM 5.3 Flash',
        version: '1.0.0',
        ds4: {
          huggingfaceRepo: 'antirez/glm-5.3-flash-gguf',
          filename: 'weights.gguf',
          sha256: 'a'.repeat(64),
          approxSizeBytes: 96505816384,
          visionEncoder: {
            filename: 'vision.gguf',
            sha256: 'b'.repeat(64),
            sizeBytes: 1127280960,
          },
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-ds4-warm-'));
    const modelDir = join(root, 'engines', 'ds4', 'models', modelId);
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(join(modelDir, 'weights.gguf.partial'), 'resume me');
    const updateConfig = vi.fn().mockResolvedValue(undefined);
    const installDs4Model = vi.fn(async (_id: string, onEvent: (event: object) => void) => {
      // ds4 weights are 90-200+ GiB; eval warm-up must preserve the product
      // downloader's resumable partial instead of forcing a fresh transfer.
      expect(readFileSync(join(modelDir, 'weights.gguf.partial'), 'utf8')).toBe('resume me');
      writeFileSync(join(modelDir, 'weights.gguf'), 'weights');
      writeFileSync(join(modelDir, 'vision.gguf'), 'vision');
      writeFileSync(
        join(modelDir, 'manifest.json'),
        JSON.stringify({
          weightsFilename: 'weights.gguf',
          visionEncoderFilename: 'vision.gguf',
        }),
      );
      onEvent({ type: 'done', id: modelId });
    });
    spawnMocks.spawnTrialDaemon.mockResolvedValue({
      client: { updateConfig, installDs4Model },
    });
    spawnMocks.shutdownTrialDaemon.mockResolvedValue(undefined);

    try {
      await ensureWarmModel({
        cacheRoot: root,
        engine: 'ds4',
        modelId,
        log: () => {},
      });

      expect(updateConfig).toHaveBeenCalledWith({
        provider: 'ds4',
        defaultModel: { ds4: modelId },
        firstRunCompleted: true,
        nightShift: { enabled: false },
        meesterStatus: { enabled: false },
        digest: { enabled: false },
        autoRecall: { enabled: false },
      });
      expect(installDs4Model).toHaveBeenCalledWith(modelId, expect.any(Function), undefined);
      expect(spawnMocks.shutdownTrialDaemon).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves a resumable llama.cpp partial before invoking the verified installer', async () => {
    const modelId = 'qwen3.8-flash-next-iq3';
    // Pin the catalog, per this file's convention. Gilde 0.3.21 gave this id a
    // Metal-only drafter, which made the post-install check resolve a
    // llama-server binary and fail on a runner that has none.
    useSyntheticIndex([
      {
        id: modelId,
        name: 'Qwen3.8 Flash Next',
        version: '1.0.0',
        llamaCpp: {
          huggingfaceRepo: 'unsloth/Qwen3.8-Flash-Next-GGUF',
          filename: 'weights.gguf',
          sha256: 'a'.repeat(64),
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-llama-warm-'));
    const modelDir = join(root, 'engines', 'llama-cpp', 'models', modelId);
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(join(modelDir, 'weights.gguf.partial'), 'resume me');
    const updateConfig = vi.fn().mockResolvedValue(undefined);
    const installLlamaCppModel = vi.fn(async (_id: string, onEvent: (event: object) => void) => {
      expect(readFileSync(join(modelDir, 'weights.gguf.partial'), 'utf8')).toBe('resume me');
      writeFileSync(join(modelDir, 'weights.gguf'), 'weights');
      writeFileSync(
        join(modelDir, 'manifest.json'),
        JSON.stringify({ weightsFilename: 'weights.gguf' }),
      );
      onEvent({ type: 'done', id: modelId });
    });
    spawnMocks.spawnTrialDaemon.mockResolvedValue({
      client: { updateConfig, installLlamaCppModel },
    });
    spawnMocks.shutdownTrialDaemon.mockResolvedValue(undefined);

    try {
      await ensureWarmModel({
        cacheRoot: root,
        engine: 'llama-cpp',
        modelId,
        llamaBin: 'fake-llama-server',
        log: () => {},
      });

      expect(updateConfig).toHaveBeenCalledWith({
        provider: 'llama-cpp',
        defaultModel: { 'llama-cpp': modelId },
        firstRunCompleted: true,
        nightShift: { enabled: false },
        meesterStatus: { enabled: false },
        digest: { enabled: false },
        autoRecall: { enabled: false },
      });
      expect(installLlamaCppModel).toHaveBeenCalledWith(modelId, expect.any(Function), undefined, {
        skipCompanion: true,
      });
      expect(spawnMocks.shutdownTrialDaemon).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('assertMlxSourceComplete', () => {
  it('passes for a complete install (manifest + safetensors, no partials)', () => {
    const dir = makeDir(['manifest.json', 'model-00001-of-00002.safetensors', 'config.json']);
    expect(() => assertMlxSourceComplete(dir, 'qwen3.5-9b-q4')).not.toThrow();
  });

  it('throws "incomplete download" when .partial files are present (the gemma4-12b case)', () => {
    const dir = makeDir([
      'config.json.partial',
      'model-00001-of-00003.safetensors.partial',
      'tokenizer.json.partial',
    ]);
    expect(() => assertMlxSourceComplete(dir, 'gemma4-12b-q4')).toThrowError(
      /incomplete download.*\.partial file/s,
    );
  });

  it('throws when the manifest.json install marker is missing', () => {
    const dir = makeDir(['model-00001-of-00002.safetensors', 'config.json']);
    expect(() => assertMlxSourceComplete(dir, 'somemodel')).toThrowError(/no manifest\.json/);
  });

  it('throws when no .safetensors weights are present', () => {
    const dir = makeDir(['manifest.json', 'config.json']);
    expect(() => assertMlxSourceComplete(dir, 'somemodel')).toThrowError(
      /no \.safetensors weights/,
    );
  });

  it('throws "not found" for a missing dir, pointing at how to install', () => {
    expect(() => assertMlxSourceComplete(join(tmpdir(), 'no-such-mlx-dir-zzz'), 'm')).toThrowError(
      /MLX model not found.*Install m via the app/s,
    );
  });
});

describe('isModelInstalled', () => {
  it('requires both a valid manifest and the weights file named by it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-complete-'));
    const modelDir = join(root, 'engines', 'sd-cpp', 'models', 'sdxl-lightning-4step');
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(join(modelDir, 'weights.safetensors.partial'), 'unfinished');

    await expect(isModelInstalled(root, 'sd-cpp', 'sdxl-lightning-4step')).resolves.toBe(false);

    writeFileSync(
      join(modelDir, 'manifest.json'),
      JSON.stringify({ weightsFilename: 'weights.safetensors' }),
    );
    await expect(isModelInstalled(root, 'sd-cpp', 'sdxl-lightning-4step')).resolves.toBe(false);

    writeFileSync(join(modelDir, 'weights.safetensors'), 'complete');
    await expect(isModelInstalled(root, 'sd-cpp', 'sdxl-lightning-4step')).resolves.toBe(true);
  });
});

describe('linkModelIntoTrial', () => {
  it('materializes a real model directory instead of a rejected directory symlink', async () => {
    const cacheRoot = mkdtempSync(join(tmpdir(), 'gezel-model-cache-'));
    const trialHome = mkdtempSync(join(tmpdir(), 'gezel-model-trial-'));
    const source = join(cacheRoot, 'engines', 'mlx', 'models', 'ornith1.5-9b-q4');
    mkdirSync(join(source, 'nested'), { recursive: true });
    writeFileSync(join(source, 'manifest.json'), '{"model":"ornith"}');
    writeFileSync(join(source, 'nested', 'weights.safetensors'), 'weights');

    try {
      await linkModelIntoTrial({
        cacheRoot,
        trialHome,
        engine: 'mlx',
        modelId: 'ornith1.5-9b-q4',
      });

      const destination = join(trialHome, 'engines', 'mlx', 'models', 'ornith1.5-9b-q4');
      expect(lstatSync(destination).isDirectory()).toBe(true);
      expect(lstatSync(destination).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(destination, 'manifest.json'), 'utf8')).toContain('ornith');
      expect(readFileSync(join(destination, 'nested', 'weights.safetensors'), 'utf8')).toBe(
        'weights',
      );
    } finally {
      rmSync(cacheRoot, { recursive: true, force: true });
      rmSync(trialHome, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'linux')(
    'hard-links large weight files and copies everything else',
    async () => {
      const cacheRoot = mkdtempSync(join(tmpdir(), 'gezel-model-cache-'));
      const trialHome = mkdtempSync(join(tmpdir(), 'gezel-model-trial-'));
      const source = join(cacheRoot, 'engines', 'llama-cpp', 'models', 'big-q4');
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'manifest.json'), '{"model":"big"}');
      const weights = join(source, 'big-Q4_K_M.gguf');
      writeFileSync(weights, '');
      truncateSync(weights, 64 * 1024 * 1024);
      try {
        await linkModelIntoTrial({
          cacheRoot,
          trialHome,
          engine: 'llama-cpp',
          modelId: 'big-q4',
        });
        const destination = join(trialHome, 'engines', 'llama-cpp', 'models', 'big-q4');
        expect(statSync(join(destination, 'big-Q4_K_M.gguf')).ino).toBe(statSync(weights).ino);
        expect(statSync(join(destination, 'manifest.json')).ino).not.toBe(
          statSync(join(source, 'manifest.json')).ino,
        );
      } finally {
        rmSync(cacheRoot, { recursive: true, force: true });
        rmSync(trialHome, { recursive: true, force: true });
      }
    },
  );
});

describe('shouldHardLinkModelFile', () => {
  it('links only large weight files', () => {
    const big = 64 * 1024 * 1024;
    expect(shouldHardLinkModelFile('m/Qwen3.8-27B.gguf', big)).toBe(true);
    expect(shouldHardLinkModelFile('m/model.safetensors', big * 2)).toBe(true);
    expect(shouldHardLinkModelFile('m/mmproj-F16.gguf', big - 1)).toBe(false);
    expect(shouldHardLinkModelFile('m/manifest.json', big)).toBe(false);
  });
});

describe('staleInstallReason', () => {
  const CATALOG = {
    id: 'qwen3.6-27b-q4',
    version: '1.1.4',
    llamaCpp: {
      huggingfaceRepo: 'unsloth/Qwen3.6-27B-MTP-GGUF',
      filename: 'Qwen3.6-27B-Q4_K_M.gguf',
      sha256: 'a'.repeat(64),
    },
  };
  const install = {
    weightsFilename: 'Qwen3.6-27B-Q4_K_M.gguf',
    sha256: 'a'.repeat(64),
    huggingfaceRepo: 'unsloth/Qwen3.6-27B-MTP-GGUF',
    catalogVersion: '1.1.4',
  };
  const root = () => mkdtempSync(join(tmpdir(), 'gezel-stale-'));

  it('accepts an install matching the catalog', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', install);
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toBeNull();
  });

  it('flags changed upstream weights by sha256', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', { ...install, sha256: 'b'.repeat(64) });
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toMatch(/sha256 bbbbbbbbbbbb… != catalog aaaaaaaaaaaa…/);
  });

  // The wild-caught case: catalog repointed lmstudio-community -> unsloth MTP.
  it('flags a moved upstream repo', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', {
      ...install,
      huggingfaceRepo: 'lmstudio-community/Qwen3.6-27B-GGUF',
    });
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toMatch(/repo moved: lmstudio-community.* -> unsloth/);
  });

  it('flags an install predating a newly-added MTP draft sidecar', async () => {
    useSyntheticIndex([
      { ...CATALOG, llamaCpp: { ...CATALOG.llamaCpp, draftModel: { filename: 'mtp-draft.gguf' } } },
    ]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', install);
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toMatch(/missing draft \(MTP\) weights mtp-draft\.gguf/);

    writeInstall(r, 'qwen3.6-27b-q4', install, ['mtp-draft.gguf']);
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toBeNull();
  });

  it('flags a ds4 install predating its required vision encoder sidecar', async () => {
    const modelId = 'glm-5.3-flash-320b-q2';
    useSyntheticIndex([
      {
        id: modelId,
        version: '1.0.0',
        ds4: {
          huggingfaceRepo: 'antirez/glm-5.3-flash-gguf',
          filename: 'weights.gguf',
          sha256: 'a'.repeat(64),
          visionEncoder: { filename: 'vision.gguf' },
        },
      },
    ]);
    const r = root();
    const ds4Install = {
      weightsFilename: 'weights.gguf',
      sha256: 'a'.repeat(64),
      huggingfaceRepo: 'antirez/glm-5.3-flash-gguf',
      catalogVersion: '1.0.0',
    };
    writeInstall(r, modelId, ds4Install, [], 'ds4');
    await expect(staleInstallReason({ cacheRoot: r, engine: 'ds4', modelId })).resolves.toMatch(
      /missing vision encoder vision\.gguf/,
    );

    writeInstall(r, modelId, ds4Install, ['vision.gguf'], 'ds4');
    await expect(staleInstallReason({ cacheRoot: r, engine: 'ds4', modelId })).resolves.toBeNull();
  });

  // The catalog names a draft by its upstream repo-relative path; the
  // installer flattens it into the model dir. Comparing full paths reported
  // a just-downloaded gemma4-26b-q4 as stale, which would re-evict and
  // refetch 14 GB on every sweep.
  it('matches a flattened draft against a catalog path carrying a subdirectory', async () => {
    useSyntheticIndex([
      {
        ...CATALOG,
        llamaCpp: {
          ...CATALOG.llamaCpp,
          draftModel: { filename: 'MTP/mtp-gemma-4-26B-A4B-it-Q4_0.gguf' },
        },
      },
    ]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', install, ['mtp-gemma-4-26B-A4B-it-Q4_0.gguf']);
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toBeNull();
  });

  it('falls back to catalogVersion when the precise fields are absent', async () => {
    useSyntheticIndex([{ id: 'm', version: '2.0.0', llamaCpp: { filename: 'w.gguf' } }]);
    const r = root();
    writeInstall(r, 'm', { weightsFilename: 'w.gguf', catalogVersion: '1.0.0' });
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'm' }),
    ).resolves.toMatch(/catalogVersion 1\.0\.0 != catalog 2\.0\.0/);
  });

  it('accepts catalog-version drift when the precise payload hash still matches', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', { ...install, catalogVersion: '1.0.0' });
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toBeNull();
  });

  it('never reports stale for a model the catalog does not index', async () => {
    useSyntheticIndex([]);
    const r = root();
    writeInstall(r, 'qwen3.6-27b-q4', install);
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6-27b-q4' }),
    ).resolves.toBeNull();
  });

  it('compares the complete MLX file hashes across metadata-only releases', async () => {
    const hashes = { 'config.json': 'a'.repeat(64), 'model.safetensors': 'b'.repeat(64) };
    useSyntheticIndex([
      {
        id: 'm',
        version: '2.0.0',
        mlx: {
          huggingfaceRepo: 'example/model',
          files: Object.entries(hashes).map(([name, sha256]) => ({ name, sha256 })),
        },
      },
    ]);
    const r = root();
    const check = () => staleInstallReason({ cacheRoot: r, engine: 'mlx', modelId: 'm' });
    const manifest = {
      catalogVersion: '1.0.0',
      huggingfaceRepo: 'example/model',
      fileSha256: hashes,
    };
    writeInstall(r, 'm', manifest, Object.keys(hashes), 'mlx');
    await expect(check()).resolves.toBeNull();
    // Same-version installs can carry sanctioned template rewrites; this
    // release-drift check must not invent a stricter install contract.
    writeInstall(
      r,
      'm',
      {
        ...manifest,
        catalogVersion: '2.0.0',
        fileSha256: { ...hashes, 'config.json': 'c'.repeat(64) },
      },
      [],
      'mlx',
    );
    await expect(check()).resolves.toBeNull();
    writeInstall(
      r,
      'm',
      { ...manifest, fileSha256: { ...hashes, 'config.json': 'c'.repeat(64) } },
      [],
      'mlx',
    );
    await expect(check()).resolves.toMatch(/config.json sha256 differs/);
    writeInstall(
      r,
      'm',
      { ...manifest, fileSha256: { 'config.json': hashes['config.json'] } },
      [],
      'mlx',
    );
    await expect(check()).resolves.toMatch(/catalogVersion/);
    writeInstall(r, 'm', manifest, [], 'mlx');
    rmSync(join(r, 'engines', 'mlx', 'models', 'm', 'model.safetensors'));
    await expect(check()).resolves.toMatch(/missing payload file/);
  });

  // A sharded GGUF pins no single sha256. Qwen3.8 Flash Next 1.1.2 only
  // dropped its MLX source, yet read as new weights and would have evicted
  // 93 GB of unchanged shards.
  it('keeps a sharded llama.cpp install across a release that left its files alone', async () => {
    const shards = {
      'm-UD-IQ4_XS-00001-of-00002.gguf': 'a'.repeat(64),
      'm-UD-IQ4_XS-00002-of-00002.gguf': 'b'.repeat(64),
    };
    const mmproj = { filename: 'mmproj-F16.gguf', sha256: 'c'.repeat(64) };
    useSyntheticIndex([
      {
        id: 'm',
        version: '1.1.2',
        llamaCpp: {
          huggingfaceRepo: 'example/m-GGUF',
          shards: Object.entries(shards).map(([name, sha256]) => ({
            name: `UD-IQ4_XS/${name}`,
            sha256,
          })),
          mmproj,
        },
      },
    ]);
    const r = root();
    const check = () => staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'm' });
    const manifest = {
      catalogVersion: '1.1.1',
      huggingfaceRepo: 'example/m-GGUF',
      weightsFilename: 'm-UD-IQ4_XS-00001-of-00002.gguf',
      fileSha256: { ...shards, [mmproj.filename]: mmproj.sha256 },
    };
    const payload = [...Object.keys(shards), mmproj.filename];
    writeInstall(r, 'm', manifest, payload);
    await expect(check()).resolves.toBeNull();
    writeInstall(
      r,
      'm',
      { ...manifest, fileSha256: { ...manifest.fileSha256, [mmproj.filename]: 'd'.repeat(64) } },
      payload,
    );
    await expect(check()).resolves.toMatch(/mmproj-F16.gguf sha256 differs/);
    writeInstall(r, 'm', { ...manifest, fileSha256: undefined }, payload);
    await expect(check()).resolves.toMatch(/catalogVersion 1.1.1 != catalog 1.1.2/);
  });

  it('compares a historical directory against the current catalog id', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'qwen3.6', { ...install, sha256: 'c'.repeat(64) });
    // `qwen3.6` resolves via core's legacy-id alias table, so the implicit
    // path finds the catalog entry today…
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'qwen3.6' }),
    ).resolves.toMatch(/sha256/);
    // …and expectedId states the target outright, so the check survives the
    // two alias tables (core's and this module's) drifting apart.
    await expect(
      staleInstallReason({
        cacheRoot: r,
        engine: 'llama-cpp',
        modelId: 'qwen3.6',
        expectedId: 'qwen3.6-27b-q4',
      }),
    ).resolves.toMatch(/sha256/);
  });

  it('uses expectedId when the directory slug has no alias entry', async () => {
    useSyntheticIndex([CATALOG]);
    const r = root();
    writeInstall(r, 'some-unaliased-slug', { ...install, sha256: 'c'.repeat(64) });
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'llama-cpp', modelId: 'some-unaliased-slug' }),
    ).resolves.toBeNull();
    await expect(
      staleInstallReason({
        cacheRoot: r,
        engine: 'llama-cpp',
        modelId: 'some-unaliased-slug',
        expectedId: 'qwen3.6-27b-q4',
      }),
    ).resolves.toMatch(/sha256/);
  });
  // The MLX path cannot self-heal: those weights live in the user's dev home
  // and the harness only clones them, so `runner.ts` fails the trial with a
  // re-pull instruction instead of evicting. Wild-caught 2026-07-31 —
  // correcting four gemma MLX sources left every installed copy stale, and the
  // re-test meant to validate the fix would have re-run the old weights.
  it('detects a moved MLX source, which the runner cannot refetch', async () => {
    useSyntheticIndex([
      {
        id: 'gemma4-26b-q4',
        version: '1.2.1',
        mlx: {
          huggingfaceRepo: 'mlx-community/gemma-4-26B-A4B-it-qat-4bit',
          quantization: '4bit',
        },
      },
    ]);
    const r = mkdtempSync(join(tmpdir(), 'gezel-mlx-stale-'));
    const dir = join(r, 'engines', 'mlx', 'models', 'gemma4-26b-q4');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({
        huggingfaceRepo: 'mlx-community/gemma-4-26B-A4B-it-qat-nvfp4',
        quantization: 'nvfp4',
      }),
    );
    await expect(
      staleInstallReason({ cacheRoot: r, engine: 'mlx', modelId: 'gemma4-26b-q4' }),
    ).resolves.toMatch(/repo moved: .*nvfp4 -> .*qat-4bit/);
  });
});

describe('adoptHistoricalLlamaCppAlias', () => {
  it('refuses to adopt a historical install that is stale vs the current catalog', async () => {
    useSyntheticIndex([
      {
        id: 'qwen3.6-27b-q4',
        version: '1.1.4',
        llamaCpp: {
          huggingfaceRepo: 'unsloth/Qwen3.6-27B-MTP-GGUF',
          filename: 'weights.gguf',
          sha256: 'a'.repeat(64),
        },
      },
    ]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-alias-stale-'));
    writeInstall(root, 'qwen3.6', {
      weightsFilename: 'weights.gguf',
      sha256: 'b'.repeat(64),
      huggingfaceRepo: 'lmstudio-community/Qwen3.6-27B-GGUF',
    });
    const logs: string[] = [];

    await expect(
      adoptHistoricalLlamaCppAlias({
        cacheRoot: root,
        modelId: 'qwen3.6-27b-q4',
        log: (l) => logs.push(l),
      }),
    ).resolves.toBe(false);
    expect(logs.join('\n')).toMatch(/not adopting llama-cpp\/qwen3\.6.*stale/);
  });

  it('replaces an incomplete renamed-id download with the complete historical install', async () => {
    // Empty index — no catalog identity to compare, so the alias path keeps
    // its original "same variant, different slug" behavior.
    useSyntheticIndex([]);
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-alias-'));
    const models = join(root, 'engines', 'llama-cpp', 'models');
    const legacy = join(models, 'qwen3.5-2b');
    const current = join(models, 'qwen3.5-2b-q4');
    mkdirSync(legacy, { recursive: true });
    mkdirSync(current, { recursive: true });
    writeFileSync(join(legacy, 'weights.gguf'), 'same pinned weights');
    writeFileSync(
      join(legacy, 'manifest.json'),
      JSON.stringify({ weightsFilename: 'weights.gguf' }),
    );
    writeFileSync(join(current, 'weights.gguf.partial'), 'unfinished duplicate');
    const logs: string[] = [];

    const adopted = await adoptHistoricalLlamaCppAlias({
      cacheRoot: root,
      modelId: 'qwen3.5-2b-q4',
      log: (line) => logs.push(line),
    });

    expect(adopted).toBe(true);
    // Node reports Windows directory junctions as symbolic links via lstat.
    expect(lstatSync(current).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(current, 'weights.gguf'), 'utf8')).toBe('same pinned weights');
    expect(logs.join('\n')).toContain('reused llama-cpp/qwen3.5-2b');
  });

  it('does not reuse a historical directory without a complete install marker', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gezel-model-alias-incomplete-'));
    const legacy = join(root, 'engines', 'llama-cpp', 'models', 'qwen3.5-4b');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'weights.gguf.partial'), 'unfinished');

    await expect(
      adoptHistoricalLlamaCppAlias({
        cacheRoot: root,
        modelId: 'qwen3.5-4b-q4',
        log: () => {},
      }),
    ).resolves.toBe(false);
  });
});

describe('read-only model sourcing', () => {
  function writeInstall(dir: string, weights = 'model.gguf'): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ weightsFilename: weights }));
    writeFileSync(join(dir, weights), 'weights');
  }

  it('searches the source home first, then absolute overlay roots for the same engine', () => {
    const env = {
      [EVAL_MODEL_ROOTS_ENV]: JSON.stringify({
        'llama-cpp': ['/machine/models/llama-cpp', 'relative/ignored'],
        mlx: ['/machine/models/mlx'],
      }),
    };
    expect(readOnlyModelRoots('/home/u/.gezel', 'llama-cpp', env)).toEqual([
      join('/home/u/.gezel', 'engines', 'llama-cpp', 'models'),
      '/machine/models/llama-cpp',
    ]);
    expect(readOnlyModelRoots('/home/u/.gezel', 'ds4', env)).toEqual([
      join('/home/u/.gezel', 'engines', 'ds4', 'models'),
    ]);
    expect(readOnlyModelRoots('/h', 'mlx', { [EVAL_MODEL_ROOTS_ENV]: '{not json' })).toEqual([
      join('/h', 'engines', 'mlx', 'models'),
    ]);
  });

  it('finds a complete install in an overlay root and skips incomplete ones', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gezel-ro-home-'));
    const overlay = mkdtempSync(join(tmpdir(), 'gezel-ro-overlay-'));
    // Incomplete in the home (weights missing), complete in the overlay.
    const homeDir = join(home, 'engines', 'llama-cpp', 'models', 'm');
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(join(homeDir, 'manifest.json'), JSON.stringify({ weightsFilename: 'w.gguf' }));
    writeInstall(join(overlay, 'm'), 'w.gguf');
    const env = { [EVAL_MODEL_ROOTS_ENV]: JSON.stringify({ 'llama-cpp': [overlay] }) };
    await expect(
      findReadOnlyModelDir({ sourceHome: home, engine: 'llama-cpp', modelId: 'm', env }),
    ).resolves.toBe(join(overlay, 'm'));
    await expect(
      findReadOnlyModelDir({ sourceHome: home, engine: 'llama-cpp', modelId: 'absent', env }),
    ).resolves.toBeNull();
  });

  it('applies the MLX completeness contract to MLX sources', async () => {
    const home = mkdtempSync(join(tmpdir(), 'gezel-ro-mlx-'));
    const dir = join(home, 'engines', 'mlx', 'models', 'q');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), '{}');
    writeFileSync(join(dir, 'model.safetensors.partial'), 'x');
    await expect(
      findReadOnlyModelDir({ sourceHome: home, engine: 'mlx', modelId: 'q', env: {} }),
    ).resolves.toBeNull();
    rmSync(join(dir, 'model.safetensors.partial'));
    writeFileSync(join(dir, 'model.safetensors'), 'x');
    await expect(
      findReadOnlyModelDir({ sourceHome: home, engine: 'mlx', modelId: 'q', env: {} }),
    ).resolves.toBe(dir);
  });

  it('clones an exact source directory into the trial home layout, leaving the source intact', async () => {
    const source = mkdtempSync(join(tmpdir(), 'gezel-ro-src-'));
    writeInstall(join(source, 'm'));
    const trialHome = mkdtempSync(join(tmpdir(), 'gezel-ro-trial-'));
    await cloneModelDirIntoTrial({
      sourceDir: join(source, 'm'),
      trialHome,
      engine: 'sd-cpp',
      modelId: 'm',
    });
    const cloned = join(trialHome, 'engines', 'sd-cpp', 'models', 'm');
    expect(readFileSync(join(cloned, 'model.gguf'), 'utf8')).toBe('weights');
    expect(lstatSync(cloned).isSymbolicLink()).toBe(false);
    expect(existsSync(join(source, 'm', 'model.gguf'))).toBe(true);
  });
});
