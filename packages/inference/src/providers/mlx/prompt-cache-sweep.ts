/**
 * Keeps the MLX engine's disk prompt cache bounded across models.
 *
 * Each engine pages its prompt cache into `engines/mlx/cache/<fingerprint>/`
 * (replicas 1+ under `cache/replica-N/<fingerprint>/`), and oMLX bounds each
 * folder to `--disk-cache-budget-mb`. Nothing bounded the set of folders: the
 * fingerprint changes whenever a model is updated or reinstalled, so the old
 * folder was never used or removed again. Each engine start therefore sweeps:
 *
 *   - files the previous MLX engine left loose in a fingerprint folder
 *     (`<uuid>.safetensors`, `mlx-session-*`, `prefix-*`, and their `.json`
 *     sidecars) and its `<fingerprint>-vision` folders, which nothing reads;
 *   - folders whose fingerprint matches no installed model;
 *   - folders no engine has started on for {@link MLX_PROMPT_CACHE_MAX_IDLE_MS};
 *   - then the least recently started folders, until the total fits the
 *     overall budget.
 *
 * A folder an engine of this process has started on is never removed, since
 * the engine may be reading it. Every engine writing under a home is started
 * by the one daemon that holds that home, so this process knows them all.
 * A fingerprint folder's mtime records its last engine start
 * ({@link markMlxPromptCacheLaunch}); oMLX writes only inside its subfolders.
 */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, rm, stat, utimes } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createLogger } from '@bendyline/gezel';

const log = createLogger('chat');

/** A fingerprint folder no engine has started on for this long is removed. */
export const MLX_PROMPT_CACHE_MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

/** The overall disk budget, as a multiple of the per-model budget. */
export const MLX_PROMPT_CACHE_TOTAL_MODELS = 3;

const FINGERPRINT_DIR = /^[0-9a-f]{24}$/;
const LEGACY_VISION_DIR = /^[0-9a-f]{24}-vision$/;
const REPLICA_DIR = /^replica-\d+$/;
const LEGACY_FILE = /\.(safetensors|json|tmp)$/;

/** The cache root every replica's folder lives under. */
export function mlxPromptCacheBase(home: string): string {
  return join(home, 'engines', 'mlx', 'cache');
}

/**
 * The folder name for one installed model's prompt cache: a hash of fields
 * that change only on (re-)install. A catalog version bump or a different
 * model path gives a new fingerprint, so old caches never load against new
 * weights.
 */
export function mlxPromptCacheFingerprint(model: {
  id: string;
  catalogVersion?: string | undefined;
  installedAt?: string | undefined;
  modelDir: string;
}): string {
  const input = [model.id, model.catalogVersion ?? '', model.installedAt ?? '', model.modelDir];
  return createHash('sha256').update(input.join('::'), 'utf8').digest('hex').slice(0, 24);
}

const launched = new Set<string>();
const removing = new Map<string, Promise<void>>();
const sweepTails = new Map<string, Promise<void>>();

/**
 * Record that an engine is starting on `dir`: it is never swept while this
 * process runs, and its mtime becomes the start time. Waits out a removal of
 * the same folder that a sweep already began.
 */
export async function markMlxPromptCacheLaunch(dir: string): Promise<void> {
  const key = resolve(dir);
  launched.add(key);
  await removing.get(key);
  await mkdir(key, { recursive: true });
  const now = new Date();
  await utimes(key, now, now);
}

export interface MlxPromptCacheSweepOptions {
  /** `mlxPromptCacheBase(home)`. */
  base: string;
  /** Fingerprints of installed models; `null` skips the orphan pass. */
  installed: ReadonlySet<string> | null;
  totalBudgetBytes: number;
  /** Folders never removed; defaults to every folder this process started. */
  protectedDirs?: ReadonlySet<string>;
  maxIdleMs?: number;
  now?: number;
}

export interface MlxPromptCacheSweepResult {
  legacyEntriesRemoved: number;
  legacyBytesRemoved: number;
  removed: Array<{ path: string; reason: 'orphan' | 'idle' | 'empty' | 'budget'; bytes: number }>;
}

/** Sweep in the background, one sweep per cache root at a time. Never throws. */
export function queueMlxPromptCacheSweep(
  opts: Omit<MlxPromptCacheSweepOptions, 'installed'> & {
    installed: () => Promise<ReadonlySet<string> | null>;
  },
): Promise<void> {
  const key = resolve(opts.base);
  const run = async () => {
    try {
      const installed = await opts.installed().catch(() => null);
      const result = await sweepMlxPromptCache({ ...opts, installed });
      const bytes = result.legacyBytesRemoved + result.removed.reduce((sum, r) => sum + r.bytes, 0);
      if (result.removed.length > 0 || result.legacyEntriesRemoved > 0) {
        const reasons = [...new Set(result.removed.map((r) => r.reason))].join(',');
        log.info(
          `[mlx] prompt cache sweep freed ${(bytes / 1024 ** 3).toFixed(1)} GB: ` +
            `${result.removed.length} folder(s)${reasons ? ` (${reasons})` : ''} and ` +
            `${result.legacyEntriesRemoved} entries left by the previous MLX engine`,
        );
      }
    } catch (err) {
      log.warn(`[mlx] prompt cache sweep failed: ${err instanceof Error ? err.message : err}`);
    }
  };
  const next = (sweepTails.get(key) ?? Promise.resolve()).then(run);
  sweepTails.set(key, next);
  void next.finally(() => {
    if (sweepTails.get(key) === next) sweepTails.delete(key);
  });
  return next;
}

interface Folder {
  path: string;
  fingerprint: string;
  mtimeMs: number;
  bytes: number;
  protected: boolean;
}

export async function sweepMlxPromptCache(
  opts: MlxPromptCacheSweepOptions,
): Promise<MlxPromptCacheSweepResult> {
  const base = resolve(opts.base);
  const isProtected = (path: string) => (opts.protectedDirs ?? launched).has(path);
  const now = opts.now ?? Date.now();
  const maxIdleMs = opts.maxIdleMs ?? MLX_PROMPT_CACHE_MAX_IDLE_MS;
  const result: MlxPromptCacheSweepResult = {
    legacyEntriesRemoved: 0,
    legacyBytesRemoved: 0,
    removed: [],
  };

  const remove = async (
    path: string,
    reason: MlxPromptCacheSweepResult['removed'][number]['reason'],
    bytes: number,
  ) => {
    // Checked and claimed with no await between, so a launch either sees the
    // claim (and waits for it) or protected the folder first.
    if (isProtected(path) || removing.has(path)) return false;
    const work = rm(path, { recursive: true, force: true }).finally(() => removing.delete(path));
    removing.set(path, work);
    await work;
    result.removed.push({ path, reason, bytes });
    return true;
  };

  const roots = [base];
  for (const entry of await listDir(base)) {
    if (entry.isDirectory() && REPLICA_DIR.test(entry.name)) roots.push(join(base, entry.name));
  }

  const survivors: Folder[] = [];
  for (const root of roots) {
    for (const entry of await listDir(root)) {
      if (!entry.isDirectory()) continue;
      const path = join(root, entry.name);
      if (LEGACY_VISION_DIR.test(entry.name)) {
        if (!isProtected(path)) {
          result.legacyBytesRemoved += await treeBytes(path);
          await rm(path, { recursive: true, force: true });
          result.legacyEntriesRemoved += 1;
        }
        continue;
      }
      if (!FINGERPRINT_DIR.test(entry.name)) continue;
      const before = await stat(path).catch(() => null);
      if (!before) continue;
      const legacy = await removeLegacyFiles(path);
      result.legacyEntriesRemoved += legacy.count;
      result.legacyBytesRemoved += legacy.bytes;
      // Deleting entries moved the folder's mtime, which records the last
      // engine start; put it back.
      if (legacy.count > 0) await utimes(path, before.atime, before.mtime).catch(() => {});
      const bytes = await treeBytes(path);
      if (!isProtected(path)) {
        if (opts.installed && !opts.installed.has(entry.name)) {
          if (await remove(path, 'orphan', bytes)) continue;
        } else if (now - before.mtimeMs > maxIdleMs) {
          if (await remove(path, 'idle', bytes)) continue;
        } else if ((await listDir(path)).length === 0) {
          if (await remove(path, 'empty', 0)) continue;
        }
      }
      survivors.push({
        path,
        fingerprint: entry.name,
        mtimeMs: before.mtimeMs,
        bytes,
        protected: isProtected(path),
      });
    }
  }

  let total = survivors.reduce((sum, f) => sum + f.bytes, 0);
  const oldestFirst = survivors.filter((f) => !f.protected).sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const folder of oldestFirst) {
    if (total <= opts.totalBudgetBytes) break;
    if (await remove(folder.path, 'budget', folder.bytes)) total -= folder.bytes;
  }
  return result;
}

async function listDir(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function removeLegacyFiles(dir: string): Promise<{ count: number; bytes: number }> {
  const removed = { count: 0, bytes: 0 };
  for (const entry of await listDir(dir)) {
    if (!entry.isFile() || !LEGACY_FILE.test(entry.name)) continue;
    const path = join(dir, entry.name);
    removed.bytes += (await lstat(path).catch(() => null))?.size ?? 0;
    await rm(path, { force: true });
    removed.count += 1;
  }
  return removed;
}

async function treeBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await listDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await treeBytes(path);
    else if (entry.isFile()) total += (await lstat(path).catch(() => null))?.size ?? 0;
  }
  return total;
}
