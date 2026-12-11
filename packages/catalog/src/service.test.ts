import type { CatalogItemSummary } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import { CatalogService } from './service.js';
import { BundledSource, type CatalogSource } from './source.js';

/**
 * Smoke test against the bundled catalog data shipped with this package.
 * If you add a new bundled item and these counts change, update the
 * expectations.
 */
describe('CatalogService against bundled data', () => {
  const service = new CatalogService([new BundledSource()]);

  it('lists chat-model recommendations from the bundled catalog', async () => {
    const items = await service.list('chat-model');
    expect(items.length).toBeGreaterThan(0);
    const ids = items.map((i) => i.manifest.id);
    expect(ids).toContain('llama3.2-3b-q4');
    expect(ids).toContain('qwen3.6-27b-q4');
    expect(ids).toContain('ternary-bonsai-27b-q2');
    expect(ids).toContain('gemma4-e4b-q4');
  });

  it('exposes Ternary Bonsai 27B through the MLX engine', async () => {
    const detail = await service.get('chat-model', 'ternary-bonsai-27b-q2');
    expect(detail?.manifest.kind).toBe('chat-model');
    if (detail?.manifest.kind === 'chat-model') {
      // Identity, not version: content ships on its own cadence, and pinning
      // the exact version here made every unrelated content patch a test edit.
      expect(detail.manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(detail.manifest.llamaCpp).toBeUndefined();
      expect(detail.manifest.mlx).toMatchObject({
        huggingfaceRepo: 'prism-ml/Ternary-Bonsai-27B-mlx-2bit',
        revision: '70f75f3ad081ab840a42f3304c02c27e7f89bfb7',
        quantization: '2bit',
      });
    }
  });

  it('exposes Qwen 3.8 Flash Next with disk-only n-grams, matched vision, and MTP', async () => {
    const detail = await service.get('chat-model', 'qwen3.8-flash-next-q2');
    expect(detail?.manifest.kind).toBe('chat-model');
    if (detail?.manifest.kind === 'chat-model') {
      expect(detail.manifest.ds4).toMatchObject({
        revision: 'd600fe1a43d2e1cdcadb85144ce3142f66f9eefe',
        sha256: 'b1b93fa69aca5f187b0fb813aca8f3ec1beb5cf8cf0bd38cf041b93e0b6ccac9',
        approxSizeBytes: 147_207_127_040,
        residentWeightBytes: 44_807_246_316,
        ssdStreaming: true,
        ssdStreamingSupported: true,
        ssdStreamingBackends: ['metal'],
        prefillChunk: 1024,
        visionEncoder: {
          huggingfaceRepo: 'ggml-org/Qwen3.8-Flash-Next-GGUF',
          revision: '91fb00353e766eb43944ed223665ea4fb87dad47',
          filename: 'mmproj-Qwen3.8-Flash-Next-Q8_0.gguf',
          sha256: 'b2e9b5e4a44c107f8867e67dbf09b607fd99ae33c1a97a60a6720aeb252a9dad',
          sizeBytes: 616_703_104,
        },
        mtp: { exactSampling: true },
      });
    }
  });

  it('enables the embedded GLM 5.3 MTP block without an external companion', async () => {
    const detail = await service.get('chat-model', 'glm-5.3-flash-320b-q2');
    expect(detail?.manifest.kind).toBe('chat-model');
    if (detail?.manifest.kind === 'chat-model') {
      expect(detail.manifest.ds4?.mtp).toEqual({ exactSampling: true });
      expect(detail.manifest.ds4?.draftModel).toBeUndefined();
    }
  });

  it('caps Gemma E4B thinking so llama.cpp does not use the unrestricted default', async () => {
    const detail = await service.get('chat-model', 'gemma4-e4b-q4');
    expect(detail?.manifest.kind).toBe('chat-model');
    if (detail?.manifest.kind === 'chat-model') {
      // Content owns the calibrated value. Keep the finite-budget contract
      // without freezing a historical cap that may truncate useful thinking.
      const budget = detail.manifest.tuning?.reasoning?.thinkingBudget;
      expect(Number.isSafeInteger(budget)).toBe(true);
      expect(budget).toBeGreaterThan(0);
      expect(budget).toBeLessThan(detail.manifest.tuning?.sampling?.maxTokens ?? 0);
      expect(detail.manifest.tuning?.profiles?.['thinking-coding']?.sampling?.maxTokens).toBe(
        12288,
      );
      expect(detail.manifest.behaviors).toContain('prompt.meester-build-prelude');
      expect(detail.manifest.behaviors).toContain('mcp.compact-tool-schemas');
    }
  });

  it('compacts tool schemas for every medium-tier Qwen 3.6 variant', async () => {
    const ids = ['qwen3.6-27b-q4', 'qwen3.6-27b-q8', 'qwen3.6-35b-a3b-q4', 'qwen3.6-35b-a3b-q8'];
    for (const id of ids) {
      const detail = await service.get('chat-model', id);
      expect(detail?.manifest.kind, id).toBe('chat-model');
      if (detail?.manifest.kind === 'chat-model') {
        expect(detail.manifest.behaviors, id).toContain('mcp.compact-tool-schemas');
      }
    }
  });

  it('lists gezel templates including the meester', async () => {
    const items = await service.list('gezel-template');
    const ids = items.map((i) => i.manifest.id);
    expect(ids).toContain('meester');
    expect(ids).toContain('voorman');
  });

  it('returns full detail (with about.md) for the meester template', async () => {
    const detail = await service.get('gezel-template', 'meester');
    expect(detail).not.toBeNull();
    expect(detail!.about).toBeDefined();
    expect(detail!.about).toContain('Meester');
  });

  it('returns the latest Developer template with follow-up feature discipline', async () => {
    const detail = await service.get('gezel-template', 'developer');
    expect(detail).not.toBeNull();
    expect(detail!.manifest.kind).toBe('gezel-template');
    // Newest, not a literal: content ships on its own cadence, and a pinned
    // number made every Developer template release a test edit.
    const versions = await service.listVersions('gezel-template', 'developer');
    const newest = versions.find((v) => !v.yanked)?.version;
    expect(newest).toBeDefined();
    expect(detail!.manifest.version).toBe(newest);
    expect(detail!.about).toContain('Treat the latest request as the delta');
    expect(detail!.about).toContain('Finish the whole feature path');
    expect(detail!.about).toContain('Data shape, input, handler, persistence, render');
  });

  it('lists at least one toolset', async () => {
    const items = await service.list('toolset');
    expect(items.length).toBeGreaterThan(0);
  });

  it('returns null for unknown items', async () => {
    expect(await service.get('chat-model', 'definitely-not-a-real-model')).toBeNull();
  });

  it('lists curated image-model recommendations spanning the hardware tiers', async () => {
    const items = await service.list('image-model');
    expect(items.length).toBeGreaterThan(0);
    const ids = items.map((i) => i.manifest.id);
    // Sanity check: each tier from low-end laptop to flagship workstation has at least one entry.
    expect(ids).toContain('sd-1.5');
    expect(ids).toContain('sdxl-base-1.0');
    expect(ids).toContain('flux-2-klein-4b-q4');
  });

  it('flags non-commercial image models so the UI can warn the user', async () => {
    const items = await service.list('image-model');
    const sdxlTurbo = items.find((i) => i.manifest.id === 'sdxl-turbo');
    expect(sdxlTurbo).toBeDefined();
    if (sdxlTurbo?.manifest.kind === 'image-model') {
      expect(sdxlTurbo.manifest.commercialUse).toBe(false);
    }
  });

  it('attaches auxiliary files to diffusion-model entries (FLUX.2 et al.)', async () => {
    const klein = await service.get('image-model', 'flux-2-klein-4b-q4');
    expect(klein).not.toBeNull();
    if (klein?.manifest.kind === 'image-model') {
      expect(klein.manifest.weightsKind).toBe('diffusion-model');
      const roles = klein.manifest.auxiliaryFiles.map((a) => a.role);
      expect(roles).toEqual(expect.arrayContaining(['vae', 'llm']));
    }
  });

  it('exposes availableVersions on every resolved manifest', async () => {
    for (const kind of ['toolset', 'gezel-template', 'chat-model', 'image-model'] as const) {
      const items = await service.list(kind);
      for (const item of items) {
        expect(item.manifest.availableVersions.length).toBeGreaterThan(0);
        // Resolved version should be the head of availableVersions
        // (newest non-yanked).
        expect(item.manifest.availableVersions[0]).toBe(item.manifest.version);
      }
    }
  });

  it('listVersions returns at least one entry for each bundled item', async () => {
    const meester = await service.listVersions('gezel-template', 'meester');
    expect(meester.length).toBeGreaterThan(0);
    expect(meester[0]?.yanked).toBe(false);
    const github = await service.listVersions('toolset', 'github');
    expect(github.length).toBeGreaterThan(0);
  });
});

describe('CatalogService listing options', () => {
  function stubSource(id: string, ids: string[]) {
    const list = vi.fn(async () =>
      ids.map((itemId) => ({ sourceId: id, manifest: { id: itemId } }) as CatalogItemSummary),
    );
    return {
      list,
      source: {
        id,
        label: id,
        list,
        get: async () => null,
        listVersions: async () => [],
        readItemFile: async () => null,
      } as unknown as CatalogSource,
    };
  }

  it('leaves the community registry unread when asked to, or when the named ids are found', async () => {
    const bundled = stubSource('bundled', ['a', 'b']);
    const community = stubSource('community', ['b', 'c']);
    const service = new CatalogService([bundled.source, community.source]);

    expect((await service.list('toolset')).map((i) => i.manifest.id)).toEqual(['a', 'b', 'c']);
    expect(community.list).toHaveBeenCalledTimes(1);

    const curated = await service.list('toolset', { community: false });
    expect(curated.map((i) => i.manifest.id)).toEqual(['a', 'b']);
    const named = await service.list('toolset', { ids: ['b'] });
    expect(named.map((i) => i.manifest.id)).toEqual(['b']);
    expect(community.list).toHaveBeenCalledTimes(1);

    const reachesCommunity = await service.list('toolset', { ids: ['a', 'c'] });
    expect(reachesCommunity.map((i) => i.manifest.id)).toEqual(['a', 'c']);
    expect(community.list).toHaveBeenCalledTimes(2);
  });
});

describe('CatalogService content root', () => {
  it('reports the provider value, re-read on every call', () => {
    let root = '/tmp/gilde-a';
    const service = new CatalogService(undefined, { contentRoot: () => root });
    expect(service.contentRoot()).toBe('/tmp/gilde-a');
    root = '/tmp/gilde-b';
    expect(service.contentRoot()).toBe('/tmp/gilde-b');
  });

  it('is null without a provider (explicit sources or plain defaults)', () => {
    expect(new CatalogService([new BundledSource()]).contentRoot()).toBeNull();
    expect(new CatalogService().contentRoot()).toBeNull();
  });
});
