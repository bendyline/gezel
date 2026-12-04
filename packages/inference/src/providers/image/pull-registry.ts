import { type ImageModelPullEvent, createLogger } from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import { ModelPullStarts } from '../../models/pull-starts.js';
import type { ImageLoraPullSpec, ImageModelPullSpec, ImageProvider } from './types.js';

const log = createLogger('image-pulls');

/**
 * Snapshot of one in-flight (or recently-finished) image-model pull.
 * Exposed to the UI via `GET /api/image-gen/pulls` so a client that
 * mounted after the pull started can still render an accurate
 * progress bar without subscribing to the live SSE.
 */
export interface ActiveImagePull {
  id: string;
  startedAt: string;
  bytesWritten: number;
  /** Best-known total. Zero until the first `progress` event arrives. */
  totalBytes: number;
  /** Present when the shared downloader is between retry attempts. */
  retrying?: { attempt: number; maxAttempts: number; delayMs: number; reason: string };
  /** Set once a terminal event has been observed (done or error). */
  finished: boolean;
  /** Set when the pull errored — kept on the snapshot so reconnecting clients see the failure. */
  error?: string;
}

type Listener = (event: ImageModelPullEvent) => void;

/**
 * Where pulls get their provider: the service's routing manager, or the
 * hosted inference's local provider. Read on every pull so a provider reset
 * (an engine binary swap) is picked up.
 */
export interface ImageProviderSource {
  current(): Promise<Pick<ImageProvider, 'pullModel'>>;
}

interface Entry {
  controller: AbortController;
  snapshot: ActiveImagePull;
  listeners: Set<Listener>;
}

/** One download the registry runs: its expected size and the event stream. */
export interface ImagePullJob {
  totalBytes: number;
  run(signal: AbortSignal): AsyncIterable<ImageModelPullEvent>;
}

/** Turns a catalog id into a pull, or `null` for an id the catalog lacks. */
export type ImagePullResolver = (id: string) => Promise<ImagePullJob | null>;

/**
 * How long a finished pull (done OR error) stays in the registry after
 * the terminal event. Long enough that a client polling once per second
 * sees the final state on reconnect; short enough that the catalog UI's
 * "Installed" row gets to take over.
 */
const FINISHED_TTL_MS = 8_000;

/**
 * Owns the lifecycle of every in-flight image-model pull.
 *
 * Pulls used to be tied 1:1 to the HTTP request that started them — when
 * the client disconnected (navigated away from Settings → Image
 * generation), the SSE loop exited, the async generator closed, and the
 * download was aborted by the .partial-leaves-resumable code path. A
 * returning client had no record the pull ever existed.
 *
 * The registry decouples those two: the pull runs in the background owned
 * by this object, and HTTP requests are just consumers that subscribe to
 * the live event stream + the cached snapshot. Disconnect detaches the
 * consumer; the pull keeps going. Cancel is now an explicit `DELETE
 * /pulls/:id` rather than a side-effect of closing the fetch.
 */
export class ImageModelPullRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly starting = new ModelPullStarts<ActiveImagePull>();
  private readonly resolve: ImagePullResolver;
  private readonly kind: string;

  /**
   * Image models by default; `resolve` makes it a registry for another kind
   * of download (LoRAs), whose ids then never share keys with models.
   */
  constructor(
    opts:
      | { imageProvider: ImageProviderSource; catalog: CatalogService }
      | { resolve: ImagePullResolver; kind: string },
  ) {
    if ('resolve' in opts) {
      this.resolve = opts.resolve;
      this.kind = opts.kind;
    } else {
      this.resolve = imageModelPullResolver(opts.imageProvider, opts.catalog);
      this.kind = 'image-model';
    }
  }

  /**
   * Start a pull for `id`. Idempotent — when a pull is already in flight
   * for this id, returns the existing snapshot and does not kick off a
   * second download. Throws if the catalog id is unknown.
   *
   * The pull itself runs in a detached `void` task; this method returns
   * synchronously-claimed state so callers can immediately subscribe
   * without racing the first event.
   */
  async start(id: string): Promise<{ snapshot: ActiveImagePull; alreadyRunning: boolean }> {
    const existing = this.entries.get(id);
    if (existing && !existing.snapshot.finished) {
      return { snapshot: { ...existing.snapshot }, alreadyRunning: true };
    }

    return this.starting.start(id, (controller) => this.startPull(id, controller));
  }

  private async startPull(id: string, controller: AbortController): Promise<ActiveImagePull> {
    // Resolve the catalog entry up-front so we can fail fast with a
    // proper 404 rather than emitting a 200 + error SSE for "unknown id".
    const job = await this.resolve(id);
    controller.signal.throwIfAborted();
    if (!job) throw new UnknownImageModelError(id, this.kind);

    const snapshot: ActiveImagePull = {
      id,
      startedAt: new Date().toISOString(),
      bytesWritten: 0,
      totalBytes: job.totalBytes,
      finished: false,
    };
    const entry: Entry = { snapshot, listeners: new Set(), controller };
    this.entries.set(id, entry);

    void this.consume(id, job, entry.controller.signal);

    return { ...snapshot };
  }

  list(): ActiveImagePull[] {
    return Array.from(this.entries.values()).map((e) => ({ ...e.snapshot }));
  }

  get(id: string): ActiveImagePull | null {
    const entry = this.entries.get(id);
    return entry ? { ...entry.snapshot } : null;
  }

  /**
   * Subscribe to live events for an in-flight pull. On subscribe, the
   * registry immediately delivers a synthetic event reflecting the last
   * known snapshot — without it, a late subscriber to a paused (between
   * retry attempts) or just-started pull would see nothing until the
   * next real event, leaving the UI's progress bar blank.
   *
   * Returns `null` when no entry exists for `id` so the caller can
   * 404. Returns an unsubscribe function otherwise; calling it removes
   * the listener but does NOT cancel the pull — disconnect ≠ cancel.
   */
  subscribe(id: string, listener: Listener): (() => void) | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    entry.listeners.add(listener);
    // Replay the current state so the UI renders immediately.
    this.replaySnapshot(entry.snapshot, listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  /**
   * Cancel an in-flight pull. The shared downloader observes the abort,
   * leaves the `.partial` in place for resume, and surfaces an `error`
   * event whose snapshot stays in the registry for `FINISHED_TTL_MS`.
   * Returns true when a live entry was aborted.
   */
  cancel(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.snapshot.finished) return this.starting.cancel(id);
    entry.controller.abort();
    return true;
  }

  /** Test-only: drop everything so a fresh test starts clean. */
  clear(): void {
    this.starting.clear();
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear();
  }

  private replaySnapshot(snapshot: ActiveImagePull, listener: Listener): void {
    // The order matters: deliver any in-progress retry banner LAST so it
    // overrides the bare progress bar in the UI's state machine.
    listener({
      type: 'progress',
      bytesWritten: snapshot.bytesWritten,
      ...(snapshot.totalBytes > 0 ? { totalBytes: snapshot.totalBytes } : {}),
    });
    if (snapshot.retrying) listener({ type: 'retrying', ...snapshot.retrying });
    if (snapshot.error) listener({ type: 'error', error: snapshot.error });
    if (snapshot.finished && !snapshot.error) listener({ type: 'done', id: snapshot.id });
  }

  private async consume(id: string, job: ImagePullJob, signal: AbortSignal): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    try {
      for await (const event of job.run(signal)) {
        this.applyEvent(entry, event);
        this.broadcast(entry, event);
        if (event.type === 'done' || event.type === 'error') break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errorEvent: ImageModelPullEvent = { type: 'error', error: message };
      this.applyEvent(entry, errorEvent);
      this.broadcast(entry, errorEvent);
      log.warn(`[pull-registry] ${id} crashed: ${message}`);
    } finally {
      entry.snapshot.finished = true;
      // Keep the snapshot around briefly so a client mid-reconnect still
      // sees the terminal state on `list()` / `subscribe()`. Then garbage
      // collect.
      const timer = setTimeout(() => {
        if (this.entries.get(id) === entry) this.entries.delete(id);
      }, FINISHED_TTL_MS);
      timer.unref?.();
    }
  }

  private applyEvent(entry: Entry, event: ImageModelPullEvent): void {
    const s = entry.snapshot;
    // Publish terminal state before generator cleanup can yield to a new subscriber.
    if (event.type === 'done' || event.type === 'error') s.finished = true;
    if (event.type === 'progress') {
      s.bytesWritten = event.bytesWritten;
      if (event.totalBytes !== undefined) s.totalBytes = event.totalBytes;
      delete s.retrying;
    } else if (event.type === 'retrying') {
      s.retrying = {
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        reason: event.reason,
      };
    } else if (event.type === 'error') {
      s.error = event.error;
      delete s.retrying;
    } else if (event.type === 'done') {
      delete s.retrying;
    }
  }

  private broadcast(entry: Entry, event: ImageModelPullEvent): void {
    for (const listener of entry.listeners) {
      try {
        listener(event);
      } catch (err) {
        log.warn(`[pull-registry] listener threw: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
}

export class UnknownImageModelError extends Error {
  constructor(
    public readonly id: string,
    kind = 'image-model',
  ) {
    super(`unknown ${kind}: ${id}`);
    this.name = 'UnknownImageModelError';
  }
}

function imageModelPullResolver(
  imageProvider: ImageProviderSource,
  catalog: CatalogService,
): ImagePullResolver {
  return async (id) => {
    const item = await catalog.get('image-model', id);
    if (!item || item.manifest.kind !== 'image-model') return null;
    const manifest = item.manifest;
    const spec: ImageModelPullSpec = {
      downloadUrl: manifest.downloadUrl,
      sha256: manifest.sha256,
      approxSizeBytes: manifest.approxSizeBytes,
      name: manifest.name,
      weightsKind: manifest.weightsKind,
      ...(manifest.supportsImg2Img !== undefined
        ? { supportsImg2Img: manifest.supportsImg2Img }
        : {}),
      ...(manifest.referenceImages ? { referenceImages: manifest.referenceImages } : {}),
      ...(manifest.editOnly !== undefined ? { editOnly: manifest.editOnly } : {}),
      auxiliaryFiles: manifest.auxiliaryFiles.map((aux) => ({
        role: aux.role,
        downloadUrl: aux.downloadUrl,
        sha256: aux.sha256,
        approxSizeBytes: aux.approxSizeBytes,
      })),
    };
    return {
      totalBytes:
        manifest.approxSizeBytes +
        manifest.auxiliaryFiles.reduce((n, f) => n + f.approxSizeBytes, 0),
      async *run(signal) {
        const provider = await imageProvider.current();
        yield* provider.pullModel(id, spec, signal);
      },
    };
  };
}

/**
 * LoRA pulls: the catalog's `image-lora` entries, installed by whichever
 * provider owns the engine. A provider without LoRA support fails the pull
 * with a plain message.
 */
export function imageLoraPullResolver(
  imageProvider: { current(): Promise<Pick<ImageProvider, 'pullLora'>> },
  catalog: CatalogService,
): ImagePullResolver {
  return async (id) => {
    const item = await catalog.get('image-lora', id);
    if (!item || item.manifest.kind !== 'image-lora') return null;
    const manifest = item.manifest;
    const spec: ImageLoraPullSpec = {
      downloadUrl: manifest.downloadUrl,
      sha256: manifest.sha256,
      approxSizeBytes: manifest.approxSizeBytes,
      name: manifest.name,
      baseModels: manifest.baseModels,
      purpose: manifest.purpose,
      strength: manifest.strength,
      ...(manifest.prompt ? { prompt: manifest.prompt } : {}),
      ...(manifest.render ? { render: manifest.render } : {}),
    };
    return {
      totalBytes: manifest.approxSizeBytes,
      async *run(signal) {
        const provider = await imageProvider.current();
        if (!provider.pullLora) {
          throw new Error('This image engine cannot add styles or fast mode.');
        }
        yield* provider.pullLora(id, spec, signal);
      },
    };
  };
}
