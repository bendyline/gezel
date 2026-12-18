import { useSyncExternalStore } from 'react';
import type {
  AiHost,
  AiModelDownloadInfo,
  AiModelInfo,
  AiProgress,
  AiResult,
} from '../port/types.js';

export interface ModelDownloadSnapshot {
  readonly active: {
    readonly item: AiModelDownloadInfo;
    readonly progress: AiProgress | null;
  } | null;
  readonly failure: { readonly item: AiModelDownloadInfo; readonly message: string } | null;
  /** Changes only on settlement, so listings are not re-read on every progress event. */
  readonly completed: number;
}

/**
 * One host's model download, owned for the life of the page. Settings only
 * subscribes: closing a dialog or switching tabs neither stops the download
 * nor loses its progress or error. The page going away is the host's
 * cancellation boundary.
 */
export class ModelDownloadSession {
  private snapshot: ModelDownloadSnapshot = { active: null, failure: null, completed: 0 };
  private readonly listeners = new Set<() => void>();
  private handle: { cancel(): void } | null = null;
  private operation: object | null = null;

  readonly getSnapshot = (): ModelDownloadSnapshot => this.snapshot;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly cancel = (): void => this.handle?.cancel();

  /**
   * Download `item` through `host`, then run `onSuccess` with the installed
   * model (choosing it, typically). One download at a time: a second start
   * while one runs does nothing.
   */
  async start(
    host: AiHost,
    item: AiModelDownloadInfo,
    options: {
      readonly onSuccess?: (model: AiModelInfo) => Promise<void> | void;
      readonly holdAwake?: () => () => void;
      readonly failureMessage?: string;
    } = {},
  ): Promise<void> {
    if (this.operation || !host.installModel) return;
    const operation = {};
    this.operation = operation;
    this.publish({ ...this.snapshot, active: { item, progress: null }, failure: null });
    const release = options.holdAwake?.() ?? (() => undefined);
    try {
      const handle = host.installModel(item.id, (progress) => {
        if (this.operation === operation) {
          this.publish({ ...this.snapshot, active: { item, progress } });
        }
      });
      this.handle = handle;
      const result: AiResult<AiModelInfo> = await handle.done;
      if (result.ok) await options.onSuccess?.(result.value);
      else if (result.error.code !== 'cancelled') {
        this.publish({ ...this.snapshot, failure: { item, message: result.error.message } });
      }
    } catch (cause) {
      this.publish({
        ...this.snapshot,
        failure: {
          item,
          message:
            cause instanceof Error && cause.message
              ? cause.message
              : (options.failureMessage ?? 'The model download failed.'),
        },
      });
    } finally {
      release();
      this.handle = null;
      this.operation = null;
      this.publish({ ...this.snapshot, active: null, completed: this.snapshot.completed + 1 });
    }
  }

  private publish(snapshot: ModelDownloadSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of [...this.listeners]) listener();
  }
}

const sessions = new WeakMap<AiHost, ModelDownloadSession>();

/** The download session for `host`, shared by every component on the page. */
export function modelDownloadsFor(host: AiHost): ModelDownloadSession {
  let session = sessions.get(host);
  if (!session) {
    session = new ModelDownloadSession();
    sessions.set(host, session);
  }
  return session;
}

export function useModelDownloadSnapshot(downloads: ModelDownloadSession): ModelDownloadSnapshot {
  return useSyncExternalStore(downloads.subscribe, downloads.getSnapshot, downloads.getSnapshot);
}
