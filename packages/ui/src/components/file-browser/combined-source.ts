import type { FileEntry } from '../FileTree.js';
import type { FileBrowserSource } from './source.js';

/**
 * One top-level folder of a combined tree: the project's Artifacts drawer,
 * its Workspace folder. Its `name` heads the folder in the tree and is the
 * first segment of every path beneath it.
 */
export interface FileRoot {
  name: string;
  source: FileBrowserSource;
}

/** A combined path, split into the root it belongs to and the path inside it. */
export interface ResolvedFilePath {
  root: FileRoot;
  /** The path inside the root; `''` for the root folder itself. */
  path: string;
}

/** The combined path of `path` inside `root`. */
export function rootedPath(rootName: string, path: string): string {
  return path ? `${rootName}/${path}` : rootName;
}

/** Which root a combined path is under, or null for a path under none of them. */
export function resolveRootedPath(
  roots: readonly FileRoot[],
  path: string,
): ResolvedFilePath | null {
  for (const root of roots) {
    if (path === root.name) return { root, path: '' };
    if (path.startsWith(`${root.name}/`)) return { root, path: path.slice(root.name.length + 1) };
  }
  return null;
}

/** Every root as a folder, with its own entries beneath it. */
export function rootedEntries(
  roots: readonly { name: string; entries: readonly FileEntry[] }[],
): FileEntry[] {
  return roots.flatMap(({ name, entries }) => [
    { name, path: name, isDirectory: true },
    ...entries.map((entry) => ({ ...entry, path: rootedPath(name, entry.path) })),
  ]);
}

/**
 * One tree over several sources: each root's files under a folder of its
 * name. Every call goes to the source a path belongs to, with the root's name
 * taken off. A root folder itself cannot be written, renamed or removed, a
 * rename never crosses roots, and a read-only root refuses every change,
 * whatever the tree offered.
 */
export function combinedFileSource(
  roots: readonly FileRoot[],
  label: { title: string; heading?: string; headingHint?: string },
): FileBrowserSource {
  const inside = (path: string, action: string): ResolvedFilePath => {
    const resolved = resolveRootedPath(roots, path);
    if (!resolved) throw new Error(`Choose a folder first: ${path} is not in any of them.`);
    if (!resolved.path) throw new Error(`${resolved.root.name} itself cannot be ${action}.`);
    return resolved;
  };
  const writable = (path: string, action: string): ResolvedFilePath => {
    const resolved = inside(path, action);
    if (!resolved.root.source.canWrite) throw new Error(`${resolved.root.name} is read-only.`);
    return resolved;
  };
  return {
    kind: 'files',
    title: label.title,
    ...(label.heading ? { heading: label.heading } : {}),
    ...(label.headingHint ? { headingHint: label.headingHint } : {}),
    canWrite: roots.some((root) => root.source.canWrite),
    list: async ({ hidden }) => {
      const listed = await Promise.all(roots.map((root) => root.source.list({ hidden })));
      return {
        files: rootedEntries(
          roots.map((root, index) => ({ name: root.name, entries: listed[index]?.files ?? [] })),
        ),
        truncated: listed.some((result) => result.truncated === true),
      };
    },
    read: async (path) => {
      const { root, path: inner } = inside(path, 'read');
      return root.source.read(inner);
    },
    fetchBlob: async (path) => {
      const { root, path: inner } = inside(path, 'read');
      return root.source.fetchBlob(inner);
    },
    write: async (path, ...rest) => {
      const { root, path: inner } = writable(path, 'written');
      return root.source.write(inner, ...rest);
    },
    writeBinary: async (path, data, contentType) => {
      const { root, path: inner } = writable(path, 'written');
      return root.source.writeBinary(inner, data, contentType);
    },
    remove: async (path) => {
      const { root, path: inner } = writable(path, 'deleted');
      return root.source.remove(inner);
    },
    mkdir: async (path) => {
      const { root, path: inner } = writable(path, 'created');
      if (!root.source.mkdir) throw new Error(`${root.name} has no folders to make.`);
      await root.source.mkdir(inner);
    },
    rename: async (fromPath, toPath) => {
      const from = writable(fromPath, 'renamed');
      const to = inside(toPath, 'replaced');
      if (to.root !== from.root) throw new Error(`Move files within ${from.root.name}.`);
      if (!from.root.source.rename) throw new Error(`${from.root.name} cannot rename files.`);
      await from.root.source.rename(from.path, to.path);
    },
    // "Copy file path" shows only where every root has a path on this computer.
    ...(roots.every((root) => root.source.locate)
      ? {
          locate: async (path: string) => {
            const { root, path: inner } = inside(path, 'located');
            return (await root.source.locate?.(inner)) ?? '';
          },
        }
      : {}),
    resolve: (path) => {
      const resolved = resolveRootedPath(roots, path);
      return resolved ? { source: resolved.root.source, path: resolved.path } : null;
    },
  };
}
