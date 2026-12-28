import { GezelClient } from '@bendyline/gezel-client/node';
import { describe, expect, it, vi } from 'vitest';
import { followLocalDaemon } from './follow-daemon.js';

const BEFORE = { baseUrl: 'https://127.0.0.1:5001', token: 'before' };
const AFTER = {
  pid: 42,
  port: 5002,
  baseUrl: 'https://127.0.0.1:5002',
  token: 'after',
  cert: null,
};

type Reply = () => Response | Promise<Response>;

function daemon(runtime: { baseUrl: string; token: string }, reply: Reply) {
  const seen: Array<{ url: string; authorization: string | null }> = [];
  const client = new GezelClient({
    ...runtime,
    fetch: (async (input: string, init?: RequestInit) => {
      seen.push({ url: input, authorization: new Headers(init?.headers).get('authorization') });
      return reply();
    }) as typeof fetch,
  });
  return { client, seen };
}

const refused: Reply = () => {
  throw new TypeError('fetch failed');
};
const ok: Reply = () => Response.json({ ok: true });

function follow(first: GezelClient, second: GezelClient, extra = {}) {
  return followLocalDaemon(first, {
    readRuntime: async () => AFTER as never,
    isAlive: () => true,
    clientFor: () => second,
    ...extra,
  });
}

const post = (client: GezelClient, signal?: AbortSignal) =>
  client.getFetch()(`${client.getBaseUrl()}/api/chat`, {
    method: 'POST',
    headers: client.authHeader(),
    ...(signal ? { signal } : {}),
  });

describe('followLocalDaemon', () => {
  it.each<[string, Reply]>([
    ['cannot be reached', refused],
    ['no longer accepts its token', () => new Response(null, { status: 401 })],
  ])('moves to the restarted daemon once the old one %s', async (_why, oldReply) => {
    const old = daemon(BEFORE, oldReply);
    const restarted = daemon(AFTER, ok);
    const client = follow(old.client, restarted.client);

    await post(client).catch(() => undefined);
    // The old daemon may have acted on that request, so it is not sent again.
    expect(restarted.seen).toEqual([]);

    expect((await post(client)).status).toBe(200);
    expect(restarted.seen).toEqual([
      { url: 'https://127.0.0.1:5002/api/chat', authorization: 'Bearer after' },
    ]);
    expect(old.seen).toHaveLength(1);
  });

  it('looks again after a failure while the new daemon is still starting', async () => {
    const old = daemon(BEFORE, refused);
    const restarted = daemon(AFTER, ok);
    const isAlive = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const client = follow(old.client, restarted.client, { isAlive });

    await expect(post(client)).rejects.toThrow('fetch failed');
    await expect(post(client)).rejects.toThrow('fetch failed');
    expect((await post(client)).status).toBe(200);
  });

  it('stays with its daemon when the caller stopped the request', async () => {
    const old = daemon(BEFORE, refused);
    const readRuntime = vi.fn(async () => AFTER as never);
    const client = follow(old.client, daemon(AFTER, ok).client, { readRuntime });

    await expect(post(client, AbortSignal.abort())).rejects.toThrow();
    expect(readRuntime).not.toHaveBeenCalled();
  });
});
