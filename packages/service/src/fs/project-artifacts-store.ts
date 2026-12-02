import type { Stats } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ProjectFileEntry } from '@bendyline/gezel';
import {
  CONNECTOR_BOOKKEEPING_FILE_NAMES,
  artifactSegments,
  isReservedDiffpackArtifactPath,
  isReservedPromptDraftArtifactPath,
  isReservedShadowArtifactPath,
  isReservedTabularArtifactPath,
  isTaskInputArtifactPath,
  looksLikeWindowsShortName,
  touchesReservedDiffpackArtifactPath,
  touchesTaskInputArtifactPath,
} from '@bendyline/gezel';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import {
  assertNoTemplatePlaceholderPath,
  realpathNearest,
  safeJoin,
} from '@bendyline/gezel-inference/internal/fs/safe-paths';
import {
  type ExternalFolders,
  PROJECT_OUTCOME_REVIEW_DIR_NAME,
  PROJECT_PROMPTS_DIR_NAME,
  PROJECT_SHADOW_DIR_NAME,
  PROJECT_TABULAR_DIR_NAME,
  projectArtifactsDir,
} from '@bendyline/gezel/paths';
import { HttpStatusError } from '@bendyline/gezel/runtime';
import { mimeTypeForFilename } from './media-types.js';
import { resolveOwnedMutationPath } from './mutation-path-refusal.js';
import {
  type WalkDirResult,
  listDirEntries,
  safeReadTextFile,
  safeResolveRead,
  safeStatFileSize,
  walkDir,
  walkDirDetailed,
} from './tree.js';

// Artifact drawers routinely contain connector corpora whose record count is
// larger than the generic workspace/prompt walk budget. Keep the generic
// walker conservative while giving project-owned artifacts enough headroom for
// complete corpus and completion-gate enumeration.
const ARTIFACT_WALK_MAX_ENTRIES = 5_000;

export type ProjectArtifactResolveResult =
  | { kind: 'found'; content: string; path: string; fuzzy: boolean }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' };

export type ProjectArtifactSliceResult =
  | {
      kind: 'found';
      content: string;
      path: string;
      fuzzy: boolean;
      linesReturned: number;
      totalLines: number;
      bytesReturned: number;
      totalBytes: number;
      hasMore: boolean;
    }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' };

export type ProjectArtifactGrepResult =
  | {
      kind: 'found';
      matches: Array<{
        lineNumber: number;
        line: string;
        contextBefore?: string[];
        contextAfter?: string[];
      }>;
      totalMatches: number;
      totalLines: number;
      truncated: boolean;
      path: string;
      fuzzy: boolean;
    }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' }
  | { kind: 'invalid-pattern'; error: string };

export interface ProjectArtifactsStoreOptions {
  home: string;
  external?: ExternalFolders;
  touchProject: (projectId: string) => Promise<void>;
}

export interface ArtifactWriteOptions {
  initiatedByGezel?: boolean;
  /** Persist restrictions on the validated destination before any files become visible. */
  classify?: (paths: string[], temporaryPaths: string[]) => Promise<void | (() => Promise<void>)>;
}

/**
 * A change refused because of which reserved part of the drawer its path
 * names. An `HttpStatusError`, so a route that does not list the specific
 * class still answers 403 with the sentence: the diffpack and tabular
 * refusals reached gezels as a bare `internal_error`.
 */
export class ArtifactPathDeniedError extends HttpStatusError {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message, 403, { code });
    this.name = 'ArtifactPathDeniedError';
    this.code = code;
  }
}

export class ConnectorCorpusWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'connector-corpus-readonly' as const;
  constructor() {
    super(
      'The artifacts/data directory contains read-only connector mirrors. Editing or deleting a synced record can cause permanent data loss because its cursor has already advanced.',
      'connector-corpus-readonly',
    );
    this.name = 'ConnectorCorpusWriteDeniedError';
  }
}

/**
 * The drafted tree, the sealed diffs and the proposed deletions and moves of
 * a diffpack are machine-owned: the draft store and the sealer write them
 * straight to disk. A `write_artifact` (or a rename, or a delete) landing
 * here would let a model forge or drop a change it never drafted — the one
 * thing the review surface has to be able to trust. `notes.md` stays writable.
 */
export class DiffpackPathWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'diffpack-readonly' as const;
  constructor() {
    super(
      "A change proposal's files are written by the runtime, not by tools. Use the workspace edit tools while drafting; write your explanation to the pack's notes.md.",
      'diffpack-readonly',
    );
    this.name = 'DiffpackPathWriteDeniedError';
  }
}

/**
 * A gezel named a path segment shaped like a Windows short name. On a volume
 * that keeps them, `DIFFPA~1` opens `diffpacks`, so the name proves nothing
 * about where the write lands.
 */
export class ArtifactShortNamePathDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'short-name' as const;
  constructor(segment: string) {
    super(
      `"${segment}" reads as a Windows short name for another file or folder. Use the full name.`,
      'short-name',
    );
    this.name = 'ArtifactShortNamePathDeniedError';
  }
}

export class ShadowPathWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'shadow-readonly' as const;
  constructor() {
    super(
      'artifacts/shadow/ is the derived shadow-file cache (converted documents, descriptions, transcripts), regenerated automatically by indexing. Write your file elsewhere in artifacts.',
      'shadow-readonly',
    );
    this.name = 'ShadowPathWriteDeniedError';
  }
}

export class TabularPathWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'tabular-readonly' as const;
  constructor() {
    super(
      'artifacts/tabular/ holds tables derived from workspace spreadsheets and data files, rebuilt automatically whenever the source file changes. Anything written there would be overwritten. Write your file elsewhere in artifacts.',
      'tabular-readonly',
    );
    this.name = 'TabularPathWriteDeniedError';
  }
}

/**
 * `artifacts/prompts/` holds the messages the user is still writing. Reading
 * one is fine and often useful; editing, moving, or deleting it is not
 * something a gezel gets to do to a person's unsent words.
 *
 * Gezel-conditional, unlike the shadow and tabular guards: the composer
 * itself writes `message_files/` through the ordinary artifact routes, so an
 * unconditional denial would block the user's own uploads.
 */
export class PromptDraftPathWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'prompt-drafts-readonly' as const;
  constructor() {
    super(
      "artifacts/prompts/ holds the user's chat prompt drafts. You can read them, but only the person writing one may change it. Write your file elsewhere in artifacts.",
      'prompt-drafts-readonly',
    );
    this.name = 'PromptDraftPathWriteDeniedError';
  }
}

/**
 * `artifacts/tasks/<num>/inputs/` holds the files a run was launched to work
 * on. A gezel reads them; it does not get to rewrite its own source — a run
 * that edits its input can make any gate pass. Gezel-conditional, like the
 * prompt-draft guard: the person who supplied the files may still change them.
 */
export class TaskInputPathWriteDeniedError extends ArtifactPathDeniedError {
  override readonly code = 'task-inputs-readonly' as const;
  constructor() {
    super(
      "This folder holds the task's input files, which are read-only to gezels. Read them where they are and write your results elsewhere in the task folder.",
      'task-inputs-readonly',
    );
    this.name = 'TaskInputPathWriteDeniedError';
  }
}

export class ArtifactPathNotFoundError extends Error {
  readonly code = 'artifact-not-found' as const;
  constructor(path: string) {
    super(`artifact not found: ${path}`);
    this.name = 'ArtifactPathNotFoundError';
  }
}

export class ArtifactPathExistsError extends Error {
  readonly code = 'artifact-exists' as const;
  constructor(path: string) {
    super(`an artifact already exists at ${path}`);
    this.name = 'ArtifactPathExistsError';
  }
}

/**
 * A path that names the drawer itself. `.`, `./`, and `notes/..` all collapse
 * to zero segments, which slipped past every per-subtree guard and handed
 * `rm -rf` the drawer root: task inputs, prompt drafts, change proposals and
 * connector corpora, gone in one call.
 */
export class ArtifactRootDeniedError extends Error {
  readonly code = 'artifact-root' as const;
  constructor(action: 'deleted' | 'renamed' | 'replaced') {
    super(`the artifacts folder itself cannot be ${action}; name a file or folder inside it`);
    this.name = 'ArtifactRootDeniedError';
  }
}

/** True when an artifacts-relative path names the drawer root, however it is spelled. */
function namesArtifactsRoot(base: string, cleaned: string, full: string | null): boolean {
  return (
    artifactSegments(cleaned).length === 0 || (full !== null && resolve(full) === resolve(base))
  );
}

/**
 * Owns the project-level artifacts tree.
 *
 * Store remains the public facade for callers. Keeping the artifact-specific
 * fuzzy lookup, slicing, grep, and write-touch behavior here stops Store from
 * absorbing another complete file-browser implementation.
 */
export class ProjectArtifactsStore {
  private readonly home: string;
  private readonly external?: ExternalFolders;
  private readonly touchProject: (projectId: string) => Promise<void>;

  constructor(opts: ProjectArtifactsStoreOptions) {
    this.home = opts.home;
    this.external = opts.external;
    this.touchProject = opts.touchProject;
  }

  projectArtifactsDir(id: string): string {
    return projectArtifactsDir(this.home, id, this.external);
  }

  async listProjectArtifacts(
    id: string,
    subpath = '',
    opts?: { includeHidden?: boolean },
  ): Promise<ProjectFileEntry[]> {
    const entries = await listDirEntries(this.projectArtifactsDir(id), subpath, {
      includeHidden: opts?.includeHidden === true,
    });
    // The reserved derived caches stay out of listings (they would drown real
    // artifacts); explicit-path reads under them still work. `includeHidden`
    // is the user asking to see them anyway.
    if (subpath !== '' || opts?.includeHidden) return entries;
    return entries.filter((e) => !(e.isDirectory && RESERVED_ROOT_SKIP.has(e.name)));
  }

  async listProjectArtifactsRecursive(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string },
  ): Promise<ProjectFileEntry[]> {
    return (await this.listProjectArtifactsRecursiveDetailed(id, opts)).entries;
  }

  /**
   * Recursive artifact walk, optionally rooted at `subpath`.
   *
   * `subpath` is not a post-filter: the walk starts inside the subtree, so a
   * caller asking for one connector corpus is not competing with the rest of
   * the drawer for the walker's entry budget. Filtering a root-rooted walk
   * instead would return a truncated slice of a truncated listing — which is
   * how a 509-file PR corpus came back as 485 entries under a drawer-wide cap
   * and a scoped request silently looked complete. Entry paths stay relative
   * to the artifacts root either way, so every result is directly readable.
   */
  async listProjectArtifactsRecursiveDetailed(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string },
  ): Promise<WalkDirResult> {
    const root = this.projectArtifactsDir(id);
    const subpath = normalizeArtifactPath(opts?.subpath ?? '').replace(/\/+$/, '');
    const base = subpath === '' ? root : safeJoin(root, subpath);
    if (base === null) return { entries: [], truncated: false };
    const walked = await walkDirDetailed(base, {
      maxEntries: ARTIFACT_WALK_MAX_ENTRIES,
      ...(opts?.withStats ? { withStats: true } : {}),
      ...(opts?.includeHidden ? { includeHidden: true } : {}),
      // The reserved shadow cache only exists at the drawer root; scoping the
      // walk into a subtree makes a same-named folder there an ordinary one.
      ...(subpath === '' ? { skipRootDirs: RESERVED_ROOT_SKIP } : {}),
    });
    if (subpath === '') return walked;
    return {
      ...walked,
      entries: walked.entries.map((entry) => ({ ...entry, path: `${subpath}/${entry.path}` })),
    };
  }

  async readProjectArtifact(id: string, filePath: string): Promise<string | null> {
    return safeReadTextFile(this.projectArtifactsDir(id), filePath);
  }

  /** On-disk byte size of an artifact, or null when it is not a readable file. */
  async projectArtifactSize(id: string, filePath: string): Promise<number | null> {
    return safeStatFileSize(this.projectArtifactsDir(id), filePath);
  }

  /** The artifact twin of `Store.statProjectWorkspacePath`, behind the same fence. */
  async statProjectArtifactPath(
    id: string,
    filePath: string,
  ): Promise<{ kind: 'file' | 'dir' | 'missing'; size?: number; mtime?: string }> {
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned) return { kind: 'missing' };
    const full = await safeResolveRead(this.projectArtifactsDir(id), cleaned);
    if (!full) return { kind: 'missing' };
    try {
      const s = await stat(full);
      if (s.isDirectory()) return { kind: 'dir', mtime: s.mtime.toISOString() };
      if (s.isFile()) return { kind: 'file', size: s.size, mtime: s.mtime.toISOString() };
      return { kind: 'missing' };
    } catch {
      return { kind: 'missing' };
    }
  }

  /** The file {@link readProjectArtifactBinary} would open, or null when it would refuse. */
  async resolveProjectArtifactReadPath(id: string, filePath: string): Promise<string | null> {
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned) return null;
    return safeResolveRead(this.projectArtifactsDir(id), cleaned);
  }

  async readProjectArtifactBinary(
    id: string,
    filePath: string,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned) return null;
    const full = await this.resolveProjectArtifactReadPath(id, filePath);
    if (!full) return null;
    try {
      const data = await readFile(full);
      return { data, mimeType: mimeTypeForFilename(cleaned) };
    } catch {
      return null;
    }
  }

  async resolveProjectArtifact(
    id: string,
    filePath: string,
  ): Promise<ProjectArtifactResolveResult> {
    const base = this.projectArtifactsDir(id);
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned) return { kind: 'missing' };
    const exact = await safeReadTextFile(base, cleaned);
    if (exact !== null) {
      return { kind: 'found', content: exact, path: cleaned, fuzzy: false };
    }
    // A path with directory segments is an exact claim. Falling back to a
    // drawer-wide basename match can silently cross task/run boundaries —
    // `tasks/11/pr-review/batches.json` must never resolve to the only other
    // `batches.json` under `tasks/6/`. Bare filenames keep the convenience
    // fallback below. A redundant leading `artifacts/` has already been
    // stripped by normalizeArtifactPath, so the legacy nested-artifact rescue
    // still reaches this branch as a bare filename.
    if (cleaned.includes('/')) return { kind: 'missing' };
    const targetBase = cleaned.split('/').pop()?.toLowerCase() ?? '';
    if (!targetBase) return { kind: 'missing' };
    // Shadow twins must not hijack fuzzy basename lookups — a converted
    // `architecture.md` would otherwise shadow the artifact the model meant.
    const all = await walkDir(base, { skipRootDirs: RESERVED_ROOT_SKIP });
    const matches = all.filter((e) => !e.isDirectory && e.name.toLowerCase() === targetBase);
    if (matches.length === 1) {
      const hit = matches[0]!;
      const content = await safeReadTextFile(base, hit.path);
      if (content === null) return { kind: 'missing' };
      return { kind: 'found', content, path: hit.path, fuzzy: true };
    }
    if (matches.length > 1) {
      return { kind: 'ambiguous', candidates: matches.map((m) => m.path) };
    }
    return { kind: 'missing' };
  }

  async readProjectArtifactSlice(
    id: string,
    filePath: string,
    opts?: {
      lines?: { start: number; count: number };
      head?: number;
      tail?: number;
    },
  ): Promise<ProjectArtifactSliceResult> {
    const resolved = await this.resolveProjectArtifact(id, filePath);
    if (resolved.kind !== 'found') return resolved;
    const full = resolved.content;
    // Single normalize-then-split pass. We compute totalLines once;
    // if the model paginates, each call repeats this work, but at
    // realistic artifact sizes (single-digit MB) the cost is
    // sub-millisecond. Optimize when we see real >10 MB artifacts.
    const allLines = full.split('\n');
    const totalLines = allLines.length;
    const totalBytes = full.length;

    let sliceContent = full;
    let linesReturned = totalLines;
    let hasMore = false;

    if (opts?.lines) {
      const { start, count } = opts.lines;
      // 1-indexed start, inclusive. Clamp to the file's line range.
      const startIdx = Math.max(1, Math.floor(start)) - 1;
      const endIdx = Math.min(totalLines, startIdx + Math.max(0, Math.floor(count)));
      const slice = allLines.slice(startIdx, endIdx);
      sliceContent = slice.join('\n');
      linesReturned = slice.length;
      hasMore = endIdx < totalLines || startIdx > 0;
    } else if (typeof opts?.head === 'number') {
      const n = Math.max(0, Math.floor(opts.head));
      const slice = allLines.slice(0, n);
      sliceContent = slice.join('\n');
      linesReturned = slice.length;
      hasMore = n < totalLines;
    } else if (typeof opts?.tail === 'number') {
      const n = Math.max(0, Math.floor(opts.tail));
      const startIdx = Math.max(0, totalLines - n);
      const slice = allLines.slice(startIdx);
      sliceContent = slice.join('\n');
      linesReturned = slice.length;
      hasMore = startIdx > 0;
    }

    return {
      kind: 'found',
      content: sliceContent,
      path: resolved.path,
      fuzzy: resolved.fuzzy,
      linesReturned,
      totalLines,
      bytesReturned: sliceContent.length,
      totalBytes,
      hasMore,
    };
  }

  async grepProjectArtifact(
    id: string,
    filePath: string,
    opts: {
      pattern: string;
      caseInsensitive?: boolean;
      contextLines?: number;
      maxMatches?: number;
    },
  ): Promise<ProjectArtifactGrepResult> {
    const resolved = await this.resolveProjectArtifact(id, filePath);
    if (resolved.kind !== 'found') return resolved;
    const flags = opts.caseInsensitive === false ? '' : 'i';
    let re: RegExp;
    try {
      re = new RegExp(opts.pattern, flags);
    } catch (err) {
      return { kind: 'invalid-pattern', error: err instanceof Error ? err.message : String(err) };
    }
    const lines = resolved.content.split('\n');
    const totalLines = lines.length;
    const contextLines = Math.max(0, Math.min(10, opts.contextLines ?? 0));
    const maxMatches = Math.max(1, Math.min(100, opts.maxMatches ?? 20));
    const matches: Array<{
      lineNumber: number;
      line: string;
      contextBefore?: string[];
      contextAfter?: string[];
    }> = [];
    let totalMatches = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!re.test(line)) continue;
      totalMatches += 1;
      if (matches.length >= maxMatches) continue;
      const entry: {
        lineNumber: number;
        line: string;
        contextBefore?: string[];
        contextAfter?: string[];
      } = {
        lineNumber: i + 1,
        line,
      };
      if (contextLines > 0) {
        entry.contextBefore = lines.slice(Math.max(0, i - contextLines), i);
        entry.contextAfter = lines.slice(i + 1, Math.min(lines.length, i + 1 + contextLines));
      }
      matches.push(entry);
    }
    return {
      kind: 'found',
      matches,
      totalMatches,
      totalLines,
      truncated: totalMatches > matches.length,
      path: resolved.path,
      fuzzy: resolved.fuzzy,
    };
  }

  async writeProjectArtifact(
    id: string,
    filePath: string,
    content: string,
    opts?: ArtifactWriteOptions,
  ): Promise<void> {
    await this.writeArtifact(id, filePath, content, opts);
  }

  async writeProjectArtifactBinary(
    id: string,
    filePath: string,
    data: Buffer,
    options?: ArtifactWriteOptions & { createOnly?: boolean },
  ): Promise<string> {
    return this.writeArtifact(id, filePath, data, options);
  }

  private async writeArtifact(
    id: string,
    filePath: string,
    data: string | Buffer,
    options?: ArtifactWriteOptions & { createOnly?: boolean },
  ): Promise<string> {
    const base = this.projectArtifactsDir(id);
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned) throw new Error('empty artifact path');
    assertNoTemplatePlaceholderPath(cleaned);
    const { full, onDisk } = await guardArtifactMutation(
      base,
      cleaned,
      'write',
      options?.initiatedByGezel,
    );
    const paths = onDisk && onDisk !== cleaned ? [cleaned, onDisk] : [cleaned];
    await mkdir(dirname(full), { recursive: true });
    await writeFileAtomic(full, data, {
      noReplace: options?.createOnly,
      beforeWrite: async (tmp) => {
        const suffix = tmp.slice(full.length);
        return options?.classify?.(
          paths,
          paths.map((p) => p + suffix),
        );
      },
    });
    await this.touchProject(id);
    return cleaned;
  }

  async deleteProjectArtifact(
    id: string,
    filePath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<void> {
    const base = this.projectArtifactsDir(id);
    const cleaned = normalizeArtifactPath(filePath);
    if (!cleaned || namesArtifactsRoot(base, cleaned, null)) {
      throw new ArtifactRootDeniedError('deleted');
    }
    const { full } = await guardArtifactMutation(base, cleaned, 'delete', opts?.initiatedByGezel);
    if (namesArtifactsRoot(base, cleaned, full)) throw new ArtifactRootDeniedError('deleted');
    await rm(full, { recursive: true, force: true });
    await this.touchProject(id);
  }

  async createProjectArtifactFolder(
    id: string,
    folderPath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<string> {
    const base = this.projectArtifactsDir(id);
    const cleaned = normalizeArtifactPath(folderPath);
    if (!cleaned) throw new Error('empty artifact path');
    assertNoTemplatePlaceholderPath(cleaned);
    const { full } = await guardArtifactMutation(base, cleaned, 'mkdir', opts?.initiatedByGezel);
    await mkdir(full, { recursive: true });
    await this.touchProject(id);
    return cleaned;
  }

  /**
   * Move/rename within the artifacts drawer. Same refusals as the documents
   * library — the drawer root, a folder into its own subtree, and overwriting
   * an existing path — so a rename can never silently destroy an artifact.
   * Both ends answer to the same reserved-subtree rules as a write and a
   * delete: a rename is a delete at one path and a write at the other.
   */
  async renameProjectArtifactPath(
    id: string,
    fromPath: string,
    toPath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<{ fromPath: string; toPath: string }> {
    const base = this.projectArtifactsDir(id);
    const from = normalizeArtifactPath(fromPath);
    const to = normalizeArtifactPath(toPath);
    if (!from || namesArtifactsRoot(base, from, null)) throw new ArtifactRootDeniedError('renamed');
    if (!to || namesArtifactsRoot(base, to, null)) throw new ArtifactRootDeniedError('replaced');
    assertNoTemplatePlaceholderPath(to);
    const { full: fromFull } = await guardArtifactMutation(
      base,
      from,
      'move-from',
      opts?.initiatedByGezel,
    );
    const { full: toFull } = await guardArtifactMutation(
      base,
      to,
      'move-to',
      opts?.initiatedByGezel,
    );
    if (namesArtifactsRoot(base, from, fromFull)) throw new ArtifactRootDeniedError('renamed');
    if (namesArtifactsRoot(base, to, toFull)) throw new ArtifactRootDeniedError('replaced');
    if (fromFull === toFull) return { fromPath: from, toPath: to };

    let sourceStat: Stats;
    try {
      sourceStat = await stat(fromFull);
    } catch {
      throw new ArtifactPathNotFoundError(from);
    }
    if (await pathExists(toFull)) throw new ArtifactPathExistsError(to);
    if (sourceStat.isDirectory()) {
      const relativeTarget = relative(fromFull, toFull);
      if (relativeTarget && !relativeTarget.startsWith('..') && !isAbsolute(relativeTarget)) {
        throw new Error('a folder cannot be moved inside itself');
      }
    }
    await mkdir(dirname(toFull), { recursive: true });
    await rename(fromFull, toFull);
    await this.touchProject(id);
    return { fromPath: from, toPath: to };
  }
}

function resolveArtifactMutationPath(base: string, cleaned: string): Promise<string> {
  return resolveOwnedMutationPath(base, cleaned, "this project's artifacts");
}

/** A change to one artifacts path; a rename is a `move-from` and a `move-to`. */
type ArtifactMutation = 'write' | 'mkdir' | 'delete' | 'move-from' | 'move-to';

/**
 * The refusal for changing `path`, or null. One table for every mutation, so
 * a reserved subtree cannot be guarded on writes and missed on renames: the
 * rename route had no diffpack or connector-corpus rule, so a gezel could
 * move a forged `files/` folder into a sealed proposal.
 */
function artifactMutationDenial(
  path: string,
  mutation: ArtifactMutation,
  byGezel: boolean,
): Error | null {
  // Moving or deleting a folder carries its tree away; moving one in puts its
  // tree there. Writes and mkdirs only create what they name.
  const carriesTree = mutation === 'delete' || mutation === 'move-from' || mutation === 'move-to';
  // A deleted or moved record is never fetched again — the cursor is past it.
  if (byGezel && isProtectedConnectorCorpusPath(path)) return new ConnectorCorpusWriteDeniedError();
  // Unconditional (unlike the gezel-only rules): the derived caches' only
  // writers bypass this store, so a change arriving here is a mistake.
  // Deleting a cache is harmless; it is rebuilt.
  if (mutation !== 'delete') {
    if (isReservedShadowArtifactPath(path)) return new ShadowPathWriteDeniedError();
    if (isReservedTabularArtifactPath(path)) return new TabularPathWriteDeniedError();
  }
  const diffpack = carriesTree
    ? touchesReservedDiffpackArtifactPath(path)
    : isReservedDiffpackArtifactPath(path);
  // The person may delete a proposal from the drawer; nobody edits one.
  if (diffpack && (mutation !== 'delete' || byGezel)) return new DiffpackPathWriteDeniedError();
  if (byGezel && isReservedPromptDraftArtifactPath(path)) {
    return new PromptDraftPathWriteDeniedError();
  }
  const taskInput = carriesTree
    ? touchesTaskInputArtifactPath(path)
    : isTaskInputArtifactPath(path);
  if (byGezel && taskInput) return new TaskInputPathWriteDeniedError();
  return null;
}

/**
 * Refuse a mutation of `cleaned` by every reserved-subtree rule, then resolve
 * it. The rules run on the name given and again on the name the filesystem
 * knows: on an NTFS volume that keeps 8.3 short names (the system drive, and
 * so `~/.gezel`, by default) `DIFFPA~1/12/files/01.diff` opens
 * `diffpacks/12/files/01.diff` while every predicate saw a folder called
 * `DIFFPA~1`, and `_META~1.JSO` reached a corpus's `_meta.json`. Native
 * `realpath` answers with the long names, and judges a link inside the drawer
 * by where it lands. A gezel's short-name-shaped segment is refused outright,
 * for volumes where `realpath` keeps the spelling it was given.
 */
async function guardArtifactMutation(
  base: string,
  cleaned: string,
  mutation: ArtifactMutation,
  initiatedByGezel = false,
): Promise<{ full: string; onDisk: string | null }> {
  if (initiatedByGezel) {
    const alias = cleaned.split(/[\\/]+/).find(looksLikeWindowsShortName);
    if (alias) throw new ArtifactShortNamePathDeniedError(alias);
  }
  const named = artifactMutationDenial(cleaned, mutation, initiatedByGezel);
  if (named) throw named;
  const full = await resolveArtifactMutationPath(base, cleaned);
  const onDisk = await onDiskArtifactPath(base, full);
  if (onDisk !== null && onDisk !== cleaned) {
    const real = artifactMutationDenial(onDisk, mutation, initiatedByGezel);
    if (real) throw real;
  }
  return { full, onDisk };
}

/**
 * The artifacts-relative path of `full` as the filesystem spells it — long
 * names, real case, links followed — or null when it does not resolve inside
 * the drawer. A path that does not exist yet keeps its missing tail as given.
 */
async function onDiskArtifactPath(base: string, full: string): Promise<string | null> {
  const [realBase, realTarget] = await Promise.all([realpathNearest(base), realpathNearest(full)]);
  if (!realBase || !realTarget) return null;
  const rel = relative(realBase, realTarget);
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null;
  return rel.split(sep).join('/');
}

async function pathExists(full: string): Promise<boolean> {
  try {
    await stat(full);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reserved roots hidden from default artifact listings and from the fuzzy
 * basename walk. Shadow and tabular are derived caches: surfacing them would
 * spend the walk budget on machine output and let a shadow twin or a Parquet
 * part hijack a bare-filename lookup. Prompts holds the composer's drafts
 * (`draft.json`, `message.md`): the person's own unsent messages, not work
 * the crew made, and a draft's `message.md` must not answer a bare lookup.
 * Outcome-review holds each review's record and a copy of the deliverables
 * from before it: a bare `report.md` must find the report, not that copy.
 * `?hidden=1`, a listing of the subtree itself, and an explicit read still
 * reach all four.
 */
const RESERVED_ROOT_SKIP: ReadonlySet<string> = new Set([
  PROJECT_SHADOW_DIR_NAME,
  PROJECT_TABULAR_DIR_NAME,
  PROJECT_PROMPTS_DIR_NAME,
  PROJECT_OUTCOME_REVIEW_DIR_NAME,
]);

/**
 * Strip leading `./`, `/`, and repeated `artifacts/` prefixes. Defense
 * in depth: the MCP layer already strips these, but direct HTTP callers
 * that pass the full prefix would otherwise create `artifacts/artifacts/`.
 *
 * Exported for the reference routes, which join a caller-supplied path
 * under the artifacts root themselves instead of going through this
 * store — a References-pane path carrying the drawer prefix (models copy
 * it out of craftbook corpus scopes) resolved to `artifacts/artifacts/…`
 * and 404'd on a file that was plainly on disk.
 */
export function normalizeArtifactPath(p: string): string {
  let out = p.replace(/^\.?\/+/, '').trim();
  while (/^artifacts(?:\/+|$)/i.test(out)) out = out.replace(/^artifacts(?:\/+|$)/i, '');
  return out;
}

/**
 * Underscore entries a gezel may still not write: what a person queued for
 * daytime approval (`_outbox`), an action mid-commit (`_sending`), the
 * receipts (`_sent`), and the engine's own bookkeeping. A gezel drafts into
 * `_drafts`; editing a queued action would change what the person approved.
 */
const ENGINE_OWNED_CORPUS_ENTRIES = new Set([
  '_outbox',
  '_sending',
  '_sent',
  ...CONNECTOR_BOOKKEEPING_FILE_NAMES,
]);

function isProtectedConnectorCorpusPath(path: string): boolean {
  const collapsed = artifactSegments(path);
  if (collapsed[0]?.toLowerCase() !== 'data') return false;
  const rest = collapsed.slice(1);
  if (rest.some((segment) => ENGINE_OWNED_CORPUS_ENTRIES.has(segment.toLowerCase()))) return true;
  return !rest.some((segment) => segment.startsWith('_'));
}

/**
 * Why a gezel may not write `path` in the artifacts drawer, or null when it
 * may: the denials `writeProjectArtifact*` apply to a gezel-initiated write,
 * for writers that reach the drawer without this store. DocBlocks'
 * `save_artifact` materializes files itself, so without this check a model
 * could save into a diffpack's draft tree or a connector mirror.
 */
export function gezelArtifactWriteDenial(path: string): string | null {
  const cleaned = normalizeArtifactPath(path);
  if (isProtectedConnectorCorpusPath(cleaned)) return 'connector data under data/ is read-only';
  if (isReservedShadowArtifactPath(cleaned))
    return 'shadow/ holds document copies only gezel makes';
  if (isReservedTabularArtifactPath(cleaned)) return 'tabular/ holds tables only gezel derives';
  if (isReservedDiffpackArtifactPath(cleaned)) {
    return "a change proposal's files are written only by the proposal itself";
  }
  if (isReservedPromptDraftArtifactPath(cleaned)) return "prompts/ holds the person's own drafts";
  if (isTaskInputArtifactPath(cleaned))
    return "a task's inputs/ folder is the source it works from";
  return null;
}

/**
 * {@link gezelArtifactWriteDenial} for a path under the drawer at `base`,
 * judged as the filesystem resolves it too: a Windows short name
 * (`DIFFPA~1`) or a link must not stand in for a reserved folder.
 */
export async function gezelArtifactWriteDenialAt(
  base: string,
  path: string,
): Promise<string | null> {
  const cleaned = normalizeArtifactPath(path);
  const alias = cleaned.split(/[\\/]+/).find(looksLikeWindowsShortName);
  if (alias) return `"${alias}" reads as a Windows short name for another file or folder`;
  const named = gezelArtifactWriteDenial(cleaned);
  if (named) return named;
  const full = safeJoin(base, cleaned);
  if (!full) return null;
  const onDisk = await onDiskArtifactPath(base, full);
  return onDisk !== null && onDisk !== cleaned ? gezelArtifactWriteDenial(onDisk) : null;
}
