/**
 * The Electron main-process half of the {@link AiHost} bridge.
 *
 * Every handler checks its sender with the app's `isTrustedSender` and parses
 * its arguments with the port's wire parsers. Streams are addressed by
 * `(webContents, requestId)`: the preload mints the id and main scopes it to
 * the renderer that started the stream, so one renderer can neither cancel
 * nor observe another's. A renderer that reloads, navigates, crashes or
 * closes has its streams cancelled: nobody is left to read them.
 *
 * Ported from DocBlocks' `main/ipc-ai.ts`. Electron's own types are not
 * imported; `ipcMain` and `webContents` are accepted for the few members used.
 */

import {
  type AiChatEvent,
  type AiChatHandle,
  type AiTurnEvent,
  type AiTurnHandle,
  type AiTurnToolResult,
  parseAiChatRequest,
  parseAiTurnRequest,
  parseAiTurnToolResult,
} from '../port/chat.js';
import {
  type AiKnowledgeAPI,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeQuery,
} from '../port/knowledge.js';
import type { AiError, AiHost, AiModelInstallEvent, AiModelInstallHandle } from '../port/types.js';
import { AI_WIRE_LIMITS, isBoundedString, parseAiPreferencesPatch } from '../port/wire.js';
import { DEFAULT_CHANNEL_PREFIX, REQUEST_ID, aiChannels } from './channels.js';

/** The members of Electron's `WebContents` the bridge uses. */
export interface WebContentsLike {
  readonly id: number;
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** The members of Electron's `IpcMainInvokeEvent` the bridge uses. */
export interface IpcMainEventLike {
  readonly sender: WebContentsLike;
}

/** The members of Electron's `ipcMain` the bridge uses. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcMainEventLike, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

/**
 * An {@link AiHost} that can scope work to one caller, as the kit's host
 * does. The bridge then gives each window its own, and closing the window
 * cancels what it still waits on.
 */
export interface ScopedAiHost extends AiHost {
  knowledgeFor?(owner: string): AiKnowledgeAPI | undefined;
  release?(owner: string): void;
}

export interface AiHostIpcOptions {
  readonly host: ScopedAiHost;
  readonly ipcMain: IpcMainLike;
  /**
   * Accept a call only from the app's own pages. Check the sender frame's
   * URL against the origins the app loads; a call from anything else is
   * refused before its arguments are read.
   */
  isTrustedSender(event: IpcMainEventLike): boolean;
  /** Every renderer that receives status updates, e.g. the app's windows' `webContents`. */
  renderers(): Iterable<WebContentsLike>;
  /** Must match the preload's. Defaults to `gezel-ai`. */
  readonly channelPrefix?: string;
  /**
   * A chat or turn request the bridge refused, unread by the host: a bug in
   * the page that built it. Log what was wrong with it; return the error the
   * page should see, or nothing for the bridge's own.
   */
  readonly onRefused?: (kind: 'chat' | 'turn', value: unknown) => AiError | undefined;
}

export interface AiHostIpc {
  /** Remove the handlers and cancel every install still running. */
  dispose(): void;
}

function parseRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID.test(value))
    throw new Error('Invalid AI request id');
  return value;
}

export function registerAiHostIpc(options: AiHostIpcOptions): AiHostIpc {
  const { host, ipcMain } = options;
  const channels = aiChannels(options.channelPrefix ?? DEFAULT_CHANNEL_PREFIX);
  /** Installs each renderer started, by request id. */
  const installs = new Map<number, Map<string, AiModelInstallHandle>>();
  const watched = new WeakSet<WebContentsLike>();
  /** Every renderer that has started something, so dispose can release it. */
  const owners = new Set<number>();
  const registered: string[] = [];

  const owner = (ownerId: number) => `renderer:${ownerId}`;
  const knowledgeOf = (sender: WebContentsLike): AiKnowledgeAPI | undefined =>
    host.knowledgeFor ? host.knowledgeFor(owner(sender.id)) : host.knowledge;

  /** Chats each renderer started; null until `chat` returns its handle. */
  const chats = new Map<number, Map<string, AiChatHandle | null>>();
  /** Turns each renderer started, with the tool calls each waits on, by call id. */
  const turns = new Map<
    number,
    Map<
      string,
      {
        handle: AiTurnHandle | null;
        readonly waiting: Map<string, (result: AiTurnToolResult) => void>;
      }
    >
  >();

  const ownedBy = <T>(map: Map<number, Map<string, T>>, ownerId: number) => {
    let owned = map.get(ownerId);
    if (!owned) {
      owned = new Map();
      map.set(ownerId, owned);
    }
    return owned;
  };

  /** Answer every call a turn still waits on, so its tools stop waiting on a gone window. */
  const settleWaiting = (waiting: Map<string, (result: AiTurnToolResult) => void>) => {
    for (const settle of [...waiting.values()]) {
      settle({ text: 'The tool did not finish: its window was closed.', isError: true });
    }
    waiting.clear();
  };

  const release = (ownerId: number) => {
    host.release?.(owner(ownerId));
    const owned = installs.get(ownerId);
    installs.delete(ownerId);
    for (const handle of owned?.values() ?? []) handle.cancel();
    const ownedChats = chats.get(ownerId);
    chats.delete(ownerId);
    for (const handle of ownedChats?.values() ?? []) handle?.cancel();
    const ownedTurns = turns.get(ownerId);
    turns.delete(ownerId);
    for (const turn of ownedTurns?.values() ?? []) {
      // Answered first, so the model hears the window closed, not a plain stop.
      settleWaiting(turn.waiting);
      turn.handle?.cancel();
    }
    // A tool call that races this is refused at once, never sent to the next page.
    ownedChats?.clear();
    ownedTurns?.clear();
  };

  const watch = (sender: WebContentsLike) => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const ownerId = sender.id;
    owners.add(ownerId);
    sender.once('destroyed', () => release(ownerId));
    sender.on('render-process-gone', () => release(ownerId));
    // Main-frame navigations only; in-page navigations keep the document.
    sender.on('did-navigate', () => release(ownerId));
  };

  const handle = (
    channel: string,
    argumentCount: number,
    listener: (event: IpcMainEventLike, ...args: unknown[]) => unknown,
  ) => {
    ipcMain.handle(channel, (event: IpcMainEventLike, ...args: unknown[]) => {
      if (!options.isTrustedSender(event))
        throw new Error('Refused an AI call from an untrusted page');
      if (args.length !== argumentCount) throw new Error(`Invalid AI call: ${channel}`);
      return listener(event, ...args);
    });
    registered.push(channel);
  };

  const unsubscribe = host.onStatus((status) => {
    for (const renderer of options.renderers()) {
      if (!renderer.isDestroyed()) renderer.send(channels.statusEvent, status);
    }
  });

  // Downloads are the host's, so every window hears of them and closing one stops none.
  const stopLibrary = host.library?.onChange((change) => {
    for (const renderer of options.renderers()) {
      if (!renderer.isDestroyed()) renderer.send(channels.libraryEvent, change);
    }
  });
  const noLibrary = {
    ok: false,
    error: { code: 'unsupported', message: 'This app does not manage models.' },
  };
  handle(channels.libraryList, 0, () => host.library?.list() ?? noLibrary);
  for (const [channel, action] of [
    [channels.libraryAdd, 'add'],
    [channels.libraryCancel, 'cancel'],
    [channels.libraryRemove, 'remove'],
  ] as const) {
    handle(channel, 1, (_event, modelId) => {
      if (!isBoundedString(modelId, AI_WIRE_LIMITS.identifierCharacters, 1))
        throw new Error('Invalid AI model id');
      return host.library?.[action](modelId) ?? noLibrary;
    });
  }

  handle(channels.providerInstalled, 0, () => host.providerInstalled());
  handle(channels.status, 0, () => host.status());
  handle(channels.getPreferences, 0, () => host.getPreferences());
  handle(channels.setPreferences, 1, (_event, value) => {
    const patch = parseAiPreferencesPatch(value);
    if (!patch) throw new Error('Invalid AI preferences');
    return host.setPreferences(patch);
  });
  handle(channels.connect, 0, () => host.connect());
  handle(channels.disconnect, 0, () => host.disconnect());
  handle(channels.models, 0, () => host.models());
  handle(channels.availableModels, 0, () =>
    host.availableModels
      ? host.availableModels()
      : {
          ok: false,
          error: { code: 'unsupported', message: 'This app does not download models.' },
        },
  );

  handle(channels.installStart, 2, (event, requestIdValue, modelIdValue): void => {
    const requestId = parseRequestId(requestIdValue);
    if (!isBoundedString(modelIdValue, AI_WIRE_LIMITS.identifierCharacters, 1)) {
      throw new Error('Invalid AI model id');
    }
    const sender = event.sender;
    const ownerId = sender.id;
    const send = (installEvent: AiModelInstallEvent) => {
      if (!sender.isDestroyed()) {
        sender.send(channels.installEvent, { requestId, event: installEvent });
      }
    };
    if (!host.installModel) {
      send({
        kind: 'error',
        error: { code: 'unsupported', message: 'This app does not download models.' },
      });
      return;
    }
    watch(sender);
    let owned = installs.get(ownerId);
    if (!owned) {
      owned = new Map();
      installs.set(ownerId, owned);
    }
    if (owned.has(requestId)) throw new Error('Duplicate AI model install id');
    const install = host.installModel(modelIdValue, (progress) =>
      send({ kind: 'progress', progress }),
    );
    owned.set(requestId, install);
    void install.done.then(
      (result) => {
        installs.get(ownerId)?.delete(requestId);
        send(
          result.ok
            ? { kind: 'done', model: result.value }
            : { kind: 'error', error: result.error },
        );
      },
      (cause: unknown) => {
        installs.get(ownerId)?.delete(requestId);
        send({
          kind: 'error',
          error: {
            code: 'unknown',
            message: 'The model download stopped unexpectedly.',
            ...(cause instanceof Error
              ? { detail: cause.message.slice(0, AI_WIRE_LIMITS.messageCharacters) }
              : {}),
          },
        });
      },
    );
  });

  handle(channels.installCancel, 1, (event, requestIdValue): void => {
    const requestId = parseRequestId(requestIdValue);
    installs.get(event.sender.id)?.get(requestId)?.cancel();
  });

  const unsupported = {
    code: 'unsupported',
    message: 'This app cannot run AI requests here.',
  } as const;
  const refused = {
    code: 'invalid-request',
    message:
      'This request could not be sent: its shape or size is not one the AI connection accepts.',
  } as const;

  handle(channels.chatStart, 2, (event, requestIdValue, requestValue): void => {
    const requestId = parseRequestId(requestIdValue);
    const sender = event.sender;
    const send = (chatEvent: AiChatEvent) => {
      if (!sender.isDestroyed()) sender.send(channels.chatEvent, { requestId, event: chatEvent });
    };
    const request = parseAiChatRequest(requestValue);
    if (!request) {
      send({ kind: 'error', error: options.onRefused?.('chat', requestValue) ?? refused });
      return;
    }
    if (!host.chat) {
      send({ kind: 'error', error: unsupported });
      return;
    }
    watch(sender);
    const owned = ownedBy(chats, sender.id);
    if (owned.has(requestId)) throw new Error('Duplicate AI request id');
    owned.set(requestId, null);
    const started = host.chat(request, (chatEvent) => {
      if (chatEvent.kind === 'done' || chatEvent.kind === 'error') owned.delete(requestId);
      send(chatEvent);
    });
    // It may already have ended, synchronously.
    if (owned.has(requestId)) owned.set(requestId, started);
  });
  handle(channels.chatCancel, 1, (event, requestIdValue): void => {
    const requestId = parseRequestId(requestIdValue);
    chats.get(event.sender.id)?.get(requestId)?.cancel();
  });

  handle(channels.turnStart, 2, (event, requestIdValue, requestValue): void => {
    const requestId = parseRequestId(requestIdValue);
    const sender = event.sender;
    const send = (turnEvent: AiTurnEvent) => {
      if (!sender.isDestroyed()) sender.send(channels.turnEvent, { requestId, event: turnEvent });
    };
    const request = parseAiTurnRequest(requestValue);
    if (!request) {
      send({ kind: 'error', error: options.onRefused?.('turn', requestValue) ?? refused });
      return;
    }
    if (!host.runTurn) {
      send({ kind: 'error', error: unsupported });
      return;
    }
    watch(sender);
    const owned = ownedBy(turns, sender.id);
    if (owned.has(requestId)) throw new Error('Duplicate AI request id');
    const turn = {
      handle: null as AiTurnHandle | null,
      waiting: new Map<string, (result: AiTurnToolResult) => void>(),
    };
    owned.set(requestId, turn);
    const started = host.runTurn(request, {
      onEvent(turnEvent) {
        if (turnEvent.kind === 'done' || turnEvent.kind === 'error') {
          owned.delete(requestId);
          settleWaiting(turn.waiting);
        }
        send(turnEvent);
      },
      // The tools live in the renderer: it holds what only the page has.
      onToolCall: (call) =>
        new Promise<AiTurnToolResult>((resolve) => {
          if (sender.isDestroyed() || owned.get(requestId) !== turn) {
            resolve({ text: 'The tool could not run: its window was closed.', isError: true });
            return;
          }
          const { callId } = call;
          turn.waiting.set(callId, (result) => {
            if (turn.waiting.delete(callId)) resolve(result);
          });
          // The host stopped waiting (the call's deadline, or the turn was
          // stopped): tell the renderer, so the tool can stop too.
          call.onCancel(() => {
            if (!turn.waiting.delete(callId)) return;
            if (!sender.isDestroyed()) sender.send(channels.turnToolCancel, { requestId, callId });
            resolve({ text: 'The tool was stopped before it finished.', isError: true });
          });
          sender.send(channels.turnToolCall, {
            requestId,
            call: {
              callId,
              name: call.name,
              arguments: call.arguments,
              ordinal: call.ordinal,
              budgetCharacters: call.budgetCharacters,
              contextWindow: call.contextWindow,
            },
          });
        }),
    });
    if (owned.get(requestId) === turn) turn.handle = started;
  });
  handle(channels.turnToolResult, 3, (event, requestIdValue, callIdValue, resultValue): void => {
    const requestId = parseRequestId(requestIdValue);
    const settle =
      typeof callIdValue === 'string'
        ? turns.get(event.sender.id)?.get(requestId)?.waiting.get(callIdValue)
        : undefined;
    // Answered, timed out, or never asked: nobody is waiting, which is not an error.
    if (!settle) return;
    // A result that cannot cross is reported to the model as the failure it is.
    settle(
      parseAiTurnToolResult(resultValue) ?? {
        text: 'The tool returned a result that was too large or malformed to deliver.',
        isError: true,
      },
    );
  });
  handle(channels.turnCancel, 1, (event, requestIdValue): void => {
    const requestId = parseRequestId(requestIdValue);
    turns.get(event.sender.id)?.get(requestId)?.handle?.cancel();
  });

  const noKnowledge = {
    ok: false,
    error: { code: 'unsupported', message: 'This app does not offer knowledge catalogs.' },
  } as const;
  handle(channels.knowledgeState, 0, (event) => {
    watch(event.sender);
    return knowledgeOf(event.sender)?.state() ?? noKnowledge;
  });
  handle(channels.knowledgeUpdate, 1, (event, value) => {
    const action = parseAiKnowledgeAction(value);
    if (!action) throw new Error('Invalid knowledge catalog action');
    watch(event.sender);
    return knowledgeOf(event.sender)?.update(action) ?? noKnowledge;
  });
  handle(channels.knowledgeFind, 1, (event, value) => {
    const query = parseAiKnowledgeQuery(value);
    if (query === null) throw new Error('Invalid knowledge query');
    watch(event.sender);
    const knowledge = knowledgeOf(event.sender);
    if (!knowledge) return noKnowledge;
    return knowledge.find ? knowledge.find(query) : { ok: true, value: null };
  });
  handle(channels.knowledgeSearch, 1, (event, value) => {
    const query = parseAiKnowledgeQuery(value);
    if (query === null) throw new Error('Invalid knowledge query');
    watch(event.sender);
    const knowledge = knowledgeOf(event.sender);
    if (!knowledge) return noKnowledge;
    return knowledge.search ? knowledge.search(query) : { ok: true, value: null };
  });
  handle(channels.knowledgeRead, 1, (event, value) => {
    const request = parseAiKnowledgeArticleRequest(value);
    if (!request) throw new Error('Invalid knowledge article request');
    watch(event.sender);
    return knowledgeOf(event.sender)?.read?.(request) ?? noKnowledge;
  });

  return {
    dispose() {
      unsubscribe();
      stopLibrary?.();
      for (const channel of registered) ipcMain.removeHandler(channel);
      for (const ownerId of new Set([
        ...owners,
        ...installs.keys(),
        ...chats.keys(),
        ...turns.keys(),
      ]))
        release(ownerId);
    },
  };
}
