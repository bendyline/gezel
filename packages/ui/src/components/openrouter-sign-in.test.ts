import type { OpenRouterStatus } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const {
  beginOpenRouterSignIn,
  canReturnFromBrowser,
  cancelOpenRouterSignIn,
  openRouterSignInUnderWay,
  signInWithOpenRouter,
} = await import('./openrouter-sign-in.js');
const { OAuthCancelledError } = await import('./connector-link.js');
const { api } = await import('../api.js');

const connected = { connected: true, needsStart: true } as OpenRouterStatus;
const shell = {
  mailOAuthListen: vi.fn(),
  mailOAuthAwait: vi.fn(),
  mailOAuthCancel: vi.fn(),
};

beforeEach(() => {
  shell.mailOAuthListen.mockResolvedValue({
    requestId: 'r1',
    redirectUri: 'http://localhost:51000/callback',
  });
  shell.mailOAuthAwait.mockResolvedValue({ code: 'c1', state: 's1' });
  shell.mailOAuthCancel.mockResolvedValue({ ok: true });
  vi.mocked(api.startOpenRouterSignIn).mockResolvedValue({
    signInId: 'i1',
    authorizeUrl: 'https://openrouter.ai/auth?x=1',
    mode: 'return',
  });
  vi.mocked(api.completeOpenRouterSignIn).mockResolvedValue(connected);
  vi.stubGlobal('window', { __GEZEL__: shell });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('signing in with OpenRouter', () => {
  it('comes back by the name localhost, with a suggested limit and the state it was given', async () => {
    const onListening = vi.fn();
    await expect(signInWithOpenRouter(new AbortController().signal, onListening)).resolves.toBe(
      connected,
    );
    expect(shell.mailOAuthListen).toHaveBeenCalledWith({
      localhost: true,
      only: 'openrouter',
      waitMs: 30 * 60_000,
    });
    expect(onListening).toHaveBeenCalledWith({
      returnsTo: 'localhost:51000',
      page: 'https://openrouter.ai/auth?x=1',
    });
    expect(api.startOpenRouterSignIn).toHaveBeenCalledWith({
      redirectUri: 'http://localhost:51000/callback',
      limitUsd: 10,
    });
    expect(shell.mailOAuthAwait).toHaveBeenCalledWith('r1', 'https://openrouter.ai/auth?x=1');
    expect(api.completeOpenRouterSignIn).toHaveBeenCalledWith({
      signInId: 'i1',
      code: 'c1',
      state: 's1',
    });
  });

  it('says what happened when the person refuses on OpenRouter’s page', async () => {
    shell.mailOAuthAwait.mockResolvedValue({ error: 'access_denied' });
    await expect(signInWithOpenRouter(new AbortController().signal)).rejects.toThrow(
      'OpenRouter did not give Gezel access. You can try again.',
    );
    expect(api.completeOpenRouterSignIn).not.toHaveBeenCalled();
  });

  it('stops waiting when the person cancels', async () => {
    const controller = new AbortController();
    shell.mailOAuthAwait.mockImplementation(async () => {
      controller.abort();
      return { error: 'cancelled' };
    });
    await expect(signInWithOpenRouter(controller.signal)).rejects.toBeInstanceOf(
      OAuthCancelledError,
    );
    expect(shell.mailOAuthCancel).toHaveBeenCalledWith('r1');
    expect(api.completeOpenRouterSignIn).not.toHaveBeenCalled();
  });

  it('closes the listener when the daemon will not start a sign-in', async () => {
    vi.mocked(api.startOpenRouterSignIn).mockRejectedValue(new Error('Cloud AI is off.'));
    await expect(signInWithOpenRouter(new AbortController().signal)).rejects.toThrow(
      'Cloud AI is off.',
    );
    expect(shell.mailOAuthCancel).toHaveBeenCalledWith('r1');
  });

  it('says so when the person took too long', async () => {
    shell.mailOAuthAwait.mockResolvedValue({ error: 'timed out waiting for authorization' });
    await expect(signInWithOpenRouter(new AbortController().signal)).rejects.toThrow(
      /not finished within 30 minutes/,
    );
  });

  it('has one sign-in at a time, and lets go of it at once when canceled', async () => {
    let answer: (value: { error: string }) => void = () => {};
    shell.mailOAuthAwait.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const first = beginOpenRouterSignIn();
    expect(beginOpenRouterSignIn()).toBe(first);
    expect(openRouterSignInUnderWay()).toBe(first);
    await vi.waitFor(() => expect(shell.mailOAuthAwait).toHaveBeenCalledTimes(1));
    expect(shell.mailOAuthListen).toHaveBeenCalledTimes(1);

    cancelOpenRouterSignIn();
    expect(openRouterSignInUnderWay()).toBeUndefined();
    expect(shell.mailOAuthCancel).toHaveBeenCalledWith('r1');
    const second = beginOpenRouterSignIn();
    answer({ error: 'cancelled' });
    await expect(first).rejects.toBeInstanceOf(OAuthCancelledError);
    await expect(second).resolves.toBe(connected);
    expect(openRouterSignInUnderWay()).toBeUndefined();
  });

  it('needs the desktop app to come back from the browser', () => {
    expect(canReturnFromBrowser()).toBe(true);
    vi.stubGlobal('window', {});
    expect(canReturnFromBrowser()).toBe(false);
  });
});
