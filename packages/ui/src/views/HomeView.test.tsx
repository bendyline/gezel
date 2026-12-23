import type { StartupHomeView } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);

// A pushable stand-in for the global SSE stream, so tests can fire the
// envelopes Home listens to (question/task lifecycle) without a network.
const events = vi.hoisted(() => {
  interface Consumer {
    pending: unknown[];
    wake: (() => void) | null;
  }
  const consumers = new Set<Consumer>();
  return {
    push(envelope: unknown) {
      for (const c of consumers) {
        c.pending.push(envelope);
        c.wake?.();
        c.wake = null;
      }
    },
    async *consume(): AsyncGenerator<unknown> {
      const self: Consumer = { pending: [], wake: null };
      consumers.add(self);
      try {
        while (true) {
          while (self.pending.length > 0) yield self.pending.shift();
          await new Promise<void>((resolve) => {
            self.wake = resolve;
          });
        }
      } finally {
        consumers.delete(self);
      }
    },
  };
});
vi.mock('../shared-chat-events.js', () => ({
  streamSharedAllChatEvents: () => events.consume(),
}));

// Stub the streamAllChatEvents subscription so the chat surface doesn't try
// to open a real EventSource against jsdom's crippled fetch.
vi.mock('@bendyline/gezel-client', async () => {
  const actual =
    await vi.importActual<typeof import('@bendyline/gezel-client')>('@bendyline/gezel-client');
  return { ...actual, streamAllChatEvents: () => () => {} };
});

// Heavy chat + setup children are mocked to minimal stand-ins. These modules
// are pulled in by HomeWorkshop's conversation, not by HomeView directly —
// the module-level mocks apply regardless of the importer.
vi.mock('../components/ChatComposer.js', () => ({
  ChatComposer: ({
    onTurnStateChange,
    sendWhenReady,
  }: {
    onTurnStateChange?: (state: 'idle' | 'streaming') => void;
    sendWhenReady?: boolean;
  }) => (
    <div data-testid="chat-composer" data-send-when-ready={String(sendWhenReady)}>
      composer
      <button type="button" onClick={() => onTurnStateChange?.('streaming')}>
        mock send
      </button>
    </div>
  ),
}));
vi.mock('../components/ChatReferences.js', () => ({
  ChatReferences: ({
    children,
  }: {
    children: (cbs: {
      onToolActivity: () => void;
      onArtifactReference: () => void;
      onTaskReference: () => void;
    }) => React.ReactNode;
  }) => (
    <>
      {children({
        onToolActivity: () => {},
        onArtifactReference: () => {},
        onTaskReference: () => {},
      })}
    </>
  ),
}));
vi.mock('../components/CopilotLoginCommand.js', () => ({
  CopilotLoginCommand: () => null,
}));
vi.mock('../components/GezelIcon.js', () => ({
  GezelIcon: ({ name, pulsing }: { name: string; pulsing?: boolean }) => (
    <span data-testid="gezel-icon" data-name={name} data-pulsing={pulsing ? 'true' : 'false'} />
  ),
}));
// Most tests want a conversation that is not empty, so the meester's
// introduction stays out of them unless a test asks for it.
// A small store, so the mocked timeline redraws when a test flips it: Home is
// memoized (React Compiler), and a mock that read a plain variable during
// render only saw the change while every parent render re-rendered it.
const timeline = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let empty = false;
  return {
    get empty() {
      return empty;
    },
    set empty(next: boolean) {
      empty = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attention: null as { failedTurn: boolean; latestReplyAt: string | null } | null,
  };
});
vi.mock('../components/GlobalTimeline.js', async () => {
  const { useEffect, useSyncExternalStore } = await import('react');
  return {
    GlobalTimeline: ({
      emptyContent,
      onAttentionChange,
    }: {
      emptyContent?: import('react').ReactNode;
      onAttentionChange?: (a: { failedTurn: boolean; latestReplyAt: string | null }) => void;
    }) => {
      useEffect(() => {
        if (timeline.attention) onAttentionChange?.(timeline.attention);
      }, [onAttentionChange]);
      const empty = useSyncExternalStore(timeline.subscribe, () => timeline.empty);
      return <div data-testid="timeline">{empty ? emptyContent : null}</div>;
    },
  };
});
vi.mock('../components/HealthStrip.js', () => ({
  HealthStrip: () => null,
}));
vi.mock('../components/LlamaCppModelManager.js', () => ({
  LlamaCppModelManager: () => null,
}));
vi.mock('../components/MlxModelManager.js', () => ({
  MlxModelManager: () => null,
}));
vi.mock('../components/OllamaModelManager.js', () => ({
  OllamaModelManager: () => null,
}));
vi.mock('../components/SessionSwitcher.js', () => ({
  SessionSwitcher: () => null,
}));
// The embedded "What is gezel?" Handboek page pulls in the squisq doc
// renderers, which jsdom can't drive — it has its own test file.
vi.mock('./home/IntroHandboekArticle.js', () => ({
  IntroHandboekArticle: () => <div data-testid="home-intro-article">intro article</div>,
}));
// The standing meester figure renders a real Poppetje only when the meester
// has poppetje data; these tests leave it null (→ GezelIcon fallback), so we
// don't need to mock the Poppetje engine.

const { HomeView } = await import('./HomeView.js');
const { HomeWorkshop, resetHomeVisit } = await import('./home/HomeWorkshop.js');
const { requestHomeChat } = await import('../home-nav.js');
const { api } = await import('../api.js');
const { resetUpdateStateForTests } = await import('../update-state.js');

/** The greeting tab is named for the time of day the test happens to run. */
const GREETING_TAB = /^Good (morning|afternoon|evening)$/;

const chatTab = () => screen.findByRole('tab', { name: 'Chat with Brigitte' });
const greetingTab = () => screen.findByRole('tab', { name: GREETING_TAB });
const shownTab = () => screen.getByRole('tab', { selected: true }).textContent;
async function openTab(name: string | RegExp) {
  await userEvent.setup().click(await screen.findByRole('tab', { name }));
}

/** Configure a "warm + onboarded" state so HomeView renders the workshop. */
function onboard() {
  (window as unknown as { __GEZEL__: { mode?: string } }).__GEZEL__ = {
    ...(window as unknown as { __GEZEL__: Record<string, unknown> }).__GEZEL__,
    mode: 'remote',
  };
  vi.mocked(api.getConfig).mockResolvedValue({
    provider: 'copilot',
    hasGithubToken: true,
    meesterGezelId: 'gz-meester',
  } as never);
  vi.mocked(api.health).mockResolvedValue({
    ok: true,
    version: '0.1.0',
    platform: 'linux',
  } as never);
  vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 5 } as never);
  vi.mocked(api.listLlamaCppModels).mockResolvedValue({ models: [] } as never);
  vi.mocked(api.getSystemHomeInfo).mockResolvedValue({ usage: { everUsed: true } } as never);
}

describe('HomeView', () => {
  beforeEach(() => {
    resetHomeVisit();
    timeline.attention = null;
    onboard();
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'default', name: 'default' }],
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'gz-meester', name: 'Brigitte', icon: null }],
    } as never);
    // Reset per-test data sources to empty — vitest's clearMocks only clears
    // call history, not mockResolvedValue, so otherwise data leaks across tests.
    vi.mocked(api.listProjectTasks).mockResolvedValue({ tasks: [] } as never);
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [] } as never);
  });

  it('renders the workshop conversation once the probe resolves ok', async () => {
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByTestId('home-workshop')).toBeInTheDocument();
    });
    expect(screen.getByTestId('chat-composer')).toBeInTheDocument();
  });

  // Service health is an install-health notice now — a quiet line in the
  // navigation rail under Settings, explained in Settings → About. Home was
  // the wrong home for it: not urgent, not fixable from here, and it pushed
  // the meester conversation down the screen on every launch.
  it('never puts a degraded-service banner on the home screen', async () => {
    const g = window as unknown as { __GEZEL__: Record<string, unknown> };
    const before = { ...g.__GEZEL__ };
    g.__GEZEL__ = {
      ...before,
      fallbackReason: 'System service was unavailable: SCM stopped',
      fallbackCode: 'system-service-unhealthy',
    };
    try {
      render(<HomeView platform="darwin" />);
      await screen.findByTestId('home-workshop');

      expect(screen.queryByText(/Background work/)).not.toBeInTheDocument();
      expect(screen.queryByText(/SCM stopped/)).not.toBeInTheDocument();
    } finally {
      g.__GEZEL__ = before;
    }
  });

  describe('update banner', () => {
    function stubUpdateBridge(state: unknown, install = vi.fn().mockResolvedValue({ ok: true })) {
      const bridge = {
        state: vi.fn().mockResolvedValue(state),
        install,
        onStateChanged: vi.fn(),
      };
      (window as unknown as { __GEZEL__: Record<string, unknown> }).__GEZEL__ = {
        ...(window as unknown as { __GEZEL__: Record<string, unknown> }).__GEZEL__,
        update: bridge,
      };
      return bridge;
    }

    beforeEach(() => {
      // The update state is a module-level store shared by the rail, Settings,
      // and this banner — drop what a previous test cached before restubbing.
      resetUpdateStateForTests();
    });

    afterEach(() => {
      const g = window as unknown as { __GEZEL__: Record<string, unknown> };
      g.__GEZEL__ = { ...g.__GEZEL__, update: undefined };
      resetUpdateStateForTests();
    });

    it('says nothing while there is no update', async () => {
      stubUpdateBridge(null);
      render(<HomeView />);
      await screen.findByTestId('home-workshop');
      expect(
        screen.queryByRole('button', { name: /install|open installer/i }),
      ).not.toBeInTheDocument();
    });

    // A download in flight is not actionable, so it stays out of the way.
    it('stays quiet while downloading', async () => {
      stubUpdateBridge({ kind: 'downloading', version: '1.26212.4' });
      render(<HomeView />);
      await screen.findByTestId('home-workshop');
      expect(
        screen.queryByRole('button', { name: /install|open installer/i }),
      ).not.toBeInTheDocument();
    });

    // Assert on the banner's whole text rather than per-string queries: the
    // headline interpolates the version, so React splits it across text nodes
    // and getByText's element-level matching does not see it as one sentence.
    it('warns that macOS will ask for an administrator password', async () => {
      stubUpdateBridge({ kind: 'ready', version: '1.26212.4' });
      render(<HomeView platform="darwin" />);

      const banner = await screen.findByTestId('update-banner');
      expect(banner).toHaveTextContent('Gezel 1.26212.4 is ready to install.');
      expect(banner).toHaveTextContent('ask for an administrator password');
    });

    it('tells Windows users that a complete quit applies the signed update', async () => {
      stubUpdateBridge({ kind: 'ready', version: '1.26212.4' });
      render(<HomeView platform="win32" />);

      const banner = await screen.findByTestId('update-banner');
      expect(banner).toHaveTextContent('install automatically after you quit Gezel completely');
      expect(banner).toHaveTextContent('system tray');
      expect(banner).not.toHaveTextContent('administrator password');
      expect(screen.getByRole('button', { name: /install and restart/i })).toBeInTheDocument();
    });

    it('keeps Linux notification-only and links to the exact release', async () => {
      const install = vi.fn().mockResolvedValue({ ok: true });
      stubUpdateBridge({ kind: 'available', version: '1.26212.4' }, install);
      render(<HomeView platform="linux" />);

      const banner = await screen.findByTestId('update-banner');
      expect(banner).toHaveTextContent('Gezel 1.26212.4 is available.');
      expect(banner).toHaveTextContent('Linux updates are installed manually');
      expect(banner).toHaveTextContent('verify its SLSA build provenance');
      expect(screen.queryByRole('button', { name: /install/i })).not.toBeInTheDocument();
      expect(install).not.toHaveBeenCalled();
      expect(
        screen.getByRole('link', { name: /open release and verification steps/i }),
      ).toHaveAttribute('href', 'https://github.com/bendyline/gezel/releases/tag/v1.26212.4');
    });

    it('hands the install to the shell when asked', async () => {
      const install = vi.fn().mockResolvedValue({ ok: true });
      stubUpdateBridge({ kind: 'ready', version: '1.26212.4' }, install);
      render(<HomeView platform="darwin" />);

      fireEvent.click(await screen.findByRole('button', { name: /open installer/i }));
      await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    });

    // Failures are install-health notices, not banners. A failed check is the
    // ordinary offline case and must never interrupt the home screen; a failed
    // install is real but still belongs in Settings → About.
    it('keeps update failures off the home screen', async () => {
      stubUpdateBridge({
        kind: 'error',
        stage: 'install',
        version: '1.26212.4',
        message: 'Gatekeeper rejected the package',
      });
      render(<HomeView platform="darwin" />);
      await screen.findByTestId('home-workshop');

      expect(screen.queryByTestId('update-banner')).not.toBeInTheDocument();
      expect(screen.queryByText(/Gatekeeper rejected the package/)).not.toBeInTheDocument();
    });
  });

  it('holds the loading splash while the probe is in flight — never flashes a download offer', async () => {
    // A probe that stays pending lets us inspect the intermediate state. The
    // regression this guards: a slow cold-boot probe used to drop the splash
    // early and show setup for seconds before flipping to chat.
    let resolveProbe!: (v: unknown) => void;
    vi.mocked(api.testProvider).mockReturnValue(
      new Promise((res) => {
        resolveProbe = res;
      }) as never,
    );
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'llama-cpp',
      meesterGezelId: 'gz-meester',
    } as never);
    timeline.empty = true;
    try {
      const { container } = render(<HomeView />);

      expect(container.querySelector('.home-view-loading')).toHaveAttribute('aria-busy', 'true');
      expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('home-workshop')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Fetch my tools/ })).not.toBeInTheDocument();

      // Probe lands ok: straight to the workshop, with no tools beat in between.
      resolveProbe({ ok: true, modelCount: 3 });
      expect(await screen.findByTestId('meester-welcome')).toHaveAttribute(
        'data-welcome-state',
        'ready',
      );
      expect(screen.queryByText(/I need my tools/)).not.toBeInTheDocument();
    } finally {
      timeline.empty = false;
    }
  });

  it('opens an established workshop while a provider probe is still pending', async () => {
    vi.mocked(api.getSystemHomeInfo).mockResolvedValue({ usage: { everUsed: true } } as never);
    try {
      vi.mocked(api.testProvider).mockReturnValue(new Promise(() => {}));
      render(<HomeView />);
      await screen.findByTestId('home-workshop');
      expect(screen.getByTestId('chat-composer')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Fetch my tools/ })).not.toBeInTheDocument();
    } finally {
      vi.mocked(api.getSystemHomeInfo).mockResolvedValue({ usage: { everUsed: false } } as never);
    }
  });

  describe('first run', () => {
    beforeEach(() => {
      vi.mocked(api.getSystemHomeInfo).mockResolvedValue({ usage: { everUsed: false } } as never);
      timeline.empty = true;
      vi.mocked(api.listMlxModels).mockResolvedValue({ models: [] } as never);
      vi.mocked(api.listMlxActiveInstalls).mockResolvedValue({ installs: [] } as never);
      vi.mocked(api.listLlamaCppActiveInstalls).mockResolvedValue({ installs: [] } as never);
    });
    afterEach(() => {
      timeline.empty = false;
    });

    it.each(['mlx', 'llama-cpp'] as const)(
      'keeps a healthy %s engine with no installed models on the meester asking for tools',
      async (provider) => {
        vi.mocked(api.getConfig).mockResolvedValue({
          provider,
          meesterGezelId: 'gz-meester',
          defaultModel: { [provider]: 'recommended-model' },
        } as never);
        vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);

        render(<HomeView />);

        const welcome = await screen.findByTestId('meester-welcome');
        await waitFor(() => expect(welcome.dataset.welcomeState).toBe('needs-download'));
        expect(screen.getByRole('button', { name: /^Fetch my tools/ })).toBeInTheDocument();
        // One surface: the workshop, not a separate setup page.
        expect(screen.getByTestId('home-workshop')).toBeInTheDocument();
      },
    );

    // One thing at a time: the ask used to share the screen with the interest
    // picker, the first projects, the film and the helpers.
    it('asks for the tools and nothing else, with Send still held', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        defaultModel: { 'llama-cpp': 'recommended-model' },
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);

      render(<HomeView />);

      await screen.findByRole('button', { name: /^Fetch my tools/ });
      expect(screen.getByText(/Change what I'm allowed to do/)).toBeInTheDocument();
      expect(
        screen.queryByRole('group', { name: 'Something to start with' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId('home-intro-article')).not.toBeInTheDocument();
      expect(screen.queryByText(/in your own words/)).not.toBeInTheDocument();
      expect(screen.getByTestId('chat-composer')).toHaveAttribute('data-send-when-ready', 'false');
    });

    it('opens the rest of the welcome, and lets Send hold a first request, once the tools are downloading', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        defaultModel: { 'llama-cpp': 'recommended-model' },
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);
      vi.mocked(api.listLlamaCppActiveInstalls).mockResolvedValue({
        installs: [
          {
            catalogId: 'recommended-model',
            bytesWritten: 1024 ** 3,
            totalBytes: 4 * 1024 ** 3,
            phase: 'downloading',
            startedAt: '2026-11-09T10:00:00.000Z',
          },
        ],
      } as never);

      render(<HomeView />);

      const welcome = await screen.findByTestId('meester-welcome');
      await waitFor(() => expect(welcome.dataset.welcomeState).toBe('installing'));
      expect(screen.getByText(/^Fetching my tools · 1\.0 GB of 4\.0 GB/)).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Something to start with' })).toBeInTheDocument();
      expect(screen.getByText(/Write your first request below and press Send/)).toBeInTheDocument();
      expect(screen.getByTestId('chat-composer')).toHaveAttribute('data-send-when-ready', 'true');
    });

    // A model on disk with its engine still to fetch said "I'm ready", and the
    // first message failed on the engine download.
    it('is not ready while the engine that runs the model is missing', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        defaultModel: { 'llama-cpp': 'recommended-model' },
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 1 } as never);
      vi.mocked(api.listLlamaCppModels).mockResolvedValue({
        models: [{ id: 'recommended-model', name: 'Recommended' }],
      } as never);
      vi.mocked(api.getNativeEngineStatus).mockResolvedValue({
        release: 'native-v1',
        pinned: true,
        platformKey: 'win32-x64',
        engines: [{ name: 'llama-server', installed: false }],
      } as never);
      vi.mocked(api.ensureNativeEngine).mockReturnValue(new Promise(() => {}) as never);
      try {
        render(<HomeView />);
        const welcome = await screen.findByTestId('meester-welcome');
        await waitFor(() => expect(welcome.dataset.welcomeState).toBe('engine'));
        expect(screen.queryByText("I'm ready. What shall we make?")).not.toBeInTheDocument();
      } finally {
        vi.mocked(api.getNativeEngineStatus).mockResolvedValue({} as never);
        vi.mocked(api.listLlamaCppModels).mockResolvedValue({ models: [] } as never);
      }
    });

    it('is a conversation with the meester, not a setup form', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        defaultModel: { 'llama-cpp': 'recommended-model' },
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);

      render(<HomeView />);

      await screen.findByRole('button', { name: /^Fetch my tools/ });
      // The security posture and the preferences are defaults now, changed
      // later in Settings; the greeting tab would greet a second time.
      expect(
        screen.queryByRole('radiogroup', { name: 'Security posture' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: GREETING_TAB })).not.toBeInTheDocument();
      expect(screen.getByText(/Change what I'm allowed to do/)).toBeInTheDocument();
    });

    it('sends a disconnected cloud provider to Settings from the welcome', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'copilot',
        hasGithubToken: false,
        meesterGezelId: 'gz-meester',
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: false, error: 'not signed in' } as never);

      render(<HomeView />);

      const connect = await screen.findByRole('button', { name: 'Connect an AI' });
      expect(screen.queryByRole('tab', { name: /GitHub Copilot/ })).not.toBeInTheDocument();
      const events: CustomEvent[] = [];
      const handler = (e: Event) => events.push(e as CustomEvent);
      window.addEventListener('gezel:navigate', handler);
      fireEvent.click(connect);
      window.removeEventListener('gezel:navigate', handler);
      expect(events.at(-1)?.detail).toEqual({ view: 'settings', section: 'defaults' });
    });

    it('lets a phone host draw its model list in the welcome, then carries on when one is ready', async () => {
      const bridge = window.__GEZEL__;
      const renderModelSettings = vi.fn(() => <div>Native model download controls</div>);
      window.__GEZEL__ = { ...bridge!, renderModelSettings };
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
      } as never);
      vi.mocked(api.testProvider).mockResolvedValue({
        ok: false,
        error: 'Choose a chat model',
      } as never);
      try {
        render(<HomeView platform="mobile" />);
        expect(await screen.findByText('Native model download controls')).toBeVisible();
        expect(renderModelSettings).toHaveBeenCalledWith({ setup: true });
        const workshop = screen.getByTestId('home-workshop');

        vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 1 } as never);
        fireEvent(window, new CustomEvent('gezel:config-updated'));

        expect(await screen.findByText("I'm ready. What shall we make?")).toBeInTheDocument();
        expect(screen.queryByText('Native model download controls')).not.toBeInTheDocument();
        // The same surface carried on; nothing swapped the page out.
        expect(screen.getByTestId('home-workshop')).toBe(workshop);
      } finally {
        window.__GEZEL__ = bridge;
      }
    });
  });

  it('does not require a locally installed model when a cloud provider is connected', async () => {
    vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);

    render(<HomeView />);

    expect(await screen.findByTestId('home-workshop')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: GREETING_TAB })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect an AI' })).not.toBeInTheDocument();
  });

  it('loads config and projects on mount', async () => {
    render(<HomeView />);
    await waitFor(() => {
      expect(api.getConfig).toHaveBeenCalled();
    });
    expect(api.listProjects).toHaveBeenCalled();
  });

  it('greets with the time of day and no Meester heading', async () => {
    render(<HomeView />);
    await openTab(GREETING_TAB);
    await waitFor(() => {
      expect(screen.getByText(/^Good (morning|afternoon|evening)\.$/)).toBeInTheDocument();
    });
    // The old "Meester <name>" section heading is gone in the refresh.
    expect(screen.queryByRole('heading', { name: /Meester/i })).not.toBeInTheDocument();
  });

  it('runs the provider probe automatically for Copilot when configured', async () => {
    render(<HomeView />);
    await waitFor(() => {
      expect(api.testProvider).toHaveBeenCalledWith('copilot');
    });
  });

  it.each([
    ['openai', { hasOpenaiApiKey: false }],
    ['anthropic', { hasAnthropicApiKey: false }],
  ] as const)('skips the auto-probe when %s is selected without a key', async (provider, key) => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider, ...key } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(api.getConfig).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(api.testProvider).not.toHaveBeenCalled();
  });

  it.each([
    ['openai', { hasOpenaiApiKey: true }],
    ['anthropic', { hasAnthropicApiKey: true }],
  ] as const)('auto-probes %s when its API key is configured', async (provider, key) => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider, ...key } as never);
    render(<HomeView />);

    await waitFor(() => expect(api.testProvider).toHaveBeenCalledWith(provider));
  });

  it('does not render or poll the crew rail', async () => {
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByTestId('home-workshop')).toBeInTheDocument();
    });
    expect(screen.queryByText('The crew today')).not.toBeInTheDocument();
    expect(api.getQueueStatus).not.toHaveBeenCalled();
  });

  it('tracks active-project jobs for status without rendering a jobs rail', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'proj-1', name: 'Choplifter' }],
    } as never);
    const now = new Date().toISOString();
    vi.mocked(api.listProjectTasks).mockResolvedValue({
      tasks: [
        {
          ref: 'proj-1/1',
          projectId: 'proj-1',
          num: 1,
          title: 'Helicopter lift feels floaty',
          status: 'active',
          assignee: { kind: 'gezel', gezelId: 'gz-2' },
          createdAt: now,
        },
        {
          ref: 'proj-1/2',
          projectId: 'proj-1',
          num: 2,
          title: 'Rescued hostages do not board',
          status: 'paused',
          assignee: { kind: 'user' },
          createdAt: now,
        },
        {
          ref: 'proj-1/3',
          projectId: 'proj-1',
          num: 3,
          title: 'Add enemy tank fire',
          status: 'complete',
          assignee: { kind: 'user' },
          createdAt: now,
        },
      ],
    } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(api.listProjectTasks).toHaveBeenCalledWith('proj-1');
      expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
    });
    expect(screen.queryByText(/^Jobs in /)).not.toBeInTheDocument();
    expect(screen.queryByText('Helicopter lift feels floaty')).not.toBeInTheDocument();
  });

  it('does not count the shared library indexing job on a new Home', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'default', name: 'Default' },
        {
          id: 'shared',
          name: 'Shared Library',
          properties: { 'gezel.sharedLibrary': '1' },
        },
      ],
    } as never);
    vi.mocked(api.listProjectTasks).mockImplementation(
      async (projectId) =>
        ({
          tasks:
            projectId === 'shared'
              ? [
                  {
                    ref: 'shared/1',
                    projectId: 'shared',
                    status: 'active',
                    assignee: { kind: 'user' },
                    origin: { kind: 'system-job', jobId: 'boekwachter-indexing' },
                  },
                ]
              : [],
        }) as never,
    );

    render(<HomeView />);
    await waitFor(() => expect(api.listProjectTasks).toHaveBeenCalledWith('default'));
    expect(api.listProjectTasks).not.toHaveBeenCalledWith('shared');
    expect(screen.queryByText('1 waiting on you')).not.toBeInTheDocument();
  });

  it('does not count a legacy system job kept in Default as pending user work', async () => {
    vi.mocked(api.listProjectTasks).mockResolvedValue({
      tasks: [
        {
          ref: 'default/1',
          projectId: 'default',
          status: 'active',
          assignee: { kind: 'user' },
          origin: { kind: 'system-job', jobId: 'boekwachter-indexing' },
        },
        {
          ref: 'default/2',
          projectId: 'default',
          status: 'active',
          assignee: { kind: 'user' },
        },
      ],
    } as never);

    render(<HomeView />);
    await waitFor(() => expect(screen.getByText('1 waiting on you')).toBeInTheDocument());
    expect(screen.queryByText('2 waiting on you')).not.toBeInTheDocument();
  });

  it('recognizes the shared library by marker when its ID collides with a user project', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'copilot',
      hasGithubToken: true,
      meesterGezelId: 'gz-meester',
      recentTabs: [{ kind: 'project', id: 'shared-library', at: Date.now() }],
    } as never);
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'default', name: 'Default' },
        { id: 'shared', name: 'My shared project' },
        {
          id: 'shared-library',
          name: 'Shared Library',
          properties: { 'gezel.sharedLibrary': '1' },
        },
      ],
    } as never);

    render(<HomeView />);
    await waitFor(() => expect(api.listProjectTasks).toHaveBeenCalledWith('shared'));
    expect(api.listProjectTasks).not.toHaveBeenCalledWith('shared-library');
  });

  it('does not render the workshop side rail', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'default', name: 'default' },
        { id: 'proj-1', name: 'Choplifter' },
      ],
    } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByTestId('home-workshop')).toBeInTheDocument();
    });
    expect(screen.queryByText('On your bench')).not.toBeInTheDocument();
    expect(screen.queryByText('The crew today')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Jobs in /)).not.toBeInTheDocument();
    expect(document.querySelector('.home-workshop-rail')).not.toBeInTheDocument();
  });

  it('tracks pending questions without rendering an approval rail card', async () => {
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [
        {
          id: 'q1',
          projectId: 'default',
          gezelId: 'gz-meester',
          sessionId: 's1',
          prompt: 'Run npx tsx to check the frame timing?',
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
    });
    expect(screen.queryByText('Awaiting your nod')).not.toBeInTheDocument();
    expect(screen.queryByText('Run npx tsx to check the frame timing?')).not.toBeInTheDocument();
  });

  // The chip looked like a button and did nothing; the only way to the
  // question was the titlebar or scrolling the thread.
  it('opens the Updates drawer from the chip when a question waits', async () => {
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [
        {
          id: 'q1',
          projectId: 'default',
          gezelId: 'gz-meester',
          sessionId: 's1',
          prompt: 'Approve?',
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    const opened = vi.fn();
    window.addEventListener('gezel:open-updates', opened);
    try {
      render(<HomeView />);
      const chip = await screen.findByRole('button', { name: /1 waiting on you/ });
      fireEvent.click(chip);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened.mock.calls[0]![0].detail).toEqual({ section: 'needs-you' });
    } finally {
      window.removeEventListener('gezel:open-updates', opened);
    }
  });

  // Finished work is counted by the title bar's Activity key, so Home neither
  // repeats it in a chip nor counts it as waiting.
  it('neither repeats finished work in a chip nor counts it as waiting', async () => {
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [
        {
          id: 'q-ready',
          projectId: 'default',
          gezelId: 'gz-meester',
          sessionId: 's1',
          prompt: '**Weekly posts** is finished.',
          taskRef: 'default/2',
          intent: { kind: 'task-finished', taskRef: 'default/2' },
          createdAt: new Date().toISOString(),
        },
        {
          id: 'q-ask',
          projectId: 'default',
          gezelId: 'gz-meester',
          sessionId: 's1',
          prompt: 'Approve?',
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    render(<HomeView />);
    // The waiting chip proves the questions loaded before the absence is read.
    await screen.findByRole('button', { name: /1 waiting on you/ });
    expect(screen.queryByText(/ready for you/)).not.toBeInTheDocument();
  });

  it('opens the owner task from the chip when only a task waits', async () => {
    vi.mocked(api.listProjectTasks).mockResolvedValue({
      tasks: [
        {
          ref: 'default/4',
          projectId: 'default',
          num: 4,
          title: 'Sign the lease',
          status: 'active',
          assignee: { kind: 'user' },
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    const tabs: unknown[] = [];
    const onTab = (e: Event) => tabs.push((e as CustomEvent).detail);
    window.addEventListener('gezel:open-tab', onTab);
    try {
      render(<HomeView />);
      fireEvent.click(await screen.findByRole('button', { name: /1 waiting on you/ }));
      expect(tabs).toContainEqual({ kind: 'task', ref: 'default/4' });
    } finally {
      window.removeEventListener('gezel:open-tab', onTab);
    }
  });

  // The chip counted questions fetched once at mount. Dismissing them from
  // the titlebar Updates drawer left the greeting insisting two things were
  // still waiting, minutes after the user had cleared both.
  it('drops the chip when the pending questions are answered elsewhere', async () => {
    const question = {
      id: 'q1',
      projectId: 'default',
      gezelId: 'gz-meester',
      sessionId: 's1',
      prompt: 'Approve?',
      createdAt: new Date().toISOString(),
    };
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [question] } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
    });

    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [] } as never);
    events.push({
      sessionId: 's1',
      gezelId: 'gz-meester',
      projectId: 'default',
      event: { type: 'question_answered', question: { ...question, answer: { at: 'now' } } },
    });

    await waitFor(() => {
      expect(screen.queryByText('1 waiting on you')).not.toBeInTheDocument();
    });
  });

  it('shows only the actionable chip — never ambient status about projects', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'default', name: 'default' },
        { id: 'proj-1', name: 'Choplifter' },
      ],
    } as never);
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [
        {
          id: 'q1',
          projectId: 'proj-1',
          gezelId: 'gz-meester',
          sessionId: 's1',
          prompt: 'Approve?',
          createdAt: new Date().toISOString(),
        },
      ],
    } as never);
    render(<HomeView />);
    await waitFor(() => {
      expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
    });
    expect(screen.queryByText('Ready to work')).not.toBeInTheDocument();
    expect(screen.queryByText('Choplifter on the bench')).not.toBeInTheDocument();
    expect(screen.queryByText('2 projects open')).not.toBeInTheDocument();
  });

  it('opens on the greeting, with the conversation one tab away', async () => {
    render(<HomeView />);
    expect(await greetingTab()).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Tip of the day')).toBeInTheDocument();

    await openTab('Chat with Brigitte');
    const chat = screen.getByRole('tabpanel', { name: 'Chat with Brigitte' });
    expect(chat).toContainElement(screen.getByTestId('chat-composer'));
    expect(chat).not.toHaveAttribute('inert');
    expect(screen.queryByText('Tip of the day')).not.toBeInTheDocument();
  });

  // The Meester introduces themselves in the conversation.
  it('opens on the conversation for someone who has not used Gezel yet', async () => {
    vi.mocked(api.getSystemHomeInfo).mockResolvedValue({ usage: { everUsed: false } } as never);
    render(<HomeView />);
    await chatTab();
    await waitFor(() => expect(shownTab()).toBe('Chat with Brigitte'));
    expect(screen.getAllByRole('tab')[0]).toHaveTextContent(GREETING_TAB);
  });

  // The app menu's Chat and a question's notification mean the conversation.
  it('opens the conversation when it is asked for, on screen or away', async () => {
    const home = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <HomeView />
      </Activity>
    );
    const { rerender } = render(home('visible'));
    await greetingTab();
    act(() => requestHomeChat());
    expect(shownTab()).toBe('Chat with Brigitte');

    await openTab('Help');
    rerender(home('hidden'));
    requestHomeChat();
    rerender(home('visible'));
    await waitFor(() => expect(shownTab()).toBe('Chat with Brigitte'));

    // Answered once: the next return stays where the person went.
    await openTab('Help');
    rerender(home('hidden'));
    rerender(home('visible'));
    expect(shownTab()).toBe('Help');
  });

  // The conversation under another tab is the same one, not a new copy: a
  // draft and a streaming reply outlive a look at Create.
  it('opens every tab, keeping the conversation mounted behind it', async () => {
    render(<HomeView />);
    await chatTab();
    const composer = screen.getByTestId('chat-composer');
    for (const name of ['Recent work', 'Create', 'Help', GREETING_TAB]) {
      await openTab(name);
      expect(screen.getByRole('tabpanel', { name })).toBeVisible();
      expect(screen.getByTestId('chat-composer')).toBe(composer);
      expect(composer.closest('[inert]')).not.toBeNull();
    }
    await openTab('Chat with Brigitte');
    expect(screen.getByTestId('chat-composer')).toBe(composer);
    expect(composer.closest('[inert]')).toBeNull();
  });

  it('keeps a tab the person chose when the introduction loads after it', async () => {
    const props = {
      projects: [],
      meesterGezelId: 'gz-meester',
      meesterName: 'Brigitte',
      meesterIcon: null,
      meesterPoppetje: null,
      meesterIconOverride: false,
    };
    const config = { provider: 'copilot' } as never;
    render(<HomeWorkshop config={config} {...props} />);
    await openTab('Help');
    timeline.empty = true;
    try {
      await screen.findByRole('heading', { name: /I run things here/, hidden: true });
      expect(screen.getByTestId('home-intro-article')).toBeInTheDocument();
      expect(shownTab()).toBe('Help');
    } finally {
      timeline.empty = false;
    }
  });

  describe('taking over from the start screen', () => {
    const view = {
      tab: 'greeting' as const,
      article: 0,
      scroll: 0,
      draft: '',
      focused: false,
      selectionStart: 0,
      selectionEnd: 0,
    };
    function startScreen(state: StartupHomeView) {
      const accepted = vi.fn();
      window.__GEZEL_STARTUP__ = {
        state: () => state,
        reading: () => document.createElement('section'),
        connect: (accept) => void accept(state).then(accepted),
      };
      return accepted;
    }
    afterEach(() => {
      delete window.__GEZEL_STARTUP__;
    });

    const REPORT = {
      headline: 'Two reports are ready',
      report: 'The research notes are done.',
      generatedAt: new Date().toISOString(),
      trigger: 'auto',
      actions: [],
    };
    const morningCard = {
      id: 'night-at-launch',
      projectId: 'default',
      gezelId: 'gz-meester',
      sessionId: '',
      prompt: 'The night shift finished 1 task.',
      createdAt: new Date().toISOString(),
      intent: { kind: 'night-shift-review', windowKey: '2026-08-01', reports: [] },
    };

    it('leaves the report it was showing in place, whatever the night made', async () => {
      const host = window.__GEZEL__ as unknown as Record<string, unknown>;
      host.startupHome = {
        snapshot: {
          status: { headline: REPORT.headline, content: REPORT.report, at: REPORT.generatedAt },
        },
      };
      vi.mocked(api.getMeesterStatus).mockResolvedValue({
        report: REPORT,
        running: false,
      } as never);
      vi.mocked(api.listQuestions).mockResolvedValue({ questions: [morningCard] } as never);
      try {
        const accepted = startScreen(view);
        render(<HomeView />);
        await waitFor(() => expect(accepted).toHaveBeenCalled());
        expect(await screen.findByRole('tab', { name: 'Night shift' })).toBeInTheDocument();
        expect(shownTab()).toMatch(GREETING_TAB);
        expect(await screen.findByText(REPORT.headline)).toBeVisible();
      } finally {
        delete host.startupHome;
        vi.mocked(api.getMeesterStatus).mockResolvedValue({
          report: null,
          running: false,
        } as never);
      }
    });

    it('holds a greeting with only a tip until questions are known, so a morning card opens in its place', async () => {
      let answer!: (value: unknown) => void;
      vi.mocked(api.listQuestions).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }) as never,
      );
      const accepted = startScreen(view);
      render(<HomeView />);
      await greetingTab();
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(accepted).not.toHaveBeenCalled();
      answer({ questions: [morningCard] });
      await waitFor(() => expect(accepted).toHaveBeenCalled());
      expect(shownTab()).toBe('Night shift');
      expect(document.querySelector('.startup-reading-overlay')).toBeNull();
    });

    it('opens the conversation for someone who chose Chat, and keeps it', async () => {
      vi.mocked(api.listQuestions).mockResolvedValue({ questions: [morningCard] } as never);
      const accepted = startScreen({ ...view, tab: 'chat' });
      render(<HomeView />);
      await waitFor(() => expect(accepted).toHaveBeenCalled());
      expect(await screen.findByRole('tab', { name: 'Night shift' })).toBeInTheDocument();
      expect(shownTab()).toBe('Chat with Brigitte');
      expect(document.querySelector('.startup-reading-overlay')).toBeNull();
    });

    it('stays on the page the person was reading', async () => {
      startScreen({ ...view, tab: 'tour' });
      render(<HomeView />);
      expect(await screen.findByRole('tab', { name: 'Help' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });
  });

  it('switches to the "what is gezel" tour tab', async () => {
    render(<HomeView />);
    const tourTab = await screen.findByRole('tab', { name: 'Help' });
    expect(tourTab).toHaveAttribute('aria-selected', 'false');
    await openTab('Help');
    expect(tourTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('home-intro-article')).toBeInTheDocument();
  });

  describe('the folder question', () => {
    beforeEach(() => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'copilot',
        hasGithubToken: true,
        meesterGezelId: 'gz-meester',
        onboarding: { firstResultOpenedAt: '2026-12-01T10:00:00Z' },
      } as never);
      vi.mocked(api.listWellKnownFolders).mockResolvedValue({ folders: [] } as never);
    });

    it('is asked on the greeting Home opens on', async () => {
      render(<HomeView />);
      expect(await screen.findByTestId('folder-invite')).toBeVisible();
      expect(shownTab()).toMatch(GREETING_TAB);
    });

    it('is not asked of someone who already connected a folder', async () => {
      vi.mocked(api.listProjects).mockResolvedValue({
        projects: [{ id: 'default' }, { id: 'photos', workingDir: '/photos' }],
      } as never);
      render(<HomeView />);
      expect(await screen.findByText('Tip of the day')).toBeVisible();
      expect(screen.queryByTestId('folder-invite')).toBeNull();
    });
  });

  it('keeps an unread night review under Night shift and removes the tab after dismissal', async () => {
    const question = {
      id: 'night-review',
      projectId: 'default',
      gezelId: 'gz-meester',
      sessionId: 's1',
      prompt: 'Your overnight review is ready.',
      createdAt: new Date().toISOString(),
      intent: {
        kind: 'night-shift-review',
        windowKey: '2026-07-29',
        reports: [],
        tasksCompleted: 0,
      },
    };
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [question] } as never);
    const user = userEvent.setup();
    render(<HomeView />);
    expect(await screen.findByTestId('morning-panel')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Night shift' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(screen.getByRole('tab', { name: GREETING_TAB }));
    expect(screen.getByText('Tip of the day')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Night shift' }));
    expect(screen.getByRole('tabpanel', { name: 'Night shift' })).toBeVisible();

    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [] } as never);
    events.push({
      sessionId: 's1',
      gezelId: 'gz-meester',
      projectId: 'default',
      event: { type: 'question_answered', question: { ...question, answer: { at: 'now' } } },
    });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Night shift' })).toBeNull());
    expect(shownTab()).toMatch(GREETING_TAB);
  });

  // A per-mount latch opened the review over the conversation on each return.
  it('opens on a morning card once per launch, and again for the next card', async () => {
    const card = (id: string, windowKey: string) => ({
      id,
      projectId: 'default',
      gezelId: 'gz-meester',
      sessionId: '',
      prompt: 'The night shift finished 1 task.',
      createdAt: new Date().toISOString(),
      intent: { kind: 'night-shift-review', windowKey, reports: [], tasksCompleted: 1 },
    });
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [card('night-1', '2026-07-28')],
    } as never);
    const first = render(<HomeView />);
    expect(await screen.findByTestId('morning-panel')).toBeVisible();
    first.unmount();

    render(<HomeView />);
    expect(await screen.findByRole('tab', { name: 'Night shift' })).toBeInTheDocument();
    expect(shownTab()).toMatch(GREETING_TAB);
    expect(screen.queryByTestId('morning-panel')).toBeNull();

    const next = card('night-2', '2026-07-29');
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [next] } as never);
    events.push({
      sessionId: '',
      gezelId: 'gz-meester',
      projectId: 'default',
      event: { type: 'question_asked', question: next },
    });
    expect(await screen.findByTestId('morning-panel')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Night shift' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  // The app keeps Home alive while the person is elsewhere, so the tab stands
  // on return. A failed turn's Retry could not be reached behind it (2026-10-11).
  it.each([
    ['stays on the review Home opened', null, 'Night shift'],
    ['shows the conversation for a failed turn', { failedTurn: true, latestReplyAt: null }, 'Chat'],
    [
      'shows the conversation for a reply that arrived meanwhile',
      { failedTurn: false, latestReplyAt: '2999-01-01T00:00:00Z' },
      'Chat',
    ],
  ])('on coming back, %s', async (_name, attention, expected) => {
    vi.mocked(api.listQuestions).mockResolvedValue({
      questions: [
        {
          id: 'night-kept',
          projectId: 'default',
          gezelId: 'gz-meester',
          sessionId: '',
          prompt: 'The night shift finished 1 task.',
          createdAt: new Date().toISOString(),
          intent: { kind: 'night-shift-review', windowKey: '2026-07-31', reports: [] },
        },
      ],
    } as never);
    const home = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <HomeView />
      </Activity>
    );
    const { rerender } = render(home('visible'));
    expect(await screen.findByTestId('morning-panel')).toBeVisible();
    rerender(home('hidden'));
    timeline.attention = attention;
    rerender(home('visible'));
    await waitFor(() => expect(shownTab()).toMatch(new RegExp(`^${expected}`)));
  });

  // The greeting is Home's own choice too, so the same holds behind it.
  it('on coming back, shows a reply that arrived behind the greeting', async () => {
    const home = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <HomeView />
      </Activity>
    );
    const { rerender } = render(home('visible'));
    await greetingTab();
    rerender(home('hidden'));
    timeline.attention = { failedTurn: false, latestReplyAt: '2999-01-01T00:00:00Z' };
    rerender(home('visible'));
    await waitFor(() => expect(shownTab()).toBe('Chat with Brigitte'));
  });

  it('leaves someone writing where they are when a morning card arrives', async () => {
    render(<HomeView />);
    await openTab('Chat with Brigitte');
    await userEvent.setup().click(screen.getByRole('button', { name: 'mock send' }));
    const question = {
      id: 'night-late',
      projectId: 'default',
      gezelId: 'gz-meester',
      sessionId: '',
      prompt: 'The night shift finished 1 task.',
      createdAt: new Date().toISOString(),
      intent: { kind: 'night-shift-review', windowKey: '2026-07-30', reports: [] },
    };
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [question] } as never);
    events.push({
      sessionId: '',
      gezelId: 'gz-meester',
      projectId: 'default',
      event: { type: 'question_asked', question },
    });
    expect(await screen.findByRole('tab', { name: 'Night shift' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(shownTab()).toBe('Chat with Brigitte');
  });

  it('cycles the tip of the day', async () => {
    render(<HomeView />);
    await openTab(GREETING_TAB);
    await waitFor(() => {
      expect(screen.getByText(/Give Gezel a folder to look after/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show another tip' }));
    expect(screen.getByText(/Most of getting great work/)).toBeInTheDocument();
  });
});
