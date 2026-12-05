import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { LessonsWatermark } from '@bendyline/gezel';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import type { Store } from '../fs/store.js';
import type { MemoryScope } from './daily-markdown.js';

/**
 * What memory upkeep remembers about one scope between sweeps, in
 * `memories/compaction-state.json` beside its daily files: when compaction
 * last ran and on what, and how far the lessons distiller has read.
 */
export interface MemoryMaintenanceState {
  lastRunAt?: string;
  inputHash?: string;
  /** Superseded by `lessonsDistilledThrough`; still read so an old file parses. */
  lessonsInputHash?: string;
  /**
   * The `at` (`YYYY-MM-DDTHH:MM`) of the newest gezel note the lessons
   * distiller has read. Notes after it are distilled next time, and until then
   * the prompt shows the standing ones beside the lessons.
   */
  lessonsDistilledThrough?: string;
  /** Notes read at `lessonsDistilledThrough`'s minute; see core `LessonsWatermark`. */
  lessonsDistilledEdge?: string[];
}

/** The lessons watermark a state holds, in core's shape. */
export function lessonsWatermark(state: MemoryMaintenanceState): LessonsWatermark | undefined {
  return state.lessonsDistilledThrough
    ? {
        through: state.lessonsDistilledThrough,
        ...(state.lessonsDistilledEdge ? { edge: state.lessonsDistilledEdge } : {}),
      }
    : undefined;
}

function statePath(store: Pick<Store, 'memorySummaryPath'>, scope: MemoryScope, id: string) {
  // Sibling of daily/, derived from the summary path's parent directory.
  return join(store.memorySummaryPath(scope, id), '..', 'compaction-state.json');
}

export async function readMemoryMaintenanceState(
  store: Pick<Store, 'memorySummaryPath'>,
  scope: MemoryScope,
  id: string,
): Promise<MemoryMaintenanceState> {
  try {
    return JSON.parse(
      await readFile(statePath(store, scope, id), 'utf8'),
    ) as MemoryMaintenanceState;
  } catch {
    return {};
  }
}

export async function writeMemoryMaintenanceState(
  store: Pick<Store, 'memorySummaryPath'>,
  scope: MemoryScope,
  id: string,
  state: MemoryMaintenanceState,
): Promise<void> {
  const path = statePath(store, scope, id);
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
}

/** Read-modify-write of one scope's state, for writers that own one field each. */
export async function updateMemoryMaintenanceState(
  store: Pick<Store, 'memorySummaryPath'>,
  scope: MemoryScope,
  id: string,
  patch: Partial<MemoryMaintenanceState>,
): Promise<void> {
  const current = await readMemoryMaintenanceState(store, scope, id);
  await writeMemoryMaintenanceState(store, scope, id, { ...current, ...patch });
}
