import type { OpenRouterStatus } from '@bendyline/gezel';
import { type ConfigResponse, GezelApiError } from '@bendyline/gezel-client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);

const { OpenRouterSettings } = await import('./OpenRouterSettings.js');
const { api } = await import('../api.js');

const links = {
  keys: 'https://openrouter.ai/settings/keys',
  activity: 'https://openrouter.ai/activity',
  credits: 'https://openrouter.ai/settings/credits',
};
const signedOut: OpenRouterStatus = { connected: false, needsStart: false, links };
const signedIn: OpenRouterStatus = { connected: true, needsStart: true, links };
const running: OpenRouterStatus = {
  connected: true,
  needsStart: false,
  start: 'credits',
  model: 'anthropic/claude-sonnet-5.5',
  key: {
    spentToday: 0.42,
    spentThisMonth: 3.1,
    limit: 10,
    limitRemaining: 6.9,
    limitReset: 'monthly',
    expiresAt: null,
    freeTier: false,
    freeRequests: null,
  },
  links,
};

function show(status: OpenRouterStatus, config: Partial<ConfigResponse> = {}) {
  vi.mocked(api.getOpenRouterStatus).mockResolvedValue(status);
  const props = {
    onConfigChanged: vi.fn(),
    onAccountChanged: vi.fn(),
    onSetDefault: vi.fn(),
  };
  // Like the Settings view, which hands it a new function on every render.
  const screenNow = () => (
    <OpenRouterSettings
      config={config as ConfigResponse}
      usage={undefined}
      {...props}
      onAccountChanged={() => props.onAccountChanged()}
    />
  );
  const { unmount, rerender } = render(screenNow());
  return {
    ...props,
    unmount,
    renderAgain: () => rerender(screenNow()),
    user: userEvent.setup(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listProviderModels).mockResolvedValue({ models: [] } as never);
});

describe('signing in from the desktop app', () => {
  const shell = {
    mailOAuthListen: vi.fn(),
    mailOAuthAwait: vi.fn(),
    mailOAuthCancel: vi.fn(),
  };
  let answer: (value: { code: string; state: string } | { error: string }) => void;
  beforeEach(() => {
    shell.mailOAuthListen.mockResolvedValue({
      requestId: 'r1',
      redirectUri: 'http://localhost:51234/callback',
    });
    shell.mailOAuthAwait.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    shell.mailOAuthCancel.mockImplementation(async () => answer({ error: 'cancelled' }));
    vi.mocked(api.startOpenRouterSignIn).mockResolvedValue({
      signInId: 'i1',
      authorizeUrl: 'https://openrouter.ai/auth?x=1',
      mode: 'return',
    });
    vi.mocked(api.completeOpenRouterSignIn).mockResolvedValue(signedIn);
    window.__GEZEL__ = shell as unknown as typeof window.__GEZEL__;
  });
  afterEach(() => {
    window.__GEZEL__ = undefined;
  });

  it('says where OpenRouter comes back to, and offers no second sign-in meanwhile', async () => {
    const { user } = show(signedOut);
    await user.click(await screen.findByRole('button', { name: 'Sign in with OpenRouter' }));
    expect(await screen.findByText('localhost:51234')).toBeInTheDocument();
    expect(screen.getByText(/Gezel waits 30 minutes/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the page again' })).toHaveAttribute(
      'href',
      'https://openrouter.ai/auth?x=1',
    );
    expect(screen.queryByRole('button', { name: 'Sign in with OpenRouter' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    expect(shell.mailOAuthCancel).toHaveBeenCalledWith('r1');
    expect(await screen.findByText(/it can’t reach Gezel anymore/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with OpenRouter' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps waiting while the person looks at another screen', async () => {
    const first = show(signedOut);
    await first.user.click(await screen.findByRole('button', { name: 'Sign in with OpenRouter' }));
    await screen.findByText('localhost:51234');
    first.unmount();
    expect(shell.mailOAuthCancel).not.toHaveBeenCalled();

    first.onAccountChanged.mockClear();
    const second = show(signedOut);
    expect(await screen.findByText('localhost:51234')).toBeInTheDocument();
    second.renderAgain();
    second.renderAgain();
    answer({ code: 'c1', state: 's1' });
    expect(await screen.findByText('How do you want to start?')).toBeInTheDocument();
    expect(second.onAccountChanged).toHaveBeenCalledTimes(1);
    expect(shell.mailOAuthListen).toHaveBeenCalledTimes(1);
  });

  it('tells a failure to someone who was on another screen when it happened', async () => {
    const first = show(signedOut);
    await first.user.click(await screen.findByRole('button', { name: 'Sign in with OpenRouter' }));
    await screen.findByText('localhost:51234');
    first.unmount();
    answer({ error: 'access_denied' });
    await waitFor(() => expect(shell.mailOAuthCancel).toHaveBeenCalled());

    const { user } = show(signedOut);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'OpenRouter did not give Gezel access. You can try again.',
    );
    await user.click(screen.getByRole('button', { name: 'Sign in with OpenRouter' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await screen.findByText('localhost:51234');
    await user.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lets go of an old failure once a pasted key works', async () => {
    const { user, unmount } = show(signedOut);
    await user.click(await screen.findByRole('button', { name: 'Sign in with OpenRouter' }));
    await screen.findByText('localhost:51234');
    answer({ error: 'access_denied' });
    await screen.findByRole('alert');
    vi.mocked(api.saveOpenRouterKey).mockResolvedValue(signedIn);
    await user.type(screen.getByLabelText('Or paste a key'), 'sk-or-v1-abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('How do you want to start?');
    unmount();
    show(signedOut);
    await screen.findByRole('button', { name: 'Sign in with OpenRouter' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('signing in without the desktop app', () => {
  it('shows the link, takes the pasted code, then asks how to start', async () => {
    vi.mocked(api.startOpenRouterSignIn).mockResolvedValue({
      signInId: 'i1',
      authorizeUrl: 'https://openrouter.ai/auth?x=1',
      mode: 'code',
    });
    vi.mocked(api.completeOpenRouterSignIn).mockResolvedValue(signedIn);
    const { onAccountChanged, user } = show(signedOut);
    await user.click(await screen.findByRole('button', { name: 'Sign in with OpenRouter' }));
    expect(await screen.findByRole('link', { name: /sign-in page/ })).toHaveAttribute(
      'href',
      'https://openrouter.ai/auth?x=1',
    );
    await user.type(screen.getByRole('textbox', { name: 'Code from OpenRouter' }), ' abc ');
    await user.click(screen.getByRole('button', { name: 'Finish signing in' }));
    expect(api.completeOpenRouterSignIn).toHaveBeenCalledWith({ signInId: 'i1', code: 'abc' });
    expect(await screen.findByText('How do you want to start?')).toBeInTheDocument();
    expect(onAccountChanged).toHaveBeenCalled();
    expect(screen.queryByText('Spending')).not.toBeInTheDocument();
  });

  it('takes a pasted key, and says why one was refused', async () => {
    vi.mocked(api.saveOpenRouterKey).mockRejectedValue(
      new GezelApiError('Gezel API error 400 on POST /api/openrouter/key', 400, {
        error: 'OpenRouter refused this key.',
      }),
    );
    const { user } = show(signedOut);
    await user.type(await screen.findByLabelText('Or paste a key'), 'sk-or-v1-x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('OpenRouter refused this key.');
    expect(api.saveOpenRouterKey).toHaveBeenCalledWith('sk-or-v1-x');
  });
});

describe('how to start', () => {
  it('states the free limits and what happens to your words before the choice', async () => {
    vi.mocked(api.startWithOpenRouter).mockResolvedValue({
      ...running,
      start: 'free',
      madeDefault: true,
    });
    const { user } = show(signedIn);
    const free = await screen.findByRole('radio', { name: /Start free/ });
    expect(free).toHaveTextContent('20 requests a minute and 50 a day');
    expect(free).toHaveTextContent('Companies that train on what you send are skipped');
    expect(free).toHaveAttribute('aria-checked', 'false');
    await user.click(free);
    expect(api.startWithOpenRouter).toHaveBeenCalledWith('free');
    expect(await screen.findByText(/your crew now uses it/)).toBeInTheDocument();
  });
});

describe('once started', () => {
  it('shows what the key spent and what is left', async () => {
    show(running, { provider: 'openrouter' });
    expect(
      await screen.findByText(
        '$0.42 today, $3.10 this month. $6.90 left of its $10.00 limit, which starts over every month.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/without a spending limit/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /for my crew/ })).not.toBeInTheDocument();
  });

  it('holds night work on a key with no limit until the person allows it', async () => {
    const saved = { openrouter: { nightWorkWithoutLimit: true } } as ConfigResponse;
    vi.mocked(api.updateConfig).mockResolvedValue(saved);
    const { onConfigChanged, user } = show({
      ...running,
      key: { ...running.key!, limit: null, limitRemaining: null },
    });
    const allow = await screen.findByRole('checkbox', { name: /without a spending limit/ });
    expect(allow).not.toBeChecked();
    expect(screen.getByText(/waits until the key has a limit/)).toBeInTheDocument();
    await user.click(allow);
    expect(api.updateConfig).toHaveBeenCalledWith({ openrouter: { nightWorkWithoutLimit: true } });
    await waitFor(() => expect(onConfigChanged).toHaveBeenCalledWith(saved));
  });

  it('keeps both privacy switches off until the person turns one on', async () => {
    vi.mocked(api.updateConfig).mockResolvedValue({} as ConfigResponse);
    const { user } = show(running);
    expect(
      await screen.findByRole('checkbox', { name: /may train on what you send/ }),
    ).not.toBeChecked();
    const keepNothing = screen.getByRole('checkbox', { name: /keep nothing/ });
    expect(keepNothing).not.toBeChecked();
    await user.click(keepNothing);
    expect(api.updateConfig).toHaveBeenCalledWith({ openrouter: { zeroDataRetention: true } });
  });

  it('says a signed-out key still works until it is deleted', async () => {
    vi.mocked(api.removeOpenRouterKey).mockResolvedValue(signedOut);
    const { onAccountChanged, user } = show(running);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(/The key still works until you delete it/)).toBeInTheDocument();
    expect(onAccountChanged).toHaveBeenCalled();
  });
});
