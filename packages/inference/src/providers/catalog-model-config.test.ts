import type { CatalogService } from '@bendyline/gezel-catalog';
import { describe, expect, it } from 'vitest';
import { resolveSettingsCatalogEntry } from './catalog-model-config.js';

function manifest(id: string, extra: Record<string, unknown> = {}) {
  return {
    kind: 'chat-model',
    id,
    name: id,
    upstream: 'https://huggingface.co/Qwen/Qwen4-35B-A3B',
    tags: [],
    ...extra,
  };
}

function fakeCatalog(items: Array<{ sourceId: string; manifest: Record<string, unknown> }>) {
  return {
    get: async (_kind: string, id: string) => items.find((item) => item.manifest.id === id) ?? null,
    list: async () => items,
  } as unknown as CatalogService;
}

const catalog = fakeCatalog([
  { sourceId: 'bundled', manifest: manifest('qwen4-35b-a3b-q4', { ollama: { tag: 'qwen4:35b' } }) },
  { sourceId: 'bundled', manifest: manifest('qwen4-35b-a3b-q8') },
  {
    sourceId: 'imported',
    manifest: manifest('hf-gemma9-9b-q4-k-m-abc123', {
      upstream: 'https://huggingface.co/google/gemma9-9b',
    }),
  },
]);

describe('resolveSettingsCatalogEntry', () => {
  it("uses the catalog's own id or tag first, for any provider", async () => {
    expect(await resolveSettingsCatalogEntry(catalog, 'llama-cpp', 'qwen4-35b-a3b-q8')).toEqual({
      catalogId: 'qwen4-35b-a3b-q8',
      byName: false,
    });
    expect(await resolveSettingsCatalogEntry(catalog, 'ollama', 'qwen4:35b')).toEqual({
      catalogId: 'qwen4-35b-a3b-q4',
      byName: false,
    });
  });

  it("lends a server model the settings of the same model by name, and only a server's", async () => {
    expect(
      await resolveSettingsCatalogEntry(
        catalog,
        'openai-compatible',
        'local/Qwen/Qwen4-35B-A3B-FP8',
      ),
    ).toEqual({ catalogId: 'qwen4-35b-a3b-q8', byName: true });
    // A name that states no build takes the standard Q4's settings.
    expect(
      await resolveSettingsCatalogEntry(catalog, 'openai-compatible', 'local/Qwen/Qwen4-35B-A3B'),
    ).toEqual({ catalogId: 'qwen4-35b-a3b-q4', byName: true });
    expect(
      await resolveSettingsCatalogEntry(catalog, 'llama-cpp', 'Qwen/Qwen4-35B-A3B-FP8'),
    ).toBeUndefined();
    expect(
      await resolveSettingsCatalogEntry(catalog, 'openai-compatible', 'local/Qwen/Qwen4-14B'),
    ).toBeUndefined();
    expect(
      await resolveSettingsCatalogEntry(catalog, 'openai-compatible', 'local/google/gemma9-9b'),
    ).toBeUndefined();
  });
});
