import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { isSyncJunkName, isSyncJunkPath } from '@bendyline/gezel/base';
import { isMissingError } from '../fs/missing-error.js';
import { runGit } from '../git/git.js';

/** Directories that are never useful to either workspace index. */
const ALWAYS_SKIP_DIRS = new Set([
  '.git',
  '.gezel',
  'node_modules',
  '.next',
  '.cache',
  '.turbo',
  'dist',
  'build',
  'out',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.DS_Store',
]);

/**
 * Library packages a photo app owns. Reading inside one is reading the app's
 * database and derivatives, not the person's folder, and a change there is
 * the app's to make.
 */
const SKIPPED_PACKAGE_SUFFIXES = ['.photoslibrary', '.photolibrary', '.aplibrary'];

export function isSkippedDir(name: string): boolean {
  if (ALWAYS_SKIP_DIRS.has(name)) return true;
  const lower = name.toLowerCase();
  return SKIPPED_PACKAGE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** Below this, fetching a placeholder costs little, and some filesystems store tiny files with no blocks. */
const PLACEHOLDER_MIN_BYTES = 8 * 1024;

/**
 * Whether a file's bytes live only in the cloud: an iCloud "Optimize Storage"
 * or File Provider dataless file, or a OneDrive Files On-Demand placeholder.
 * They report their full size but allocate nothing on disk (on Windows, libuv
 * derives `blocks` from the allocation size). Reading one downloads it, so
 * the indexer records it by name, size and date only. Stat alone never
 * triggers the download.
 */
export function looksCloudOnly(st: { size: number; blocks?: number }): boolean {
  return st.size > PLACEHOLDER_MIN_BYTES && st.blocks === 0;
}

export interface DiscoveredWorkspaceFile {
  /** Forward-slashed relative path from the requested workspace root. */
  path: string;
  abs: string;
  size: number;
  mtimeMs: number;
  /** The bytes are not on this machine; see {@link looksCloudOnly}. */
  cloudOnly?: true;
}

export interface DiscoveredWorkspaceFiles {
  files: DiscoveredWorkspaceFile[];
  /**
   * True when discovery stopped at `maxFiles`. A capped listing
   * under-represents the tree, so callers that reconcile against it (pruning
   * rows or sweeping derived files for "vanished" sources) must skip that
   * pass — the missing entries are live files past the cap, not deletions.
   */
  capped: boolean;
  /**
   * Files and folders that are there and would not open, relative to the
   * workspace; `''` is the workspace itself, which also counts when it is
   * missing (an unplugged drive is not an emptied folder). A reconciling
   * caller leaves alone what {@link isUnderUnread} says is below one.
   */
  unread: string[];
}

export function isUnderUnread(path: string, unread: readonly string[]): boolean {
  return unread.some((at) => at === '' || path === at || path.startsWith(`${at}/`));
}

export interface DiscoverWorkspaceFilesOptions {
  maxFiles: number;
  /**
   * Budget for the `git ls-files` discovery step. Callers on an interactive
   * path (project-type scan at create time) lower this so a slow repository
   * degrades to the filesystem walk instead of blocking the request.
   */
  gitTimeoutMs?: number;
  /**
   * Extra per-path exclusion, applied to the forward-slashed relative path in
   * both discovery modes. The shared document library uses it to skip
   * outside-in companion twins (a derived markdown view of a document that is
   * itself in the listing) and cloud-sync droppings — content the old
   * documents indexer filtered and a plain workspace walk knows nothing about.
   */
  ignorePath?: (relPath: string) => boolean;
}

/**
 * Enumerate files visible to the workspace indexes.
 *
 * Git workspaces use Git's own tracked + non-ignored-untracked view, which
 * gives us the complete `.gitignore` contract (nested files, negations,
 * `.git/info/exclude`, and global excludes) without maintaining a partial
 * parser. This is also materially faster than walking a multi-gigabyte ignored
 * build/output tree just to decide afterward that none of it was wanted.
 *
 * Plain folders and machines without Git retain the bounded filesystem walk.
 */
export async function discoverWorkspaceFiles(
  workspaceDir: string,
  opts: DiscoverWorkspaceFilesOptions,
): Promise<DiscoveredWorkspaceFiles> {
  const gitListing = await listGitVisiblePaths(
    workspaceDir,
    opts.maxFiles,
    opts.gitTimeoutMs,
    opts.ignorePath,
  );
  if (gitListing) {
    // `capped` comes from the listing, not the stat result — stat can shrink
    // the batch below maxFiles (raced deletions, non-files) without meaning
    // the tree was fully enumerated.
    const unread: string[] = [];
    const files = await statListedFiles(workspaceDir, gitListing.paths, opts.maxFiles, unread);
    return { files, capped: gitListing.capped, unread };
  }

  const out: DiscoveredWorkspaceFile[] = [];
  const unread: string[] = [];
  await walkFilesystem(workspaceDir, workspaceDir, out, opts.maxFiles, unread, opts.ignorePath);
  return { files: out, capped: out.length >= opts.maxFiles, unread };
}

/**
 * Return null when the folder is not a Git worktree (or Git is unavailable),
 * versus an empty listing for a valid empty repository.
 */
async function listGitVisiblePaths(
  workspaceDir: string,
  maxFiles: number,
  timeoutMs = 30_000,
  ignorePath?: (relPath: string) => boolean,
): Promise<{ paths: string[]; capped: boolean } | null> {
  try {
    const { stdout } = await runGit(
      [
        '-c',
        'core.quotepath=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        '.',
      ],
      { cwd: workspaceDir, timeoutMs },
    );
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const raw of stdout.split('\0')) {
      if (!raw) continue;
      const path = raw.replaceAll('\\', '/').replace(/^\.\//, '');
      if (!path || seen.has(path) || containsAlwaysSkippedDir(path) || isSyncJunkPath(path)) {
        continue;
      }
      if (ignorePath?.(path)) continue;
      seen.add(path);
      paths.push(path);
      if (paths.length >= maxFiles) break;
    }
    return { paths, capped: paths.length >= maxFiles };
  } catch {
    return null;
  }
}

async function statListedFiles(
  workspaceDir: string,
  paths: readonly string[],
  maxFiles: number,
  unread: string[],
): Promise<DiscoveredWorkspaceFile[]> {
  const out: DiscoveredWorkspaceFile[] = [];
  // Keep disk parallelism bounded: a 50k-file repository should not enqueue
  // 50k simultaneous stat calls into libuv.
  const batchSize = 64;
  for (let start = 0; start < paths.length && out.length < maxFiles; start += batchSize) {
    const batch = paths.slice(start, start + batchSize);
    const rows = await Promise.all(
      batch.map(async (path): Promise<DiscoveredWorkspaceFile | null> => {
        const abs = join(workspaceDir, ...path.split('/'));
        try {
          const st = await lstat(abs);
          // Match the fallback walk: do not follow symlinks outside the
          // workspace merely because Git tracks the link itself.
          if (!st.isFile()) return null;
          return {
            path,
            abs,
            size: st.size,
            mtimeMs: st.mtimeMs,
            ...(looksCloudOnly(st) ? { cloudOnly: true as const } : {}),
          };
        } catch (err) {
          // A file can disappear between `git ls-files` and lstat.
          if (!isMissingError(err)) unread.push(path);
          return null;
        }
      }),
    );
    for (const row of rows) {
      if (row) out.push(row);
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

async function walkFilesystem(
  root: string,
  dir: string,
  out: DiscoveredWorkspaceFile[],
  maxFiles: number,
  unread: string[],
  ignorePath?: (relPath: string) => boolean,
): Promise<void> {
  if (out.length >= maxFiles) return;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (dir === root || !isMissingError(err)) {
      unread.push(relative(root, dir).replaceAll('\\', '/'));
    }
    return;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (entry.isDirectory() && isSkippedDir(entry.name)) continue;
    // OS and sync droppings (`.DS_Store`, `._IMG_0001.JPEG`, `~$draft.docx`)
    // are never a person's files, and an image extension on one sent it to
    // the vision engine.
    if (isSyncJunkName(entry.name)) continue;
    const abs = join(dir, entry.name);
    const rel = relative(root, abs).replaceAll('\\', '/');
    if (ignorePath?.(rel)) continue;
    if (entry.isDirectory()) {
      await walkFilesystem(root, abs, out, maxFiles, unread, ignorePath);
    } else if (entry.isFile()) {
      try {
        const st = await lstat(abs);
        out.push({
          path: rel,
          abs,
          size: st.size,
          mtimeMs: st.mtimeMs,
          ...(looksCloudOnly(st) ? { cloudOnly: true as const } : {}),
        });
      } catch (err) {
        if (!isMissingError(err)) unread.push(rel);
      }
    }
  }
}

function containsAlwaysSkippedDir(path: string): boolean {
  const parts = path.split('/');
  // The last part is a filename; only directory segments apply here.
  return parts.slice(0, -1).some(isSkippedDir);
}
