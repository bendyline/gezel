import { type AppCommandLine, AppModelSchema } from '@bendyline/gezel-client/app-models';
import type { GezelClient } from '@bendyline/gezel-client/node';
import type { GezelApp } from './client.js';
import { GezelSdkError } from './errors.js';
import type { ModelListEntry, RequestOptions } from './types.js';

export interface ModelDescriptor extends ModelListEntry {
  name: string;
  availability: NonNullable<ModelListEntry['availability']>;
  locality: NonNullable<ModelListEntry['locality']>;
  preparation: NonNullable<ModelListEntry['preparation']>;
}
export interface ModelProgress {
  phase: 'resolving' | 'engine' | 'downloading' | 'verifying' | 'preparing';
  percent?: number;
  message: string;
  bytesWritten?: number;
  totalBytes?: number;
}
export interface PrepareModelOptions extends RequestOptions {
  /** Explicit permission for this operation to download model data. Defaults to false. */
  allowDownload?: boolean;
  onProgress?(event: ModelProgress): void;
}
export interface ModelAdapter {
  list(options: RequestOptions): Promise<ModelListEntry[]>;
  /** Return the installed ID (a catalog ID may resolve to a native inventory ID). */
  prepare(id: string, options: PrepareModelOptions & { signal: AbortSignal }): Promise<string>;
  /** HTTP jobs can be shared with other apps; aborting their observation does not cancel them. */
  cancellation: 'observation' | 'download';
  /** Hosted engines can require preparation even when their weights are already present. */
  prepareAvailable?: boolean;
  /** Different models may be prepared at once. Without it, a second one is refused as `busy`. */
  preparesSeveral?: boolean;
  /** Absent where the models are not this app's to manage. */
  readonly imports?: ModelImports;
  readonly commandLines?: ModelCommandLines;
  cancelDownload?(model: ModelDescriptor, options: RequestOptions): Promise<boolean>;
  remove?(id: string, options: RequestOptions): Promise<void>;
}
/** What Gezel found out about a model from outside its catalog, before anything is added. */
export type ModelImportReview = Awaited<ReturnType<GezelClient['reviewModelImport']>>;
/** Models from outside the catalog. Nothing is added before it was reviewed and confirmed. */
export interface ModelImports {
  /**
   * Look at a Hugging Face model: a link, `owner/name` or `owner/name:QUANT`.
   * Downloads no weights. `file` picks another of the review's `choices`.
   */
  review(
    reference: string,
    options?: RequestOptions & { file?: string },
  ): Promise<ModelImportReview>;
  /** Copy GGUF files of one model in from this computer, and look at them. */
  reviewFiles(
    paths: readonly string[],
    options?: RequestOptions & {
      onProgress?(progress: { bytesWritten: number; totalBytes: number }): void;
    },
  ): Promise<ModelImportReview>;
  /**
   * Accept a review. Answers with the model's id. One from files is ready; one
   * from Hugging Face still has to be downloaded with `prepare`.
   */
  confirm(review: ModelImportReview, options?: RequestOptions): Promise<string>;
  /** Forget files that were copied in for a review. */
  discard(review: ModelImportReview): Promise<void>;
}
/**
 * Command lines that the person is signed in to, as models that answer with
 * text (ADR 0047). Those models run at the company behind each, so say that
 * before you send anything to one.
 */
export interface ModelCommandLines {
  /** Which the person has. Starts those programs, so call it when the person asks. */
  look(options?: RequestOptions): Promise<AppCommandLine[]>;
  /**
   * List a model from now on, once it answered a short question. That counts
   * towards the person's plan. Answers with its id; `remove` takes it out again.
   */
  add(commandLine: string, model: string, options?: RequestOptions): Promise<string>;
}
export interface ModelWatch {
  ready: Promise<void>;
  dispose(): Promise<void>;
}
export interface ModelManager {
  readonly cancellation: ModelAdapter['cancellation'];
  /** Absent like `remove`, and on a phone. */
  readonly imports?: ModelImports;
  /** Only where the app asked for them with `host.commandLines`. */
  readonly commandLines?: ModelCommandLines;
  list(options?: RequestOptions): Promise<ModelDescriptor[]>;
  inspect(id: string, options?: RequestOptions): Promise<ModelDescriptor | null>;
  prepare(id: string, options?: PrepareModelOptions): Promise<ModelDescriptor>;
  /**
   * Stop a model's download, whoever in this app started it. What it fetched
   * stays, and `prepare` continues there. False when none runs. Absent where
   * the models are not this app's to manage, as on the person's own Gezel.
   */
  cancelDownload?(id: string, options?: RequestOptions): Promise<boolean>;
  /** Delete a model's files, or what a stopped download left. Absent like `cancelDownload`. */
  remove?(id: string, options?: RequestOptions): Promise<void>;
  watch(
    listener: (models: ModelDescriptor[]) => void,
    options?: RequestOptions & {
      intervalMs?: number;
      onError?(error: GezelSdkError): void;
    },
  ): ModelWatch;
  close(): Promise<void>;
}
export function sdkError(error: unknown): GezelSdkError {
  if (error instanceof GezelSdkError) return error;
  const detail = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const aborted = detail.name === 'AbortError';
  return new GezelSdkError(
    aborted
      ? 'Operation cancelled'
      : typeof detail.message === 'string'
        ? detail.message.slice(0, 4096)
        : 'Gezel operation failed',
    {
      code: aborted
        ? 'aborted'
        : typeof detail.code === 'string' && detail.code.length <= 128
          ? detail.code
          : detail.name === 'ZodError'
            ? 'invalid_response'
            : 'runtime_error',
      cause: error,
    },
  );
}
export function notify<T>(listener: ((value: T) => void) | undefined, value: T): void {
  try {
    listener?.(value);
  } catch {
    /* An observer cannot own the operation's outcome. */
  }
}
export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
export function describeModel(value: ModelListEntry): ModelDescriptor {
  const parsed = AppModelSchema.safeParse(value);
  if (!parsed.success)
    throw new GezelSdkError('Invalid model descriptor', {
      code: 'invalid_response',
      cause: parsed.error,
    });
  const model = parsed.data;
  return {
    ...model,
    name: model.name ?? model.id,
    availability: model.availability ?? 'available',
    locality: model.locality ?? 'unknown',
    preparation: model.preparation ?? 'unknown',
  };
}
/** No implicit replacement of a person's selected model. Fallback is a caller policy. */
export function selectModel(
  models: readonly ModelDescriptor[],
  options: {
    preferredId?: string | null;
    fallback?: 'none' | 'first-ready' | 'prefer-system';
  } = {},
): ModelDescriptor | null {
  const preferred = models.find(
    (model) =>
      (model.id === options.preferredId ||
        (options.preferredId != null && model.aliases?.includes(options.preferredId))) &&
      model.availability === 'available',
  );
  if (preferred) return preferred;
  if (!options.fallback || options.fallback === 'none') return null;
  const ready = models.filter((model) => model.availability === 'available');
  return (
    (options.fallback === 'prefer-system'
      ? ready.find(
          (model) =>
            model.preparation === 'system-download' || model.preparation === 'system-settings',
        )
      : undefined) ??
    ready[0] ??
    null
  );
}
/** Shared model lifecycle, with no implicit preparation during list/inspect/watch. */
export function createModelManager(adapter: ModelAdapter): ModelManager {
  const lifetime = new AbortController();
  const tasks = new Set<Promise<unknown>>();
  const watches = new Set<ModelWatch>();
  const preparing = new Set<string>();
  let closing: Promise<void> | undefined;
  const signalFor = (signal?: AbortSignal) => {
    if (lifetime.signal.aborted)
      throw new GezelSdkError('Model manager is closed', { code: 'closed' });
    const combined = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
    combined.throwIfAborted();
    return combined;
  };
  const track = <T>(task: Promise<T>): Promise<T> => {
    tasks.add(task);
    void task.then(
      () => tasks.delete(task),
      () => tasks.delete(task),
    );
    return task;
  };
  const list: ModelManager['list'] = (options = {}) =>
    track(
      (async () => {
        const signal = signalFor(options.signal);
        const result = await adapter.list({ signal });
        signal.throwIfAborted();
        if (result.length > 10000)
          throw new GezelSdkError('Model inventory exceeds its limit', {
            code: 'invalid_response',
          });
        const models = result.map(describeModel);
        if (new Set(models.map((model) => model.id)).size !== models.length)
          throw new GezelSdkError('Duplicate model identities', { code: 'invalid_response' });
        return models;
      })().catch((error) => {
        throw sdkError(error);
      }),
    );
  const manage = <T>(options: RequestOptions, act: (signal: AbortSignal) => Promise<T>) =>
    track(
      (async () => act(signalFor(options.signal)))().catch((error) => {
        throw sdkError(error);
      }),
    );
  const manager: ModelManager = {
    cancellation: adapter.cancellation,
    ...(adapter.imports ? { imports: adapter.imports } : {}),
    ...(adapter.commandLines ? { commandLines: adapter.commandLines } : {}),
    list,
    async inspect(id, options) {
      return (
        (await list(options)).find((model) => model.id === id || model.aliases?.includes(id)) ??
        null
      );
    },
    prepare(id, options = {}) {
      return track(
        (async () => {
          const signal = signalFor(options.signal);
          if (!id || id.length > 512)
            throw new GezelSdkError('Invalid model identity', { code: 'invalid_request' });
          if (adapter.preparesSeveral ? preparing.has(id) : preparing.size > 0)
            throw new GezelSdkError(
              preparing.has(id)
                ? 'This model is being prepared'
                : 'Another model is being prepared',
              { code: 'busy' },
            );
          preparing.add(id);
          try {
            const before = await manager.inspect(id, { signal });
            if (before?.availability === 'available' && !adapter.prepareAvailable) return before;
            if (before?.availability !== 'available' && !options.allowDownload)
              throw new GezelSdkError('Model preparation requires an explicit download action', {
                code: 'model_download_required',
              });
            const installedId = await adapter.prepare(before?.id ?? id, {
              ...options,
              signal,
              onProgress: (event) => notify(options.onProgress, event),
            });
            signal.throwIfAborted();
            const ready = await manager.inspect(installedId, { signal });
            if (!ready || ready.availability !== 'available')
              throw new GezelSdkError('Preparation finished without a ready model', {
                code: 'model_not_ready',
              });
            return ready;
          } finally {
            preparing.delete(id);
          }
        })().catch((error) => {
          throw sdkError(error);
        }),
      );
    },
    ...(adapter.cancelDownload
      ? {
          cancelDownload: (id, options = {}) =>
            manage(options, async (signal) => {
              const model = await manager.inspect(id, { signal });
              if (!model) return false;
              return (await adapter.cancelDownload?.(model, { signal })) ?? false;
            }),
        }
      : {}),
    ...(adapter.remove
      ? {
          remove: (id, options = {}) =>
            manage(options, async (signal) => adapter.remove?.(id, { signal })),
        }
      : {}),
    watch(listener, options = {}) {
      const interval = options.intervalMs ?? 1000;
      if (!Number.isFinite(interval) || interval < 100 || interval > 60000)
        throw new GezelSdkError('Watch interval must be 100–60000ms', { code: 'invalid_request' });
      const controller = new AbortController();
      const signal = AbortSignal.any([signalFor(options.signal), controller.signal]);
      let resolveReady!: () => void;
      let rejectReady!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      void ready.catch(() => {});
      let previous = '';
      const task = (async () => {
        try {
          while (!signal.aborted) {
            const models = await list({ signal });
            signal.throwIfAborted();
            const serialized = JSON.stringify(
              models.map(({ created: _created, ...model }) => model),
            );
            if (serialized !== previous) {
              previous = serialized;
              notify(listener, models);
            }
            resolveReady();
            await abortableDelay(interval, signal);
          }
        } catch (error) {
          rejectReady(sdkError(error));
          if (!signal.aborted) notify(options.onError, sdkError(error));
        }
      })();
      const watch = {
        ready,
        async dispose() {
          controller.abort();
          await task;
          watches.delete(watch);
        },
      };
      watches.add(watch);
      void task.then(() => watches.delete(watch));
      return watch;
    },
    close() {
      if (!closing) {
        lifetime.abort();
        closing = (async () => {
          await Promise.all([...watches].map((watch) => watch.dispose()));
          const outcomes = await Promise.allSettled([...tasks]);
          const failed = outcomes.find(
            (outcome) =>
              outcome.status === 'rejected' && sdkError(outcome.reason).code === 'cleanup_failed',
          );
          if (failed?.status === 'rejected') throw failed.reason;
        })();
      }
      return closing;
    },
  };
  return manager;
}
/** The legacy HTTP ensure endpoint owns shared jobs: cancellation stops observation only. */
export function createHttpModelManager(
  app: Pick<GezelApp, 'models' | 'ensureModel' | 'streamEnsureEvents'>,
): ModelManager {
  return createModelManager({
    cancellation: 'observation',
    async list(options) {
      return (await app.models(options)).data;
    },
    async prepare(id, options) {
      const result = await app.ensureModel({ model: id }, options);
      if (result.model_id !== id)
        throw new GezelSdkError('Model preparation identity changed', { code: 'invalid_response' });
      if (result.status === 'ready') return id;
      let complete = false;
      for await (const event of app.streamEnsureEvents(result.job_id, options)) {
        options.signal.throwIfAborted();
        if (event.jobId !== result.job_id || event.modelId !== id)
          throw new GezelSdkError('Model preparation event identity changed', {
            code: 'invalid_response',
          });
        if (event.type === 'error')
          throw new GezelSdkError(event.error, { code: 'model_download_failed' });
        if (event.type === 'done') {
          complete = true;
          break;
        }
        notify(
          options.onProgress,
          event.type === 'progress'
            ? {
                phase: 'downloading',
                message: 'Downloading model',
                // Install-wide, not one concurrently downloading MLX file's.
                ...(event.bytesWrittenAll !== undefined && event.totalBytesAll !== undefined
                  ? { bytesWritten: event.bytesWrittenAll, totalBytes: event.totalBytesAll }
                  : { bytesWritten: event.bytesWritten, totalBytes: event.totalBytes }),
              }
            : { phase: 'verifying', message: 'Preparing model' },
        );
      }
      if (!complete)
        throw new GezelSdkError('Model preparation stream ended before completion', {
          code: 'incomplete_stream',
        });
      return id;
    },
  });
}
