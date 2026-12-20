import { describe, expect, it, vi } from 'vitest';
import {
  type AiLibraryChange,
  parseAiCommandLines,
  parseAiLibraryModels,
  parseAiModelReview,
} from '../port/library.js';
import type { KitModelImportReview, KitModelManager, KitModelProgress } from './kit-host.js';
import { createModelLibrary, toAiLibrary } from './library.js';
import type { KitModelEntry } from './models.js';

const offered: KitModelEntry = {
  id: 'mlx:writer',
  owned_by: 'mlx',
  name: 'Writer (9B, Q4)',
  availability: 'download-required',
  download_bytes: 400,
  source: 'catalog',
  runs_on: 'this-computer',
  engine: 'mlx',
  group: 'lab/writer@9b',
  quantization: '4bit',
  license: 'MIT',
  license_url: 'https://huggingface.co/lab/writer',
  maker: 'Lab',
  context_window: 32_768,
  fit: { tier: 'fits', label: 'fits', detail: 'It fits.' },
  recommendation: { score: 100, recommended: true },
  builds: [
    { id: 'mlx:writer', engine: 'mlx', quantization: '4bit', download_bytes: 400, usable: true },
    { id: 'llama-cpp:writer', engine: 'llama-cpp', download_bytes: 300, usable: true },
    { id: 'ds4:writer', engine: 'ds4', usable: false, unusable_reason: 'DS4 needs a Mac.' },
  ],
};
const installed: KitModelEntry = {
  ...offered,
  id: 'llama-cpp:reader',
  name: 'Reader',
  engine: 'llama-cpp',
  availability: 'available',
  group: 'lab/reader@4b',
  size_bytes: 250,
  removable: true,
  builds: [],
  recommendation: undefined,
};

describe('a listing as the library shows it', () => {
  it('says what a person needs to choose and manage a model', () => {
    const [writer, reader] = toAiLibrary([offered, installed]);
    expect(writer).toMatchObject({
      id: 'mlx:writer',
      label: 'Writer (9B, Q4)',
      state: 'offered',
      source: 'catalog',
      runsOn: 'this-computer',
      engine: 'mlx',
      group: 'lab/writer@9b',
      sizeBytes: 400,
      license: 'MIT',
      licenseUrl: 'https://huggingface.co/lab/writer',
      maker: 'Lab',
      recommended: true,
      removable: false,
      transfer: null,
    });
    expect(writer?.builds.map(({ id, usable, problem }) => [id, usable, problem])).toEqual([
      ['mlx:writer', true, null],
      ['llama-cpp:writer', true, null],
      ['ds4:writer', false, 'DS4 needs a Mac.'],
    ]);
    expect(reader).toMatchObject({ state: 'ready', sizeBytes: 250, removable: true });
  });

  it('shows a running and a stopped download', () => {
    const download = { state: 'downloading', bytes_written: 100, total_bytes: 400 };
    const [running] = toAiLibrary([{ ...offered, availability: 'downloading', download }]);
    expect(running).toMatchObject({
      state: 'downloading',
      transfer: { phase: 'downloading', bytesDone: 100, bytesTotal: 400, percent: 25 },
    });
    const [paused] = toAiLibrary([{ ...offered, download: { ...download, state: 'paused' } }]);
    expect(paused).toMatchObject({ state: 'paused', transfer: { percent: 25 } });
  });

  it('does not call a model local that an older Gezel says nothing about', () => {
    const bare = { id: 'anthropic:claude', owned_by: 'anthropic' };
    expect(toAiLibrary([bare])[0]).toMatchObject({ runsOn: null, source: 'account' });
    expect(
      toAiLibrary([{ id: 'llama-cpp:a', locality: 'on-device', availability: 'available' }])[0],
    ).toMatchObject({ runsOn: 'this-computer', source: 'catalog' });
  });

  it('links only to a page on Hugging Face', () => {
    for (const license_url of [
      'http://huggingface.co/lab/writer',
      'https://huggingface.co.example/lab/writer',
      'https://user@huggingface.co/lab/writer',
      'javascript:alert(1)',
    ]) {
      expect(toAiLibrary([{ ...offered, license_url }])[0]).not.toHaveProperty('licenseUrl');
    }
    expect(toAiLibrary([{ ...offered, maker: '  ' }])[0]).not.toHaveProperty('maker');
  });

  it("applies the app's own rules for what it recommends", () => {
    const policy = { neverRecommend: ({ id }: { id: string }) => id === 'mlx:writer' };
    expect(toAiLibrary([offered], { policy })[0]).toMatchObject({
      recommended: false,
      score: null,
    });
  });

  it('crosses a process boundary whole, and refuses what is not a list of models', () => {
    const models = toAiLibrary([offered, installed]);
    expect(parseAiLibraryModels(structuredClone(models))).toEqual(models);
    expect(parseAiLibraryModels([{ ...models[0], state: 'maybe' }])).toBeNull();
    expect(parseAiLibraryModels([{ ...models[0], sizeBytes: -1 }])).toBeNull();
    expect(parseAiLibraryModels([{ ...models[0], label: 'x'.repeat(5_000) }])).toBeNull();
    expect(parseAiLibraryModels([{ ...models[0], licenseUrl: 'https://example.com/' }])).toBeNull();
    expect(parseAiLibraryModels([{ ...models[0], maker: '' }])).toBeNull();
    expect(parseAiLibraryModels({})).toBeNull();
    // A newer host may say more.
    expect(parseAiLibraryModels([{ ...models[0], extra: 1 }])).toEqual([models[0]]);
  });
});

/** A provider whose downloads a test ends by hand. */
function provider(entries: KitModelEntry[]) {
  const started = new Map<
    string,
    { progress(value: KitModelProgress): void; end(error?: Error): void }
  >();
  const manager = {
    list: async () => entries,
    prepare: vi.fn<KitModelManager['prepare']>(
      (id, options) =>
        new Promise((resolve, reject) => {
          const aborted = () => reject(Object.assign(new Error('stopped'), { code: 'aborted' }));
          options?.signal?.addEventListener('abort', aborted);
          started.set(id, {
            progress: (value) => options?.onProgress?.(value),
            end: (error) => (error ? reject(error) : resolve({ id })),
          });
        }),
    ),
    cancelDownload: vi.fn(async () => true),
    remove: vi.fn(async () => {}),
  } satisfies KitModelManager;
  return { manager, started };
}

describe('adding and removing models', () => {
  const setUp = (entries = [offered, installed]) => {
    const { manager, started } = provider(entries);
    const onReady = vi.fn();
    const onStart = vi.fn();
    const library = createModelLibrary({
      models: async () => manager,
      onReady,
      onStart,
      progressIntervalMs: 0,
    });
    const changes: AiLibraryChange[] = [];
    library.onChange((change) => changes.push(change));
    const find = async (id: string) => {
      const result = await library.list();
      return result.ok ? result.value.find((model) => model.id === id) : undefined;
    };
    return { library, manager, started, onReady, onStart, changes, find };
  };

  it('answers once a download has started, and goes on without whoever asked', async () => {
    const { library, manager, started, onReady, onStart, changes, find } = setUp();
    expect(await library.add('mlx:writer')).toEqual({ ok: true, value: null });
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'mlx:writer' }));
    expect(await find('mlx:writer')).toMatchObject({
      state: 'downloading',
      transfer: { phase: 'engine' },
    });
    await vi.waitFor(() => expect(started.size).toBe(1));
    started.get('mlx:writer')?.progress({
      phase: 'downloading',
      message: '',
      bytesWritten: 100,
      totalBytes: 400,
    });
    expect(changes.at(-1)).toEqual({
      kind: 'progress',
      id: 'mlx:writer',
      transfer: { phase: 'downloading', bytesDone: 100, bytesTotal: 400, percent: 25 },
    });
    // Asked twice, it is still one download.
    await library.add('mlx:writer');
    expect(manager.prepare).toHaveBeenCalledOnce();
    started.get('mlx:writer')?.end();
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ kind: 'models' }));
    expect(onReady).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mlx:writer', state: 'ready' }),
    );
  });

  it('adds a build for another engine, which is listed from then on', async () => {
    const { library, find } = setUp();
    expect(await find('llama-cpp:writer')).toBeUndefined();
    await library.add('llama-cpp:writer');
    expect(await find('llama-cpp:writer')).toMatchObject({
      state: 'downloading',
      engine: 'llama-cpp',
      sizeBytes: 300,
      recommended: false,
    });
    expect(await find('mlx:writer')).toMatchObject({ state: 'offered' });
  });

  it('refuses a build that cannot run here, and a model nobody offers', async () => {
    const { library, manager } = setUp();
    for (const id of ['ds4:writer', 'mlx:other']) {
      expect(await library.add(id)).toMatchObject({
        ok: false,
        error: { code: 'model-unavailable' },
      });
    }
    expect(manager.prepare).not.toHaveBeenCalled();
  });

  it('keeps why a download failed, until it is tried again', async () => {
    const { library, started, find, onReady } = setUp();
    await library.add('mlx:writer');
    await vi.waitFor(() => expect(started.size).toBe(1));
    const error = Object.assign(new Error('ENOSPC'), { code: 'model_download_failed' });
    started.get('mlx:writer')?.end(error);
    await vi.waitFor(async () =>
      expect((await find('mlx:writer'))?.problem).toContain('could not download'),
    );
    expect(onReady).not.toHaveBeenCalled();
    await library.add('mlx:writer');
    expect(await find('mlx:writer')).toMatchObject({ state: 'downloading', problem: null });
  });

  it('cancels without calling it a failure', async () => {
    const { library, manager, started, find } = setUp();
    await library.add('mlx:writer');
    await vi.waitFor(() => expect(started.size).toBe(1));
    expect(await library.cancel('mlx:writer')).toEqual({ ok: true, value: null });
    expect(manager.cancelDownload).toHaveBeenCalledWith('mlx:writer');
    await vi.waitFor(async () =>
      expect(await find('mlx:writer')).toMatchObject({ state: 'offered', problem: null }),
    );
  });

  it('removes a model, and says why where it cannot', async () => {
    const { library, manager, changes } = setUp();
    expect(await library.remove('llama-cpp:reader')).toEqual({ ok: true, value: null });
    expect(changes).toEqual([{ kind: 'models' }]);
    manager.remove.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'model_busy' }));
    const busy = await library.remove('llama-cpp:reader');
    expect(busy.ok || busy.error.message).toContain('is answering');
    const { remove: _remove, ...unmanaged } = manager;
    const elsewhere = createModelLibrary({ models: async () => unmanaged });
    expect(await elsewhere.remove('llama-cpp:reader')).toMatchObject({
      ok: false,
      error: { code: 'unsupported' },
    });
  });

  it('answers with the reason when there is no connection', async () => {
    const library = createModelLibrary({
      models: () => Promise.reject(Object.assign(new Error('x'), { code: 'daemon_not_running' })),
    });
    expect(await library.list()).toMatchObject({
      ok: false,
      error: { code: 'provider-unavailable' },
    });
  });
});

describe('models from outside the catalog', () => {
  const review = (kind: 'huggingface' | 'local-file', more = {}): KitModelImportReview => ({
    source: { kind },
    engine: 'llama-cpp',
    name: 'Tiny Writer',
    license: 'mit',
    selectedFile: 'q4.gguf',
    choices: [{ key: 'q4.gguf', quant: 'Q4_K_M', sizeBytes: 5 }],
    downloadBytes: 5,
    checks: [{ status: 'pass', title: 'Engine support', detail: 'It runs.' }],
    blocked: false,
    alreadyInstalled: false,
    ...more,
  });
  const setUp = (given: KitModelImportReview) => {
    const entries = [offered];
    const { manager } = provider(entries);
    const imports = {
      review: vi.fn(async () => given),
      reviewFiles: vi.fn(async () => given),
      confirm: vi.fn(async () => {
        const isFile = given.source.kind === 'local-file';
        const availability = isFile ? 'available' : 'download-required';
        entries.push({ id: 'llama-cpp:own', name: 'Tiny Writer', source: 'file', availability });
        return 'llama-cpp:own';
      }),
      discard: vi.fn(async () => {}),
    };
    const onReady = vi.fn();
    const pickFiles = vi.fn<() => Promise<string[] | null>>(async () => ['/a.gguf']);
    const library = createModelLibrary({
      models: async () => ({ ...manager, imports }),
      imports: { pickFiles },
      onReady,
    });
    return { library, imports, manager, onReady, pickFiles };
  };
  const value = <T>(result: { ok: true; value: T } | { ok: false }) => {
    if (!result.ok) throw new Error('refused');
    return result.value;
  };

  it('are offered only by an app that asks for them', () => {
    expect(
      createModelLibrary({ models: async () => provider([]).manager }).imports,
    ).toBeUndefined();
  });

  it('keeps the review itself, and downloads what was accepted', async () => {
    const given = review('huggingface', { catalogMatch: { id: 'tiny', name: 'Tiny' } });
    const { library, imports, manager } = setUp(given);
    const seen = value((await library.imports?.review('someone/tiny', 'q4.gguf')) ?? { ok: false });
    expect(imports.review).toHaveBeenCalledWith('someone/tiny', { file: 'q4.gguf' });
    expect(seen).toMatchObject({
      source: 'huggingface',
      choice: 'q4.gguf',
      catalogModel: { id: 'llama-cpp:tiny', label: 'Tiny' },
    });
    expect(parseAiModelReview(structuredClone(seen))).toEqual(seen);
    expect(await library.imports?.add(seen.id)).toEqual({ ok: true, value: null });
    expect(imports.confirm).toHaveBeenCalledWith(given);
    await vi.waitFor(() =>
      expect(manager.prepare).toHaveBeenCalledWith('llama-cpp:own', expect.anything()),
    );
    // Accepted once.
    expect(await library.imports?.add(seen.id)).toMatchObject({ ok: false });
  });

  it('has a model from files ready at once', async () => {
    const { library, imports, manager, onReady } = setUp(review('local-file'));
    const seen = value((await library.imports?.pickFiles?.()) ?? { ok: false });
    expect(imports.reviewFiles).toHaveBeenCalledWith(['/a.gguf']);
    await library.imports?.add(seen?.id ?? '');
    expect(manager.prepare).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ id: 'llama-cpp:own' }));
  });

  it('looks at nothing when the picker is closed, and forgets what was turned down', async () => {
    const { library, imports, pickFiles } = setUp(review('local-file'));
    pickFiles.mockResolvedValueOnce(null);
    expect(await library.imports?.pickFiles?.()).toEqual({ ok: true, value: null });
    expect(imports.reviewFiles).not.toHaveBeenCalled();
    const seen = value(await library.reviewFiles(['/b.gguf']));
    await library.imports?.discard(seen.id);
    expect(imports.discard).toHaveBeenCalledOnce();
    expect(await library.imports?.add(seen.id)).toMatchObject({ ok: false });
  });

  it("passes on Gezel's own reason for refusing one", async () => {
    const { library, imports } = setUp(review('huggingface'));
    const reason = 'That repository has no GGUF files.';
    imports.review.mockRejectedValueOnce(
      Object.assign(new Error(reason), { code: 'model_import_refused' }),
    );
    expect(await library.imports?.review('a/b')).toMatchObject({ error: { message: reason } });
  });
});

describe('command lines', () => {
  const cli: KitModelEntry = {
    id: 'codex-cli:gpt-x',
    name: 'GPT X',
    availability: 'available',
    locality: 'network',
    source: 'cli',
    runs_on: 'cloud',
    company: 'OpenAI',
    engine: 'codex-cli',
    removable: true,
  };
  const found = {
    id: 'codex-cli',
    name: 'Codex',
    company: 'OpenAI',
    state: 'ready' as const,
    models: [{ id: 'gpt-x', name: 'GPT X', context_window: 1000, added: false }],
  };
  const open = (add = async () => cli.id) => {
    const commandLines = { look: async () => [found], add };
    const manager = { list: async () => [cli], prepare: async () => {}, commandLines };
    const onReady = vi.fn();
    const models = async () => manager;
    return { onReady, library: createModelLibrary({ models, onReady, commandLines: true }) };
  };

  it('are offered only by an app that asks for them', () => {
    const models = async () => ({ list: async () => [], prepare: async () => {} });
    expect(createModelLibrary({ models })).not.toHaveProperty('commandLines');
  });

  it('add a model that says where it runs', async () => {
    const { library, onReady } = open();
    const looked = await library.commandLines?.look();
    const lines = looked?.ok ? looked.value : null;
    expect(lines).toMatchObject([{ label: 'Codex', company: 'OpenAI', problem: null }]);
    expect(parseAiCommandLines(JSON.parse(JSON.stringify(lines)))).toEqual(lines);
    expect(parseAiCommandLines([{ ...found, label: 3 }])).toBeNull();

    const changes: AiLibraryChange[] = [];
    library.onChange((change) => changes.push(change));
    expect(await library.commandLines?.add('codex-cli', 'gpt-x')).toEqual({
      ok: true,
      value: null,
    });
    expect(changes).toEqual([{ kind: 'models' }]);
    expect(onReady).toHaveBeenCalledWith(
      expect.objectContaining({
        id: cli.id,
        source: 'cli',
        runsOn: 'cloud',
        company: 'OpenAI',
        state: 'ready',
      }),
    );
  });

  it("pass on Gezel's own reason", async () => {
    const message = 'You are not signed in to Codex.';
    const { library } = open(() =>
      Promise.reject(Object.assign(new Error(message), { code: 'command_line_refused' })),
    );
    expect(await library.commandLines?.add('codex-cli', 'gpt-x')).toMatchObject({
      ok: false,
      error: { message },
    });
  });
});
