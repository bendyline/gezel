import { describe, expect, it, vi } from 'vitest';
import {
  type ModelChoiceClient,
  availableChatModels,
  chatModelInUse,
  formatAvailableChatModels,
  formatInstalledChatModels,
  pinPulledModel,
  useChatModel,
} from './model-choice.js';
import type { BootstrapChatModel } from './tui/bootstrap.js';

function model(
  id: string,
  gb: number,
  fit: BootstrapChatModel['fit'] = 'fits',
): BootstrapChatModel {
  return {
    id,
    name: id.toUpperCase(),
    provider: 'mlx',
    approxSizeBytes: gb * 1e9,
    residentBytes: gb * 1.3e9,
    recoScore: 1,
    fit,
    attribution: 'test',
  };
}

function fakeClient(state: {
  installed: Partial<Record<'mlx' | 'llama-cpp' | 'ds4', string[]>>;
  defaultModel?: Record<string, string>;
  provider?: string;
}) {
  const updateConfig = vi.fn(async () => ({}));
  const list = (engine: 'mlx' | 'llama-cpp' | 'ds4') => async () => ({
    models: (state.installed[engine] ?? []).map((id) => ({ id })),
  });
  const client = {
    getConfig: async () => ({
      provider: state.provider ?? 'mlx',
      defaultModel: state.defaultModel ?? {},
    }),
    updateConfig,
    listMlxModels: list('mlx'),
    listLlamaCppModels: list('llama-cpp'),
    listDs4Models: list('ds4'),
  } as unknown as ModelChoiceClient;
  return { client, updateConfig };
}

describe('formatAvailableChatModels', () => {
  it('ranks the catalog with sizes, marks what is installed and in use, and names the smallest', () => {
    const text = formatAvailableChatModels({
      engine: 'mlx',
      platformDefault: 'mlx',
      ranked: [model('qwen3.8-27b-q4', 16.1), model('qwen3.5-0.8b-q4', 0.65)],
      installed: new Set(['qwen3.8-27b-q4']),
      inUse: 'qwen3.8-27b-q4',
    });
    expect(text).toContain('qwen3.8-27b-q4   16.1 GB');
    expect(text).toContain('(recommended, installed, in use)');
    expect(text).toContain('qwen3.5-0.8b-q4   650 MB');
    expect(text).toContain('The smallest is qwen3.5-0.8b-q4 (650 MB)');
    expect(text).toContain('`gezel model pull <id>`');
  });

  it('adds the published measurement beside memory fit when asked', () => {
    const text = formatAvailableChatModels({
      engine: 'llama-cpp',
      platformDefault: 'llama-cpp',
      ranked: [model('qwen3.8-27b-q4', 16.1), model('brand-new-q4', 2)],
      installed: new Set(),
      measured: new Map([['qwen3.8-27b-q4', '100% general (M5 Max)']]),
    });
    expect(text).toMatch(/qwen3.8-27b-q4.*fits.*100% general \(M5 Max\)\s+QWEN3.8-27B-Q4/);
    expect(text).toMatch(/brand-new-q4.*not measured\s+BRAND-NEW-Q4/);
    expect(text).toContain('"Fits" is about memory.');
  });

  it('carries --provider when the engine is not the platform default', () => {
    const text = formatAvailableChatModels({
      engine: 'llama-cpp',
      platformDefault: 'mlx',
      ranked: [model('qwen3.5-0.8b-q4', 0.55)],
      installed: new Set(),
    });
    expect(text).toContain('`gezel model pull <id> --provider llama-cpp`');
    expect(text).toContain('`gezel model use <id> --provider llama-cpp`');
  });

  it('recommends nothing while the graphics card is unmeasured, and says how to measure it', () => {
    const text = formatAvailableChatModels({
      engine: 'llama-cpp',
      platformDefault: 'llama-cpp',
      ranked: [model('gemma4-e2b-q4', 2.6), model('qwen3.8-27b-q4', 16.5)],
      installed: new Set(),
      gpuUnmeasured: true,
    });
    expect(text).not.toContain('recommended first download');
    expect(text).not.toContain('(recommended');
    expect(text).toContain('its graphics card is not measured yet');
    expect(text).toContain('Run `gezel native install`, then list again');
  });
});

describe('chatModelInUse', () => {
  const ids = ['gemma-4b-q4', 'qwen3.5-2b-q4'];

  it('is the pinned model when chats use this engine', () => {
    const config = { provider: 'llama-cpp', defaultModel: { 'llama-cpp': 'qwen3.5-2b-q4' } };
    expect(chatModelInUse(config, 'llama-cpp', ids)).toBe('qwen3.5-2b-q4');
  });

  it('is the first listed model when nothing is pinned, as the daemon picks it', () => {
    expect(chatModelInUse({ provider: 'llama-cpp' }, 'llama-cpp', ids)).toBe('gemma-4b-q4');
    // llama.cpp falls back from a pin that is gone; MLX refuses it.
    const gone = { 'llama-cpp': 'deleted-q4', mlx: 'deleted-q4' };
    expect(chatModelInUse({ provider: 'llama-cpp', defaultModel: gone }, 'llama-cpp', ids)).toBe(
      'gemma-4b-q4',
    );
    expect(chatModelInUse({ provider: 'mlx', defaultModel: gone }, 'mlx', ids)).toBeUndefined();
  });

  it('passes over an imported model listed first, as the daemon does', () => {
    const listed = ['hf-qwen2.5-7b-instruct-q4-k-m-cir4di', 'qwen3.5-2b-q4'];
    expect(chatModelInUse({ provider: 'llama-cpp' }, 'llama-cpp', listed)).toBe('qwen3.5-2b-q4');
  });

  it('is none when chats use another provider or an engine Gezel does not run', () => {
    const defaultModel = { 'llama-cpp': 'qwen3.5-2b-q4' };
    expect(chatModelInUse({ provider: 'openai', defaultModel }, 'llama-cpp', ids)).toBeUndefined();
    expect(
      chatModelInUse(
        { provider: 'llama-cpp', defaultModel, llamaCppBaseUrl: 'http://127.0.0.1:8080' },
        'llama-cpp',
        ids,
      ),
    ).toBeUndefined();
    expect(chatModelInUse({ provider: 'llama-cpp' }, 'llama-cpp', [])).toBeUndefined();
  });
});

describe('formatInstalledChatModels', () => {
  it('marks the model chats use and the ones another Gezel shares', () => {
    const text = formatInstalledChatModels(
      'llama-cpp',
      [
        { id: 'gemma-4b-q4', name: 'Gemma 4B', approxSizeBytes: 3.1e9 },
        { id: 'qwen3.5-2b-q4', name: 'Qwen 3.5 2B', approxSizeBytes: 1.33e9, readOnly: true },
      ],
      { provider: 'llama-cpp', defaultModel: { 'llama-cpp': 'qwen3.5-2b-q4' } },
    );
    const [gemma, qwen] = text.split('\n');
    expect(gemma).toMatch(/^gemma-4b-q4\s+3\.10 GB {2}Gemma 4B$/);
    expect(qwen).toMatch(/^qwen3\.5-2b-q4\s+1\.33 GB {2}Qwen 3\.5 2B {2}\(shared, in use\)$/);
  });

  it('says how to find a model when none is downloaded', () => {
    expect(formatInstalledChatModels('mlx', [], {})).toContain('gezel model list --available');
  });
});

describe('availableChatModels', () => {
  const profile = (source: string) => ({
    platform: 'win32',
    totalRamBytes: 64e9,
    gpuVramBytes: null,
    gpuMemoryKind: 'none',
    source,
    usableBytes: 32e9,
  });
  const client = (source: string, llamaInstalled: boolean) =>
    ({
      getMemoryProfile: async () => profile(source),
      listCatalogItems: async () => ({ items: [] }),
      listLlamaCppModels: async () => ({ models: [] }),
      getConfig: async () => ({}),
      getNativeEngineStatus: async () => ({
        platformKey: 'win32-x64',
        engines: [{ name: 'llama-server', installed: llamaInstalled }],
      }),
    }) as never;

  it('flags a ranking made before the engine could read the graphics card', async () => {
    expect(
      (await availableChatModels(client('system-ram-fallback', false), 'llama-cpp')).gpuUnmeasured,
    ).toBe(true);
  });

  it('trusts a ranking made with the engine installed, card or no card', async () => {
    expect(
      (await availableChatModels(client('system-ram-fallback', true), 'llama-cpp')).gpuUnmeasured,
    ).toBeUndefined();
    expect(
      (await availableChatModels(client('gpu-vulkan', false), 'llama-cpp')).gpuUnmeasured,
    ).toBeUndefined();
  });
});

describe('useChatModel', () => {
  it('switches chats to the engine that has the model and pins it', async () => {
    const { client, updateConfig } = fakeClient({
      installed: { 'llama-cpp': ['qwen3.5-0.8b-q4'] },
      defaultModel: { mlx: 'qwen3.8-27b-q4' },
      provider: 'openai',
    });
    await expect(useChatModel(client, 'qwen3.5-0.8b-q4', { platformDefault: 'mlx' })).resolves.toBe(
      'llama-cpp',
    );
    expect(updateConfig).toHaveBeenCalledWith({
      provider: 'llama-cpp',
      defaultModel: { mlx: 'qwen3.8-27b-q4', 'llama-cpp': 'qwen3.5-0.8b-q4' },
      firstRunCompleted: true,
    });
  });

  it('refuses a model that is not downloaded and says how to get it', async () => {
    const { client, updateConfig } = fakeClient({ installed: {} });
    await expect(
      useChatModel(client, 'qwen3.5-0.8b-q4', { platformDefault: 'mlx' }),
    ).rejects.toThrow('gezel model pull qwen3.5-0.8b-q4');
    expect(updateConfig).not.toHaveBeenCalled();
  });
});

describe('pinPulledModel', () => {
  it('pins the pulled model when the current default is not downloaded', async () => {
    // The daemon's first-run picker had chosen a 16 GB model the person never pulled.
    const { client, updateConfig } = fakeClient({
      installed: { mlx: ['qwen3.5-0.8b-q4'] },
      defaultModel: { mlx: 'qwen3.8-27b-q4' },
    });
    await expect(pinPulledModel(client, 'mlx', 'qwen3.5-0.8b-q4')).resolves.toBe('pinned');
    expect(updateConfig).toHaveBeenCalledWith({
      defaultModel: { mlx: 'qwen3.5-0.8b-q4' },
      firstRunCompleted: true,
    });
  });

  it('keeps a default that is downloaded', async () => {
    const { client, updateConfig } = fakeClient({
      installed: { mlx: ['qwen3.8-27b-q4', 'qwen3.5-0.8b-q4'] },
      defaultModel: { mlx: 'qwen3.8-27b-q4' },
    });
    await expect(pinPulledModel(client, 'mlx', 'qwen3.5-0.8b-q4')).resolves.toBe('kept');
    expect(updateConfig).not.toHaveBeenCalled();
  });
});
