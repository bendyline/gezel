/**
 * OpenRouter: one key, hundreds of models from many companies, run with
 * Gezel's own turn loop. Only the forward pass happens elsewhere.
 *
 * An {@link OpenRouterConnection} holds what every session shares: the queue,
 * the fetch that carries the key, and the model list. An
 * {@link OpenRouterProvider} is a view of one model on it, because the context
 * window (read synchronously by ChatManager) is per model. ChatManager caches
 * the view of the default model and asks it for the others (`forModel`).
 */
import { randomUUID } from 'node:crypto';
import { type OpenRouterConfig, createLogger } from '@bendyline/gezel';
import {
  ProviderQueue,
  backgroundLaneCap,
  defaultAmbientQuietMs,
  defaultQueueYieldQuantumMs,
} from '@bendyline/gezel-inference/internal/providers/queue';
import {
  createToolExecutor,
  withoutImageInspection,
} from '@bendyline/gezel-inference/internal/providers/tool-executor';
import type {
  LLMProvider,
  LLMSession,
  ModelInfo,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import {
  type BilledRequestUsage,
  LlamaCppSession,
  type LocalEngineHost,
  OPENROUTER_WIRE_PROFILE,
  ProviderDisposedError,
  type ToolGrammarFallback,
  classifyLocalModelTier,
  constrainedToolNoSignalMsForModel,
} from '@bendyline/gezel/local-loop';
import { OPENROUTER_API_ROOT } from './attribution.js';
import { OpenRouterRequestError, describeOpenRouterFailure } from './errors.js';
import { createOpenRouterFetch } from './fetch.js';
import {
  type OpenRouterModel,
  defaultOpenRouterModel,
  openRouterModelInfos,
  parseOpenRouterModel,
  workingWindow,
} from './models.js';
import { prepareOpenRouterBody } from './request.js';

const log = createLogger('openrouter');

const DEFAULT_CONCURRENCY = 10;
/** Prices and retirements change by the day, not by the turn. */
const MODEL_LIST_TTL_MS = 30 * 60_000;
/** A list that failed to load is asked for again, but not by every turn. */
const MODEL_LIST_RETRY_MS = 60_000;
const MODEL_LIST_TIMEOUT_MS = 20_000;
/** Waits before each try: a stopped reply is listed some 5 to 15 seconds after it. */
const CHARGE_WAITS_MS: readonly number[] = [4_000, 4_000, 4_000, 6_000, 12_000];
const CHARGE_TIMEOUT_MS = 15_000;
/** OpenRouter's largest page. */
const MODEL_LIST_PAGE = 1_000;

/** The engine host every session shares. Nothing here runs an engine. */
class OpenRouterHost implements LocalEngineHost {
  readonly name = 'openrouter';
  readonly queue: ProviderQueue;
  readonly supportsForcedToolChoice = true;
  isDisposed = false;

  constructor(concurrency: number, affinity: boolean | undefined) {
    this.queue = new ProviderQueue({
      // One logical lane above the interactive width, so a chore a turn waits
      // on (a mid-turn compaction) can still run.
      concurrency: concurrency + 1,
      interactiveConcurrency: concurrency,
      backgroundConcurrency: backgroundLaneCap(concurrency),
      ambientQuietMs: defaultAmbientQuietMs(),
      yieldQuantumMs: defaultQueueYieldQuantumMs(),
      ...(affinity !== undefined ? { affinity } : {}),
    });
  }

  async acquireExclusiveEngineRequest(): Promise<() => void> {
    return () => {};
  }

  getCacheAdapter(): null {
    return null;
  }

  toolGrammarFloorFor(): ToolGrammarFallback {
    return 'none';
  }

  noteToolGrammarFloor(): void {}
  noteForcedToolChoiceUnsupported(): void {}
  _registerActiveSession(): void {}
  _deregisterActiveSession(): void {}
}

export interface OpenRouterConnectionOptions {
  apiKey: string;
  /** The person's privacy choices, read before every request so a change applies at once. */
  readPreferences: () => Promise<OpenRouterConfig | undefined>;
  concurrency?: number;
  affinity?: boolean;
  /** Test seam: what carries requests, and which build this is. */
  baseFetch?: typeof fetch;
  version?: string;
  chargeWaitsMs?: readonly number[];
}

export class OpenRouterConnection {
  readonly host: OpenRouterHost;
  readonly fetch: typeof fetch;
  private readonly readPreferences: OpenRouterConnectionOptions['readPreferences'];
  private preferences: OpenRouterConfig | undefined;
  private models: ReadonlyMap<string, OpenRouterModel> = new Map();
  private modelsStaleAt = 0;
  private modelsInFlight: Promise<void> | null = null;
  private readonly chargeWaitsMs: readonly number[];

  constructor(opts: OpenRouterConnectionOptions) {
    this.host = new OpenRouterHost(opts.concurrency ?? DEFAULT_CONCURRENCY, opts.affinity);
    this.readPreferences = opts.readPreferences;
    this.chargeWaitsMs = opts.chargeWaitsMs ?? CHARGE_WAITS_MS;
    this.fetch = createOpenRouterFetch({
      apiKey: opts.apiKey,
      ...(opts.baseFetch ? { baseFetch: opts.baseFetch } : {}),
      ...(opts.version !== undefined ? { version: opts.version } : {}),
    });
  }

  dispose(): void {
    this.host.isDisposed = true;
  }

  /** The person's choices as last read. */
  get currentPreferences(): OpenRouterConfig | undefined {
    return this.preferences;
  }

  /** A failed read keeps the last answer; without one, the strictest defaults apply. */
  async refreshPreferences(): Promise<OpenRouterConfig | undefined> {
    try {
      this.preferences = await this.readPreferences();
    } catch (err) {
      log.warn(`[openrouter] could not read the privacy choices: ${String(err)}`);
    }
    return this.preferences;
  }

  model(id: string): OpenRouterModel | undefined {
    return this.models.get(id);
  }

  /**
   * What a reply cost that was stopped before it could say. OpenRouter charges
   * for what was written up to then, and lists the amount shortly after.
   */
  async findCharge(generationId: string): Promise<BilledRequestUsage | null> {
    for (const wait of this.chargeWaitsMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, wait).unref());
      try {
        const res = await this.fetch(
          `${OPENROUTER_API_ROOT}/generation?id=${encodeURIComponent(generationId)}`,
          {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(CHARGE_TIMEOUT_MS),
          },
        );
        return chargeOf(await res.json());
      } catch (err) {
        if (err instanceof OpenRouterRequestError && err.kind === 'key_refused') return null;
      }
    }
    log.info('[openrouter] a stopped reply has no listed cost yet, so none is shown for it');
    return null;
  }

  get knownModels(): ReadonlyMap<string, OpenRouterModel> {
    return this.models;
  }

  /**
   * The models this key may use. Throws only when there is no earlier list to
   * fall back on.
   */
  async loadModels(signal?: AbortSignal): Promise<ReadonlyMap<string, OpenRouterModel>> {
    if (Date.now() < this.modelsStaleAt && this.models.size > 0) return this.models;
    this.modelsInFlight ??= this.fetchModels(signal).finally(() => {
      this.modelsInFlight = null;
    });
    try {
      await this.modelsInFlight;
    } catch (err) {
      if (this.models.size === 0) throw err;
      this.modelsStaleAt = Date.now() + MODEL_LIST_RETRY_MS;
      log.warn(`[openrouter] keeping the earlier model list: ${String(err)}`);
    }
    return this.models;
  }

  private async fetchModels(signal?: AbortSignal): Promise<void> {
    const models = new Map<string, OpenRouterModel>();
    // `/models/user` leaves out what the person's own OpenRouter settings rule out.
    for (let offset = 0; ; offset += MODEL_LIST_PAGE) {
      const timeout = AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS);
      const res = await this.fetch(
        `${OPENROUTER_API_ROOT}/models/user?limit=${MODEL_LIST_PAGE}&offset=${offset}`,
        {
          headers: { Accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        },
      );
      const body = (await res.json()) as { data?: unknown };
      const page = Array.isArray(body.data) ? body.data : [];
      for (const raw of page) {
        const model = parseOpenRouterModel(raw);
        if (model) models.set(model.id, model);
      }
      if (page.length < MODEL_LIST_PAGE) break;
    }
    this.models = models;
    this.modelsStaleAt = Date.now() + MODEL_LIST_TTL_MS;
  }
}

/** One entry of OpenRouter's request list, in the terms of a reply's own usage. */
function chargeOf(body: unknown): BilledRequestUsage | null {
  const entry = (body as { data?: Record<string, unknown> } | null)?.data;
  const count = (value: unknown) => (typeof value === 'number' ? value : 0);
  if (typeof entry?.total_cost !== 'number') return null;
  return {
    prompt_tokens: count(entry.native_tokens_prompt),
    completion_tokens: count(entry.native_tokens_completion),
    prompt_tokens_details: { cached_tokens: count(entry.native_tokens_cached) },
    cost: entry.total_cost,
  };
}

export class OpenRouterProvider implements LLMProvider {
  readonly name = 'openrouter' as const;
  readonly supportsToolExecutor = true;
  readonly supportsExternalTools = true;
  readonly supportsPriorMessages = true;
  private readonly views = new Map<string, OpenRouterProvider>();

  constructor(
    readonly connection: OpenRouterConnection,
    /** Absent on the view of whichever model is the default. */
    private readonly modelId?: string,
  ) {}

  get queue(): ProviderQueue {
    return this.connection.host.queue;
  }

  /** The same connection, seen as one of its models. */
  forModel(modelId: string | undefined): OpenRouterProvider {
    if (!modelId || modelId === this.modelId) return this;
    let view = this.views.get(modelId);
    if (!view) {
      view = new OpenRouterProvider(this.connection, modelId);
      this.views.set(modelId, view);
    }
    return view;
  }

  async initialize(): Promise<void> {
    await this.connection.refreshPreferences();
  }

  async shutdown(): Promise<void> {
    this.connection.dispose();
  }

  getEffectiveModelId(): string {
    return (
      this.modelId ??
      defaultOpenRouterModel(
        this.connection.currentPreferences?.start,
        this.connection.knownModels,
        this.connection.currentPreferences?.allowTrainingOnFreeModels,
      )
    );
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return openRouterModelInfos((await this.connection.loadModels(signal)).values());
  }

  getContextWindow(): number {
    return workingWindow(this.connection.model(this.getEffectiveModelId()));
  }

  async prepareContextWindow(model?: string, signal?: AbortSignal): Promise<number> {
    await this.connection.loadModels(signal).catch(() => undefined);
    return workingWindow(this.connection.model(model ?? this.getEffectiveModelId()));
  }

  async createSession(opts: SessionOpts): Promise<LLMSession> {
    const { connection } = this;
    if (connection.host.isDisposed) {
      throw new ProviderDisposedError(
        'openrouter',
        '[openrouter] the OpenRouter settings changed; bind the session again',
      );
    }
    // Without the list a turn still runs, on cautious guesses about the model.
    await connection.loadModels().catch((err: unknown) => {
      log.warn(`[openrouter] no model list: ${String(err)}`);
    });
    const modelId = opts.model ?? this.getEffectiveModelId();
    const model = connection.model(modelId);
    const seesImages = model?.inputs.has('image') === true;
    const tier = classifyLocalModelTier({ providerName: 'openrouter', modelId });
    // Wording-driven tool narrowing rescues small models; a large one only
    // loses its judgment to it.
    const fileTurnModes = tier === 'tiny' || tier === 'small' || tier === 'medium';
    const sessionKey = randomUUID();
    const bridges = await createToolExecutor(
      seesImages ? opts : withoutImageInspection(opts),
      '[openrouter]',
    );
    return new LlamaCppSession({
      resolveBaseUrl: async () => {
        await connection.refreshPreferences();
        return OPENROUTER_API_ROOT;
      },
      wire: OPENROUTER_WIRE_PROFILE,
      markUsed: () => {},
      fetchImpl: connection.fetch,
      prepareBody: (body) =>
        prepareOpenRouterBody(body, {
          model: connection.model(modelId),
          effort: opts.reasoningEffort,
          sessionKey,
          privacy: connection.currentPreferences,
        }),
      describeStreamError: (event) =>
        describeOpenRouterFailure({ status: 200, body: event, model: modelId }),
      cutOffCharges: {
        header: 'x-generation-id',
        find: (generationId) => connection.findCharge(generationId),
      },
      fileTurnModes,
      model: modelId,
      numCtx: workingWindow(model),
      includeUsageInStream: false,
      replayReasoningContent: false,
      visionEnabled: seesImages,
      disableThinkingRequestShape: 'chat-template',
      reasoningEffortRequestShape: 'none',
      ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
      systemMessage: opts.systemMessage,
      ...(opts.systemPromptLayers ? { systemPromptLayers: opts.systemPromptLayers } : {}),
      ...(opts.volatileContext ? { volatileContext: opts.volatileContext } : {}),
      priorMessages: opts.priorMessages ?? [],
      bridges,
      queue: connection.host.queue,
      provider: connection.host,
      streamingIdleMs: 300_000,
      // A model can think for minutes and stream nothing it may show.
      preFirstByteIdleMs: 600_000,
      postReasoningWatchdogMs: 30_000,
      constrainedToolNoSignalMs: fileTurnModes ? constrainedToolNoSignalMsForModel(modelId) : 0,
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
}
