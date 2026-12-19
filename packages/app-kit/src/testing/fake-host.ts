import type {
  AiChatCompletion,
  AiChatEvent,
  AiChatRequest,
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnRequest,
  AiTurnToolResult,
} from '../port/chat.js';
import type {
  AiChatKnowledge,
  AiKnowledgeAPI,
  AiKnowledgeAction,
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeCatalog,
  AiKnowledgeState,
} from '../port/knowledge.js';
import type { ModelLibrary } from '../port/library.js';
import { selectModel } from '../port/models.js';
import type {
  AiError,
  AiHost,
  AiModelDownloadInfo,
  AiModelInfo,
  AiModelInstallHandle,
  AiPreferences,
  AiPreferencesPatch,
  AiProgress,
  AiResult,
  AiStatus,
} from '../port/types.js';

export interface FakeAiHostOptions {
  readonly preferences?: Partial<AiPreferences>;
  /** The person's own Gezel is installed. */
  readonly providerInstalled?: boolean;
  readonly models?: readonly AiModelInfo[];
  readonly availableModels?: readonly AiModelDownloadInfo[];
  /** False omits `availableModels` and `installModel`. */
  readonly modelDownloads?: boolean;
  /**
   * `auto` (the default) finishes an install on its own after one progress
   * event; `manual` waits for {@link FakeAiHost.finishInstall} or
   * {@link FakeAiHost.failInstall}.
   */
  readonly installs?: 'auto' | 'manual';
  /** The verification code `connect()` shows before it becomes ready; null skips it. */
  readonly verificationCode?: string | null;
  readonly providerName?: string;
  /** Such as one from `createFakeModelLibrary`. Absent unless given. */
  readonly library?: ModelLibrary;
  /** Knowledge catalogs. Absent unless given. */
  readonly knowledge?: FakeKnowledgeOptions;
  /** A chat request's reply. Defaults to "You said: " and the last user message. */
  readonly reply?: (request: AiChatRequest) => string;
  /**
   * A tool turn: call the app's tools through `call` and return the reply.
   * Defaults to answering without tools.
   */
  readonly turn?: (request: AiTurnRequest, run: FakeTurnRun) => Promise<string>;
}

export interface FakeTurnRun {
  call(name: string, args: Record<string, unknown>): Promise<AiTurnToolResult>;
  delta(text: string): void;
  /** Aborted when the turn is stopped. */
  readonly signal: AbortSignal;
}

export interface FakeKnowledgeOptions {
  readonly catalogs?: readonly AiKnowledgeCatalog[];
  readonly improvement?: AiKnowledgeState['improvement'];
  /** What `find` answers; null means no catalog is enabled. */
  readonly found?: AiChatKnowledge | null;
  /** What `search` answers; null means the provider cannot list articles. */
  readonly articles?: readonly AiKnowledgeArticle[] | null;
  /** Pages `read` serves, by article URI. */
  readonly pages?: Readonly<Record<string, AiKnowledgeArticlePage>>;
}

/** An in-memory {@link AiHost} for an app's interface tests. */
export interface FakeAiHost extends AiHost {
  /** Method calls, in order. */
  readonly calls: readonly string[];
  /** Push a status, as a host would. */
  setStatus(status: AiStatus): void;
  setModels(models: readonly AiModelInfo[]): void;
  setAvailableModels(models: readonly AiModelDownloadInfo[]): void;
  /** Report progress on a manual install. */
  progressInstall(modelId: string, progress: AiProgress): void;
  /** Finish a manual install: the model becomes ready. */
  finishInstall(modelId: string): void;
  failInstall(modelId: string, error: AiError): void;
  /** Catalog actions taken through `knowledge.update`, in order. */
  readonly knowledgeActions: readonly AiKnowledgeAction[];
  /** Replace the catalog state, as a provider's download progress would. */
  setKnowledge(state: AiKnowledgeState): void;
}

const NOT_CONNECTED: AiError = {
  code: 'provider-unavailable',
  message: 'Turn on AI features in Settings first.',
};

interface PendingInstall {
  readonly onProgress: ((progress: AiProgress) => void) | undefined;
  readonly settle: (result: AiResult<AiModelInfo>) => void;
}

export function createFakeAiHost(options: FakeAiHostOptions = {}): FakeAiHost {
  const calls: string[] = [];
  const listeners = new Set<(status: AiStatus) => void>();
  let preferences: AiPreferences = { enabled: false, model: null, ...options.preferences };
  let models: readonly AiModelInfo[] = options.models ?? [];
  let available: readonly AiModelDownloadInfo[] = options.availableModels ?? [];
  let mode: 'installed' | 'hosted' = 'hosted';
  const pending = new Map<string, PendingInstall>();
  const knowledgeActions: AiKnowledgeAction[] = [];
  let knowledgeState: AiKnowledgeState = {
    catalogs: options.knowledge?.catalogs ?? [],
    improvement: options.knowledge?.improvement ?? null,
  };

  const readyStatus = (): AiStatus => ({
    kind: 'ready',
    provider: { name: options.providerName ?? 'Gezel', version: null, mode },
    model: selectModel(models, preferences.model),
    activeRequests: 0,
  });
  let status: AiStatus = preferences.enabled
    ? readyStatus()
    : { kind: 'unavailable', reason: 'opt-out' };

  const publish = (next: AiStatus) => {
    status = next;
    for (const listener of [...listeners]) listener(next);
  };
  const ready = () => status.kind === 'ready';

  const completeInstall = (modelId: string): AiResult<AiModelInfo> => {
    const item = available.find((model) => model.id === modelId);
    if (!item) {
      return {
        ok: false,
        error: { code: 'model-unavailable', message: 'That model is not available.' },
      };
    }
    const installed: AiModelInfo = {
      id: item.id,
      label: item.label,
      local: true,
      contextWindow: item.contextWindow,
      isDefault: !models.some((model) => model.isDefault),
    };
    models = [...models, installed];
    available = available.filter((model) => model.id !== modelId);
    if (ready()) publish(readyStatus());
    return { ok: true, value: installed };
  };

  const host: FakeAiHost = {
    calls,
    ...(options.library ? { library: options.library } : {}),
    async providerInstalled() {
      calls.push('providerInstalled');
      return options.providerInstalled ?? false;
    },
    async status() {
      calls.push('status');
      return status;
    },
    onStatus(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async getPreferences() {
      calls.push('getPreferences');
      return preferences;
    },
    async setPreferences(patch: AiPreferencesPatch) {
      calls.push('setPreferences');
      const previous = preferences;
      preferences = { ...preferences, ...patch };
      if (previous.enabled && !preferences.enabled) {
        mode = 'hosted';
        publish({ kind: 'unavailable', reason: 'opt-out' });
      } else if (preferences.enabled && (!previous.enabled || ready())) {
        publish(readyStatus());
      }
      return preferences;
    },
    async connect() {
      calls.push('connect');
      if (!preferences.enabled) return { ok: false, error: NOT_CONNECTED };
      if (options.verificationCode !== null) {
        publish({
          kind: 'connecting',
          step: 'awaiting-approval',
          verificationCode: options.verificationCode ?? 'ABCD-1234',
          progress: null,
        });
      }
      mode = 'installed';
      const next = readyStatus();
      publish(next);
      return { ok: true, value: next };
    },
    async disconnect() {
      calls.push('disconnect');
      mode = 'hosted';
      if (preferences.enabled) publish(readyStatus());
      return { ok: true, value: null };
    },
    async models() {
      calls.push('models');
      return ready() ? { ok: true, value: models } : { ok: false, error: NOT_CONNECTED };
    },
    setStatus: publish,
    setModels(next) {
      models = next;
      if (ready()) publish(readyStatus());
    },
    setAvailableModels(next) {
      available = next;
    },
    progressInstall(modelId, progress) {
      pending.get(modelId)?.onProgress?.(progress);
    },
    finishInstall(modelId) {
      const install = pending.get(modelId);
      pending.delete(modelId);
      install?.settle(completeInstall(modelId));
    },
    failInstall(modelId, error) {
      const install = pending.get(modelId);
      pending.delete(modelId);
      install?.settle({ ok: false, error });
    },
    knowledgeActions,
    setKnowledge(next) {
      knowledgeState = next;
    },
  };

  if (options.knowledge) {
    const knowledge = options.knowledge;
    const change = (id: string, patch: Partial<AiKnowledgeCatalog>) => {
      knowledgeState = {
        ...knowledgeState,
        catalogs: knowledgeState.catalogs.map((catalog) =>
          catalog.id === id ? { ...catalog, ...patch } : catalog,
        ),
      };
    };
    const api: AiKnowledgeAPI = {
      async state() {
        calls.push('knowledge.state');
        return ready() ? { ok: true, value: knowledgeState } : { ok: false, error: NOT_CONNECTED };
      },
      async update(action) {
        calls.push('knowledge.update');
        if (!ready()) return { ok: false, error: NOT_CONNECTED };
        knowledgeActions.push(action);
        if (action.action === 'improve') {
          if (knowledgeState.improvement) {
            knowledgeState = {
              ...knowledgeState,
              improvement: { ...knowledgeState.improvement, downloading: true },
            };
          }
        } else if (action.action === 'install') {
          const catalog = knowledgeState.catalogs.find((entry) => entry.id === action.catalogId);
          if (catalog)
            change(catalog.id, {
              installedVersion: catalog.version,
              updateAvailable: false,
              enabled: true,
              state: 'installed',
            });
        } else if (action.action === 'remove') {
          change(action.catalogId, { installedVersion: null, enabled: false, state: 'available' });
        } else if (action.action === 'enable' || action.action === 'disable') {
          change(action.catalogId, { enabled: action.action === 'enable' });
        } else {
          change(action.catalogId, { state: 'available', percent: null });
        }
        return { ok: true, value: null };
      },
      async find() {
        calls.push('knowledge.find');
        return ready()
          ? { ok: true, value: knowledge.found ?? null }
          : { ok: false, error: NOT_CONNECTED };
      },
      async search() {
        calls.push('knowledge.search');
        return ready()
          ? { ok: true, value: knowledge.articles ?? null }
          : { ok: false, error: NOT_CONNECTED };
      },
      async read(request) {
        calls.push('knowledge.read');
        if (!ready()) return { ok: false, error: NOT_CONNECTED };
        const page = knowledge.pages?.[request.uri];
        return page
          ? { ok: true, value: page }
          : { ok: false, error: { code: 'unknown', message: 'That article is not in a catalog.' } };
      },
    };
    (host as { knowledge?: AiKnowledgeAPI }).knowledge = api;
  }

  const lastUser = (request: AiChatRequest) =>
    [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  host.chat = (request, onEvent) => {
    calls.push('chat');
    const controller = new AbortController();
    let finished = false;
    let text = '';
    let settle: (result: AiResult<AiChatCompletion>) => void = () => undefined;
    const done = new Promise<AiResult<AiChatCompletion>>((resolve) => {
      settle = resolve;
    });
    const emit = (event: AiChatEvent) => {
      if (finished) return;
      if (event.kind === 'done' || event.kind === 'error') finished = true;
      onEvent(event);
      if (event.kind === 'done') settle({ ok: true, value: event.completion });
      if (event.kind === 'error') settle({ ok: false, error: event.error });
    };
    const model = selectModel(models, preferences.model)?.id ?? 'fake:model';
    const end = (finishReason: AiChatCompletion['finishReason']) =>
      emit({ kind: 'done', completion: { text, model, finishReason, usage: null } });
    queueMicrotask(() => {
      if (!ready()) return emit({ kind: 'error', error: NOT_CONNECTED });
      const found = options.knowledge?.found;
      if (found && request.searchKnowledge !== false) emit({ kind: 'knowledge', knowledge: found });
      const reply = options.reply ? options.reply(request) : `You said: ${lastUser(request)}`;
      for (const word of reply.split(/(?<= )/u)) {
        if (controller.signal.aborted) return end('cancelled');
        text += word;
        emit({ kind: 'delta', text: word });
      }
      end('stop');
    });
    return {
      done,
      cancel: () => {
        controller.abort();
        queueMicrotask(() => end('cancelled'));
      },
    };
  };
  host.runTurn = (request, handlers) => {
    calls.push('runTurn');
    const controller = new AbortController();
    let finished = false;
    let text = '';
    let ordinal = 0;
    let settle: (result: AiResult<AiTurnCompletion>) => void = () => undefined;
    const done = new Promise<AiResult<AiTurnCompletion>>((resolve) => {
      settle = resolve;
    });
    const emit = (event: AiTurnEvent) => {
      if (finished) return;
      if (event.kind === 'done' || event.kind === 'error') finished = true;
      handlers.onEvent(event);
      if (event.kind === 'done') settle({ ok: true, value: event.completion });
      if (event.kind === 'error') settle({ ok: false, error: event.error });
    };
    const model = request.model ?? selectModel(models, preferences.model)?.id ?? 'fake:model';
    const complete = (reply: string, cancelled: boolean): AiTurnCompletion => ({
      text: reply,
      model,
      finishReason: cancelled ? 'cancelled' : 'stop',
      usage: null,
      append: [
        { role: 'user', content: request.input },
        ...(reply ? [{ role: 'assistant' as const, content: reply }] : []),
      ],
      complete: !cancelled,
    });
    const run: FakeTurnRun = {
      signal: controller.signal,
      async call(name, args) {
        ordinal += 1;
        const callId = `call-${ordinal}`;
        const began = Date.now();
        const finished = (result: AiTurnToolResult) => {
          emit({
            kind: 'tool-finished',
            callId,
            name,
            isError: result.isError === true,
            durationMs: Date.now() - began,
            truncated: false,
          });
          return result;
        };
        try {
          return finished(
            await handlers.onToolCall({
              callId,
              name,
              arguments: args,
              ordinal,
              budgetCharacters: 8_000,
              contextWindow: 8_192,
              onCancel: (listener) => {
                if (controller.signal.aborted) listener();
                else controller.signal.addEventListener('abort', listener, { once: true });
              },
            }),
          );
        } catch (error) {
          return finished({
            text: error instanceof Error ? error.message : 'The tool failed.',
            isError: true,
          });
        }
      },
      delta(piece) {
        text += piece;
        emit({ kind: 'delta', text: piece });
      },
    };
    queueMicrotask(async () => {
      if (!ready()) return emit({ kind: 'error', error: NOT_CONNECTED });
      emit({
        kind: 'started',
        contextWindow: 8_192,
        maxOutputTokens: null,
        toolListing: 'full',
        history: { kept: request.history.length, trimmed: 0, condensed: 0 },
      });
      try {
        const reply = options.turn
          ? await options.turn(request, run)
          : `You asked: ${request.input}`;
        if (!options.turn) run.delta(reply);
        emit({
          kind: 'done',
          completion: complete(controller.signal.aborted ? text : reply, controller.signal.aborted),
        });
      } catch (error) {
        emit({
          kind: 'error',
          error: {
            code: 'unknown',
            message: error instanceof Error ? error.message : 'The turn failed.',
          },
        });
      }
    });
    return {
      done,
      cancel: () => {
        controller.abort();
        queueMicrotask(() => emit({ kind: 'done', completion: complete(text, true) }));
      },
    };
  };

  if (options.modelDownloads === false) return host;

  host.availableModels = async () => {
    calls.push('availableModels');
    return ready() ? { ok: true, value: available } : { ok: false, error: NOT_CONNECTED };
  };
  host.installModel = (modelId, onProgress): AiModelInstallHandle => {
    calls.push('installModel');
    let settle: (result: AiResult<AiModelInfo>) => void = () => undefined;
    let finished = false;
    const done = new Promise<AiResult<AiModelInfo>>((resolve) => {
      settle = (result) => {
        if (finished) return;
        finished = true;
        resolve(result);
      };
    });
    if (!ready()) {
      settle({ ok: false, error: NOT_CONNECTED });
    } else if (options.installs === 'manual') {
      pending.set(modelId, { onProgress, settle });
    } else {
      queueMicrotask(() => {
        onProgress?.({ phase: 'downloading', message: 'Downloading…', percent: 50 });
        queueMicrotask(() => settle(completeInstall(modelId)));
      });
    }
    return {
      done,
      cancel: () => {
        pending.delete(modelId);
        settle({ ok: false, error: { code: 'cancelled', message: 'The download was cancelled.' } });
      },
    };
  };
  return host;
}
