import { describe, expect, it } from 'vitest';
import type { NativeEngineSupervisor } from '../native/supervisor.js';
import { MlxCacheAdapter } from './cache-adapter.js';
import { MlxProvider } from './provider.js';

/**
 * A turn is the engine's active request from the moment it is admitted
 * (`withEngineTurn`). `yieldForWaitingCapacity` waits for the engine to go
 * idle before releasing it to a model that is waiting for memory, so a
 * request made from inside a turn must never call it: the turn would wait for
 * itself.
 *
 * Wild-caught 2026-12-04: a one-shot with a system message and no tools warms
 * its prefix before its first request. With another daemon's model waiting
 * for memory, that warm sat in the yield for five minutes, the one-shot never
 * reached the engine, and the waiting model could not load either. Memory
 * extraction, session summaries, lessons and compaction are all one-shots of
 * that shape.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function completionResponse(): Response {
  return new Response(
    [
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Ready.' }, finish_reason: 'stop' }] })}`,
      '',
      'data: [DONE]',
      '',
    ].join('\n'),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

/**
 * The supervisor's capacity contract, as `NativeEngineSupervisor` keeps it:
 * `withRequest` counts the turn as active, and a yield with a release
 * requested waits for the engine to go idle (bounded here to half a second,
 * where the real one gives up after five minutes).
 */
function capacitySupervisor(releaseRequested: () => boolean) {
  let active = 0;
  /** How many turns were active at each yield call. */
  const yields: number[] = [];
  /** Turns the supervisor was asked to count. */
  const counted = { turns: 0 };
  const supervisor = {
    coordinatesCapacity: true,
    withRequest: async <T>(run: () => Promise<T>): Promise<T> => {
      counted.turns++;
      active++;
      try {
        return await run();
      } finally {
        active--;
      }
    },
    yieldForWaitingCapacity: async (signal?: AbortSignal) => {
      yields.push(active);
      if (!releaseRequested()) return;
      const started = Date.now();
      while (active > 0) {
        signal?.throwIfAborted();
        if (Date.now() - started > 500) {
          throw new Error('Engine is busy serving requests while another model waits for memory.');
        }
        await sleep(5);
      }
    },
    ensureRunning: async () => ({ baseUrl: 'http://mlx.test' }),
    markUsed: () => {},
  } as unknown as NativeEngineSupervisor;
  return { supervisor, yields, counted };
}

/** A provider wired the way `local-engine-runtime` wires it, over a recording fetch. */
function providerWithAdapter(releaseRequested: () => boolean) {
  const { supervisor, yields, counted } = capacitySupervisor(releaseRequested);
  const requests: string[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    return path === '/v1/cache/warm'
      ? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      : completionResponse();
  }) as typeof fetch;
  const provider = new MlxProvider({ supervisor, fetchImpl });
  provider.setCacheAdapter(
    new MlxCacheAdapter({
      resolveBaseUrl: async () => 'http://mlx.test',
      fetchImpl,
      runExclusive: (label, work) => provider.runExclusiveEngineRequest(label, work),
    }),
  );
  return { provider, yields, requests, counted };
}

describe('MLX requests made from inside a turn', () => {
  it('lets a one-shot warm its prefix and answer while another model waits for memory', async () => {
    const { provider, yields, requests } = providerWithAdapter(() => true);
    // A one-shot: a system message and no tools, so the prefix is warmed.
    const session = await provider.createSession({ systemMessage: 'You answer one prompt.' });

    await expect(session.sendAndWait('hello', { timeoutMs: 5_000 })).resolves.toContain('Ready.');
    expect(requests).toEqual(['/v1/cache/warm', '/v1/chat/completions']);
    // Nothing inside the turn asked the engine to go idle first.
    expect(yields.filter((active) => active > 0)).toEqual([]);
    await session.disconnect();
  });

  it('skips the yield for any exclusive request a turn makes, flagged or not', async () => {
    const { provider, yields, counted } = providerWithAdapter(() => true);
    await provider.withEngineTurn(async () => {
      const release = await provider.acquireExclusiveEngineRequest('helper');
      release();
      await provider.runExclusiveEngineRequest('warm', async () => {});
      // A housekeeping turn inside this one rides on the same guard.
      await provider.withEngineTurn(async () => {
        await provider.runExclusiveEngineRequest('nested-warm', async () => {});
      });
    });
    expect(yields).toEqual([]);
    expect(counted.turns).toBe(1);
  });

  it('still yields for work that belongs to no turn', async () => {
    // A warm from the cache controller is fresh work: it gives way to the
    // waiting model, as it always has.
    const { provider, yields } = providerWithAdapter(() => true);
    await provider.runExclusiveEngineRequest('cache-warm:session', async () => {});
    expect(yields).toEqual([0]);
  });

  it('does not carry a finished turn’s protection into work that outlives it', async () => {
    // Work a turn starts and does not wait for keeps the turn's async context.
    // Once the turn is over it is fresh work again, and gives way like any other.
    const { provider, yields } = providerWithAdapter(() => true);
    let open = () => {};
    const afterTheTurn = new Promise<void>((resolve) => {
      open = resolve;
    });
    let detached: Promise<void> = Promise.resolve();
    await provider.withEngineTurn(async () => {
      detached = afterTheTurn.then(() =>
        provider.runExclusiveEngineRequest('late-warm', async () => {}),
      );
    });
    open();
    await detached;
    expect(yields).toEqual([0]);
  });

  it('gives a turn started from a finished turn’s context its own capacity guard', async () => {
    const { provider, yields, counted } = providerWithAdapter(() => false);
    let open = () => {};
    const afterTheTurn = new Promise<void>((resolve) => {
      open = resolve;
    });
    let detached: Promise<void> = Promise.resolve();
    let insideSecond = false;
    await provider.withEngineTurn(async () => {
      detached = afterTheTurn.then(() =>
        provider.withEngineTurn(async () => {
          // Counted by the supervisor again, so its own requests are protected.
          const release = await provider.acquireExclusiveEngineRequest('helper');
          release();
          insideSecond = true;
        }),
      );
    });
    open();
    await detached;
    expect(insideSecond).toBe(true);
    // Not waved through as "nested" in a turn that had already ended.
    expect(counted.turns).toBe(2);
    expect(yields).toEqual([]);
  });
});
