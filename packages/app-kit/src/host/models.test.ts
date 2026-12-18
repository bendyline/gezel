import { describe, expect, it } from 'vitest';
import { parseAiModelDownloadInfoList, parseAiModelInfoList } from '../port/wire.js';
import { type KitModelEntry, toAiModelDownloadList, toAiModelList } from './models.js';

const entries: KitModelEntry[] = [
  { id: 'gezel:writer', owned_by: 'gezel', name: 'Writer', role: 'Editor', is_fallback: true },
  {
    id: 'llama-cpp:qwen3-4b',
    owned_by: 'llama-cpp',
    locality: 'on-device',
    context_window: 32_768,
  },
  {
    id: 'apple-foundation-models:apple-foundation-models',
    owned_by: 'apple-foundation-models',
    name: 'Apple Intelligence',
    preparation: 'system-settings',
    availability: 'unavailable',
    unavailable_reason: 'Turn on Apple Intelligence in System Settings.',
  },
  {
    id: 'llama-cpp:gemma-12b',
    availability: 'download-required',
    download_bytes: 7_000_000_000,
    fit: { tier: 'fits', label: 'fits', detail: 'Fits in memory.' },
    recommendation: { score: 70, recommended: false },
    docbench_recommendation: { score: 100, recommended: true },
  },
  {
    id: 'llama-cpp:qwen-27b',
    availability: 'download-required',
    download_bytes: 16_000_000_000,
    fit: { tier: 'fits', label: 'fits', detail: 'Fits in memory.' },
    recommendation: { score: 100, recommended: true },
    docbench_recommendation: { score: 90, recommended: false },
  },
  {
    id: 'llama-cpp:huge',
    availability: 'download-required',
    fit: { tier: 'too-big', label: 'too big', detail: 'Needs more memory than this computer has.' },
  },
];

describe('toAiModelList', () => {
  it('labels gezels by name and role, and raw models by model and provider', () => {
    const models = toAiModelList(entries);
    expect(models.map((model) => model.label)).toEqual([
      'Writer (Editor)',
      'qwen3-4b · llama-cpp',
      'Apple Intelligence',
    ]);
    expect(parseAiModelInfoList(models)).not.toBeNull();
  });

  it('makes the provider fallback the default, and leaves downloads out', () => {
    const models = toAiModelList(entries);
    expect(models.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
      'gezel:writer',
    ]);
    expect(models.some((model) => model.id.includes('gemma'))).toBe(false);
  });

  it('never makes an unavailable fallback the default', () => {
    const models = toAiModelList([
      {
        id: 'gezel:gone',
        owned_by: 'gezel',
        name: 'Gone',
        is_fallback: true,
        availability: 'unavailable',
      },
      { id: 'llama-cpp:ready' },
    ]);
    expect(models.find((model) => model.isDefault)?.id).toBe('llama-cpp:ready');
    expect(parseAiModelInfoList(models)).not.toBeNull();
  });

  it('marks a system model and keeps its readiness reason', () => {
    const apple = toAiModelList(entries).find((model) => model.system);
    expect(apple).toMatchObject({
      availability: 'unavailable',
      unavailableReason: 'Turn on Apple Intelligence in System Settings.',
    });
  });

  it('reads locality as reported, never from a provider name', () => {
    const [writer, qwen] = toAiModelList(entries);
    expect(writer?.local).toBe(false);
    expect(qwen?.local).toBe(true);
  });

  it('takes a docbench result from the policy for a model the provider does not rate', () => {
    const docbench = { score: 54.4, band: 6, version: '0.2.2', families: {} };
    const apple = toAiModelList(entries, {
      policy: { docbenchFor: (id) => (id.startsWith('apple') ? docbench : undefined) },
    }).find((model) => model.system);
    expect(apple?.docbench).toEqual(docbench);
  });
});

describe('toAiModelDownloadList', () => {
  it('drops a model too big for this computer', () => {
    expect(toAiModelDownloadList(entries).map((model) => model.id)).not.toContain('llama-cpp:huge');
  });

  it('ranks by the general rating by default', () => {
    const models = toAiModelDownloadList(entries);
    expect(models[0]).toMatchObject({ id: 'llama-cpp:qwen-27b', recommended: true, score: 100 });
    expect(parseAiModelDownloadInfoList(models)).not.toBeNull();
  });

  it('ranks by docbench when the policy asks', () => {
    const models = toAiModelDownloadList(entries, { policy: { ranking: 'docbench' } });
    expect(models[0]).toMatchObject({ id: 'llama-cpp:gemma-12b', recommended: true });
  });

  it('moves the recommendation off a model the app never recommends', () => {
    const models = toAiModelDownloadList(entries, {
      policy: { neverRecommend: (model) => model.id.includes('qwen-27b') },
    });
    const qwen = models.find((model) => model.id === 'llama-cpp:qwen-27b');
    expect(qwen).toMatchObject({ recommended: false, score: null });
    expect(models[0]).toMatchObject({ id: 'llama-cpp:gemma-12b', recommended: true, score: 100 });
  });
});
