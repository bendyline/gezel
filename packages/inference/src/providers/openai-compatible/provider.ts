/**
 * Model servers: OpenAI-compatible servers the person added by address, run
 * with Gezel's own turn loop. Only the forward pass happens on the server.
 *
 * A {@link ModelServerConnection} is one server: its queue, the fetch that
 * carries its key, its flavor and what it has said about its models. An
 * {@link OpenAICompatibleProvider} is a view of one model on it, because the
 * context window (read synchronously by ChatManager) is per model.
 *
 * Changing a server's settings disposes its connection; a session bound to
 * the old one throws `ProviderDisposedError` before its next request, and
 * ChatManager rebinds it to the new connection.
 */
import {
  type ModelServer,
  type ModelServerContextSource,
  joinModelServerModelId,
  modelServerCatalogLookupId,
  splitModelServerModelId,
} from '@bendyline/gezel';
import {
  LlamaCppSession,
  type LocalEngineHost,
  ProviderDisposedError,
  TOOL_GRAMMAR_FALLBACK_ORDER,
  type ToolGrammarFallback,
  constrainedToolNoSignalMsForModel,
  tryParseContextOverflow,
} from '@bendyline/gezel/local-loop';
import {
  ProviderQueue,
  backgroundLaneCap,
  defaultAmbientQuietMs,
  defaultQueueYieldQuantumMs,
} from '../queue.js';
import { createToolExecutor, withoutImageInspection } from '../tool-executor.js';
import type { LLMProvider, LLMSession, ModelInfo, SessionOpts } from '../types.js';
import { type ModelServerFlavorEntry, listedImageInput, modelServerFlavor } from './flavors.js';
import { ModelServerRequestError } from './server-fetch.js';

/**
 * The window a model gets when nothing better is known. Low on purpose: too
 * small only compacts early, while too large against a server that truncates
 * quietly drops the system prompt with no error at all.
 */
export const MODEL_SERVER_DEFAULT_CONTEXT_WINDOW = 16_384;

/** How long a model listing is trusted before the next turn asks again. */
const LISTING_TTL_MS = 5 * 60_000;
/** A listing is a question, not an inference: it should answer at once. */
const LISTING_TIMEOUT_MS = 5_000;

export interface ModelServerListedModel {
  id: string;
  /** What the server's own listing reported, if anything. */
  contextWindow?: number;
  ownedBy?: string;
  /** Whether the entry carried `max_model_len`. */
  maxModelLen?: boolean;
  /** Whether the listing said the model takes images; absent when it said nothing. */
  images?: boolean;
}

/** The engine host every session on one server shares: its queue, its grammar memory. */
class ModelServerHost implements LocalEngineHost {
  readonly name = 'openai-compatible';
  readonly queue: ProviderQueue;
  private disposed = false;
  private forcedToolChoiceUnsupported = false;
  private toolGrammarFloor: { minToolCount: number; tier: ToolGrammarFallback } | null = null;

  constructor(slots: number) {
    this.queue = new ProviderQueue({
      // One logical lane above the interactive width, so a chore a turn
      // waits on (a mid-turn compaction) can still run.
      concurrency: slots + 1,
      interactiveConcurrency: slots,
      backgroundConcurrency: backgroundLaneCap(slots),
      ambientQuietMs: defaultAmbientQuietMs(),
      yieldQuantumMs: defaultQueueYieldQuantumMs(),
    });
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    this.disposed = true;
  }

  get supportsForcedToolChoice(): boolean {
    return !this.forcedToolChoiceUnsupported;
  }

  /** The server schedules its own slots; Gezel's queue is the only gate here. */
  async acquireExclusiveEngineRequest(): Promise<() => void> {
    return () => {};
  }

  getCacheAdapter(): null {
    return null;
  }

  noteToolGrammarFloor(toolCount: number, tier: ToolGrammarFallback): void {
    if (tier === 'none' || toolCount <= 0) return;
    const prev = this.toolGrammarFloor;
    const prevRank = prev ? TOOL_GRAMMAR_FALLBACK_ORDER.indexOf(prev.tier) : -1;
    this.toolGrammarFloor = {
      minToolCount: Math.min(prev?.minToolCount ?? toolCount, toolCount),
      tier: TOOL_GRAMMAR_FALLBACK_ORDER.indexOf(tier) > prevRank ? tier : (prev?.tier ?? tier),
    };
  }

  toolGrammarFloorFor(toolCount: number): ToolGrammarFallback {
    const floor = this.toolGrammarFloor;
    return floor && toolCount >= floor.minToolCount ? floor.tier : 'none';
  }

  noteForcedToolChoiceUnsupported(): void {
    this.forcedToolChoiceUnsupported = true;
  }

  _registerActiveSession(): void {}

  _deregisterActiveSession(): void {}
}

export interface ModelServerConnectionOptions {
  server: ModelServer;
  /** Carries the key, pins the certificate; see `createModelServerFetch`. */
  fetchImpl: typeof fetch & { close?(): Promise<void> };
  /** Called when the server's own refusal reveals a model's real context window. */
  onLearnedContextWindow?: (modelId: string, contextWindow: number) => void;
}

export class ModelServerConnection {
  readonly server: ModelServer;
  readonly flavor: ModelServerFlavorEntry;
  readonly host: ModelServerHost;
  readonly baseUrl: string;
  /** The fetch sessions use: the server fetch plus the overflow watch. */
  readonly fetch: typeof fetch;
  private readonly serverFetch: ModelServerConnectionOptions['fetchImpl'];
  private readonly onLearned: ModelServerConnectionOptions['onLearnedContextWindow'];
  private readonly learned = new Map<string, number>();
  private listing: { at: number; models: ModelServerListedModel[] } | null = null;
  private listingInFlight: Promise<ModelServerListedModel[]> | null = null;
  private readonly views = new Map<string, OpenAICompatibleProvider>();

  constructor(opts: ModelServerConnectionOptions) {
    this.server = opts.server;
    this.flavor = modelServerFlavor(opts.server.flavor);
    this.host = new ModelServerHost(opts.server.concurrency ?? 2);
    this.baseUrl = opts.server.baseUrl.replace(/\/+$/, '');
    this.serverFetch = opts.fetchImpl;
    this.onLearned = opts.onLearnedContextWindow;
    this.fetch = this.watchForOverflow(opts.fetchImpl);
  }

  get isDisposed(): boolean {
    return this.host.isDisposed;
  }

  /** Stop new sessions here; sessions already bound rebind on their next send. */
  async dispose(): Promise<void> {
    this.host.dispose();
    await this.serverFetch.close?.().catch(() => {});
  }

  /** The provider for one of this server's models (its own id, no server prefix). */
  provider(modelId: string): OpenAICompatibleProvider {
    let view = this.views.get(modelId);
    if (!view) {
      view = new OpenAICompatibleProvider(this, modelId);
      this.views.set(modelId, view);
    }
    return view;
  }

  /** `GET {root}/models`, cached for a few minutes. Throws a `ModelServerRequestError` a person can act on. */
  async listModels(
    signal?: AbortSignal,
    opts: { fresh?: boolean } = {},
  ): Promise<ModelServerListedModel[]> {
    if (!opts.fresh && this.listing && Date.now() - this.listing.at < LISTING_TTL_MS) {
      return this.listing.models;
    }
    this.listingInFlight ??= this.fetchListing(signal).finally(() => {
      this.listingInFlight = null;
    });
    return this.listingInFlight;
  }

  private async fetchListing(signal?: AbortSignal): Promise<ModelServerListedModel[]> {
    const timeout = AbortSignal.timeout(LISTING_TIMEOUT_MS);
    const res = await this.serverFetch(`${this.baseUrl}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ModelServerRequestError(
        'unreachable',
        res.status === 404
          ? `The model server "${this.server.name}" has no model list at ${this.baseUrl}/models. Check the address: it is usually the part before /chat/completions.`
          : `The model server "${this.server.name}" answered ${res.status} when asked for its models.`,
        res.status,
      );
    }
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
    const data = Array.isArray(body?.data) ? body.data : [];
    const models: ModelServerListedModel[] = [];
    for (const raw of data) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.id !== 'string' || entry.id.length === 0) continue;
      const contextWindow = this.flavor.contextWindowOf(entry);
      const images = listedImageInput(entry);
      models.push({
        id: entry.id,
        ...(contextWindow ? { contextWindow } : {}),
        ...(images !== undefined ? { images } : {}),
        ...(typeof entry.owned_by === 'string' ? { ownedBy: entry.owned_by } : {}),
        ...(typeof entry.max_model_len === 'number' ? { maxModelLen: true } : {}),
      });
    }
    await this.addListedContextWindows(models, signal);
    this.listing = { at: Date.now(), models };
    return models;
  }

  /**
   * Fill in windows the OpenAI model list left out from the flavor's own
   * endpoint (LM Studio's `/api/v1/models`). Same origin, so the key may go
   * there; a server without the endpoint costs one quick 404.
   */
  private async addListedContextWindows(
    models: ModelServerListedModel[],
    signal?: AbortSignal,
  ): Promise<void> {
    const listings = this.flavor.contextListings ?? [];
    if (listings.length === 0 || models.every((m) => m.contextWindow)) return;
    const origin = new URL(this.baseUrl).origin;
    for (const listing of listings) {
      const timeout = AbortSignal.timeout(LISTING_TIMEOUT_MS);
      const res = await this.serverFetch(`${origin}${listing.path}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }).catch(() => null);
      if (!res?.ok) {
        await res?.body?.cancel().catch(() => {});
        continue;
      }
      const windows = listing.parse(await res.json().catch(() => null));
      for (const model of models) {
        const window = windows.get(model.id);
        if (window && !model.contextWindow) model.contextWindow = window;
      }
      return;
    }
  }

  /**
   * One chat request outside any session, for Test's pressed stages. Goes
   * through the same fetch as a turn: the key only to this server, no
   * redirects, the pinned certificate, the overflow watch.
   */
  rawChat(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * The window a session on `modelId` is built for, and where it came from:
   * the person's setting, then what the server reported (its listing, Test,
   * a refusal), then the conservative default.
   */
  contextWindowFor(modelId: string): {
    tokens: number;
    source: ModelServerContextSource | 'assumed';
  } {
    const settings = this.server.models?.[modelId];
    const learned = this.learned.get(modelId);
    if (learned !== undefined && (!settings?.contextWindow || settings.contextWindow > learned)) {
      return { tokens: learned, source: 'overflow' };
    }
    if (settings?.contextWindow) {
      return { tokens: settings.contextWindow, source: settings.contextWindowSource ?? 'person' };
    }
    const listed = this.listing?.models.find((m) => m.id === modelId)?.contextWindow;
    if (listed) return { tokens: listed, source: 'server' };
    return { tokens: MODEL_SERVER_DEFAULT_CONTEXT_WINDOW, source: 'assumed' };
  }

  /**
   * Whether a session on `modelId` is sent images: the person's setting, then
   * what the server's list said, else off. A text model sent an image fails
   * the whole request, so silence is no.
   */
  imagesFor(modelId: string): { enabled: boolean; source: 'person' | 'server' | 'none' } {
    const chosen = this.server.models?.[modelId]?.images;
    if (chosen !== undefined) return { enabled: chosen, source: 'person' };
    const listed = this.listing?.models.find((m) => m.id === modelId)?.images;
    if (listed !== undefined) return { enabled: listed, source: 'server' };
    return { enabled: false, source: 'none' };
  }

  /** Model infos for pickers, ids namespaced by this server. */
  async listModelInfos(signal?: AbortSignal): Promise<ModelInfo[]> {
    const listed = await this.listModels(signal);
    return listed.map((model) => {
      const window = this.contextWindowFor(model.id);
      const parameterSize = this.server.models?.[model.id]?.parameterSize;
      return {
        id: joinModelServerModelId(this.server.id, model.id),
        name: model.id,
        group: this.server.name,
        contextWindow: window.tokens,
        supportsTools: true,
        ...(parameterSize ? { parameterSize } : {}),
      };
    });
  }

  /**
   * A refusal for size is the server stating the model's real window. Read it
   * from a copy of the response so the session still sees the original.
   */
  private watchForOverflow(inner: typeof fetch): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const res = await inner(input, init);
      if (res.status === 400) {
        // vLLM started without tool calling refuses every request that
        // carries tools, which every turn does. Say how to fix the server.
        const text = await res
          .clone()
          .text()
          .catch(() => '');
        if (TOOL_CALLING_OFF.test(text)) {
          await res.body?.cancel().catch(() => {});
          throw new ModelServerRequestError(
            'tool-calling-off',
            `The model server "${this.server.name}" has tool calling turned off, and Gezel's crew needs it. Start vLLM with --enable-auto-tool-choice and the --tool-call-parser that fits this model.`,
            400,
          );
        }
      }
      if (res.status === 400 && this.onLearned) {
        const model = modelOfRequest(init);
        if (model) {
          void res
            .clone()
            .text()
            .then((text) => {
              const overflow = tryParseContextOverflow(text);
              if (overflow && overflow.nCtx > 0) this.noteContextWindow(model, overflow.nCtx);
            })
            .catch(() => {});
        }
      }
      return res;
    }) as typeof fetch;
  }

  private noteContextWindow(modelId: string, tokens: number): void {
    if (this.learned.get(modelId) === tokens) return;
    this.learned.set(modelId, tokens);
    this.onLearned?.(modelId, tokens);
  }
}

/**
 * vLLM's refusal of `tools` when started without them: '"auto" tool choice
 * requires --enable-auto-tool-choice and --tool-call-parser to be set'
 * (and the `required` variant naming --tool-call-parser).
 */
const TOOL_CALLING_OFF =
  /tool choice requires --(?:enable-auto-tool-choice|tool-call-parser)|tool_choice=\\?"required\\?" requires --tool-call-parser/i;

function modelOfRequest(init: RequestInit | undefined): string | undefined {
  if (typeof init?.body !== 'string') return undefined;
  try {
    const model = (JSON.parse(init.body) as { model?: unknown }).model;
    return typeof model === 'string' ? model : undefined;
  } catch {
    return undefined;
  }
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = 'openai-compatible' as const;
  readonly supportsToolExecutor = true;
  readonly supportsExternalTools = true;
  readonly supportsPriorMessages = true;

  constructor(
    private readonly connection: ModelServerConnection,
    private readonly modelId: string,
  ) {}

  get queue(): ProviderQueue {
    return this.connection.host.queue;
  }

  get serverId(): string {
    return this.connection.server.id;
  }

  async initialize(): Promise<void> {}

  /** The connection belongs to the registry, which disposes it. */
  async shutdown(): Promise<void> {}

  async createSession(opts: SessionOpts): Promise<LLMSession> {
    const connection = this.connection;
    if (connection.isDisposed) {
      throw new ProviderDisposedError(
        'openai-compatible',
        `[openai-compatible] model server "${connection.server.name}" changed — re-resolve it`,
      );
    }
    const requested = splitModelServerModelId(opts.model);
    const model =
      requested && requested.serverId === connection.server.id ? requested.modelId : this.modelId;
    // The list says which models take images; a server that cannot answer
    // leaves them off rather than failing the session.
    await connection.listModels().catch(() => undefined);
    const seesImages = connection.imagesFor(model).enabled;
    const bridges = await createToolExecutor(
      seesImages ? opts : withoutImageInspection(opts),
      '[model-server]',
    );
    return new LlamaCppSession({
      resolveBaseUrl: async () => connection.baseUrl,
      wire: connection.flavor.wire,
      markUsed: () => {},
      fetchImpl: connection.fetch,
      model,
      numCtx: connection.contextWindowFor(model).tokens,
      // A standard server sends its final usage chunk only when asked.
      includeUsageInStream: true,
      replayReasoningContent: false,
      visionEnabled: seesImages,
      disableThinkingRequestShape: 'chat-template',
      // A server that takes OpenAI's top-level `reasoning_effort` gets the
      // effort there when the model's template has no depth variable Gezel
      // knows; a llama.cpp server takes it only through the template.
      reasoningEffortRequestShape: connection.flavor.wire.tuningMap['reasoning.effort']
        ? 'openai'
        : 'none',
      ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
      systemMessage: opts.systemMessage,
      ...(opts.systemPromptLayers ? { systemPromptLayers: opts.systemPromptLayers } : {}),
      ...(opts.volatileContext ? { volatileContext: opts.volatileContext } : {}),
      priorMessages: opts.priorMessages ?? [],
      bridges,
      queue: connection.host.queue,
      provider: connection.host,
      streamingIdleMs: 300_000,
      // A server loading a model on its first request took 54 s to the first
      // byte (2026-12-06); a big model on a slower box takes longer.
      preFirstByteIdleMs: 600_000,
      postReasoningWatchdogMs: 30_000,
      constrainedToolNoSignalMs: constrainedToolNoSignalMsForModel(
        modelServerCatalogLookupId(model),
      ),
      ...(opts.externalTools && opts.externalTools.length > 0
        ? { externalTools: opts.externalTools }
        : {}),
      ...(opts.requestCompaction ? { requestCompaction: opts.requestCompaction } : {}),
      ...(opts.forceDirectFileWork ? { forceDirectFileWork: true } : {}),
      ...(opts.directFileWorkTargetPath
        ? { directFileWorkTargetPath: opts.directFileWorkTargetPath }
        : {}),
      ...(opts.profile ? { profile: opts.profile } : {}),
      ...(opts.activeCraftbookStep ? { activeCraftbookStep: opts.activeCraftbookStep } : {}),
      ...(opts.tuning ? { tuning: opts.tuning } : {}),
      ...(opts.terminalToolPolicy ? { terminalToolPolicy: opts.terminalToolPolicy } : {}),
    });
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.connection.listModelInfos(signal);
  }

  getContextWindow(): number {
    return this.connection.contextWindowFor(this.modelId).tokens;
  }

  /** Ask the server first, so a window its listing reports is used from the first turn. */
  async prepareContextWindow(): Promise<number> {
    await this.connection.listModels().catch(() => undefined);
    return this.getContextWindow();
  }
}
