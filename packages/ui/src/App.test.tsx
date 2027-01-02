import { OFFLINE_RUNTIME_CAPABILITIES } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OUTPUT_PANE_MAXIMIZED_EVENT,
  OUTPUT_PANE_RESTORE_EVENT,
} from './components/output-pane-maximize.js';
import { consumeOpenFile } from './components/pending-open-file.js';
import { createMockApi } from './test-utils/mockApi.js';

vi.mock('./api.js', () => ({
  api: createMockApi({
    allEventsUrl: vi.fn(() => 'http://127.0.0.1:0/api/chat/events'),
    authHeader: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
    getFetch: vi.fn(() => fetch),
  }),
}));
vi.mock('./components/ClaudeCliPoolPill.js', () => ({
  ClaudeCliPoolPill: () => <span data-testid="claude-pool-pill" />,
}));
vi.mock('./components/EngineStatusPill.js', () => ({
  EngineStatusPill: () => <span data-testid="engine-pill" />,
}));
vi.mock('./components/GrantConsentDialog.js', () => ({ GrantConsentDialog: () => null }));
vi.mock('./components/ModelBundleControls.js', () => ({
  ModelBundleImportController: () => null,
}));
vi.mock('./components/Sidebar.js', () => ({
  Sidebar: ({
    activeProjectIds,
    activeGezelIds,
    onSelect,
  }: {
    activeProjectIds?: Set<string>;
    activeGezelIds?: Set<string>;
    onSelect: (selection: { kind: 'project'; id: string; lastOpenedAt: number }) => void;
  }) => (
    <div data-testid="sidebar-active-turns">
      <button
        type="button"
        onClick={() => onSelect({ kind: 'project', id: 'mobile-project', lastOpenedAt: 1 })}
      >
        Open mobile project
      </button>
      <span data-testid="active-project-ids">{[...(activeProjectIds ?? [])].sort().join(',')}</span>
      <span data-testid="active-gezel-ids">{[...(activeGezelIds ?? [])].sort().join(',')}</span>
    </div>
  ),
}));
vi.mock('./components/TabContent.js', () => ({
  TabContent: ({ tab }: { tab: { kind: string; id?: string } }) => (
    <div>
      {`${tab.kind}:${tab.id ?? ''}`}
      <input aria-label="Project draft" />
    </div>
  ),
}));
vi.mock('./components/ReportErrorLink.js', () => ({ ReportErrorLink: () => null }));
vi.mock('./components/TitlebarSearch.js', () => ({ TitlebarSearch: () => null }));
vi.mock('./embedded/EmbeddedChat.js', () => ({ EmbeddedChat: () => null }));
vi.mock('./settings-nav.js', () => ({
  openSettingsSection: vi.fn(),
  requestSettingsSection: vi.fn(),
}));
vi.mock('./shared-chat-events.js', () => ({
  streamSharedAllChatEvents: async function* () {},
}));
vi.mock('./sidebar-side.js', () => ({ syncSidebarSideFromConfig: vi.fn() }));
vi.mock('./theme.js', () => ({ syncThemeFromConfig: vi.fn() }));
const home = vi.hoisted(() => ({ crash: false }));
vi.mock('./views/HomeView.js', () => ({
  HomeView: () => {
    if (home.crash) throw new Error('Home could not draw');
    return <div>Home view</div>;
  },
}));

const { App } = await import('./App.js');
const { api } = await import('./api.js');

// In 1.26362 a crash in Home, the one view without an error screen, emptied the window.
describe('a crash in Home', () => {
  afterEach(() => {
    home.crash = false;
    vi.restoreAllMocks();
  });

  it('shows the error screen, keeps the rest of the window, and recovers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.localStorage.clear();
    home.crash = true;
    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Home could not draw');
    expect(screen.getByTestId('app-header')).toBeInTheDocument();

    home.crash = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Home view')).toBeInTheDocument();
  });
});

describe('Responsive navigation in the desktop app', () => {
  let narrow = true;
  let mediaEvents: EventTarget;

  beforeEach(() => {
    window.localStorage.clear();
    narrow = true;
    mediaEvents = new EventTarget();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        get matches() {
          return narrow;
        },
        addEventListener: mediaEvents.addEventListener.bind(mediaEvents),
        removeEventListener: mediaEvents.removeEventListener.bind(mediaEvents),
      })),
    );
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  });

  it('shows the engine and queue keys but no daemon management on an offline host', async () => {
    const bridge = window.__GEZEL__;
    window.__GEZEL__ = { ...bridge!, capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    // A phone with a model, so it is past first run (which hides the engine).
    const probe = vi.mocked(api.testProvider).getMockImplementation();
    vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 1 } as never);
    try {
      render(<App />);
      const header = await screen.findByTestId('app-header');
      expect(within(header).getByRole('button', { name: /Activity —/ })).toBeInTheDocument();
      expect(within(header).getByTestId('engine-pill')).toBeInTheDocument();
      expect(within(header).queryByTestId('claude-pool-pill')).toBeNull();
    } finally {
      window.__GEZEL__ = bridge;
      vi.mocked(api.testProvider).mockImplementation(probe ?? (async () => undefined as never));
    }
  });

  it('keeps Activity available on both narrow and wide windows with the engine separate', async () => {
    render(<App />);
    const key = await screen.findByRole('button', { name: /Activity —/ });
    expect(screen.queryByRole('button', { name: /^Updates/ })).toBeNull();
    expect(screen.getByTestId('engine-pill')).toBeInTheDocument();
    act(() => {
      narrow = false;
      mediaEvents.dispatchEvent(new Event('change'));
    });
    expect(screen.getByRole('button', { name: /Activity —/ })).toBe(key);
    expect(screen.getByTestId('engine-pill')).toBeInTheDocument();
  });

  it('opens navigation on a phone, routes through the same project view, and keeps drafts on resize', async () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'Open mobile project' })).toBeVisible();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByText('Your workshop')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open mobile project' }));
    expect(await screen.findByText('project:mobile-project')).toBeVisible();
    expect(JSON.parse(window.localStorage.getItem('gezel:nav:selection') ?? '{}').id).toBe(
      'mobile-project',
    );
    const draft = screen.getByRole('textbox', { name: 'Project draft' });
    fireEvent.change(draft, { target: { value: 'Keep this draft' } });
    const navigation = screen.getByRole('button', { name: 'Navigation' });
    expect(navigation.closest('header')).toBe(screen.getByTestId('app-header'));
    expect(navigation.textContent).toBe('');
    expect(navigation.querySelector('.app-header-navigation-icon')).toBeInTheDocument();
    expect(document.querySelector('.app-compact-navigation')).not.toBeInTheDocument();
    expect(navigation).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(navigation);
    expect(draft).not.toBeVisible();
    expect(navigation).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(navigation);
    expect(draft).toBeVisible();
    fireEvent.click(navigation);
    fireEvent.click(screen.getByRole('button', { name: 'Open mobile project' }));
    expect(draft).toBeVisible();
    expect(draft).toHaveValue('Keep this draft');

    act(() => {
      narrow = false;
      mediaEvents.dispatchEvent(new Event('change'));
    });
    expect(screen.getByRole('button', { name: 'Open mobile project' })).toBeVisible();
    expect(draft).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Navigation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Meester home' })).not.toBeInTheDocument();
    act(() => {
      narrow = true;
      mediaEvents.dispatchEvent(new Event('change'));
    });
    expect(draft).toBeVisible();
    expect(draft).toHaveValue('Keep this draft');
  });

  it('can exit the explicit mobile preview without resetting selection or other URL parameters', async () => {
    narrow = false;
    window.history.replaceState(null, '', '/?layout=mobile&filter=mine#project');
    render(<App />);
    expect(document.querySelector('.app-mobile-preview')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open mobile project' }));
    const draft = await screen.findByRole('textbox', { name: 'Project draft' });
    fireEvent.change(draft, { target: { value: 'Preview draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Exit mobile preview' }));
    expect(document.querySelector('.app-mobile-preview')).not.toBeInTheDocument();
    expect(draft).toHaveValue('Preview draft');
    expect(window.location.search).toBe('?filter=mine');
    expect(window.location.hash).toBe('#project');
    expect(document.documentElement.dataset.layout).toBeUndefined();
  });

  it.each(['desktop', 'mobile', 'preview'])(
    'opens first-run setup over navigation and a restored project in %s mode',
    async (mode) => {
      const bridge = window.__GEZEL__;
      if (mode === 'mobile')
        window.__GEZEL__ = { ...bridge!, capabilities: OFFLINE_RUNTIME_CAPABILITIES };
      if (mode === 'preview') {
        narrow = false;
        window.history.replaceState(null, '', '/?layout=mobile');
      }
      const getConfig = vi.mocked(api.getConfig).getMockImplementation();
      vi.mocked(api.getConfig).mockResolvedValue({ provider: 'llama-cpp' } as never);
      vi.mocked(api.listLlamaCppModels).mockResolvedValue({ models: [] } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 0 } as never);
      window.localStorage.setItem(
        'gezel:nav:selection',
        JSON.stringify({ kind: 'project', id: 'mobile-project', lastOpenedAt: 1 }),
      );
      try {
        render(<App />);
        await waitFor(() => expect(screen.getByText('Home view')).toBeVisible());
        expect(window.localStorage.getItem('gezel:nav:selection')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Navigation' }));
        fireEvent.click(screen.getByRole('button', { name: 'Open mobile project' }));
        // The restored project stayed mounted, hidden, behind setup (kept
        // alive); opening it shows that same view again.
        await waitFor(() => expect(screen.getByText('project:mobile-project')).toBeVisible());
        fireEvent.change(screen.getByRole('textbox', { name: 'Project draft' }), {
          target: { value: 'Keep my offline work' },
        });
        await act(async () =>
          window.dispatchEvent(new CustomEvent('gezel:first-run', { detail: { firstRun: true } })),
        );
        expect(screen.getByRole('textbox', { name: 'Project draft' })).toHaveValue(
          'Keep my offline work',
        );
      } finally {
        window.__GEZEL__ = bridge;
        vi.mocked(api.getConfig).mockImplementation(getConfig!);
      }
    },
  );

  it('keeps the user in place when a later config save re-reads as first run', async () => {
    const getConfig = vi.mocked(api.getConfig).getMockImplementation();
    // A configured install with work already open: setup must not appear.
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'copilot' } as never);
    window.localStorage.setItem(
      'gezel:nav:selection',
      JSON.stringify({ kind: 'project', id: 'mobile-project', lastOpenedAt: 1 }),
    );
    try {
      render(<App />);
      // Compact layout mounts the restored project behind the navigation pane.
      expect(await screen.findByText('project:mobile-project')).toBeInTheDocument();

      // Switching provider before pasting its key reads as "not set up", and
      // every Settings save re-runs that estimate.
      vi.mocked(api.getConfig).mockResolvedValue({ provider: 'openai' } as never);
      vi.mocked(api.testProvider).mockResolvedValue({ ok: false, modelCount: 0 } as never);
      await act(async () => window.dispatchEvent(new CustomEvent('gezel:config-updated')));
      await act(async () => {
        await Promise.resolve();
      });

      // The stored selection survives. Being thrown to Home clears it, which
      // is the part that loses the user's place across a restart too.
      expect(window.localStorage.getItem('gezel:nav:selection')).toContain('mobile-project');
      expect(screen.queryByText('project:mobile-project')).toBeInTheDocument();
    } finally {
      vi.mocked(api.getConfig).mockImplementation(getConfig!);
    }
  });
});

describe('View history', () => {
  let narrow = false;
  let mediaEvents: EventTarget;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    narrow = false;
    mediaEvents = new EventTarget();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        get matches() {
          return narrow;
        },
        addEventListener: mediaEvents.addEventListener.bind(mediaEvents),
        removeEventListener: mediaEvents.removeEventListener.bind(mediaEvents),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const openTab = (detail: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(new CustomEvent('gezel:open-tab', { detail }));
    });

  it('walks back and forward through the views visited', async () => {
    render(<App />);
    const back = await screen.findByTestId('history-back');
    const forward = screen.getByTestId('history-forward');
    expect(back).toBeDisabled();

    openTab({ kind: 'project', id: 'p1' });
    expect(await screen.findByText('project:p1')).toBeInTheDocument();
    openTab({ kind: 'gezel', id: 'g1' });
    expect(await screen.findByText('gezel:g1')).toBeInTheDocument();
    expect(back).toHaveAccessibleName('Back to Project');

    fireEvent.click(back);
    expect(await screen.findByText('project:p1')).toBeInTheDocument();
    fireEvent.click(back);
    expect(await screen.findByText('Home view')).toBeInTheDocument();
    expect(back).toBeDisabled();

    fireEvent.click(forward);
    expect(await screen.findByText('project:p1')).toBeInTheDocument();
    // Alt+Left / Cmd+[ and the mouse's back button step back too.
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    expect(await screen.findByText('Home view')).toBeInTheDocument();
    fireEvent.mouseUp(window, { button: 4 });
    expect(await screen.findByText('project:p1')).toBeInTheDocument();
    fireEvent.mouseUp(window, { button: 3 });
    expect(await screen.findByText('Home view')).toBeInTheDocument();
  });

  it('follows the app menu and leaves keys typed into a field alone', async () => {
    render(<App />);
    openTab({ kind: 'project', id: 'p1' });
    const draft = await screen.findByRole('textbox', { name: 'Project draft' });
    fireEvent.keyDown(draft, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(draft, { key: '[', metaKey: true });
    expect(screen.getByText('project:p1')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new CustomEvent('gezel:navigate', { detail: { view: 'history:back' } }));
    });
    expect(await screen.findByText('Home view')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:navigate', { detail: { view: 'history:forward' } }),
      );
    });
    expect(await screen.findByText('project:p1')).toBeInTheDocument();
  });

  it('forgets a deleted project and everything inside it', async () => {
    render(<App />);
    openTab({ kind: 'project', id: 'p1' });
    openTab({ kind: 'task', ref: 'p1/3' });
    openTab({ kind: 'project', id: 'p2' });
    expect(await screen.findByText('project:p2')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:project-deleted', { detail: { projectId: 'p1' } }),
      );
    });
    fireEvent.click(screen.getByTestId('history-back'));
    expect(await screen.findByText('Home view')).toBeInTheDocument();
    expect(screen.getByTestId('history-back')).toBeDisabled();
  });

  it('lets the phone Back step through views before it opens navigation', async () => {
    narrow = true;
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Open mobile project' }));
    expect(await screen.findByText('project:mobile-project')).toBeVisible();
    expect(screen.queryByTestId('history-back')).toBeNull();
    let handled = false;
    act(() => {
      handled = !window.dispatchEvent(new CustomEvent('gezel:back', { cancelable: true }));
    });
    expect(handled).toBe(true);
    expect(await screen.findByText('Home view')).toBeInTheDocument();
  });
});

describe('Output pane titlebar restore', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('appears only while the output pane is maximized and requests a restore', async () => {
    const restored = vi.fn();
    window.addEventListener(OUTPUT_PANE_RESTORE_EVENT, restored);
    render(<App />);

    expect(screen.queryByRole('button', { name: 'Restore output pane' })).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OUTPUT_PANE_MAXIMIZED_EVENT, { detail: { maximized: true } }),
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Restore output pane' }));
    expect(restored).toHaveBeenCalledOnce();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OUTPUT_PANE_MAXIMIZED_EVENT, { detail: { maximized: false } }),
      );
    });
    expect(screen.queryByRole('button', { name: 'Restore output pane' })).not.toBeInTheDocument();

    window.removeEventListener(OUTPUT_PANE_RESTORE_EVENT, restored);
  });
});

describe('Crew activity menu', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // The mode tooltips' arrow measures itself.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: false, source: null });
    vi.mocked(api.updateConfig).mockImplementation(async (body) => body as never);
    vi.mocked(api.setNightShiftManual).mockResolvedValue({ active: false, source: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('combines execution modes and the moon-labelled Night Shift area', async () => {
    const user = userEvent.setup();
    render(<App />);

    const trigger = await screen.findByRole('button', {
      name: 'Crew activity: Proactive. Click to change.',
    });
    expect(trigger.querySelector('.app-engagement-mode-icon-proactive')).toBeInTheDocument();

    await user.click(trigger);

    const proactive = await screen.findByRole('menuitemradio', { name: /Proactive/ });
    expect(proactive).toHaveAttribute('aria-checked', 'true');
    expect(proactive.querySelector('.app-engagement-mode-icon-proactive')).toBeInTheDocument();
    expect(proactive).toHaveClass('gz-key-active');

    expect(
      screen
        .getByRole('menuitemradio', { name: /Tasks \+ chat/ })
        .querySelector('.app-engagement-mode-icon-scheduled'),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole('menuitemradio', { name: /Chat only/ })
        .querySelector('.app-engagement-mode-icon-reactive'),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole('menuitemradio', { name: /^Off/ })
        .querySelector('.app-engagement-mode-icon-off'),
    ).toBeInTheDocument();
    expect(screen.getByText('Night Shift')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Start the Night Shift now/ })).toBeInTheDocument();
  });

  it('explains the latched mode beneath the tray', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    const readout = await screen.findByText(/it starts work and checks in on projects/);
    expect(readout.closest('.app-engagement-readout')).toHaveTextContent(/^Proactive — Gezel/);
    const order = screen.getAllByRole('menuitemradio').map((item) => item.textContent);
    expect(order).toEqual(['Off', 'Chat only', 'Tasks + chat', 'Proactive']);
  });

  it('lets the keyboard walk the tray without changing activity until a choice is committed', async () => {
    const user = userEvent.setup();
    render(<App />);
    const trigger = await screen.findByRole('button', {
      name: 'Crew activity: Proactive. Click to change.',
    });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    const off = await screen.findByRole('menuitemradio', { name: /^Off/ });
    await waitFor(() => expect(off).toHaveFocus());
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('menuitemradio', { name: /Tasks \+ chat/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('menuitemradio', { name: /Chat only/ })).toHaveFocus();
    expect(screen.getByRole('menuitemradio', { name: /Proactive/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(api.updateConfig).not.toHaveBeenCalled();
    // The focused key's tooltip describes it; the first Escape dismisses the
    // tooltip and the second closes the menu.
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/answers when you ask/);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    expect(api.updateConfig).not.toHaveBeenCalled();

    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: /^Off/ })).toHaveFocus());
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('menuitemradio', { name: /Proactive/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{Enter}');
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({ aiEngagementMode: 'scheduled' }),
    );
    // Committing a mode keeps the menu open so the readout confirms it.
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: /Tasks \+ chat/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('menuitemradio', { name: /Proactive/ })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(document.querySelector('.app-engagement-readout')).toHaveTextContent(
      /^Tasks \+ chat — /,
    );
    await user.keyboard('{Escape}');
    expect(
      await screen.findByRole('button', { name: 'Crew activity: Tasks + chat. Click to change.' }),
    ).toHaveFocus();
  });

  it('shows the pick before the save returns and falls back when it fails', async () => {
    const user = userEvent.setup();
    let rejectSave!: (error: Error) => void;
    vi.mocked(api.updateConfig).mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectSave = reject;
        }),
    );
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );
    await user.click(screen.getByRole('menuitemradio', { name: /Chat only/ }));

    expect(screen.getByRole('menuitemradio', { name: /Chat only/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(document.querySelector('.app-engagement-readout')).toHaveTextContent(/^Chat only — /);

    await act(async () => rejectSave(new Error('offline')));
    expect(screen.getByRole('menuitemradio', { name: /Proactive/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(document.querySelector('.app-engagement-readout')).toHaveTextContent(/^Proactive — /);
  });

  it('describes the unlatched modes in tooltips', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    await user.hover(screen.getByRole('menuitemradio', { name: /Tasks \+ chat/ }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      /works through tasks and schedules/,
    );

    // The latched key is already described by the readout beneath the tray.
    await user.hover(screen.getByRole('menuitemradio', { name: /Proactive/ }));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it.each([
    ['Chat only', 'reactive'],
    ['Off', 'off'],
  ] as const)('stops a running Night Shift when %s is selected', async (label, nextMode) => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );
    await user.click(screen.getByRole('menuitemradio', { name: new RegExp(`^${label}`) }));

    await waitFor(() => {
      expect(api.updateConfig).toHaveBeenCalledWith({ aiEngagementMode: nextMode });
      expect(api.setNightShiftManual).toHaveBeenCalledWith('stop');
    });
  });

  it('keeps Night Shift running when Tasks + chat is selected', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );
    await user.click(screen.getByRole('menuitemradio', { name: /Tasks \+ chat/ }));

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({ aiEngagementMode: 'scheduled' }),
    );
    expect(api.setNightShiftManual).not.toHaveBeenCalled();
  });
});

/** Same wall-clock formatting the menu uses, so the assertions stay locale-proof. */
const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

describe('Night Shift header status', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: false, source: null });
    vi.mocked(api.getNightShiftReview).mockResolvedValue({
      windowKey: '2026-06-20',
      windowStart: '2026-06-20T22:00:00Z',
      windowEnd: '2026-06-21T06:00:00Z',
      tasksCompleted: [],
      reports: [],
      diffpacks: [],
    });
    vi.mocked(api.getNightShiftTasks).mockResolvedValue({
      background: [],
      active: [],
      upcoming: [],
    });
  });

  it.each(['active', 'upcoming'] as const)(
    'opens the exact latest report from an %s task row and closes the menu',
    async (group) => {
      const user = userEvent.setup();
      const latestReport = { projectId: 'p1', path: 'reports/review-2026-06-20.md' };
      vi.mocked(api.getNightShiftTasks).mockResolvedValue({
        background: [],
        active: [],
        upcoming: [],
        [group]: [{ ref: 'p1/7', title: 'Nightly review', projectName: 'Molen', latestReport }],
      });
      render(<App />);
      await user.click(
        await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
      );
      const row = await screen.findByRole('menuitem', { name: /Nightly review/ });
      row.focus();
      await user.keyboard('{Enter}');

      expect(consumeOpenFile('p1')).toEqual({ ...latestReport, source: 'artifacts' });
      expect(await screen.findByText('project:p1')).toBeVisible();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    },
  );

  it('opens task details when a queued task has no report yet', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftTasks).mockResolvedValue({
      background: [],
      active: [],
      upcoming: [{ ref: 'p1/8', title: 'Nightly fixes', projectName: 'Molen' }],
    });
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: /Nightly fixes/ }));

    expect(JSON.parse(window.localStorage.getItem('gezel:nav:selection') ?? '{}')).toMatchObject({
      kind: 'task',
      ref: 'p1/8',
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens a completed report itself instead of just its project', async () => {
    const user = userEvent.setup();
    const report = { projectId: 'p2', path: 'reports/night.md' };
    vi.mocked(api.getNightShiftReview).mockResolvedValue({
      windowKey: '2026-06-20',
      windowStart: '2026-06-20T22:00:00Z',
      windowEnd: '2026-06-21T06:00:00Z',
      tasksCompleted: [],
      diffpacks: [],
      reports: [
        {
          ...report,
          projectName: 'Workshop',
          title: 'Night report',
          actionCounts: { total: 0, suggested: 0, fired: 0, applied: 0, dismissed: 0 },
        },
      ],
    });
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: /Night report/ }));

    expect(consumeOpenFile('p2')).toEqual({ ...report, source: 'artifacts' });
    expect(await screen.findByText('project:p2')).toBeVisible();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('replaces the mode glyph with moving Night Shift while preserving the mode selection', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    render(<App />);

    const trigger = await screen.findByRole('button', {
      name: 'Crew activity: Proactive. Night Shift running. Click to change.',
    });
    expect(trigger.querySelectorAll('.app-nightshift-cloud')).toHaveLength(2);
    expect(trigger.querySelector('.app-nightshift-moon')).toHaveClass('is-active');

    await user.click(trigger);
    const proactive = await screen.findByRole('menuitemradio', { name: /Proactive/ });
    expect(proactive).toHaveClass('gz-key-active');
  });

  it('shows the selected mode glyph when Night Shift is off', async () => {
    render(<App />);

    const trigger = await screen.findByRole('button', {
      name: 'Crew activity: Proactive. Click to change.',
    });
    expect(trigger.querySelector('.app-engagement-mode-icon-proactive')).toBeInTheDocument();
    expect(trigger.querySelector('.app-nightshift-glyph')).not.toBeInTheDocument();
  });

  it('sets the start command into a raised key tray', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    const action = await screen.findByRole('menuitem', { name: /Start the Night Shift now/ });
    expect(action).toHaveClass('app-nightshift-action', 'gz-key', 'gz-key--stacked');
    expect(action.parentElement).toHaveClass('app-nightshift-action-tray', 'gz-tray');
  });

  it('sets the stop command into the same raised key tray', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    const action = await screen.findByRole('menuitem', { name: /Stop the Night Shift/ });
    expect(action).toHaveClass('app-nightshift-action', 'gz-key', 'gz-key--stacked');
    expect(action.parentElement).toHaveClass('app-nightshift-action-tray', 'gz-tray');
  });

  it('lists live indexing as work instead of leaving it implicit', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    vi.mocked(api.getNightShiftTasks).mockResolvedValue({
      background: [
        {
          id: 'index-enrichment',
          title: 'Workspace indexing',
          projectName: 'molen-internal',
          detail: 'Studying workspace files',
        },
      ],
      active: [],
      upcoming: [],
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    expect(await screen.findByText('Workspace indexing')).toBeInTheDocument();
    expect(screen.getByText('molen-internal · Studying workspace files')).toBeInTheDocument();
    expect(screen.getByText('Working on')).toBeInTheDocument();
  });

  // First run is a conversation with the meester. A fresh install's title bar
  // used to list oversight work "queued for tonight" that no model could run,
  // beside engine and indexing status for a workshop that did not exist yet.
  it('keeps the workshop controls out of the title bar on a fresh install', async () => {
    const config = vi.mocked(api.getConfig).getMockImplementation();
    const models = vi.mocked(api.listLlamaCppModels).getMockImplementation();
    try {
      vi.mocked(api.getConfig).mockResolvedValue({ provider: 'llama-cpp' } as never);
      vi.mocked(api.listLlamaCppModels).mockResolvedValue({ models: [] });
      render(<App />);

      await waitFor(() => expect(api.listLlamaCppModels).toHaveBeenCalled());
      await act(async () => {});
      expect(
        screen.queryByRole('button', { name: /^Crew activity: .*Click to change\.$/ }),
      ).not.toBeInTheDocument();
    } finally {
      if (config) vi.mocked(api.getConfig).mockImplementation(config);
      if (models) vi.mocked(api.listLlamaCppModels).mockImplementation(models);
    }
  });

  it('says plainly when an active shift has no real work in flight or queued', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    expect(await screen.findByText('No work is running or queued.')).toBeInTheDocument();
    expect(screen.queryByText('Up next')).not.toBeInTheDocument();
  });

  it('names when a scheduled shift ends and how long that is', async () => {
    const user = userEvent.setup();
    const startedAt = new Date(Date.now() - 2 * 60 * 60_000);
    const windowEnd = new Date(Date.now() + 90 * 60_000);
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: true,
      source: 'scheduled',
      startedAt: startedAt.toISOString(),
      window: {
        start: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
        end: windowEnd.toISOString(),
        open: true,
      },
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    expect(
      await screen.findByText(`Ends at ${clock(windowEnd)}, 1h 30m from now.`),
    ).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Stop for tonight/ })).toBeInTheDocument();
  });

  it('points at the next window while nothing is running', async () => {
    const user = userEvent.setup();
    const start = new Date(Date.now() + 4 * 60 * 60_000);
    const end = new Date(Date.now() + 12 * 60 * 60_000);
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: false,
      source: null,
      startedAt: null,
      window: { start: start.toISOString(), end: end.toISOString(), open: false },
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    expect(
      await screen.findByText(`Gezel works through the queue from ${clock(start)}.`),
    ).toBeInTheDocument();
    const ticks = document.querySelector('.app-nightshift-track-ticks');
    expect(ticks).toHaveTextContent(`${clock(start)}${clock(end)}`);
    expect(screen.getByRole('menuitem', { name: /Start the Night Shift now/ })).toHaveTextContent(
      `Instead of waiting until ${clock(start)}.`,
    );
  });

  it("says it is not running while tonight's window is open", async () => {
    const user = userEvent.setup();
    const end = new Date(Date.now() + 3 * 60 * 60_000);
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: false,
      source: null,
      startedAt: null,
      window: {
        start: new Date(Date.now() - 60 * 60_000).toISOString(),
        end: end.toISOString(),
        open: true,
      },
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    expect(
      await screen.findByText(`Not running. Tonight's window closes at ${clock(end)}.`),
    ).toBeInTheDocument();
    expect(screen.getByText('Idle')).toBeInTheDocument();
  });

  it('holds the shift and offers no start while Chat only pauses task work', async () => {
    const user = userEvent.setup();
    const config = vi.mocked(api.getConfig).getMockImplementation();
    try {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'copilot',
        aiEngagementMode: 'reactive',
      } as never);
      render(<App />);

      await user.click(
        await screen.findByRole('button', { name: 'Crew activity: Chat only. Click to change.' }),
      );

      expect(
        await screen.findByText('Chat only pauses task work, so the Night Shift waits.'),
      ).toBeInTheDocument();
      expect(screen.getByText('Paused')).toBeInTheDocument();
      expect(
        screen.queryByRole('menuitem', { name: /Start the Night Shift now/ }),
      ).not.toBeInTheDocument();
    } finally {
      if (config) vi.mocked(api.getConfig).mockImplementation(config);
    }
  });

  it('promises no closing time for a manual shift', async () => {
    const user = userEvent.setup();
    const startedAt = new Date(Date.now() - 20 * 60_000);
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: true,
      source: 'manual',
      startedAt: startedAt.toISOString(),
      window: {
        start: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
        end: new Date(Date.now() + 14 * 60 * 60_000).toISOString(),
        open: false,
      },
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    expect(
      await screen.findByText(
        `You started it at ${clock(startedAt)}. It stops when the queue is empty.`,
      ),
    ).toBeInTheDocument();
  });

  it('tallies the work of the running shift, skipping the zeroes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'manual' });
    vi.mocked(api.getNightShiftTally).mockResolvedValue({
      since: new Date(Date.now() - 60 * 60_000).toISOString(),
      until: new Date().toISOString(),
      live: true,
      tasksCompleted: 1,
      stepsCompleted: 4,
      filesIndexed: 128,
      filesReviewed: 0,
      mediaDescribed: 0,
      filesWritten: 3,
      documentsCreated: 0,
      imagesRendered: 0,
      questionsRaised: 2,
      toolCalls: 0,
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );

    expect(await screen.findByText('So far this shift')).toBeInTheDocument();
    const chips = document.querySelectorAll('.app-nightshift-tally-item');
    expect([...chips].map((c) => c.textContent)).toEqual([
      '1 task done',
      '4 steps finished',
      '2 questions for you',
      '128 files indexed',
      '3 files written',
    ]);
  });

  it('calls the review "last night" only once that window has closed', async () => {
    const user = userEvent.setup();
    const finished = {
      ref: 'p1/4',
      title: 'Sweep the docs',
      projectId: 'p1',
      projectName: 'Molen',
    };
    // Window still running: this is tonight's work, not last night's.
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: true, source: 'scheduled' });
    vi.mocked(api.getNightShiftReview).mockResolvedValue({
      windowKey: '2026-07-29',
      windowStart: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
      windowEnd: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
      tasksCompleted: [finished],
      reports: [],
      diffpacks: [],
    });
    const running = render(<App />);
    await user.click(
      await screen.findByRole('button', {
        name: 'Crew activity: Proactive. Night Shift running. Click to change.',
      }),
    );
    expect(await screen.findByText('Finished so far')).toBeInTheDocument();
    running.unmount();

    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: false, source: null });
    vi.mocked(api.getNightShiftReview).mockResolvedValue({
      windowKey: '2026-07-29',
      windowStart: new Date(Date.now() - 12 * 60 * 60_000).toISOString(),
      windowEnd: new Date(Date.now() - 4 * 60 * 60_000).toISOString(),
      tasksCompleted: [finished],
      reports: [],
      diffpacks: [],
    });
    render(<App />);
    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );
    expect(await screen.findByText('Done last night')).toBeInTheDocument();
  });

  it('explains a quota-reserve hold and marks the held rows', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: false,
      source: null,
      quotaHold: {
        heldTaskCount: 1,
        reasons: [
          {
            provider: 'copilot',
            bucket: 'premium_interactions',
            remainingPercent: 12,
            floorPercent: 20,
            rule: 'overall',
          },
        ],
      },
    });
    vi.mocked(api.getNightShiftTasks).mockResolvedValue({
      background: [],
      active: [],
      upcoming: [{ ref: 'p1/1', title: 'Nightly digest', projectName: 'Molen', quotaHeld: true }],
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    expect(
      await screen.findByText(
        'Holding 1 task to protect your quota — Copilot premium interactions at 12% (reserve 20%)',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Molen · waiting for quota')).toBeInTheDocument();
  });

  it('names the API keys night work is waiting to be allowed', async () => {
    const user = userEvent.setup();
    const waits = {
      bucket: 'api_key',
      remainingPercent: 100,
      floorPercent: 100,
      rule: 'needs-permission' as const,
    };
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({
      active: false,
      source: null,
      quotaHold: {
        heldTaskCount: 2,
        reasons: [
          { provider: 'openai', ...waits },
          { provider: 'anthropic', ...waits },
        ],
      },
    });
    vi.mocked(api.getNightShiftTasks).mockResolvedValue({
      background: [],
      active: [],
      upcoming: [
        {
          ref: 'p1/1',
          title: 'Nightly digest',
          projectName: 'Molen',
          quotaHeld: true,
          needsKeyPermission: true,
        },
      ],
    });
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Crew activity: Proactive. Click to change.' }),
    );

    expect(
      await screen.findByText(
        'Holding 2 tasks until you let night work use your OpenAI and Anthropic API keys, in Settings → Night Shift.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Molen · waiting for your OK')).toBeInTheDocument();
  });
});

describe('App project deletion navigation', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns to Home when the selected project is deleted', async () => {
    window.localStorage.setItem(
      'gezel:nav:selection',
      JSON.stringify({ kind: 'project', id: 'p1', at: 0, order: 0 }),
    );
    render(<App />);
    expect(screen.getByText('project:p1')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:project-deleted', { detail: { projectId: 'p1' } }),
      );
    });

    expect(await screen.findByText('Home view')).toBeInTheDocument();
    await waitFor(() => expect(window.localStorage.getItem('gezel:nav:selection')).toBeNull());
  });
});

describe('quota meter', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(api.getQueueStatus).mockResolvedValue({
      providers: {
        copilot: {
          running: 1,
          queuedInteractive: 0,
          queuedBackground: 0,
          concurrency: 1,
          active: [],
          pending: [],
        },
      },
      taskRunner: { pendingCount: 0, pendingByGezel: {}, pendingByProject: {} },
      sessions: [],
      cache: [],
      at: '2026-07-31T20:00:00.000Z',
    });
    vi.mocked(api.getUsage).mockResolvedValue({
      lastUpdated: '2026-07-31T20:00:00.000Z',
      providers: {
        copilot: {
          quotaBuckets: [
            {
              name: 'premium_interactions',
              isUnlimited: false,
              limit: 1500,
              used: 1239,
              remaining: 261,
              remainingPercent: 17.4,
              overage: 0,
              resetDate: '2026-08-01T00:00:00.000Z',
            },
          ],
          todayTurns: 7,
          todayTokensIn: 0,
          todayTokensOut: 0,
          todayCost: 0,
          totalTurns: 7,
          totalTokensIn: 0,
          totalTokensOut: 0,
          totalCost: 0,
          lastUpdated: '2026-07-31T20:00:00.000Z',
        },
      },
    });
  });

  // Clicking used to jump straight to Settings, which buried the numbers
  // the tooltip already had. The stats now open in place; Settings stays
  // reachable from inside the dropdown.
  it('opens the stats dropdown on click without leaving the current view', async () => {
    render(<App />);
    const pill = await screen.findByRole('button', { name: /1,239\/1,500/ });

    // Tooltip is preserved — it's the only affordance a hovering mouse gets.
    expect(pill).toHaveAttribute('title', expect.stringContaining('Premium interactions'));
    expect(screen.queryByText('Remaining')).not.toBeInTheDocument();

    fireEvent.click(pill);

    expect(await screen.findByText('Premium interactions')).toBeInTheDocument();
    expect(screen.getByText('Remaining')).toBeInTheDocument();
    expect(screen.getByText('261')).toBeInTheDocument();
    expect(screen.getByText('1,239 / 1,500 (83%)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Provider settings' })).toBeInTheDocument();
    expect(pill).toHaveAttribute('aria-expanded', 'true');
    // Still on Home — the click no longer navigates.
    expect(screen.getByText('Home view')).toBeInTheDocument();

    fireEvent.click(pill);
    await waitFor(() => expect(screen.queryByText('Remaining')).not.toBeInTheDocument());
  });

  it('closes when another header popover opens', async () => {
    render(<App />);
    const pill = await screen.findByRole('button', { name: /1,239\/1,500/ });
    fireEvent.click(pill);
    expect(await screen.findByText('Remaining')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:close-header-popovers', { detail: { source: 'engine' } }),
      );
    });

    await waitFor(() => expect(screen.queryByText('Remaining')).not.toBeInTheDocument());
  });

  it('sits before the header tray holding the combined task-speed control', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /1,239\/1,500/ });

    const cluster = screen.getByTestId('app-header').querySelector('.app-header-right');
    const children = [...(cluster?.children ?? [])];
    const quotaIndex = children.findIndex((child) => child.classList.contains('quota-meter-root'));
    const trayIndex = children.findIndex((child) => child.classList.contains('app-header-tray'));

    expect(quotaIndex).toBeGreaterThanOrEqual(0);
    expect(trayIndex).toBeGreaterThan(quotaIndex);
    expect(trayIndex).toBe(children.length - 1);
    expect(cluster?.querySelectorAll('.app-engagement-trigger')).toHaveLength(1);
    expect(children[trayIndex]?.querySelector('.app-engagement-trigger')).not.toBeNull();
  });

  it('stays hidden while its provider is idle', async () => {
    vi.mocked(api.getQueueStatus).mockResolvedValue({
      providers: {
        copilot: {
          running: 0,
          queuedInteractive: 0,
          queuedBackground: 0,
          concurrency: 1,
          active: [],
          pending: [],
        },
      },
      taskRunner: { pendingCount: 0, pendingByGezel: {}, pendingByProject: {} },
      sessions: [],
      cache: [],
      at: '2026-07-31T20:00:00.000Z',
    });

    render(<App />);
    await waitFor(() => expect(api.getUsage).toHaveBeenCalled());
    await waitFor(() => expect(api.getQueueStatus).toHaveBeenCalled());

    expect(screen.queryByRole('button', { name: /1,239\/1,500/ })).not.toBeInTheDocument();
  });
});

describe('active navigation indicators', () => {
  it('indexes in-flight turns by both project and gezel', async () => {
    vi.mocked(api.listInflightTurns).mockResolvedValue({
      inflight: [
        {
          sessionId: 's1',
          projectId: 'p2',
          gezelId: 'g1',
          providerName: 'mock',
          userText: 'Work on this',
          startedAt: Date.now(),
          elapsedMs: 50,
        },
      ],
    } as never);

    render(<App />);

    await waitFor(() => expect(screen.getByTestId('active-project-ids')).toHaveTextContent('p2'));
    expect(screen.getByTestId('active-gezel-ids')).toHaveTextContent('g1');
  });
});
