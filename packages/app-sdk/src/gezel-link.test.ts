import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GezelLinkOptions, GezelLinkState } from './gezel-link.js';
import type { LocalConnectInput } from './types.js';

const { authorizeLocalMock, healthMock } = vi.hoisted(() => ({
  authorizeLocalMock: vi.fn(),
  healthMock: vi.fn(),
}));
vi.mock('./local.js', () => ({ authorizeLocal: authorizeLocalMock }));
vi.mock('@bendyline/gezel-client/node', async (original) => ({
  ...(await original<object>()),
  requestDaemonHealth: healthMock,
}));

const { createGezelLink } = await import('./gezel-link.js');
const { applyHostEnvironment } = await import('./host-home.js');
const { GezelSdkError } = await import('./errors.js');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

let home: string;
let saved: Map<string, string>;
let states: GezelLinkState[];
/** What Gezel answers a request with, and every request it got. */
let requests: string[];
let modelsStatus: number;
const closeTransport = vi.fn(async () => {});

function gezelFetch(input: unknown, init: RequestInit = {}) {
  const { pathname } = new URL(String(input));
  requests.push(`${init.method ?? 'GET'} ${pathname}`);
  return Promise.resolve(
    pathname === '/v1/models'
      ? json(modelsStatus === 200 ? { object: 'list', data: [] } : { error: 'no' }, modelsStatus)
      : json({ ok: true }),
  );
}

const refusing = (code: string) => () => Promise.reject(new GezelSdkError(code, { code }));

/** As the real one: a saved permission is used, and a new one needs somebody to show the code. */
function gezelRunning(answer: (input: LocalConnectInput) => Promise<void> = async () => {}) {
  authorizeLocalMock.mockImplementation(async (input: LocalConnectInput) => {
    let token = await input.tokenStorage?.load?.(input.appId);
    if (!token) {
      if (!input.onVerificationCode) await refusing('verification_code_handler_required')();
      await input.onVerificationCode?.('4821');
      await answer(input);
      token = 'fresh-token';
      await input.tokenStorage?.save(input.appId, token);
    }
    return {
      baseUrl: 'https://127.0.0.1:1234',
      token,
      fetch: gezelFetch as typeof fetch,
      close: closeTransport,
      daemon: { mode: 'adopted', cert: null },
    };
  });
}

function link(over: Partial<GezelLinkOptions> = {}) {
  return createGezelLink({
    appId: 'qualla',
    appName: 'Qualla',
    home,
    tokenStorage: {
      load: async (id) => saved.get(id) ?? null,
      save: async (id, token) => void saved.set(id, token),
      delete: async (id) => void saved.delete(id),
    },
    onState: (state) => states.push(state),
    ...over,
  });
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-link-'));
  saved = new Map();
  states = [];
  requests = [];
  modelsStatus = 200;
  authorizeLocalMock.mockReset();
  closeTransport.mockClear();
  healthMock.mockReset();
  healthMock.mockResolvedValue({ ok: true, status: 200, body: { version: '1.2.13' } });
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe('createGezelLink', () => {
  it('asks the person once, and shows the code meanwhile', async () => {
    gezelRunning();
    const gezel = link();
    expect(await gezel.connect()).toEqual({ status: 'connected', version: '1.2.13' });
    expect(states).toEqual([
      { status: 'connecting' },
      { status: 'connecting', verificationCode: '4821' },
      { status: 'connected', version: '1.2.13' },
    ]);
    expect(saved.get('qualla')).toBe('fresh-token');
    expect(authorizeLocalMock.mock.calls[0]?.[0]).toMatchObject({
      scopes: ['openai'],
      requireVerificationCode: true,
      daemon: { home },
    });
    expect(await gezel.current()).not.toBeNull();
  });

  it('comes back with the permission it has, and never raises a prompt for a new one', async () => {
    gezelRunning();
    const gezel = link();
    expect(await gezel.resume()).toEqual({ status: 'away', reason: 'needs-approval' });
    expect(authorizeLocalMock.mock.calls[0]?.[0].onVerificationCode).toBeUndefined();
    saved.set('qualla', 'saved-token');
    expect(await gezel.resume()).toMatchObject({ status: 'connected' });
  });

  it('tells a closed Gezel from one that was never there', async () => {
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    const gezel = link();
    expect(await gezel.resume()).toEqual({ status: 'away', reason: 'not-installed' });
    await writeFile(join(home, 'config.json'), '{}');
    expect(await gezel.resume()).toEqual({ status: 'away', reason: 'not-running' });
  });

  it.each([
    ['daemon_incompatible', 'incompatible'],
    ['user_denied', 'declined'],
    ['approval_timeout', 'no-answer'],
    ['grant_expired', 'no-answer'],
    ['already_connected', 'already-connected'],
    ['openai_endpoints_disabled', 'switched-off'],
  ])('says why it cannot connect: %s', async (code, reason) => {
    authorizeLocalMock.mockImplementation(refusing(code));
    expect(await link().connect()).toEqual({ status: 'away', reason });
  });

  it('passes on a reason that it does not know', async () => {
    authorizeLocalMock.mockRejectedValue(new Error('the disk is full'));
    expect(await link().connect()).toEqual({
      status: 'away',
      reason: 'failed',
      message: 'the disk is full',
    });
  });

  it('looks again for a Gezel that was away, but not at every question', async () => {
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    saved.set('qualla', 'saved-token');
    const gezel = link({ retryAfterMs: 40 });
    await gezel.resume();
    expect(await gezel.current()).toBeNull();
    expect(await gezel.current()).toBeNull();
    expect(authorizeLocalMock).toHaveBeenCalledTimes(1);
    gezelRunning();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const [first, second] = await Promise.all([gezel.current(), gezel.current()]);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(authorizeLocalMock).toHaveBeenCalledTimes(2);
  });

  /** Gezel is closed, and a look finds that out only when the test says so. */
  function gezelClosed() {
    let tell = () => {};
    authorizeLocalMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          tell = () => reject(new GezelSdkError('closed', { code: 'daemon_not_running' }));
        }),
    );
    return () => tell();
  }

  it('looks again for whoever asked after a look began that finds nothing', async () => {
    const findsNothing = gezelClosed();
    saved.set('qualla', 'saved-token');
    const gezel = link();
    const early = gezel.resume();
    gezelRunning();
    const late = [gezel.resume(), gezel.resume()];
    findsNothing();
    expect(await early).toMatchObject({ status: 'away' });
    const connected = { status: 'connected', version: '1.2.13' };
    expect(await Promise.all(late)).toEqual([connected, connected]);
    expect(gezel.state).toEqual(connected);
    expect(authorizeLocalMock).toHaveBeenCalledTimes(2);
  });

  it('shares a look that finds Gezel', async () => {
    gezelRunning();
    saved.set('qualla', 'saved-token');
    const gezel = link();
    const connected = { status: 'connected', version: '1.2.13' };
    expect(await Promise.all([gezel.resume(), gezel.resume()])).toEqual([connected, connected]);
    expect(authorizeLocalMock).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([]);
  });

  it('does not look again for a question that only wants the connection', async () => {
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    const gezel = link({ retryAfterMs: 0 });
    await gezel.resume();
    const findsNothing = gezelClosed();
    const looking = gezel.resume();
    const asked = [gezel.current(), gezel.current()];
    findsNothing();
    await looking;
    expect(await Promise.all(asked)).toEqual([null, null]);
    expect(authorizeLocalMock).toHaveBeenCalledTimes(2);
  });

  it.each(['disconnect', 'close'] as const)('does not look again after a %s', async (end) => {
    const findsNothing = gezelClosed();
    saved.set('qualla', 'saved-token');
    const gezel = link();
    const early = gezel.resume();
    const late = gezel.resume();
    await gezel[end]();
    gezelRunning();
    findsNothing();
    expect(await Promise.all([early, late])).toEqual([{ status: 'off' }, { status: 'off' }]);
    expect(authorizeLocalMock).toHaveBeenCalledTimes(1);
  });

  it('notices that Gezel was closed, and keeps the permission for later', async () => {
    gezelRunning();
    const gezel = link();
    await gezel.connect();
    healthMock.mockRejectedValue(new Error('connection refused'));
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    await writeFile(join(home, 'config.json'), '{}');
    expect(await gezel.resume()).toEqual({ status: 'away', reason: 'not-running' });
    expect(await gezel.current()).toBeNull();
    expect(closeTransport).toHaveBeenCalled();
    expect(saved.has('qualla')).toBe(true);
  });

  it('notices a permission that was taken back in Gezel', async () => {
    gezelRunning();
    const gezel = link();
    await gezel.connect();
    modelsStatus = 401;
    authorizeLocalMock.mockImplementation(refusing('verification_code_handler_required'));
    expect(await gezel.resume()).toEqual({ status: 'away', reason: 'needs-approval' });
  });

  it('gives the permission back when the person disconnects', async () => {
    gezelRunning();
    const gezel = link();
    await gezel.connect();
    await gezel.disconnect();
    expect(gezel.state).toEqual({ status: 'off' });
    expect(requests).toContain('DELETE /v1/apps/qualla/token');
    expect(saved.size).toBe(0);
    expect(await gezel.current()).toBeNull();
  });

  it('forgets the permission when Gezel is closed too', async () => {
    saved.set('qualla', 'saved-token');
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    const gezel = link();
    await gezel.resume();
    await gezel.disconnect();
    expect(saved.size).toBe(0);
    expect(gezel.state).toEqual({ status: 'off' });
  });

  it('gives back an approval that comes after the person gave up on it', async () => {
    let approve = () => {};
    const approved = new Promise<void>((resolve) => {
      approve = resolve;
    });
    gezelRunning(() => approved);
    const gezel = link();
    const connecting = gezel.connect();
    await vi.waitFor(() => expect(gezel.state).toMatchObject({ verificationCode: '4821' }));
    await gezel.disconnect();
    approve();
    expect(await connecting).toEqual({ status: 'off' });
    expect(saved.size).toBe(0);
    expect(requests).toContain('DELETE /v1/apps/qualla/token');
    expect(await gezel.current()).toBeNull();
  });

  it("finds the person's Gezel while the app's own engines run in this process", async () => {
    vi.stubEnv('GEZEL_HOME', home);
    gezelRunning();
    const own = applyHostEnvironment('qualla', { home: join(home, 'own'), nodePath: '/bin/node' });
    try {
      expect(process.env.GEZEL_HOME).toBe(join(home, 'own'));
      const gezel = link({ home: undefined });
      await gezel.connect();
      expect(authorizeLocalMock.mock.calls[0]?.[0]).toMatchObject({ daemon: { home } });
      authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
      await writeFile(join(home, 'config.json'), '{}');
      expect(await gezel.connect()).toEqual({ status: 'away', reason: 'not-running' });
    } finally {
      own.restore();
      vi.unstubAllEnvs();
    }
    // Without them, the usual places are looked at.
    await link({ home: undefined }).connect();
    expect(authorizeLocalMock.mock.lastCall?.[0]).not.toHaveProperty('daemon');
  });

  it('does not ask twice while a request is open', async () => {
    let approve = () => {};
    const approved = new Promise<void>((resolve) => {
      approve = resolve;
    });
    gezelRunning(() => approved);
    const gezel = link();
    const connecting = gezel.connect();
    await vi.waitFor(() => expect(gezel.state).toMatchObject({ verificationCode: '4821' }));
    expect(await gezel.resume()).toMatchObject({ status: 'connecting' });
    approve();
    await connecting;
    expect(authorizeLocalMock).toHaveBeenCalledTimes(1);
  });

  it('looks no more once it is closed', async () => {
    authorizeLocalMock.mockImplementation(refusing('daemon_not_running'));
    const gezel = link({ retryAfterMs: 0 });
    await gezel.resume();
    await gezel.close();
    expect(await gezel.current()).toBeNull();
    expect(await gezel.resume()).toMatchObject({ status: 'away' });
    expect(authorizeLocalMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the permission when it closes', async () => {
    gezelRunning();
    const gezel = link();
    await gezel.connect();
    await gezel.close();
    expect(saved.get('qualla')).toBe('fresh-token');
    expect(closeTransport).toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /v1/apps/qualla/token');
  });
});
