import type { Project } from '@bendyline/gezel';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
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
vi.mock('./TasksView.js', () => ({ TasksView: () => null }));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const CREATED = {
  id: 'pj-new',
  name: 'Atlas',
  packages: [],
  workingDir: 'D:\\work\\atlas',
  github: { url: 'https://github.com/example/atlas' },
} as unknown as Project;

vi.mock('./projects/NewProjectDialog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./projects/NewProjectDialog.js')>()),
  NewProjectDialog: ({
    open,
    onCreated,
  }: { open: boolean; onCreated: (project: Project) => void }) =>
    open ? (
      <button type="button" onClick={() => onCreated(CREATED)}>
        finish creating
      </button>
    ) : null,
}));

const { ProjectsView } = await import('./ProjectsView.js');
const { api } = await import('../api.js');

it('keeps the folder and repository of a new project when their fields lose focus', async () => {
  vi.mocked(api.listProjects).mockResolvedValue({
    projects: [{ id: 'pj-alpha', name: 'Alpha', packages: [] } as unknown as Project],
  });
  vi.mocked(api.getProject).mockResolvedValue(CREATED as never);
  vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
  vi.mocked(api.listGezels).mockResolvedValue({ gezels: [] });
  vi.mocked(api.listCatalogItems).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.listProjectWorkspace).mockResolvedValue({ files: [] } as never);
  vi.mocked(api.listProjectArtifacts).mockResolvedValue({ files: [] } as never);
  render(<ProjectsView />);
  fireEvent.click(await screen.findByRole('button', { name: /new project/i }));
  fireEvent.click(await screen.findByRole('button', { name: 'finish creating' }));
  await chooseSection('Settings');

  const folder = await screen.findByLabelText('Folder', { selector: 'input' });
  const repository = screen.getByLabelText('GitHub repository');
  expect(folder).toHaveValue('D:\\work\\atlas');
  expect(repository).toHaveValue('https://github.com/example/atlas');
  fireEvent.blur(folder);
  fireEvent.blur(repository);

  expect(api.setProjectWorkingDir).not.toHaveBeenCalled();
  expect(api.updateProject).not.toHaveBeenCalled();
});
