import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FileTree } from './FileTree.js';

const NOTE = { path: 'notes.md', name: 'notes.md', isDirectory: false };

describe('FileTree row actions', () => {
  it('reports pointer and keyboard intent before selection', () => {
    const onIntent = vi.fn();
    render(<FileTree entries={[NOTE]} onSelect={vi.fn()} onIntent={onIntent} />);

    const row = screen.getByRole('button', { name: 'notes.md' }).closest('.tree-row');
    expect(row).not.toBeNull();
    fireEvent.pointerEnter(row!);
    fireEvent.focus(screen.getByRole('button', { name: 'notes.md' }));

    expect(onIntent).toHaveBeenCalledWith(NOTE);
  });

  it('offers Rename and Delete from the three-dots menu', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onRename = vi.fn();
    const onDelete = vi.fn();
    render(
      <FileTree entries={[NOTE]} onSelect={onSelect} onRename={onRename} onDelete={onDelete} />,
    );

    await user.click(screen.getByRole('button', { name: 'Actions for notes.md' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));

    expect(onRename).toHaveBeenCalledWith(NOTE);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers the same actions from the row context menu', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(<FileTree entries={[NOTE]} onSelect={vi.fn()} onRename={vi.fn()} onDelete={onDelete} />);

    const row = screen.getByRole('button', { name: 'notes.md' }).closest('.tree-row');
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row!);
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));

    expect(onDelete).toHaveBeenCalledWith(NOTE);
  });

  it('offers host-defined actions from the row menu', async () => {
    const user = userEvent.setup();
    const allowEditing = vi.fn();
    render(
      <FileTree
        entries={[NOTE]}
        onSelect={vi.fn()}
        actionsForEntry={() => [{ label: 'Allow editing via markdown', onSelect: allowEditing }]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Actions for notes.md' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Allow editing via markdown' }));

    expect(allowEditing).toHaveBeenCalledWith(NOTE);
  });
});

describe('FileTree folder expansion', () => {
  it('does not show an expand/collapse control for an empty folder', () => {
    const emptyFolder = { path: 'drafts', name: 'drafts', isDirectory: true };

    render(<FileTree entries={[emptyFolder]} onSelect={vi.fn()} selectableFolders />);

    expect(screen.getByRole('button', { name: 'drafts' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Expand|Collapse) drafts$/ })).toBeNull();
  });

  it('keeps the expand/collapse control for a folder with content', () => {
    render(
      <FileTree
        entries={[
          { path: 'drafts', name: 'drafts', isDirectory: true },
          { path: 'drafts/notes.md', name: 'notes.md', isDirectory: false },
        ]}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Collapse drafts' })).toBeInTheDocument();
  });
});

describe('FileTree document moves', () => {
  const FOLDER = { path: 'archive', name: 'archive', isDirectory: true };

  it('moves a dragged file when it is dropped on a folder', () => {
    const onMove = vi.fn();
    render(<FileTree entries={[FOLDER, NOTE]} onSelect={vi.fn()} onMove={onMove} />);

    const fileRow = screen.getByRole('button', { name: 'notes.md' }).closest('.tree-row');
    const folderRow = screen.getByRole('button', { name: 'archive' }).closest('.tree-row');
    expect(fileRow).not.toBeNull();
    expect(folderRow).not.toBeNull();
    expect(fileRow).toHaveAttribute('draggable', 'true');
    expect(folderRow).toHaveAttribute('draggable', 'false');

    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: vi.fn(),
    };
    fireEvent.dragStart(fileRow!, { dataTransfer });
    fireEvent.dragEnter(folderRow!, { dataTransfer });
    expect(folderRow).toHaveClass('tree-row-drop-target');
    fireEvent.drop(folderRow!, { dataTransfer });

    expect(dataTransfer.effectAllowed).toBe('move');
    expect(dataTransfer.dropEffect).toBe('move');
    expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-gezel-file-path', 'notes.md');
    expect(onMove).toHaveBeenCalledWith(NOTE, FOLDER);
    expect(folderRow).not.toHaveClass('tree-row-drop-target');
  });

  it('does not offer the current parent as a drop target', () => {
    const nestedNote = { path: 'archive/notes.md', name: 'notes.md', isDirectory: false };
    const onMove = vi.fn();
    render(<FileTree entries={[FOLDER, nestedNote]} onSelect={vi.fn()} onMove={onMove} />);

    const fileRow = screen.getByRole('button', { name: 'notes.md' }).closest('.tree-row');
    const folderRow = screen.getByRole('button', { name: 'archive' }).closest('.tree-row');
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: vi.fn(),
    };
    fireEvent.dragStart(fileRow!, { dataTransfer });
    fireEvent.dragEnter(folderRow!, { dataTransfer });
    fireEvent.drop(folderRow!, { dataTransfer });

    expect(folderRow).not.toHaveClass('tree-row-drop-target');
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe('FileTree file-type icons', () => {
  it.each([
    ['brief.docx', 'fa-file-word'],
    ['deck.pptx', 'fa-file-powerpoint'],
    ['budget.xlsx', 'fa-file-excel'],
    ['report.pdf', 'fa-file-pdf'],
    ['photo.png', 'fa-file-image'],
    ['source.ts', 'fa-file-code'],
    ['notes.md', 'fa-file-lines'],
  ])('uses the Font Awesome %s glyph', (name, iconClass) => {
    render(<FileTree entries={[{ path: name, name, isDirectory: false }]} onSelect={vi.fn()} />);

    expect(screen.getByRole('button', { name }).querySelector('i')).toHaveClass(iconClass);
  });
});

describe('FileTree sortMode', () => {
  const UNORDERED = [
    { path: 'zeta.md', name: 'zeta.md', isDirectory: false, mtimeMs: 100 },
    { path: 'docs', name: 'docs', isDirectory: true },
    { path: 'docs/inner.md', name: 'inner.md', isDirectory: false, mtimeMs: 50 },
    { path: 'alpha.md', name: 'alpha.md', isDirectory: false, mtimeMs: 900 },
  ];

  function rowLabels(): string[] {
    return screen
      .getAllByRole('button')
      .filter((b) => b.classList.contains('tree-label'))
      .map((b) => b.textContent?.trim() ?? '');
  }

  it('defaults to preserving the input order', () => {
    render(<FileTree entries={UNORDERED} onSelect={vi.fn()} />);
    expect(rowLabels()).toEqual(['zeta.md', 'docs', 'inner.md', 'alpha.md']);
  });

  it('alpha mode sorts folders first then files alphabetically', () => {
    render(<FileTree entries={UNORDERED} onSelect={vi.fn()} sortMode="alpha" />);
    expect(rowLabels()).toEqual(['docs', 'inner.md', 'alpha.md', 'zeta.md']);
  });

  it('modified mode sorts files newest-first under alpha folders', () => {
    render(<FileTree entries={UNORDERED} onSelect={vi.fn()} sortMode="modified" />);
    expect(rowLabels()).toEqual(['docs', 'inner.md', 'alpha.md', 'zeta.md']);
  });

  it('modified mode orders sibling files by recency', () => {
    render(
      <FileTree
        entries={[
          { path: 'old.md', name: 'old.md', isDirectory: false, mtimeMs: 1 },
          { path: 'new.md', name: 'new.md', isDirectory: false, mtimeMs: 9 },
        ]}
        onSelect={vi.fn()}
        sortMode="modified"
      />,
    );
    expect(rowLabels()).toEqual(['new.md', 'old.md']);
  });
});

describe('FileTree row status', () => {
  it('renders a host-provided read-only trailing status', () => {
    render(
      <FileTree
        entries={[NOTE]}
        onSelect={vi.fn()}
        trailingForEntry={(entry) => <span aria-label={`Status for ${entry.name}`}>2</span>}
      />,
    );

    expect(screen.getByLabelText('Status for notes.md')).toHaveTextContent('2');
  });
});

describe('FileTree reveal', () => {
  const dir = (path: string) => ({ path, name: path.split('/').pop()!, isDirectory: true });
  const file = (path: string) => ({ path, name: path.split('/').pop()!, isDirectory: false });
  const ENTRIES = [
    dir('data'),
    dir('data/mail-gmail'),
    dir('data/mail-gmail/inbox'),
    file('data/mail-gmail/inbox/001--hello--1a2b3c4d.md'),
    dir('reports'),
    file('reports/weekly.md'),
  ];

  it('opens the folders on the way, marks the folder, and opens it too', () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { rerender } = render(
      <FileTree entries={ENTRIES} onSelect={vi.fn()} defaultExpandedDepth={0} />,
    );
    expect(screen.queryByRole('button', { name: 'inbox' })).toBeNull();

    rerender(
      <FileTree
        entries={ENTRIES}
        onSelect={vi.fn()}
        defaultExpandedDepth={0}
        reveal={{ path: 'data/mail-gmail', requestId: 1 }}
      />,
    );
    const row = screen.getByRole('button', { name: 'mail-gmail' }).closest('.tree-row');
    expect(row?.classList.contains('tree-row-selected')).toBe(true);
    expect(screen.getByRole('button', { name: 'inbox' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'weekly.md' })).toBeNull();
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('FileTree in a combined tree', () => {
  const entries = [
    { name: 'Artifacts', path: 'Artifacts', isDirectory: true },
    { name: 'b.md', path: 'Artifacts/b.md', isDirectory: false },
    { name: 'a.md', path: 'Artifacts/a.md', isDirectory: false },
    { name: 'Workspace', path: 'Workspace', isDirectory: true },
    { name: 'Shared documents', path: 'Shared documents', isDirectory: true },
  ];
  const labels = () =>
    Array.from(document.querySelectorAll('.tree-label')).map((label) => label.textContent);

  it('keeps the top folders in their order and sorts only beneath them', () => {
    render(<FileTree entries={entries} onSelect={vi.fn()} sortMode="alpha" keepRootOrder />);
    expect(labels()).toEqual(['Artifacts', 'a.md', 'b.md', 'Workspace', 'Shared documents']);
  });

  it('offers Rename and Delete only where a row may change', async () => {
    const user = userEvent.setup();
    render(
      <FileTree
        entries={entries}
        onSelect={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        canModify={(entry) => entry.path.includes('/')}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Actions for Artifacts' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions for a.md' }));
    expect(await screen.findByRole('menuitem', { name: 'Rename…' })).toBeInTheDocument();
  });
});
