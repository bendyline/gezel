import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OAuthReturns } from './oauth-returns.js';

const PAGE = 'https://openrouter.ai/auth?x=1';
const opened: string[] = [];
const started: Array<() => void> = [];

afterEach(() => {
  for (const stop of started.splice(0)) stop();
  opened.length = 0;
});

function setup() {
  const returns = new OAuthReturns({
    isSafe: (url) => url.startsWith('https://'),
    open: async (url) => void opened.push(url),
  });
  const listen = async (opts?: Parameters<OAuthReturns['listen']>[0]) => {
    const listening = await returns.listen(opts);
    started.push(() => returns.cancel(listening.requestId));
    return listening;
  };
  return { returns, listen };
}

const isOpen = (redirectUri: string) =>
  fetch(new URL('/', redirectUri), { headers: { connection: 'close' } }).then(
    () => true,
    () => false,
  );

describe('a sign-in waiting for the browser', () => {
  it('opens the page and hands back what it sent, then closes the port', async () => {
    const { returns, listen } = setup();
    const { requestId, redirectUri } = await listen({ localhost: true });
    const answer = returns.wait(requestId, PAGE);
    await vi.waitFor(() => expect(opened).toEqual([PAGE]));
    const page = await (await fetch(`${redirectUri}?code=c1&state=s1`)).text();
    expect(page).toContain('Sign-in received');
    expect(await answer).toEqual({ code: 'c1', state: 's1' });
    await vi.waitFor(async () => expect(await isOpen(redirectUri)).toBe(false));
  });

  it('passes on a refusal', async () => {
    const { returns, listen } = setup();
    const { requestId, redirectUri } = await listen();
    const answer = returns.wait(requestId, PAGE);
    await fetch(`${redirectUri}?error=access_denied`);
    expect(await answer).toEqual({ error: 'access_denied' });
  });

  it('closes the port when nobody comes back in time', async () => {
    const { returns, listen } = setup();
    const { requestId, redirectUri } = await listen({ waitMs: 150 });
    expect(await isOpen(redirectUri)).toBe(true);
    expect(await returns.wait(requestId, PAGE)).toEqual({
      error: 'timed out waiting for authorization',
    });
    await vi.waitFor(async () => expect(await isOpen(redirectUri)).toBe(false));
  });

  it('closes the port when the person cancels', async () => {
    const { returns, listen } = setup();
    const { requestId, redirectUri } = await listen();
    const answer = returns.wait(requestId, PAGE);
    returns.cancel(requestId);
    expect(await answer).toEqual({ error: 'cancelled' });
    await vi.waitFor(async () => expect(await isOpen(redirectUri)).toBe(false));
  });

  it('ends an earlier sign-in of the same name, and no other', async () => {
    const { returns, listen } = setup();
    const first = await listen({ only: 'openrouter' });
    const connector = await listen();
    const answer = returns.wait(first.requestId, PAGE);
    const second = await listen({ only: 'openrouter' });
    expect(await answer).toEqual({ error: 'replaced' });
    expect(await isOpen(first.redirectUri)).toBe(false);
    expect(await isOpen(connector.redirectUri)).toBe(true);
    expect(await isOpen(second.redirectUri)).toBe(true);
  });

  it('takes a fixed port back from its own abandoned sign-in, but not from another app', async () => {
    const { listen } = setup();
    const port = Number(new URL((await listen()).redirectUri).port);
    expect(new URL((await listen({ port })).redirectUri).port).toBe(String(port));

    const other = createServer();
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    started.push(() => other.close());
    const taken = (other.address() as { port: number }).port;
    await expect(listen({ port: taken })).rejects.toThrow(`port ${taken} is in use by another app`);
    await expect(listen({ port: 80 })).rejects.toThrow(/between 1024 and 65535/);
  });

  it('never opens an address that is not safe', async () => {
    const { returns, listen } = setup();
    const { requestId } = await listen();
    expect(await returns.wait(requestId, 'file:///etc/passwd')).toMatchObject({
      error: expect.stringContaining('unsafe'),
    });
    expect(opened).toEqual([]);
  });
});
