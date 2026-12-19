import type { CatalogService } from '@bendyline/gezel-catalog';
import {
  type EnsureEvent,
  KnownEnsureError,
  createEnsureModelOrchestrator,
  parseQualifiedModelId,
} from '@bendyline/gezel-inference/internal/models/ensure';
import { ReadOnlyModelError } from '@bendyline/gezel-inference/internal/models/storage-roots';
import type { LlamaCppModelManager } from '@bendyline/gezel-inference/internal/providers/llama-cpp/index';
import type { MlxModelManager } from '@bendyline/gezel-inference/internal/providers/mlx/index';
import { describe, expect, it, vi } from 'vitest';

/**
 * Build a tiny stub catalog that responds to chat-model lookups from a
 * map. Any unknown id returns null (matches the real catalog's miss path).
 */
function stubCatalog(
  entries: Record<string, { llamaCpp?: unknown; mlx?: unknown; ds4?: unknown }>,
): CatalogService {
  return {
    get: async (kind: string, id: string) => {
      if (kind !== 'chat-model') return null;
      const manifest = entries[id];
      if (!manifest) return null;
      return {
        manifest: { kind: 'chat-model', id, ...manifest },
      } as unknown as Awaited<ReturnType<CatalogService['get']>>;
    },
  } as unknown as CatalogService;
}

interface FakeInstall {
  events: EnsureEvent[];
}

function stubLlamaCpp(opts: {
  installed?: Set<string>;
  installs?: Record<string, FakeInstall>;
}): LlamaCppModelManager {
  return {
    async resolveModel(id: string) {
      return opts.installed?.has(id) ? ({ id } as unknown as null) : null;
    },
    install: async function* (id: string) {
      const plan = opts.installs?.[id];
      if (!plan) {
        yield { type: 'error', error: `no plan for ${id}` };
        return;
      }
      for (const e of plan.events) yield e;
    },
  } as unknown as LlamaCppModelManager;
}

function stubMlx(opts: {
  installed?: Set<string>;
  installs?: Record<string, FakeInstall>;
}): MlxModelManager {
  return {
    async resolveModel(id: string) {
      return opts.installed?.has(id) ? ({ id } as unknown as null) : null;
    },
    install: async function* (id: string) {
      const plan = opts.installs?.[id];
      if (!plan) {
        yield { type: 'error', error: `no plan for ${id}` };
        return;
      }
      for (const e of plan.events) yield e;
    },
  } as unknown as MlxModelManager;
}

function makeOrchestrator(opts: {
  llamaCpp?: Parameters<typeof stubLlamaCpp>[0];
  ds4?: Parameters<typeof stubLlamaCpp>[0];
  mlx?: Parameters<typeof stubMlx>[0];
  catalog?: Parameters<typeof stubCatalog>[0];
  onInstallStart?: (info: { backend: 'llama-cpp' | 'mlx' | 'ds4'; catalogId: string }) => void;
  llamaBackend?: string;
}) {
  return createEnsureModelOrchestrator({
    llamaCpp: stubLlamaCpp(opts.llamaCpp ?? {}),
    ds4: stubLlamaCpp(opts.ds4 ?? {}),
    mlx: stubMlx(opts.mlx ?? {}),
    catalog: stubCatalog(opts.catalog ?? {}),
    ...(opts.onInstallStart ? { onInstallStart: opts.onInstallStart } : {}),
    resolveLlamaBackend: () => opts.llamaBackend,
  });
}

describe('parseQualifiedModelId', () => {
  it('parses a backend-qualified id', () => {
    expect(parseQualifiedModelId('llama-cpp:qwen3-4b')).toEqual({
      backend: 'llama-cpp',
      catalogId: 'qwen3-4b',
    });
    expect(parseQualifiedModelId('mlx:gemma-2b')).toEqual({
      backend: 'mlx',
      catalogId: 'gemma-2b',
    });
    expect(parseQualifiedModelId('ds4:glm-5.2-754b-q2')).toEqual({
      backend: 'ds4',
      catalogId: 'glm-5.2-754b-q2',
    });
  });

  it('returns null for a bare id', () => {
    expect(parseQualifiedModelId('qwen3-4b')).toBeNull();
  });

  it('returns null for an unsupported backend', () => {
    expect(parseQualifiedModelId('ollama:llama3')).toBeNull();
  });

  it('returns null when the catalog id is missing', () => {
    expect(parseQualifiedModelId('llama-cpp:')).toBeNull();
    expect(parseQualifiedModelId('llama-cpp: ')).toBeNull();
  });
});

describe('EnsureModelOrchestrator — validation', () => {
  it('throws ambiguous_model on a bare id', async () => {
    const o = await makeOrchestrator({});
    await expect(o.ensure('qwen3-4b')).rejects.toBeInstanceOf(KnownEnsureError);
    await o
      .ensure('qwen3-4b')
      .catch((e) => expect((e as KnownEnsureError).code).toBe('ambiguous_model'));
  });

  it('throws unknown_model when the catalog has no entry', async () => {
    const o = await makeOrchestrator({});
    await expect(o.ensure('llama-cpp:no-such-model')).rejects.toMatchObject({
      code: 'unknown_model',
    });
  });

  it('throws no_source_for_backend when the catalog entry has no source for the requested backend', async () => {
    const o = await makeOrchestrator({
      catalog: { 'mlx-only-model': { mlx: { url: 'fake' } } }, // no llamaCpp block
    });
    await expect(o.ensure('llama-cpp:mlx-only-model')).rejects.toMatchObject({
      code: 'no_source_for_backend',
    });
  });

  it('refuses a llama.cpp source that excludes the running backend, before any job', async () => {
    const nvfp4 = {
      llamaCpp: { url: 'x', excludeBackends: ['metal'], excludeReason: 'No NVFP4 kernels.' },
    };
    const o = await makeOrchestrator({ catalog: { nvfp4 }, llamaBackend: 'metal' });
    await expect(o.ensure('llama-cpp:nvfp4')).rejects.toMatchObject({
      code: 'no_source_for_backend',
      message: expect.stringContaining('Apple Metal llama.cpp engine: No NVFP4 kernels.'),
    });
    const onCuda = await makeOrchestrator({
      catalog: { nvfp4 },
      llamaCpp: { installed: new Set(['nvfp4']) },
      llamaBackend: 'cuda',
    });
    await expect(onCuda.ensure('llama-cpp:nvfp4')).resolves.toMatchObject({ status: 'ready' });
    const unknown = await makeOrchestrator({
      catalog: { nvfp4 },
      llamaCpp: { installed: new Set(['nvfp4']) },
    });
    await expect(unknown.ensure('llama-cpp:nvfp4')).resolves.toMatchObject({ status: 'ready' });
  });
});

describe('EnsureModelOrchestrator — ready path', () => {
  it('returns ready when the model is already installed', async () => {
    const o = await makeOrchestrator({
      catalog: { 'already-installed': { llamaCpp: { url: 'x' } } },
      llamaCpp: { installed: new Set(['already-installed']) },
    });
    const result = await o.ensure('llama-cpp:already-installed');
    expect(result).toEqual({ status: 'ready', modelId: 'llama-cpp:already-installed' });
  });

  it('returns ready for an installed ds4-only model', async () => {
    const o = await makeOrchestrator({
      catalog: { 'ds4-ready': { ds4: { url: 'x' } } },
      ds4: { installed: new Set(['ds4-ready']) },
    });
    await expect(o.ensure('ds4:ds4-ready')).resolves.toEqual({
      status: 'ready',
      modelId: 'ds4:ds4-ready',
    });
  });
});

describe('EnsureModelOrchestrator — onInstallStart hook', () => {
  it('fires with backend + catalogId when a fresh job starts', async () => {
    const calls: Array<{ backend: string; catalogId: string }> = [];
    const o = await makeOrchestrator({
      catalog: { 'fresh-mlx': { mlx: { url: 'x' } } },
      mlx: { installs: { 'fresh-mlx': { events: [{ type: 'done', jobId: '', modelId: '' }] } } },
      onInstallStart: (info) => calls.push(info),
    });
    await o.ensure('mlx:fresh-mlx');
    expect(calls).toEqual([{ backend: 'mlx', catalogId: 'fresh-mlx' }]);
  });

  it('does not fire when the model is already installed', async () => {
    const calls: unknown[] = [];
    const o = await makeOrchestrator({
      catalog: { 'have-it': { mlx: { url: 'x' } } },
      mlx: { installed: new Set(['have-it']) },
      onInstallStart: (info) => calls.push(info),
    });
    await o.ensure('mlx:have-it');
    expect(calls).toHaveLength(0);
  });

  it('does not fire a second time when a concurrent ensure coalesces into the running job', async () => {
    const calls: unknown[] = [];
    const gate = new Promise<void>((r) => setTimeout(r, 40));
    const mlx = {
      async resolveModel() {
        return null;
      },
      install: async function* (): AsyncIterable<EnsureEvent> {
        yield { type: 'progress', bytesWritten: 0, totalBytes: 100, jobId: '', modelId: '' };
        await gate;
        yield { type: 'done', jobId: '', modelId: '' };
      },
    } as unknown as MlxModelManager;
    const o = await createEnsureModelOrchestrator({
      llamaCpp: stubLlamaCpp({}),
      ds4: stubLlamaCpp({}),
      mlx,
      catalog: stubCatalog({ 'fresh-mlx': { mlx: { url: 'x' } } }),
      onInstallStart: (info) => calls.push(info),
    });
    const [a, b] = await Promise.all([o.ensure('mlx:fresh-mlx'), o.ensure('mlx:fresh-mlx')]);
    expect(a.jobId).toBe(b.jobId);
    expect(calls).toHaveLength(1);
  });

  it('a throwing hook does not abort the install job', async () => {
    const o = await makeOrchestrator({
      catalog: { 'fresh-mlx': { mlx: { url: 'x' } } },
      mlx: { installs: { 'fresh-mlx': { events: [{ type: 'done', jobId: '', modelId: '' }] } } },
      onInstallStart: () => {
        throw new Error('boom');
      },
    });
    const result = await o.ensure('mlx:fresh-mlx');
    expect(result.status).toBe('downloading');
    await new Promise((r) => setTimeout(r, 30));
    expect(o.getJob(result.jobId!)?.status).toBe('done');
  });
});

describe('EnsureModelOrchestrator — job lifecycle', () => {
  it('starts a job for a not-installed model and surfaces a jobId', async () => {
    const o = await makeOrchestrator({
      catalog: { 'fresh-model': { llamaCpp: { url: 'x' } } },
      llamaCpp: {
        installs: {
          'fresh-model': {
            events: [
              { type: 'progress', bytesWritten: 0, totalBytes: 100, jobId: '', modelId: '' },
              { type: 'done', jobId: '', modelId: '' },
            ],
          },
        },
      },
    });
    const result = await o.ensure('llama-cpp:fresh-model');
    expect(result.status).toBe('downloading');
    expect(result.jobId).toBeTruthy();
    expect(result.modelId).toBe('llama-cpp:fresh-model');

    // Wait for the async install loop to drain.
    await new Promise((r) => setTimeout(r, 30));
    const snap = o.getJob(result.jobId!);
    expect(snap?.status).toBe('done');
    expect(snap?.events.some((e) => e.type === 'done')).toBe(true);
    expect(snap?.events.some((e) => e.type === 'progress')).toBe(true);
  });

  it('starts ds4 installs through the ds4 model manager', async () => {
    const o = await makeOrchestrator({
      catalog: { 'ds4-download': { ds4: { url: 'x' } } },
      ds4: {
        installs: {
          'ds4-download': {
            events: [{ type: 'done', jobId: '', modelId: '' }],
          },
        },
      },
    });
    const result = await o.ensure('ds4:ds4-download');
    expect(result).toMatchObject({ status: 'downloading', modelId: 'ds4:ds4-download' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(o.getJob(result.jobId!)?.status).toBe('done');
  });

  it('coalesces concurrent ensure calls for the same model into one job', async () => {
    // Gated install: the iterable yields `progress`, then awaits a
    // promise that the test resolves at the end. While the install is
    // paused, the per-model slot stays claimed, so a second `ensure`
    // call observes the in-flight job and gets back the SAME jobId.
    let releaseInstall: () => void = () => {};
    const installGate = new Promise<void>((r) => {
      releaseInstall = r;
    });
    const llamaCpp = {
      async resolveModel(): Promise<null> {
        return null;
      },
      install: async function* (): AsyncIterable<EnsureEvent> {
        yield { type: 'progress', bytesWritten: 0, totalBytes: 100, jobId: '', modelId: '' };
        await installGate;
        yield { type: 'done', jobId: '', modelId: '' };
      },
    } as unknown as LlamaCppModelManager;
    const o = await createEnsureModelOrchestrator({
      llamaCpp,
      ds4: stubLlamaCpp({}),
      mlx: stubMlx({}),
      catalog: stubCatalog({ 'slow-model': { llamaCpp: { url: 'x' } } }),
    });

    const a = await o.ensure('llama-cpp:slow-model');
    const b = await o.ensure('llama-cpp:slow-model');
    expect(a.jobId).toBeTruthy();
    expect(a.jobId).toBe(b.jobId);

    // Release the install loop so the background worker can complete
    // and vitest's test runner doesn't hang on the dangling promise.
    releaseInstall();
    await new Promise((r) => setTimeout(r, 30));
  });

  it('a subscriber receives both replayed history and live events', async () => {
    const o = await makeOrchestrator({
      catalog: { 'replay-model': { llamaCpp: { url: 'x' } } },
      llamaCpp: {
        installs: {
          'replay-model': {
            events: [
              { type: 'progress', bytesWritten: 10, totalBytes: 100, jobId: '', modelId: '' },
              { type: 'progress', bytesWritten: 50, totalBytes: 100, jobId: '', modelId: '' },
              { type: 'done', jobId: '', modelId: '' },
            ],
          },
        },
      },
    });
    const result = await o.ensure('llama-cpp:replay-model');
    // Subscribe AFTER the install loop has had time to drain — every
    // event lands in `events[]` and is replayed.
    await new Promise((r) => setTimeout(r, 30));
    const received: EnsureEvent[] = [];
    o.subscribeJob(result.jobId!, (e) => received.push(e));
    expect(received.length).toBeGreaterThanOrEqual(3);
    expect(received[received.length - 1]?.type).toBe('done');
  });

  it('terminal error event flips job status to error', async () => {
    const o = await makeOrchestrator({
      catalog: { 'bad-model': { llamaCpp: { url: 'x' } } },
      llamaCpp: {
        installs: {
          'bad-model': {
            events: [{ type: 'error', error: 'sha mismatch', jobId: '', modelId: '' }],
          },
        },
      },
    });
    const result = await o.ensure('llama-cpp:bad-model');
    await new Promise((r) => setTimeout(r, 30));
    const snap = o.getJob(result.jobId!);
    expect(snap?.status).toBe('error');
  });

  it('after the job completes the per-model slot is freed and a new ensure starts a fresh job', async () => {
    const o = await makeOrchestrator({
      catalog: { 'rerun-model': { llamaCpp: { url: 'x' } } },
      llamaCpp: {
        installs: {
          'rerun-model': {
            events: [{ type: 'error', error: 'transient', jobId: '', modelId: '' }],
          },
        },
      },
    });
    const first = await o.ensure('llama-cpp:rerun-model');
    await new Promise((r) => setTimeout(r, 30));
    const second = await o.ensure('llama-cpp:rerun-model');
    expect(second.jobId).not.toBe(first.jobId);
  });
});

describe('EnsureModelOrchestrator — managing what is here', () => {
  /** A manager whose install yields one event and then waits. */
  function heldManager(state: { installed?: string[]; incomplete?: object[]; shared?: string[] }) {
    const deleted: string[] = [];
    let unwound = 0;
    const active = new Map<string, object>();
    const manager = {
      resolveModel: async (id: string) =>
        state.installed?.includes(id) || state.shared?.includes(id) ? { id } : null,
      listInstalled: async () =>
        [...(state.installed ?? []), ...(state.shared ?? [])].map((id) => ({
          id,
          approxSizeBytes: 100,
          quantization: 'Q4_K_M',
          readOnly: state.shared?.includes(id) ?? false,
        })),
      listIncomplete: async () => state.incomplete ?? [],
      getActiveInstalls: () => [...active.values()],
      delete: async (id: string) => {
        if (state.shared?.includes(id)) throw new ReadOnlyModelError(id);
        deleted.push(id);
      },
      install: async function* (id: string) {
        active.set(id, { catalogId: id, bytesWritten: 40, totalBytes: 100, phase: 'downloading' });
        try {
          for (;;) {
            yield { type: 'progress', bytesWritten: 40, totalBytes: 100 };
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
        } finally {
          unwound += 1;
          active.delete(id);
        }
      },
    } as unknown as LlamaCppModelManager;
    return { manager, deleted, unwound: () => unwound };
  }
  const build = (held: ReturnType<typeof heldManager>) => {
    const none = heldManager({});
    return createEnsureModelOrchestrator({
      llamaCpp: held.manager,
      ds4: none.manager,
      mlx: none.manager as unknown as MlxModelManager,
      catalog: stubCatalog({ big: { llamaCpp: { url: 'x' } } }),
    });
  };

  it('cancels a job, unwinds the install and tells whoever watches', async () => {
    const held = heldManager({});
    const o = await build(held);
    const { jobId } = await o.ensure('llama-cpp:big');
    const seen: EnsureEvent[] = [];
    o.subscribeJob(jobId!, (event) => seen.push(event));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(await o.downloads()).toEqual([
      {
        modelId: 'llama-cpp:big',
        state: 'downloading',
        bytesWritten: 40,
        totalBytes: 100,
        jobId,
      },
    ]);
    expect(o.cancel(jobId!)).toBe(true);
    await vi.waitFor(() => expect(o.getJob(jobId!)?.status).toBe('error'));
    expect(seen.at(-1)).toMatchObject({ type: 'error', error: 'install cancelled' });
    expect(held.unwound()).toBe(1);
    expect(o.cancel(jobId!)).toBe(false);
    expect(await o.downloads()).toEqual([]);
  });

  it('lists what a cut-off download left as paused, when it can continue', async () => {
    const o = await build(
      heldManager({
        incomplete: [
          { id: 'big', bytes: 70, resumable: true },
          { id: 'gone-from-catalog', bytes: 5, resumable: false },
        ],
      }),
    );
    expect(await o.downloads()).toEqual([
      { modelId: 'llama-cpp:big', state: 'paused', bytesWritten: 70 },
    ]);
  });

  it('says what each installed model takes, and which it only reads', async () => {
    const o = await build(heldManager({ installed: ['mine'], shared: ['theirs'] }));
    expect(await o.installed()).toEqual([
      { modelId: 'llama-cpp:mine', sizeBytes: 100, quantization: 'Q4_K_M', shared: false },
      { modelId: 'llama-cpp:theirs', sizeBytes: 100, quantization: 'Q4_K_M', shared: true },
    ]);
  });

  it('removes a model and a paused download, and stops a running one first', async () => {
    const held = heldManager({
      installed: ['mine'],
      incomplete: [{ id: 'half', bytes: 1, resumable: true }],
    });
    const o = await build(held);
    await o.remove('llama-cpp:mine');
    await o.remove('llama-cpp:half');
    expect(held.deleted).toEqual(['mine', 'half']);
    await o.ensure('llama-cpp:big');
    // Stopped before anything reached the disk. It is gone, so that is no error.
    await o.remove('llama-cpp:big');
    expect(held.unwound()).toBe(1);
    expect(await o.downloads()).not.toContainEqual(
      expect.objectContaining({ modelId: 'llama-cpp:big' }),
    );
  });

  it('refuses a model of another store, and one that is not here', async () => {
    const held = heldManager({ shared: ['theirs'] });
    const o = await build(held);
    await expect(o.remove('llama-cpp:theirs')).rejects.toMatchObject({ code: 'shared_model' });
    await expect(o.remove('llama-cpp:nothing')).rejects.toMatchObject({ code: 'unknown_model' });
    await expect(o.remove('nothing')).rejects.toMatchObject({ code: 'ambiguous_model' });
    expect(held.deleted).toEqual([]);
  });
});
