import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileEntry } from '../../components/FileTree.js';
import { FileBrowserPane } from '../../components/file-browser/index.js';
import { type ProjectFilesTreeInput, useProjectFilesTree } from './useProjectFilesTree.js';

vi.mock('../../components/FileViewModeKeys.js', () => ({
  FileViewModeKeys: () => null,
  FileHiddenKey: () => null,
  FileRevealKey: () => null,
}));

const file = (path: string): FileEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  isDirectory: false,
});

const ROOTS = { artifacts: true, workspace: true, documents: true };
const LISTINGS = {
  artifacts: [file('report.md'), file('data/mail/_meta.json')],
  workspace: [file('main.ts')],
  documents: [file('mission.md')],
};
const NOT_TRUNCATED = { artifacts: false, workspace: false, documents: false };
const NOTHING_OPEN = { file: null, documentPath: null };

function Tree(overrides: Partial<ProjectFilesTreeInput>) {
  const tree = useProjectFilesTree({
    projectId: 'pj',
    roots: ROOTS,
    listings: LISTINGS,
    truncated: NOT_TRUNCATED,
    showHidden: false,
    viewMode: 'tree-alpha',
    canWriteWorkspace: false,
    workspaceIndexFiles: null,
    workspaceIssues: null,
    open: NOTHING_OPEN,
    artifactsReveal: null,
    onOpenFile: () => {},
    onOpenDocument: () => {},
    onCloseFile: () => {},
    onOpenIssueFile: () => {},
    onAllowMarkdownEditing: () => {},
    refresh: async () => {},
    ...overrides,
  });
  return (
    <FileBrowserPane
      {...tree.paneProps}
      onViewModeChange={() => {}}
      showHidden={false}
      onShowHiddenChange={() => {}}
      viewer={null}
    />
  );
}

const labels = () =>
  Array.from(document.querySelectorAll('.tree-label')).map((label) => label.textContent);

describe('the Files tree', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows each place as a top folder, in order, with library documents named without .md', () => {
    render(<Tree />);
    expect(labels()).toEqual([
      'Artifacts',
      'report.md',
      'Workspace',
      'main.ts',
      'Shared documents',
      'mission',
    ]);
    // A connection's bookkeeping waits for "show hidden files".
    expect(screen.queryByText('_meta.json')).toBeNull();
  });

  it('sends a pick to the place it is in, in that place’s own path', async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    const onOpenDocument = vi.fn();
    render(<Tree onOpenFile={onOpenFile} onOpenDocument={onOpenDocument} />);
    await user.click(screen.getByRole('button', { name: 'main.ts' }));
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'main.ts' }),
      'workspace',
    );
    await user.click(screen.getByRole('button', { name: 'mission' }));
    expect(onOpenDocument).toHaveBeenCalledWith('mission.md');
  });

  it('offers changes only where a place may change, and never to a place itself', async () => {
    const user = userEvent.setup();
    render(<Tree />);
    // A read-only workspace: its folder offers no New file, its files no Rename.
    await user.click(screen.getByRole('button', { name: 'Actions for Workspace' }));
    expect(screen.queryByRole('menuitem', { name: 'New file…' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Actions for main.ts' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy file path' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Rename…' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Actions for Artifacts' }));
    expect(await screen.findByRole('menuitem', { name: 'New file…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Rename…' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Actions for mission' }));
    expect(await screen.findByRole('menuitem', { name: 'Rename…' })).toBeInTheDocument();
  });
});
