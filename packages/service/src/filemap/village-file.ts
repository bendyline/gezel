import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  VILLAGE_FILE_SCHEMA_VERSION,
  type VillageFile,
  VillageFileSchema,
  createLogger,
} from '@bendyline/gezel';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import { readFileIfPresent, setAsideDamagedFile } from '../fs/state-file.js';

/**
 * The impure half of the village file (`.gezel/village.json`): path resolution,
 * schema-validated reads with quarantine-on-corrupt, and a deliberately
 * cautious write policy — this file lands inside the user's repo, so:
 *
 * - it is only ever CREATED by a user-facing build (the user opened the map);
 *   background indexer ticks only update an already-existing file;
 * - writes are skipped when the serialized content is byte-identical to what
 *   was last read/written, so a no-change tick never touches the repo;
 * - serialization is deterministic (sorted anchors/overrides/journal, rounded
 *   journal rects) so git diffs stay minimal and meaningful;
 * - a file written by a NEWER gezel (higher schemaVersion) is honored
 *   read-only and never clobbered;
 * - a file that is there but could not be read is left alone: that build draws
 *   its map without it and saves nothing.
 *
 * Reads prefer the workspace file and fall back to the home-local path; a
 * write that fails with EACCES/EROFS on the workspace falls back the same way
 * (mirroring the content index's read-only-repo fallback). A per-store
 * promise chain serializes read-modify-write against the refresh-tick /
 * HTTP-build race; writes themselves are atomic.
 */

const log = createLogger('filemap:village');

/** Same ×10 rounding as `streetId`, so street ids survive a journal round-trip. */
const r1 = (n: number): number => Math.round(n * 10) / 10;

export interface VillageFileStoreOptions {
  /** The project's workspace dir, or null when there is none. */
  workspaceDir: string | null;
  /** Home-local fallback path (`~/.gezel/projects/{id}/village.json`). */
  fallbackPath: string;
  /** Workspace-relative primary path builder (injected to avoid a paths dep). */
  primaryPath: string | null;
}

/** Canonical ordering + rounding — the deterministic-serialization half. */
export function canonicalizeVillageFile(village: VillageFile): VillageFile {
  const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return {
    ...village,
    overrides: [...village.overrides].sort((a, b) => byString(a.path, b.path)),
    domains: Object.fromEntries(
      Object.keys(village.domains)
        .sort(byString)
        .map((domain) => {
          const d = village.domains[domain]!;
          return [
            domain,
            {
              ...d,
              anchors: [...d.anchors].sort((a, b) => byString(a.path, b.path)),
              journal: [...d.journal]
                .map((n) => ({ ...n, r: n.r.map(r1) as [number, number, number, number] }))
                .sort((a, b) => byString(a.k, b.k) || byString(a.id, b.id)),
            },
          ];
        }),
    ),
  };
}

export function serializeVillageFile(village: VillageFile): string {
  return `${JSON.stringify(canonicalizeVillageFile(village), null, 2)}\n`;
}

export class VillageFileStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Raw content of the file as last read or written, per path. */
  private lastRaw = new Map<string, string>();
  /** Where an existing file was found (writes target it). */
  private activePath: string | null = null;
  /** Set when the on-disk file claims a newer schema than we understand. */
  private readOnly = false;
  /** The last read found a village file it could not open or set aside. */
  private unreadable = false;

  constructor(private readonly opts: VillageFileStoreOptions) {}

  private candidatePaths(): string[] {
    const out: string[] = [];
    if (this.opts.primaryPath) out.push(this.opts.primaryPath);
    out.push(this.opts.fallbackPath);
    return out;
  }

  /** Serialize an async operation onto the store's queue. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  async read(): Promise<VillageFile> {
    return this.enqueue(() => this.readUnlocked());
  }

  private async readUnlocked(): Promise<VillageFile> {
    this.unreadable = false;
    for (const path of this.candidatePaths()) {
      let raw: string | null;
      try {
        raw = await readFileIfPresent(path);
      } catch {
        this.unreadable = true;
        continue;
      }
      if (raw === null) continue;
      try {
        const parsed = VillageFileSchema.parse(JSON.parse(raw));
        if (parsed.schemaVersion > VILLAGE_FILE_SCHEMA_VERSION) {
          // A newer gezel owns this file — honor what we can, never write.
          this.readOnly = true;
          log.warn(
            `village file at ${path} has schemaVersion ${parsed.schemaVersion} > ${VILLAGE_FILE_SCHEMA_VERSION}; treating as read-only`,
          );
        }
        this.activePath = path;
        this.lastRaw.set(path, raw);
        return parsed;
      } catch (err) {
        await setAsideDamagedFile(path, err).catch(() => {
          this.unreadable = true;
        });
      }
    }
    this.activePath = null;
    return VillageFileSchema.parse({});
  }

  /**
   * Read-modify-write under the store's queue. `mutate` returns the new
   * state; the write is skipped when nothing changed, when no file exists
   * and the build isn't user-facing, when the file is newer-schema
   * read-only, or when the only file could not be read. Returns the resulting
   * state either way.
   */
  async update(
    options: { userFacing: boolean },
    mutate: (village: VillageFile) => VillageFile,
  ): Promise<VillageFile> {
    return this.enqueue(async () => {
      const current = await this.readUnlocked();
      const next = mutate(current);
      if (this.readOnly) return next;

      const target = this.activePath ?? this.opts.primaryPath ?? this.opts.fallbackPath;
      const exists = this.activePath !== null;
      if (!exists && (this.unreadable || !options.userFacing)) return next;

      const serialized = serializeVillageFile(next);
      if (this.lastRaw.get(target) === serialized) return next;

      try {
        await mkdir(dirname(target), { recursive: true });
        await writeFileAtomic(target, serialized);
        this.activePath = target;
        this.lastRaw.set(target, serialized);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const canFallBack =
          target !== this.opts.fallbackPath &&
          (code === 'EACCES' || code === 'EROFS' || code === 'EPERM');
        if (!canFallBack) throw err;
        await mkdir(dirname(this.opts.fallbackPath), { recursive: true });
        await writeFileAtomic(this.opts.fallbackPath, serialized);
        this.activePath = this.opts.fallbackPath;
        this.lastRaw.set(this.opts.fallbackPath, serialized);
      }
      return next;
    });
  }
}
