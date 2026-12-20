import type { Project } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutsideInLayout } from '../components/SquisqIntegration/outside-in.js';
import { consumeOpenFile, queueOpenFile } from '../components/pending-open-file.js';
import { flushSerializedAutosave } from '../hooks/useSerializedAutosave.js';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';
import {
  documentContainerMocks,
  editorMocks,
  outsideInMocks,
  resetProjectDocumentMocks,
  squisqEditorMock,
  squisqIntegrationMock,
} from '../test-utils/projectDocumentMocks.js';
import { chooseSection } from '../test-utils/projectSections.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
// The owner's view by default; a test of the builder's readouts turns it on.
const view = vi.hoisted(() => ({ builder: false }));
vi.mock('../components/useBuilderView.js', () => ({ useBuilderView: () => view.builder }));
vi.mock('../primitives/index.js', () => primitivesMock);
vi.mock('../primitives/Tabs.js', () => primitivesMock.Tabs);

const chatComposerMocks = vi.hoisted(() => ({ queueComposerPrefill: vi.fn() }));
vi.mock('../components/composer-prefill.js', () => ({
  queueComposerPrefill: chatComposerMocks.queueComposerPrefill,
}));

const trackedWorkspaceIssue = {
  id: 'issue-1',
  ref: 'BW-1',
  fingerprint: 'review-fingerprint',
  path: 'notes/audit.md',
  severity: 'minor' as const,
  category: 'clarity',
  message: 'The conclusion does not identify an owner.',
  line: 12,
  status: 'open' as const,
  seen: false,
  stale: false,
  createdAt: '2026-08-11T12:00:00.000Z',
  lastSeenAt: '2026-08-11T12:00:00.000Z',
};

vi.mock('@bendyline/squisq-editor-react', () => squisqEditorMock);
vi.mock('@bendyline/squisq-editor-react/styles', () => ({}));

// Same Export-stack stub as in DocumentDetail.test — keeps jsdom from
// loading the real format converters + standalone player bundle.
vi.mock('../components/DocumentExport/index.js', () => ({
  ExportToolbarControls: () => null,
}));
vi.mock('../components/SquisqIntegration/index.js', () => squisqIntegrationMock);

// ProjectsView's many heavy children — mock them out to focused stand-ins.
vi.mock('./DocumentDetail.js', () => ({
  DocumentDetail: ({ path }: { path: string }) => (
    <div data-testid="document-detail" data-path={path} />
  ),
}));
vi.mock('../components/transform/TransformToolbarButton.js', () => ({
  TransformToolbarButton: () => null,
}));
vi.mock('../components/DocumentNarration.js', () => ({
  DocumentNarration: () => null,
}));
vi.mock('../components/CatalogBrowser.js', () => ({
  CatalogBrowser: () => <div data-testid="catalog-browser" />,
}));
vi.mock('../components/ConfirmDialog.js', () => ({ ConfirmDialog: () => null }));
vi.mock('../components/FileTree.js', () => ({
  // FileFlatList (rendered unmocked) pulls its default icon from this
  // module; keep the export present so flat views render in these tests.
  defaultIconFor: () => null,
  FileTree: ({
    entries,
    onSelect,
    onRename,
    onDelete,
    canModify,
    trailingForEntry,
    actionsForEntry,
  }: {
    entries: Array<{ name: string; path: string; isDirectory: boolean }>;
    onSelect: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    onRename?: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    onDelete?: (entry: { name: string; path: string; isDirectory: boolean }) => void;
    canModify?: (entry: { name: string; path: string; isDirectory: boolean }) => boolean;
    actionsForEntry?: (entry: { name: string; path: string; isDirectory: boolean }) => readonly {
      label: string;
      disabled?: boolean;
      onSelect: () => void;
    }[];
    trailingForEntry?: (entry: {
      name: string;
      path: string;
      isDirectory: boolean;
    }) => React.ReactNode;
  }) => (
    <div data-testid="file-tree">
      {entries.map((entry) => (
        <div key={entry.path}>
          <button type="button" onClick={() => onSelect(entry)}>
            {entry.name}
          </button>
          {onRename && (canModify?.(entry) ?? true) && (
            <button type="button" onClick={() => onRename(entry)}>
              rename {entry.name}
            </button>
          )}
          {onDelete && (canModify?.(entry) ?? true) && (
            <button type="button" onClick={() => onDelete(entry)}>
              delete {entry.name}
            </button>
          )}
          {actionsForEntry?.(entry).map((action) => (
            <button
              key={action.label}
              type="button"
              disabled={action.disabled}
              onClick={action.onSelect}
            >
              {action.label}
            </button>
          ))}
          {trailingForEntry?.(entry)}
        </div>
      ))}
    </div>
  ),
}));
vi.mock('../components/HtmlPreviewFrame.js', () => ({
  HtmlPreviewFrame: ({
    path,
    source,
    className,
  }: { path: string; source: string; className: string }) => (
    <div
      data-testid={className === 'html-file-viewer-iframe' ? 'html-preview' : 'output-preview'}
      data-path={path}
      data-source={source}
    />
  ),
}));
vi.mock('../components/ProjectChat.js', () => ({
  ProjectChat: ({ compact }: { compact?: boolean }) => (
    <div data-testid="project-chat" data-compact={compact ? 'true' : 'false'}>
      project-chat
    </div>
  ),
}));
vi.mock('../components/ProjectTimeline.js', () => ({ ProjectTimeline: () => null }));
vi.mock('../components/PromptDialog.js', () => ({ PromptDialog: () => null }));
vi.mock('../components/ToolsetsEditor.js', () => ({
  ToolsetsEditor: () => <div data-testid="toolsets-editor" />,
}));
vi.mock('./HistoryView.js', () => ({ HistoryView: () => null }));
vi.mock('./ProjectGithubView.js', () => ({ ProjectGitHubView: () => null }));
vi.mock('./ScriptsView.js', () => ({ ScriptsView: () => null }));
vi.mock('./TasksView.js', () => ({ TasksView: () => null }));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const { ProjectsView } = await import('./ProjectsView.js');
const { api } = await import('../api.js');
// The Tools tab's sections load lazily. Loaded cold inside a test, their graph
// is transformed while findBy's one second runs, which a loaded machine did not
// always have. Collection has no clock; the tab then loads from the cache.
await import('../components/ProjectConnectionsTab.js');
await import('./ProjectToolsTab.js');

// Workspace, Artifacts and Tools belong to code projects outside debug mode,
// so the fixture these file-tab tests open is a codebase.
const CODE_TYPE = {
  detectedProjectType: { id: 'web-app', score: 0.9, scannedAt: '2026-10-01T00:00:00.000Z' },
};

const PROJECTS: Project[] = [
  { id: 'pj-alpha', name: 'Alpha', ...CODE_TYPE } as Project,
  { id: 'default', name: 'default' } as Project,
];

describe('ProjectsView', () => {
  beforeEach(() => {
    view.builder = false;
    consumeOpenFile('pj-alpha');
    consumeOpenFile('pj-beta');
    resetProjectDocumentMocks();
    chatComposerMocks.queueComposerPrefill.mockClear();
    window.localStorage.removeItem('gezel:project-output-fraction');
    window.localStorage.removeItem('gezel:project-output-fraction:v2');
    window.localStorage.removeItem('gezel.projectOutputVisible:pj-alpha');
    window.localStorage.removeItem('gezel.projectFilesView:pj-alpha:workspace');
    window.localStorage.removeItem('gezel.projectFilesView:pj-alpha:artifacts');
    window.localStorage.removeItem('gezel.projectFilesView:pj-alpha:files');
    window.localStorage.removeItem('gezel.projectFilesHidden:pj-alpha:files');
    window.localStorage.removeItem('gezel:project-file-tree-width:v1');
    window.localStorage.removeItem('gezel:project-file-tree-collapsed:v1');
    vi.mocked(api.listProjects).mockResolvedValue({ projects: PROJECTS } as never);
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      showWorkInProgressFeatures: false,
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({ gezels: [] } as never);
    vi.mocked(api.listCatalogItems).mockResolvedValue({ items: [] } as never);
    vi.mocked(api.getProject).mockImplementation(
      async (id) =>
        ({
          id,
          name: id === 'pj-alpha' ? 'Alpha' : 'default',
          ...(id === 'pj-alpha' ? CODE_TYPE : {}),
          packages: [],
          managedWorkspaceWritePolicy: 'deny',
        }) as never,
    );
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({ files: [] } as never);
    vi.mocked(api.listProjectArtifacts).mockResolvedValue({ files: [] } as never);
  });

  it('lists projects on mount', async () => {
    render(<ProjectsView />);
    await waitFor(() => {
      expect(api.listProjects).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText('Alpha')).toBeInTheDocument();
    });
    expect(screen.getByText('default')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alpha' })).toHaveClass('project-rail-name');
    expect(screen.getByRole('button', { name: 'Alpha' })).toHaveAttribute('title', 'Alpha');
  });

  it('does not show an open-in-own-tab button in project details', async () => {
    render(<ProjectsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Alpha' }));

    await screen.findByTestId('project-chat');
    expect(screen.queryByRole('button', { name: 'Open in own tab' })).not.toBeInTheDocument();
  });

  it('groups archived projects at the bottom of the full project list', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        { id: 'pj-alpha', name: 'Alpha', ...CODE_TYPE } as Project,
        { id: 'pj-buried', name: 'Buried', archived: true, status: 'inactive' } as Project,
      ],
    } as never);

    render(<ProjectsView />);

    const heading = await screen.findByRole('heading', { name: 'Archived projects' });
    const archivedSection = heading.closest('section');
    expect(archivedSection).not.toBeNull();
    expect(within(archivedSection!).getByRole('button', { name: 'Buried' })).toBeInTheDocument();
    expect(within(archivedSection!).queryByRole('button', { name: 'Alpha' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Alpha' }).compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('archives the open project from Project Settings and exposes Restore', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      status: 'active',
    } as never);
    vi.mocked(api.updateProject)
      .mockResolvedValueOnce({
        id: 'pj-alpha',
        ...CODE_TYPE,
        name: 'Alpha',
        packages: [],
        archived: true,
        status: 'inactive',
      } as never)
      .mockResolvedValueOnce({
        id: 'pj-alpha',
        ...CODE_TYPE,
        name: 'Alpha',
        packages: [],
        status: 'inactive',
      } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    expect(screen.queryByRole('button', { name: 'Archive project' })).not.toBeInTheDocument();

    await chooseSection('Settings');
    fireEvent.click(screen.getByRole('button', { name: 'Archive project' }));

    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { archived: true }),
    );
    expect(await screen.findByText('Archived')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore project' })).toBeInTheDocument();
    const controls = screen.getByRole('group', { name: 'Project controls overflow' });
    expect(within(controls).getByRole('button', { name: 'Active' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Restore project' }));
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith('pj-alpha', { archived: false }),
    );
    await waitFor(() => expect(screen.queryByText('Archived')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Archive project' })).toBeInTheDocument();
  });

  // "Turn it on in Project Settings" set a tab no pane renders, leaving the
  // project blank (1.26313.105 audit).
  it('opens Project Settings from a "Turn it on in Project Settings" link', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      status: 'active',
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-project-settings', { detail: { projectId: 'pj-alpha' } }),
      );
    });

    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('button', { name: 'Archive project' })).toBeInTheDocument();
  });

  it('heads the project list with a key strip holding New project and no fold control', async () => {
    render(<ProjectsView />);
    await screen.findByText('Alpha');

    const strip = screen.getByRole('group', { name: 'Projects' });
    expect(strip).toHaveClass('gz-key-strip');
    const create = within(strip).getByRole('button', { name: 'New project' });
    expect(create).toHaveClass('gz-key');
    expect(create).toHaveTextContent(/^New project$/);
    expect(screen.queryByRole('button', { name: /project list/ })).not.toBeInTheDocument();
  });

  it('also loads the gezellen list (used for assignee pickers)', async () => {
    render(<ProjectsView />);
    await waitFor(() => {
      expect(api.listGezels).toHaveBeenCalled();
    });
  });

  it('shows the assigned project crew at the top of Settings', async () => {
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        {
          id: 'tomas',
          name: 'Tomas',
          role: 'Meester',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
        {
          id: 'yusuf',
          name: 'Yusuf',
          role: 'Developer',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
      ],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      voormanGezelId: 'tomas',
      gezelIds: ['tomas', 'yusuf'],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    expect(screen.queryByText('More gezels…')).not.toBeInTheDocument();

    await chooseSection('Settings');

    const roster = await screen.findByRole('region', { name: 'Crew' });
    expect(within(roster).getAllByRole('listitem')).toHaveLength(2);
    expect(within(roster).getByText('Tomas')).toBeInTheDocument();
    expect(within(roster).getByText('⭐ crew lead')).toBeInTheDocument();
    expect(within(roster).getByText('Yusuf')).toBeInTheDocument();
    expect(within(roster).getByText('Developer')).toBeInTheDocument();
  });

  // An owner's status bar shows a project's status only once it is paused,
  // so the control has to be reachable from Settings.
  it('changes the project status from Project Settings', async () => {
    const project = { id: 'pj-alpha', ...CODE_TYPE, name: 'Alpha', packages: [], status: 'active' };
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (_id, patch) => ({ ...project, ...patch }) as never,
    );

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    const status = (await screen.findAllByTestId('mock-select')).find((select) =>
      within(select).queryByRole('option', { name: 'Inactive' }),
    );
    expect(status).toHaveValue('active');
    fireEvent.change(status as HTMLElement, { target: { value: 'inactive' } });
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { status: 'inactive' }),
    );
  });

  it('adds an existing crew member from Project Settings', async () => {
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        {
          id: 'tomas',
          name: 'Tomas',
          role: 'Meester',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
        {
          id: 'amira',
          name: 'Amira',
          role: 'Researcher',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
      ],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      gezelIds: ['tomas'],
    } as never);
    vi.mocked(api.addGezelToProject).mockResolvedValue({
      gezelIds: ['tomas', 'amira'],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    fireEvent.click(await screen.findByRole('button', { name: 'Add crew member' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText('Tomas')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /Amira/ }));

    await waitFor(() => {
      expect(api.addGezelToProject).toHaveBeenCalledWith('pj-alpha', 'amira');
    });
    const roster = screen.getByRole('region', { name: 'Crew' });
    expect(await within(roster).findByText('Amira')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers name and appearance customization for a new role', async () => {
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        {
          id: 'tomas',
          name: 'Tomas',
          role: 'Meester',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
      ],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      gezelIds: ['tomas'],
    } as never);
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'gilde',
          manifest: {
            schemaVersion: 1,
            kind: 'gezel-template',
            id: 'meester',
            name: 'Meester',
            description: 'Guides the workshop.',
            tags: [],
            maintainer: { name: 'Gezel' },
            version: '1.0.0',
            releasedAt: '2026-07-30',
            role: 'Meester',
            about: 'about.md',
            suggestedTools: [],
            meesterCandidate: true,
            availableVersions: [],
          },
        },
        {
          sourceId: 'gilde',
          manifest: {
            schemaVersion: 1,
            kind: 'gezel-template',
            id: 'visual-designer',
            name: 'Visual Designer',
            description: 'Shapes clear and welcoming interfaces.',
            tags: ['design'],
            maintainer: { name: 'Gezel' },
            version: '1.0.0',
            releasedAt: '2026-07-30',
            role: 'Visual Designer',
            about: 'about.md',
            suggestedTools: [],
            meesterCandidate: false,
            availableVersions: [],
            nameSuggestions: ['Nia'],
          },
        },
      ],
    } as never);
    vi.mocked(api.createGezelFromTemplate).mockResolvedValue({
      id: 'nia',
      name: 'Nia',
      role: 'Visual Designer',
      templateId: 'visual-designer',
      updatedAt: '2026-07-30T00:00:00.000Z',
    } as never);
    vi.mocked(api.rerollGezelPoppetje).mockResolvedValue({ poppetje: undefined } as never);
    vi.mocked(api.addGezelToProject).mockResolvedValue({
      gezelIds: ['tomas', 'nia'],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Add crew member' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: /Meester/ })).not.toBeInTheDocument();
    fireEvent.click(
      await within(dialog).findByRole('button', {
        name: /Visual Designer.*Shapes clear and welcoming interfaces/,
      }),
    );

    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveValue('Nia');
    fireEvent.change(name, { target: { value: 'Anika' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reroll appearance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to project' }));

    await waitFor(() => {
      expect(api.createGezelFromTemplate).toHaveBeenCalledWith(
        'visual-designer',
        expect.objectContaining({ name: 'Anika' }),
      );
      expect(api.rerollGezelPoppetje).toHaveBeenCalledWith('nia', {
        seed: expect.any(Number),
      });
      expect(api.addGezelToProject).toHaveBeenCalledWith('pj-alpha', 'nia');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('creates a selected role immediately without customization in boring mode', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      roleBasedNameOnlyMode: true,
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        {
          id: 'tomas',
          name: 'Tomas',
          role: 'Developer',
          roleBasedName: 'developer',
          updatedAt: '2026-07-30T00:00:00.000Z',
        },
      ],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      gezelIds: ['tomas'],
    } as never);
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'gilde',
          manifest: {
            schemaVersion: 1,
            kind: 'gezel-template',
            id: 'researcher',
            name: 'Researcher',
            description: 'Finds and checks evidence.',
            tags: [],
            maintainer: { name: 'Gezel' },
            version: '1.0.0',
            releasedAt: '2026-07-30',
            role: 'Researcher',
            about: 'about.md',
            suggestedTools: [],
            meesterCandidate: false,
            availableVersions: [],
          },
        },
      ],
    } as never);
    vi.mocked(api.createGezelFromTemplate).mockResolvedValue({
      id: 'researcher',
      name: 'Researcher',
      role: 'Researcher',
      roleBasedName: 'researcher',
      templateId: 'researcher',
      updatedAt: '2026-07-30T00:00:00.000Z',
    } as never);
    vi.mocked(api.addGezelToProject).mockResolvedValue({
      gezelIds: ['tomas', 'researcher'],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');
    // The crew roster and the voorman picker both render the role-based name
    // here, so there is deliberately more than one match.
    await screen.findAllByText('developer');
    fireEvent.click(screen.getByRole('button', { name: 'Add crew member' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Researcher.*Finds and checks evidence/ }),
    );

    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(api.createGezelFromTemplate).toHaveBeenCalledWith('researcher', {
        name: 'Researcher',
      });
      expect(api.addGezelToProject).toHaveBeenCalledWith('pj-alpha', 'researcher');
    });
    expect(api.rerollGezelPoppetje).not.toHaveBeenCalled();
  });

  it('shows credential destinations without editable origin fields', async () => {
    vi.mocked(api.listAvailableCredentials).mockResolvedValue({
      credentials: [
        {
          name: 'github.token',
          label: 'GitHub personal access token',
          stored: true,
          allowedOrigins: ['https://api.github.com'],
          originSource: 'provider',
          defaultOrigins: ['https://api.github.com'],
        },
        {
          name: 'webhook.bearer',
          label: 'Webhook bearer token',
          stored: true,
          allowedOrigins: [],
          originSource: 'webhook',
          defaultOrigins: [],
        },
        {
          name: 'openai.key',
          label: 'OpenAI API key',
          stored: false,
          allowedOrigins: ['https://api.openai.com'],
          originSource: 'provider',
          defaultOrigins: ['https://api.openai.com'],
        },
      ],
    } as never);
    vi.mocked(api.updateProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      grantedCredentials: ['github.token'],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    expect(await screen.findByText(/Restricted to api\.github\.com/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Granted credentials' })).toBeInTheDocument();
    expect(screen.queryByText('Allowed HTTPS origins')).not.toBeInTheDocument();
    expect(screen.queryByText('openai.key')).not.toBeInTheDocument();
    const webhookGrant = screen.getByRole('checkbox', { name: /webhook\.bearer/ });
    expect(webhookGrant).toBeDisabled();
    expect(
      screen.getByText(/Configure an HTTPS webhook URL in Settings → Channels first/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /github\.token/ }));
    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        grantedCredentials: ['github.token'],
      });
    });
  });

  it('hides credential grants when no credentials are configured', async () => {
    vi.mocked(api.listAvailableCredentials).mockResolvedValue({
      credentials: [
        {
          name: 'github.token',
          label: 'GitHub personal access token',
          stored: false,
          allowedOrigins: ['https://api.github.com'],
          originSource: 'provider',
          defaultOrigins: ['https://api.github.com'],
        },
      ],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');
    await waitFor(() => expect(api.listAvailableCredentials).toHaveBeenCalled());

    expect(screen.queryByRole('group', { name: 'Granted credentials' })).not.toBeInTheDocument();
    expect(screen.queryByText('github.token')).not.toBeInTheDocument();
  });

  it('with forceProjectId, loads that project directly via getProject', async () => {
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await waitFor(() => {
      expect(api.getProject).toHaveBeenCalledWith('pj-alpha');
    });
    // Project chat surface (mocked) should appear once the detail loads.
    await waitFor(() => {
      expect(screen.getByTestId('project-chat')).toBeInTheDocument();
    });
  });

  // Switching projects re-resolves `forceProjectId`, and the pane has no
  // project for that round-trip. It must hold the hydrated shape rather than
  // spend the window on a sentence that appears and leaves.
  it('keeps the pane shape while a detail-only project loads, with no loading copy', () => {
    vi.mocked(api.getProject).mockReturnValue(new Promise(() => {}) as never);

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);

    expect(screen.queryByText('Loading project…')).not.toBeInTheDocument();
    // The tab strip holds its place with a real (hidden) trigger, so the
    // row's height comes from the same rule the labelled row uses.
    const strip = container.querySelector('.project-pane-placeholder-tabs');
    expect(strip).toBeTruthy();
    expect(strip?.querySelector('.gz-tabs-trigger')).toBeTruthy();
    expect(container.querySelector('.project-pane-placeholder-body')).toBeTruthy();
    // The wait is still announced, just not drawn.
    expect(screen.getByText(/Loading this project/)).toHaveClass('sr-only');
  });

  it('uses the bounded HTML-page search when opening a project', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'site/index.html', isDirectory: false }],
    });

    render(<ProjectsView forceProjectId="pj-alpha" />);

    await waitFor(() => {
      expect(api.listProjectWorkspaceHtmlPages).toHaveBeenCalledWith('pj-alpha');
    });
    expect(api.listProjectWorkspace).not.toHaveBeenCalled();
  });

  it('resizes the output pane with a valid percentage grid track', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });

    render(<ProjectsView forceProjectId="pj-alpha" />);

    const separator = await screen.findByRole('separator', { name: 'Resize output pane' });
    const projectBody = separator.closest('.project-body') as HTMLDivElement;
    Object.defineProperty(projectBody, 'clientWidth', { configurable: true, value: 1_000 });

    expect(projectBody.style.getPropertyValue('--project-output-width')).toBe('62.00%');

    fireEvent.mouseDown(separator, { clientX: 420 });
    fireEvent.mouseMove(window, { clientX: 520 });

    expect(projectBody.style.getPropertyValue('--project-output-width')).toBe('70.00%');
    expect(window.localStorage.getItem('gezel:project-output-fraction:v2')).toBe('0.7000');

    fireEvent.mouseUp(window);
  });

  // The pane's own close button, not the identically-labelled toggle in the
  // tab row — both fire the same handler, but the X is the one the user
  // reaches for. Its toolbar collapses to an overflow menu when it can't
  // measure a width, which can happen in jsdom.
  async function clickHideOutput(container: HTMLElement): Promise<void> {
    const pane = container.querySelector('.project-output-pane');
    if (!pane) throw new Error('output pane is not rendered');
    const scope = within(pane as HTMLElement);
    const inline = scope.queryByRole('button', { name: 'Hide output pane' });
    if (inline) {
      fireEvent.click(inline);
      return;
    }
    fireEvent.click(await scope.findByRole('button', { name: 'More output actions' }));
    fireEvent.click(await scope.findByRole('menuitem', { name: 'Hide output' }));
  }

  it('persists hiding the output pane onto the project, not just localStorage', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.updateProject).mockImplementation(
      async (id, patch) => ({ id, name: 'Alpha', packages: [], ...patch }) as never,
    );

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);

    await within(container).findByRole('separator', { name: 'Resize output pane' });
    await clickHideOutput(container);

    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { outputPaneVisible: false }),
    );
    expect(container.querySelector('.project-output-pane')).toBeNull();
  });

  it('keeps the output pane hidden when the project says so, index.html or not', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      outputPaneVisible: false,
    } as never);

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);

    await within(container).findByTestId('project-chat');
    expect(container.querySelector('.project-output-pane')).toBeNull();
    expect(api.updateProject).not.toHaveBeenCalled();
  });

  it('hides the output pane for a file opened from Recent work, for that visit only', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.readProjectArtifact).mockResolvedValue({
      path: 'reports/plan.md',
      content: '# Plan',
    } as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (id, patch) => ({ id, name: 'Alpha', packages: [], ...patch }) as never,
    );

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);
    await within(container).findByRole('separator', { name: 'Resize output pane' });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-file', {
          detail: {
            projectId: 'pj-alpha',
            path: 'reports/plan.md',
            source: 'artifacts',
            hideOutput: true,
          },
        }),
      );
    });
    await screen.findByTestId('editor');
    expect(container.querySelector('.project-output-pane')).toBeNull();
    // The project's saved choice is untouched.
    expect(api.updateProject).not.toHaveBeenCalled();

    // The tab row's toggle brings it back, and only undoes the visit's hide:
    // the project never chose to show its pane, so nothing is saved.
    fireEvent.click(screen.getByRole('button', { name: 'Show output pane' }));
    await waitFor(() => expect(container.querySelector('.project-output-pane')).not.toBeNull());
    expect(api.updateProject).not.toHaveBeenCalled();
  });

  it('ends the Recent work hide when another project opens', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.readProjectArtifact).mockResolvedValue({
      path: 'reports/plan.md',
      content: '# Plan',
    } as never);

    const { container, rerender } = render(<ProjectsView forceProjectId="pj-alpha" />);
    await within(container).findByRole('separator', { name: 'Resize output pane' });
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-file', {
          detail: {
            projectId: 'pj-alpha',
            path: 'reports/plan.md',
            source: 'artifacts',
            hideOutput: true,
          },
        }),
      );
    });
    await screen.findByTestId('editor');
    expect(container.querySelector('.project-output-pane')).toBeNull();

    // Away and back, as the keep-alive host does with this view mounted.
    rerender(<ProjectsView forceProjectId="default" />);
    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith('default'));
    rerender(<ProjectsView forceProjectId="pj-alpha" />);
    await within(container).findByRole('separator', { name: 'Resize output pane' });
    expect(container.querySelector('.project-output-pane')).not.toBeNull();
    expect(api.updateProject).not.toHaveBeenCalled();
  });

  it('keeps the output pane for a file opened from anywhere else', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.readProjectArtifact).mockResolvedValue({
      path: 'reports/plan.md',
      content: '# Plan',
    } as never);

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);
    await within(container).findByRole('separator', { name: 'Resize output pane' });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-file', {
          detail: { projectId: 'pj-alpha', path: 'reports/plan.md', source: 'artifacts' },
        }),
      );
    });
    await screen.findByTestId('editor');
    expect(container.querySelector('.project-output-pane')).not.toBeNull();
  });

  it('adopts a pre-existing localStorage output choice onto the project once', async () => {
    window.localStorage.setItem('gezel.projectOutputVisible:pj-alpha', '0');
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({
      files: [{ name: 'index.html', path: 'index.html', isDirectory: false }],
    });
    vi.mocked(api.updateProject).mockImplementation(
      async (id, patch) => ({ id, name: 'Alpha', packages: [], ...patch }) as never,
    );

    const { container } = render(<ProjectsView forceProjectId="pj-alpha" />);

    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { outputPaneVisible: false }),
    );
    expect(container.querySelector('.project-output-pane')).toBeNull();
    await waitFor(() =>
      expect(window.localStorage.getItem('gezel.projectOutputVisible:pj-alpha')).toBeNull(),
    );
  });

  it('restores fullscreen and saves only user changes, not leaving the project', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      outputPaneVisible: true,
      outputPaneMaximized: true,
    } as never);
    const { container, unmount } = render(<ProjectsView forceProjectId="pj-alpha" />);
    await waitFor(() =>
      expect(container.querySelector('.project-output-pane')).toHaveClass(
        'project-output-pane-maximized',
      ),
    );
    expect(api.updateProject).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { outputPaneMaximized: false }),
    );
    fireEvent.keyDown(window, { key: 'F5' });
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith('pj-alpha', { outputPaneMaximized: true }),
    );
    unmount();
    expect(api.updateProject).toHaveBeenCalledTimes(2);
  });

  it('orders and indexes every section of the project Settings page', async () => {
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    await chooseSection('Settings');

    const toc = await screen.findByRole('navigation', { name: 'About sections' });
    const links = within(toc).getAllByRole('link');
    const hrefs = links.map((link) => link.getAttribute('href'));
    expect(links.map((link) => link.textContent)).toEqual([
      'Crew',
      'About this project',
      'Mission objectives',
      'Memories',
      'Workspace',
      'Access',
      'Preferences',
      'History',
      'Archive',
    ]);
    expect(hrefs).toEqual([
      '#project-about-crew',
      '#project-about-overview',
      '#project-about-mission',
      '#project-about-memories',
      '#project-about-workspace',
      '#project-about-access',
      '#project-about-preferences',
      '#project-about-history',
      '#project-about-archive',
    ]);
    // The page renders its sections in the order the index lists them.
    const sections = Array.from(document.querySelectorAll('.project-about-main > section'));
    expect(sections.map((section) => `#${section.id}`)).toEqual(hrefs);
    // Connections and Toolsets live on the Tools tab.
    expect(document.querySelector('#project-connections')).toBeNull();
    expect(screen.queryByTestId('toolsets-editor')).not.toBeInTheDocument();
  });

  it('puts Connections, Toolsets and Lookouts on the Tools tab, ahead of the packages of a code project', async () => {
    vi.mocked(api.listPackageScripts).mockResolvedValue({ scripts: {} } as never);
    vi.mocked(api.getProjectApprovals).mockResolvedValue({} as never);
    // A pull-request connection gives Lookouts something to follow.
    vi.mocked(api.listConnectors).mockResolvedValue({
      bindings: [{ id: 'pulls', type: 'github-pulls', displayName: 'GitHub Pull Requests' }],
    } as never);
    vi.mocked(api.listConnectorActions).mockResolvedValue({ pending: [] } as never);
    vi.mocked(api.listLookouts).mockResolvedValue({
      lookouts: [],
      firings: [],
      paused: false,
    } as never);
    vi.mocked(api.listProjectCraftbooks).mockResolvedValue({ items: [] } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    expect(screen.queryByRole('tab', { name: 'Connections' })).not.toBeInTheDocument();
    await chooseSection('Tools');

    expect(await screen.findByRole('button', { name: 'Add connection' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Toolsets' })).toBeInTheDocument();
    expect(screen.getByTestId('toolsets-editor')).toBeInTheDocument();
    await screen.findByRole('button', { name: 'Add a lookout' });
    await screen.findByRole('region', { name: 'Packages' });
    const sections = Array.from(document.querySelectorAll('.project-tools-page > section'));
    expect(sections.map((section) => section.id)).toEqual([
      'project-connections',
      'project-toolsets',
      'project-lookouts',
      'project-tools-packages',
      'project-tools-scripts',
      'project-tools-approvals',
    ]);
  });

  it('gives a project without code a Tools tab of Connections and Toolsets alone', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      name: 'Invoices',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Tools');

    expect(await screen.findByRole('button', { name: 'Add connection' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Toolsets' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Packages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Approvals' })).not.toBeInTheDocument();
  });

  it('keeps a failed project-document edit dirty and retries it', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      about: 'Original about',
      missionObjectives: 'Original mission',
    };
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject)
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValue({ ...project, about: 'edited content' } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    const editors = await screen.findAllByTestId('editor-emit');
    fireEvent.click(editors[0]!);
    await act(async () => {
      await flushSerializedAutosave('project:pj-alpha:about').catch(() => {});
    });
    const failedChip = screen.getByText('Save failed');
    expect(failedChip).toHaveAttribute('title', 'write failed');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalledTimes(2));
    expect(api.updateProject).toHaveBeenLastCalledWith('pj-alpha', { about: 'edited content' });
  });

  it('restores a failed project-document draft when the project view is reopened', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      about: 'Original about',
      missionObjectives: 'Original mission',
    };
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject).mockRejectedValue(new Error('still offline'));

    const firstView = render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');
    const firstEditors = await screen.findAllByTestId('editor-emit');
    fireEvent.click(firstEditors[0]!);
    await act(async () => {
      await flushSerializedAutosave('project:pj-alpha:about').catch(() => {});
    });
    const offlineChip = screen.getByText('Save failed');
    expect(offlineChip).toHaveAttribute('title', 'still offline');
    firstView.unmount();
    expect(api.updateProject).toHaveBeenCalledTimes(1);

    vi.mocked(api.updateProject).mockResolvedValue({
      ...project,
      about: 'edited content',
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');
    const restoredEditors = await screen.findAllByTestId('editor');
    expect(restoredEditors[0]).toHaveAttribute('data-initial', 'edited content');
    expect(screen.getByText('Save failed')).toHaveAttribute('title', 'still offline');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalledTimes(2));
    expect(api.updateProject).toHaveBeenLastCalledWith('pj-alpha', { about: 'edited content' });
  });

  it('exempts a project from Meester check-ins without discarding cadence overrides', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      nudgeConfig: {
        enabled: false,
        slowIntervalMs: 21_600_000,
      },
    };
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject).mockResolvedValue({
      ...project,
      nudgeConfig: {
        ...project.nudgeConfig,
        enabled: true,
      },
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    const checkbox = await screen.findByRole('checkbox', {
      name: 'Exclude from Meester progress check-ins',
    });
    expect(checkbox).toBeChecked();
    expect(
      screen.getByText(/direct chats and the project’s own work continue/i),
    ).toBeInTheDocument();

    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        nudgeConfig: {
          enabled: true,
          slowIntervalMs: 21_600_000,
        },
      });
    });
    await waitFor(() => {
      expect(
        screen.getByRole('checkbox', { name: 'Exclude from Meester progress check-ins' }),
      ).not.toBeChecked();
    });
  });

  it('lets Project Settings override workspace indexing', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Checkers',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      indexingEnabled: false,
    };
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject).mockResolvedValue({
      ...project,
      indexingEnabled: true,
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    const checkbox = await screen.findByRole('checkbox', {
      name: /Index this project's workspace/,
    });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { indexingEnabled: true });
      expect(api.refreshProjectIndex).toHaveBeenCalledWith('pj-alpha');
    });
  });

  it('adds and removes one-way project links from Settings', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Racing game',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      packages: [],
      managedWorkspaceWritePolicy: 'allow' as const,
      linkedProjectIds: [],
    };
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [
        project as Project,
        {
          id: 'vehicle-physics',
          name: 'Vehicle physics',
          workingDir: 'D:\\projects\\vehicle-physics',
          managedWorkspaceWritePolicy: 'deny',
        } as Project,
        { id: 'archived-not-linked', name: 'Old prototype', archived: true } as Project,
      ],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (_id, patch) => ({ ...project, ...patch }) as never,
    );

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    expect(await screen.findByText('Linked projects')).toBeInTheDocument();
    expect(screen.getByText(/0 of 32 linked/)).toBeInTheDocument();
    expect(
      screen.getByText(/Shared documents are always included automatically/),
    ).toBeInTheDocument();
    expect(screen.getByText(/workspace read-only/)).toBeInTheDocument();
    expect(screen.queryByText('Old prototype')).not.toBeInTheDocument();

    const checkbox = screen.getByRole('checkbox', { name: /Vehicle physics/ });
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        linkedProjectIds: ['vehicle-physics'],
      }),
    );
    await waitFor(() => expect(checkbox).toBeChecked());

    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith('pj-alpha', {
        linkedProjectIds: [],
      }),
    );
  });

  it('shows workspace indexing issues and toggles the index results pane', async () => {
    // The index chip is a builder's readout.
    view.builder = true;
    const editableProject = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'allow',
      gezelIds: ['willa'],
    };
    vi.mocked(api.getProject).mockResolvedValue(editableProject as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (_id, patch) => ({ ...editableProject, ...patch }) as never,
    );
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'willa', name: 'Willa', role: 'Writer' }],
    } as never);
    vi.mocked(api.fixBoekwachterIssue).mockResolvedValue({
      issue: { ...trackedWorkspaceIssue, status: 'in_progress', seen: true, taskRef: 'pj-alpha/3' },
      taskRef: 'pj-alpha/3',
      gezelId: 'willa',
      gezelName: 'Willa',
      enqueued: true,
    });
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({
      files: [{ name: 'audit.md', path: 'notes/audit.md', isDirectory: false }],
      truncated: false,
    } as never);
    vi.mocked(api.readProjectWorkspaceFile).mockResolvedValue({
      path: 'notes/audit.md',
      content: '# Audit',
    } as never);
    vi.mocked(api.getProjectIndexStatus).mockResolvedValue({
      state: 'fresh',
      enrichment: {
        eligible: 1,
        summarized: 1,
        embedded: 1,
        pending: 0,
        reviews: { eligible: 1, reviewed: 1, stale: 0, pending: 0 },
      },
    } as never);
    vi.mocked(api.toolListFileIssues).mockResolvedValue({
      issues: [trackedWorkspaceIssue],
      counts: { total: 1, bySeverity: { minor: 1 }, byCategory: { clarity: 1 } },
      truncated: false,
      indexed: true,
      reviewedFiles: 1,
      eligibleFiles: 1,
    } as never);
    vi.mocked(api.toolFileReview).mockResolvedValue({
      path: 'notes/audit.md',
      found: true,
      review: {
        notesMd: 'A concise audit with one unresolved ownership question.',
        issues: [
          {
            severity: 'minor',
            category: 'clarity',
            message: 'The conclusion does not identify an owner.',
            line: 12,
          },
        ],
        health: 8,
        healthReason: 'Clear and useful, with one actionable omission.',
        model: 'qwen-test',
        provider: 'mock',
        gezelName: 'Boekwachter',
        reviewedAt: '2026-08-11T12:00:00.000Z',
      },
      trackedIssues: [trackedWorkspaceIssue],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');

    expect(await screen.findByText('Index ready')).toBeInTheDocument();
    expect(screen.getByText('1 issue')).toBeInTheDocument();
    // The Workspace folder carries the project's total; the file, its own.
    const badges = screen.getAllByLabelText('1 indexing issue');
    expect(badges).toHaveLength(2);
    for (const badge of badges) expect(badge).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'audit.md' }));
    const toggle = await screen.findByRole('button', {
      name: 'Show index pane, 1 issue in this file',
    });
    expect(toggle.closest('[data-testid="editor-toolbar-right"]')).not.toBeNull();
    fireEvent.click(toggle);

    const pane = await screen.findByRole('complementary', { name: 'Index results' });
    expect(within(pane).getByText('8')).toBeInTheDocument();
    expect(
      within(pane).getByText('Clear and useful, with one actionable omission.'),
    ).toBeInTheDocument();
    expect(
      within(pane).getByText('The conclusion does not identify an owner.'),
    ).toBeInTheDocument();
    expect(api.toolFileReview).toHaveBeenCalledWith('pj-alpha', { path: 'notes/audit.md' });
    expect(within(pane).getByRole('button', { name: 'Fix' })).toBeInTheDocument();

    // Turning managed edits off does NOT take Fix away: a fix is drafted as a
    // change proposal the user applies, so it works on a workspace gezels may
    // not write — the case that needs it most.
    fireEvent.click(screen.getByRole('button', { name: 'Stop workspace edits' }));
    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        managedWorkspaceWritePolicy: 'deny',
      });
    });
    expect(within(pane).getByRole('button', { name: 'Fix' })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Allow workspace edits' }));
    await waitFor(() => {
      expect(within(pane).getByRole('button', { name: 'Fix' })).toBeInTheDocument();
    });

    fireEvent.click(within(pane).getByRole('button', { name: /Line 12/ }));
    await waitFor(() => {
      expect(editorMocks.setSelection).toHaveBeenCalledWith({
        startLineNumber: 12,
        startColumn: 1,
        endLineNumber: 12,
        endColumn: 24,
      });
      expect(editorMocks.revealLineInCenter).toHaveBeenCalledWith(12);
      expect(editorMocks.focus).toHaveBeenCalled();
    });

    fireEvent.click(within(pane).getByRole('button', { name: 'Close index pane' }));
    expect(screen.queryByRole('complementary', { name: 'Index results' })).toBeNull();

    fireEvent.click(toggle);
    const reopenedPane = await screen.findByRole('complementary', {
      name: 'Index results',
    });
    fireEvent.click(within(reopenedPane).getByRole('button', { name: 'Fix' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: 'Assigned role' })).toHaveValue('writer');
    expect(within(dialog).getByRole('option', { name: 'Willa — Writer' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Message' })).toHaveValue(
      '@writer, can you address BW-1 in notes/audit.md at line 12: The conclusion does not identify an owner.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    await waitFor(() => {
      expect(api.fixBoekwachterIssue).toHaveBeenCalledWith('pj-alpha', {
        ref: 'BW-1',
        gezelId: 'willa',
        message:
          '@writer, can you address BW-1 in notes/audit.md at line 12: The conclusion does not identify an owner.',
      });
    });
    expect(await screen.findByTestId('project-chat')).toBeInTheDocument();
  });

  it('offers five workspace view modes, persists the choice, and loads the flat index list', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({
      files: [
        { name: 'old.md', path: 'docs/old.md', isDirectory: false, mtimeMs: 100 },
        { name: 'docs', path: 'docs', isDirectory: true },
      ],
      truncated: false,
    } as never);
    vi.mocked(api.getProjectIndexStatus).mockResolvedValue({ state: 'stale' } as never);
    vi.mocked(api.listProjectIndexFilesDetail).mockResolvedValue({
      files: [
        { path: 'docs/old.md', size: 10, mtimeMs: 100 },
        { path: 'fresh.md', size: 10, mtimeMs: 900 },
      ],
      total: 2,
    } as never);
    vi.mocked(api.refreshProjectIndex).mockResolvedValue({
      ok: true,
      status: { state: 'indexing' },
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');

    await waitFor(() => {
      expect(api.listProjectWorkspace).toHaveBeenCalledWith('pj-alpha', '', true, {
        stats: true,
        hidden: false,
      });
    });

    const tray = await screen.findByRole('radiogroup', { name: 'File list view' });
    expect(within(tray).getAllByRole('radio')).toHaveLength(5);
    expect(within(tray).getByRole('radio', { name: 'Folders, A to Z' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    fireEvent.click(within(tray).getByRole('radio', { name: 'All files by last modified' }));
    expect(window.localStorage.getItem('gezel.projectFilesView:pj-alpha:files')).toBe(
      'flat-modified',
    );
    await waitFor(() => {
      expect(api.listProjectIndexFilesDetail).toHaveBeenCalledWith('pj-alpha', { hidden: false });
    });
    // Newest first, from the index-backed list (fresh.md is not in the walk).
    const flatButtons = await screen.findByRole('button', { name: /^fresh\.md/ });
    expect(flatButtons).toBeInTheDocument();

    // Stale index surfaces the notice with an Index now action.
    expect(screen.getByText('Index is out of date.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Index now' }));
    await waitFor(() => {
      expect(api.refreshProjectIndex).toHaveBeenCalledWith('pj-alpha');
    });
  });

  it('resizes the file tree by dragging the grip and collapses it to a rail', async () => {
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');

    const layout = (
      await screen.findByText('Files', { selector: '.file-tree-title-text' })
    ).closest('.project-files-layout') as HTMLElement;
    expect(layout.style.getPropertyValue('--file-tree-user-width')).toBe('240px');

    const grip = screen.getByRole('separator', { name: 'Resize files' });
    fireEvent.mouseDown(grip, { clientX: 240 });
    fireEvent.mouseMove(window, { clientX: 360 });
    fireEvent.mouseUp(window);

    expect(layout.style.getPropertyValue('--file-tree-user-width')).toBe('360px');
    expect(window.localStorage.getItem('gezel:project-file-tree-width:v1')).toBe('360');

    // Dragging back below the collapse threshold swaps the tree for a rail.
    fireEvent.mouseDown(grip, { clientX: 360 });
    fireEvent.mouseMove(window, { clientX: 80 });
    fireEvent.mouseUp(window);

    expect(window.localStorage.getItem('gezel:project-file-tree-collapsed:v1')).toBe('1');
    expect(screen.queryByText('Files', { selector: '.file-tree-title-text' })).toBeNull();
    // The stored width survives the collapse, so expanding restores it.
    expect(window.localStorage.getItem('gezel:project-file-tree-width:v1')).toBe('360');

    fireEvent.click(screen.getByRole('button', { name: 'Show files' }));
    expect(await screen.findByText('Files', { selector: '.file-tree-title-text' })).toBeVisible();
    expect(layout.style.getPropertyValue('--file-tree-user-width')).toBe('360px');
    expect(window.localStorage.getItem('gezel:project-file-tree-collapsed:v1')).toBe('0');
  });

  it('folds the file tree for a file opened from a link, for that visit only', async () => {
    vi.mocked(api.readProjectArtifact).mockResolvedValue({
      path: 'reports/night-shift.md',
      content: '# Night shift',
    } as never);
    await act(async () => {
      render(<ProjectsView forceProjectId="pj-alpha" />);
    });
    expect(screen.getByTestId('project-chat')).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-file', {
          detail: { projectId: 'pj-alpha', path: 'reports/night-shift.md', source: 'artifacts' },
        }),
      );
    });
    await screen.findByTestId('editor');
    expect(screen.getByRole('button', { name: 'Show files' })).toBeVisible();
    expect(screen.queryByText('Files', { selector: '.file-tree-title-text' })).toBeNull();
    expect(window.localStorage.getItem('gezel:project-file-tree-collapsed:v1')).toBeNull();

    // Leaving the Files tab ends the visit; coming back shows the tree.
    await chooseSection('Chat');
    await chooseSection('Artifacts');
    expect(await screen.findByText('Files', { selector: '.file-tree-title-text' })).toBeVisible();
  });

  it('ranks the issue triage views by count and weighted criticality', async () => {
    const issueAt = (path: string, severity: 'major' | 'minor', ref: string) => ({
      ...trackedWorkspaceIssue,
      id: ref,
      ref,
      fingerprint: ref,
      path,
      severity,
    });
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);
    vi.mocked(api.toolListFileIssues).mockResolvedValue({
      issues: [
        issueAt('many.md', 'minor', 'BW-1'),
        issueAt('many.md', 'minor', 'BW-2'),
        issueAt('grave.md', 'major', 'BW-3'),
      ],
      counts: { total: 3, bySeverity: { minor: 2, major: 1 }, byCategory: { clarity: 3 } },
      truncated: false,
      indexed: true,
      reviewedFiles: 2,
      eligibleFiles: 4,
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');

    const tray = await screen.findByRole('radiogroup', { name: 'File list view' });
    fireEvent.click(within(tray).getByRole('radio', { name: 'Files by issues' }));

    expect(await screen.findByText('2 of 4 eligible files reviewed')).toBeInTheDocument();
    const issueRows = screen
      .getAllByRole('button')
      .filter((b) => /many\.md|grave\.md/.test(b.textContent ?? ''));
    // A row reads its name, then the folder it is in ("many.mdWorkspace").
    const rowName = (b: HTMLElement) => b.textContent?.match(/^(many|grave)\.md/)?.[0];
    expect(issueRows.map(rowName)).toEqual(['many.md', 'grave.md']);

    fireEvent.click(within(tray).getByRole('radio', { name: 'Files by criticality' }));
    const scoredRows = screen
      .getAllByRole('button')
      .filter((b) => /many\.md|grave\.md/.test(b.textContent ?? ''));
    expect(scoredRows.map(rowName)).toEqual(['grave.md', 'many.md']);
  });

  it('opens the file with the index pane when a triage row badge is clicked', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);
    vi.mocked(api.readProjectWorkspaceFile).mockResolvedValue({
      path: 'notes/audit.md',
      content: '# Audit',
    } as never);
    vi.mocked(api.toolListFileIssues).mockResolvedValue({
      issues: [
        trackedWorkspaceIssue,
        { ...trackedWorkspaceIssue, id: 'issue-2', ref: 'BW-2', severity: 'major' },
      ],
      counts: { total: 2, bySeverity: { minor: 1, major: 1 }, byCategory: { clarity: 2 } },
      truncated: false,
      indexed: true,
      reviewedFiles: 1,
      eligibleFiles: 1,
    } as never);
    vi.mocked(api.toolFileReview).mockResolvedValue({
      path: 'notes/audit.md',
      found: true,
      review: {
        notesMd: 'A concise audit with one unresolved ownership question.',
        issues: [
          {
            severity: 'minor',
            category: 'clarity',
            message: 'The conclusion does not identify an owner.',
            line: 12,
          },
        ],
        health: 8,
        healthReason: 'Clear and useful, with one actionable omission.',
        model: 'qwen-test',
        provider: 'mock',
        gezelName: 'Boekwachter',
        reviewedAt: '2026-08-11T12:00:00.000Z',
      },
      trackedIssues: [trackedWorkspaceIssue],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');

    const tray = await screen.findByRole('radiogroup', { name: 'File list view' });
    fireEvent.click(within(tray).getByRole('radio', { name: 'Files by issues' }));

    // The severity badge, not the file name: it sits outside the label button
    // and is what a triage reader actually aims at.
    const badge = await screen.findByText('1 major · 1 minor');
    fireEvent.click(badge);

    const pane = await screen.findByRole('complementary', { name: 'Index results' });
    expect(
      await within(pane).findByText('Clear and useful, with one actionable omission.'),
    ).toBeInTheDocument();
    expect(api.toolFileReview).toHaveBeenCalledWith('pj-alpha', { path: 'notes/audit.md' });
  });

  it('opens a file in a read-only workspace without formatting keys, a .txt in Source', async () => {
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({
      files: [{ name: 'policy.txt', path: 'Catering/policy.txt', isDirectory: false }],
      truncated: false,
    } as never);
    vi.mocked(api.readProjectWorkspaceFile).mockResolvedValue({
      path: 'Catering/policy.txt',
      content: 'Minimum order: $150.\nDeposit: 30%.',
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');
    fireEvent.click(await screen.findByRole('button', { name: 'policy.txt' }));

    const editor = await screen.findByTestId('editor');
    expect(editor).toHaveAttribute('data-readonly', 'true');
    expect(editor).toHaveAttribute('data-formatting', 'false');
    expect(editor).toHaveAttribute('data-initial-view', 'raw');
  });

  it('offers workspace file mutations only when the write policy allows them', async () => {
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({
      files: [{ name: 'note.md', path: 'notes/note.md', isDirectory: false }],
      truncated: false,
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);

    const readOnly = render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');
    await screen.findByTestId('file-tree');
    // The header's keys create in Artifacts, which is always writable.
    const workspaceRow = () => screen.getByRole('button', { name: 'Workspace' }).parentElement!;

    expect(screen.getByRole('button', { name: 'New file' })).toBeInTheDocument();
    expect(within(workspaceRow()).queryByRole('button', { name: 'New file…' })).toBeNull();
    expect(within(workspaceRow()).queryByRole('button', { name: 'New folder…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'rename note.md' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'delete note.md' })).toBeNull();
    // A place's own folder is never renamed or deleted.
    expect(screen.queryByRole('button', { name: 'rename Workspace' })).toBeNull();
    readOnly.unmount();

    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'allow',
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');
    await screen.findByTestId('file-tree');

    expect(within(workspaceRow()).getByRole('button', { name: 'New file…' })).toBeInTheDocument();
    expect(within(workspaceRow()).getByRole('button', { name: 'New folder…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'rename note.md' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'delete note.md' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'delete Workspace' })).toBeNull();
  });

  it('confirms before deleting an artifact instead of removing it on the first click', async () => {
    vi.mocked(api.listProjectArtifacts).mockResolvedValue({
      files: [{ name: 'report.md', path: 'reports/report.md', isDirectory: false }],
      truncated: false,
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Artifacts');
    await screen.findByTestId('file-tree');

    fireEvent.click(screen.getByRole('button', { name: 'delete report.md' }));
    // The confirmation gate owns the delete now — nothing reaches the API
    // until it is answered (ConfirmDialog is stubbed out in this spec).
    expect(api.deleteProjectArtifact).not.toHaveBeenCalled();
  });

  it('isolates a Markdown artifact in its own companion container', async () => {
    vi.mocked(api.listProjectArtifacts).mockResolvedValue({
      files: [{ name: 'report.md', path: 'reports/report.md', isDirectory: false }],
      truncated: false,
    } as never);
    vi.mocked(api.readProjectArtifact).mockResolvedValue({
      path: 'reports/report.md',
      content: '# Report',
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Artifacts');
    fireEvent.click(await screen.findByRole('button', { name: 'report.md' }));
    expect(await screen.findByTestId('editor')).toHaveAttribute('data-calc-engine', 'true');

    expect(documentContainerMocks.createArtifacts).toHaveBeenCalledWith(
      expect.objectContaining({ root: 'reports/report_files', referencePrefix: 'report_files' }),
    );
    expect(documentContainerMocks.createArtifacts).toHaveBeenCalledWith(
      expect.objectContaining({ root: 'reports', primaryDocumentFilename: 'report.md' }),
    );
    expect(documentContainerMocks.createMedia).toHaveBeenCalledWith(
      expect.anything(),
      'report_files',
      expect.anything(),
    );
    expect(documentContainerMocks.createVersionCompatible).toHaveBeenCalledWith(
      expect.anything(),
      'report',
      expect.anything(),
      expect.anything(),
    );
  });

  describe('rendered document opening', () => {
    const htmlLayout: OutsideInLayout = {
      targetPath: 'reports/report.html',
      format: 'html',
      parentDirectory: 'reports',
      stem: 'report',
      companionName: 'report_files',
      companionDirectory: 'reports/report_files',
      markdownFilename: 'report.md',
      markdownPath: 'reports/report_files/report.md',
      relativeTargetPath: '../report.html',
      backupDirectory: 'reports/report_files/.original',
      backupFilename: 'original.html',
      backupPath: 'reports/report_files/.original/original.html',
    };

    async function openRenderedFile(
      layout = htmlLayout,
      source: 'Artifacts' | 'Workspace' = 'Artifacts',
    ) {
      const entry = {
        name: `report.${layout.format}`,
        path: layout.targetPath,
        isDirectory: false,
      };
      outsideInMocks.resolveLayout.mockImplementation((path) =>
        path === entry.path ? layout : null,
      );
      const list = source === 'Workspace' ? api.listProjectWorkspace : api.listProjectArtifacts;
      vi.mocked(list).mockResolvedValue({ files: [entry], truncated: false } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      await chooseSection(source);
      fireEvent.click(await screen.findByRole('button', { name: entry.name }));
    }

    it.each(['Artifacts', 'Workspace'] as const)(
      'opens standalone HTML in %s without importing or writing a companion',
      async (source) => {
        const read =
          source === 'Workspace' ? api.readProjectWorkspaceFile : api.readProjectArtifact;
        vi.mocked(read).mockResolvedValue({
          path: htmlLayout.targetPath,
          content: '<button>Play</button>',
        } as never);
        await openRenderedFile(htmlLayout, source);
        expect(await screen.findByTestId('html-preview')).toHaveAttribute(
          'data-path',
          htmlLayout.targetPath,
        );
        expect(read).toHaveBeenCalledWith('pj-alpha', htmlLayout.targetPath);
        expect(outsideInMocks.importDocument).not.toHaveBeenCalled();
        expect(api.writeProjectArtifact).not.toHaveBeenCalled();
        expect(api.writeProjectWorkspaceFile).not.toHaveBeenCalled();
        expect(screen.queryByTestId('editor')).toBeNull();
      },
    );

    it('opens HTML with an existing companion in the document editor', async () => {
      outsideInMocks.chooseSource.mockReturnValue(htmlLayout.markdownPath);
      vi.mocked(api.readProjectArtifact).mockResolvedValue({
        path: htmlLayout.markdownPath,
        content: '# Existing document',
      } as never);
      await openRenderedFile();
      // The editor gets the companion exactly as stored (see markdown-baseline.ts).
      expect(await screen.findByTestId('editor')).toHaveAttribute(
        'data-initial',
        '# Existing document',
      );
      expect(api.readProjectArtifact).toHaveBeenCalledWith('pj-alpha', htmlLayout.markdownPath);
      expect(outsideInMocks.importDocument).not.toHaveBeenCalled();
      expect(screen.queryByTestId('html-preview')).toBeNull();
    });

    it('imports and backs up standalone HTML only after explicit Markdown-editing opt-in', async () => {
      const writeDocument = vi.fn().mockResolvedValue(undefined);
      outsideInMocks.createContainer.mockReturnValue({ writeDocument });
      outsideInMocks.importDocument.mockResolvedValue({
        markdown: '# Imported document',
        container: { listFiles: async () => [] },
      });
      const original = new Blob(['<h1>Imported document</h1>'], { type: 'text/html' });
      vi.mocked(api.fetchProjectArtifactBlob).mockResolvedValue(original);
      vi.mocked(api.readProjectArtifact).mockResolvedValue({
        path: htmlLayout.targetPath,
        content: '<h1>Imported document</h1>',
      } as never);
      await openRenderedFile();
      await screen.findByTestId('html-preview');
      fireEvent.click(screen.getByRole('button', { name: 'Allow editing via markdown' }));
      expect(await screen.findByTestId('editor')).toHaveAttribute(
        'data-initial',
        expect.stringContaining('squisq-updatefrommarkdown: true'),
      );
      expect(outsideInMocks.importDocument).toHaveBeenCalledWith(
        expect.any(ArrayBuffer),
        htmlLayout,
      );
      expect(writeDocument).toHaveBeenCalledWith('# Imported document', 'report.md');
      expect(api.writeProjectArtifactBinary).toHaveBeenCalledWith(
        'pj-alpha',
        htmlLayout.backupPath,
        original,
        'text/html',
        { createOnly: true },
      );
      expect(api.writeProjectArtifact).toHaveBeenCalledWith(
        'pj-alpha',
        htmlLayout.markdownPath,
        expect.stringContaining('squisq-updatefrommarkdown: true'),
      );
      expect(screen.queryByTestId('html-preview')).toBeNull();
    });

    it.each(['docx', 'pdf', 'pptx', 'xlsx', 'csv'] as const)(
      'still imports a %s document when its companion is absent',
      async (format) => {
        const layout = { ...htmlLayout, format, targetPath: `reports/report.${format}` };
        const writeDocument = vi.fn().mockResolvedValue(undefined);
        outsideInMocks.createContainer.mockReturnValue({ writeDocument });
        outsideInMocks.importDocument.mockResolvedValue({
          markdown: '# Imported office document',
          container: { listFiles: async () => [] },
        });
        vi.mocked(api.fetchProjectArtifactBlob).mockResolvedValue(new Blob(['office bytes']));
        await openRenderedFile(layout);
        expect(await screen.findByTestId('editor')).toHaveAttribute(
          'data-initial',
          '# Imported office document',
        );
        expect(outsideInMocks.importDocument).toHaveBeenCalledWith(expect.any(ArrayBuffer), layout);
        expect(writeDocument).toHaveBeenCalledWith('# Imported office document', 'report.md');
        expect(screen.getByTestId('editor')).toHaveAttribute(
          'data-initial-view',
          format === 'pptx' ? 'preview' : 'wysiwyg',
        );
        expect(api.readProjectArtifact).not.toHaveBeenCalledWith('pj-alpha', layout.targetPath);
        expect(screen.queryByTestId('html-preview')).toBeNull();
      },
    );

    const pptxLayout: OutsideInLayout = {
      ...htmlLayout,
      format: 'pptx',
      targetPath: 'reports/report.pptx',
      relativeTargetPath: '../report.pptx',
      backupFilename: 'original.pptx',
      backupPath: 'reports/report_files/.original/original.pptx',
    };

    function mockPresentation() {
      outsideInMocks.resolveLayout.mockImplementation((path) =>
        path === pptxLayout.targetPath ? pptxLayout : null,
      );
      const writeDocument = vi.fn().mockResolvedValue(undefined);
      outsideInMocks.createContainer.mockReturnValue({ writeDocument });
      outsideInMocks.importDocument.mockResolvedValue({
        markdown: '# First slide\n\n---\n\n# Second slide',
        container: { listFiles: async () => [] },
      });
      vi.mocked(api.fetchProjectArtifactBlob).mockResolvedValue(new Blob(['PK\u0003\u0004']));
      return writeDocument;
    }

    it('imports task-menu Open as a read-only slideshow in the current project', async () => {
      const writeDocument = mockPresentation();
      // The live event needs the selected project's listener. A visible chat
      // can precede its passive effects when React yields on a busy runner.
      await act(async () => {
        render(<ProjectsView forceProjectId="pj-alpha" />);
      });
      expect(screen.getByTestId('project-chat')).toBeInTheDocument();
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent('gezel:open-file', {
            detail: { projectId: 'pj-alpha', path: pptxLayout.targetPath, source: 'artifacts' },
          }),
        );
      });
      const editor = await screen.findByTestId('editor');
      expect(editor).toHaveAttribute('data-initial', '# First slide\n\n---\n\n# Second slide');
      expect(editor).toHaveAttribute('data-initial-view', 'preview');
      expect(editor).toHaveAttribute('data-file', pptxLayout.markdownPath);
      expect(editor).toHaveAttribute('data-readonly', 'true');
      expect(writeDocument).toHaveBeenCalledWith(
        expect.stringContaining('# First slide'),
        'report.md',
      );
      expect(api.readProjectArtifact).not.toHaveBeenCalled();
      expect(api.writeProjectArtifactBinary).not.toHaveBeenCalled();
      expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
    });

    it('reuses the destination project companion for a queued cross-project Open', async () => {
      mockPresentation();
      outsideInMocks.chooseSource.mockReturnValue(pptxLayout.markdownPath);
      vi.mocked(api.readProjectArtifact).mockResolvedValue({
        path: pptxLayout.markdownPath,
        content: '# Existing slides',
      } as never);
      const { rerender } = render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      queueOpenFile({ projectId: 'pj-beta', path: pptxLayout.targetPath, source: 'artifacts' });
      rerender(<ProjectsView forceProjectId="pj-beta" />);
      const editor = await screen.findByTestId('editor');
      expect(editor).toHaveAttribute('data-initial', '# Existing slides');
      expect(editor).toHaveAttribute('data-initial-view', 'preview');
      expect(api.listProjectArtifacts).toHaveBeenCalledWith(
        'pj-beta',
        pptxLayout.companionDirectory,
        false,
        { hidden: true },
      );
      expect(api.readProjectArtifact).toHaveBeenCalledWith('pj-beta', pptxLayout.markdownPath);
      expect(api.readProjectArtifact).not.toHaveBeenCalledWith('pj-beta', pptxLayout.targetPath);
      expect(outsideInMocks.importDocument).not.toHaveBeenCalled();
      expect(api.fetchProjectArtifactBlob).not.toHaveBeenCalled();
    });

    it('shows a conversion failure without opening or reading the PPTX as text', async () => {
      mockPresentation();
      outsideInMocks.importDocument.mockRejectedValue(new Error('Could not convert presentation.'));
      queueOpenFile({ projectId: 'pj-alpha', path: pptxLayout.targetPath, source: 'artifacts' });
      render(<ProjectsView forceProjectId="pj-alpha" />);
      expect(await screen.findByText('Could not convert presentation.')).toBeInTheDocument();
      expect(screen.queryByTestId('editor')).toBeNull();
      expect(api.readProjectArtifact).not.toHaveBeenCalled();
    });

    it('honors the workspace write gate when Open needs to import a companion', async () => {
      mockPresentation();
      queueOpenFile({ projectId: 'pj-alpha', path: pptxLayout.targetPath, source: 'workspace' });
      render(<ProjectsView forceProjectId="pj-alpha" />);
      expect(
        await screen.findByText(/Enable workspace writes.*Markdown companion/),
      ).toBeInTheDocument();
      expect(screen.queryByTestId('editor')).toBeNull();
      expect(api.readProjectWorkspaceFile).not.toHaveBeenCalled();
      expect(api.fetchProjectWorkspaceBlob).not.toHaveBeenCalled();
      expect(outsideInMocks.importDocument).not.toHaveBeenCalled();
    });

    it.each(['archive.zip', 'unknown.data'])(
      'keeps binary %s out of the editor when opened through navigation',
      async (path) => {
        vi.mocked(api.readProjectArtifact).mockResolvedValue({
          path,
          content: `PK\u0003\u0004${'<xml>slide text</xml>'.repeat(500)}`,
        } as never);
        queueOpenFile({ projectId: 'pj-alpha', path, source: 'artifacts' });
        render(<ProjectsView forceProjectId="pj-alpha" />);
        expect(await screen.findByText(/Binary file.*no text preview/)).toBeInTheDocument();
        expect(screen.queryByTestId('editor')).toBeNull();
        if (path.endsWith('.zip')) expect(api.readProjectArtifact).not.toHaveBeenCalled();
      },
    );
  });

  describe('shared documents in Files', () => {
    it('lists the library as a third top folder and opens a document in its own editor', async () => {
      vi.mocked(api.listDocuments).mockResolvedValue({
        files: [{ name: 'mission.md', path: 'mission.md', isDirectory: false }],
        truncated: false,
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      await chooseSection('Artifacts');

      expect(await screen.findByRole('button', { name: 'Shared documents' })).toBeInTheDocument();
      expect(api.listDocuments).toHaveBeenCalledWith('', true, { stats: true, hidden: false });
      fireEvent.click(await screen.findByRole('button', { name: 'mission.md' }));
      expect(await screen.findByTestId('document-detail')).toHaveAttribute(
        'data-path',
        'mission.md',
      );
      // The project's own file reads never see the library's paths.
      expect(api.readProjectArtifact).not.toHaveBeenCalled();
      expect(api.readProjectWorkspaceFile).not.toHaveBeenCalled();
      // Its folder row offers New file and New folder; the folder itself is never renamed.
      const libraryRow = screen.getByRole('button', { name: 'Shared documents' }).parentElement!;
      expect(within(libraryRow).getByRole('button', { name: 'New file…' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'rename Shared documents' })).toBeNull();
      expect(screen.getByRole('button', { name: 'rename mission.md' })).toBeInTheDocument();
    });

    it('leaves the library out of its own project, whose Workspace it already is', async () => {
      vi.mocked(api.getProject).mockResolvedValue({
        id: 'shared',
        name: 'Shared',
        packages: [],
        properties: { 'gezel.sharedLibrary': '1' },
      } as never);
      render(<ProjectsView forceProjectId="shared" />);
      await screen.findByTestId('project-chat');
      await chooseSection('Artifacts');
      await screen.findByRole('button', { name: 'Artifacts' });
      expect(screen.queryByRole('button', { name: 'Shared documents' })).toBeNull();
      expect(api.listDocuments).not.toHaveBeenCalled();
    });
  });

  it('shows only the three shared view modes when the tree has no workspace', async () => {
    // A project that holds no code shows Artifacts alone, and artifacts carry no review issues.
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Artifacts');

    await screen.findByRole('button', { name: 'Artifacts' });
    expect(screen.queryByRole('button', { name: 'Workspace' })).toBeNull();
    const tray = await screen.findByRole('radiogroup', { name: 'File list view' });
    const keys = within(tray).getAllByRole('radio');
    expect(keys).toHaveLength(3);
    expect(within(tray).queryByRole('radio', { name: 'Files by issues' })).toBeNull();
    expect(within(tray).queryByRole('radio', { name: 'Files by criticality' })).toBeNull();
  });

  it('offers a tracked-issue fix when Codex Edit can write past the scoped workspace gate', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'codex-cli' } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      codexPermissionMode: 'edit',
      gezelIds: ['willa'],
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'willa', name: 'Willa', role: 'Writer' }],
    } as never);
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({
      files: [{ name: 'audit.md', path: 'notes/audit.md', isDirectory: false }],
      truncated: false,
    } as never);
    vi.mocked(api.readProjectWorkspaceFile).mockResolvedValue({
      path: 'notes/audit.md',
      content: '# Audit',
    } as never);
    vi.mocked(api.getProjectIndexStatus).mockResolvedValue({
      state: 'fresh',
      enrichment: {
        eligible: 1,
        summarized: 1,
        embedded: 1,
        pending: 0,
        reviews: { eligible: 1, reviewed: 1, stale: 0, pending: 0 },
      },
    } as never);
    vi.mocked(api.toolListFileIssues).mockResolvedValue({
      issues: [trackedWorkspaceIssue],
      counts: { total: 1, bySeverity: { minor: 1 }, byCategory: { clarity: 1 } },
      truncated: false,
      indexed: true,
      reviewedFiles: 1,
      eligibleFiles: 1,
    } as never);
    vi.mocked(api.toolFileReview).mockResolvedValue({
      path: 'notes/audit.md',
      found: true,
      review: {
        notesMd: '',
        issues: [
          {
            severity: 'minor',
            category: 'clarity',
            message: 'The conclusion does not identify an owner.',
            line: 12,
          },
        ],
        health: 8,
        healthReason: 'One actionable omission.',
        model: 'gpt-test',
        provider: 'codex-cli',
        gezelName: 'Boekwachter',
        reviewedAt: '2026-08-11T12:00:00.000Z',
      },
      trackedIssues: [trackedWorkspaceIssue],
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Workspace');
    fireEvent.click(await screen.findByRole('button', { name: 'audit.md' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Show index pane, 1 issue in this file',
      }),
    );

    const pane = await screen.findByRole('complementary', { name: 'Index results' });
    const codexModeSelect = screen
      .getAllByTestId('mock-select')
      .find((select) => within(select).queryByRole('option', { name: 'Plan' }));
    const managedAccessSelect = screen
      .getAllByTestId('mock-select')
      .find((select) => within(select).queryByRole('option', { name: 'Can edit' }));
    expect(managedAccessSelect).toHaveValue('off');
    expect(codexModeSelect).toHaveValue('edit');
    expect(within(pane).getByRole('button', { name: 'Fix' })).toBeInTheDocument();
  });

  it('shows and persists Claude access only when Claude is represented in the project', async () => {
    const project = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      gezelIds: ['claude-writer'],
    };
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mlx',
      anthropicCli: { defaultPermissionMode: 'acceptEdits' },
    } as never);
    vi.mocked(api.getProject).mockResolvedValue(project as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        {
          id: 'claude-writer',
          name: 'Claude Writer',
          role: 'Writer',
          provider: 'anthropic-cli',
        },
      ],
    } as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (_id, patch) => ({ ...project, ...patch }) as never,
    );

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    const claudeModeSelect = screen
      .getAllByTestId('mock-select')
      .find((select) => within(select).queryByRole('option', { name: 'Ask' }));
    expect(claudeModeSelect).toHaveValue('acceptEdits');
    expect(screen.queryByRole('option', { name: 'Reviewed' })).not.toBeInTheDocument();

    fireEvent.change(claudeModeSelect!, { target: { value: 'plan' } });
    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        claudePermissionMode: 'plan',
      });
    });
  });

  it('hides optional project tabs and lets Settings turn them back on', async () => {
    const focusedProject = {
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Checkers',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      tabVisibility: {
        overview: false,
        tasks: false,
        approvals: false,
        workspace: false,
        artifacts: false,
        map: false,
      },
    };
    vi.mocked(api.getProject).mockResolvedValue(focusedProject as never);
    vi.mocked(api.updateProject).mockImplementation(
      async (_id, patch) => ({ ...focusedProject, tabVisibility: patch.tabVisibility }) as never,
    );

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    expect(screen.getByRole('tab', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Tools' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument();
    for (const name of ['Overview', 'Tasks', 'Workspace', 'Artifacts', 'Village view']) {
      expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
    }

    await chooseSection('Settings');
    expect(screen.getByText(/Chat, Tools and Settings always stay/i)).toBeInTheDocument();
    const tasksToggle = screen.getByRole('checkbox', { name: 'Tasks' });
    expect(tasksToggle).not.toBeChecked();
    fireEvent.click(tasksToggle);

    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', {
        tabVisibility: {
          overview: false,
          tasks: true,
          approvals: false,
          workspace: false,
          artifacts: false,
          map: false,
        },
      });
    });
    expect(await screen.findByRole('tab', { name: 'Work' })).toBeInTheDocument();
  });

  it('lets an explicit Map flag override the project-type-aware default', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Writing',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      projectTypeId: 'content-writing',
      tabVisibility: { map: true },
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    // The Views tab opens on the Overview, and the flag turns the other views on.
    expect(screen.getByRole('tab', { name: 'Work' })).toBeInTheDocument();
    await chooseSection('Settings');
    expect(screen.getByRole('checkbox', { name: 'Other views' })).toBeChecked();
  });

  it('opens the Views tab on its default view when the Overview is turned off', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Writing',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      projectTypeId: 'content-writing',
      tabVisibility: { map: true, overview: false },
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    // A writing project's default view is the Gallery.
    expect(screen.getByRole('tab', { name: 'Gallery view' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Overview' })).not.toBeInTheDocument();
  });

  it('names the Views tab after its view and lists its parts in Settings', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Code',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      selectedView: 'some-view-from-a-newer-build',
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');

    // A view id this build doesn't know falls back to the Overview.
    // (The mocked Tabs.Trigger drops aria attributes, so the menu is covered
    // by FittedTabsList's tests and project-views/registry.test.ts.)
    expect(screen.getByRole('tab', { name: 'Work' })).toBeInTheDocument();

    await chooseSection('Settings');
    expect(screen.getByRole('checkbox', { name: 'Overview' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Other views' })).toBeChecked();
  });

  it('names the Views tab after a view the project chose', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Code',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
      selectedView: 'village',
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    expect(screen.getByRole('tab', { name: 'Village view' })).toBeInTheDocument();
  });

  // A bakery's invoice project showed Tools, Workspace (package.json) and a
  // code-city map beside its board. Artifacts stays: it is where the work lands.
  describe('developer tabs', () => {
    const plain = {
      id: 'pj-alpha',
      name: 'Invoices',
      packages: [],
      managedWorkspaceWritePolicy: 'deny',
    };
    const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent ?? '');

    it('belong to code projects: a plain project shows Chat, Overview, Tasks, Artifacts, Tools and Settings', async () => {
      vi.mocked(api.getProject).mockResolvedValue(plain as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      const names = tabNames();
      for (const hidden of ['Workspace', 'Village view']) {
        expect(names.some((n) => n.includes(hidden))).toBe(false);
      }
      for (const shown of ['Chat', 'Work', 'Tasks', 'Files', 'Tools', 'Settings']) {
        expect(names.some((n) => n.includes(shown))).toBe(true);
      }
      // Settings offers them, unchecked, so a person can turn one on. The
      // Views tab is there for the Overview alone.
      await chooseSection('Settings');
      expect(screen.getByRole('checkbox', { name: 'Workspace' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Packages and scripts' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Other views' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Artifacts' })).toBeChecked();
    });

    it('give a project that follows web sites a Views tab for its saved pages', async () => {
      // What's New sends people to Views → Web pages; a project with no folder
      // that follows a site had no Views tab at all.
      vi.mocked(api.getProject).mockResolvedValue({
        ...plain,
        connectors: [{ id: 'w1', type: 'website', driver: 'native', displayName: 'Docs' }],
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      expect(screen.getByRole('tab', { name: 'Work' })).toBeInTheDocument();
      await chooseSection('Settings');
      expect(screen.getByRole('checkbox', { name: 'Other views' })).toBeChecked();
    });

    it('show Artifacts in the Default project and the shared library', async () => {
      vi.mocked(api.getProject).mockResolvedValue({
        ...plain,
        id: 'default',
        name: 'Default',
      } as never);
      const first = render(<ProjectsView forceProjectId="default" />);
      await screen.findByTestId('project-chat');
      expect(screen.getByRole('tab', { name: 'Files' })).toBeInTheDocument();
      await chooseSection('Artifacts');
      await screen.findByRole('button', { name: 'Artifacts' });
      expect(screen.queryByRole('button', { name: 'Workspace' })).not.toBeInTheDocument();
      first.unmount();

      vi.mocked(api.getProject).mockResolvedValue({
        ...plain,
        id: 'shared',
        name: 'Shared',
        properties: { 'gezel.sharedLibrary': '1' },
      } as never);
      render(<ProjectsView forceProjectId="shared" />);
      await screen.findByTestId('project-chat');
      expect(screen.getByRole('tab', { name: 'Files' })).toBeInTheDocument();
    });

    it('hide Artifacts when the project or its app turned it off', async () => {
      vi.mocked(api.getProject).mockResolvedValue({
        ...plain,
        tabVisibility: { artifacts: false },
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      expect(screen.queryByRole('tab', { name: 'Files' })).not.toBeInTheDocument();
    });

    it('show for a plain project in debug mode', async () => {
      vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock', debugMode: true } as never);
      vi.mocked(api.getProject).mockResolvedValue(plain as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      await chooseSection('Workspace');
      expect(await screen.findByRole('button', { name: 'Workspace' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Tools' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Files' })).toBeInTheDocument();
    });

    it('show when the person turned one on', async () => {
      vi.mocked(api.getProject).mockResolvedValue({
        ...plain,
        tabVisibility: { artifacts: true },
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      expect(screen.getByRole('tab', { name: 'Files' })).toBeInTheDocument();
      await chooseSection('Artifacts');
      await screen.findByRole('button', { name: 'Artifacts' });
      expect(screen.queryByRole('button', { name: 'Workspace' })).not.toBeInTheDocument();
    });
  });

  it('shows an error message when listProjects rejects', async () => {
    vi.mocked(api.listProjects).mockRejectedValue(new Error('service down'));
    render(<ProjectsView />);
    await waitFor(() => {
      expect(screen.getByText(/service down/)).toBeInTheDocument();
    });
  });

  it('shows built-in and purpose-built project types in one searchable gallery', async () => {
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'bundled',
          kind: 'project-type',
          manifest: {
            schemaVersion: 1,
            kind: 'project-type',
            id: 'design-scheme',
            name: 'Design Scheme',
            description: 'Explore color schemes and palettes with a designer.',
            tags: ['design', 'palette'],
            maintainer: { name: 'Gezel' },
            license: 'MIT',
            yankedVersions: [],
          },
        },
      ],
    } as never);

    render(<ProjectsView />);
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));

    const gallery = await screen.findByRole('radiogroup', { name: 'Project type' });
    // The picker opens with nothing chosen — step 1 is the catalog alone.
    expect(within(gallery).getByRole('radio', { name: 'General' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    const designType = await within(gallery).findByRole('radio', { name: 'Design Scheme' });
    expect(designType).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search project types' }), {
      target: { value: 'palette' },
    });
    expect(within(gallery).queryByRole('radio', { name: 'General' })).not.toBeInTheDocument();
    expect(within(gallery).getByRole('radio', { name: 'Design Scheme' })).toBeInTheDocument();

    // Choosing advances to step 2; going back leaves the choice lit.
    fireEvent.click(designType);
    expect(screen.queryByRole('radiogroup', { name: 'Project type' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Design Scheme' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Project types/ }));
    const backGallery = await screen.findByRole('radiogroup', { name: 'Project type' });
    expect(within(backGallery).getByRole('radio', { name: 'Design Scheme' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('filters the gallery by category from the rail', async () => {
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'bundled',
          kind: 'project-type',
          manifest: {
            schemaVersion: 1,
            kind: 'project-type',
            id: 'language-trainer',
            name: 'Language Trainer',
            description: 'Practice a new language with a patient tutor.',
            tags: ['language', 'learning'],
            category: 'growth',
            maintainer: { name: 'Gezel' },
          },
        },
        {
          sourceId: 'bundled',
          kind: 'project-type',
          manifest: {
            schemaVersion: 1,
            kind: 'project-type',
            id: 'checkers',
            name: 'Checkers',
            description: 'Play a game of checkers.',
            tags: ['game'],
            category: 'game',
            maintainer: { name: 'Gezel' },
          },
        },
      ],
    } as never);

    render(<ProjectsView />);
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));

    const gallery = await screen.findByRole('radiogroup', { name: 'Project type' });
    await within(gallery).findByRole('radio', { name: 'Language Trainer' });

    // The General shelf leads every category; other categories drop out.
    fireEvent.click(screen.getByRole('button', { name: /Personal Growth/ }));
    expect(within(gallery).getByRole('radio', { name: 'General' })).toBeInTheDocument();
    expect(within(gallery).getByRole('radio', { name: 'Language Trainer' })).toBeInTheDocument();
    expect(within(gallery).queryByRole('radio', { name: 'Checkers' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^All\b/ }));
    expect(within(gallery).getByRole('radio', { name: 'Checkers' })).toBeInTheDocument();
  });

  it('suggests a project name from type params without overwriting a user edit', async () => {
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'bundled',
          kind: 'project-type',
          manifest: {
            schemaVersion: 1,
            kind: 'project-type',
            id: 'language-trainer',
            name: 'Language Trainer',
            description: 'Practice a new language with a patient tutor.',
            tags: ['language', 'learning'],
            maintainer: { name: 'Gezel' },
            version: '1.0.0',
            releasedAt: '2026-07-06T00:00:00Z',
            params: {
              type: 'object',
              properties: { language: { type: 'string', default: 'Spanish' } },
            },
            nameTemplate: '{{language}} Language Trainer',
          },
        },
      ],
    } as never);

    render(<ProjectsView />);
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Language Trainer' }));

    const nameInput = screen.getByLabelText(/^Name/);
    expect(nameInput).toHaveValue('Spanish Language Trainer');
    expect(screen.getByText('Suggested from your choices — edit it anytime.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use French' }));
    expect(nameInput).toHaveValue('French Language Trainer');

    fireEvent.change(nameInput, { target: { value: 'My conversation practice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use Japanese' }));
    expect(nameInput).toHaveValue('My conversation practice');
    expect(
      screen.queryByText('Suggested from your choices — edit it anytime.'),
    ).not.toBeInTheDocument();
  });

  it('refreshes the global gezel roster after a project type creates its crew', async () => {
    vi.mocked(api.listCatalogItems).mockResolvedValue({
      items: [
        {
          sourceId: 'bundled',
          kind: 'project-type',
          manifest: {
            schemaVersion: 1,
            kind: 'project-type',
            id: 'language-trainer',
            name: 'Language Trainer',
            description: 'Practice a language with a patient tutor.',
            tags: ['language', 'tutor'],
            maintainer: { name: 'Gezel' },
            license: 'MIT',
            yankedVersions: [],
          },
        },
      ],
    } as never);
    vi.mocked(api.createTypedProject).mockResolvedValue({
      project: {
        id: 'pj-spanish',
        name: 'Spanish practice',
        packages: [],
        managedWorkspaceWritePolicy: 'deny',
      },
      applied: {
        typeId: 'language-trainer',
        version: '1.0.0',
        source: 'bundled',
        gezelsCreated: [
          {
            id: 'gz-sofiya',
            name: 'Sofiya',
            templateId: 'language-trainer',
            voorman: true,
          },
        ],
        scriptsInstalled: [],
        workspaceSeeded: [],
        toolsetsInstalled: [],
        aboutRendered: true,
        missionRendered: true,
        deferred: { toolsets: [], craftbooks: [], tools: [], pages: true, schedules: 0 },
      },
    } as never);

    const rosterChanged = vi.fn();
    window.addEventListener('gezel:gezel-updated', rosterChanged);
    try {
      render(<ProjectsView />);
      fireEvent.click(screen.getByRole('button', { name: 'New project' }));
      fireEvent.click(await screen.findByRole('radio', { name: 'Language Trainer' }));
      fireEvent.change(screen.getByLabelText(/^Name/), {
        target: { value: 'Spanish practice' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => {
        expect(api.createTypedProject).toHaveBeenCalledWith({
          name: 'Spanish practice',
          projectType: {
            typeId: 'language-trainer',
            params: {},
          },
        });
      });
      await waitFor(() => expect(rosterChanged).toHaveBeenCalledTimes(1));
    } finally {
      window.removeEventListener('gezel:gezel-updated', rosterChanged);
    }
  });

  describe('auto-compact (responsive)', () => {
    /**
     * Test seam: jsdom omits `ResizeObserver` and `clientWidth` defaults
     * to 0. Install a controllable RO that fires its callback the
     * moment a target is observed, AND a `clientWidth` shim that
     * returns whatever the test set. The hook reads `clientWidth`
     * synchronously on mount, so a single beforeEach plant covers
     * every assertion below.
     */
    let activeWidth = 0;
    const widthGetter = {
      configurable: true,
      get(): number {
        return activeWidth;
      },
    };

    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthGetter);
      (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
        constructor(private readonly cb: ResizeObserverCallback) {}
        observe(_target: Element): void {
          // Fire the initial callback after a microtask so React
          // commits the mount before the state update arrives.
          queueMicrotask(() => this.cb([], this as unknown as ResizeObserver));
        }
        unobserve(): void {}
        disconnect(): void {}
      } as unknown as typeof ResizeObserver;
    });

    it('passes compact=true to ProjectChat when the container is narrower than the threshold', async () => {
      activeWidth = 380; // VS Code sidebar / mobile portrait
      render(<ProjectsView forceProjectId="pj-alpha" />);
      const chat = await screen.findByTestId('project-chat');
      await waitFor(() => {
        expect(chat.getAttribute('data-compact')).toBe('true');
      });
    });

    it('passes compact=false at wide widths (desktop main column)', async () => {
      activeWidth = 1024;
      render(<ProjectsView forceProjectId="pj-alpha" />);
      const chat = await screen.findByTestId('project-chat');
      // The cold-mount initial state is `false`; we additionally
      // confirm the post-effect read at 1024 px keeps it `false`.
      expect(chat.getAttribute('data-compact')).toBe('false');
    });

    it('honors an explicit compact={true} prop even on a wide container (host override)', async () => {
      activeWidth = 1024;
      render(<ProjectsView forceProjectId="pj-alpha" compact />);
      const chat = await screen.findByTestId('project-chat');
      expect(chat.getAttribute('data-compact')).toBe('true');
    });

    it("offers a project type's pinned page as the Output tab at phone width", async () => {
      activeWidth = 390;
      vi.mocked(api.getProject).mockImplementation(
        async (id) =>
          ({
            id,
            name: 'Alpha',
            packages: [],
            projectType: {
              id: 'checkers',
              version: '1.2.1',
              source: 'bundled',
              appliedAt: '2026-10-06T00:00:00Z',
            },
          }) as never,
      );
      vi.mocked(api.listProjects).mockResolvedValue({
        projects: [
          {
            id: 'pj-alpha',
            ...CODE_TYPE,
            name: 'Alpha',
            projectType: {
              id: 'checkers',
              version: '1.2.1',
              source: 'bundled',
              appliedAt: '2026-10-06T00:00:00Z',
            },
          },
        ],
      } as never);
      vi.mocked(api.getCatalogItem).mockResolvedValue({
        sourceId: 'bundled',
        kind: 'project-type',
        manifest: {
          kind: 'project-type',
          id: 'checkers',
          tools: [],
          pages: { entry: 'board/index.html', api: 1 },
        },
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await waitFor(() =>
        expect(screen.getByRole('tab', { name: 'Work' })).toHaveAttribute('data-value', 'output'),
      );
    });

    it('puts an app update that waits for the person over the Output page', async () => {
      activeWidth = 1024;
      const projectType = {
        id: 'shift-roster',
        version: '1.0.0',
        source: 'bundled',
        appliedAt: '2026-11-02T00:00:00Z',
      };
      vi.mocked(api.getProject).mockImplementation(
        async (id) => ({ id, name: 'Alpha', packages: [], projectType }) as never,
      );
      vi.mocked(api.listProjects).mockResolvedValue({
        projects: [{ id: 'pj-alpha', ...CODE_TYPE, name: 'Alpha', projectType }],
      } as never);
      vi.mocked(api.getCatalogItem).mockResolvedValue({
        sourceId: 'bundled',
        kind: 'project-type',
        manifest: {
          kind: 'project-type',
          id: 'shift-roster',
          name: 'Shift Roster',
          tools: [],
          pages: { entry: 'roster/index.html', api: 1 },
        },
      } as never);
      vi.mocked(api.getProjectTypeUpgrade).mockResolvedValue({
        upgrade: {
          projectId: 'pj-alpha',
          typeId: 'shift-roster',
          typeName: 'Shift Roster',
          source: 'bundled',
          fromVersion: '1.0.0',
          toVersion: '1.1.0',
          automatic: false,
          needsOk: [{ kind: 'edited-script', items: ['roster-store'] }],
          changes: {
            page: true,
            scripts: [{ name: 'roster-store', change: 'replace-edited' }],
            seeds: [],
            craftbooks: [],
            about: 'unchanged',
            mission: 'unchanged',
            crew: [],
            toolsets: [],
            schedules: [],
            settings: [],
          },
        },
      } as never);
      render(<ProjectsView forceProjectId="pj-alpha" />);
      expect(await screen.findByText('An update for Shift Roster is ready.')).toBeInTheDocument();
      expect(screen.getByTestId('output-preview')).toHaveAttribute('data-source', 'type');
    });

    it('spends no row on a name-only heading in a compact single-project tab', async () => {
      activeWidth = 390;
      render(<ProjectsView forceProjectId="pj-alpha" />);
      await screen.findByTestId('project-chat');
      expect(screen.queryByRole('heading', { name: 'Alpha' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Projects' })).not.toBeInTheDocument();
    });

    it('keeps section names, selected project, and settings drafts when layout changes', async () => {
      activeWidth = 1024;
      const { rerender } = render(<ProjectsView forceProjectId="pj-alpha" />);
      await chooseSection('Settings');
      const language = await screen.findByLabelText(/designated language/i);
      fireEvent.change(language, { target: { value: 'Spanish draft' } });

      rerender(<ProjectsView forceProjectId="pj-alpha" compact />);
      expect(screen.getByRole('tab', { name: 'Files' })).toHaveTextContent('Files');
      expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(screen.getByLabelText(/designated language/i)).toBe(language);
      expect(language).toHaveValue('Spanish draft');
    });

    it('lets a phone browse projects and return to the same settings draft', async () => {
      activeWidth = 390;
      window.localStorage.removeItem('gezel:projects:selectedId');
      render(<ProjectsView />);
      fireEvent.click(await screen.findByRole('button', { name: 'Alpha' }));
      await chooseSection('Settings');
      const language = screen.getByLabelText(/designated language/i);
      fireEvent.change(language, { target: { value: 'Spanish draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
      expect(language).not.toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
      expect(language).toBeVisible();
      expect(language).toHaveValue('Spanish draft');
      expect(screen.getByRole('heading', { name: 'Alpha' })).toBeVisible();
    });
  });

  it('lets a project opt out of overnight fixing, and defaults it on', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      gezelIds: [],
    } as never);
    vi.mocked(api.updateProject).mockResolvedValue({
      id: 'pj-alpha',
      ...CODE_TYPE,
      name: 'Alpha',
      packages: [],
      gezelIds: [],
      nightlyFixesEnabled: false,
    } as never);

    render(<ProjectsView forceProjectId="pj-alpha" />);
    await screen.findByTestId('project-chat');
    await chooseSection('Settings');

    const toggle = await screen.findByRole('checkbox', { name: /Fix problems overnight/ });
    // Unset means on: the crew that unlocks it is the opt-in.
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(api.updateProject).toHaveBeenCalledWith('pj-alpha', { nightlyFixesEnabled: false });
    });
  });
});
