/**
 * The Electron preload half of the {@link AiHost} bridge.
 *
 * Builds an {@link AiHost} over `ipcRenderer` for the app to expose with
 * `contextBridge.exposeInMainWorld`. Everything main sends back is parsed
 * before the page sees it: a malformed answer ends the operation with an
 * error instead of reaching the interface. Request ids are minted here, and
 * main scopes them to this renderer, so a page never chooses one.
 *
 * Ported from the AI section of DocBlocks' `preload/preload.ts`.
 */

import {
  type AiChatCompletion,
  type AiChatEvent,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnToolResult,
  parseAiChatEvent,
  parseAiTurnEvent,
  parseAiTurnToolCall,
} from '../port/chat.js';
import {
  type AiKnowledgeAPI,
  parseAiChatKnowledge,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeQuery,
  parseAiKnowledgeState,
} from '../port/knowledge.js';
import {
  type AiLibraryModel,
  type ModelLibrary,
  parseAiLibraryChange,
  parseAiLibraryModels,
} from '../port/library.js';
import type {
  AiError,
  AiHost,
  AiModelDownloadInfo,
  AiModelInfo,
  AiModelInstallHandle,
  AiPreferences,
  AiResult,
  AiStatus,
} from '../port/types.js';
import {
  parseAiError,
  parseAiModelDownloadInfoList,
  parseAiModelInfoList,
  parseAiModelInstallEvent,
  parseAiPreferences,
  parseAiStatus,
} from '../port/wire.js';
import { DEFAULT_CHANNEL_PREFIX, aiChannels } from './channels.js';

/** The members of Electron's `ipcRenderer` the bridge uses. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (...args: unknown[]) => void): unknown;
}

export interface AiHostBridgeOptions {
  readonly ipcRenderer: IpcRendererLike;
  /** Must match main's. Defaults to `gezel-ai`. */
  readonly channelPrefix?: string;
  /**
   * Whether the host behind main downloads models. False omits
   * `availableModels` and `installModel`, so an interface hides the controls
   * for them. Defaults to true.
   */
  readonly modelDownloads?: boolean;
  /** How error sentences name the app. Defaults to "This app". */
  readonly appName?: string;
  /** Whether to offer knowledge catalogs. False omits `knowledge`. Defaults to true. */
  readonly knowledge?: boolean;
  /** Whether to offer chat and tool turns. False omits `chat` and `runTurn`. Defaults to true. */
  readonly chat?: boolean;
}

let sequence = 0;

/** Unique among this renderer's streams; main scopes it to the renderer. */
function mintId(kind: string): string {
  sequence = (sequence + 1) % Number.MAX_SAFE_INTEGER;
  return `${kind}-${Date.now().toString(36)}-${sequence.toString(36)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{ ok, value }` or `{ ok, error }` from main, or null when unreadable. */
function parseResult<T>(
  value: unknown,
  parseValue: (value: unknown) => T | null,
): AiResult<T> | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) {
    const parsed = parseValue(value.value);
    return parsed === null ? null : { ok: true, value: parsed };
  }
  if (value.ok === false) {
    const error = parseAiError(value.error);
    return error ? { ok: false, error } : null;
  }
  return null;
}

export function createAiHostBridge(options: AiHostBridgeOptions): AiHost {
  const { ipcRenderer } = options;
  const channels = aiChannels(options.channelPrefix ?? DEFAULT_CHANNEL_PREFIX);
  const appName = options.appName ?? 'This app';
  const unreadable = (what: string, cause?: unknown): AiError => ({
    code: 'unknown',
    message: `${appName} received ${what} it could not read. Try again.`,
    ...(cause instanceof Error ? { detail: cause.message.slice(0, 2_000) } : {}),
  });
  const result = async <T>(
    channel: string,
    parseValue: (value: unknown) => T | null,
    what: string,
    ...args: unknown[]
  ): Promise<AiResult<T>> => {
    let answer: unknown;
    try {
      answer = await ipcRenderer.invoke(channel, ...args);
    } catch (cause) {
      return { ok: false, error: unreadable(what, cause) };
    }
    return parseResult(answer, parseValue) ?? { ok: false, error: unreadable(what) };
  };
  /**
   * A result whose success value may be null. `parseResult` reads null as
   * unreadable, so the value is boxed on its way through.
   */
  const nullable = async <T>(
    channel: string,
    parseValue: (value: unknown) => T | null,
    what: string,
    ...args: unknown[]
  ): Promise<AiResult<T | null>> => {
    const boxed = await result<{ value: T | null }>(
      channel,
      (value) => {
        if (value === null) return { value: null };
        const parsed = parseValue(value);
        return parsed === null ? null : { value: parsed };
      },
      what,
      ...args,
    );
    return boxed.ok ? { ok: true, value: boxed.value.value } : boxed;
  };
  const refused = (message: string): { ok: false; error: AiError } => ({
    ok: false,
    error: { code: 'invalid-request', message },
  });
  const preferences = (value: unknown): AiPreferences => {
    const parsed = parseAiPreferences(value);
    if (!parsed) throw new Error('Invalid AI preferences');
    return parsed;
  };

  const host: AiHost = {
    async providerInstalled() {
      const installed: unknown = await ipcRenderer.invoke(channels.providerInstalled);
      if (typeof installed !== 'boolean') throw new Error('Invalid AI provider presence');
      return installed;
    },
    async status() {
      let value: unknown;
      try {
        value = await ipcRenderer.invoke(channels.status);
      } catch (cause) {
        return { kind: 'error', error: unreadable('an AI status', cause), retryable: true };
      }
      return (
        parseAiStatus(value) ?? {
          kind: 'error',
          error: unreadable('an AI status'),
          retryable: true,
        }
      );
    },
    onStatus(listener) {
      const receive = (_event: unknown, value: unknown) => {
        const status = parseAiStatus(value);
        if (status) listener(status);
      };
      ipcRenderer.on(channels.statusEvent, receive);
      return () => {
        ipcRenderer.removeListener(channels.statusEvent, receive);
      };
    },
    getPreferences: async () => preferences(await ipcRenderer.invoke(channels.getPreferences)),
    setPreferences: async (patch) =>
      preferences(await ipcRenderer.invoke(channels.setPreferences, patch)),
    connect: () =>
      result<AiStatus>(channels.connect, parseAiStatus, 'an answer from the AI connection'),
    // Null is the success value here, which `parseResult` reads as unreadable.
    async disconnect() {
      let answer: unknown;
      try {
        answer = await ipcRenderer.invoke(channels.disconnect);
      } catch (cause) {
        return { ok: false, error: unreadable('an answer from the AI connection', cause) };
      }
      if (isRecord(answer) && answer.ok === true && answer.value === null) {
        return { ok: true, value: null };
      }
      const failed = isRecord(answer) && answer.ok === false ? parseAiError(answer.error) : null;
      return { ok: false, error: failed ?? unreadable('an answer from the AI connection') };
    },
    models: () =>
      result<readonly AiModelInfo[]>(channels.models, parseAiModelInfoList, 'a model list'),
  };

  if (options.knowledge !== false) {
    const knowledge: AiKnowledgeAPI = {
      state: () => result(channels.knowledgeState, parseAiKnowledgeState, 'catalog information'),
      async update(value) {
        const action = parseAiKnowledgeAction(value);
        if (!action) return refused('That is not a knowledge catalog action.');
        const answer = await nullable(
          channels.knowledgeUpdate,
          () => null,
          'catalog information',
          action,
        );
        return answer.ok ? { ok: true, value: null } : answer;
      },
      async find(value) {
        const query = parseAiKnowledgeQuery(value);
        if (query === null) return refused('That search is too long.');
        return nullable(channels.knowledgeFind, parseAiChatKnowledge, 'catalog passages', query);
      },
      async search(value) {
        const query = parseAiKnowledgeQuery(value);
        if (query === null) return refused('That search is too long.');
        return nullable(
          channels.knowledgeSearch,
          parseAiKnowledgeArticles,
          'catalog articles',
          query,
        );
      },
      async read(value) {
        const request = parseAiKnowledgeArticleRequest(value);
        if (!request) return refused('That is not a catalog article.');
        return result(
          channels.knowledgeRead,
          parseAiKnowledgeArticlePage,
          'a catalog article',
          request,
        );
      },
    };
    (host as { knowledge?: AiKnowledgeAPI }).knowledge = knowledge;
  }

  if (options.chat !== false) {
    const startFailure = (cause: unknown): AiError => ({
      code: 'unknown',
      message: `${appName} could not start the AI request. Try again.`,
      ...(cause instanceof Error ? { detail: cause.message.slice(0, 2_000) } : {}),
    });
    host.chat = (request, onEvent) => {
      const requestId = mintId('chat');
      let finished = false;
      let settle: (value: AiResult<AiChatCompletion>) => void = () => undefined;
      const done = new Promise<AiResult<AiChatCompletion>>((resolve) => {
        settle = resolve;
      });
      const deliver = (event: AiChatEvent) => {
        try {
          onEvent(event);
        } catch {
          // A throwing consumer must not strand the stream's bookkeeping.
        }
      };
      const finish = (value: AiResult<AiChatCompletion>) => {
        if (finished) return;
        finished = true;
        ipcRenderer.removeListener(channels.chatEvent, listener);
        settle(value);
      };
      const cancelRemote = () => {
        void ipcRenderer.invoke(channels.chatCancel, requestId).catch(() => undefined);
      };
      const listener = (_event: unknown, payload: unknown) => {
        if (finished || !isRecord(payload) || payload.requestId !== requestId) return;
        const event = parseAiChatEvent(payload.event);
        if (!event) {
          const error = unreadable('a response');
          cancelRemote();
          deliver({ kind: 'error', error });
          finish({ ok: false, error });
          return;
        }
        deliver(event);
        if (event.kind === 'done') finish({ ok: true, value: event.completion });
        else if (event.kind === 'error') finish({ ok: false, error: event.error });
      };
      // Listen before starting: main may answer at once.
      ipcRenderer.on(channels.chatEvent, listener);
      ipcRenderer.invoke(channels.chatStart, requestId, request).catch((cause: unknown) => {
        if (finished) return;
        const error = startFailure(cause);
        deliver({ kind: 'error', error });
        finish({ ok: false, error });
      });
      return {
        done,
        cancel: () => {
          if (!finished) cancelRemote();
        },
      };
    };

    host.runTurn = (request, handlers) => {
      const requestId = mintId('turn');
      let finished = false;
      let settle: (value: AiResult<AiTurnCompletion>) => void = () => undefined;
      const done = new Promise<AiResult<AiTurnCompletion>>((resolve) => {
        settle = resolve;
      });
      /** Cancel listeners of the tool calls still running, by call id. */
      const running = new Map<string, Array<() => void>>();
      const stopCall = (callId: string) => {
        const listeners = running.get(callId);
        running.delete(callId);
        for (const listener of listeners ?? []) {
          try {
            listener();
          } catch {
            // A tool's own cleanup must not strand the others.
          }
        }
      };
      const deliver = (event: AiTurnEvent) => {
        try {
          handlers.onEvent(event);
        } catch {
          // A throwing consumer must not strand the turn's bookkeeping.
        }
      };
      const finish = (value: AiResult<AiTurnCompletion>) => {
        if (finished) return;
        finished = true;
        ipcRenderer.removeListener(channels.turnEvent, onEvent);
        ipcRenderer.removeListener(channels.turnToolCall, onToolCall);
        ipcRenderer.removeListener(channels.turnToolCancel, onToolCancel);
        for (const callId of [...running.keys()]) stopCall(callId);
        settle(value);
      };
      const cancelRemote = () => {
        void ipcRenderer.invoke(channels.turnCancel, requestId).catch(() => undefined);
      };
      const mine = (payload: unknown): Record<string, unknown> | null =>
        !finished && isRecord(payload) && payload.requestId === requestId ? payload : null;
      const onEvent = (_event: unknown, payload: unknown) => {
        const record = mine(payload);
        if (!record) return;
        const event = parseAiTurnEvent(record.event);
        if (!event) {
          const error = unreadable('a response');
          cancelRemote();
          deliver({ kind: 'error', error });
          finish({ ok: false, error });
          return;
        }
        deliver(event);
        if (event.kind === 'done') finish({ ok: true, value: event.completion });
        else if (event.kind === 'error') finish({ ok: false, error: event.error });
      };
      const onToolCall = (_event: unknown, payload: unknown) => {
        const record = mine(payload);
        if (!record) return;
        const call = parseAiTurnToolCall(record.call);
        if (!call) return;
        const answer = (result: AiTurnToolResult) => {
          if (!running.delete(call.callId)) return;
          void ipcRenderer
            .invoke(channels.turnToolResult, requestId, call.callId, result)
            .catch(() => undefined);
        };
        running.set(call.callId, []);
        Promise.resolve()
          .then(() =>
            handlers.onToolCall({
              ...call,
              onCancel: (listener) => {
                const listeners = running.get(call.callId);
                // Registered after the call was stopped: it is already cancelled.
                if (listeners) listeners.push(listener);
                else listener();
              },
            }),
          )
          .then(answer, (cause: unknown) =>
            answer({
              text: cause instanceof Error && cause.message ? cause.message : 'The tool failed.',
              isError: true,
            }),
          );
      };
      const onToolCancel = (_event: unknown, payload: unknown) => {
        const record = mine(payload);
        if (record && typeof record.callId === 'string') stopCall(record.callId);
      };
      // Listen before starting: main may answer at once.
      ipcRenderer.on(channels.turnEvent, onEvent);
      ipcRenderer.on(channels.turnToolCall, onToolCall);
      ipcRenderer.on(channels.turnToolCancel, onToolCancel);
      ipcRenderer.invoke(channels.turnStart, requestId, request).catch((cause: unknown) => {
        if (finished) return;
        const error = startFailure(cause);
        deliver({ kind: 'error', error });
        finish({ ok: false, error });
      });
      return {
        done,
        cancel: () => {
          if (!finished) cancelRemote();
        },
      };
    };
  }

  if (options.modelDownloads === false) return host;

  const change = (channel: string, modelId: string) =>
    nullable(channel, () => null, 'an answer about a model', modelId);
  const library: ModelLibrary = {
    list: () =>
      result<readonly AiLibraryModel[]>(
        channels.libraryList,
        parseAiLibraryModels,
        'a list of models',
      ),
    add: (modelId) => change(channels.libraryAdd, modelId),
    cancel: (modelId) => change(channels.libraryCancel, modelId),
    remove: (modelId) => change(channels.libraryRemove, modelId),
    onChange(listener) {
      const receive = (_event: unknown, value: unknown) => {
        const event = parseAiLibraryChange(value);
        if (event) listener(event);
      };
      ipcRenderer.on(channels.libraryEvent, receive);
      return () => {
        ipcRenderer.removeListener(channels.libraryEvent, receive);
      };
    },
  };
  (host as { library?: ModelLibrary }).library = library;

  host.availableModels = () =>
    result<readonly AiModelDownloadInfo[]>(
      channels.availableModels,
      parseAiModelDownloadInfoList,
      'a list of downloadable models',
    );

  host.installModel = (modelId, onProgress): AiModelInstallHandle => {
    const requestId = mintId('model');
    let finished = false;
    let settle: (value: AiResult<AiModelInfo>) => void = () => undefined;
    const done = new Promise<AiResult<AiModelInfo>>((resolve) => {
      settle = resolve;
    });
    const cancelRemote = () => {
      void ipcRenderer.invoke(channels.installCancel, requestId).catch(() => undefined);
    };
    const finish = (value: AiResult<AiModelInfo>) => {
      if (finished) return;
      finished = true;
      ipcRenderer.removeListener(channels.installEvent, listener);
      settle(value);
    };
    const listener = (_event: unknown, payload: unknown) => {
      if (finished || !isRecord(payload) || payload.requestId !== requestId) return;
      const event = parseAiModelInstallEvent(payload.event);
      if (!event) {
        cancelRemote();
        finish({ ok: false, error: unreadable('model download progress') });
        return;
      }
      if (event.kind === 'progress') {
        try {
          onProgress?.(event.progress);
        } catch {
          // A throwing observer must not strand the download's bookkeeping.
        }
      } else if (event.kind === 'done') {
        finish({ ok: true, value: event.model });
      } else {
        finish({ ok: false, error: event.error });
      }
    };
    // Listen before starting: main may answer at once.
    ipcRenderer.on(channels.installEvent, listener);
    ipcRenderer.invoke(channels.installStart, requestId, modelId).catch((cause: unknown) => {
      finish({
        ok: false,
        error: {
          code: 'unknown',
          message: `${appName} could not start the model download.`,
          ...(cause instanceof Error ? { detail: cause.message.slice(0, 2_000) } : {}),
        },
      });
    });
    return {
      done,
      cancel: () => {
        if (!finished) cancelRemote();
      },
    };
  };
  return host;
}
