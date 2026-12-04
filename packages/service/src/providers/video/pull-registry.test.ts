import type { CatalogService } from '@bendyline/gezel-catalog';
import { expect, it, vi } from 'vitest';
import type { VideoProviderManager } from './manager.js';
import { VideoModelPullRegistry } from './pull-registry.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('joins concurrent starts and keeps the replacement cancellable when the old generator closes', async () => {
  const catalogReady = deferred();
  const finish = deferred();
  const cleanup = deferred();
  const cleaned = deferred();
  const signals: AbortSignal[] = [];
  const get = vi.fn(async () => {
    await catalogReady.promise;
    return { manifest: { kind: 'video-model', source: { approxSizeBytes: 100 } } };
  });
  const provider = {
    async *pullModel(id: string, signal: AbortSignal) {
      signals.push(signal);
      if (signals.length === 1) {
        try {
          await finish.promise;
          yield { type: 'done' as const, id };
        } finally {
          await cleanup.promise;
          cleaned.resolve();
        }
      } else {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        yield { type: 'error' as const, error: 'aborted' };
      }
    },
  };
  const registry = new VideoModelPullRegistry({
    catalog: { get } as unknown as CatalogService,
    videoProvider: { current: async () => provider } as unknown as VideoProviderManager,
  });
  const starts = [registry.start('clip'), registry.start('clip')];
  catalogReady.resolve();
  expect((await Promise.all(starts)).map((r) => r.alreadyRunning)).toEqual([false, true]);
  expect(get).toHaveBeenCalledTimes(1);
  expect(signals).toHaveLength(1);

  finish.resolve();
  await vi.waitFor(() => expect(registry.get('clip')?.finished).toBe(true));
  expect((await registry.start('clip')).alreadyRunning).toBe(false);
  cleanup.resolve();
  await cleaned.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(registry.cancel('clip')).toBe(true);
  expect(signals[1]?.aborted).toBe(true);
  await vi.waitFor(() => expect(registry.get('clip')?.error).toBe('aborted'));
});
