/**
 * Host side of out-of-process document conversion. Runs the cheap, structurally
 * safe pre-parse guards in-process (size cap, magic-byte sniff, zip-bomb guard —
 * none of these inflate or parse content), then hands the file to the sandboxed
 * `convert-worker` for the actual squisq parse. The risky parser only ever runs
 * in the network-denied, env-scrubbed, fs-scoped child.
 *
 * Fail-closed: if we cannot establish the sandbox (worker file or node_modules
 * root unresolvable), we DO NOT fall back to in-process parsing — conversion
 * simply returns null. Better to leave an attachment unconverted than to parse
 * untrusted bytes in the main process.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findServiceWorkerEntry } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import { createLogger } from '@bendyline/gezel/base';
import { guardZipArchive } from '../safety/archive-guard.js';
import { sniffContainer } from '../safety/sniff.js';
import { runInSandbox } from '../sandbox/runner.js';

const log = createLogger('convert');

/** Largest attachment we will even attempt to convert. */
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** OOXML (ZIP-container) extensions that get the zip-bomb guard. */
const ZIP_EXTS = new Set(['docx', 'pptx', 'xlsx']);

export interface SandboxConvertResult {
  markdown: string | null;
  /** Newline-delimited typed tables, when the caller asked for `tables`. */
  ndjson?: string | null;
  blocked?: string;
}

/**
 * Walk up from `start` to the topmost ancestor that contains a node_modules,
 * stopping below the home folder. A stray `~/node_modules` (or one at a drive
 * root) would otherwise make the whole profile the worker's read root.
 */
export function findRepoRoot(start: string, ceiling: string = homedir()): string | null {
  const norm = (p: string) =>
    process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
  const stop = norm(ceiling);
  let dir = start;
  let highest: string | null = null;
  for (;;) {
    const parent = dirname(dir);
    const here = norm(dir);
    const atOrAboveCeiling =
      stop === here || stop.startsWith(here.endsWith(sep) ? here : here + sep);
    if (parent === dir || atOrAboveCeiling) break;
    if (existsSync(join(dir, 'node_modules'))) highest = dir;
    dir = parent;
  }
  return highest;
}

let readRootsCache: string[] | null | undefined;
/**
 * Read roots the sandboxed worker needs to resolve and load squisq + its deps.
 * Normally the package lives under the monorepo's node_modules, so a single
 * root suffices. In a linked workspace (dev), `@bendyline/squisq-formats`
 * realpaths to a sibling repo OUTSIDE node_modules — the worker still needs
 * read access there, so we grant that repo's root too. Returns null only when
 * squisq cannot be resolved at all (fail closed — see file header).
 */
function sandboxReadRoots(): string[] | null {
  if (readRootsCache !== undefined) return readRootsCache;
  const roots = new Set<string>();

  // The monorepo root whose node_modules (+ pnpm store) holds the worker's own
  // deps and the @bendyline/* workspace symlinks.
  const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
  if (repoRoot) roots.add(repoRoot);

  try {
    const require = createRequire(import.meta.url);
    const resolved = require.resolve('@bendyline/squisq-formats');
    // Installed: under node_modules (already covered by repoRoot). Linked
    // workspace: a sibling repo whose realpath sits outside node_modules.
    const linkedRoot = findRepoRoot(dirname(resolved));
    if (linkedRoot) roots.add(linkedRoot);
  } catch {
    readRootsCache = null;
    return null;
  }

  readRootsCache = roots.size > 0 ? [...roots] : null;
  return readRootsCache;
}

let workerCache: { path: string; stripTypes: boolean } | null | undefined;
/** Locate the convert-worker entry — built `.js` (prod) or source `.ts` (dev). */
function workerEntry(): { path: string; stripTypes: boolean } | null {
  if (workerCache !== undefined) return workerCache;
  const path = findServiceWorkerEntry(import.meta.url, 'document-convert');
  workerCache = path ? { path, stripTypes: path.endsWith('.ts') } : null;
  return workerCache;
}

/**
 * Convert a document to markdown in the sandbox. `ext` is the lowercased
 * extension without a leading dot. Pre-parse guards run here; the parse runs in
 * the child.
 */
export async function convertInSandbox(
  absPath: string,
  ext: string,
  mode: 'markdown' | 'tables' = 'markdown',
): Promise<SandboxConvertResult> {
  let bytes: Buffer;
  try {
    const st = await stat(absPath);
    if (st.size > MAX_INPUT_BYTES) {
      return {
        markdown: null,
        blocked: `file exceeds the ${MAX_INPUT_BYTES}-byte conversion limit`,
      };
    }
    bytes = await readFile(absPath);
  } catch {
    return { markdown: null };
  }

  // Type-confusion / polyglot guard: the container must match the extension.
  const sniff = sniffContainer(bytes, ext);
  if (!sniff.matchesExtension) {
    return {
      markdown: null,
      blocked: `content is not a valid ${ext} file (looks like ${sniff.detected})`,
    };
  }

  // Zip-bomb guard for OOXML containers — inspect the central directory only.
  if (ZIP_EXTS.has(ext)) {
    const guard = guardZipArchive(bytes);
    if (!guard.ok) return { markdown: null, blocked: guard.reason ?? 'unsafe archive' };
  }

  const roots = sandboxReadRoots();
  const worker = workerEntry();
  if (!roots || !worker) {
    // Fail closed — never parse untrusted bytes in the main process.
    log.warn('sandbox unavailable (worker or node_modules root unresolved); skipping conversion');
    return { markdown: null };
  }

  // realpath the scratch dir: tmpdir() on macOS is a symlink, and node's
  // --permission --allow-fs-write is compared against the realpath.
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'gezel-convert-')));
  try {
    const inputName = `input.${ext}`;
    await writeFile(join(scratch, inputName), bytes);
    const res = await runInSandbox({
      entry: worker.path,
      cwd: scratch,
      input: '',
      scriptArgs: [inputName, ext, mode],
      stripTypes: worker.stripTypes,
      denyNet: true, // a parser never needs the network
      maxOldSpaceMb: 512, // bound a runaway / bomb allocation
      timeoutMs: 60_000, // a convert taking >60s is pathological
      relaxReads: true, // squisq + deps read from node_modules / brew / icu
      extraReadPaths: roots, // node_modules (incl. pnpm store) + linked workspace pkgs
      // This is a fixed, shipped worker over the pinned squisq parser graph,
      // not user- or model-authored code. Windows has no OS deny-network
      // boundary available to the generic script sandbox, so allow this
      // trusted-provenance lane to retain the permission-model filesystem
      // scope, process/worker/addon denial, heap + time bounds, and the JS
      // network neutralizer there. Without this opt-in every Office/PDF
      // preview deterministically fell back to a machine-file card on Windows.
      allowMissingNetBoundary: true,
    });
    if (res.timedOut) return { markdown: null, blocked: 'conversion timed out' };
    if (res.exitCode !== 0) {
      log.warn(
        `sandboxed ${ext} conversion failed (exit ${res.exitCode}): ${res.stderr || res.stdout || 'no worker output'}`,
      );
      return { markdown: null };
    }
    if (mode === 'tables') {
      const ndjson = await readFile(join(scratch, 'output.ndjson'), 'utf8').catch(() => null);
      return { markdown: null, ndjson };
    }
    const md = await readFile(join(scratch, 'output.md'), 'utf8').catch(() => null);
    return { markdown: md };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
