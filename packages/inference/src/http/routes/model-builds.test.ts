import { type ChatModelManifest, IMPORTED_CHAT_MODEL_TAG } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  type BuildHost,
  catalogBuilds,
  catalogFacts,
  defaultBuild,
  licensePage,
  modelGroup,
} from './model-builds.js';

const windows: BuildHost = {
  platform: 'win32',
  arch: 'x64',
  store: false,
  llamaBackend: 'cuda',
  hasDs4: false,
  canDownloadEngines: true,
};
const mac: BuildHost = { ...windows, platform: 'darwin', arch: 'arm64', llamaBackend: 'metal' };
const linux: BuildHost = { ...windows, platform: 'linux' };

const model = (parts: object) =>
  ({ id: 'writer-9b-q4', parameterSize: '9B', ...parts }) as unknown as ChatModelManifest;
const everyEngine = model({
  llamaCpp: { approxSizeBytes: 1 },
  mlx: { approxSizeBytes: 2 },
  ds4: { approxSizeBytes: 3 },
});
const problems = (host: BuildHost, manifest = everyEngine) =>
  Object.fromEntries(
    catalogBuilds(manifest, host).map(({ engine, unusable }) => [engine, unusable]),
  );
const suggested = (host: BuildHost, manifest = everyEngine) =>
  defaultBuild(catalogBuilds(manifest, host), host)?.engine ?? null;

describe('the builds of a catalog model', () => {
  it('names every engine, and says why one cannot run here', () => {
    expect(problems(windows)).toEqual({
      'llama-cpp': null,
      mlx: expect.stringContaining('Apple silicon'),
      ds4: expect.stringContaining('NVIDIA'),
    });
    expect(problems(mac)).toEqual({ 'llama-cpp': null, mlx: null, ds4: null });
    expect(problems(linux)).toMatchObject({ ds4: null });
    expect(problems({ ...linux, llamaBackend: 'vulkan' })).toMatchObject({
      ds4: expect.stringContaining('NVIDIA'),
    });
  });

  it('offers a store app no engine that it would have to download', () => {
    const store = { ...mac, store: true, canDownloadEngines: false };
    expect(problems(store)).toEqual({
      'llama-cpp': null,
      mlx: expect.stringContaining('without the MLX runtime'),
      ds4: expect.stringContaining('without the DS4 engine'),
    });
    expect(suggested(store)).toBe('llama-cpp');
  });

  it('passes on why the catalog withholds a build', () => {
    const withheld = model({
      llamaCpp: { excludeBackends: ['metal'], excludeReason: 'No kernels.' },
      mlx: { disabledReason: 'It loops.' },
    });
    expect(problems(mac, withheld)).toEqual({ 'llama-cpp': 'No kernels.', mlx: 'It loops.' });
    expect(suggested(mac, withheld)).toBeNull();
  });

  it('suggests MLX on Apple silicon and llama.cpp elsewhere', () => {
    expect(suggested(mac)).toBe('mlx');
    expect(suggested(windows)).toBe('llama-cpp');
    expect(suggested(mac, model({ llamaCpp: {} }))).toBe('llama-cpp');
  });

  it('suggests ds4 only where its engine is on disk', () => {
    const ds4Only = model({ ds4: {} });
    expect(suggested(linux, ds4Only)).toBeNull();
    expect(suggested({ ...linux, hasDs4: true }, ds4Only)).toBe('ds4');
  });

  it('groups quantizations of one model, and keeps sizes that share a page apart', () => {
    const page = 'https://ollama.com/library/qwen3.5';
    const small = modelGroup(model({ upstream: page, parameterSize: '0.8B' }));
    expect(small).toBe('library/qwen3.5@0.8b');
    expect(modelGroup(model({ upstream: page, parameterSize: '9B' }))).not.toBe(small);
    expect(modelGroup(model({ upstream: page, parameterSize: '0.8B', id: 'other' }))).toBe(small);
    expect(modelGroup(model({}))).toBe('writer-9b-q4');
  });
});

describe('what the catalog says of a model', () => {
  const weights = { llamaCpp: { huggingfaceRepo: 'unsloth/Writer-9B-GGUF' } };

  it('finds its license on Hugging Face, or the page that names it', () => {
    const license = 'https://huggingface.co/acme/Writer-9B/blob/main/LICENSE';
    const page = 'https://huggingface.co/acme/Writer-9B';
    expect(licensePage(model({ ...weights, licenseUrl: license, upstream: page }))).toBe(license);
    expect(
      licensePage(
        model({ ...weights, licenseUrl: 'https://acme.example/license', upstream: page }),
      ),
    ).toBe(page);
    expect(licensePage(model({ ...weights, upstream: 'https://ollama.com/library/writer' }))).toBe(
      'https://huggingface.co/unsloth/Writer-9B-GGUF',
    );
    expect(licensePage(model({ upstream: 'https://ollama.com/library/writer' }))).toBeUndefined();
  });

  it('names who made a catalog model, and nobody for one that was imported', () => {
    const made = { maintainer: { name: 'bartowski' }, maker: { name: 'Acme' } };
    expect(catalogFacts(model(made)).maker).toBe('Acme');
    expect(catalogFacts(model({ maintainer: { name: 'Acme' } })).maker).toBe('Acme');
    expect(catalogFacts(model({ ...made, tags: [IMPORTED_CHAT_MODEL_TAG] })).maker).toBeUndefined();
  });
});
