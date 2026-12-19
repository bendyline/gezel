import { randomUUID } from 'node:crypto';
import { llamaCppBackendExclusion, llamaCppBackendLabel } from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import { currentLlamaCppBackend } from '../providers/llama-cpp/backend-health.js';
import type { LlamaCppModelManager } from '../providers/llama-cpp/index.js';
import type { MlxModelManager } from '../providers/mlx/index.js';
import { ReadOnlyModelError } from './storage-roots.js';

/**
 * Backends `/v1/models/ensure` understands today. Ollama is intentionally
 * not yet wired — `/api/ollama/pull` is the current path; deferred to a
 * later phase.
 */
export type EnsureBackend = 'llama-cpp' | 'mlx' | 'ds4';

/**
 * One event from an in-flight install job. The shape is a
 * superset across both backends — fields irrelevant to the active
 * backend are simply omitted. Apps should branch on `type`.
 */
export type EnsureEvent =
  | { type: 'progress'; jobId: string; modelId: string; bytesWritten: number; totalBytes: number }
  | { type: 'verifying'; jobId: string; modelId: string; file?: string }
  | { type: 'extracting-metadata'; jobId: string; modelId: string }
  | {
      type: 'retrying';
      jobId: string;
      modelId: string;
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      reason: string;
    }
  | { type: 'done'; jobId: string; modelId: string; warning?: string }
  | { type: 'error'; jobId: string; modelId: string; error: string };

export interface EnsureModelResult {
  /**
   * `ready` — the model is already installed; no job started. Callers
   * can immediately call `POST /v1/chat/completions`.
   *
   * `downloading` — an install job is in flight (existing or freshly
   * started). Poll via `GET /v1/models/ensure/:jobId` or subscribe via
   * `GET /v1/models/ensure/:jobId/events`.
   */
  status: 'ready' | 'downloading';
  modelId: string;
  jobId?: string;
}

export interface JobSnapshot {
  jobId: string;
  modelId: string;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  /**
   * Cached recent events so a late subscriber can replay history
   * before live events arrive. Capped to the last 64 to bound memory.
   */
  events: EnsureEvent[];
}

/** A catalog download that runs, or that stopped with bytes on disk. */
export interface ModelDownload {
  modelId: string;
  state: 'downloading' | 'verifying' | 'paused';
  bytesWritten: number;
  /** Unknown for a paused one: the catalog has its size. */
  totalBytes?: number;
  /** Absent when something other than this orchestrator started it. */
  jobId?: string;
}

/** What a listing says about a model that is on this computer. */
export interface ModelOnDisk {
  modelId: string;
  sizeBytes: number;
  quantization?: string;
  /** Read from another store, so it is not removed here. */
  shared: boolean;
}

export interface EnsureModelOrchestrator {
  /**
   * Idempotent: if the model is already installed, returns immediately
   * with `status: 'ready'`. If an install for the same model is in
   * flight, returns the existing `jobId`. Otherwise starts a new job
   * and returns its `jobId`. Throws a `KnownEnsureError` for unknown
   * models, unsupported backends, or unsupported provider sources on
   * the selected backend (e.g. an MLX-only model requested via the
   * llama-cpp backend) so the route can map to 404 / 400.
   */
  ensure(qualifiedModelId: string): Promise<EnsureModelResult>;
  getJob(jobId: string): JobSnapshot | null;
  subscribeJob(jobId: string, listener: (event: EnsureEvent) => void): () => void;
  /**
   * Stop a running job. What it fetched stays on disk, so a later `ensure`
   * continues there. False when no such job runs.
   */
  cancel(jobId: string): boolean;
  /**
   * Every chat-model download of this host, whoever started it. One that was
   * cut off is `paused`: nothing continues it until somebody asks.
   */
  downloads(): Promise<ModelDownload[]>;
  installed(): Promise<ModelOnDisk[]>;
  /** Delete a model's files, or what a paused download left. Stops its job first. */
  remove(qualifiedModelId: string): Promise<void>;
}

/**
 * Error class with a structured `code` so the route can pick the
 * right HTTP status. Avoids regex-matching error message strings.
 */
export class KnownEnsureError extends Error {
  readonly code:
    | 'unknown_model'
    | 'unsupported_backend'
    | 'no_source_for_backend'
    | 'ambiguous_model'
    | 'shared_model'
    | 'model_busy';
  constructor(code: KnownEnsureError['code'], message: string) {
    super(message);
    this.name = 'KnownEnsureError';
    this.code = code;
  }
}

export interface CreateEnsureModelOptions {
  llamaCpp: LlamaCppModelManager;
  ds4: LlamaCppModelManager;
  mlx: MlxModelManager;
  catalog: CatalogService;
  /**
   * Fired (fire-and-forget) the moment a fresh install job starts, with
   * the backend + catalog id. Lets the host kick off engine-side
   * provisioning that's independent of the weight download — notably
   * warming the MLX Python venv (uv + mlx-vlm + torch wheels, 1–5 min
   * cold) in parallel with the download instead of paying it serially
   * on the first chat turn. Not called when the model is already
   * installed or an install for it is already in flight. The host owns
   * error handling — this orchestrator never awaits it.
   */
  onInstallStart?: (info: { backend: EnsureBackend; catalogId: string }) => void;
  /** Test seam for catalog backend exclusions — defaults to the process's own. */
  resolveLlamaBackend?: () => string | undefined;
}

interface ActiveJob {
  jobId: string;
  modelId: string;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  events: EnsureEvent[];
  listeners: Set<(event: EnsureEvent) => void>;
  /** Ends the install generator at its next event, which runs its cleanup. */
  stop: () => void;
  cancelled: boolean;
  settled: Promise<void>;
}

const BACKENDS = ['llama-cpp', 'mlx', 'ds4'] as const satisfies readonly EnsureBackend[];

const RECENT_EVENT_CAP = 64;

/**
 * Parse a qualified id (`<backend>:<catalogId>`) into its parts. Bare
 * ids and forward-slash separators are rejected — `/v1/models/ensure`
 * requires explicit disambiguation so the caller (and the user reading
 * an error message) can see exactly which backend was selected.
 */
export function parseQualifiedModelId(
  qualified: string,
): { backend: EnsureBackend; catalogId: string } | null {
  const trimmed = qualified.trim();
  if (!trimmed) return null;
  const idx = trimmed.indexOf(':');
  if (idx < 0) return null;
  const backendRaw = trimmed.slice(0, idx);
  const catalogId = trimmed.slice(idx + 1).trim();
  if (!catalogId) return null;
  if (backendRaw !== 'llama-cpp' && backendRaw !== 'mlx' && backendRaw !== 'ds4') return null;
  return { backend: backendRaw, catalogId };
}

export async function createEnsureModelOrchestrator(
  opts: CreateEnsureModelOptions,
): Promise<EnsureModelOrchestrator> {
  // Keyed by qualified id for de-duplication: a second `ensure` for the
  // same model joins the existing job instead of starting a parallel
  // install (which both backends already reject anyway, but we want a
  // friendlier behavior at the orchestrator layer).
  const jobsByModel = new Map<string, ActiveJob>();
  const jobsById = new Map<string, ActiveJob>();

  function emit(job: ActiveJob, event: EnsureEvent): void {
    job.events.push(event);
    if (job.events.length > RECENT_EVENT_CAP) {
      job.events.splice(0, job.events.length - RECENT_EVENT_CAP);
    }
    for (const listener of job.listeners) {
      try {
        listener(event);
      } catch {
        // Listener crashes shouldn't kill the job pump.
      }
    }
  }

  const managerOf = (backend: EnsureBackend) =>
    backend === 'llama-cpp' ? opts.llamaCpp : backend === 'ds4' ? opts.ds4 : opts.mlx;

  async function isInstalled(backend: EnsureBackend, catalogId: string): Promise<boolean> {
    const model = await managerOf(backend)
      .resolveModel(catalogId)
      .catch(() => null);
    return model !== null;
  }

  const ambiguous = (id: string) =>
    new KnownEnsureError(
      'ambiguous_model',
      `Expected "<backend>:<catalogId>" — got "${id}". Call /v1/models for the catalog.`,
    );

  async function startJob(
    qualifiedModelId: string,
    backend: EnsureBackend,
    catalogId: string,
  ): Promise<string> {
    const jobId = randomUUID();
    let settle: () => void = () => {};
    const job: ActiveJob = {
      jobId,
      modelId: qualifiedModelId,
      status: 'running',
      startedAt: Date.now(),
      events: [],
      listeners: new Set(),
      stop: () => {},
      cancelled: false,
      settled: new Promise<void>((resolve) => {
        settle = resolve;
      }),
    };
    jobsByModel.set(qualifiedModelId, job);
    jobsById.set(jobId, job);

    // Let the host overlap engine-side provisioning with the download
    // (e.g. warm the MLX venv). Fire-and-forget — never let a host
    // callback throw into the job-start path.
    try {
      opts.onInstallStart?.({ backend, catalogId });
    } catch {
      // Host owns its own errors; a throw here must not abort the job.
    }

    const iter: AsyncIterator<object> = managerOf(backend)
      .install(catalogId)
      [Symbol.asyncIterator]();
    job.stop = () => {
      job.cancelled = true;
      void iter.return?.(undefined);
    };

    // Drive the install loop in the background. Subscribers get every
    // event via `emit`; the job's terminal status is set on the last
    // event of either backend's contract (`done` or `error`).
    void (async () => {
      try {
        for (;;) {
          const next = await iter.next();
          if (next.done) break;
          const event = { ...next.value, jobId, modelId: qualifiedModelId } as EnsureEvent;
          if (event.type === 'done') job.status = 'done';
          else if (event.type === 'error') job.status = 'error';
          emit(job, event);
        }
        // A cancelled install ends without a last event, as would one with a
        // defect. Either way subscribers must not wait for one that never comes.
        if (job.status === 'running') {
          job.status = 'error';
          emit(job, {
            type: 'error',
            jobId,
            modelId: qualifiedModelId,
            error: job.cancelled
              ? 'install cancelled'
              : 'install loop closed without a terminal event',
          });
        }
      } catch (err) {
        job.status = 'error';
        emit(job, {
          type: 'error',
          jobId,
          modelId: qualifiedModelId,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        // Free the per-model slot so a follow-up `ensure` can start a
        // fresh job (e.g. after a failed install the user retries).
        // The completed-job snapshot stays available by `jobId` for a
        // while so polling clients can still read it.
        jobsByModel.delete(qualifiedModelId);
        // Keep the completed job in `jobsById` for ~10 minutes so SSE
        // reconnects + late status checks still find it.
        setTimeout(() => jobsById.delete(jobId), 10 * 60_000).unref?.();
        settle();
      }
    })();

    return jobId;
  }

  return {
    async ensure(qualifiedModelId: string): Promise<EnsureModelResult> {
      const parsed = parseQualifiedModelId(qualifiedModelId);
      if (!parsed) throw ambiguous(qualifiedModelId);
      const { backend, catalogId } = parsed;

      // Catalog validation: confirm the model exists and has a source
      // for the requested backend before either resolving or starting
      // a job. Catches typos and "MLX-only model on a non-Apple host"
      // up front instead of as a job error 30s later.
      const detail = await opts.catalog.get('chat-model', catalogId).catch(() => null);
      if (!detail || detail.manifest.kind !== 'chat-model') {
        throw new KnownEnsureError(
          'unknown_model',
          `chat-model "${catalogId}" is not in the catalog`,
        );
      }
      const source =
        backend === 'llama-cpp'
          ? detail.manifest.llamaCpp
          : backend === 'ds4'
            ? detail.manifest.ds4
            : detail.manifest.mlx;
      if (!source) {
        const alternatives = [
          detail.manifest.llamaCpp ? `llama-cpp:${catalogId}` : null,
          detail.manifest.mlx ? `mlx:${catalogId}` : null,
          detail.manifest.ds4 ? `ds4:${catalogId}` : null,
        ].filter((id): id is string => Boolean(id));
        throw new KnownEnsureError(
          'no_source_for_backend',
          `chat-model "${catalogId}" has no ${backend} source${alternatives.length > 0 ? ` — try ${alternatives.map((id) => `"${id}"`).join(' or ')}` : ''}`,
        );
      }
      if (backend === 'llama-cpp') {
        const engineBackend = (opts.resolveLlamaBackend ?? currentLlamaCppBackend)();
        const excluded = llamaCppBackendExclusion(detail.manifest.llamaCpp, engineBackend);
        if (excluded && engineBackend) {
          throw new KnownEnsureError(
            'no_source_for_backend',
            `chat-model "${catalogId}" is not available on the ${llamaCppBackendLabel(engineBackend)} llama.cpp engine: ${excluded}${detail.manifest.mlx ? ` Try "mlx:${catalogId}".` : ''}`,
          );
        }
      }

      if (await isInstalled(backend, catalogId)) {
        return { status: 'ready', modelId: qualifiedModelId };
      }

      const existing = jobsByModel.get(qualifiedModelId);
      if (existing) {
        return { status: 'downloading', modelId: qualifiedModelId, jobId: existing.jobId };
      }

      const jobId = await startJob(qualifiedModelId, backend, catalogId);
      return { status: 'downloading', modelId: qualifiedModelId, jobId };
    },

    getJob(jobId: string): JobSnapshot | null {
      const job = jobsById.get(jobId);
      if (!job) return null;
      return {
        jobId: job.jobId,
        modelId: job.modelId,
        status: job.status,
        startedAt: job.startedAt,
        events: [...job.events],
      };
    },

    subscribeJob(jobId: string, listener: (event: EnsureEvent) => void): () => void {
      const job = jobsById.get(jobId);
      if (!job) return () => {};
      // Replay buffered events so a late subscriber doesn't miss the
      // earlier `progress` chunks (same pattern as ChatEventBus).
      for (const past of job.events) listener(past);
      // If the job is already terminal, no live events are coming. Tell
      // the caller via a synthetic empty unsubscribe — the buffered
      // replay above already delivered the final state.
      if (job.status !== 'running') {
        return () => {};
      }
      job.listeners.add(listener);
      return () => {
        job.listeners.delete(listener);
      };
    },

    cancel(jobId: string): boolean {
      const job = jobsById.get(jobId);
      if (!job || job.status !== 'running') return false;
      job.stop();
      return true;
    },

    async downloads(): Promise<ModelDownload[]> {
      const found = new Map<string, ModelDownload>();
      for (const backend of BACKENDS) {
        for (const row of await managerOf(backend)
          .listIncomplete()
          .catch(() => [])) {
          const modelId = `${backend}:${row.id}`;
          // Without a catalog entry there is nothing to continue from.
          if (!row.resumable) continue;
          found.set(modelId, { modelId, state: 'paused', bytesWritten: row.bytes });
        }
        for (const active of managerOf(backend).getActiveInstalls()) {
          const modelId = `${backend}:${active.catalogId}`;
          found.set(modelId, {
            modelId,
            state: active.phase === 'downloading' ? 'downloading' : 'verifying',
            bytesWritten: active.bytesWritten,
            ...(active.totalBytes > 0 ? { totalBytes: active.totalBytes } : {}),
          });
        }
      }
      // A job the manager has not taken up yet is a download all the same.
      for (const [modelId, { jobId }] of jobsByModel) {
        const known = found.get(modelId);
        found.set(modelId, {
          ...(known ?? { modelId, bytesWritten: 0 }),
          state: known && known.state !== 'paused' ? known.state : 'downloading',
          jobId,
        });
      }
      return [...found.values()];
    },

    async installed(): Promise<ModelOnDisk[]> {
      const lists = await Promise.all(
        BACKENDS.map(async (backend) => {
          const models = await managerOf(backend)
            .listInstalled()
            .catch(() => []);
          return models.map<ModelOnDisk>((model) => ({
            modelId: `${backend}:${model.id}`,
            sizeBytes: model.approxSizeBytes,
            ...(model.quantization ? { quantization: model.quantization } : {}),
            shared: model.readOnly === true,
          }));
        }),
      );
      return lists.flat();
    },

    async remove(qualifiedModelId: string): Promise<void> {
      const parsed = parseQualifiedModelId(qualifiedModelId);
      if (!parsed) throw ambiguous(qualifiedModelId);
      const { backend, catalogId } = parsed;
      const manager = managerOf(backend);
      const job = jobsByModel.get(qualifiedModelId);
      if (job) {
        job.stop();
        await job.settled;
      }
      if (manager.getActiveInstalls().some((active) => active.catalogId === catalogId)) {
        throw new KnownEnsureError('model_busy', `"${catalogId}" is being downloaded`);
      }
      const isHere =
        // Stopped so early that nothing had reached the disk, which is as good as removed.
        job !== undefined ||
        (await isInstalled(backend, catalogId)) ||
        (await manager.listIncomplete()).some((row) => row.id === catalogId);
      if (!isHere) {
        throw new KnownEnsureError('unknown_model', `"${qualifiedModelId}" is not installed`);
      }
      try {
        await manager.delete(catalogId);
      } catch (error) {
        if (error instanceof ReadOnlyModelError) {
          throw new KnownEnsureError('shared_model', error.message);
        }
        throw error;
      }
    },
  };
}
