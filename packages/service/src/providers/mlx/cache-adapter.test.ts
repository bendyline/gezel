import {
  MlxCacheAdapter,
  gezelPrefixId,
} from '@bendyline/gezel-inference/internal/providers/mlx/cache-adapter';
import { describe, expect, it } from 'vitest';

function makeFetchSpy() {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    let body: unknown;
    if (init?.body) {
      try {
        body = JSON.parse(init.body as string);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url: String(url), method: init?.method ?? 'GET', body });
    return new Response(JSON.stringify({ warmed: true }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const TOOLS = [{ function: { name: 'write_file', parameters: { properties: { path: {} } } } }];

async function withStablePrefixFlag<T>(flag: string | undefined, run: () => Promise<T>) {
  const prev = process.env.GEZEL_MLX_STABLE_PREFIX;
  if (flag === undefined) delete process.env.GEZEL_MLX_STABLE_PREFIX;
  else process.env.GEZEL_MLX_STABLE_PREFIX = flag;
  try {
    return await run();
  } finally {
    if (prev === undefined) delete process.env.GEZEL_MLX_STABLE_PREFIX;
    else process.env.GEZEL_MLX_STABLE_PREFIX = prev;
  }
}

describe('MlxCacheAdapter — buildRequestExtras', () => {
  it('sends only the session id as cache_id, whatever was prepared', async () => {
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => null });
    expect(a.buildRequestExtras('sess-1')).toEqual({ cache_id: 'sess-1' });
    await a.prepareForSend('sess-2', 'STABLE SYSTEM', { gezel: 'IDENT', project: 'IDENT+P' });
    await a.prepareForSend('sess-3', 'BAND + task', undefined, TOOLS, 'BAND');
    expect(a.buildRequestExtras('sess-2')).toEqual({ cache_id: 'sess-2' });
    expect(a.buildRequestExtras('sess-3')).toEqual({ cache_id: 'sess-3' });
  });
});

describe('MlxCacheAdapter — no per-session eviction or inspection', () => {
  it('evict and reportUsage touch nothing on the engine', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });
    await a.evict(['s1', 's2']);
    expect(await a.reportUsage()).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('MlxCacheAdapter — prepareForSend', () => {
  it('warms a tool-less system prompt on first call', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });
    await a.prepareForSend('sess-1', 'system prompt');
    const warm = calls.find((c) => c.url.endsWith('/v1/cache/warm'));
    expect(warm?.method).toBe('POST');
    expect(warm?.body).toEqual({
      cache_id: gezelPrefixId('system prompt'),
      messages: [{ role: 'system', content: 'system prompt' }],
    });
  });

  it('does NOT fire a second warm for the same prefix in the same process', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });
    await a.prepareForSend('sess-1', 'shared prompt');
    await a.prepareForSend('sess-2', 'shared prompt');
    expect(calls.filter((c) => c.url.endsWith('/v1/cache/warm'))).toHaveLength(1);
  });

  it('joins concurrent warmers for the same prefix instead of submitting duplicate work', async () => {
    let releaseFetch = (): void => {};
    let markStarted = (): void => {};
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let fetchCalls = 0;
    const fetchImpl = (async () => {
      fetchCalls++;
      markStarted();
      await fetchGate;
      return new Response(JSON.stringify({ warmed: true }), { status: 200 });
    }) as typeof fetch;
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });

    const first = a.prepareForSend('sess-1', 'shared prompt');
    await fetchStarted;
    const second = a.prepareForSend('sess-2', 'shared prompt');
    await Promise.resolve();
    expect(fetchCalls).toBe(1);

    releaseFetch();
    await Promise.all([first, second]);
    expect(fetchCalls).toBe(1);
  });

  it('routes prefix warming through the exclusive engine gate', async () => {
    const { fetchImpl } = makeFetchSpy();
    const labels: string[] = [];
    const a = new MlxCacheAdapter({
      resolveBaseUrl: async () => 'http://127.0.0.1:0',
      fetchImpl,
      runExclusive: async (label, work) => {
        labels.push(label);
        return work();
      },
    });
    await a.prepareForSend('sess-1', 'system prompt');
    expect(labels).toEqual([`cache-prefix:${gezelPrefixId('system prompt')}`]);
  });

  it('no-ops when systemPrompt is undefined', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });
    await a.prepareForSend('sess-1', undefined);
    expect(calls).toHaveLength(0);
  });

  it('never warms a layered or shared-band prompt', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:0', fetchImpl });
    await a.prepareForSend('sess-1', 'STABLE', { gezel: 'IDENT', project: 'IDENT+P' });
    await a.prepareForSend('sess-2', 'BAND + task', undefined, [], 'BAND');
    expect(calls).toHaveLength(0);
  });

  it('warms a tool-bearing prompt with its roster only when the flag is on', async () => {
    // A system-only warm of a tool-bearing prompt renders Qwen's no-tools
    // template branch, which shares ~3 tokens with the real turn: wasted
    // prefill. With GEZEL_MLX_STABLE_PREFIX the warm carries the roster, so
    // its tokens are the real turn's prefix.
    const run = (flag: string | undefined) =>
      withStablePrefixFlag(flag, async () => {
        const { calls, fetchImpl } = makeFetchSpy();
        const a = new MlxCacheAdapter({
          resolveBaseUrl: async () => 'http://127.0.0.1:1',
          fetchImpl,
        });
        await a.prepareForSend(`sess-${flag ?? 'off'}`, 'system prompt', undefined, TOOLS);
        return calls.find((c) => c.url.includes('/v1/cache/warm'));
      });

    const on = await run('1');
    expect((on?.body as { tools?: unknown }).tools).toEqual(TOOLS);
    expect(await run(undefined)).toBeUndefined();
  });

  it('warms a session with an empty roster system-only', async () => {
    const { calls, fetchImpl } = makeFetchSpy();
    const a = new MlxCacheAdapter({ resolveBaseUrl: async () => 'http://127.0.0.1:1', fetchImpl });
    await a.prepareForSend('sess-no-tools', 'system prompt', undefined, []);
    const warm = calls.find((c) => c.url.includes('/v1/cache/warm'));
    expect(warm).toBeTruthy();
    expect((warm?.body as { tools?: unknown }).tools).toBeUndefined();
  });
});

describe('gezelPrefixId', () => {
  it('is a short stable id that differs between prompts', () => {
    expect(gezelPrefixId('A')).toMatch(/^prefix-[0-9a-f]{16}$/);
    expect(gezelPrefixId('You are A.')).not.toBe(gezelPrefixId('You are B.'));
  });

  it('separates prompts whose tool rosters differ', () => {
    // Qwen renders the tool block at the top of the system message, so two
    // rosters over the same text share no token prefix.
    const rosterB = [{ function: { name: 'read_file', parameters: { properties: { path: {} } } } }];
    expect(gezelPrefixId('SAME', TOOLS)).not.toBe(gezelPrefixId('SAME', rosterB));
  });

  it('is stable across roster ORDER and description churn', () => {
    const a = [
      { function: { name: 'a', description: 'one', parameters: { properties: { p: {} } } } },
      { function: { name: 'b', description: 'two', parameters: { properties: { q: {} } } } },
    ];
    const b = [
      { function: { name: 'b', description: 'REWORDED', parameters: { properties: { q: {} } } } },
      { function: { name: 'a', description: 'AGAIN', parameters: { properties: { p: {} } } } },
    ];
    expect(gezelPrefixId('SAME', a)).toBe(gezelPrefixId('SAME', b));
  });

  it('treats an empty roster as no roster', () => {
    expect(gezelPrefixId('SAME', [])).toBe(gezelPrefixId('SAME'));
  });
});
