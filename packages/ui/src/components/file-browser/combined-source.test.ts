import { describe, expect, it, vi } from 'vitest';
import {
  type FileRoot,
  combinedFileSource,
  resolveRootedPath,
  rootedEntries,
} from './combined-source.js';
import type { FileBrowserSource } from './source.js';

function fakeSource(kind: 'artifacts' | 'workspace', canWrite: boolean): FileBrowserSource {
  return {
    kind,
    title: kind,
    canWrite,
    list: vi.fn(async () => ({ files: [{ name: 'a.md', path: 'a.md', isDirectory: false }] })),
    read: vi.fn(async (path: string) => ({ content: `${kind}:${path}` })),
    fetchBlob: vi.fn(async () => new Blob()),
    write: vi.fn(async () => {}),
    writeBinary: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    mkdir: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
  };
}

function setup(workspaceWritable = false) {
  const artifacts = fakeSource('artifacts', true);
  const workspace = fakeSource('workspace', workspaceWritable);
  const roots: FileRoot[] = [
    { name: 'Artifacts', source: artifacts },
    { name: 'Workspace', source: workspace },
  ];
  return { artifacts, workspace, roots, source: combinedFileSource(roots, { title: 'Files' }) };
}

describe('combined file tree', () => {
  it('puts each root under a folder of its name', () => {
    expect(
      rootedEntries([
        {
          name: 'Artifacts',
          entries: [{ name: 'r.md', path: 'reports/r.md', isDirectory: false }],
        },
        { name: 'Workspace', entries: [] },
      ]).map((entry) => entry.path),
    ).toEqual(['Artifacts', 'Artifacts/reports/r.md', 'Workspace']);
  });

  it('resolves a path to its root, and a root folder to the empty path', () => {
    const { roots } = setup();
    expect(resolveRootedPath(roots, 'Workspace/src/a.ts')).toMatchObject({ path: 'src/a.ts' });
    expect(resolveRootedPath(roots, 'Artifacts')).toMatchObject({ path: '' });
    expect(resolveRootedPath(roots, 'Artifactsx/a')).toBeNull();
  });

  it('sends each call to the source its path belongs to', async () => {
    const { source, artifacts, workspace } = setup(true);
    expect(await source.read('Workspace/src/a.ts')).toEqual({ content: 'workspace:src/a.ts' });
    await source.write('Artifacts/notes/n.md', 'hi');
    expect(artifacts.write).toHaveBeenCalledWith('notes/n.md', 'hi');
    await source.rename?.('Workspace/a.ts', 'Workspace/b.ts');
    expect(workspace.rename).toHaveBeenCalledWith('a.ts', 'b.ts');
  });

  it('refuses changes to a read-only root, a root folder, and moves across roots', async () => {
    const { source, workspace } = setup(false);
    await expect(source.write('Workspace/a.ts', '')).rejects.toThrow('Workspace is read-only.');
    expect(workspace.write).not.toHaveBeenCalled();
    await expect(source.remove('Artifacts')).rejects.toThrow('cannot be deleted');
    await expect(source.rename?.('Artifacts/a.md', 'Workspace/a.md')).rejects.toThrow(
      'Move files within Artifacts.',
    );
    await expect(source.write('notes.md', '')).rejects.toThrow('Choose a folder first');
  });

  it('lists every root and is writable when any root is', async () => {
    const { source } = setup(false);
    expect(source.canWrite).toBe(true);
    const listed = await source.list({ hidden: false });
    expect(listed.files.map((entry) => entry.path)).toEqual([
      'Artifacts',
      'Artifacts/a.md',
      'Workspace',
      'Workspace/a.md',
    ]);
  });

  it('offers a file path only when every root has one', () => {
    const { source, roots } = setup();
    expect(source.locate).toBeUndefined();
    const located = roots.map((root) => ({
      ...root,
      source: { ...root.source, locate: async (path: string) => `/x/${path}` },
    }));
    expect(combinedFileSource(located, { title: 'Files' }).locate).toBeTypeOf('function');
  });
});
