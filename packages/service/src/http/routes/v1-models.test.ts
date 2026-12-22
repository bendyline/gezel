import { resetAppleStatusCache } from '@bendyline/gezel-inference/internal/http/openai-compat/apple-model';
import { v1ModelsRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-models';
import { appleFoundationModelsStatus } from '@bendyline/gezel-inference/internal/providers/apple-foundation-models/status';
import { EngineBusyError } from '@bendyline/gezel-inference/internal/providers/native/capacity-broker';
import { AppModelListSchema } from '@bendyline/gezel/app-models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context.js';
vi.mock('@bendyline/gezel-inference/internal/providers/apple-foundation-models/status', () => ({
  appleFoundationModelsStatus: vi.fn(async () => ({
    supported: false,
    installed: false,
    available: false,
  })),
}));
// Never probe this machine's GPU from a unit test; tests that rate models
// pass a profile, and the rest exercise the listing without one.
vi.mock('@bendyline/gezel-inference/internal/system/memory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@bendyline/gezel-inference/internal/system/memory')>()),
  detectMemoryProfileCached: vi.fn(async () => {
    throw new Error('no memory probe in unit tests');
  }),
}));

const GiB = 1024 ** 3;

// Listings cache Apple's readiness; each test starts from a fresh check.
beforeEach(() => resetAppleStatusCache());

function modelContext(): ServiceContext {
  return {
    store: {
      readConfig: async () => ({}),
      listGezels: async () => [],
      getGezel: async () => null,
    },
    chat: {
      listModelsForProvider: async (provider: string) =>
        provider === 'llama-cpp'
          ? [{ id: 'installed-model', contextWindow: 16_384, supportsReasoning: false }]
          : [],
    },
    ensureModel: { installed: async () => [], downloads: async () => [] },
    catalog: {
      list: async () => [
        {
          manifest: {
            schemaVersion: 1,
            kind: 'chat-model',
            id: 'small-writer',
            name: 'Small Writer',
            description: 'A compact writing model.',
            tags: [],
            maintainer: { name: 'Gezel' },
            licenseClass: 'open',
            recoScore: 10,
            version: '1',
            releasedAt: '2026-01-01',
            parameterSize: '4B',
            approxSizeBytes: 2 * 1024 ** 3,
            supportsTools: true,
            contextWindow: 32_768,
            availableVersions: [],
            llamaCpp: {},
          },
        },
      ],
    },
  } as unknown as ServiceContext;
}

describe('GET /v1/models catalog metadata', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('keeps installed models selectable and advertises downloadable on-device models', async () => {
    const response = await v1ModelsRoutes(modelContext()).request('http://localhost/');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: Array<Record<string, unknown>>;
    };
    expect(body.data).toContainEqual(
      expect.objectContaining({
        id: 'llama-cpp:installed-model',
        availability: 'available',
        locality: 'on-device',
      }),
    );
    expect(body.data).toContainEqual(
      expect.objectContaining({
        id: 'llama-cpp:small-writer',
        name: 'Small Writer',
        availability: 'download-required',
        locality: 'on-device',
        download_bytes: 2 * 1024 ** 3,
        context_window: 32_768,
      }),
    );
  });

  it('advertises structured output for engines that enforce a schema', async () => {
    const ctx = modelContext();
    ctx.chat.listModelsForProvider = vi.fn(async (provider: string) =>
      provider === 'llama-cpp'
        ? [
            { id: 'small-writer', name: 'Small Writer', contextWindow: 32_768 },
            { id: 'custom-gguf', name: 'Custom', contextWindow: 8192 },
          ]
        : [],
    );
    const response = await v1ModelsRoutes(ctx, { localOnly: true }).request('http://localhost/');
    const body = (await response.json()) as { data: Array<Record<string, unknown>> };
    const byId = new Map(body.data.map((entry) => [entry.id, entry]));
    // Installed with a catalog entry: the entry's capabilities, schemas included.
    expect(byId.get('llama-cpp:small-writer')?.capabilities).toEqual({
      text: true,
      tools: true,
      structuredOutput: true,
      images: false,
      foregroundOnly: false,
    });
    // No catalog entry: unflagged rather than a guess about tools or images.
    expect(byId.get('llama-cpp:custom-gguf')).not.toHaveProperty('capabilities');
    // An installed model keeps the name its download entry had; one from
    // outside the catalog has only its id, not the provider's decorated label.
    expect(byId.get('llama-cpp:small-writer')?.name).toBe('Small Writer');
    expect(byId.get('llama-cpp:custom-gguf')).not.toHaveProperty('name');

    const downloadable = modelContext();
    downloadable.chat.listModelsForProvider = vi.fn(async () => []);
    const listed = (await (
      await v1ModelsRoutes(downloadable, { localOnly: true }).request('http://localhost/')
    ).json()) as { data: Array<Record<string, unknown>> };
    expect(listed.data).toContainEqual(
      expect.objectContaining({
        id: 'llama-cpp:small-writer',
        availability: 'download-required',
        capabilities: expect.objectContaining({ structuredOutput: true }),
      }),
    );
  });

  it('offers local models for app turns only where this host can run them', async () => {
    const ctx = modelContext();
    const listed = async () => {
      const response = await v1ModelsRoutes(ctx, { localOnly: true }).request('http://localhost/');
      const body = (await response.json()) as { data: Array<Record<string, unknown>> };
      return new Map(body.data.map((entry) => [entry.id, entry]));
    };
    const here = await listed();
    expect(here.get('llama-cpp:installed-model')?.tool_loop).toMatchObject({ supported: true });
    expect(here.get('llama-cpp:small-writer')?.tool_loop).toMatchObject({ supported: true });

    // A daemon whose local models run on the machine engine reaches them
    // through a provider that runs no app tools: `/v1/turns` refuses them.
    (ctx.chat as { runsAppToolLoop?: (provider: string) => boolean }).runsAppToolLoop = () => false;
    const brokered = await listed();
    expect(brokered.get('llama-cpp:installed-model')).toBeDefined();
    expect(brokered.get('llama-cpp:installed-model')).not.toHaveProperty('tool_loop');
    expect(brokered.get('llama-cpp:small-writer')).not.toHaveProperty('tool_loop');
  });

  it('offers native catalog weights and never enumerates Python engines in store hosts', async () => {
    vi.stubEnv('GEZEL_DISTRIBUTION_PROFILE', 'store');
    const ctx = modelContext();
    const items = await ctx.catalog.list('chat-model');
    const first = items[0];
    if (!first) throw new Error('missing catalog fixture');
    const dual = { ...first, manifest: { ...first.manifest, mlx: {} } };
    const mlxOnly = {
      ...dual,
      manifest: { ...dual.manifest, id: 'python-only', llamaCpp: undefined },
    };
    ctx.catalog.list = vi.fn(async () => [dual, mlxOnly]) as typeof ctx.catalog.list;
    const providers: string[] = [];
    ctx.chat.listModelsForProvider = vi.fn(async (provider: string) => {
      providers.push(provider);
      return [];
    });
    const response = await v1ModelsRoutes(ctx, { localOnly: true }).request('http://localhost/');
    const body = (await response.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((entry) => entry.id)).toEqual(['llama-cpp:small-writer']);
    expect(providers).toEqual(['llama-cpp', 'ds4']);
  });

  describe('rating downloadable models for this machine', () => {
    const smallCard = async () => ({
      platform: 'win32',
      totalRamBytes: 32 * GiB,
      gpuVramBytes: 12 * GiB,
      gpuMemoryKind: 'discrete' as const,
      source: 'gpu-nvidia' as const,
      usableBytes: 11.4 * GiB,
      budgetBytes: 19 * GiB,
    });

    function catalogOf(
      ...models: Array<{
        id: string;
        gib: number;
        recoScore?: number;
        ds4Only?: boolean;
        /** A published llama.cpp docbench score, measured on `measuredOn` (default: this version). */
        docbench?: number;
        measuredOn?: string;
      }>
    ) {
      const ctx = modelContext();
      ctx.chat.listModelsForProvider = vi.fn(async () => []);
      ctx.catalog.list = vi.fn(async () =>
        models.map(({ id, gib, recoScore, ds4Only, docbench, measuredOn }) => ({
          manifest: {
            schemaVersion: 1,
            kind: 'chat-model',
            id,
            name: id,
            version: '1.0.0',
            tags: [],
            licenseClass: 'open',
            ...(recoScore === undefined ? {} : { recoScore }),
            ...(docbench === undefined
              ? {}
              : {
                  benchmarks: {
                    docbench: {
                      'llama-cpp': {
                        version: '0.2.1',
                        score: docbench,
                        ci: [docbench - 2, docbench + 2],
                        band: 1,
                        families: { review: docbench - 5 },
                        usableRate: 1,
                        catalogVersion: measuredOn ?? '1.0.0',
                        runId: 'docbench-round',
                        measuredAt: '2026-11-11T00:00:00Z',
                        judge: 'claude-opus-5-5',
                      },
                    },
                  },
                }),
            approxSizeBytes: gib * GiB,
            supportsTools: true,
            ...(ds4Only
              ? { ds4: { approxSizeBytes: gib * GiB } }
              : { llamaCpp: { approxSizeBytes: gib * GiB } }),
          },
        })),
      ) as unknown as typeof ctx.catalog.list;
      return ctx;
    }

    async function list(ctx: ServiceContext, memoryProfile = smallCard) {
      const response = await v1ModelsRoutes(ctx, { localOnly: true, memoryProfile }).request(
        'http://localhost/',
      );
      return ((await response.json()) as { data: Array<Record<string, unknown>> }).data;
    }

    it('lists the recommended model first and one too big for this machine last, at 0', async () => {
      const data = await list(
        catalogOf(
          { id: 'huge', gib: 60, recoScore: 30 },
          { id: 'plain', gib: 4 },
          { id: 'curated', gib: 6, recoScore: 20 },
        ),
      );
      expect(data.map((entry) => entry.id)).toEqual([
        'llama-cpp:curated',
        'llama-cpp:plain',
        'llama-cpp:huge',
      ]);
      expect(data[0]).toMatchObject({
        fit: { tier: 'fits' },
        recommendation: { score: 100, recommended: true },
      });
      expect(data[1]).toMatchObject({ recommendation: { score: 50, recommended: false } });
      expect(data[2]).toMatchObject({
        fit: { tier: 'too-big' },
        recommendation: { score: 0, recommended: false },
      });
    });

    it('ranks a second time by measured docbench quality, for document apps', async () => {
      const data = await list(
        catalogOf(
          { id: 'agentic', gib: 6, recoScore: 30, docbench: 55 },
          { id: 'writer', gib: 5, recoScore: 10, docbench: 80 },
          // Measured on weights the catalog has since replaced: no score.
          { id: 'requant', gib: 4, recoScore: 5, docbench: 95, measuredOn: '0.9.0' },
          { id: 'huge', gib: 60, docbench: 99 },
        ),
      );
      const byId = new Map(data.map((entry) => [entry.id, entry]));
      expect(byId.get('llama-cpp:agentic')).toMatchObject({
        recommendation: { recommended: true },
        docbench: { score: 55, band: 1, version: '0.2.1', families: { review: 50 } },
        docbench_recommendation: { recommended: false },
      });
      expect(byId.get('llama-cpp:writer')).toMatchObject({
        docbench: { score: 80 },
        docbench_recommendation: { score: 100, recommended: true },
      });
      expect(byId.get('llama-cpp:requant')).not.toHaveProperty('docbench');
      // Too big for this machine is never recommended, however well it scores.
      expect(byId.get('llama-cpp:huge')).toMatchObject({
        docbench_recommendation: { score: 0, recommended: false },
      });
    });

    it('sends no docbench ranking when nothing is measured', async () => {
      const data = await list(catalogOf({ id: 'plain', gib: 4 }, { id: 'other', gib: 5 }));
      for (const entry of data) {
        expect(entry).not.toHaveProperty('docbench');
        expect(entry).not.toHaveProperty('docbench_recommendation');
      }
    });

    it('falls back to curated order, unrated, when this machine cannot be read', async () => {
      const data = await list(
        catalogOf({ id: 'plain', gib: 4 }, { id: 'curated', gib: 6, recoScore: 20 }),
        async () => {
          throw new Error('probe failed');
        },
      );
      expect(data.map((entry) => entry.id)).toEqual(['llama-cpp:curated', 'llama-cpp:plain']);
      expect(data[0]).not.toHaveProperty('fit');
      expect(data[0]).not.toHaveProperty('recommendation');
    });

    it('offers ds4-only models only where a ds4 build is on disk', async () => {
      const ctx = catalogOf({ id: 'giant-moe', gib: 80, ds4Only: true });
      vi.stubEnv('GEZEL_DS4_SERVER_BIN', '');
      expect(await list(ctx)).toEqual([]);
      vi.stubEnv('GEZEL_DS4_SERVER_BIN', '/opt/gezel/ds4-server');
      expect((await list(ctx)).map((entry) => entry.id)).toEqual(['ds4:giant-moe']);
    });
  });

  it('keeps the embedded profile local and does not enumerate gezels or cloud providers', async () => {
    const ctx = modelContext();
    const providers: string[] = [];
    ctx.store.listGezels = vi.fn(async () => {
      throw new Error('the embedded profile must not enumerate product gezels');
    });
    ctx.chat.listModelsForProvider = vi.fn(async (provider: string) => {
      providers.push(provider);
      return [];
    });

    const response = await v1ModelsRoutes(ctx, { localOnly: true }).request('http://localhost/');
    expect(response.status).toBe(200);
    expect(providers).toEqual(['llama-cpp', 'mlx', 'ds4']);
    expect(ctx.store.listGezels).not.toHaveBeenCalled();
  });

  it("never runs someone's Claude or Codex command line, or probes Ollama, unless they chose it", async () => {
    const ctx = modelContext();
    const providers: string[] = [];
    ctx.chat.listModelsForProvider = vi.fn(async (provider: string) => {
      providers.push(provider);
      return [];
    });

    expect((await v1ModelsRoutes(ctx).request('http://localhost/')).status).toBe(200);
    expect(providers).not.toContain('anthropic-cli');
    expect(providers).not.toContain('codex-cli');
    expect(providers).not.toContain('ollama');
    expect(providers).toContain('openai');
  });

  it('lists Ollama once chosen by a gezel, and an agent CLI never, chosen or not', async () => {
    const ctx = modelContext();
    const providers: string[] = [];
    ctx.store.readConfig = vi.fn(async () => ({
      provider: 'codex-cli',
      anthropicCli: {},
    })) as never;
    ctx.store.listGezels = vi.fn(async () => [
      { id: 'otis', name: 'Otis', provider: 'ollama' },
    ]) as never;
    ctx.chat.listModelsForProvider = vi.fn(async (provider: string) => {
      providers.push(provider);
      return [];
    });

    expect((await v1ModelsRoutes(ctx).request('http://localhost/')).status).toBe(200);
    expect(providers).toContain('ollama');
    // The chat routes refuse them: they run their own tools on this computer.
    expect(providers).not.toContain('anthropic-cli');
    expect(providers).not.toContain('codex-cli');
  });
});

describe('what an app needs to manage models', () => {
  const list = async (ctx: ServiceContext, options = {}) => {
    const response = await v1ModelsRoutes(ctx, { localOnly: true, ...options }).request(
      'http://x/',
    );
    const { data } = AppModelListSchema.parse(await response.json());
    return new Map(data.map((entry) => [entry.id, entry]));
  };
  const twoEngines = () => {
    const ctx = modelContext();
    const list = ctx.catalog.list;
    ctx.catalog.list = (async () => {
      const [item] = await list('chat-model');
      const manifest = {
        ...item!.manifest,
        upstream: 'https://huggingface.co/gezel/Small-Writer',
        licenseShortName: 'MIT',
        llamaCpp: { approxSizeBytes: 11, quantization: 'Q4_K_M' },
        ds4: { approxSizeBytes: 22 },
      };
      return [{ ...item, manifest }];
    }) as typeof list;
    return ctx;
  };

  it('says where a model runs and lists its builds, so no id has to be read', async () => {
    const entry = (await list(twoEngines())).get('llama-cpp:small-writer');
    expect(entry).toMatchObject({
      source: 'catalog',
      runs_on: 'this-computer',
      engine: 'llama-cpp',
      group: 'gezel/small-writer@4b',
      license: 'MIT',
      quantization: 'Q4_K_M',
      // The size of this build, not of whichever one the catalog describes.
      download_bytes: 11,
    });
    expect(entry?.builds?.map(({ id, download_bytes }) => [id, download_bytes])).toEqual([
      ['llama-cpp:small-writer', 11],
      ['ds4:small-writer', 22],
    ]);
  });

  it('shows a download that runs or stopped, also of a build that is not the suggested one', async () => {
    const ctx = twoEngines();
    ctx.ensureModel.downloads = async () => [
      { modelId: 'llama-cpp:small-writer', state: 'paused', bytesWritten: 4 },
      {
        modelId: 'ds4:small-writer',
        state: 'downloading',
        bytesWritten: 5,
        totalBytes: 22,
        jobId: 'job',
      },
    ];
    const entries = await list(ctx);
    expect(entries.get('llama-cpp:small-writer')).toMatchObject({
      availability: 'download-required',
      download: { state: 'paused', bytes_written: 4, total_bytes: 11 },
    });
    expect(entries.get('ds4:small-writer')).toMatchObject({
      availability: 'downloading',
      download: { state: 'downloading', bytes_written: 5, total_bytes: 22, job_id: 'job' },
    });
  });

  it('offers removal only to the app that owns the host, and never of a shared model', async () => {
    const ctx = modelContext();
    ctx.ensureModel.installed = async () => [
      { modelId: 'llama-cpp:installed-model', sizeBytes: 9, shared: false },
    ];
    const remove = vi.fn(async () => {});
    ctx.ensureModel.remove = remove;
    expect((await list(ctx)).get('llama-cpp:installed-model')).toMatchObject({ size_bytes: 9 });
    expect((await list(ctx)).get('llama-cpp:installed-model')).not.toHaveProperty('removable');
    const path = 'http://x/llama-cpp:installed-model';
    const refused = await v1ModelsRoutes(ctx).request(path, { method: 'DELETE' });
    expect(refused.status).toBe(404);
    expect(remove).not.toHaveBeenCalled();

    const unload = vi.fn(async () => {});
    const manage = { unload };
    expect((await list(ctx, { manage })).get('llama-cpp:installed-model')?.removable).toBe(true);
    const removed = await v1ModelsRoutes(ctx, { manage }).request(path, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(unload).toHaveBeenCalledWith('llama-cpp', 'installed-model');
    expect(remove).toHaveBeenCalledWith('llama-cpp:installed-model');

    ctx.ensureModel.installed = async () => [
      { modelId: 'llama-cpp:installed-model', sizeBytes: 9, shared: true },
    ];
    expect((await list(ctx, { manage })).get('llama-cpp:installed-model')).toMatchObject({
      removable: false,
      shared: true,
    });
  });

  it('keeps a model that is answering', async () => {
    const ctx = modelContext();
    ctx.ensureModel.remove = vi.fn();
    const manage = { unload: () => Promise.reject(new EngineBusyError('busy')) };
    const response = await v1ModelsRoutes(ctx, { manage }).request('http://x/llama-cpp:m', {
      method: 'DELETE',
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'model_busy' } });
    expect(ctx.ensureModel.remove).not.toHaveBeenCalled();
  });

  it('tells hosted models from local ones, also behind Ollama', async () => {
    const ctx = modelContext();
    ctx.store.readConfig = (async () => ({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
    })) as typeof ctx.store.readConfig;
    ctx.chat.listModelsForProvider = (async (provider: string) =>
      provider === 'anthropic'
        ? [{ id: 'claude', name: 'Claude' }]
        : provider === 'ollama'
          ? [
              { id: 'llama3', name: 'l' },
              { id: 'gpt-oss:120b-cloud', name: 'g' },
            ]
          : []) as typeof ctx.chat.listModelsForProvider;
    const response = await v1ModelsRoutes(ctx).request('http://x/');
    const { data } = AppModelListSchema.parse(await response.json());
    const runsOn = new Map(data.map((entry) => [entry.id, entry.runs_on]));
    expect(runsOn.get('anthropic:claude')).toBe('cloud');
    expect(runsOn.get('ollama:llama3')).toBe('this-computer');
    expect(runsOn.get('ollama:gpt-oss:120b-cloud')).toBe('cloud');
  });

  it('says whose a hosted model is and what it can do, so an app can ask before it sends anything', async () => {
    const ctx = modelContext();
    ctx.store.readConfig = (async () => ({
      ollamaBaseUrl: 'http://127.0.0.1:11434',
    })) as typeof ctx.store.readConfig;
    ctx.chat.listModelsForProvider = (async (provider: string) =>
      ({
        openai: [{ id: 'gpt-6.1-sol', name: 'gpt-6.1-sol', structuredOutput: true }],
        copilot: [{ id: 'auto', name: 'Auto' }],
        ollama: [{ id: 'llama3', name: 'llama3', supportsTools: true }],
      })[provider] ?? []) as typeof ctx.chat.listModelsForProvider;
    const response = await v1ModelsRoutes(ctx).request('http://x/');
    const { data } = AppModelListSchema.parse(await response.json());
    const entry = (id: string) => data.find((model) => model.id === id);

    expect(entry('openai:gpt-6.1-sol')).toMatchObject({
      name: 'gpt-6.1-sol',
      availability: 'available',
      locality: 'network',
      preparation: 'none',
      source: 'account',
      runs_on: 'cloud',
      company: 'OpenAI',
      capabilities: { tools: true, structuredOutput: true },
    });
    expect(entry('copilot:auto')).toMatchObject({
      company: 'GitHub',
      capabilities: { tools: false, structuredOutput: false },
    });
    expect(entry('ollama:llama3')).toMatchObject({
      locality: 'on-device',
      source: 'server',
      capabilities: { tools: true, structuredOutput: true },
    });
    expect(entry('ollama:llama3')).not.toHaveProperty('company');
  });

  it('reads a value of a newer Gezel as absent instead of refusing its list', () => {
    const [entry] = AppModelListSchema.parse({
      object: 'list',
      data: [{ id: 'a', object: 'model', created: 0, owned_by: 'b', source: 'satellite' }],
    }).data;
    expect(entry).toMatchObject({ id: 'a' });
    expect(entry?.source).toBeUndefined();
  });
});

it('reuses one Apple readiness check across listings instead of launching the helper each time', async () => {
  const status = vi.mocked(appleFoundationModelsStatus);
  status.mockClear();
  await Promise.all([
    v1ModelsRoutes(modelContext(), { localOnly: true }).request('http://localhost/'),
    v1ModelsRoutes(modelContext(), { localOnly: true }).request('http://localhost/'),
  ]);
  await v1ModelsRoutes(modelContext(), { localOnly: true }).request('http://localhost/');
  expect(status).toHaveBeenCalledTimes(1);
  resetAppleStatusCache();
  await v1ModelsRoutes(modelContext(), { localOnly: true }).request('http://localhost/');
  expect(status).toHaveBeenCalledTimes(2);
});

it('enumerates Apple readiness and context through the public inventory without granting product access', async () => {
  vi.mocked(appleFoundationModelsStatus).mockResolvedValueOnce({
    supported: true,
    installed: true,
    available: false,
    reason: 'Enable Apple Intelligence in System Settings.',
  });
  let response = await v1ModelsRoutes(modelContext(), { localOnly: true }).request(
    'http://localhost/',
  );
  let body = (await response.json()) as { data: Array<Record<string, unknown>> };
  expect(body.data).toContainEqual(
    expect.objectContaining({
      id: 'apple-foundation-models:apple-foundation-models',
      availability: 'unavailable',
      locality: 'on-device',
      preparation: 'system-settings',
      recovery_actions: ['open-system-settings'],
    }),
  );
  resetAppleStatusCache();
  vi.mocked(appleFoundationModelsStatus).mockResolvedValueOnce({
    supported: true,
    installed: true,
    available: true,
    runtime: {
      version: '1',
      os: 'macOS',
      available: true,
      contextTokens: 4096,
      maxOutputTokens: 2048,
    },
  });
  response = await v1ModelsRoutes(modelContext(), { localOnly: true }).request('http://localhost/');
  body = (await response.json()) as { data: Array<Record<string, unknown>> };
  expect(body.data).toContainEqual(
    expect.objectContaining({
      id: 'apple-foundation-models:apple-foundation-models',
      availability: 'available',
      context_window: 4096,
      max_output_tokens: 2048,
      default_output_tokens: 2048,
      capabilities: expect.objectContaining({ structuredOutput: true, images: false }),
    }),
  );
});
