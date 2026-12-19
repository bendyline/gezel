import type { GezelClient } from '@bendyline/gezel-client/node';
import { describe, expect, it, vi } from 'vitest';
import type { GezelApp } from './client.js';
import { ensureModel, resolveEngine } from './ensure-model.js';
import type { EnsureProgressEvent } from './host-types.js';

describe('resolveEngine', () => {
  it('respects an explicit engine', () => {
    expect(resolveEngine('ds4', 'darwin', 'arm64')).toBe('ds4');
  });

  it('defaults to MLX only on Apple Silicon', () => {
    expect(resolveEngine('auto', 'darwin', 'arm64')).toBe('mlx');
    expect(resolveEngine(undefined, 'darwin', 'x64')).toBe('llama-cpp');
    expect(resolveEngine(undefined, 'linux', 'arm64')).toBe('llama-cpp');
  });
});

describe('ensureModel', () => {
  it('reuses an installed model without changing a user-owned daemon', async () => {
    const updateConfig = vi.fn();
    const client = {
      getNativeEngineStatus: vi.fn().mockRejectedValue(new Error('old daemon')),
      listLlamaCppModels: vi.fn().mockResolvedValue({ models: [{ id: 'ready-model' }] }),
      updateConfig,
    } as unknown as GezelClient;
    const app = { ensureModel: vi.fn() } as unknown as GezelApp;
    const events: EnsureProgressEvent[] = [];

    await expect(
      ensureModel(
        { client, app, owned: false, platform: 'linux', arch: 'x64' },
        { model: 'ready-model', onEvent: (event) => events.push(event) },
      ),
    ).resolves.toEqual({
      model: 'ready-model',
      chatModel: 'llama-cpp:ready-model',
      engine: 'llama-cpp',
      source: 'present',
      pinned: false,
    });
    expect(app.ensureModel).not.toHaveBeenCalled();
    expect(updateConfig).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        phase: 'ready',
        model: 'ready-model',
        engine: 'llama-cpp',
        source: 'present',
      },
    ]);
  });

  it('downloads missing engine and model bytes, then pins a hosted default', async () => {
    const ensureNativeEngine = vi.fn(async (_name, onEvent) => {
      onEvent({ type: 'progress', bytesWritten: 40, totalBytes: 100 });
    });
    const updateConfig = vi.fn().mockResolvedValue(undefined);
    const client = {
      getNativeEngineStatus: vi.fn().mockResolvedValue({
        pinned: true,
        llamaBackend: 'cuda',
        engines: [],
      }),
      ensureNativeEngine,
      listLlamaCppModels: vi
        .fn()
        .mockResolvedValueOnce({ models: [] })
        .mockResolvedValue({ models: [{ id: 'new-model' }] }),
      getConfig: vi.fn().mockResolvedValue({ defaultModel: { mlx: 'existing-mlx' } }),
      updateConfig,
    } as unknown as GezelClient;
    const app = {
      ensureModel: vi.fn().mockResolvedValue({
        status: 'downloading',
        model_id: 'llama-cpp:new-model',
        job_id: 'job-1',
      }),
      streamEnsureEvents: vi.fn(async function* () {
        yield {
          type: 'progress',
          jobId: 'job-1',
          modelId: 'llama-cpp:new-model',
          bytesWritten: 25,
          totalBytes: 200,
        };
        yield { type: 'done', jobId: 'job-1', modelId: 'llama-cpp:new-model' };
      }),
    } as unknown as GezelApp;
    const events: EnsureProgressEvent[] = [];

    await expect(
      ensureModel(
        { client, app, owned: true, platform: 'linux', arch: 'x64' },
        { model: 'new-model', onEvent: (event) => events.push(event) },
      ),
    ).resolves.toEqual({
      model: 'new-model',
      chatModel: 'llama-cpp:new-model',
      engine: 'llama-cpp',
      source: 'download',
      pinned: true,
    });
    expect(ensureNativeEngine).toHaveBeenCalledWith(
      'llama-server',
      expect.any(Function),
      'cuda',
      undefined,
    );
    expect(app.ensureModel).toHaveBeenCalledWith(
      { model: 'llama-cpp:new-model' },
      { signal: undefined },
    );
    expect(updateConfig).toHaveBeenCalledWith({
      provider: 'llama-cpp',
      defaultModel: { mlx: 'existing-mlx', 'llama-cpp': 'new-model' },
      firstRunCompleted: true,
    });
    // The engine may already be on disk, so nothing is called a download before bytes arrive.
    expect(events[0]).toEqual({
      phase: 'engine',
      engine: 'llama-server',
      message: 'preparing the llama-server engine',
    });
    expect(events).toContainEqual({
      phase: 'engine',
      engine: 'llama-server',
      message: 'downloading the llama-server engine',
      percent: 40,
    });
    expect(events).toContainEqual({
      phase: 'weights',
      message: 'downloading new-model',
      bytesWritten: 25,
      totalBytes: 200,
    });
    expect(events.at(-1)).toEqual({
      phase: 'ready',
      model: 'new-model',
      engine: 'llama-cpp',
      source: 'download',
    });
  });

  it('reports install-wide bytes while MLX downloads files concurrently', async () => {
    const client = {
      getNativeEngineStatus: vi.fn().mockRejectedValue(new Error('old daemon')),
      listMlxModels: vi
        .fn()
        .mockResolvedValueOnce({ models: [] })
        .mockResolvedValue({ models: [{ id: 'sharded' }] }),
    } as unknown as GezelClient;
    const fileProgress = (bytesWritten: number, bytesWrittenAll: number) => ({
      type: 'progress',
      jobId: 'job-1',
      modelId: 'mlx:sharded',
      bytesWritten,
      totalBytes: 100,
      bytesWrittenAll,
      totalBytesAll: 700,
    });
    const app = {
      ensureModel: vi.fn().mockResolvedValue({
        status: 'downloading',
        model_id: 'mlx:sharded',
        job_id: 'job-1',
      }),
      streamEnsureEvents: vi.fn(async function* () {
        // Two shards interleaved: their own percentages alternate 60% / 20%.
        yield fileProgress(60, 70);
        yield fileProgress(20, 80);
        yield { type: 'done', jobId: 'job-1', modelId: 'mlx:sharded' };
      }),
    } as unknown as GezelApp;
    const events: EnsureProgressEvent[] = [];

    await ensureModel(
      { client, app, owned: false, platform: 'darwin', arch: 'arm64' },
      { model: 'sharded', onEvent: (event) => events.push(event) },
    );

    expect(events.filter((event) => 'bytesWritten' in event)).toEqual([
      { phase: 'weights', message: 'downloading sharded', bytesWritten: 70, totalBytes: 700 },
      { phase: 'weights', message: 'downloading sharded', bytesWritten: 80, totalBytes: 700 },
    ]);
  });

  it('can prepare the engine without starting a model-weight download', async () => {
    const client = {
      getNativeEngineStatus: vi.fn().mockResolvedValue({
        pinned: true,
        llamaBackend: 'metal',
        engines: [],
      }),
      ensureNativeEngine: vi.fn().mockResolvedValue(undefined),
      listLlamaCppModels: vi.fn().mockResolvedValue({ models: [] }),
    } as unknown as GezelClient;
    const app = { ensureModel: vi.fn() } as unknown as GezelApp;

    await expect(
      ensureModel(
        { client, app, owned: true, platform: 'linux', arch: 'x64' },
        { model: 'new-model', allowWeightDownload: false },
      ),
    ).rejects.toMatchObject({ code: 'model_download_required' });

    expect(client.ensureNativeEngine).toHaveBeenCalledOnce();
    expect(app.ensureModel).not.toHaveBeenCalled();
  });
});

describe('preparation terminal guarantees', () => {
  function fixture() {
    const client = {
      getNativeEngineStatus: vi.fn(async () => ({ pinned: false })),
      listLlamaCppModels: vi.fn(async () => ({ models: [] })),
      getConfig: vi.fn(async () => ({})),
      updateConfig: vi.fn(),
    };
    const app = {
      ensureModel: vi.fn(async () => ({
        status: 'downloading',
        model_id: 'llama-cpp:fixture',
        job_id: 'job',
      })),
      streamEnsureEvents: vi.fn(async function* () {}),
    };
    return {
      client,
      app,
      deps: {
        client: client as unknown as GezelClient,
        app: app as unknown as GezelApp,
        owned: true,
        platform: 'linux' as const,
      },
    };
  }
  it('does not pin or report ready after a truncated stream', async () => {
    const { deps, client } = fixture();
    await expect(ensureModel(deps, { model: 'fixture' })).rejects.toMatchObject({
      code: 'incomplete_stream',
    });
    expect(client.updateConfig).not.toHaveBeenCalled();
  });
  it('does no work after pre-abort', async () => {
    const { deps, client, app } = fixture();
    await expect(
      ensureModel(deps, { model: 'fixture', signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.getNativeEngineStatus).not.toHaveBeenCalled();
    expect(app.ensureModel).not.toHaveBeenCalled();
  });
  it('propagates inventory errors instead of authorizing a download', async () => {
    const { deps, client, app } = fixture();
    client.listLlamaCppModels.mockRejectedValue(new Error('permission denied'));
    await expect(ensureModel(deps, { model: 'fixture' })).rejects.toThrow('permission denied');
    expect(app.ensureModel).not.toHaveBeenCalled();
  });
  it('passes cancellation to pending HTTP preparation and never pins', async () => {
    const { deps, client, app } = fixture();
    const controller = new AbortController();
    app.ensureModel.mockImplementation(
      async (_input?: unknown, options?: { signal?: AbortSignal }) => {
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        return { status: 'downloading', model_id: 'llama-cpp:fixture', job_id: 'job' };
      },
    );
    await expect(
      ensureModel(deps, { model: 'fixture', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.updateConfig).not.toHaveBeenCalled();
  });
});
