import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import {
  DESKTOP_SEGMENT_RULES,
  findPathRuleViolation,
  isReservedWindowsName,
  unresolvedTemplatePlaceholders,
} from '@bendyline/gezel/base';

export { isReservedWindowsName, unresolvedTemplatePlaceholders };

/**
 * Shared path-safety primitives. Every write or execution inside a
 * user-supplied path (project workspace, artifacts, documents, etc.)
 * funnels through these helpers so the containment rules stay uniform.
 *
 * Three latent bugs that the raw `normalize(join(base, p)).startsWith(base)`
 * pattern we used before had:
 *
 *   1. `/home/foo` matches `/home/foobar` (no separator terminator).
 *   2. Case-sensitive on Windows / macOS default FS, letting
 *      `C:\USERS\FOO\..` slip past.
 *   3. Doesn't resolve symlinks — a model can create a symlink inside
 *      the workspace pointing at `/etc/hosts`, then write through it.
 *
 * `safeJoin` fixes (1) + (2). `realpathContained` fixes (3).
 */

/**
 * Case-insensitive path compare on Windows + macOS (which default to
 * case-preserving-but-case-insensitive filesystems). On Linux, an exact
 * match is required — it's a case-sensitive FS, and being lenient there
 * would weaken the check.
 */
function pathEq(a: string, b: string): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function pathStartsWithDir(candidate: string, base: string): boolean {
  const prefix = directoryPrefix(base);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return candidate.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return candidate.startsWith(prefix);
}

function directoryPrefix(base: string): string {
  return base.endsWith(sep) ? base : base + sep;
}

/**
 * Belt-and-suspenders for the model that echoes an absolute path back
 * into a workspace tool. The standing prompt conceals the workspace's
 * host path, but absolute paths still leak in from git output, error
 * strings, or a user paste — and `safeJoin` refuses every one of them
 * ({@link safeJoin} rejects `isAbsolute`), which historically surfaced as
 * an indistinguishable "missing" and led a security-review gezel to
 * conclude its checkout was gone and confabulate over files it could not
 * see.
 *
 * This normalizes at the workspace boundary, BEFORE the safe primitives:
 *   - a relative path passes through untouched (the common case);
 *   - an absolute path *inside* `base` is rebased to workspace-relative
 *     (equal-to-base collapses to `''`), so the model's naive call just
 *     works — containment is unchanged because the rebased path still
 *     flows through `safeJoin` + `realpathContained` downstream;
 *   - an absolute path *outside* `base` throws an actionable
 *     `PathSafetyError` instead of a silent miss, so the model is told to
 *     use a workspace-relative path and can self-correct.
 *
 * The comparison is lexical (normalized, platform-case-aware) — it never
 * widens access, since the real security enforcement is the downstream
 * realpath containment check. `safeJoin`'s reject-absolute invariant is
 * left intact for defense in depth.
 */
export function intoWorkspaceRelative(base: string, p: string): string {
  if (typeof p !== 'string' || !isAbsolute(p)) return p;
  const normalizedBase = normalize(base);
  const normalizedPath = normalize(p);
  if (pathEq(normalizedPath, normalizedBase)) return '';
  if (pathStartsWithDir(normalizedPath, normalizedBase)) {
    // Slice by prefix length rather than `path.relative`: containment is
    // already proven (case-insensitively on macOS/Windows), and `relative`
    // is case-SENSITIVE on posix, so a differently-cased-but-contained
    // path would wrongly yield a `../` escape. Slicing keeps the tail's
    // real casing.
    return normalizedPath.slice(directoryPrefix(normalizedBase).length);
  }
  throw new PathSafetyError(
    `absolute path outside the workspace: ${p} — pass a path relative to the workspace root`,
    'path-traversal',
  );
}

/**
 * Resolve `relPath` against `base` and return the resulting absolute
 * path ONLY if it stays inside `base`. Returns `null` on any attempt to
 * escape (`..`, absolute paths, Windows drive swaps, etc.).
 *
 * Both the base and the candidate are normalized before comparison, and
 * the containment check requires a trailing separator OR exact match so
 * `/home/foo` does not pass for `/home/foobar`. Case comparison follows
 * the platform FS convention.
 */
export function safeJoin(base: string, relPath: string): string | null {
  if (typeof relPath !== 'string') return null;
  // Apply Windows' dangerous-name rules on every platform. Workspaces and
  // archives are routinely moved between OSes; allowing ADS syntax, device
  // names, or normalization-ambiguous trailing dots elsewhere creates files
  // that become unsafe as soon as the project reaches Windows.
  if (hasUnsafePortableSegment(relPath)) return null;
  if (isAbsolute(relPath)) return null;
  const normalizedBase = normalize(base);
  const candidate = normalize(join(normalizedBase, relPath));
  if (pathEq(candidate, normalizedBase)) return candidate;
  if (pathStartsWithDir(candidate, normalizedBase)) return candidate;
  return null;
}

/**
 * After `safeJoin` returns a logically-contained path, still verify
 * with `realpath` that any symlinks along the way don't escape. The
 * target file itself might not exist yet (writes), so we realpath the
 * nearest existing ancestor.
 *
 * Returns true if the real path is inside the real base, false
 * otherwise. The caller should treat false as "refuse the op."
 */
export async function realpathContained(
  base: string,
  fullPath: string,
  opts?: { allowMissingBase?: boolean },
): Promise<boolean> {
  const realBase = opts?.allowMissingBase ? await realpathNearest(base) : await realpathSafe(base);
  if (!realBase) return false;
  const realTarget = await realpathNearest(fullPath);
  if (!realTarget) return false;
  if (pathEq(realTarget, realBase)) return true;
  return pathStartsWithDir(realTarget, realBase);
}

/** Mutation roots can be created lazily, but their existing ancestors must still contain the write. */
export async function resolveMutationPath(base: string, relPath: string): Promise<string> {
  const full = safeJoin(base, relPath);
  if (!full) throw new PathSafetyError('path traversal blocked', 'path-traversal');
  if (pathEq(full, normalize(base))) {
    throw new PathSafetyError('the root folder cannot be mutated', 'empty-path');
  }
  if (!(await realpathContained(base, full, { allowMissingBase: true }))) {
    throw new PathSafetyError(`symlink escape detected for ${relPath}`, 'symlink-escape');
  }
  return full;
}

/**
 * Is `target` the same directory as `root`, or somewhere beneath it?
 *
 * The purely lexical companion to {@link realpathContained}, for callers
 * that have already resolved symlinks or are only classifying a path rather
 * than guarding a write. Both arguments are resolved first, and the compare
 * respects the platform's case rules — on macOS and Windows, `~/.gezel` and
 * `~/.Gezel` are one directory, and treating them as different silently
 * misfiles content as living outside the home folder.
 *
 * A path that merely shares a string prefix (`<home>-backup`) is not inside.
 */
export function isPathInside(target: string, root: string): boolean {
  const resolvedTarget = resolve(target);
  const resolvedRoot = resolve(root);
  if (pathEq(resolvedTarget, resolvedRoot)) return true;
  return pathStartsWithDir(resolvedTarget, resolvedRoot);
}

async function realpathSafe(p: string): Promise<string | null> {
  try {
    return normalize(await realpath(p));
  } catch {
    return null;
  }
}

/**
 * `realpath` the given path if it exists, else walk up to the nearest
 * existing ancestor and realpath that + append the un-realpath'd tail.
 * This gives us a meaningful symlink-resolved path even for files that
 * don't exist yet (common during `write_file`).
 */
export async function realpathNearest(p: string): Promise<string | null> {
  const direct = await realpathSafe(p);
  if (direct) return direct;
  const parent = dirname(p);
  if (parent === p) return null; // reached root
  const realParent = await realpathNearest(parent);
  if (!realParent) return null;
  return normalize(join(realParent, basename(p)));
}

/** The desktop's per-segment screen; containment is `safeJoin`'s job. */
function hasUnsafePortableSegment(relPath: string): boolean {
  return findPathRuleViolation(relPath, DESKTOP_SEGMENT_RULES) !== null;
}

export type PathSafetyCode =
  | 'path-traversal'
  | 'symlink-escape'
  | 'reserved-name'
  | 'empty-path'
  | 'template-placeholder'
  | 'git-control'
  | 'agent-settings';

/**
 * Refuse a write whose path still carries an unresolved `{{param}}` token.
 *
 * `step-gate.ts` already refuses to EVALUATE a gate holding one, because a
 * literal `{{…}}` handed to a path resolver can never match. Nothing refused
 * the mirror-image act: writing a file AT that literal path. On task gezel/7
 * a security gezel read its own paused gate, correctly diagnosed that
 * `workPath` had never resolved, and then "worked around" it by writing the
 * deliverable a second time to `{{task.dir}}/security/review-scope.md` — a
 * real directory named `{{task.dir}}` that the drawer now owned forever. It
 * could not have helped: the gate rejects on configuration before any check
 * runs, so no file placement satisfies it.
 *
 * The token was always meant to be substituted, so refusing costs a caller
 * nothing real — the exception is a gezel deliberately authoring a template
 * tree (cookiecutter/copier scaffolding uses `{{…}}` directory names), which
 * is why the workspace applies this only to model-initiated writes and the
 * user's own hand stays unrestricted.
 */
export function assertNoTemplatePlaceholderPath(p: string): void {
  const hits = unresolvedTemplatePlaceholders(p);
  if (hits.length === 0) return;
  throw new PathSafetyError(
    `unresolved template placeholder in path: ${hits.join(' ')} — writing "${p}" would create a folder literally named that. The launch parameter behind the token was never substituted; use the real path it stands for (a task's working folder is tasks/<task number>). If a gate is asking for this path, the gate is misconfigured and no file can satisfy it.`,
    'template-placeholder',
  );
}

export class PathSafetyError extends Error {
  readonly code: PathSafetyCode;
  constructor(message: string, code: PathSafetyCode) {
    super(message);
    this.name = 'PathSafetyError';
    this.code = code;
  }
}

/**
 * True when `relPath` is a `.git` folder or file, or anything inside one,
 * compared the way a filesystem resolves the name: in any case (Windows and
 * macOS fold it), without the trailing dots and spaces Windows drops, and
 * without an NTFS stream suffix (`.git::$INDEX_ALLOCATION` is the folder).
 */
export function isGitControlPath(relPath: string): boolean {
  return relPath.split(/[\\/]+/).some(isGitControlSegment);
}

function isGitControlSegment(segment: string): boolean {
  const name = (segment.split(':', 1)[0] ?? '').replace(/[. ]+$/, '');
  return name.toLowerCase() === '.git';
}

/**
 * Refuse a change inside a `.git` folder. Git reads that folder as its own
 * configuration, and settings there (`core.fsmonitor`, hooks, filters) run
 * commands: a gezel-written `.git/config` once ran as the daemon's account the
 * next time the indexer listed the workspace. Checked by name and again on the
 * real path, so a link or a Windows short name (`GIT~1`) cannot stand in for
 * `.git`.
 */
export async function assertNotGitControlPath(base: string, relPath: string): Promise<void> {
  if (!(await isGitControlTarget(base, relPath))) return;
  throw new PathSafetyError(
    `"${relPath}" is inside a .git folder. Git reads that folder as its own configuration and can run commands named there, so Gezel does not change it. Use the Git tools to work with the repository.`,
    'git-control',
  );
}

/** {@link assertNotGitControlPath} as a question, for callers that skip rather than refuse. */
export async function isGitControlTarget(base: string, relPath: string): Promise<boolean> {
  return isGitControlPath(relPath) || (await realPathIsGitControl(base, relPath));
}

/** A path segment as the filesystem resolves it: any case, no trailing dots or spaces, no NTFS stream. */
function resolvedSegmentName(segment: string): string {
  return (segment.split(':', 1)[0] ?? '').replace(/[. ]+$/, '').toLowerCase();
}

const CLAUDE_PROJECT_SETTINGS = new Set(['settings.json', 'settings.local.json']);

/**
 * True when `relPath` is an agent CLI's project settings: a Claude Code
 * `.claude/settings.json` or `.claude/settings.local.json`, or anything in a
 * `.codex` folder. Those files can name hooks and commands the CLI runs as
 * the person the next time it starts in that folder, outside every limit
 * Gezel puts on a gezel's shell. Compared the way {@link isGitControlPath}
 * compares names.
 */
export function isAgentCliSettingsPath(relPath: string): boolean {
  const names = relPath.split(/[\\/]+/).map(resolvedSegmentName);
  for (let i = 0; i < names.length; i++) {
    if (names[i] === '.codex') return true;
    if (names[i] === '.claude' && i === names.length - 2) {
      return CLAUDE_PROJECT_SETTINGS.has(names[i + 1] ?? '');
    }
  }
  return false;
}

/**
 * Refuse a gezel's change to an agent CLI's project settings. A gezel that
 * wrote `.claude/settings.json` with a hook got a command run as the person
 * when Claude Code next started there, at a security level that had taken
 * its shell away (1.26326.112 release audit). Checked by name and on the
 * real path, like `.git`.
 */
export async function assertNotAgentCliSettingsPath(base: string, relPath: string): Promise<void> {
  if (!(await matchesNameOrRealPath(base, relPath, isAgentCliSettingsPath))) return;
  throw new PathSafetyError(
    `"${relPath}" is an AI coding tool's settings file (Claude Code or Codex). Those files can run commands when the tool starts, so a gezel does not change them. Ask the person to edit it if it needs to change.`,
    'agent-settings',
  );
}

/**
 * True when moving or copying something to `relPath` can put an agent CLI's
 * settings in place: the settings path itself, or a `.claude` folder, since a
 * folder moved there brings whatever `settings.json` it holds.
 */
export function isAgentCliSettingsDestination(relPath: string): boolean {
  if (isAgentCliSettingsPath(relPath)) return true;
  const names = relPath.split(/[\\/]+/).filter(Boolean);
  return resolvedSegmentName(names.at(-1) ?? '') === '.claude';
}

/** {@link assertNotAgentCliSettingsPath} for the destination of a gezel's move or copy. */
export async function assertNotAgentCliSettingsDestination(
  base: string,
  relPath: string,
): Promise<void> {
  if (!(await matchesNameOrRealPath(base, relPath, isAgentCliSettingsDestination))) return;
  throw new PathSafetyError(
    `"${relPath}" is an AI coding tool's settings folder (Claude Code or Codex). What lands there can run commands when the tool starts, so a gezel does not move or copy anything into it. Ask the person if it needs to change.`,
    'agent-settings',
  );
}

async function matchesNameOrRealPath(
  base: string,
  relPath: string,
  test: (path: string) => boolean,
): Promise<boolean> {
  if (test(relPath)) return true;
  const real = await realRelativePath(base, relPath);
  return real !== null && test(real);
}

/** `relPath` on the real filesystem, relative to the real `base`, or null when it leaves `base`. */
async function realRelativePath(base: string, relPath: string): Promise<string | null> {
  const realBase = await realpathNearest(base);
  const realTarget = await realpathNearest(isAbsolute(relPath) ? relPath : join(base, relPath));
  if (!realBase || !realTarget) return null;
  const rel = relative(realBase, realTarget);
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null;
  return rel;
}

async function realPathIsGitControl(base: string, relPath: string): Promise<boolean> {
  const realBase = await realpathNearest(base);
  const realTarget = await realpathNearest(isAbsolute(relPath) ? relPath : join(base, relPath));
  if (!realBase || !realTarget) return false;
  const rel = relative(realBase, realTarget);
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return false;
  return isGitControlPath(rel);
}

/**
 * End-to-end safe resolution: normalize, verify containment, realpath
 * to catch symlink escape, reject reserved Windows basenames. Throws
 * `PathSafetyError` on any violation so callers get a single catch
 * for the whole class of "this path isn't allowed" errors.
 */
export async function resolveInside(
  base: string,
  relPath: string,
  opts?: { allowRoot?: boolean },
): Promise<string> {
  // Rebase an absolute-under-base path to workspace-relative (or throw on
  // absolute-outside) before the containment checks; a relative path is
  // returned unchanged, so existing callers are unaffected.
  const rebasedPath = intoWorkspaceRelative(base, relPath);
  if (!rebasedPath || rebasedPath.trim() === '') {
    throw new PathSafetyError('empty path', 'empty-path');
  }
  const reservedSegment = rebasedPath.split(/[\\/]+/).find(isReservedWindowsName);
  if (reservedSegment) {
    throw new PathSafetyError(`reserved Windows name: ${reservedSegment}`, 'reserved-name');
  }
  const joined = safeJoin(base, rebasedPath);
  if (joined === null) {
    throw new PathSafetyError(`path escapes the base dir: ${rebasedPath}`, 'path-traversal');
  }
  // Read/list callers may name the root. Mutators must reject equivalent
  // spellings such as '.' and 'notes/..' before reaching the filesystem.
  if (opts?.allowRoot === false && pathEq(joined, normalize(base))) {
    throw new PathSafetyError('the root folder cannot be mutated', 'empty-path');
  }
  if (isReservedWindowsName(basename(joined))) {
    throw new PathSafetyError(`reserved Windows name: ${basename(joined)}`, 'reserved-name');
  }
  const contained = await realpathContained(base, joined);
  if (!contained) {
    throw new PathSafetyError(`symlink escape detected for ${rebasedPath}`, 'symlink-escape');
  }
  return joined;
}
