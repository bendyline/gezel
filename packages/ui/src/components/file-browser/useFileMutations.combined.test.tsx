import { GezelApiError } from '@bendyline/gezel-client';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileEntry } from '../FileTree.js';
import { combinedFileSource } from './combined-source.js';
import type { FileBrowserSource } from './source.js';
import { useFileMutations } from './useFileMutations.js';

function fakeSource(
  kind: 'artifacts' | 'documents',
  changeEventPrefix?: string,
): FileBrowserSource {
  return {
    kind,
    title: kind,
    canWrite: true,
    ...(changeEventPrefix ? { changeEventPrefix } : {}),
    list: vi.fn(async () => ({ files: [] })),
    read: vi.fn(async () => ({ content: '' })),
    fetchBlob: vi.fn(async () => new Blob()),
    write: vi.fn(async () => {}),
    writeBinary: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };
}

const file = (path: string): FileEntry => ({ name: path, path, isDirectory: false });

function Harness({ source, entries = [] }: { source: FileBrowserSource; entries?: FileEntry[] }) {
  const mutations = useFileMutations({
    source,
    entries,
    selectedPath: null,
    onSelectPath: () => {},
    refresh: async () => {},
  });
  return (
    <>
      {mutations.dialogs}
      <button type="button" onClick={() => mutations.newFile?.('Shared documents')}>
        new in library
      </button>
      <button type="button" onClick={() => mutations.newFile?.('Artifacts')}>
        new in artifacts
      </button>
      {entries.map((entry) => (
        <button key={entry.path} type="button" onClick={() => mutations.rename?.(entry)}>
          rename {entry.name}
        </button>
      ))}
    </>
  );
}

describe('creating files in a combined tree', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names a document in the library and tells the library it changed', async () => {
    const documents = fakeSource('documents', 'gezel:document');
    const artifacts = fakeSource('artifacts');
    const source = combinedFileSource(
      [
        { name: 'Artifacts', source: artifacts },
        { name: 'Shared documents', source: documents },
      ],
      { title: 'Files' },
    );
    const created = vi.fn();
    window.addEventListener('gezel:document-created', created);
    try {
      render(<Harness source={source} />);
      fireEvent.click(screen.getByRole('button', { name: 'new in library' }));
      expect(await screen.findByText('New document')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mission' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() =>
        expect(documents.write).toHaveBeenCalledWith('mission.md', '', { createOnly: true }),
      );
      expect(created).toHaveBeenCalledOnce();
      expect((created.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ path: 'mission.md' });
    } finally {
      window.removeEventListener('gezel:document-created', created);
    }
  });

  it('keeps a project file named as typed', async () => {
    const documents = fakeSource('documents', 'gezel:document');
    const artifacts = fakeSource('artifacts');
    const source = combinedFileSource(
      [
        { name: 'Artifacts', source: artifacts },
        { name: 'Shared documents', source: documents },
      ],
      { title: 'Files' },
    );
    render(<Harness source={source} />);
    fireEvent.click(screen.getByRole('button', { name: 'new in artifacts' }));
    expect(await screen.findByText('New file')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'main.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(artifacts.write).toHaveBeenCalledWith('main.ts', '', { createOnly: true }),
    );
    expect(documents.write).not.toHaveBeenCalled();
  });
});

describe('a name that is already taken', () => {
  it('keeps the New file dialog open and says so', async () => {
    const source = fakeSource('artifacts');
    vi.mocked(source.write).mockRejectedValue(
      new GezelApiError('Gezel API error 409', 409, { error: 'main.ts already exists' }),
    );
    render(<Harness source={source} />);
    fireEvent.click(screen.getByRole('button', { name: 'new in artifacts' }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'main.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('main.ts already exists');
    expect(screen.getByText('New file')).toBeInTheDocument();
  });

  it('refuses to rename a file onto another one', async () => {
    const source = { ...fakeSource('artifacts'), rename: vi.fn(async () => {}) };
    render(<Harness source={source} entries={[file('draft.ts'), file('main.ts')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'rename draft.ts' }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'main.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
    expect(source.rename).not.toHaveBeenCalled();
  });

  it('shows the reason when the file appeared after the list was loaded', async () => {
    const rename = vi.fn(async () => {
      throw new GezelApiError('Gezel API error 409', 409, { error: 'main.ts already exists' });
    });
    render(
      <Harness source={{ ...fakeSource('artifacts'), rename }} entries={[file('draft.ts')]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'rename draft.ts' }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'main.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('main.ts already exists');
  });
});
