import type { OpenRouterStatus } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  render(<OpenRouterSettings config={config as ConfigResponse} usage={undefined} {...props} />);
  return { ...props, user: userEvent.setup() };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listProviderModels).mockResolvedValue({ models: [] } as never);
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
    vi.mocked(api.saveOpenRouterKey).mockRejectedValue(new Error('OpenRouter refused this key.'));
    const { user } = show(signedOut);
    await user.type(await screen.findByLabelText('Or paste a key'), 'sk-or-v1-x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('OpenRouter refused this key.');
    expect(api.saveOpenRouterKey).toHaveBeenCalledWith('sk-or-v1-x');
  });
});

describe('how to start', () => {
  it('states the free limits and the training risk before the choice', async () => {
    vi.mocked(api.startWithOpenRouter).mockResolvedValue({
      ...running,
      start: 'free',
      madeDefault: true,
    });
    const { user } = show(signedIn);
    const free = await screen.findByRole('radio', { name: /Start free/ });
    expect(free).toHaveTextContent('20 requests a minute and 50 a day');
    expect(free).toHaveTextContent('may train on what you send');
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
