import {
  type GezelSummary,
  OFFLINE_RUNTIME_CAPABILITIES,
  type Project,
  type RecentTab,
} from '@bendyline/gezel';
import { GezelApiError } from '@bendyline/gezel-client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
// Keep the avatar trivial so the gezel name only appears once in the row.
vi.mock('./GezelIcon.js', () => ({
  GezelIcon: ({ name }: { name: string }) => <span data-testid="gezel-icon" data-name={name} />,
}));
// FileTree's menu mechanics are exercised by its own tests; expose its action
// callbacks here so this suite can verify the sidebar wiring and dialogs.
vi.mock('./FileTree.js', () => ({
  FileTree: ({
    entries,
    onSelect,
    onRename,
    onDelete,
    actionsForEntry,
    trailingForEntry,
  }: {
    entries: Array<{ name: string; path: string; isDirectory: boolean; mtimeMs?: number }>;
    onSelect?: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    onRename?: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    onDelete?: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    actionsForEntry?: (entry: {
      name: string;
      path: string;
      isDirectory: boolean;
    }) => Array<{
      label: string;
      onSelect: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    }>;
    trailingForEntry?: (entry: {
      name: string;
      path: string;
      isDirectory: boolean;
    }) => React.ReactNode;
  }) => (
    <div data-testid="file-tree">
      {entries.length} docs
      {entries.map((entry) => {
        const actions = actionsForEntry?.(entry) ?? [];
        return (
          <span key={entry.path} data-testid={`sidebar-document-${entry.path}`}>
            <button type="button" onClick={() => onSelect?.(entry)}>
              Select {entry.name}
            </button>
            <button type="button" onClick={() => onRename?.(entry)}>
              Rename {entry.name}
            </button>
            <button type="button" onClick={() => onDelete?.(entry)}>
              Delete {entry.name}
            </button>
            {actions.map((action) => (
              <button key={action.label} type="button" onClick={() => action.onSelect(entry)}>
                {action.label} {entry.name}
              </button>
            ))}
            {trailingForEntry?.(entry)}
          </span>
        );
      })}
    </div>
  ),
}));

const { Sidebar } = await import('./Sidebar.js');
const { api } = await import('../api.js');
const { resetUpdateStateForTests } = await import('../update-state.js');
const { consumeFocusSessionError } = await import('./pending-focus-session-error.js');
// A drop loads the import helper lazily. Loaded cold inside a test, its graph
// is transformed while waitFor's one second runs, which a loaded machine did
// not always have. Collection has no clock; the drop then loads it from the cache.
await import('./SquisqIntegration/document-import.js');

const PROJECTS: Project[] = [
  { id: 'p1', name: 'Alpha' } as Project,
  { id: 'p2', name: 'Beta' } as Project,
];
const GEZELS: GezelSummary[] = [{ id: 'g1', name: 'Maya', role: 'Researcher' } as GezelSummary];

/** The config has arrived and everything drawn from it has rendered. */
async function configLoaded(): Promise<void> {
  await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
  await act(async () => {
    await Promise.all(vi.mocked(api.getConfig).mock.results.map((result) => result.value));
  });
}

describe('Sidebar', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: window.__GEZEL__?.token ?? 'test-token',
      platform: 'linux',
      capabilities: undefined,
    };
    vi.mocked(api.listProjects).mockResolvedValue({ projects: PROJECTS } as never);
    vi.mocked(api.listGezels).mockResolvedValue({ gezels: GEZELS } as never);
    vi.mocked(api.listDocuments).mockResolvedValue({ files: [] } as never);
    vi.mocked(api.readDocument).mockResolvedValue({ content: '' } as never);
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [] } as never);
  });

  it.each([
    ['darwin', 'Open Documents folder in Finder'],
    ['win32', 'Open Documents folder in File Explorer'],
    ['linux', 'Open Documents folder in file manager'],
  ])('opens the Documents folder from its %s context menu', async (platform, label) => {
    const user = userEvent.setup();
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: window.__GEZEL__?.token ?? 'test-token',
      platform,
    };
    vi.mocked(api.revealDocuments).mockResolvedValue({ ok: true, path: '/tmp/documents' });

    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    fireEvent.contextMenu(screen.getByTestId('sidebar-group-documents'));
    await user.click(await screen.findByRole('menuitem', { name: label }));

    expect(api.revealDocuments).toHaveBeenCalledOnce();
  });

  it('renders Home, the groups, and the plain links', async () => {
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(screen.getByTestId('sidebar-meester')).toHaveClass('app-sidebar-home');
    expect(screen.getByTestId('sidebar-group-projects')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-group-documents')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-group-gezels')).toBeInTheDocument();
    // Tasks, Plans, Scripts and History fold into the Workshop group.
    expect(screen.getByTestId('sidebar-group-workshop')).toBeInTheDocument();
    // Benchmarks is intentionally NOT here — it is the "Benchmarks" tab in
    // Settings (see AREA_LINKS in Sidebar.tsx).
    expect(screen.queryByTestId('sidebar-area-benchmarks')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-area-settings')).toBeInTheDocument();
  });

  it('warms destinations on pointer and keyboard intent before selection', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: true }));
    const onPreload = vi.fn();
    render(
      <Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} onPreload={onPreload} />,
    );

    fireEvent.pointerEnter(screen.getByTestId('sidebar-area-tasks'));
    fireEvent.focus(screen.getByTestId('sidebar-area-settings'));
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Alpha' }));

    expect(onPreload).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'area', area: 'tasks' }),
    );
    expect(onPreload).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'area', area: 'settings' }),
    );
    expect(onPreload).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', id: 'p1' }));
  });

  it('shows the five most recent documents alphabetically and omits folders', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ documents: true }));
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [
        { name: 'folder', path: 'folder', isDirectory: true, mtimeMs: 10_000 },
        { name: 'zulu.md', path: 'zulu.md', isDirectory: false, mtimeMs: 100 },
        { name: 'echo.md', path: 'echo.md', isDirectory: false, mtimeMs: 200 },
        { name: 'delta.md', path: 'delta.md', isDirectory: false, mtimeMs: 300 },
        { name: 'charlie.md', path: 'charlie.md', isDirectory: false, mtimeMs: 400 },
        { name: 'bravo.md', path: 'bravo.md', isDirectory: false, mtimeMs: 500 },
        { name: 'alpha.md', path: 'alpha.md', isDirectory: false, mtimeMs: 600 },
      ],
    } as never);

    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('file-tree')).toHaveTextContent('5 docs'));
    const paths = Array.from(screen.getByTestId('file-tree').querySelectorAll('[data-testid]')).map(
      (element) => element.getAttribute('data-testid'),
    );
    expect(paths).toEqual([
      'sidebar-document-alpha.md',
      'sidebar-document-bravo.md',
      'sidebar-document-charlie.md',
      'sidebar-document-delta.md',
      'sidebar-document-echo.md',
    ]);
    expect(screen.queryByRole('button', { name: 'Rename folder' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename zulu.md' })).not.toBeInTheDocument();
  });

  it('imports OS-dropped Markdown and Office files into the shared Documents root', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [{ name: 'notes.md', path: 'notes.md', isDirectory: false, mtimeMs: 100 }],
    } as never);
    vi.mocked(api.writeDocument).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.writeDocumentBinary).mockResolvedValue({ ok: true } as never);
    const created = vi.fn();
    window.addEventListener('gezel:document-created', created);

    const { container } = render(
      <Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );
    await waitFor(() => expect(api.listDocuments).toHaveBeenCalled());

    const markdown = new File(['# Dropped'], 'notes.md', { type: 'text/markdown' });
    Object.defineProperty(markdown, 'text', { value: vi.fn(async () => '# Dropped') });
    const docx = new File(['docx bytes'], 'brief.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const xlsx = new File(['xlsx bytes'], 'budget.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const dataTransfer = {
      types: ['Files'],
      files: [markdown, docx, xlsx],
      dropEffect: 'none',
    };
    const target = container.querySelector('[data-group="documents"]');
    expect(target).not.toBeNull();

    fireEvent.dragEnter(target!, { dataTransfer });
    expect(screen.getByText('Drop to add to Documents')).toBeInTheDocument();
    fireEvent.drop(target!, { dataTransfer });

    await waitFor(() => {
      expect(api.writeDocument).toHaveBeenCalledWith('notes 2.md', '# Dropped');
      expect(api.writeDocumentBinary).toHaveBeenCalledWith('brief.docx', docx, docx.type);
      expect(api.writeDocumentBinary).toHaveBeenCalledWith('budget.xlsx', xlsx, xlsx.type);
    });
    expect(await screen.findByText('Added 3 files.')).toBeInTheDocument();
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: {
          path: 'budget.xlsx',
          paths: ['notes 2.md', 'brief.docx', 'budget.xlsx'],
        },
      }),
    );

    window.removeEventListener('gezel:document-created', created);
  });

  it('keeps pinned documents in the list beyond the five recent slots', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ documents: true }));
    window.localStorage.setItem(
      'gezel:documents:quick-list:v1',
      JSON.stringify({ pinnedPaths: ['zulu.md'], lastUsedAt: {} }),
    );
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [
        { name: 'zulu.md', path: 'zulu.md', isDirectory: false, mtimeMs: 100 },
        { name: 'echo.md', path: 'echo.md', isDirectory: false, mtimeMs: 200 },
        { name: 'delta.md', path: 'delta.md', isDirectory: false, mtimeMs: 300 },
        { name: 'charlie.md', path: 'charlie.md', isDirectory: false, mtimeMs: 400 },
        { name: 'bravo.md', path: 'bravo.md', isDirectory: false, mtimeMs: 500 },
        { name: 'alpha.md', path: 'alpha.md', isDirectory: false, mtimeMs: 600 },
      ],
    } as never);

    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('file-tree')).toHaveTextContent('6 docs'));
    expect(screen.getByLabelText('Pinned')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Unpin from Documents list zulu.md' }),
    ).toBeInTheDocument();
  });

  it('shows a per-row actions menu for each gezel', async () => {
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    fireEvent.click(screen.getByTestId('sidebar-group-toggle-gezels'));
    expect(await screen.findByRole('button', { name: 'Actions for Maya' })).toBeInTheDocument();
  });

  it("opens the Gezellen list when a gezel's chat opens, and lets it close again", async () => {
    const { rerender } = render(
      <Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', { name: 'Actions for Maya' })).toBeNull();

    rerender(
      <Sidebar
        selection={{ kind: 'gezel', id: 'g1' } as RecentTab}
        onSelect={vi.fn()}
        onOpenArea={vi.fn()}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Actions for Maya' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidebar-group-toggle-gezels'));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Actions for Maya' })).toBeNull(),
    );
  });

  it('shows a working indicator on an active gezel and opens that gezel from it', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ gezels: true }));
    const onSelect = vi.fn();
    const preferWorking = vi.fn();
    window.addEventListener('gezel:prefer-working-project', preferWorking);
    render(
      <Sidebar
        selection={null}
        onSelect={onSelect}
        onOpenArea={vi.fn()}
        activeGezelIds={new Set(['g1'])}
      />,
    );

    const working = await screen.findByRole('button', {
      name: 'Maya is working. Open their page.',
    });
    expect(working.querySelectorAll('.project-row-thinking-dot')).toHaveLength(3);

    fireEvent.click(working);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'gezel', id: 'g1' }));
    expect(preferWorking).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { gezelId: 'g1' } }),
    );
    window.removeEventListener('gezel:prefer-working-project', preferWorking);
  });

  it('says plain Home: the Chat tab is where the Meester is named', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      meesterGezelId: 'g1',
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await configLoaded();

    const home = screen.getByTestId('sidebar-meester');
    expect(home).toHaveTextContent(/^Home$/);
    expect(home).toHaveAttribute('title', 'Home');
  });

  it('labels the home tab "Get started" during first run (on-device provider, no model yet)', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'llama-cpp' } as never);
    vi.mocked(api.listLlamaCppModels).mockResolvedValue({ models: [] } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByTestId('sidebar-meester')).toHaveTextContent('Get started'),
    );
  });

  it.each([
    ['openai', { hasOpenaiApiKey: false }],
    ['anthropic', { hasAnthropicApiKey: false }],
  ] as const)('labels the home tab "Get started" when %s has no API key', async (provider, key) => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider, ...key } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId('sidebar-meester')).toHaveTextContent('Get started'),
    );
  });

  it('labels the home tab "Home" once an on-device model is installed', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'llama-cpp' } as never);
    vi.mocked(api.listLlamaCppModels).mockResolvedValue({
      models: [{ name: 'qwen3.6-27b-q4' }],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('sidebar-meester')).toHaveTextContent(/^Home$/));
  });

  it('hides the Scripts area link unless advanced features are on', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: true }));
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock', meesterGezelId: 'g1' } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // Config (showAdvancedFeatures unset) resolves async; wait for the
    // sidebar to settle, then confirm Scripts is absent.
    await configLoaded();
    expect(screen.getByTestId('sidebar-area-tasks')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-area-scripts')).not.toBeInTheDocument();
  });

  it('shows the Scripts area link when advanced features are on', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      showAdvancedFeatures: true,
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // Advanced features also open the Workshop group Scripts lives in.
    expect(await screen.findByTestId('sidebar-area-scripts')).toBeInTheDocument();
  });

  it('hides the Knowledge area link until a catalog is registered', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock', meesterGezelId: 'g1' } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await configLoaded();
    expect(screen.queryByTestId('sidebar-area-knowledge')).not.toBeInTheDocument();
  });

  it('shows the Knowledge area link the moment ≥1 catalog is registered', async () => {
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({
      catalogs: [
        {
          ref: {
            publisherId: 'p',
            catalogId: 'c',
            version: '1.0.0',
            contentDigest: 'a'.repeat(64),
            storageScope: 'user',
          },
          enabled: true,
          addedAt: '2026-01-01T00:00:00.000Z',
          mounted: true,
        },
      ],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(await screen.findByTestId('sidebar-area-knowledge')).toBeInTheDocument();
  });

  it('hides the built-in "Default" project from the list', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'default', name: 'Default' } as Project, ...PROJECTS],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // User-created projects still show…
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    // …but the built-in scratchpad does not.
    expect(screen.queryByText('Default')).not.toBeInTheDocument();
  });

  it('shows the empty state when only the Default project exists', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'default', name: 'Default' } as Project],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // An empty group offers the way to start rather than only saying so.
    expect(
      await screen.findByRole('button', { name: 'Start your first project' }),
    ).toBeInTheDocument();
  });

  it('keeps the current Default project visible and selected after restore', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'default', name: 'Default' } as Project],
    } as never);
    const selection: RecentTab = { kind: 'project', id: 'default', at: 0, order: 0 };
    render(<Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    const currentProject = await screen.findByRole('button', { name: 'Default' });
    expect(currentProject).toHaveClass('active');
    expect(currentProject).toHaveAttribute('aria-current', 'page');
    expect(currentProject.closest('li')).toHaveClass('app-sidebar-proj-row', 'active');
    expect(screen.queryByText('Start your first project')).not.toBeInTheDocument();
  });

  /**
   * Scripts is hidden unless "show advanced features" is on, but the Home
   * "Save a routine" tip navigates there regardless. The rail derives its
   * active row by matching the selection against the rendered roster, so a
   * hidden destination matched nothing and the rail showed no active row at
   * all — silently disagreeing with the canvas.
   */
  it('surfaces a hidden area as a transient row while it is the destination', async () => {
    const selection: RecentTab = { kind: 'area', area: 'scripts', at: 0, order: 0 };
    render(<Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    const row = await screen.findByRole('button', { name: 'Scripts' });
    expect(row).toHaveClass('active');
  });

  it('gives a hidden Workshop area one row, inside the group and in its usual place', async () => {
    window.localStorage.setItem('gezel:nav:sidebar-stay-open', '1');
    const selection: RecentTab = { kind: 'area', area: 'scripts', at: 0, order: 0 };
    const { container } = render(
      <Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );

    await waitFor(() => expect(api.listProjects).toHaveBeenCalled());
    expect(screen.getAllByRole('button', { name: 'Scripts' })).toHaveLength(1);
    const workshop = container.querySelector('[data-group="workshop"]');
    expect(
      Array.from(workshop?.querySelectorAll('[data-testid^="sidebar-area-"]') ?? []).map((link) =>
        link.getAttribute('data-testid'),
      ),
    ).toEqual([
      'sidebar-area-tasks',
      'sidebar-area-craftbooks',
      'sidebar-area-scripts',
      'sidebar-area-history',
    ]);
    // The plain links below hold no second copy.
    expect(
      Array.from(
        container.querySelectorAll('.app-sidebar-links [data-testid^="sidebar-area-"]'),
      ).map((link) => link.getAttribute('data-testid')),
    ).toEqual(['sidebar-area-settings']);
  });

  it('still surfaces a hidden area outside Workshop among the plain links', async () => {
    const selection: RecentTab = { kind: 'area', area: 'handboek', at: 0, order: 0 };
    const { container } = render(
      <Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );

    expect(await screen.findByTestId('sidebar-area-handboek')).toHaveClass('active');
    expect(
      Array.from(
        container.querySelectorAll('.app-sidebar-links [data-testid^="sidebar-area-"]'),
      ).map((link) => link.getAttribute('data-testid')),
    ).toEqual(['sidebar-area-handboek', 'sidebar-area-settings']);
    expect(
      container.querySelector('[data-group="workshop"] [data-testid="sidebar-area-handboek"]'),
    ).toBeNull();
  });

  it('does not add a transient row for an area that already has a group header', async () => {
    const selection: RecentTab = { kind: 'area', area: 'documents', at: 0, order: 0 };
    render(<Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    // The group header is the destination indicator; a transient plain link
    // would render a second control with the same name.
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /^Documents$/i })).toHaveLength(1);
    });
  });

  it('hides archived projects from the primary navigation list', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'p1', name: 'Alpha' } as Project,
        { id: 'p2', name: 'Buried', archived: true, status: 'inactive' } as Project,
      ],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Buried')).not.toBeInTheDocument();
  });

  it('hides the current project from primary navigation once it is archived', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'p1', name: 'Alpha' } as Project,
        { id: 'p2', name: 'Buried', archived: true, status: 'inactive' } as Project,
      ],
    } as never);
    const selection: RecentTab = { kind: 'project', id: 'p2', at: 0, order: 0 };
    render(<Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Buried')).not.toBeInTheDocument();
  });

  it('lists projects (group expanded by default) and selects one on click', async () => {
    const onSelect = vi.fn();
    render(<Sidebar selection={null} onSelect={onSelect} onOpenArea={vi.fn()} />);
    const alpha = await screen.findByText('Alpha');
    fireEvent.click(alpha);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', id: 'p1' }));
  });

  it('marks the selected entity active', async () => {
    const selection: RecentTab = { kind: 'project', id: 'p2', at: 0, order: 0 };
    render(<Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    const beta = await screen.findByText('Beta');
    expect(beta.closest('button')?.className).toContain('active');
    expect(beta.closest('button')).toHaveAttribute('aria-current', 'page');
    expect(beta.closest('li')).toHaveClass('app-sidebar-proj-row', 'active');
  });

  it('shows the per-project signal by precedence: intervene > poisoned > thinking > status', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'p1', name: 'Alpha' } as Project,
        { id: 'p2', name: 'Beta' } as Project,
        { id: 'p3', name: 'Gamma', status: 'stable' } as Project,
        { id: 'p4', name: 'Delta' } as Project,
      ],
    } as never);
    render(
      <Sidebar
        selection={null}
        onSelect={vi.fn()}
        onOpenArea={vi.fn()}
        activeProjectIds={new Set(['p1', 'p2', 'p4'])}
        pendingByProject={new Map([['p1', 2]])}
        poisonedProjects={
          new Map([
            ['p1', { sessionId: 's1', gezelId: 'g1', error: 'boom' }],
            ['p4', { sessionId: 's4', gezelId: 'g1', error: 'context overflow' }],
          ])
        }
      />,
    );
    await screen.findByText('Alpha');
    const alphaActions = screen.getByRole('button', { name: 'Actions for Alpha' });
    expect(alphaActions.nextElementSibling).toHaveClass('app-sidebar-proj-signal');
    // p1 is pending + poisoned + active → intervene (pending) wins.
    expect(
      screen.getByRole('button', { name: /Open Activity: 2 items need you in Alpha/ }),
    ).toBeInTheDocument();
    // p4 is poisoned + active → poisoned beats working.
    expect(
      screen.getByRole('button', { name: /Delta: a reply didn't finish\. Go to it in the chat/ }),
    ).toBeInTheDocument();
    // p2 is only working → animated thinking indicator.
    expect(screen.getByRole('button', { name: /Beta: Gezel is working/ })).toBeInTheDocument();
    // p3 is idle with a non-default status → the status dot.
    const gammaRow = screen.getByText('Gamma').closest('li');
    const stableStatus = gammaRow?.querySelector('.project-row-status-stable');
    expect(stableStatus).toHaveAttribute(
      'aria-label',
      'Gamma: Stable — work is at rest because its tasks are finished or canceled; new or resumed tasks reactivate it.',
    );
    expect(stableStatus).toHaveAttribute('type', 'button');
  });

  it.each([
    ['active', 'Active — automatic project work can run, including scheduled tasks and handoffs.'],
    ['readonly', 'Read-only — automatic project work is paused for review; chat still works.'],
    [
      'inactive',
      'Inactive — automatic project work is paused; chat still works. Archived projects are hidden from this list.',
    ],
  ] as const)('explains the %s project status', async (status, description) => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'p1', name: 'Alpha', status } as Project],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    expect(
      await screen.findByRole('button', { name: `Alpha: ${description}` }),
    ).toBeInTheDocument();
  });

  it('opens the Needs you section of Activity for the project when the attention button is clicked', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'p1', name: 'Alpha' } as Project],
    } as never);
    vi.mocked(api.listQuestions).mockResolvedValue({ questions: [] } as never);
    render(
      <Sidebar
        selection={null}
        onSelect={vi.fn()}
        onOpenArea={vi.fn()}
        pendingByProject={new Map([['p1', 1]])}
      />,
    );
    await screen.findByText('Alpha');
    const opened = vi.fn();
    window.addEventListener('gezel:open-updates', opened);
    try {
      fireEvent.click(
        screen.getByRole('button', { name: /Open Activity: 1 item needs you in Alpha/ }),
      );
      expect(opened).toHaveBeenCalledTimes(1);
      expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
        projectId: 'p1',
        section: 'needs-you',
      });
    } finally {
      window.removeEventListener('gezel:open-updates', opened);
    }
  });

  it('jumps to the failed turn when the error indicator is clicked', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'p1', name: 'Alpha' } as Project],
    } as never);
    const onSelect = vi.fn();
    const onOpenProject = vi.fn();
    const onFocusError = vi.fn();
    window.addEventListener('gezel:open-project', onOpenProject);
    window.addEventListener('gezel:focus-session-error', onFocusError);
    render(
      <Sidebar
        selection={null}
        onSelect={onSelect}
        onOpenArea={vi.fn()}
        poisonedProjects={new Map([['p1', { sessionId: 's1', gezelId: 'g1', error: 'boom' }]])}
      />,
    );
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByRole('button', { name: /Alpha: a reply didn't finish/ }));

    // Selects the project, flips it to the Chat tab, and points the
    // timeline at the session whose turn failed.
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', id: 'p1' }));
    expect(onOpenProject).toHaveBeenCalled();
    const focus = onFocusError.mock.calls[0]?.[0] as CustomEvent<{
      projectId: string;
      sessionId: string;
    }>;
    expect(focus.detail).toEqual({ projectId: 'p1', sessionId: 's1' });
    // The queued intent covers the case where the project's timeline
    // isn't mounted yet to hear that event.
    expect(consumeFocusSessionError('p1')).toEqual({ projectId: 'p1', sessionId: 's1' });

    window.removeEventListener('gezel:open-project', onOpenProject);
    window.removeEventListener('gezel:focus-session-error', onFocusError);
  });

  it('offers "Clear error indicator" only for a project carrying a failed turn', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'p1', name: 'Alpha' } as Project, { id: 'p2', name: 'Beta' } as Project],
    } as never);
    render(
      <Sidebar
        selection={null}
        onSelect={vi.fn()}
        onOpenArea={vi.fn()}
        poisonedProjects={new Map([['p1', { sessionId: 's1', gezelId: 'g1', error: 'boom' }]])}
      />,
    );
    await screen.findByText('Alpha');

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Alpha' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(
      await screen.findByRole('menuitem', { name: 'Clear error indicator' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: 'Clear error indicator' })).toBeNull(),
    );

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Beta' }), {
      button: 0,
      ctrlKey: false,
    });
    await screen.findByRole('menuitem', { name: 'Delete project…' });
    expect(screen.queryByRole('menuitem', { name: 'Clear error indicator' })).toBeNull();
  });

  it('opens an area via the top-level link', async () => {
    const onOpenArea = vi.fn();
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
    fireEvent.click(screen.getByTestId('sidebar-area-settings'));
    expect(onOpenArea).toHaveBeenCalledWith('settings');
  });

  it('toggles a group via the caret and persists the expanded state', async () => {
    const onOpenArea = vi.fn();
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByTestId('sidebar-group-toggle-projects'));
    await waitFor(() => expect(screen.queryByText('Alpha')).not.toBeInTheDocument());
    const stored = JSON.parse(window.localStorage.getItem('gezel:nav:groups') ?? '{}');
    expect(stored.projects).toBe(false);
    // The caret only toggles — it must not navigate to the area screen.
    expect(onOpenArea).not.toHaveBeenCalled();
  });

  it('opens the area screen when the group title is clicked (no toggle)', async () => {
    const onOpenArea = vi.fn();
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByTestId('sidebar-group-projects'));
    expect(onOpenArea).toHaveBeenCalledWith('projects');
    // Clicking the title opens the screen; it must not collapse the list.
    expect(screen.queryByText('Alpha')).toBeInTheDocument();
    const stored = JSON.parse(window.localStorage.getItem('gezel:nav:groups') ?? '{}');
    expect(stored.projects).not.toBe(false);
  });

  it('opens the area screen from the collapsed icon rail (no expand-only toggle)', async () => {
    window.localStorage.setItem('gezel:nav:sidebar-collapsed', '1');
    const onOpenArea = vi.fn();
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
    fireEvent.click(screen.getByTestId('sidebar-group-projects'));
    // Collapsed icon navigates like the expanded title rather than just
    // expanding the rail + inline list.
    expect(onOpenArea).toHaveBeenCalledWith('projects');
    const stored = JSON.parse(window.localStorage.getItem('gezel:nav:groups') ?? '{}');
    expect(stored.projects).not.toBe(true);
  });

  it('fires the create event when the "+" is clicked', async () => {
    const onOpenArea = vi.fn();
    const handler = vi.fn();
    window.addEventListener('gezel:new-project', handler);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByLabelText('New project'));
    expect(onOpenArea).toHaveBeenCalledWith('projects');
    expect(handler).toHaveBeenCalled();
    window.removeEventListener('gezel:new-project', handler);
  });

  it('document "+" opens a dialog in place (no navigation) and selects the created doc', async () => {
    const onSelect = vi.fn();
    const onOpenArea = vi.fn();
    const created = vi.fn();
    window.addEventListener('gezel:document-created', created);
    vi.mocked(api.writeDocument).mockResolvedValue({ ok: true } as never);
    render(<Sidebar selection={null} onSelect={onSelect} onOpenArea={onOpenArea} />);
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByLabelText('New document'));
    // The "+" must NOT navigate to the full Documents pane.
    expect(onOpenArea).not.toHaveBeenCalled();

    const pathInput = await screen.findByPlaceholderText('e.g. guidelines/coding');
    expect(screen.getByText('.md')).toBeInTheDocument();
    fireEvent.change(pathInput, { target: { value: 'notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(api.writeDocument).toHaveBeenCalledWith('notes.md', '', { createOnly: true });
    });
    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'document', path: 'notes.md' }),
      );
    });
    expect(created).toHaveBeenCalled();
    window.removeEventListener('gezel:document-created', created);
  });

  it('says so when a new document would replace one that exists', async () => {
    const onSelect = vi.fn();
    const message = 'A document or folder already exists at notes.md';
    vi.mocked(api.writeDocument).mockRejectedValue(
      new GezelApiError('Gezel API error 409', 409, { error: message }),
    );
    render(<Sidebar selection={null} onSelect={onSelect} onOpenArea={vi.fn()} />);
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByLabelText('New document'));
    fireEvent.change(await screen.findByPlaceholderText('e.g. guidelines/coding'), {
      target: { value: 'notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(onSelect).not.toHaveBeenCalled();

    // The message belongs to that attempt, not to the next one.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByLabelText('New document'));
    await screen.findByPlaceholderText('e.g. guidelines/coding');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renames a document from the sidebar row menu and broadcasts the new path', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ documents: true }));
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [
        { name: 'notes.md', path: 'notes.md', isDirectory: false },
        { name: 'notes_files', path: 'notes_files', isDirectory: true },
        { name: 'hero.png', path: 'notes_files/hero.png', isDirectory: false },
      ],
    } as never);
    vi.mocked(api.renameDocument).mockResolvedValue({ ok: true } as never);
    const renamed = vi.fn();
    window.addEventListener('gezel:document-renamed', renamed);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Rename notes.md' }));
    const nameInput = await screen.findByPlaceholderText('New name');
    fireEvent.change(nameInput, { target: { value: 'meeting-notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(api.renameDocument).toHaveBeenCalledWith('notes.md', 'meeting-notes.md');
    });
    expect(vi.mocked(api.renameDocument).mock.calls.slice(0, 2)).toEqual([
      ['notes_files', 'meeting-notes_files'],
      ['notes.md', 'meeting-notes.md'],
    ]);
    expect(renamed).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({ fromPath: 'notes.md', toPath: 'meeting-notes.md' }),
      }),
    );
    window.removeEventListener('gezel:document-renamed', renamed);
  });

  it('relinks companion images when a document is renamed from the sidebar', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ documents: true }));
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [
        { name: 'notes.md', path: 'notes.md', isDirectory: false },
        { name: 'notes_files', path: 'notes_files', isDirectory: true },
        { name: 'hero.png', path: 'notes_files/hero.png', isDirectory: false },
      ],
    } as never);
    vi.mocked(api.renameDocument).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.readDocument).mockResolvedValue({
      content: '# Notes\n\n![Hero](notes_files/hero.png)\n',
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Rename notes.md' }));
    const nameInput = await screen.findByPlaceholderText('New name');
    fireEvent.change(nameInput, { target: { value: 'meeting-notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(api.writeDocument).toHaveBeenCalledWith(
        'meeting-notes.md',
        '# Notes\n\n![Hero](meeting-notes_files/hero.png)\n',
      );
    });
  });

  it('confirms before deleting a document from the sidebar row menu', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ documents: true }));
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [
        { name: 'notes.md', path: 'notes.md', isDirectory: false },
        { name: 'notes_files', path: 'notes_files', isDirectory: true },
        { name: 'hero.png', path: 'notes_files/hero.png', isDirectory: false },
      ],
    } as never);
    vi.mocked(api.deleteDocument).mockResolvedValue({ ok: true } as never);
    const deleted = vi.fn();
    window.addEventListener('gezel:document-deleted', deleted);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete notes.md' }));
    expect(await screen.findByText('Delete document?')).toBeInTheDocument();
    expect(api.deleteDocument).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.deleteDocument).mock.calls.slice(0, 2)).toEqual([
      ['notes.md'],
      ['notes_files'],
    ]);
    expect(deleted).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ path: 'notes.md' }) }),
    );
    window.removeEventListener('gezel:document-deleted', deleted);
  });

  it('folds in a new project live on the gezel:project-created event (e.g. a start_project macro)', async () => {
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await screen.findByText('Alpha');
    // A project created elsewhere — the dialog, or a gezel running
    // start_project mid-chat — isn't in the list yet.
    expect(screen.queryByText('Gamma')).not.toBeInTheDocument();

    // Next refresh returns the new project; App's global SSE bridge
    // fires the window event the sidebar listens to.
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [...PROJECTS, { id: 'p3', name: 'Gamma' } as Project],
    } as never);
    fireEvent(
      window,
      new CustomEvent('gezel:project-created', { detail: { id: 'p3', name: 'Gamma' } }),
    );

    expect(await screen.findByText('Gamma')).toBeInTheDocument();
  });

  it('re-reads its projects when the event stream opens again after a stall', async () => {
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await screen.findByText('Alpha');
    // The project was announced while the stream was down, so no
    // gezel:project-created event ever arrives for it.
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [...PROJECTS, { id: 'p3', name: 'Gamma' } as Project],
    } as never);
    fireEvent(window, new CustomEvent('gezel:events-reconnected'));

    expect(await screen.findByText('Gamma')).toBeInTheDocument();
  });

  it('folds in a newly created gezel when the roster-change signal fires', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ gezels: true }));
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    await screen.findByText('Maya');
    expect(screen.queryByText('Sofiya')).not.toBeInTheDocument();

    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [...GEZELS, { id: 'g2', name: 'Sofiya', role: 'Language Trainer' } as GezelSummary],
    } as never);
    fireEvent(window, new CustomEvent('gezel:gezel-updated'));

    expect(await screen.findByText('Sofiya')).toBeInTheDocument();
    expect(screen.getByText('Language Trainer')).toBeInTheDocument();
  });

  it('collapses to icon-only mode (group children removed from the DOM)', async () => {
    window.localStorage.setItem('gezel:nav:sidebar-collapsed', '1');
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // Top-level entries still render; group items do not.
    expect(screen.getByTestId('app-sidebar').className).toContain('collapsed');
    await waitFor(() => expect(api.listProjects).toHaveBeenCalled());
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
  });

  it('folds to icons in an area with its own list, and a hand-opened rail stays open there', () => {
    const tasks = { kind: 'area', area: 'tasks', at: 0, order: 0 } as const;
    const project = { kind: 'project', id: 'p1', at: 0, order: 0 } as const;
    const { rerender } = render(
      <Sidebar selection={tasks} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );
    expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
    // The person's own collapse state is untouched by the automatic fold.
    expect(window.localStorage.getItem('gezel:nav:sidebar-collapsed')).toBeNull();

    rerender(<Sidebar selection={project} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(screen.getByTestId('app-sidebar')).not.toHaveClass('collapsed');

    rerender(<Sidebar selection={tasks} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByTestId('app-sidebar')).not.toHaveClass('collapsed');
    expect(window.localStorage.getItem('gezel:nav:sidebar-stay-open')).toBe('1');

    // Folding it again in a list area hands it back to the automatic rule.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
    expect(window.localStorage.getItem('gezel:nav:sidebar-stay-open')).toBe('0');
    rerender(<Sidebar selection={project} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(screen.getByTestId('app-sidebar')).not.toHaveClass('collapsed');
  });

  it('folds in Projects, whose project list is always open beside it', () => {
    const projects = { kind: 'area', area: 'projects', at: 0, order: 0 } as const;
    render(<Sidebar selection={projects} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
    expect(window.localStorage.getItem('gezel:nav:sidebar-collapsed')).toBeNull();
  });

  it('opens compact navigation without changing the saved desktop width or collapse state', async () => {
    window.localStorage.setItem('gezel:nav:sidebar-collapsed', '1');
    window.localStorage.setItem('gezel:nav:sidebar-width', '320');
    const { rerender } = render(
      <Sidebar compact selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />,
    );

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByTestId('app-sidebar')).not.toHaveClass('collapsed');
    expect(screen.getByTestId('app-sidebar')).toHaveStyle({ width: '100%' });
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-group-toggle-projects'));
    expect(window.localStorage.getItem('gezel:nav:sidebar-collapsed')).toBe('1');
    expect(window.localStorage.getItem('gezel:nav:sidebar-width')).toBe('320');

    rerender(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByTestId('app-sidebar')).toHaveStyle({ width: '320px' });
  });

  it('grows a right sidebar when its grip is dragged left', () => {
    window.localStorage.setItem('gezel:sidebar-side', 'right');
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.mouseDown(grip, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 460 });
    fireEvent.mouseUp(window);

    expect(screen.getByTestId('app-sidebar')).toHaveStyle({ width: '280px' });
    expect(window.localStorage.getItem('gezel:nav:sidebar-width')).toBe('280');
  });

  it('grows the default left sidebar when its grip is dragged right', () => {
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.mouseDown(grip, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 540 });
    fireEvent.mouseUp(window);

    expect(screen.getByTestId('app-sidebar')).toHaveStyle({ width: '280px' });
    expect(window.localStorage.getItem('gezel:nav:sidebar-width')).toBe('280');
  });

  it('shows the role description as the subtitle in boring mode', async () => {
    // Gezels group is collapsed by default — expand it so the rows render.
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ gezels: true }));
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      roleBasedNameOnlyMode: true,
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'g1', name: 'Maya', role: 'Scribe', roleBasedName: 'scribe' } as GezelSummary],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    // The label is the role-based name…
    expect(await screen.findByText('scribe')).toBeInTheDocument();
    // …and the subtitle is the plain-language description, not the role word.
    expect(await screen.findByText('Writing and editing')).toBeInTheDocument();
  });

  it('puts the role description in the tooltip when regular names are used', async () => {
    window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ gezels: true }));
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        { id: 'g1', name: 'Maya', role: 'Crew Lead', roleBasedName: 'crew lead' } as GezelSummary,
      ],
    } as never);
    render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
    const label = await screen.findByText('Maya');
    expect(label.closest('button')?.getAttribute('title')).toBe(
      'Maya — Crew Lead · Manages projects',
    );
  });

  // The builder's tools (Tasks, Plans, Scripts, History) fold into one group so
  // the rail opens on the places an owner uses. Folding is not hiding: the
  // group is one click away and each area keeps its own availability checks.
  describe('Workshop group', () => {
    const railOrder = (container: HTMLElement) =>
      Array.from(container.querySelectorAll('[data-testid]'))
        .map((element) => element.getAttribute('data-testid') ?? '')
        .filter((id) => /^sidebar-(meester|group-(?!toggle-)|area-)/.test(id));
    const storedGroups = () =>
      JSON.parse(window.localStorage.getItem('gezel:nav:groups') ?? '{}') as Record<
        string,
        boolean | undefined
      >;

    it('starts closed, after Crew and before Settings, and opens from its title or caret', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        meesterGezelId: 'g1',
      } as never);
      const onOpenArea = vi.fn();
      const { container } = render(
        <Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />,
      );
      await configLoaded();

      const title = screen.getByTestId('sidebar-group-workshop');
      expect(title).toHaveTextContent('More');
      expect(title).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByTestId('sidebar-group-toggle-workshop')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      // No screen of its own, so nothing to add.
      expect(container.querySelector('[data-group="workshop"] .app-sidebar-add')).toBeNull();
      expect(railOrder(container)).toEqual([
        'sidebar-meester',
        'sidebar-group-projects',
        'sidebar-group-documents',
        'sidebar-group-gezels',
        'sidebar-group-workshop',
        'sidebar-area-settings',
      ]);
      // The default is not a stored choice.
      expect(storedGroups().workshop).toBeUndefined();

      fireEvent.click(title);
      expect(title).toHaveAttribute('aria-expanded', 'true');
      expect(railOrder(container)).toEqual([
        'sidebar-meester',
        'sidebar-group-projects',
        'sidebar-group-documents',
        'sidebar-group-gezels',
        'sidebar-group-workshop',
        'sidebar-area-tasks',
        'sidebar-area-craftbooks',
        'sidebar-area-history',
        'sidebar-area-settings',
      ]);
      expect(storedGroups().workshop).toBe(true);
      // The title only opens and closes the group.
      expect(onOpenArea).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('sidebar-area-history'));
      expect(onOpenArea).toHaveBeenCalledWith('history');

      fireEvent.click(screen.getByTestId('sidebar-group-toggle-workshop'));
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();
      expect(storedGroups().workshop).toBe(false);
    });

    it('starts open for someone whose interests include software', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        interests: { areas: ['home', 'software'] },
      } as never);
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      expect(await screen.findByTestId('sidebar-area-tasks')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-area-history')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-group-workshop')).toHaveAttribute('aria-expanded', 'true');
      expect(storedGroups().workshop).toBeUndefined();
    });

    it('stays closed for interests that are not software', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        meesterGezelId: 'g1',
        interests: { areas: ['home', 'business'] },
      } as never);
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
      await configLoaded();

      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();
    });

    it('starts open when advanced features are on', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        showAdvancedFeatures: true,
      } as never);
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      expect(await screen.findByTestId('sidebar-area-tasks')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-group-workshop')).toHaveAttribute('aria-expanded', 'true');
    });

    it('lets a stored choice win over the default, either way', async () => {
      window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: false }));
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        meesterGezelId: 'g1',
        showAdvancedFeatures: true,
        interests: { areas: ['software'] },
      } as never);
      const closed = render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
      await configLoaded();
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();
      closed.unmount();

      window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: true }));
      vi.mocked(api.getConfig).mockResolvedValue({
        provider: 'mock',
        meesterGezelId: 'g1',
      } as never);
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
      await configLoaded();
      expect(screen.getByTestId('sidebar-area-tasks')).toBeInTheDocument();
    });

    it('keeps its stored choice when another group is toggled', async () => {
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
      await screen.findByText('Alpha');

      fireEvent.click(screen.getByTestId('sidebar-group-toggle-projects'));
      expect(storedGroups()).toMatchObject({ projects: false });
      // Still the default, so a later change of interests can open it.
      expect(storedGroups().workshop).toBeUndefined();

      fireEvent.click(screen.getByTestId('sidebar-group-workshop'));
      fireEvent.click(screen.getByTestId('sidebar-group-toggle-projects'));
      expect(storedGroups()).toMatchObject({ projects: true, workshop: true });
    });

    it('opens when one of its areas becomes the destination, and lets it close again', async () => {
      // Pinned open, so the rail does not fold to icons in these list areas.
      window.localStorage.setItem('gezel:nav:sidebar-stay-open', '1');
      window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: false }));
      const area = (name: 'tasks' | 'history') =>
        ({ kind: 'area', area: name, at: 0, order: 0 }) as const;
      const show = (selection: RecentTab | null) => (
        <Sidebar selection={selection} onSelect={vi.fn()} onOpenArea={vi.fn()} />
      );
      const { rerender } = render(show(null));
      await screen.findByText('Alpha');
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();

      rerender(show(area('tasks')));
      const tasks = await screen.findByTestId('sidebar-area-tasks');
      expect(tasks).toHaveClass('active');
      expect(tasks).toHaveAttribute('aria-current', 'page');
      expect(screen.getByTestId('sidebar-group-workshop')).toHaveAttribute('aria-expanded', 'true');
      // Opening itself is not the person's choice, so it is not stored as one.
      expect(storedGroups().workshop).toBe(false);

      // Closing it while there keeps it closed.
      fireEvent.click(screen.getByTestId('sidebar-group-toggle-workshop'));
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();
      rerender(show(area('tasks')));
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();

      // Another of its areas opens it again, and it stays open on leaving.
      rerender(show(area('history')));
      expect(await screen.findByTestId('sidebar-area-history')).toHaveClass('active');
      rerender(show({ kind: 'project', id: 'p1', at: 0, order: 0 }));
      expect(screen.getByTestId('sidebar-area-history')).not.toHaveClass('active');
    });

    it('shows one icon on the icon rail while closed, and opens the rail and the group from it', async () => {
      window.localStorage.setItem('gezel:nav:sidebar-collapsed', '1');
      const onOpenArea = vi.fn();
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
      await waitFor(() => expect(api.listProjects).toHaveBeenCalled());

      expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
      const icon = screen.getByTestId('sidebar-group-workshop');
      expect(icon).toHaveAttribute('title', 'More');
      expect(icon.querySelector('svg')).not.toBeNull();
      expect(screen.queryByTestId('sidebar-group-toggle-workshop')).not.toBeInTheDocument();
      expect(screen.queryByTestId('sidebar-area-tasks')).not.toBeInTheDocument();

      fireEvent.click(icon);
      expect(screen.getByTestId('app-sidebar')).not.toHaveClass('collapsed');
      expect(screen.getByTestId('sidebar-area-tasks')).toBeInTheDocument();
      expect(storedGroups().workshop).toBe(true);
      expect(window.localStorage.getItem('gezel:nav:sidebar-collapsed')).toBe('0');
      expect(onOpenArea).not.toHaveBeenCalled();
    });

    it('lists its children as icons on the icon rail while open', async () => {
      window.localStorage.setItem('gezel:nav:sidebar-collapsed', '1');
      window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: true }));
      const onOpenArea = vi.fn();
      const { container } = render(
        <Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />,
      );
      await waitFor(() => expect(api.listProjects).toHaveBeenCalled());

      expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
      expect(railOrder(container)).toEqual([
        'sidebar-meester',
        'sidebar-group-projects',
        'sidebar-group-documents',
        'sidebar-group-gezels',
        'sidebar-group-workshop',
        'sidebar-area-tasks',
        'sidebar-area-craftbooks',
        'sidebar-area-history',
        'sidebar-area-settings',
      ]);
      const list = screen.getByTestId('sidebar-area-tasks').closest('ul');
      expect(list).toHaveClass('app-sidebar-list', 'app-sidebar-list-rail');
      expect(list?.closest('[data-group]')).toHaveAttribute('data-group', 'workshop');
      // Entity lists are still dropped from the icon rail.
      expect(screen.queryByText('Alpha')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('sidebar-area-tasks'));
      expect(onOpenArea).toHaveBeenCalledWith('tasks');
      expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
    });

    it('lists its children on the icon rail while the current area is one of them', async () => {
      window.localStorage.setItem('gezel:nav:groups', JSON.stringify({ workshop: false }));
      const history = { kind: 'area', area: 'history', at: 0, order: 0 } as const;
      render(<Sidebar selection={history} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      // History brings its own list, so the rail is folded to icons.
      expect(screen.getByTestId('app-sidebar')).toHaveClass('collapsed');
      expect(screen.getByTestId('sidebar-area-history')).toHaveClass('active');
      expect(screen.getByTestId('sidebar-area-tasks')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'History' })).toHaveLength(1);

      // Closed in the wide rail while there, the icon rail still shows them:
      // the current destination always has a row.
      fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
      fireEvent.click(screen.getByTestId('sidebar-group-toggle-workshop'));
      expect(screen.queryByTestId('sidebar-area-history')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
      expect(screen.getByTestId('sidebar-area-history')).toHaveClass('active');
    });

    it('is not rendered when none of its areas is available on this host', async () => {
      const bridge = window.__GEZEL__;
      window.__GEZEL__ = {
        token: 'test-token',
        capabilities: { ...OFFLINE_RUNTIME_CAPABILITIES, tasks: false, scripts: false },
      };
      try {
        vi.mocked(api.getConfig).mockResolvedValue({ showAdvancedFeatures: true } as never);
        render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
        await waitFor(() => expect(api.listProjects).toHaveBeenCalled());

        expect(screen.getByTestId('sidebar-group-gezels')).toBeInTheDocument();
        expect(screen.queryByTestId('sidebar-group-workshop')).not.toBeInTheDocument();
        expect(screen.queryByText('More')).not.toBeInTheDocument();
      } finally {
        window.__GEZEL__ = bridge;
      }
    });
  });

  // Install-health notices moved off the Home screen into the rail. They are
  // the quietest thing here: one muted line under Settings that opens the
  // page explaining it.
  describe('install-health notices', () => {
    function setShell(fields: Record<string, unknown>) {
      const g = window as unknown as { __GEZEL__: Record<string, unknown> };
      g.__GEZEL__ = { ...g.__GEZEL__, ...fields };
    }

    function updateBridge(initial: unknown) {
      let listener: ((state: unknown) => void) | null = null;
      return {
        state: vi.fn().mockResolvedValue(initial),
        install: vi.fn().mockResolvedValue({ ok: true }),
        onStateChanged: vi.fn((callback: (state: unknown) => void) => {
          listener = callback;
        }),
        emit(state: unknown) {
          listener?.(state);
        },
      };
    }

    beforeEach(() => {
      setShell({ fallbackReason: null, fallbackCode: null, update: undefined });
      resetUpdateStateForTests();
    });

    it('stays out of the rail on a healthy launch', () => {
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);
      expect(screen.queryByTestId('sidebar-notice-service-unavailable')).not.toBeInTheDocument();
    });

    it('shows one quiet line when the background service did not start', () => {
      setShell({
        fallbackReason: 'System service was unavailable: SCM stopped',
        fallbackCode: 'system-service-unhealthy',
      });
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      const notice = screen.getByTestId('sidebar-notice-service-unavailable');
      expect(notice).toHaveTextContent('Background work is off');
      expect(notice.getAttribute('title')).toMatch(/will not start again by itself/);
    });

    it('shows live download progress and the install-on-quit handoff in the rail', async () => {
      const update = updateBridge({
        kind: 'downloading',
        version: '1.26224.48',
        percent: 37,
      });
      setShell({ platform: 'win32', update });
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      const progress = await screen.findByTestId('sidebar-notice-update-downloading');
      expect(progress).toHaveTextContent('Downloading update · 37%');
      expect(progress).toHaveAttribute('data-tone', 'progress');

      update.emit({ kind: 'ready', version: '1.26224.48' });
      const ready = await screen.findByTestId('sidebar-notice-update-ready');
      expect(ready).toHaveTextContent('Update ready — quit to install');
      expect(ready.getAttribute('title')).toMatch(/system tray/i);
      expect(ready).toHaveAttribute('data-tone', 'success');
    });

    it('labels a Linux release as manual instead of ready to install', async () => {
      const update = updateBridge({ kind: 'available', version: '1.26224.48' });
      setShell({ platform: 'linux', update });
      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={vi.fn()} />);

      const available = await screen.findByTestId('sidebar-notice-update-available');
      expect(available).toHaveTextContent('Update available — install manually');
      expect(available.getAttribute('title')).toMatch(/notification-only/i);
      expect(available).not.toHaveTextContent('quit to install');
    });

    it('opens Settings → About when clicked', () => {
      setShell({ fallbackReason: 'down', fallbackCode: 'system-service-unhealthy' });
      const onOpenArea = vi.fn();
      const navigated: unknown[] = [];
      const onNav = (e: Event) => navigated.push((e as CustomEvent).detail);
      window.addEventListener('gezel:navigate', onNav);

      render(<Sidebar selection={null} onSelect={vi.fn()} onOpenArea={onOpenArea} />);
      fireEvent.click(screen.getByTestId('sidebar-notice-service-unavailable'));
      window.removeEventListener('gezel:navigate', onNav);

      expect(onOpenArea).toHaveBeenCalledWith('settings');
      expect(navigated).toContainEqual({ view: 'settings', section: 'about' });
    });
  });
});

describe('Sidebar on an offline host', () => {
  it('keeps the desktop entity groups and hides unavailable areas even when restored', async () => {
    const bridge = window.__GEZEL__;
    window.__GEZEL__ = { token: 'test-token', capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    try {
      vi.mocked(api.getConfig).mockResolvedValue({ showAdvancedFeatures: true } as never);
      vi.mocked(api.listProjects).mockResolvedValue({ projects: PROJECTS } as never);
      vi.mocked(api.listGezels).mockResolvedValue({ gezels: GEZELS } as never);
      vi.mocked(api.listDocuments).mockResolvedValue({ files: [] } as never);
      const view = render(
        <Sidebar
          selection={{ kind: 'area', area: 'tasks' } as RecentTab}
          onSelect={() => {}}
          onOpenArea={() => {}}
          activeProjectIds={new Set()}
          activeGezelIds={new Set()}
          pendingByProject={new Map()}
          poisonedProjects={new Map()}
        />,
      );
      await waitFor(() => expect(api.listProjects).toHaveBeenCalled());
      expect(screen.getByText('Projects')).toBeInTheDocument();
      expect(screen.getByText('Documents')).toBeInTheDocument();
      expect(screen.getByText('Crew')).toBeInTheDocument();
      expect(screen.getByText('Tasks')).toBeInTheDocument();
      expect(await screen.findByText('Scripts')).toBeInTheDocument();
      expect(screen.queryByText('Plans')).not.toBeInTheDocument();
      expect(screen.queryByText('History')).not.toBeInTheDocument();
      expect(api.listKnowledgeCatalogs).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      window.__GEZEL__ = bridge;
    }
  });
});
