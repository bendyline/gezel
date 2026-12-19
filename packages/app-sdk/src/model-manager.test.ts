import { describe, expect, it, vi } from 'vitest';
import { GezelApp } from './client.js';
import {
  createHttpModelManager,
  createModelManager,
  describeModel,
  selectModel,
} from './model-manager.js';
import type { ModelListEntry } from './types.js';
const model: ModelListEntry = {
  id: 'llama-cpp:fixture',
  object: 'model',
  created: 0,
  owned_by: 'llama-cpp',
};

describe('embedding model management', () => {
  it('keeps inspection read-only and requires explicit download permission', async () => {
    const prepare = vi.fn(async () => model.id);
    const manager = createModelManager({
      cancellation: 'download',
      list: async () => [{ ...model, availability: 'download-required' }],
      prepare,
    });
    await manager.list();
    await manager.inspect(model.id);
    await expect(manager.prepare(model.id)).rejects.toMatchObject({
      code: 'model_download_required',
    });
    expect(prepare).not.toHaveBeenCalled();
    await manager.close();
  });
  it('rechecks readiness and tolerates throwing progress observers', async () => {
    let ready = false;
    const manager = createModelManager({
      cancellation: 'download',
      list: async () => [{ ...model, availability: ready ? 'available' : 'download-required' }],
      prepare: async (_id, options) => {
        options.onProgress?.({ phase: 'preparing', message: 'working' });
        ready = true;
        return model.id;
      },
    });
    await expect(
      manager.prepare(model.id, {
        allowDownload: true,
        onProgress() {
          throw new Error('observer');
        },
      }),
    ).resolves.toMatchObject({ availability: 'available' });
    await manager.close();
  });
  it('does not accept a lying preparation result', async () => {
    const manager = createModelManager({
      cancellation: 'download',
      list: async () => [],
      prepare: async () => model.id,
    });
    await expect(manager.prepare(model.id, { allowDownload: true })).rejects.toMatchObject({
      code: 'model_not_ready',
    });
    await manager.close();
  });
  it('requires explicit fallback when a stored selection disappears', () => {
    const models = [describeModel(model)];
    expect(selectModel(models, { preferredId: 'deleted' })).toBeNull();
    expect(selectModel(models, { preferredId: 'deleted', fallback: 'first-ready' })?.id).toBe(
      model.id,
    );
    expect(models[0]?.locality).toBe('unknown');
  });
  it('provides a watch readiness barrier and awaited disposal', async () => {
    const list = vi.fn(async () => [model]);
    const manager = createModelManager({
      cancellation: 'download',
      list,
      prepare: async () => model.id,
    });
    const listener = vi.fn();
    const watch = manager.watch(listener, { intervalMs: 100 });
    await watch.ready;
    await watch.dispose();
    expect(listener).toHaveBeenCalledOnce();
    await manager.close();
    await expect(manager.list()).rejects.toMatchObject({ code: 'closed' });
  });
  it.each([
    '',
    'data: {bad}\n\n',
    'data: {"type":"done","jobId":"other","modelId":"llama-cpp:fixture"}\n\n',
  ])('rejects malformed/truncated or cross-job ensure streams: %s', async (data) => {
    const app = new GezelApp({
      baseUrl: 'http://fixture',
      token: 'fixture',
      fetch: async () => new Response(data),
    });
    await expect(
      (async () => {
        for await (const _ of app.streamEnsureEvents('job')) {
        }
      })(),
    ).rejects.toMatchObject({ code: data ? 'invalid_response' : 'incomplete_stream' });
  });
  it('validates HTTP model and preparation boundaries', async () => {
    const app = new GezelApp({
      baseUrl: 'http://fixture',
      token: 'fixture',
      fetch: async () => Response.json({ status: 'downloading', model_id: model.id }),
    });
    await expect(app.ensureModel({ model: model.id })).rejects.toMatchObject({
      code: 'invalid_response',
    });
    await expect(app.models()).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('never interprets an HTTP stream EOF as preparation success', async () => {
    const manager = createHttpModelManager({
      models: async () => ({ object: 'list', data: [] }),
      ensureModel: async () => ({ status: 'downloading', model_id: model.id, job_id: 'job' }),
      streamEnsureEvents: async function* () {},
    });
    await expect(manager.prepare(model.id, { allowDownload: true })).rejects.toMatchObject({
      code: 'incomplete_stream',
    });
    expect(manager.cancellation).toBe('observation');
    await manager.close();
  });
  it('reports install-wide bytes when concurrent files report their own', async () => {
    let ready = false;
    const fileProgress = (bytesWritten: number, bytesWrittenAll: number) => ({
      type: 'progress' as const,
      jobId: 'job',
      modelId: model.id,
      bytesWritten,
      totalBytes: 100,
      bytesWrittenAll,
      totalBytesAll: 700,
    });
    const manager = createHttpModelManager({
      models: async () => ({
        object: 'list',
        data: [{ ...model, availability: ready ? 'available' : 'download-required' }],
      }),
      ensureModel: async () => ({ status: 'downloading', model_id: model.id, job_id: 'job' }),
      streamEnsureEvents: async function* () {
        yield fileProgress(60, 70);
        yield fileProgress(20, 80);
        ready = true;
        yield { type: 'done' as const, jobId: 'job', modelId: model.id };
      },
    });
    const onProgress = vi.fn();
    await manager.prepare(model.id, { allowDownload: true, onProgress });
    expect(onProgress.mock.calls.map(([event]) => [event.bytesWritten, event.totalBytes])).toEqual([
      [70, 700],
      [80, 700],
    ]);
    await manager.close();
  });
});

it('prepares several models at once only where the adapter can, and never one twice', async () => {
  const finish: Array<() => void> = [];
  let ready = false;
  const adapter = {
    cancellation: 'observation' as const,
    list: async () =>
      ['a', 'b'].map((id) => ({
        ...model,
        id,
        availability: ready ? ('available' as const) : ('download-required' as const),
      })),
    prepare: (id: string) => new Promise<string>((resolve) => finish.push(() => resolve(id))),
  };
  for (const preparesSeveral of [false, true]) {
    ready = false;
    finish.length = 0;
    const manager = createModelManager({ ...adapter, preparesSeveral });
    const options = { allowDownload: true };
    const first = manager.prepare('a', options);
    const second = manager.prepare('b', options);
    void second.catch(() => {});
    await expect(manager.prepare('a', options)).rejects.toMatchObject({ code: 'busy' });
    await vi.waitFor(() => expect(finish).toHaveLength(preparesSeveral ? 2 : 1));
    ready = true;
    for (const end of finish) end();
    await first;
    if (preparesSeveral) await expect(second).resolves.toMatchObject({ id: 'b' });
    else await expect(second).rejects.toMatchObject({ code: 'busy' });
    await manager.close();
  }
});
