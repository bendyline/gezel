import { Worker } from 'node:worker_threads';
import { createLogger } from '@bendyline/gezel';
import { registerWorkerProbe } from '@bendyline/gezel-inference/internal/perf/footprint';
import {
  createIdleRelease,
  idleMsFromEnv,
} from '@bendyline/gezel-inference/internal/utils/idle-release';
import { findServiceWorkerEntry } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import { type ContentIndexStats, indexWorkspaceContent } from './content-indexer.js';
import { IndexStore } from './index-store.js';

const log = createLogger('index:static-worker');

export interface StaticIndexRequest {
  dbPath: string;
  workspaceDir: string;
  /** Project artifacts root — converted-doc shadows land under its `shadow/`. */
  artifactsDir: string;
  collectionId: string;
  /**
   * `library` applies the shared-document-library exclusions. A function
   * cannot cross the worker boundary, so the scope travels as a flag and the
   * predicate is resolved on the far side.
   */
  scope?: 'workspace' | 'library';
}

interface WorkerRequest extends StaticIndexRequest {
  id: number;
}

interface WorkerReply {
  id: number;
  stats?: ContentIndexStats;
  error?: string;
}

interface PendingRequest {
  resolve: (stats: ContentIndexStats) => void;
  reject: (error: Error) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, PendingRequest>();

/**
 * How long the worker, with its tree-sitter grammars and SQLite connection
 * code, stays up between scans. A scan comes with every file change burst, so
 * a busy project keeps it; a quiet one gives it back.
 */
const STATIC_INDEX_IDLE_MS = 5 * 60_000;

const idleRelease = createIdleRelease({
  idleMs: idleMsFromEnv('GEZEL_STATIC_INDEX_IDLE_MS', STATIC_INDEX_IDLE_MS),
  isBusy: () => pending.size > 0,
  release: () => {
    const idle = worker;
    if (!idle || pending.size > 0) return;
    // Detached first, so its exit is not reported as a crash.
    worker = null;
    void idle.terminate().catch(() => {});
  },
});

registerWorkerProbe('static-index', () => worker !== null);

/** End the worker at service shutdown once its scan (if any) has replied. */
export async function shutdownStaticIndexWorker(drainMs: number): Promise<void> {
  idleRelease.cancel();
  const current = worker;
  if (!current) return;
  const deadline = Date.now() + drainMs;
  while (pending.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (worker === current) worker = null;
  await current.terminate().catch(() => {});
}

/**
 * Run the deterministic file/classification/symbol/SQLite tier away from the
 * service event loop. In embedded dev mode that event loop is Electron's main
 * thread, so an in-process repository refresh freezes window chrome and IPC.
 *
 * Vitest deliberately uses the direct path: its source tree has no built
 * worker entry, while production and `pnpm app` both consume `dist/`, where
 * tsup guarantees the worker is staged as a sibling entry.
 */
export async function runStaticIndex(request: StaticIndexRequest): Promise<ContentIndexStats> {
  if (process.env.VITEST) return runStaticIndexInProcess(request);
  const target = ensureWorker();
  if (!target) {
    throw new Error(
      'static index worker is missing; rebuild @bendyline/gezel-service before starting the daemon',
    );
  }
  const id = nextId++;
  return new Promise<ContentIndexStats>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    idleRelease.touch();
    target.postMessage({ id, ...request } satisfies WorkerRequest);
  });
}

async function runStaticIndexInProcess(request: StaticIndexRequest): Promise<ContentIndexStats> {
  const index = await IndexStore.open(request.dbPath, {
    collectionId: request.collectionId,
    kind: 'workspace',
    rootPath: request.workspaceDir,
  });
  if (!index) throw new Error(`content index unavailable at ${request.dbPath}`);
  try {
    return await indexWorkspaceContent(index, request.workspaceDir, request.artifactsDir, {
      ...(request.scope ? { scope: request.scope } : {}),
    });
  } finally {
    index.close();
  }
}

function ensureWorker(): Worker | null {
  if (worker) return worker;
  const entry = workerEntry();
  if (!entry) return null;
  try {
    const next = new Worker(entry);
    next.on('message', onMessage);
    // A worker that was retired is no longer ours to report on.
    next.on('error', (error) => {
      if (worker === next) onWorkerDown(error.message);
    });
    next.on('exit', (code) => {
      if (worker !== next) return;
      if (code !== 0) onWorkerDown(`worker exited with code ${code}`);
      else worker = null;
    });
    next.unref();
    worker = next;
    return next;
  } catch (error) {
    log.error(`failed to start static index worker: ${describe(error)}`);
    return null;
  }
}

function workerEntry(): string | null {
  return findServiceWorkerEntry(import.meta.url, 'static-index');
}

function onMessage(reply: WorkerReply): void {
  const request = pending.get(reply.id);
  if (!request) return;
  pending.delete(reply.id);
  idleRelease.touch();
  if (reply.error) request.reject(new Error(reply.error));
  else if (reply.stats) request.resolve(reply.stats);
  else request.reject(new Error('static index worker returned no result'));
}

function onWorkerDown(reason: string): void {
  const dead = worker;
  worker = null;
  if (dead) void dead.terminate().catch(() => {});
  const error = new Error(`static index worker stopped: ${reason}`);
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
