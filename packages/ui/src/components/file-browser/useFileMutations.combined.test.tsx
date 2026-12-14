import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

function Harness({ source }: { source: FileBrowserSource }) {
  const mutations = useFileMutations({
    source,
    entries: [],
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

      await waitFor(() => expect(documents.write).toHaveBeenCalledWith('mission.md', ''));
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

    await waitFor(() => expect(artifacts.write).toHaveBeenCalledWith('main.ts', ''));
    expect(documents.write).not.toHaveBeenCalled();
  });
});
