/**
 * Public embedding API. Generates 384-dimensional vectors from text using a
 * local transformers.js model (all-MiniLM-L6-v2) — runs entirely on-device, no
 * API keys. The model downloads on first use (~23 MB) and is cached in the OS
 * cache directory.
 *
 * Two robustness properties live here, both added after an out-of-memory in the
 * model crashed the whole Electron app (a many-chunk file made ONNX attempt a
 * multi-gigabyte allocation in `BFCArena::Extend`, which trapped — SIGTRAP — on
 * the main thread):
 *
 *   1. Inference runs in BOUNDED sub-batches (see `embed-core`) so no single
 *      ONNX `Run` can balloon, regardless of how many texts a caller passes.
 *   2. Inference runs in a WORKER THREAD (`embed-worker`), keeping the heavy
 *      synchronous native call off the Electron main/UI thread. When the worker
 *      can't be created — under vitest there's no built worker file, and a raw
 *      `new Worker('*.ts')` wouldn't load through vitest's transform — we
 *      degrade to in-process inference, which is still bounded by (1).
 */

import { Worker } from 'node:worker_threads';
import { type KnowledgeEmbeddingProfile, createLogger, sameVectorSpace } from '@bendyline/gezel';
import type { ModelDownloadProgress } from '@bendyline/gezel-knowledge';
import { disableOnnxRuntimeTelemetry } from '@bendyline/gezel/native';
import { registerWorkerProbe } from '../perf/footprint.js';
import { createIdleRelease, idleMsFromEnv } from '../utils/idle-release.js';
import { retireModelWorker } from '../utils/retire-model-worker.js';
import { findServiceWorkerEntry } from '../utils/service-worker-entry.js';
import {
  ModelWorkCancelledError,
  PipelineLoadError,
  cancelInFlightModelWork,
  daemonEmbedderPin,
  daemonEmbedderVerified,
  passageInstruction,
  queryInstruction,
  runEmbed,
  runProfileQueryEmbed,
} from './embed-core.js';

const log = createLogger('memory');

/**
 * Marker class so callers can tell "the indexer is off on purpose" apart from a
 * new failure worth logging. The extractor uses this to stay silent after the
 * first failure.
 */
export class EmbeddingsDisabledError extends Error {
  readonly code: string = 'EMBEDDINGS_DISABLED';
  readonly retryable: boolean = false;
  constructor(reason: string) {
    super(`memory embeddings disabled: ${reason}`);
    this.name = 'EmbeddingsDisabledError';
  }
}

/** A recoverable model-load outage currently held behind a retry cooldown. */
export class EmbeddingsUnavailableError extends EmbeddingsDisabledError {
  override readonly code = 'EMBEDDINGS_UNAVAILABLE';
  override readonly retryable = true;
  constructor(reason: string) {
    super(reason);
    this.name = 'EmbeddingsUnavailableError';
    this.message = `memory embeddings temporarily unavailable: ${reason}`;
  }
}

/**
 * The service is stopping. Callers that keep per-item retry budgets check
 * `shuttingDown` so a quit never counts against a file the way a real model
 * failure does.
 */
export class EmbeddingsShuttingDownError extends EmbeddingsUnavailableError {
  readonly shuttingDown = true;
  constructor() {
    super('the service is shutting down');
    this.name = 'EmbeddingsShuttingDownError';
  }
}

// Once the model fails to load, we permanently flip into a disabled state.
// Every subsequent call throws the short marker error instead of re-attempting
// the import and re-printing the full model-load error on every chat turn.
let disabledReason: string | null = null;
let unavailableReason: string | null = null;
let unavailableUntil = 0;

export type EmbeddingPipelineStatus = 'cold' | 'warming' | 'ready' | 'disabled' | 'unavailable';

// Interactive callers need to know whether a query is about to pay the model's
// one-time load cost. Keep this deliberately coarse: it is process-local
// readiness, not durable health state. A cold/warming caller can fail open and
// let the already-started load finish in the background.
let pipelineStatus: 'cold' | 'warming' | 'ready' = 'cold';

/** Avoid hammering the model registry when a first-use download is offline. */
const EMBEDDING_RETRY_COOLDOWN_MS = 60_000;

const ENV_DISABLED_REASON = 'disabled by GEZEL_DISABLE_EMBEDDINGS';

function disabledByEnv(): boolean {
  const raw = process.env.GEZEL_DISABLE_EMBEDDINGS;
  return raw === '1' || raw?.toLowerCase() === 'true';
}

export function embeddingsDisabledReason(): string | null {
  return disabledByEnv() ? ENV_DISABLED_REASON : (disabledReason ?? currentUnavailableReason());
}

export function embeddingPipelineStatus(): EmbeddingPipelineStatus {
  if (disabledByEnv() || disabledReason) return 'disabled';
  if (currentUnavailableReason()) return 'unavailable';
  return pipelineStatus;
}

/**
 * The status + reason pair as one wire-ready object — what `/api/health` and
 * every project's `/index/status` surface so a dead embedder is
 * distinguishable from an index that is merely still building.
 */
export function embeddingsHealth(): { status: EmbeddingPipelineStatus; reason?: string } {
  const reason = embeddingsDisabledReason();
  return { status: embeddingPipelineStatus(), ...(reason ? { reason } : {}) };
}

// ── worker plumbing ───────────────────────────────────────────────────────

interface Pending {
  resolve: (vectors: number[][]) => void;
  reject: (err: unknown) => void;
  /** Set for knowledge-profile requests: their failures stay per profile. */
  profileId?: string;
  localFilesOnly?: boolean;
  onDownloadProgress?: (progress: ModelDownloadProgress) => void;
}

interface WorkerReply {
  id: number;
  progress?: ModelDownloadProgress;
  vectors?: number[][];
  error?: string;
  fatal?: boolean;
  retryable?: boolean;
  optionalPeerMissing?: boolean;
  cancelled?: boolean;
}

let worker: Worker | null = null;
// Flips false once we give up on the worker path (no built file, spawn error,
// or a crash loop) and fall back to in-process inference for good.
let workerUsable = true;
/** Set by service shutdown: no new worker, request, or in-process load until reopened. */
let closed = false;
let crashCount = 0;
let nextId = 1;
const pending = new Map<number, Pending>();

/**
 * How long the embedding worker, and the model it holds, stays loaded with no
 * request. The model costs a few seconds to reload from its cache; holding it
 * costs 150-250 MB for as long as the daemon runs. Interactive callers already
 * handle a cold embedder (they answer by keyword and start the load), and the
 * app warms it when a chat is opened.
 */
const EMBED_WORKER_IDLE_MS = 15 * 60_000;
const embedWorkerIdleMs = idleMsFromEnv('GEZEL_EMBED_IDLE_MS', EMBED_WORKER_IDLE_MS);

const idleRelease = createIdleRelease({
  idleMs: embedWorkerIdleMs,
  isBusy: () => pending.size > 0,
  release: () => retireIdleWorker(),
});

registerWorkerProbe('text-embedder', () => worker !== null);

/**
 * Let the idle worker go. Every request goes through `pending`, so an empty
 * map means the worker is between runs and safe to terminate (see
 * retire-model-worker.ts for why a busy one never is). It is detached first:
 * its exit is then not a crash, and a request arriving now starts a new one.
 */
function retireIdleWorker(): void {
  const w = worker;
  if (!w || closed) return;
  if (pending.size > 0) {
    idleRelease.touch();
    return;
  }
  worker = null;
  if (pipelineStatus === 'ready') pipelineStatus = 'cold';
  void w.terminate().catch(() => {});
  log.info(`[memory] embedding model unloaded after ${Math.round(embedWorkerIdleMs / 1000)}s idle`);
}

/**
 * Locate the built worker from either service bundle shape. Under vitest there
 * is no dist build, so let the caller fall back to in-process.
 */
function workerEntry(): string | null {
  if (process.env.VITEST) return null;
  return findServiceWorkerEntry(import.meta.url, 'embeddings');
}

function ensureWorker(): Worker | null {
  if (closed || !workerUsable) return null;
  if (worker) return worker;
  const entry = workerEntry();
  if (!entry) {
    workerUsable = false;
    return null;
  }
  try {
    disableOnnxRuntimeTelemetry();
    const w = new Worker(entry);
    w.on('message', onMessage);
    // A worker that was retired or replaced is no longer ours to report on.
    w.on('error', (err) => {
      if (worker === w) onWorkerDown(err instanceof Error ? err.message : String(err));
    });
    w.on('exit', (code) => {
      if (worker === w && code !== 0) onWorkerDown(`worker exited with code ${code}`);
    });
    // An idle embedder must never hold the event loop open; sendToWorker refs
    // it only while a request is in flight.
    w.unref();
    worker = w;
    return w;
  } catch (err) {
    log.warn(`[memory] embed worker failed to start; using in-process inference: ${describe(err)}`);
    workerUsable = false;
    return null;
  }
}

function onMessage(msg: WorkerReply): void {
  const p = pending.get(msg.id);
  if (!p) return;
  if (msg.progress) {
    p.onDownloadProgress?.(msg.progress);
    return;
  }
  pending.delete(msg.id);
  idleRelease.touch();
  if (pending.size === 0) worker?.unref();
  if (msg.cancelled) {
    // Our own shutdown cancel: no cooldown, no profile outage, nothing disabled.
    p.reject(new EmbeddingsShuttingDownError());
    return;
  }
  if (msg.error) {
    if (p.profileId) {
      if (!p.localFilesOnly && (msg.fatal || msg.retryable))
        markProfileUnavailable(p.profileId, msg.error, msg.fatal ?? false);
      p.reject(
        msg.fatal || msg.retryable
          ? new EmbeddingsUnavailableError(`profile ${p.profileId}: ${firstLine(msg.error)}`)
          : new Error(msg.error),
      );
      return;
    }
    if (msg.fatal) markDisabled(msg.error, msg.optionalPeerMissing ?? false);
    if (msg.retryable) {
      markTemporarilyUnavailable(msg.error);
      p.reject(new EmbeddingsUnavailableError(unavailableReason ?? msg.error));
    } else {
      p.reject(new Error(msg.error));
    }
    return;
  }
  p.resolve(msg.vectors ?? []);
}

function onWorkerDown(reason: string): void {
  const dead = worker;
  worker = null;
  if (dead) void dead.terminate().catch(() => {});
  // Reject everything still in flight — those requests died with the worker.
  const inflight = Array.from(pending.values());
  pending.clear();
  for (const p of inflight) p.reject(new Error(`embed worker stopped: ${reason}`));
  crashCount++;
  // A crash loop (model genuinely broken on this box) → stop spawning workers
  // and degrade to in-process. We don't disable outright: in-process is still
  // bounded by the sub-batching, so search keeps working.
  if (crashCount >= 3) {
    workerUsable = false;
    log.warn(
      `[memory] embed worker crashed ${crashCount}×; falling back to in-process inference. Last: ${reason}`,
    );
  }
}

function sendToWorker(
  w: Worker,
  texts: string[],
  profile?: KnowledgeEmbeddingProfile,
  onDownloadProgress?: (progress: ModelDownloadProgress) => void,
  localFilesOnly = false,
): Promise<number[][]> {
  const id = nextId++;
  return new Promise<number[][]>((resolve, reject) => {
    pending.set(id, {
      localFilesOnly,
      resolve,
      reject,
      ...(profile ? { profileId: profile.id } : {}),
      ...(onDownloadProgress ? { onDownloadProgress } : {}),
    });
    // A request in flight must keep the process alive. The daemon's listener
    // always did; the in-process inference host has none, so an embedding
    // awaited from a plain Node process exited mid-await (same failure as the
    // knowledge worker, see knowledge/worker-host.ts).
    w.ref();
    idleRelease.touch();
    w.postMessage(
      profile
        ? {
            id,
            texts,
            profile,
            localFilesOnly,
            ...(onDownloadProgress ? { reportProgress: true } : {}),
          }
        : { id, texts },
    );
  });
}

async function embedInProcess(texts: string[]): Promise<number[][]> {
  try {
    return await runEmbed(texts);
  } catch (err) {
    if (err instanceof ModelWorkCancelledError) throw new EmbeddingsShuttingDownError();
    if (err instanceof PipelineLoadError) {
      if (err.retryable) {
        markTemporarilyUnavailable(err.message);
        throw new EmbeddingsUnavailableError(unavailableReason ?? err.message);
      }
      markDisabled(err.message, err.optionalPeerMissing);
      throw new EmbeddingsDisabledError(disabledReason ?? err.message);
    }
    throw err;
  }
}

function currentUnavailableReason(): string | null {
  if (!unavailableReason) return null;
  if (Date.now() < unavailableUntil) return unavailableReason;
  unavailableReason = null;
  unavailableUntil = 0;
  return null;
}

function markTemporarilyUnavailable(message: string): void {
  unavailableReason = firstLine(message);
  unavailableUntil = Date.now() + EMBEDDING_RETRY_COOLDOWN_MS;
  log.warn(
    `[memory] embedding model load failed; semantic search will retry after ${Math.ceil(EMBEDDING_RETRY_COOLDOWN_MS / 1_000)}s.`,
  );
  log.warn('[memory] underlying transient error:', message);
}

function markDisabled(message: string, optionalPeerMissing = false): void {
  if (disabledReason) return;
  disabledReason = firstLine(message);
  if (optionalPeerMissing) {
    // Not a fault: the base npm install deliberately omits the ML peers and the
    // README documents that as supported. Reporting it as an error made every
    // lean install look damaged on its first chat, so state it once and move on.
    log.info(`[memory] vector memory is off — ${disabledReason}`);
    return;
  }
  // Loud once with the underlying model/runtime error. Subsequent callers get
  // the short `EmbeddingsDisabledError`.
  log.error(
    '[memory] failed to load embedding pipeline; vector memory is now disabled for this process.',
  );
  log.error('[memory] underlying error:', message);
}

/**
 * Close for service shutdown: refuse new work (it would start a worker, or
 * load the model in-process, as the process exits), cancel what is in flight,
 * then terminate the worker once it is idle, waiting at most `drainMs`.
 *
 * The cancel is what makes the wait short: a first-run model download stops at
 * once, and an embedding run stops at its next sub-batch. Without it the drain
 * expired with the download still going, and every caller awaiting that
 * embedding (index enrichment among them) held shutdown until the app's quit
 * timeout.
 */
export async function shutdownEmbeddings(drainMs: number): Promise<void> {
  closed = true;
  idleRelease.cancel();
  const w = worker;
  if (!w) {
    // In-process fallback: any run in flight is on this thread.
    cancelInFlightModelWork();
    return;
  }
  if (pending.size > 0) w.postMessage({ cancel: true });
  if (await retireModelWorker(w, () => pending.size === 0, drainMs)) {
    if (worker === w) worker = null;
    return;
  }
  log.warn('[memory] an embedding was still running at shutdown; leaving its worker to exit');
}

/** Reopen after shutdown — an embedded service can be started again in the same process. */
export function openEmbeddings(): void {
  closed = false;
}

/** Embed `texts`, preferring the worker and degrading to in-process. */
async function embedMany(texts: string[]): Promise<number[][]> {
  if (closed) throw new EmbeddingsShuttingDownError();
  if (disabledByEnv()) throw new EmbeddingsDisabledError(ENV_DISABLED_REASON);
  if (disabledReason) throw new EmbeddingsDisabledError(disabledReason);
  const temporaryReason = currentUnavailableReason();
  if (temporaryReason) throw new EmbeddingsUnavailableError(temporaryReason);
  if (pipelineStatus === 'cold') pipelineStatus = 'warming';
  try {
    const w = ensureWorker();
    if (w) {
      try {
        const vectors = await sendToWorker(w, texts);
        pipelineStatus = 'ready';
        return vectors;
      } catch (err) {
        // A retryable pipeline-load failure already has a cooldown and should not
        // immediately repeat the same download in-process.
        if (err instanceof EmbeddingsUnavailableError) throw err;
        // The model is unloadable — the worker tagged it fatal and we've already
        // set disabledReason. Surface the canonical error.
        if (disabledReason) throw new EmbeddingsDisabledError(disabledReason);
        // Transient worker failure (it crashed mid-request and we rejected the
        // in-flight call). Fall through so this call still completes in-process.
        log.warn(`[memory] embed via worker failed; retrying in-process: ${describe(err)}`);
      }
    }
    const vectors = await embedInProcess(texts);
    pipelineStatus = 'ready';
    return vectors;
  } catch (err) {
    if (!disabledReason && !currentUnavailableReason()) pipelineStatus = 'cold';
    throw err;
  }
}

// ── knowledge-catalog profiles ─────────────────────────────────────────────

/** Per-profile outages; a public catalog's model failing to download must not disable memory. */
const profileOutages = new Map<string, { reason: string; until: number; permanent: boolean }>();

function markProfileUnavailable(profileId: string, message: string, permanent: boolean): void {
  profileOutages.set(profileId, {
    reason: firstLine(message),
    until: permanent ? Number.POSITIVE_INFINITY : Date.now() + EMBEDDING_RETRY_COOLDOWN_MS,
    permanent,
  });
  log.warn(
    `[memory] knowledge profile ${profileId} failed to load${permanent ? '' : `; semantic search for its catalogs retries after ${Math.ceil(EMBEDDING_RETRY_COOLDOWN_MS / 1_000)}s`}: ${firstLine(message)}`,
  );
}

function profileOutage(profileId: string): string | null {
  const outage = profileOutages.get(profileId);
  if (!outage) return null;
  if (Date.now() < outage.until) return outage.reason;
  profileOutages.delete(profileId);
  return null;
}

/**
 * True when a catalog's profile IS the daemon's own embedder — the same
 * pinned model files, tokenizer, pooling, instruction and width — so query
 * vectors from `embedQuery` can be reused without loading a second model.
 * A bare repo-string match is not enough: an instruction-prefix or precision
 * difference silently changes vectors. This is the declarative half; whether
 * the daemon's cached files really are those bytes is `daemonEmbedderVerified`'s
 * call, made once the pipeline has run.
 */
export function sharesDaemonEmbedder(profile: KnowledgeEmbeddingProfile): boolean {
  const pin = daemonEmbedderPin();
  return (
    pin !== null &&
    sameVectorSpace(pin, profile) &&
    profile.queryInstruction === queryInstruction() &&
    profile.dimensions === (Number(process.env.GEZEL_EMBED_DIM) || 384)
  );
}

/**
 * Embed a knowledge-catalog QUERY in the catalog's own vector space. Reuses
 * the daemon pipeline when the profile matches it; otherwise loads the
 * profile's model (worker-first, in-process fallback) under a per-profile
 * outage cooldown, so one catalog's missing model never darkens the others.
 */
export async function embedKnowledgeQuery(
  text: string,
  profile: KnowledgeEmbeddingProfile,
  opts: {
    onDownloadProgress?: (progress: ModelDownloadProgress) => void;
    localFilesOnly?: boolean;
  } = {},
): Promise<number[]> {
  const { onDownloadProgress, localFilesOnly = false } = opts;
  if (closed) throw new EmbeddingsShuttingDownError();
  // The default daemon pipeline may fetch weights on a cold load.
  if (!localFilesOnly && sharesDaemonEmbedder(profile)) {
    const vector = await embedQuery(text);
    if (await daemonEmbedderVerified()) return vector;
    // The daemon's copy of the model is not provably the profile's bytes;
    // fall through to the profile's own pinned, verified load.
  }
  if (disabledByEnv()) throw new EmbeddingsDisabledError(ENV_DISABLED_REASON);
  const outage = profileOutage(profile.id);
  if (outage) throw new EmbeddingsUnavailableError(`profile ${profile.id}: ${outage}`);
  const w = ensureWorker();
  if (w) {
    try {
      const [vector] = await sendToWorker(w, [text], profile, onDownloadProgress, localFilesOnly);
      return vector ?? [];
    } catch (err) {
      if (err instanceof EmbeddingsUnavailableError) throw err;
      log.warn(`[memory] profile embed via worker failed; retrying in-process: ${describe(err)}`);
    }
  }
  try {
    const [vector] = await runProfileQueryEmbed(
      [text],
      profile,
      onDownloadProgress,
      localFilesOnly,
    );
    return vector ?? [];
  } catch (err) {
    if (err instanceof PipelineLoadError) {
      if (!localFilesOnly) markProfileUnavailable(profile.id, err.message, !err.retryable);
      throw new EmbeddingsUnavailableError(`profile ${profile.id}: ${firstLine(err.message)}`);
    }
    throw err;
  }
}

function firstLine(s: string): string {
  const idx = s.indexOf('\n');
  return idx < 0 ? s : s.slice(0, idx);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function embed(text: string): Promise<number[]> {
  const [vector] = await embedMany([passageInstruction() + text]);
  return vector ?? [];
}

/**
 * Embed a SEARCH QUERY. Same pipeline as `embed`, but prepends the model's
 * query-side retrieval instruction when it has one (bge-*: an English
 * instruction sentence; e5-*: "query: "); for symmetric models this is
 * identical to `embed`. Indexed passages go through `embed`/`embedBatch`,
 * which apply the PASSAGE-side prefix where the family has one (e5 only) —
 * the asymmetry is the whole point. Every query-side call site (content
 * search, memory recall, unified search) routes here so the prefixes stay in
 * exactly one place. NOTE: this must NOT delegate to `embed`, which would
 * stack the passage prefix onto the query.
 */
export async function embedQuery(text: string): Promise<number[]> {
  const [vector] = await embedMany([queryInstruction() + text]);
  return vector ?? [];
}

export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const prefix = passageInstruction();
  return embedMany(prefix ? texts.map((text) => prefix + text) : texts);
}

/**
 * Load the embedding pipeline ahead of the first real caller.
 *
 * The model loads lazily on first use, and that load was measured at ~41s on
 * a fresh install (mostly the download). Whoever arrives first pays it. The
 * daemon used to warm it 20 s after every boot; it now warms when the person
 * is about to need it (a chat is opened), and the worker unloads again after
 * `GEZEL_EMBED_IDLE_MS` (15 min) without a request, so an idle daemon does not hold
 * the model.
 *
 * Never throws: embeddings being disabled or unavailable is a supported
 * configuration, and the callers already degrade to keyword-only search.
 */
export async function warmEmbeddings(): Promise<boolean> {
  if (closed || disabledByEnv() || disabledReason) return false;
  if (pipelineStatus === 'ready') return true;
  // Warm only through the worker. Without one (tests, or a worker that keeps
  // crashing) a warm would load the model on this thread, and in a process
  // about to exit that load can abort it; real calls still fall back.
  if (!ensureWorker()) return false;
  try {
    await embed('warm');
    return true;
  } catch {
    return false;
  }
}
