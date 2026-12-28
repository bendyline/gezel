import { stat } from 'node:fs/promises';
import { projectFindingLifecycleFile } from '@bendyline/gezel/paths';
import { UnreadableFileError } from '../fs/state-file.js';
import type { Store } from '../fs/store.js';
import type { IndexStore } from './index-store.js';

type LifecycleStore = Pick<
  Store,
  'readProjectFindingLifecycle' | 'reconcileProjectFindingLifecycle'
>;

/**
 * Mirror a project's finding lifecycle (open, in progress, resolved) into
 * its index. With `reconcile`, after a scan, drop lifecycle rows for
 * findings the scan no longer reports. Returns false when the lifecycle file
 * could not be read, and the index then keeps the states it has.
 */
export async function syncFindingLifecycle(
  store: LifecycleStore,
  projectId: string,
  index: IndexStore,
  reconcile: boolean,
): Promise<boolean> {
  if (typeof store.readProjectFindingLifecycle !== 'function') return true;
  try {
    if (reconcile && typeof store.reconcileProjectFindingLifecycle === 'function') {
      await store.reconcileProjectFindingLifecycle(projectId, index.securityFindingFingerprints());
    }
    index.syncSecurityFindingLifecycle(await store.readProjectFindingLifecycle(projectId));
    return true;
  } catch (err) {
    if (err instanceof UnreadableFileError) return false;
    throw err;
  }
}

/** Syncs made on open, by database path: the file identities they were made against. */
const syncedOnOpen = new Map<string, string>();

/**
 * {@link syncFindingLifecycle} for an index being opened, only when the
 * lifecycle file or the database itself changed since this index was last
 * synced. Most opens are reads, and the sync was a file read plus an index
 * write on every one of them (docs/footprint.md).
 */
export async function syncFindingLifecycleOnOpen(
  home: string,
  store: LifecycleStore,
  projectId: string,
  index: IndexStore,
  dbPath: string,
): Promise<void> {
  const key = await lifecycleSyncKey(home, projectId, dbPath);
  if (key !== null && syncedOnOpen.get(dbPath) === key) return;
  const synced = await syncFindingLifecycle(store, projectId, index, false);
  if (synced && key !== null) syncedOnOpen.set(dbPath, key);
}

/**
 * What a sync was made against: the lifecycle file's size and change time,
 * and the database file's identity, so a replaced or rebuilt index is synced
 * again. Null (sync anyway) when either cannot be read.
 */
async function lifecycleSyncKey(
  home: string,
  projectId: string,
  dbPath: string,
): Promise<string | null> {
  try {
    const db = await stat(dbPath, { bigint: true });
    const lifecycle = await stat(projectFindingLifecycleFile(home, projectId)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      },
    );
    const file = lifecycle ? `${lifecycle.size}:${lifecycle.mtimeMs}` : 'none';
    return `${file}|${db.ino}:${db.birthtimeNs}`;
  } catch {
    return null;
  }
}
