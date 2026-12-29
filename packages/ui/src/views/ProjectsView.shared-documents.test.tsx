import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';
import { squisqEditorMock, squisqIntegrationMock } from '../test-utils/projectDocumentMocks.js';
import { chooseSection } from '../test-utils/projectSections.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../components/useBuilderView.js', () => ({ useBuilderView: () => false }));
vi.mock('../primitives/index.js', () => primitivesMock);
vi.mock('../primitives/Tabs.js', () => primitivesMock.Tabs);
vi.mock('@bendyline/squisq-editor-react', () => squisqEditorMock);
vi.mock('@bendyline/squisq-editor-react/styles', () => ({}));
vi.mock('../components/SquisqIntegration/index.js', () => squisqIntegrationMock);
vi.mock('../components/DocumentExport/index.js', () => ({ ExportToolbarControls: () => null }));
vi.mock('../components/ProjectChat.js', () => ({ ProjectChat: () => null }));
vi.mock('../components/ProjectTimeline.js', () => ({ ProjectTimeline: () => null }));
vi.mock('../components/ToolsetsEditor.js', () => ({ ToolsetsEditor: () => null }));
vi.mock('../components/ConfirmDialog.js', () => ({
  ConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
    open ? (
      <button type="button" onClick={onConfirm}>
        stubbed confirm
      </button>
    ) : null,
}));
type Row = { name: string; path: string; isDirectory: boolean };
vi.mock('../components/FileTree.js', () => ({
  defaultIconFor: () => null,
  FileTree: ({
    entries,
    onSelect,
    onDelete,
  }: {
    entries: Row[];
    onSelect: (entry: Row) => void;
    onDelete?: (entry: Row) => void;
  }) => (
    <div>
      {entries.map((entry) => (
        <div key={entry.path}>
          <button type="button" onClick={() => onSelect(entry)}>
            {entry.name}
          </button>
          <button type="button" onClick={() => onDelete?.(entry)}>
            {`delete ${entry.name}`}
          </button>
        </div>
      ))}
    </div>
  ),
}));
vi.mock('./DocumentDetail.js', () => ({
  DocumentDetail: ({ path }: { path: string }) => (
    <div data-testid="document-detail" data-path={path} />
  ),
}));
vi.mock('./TasksView.js', () => ({ TasksView: () => null }));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const { ProjectsView } = await import('./ProjectsView.js');
const { api } = await import('../api.js');

// The editor stayed open after its document was deleted, so the next word typed
// saved the file again (1.26362).
describe('a shared document open in a project', () => {
  beforeEach(() => {
    vi.mocked(api.listProjects).mockResolvedValue({
      projects: [{ id: 'pj-alpha', name: 'Alpha', packages: [] }],
    } as never);
    vi.mocked(api.getProject).mockResolvedValue({
      id: 'pj-alpha',
      name: 'Alpha',
      packages: [],
    } as never);
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
    vi.mocked(api.listGezels).mockResolvedValue({ gezels: [] });
    vi.mocked(api.listCatalogItems).mockResolvedValue({ items: [] } as never);
    vi.mocked(api.listProjectWorkspace).mockResolvedValue({ files: [] } as never);
    vi.mocked(api.listProjectArtifacts).mockResolvedValue({ files: [] } as never);
  });

  const openDocument = async (path: string) => {
    vi.mocked(api.listDocuments).mockResolvedValue({
      files: [{ name: 'mission.md', path, isDirectory: false }],
      truncated: false,
    } as never);
    render(<ProjectsView forceProjectId="pj-alpha" />);
    await chooseSection('Files');
    fireEvent.click(await screen.findByRole('button', { name: 'mission.md' }));
    expect(await screen.findByTestId('document-detail')).toHaveAttribute('data-path', path);
  };

  it('closes when it is deleted from the tree', async () => {
    await openDocument('mission.md');
    fireEvent.click(screen.getByRole('button', { name: 'delete mission.md' }));
    expect(api.deleteDocument).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'stubbed confirm' }));

    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith('mission.md'));
    await waitFor(() => expect(screen.queryByTestId('document-detail')).toBeNull());
  });

  it('closes or follows it when the rail deletes or renames it', async () => {
    await openDocument('plans/mission.md');
    const announce = (type: string, detail: Record<string, string>) =>
      act(() => {
        window.dispatchEvent(new CustomEvent(`gezel:document-${type}`, { detail }));
      });
    const openPath = () => screen.queryByTestId('document-detail')?.getAttribute('data-path');

    announce('deleted', { path: 'plans/mission' });
    expect(openPath()).toBe('plans/mission.md');
    announce('renamed', { fromPath: 'plans', toPath: 'goals' });
    expect(openPath()).toBe('goals/mission.md');
    announce('deleted', { path: 'goals' });
    expect(openPath()).toBeUndefined();
  });
});
