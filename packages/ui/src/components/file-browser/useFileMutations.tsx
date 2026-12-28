import {
  type DragEvent as ReactDragEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from 'react';
import { apiErrorMessage } from '../../api-error.js';
import { flushSerializedAutosave } from '../../hooks/useSerializedAutosave.js';
import { ConfirmDialog } from '../ConfirmDialog.js';
import type { FileEntry } from '../FileTree.js';
import { NewPathDialog } from '../NewPathDialog.js';
import {
  importDroppedFiles,
  isMarkdownDocumentPath,
  markdownCompanionDirectory,
  moveFileWithCompanion,
  relinkMovedOutsideInCompanion,
  resolveOutsideInLayout,
  rewriteDocumentCompanionRefs,
} from '../SquisqIntegration/index.js';
import type { FileBrowserSource } from './source.js';

export type DropZoneId = 'tree' | 'detail';

export interface FileMutations {
  /** Rendered by the browser shell; holds the create/rename/delete dialogs. */
  dialogs: ReactNode;
  /** Transient one-line result of the last create/delete/move/import. */
  status: string;
  setStatus: (message: string) => void;
  newFile: ((parentPath?: string) => void) | undefined;
  newFolder: ((prefix?: string) => void) | undefined;
  rename: ((entry: FileEntry) => void) | undefined;
  remove: ((entry: FileEntry) => void) | undefined;
  move: ((entry: FileEntry, destination: FileEntry) => Promise<void>) | undefined;
  activeDropZone: DropZoneId | null;
  /** Spread onto a drop target; `undefined` when the source is read-only. */
  dropZoneProps: (
    zone: DropZoneId,
    destination: string,
  ) => Record<string, unknown> | Record<string, never>;
}

function isFileDrag(event: ReactDragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}

function renameSuffix(entry: FileEntry | null): string | undefined {
  if (!entry || entry.isDirectory) return undefined;
  if (!entry.name.includes('.')) return '.md';
  const markdown = entry.name.match(/\.(md|markdown|mdx)$/i);
  return markdown ? `.${markdown[1]!.toLowerCase()}` : undefined;
}

function containsPath(entries: readonly FileEntry[], path: string): boolean {
  return entries.some((entry) => entry.path === path || entry.path.startsWith(`${path}/`));
}

/**
 * The source a path's changes belong to, and the path there: a combined
 * tree's root, or the tree itself. Change events and naming follow the owner.
 */
function ownerOf(
  source: FileBrowserSource,
  path: string,
): { source: FileBrowserSource; path: string } {
  return source.resolve?.(path) ?? { source, path };
}

function autosaveLanesFor(source: FileBrowserSource, path: string): string[] {
  // A combined tree's editors register lanes under the root's own source.
  const resolved = source.resolve?.(path);
  if (resolved) return resolved.path ? autosaveLanesFor(resolved.source, resolved.path) : [];
  // Mirror of the lane keys the editors register. A rename/delete has to land
  // the in-flight draft first, or the autosave completes afterwards and
  // recreates the file at its old path.
  const lanes =
    source.kind === 'documents'
      ? [`document:${path}`]
      : [`file:${source.kind}:${path}`, `document:${path}`];
  const layout = resolveOutsideInLayout(path);
  if (layout) {
    lanes.push(
      source.kind === 'documents'
        ? `outside-in:documents:${layout.markdownPath}`
        : `outside-in:${source.kind}:${layout.markdownPath}`,
    );
  }
  return lanes;
}

/**
 * Create / rename / delete / move / drop-import for one file tree, with the dialogs
 * and confirmations that go with them.
 *
 * Lives beside the shared browser rather than inside a view so the Documents
 * library, the Artifacts drawer, and a writable Workspace all get the same
 * safety behavior: a rename or move that keeps a rendered document's companion folder
 * in step, a delete that confirms first and flushes any in-flight autosave,
 * and an import that suffixes rather than overwrites.
 */
export function useFileMutations(options: {
  source: FileBrowserSource;
  entries: readonly FileEntry[];
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
  refresh: () => Promise<void>;
}): FileMutations {
  const { source, entries, selectedPath, onSelectPath, refresh } = options;
  // A document library names files for you; a combined tree does where the
  // new file lands in one.
  const isDocumentsAt = (prefix: string) => ownerOf(source, prefix).source.kind === 'documents';
  const [status, setStatus] = useState('');
  const [showNewFile, setShowNewFile] = useState(false);
  const [newFileError, setNewFileError] = useState<string | null>(null);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newPathPrefix, setNewPathPrefix] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [activeDropZone, setActiveDropZone] = useState<DropZoneId | null>(null);

  const writable = source.canWrite;

  const announce = useCallback(
    (prefix: string, path: string) => {
      const owner = ownerOf(source, path);
      if (!owner.source.changeEventPrefix) return;
      window.dispatchEvent(
        new CustomEvent(`${owner.source.changeEventPrefix}-${prefix}`, {
          detail: { path: owner.path },
        }),
      );
    },
    [source],
  );

  const flushOpenDrafts = useCallback(
    async (entry: FileEntry) => {
      if (!selectedPath) return;
      if (selectedPath !== entry.path && !selectedPath.startsWith(`${entry.path}/`)) return;
      for (const lane of autosaveLanesFor(source, selectedPath)) {
        await flushSerializedAutosave(lane);
      }
    },
    [selectedPath, source],
  );

  const confirmDelete = useCallback(async () => {
    const entry = deleteTarget;
    if (!entry) return;
    try {
      await flushOpenDrafts(entry);
      const layout = entry.isDirectory ? null : resolveOutsideInLayout(entry.path);
      const companionDirectory =
        layout?.companionDirectory ??
        (entry.isDirectory ? null : markdownCompanionDirectory(entry.path));
      const hasCompanion = companionDirectory ? containsPath(entries, companionDirectory) : false;
      await source.remove(entry.path);
      if (companionDirectory && hasCompanion) await source.remove(companionDirectory);
      announce('deleted', entry.path);
      if (
        selectedPath &&
        (selectedPath === entry.path || selectedPath.startsWith(`${entry.path}/`))
      ) {
        onSelectPath(null);
      }
      await refresh();
    } catch (err) {
      setStatus(`delete failed: ${(err as Error).message}`);
    } finally {
      setDeleteTarget(null);
    }
  }, [
    announce,
    deleteTarget,
    entries,
    flushOpenDrafts,
    onSelectPath,
    refresh,
    selectedPath,
    source,
  ]);

  const moveEntry = useCallback(
    async (entry: FileEntry, toPath: string) => {
      const renameAt = source.rename;
      if (!renameAt) throw new Error('Moving files is not available here.');
      const oldLayout = entry.isDirectory ? null : resolveOutsideInLayout(entry.path);
      const nextLayout = entry.isDirectory ? null : resolveOutsideInLayout(toPath);
      if (oldLayout && nextLayout?.format !== oldLayout.format) {
        throw new Error(`Keep the .${oldLayout.format} extension when renaming this document.`);
      }
      const oldCompanionDirectory =
        oldLayout?.companionDirectory ??
        (entry.isDirectory ? null : markdownCompanionDirectory(entry.path));
      const nextCompanionDirectory =
        nextLayout?.companionDirectory ??
        (entry.isDirectory ? null : markdownCompanionDirectory(toPath));
      if (
        !entry.isDirectory &&
        isMarkdownDocumentPath(entry.path) &&
        !isMarkdownDocumentPath(toPath)
      ) {
        throw new Error('Keep the Markdown extension when renaming this document.');
      }
      if (entries.some((candidate) => candidate.path === toPath)) {
        throw new Error('A file or folder with that name already exists.');
      }
      if (
        nextCompanionDirectory &&
        entries.some(
          (candidate) =>
            (candidate.path === nextCompanionDirectory ||
              candidate.path.startsWith(`${nextCompanionDirectory}/`)) &&
            !(
              oldCompanionDirectory &&
              (candidate.path === oldCompanionDirectory ||
                candidate.path.startsWith(`${oldCompanionDirectory}/`))
            ),
        )
      ) {
        throw new Error('A document or companion folder with that name already exists.');
      }

      await flushOpenDrafts(entry);
      const hasCompanion = oldCompanionDirectory
        ? containsPath(entries, oldCompanionDirectory)
        : false;
      await moveFileWithCompanion(
        renameAt,
        entry.path,
        toPath,
        hasCompanion && oldCompanionDirectory && nextCompanionDirectory
          ? { from: oldCompanionDirectory, to: nextCompanionDirectory }
          : null,
      );
      // The companion has moved; now relink the document that points into it.
      // Rendered documents keep that source inside the companion, while a
      // regular Markdown document carries the `<stem>_files/` references in
      // the visible file itself.
      if (oldLayout && nextLayout && hasCompanion) {
        const filePaths = entries
          .filter((candidate) => !candidate.isDirectory)
          .map((candidate) => candidate.path);
        await relinkMovedOutsideInCompanion({
          from: oldLayout,
          to: nextLayout,
          filePaths,
          rename: renameAt,
          read: async (path) => (await source.read(path)).content,
          write: source.write,
        });
      } else if (
        hasCompanion &&
        !entry.isDirectory &&
        isMarkdownDocumentPath(entry.path) &&
        isMarkdownDocumentPath(toPath)
      ) {
        const response = await source.read(toPath);
        const relinked = rewriteDocumentCompanionRefs(response.content, entry.path, toPath);
        if (relinked !== response.content) {
          await source.write(toPath, relinked);
        }
      }
      await refresh();

      if (
        selectedPath &&
        (selectedPath === entry.path || selectedPath.startsWith(`${entry.path}/`))
      ) {
        onSelectPath(`${toPath}${selectedPath.slice(entry.path.length)}`);
      }
      const from = ownerOf(source, entry.path);
      if (from.source.changeEventPrefix) {
        window.dispatchEvent(
          new CustomEvent(`${from.source.changeEventPrefix}-renamed`, {
            detail: {
              fromPath: from.path,
              toPath: ownerOf(source, toPath).path,
              isDirectory: entry.isDirectory,
            },
          }),
        );
      }
    },
    [entries, flushOpenDrafts, onSelectPath, refresh, selectedPath, source],
  );

  const confirmRename = useCallback(
    async (newName: string) => {
      const entry = renameTarget;
      if (!entry || !source.rename) return;
      const cleanName = newName.trim();
      if (!cleanName || /[\\/]/.test(cleanName)) {
        setRenameError('Enter a name without slashes.');
        return;
      }
      const slash = entry.path.lastIndexOf('/');
      const parent = slash >= 0 ? entry.path.slice(0, slash + 1) : '';
      const toPath = `${parent}${cleanName}`;
      if (toPath === entry.path) {
        setRenameTarget(null);
        setRenameError(null);
        return;
      }

      try {
        await moveEntry(entry, toPath);
        setRenameTarget(null);
        setRenameError(null);
      } catch (err) {
        setRenameError(apiErrorMessage(err) || 'Rename failed.');
      }
    },
    [moveEntry, renameTarget, source.rename],
  );

  const move = useCallback(
    async (entry: FileEntry, destination: FileEntry) => {
      if (!source.rename || !destination.isDirectory || entry.isDirectory) return;
      const slash = entry.path.lastIndexOf('/');
      const currentParent = slash < 0 ? '' : entry.path.slice(0, slash);
      if (currentParent === destination.path) return;
      const toPath = `${destination.path}/${entry.name}`;
      setStatus(`Moving ${entry.name} to ${destination.path}…`);
      try {
        await moveEntry(entry, toPath);
        setStatus(`Moved ${entry.name} to ${destination.path}.`);
      } catch (err) {
        setStatus(`move failed: ${apiErrorMessage(err) || 'Unknown error.'}`);
      }
    },
    [moveEntry, source.rename],
  );

  const handleCreateFile = useCallback(
    async (path: string) => {
      const clean = path.trim();
      if (!clean) return;
      try {
        await source.write(clean, '', { createOnly: true });
        setShowNewFile(false);
        await refresh();
        onSelectPath(clean);
        announce('created', clean);
      } catch (err) {
        setNewFileError(apiErrorMessage(err));
      }
    },
    [announce, onSelectPath, refresh, source],
  );

  const handleCreateFolder = useCallback(
    async (path: string) => {
      const clean = path.trim();
      const mkdir = source.mkdir;
      if (!clean || !mkdir) return;
      try {
        await mkdir(clean);
        setShowNewFolder(false);
        await refresh();
        announce('created', clean);
      } catch (err) {
        setStatus(`create folder failed: ${(err as Error).message}`);
      }
    },
    [announce, refresh, source],
  );

  const handleDrop = useCallback(
    async (event: ReactDragEvent<HTMLElement>, destination: string) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setActiveDropZone(null);
      const files = Array.from(event.dataTransfer.files);
      if (files.length === 0) return;
      setStatus(`Adding ${files.length === 1 ? files[0]?.name : `${files.length} files`}…`);

      const result = await importDroppedFiles({
        target: {
          writeText: (path, content) => source.write(path, content),
          writeBinary: (path, data, mimeType) => source.writeBinary(path, data, mimeType),
        },
        files,
        destination,
        existingPaths: entries.map((entry) => entry.path),
      });
      if (result.importedPaths.length > 0) {
        await refresh();
        const lastPath = result.importedPaths.at(-1)!;
        onSelectPath(lastPath);
        const owner = ownerOf(source, lastPath);
        if (owner.source.changeEventPrefix) {
          window.dispatchEvent(
            new CustomEvent(`${owner.source.changeEventPrefix}-created`, {
              detail: {
                path: owner.path,
                paths: result.importedPaths.map((path) => ownerOf(source, path).path),
              },
            }),
          );
        }
      }

      const added = result.importedPaths.length;
      const rejected = result.rejected.length;
      if (rejected > 0) {
        const first = result.rejected[0]!;
        setStatus(
          `${added > 0 ? `Added ${added}; ` : ''}couldn't add ${first.name}: ${first.reason}${rejected > 1 ? ` (+${rejected - 1} more)` : ''}`,
        );
      } else {
        setStatus(`Added ${added} ${added === 1 ? 'file' : 'files'}.`);
      }
    },
    [entries, onSelectPath, refresh, source],
  );

  const dropZoneProps = useCallback(
    (zone: DropZoneId, destination: string) => {
      if (!writable) return {};
      return {
        onDragEnterCapture: (event: ReactDragEvent<HTMLElement>) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
          setActiveDropZone(zone);
        },
        onDragOverCapture: (event: ReactDragEvent<HTMLElement>) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
          setActiveDropZone((current) => (current === zone ? current : zone));
        },
        onDragLeaveCapture: (event: ReactDragEvent<HTMLElement>) => {
          if (!isFileDrag(event)) return;
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          setActiveDropZone(null);
        },
        onDropCapture: (event: ReactDragEvent<HTMLElement>) => void handleDrop(event, destination),
      };
    },
    [handleDrop, writable],
  );

  const newIsDocument = isDocumentsAt(newPathPrefix);
  const newFileSuffix = newIsDocument ? '.md' : undefined;
  const dialogs = useMemo(
    () => (
      <>
        <NewPathDialog
          open={showNewFile}
          title={`New ${newIsDocument ? 'document' : 'file'}`}
          placeholder={
            newIsDocument
              ? newPathPrefix
                ? 'e.g. coding'
                : 'e.g. guidelines/coding'
              : 'e.g. notes/report.md'
          }
          submitLabel="Create"
          parentPath={newPathPrefix || undefined}
          fieldLabel={newPathPrefix ? 'Name' : 'Path'}
          // The library is a markdown library, so it names files for you. A
          // project tree holds whatever the work needs — appending `.md` there
          // would turn `main.ts` into `main.ts.md`.
          suffix={newFileSuffix}
          error={newFileError}
          onSubmit={handleCreateFile}
          onCancel={() => setShowNewFile(false)}
        />
        <NewPathDialog
          open={showNewFolder}
          title="New folder"
          placeholder="e.g. guidelines"
          submitLabel="Create"
          initialValue={newPathPrefix}
          onSubmit={handleCreateFolder}
          onCancel={() => setShowNewFolder(false)}
        />
        <NewPathDialog
          open={renameTarget !== null}
          title={renameTarget?.isDirectory ? 'Rename folder' : 'Rename file'}
          fieldLabel="Name"
          placeholder="New name"
          submitLabel="Rename"
          initialValue={renameTarget?.name ?? ''}
          suffix={renameSuffix(renameTarget)}
          error={renameError}
          onSubmit={confirmRename}
          onCancel={() => {
            setRenameTarget(null);
            setRenameError(null);
          }}
        />
        <ConfirmDialog
          open={deleteTarget !== null}
          title={deleteTarget?.isDirectory ? 'Delete folder?' : 'Delete file?'}
          message={
            deleteTarget?.isDirectory
              ? `This will remove "${deleteTarget.path}" and everything inside it. This cannot be undone.`
              : deleteTarget
                ? `"${deleteTarget.path}" will be permanently removed.`
                : ''
          }
          confirmLabel="Delete"
          danger
          onCancel={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      </>
    ),
    [
      confirmDelete,
      confirmRename,
      deleteTarget,
      handleCreateFile,
      handleCreateFolder,
      newFileError,
      newFileSuffix,
      newIsDocument,
      newPathPrefix,
      renameError,
      renameTarget,
      showNewFile,
      showNewFolder,
    ],
  );

  return {
    dialogs,
    status,
    setStatus,
    newFile: writable
      ? (parentPath = '') => {
          setNewPathPrefix(parentPath);
          setNewFileError(null);
          setShowNewFile(true);
        }
      : undefined,
    newFolder:
      writable && source.mkdir
        ? (prefix = '') => {
            setNewPathPrefix(prefix);
            setShowNewFolder(true);
          }
        : undefined,
    rename:
      writable && source.rename
        ? (entry: FileEntry) => {
            setRenameError(null);
            setRenameTarget(entry);
          }
        : undefined,
    remove: writable ? (entry: FileEntry) => setDeleteTarget(entry) : undefined,
    move: writable && source.rename ? move : undefined,
    activeDropZone,
    dropZoneProps,
  };
}
