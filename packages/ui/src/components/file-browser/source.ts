import { api } from '../../api.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';
import type { FileEntry } from '../FileTree.js';

/**
 * Which tree a file browser is pointed at. Everything else about the panel —
 * layout, view modes, mutations, previews — is identical across the three, so
 * this discriminator only decides wiring (which endpoints, which editor
 * container), never which features exist. `files` is a project's combined
 * tree (`combinedFileSource`): Artifacts and Workspace as two top folders.
 */
export type FileBrowserKind = 'documents' | 'workspace' | 'artifacts' | 'files';

/**
 * The seam between the shared file browser and the tree it is browsing.
 *
 * Every capability the panel offers is either a method here or absent: an
 * adapter without `mkdir` gets no New folder action, one with `canWrite:
 * false` gets no mutations at all. That keeps the read-only workspace and the
 * fully-writable documents library on one code path instead of two panels
 * that drift.
 */
export interface FileBrowserSource {
  kind: FileBrowserKind;
  /** Short name of the tree, for control labels and messages ("Hide Workspace files"). */
  title: string;
  /**
   * What the pane's header and collapsed rail call this place, when that says
   * more than `title`: "Artifacts drawer", or a folder's own name.
   */
  heading?: string;
  /** Tooltip on the heading: the folder's full path, or what the place is for. */
  headingHint?: string;
  /** Whether mutations are offered at all (workspace honors the write policy). */
  canWrite: boolean;
  list(opts: { hidden: boolean }): Promise<{ files: FileEntry[]; truncated?: boolean }>;
  read(path: string): Promise<{ content: string }>;
  fetchBlob(path: string): Promise<Blob>;
  /** `createOnly` fails when something already has this path, instead of replacing it. */
  write(path: string, content: string, options?: { createOnly?: boolean }): Promise<void>;
  writeBinary(path: string, data: Blob, contentType: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
  rename?(fromPath: string, toPath: string): Promise<void>;
  /** Open the underlying directory in the OS file manager. */
  reveal?(): Promise<void>;
  /** The absolute host path of one file, for "Copy file path". */
  locate?(path: string): Promise<string>;
  /**
   * Custom event dispatched after a mutation so other surfaces (the sidebar's
   * documents tree) can refresh. Sources without listeners omit it.
   */
  changeEventPrefix?: string;
  /**
   * A combined tree's way back to the source a path belongs to, and the path
   * inside it (`''` for a root folder). Absent on a single source.
   */
  resolve?(path: string): { source: FileBrowserSource; path: string } | null;
}

export function documentsFileSource(): FileBrowserSource {
  return {
    kind: 'documents',
    title: 'Documents',
    canWrite: true,
    list: ({ hidden }) => api.listDocuments('', true, { stats: true, hidden }),
    read: (path) => api.readDocument(path),
    fetchBlob: (path) => api.fetchDocumentBlob(path),
    write: async (path, ...rest) => {
      await api.writeDocument(path, ...rest);
    },
    writeBinary: async (path, data, contentType) => {
      await api.writeDocumentBinary(path, data, contentType);
    },
    remove: async (path) => {
      await api.deleteDocument(path);
    },
    mkdir: async (path) => {
      await api.createDocumentFolder(path);
    },
    rename: async (fromPath, toPath) => {
      await api.renameDocument(fromPath, toPath);
    },
    ...(runtimeCapabilities().externalFolders
      ? {
          reveal: async () => {
            await api.revealDocuments();
          },
          locate: async (path: string) => (await api.resolveDocumentFileLocation(path)).path,
        }
      : {}),
    changeEventPrefix: 'gezel:document',
  };
}

export function projectFileSource(
  projectId: string,
  kind: 'workspace' | 'artifacts',
  opts: {
    canWrite: boolean;
    /** The folder a workspace points at: its name heads the pane, its path is the tooltip. */
    folder?: { name: string; path: string };
  },
): FileBrowserSource {
  const workspace = kind === 'workspace';
  return {
    kind,
    title: workspace ? 'Workspace' : 'Artifacts',
    ...(workspace
      ? opts.folder
        ? { heading: opts.folder.name, headingHint: opts.folder.path }
        : {}
      : {
          heading: 'Artifacts drawer',
          headingHint: 'Where Gezel keeps the reports and outputs made for this project.',
        }),
    canWrite: opts.canWrite,
    list: ({ hidden }) =>
      workspace
        ? api.listProjectWorkspace(projectId, '', true, { stats: true, hidden })
        : api.listProjectArtifacts(projectId, '', true, { stats: true, hidden }),
    read: (path) =>
      workspace
        ? api.readProjectWorkspaceFile(projectId, path)
        : api.readProjectArtifact(projectId, path),
    fetchBlob: (path) =>
      workspace
        ? api.fetchProjectWorkspaceBlob(projectId, path)
        : api.fetchProjectArtifactBlob(projectId, path),
    write: async (path, content, options) => {
      if (workspace) await api.writeProjectWorkspaceFile(projectId, { path, content, ...options });
      else await api.writeProjectArtifact(projectId, path, content, options);
    },
    writeBinary: async (path, data, contentType) => {
      if (workspace) await api.writeProjectWorkspaceBinary(projectId, path, data, contentType);
      else await api.writeProjectArtifactBinary(projectId, path, data, contentType);
    },
    remove: async (path) => {
      if (workspace) await api.rmProjectWorkspacePath(projectId, path, { recursive: true });
      else await api.deleteProjectArtifact(projectId, path);
    },
    mkdir: async (path) => {
      if (workspace) await api.mkdirProjectWorkspace(projectId, { path });
      else await api.createProjectArtifactFolder(projectId, path);
    },
    rename: async (fromPath, toPath) => {
      if (workspace) await api.renameProjectWorkspacePath(projectId, { fromPath, toPath });
      else await api.renameProjectArtifactPath(projectId, fromPath, toPath);
    },
    ...(runtimeCapabilities().externalFolders
      ? {
          reveal: async () => {
            await api.revealProject(projectId, kind);
          },
          locate: async (path: string) =>
            (
              await api.resolveReferenceFileLocation(projectId, {
                kind: workspace ? 'workspace' : 'artifact',
                path,
              })
            ).path,
        }
      : {}),
  };
}
