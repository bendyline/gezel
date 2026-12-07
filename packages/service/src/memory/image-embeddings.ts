/**
 * Public image-embedding API — the lane-A entry point the enrichment tier
 * calls. Structural copy of embeddings.ts with independent state: its own
 * worker ('image-embeddings' entry), its own crash counter, its own sticky
 * disabledReason and retry cooldown — so an image-model failure reads as
 * "image similarity is off", never as a text-search outage (and vice versa).
 *
 * Failure surface, by blast radius:
 *   - per-image: returned as data in the outcome list (terminal skip or
 *     retryable error) — the gate in ContentIndex.embedImages consumes them.
 *   - pipeline: the model itself won't load → ONE loud log, then the sticky
 *     short marker error. optionalPeerMissing (no @huggingface/transformers)
 *     is a supported npm configuration and logs quietly at info.
 */

import { Worker } from 'node:worker_threads';
import { createLogger } from '@bendyline/gezel';
import { PipelineLoadError } from '@bendyline/gezel-inference/internal/memory/embed-core';
import { registerWorkerProbe } from '@bendyline/gezel-inference/internal/perf/footprint';
import {
  createIdleRelease,
  idleMsFromEnv,
} from '@bendyline/gezel-inference/internal/utils/idle-release';
import { retireModelWorker } from '@bendyline/gezel-inference/internal/utils/retire-model-worker';
import { findServiceWorkerEntry } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import { disableOnnxRuntimeTelemetry } from '@bendyline/gezel/native';
import { type FaceDetectOutcome, type FaceModelPaths, runFaceDetect } from './face-embed-core.js';
import {
  type ImageEmbedJob,
  type ImageEmbedOutcome,
  type MediaEmbedJob,
  type MediaEmbedOutcome,
  imageTokenBudget,
  runImageEmbed,
  runMediaEmbed,
} from './image-embed-core.js';

export type { ImageEmbedJob, ImageEmbedOutcome } from './image-embed-core.js';
export type { DetectedFaceResult, FaceDetectOutcome, FaceModelPaths } from './face-embed-core.js';

const log = createLogger('memory');

export class ImageEmbeddingsDisabledError extends Error {
  readonly code: string = 'IMAGE_EMBEDDINGS_DISABLED';
  readonly retryable: boolean = false;
  constructor(reason: string) {
    super(`image embeddings disabled: ${reason}`);
    this.name = 'ImageEmbeddingsDisabledError';
  }
}

/** A recoverable model-load outage currently held behind a retry cooldown. */
export class ImageEmbeddingsUnavailableError extends ImageEmbeddingsDisabledError {
  override readonly code = 'IMAGE_EMBEDDINGS_UNAVAILABLE';
  override readonly retryable = true;
  constructor(reason: string) {
    super(reason);
    this.name = 'ImageEmbeddingsUnavailableError';
    this.message = `image embeddings temporarily unavailable: ${reason}`;
  }
}

let disabledReason: string | null = null;
let unavailableReason: string | null = null;
let unavailableUntil = 0;

// Face-lane failure state is deliberately SEPARATE: the shared worker runs
// both models, but a face-model failure must read as "face recognition is
// off", never take lane A (visual similarity) down with it.
let faceDisabledReason: string | null = null;
let faceUnavailableReason: string | null = null;
let faceUnavailableUntil = 0;

const RETRY_COOLDOWN_MS = 60_000;
const ENV_DISABLED_REASON = 'disabled by GEZEL_DISABLE_IMAGE_EMBEDDINGS';

function disabledByEnv(): boolean {
  const raw = process.env.GEZEL_DISABLE_IMAGE_EMBEDDINGS;
  return raw === '1' || raw?.toLowerCase() === 'true';
}

export function imageEmbeddingsDisabledReason(): string | null {
  return disabledByEnv()
    ? ENV_DISABLED_REASON
    : (disabledReason ?? workerFailureReason ?? currentUnavailableReason());
}

/**
 * Why the media-search manager keeps the media tier closed (setting off,
 * model not installed), or null. Null by default, so a daemon or test that
 * never constructs the manager behaves as before.
 */
let mediaSearchGateReason: string | null = null;

export function setMediaSearchGate(reason: string | null): void {
  mediaSearchGateReason = reason;
}

/**
 * Cheap per-batch gate for the enrichment tier: flags only, no model load.
 * The first real embed classifies a missing peer / unloadable model and makes
 * this report it from then on.
 */
export function imageEmbedAvailability(): { ok: boolean; reason?: string } {
  const reason = mediaSearchGateReason ?? imageEmbeddingsDisabledReason();
  return reason ? { ok: false, reason } : { ok: true };
}

/**
 * Video and audio (the media tier's windows) need more than images do: the
 * audio encoder on disk and a system ffmpeg. Closed until the media-search
 * manager has checked both; failures here never close the image lane.
 */
let audioVideoGateReason: string | null = 'video and audio indexing has not been checked yet';
let audioVideoUnavailableReason: string | null = null;
let audioVideoUnavailableUntil = 0;

export function setAudioVideoGate(reason: string | null): void {
  audioVideoGateReason = reason;
}

export function audioVideoEmbedAvailability(): { ok: boolean; reason?: string } {
  if (audioVideoUnavailableReason && Date.now() >= audioVideoUnavailableUntil) {
    audioVideoUnavailableReason = null;
  }
  const reason =
    audioVideoGateReason ??
    mediaSearchGateReason ??
    imageEmbeddingsDisabledReason() ??
    audioVideoUnavailableReason;
  return reason ? { ok: false, reason } : { ok: true };
}

/** Face-lane availability for callers (config opt-in is checked elsewhere). */
export function faceEmbedAvailability(): { ok: boolean; reason?: string } {
  const reason = faceDisabledReason ?? workerFailureReason ?? currentFaceUnavailableReason();
  return reason ? { ok: false, reason } : { ok: true };
}

// ── worker plumbing (mirror of embeddings.ts) ─────────────────────────────

type AnyOutcomes = ImageEmbedOutcome[] | FaceDetectOutcome[] | MediaEmbedOutcome[];

interface Pending {
  kind: 'image' | 'faces' | 'media';
  resolve: (results: AnyOutcomes) => void;
  reject: (err: unknown) => void;
}

interface WorkerReply {
  id: number;
  results?: AnyOutcomes;
  error?: string;
  fatal?: boolean;
  retryable?: boolean;
  optionalPeerMissing?: boolean;
}

let worker: Worker | null = null;
let workerUsable = true;
/** Set by service shutdown: no new worker or request until reopened. */
let closed = false;
const allowTestFallback = Boolean(process.env.VITEST);
let workerFailureReason: string | null = null;
let crashCount = 0;
let nextId = 1;
const pending = new Map<number, Pending>();

/**
 * How long the worker stays up after its last photo, video window or face.
 * Its models (the media-search encoders, the face models) are hundreds of
 * megabytes and are reloaded from disk in seconds; an index pass keeps the
 * worker busy, so this only releases it between passes.
 */
const IMAGE_EMBED_IDLE_MS = 10 * 60_000;

const idleRelease = createIdleRelease({
  idleMs: idleMsFromEnv('GEZEL_IMAGE_EMBED_IDLE_MS', IMAGE_EMBED_IDLE_MS),
  isBusy: () => pending.size > 0,
  release: () => retireIdleWorker(),
});

registerWorkerProbe('image-embedder', () => worker !== null);

/**
 * Let an idle worker go. Every request goes through `pending`, so an empty map
 * means the worker is between runs and safe to terminate. Detached first, so
 * its exit is not counted as a crash.
 */
function retireIdleWorker(): void {
  const w = worker;
  if (!w || closed) return;
  if (pending.size > 0) {
    idleRelease.touch();
    return;
  }
  worker = null;
  void w.terminate().catch(() => {});
  log.info('[memory] image analysis models unloaded while idle');
}

function workerEntry(): string | null {
  if (process.env.VITEST) return null;
  return findServiceWorkerEntry(import.meta.url, 'image-embeddings');
}

function ensureWorker(): Worker | null {
  if (closed || !workerUsable) return null;
  if (worker) return worker;
  const entry = workerEntry();
  if (!entry) {
    workerUsable = false;
    if (!allowTestFallback) workerFailureReason = 'image-embedding worker entry is missing';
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
    w.unref();
    worker = w;
    return w;
  } catch (err) {
    log.warn(
      `[memory] image-embed worker failed to start; image analysis is disabled: ${describe(err)}`,
    );
    workerUsable = false;
    workerFailureReason = `image-embedding worker failed to start: ${describe(err)}`;
    return null;
  }
}

function onMessage(msg: WorkerReply): void {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  idleRelease.touch();
  if (msg.error) {
    if (p.kind === 'media') {
      // Video/audio failures (no ffmpeg, a missing audio encoder) cool down
      // their own lane; the image lane keeps working.
      if (msg.retryable || msg.fatal) {
        audioVideoUnavailableReason = firstLine(msg.error);
        audioVideoUnavailableUntil = Date.now() + RETRY_COOLDOWN_MS;
        p.reject(new ImageEmbeddingsUnavailableError(audioVideoUnavailableReason));
      } else {
        p.reject(new Error(msg.error));
      }
      return;
    }
    if (p.kind === 'faces') {
      // Attribute the failure to the face lane only.
      if (msg.fatal) markFaceDisabled(msg.error, msg.optionalPeerMissing ?? false);
      if (msg.retryable) {
        markFaceTemporarilyUnavailable(msg.error);
        p.reject(new ImageEmbeddingsUnavailableError(faceUnavailableReason ?? msg.error));
      } else {
        p.reject(new Error(msg.error));
      }
      return;
    }
    if (msg.fatal) markDisabled(msg.error, msg.optionalPeerMissing ?? false);
    if (msg.retryable) {
      markTemporarilyUnavailable(msg.error);
      p.reject(new ImageEmbeddingsUnavailableError(unavailableReason ?? msg.error));
    } else {
      p.reject(new Error(msg.error));
    }
    return;
  }
  p.resolve(msg.results ?? []);
}

function onWorkerDown(reason: string): void {
  const dead = worker;
  worker = null;
  if (dead) void dead.terminate().catch(() => {});
  const inflight = Array.from(pending.values());
  pending.clear();
  for (const p of inflight) p.reject(new Error(`image-embed worker stopped: ${reason}`));
  crashCount++;
  if (crashCount >= 3) {
    workerUsable = false;
    workerFailureReason = `image-embedding worker crashed ${crashCount} times (last: ${reason})`;
    log.warn(
      `[memory] image-embed worker crashed ${crashCount} times; image analysis is disabled until restart. Last: ${reason}`,
    );
  }
}

const SHUTTING_DOWN = 'the service is shutting down';

/**
 * Close for service shutdown: refuse new work, then terminate the worker once
 * its in-flight work has finished, waiting at most `drainMs` (see
 * retire-model-worker.ts for why it must never be torn down mid-run).
 */
export async function shutdownImageEmbeddings(drainMs: number): Promise<void> {
  closed = true;
  idleRelease.cancel();
  const w = worker;
  if (!w) return;
  if (await retireModelWorker(w, () => pending.size === 0, drainMs)) {
    if (worker === w) worker = null;
    return;
  }
  log.warn('[memory] an image analysis was still running at shutdown; leaving its worker to exit');
}

/** Reopen after shutdown — an embedded service can be started again in the same process. */
export function openImageEmbeddings(): void {
  closed = false;
}

function sendToWorker(w: Worker, images: ImageEmbedJob[]): Promise<ImageEmbedOutcome[]> {
  const id = nextId++;
  return new Promise<AnyOutcomes>((resolve, reject) => {
    pending.set(id, { kind: 'image', resolve, reject });
    idleRelease.touch();
    w.postMessage({ id, kind: 'image', images, budget: imageTokenBudget() });
  }) as Promise<ImageEmbedOutcome[]>;
}

function sendMediaToWorker(w: Worker, media: MediaEmbedJob[]): Promise<MediaEmbedOutcome[]> {
  const id = nextId++;
  return new Promise<AnyOutcomes>((resolve, reject) => {
    pending.set(id, { kind: 'media', resolve, reject });
    idleRelease.touch();
    w.postMessage({ id, kind: 'media', media, budget: imageTokenBudget() });
  }) as Promise<MediaEmbedOutcome[]>;
}

/**
 * Embed audio and video files window by window (the media tier). Same
 * worker as images; the direct path is test-only.
 */
export async function embedMediaFiles(media: MediaEmbedJob[]): Promise<MediaEmbedOutcome[]> {
  if (media.length === 0) return [];
  if (closed) throw new ImageEmbeddingsUnavailableError(SHUTTING_DOWN);
  const availability = audioVideoEmbedAvailability();
  if (!availability.ok) {
    throw new ImageEmbeddingsUnavailableError(availability.reason ?? 'unavailable');
  }
  const w = ensureWorker();
  if (w) return sendMediaToWorker(w, media);
  if (!allowTestFallback) {
    throw new ImageEmbeddingsUnavailableError(
      workerFailureReason ?? 'image-embedding worker is unavailable',
    );
  }
  return runMediaEmbed(media);
}

function sendFacesToWorker(
  w: Worker,
  images: ImageEmbedJob[],
  models: FaceModelPaths,
): Promise<FaceDetectOutcome[]> {
  const id = nextId++;
  return new Promise<AnyOutcomes>((resolve, reject) => {
    pending.set(id, { kind: 'faces', resolve, reject });
    idleRelease.touch();
    w.postMessage({ id, kind: 'faces', images, models });
  }) as Promise<FaceDetectOutcome[]>;
}

async function embedInProcess(images: ImageEmbedJob[]): Promise<ImageEmbedOutcome[]> {
  try {
    return await runImageEmbed(images);
  } catch (err) {
    if (err instanceof PipelineLoadError) {
      if (err.retryable) {
        markTemporarilyUnavailable(err.message);
        throw new ImageEmbeddingsUnavailableError(unavailableReason ?? err.message);
      }
      markDisabled(err.message, err.optionalPeerMissing);
      throw new ImageEmbeddingsDisabledError(disabledReason ?? err.message);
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
  unavailableUntil = Date.now() + RETRY_COOLDOWN_MS;
  log.warn(
    `[memory] image-embed model load failed; visual similarity will retry after ${Math.ceil(RETRY_COOLDOWN_MS / 1_000)}s.`,
  );
  log.warn('[memory] underlying transient error:', message);
}

function markDisabled(message: string, optionalPeerMissing = false): void {
  if (disabledReason) return;
  disabledReason = firstLine(message);
  if (optionalPeerMissing) {
    log.info(`[memory] visual image similarity is off — ${disabledReason}`);
    return;
  }
  log.error(
    '[memory] failed to load the image-embed model; visual similarity is now disabled for this process.',
  );
  log.error('[memory] underlying error:', message);
}

function currentFaceUnavailableReason(): string | null {
  if (!faceUnavailableReason) return null;
  if (Date.now() < faceUnavailableUntil) return faceUnavailableReason;
  faceUnavailableReason = null;
  faceUnavailableUntil = 0;
  return null;
}

function markFaceTemporarilyUnavailable(message: string): void {
  faceUnavailableReason = firstLine(message);
  faceUnavailableUntil = Date.now() + RETRY_COOLDOWN_MS;
  log.warn(
    `[memory] face model load failed; face recognition will retry after ${Math.ceil(RETRY_COOLDOWN_MS / 1_000)}s.`,
  );
  log.warn('[memory] underlying transient error:', message);
}

function markFaceDisabled(message: string, optionalPeerMissing = false): void {
  if (faceDisabledReason) return;
  faceDisabledReason = firstLine(message);
  if (optionalPeerMissing) {
    log.info(`[memory] face recognition is off — ${faceDisabledReason}`);
    return;
  }
  log.error(
    '[memory] failed to load a face model; face recognition is now disabled for this process (visual similarity is unaffected).',
  );
  log.error('[memory] underlying error:', message);
}

function firstLine(s: string): string {
  const idx = s.indexOf('\n');
  return idx < 0 ? s : s.slice(0, idx);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Embed a batch of image files (absolute path + content hash) into per-image
 * outcomes. Production never retries untrusted image decoding in-process;
 * the direct path exists only because vitest has no built worker artifact.
 */
export async function embedImageFiles(images: ImageEmbedJob[]): Promise<ImageEmbedOutcome[]> {
  if (images.length === 0) return [];
  if (closed) throw new ImageEmbeddingsUnavailableError(SHUTTING_DOWN);
  if (disabledByEnv()) throw new ImageEmbeddingsDisabledError(ENV_DISABLED_REASON);
  if (disabledReason) throw new ImageEmbeddingsDisabledError(disabledReason);
  if (workerFailureReason) throw new ImageEmbeddingsUnavailableError(workerFailureReason);
  const temporaryReason = currentUnavailableReason();
  if (temporaryReason) throw new ImageEmbeddingsUnavailableError(temporaryReason);
  const w = ensureWorker();
  if (w) {
    try {
      return await sendToWorker(w, images);
    } catch (err) {
      if (err instanceof ImageEmbeddingsUnavailableError) throw err;
      if (disabledReason) throw new ImageEmbeddingsDisabledError(disabledReason);
      if (!allowTestFallback) {
        throw new ImageEmbeddingsUnavailableError(
          `image-embedding worker stopped: ${describe(err)}`,
        );
      }
    }
  }
  if (!allowTestFallback) {
    throw new ImageEmbeddingsUnavailableError(
      workerFailureReason ?? 'image-embedding worker is unavailable',
    );
  }
  return embedInProcess(images);
}

/**
 * Detect + embed faces in a batch of image files (lane B). Model files are
 * already on disk (the catalog downloads host-side); this routes to the
 * shared worker. The direct path is test-only. Failure state is face-scoped.
 */
export async function detectFaces(
  images: ImageEmbedJob[],
  models: FaceModelPaths,
): Promise<FaceDetectOutcome[]> {
  if (images.length === 0) return [];
  if (closed) throw new ImageEmbeddingsUnavailableError(SHUTTING_DOWN);
  if (faceDisabledReason) throw new ImageEmbeddingsDisabledError(faceDisabledReason);
  if (workerFailureReason) throw new ImageEmbeddingsUnavailableError(workerFailureReason);
  const temporaryReason = currentFaceUnavailableReason();
  if (temporaryReason) throw new ImageEmbeddingsUnavailableError(temporaryReason);
  const w = ensureWorker();
  if (w) {
    try {
      return await sendFacesToWorker(w, images, models);
    } catch (err) {
      if (err instanceof ImageEmbeddingsUnavailableError) throw err;
      if (faceDisabledReason) throw new ImageEmbeddingsDisabledError(faceDisabledReason);
      if (!allowTestFallback) {
        throw new ImageEmbeddingsUnavailableError(
          `image-embedding worker stopped: ${describe(err)}`,
        );
      }
    }
  }
  if (!allowTestFallback) {
    throw new ImageEmbeddingsUnavailableError(
      workerFailureReason ?? 'image-embedding worker is unavailable',
    );
  }
  try {
    return await runFaceDetect(images, models);
  } catch (err) {
    if (err instanceof PipelineLoadError) {
      if (err.retryable) {
        markFaceTemporarilyUnavailable(err.message);
        throw new ImageEmbeddingsUnavailableError(faceUnavailableReason ?? err.message);
      }
      markFaceDisabled(err.message, err.optionalPeerMissing);
      throw new ImageEmbeddingsDisabledError(faceDisabledReason ?? err.message);
    }
    throw err;
  }
}
