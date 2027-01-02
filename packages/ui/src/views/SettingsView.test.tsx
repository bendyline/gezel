import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);

// SettingsView pulls in basically everything — most kids aren't needed
// for a smoke + section-presence test.
const stub = (label: string) => () => <div data-testid={label}>{label}</div>;

vi.mock('./AudioEngineSettings.js', () => ({ AudioEngineSettings: stub('audio-settings') }));
vi.mock('./ChannelsSettings.js', () => ({ ChannelsSettings: stub('channels-settings') }));
vi.mock('./FoldersSettings.js', () => ({ FoldersSettings: stub('folders-settings') }));
vi.mock('./ImageEngineSettings.js', () => ({ ImageEngineSettings: stub('image-settings') }));
vi.mock('./LlamaCppSettings.js', () => ({ LlamaCppSettings: stub('llamacpp-settings') }));
vi.mock('./MlxSettings.js', () => ({ MlxSettings: stub('mlx-settings') }));
vi.mock('./MicrophoneSettings.js', () => ({
  MicrophoneSettings: stub('microphone-settings'),
}));
vi.mock('./OllamaSettings.js', () => ({
  OllamaSettings: stub('ollama-settings'),
}));

vi.mock('../components/CatalogBrowser.js', () => ({ CatalogBrowser: () => null }));
vi.mock('../components/ConfirmDialog.js', () => ({
  ConfirmDialog: ({
    open,
    confirmLabel = 'Confirm',
    onConfirm,
  }: {
    open: boolean;
    confirmLabel?: string;
    onConfirm: () => void | Promise<void>;
  }) =>
    open ? (
      <button type="button" onClick={() => void onConfirm()}>
        {confirmLabel}
      </button>
    ) : null,
}));
vi.mock('../components/CopilotLoginCommand.js', () => ({ CopilotLoginCommand: () => null }));
vi.mock('../components/GezelIcon.js', () => ({ GezelIcon: () => null }));
vi.mock('../components/HealthStrip.js', () => ({ HealthStrip: () => null }));
vi.mock('../components/InstallModelTuningEditor.js', () => ({
  InstallModelTuningEditor: () => null,
}));
vi.mock('../components/ModelPicker.js', async () => {
  const actual = await vi.importActual<typeof import('../components/ModelPicker.js')>(
    '../components/ModelPicker.js',
  );
  return {
    ...actual,
    ModelPicker: ({
      provider,
      onChange,
    }: {
      provider: string;
      onChange: (value: string | undefined) => void;
    }) => (
      <button
        type="button"
        data-testid={`model-picker-${provider}`}
        onClick={() => onChange(`${provider}-test-model`)}
      >
        Choose {provider} model
      </button>
    ),
  };
});

const { SettingsView, copilotIsInUse } = await import('./SettingsView.js');
const { peekPendingSettingsSection, requestSettingsSection } = await import('../settings-nav.js');
const { api } = await import('../api.js');
const { resetUpdateStateForTests } = await import('../update-state.js');
const { refreshCopilotAvailability } = await import('../components/useCopilotAvailability.js');
const { invalidateRemoteServers } = await import('../components/ModelPicker.js');

/** Copilot present in the manifest, absent from this device. */
const UNAVAILABLE = {
  available: false,
  source: null,
  managed: 'absent',
  pinnedVersion: '1.0.7',
  updateAvailable: false,
};

type NavGroup = 'ai' | 'more';

/** Unfold a nav group from its chevron; both start folded. */
async function unfoldGroup(group: NavGroup): Promise<void> {
  const toggle = await screen.findByTestId(`settings-nav-group-${group}`);
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
}

/** Open a section from the wide nav, unfolding the group it sits in first. */
async function openSection(id: string, group?: NavGroup): Promise<void> {
  if (group) await unfoldGroup(group);
  fireEvent.click(await screen.findByTestId(`settings-nav-${id}`));
}

/** The section ids the wide nav shows right now, top to bottom. */
function shownNavIds(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.settings-nav [data-testid]')]
    .map((el) => el.dataset.testid ?? '')
    .filter((id) => id.startsWith('settings-nav-') && !id.startsWith('settings-nav-group-'))
    .map((id) => id.slice('settings-nav-'.length));
}

function sendSettingsLink(section: string): void {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('gezel:navigate', { detail: { view: 'settings', section } }),
    );
  });
}

describe('SettingsView', () => {
  beforeEach(() => {
    // The availability hook memoizes module-wide so the several gates that
    // read it don't each fetch. That cache outlives a test, so drop it or the
    // first case's answer decides every later one.
    refreshCopilotAvailability();
    // Paired servers are memoized the same way.
    invalidateRemoteServers();
    vi.mocked(api.listRemoteServerModels).mockResolvedValue({ servers: [] } as never);
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: window.__GEZEL__?.token ?? 'test-token',
      platform: 'linux',
    };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      boekwachterGezelId: 'noor',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.health).mockResolvedValue({
      ok: true,
      version: '0.1.0',
      platform: 'linux',
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        { id: 'gz-meester', name: 'Brigitte' },
        { id: 'noor', name: 'Noor', role: 'Boekwachter' },
      ],
    } as never);
    vi.mocked(api.getUsage).mockResolvedValue({ providers: {} } as never);
    vi.mocked(api.getQueueStatus).mockResolvedValue({ queues: [] } as never);
    vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 1 } as never);
    vi.mocked(api.getCatalogItem).mockResolvedValue(null as never);
  });

  it('mounts and loads config + health on mount', async () => {
    render(<SettingsView />);
    await waitFor(() => {
      expect(api.getConfig).toHaveBeenCalled();
    });
    expect(api.health).toHaveBeenCalled();
  });

  it('renders without crashing and shows section navigation', async () => {
    render(<SettingsView />);
    await waitFor(() => {
      expect(api.getConfig).toHaveBeenCalled();
    });
    // SettingsView builds nav links for each section — at least one
    // recognizable label should be present.
    await waitFor(() => {
      const headings = screen.getAllByRole('heading');
      expect(headings.length).toBeGreaterThan(0);
    });
  });

  it('offers every openable section in the compact dropdown, but not a heading that only groups', async () => {
    render(<SettingsView />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    const picker = screen
      .getAllByTestId('mock-select')
      .find((select) =>
        [...(select as HTMLSelectElement).options].some((o) => o.value === 'about'),
      ) as HTMLSelectElement;
    const values = [...picker.options].map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining(['general', 'knowledge', 'toolsets', 'about']));
    expect(values).not.toContain('more');
    // The dropdown follows the list's order and reaches the sections a
    // folded group hides there.
    const order = [
      'general',
      'deviceIntegration',
      'securityCompliance',
      'defaults',
      'nightShift',
      'connectedApps',
      'about',
      'aboutYou',
      'team',
      'folders',
      'imageEngine',
      'videoEngine',
      'imageRecognition',
      'audio',
      'webSearch',
      'knowledge',
      'benchmarks',
    ];
    expect(values.filter((value) => order.includes(value))).toEqual(order);
    fireEvent.change(picker, { target: { value: 'about' } });
    expect(await screen.findByTestId('settings-section-about')).toBeTruthy();
  });

  it('hosts microphone settings under Device integration', async () => {
    render(<SettingsView />);
    await openSection('deviceIntegration');

    expect(await screen.findByTestId('microphone-settings')).toBeInTheDocument();
  });

  describe('navigation groups', () => {
    it('opens on about eight rows, with both groups folded', async () => {
      render(<SettingsView />);
      await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
      await screen.findByTestId('settings-nav-about');

      expect(shownNavIds()).toEqual([
        'general',
        'deviceIntegration',
        'securityCompliance',
        'defaults',
        'nightShift',
        'connectedApps',
        'about',
        'more',
      ]);
      expect(screen.getByTestId('settings-nav-group-ai')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByTestId('settings-nav-group-more')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      expect(screen.getByTestId('settings-nav-nightShift')).toHaveTextContent('Night Shift');
      expect(screen.getByTestId('settings-nav-more')).toHaveTextContent('More settings');
      expect(screen.queryByText('Workloads')).toBeNull();
    });

    it('lists every section in the agreed order once both groups are open', async () => {
      window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        debugMode: true,
        showWorkInProgressFeatures: true,
        ds4BaseUrl: 'http://127.0.0.1:58585',
        meesterGezelId: 'gz-meester',
        hasGithubToken: true,
      } as never);
      render(<SettingsView />);
      await unfoldGroup('ai');
      await unfoldGroup('more');
      await screen.findByTestId('settings-nav-channels');

      await waitFor(() =>
        expect(shownNavIds()).toEqual([
          'general',
          'deviceIntegration',
          'securityCompliance',
          'defaults',
          'mlx',
          'llamaCpp',
          'ds4',
          'copilot',
          'openai',
          'codexCli',
          'anthropic',
          'anthropicCli',
          'openRouter',
          'ollama',
          'modelServers',
          'nightShift',
          'connectedApps',
          'about',
          'more',
          'aboutYou',
          'team',
          'folders',
          'accounts',
          'imageEngine',
          'videoEngine',
          'imageRecognition',
          'audio',
          'webSearch',
          'knowledge',
          'benchmarks',
          'channels',
          'remoteServers',
          'toolsets',
          'pageLibraries',
        ]),
      );
    });

    it('opens the Artificial intelligence page from its header and unfolds the pages under it', async () => {
      render(<SettingsView />);
      await screen.findByTestId('settings-nav-about');
      expect(screen.queryByTestId('settings-nav-llamaCpp')).toBeNull();

      fireEvent.click(screen.getByTestId('settings-nav-defaults'));

      expect(await screen.findByTestId('settings-section-defaults')).toBeInTheDocument();
      expect(await screen.findByTestId('settings-nav-llamaCpp')).toBeInTheDocument();
      expect(screen.getByTestId('settings-nav-group-ai')).toHaveAttribute('aria-expanded', 'true');

      // Folded by hand over the open page, the header's label unfolds it again.
      fireEvent.click(screen.getByTestId('settings-nav-group-ai'));
      expect(screen.queryByTestId('settings-nav-llamaCpp')).toBeNull();
      fireEvent.click(screen.getByTestId('settings-nav-defaults'));
      expect(await screen.findByTestId('settings-nav-llamaCpp')).toBeInTheDocument();
    });

    it('only toggles from the More settings header, which opens no page', async () => {
      render(<SettingsView />);
      const header = await screen.findByTestId('settings-nav-more');
      expect(header).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(header);
      expect(await screen.findByTestId('settings-nav-folders')).toBeInTheDocument();
      expect(header).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('settings-section-general')).toBeInTheDocument();

      fireEvent.click(header);
      expect(screen.queryByTestId('settings-nav-folders')).toBeNull();
      expect(screen.getByTestId('settings-section-general')).toBeInTheDocument();
    });

    it('unfolds a group when a deep link opens a section inside it', async () => {
      render(<SettingsView />);
      await screen.findByTestId('settings-nav-about');
      expect(screen.queryByTestId('settings-nav-folders')).toBeNull();

      sendSettingsLink('folders');

      expect(await screen.findByTestId('settings-section-folders')).toBeInTheDocument();
      expect(await screen.findByTestId('settings-nav-folders')).toHaveClass(
        'settings-nav-item-active',
      );
      expect(screen.getByTestId('settings-nav-group-more')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      // The other group is left as it was.
      expect(screen.getByTestId('settings-nav-group-ai')).toHaveAttribute('aria-expanded', 'false');
    });

    it('opens with the group unfolded when Settings starts on a section inside it', async () => {
      requestSettingsSection('llamaCpp');
      render(<SettingsView />);

      expect(await screen.findByTestId('settings-nav-llamaCpp')).toHaveClass(
        'settings-nav-item-active',
      );
      expect(screen.getByTestId('settings-nav-group-ai')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('settings-nav-group-more')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    it('unfolds a group when the compact dropdown picks a section inside it', async () => {
      render(<SettingsView />);
      await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
      const picker = screen
        .getAllByTestId('mock-select')
        .find((select) =>
          [...(select as HTMLSelectElement).options].some((o) => o.value === 'about'),
        ) as HTMLSelectElement;

      fireEvent.change(picker, { target: { value: 'knowledge' } });

      expect(await screen.findByTestId('settings-section-knowledge')).toBeInTheDocument();
      expect(await screen.findByTestId('settings-nav-knowledge')).toBeInTheDocument();
    });

    it('leaves a group as the person left it when they move elsewhere', async () => {
      render(<SettingsView />);
      await openSection('folders', 'more');
      expect(await screen.findByTestId('settings-section-folders')).toBeInTheDocument();

      // Unfolded stays unfolded on a page outside the group.
      fireEvent.click(screen.getByTestId('settings-nav-about'));
      expect(await screen.findByTestId('settings-section-about')).toBeInTheDocument();
      expect(screen.getByTestId('settings-nav-folders')).toBeInTheDocument();

      // Folded stays folded, too.
      fireEvent.click(screen.getByTestId('settings-nav-group-more'));
      fireEvent.click(screen.getByTestId('settings-nav-general'));
      expect(await screen.findByTestId('settings-section-general')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-nav-folders')).toBeNull();
    });
  });

  // The live listener kept its own short list of sections, so these links
  // worked only while Settings was closed.
  describe('deep links while Settings is open', () => {
    it.each([
      'aboutYou',
      'connectedApps',
      'videoEngine',
      'imageRecognition',
      'audio',
      'benchmarks',
      'nightShift',
    ])('opens %s', async (id) => {
      render(<SettingsView />);
      await screen.findByTestId('settings-nav-about');

      sendSettingsLink(id);

      expect(await screen.findByTestId(`settings-section-${id}`)).toBeInTheDocument();
    });

    it.each(['accounts', 'remoteServers'])(
      'opens %s once the install shows that section',
      async (id) => {
        vi.mocked(api.getConfig).mockResolvedValue({
          provider: 'mock',
          debugMode: true,
          meesterGezelId: 'gz-meester',
          hasGithubToken: true,
        } as never);
        render(<SettingsView />);
        await unfoldGroup('more');
        await screen.findByTestId(`settings-nav-${id}`);

        sendSettingsLink(id);

        expect(await screen.findByTestId(`settings-section-${id}`)).toBeInTheDocument();
      },
    );

    it('ignores a section the nav is not offering, a group heading, and an unknown id', async () => {
      render(<SettingsView />);
      await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
      await screen.findByTestId('settings-nav-about');

      // Channels needs preview features, Remote servers a paired server.
      for (const id of ['channels', 'remoteServers', 'more', 'nowhere']) {
        sendSettingsLink(id);
        expect(screen.getByTestId('settings-section-general')).toBeInTheDocument();
      }
      expect(screen.getByTestId('settings-nav-group-more')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });
  });

  it('opens General on what you use Gezel for, and keeps System health on About', async () => {
    render(<SettingsView />);
    const general = await screen.findByTestId('settings-section-general');
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    expect(within(general).queryByRole('heading', { name: 'System health' })).toBeNull();
    expect(within(general).getAllByRole('heading')[0]).toHaveTextContent(/What you use Gezel for/i);

    fireEvent.click(screen.getByTestId('settings-nav-about'));
    const about = await screen.findByTestId('settings-section-about');
    const headings = within(about)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings.slice(0, 3)).toEqual(['About', 'System health', 'Updates']);
  });

  it('gives Night Shift its own page, off General', async () => {
    render(<SettingsView />);
    const general = await screen.findByTestId('settings-section-general');
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    expect(within(general).queryByRole('checkbox', { name: 'Enable Night Shift' })).toBeNull();

    await openSection('nightShift');
    const page = await screen.findByTestId('settings-section-nightShift');
    expect(
      within(page)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['Night Shift', 'Night Shift spending']);
    expect(within(page).getByRole('checkbox', { name: 'Enable Night Shift' })).toBeChecked();
    expect(
      within(page).getByRole('spinbutton', { name: 'Overall quota floor percent' }),
    ).toHaveValue(20);
  });

  it('persists the automatic update-check preference from About settings', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      autoUpdateChecks: true,
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      autoUpdateChecks: false,
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    const checkbox = await screen.findByRole('checkbox', {
      name: 'Check for updates automatically when Gezel starts',
    });
    expect(checkbox).toBeChecked();

    fireEvent.click(checkbox);

    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ autoUpdateChecks: false }));
  });

  it('offers one "Show names and poppetjes" toggle driving both display flags', async () => {
    // Formerly two checkboxes under a "Boring mode" heading; the single
    // positive switch matches first run (2026-09-02 UX review).
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      roleBasedNameOnlyMode: true,
      showPoppetjes: false,
    } as never);

    render(<SettingsView />);
    const checkbox = await screen.findByRole('checkbox', {
      name: 'Show names and poppetjes',
    });
    expect(checkbox).toBeChecked();
    expect(screen.queryByText('Boring mode')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /role-based names only/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Hide poppetjes/ })).toBeNull();

    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        roleBasedNameOnlyMode: true,
        showPoppetjes: false,
      }),
    );
  });

  it('labels the role-assignment pickers by role-based name in boring mode', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      boekwachterGezelId: 'noor',
      roleBasedNameOnlyMode: true,
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        { id: 'gz-meester', name: 'Brigitte', role: 'Meester', roleBasedName: 'meester' },
        { id: 'noor', name: 'Noor', role: 'Boekwachter', roleBasedName: 'boekwachter' },
      ],
    } as never);

    render(<SettingsView />);
    await openSection('team', 'more');

    // The card above each picker and the picker's own options both name the
    // gezel — neither may leak the friendly name while boring mode is on.
    await waitFor(() => expect(screen.getAllByText('meester').length).toBeGreaterThan(0));
    expect(screen.getAllByText('boekwachter').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Brigitte/)).toBeNull();
    expect(screen.queryByText(/Noor/)).toBeNull();
  });

  // Settings shows no save notes, so a failed create used to close the form
  // with no gezel and no word why (1.26313.105 audit).
  it('keeps the form open and says why when creating a role gezel fails', async () => {
    vi.mocked(api.createNewMeester).mockRejectedValue(new Error('no model is ready yet'));
    render(<SettingsView />);
    await openSection('team', 'more');

    const option = await screen.findByRole('option', { name: 'New Meester…' });
    fireEvent.change(option.closest('select') as HTMLSelectElement, {
      target: { value: '__new' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Create Meester' }));

    expect(
      await screen.findByText("Couldn't create the Meester: no model is ready yet"),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Meester' })).toBeEnabled();
  });

  // Open conversations read debug mode live; without the broadcast they kept
  // the value they mounted with until reopened.
  it('broadcasts a debug mode change so open views follow it', async () => {
    vi.mocked(api.updateConfig).mockResolvedValue({ provider: 'mock', debugMode: true } as never);
    const seen: unknown[] = [];
    const onUpdated = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('gezel:config-updated', onUpdated);
    try {
      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));
      const checkbox = await screen.findByRole('checkbox', { name: 'Debug mode' });
      expect(checkbox).not.toBeChecked();

      fireEvent.click(checkbox);

      await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ debugMode: true }));
      await waitFor(() =>
        expect(seen).toContainEqual(expect.objectContaining({ debugMode: true })),
      );
    } finally {
      window.removeEventListener('gezel:config-updated', onUpdated);
    }
  });

  it('defaults preview features off and persists the toggle', async () => {
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mock',
      showWorkInProgressFeatures: true,
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    const checkbox = await screen.findByRole('checkbox', {
      name: 'Show preview features',
    });
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({ showWorkInProgressFeatures: true }),
    );
  });

  it('defaults both inline checking toggles on and persists a change', async () => {
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mock',
      inlineGrammarChecking: false,
    } as never);

    render(<SettingsView />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const spelling = await screen.findByRole('checkbox', { name: 'Show inline spell checking' });
    const grammar = await screen.findByRole('checkbox', { name: 'Show inline grammar checking' });
    expect(spelling).toBeChecked();
    expect(grammar).toBeChecked();
    expect(screen.getByText('Grammar checking is available for English only.')).toBeInTheDocument();

    fireEvent.click(grammar);

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({ inlineGrammarChecking: false }),
    );
  });

  it('hides the Channels section until work-in-progress features are on', async () => {
    render(<SettingsView />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    await unfoldGroup('more');
    await screen.findByTestId('settings-nav-knowledge');
    expect(screen.queryByTestId('settings-nav-channels')).toBeNull();
  });

  it('shows the Channels section when work-in-progress features are on', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      showWorkInProgressFeatures: true,
    } as never);

    render(<SettingsView />);
    await openSection('channels', 'more');

    expect(await screen.findByTestId('channels-settings')).toBeInTheDocument();
  });

  it('offers the installed macOS uninstaller from About settings', async () => {
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: 'test-token',
      platform: 'darwin',
      uninstall: {
        start: vi.fn(),
        onShowRequested: vi.fn(() => () => undefined),
      },
    };

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-about'));

    expect(await screen.findByRole('button', { name: 'Uninstall Gezel…' })).toBeInTheDocument();
  });

  it('About labels the live local engine processes and their granted context windows', async () => {
    const base = await api.getSystemDiagnostics();
    vi.mocked(api.getSystemDiagnostics).mockResolvedValue({
      ...base,
      localEngines: [
        {
          provider: 'llama-cpp',
          model: 'qwen3.6-27b-q4',
          pid: 4242,
          contextPerSlot: 65_536,
          slots: 1,
          kvCacheType: 'q8_0',
          backend: 'metal',
        },
        {
          provider: 'ds4',
          model: 'deepseek-v4-q4',
          pid: 4343,
          contextPerSlot: 32_768,
          slots: 1,
          backend: 'cuda',
        },
        {
          provider: 'mlx',
          model: 'gemma4-e4b-q8',
          pid: 4444,
          contextPerSlot: 16_384,
          slots: 1,
          backend: 'metal',
        },
      ],
    });

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    expect(await screen.findByText('Local engine processes')).toBeInTheDocument();
    const llama = screen.getByText('gezel-llama-server:').parentElement;
    expect(llama).not.toBeNull();
    expect(llama?.textContent).toContain('qwen3.6-27b-q4');
    expect(llama?.textContent).toContain('65,536-token context window');
    expect(llama?.textContent).toContain('q8_0 KV');
    expect(llama?.textContent).toContain('pid 4242');
    expect(screen.getByText('gezel-ds4-server:').parentElement?.textContent).toContain(
      'deepseek-v4-q4',
    );
    expect(screen.getByText('gezel_mlx_server.py:').parentElement?.textContent).toContain(
      'gemma4-e4b-q8',
    );
    expect(screen.getByRole('button', { name: 'Hard Stop' })).toBeInTheDocument();
  });

  it('About hard-stops chats, unloads the engine status, and reports the result', async () => {
    const base = await api.getSystemDiagnostics();
    vi.mocked(api.getSystemDiagnostics).mockResolvedValue({
      ...base,
      localEngines: [{ provider: 'llama-cpp', model: 'qwen3.6-27b-q4', pid: 4242 }],
    });
    vi.mocked(api.emergencyStopChats).mockResolvedValue({
      ok: true,
      engagementMode: 'reactive',
      persisted: true,
      cancelledTurns: 2,
      clearedQueuedMessages: 1,
      clearedDeferredActions: 0,
    });

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    fireEvent.click(await screen.findByRole('button', { name: 'Hard Stop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hard stop' }));

    await waitFor(() => expect(api.emergencyStopChats).toHaveBeenCalledOnce());
    expect(
      await screen.findByText(
        'Stopped 2 chats and discarded 1 queued message. Local engines unloaded. Gezel is Reactive.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Local engine processes')).not.toBeInTheDocument();
  });

  // About is the only full home for install-health notices — the rail just
  // points here. See system-notices.ts.
  describe('install-health notices in About', () => {
    beforeEach(() => {
      resetUpdateStateForTests();
      window.__GEZEL__ = {
        ...window.__GEZEL__,
        token: 'test-token',
        platform: 'darwin',
        fallbackReason: null,
        fallbackCode: null,
        update: undefined,
      };
    });

    it('reports a healthy service plainly', async () => {
      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));
      expect(
        await screen.findByText('The background service is running normally.'),
      ).toBeInTheDocument();
    });

    it('explains a service that did not start, without promising it returns', async () => {
      window.__GEZEL__ = {
        ...window.__GEZEL__,
        token: window.__GEZEL__?.token ?? 'test-token',
        fallbackReason: 'System service was unavailable: SCM stopped',
        fallbackCode: 'system-service-unhealthy',
      };

      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));

      const notice = await screen.findByTestId('settings-notice-service-unavailable');
      expect(notice).toHaveTextContent('Background work is off.');
      expect(notice).toHaveTextContent('will not start again by itself');
      expect(notice).toHaveTextContent('Run the Gezel PKG again');
      expect(notice).toHaveTextContent('System service was unavailable: SCM stopped');
      expect(notice).not.toHaveTextContent('temporarily');
    });

    // The reported bug: a failed *check* was shown on Home as "Gezel could
    // not install an update", which is a different (and alarming) claim.
    it('calls a failed update check what it is, here and nowhere else', async () => {
      window.__GEZEL__ = {
        ...window.__GEZEL__,
        update: {
          state: vi.fn().mockResolvedValue({
            kind: 'error',
            stage: 'check',
            message: 'net::ERR_INTERNET_DISCONNECTED',
          }),
          install: vi.fn(),
          onStateChanged: vi.fn(),
        },
      } as never;

      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));

      const notice = await screen.findByTestId('settings-notice-update-check-failed');
      expect(notice).toHaveTextContent('Gezel could not check for updates.');
      expect(notice).not.toHaveTextContent('could not install');
      expect(notice).toHaveTextContent('net::ERR_INTERNET_DISCONNECTED');
    });

    it('shows byte progress and offers the Windows install handoff when ready', async () => {
      window.__GEZEL__ = {
        ...window.__GEZEL__,
        platform: 'win32',
        update: {
          state: vi.fn().mockResolvedValue({
            kind: 'downloading',
            version: '1.26224.48',
            percent: 64,
            transferred: 64 * 1024 * 1024,
            total: 100 * 1024 * 1024,
            bytesPerSecond: 8 * 1024 * 1024,
          }),
          install: vi.fn(),
          onStateChanged: vi.fn(),
        },
      } as never;

      const downloading = render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));
      const progress = await screen.findByTestId('update-status-downloading');
      expect(progress).toHaveTextContent('64%');
      expect(progress).toHaveTextContent('64 MB of 100 MB · 8.0 MB/s');
      expect(screen.getByRole('progressbar')).toHaveAttribute('value', '64');
      downloading.unmount();

      resetUpdateStateForTests();
      const install = vi.fn().mockResolvedValue({ ok: true });
      window.__GEZEL__ = {
        token: 'test-token',
        platform: 'win32',
        update: {
          state: vi.fn().mockResolvedValue({ kind: 'ready', version: '1.26224.48' }),
          install,
          onStateChanged: vi.fn(),
        },
      } as never;

      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));
      const ready = await screen.findByTestId('update-status-ready');
      expect(ready).toHaveTextContent('install automatically after you quit Gezel completely');
      fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }));
      await waitFor(() => expect(install).toHaveBeenCalledOnce());
    });

    it('offers only the release page for a Linux update', async () => {
      const install = vi.fn().mockResolvedValue({ ok: true });
      window.__GEZEL__ = {
        ...window.__GEZEL__,
        platform: 'linux',
        update: {
          state: vi.fn().mockResolvedValue({ kind: 'available', version: '1.26224.48' }),
          install,
          onStateChanged: vi.fn(),
        },
      } as never;

      render(<SettingsView />);
      fireEvent.click(await screen.findByTestId('settings-nav-about'));

      const available = await screen.findByTestId('settings-notice-update-available');
      expect(available).toHaveTextContent('Linux updates are notification-only');
      expect(available).toHaveTextContent('verify its SLSA build provenance');
      expect(screen.queryByRole('button', { name: /install/i })).not.toBeInTheDocument();
      expect(install).not.toHaveBeenCalled();
      expect(
        screen.getByRole('link', { name: /open release and verification steps/i }),
      ).toHaveAttribute('href', 'https://github.com/bendyline/gezel/releases/tag/v1.26224.48');
    });
  });

  it('shows all local engine tabs with Mac-specific labels by default', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      ds4BaseUrl: 'http://127.0.0.1:58585',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);

    render(<SettingsView />);
    await unfoldGroup('ai');

    expect(await screen.findByRole('button', { name: 'This Mac (Apple MLX)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'This Mac (llama)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'This Mac (DwarfStar - DS4)' })).toBeInTheDocument();
  });

  it('uses the same Mac engine names in the default and Night Shift provider trays', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      ds4BaseUrl: 'http://127.0.0.1:58585',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      nightShift: {
        modelOverride: { enabled: true, provider: 'ds4', model: 'deepseek-v4-flash' },
      },
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));

    const expected = ['This Mac (Apple MLX)', 'This Mac (llama)', 'This Mac (DwarfStar - DS4)'];
    const defaultTray = within(await screen.findByTestId('default-provider-switch'));
    const nightShiftTray = within(
      await screen.findByRole('radiogroup', { name: 'Night Shift provider' }),
    );
    for (const label of expected) {
      expect(defaultTray.getByRole('button', { name: label })).toBeInTheDocument();
      expect(nightShiftTray.getByRole('radio', { name: label })).toBeInTheDocument();
    }
  });

  it('names the default engine and model under the Artificial intelligence header', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      defaultModel: { mlx: 'qwen3.8-27b-q4' },
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.listMlxModels).mockResolvedValue({
      models: [
        { id: 'gemma4-26b-q4', name: 'Gemma 4 (26B, Q4)' },
        { id: 'qwen3.8-27b-q4', name: 'Qwen 3.8 (27B, Q4)' },
      ],
    } as never);

    render(<SettingsView />);

    const header = await screen.findByTestId('settings-nav-defaults');
    await waitFor(() => expect(header).toHaveTextContent('Default: This Mac · Qwen 3.8'));
  });

  it('falls back to the first installed model when no default is configured', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.listMlxModels).mockResolvedValue({
      models: [{ id: 'gemma4-26b-q4', name: 'Gemma 4 (26B, Q4)' }],
    } as never);

    render(<SettingsView />);

    const header = await screen.findByTestId('settings-nav-defaults');
    await waitFor(() => expect(header).toHaveTextContent('Default: This Mac · Gemma 4'));
  });

  it('shows the default-model picker when llama.cpp is the default provider', async () => {
    const config = {
      provider: 'llama-cpp',
      defaultModel: { 'llama-cpp': 'qwen3.6-27b-q4' },
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    };
    vi.mocked(api.getConfig).mockResolvedValue(config as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      ...config,
      defaultModel: { 'llama-cpp': 'llama-cpp-test-model' },
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));

    const picker = await screen.findByTestId('model-picker-llama-cpp');
    expect(picker).toBeInTheDocument();
    fireEvent.click(picker);

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        defaultModel: { 'llama-cpp': 'llama-cpp-test-model' },
      }),
    );
  });

  it('hides DwarfStar on Windows unless it has an external server or is selected', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      ds4BaseUrl: 'http://127.0.0.1:58585',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    const { unmount } = render(<SettingsView />);
    await unfoldGroup('ai');
    expect(
      await screen.findByRole('button', { name: 'This PC (DwarfStar - DS4)' }),
    ).toBeInTheDocument();
    unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'win32' };
    const windowsView = render(<SettingsView />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    await unfoldGroup('ai');
    await screen.findByTestId('settings-nav-llamaCpp');
    expect(
      screen.queryByRole('button', { name: 'This PC (DwarfStar - DS4)' }),
    ).not.toBeInTheDocument();
    windowsView.unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'ds4',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    render(<SettingsView />);
    await unfoldGroup('ai');
    expect(
      await screen.findByRole('button', { name: 'This PC (DwarfStar - DS4)' }),
    ).toBeInTheDocument();
  });

  // The review's screenshot opened a DwarfStar tab that said it could not run.
  it('hides the DwarfStar tab when the daemon has no build for this machine', async () => {
    vi.mocked(api.health).mockResolvedValue({
      ok: true,
      version: '0.1.0',
      platform: 'linux',
      ds4ServerBundled: false,
    } as never);
    render(<SettingsView />);
    await screen.findByTestId('settings-nav-general');
    await waitFor(() => expect(api.health).toHaveBeenCalled());
    await unfoldGroup('ai');
    await screen.findByTestId('settings-nav-llamaCpp');
    await waitFor(() => expect(screen.queryByTestId('settings-nav-ds4')).not.toBeInTheDocument());
  });

  it('keeps developer areas for debug mode or an install that uses them', async () => {
    vi.mocked(api.listInstalledToolsets).mockResolvedValue({ toolsets: [] } as never);
    const developer = [
      'ollama',
      'codexCli',
      'anthropicCli',
      'remoteServers',
      'toolsets',
      'accounts',
    ];
    // Folded groups hide every row inside them, so open both before judging
    // which sections this install is offered.
    const unfoldAll = async () => {
      await unfoldGroup('ai');
      await unfoldGroup('more');
      await screen.findByTestId('settings-nav-llamaCpp');
      await screen.findByTestId('settings-nav-knowledge');
    };
    const plain = render(<SettingsView />);
    await screen.findByTestId('settings-nav-general');
    await unfoldAll();
    await waitFor(() =>
      expect(screen.queryByTestId('settings-nav-toolsets')).not.toBeInTheDocument(),
    );
    for (const id of developer) {
      expect(screen.queryByTestId(`settings-nav-${id}`)).not.toBeInTheDocument();
    }
    // Office and LibreOffice setup is for everyone, and so is OpenRouter.
    expect(screen.getByTestId('settings-nav-connectedApps')).toBeInTheDocument();
    expect(screen.getByTestId('settings-nav-openRouter')).toBeInTheDocument();
    plain.unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'ollama',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    const using = render(<SettingsView />);
    await unfoldAll();
    expect(await screen.findByTestId('settings-nav-ollama')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-nav-codexCli')).not.toBeInTheDocument();
    using.unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      debugMode: true,
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    render(<SettingsView />);
    await unfoldAll();
    for (const id of developer) {
      expect(await screen.findByTestId(`settings-nav-${id}`)).toBeInTheDocument();
    }
  });

  it('explains on macOS why the night shift cannot wake a sleeping Mac', async () => {
    const { unmount } = render(<SettingsView />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    await openSection('nightShift');
    await screen.findByRole('checkbox', { name: 'Enable Night Shift' });
    expect(screen.queryByText(/can't wake a sleeping Mac/)).not.toBeInTheDocument();
    unmount();

    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    render(<SettingsView />);
    await openSection('nightShift');
    expect(await screen.findByText(/can't wake a sleeping Mac/)).toBeInTheDocument();
  });

  it('pauses night work on battery by default and offers start at login on the desktop', async () => {
    const set = vi.fn().mockResolvedValue({ supported: true, enabled: true });
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: 'test-token',
      startAtLogin: { get: vi.fn().mockResolvedValue({ supported: true, enabled: false }), set },
    };
    render(<SettingsView />);
    await openSection('nightShift');
    expect(
      await screen.findByRole('checkbox', {
        name: 'Pause night work while this computer runs on battery',
      }),
    ).toBeChecked();
    const login = await screen.findByRole('checkbox', {
      name: 'Start Gezel when I log in, without opening a window',
    });
    expect(login).not.toBeChecked();
    fireEvent.click(login);
    await waitFor(() => expect(login).toBeChecked());
    expect(set).toHaveBeenCalledWith(true);
    // The shared setup spreads the previous bridge forward.
    window.__GEZEL__ = { ...window.__GEZEL__, startAtLogin: undefined };
  });

  it('defaults the quota reserve to overall-on at 20% with per-day opt-in', async () => {
    render(<SettingsView />);
    await openSection('nightShift');
    const overallToggle = await screen.findByRole('checkbox', {
      name: 'Stop night work near my overall quota',
    });
    // Absent config = the protective default is already on.
    expect(overallToggle).toBeChecked();
    const overallPercent = screen.getByRole('spinbutton', { name: 'Overall quota floor percent' });
    expect(overallPercent).toHaveValue(20);
    expect(overallPercent).toBeEnabled();

    const perDayToggle = screen.getByRole('checkbox', {
      name: 'Reserve a share of my quota per day until reset',
    });
    expect(perDayToggle).not.toBeChecked();
    expect(screen.getByRole('spinbutton', { name: 'Daily quota reserve percent' })).toBeDisabled();
  });

  it('saves quota-reserve edits with the sibling rule intact', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      nightShift: {
        quotaReserve: { perDay: { enabled: true, percent: 15 } },
      },
    } as never);
    render(<SettingsView />);
    await openSection('nightShift');

    const overallToggle = await screen.findByRole('checkbox', {
      name: 'Stop night work near my overall quota',
    });
    fireEvent.click(overallToggle); // on-by-default → unchecking writes enabled: false
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        nightShift: {
          quotaReserve: {
            perDay: { enabled: true, percent: 15 },
            overall: { enabled: false },
          },
        },
      }),
    );
  });

  it('keeps night work off API keys until the person allows it, and says what that means', async () => {
    const nightShift = { window: { startHour: 23, endHour: 5 } };
    const config = { provider: 'openai', meesterGezelId: 'gz-meester', hasGithubToken: true };
    vi.mocked(api.getConfig).mockResolvedValue({ ...config, nightShift } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      ...config,
      nightShift: { ...nightShift, allowApiKeys: true },
    } as never);
    render(<SettingsView />);
    await openSection('nightShift');

    const allow = await screen.findByRole('checkbox', {
      name: 'Let night work use my OpenAI and Anthropic API keys',
    });
    expect(allow).not.toBeChecked();
    expect(allow).toHaveAccessibleDescription(/Night work on these keys waits/);
    fireEvent.click(allow);
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        nightShift: { ...nightShift, allowApiKeys: true },
      }),
    );
    await waitFor(() => expect(allow).toBeChecked());
    expect(allow).toHaveAccessibleDescription(/can spend on these keys while you sleep/);
  });

  it('clamps a quota percent typed past 100', async () => {
    render(<SettingsView />);
    await openSection('nightShift');
    const overallPercent = await screen.findByRole('spinbutton', {
      name: 'Overall quota floor percent',
    });
    fireEvent.change(overallPercent, { target: { value: '150' } });
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        nightShift: { quotaReserve: { overall: { percent: 100 } } },
      }),
    );
  });

  it('inherits the default AI model until the Night Shift override is enabled', async () => {
    const inheritedConfig = {
      provider: 'openai',
      defaultModel: { openai: 'gpt-day' },
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    };
    vi.mocked(api.getConfig).mockResolvedValue(inheritedConfig as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      ...inheritedConfig,
      nightShift: {
        modelOverride: { enabled: true, provider: 'openai', model: 'gpt-day' },
      },
    } as never);
    const inherited = render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));
    const checkbox = await screen.findByRole('checkbox', {
      name: 'Use a specific model by default during Night Shift',
    });
    expect(checkbox).not.toBeChecked();
    expect(screen.queryByRole('radiogroup', { name: 'Night Shift provider' })).toBeNull();

    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        nightShift: {
          modelOverride: { enabled: true, provider: 'openai', model: 'gpt-day' },
        },
      }),
    );
    expect(
      await screen.findByRole('radiogroup', { name: 'Night Shift provider' }),
    ).toBeInTheDocument();
    inherited.unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'copilot',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      nightShift: {
        modelOverride: { enabled: true, provider: 'openai', model: 'gpt-night' },
      },
    } as never);
    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));

    expect(
      await screen.findByRole('checkbox', {
        name: 'Use a specific model by default during Night Shift',
      }),
    ).toBeChecked();
    expect(screen.getByRole('radiogroup', { name: 'Night Shift provider' })).toBeInTheDocument();
    expect(screen.getByTestId('model-picker-openai')).toBeInTheDocument();
  });

  /** The default-provider pill row, scoped so Night Shift's row can't match. */
  async function defaultProviderSwitch() {
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));
    return within(await screen.findByTestId('default-provider-switch'));
  }

  // Copilot's runtime is an opt-in download. Offering it as a default
  // provider before it exists on disk sets the user up to fail on their first
  // message, so the pill is gated on the availability probe.
  it('hides the GitHub Copilot provider pill when Copilot is not installed', async () => {
    vi.mocked(api.getCopilotStatus).mockResolvedValue(UNAVAILABLE as never);
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();

    // Codex CLI proves the row rendered at all.
    expect(await pills.findByRole('button', { name: 'OpenAI Codex CLI' })).toBeInTheDocument();
    await waitFor(() => expect(pills.queryByRole('button', { name: 'GitHub Copilot' })).toBeNull());
  });

  // Apple's own model needs no download, only the helper on an Apple silicon
  // Mac; the service reports that passively, without running the helper.
  it('offers Apple Intelligence as a provider only when its helper is installed', async () => {
    const hidden = render(<SettingsView />);
    let pills = await defaultProviderSwitch();
    expect(await pills.findByRole('button', { name: 'OpenAI Codex CLI' })).toBeInTheDocument();
    expect(pills.queryByRole('button', { name: 'Apple Intelligence' })).toBeNull();
    hidden.unmount();

    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'copilot',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      appleFoundationModelsStatus: { installed: true },
    } as never);
    render(<SettingsView />);
    pills = await defaultProviderSwitch();
    expect(await pills.findByRole('button', { name: 'Apple Intelligence' })).toBeInTheDocument();
  });

  // Connecting to a server promised its models in the picker, and the
  // Artificial intelligence tab had no way to choose one.
  it('offers a paired server as the default provider and starts it on a model', async () => {
    vi.mocked(api.listRemoteServerModels).mockResolvedValue({
      servers: [
        {
          remoteId: 'a',
          displayName: 'Werkbank',
          status: 'online',
          models: [{ id: 'remote:a/llama-cpp:qwen', name: 'Qwen 27B' }],
        },
      ],
    } as never);
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();
    fireEvent.click(await pills.findByRole('button', { name: 'Werkbank' }));
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        provider: 'remote',
        defaultModel: { remote: 'remote:a/llama-cpp:qwen' },
      }),
    );
  });

  it('keeps the paired-server pill away until a server shares a model', async () => {
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();
    expect(await pills.findByRole('button', { name: 'OpenAI Codex CLI' })).toBeInTheDocument();
    expect(pills.queryByRole('button', { name: 'Remote server' })).toBeNull();
  });

  it('offers both API-key providers alongside their CLI variants', async () => {
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();

    expect(await pills.findByRole('button', { name: 'OpenAI Codex CLI' })).toBeInTheDocument();
    expect(pills.getByRole('button', { name: 'Anthropic Claude CLI' })).toBeInTheDocument();
    expect(pills.getByRole('button', { name: 'OpenAI' })).toBeInTheDocument();
    expect(pills.getByRole('button', { name: 'Anthropic Claude' })).toBeInTheDocument();
    expect(screen.getByTestId('settings-nav-openai')).toBeInTheDocument();
    expect(screen.getByTestId('settings-nav-anthropic')).toBeInTheDocument();
  });

  it('saves an OpenAI API key and optional organization from its restored tab', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
      hasOpenaiApiKey: true,
      openaiApiKey: '****2345',
      openaiOrganization: 'org-example',
    } as never);

    render(<SettingsView />);
    await openSection('openai', 'ai');
    fireEvent.change(await screen.findByPlaceholderText('Paste OpenAI API key (sk-…)'), {
      target: { value: 'sk-test-12345' },
    });
    fireEvent.change(screen.getByPlaceholderText('Organization (optional)'), {
      target: { value: 'org-example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        openaiApiKey: 'sk-test-12345',
        openaiOrganization: 'org-example',
      }),
    );
    expect(await screen.findByTestId('model-picker-openai')).toBeInTheDocument();
  });

  it('saves an Anthropic API key from its restored tab', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
      hasAnthropicApiKey: true,
      anthropicApiKey: '****2345',
    } as never);

    render(<SettingsView />);
    await openSection('anthropic', 'ai');
    fireEvent.change(await screen.findByPlaceholderText('Paste Anthropic API key (sk-ant-…)'), {
      target: { value: 'sk-ant-test-12345' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({ anthropicApiKey: 'sk-ant-test-12345' }),
    );
    expect(await screen.findByTestId('model-picker-anthropic')).toBeInTheDocument();
  });

  // Super Lockdown makes `ChatManager.ensureProvider` refuse every non-local
  // provider, so offering them here sets the user up for a failure that
  // surfaces nowhere near this screen — a stored `codex-cli` default whose
  // probe comes back policy-blocked sends the whole app into first-run
  // onboarding.
  describe('with external chat disabled by the security posture', () => {
    const SUPER_LOCKDOWN = {
      level: 'super-lockdown',
      allowFileEdits: false,
      allowExternalChat: false,
      allowExternalServices: false,
      allowScriptExecution: false,
      allowAppNetwork: false,
    };

    it('greys out the external providers and leaves the on-device ones alone', async () => {
      // An earlier case leaves Copilot reported as absent; this one is about
      // the policy hiding a Copilot that IS installed.
      vi.mocked(api.getCopilotStatus).mockResolvedValue({
        ...UNAVAILABLE,
        available: true,
        source: 'managed',
        managed: 'current',
      } as never);
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        hasGithubToken: true,
        securityPolicy: SUPER_LOCKDOWN,
      } as never);
      render(<SettingsView />);
      const pills = await defaultProviderSwitch();

      const codex = await pills.findByRole('button', { name: 'OpenAI Codex CLI' });
      expect(codex).toBeDisabled();
      expect(codex).toHaveAttribute('title', expect.stringContaining('Super Lockdown'));
      expect(pills.getByRole('button', { name: 'OpenAI' })).toBeDisabled();
      expect(pills.getByRole('button', { name: 'Anthropic Claude' })).toBeDisabled();
      expect(pills.getByRole('button', { name: 'Anthropic Claude CLI' })).toBeDisabled();
      // Copilot arrives on its own availability probe; it is blocked too.
      expect(await pills.findByRole('button', { name: 'GitHub Copilot' })).toBeDisabled();

      // Ollama and the on-device engines never leave the machine, so the
      // policy has nothing to say about them.
      expect(pills.getByRole('button', { name: 'Ollama' })).toBeEnabled();
      expect(pills.getByRole('button', { name: /This PC/ })).toBeEnabled();
    });

    it('drops their setup tabs from the navigation', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        hasGithubToken: true,
        securityPolicy: SUPER_LOCKDOWN,
      } as never);
      render(<SettingsView />);
      await defaultProviderSwitch();

      await waitFor(() => expect(screen.queryByTestId('settings-nav-codexCli')).toBeNull());
      expect(screen.queryByTestId('settings-nav-anthropicCli')).toBeNull();
      expect(screen.queryByTestId('settings-nav-copilot')).toBeNull();
      // The local engine tab is untouched.
      expect(screen.getByTestId('settings-nav-llamaCpp')).toBeInTheDocument();
    });

    it('says why chat is dead when the stored default is one of them', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'codex-cli',
        meesterGezelId: 'gz-meester',
        hasGithubToken: true,
        securityPolicy: SUPER_LOCKDOWN,
      } as never);
      render(<SettingsView />);
      await defaultProviderSwitch();

      expect(
        await screen.findByText(/keeps every chat on this device/, { exact: false }),
      ).toBeInTheDocument();
      expect(screen.getByText('Codex CLI')).toBeInTheDocument();
      // The dead provider's own configuration block is gone with its tab.
      expect(screen.queryByTestId('model-picker-codex-cli')).toBeNull();
    });

    it('sends a deep link to a hidden tab back to the AI tab', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'llama-cpp',
        meesterGezelId: 'gz-meester',
        hasGithubToken: true,
        securityPolicy: SUPER_LOCKDOWN,
      } as never);
      render(<SettingsView />);
      // Reachable before config lands, and from `takePendingSettingsSection`.
      window.dispatchEvent(
        new CustomEvent('gezel:navigate', { detail: { view: 'settings', section: 'codexCli' } }),
      );

      expect(await screen.findByTestId('default-provider-switch')).toBeInTheDocument();
    });
  });

  it('keeps the Copilot pill when Copilot is already the configured provider', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'copilot',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.getCopilotStatus).mockResolvedValue(UNAVAILABLE as never);
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();

    // Never strand a configured user without the control to change it.
    expect(await pills.findByRole('button', { name: 'GitHub Copilot' })).toBeInTheDocument();
  });

  it('offers the Copilot pill while availability is still unknown', async () => {
    // `null` means "not answered yet", not "unavailable" — treating it as the
    // latter makes the pill blink out on every mount.
    vi.mocked(api.getCopilotStatus).mockRejectedValue(new Error('older daemon'));
    render(<SettingsView />);
    const pills = await defaultProviderSwitch();

    expect(await pills.findByRole('button', { name: 'GitHub Copilot' })).toBeInTheDocument();
  });

  // Sizes come from the settings-page recipe, not inline styles.
  it('draws the Copilot sandbox switch as a settings-page checkbox', async () => {
    render(<SettingsView />);
    await openSection('copilot', 'ai');

    const checkbox = await screen.findByRole('checkbox', {
      name: 'Sandbox Copilot to gezel tools only',
    });
    expect(checkbox.closest('.gz-setting-check')).not.toBeNull();
    expect(checkbox.closest('label')).toBeNull();
  });

  it('describes Copilot PAT authentication as a GitHub token with Copilot scope', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      githubToken: '********KzTe',
    } as never);

    render(<SettingsView />);
    await openSection('copilot', 'ai');

    const heading = await screen.findByRole('heading', {
      name: /Alternative sign-in: GitHub token/,
    });
    const card = heading.closest('section');
    expect(card).not.toBeNull();
    expect(card).toHaveTextContent(
      'Use a classic GitHub personal access token with the copilot scope.',
    );
    expect(card).toHaveTextContent('<Stored GitHub token>');
    expect(card).not.toHaveTextContent('KzTe');
    expect(within(card as HTMLElement).getByPlaceholderText('Replace GitHub token…')).toBeVisible();
  });

  // A bakery owner on This PC opened the Copilot page and read "copilot
  // provider failed to start: Pending response rejected since connection got
  // disposed" for a provider they never chose (2026-11-09).
  it('does not probe Copilot on open when nobody uses it, and says a failure plainly', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'llama-cpp',
      meesterGezelId: 'gz-meester',
      hasGithubToken: false,
    } as never);
    vi.mocked(api.testProvider).mockResolvedValue({
      ok: false,
      error:
        'copilot provider failed to start: Pending response rejected since connection got disposed. Go to Settings and check your credentials.',
    } as never);

    render(<SettingsView />);
    await openSection('copilot', 'ai');

    expect(await screen.findByText('Not set up. Sign in below to use Copilot.')).toBeVisible();
    expect(vi.mocked(api.testProvider).mock.calls.map(([p]) => p)).not.toContain('copilot');

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const failure = await screen.findByText(/Not connected\. Sign in below/);
    expect(failure).not.toHaveTextContent('Pending response');
    expect(failure).toHaveAttribute('title', expect.stringContaining('Pending response'));
  });

  it('copilotIsInUse counts the default, the Night Shift, a crew member and a token', () => {
    expect(copilotIsInUse({ provider: 'llama-cpp' } as never, [])).toBe(false);
    expect(copilotIsInUse({ provider: 'copilot' } as never, [])).toBe(true);
    expect(
      copilotIsInUse(
        { provider: 'llama-cpp', nightShift: { modelOverride: { provider: 'copilot' } } } as never,
        [],
      ),
    ).toBe(true);
    expect(copilotIsInUse({ provider: 'llama-cpp' } as never, [{ provider: 'copilot' }])).toBe(
      true,
    );
    expect(copilotIsInUse({ provider: 'llama-cpp', hasGithubToken: true } as never, [])).toBe(true);
  });

  it('offers the expanded Codex CLI reasoning levels', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'codex-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      defaultModel: { 'codex-cli': 'gpt-5.6-sol' },
      codexCli: { defaultReasoningEffort: 'max' },
      codexCliStatus: { installed: true, path: '/usr/local/bin/codex', version: '0.145.0' },
    } as never);
    vi.mocked(api.listProviderModels).mockResolvedValue({
      models: [
        {
          id: 'gpt-5.6-sol',
          name: 'gpt-5.6-sol — GPT-5.6 Sol',
          supportsReasoning: true,
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          defaultReasoningEffort: 'low',
        },
        {
          id: 'gpt-6.1-sol',
          name: 'gpt-6.1-sol — GPT-6.1 Sol',
          supportsReasoning: true,
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          defaultReasoningEffort: 'low',
        },
      ],
    } as never);

    render(<SettingsView />);
    await openSection('codexCli', 'ai');

    expect(await screen.findByTestId('model-picker-codex-cli')).toBeInTheDocument();
    const effortTray = await screen.findByRole('radiogroup', { name: 'Reasoning effort' });
    expect(
      within(effortTray).getByRole('radio', { name: 'Model default (Low)' }),
    ).toBeInTheDocument();
    expect(within(effortTray).queryByRole('radio', { name: 'Minimal' })).toBeNull();
    expect(within(effortTray).getByRole('radio', { name: 'Extra high' })).toBeInTheDocument();
    expect(within(effortTray).getByRole('radio', { name: 'Maximum' })).toBeChecked();
    expect(within(effortTray).getByRole('radio', { name: 'Ultra' })).toBeInTheDocument();
    expect(screen.queryByText(/model_reasoning_effort/)).toBeNull();
    expect(screen.getByText('Gezel tools')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', {
        name: "Give Codex Gezel's tools, such as search, memories, and tasks",
      }),
    ).toBeChecked();
    expect(
      screen.getByText('Disable to run Codex with only its built-in tools.'),
    ).toBeInTheDocument();
  });

  it('shows the Codex effort tray when the model uses Gezel’s default', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'codex-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      codexCliStatus: { installed: true, path: '/usr/local/bin/codex', version: '0.145.0' },
    } as never);
    vi.mocked(api.listProviderModels).mockResolvedValue({
      models: [
        {
          id: 'gpt-6.1-sol',
          name: 'gpt-6.1-sol — GPT-6.1 Sol',
          supportsReasoning: true,
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          defaultReasoningEffort: 'low',
        },
      ],
    } as never);

    render(<SettingsView />);
    await openSection('codexCli', 'ai');

    const effortTray = await screen.findByRole('radiogroup', { name: 'Reasoning effort' });
    expect(within(effortTray).getByRole('radio', { name: 'Model default (Low)' })).toBeChecked();
    expect(within(effortTray).getByRole('radio', { name: 'Low' })).toBeInTheDocument();
    expect(within(effortTray).getByRole('radio', { name: 'Extra high' })).toBeInTheDocument();
  });

  it('offers model-specific Claude CLI reasoning levels', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'anthropic-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      defaultModel: { 'anthropic-cli': 'opus' },
      defaultReasoningEffort: { 'anthropic-cli': 'xhigh' },
      anthropicCliStatus: { installed: true, path: '/usr/local/bin/claude', version: '2.1.144' },
    } as never);
    vi.mocked(api.listProviderModels).mockResolvedValue({
      models: [
        {
          id: 'opus',
          name: 'opus — Latest Claude Opus',
          supportsReasoning: true,
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultReasoningEffort: 'xhigh',
        },
      ],
    } as never);

    render(<SettingsView />);
    await openSection('anthropicCli', 'ai');

    expect(await screen.findByTestId('model-picker-anthropic-cli')).toBeInTheDocument();
    const effortSelect = await screen.findByDisplayValue('xhigh');
    expect(
      within(effortSelect).getByRole('option', { name: 'Default (xhigh)' }),
    ).toBeInTheDocument();
    expect(within(effortSelect).getByRole('option', { name: 'low' })).toBeInTheDocument();
    expect(within(effortSelect).getByRole('option', { name: 'max' })).toBeInTheDocument();
    expect(within(effortSelect).queryByRole('option', { name: 'ultra' })).toBeNull();
  });

  it('mirrors the connected Claude CLI model and reasoning controls on the AI screen', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'anthropic-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      defaultModel: { 'anthropic-cli': 'opus' },
      defaultReasoningEffort: { 'anthropic-cli': 'xhigh' },
    } as never);
    vi.mocked(api.listProviderModels).mockResolvedValue({
      models: [
        {
          id: 'opus',
          name: 'opus — Latest Claude Opus',
          supportsReasoning: true,
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultReasoningEffort: 'xhigh',
        },
      ],
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-defaults'));

    expect(await screen.findByTestId('model-picker-anthropic-cli')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('xhigh')).toBeInTheDocument();
    expect(screen.getByText(/Permissions and advanced settings live in the/)).toBeInTheDocument();
  });

  it('keeps the CLI model controls off the AI screen until the CLI is connected', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'codex-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.testProvider).mockResolvedValue({
      ok: false,
      error: 'The Codex command line interface (CLI) was not found.',
    } as never);

    render(<SettingsView />);
    fireEvent.click(await screen.findByTestId('settings-nav-defaults'));

    expect(await screen.findByText(/The Codex CLI is not connected yet/)).toBeInTheDocument();
    expect(screen.queryByTestId('model-picker-codex-cli')).toBeNull();
    expect(screen.queryByText('Reasoning effort')).toBeNull();
    const listedProviders = vi.mocked(api.listProviderModels).mock.calls.map(([p]) => p);
    expect(listedProviders).not.toContain('codex-cli');
  });

  it('offers human-readable Claude permission choices in a tray', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'anthropic-cli',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
      anthropicCli: { defaultPermissionMode: 'acceptEdits' },
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'anthropic-cli',
      meesterGezelId: 'gz-meester',
      anthropicCli: { defaultPermissionMode: 'bypassPermissions' },
    } as never);

    render(<SettingsView />);
    await openSection('anthropicCli', 'ai');

    const tray = await screen.findByRole('radiogroup', { name: 'Default permission' });
    expect(within(tray).getByRole('radio', { name: /Accept edits/i })).toBeChecked();
    expect(within(tray).queryByText('bypassPermissions')).toBeNull();
    const readout = screen.getByText(/Approve file changes; ask before commands/);
    expect(within(readout).getByText('Accept edits')).toBeInTheDocument();
    expect(screen.queryByText(/Read and review without making changes/)).toBeNull();
    expect(screen.getByText('Gezel tools')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', {
        name: "Give Claude Gezel's tools, such as search, memories, and tasks",
      }),
    ).toBeChecked();
    expect(
      screen.getByText('Disable to run Claude with only its built-in tools.'),
    ).toBeInTheDocument();

    fireEvent.click(within(tray).getByRole('radio', { name: /Full access/i }));

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        anthropicCli: { defaultPermissionMode: 'bypassPermissions' },
      }),
    );
  });

  it('lists gezellen for the Meester picker', async () => {
    render(<SettingsView />);
    await waitFor(() => {
      expect(api.listGezels).toHaveBeenCalled();
    });
  });

  it('shows the designated Librarian and explains project-level opt-in', async () => {
    render(<SettingsView />);
    await openSection('team', 'more');

    expect(await screen.findByTestId('boekwachter-settings')).toHaveTextContent(
      'A project with a Librarian on its assigned crew',
    );
    expect(screen.getByTestId('boekwachter-settings')).toHaveTextContent('Noor');
  });
});

describe('generalist mode switch', () => {
  it('shows the three keys under Artificial intelligence with Automatic latched by default', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));
    const tray = within(await screen.findByRole('radiogroup', { name: 'Run in generalist mode' }));
    expect(tray.getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'true');
    expect(tray.getByRole('radio', { name: 'On' })).toHaveAttribute('aria-checked', 'false');
    expect(tray.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'false');
  });

  it('latches the configured key and writes the choice through updateConfig', async () => {
    window.__GEZEL__ = { ...window.__GEZEL__, token: 'test-token', platform: 'darwin' };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      generalistMode: 'off',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({
      provider: 'mlx',
      generalistMode: 'on',
      meesterGezelId: 'gz-meester',
      hasGithubToken: true,
    } as never);
    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Artificial intelligence/ }));
    const tray = within(await screen.findByRole('radiogroup', { name: 'Run in generalist mode' }));
    expect(tray.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(tray.getByRole('radio', { name: 'On' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ generalistMode: 'on' }));
    await waitFor(() =>
      expect(tray.getByRole('radio', { name: 'On' })).toHaveAttribute('aria-checked', 'true'),
    );
  });
});

describe('SettingsView deep links', () => {
  // SettingsView is lazy(), so React may render it, discard that render, and
  // render again. Consuming the section in the discarded pass made the chat's
  // "Choose a model" button land on General instead of the models page.
  it('does not spend a requested section on a render that never commits', async () => {
    requestSettingsSection('llamaCpp');
    renderToStaticMarkup(<SettingsView />);
    expect(peekPendingSettingsSection()).toBe('llamaCpp');

    render(<SettingsView />);
    await waitFor(() => expect(peekPendingSettingsSection()).toBeNull());
  });
});
