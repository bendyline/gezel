/**
 * The state machine behind an {@link AiHost} on a Gezel app SDK connection.
 *
 * It owns one provider connection, the person's AI preferences, and every
 * model install in flight. It knows nothing about Electron or IPC (the
 * bridge in `./electron-main` adapts it) and nothing about how the app
 * connects: the app's {@link KitConnector} calls `connectDesktopEmbedding`,
 * a Capacitor runtime, or anything else that yields a {@link KitConnection}.
 *
 * Three rules shape it, each with a test:
 *
 * - **Opt-out starts nothing.** While `enabled` is false no provider is
 *   connected, contacted, or hosted. Settings may still ask whether the
 *   person's own Gezel is installed, so the connection controls appear only
 *   when they are relevant.
 * - **Only a gesture can prompt.** `start()` and re-enabling reuse a stored
 *   grant, then fall back to the provider the app hosts. The consent
 *   handshake with the person's own Gezel runs only from `connect()`, which
 *   an interface calls from a click.
 * - **Every operation ends exactly once.** A model install, a chat and a
 *   tool turn each end with one `done` or one error, whether they finished,
 *   failed, were cancelled, timed out, or lost their provider.
 *
 * Ported from DocBlocks' `main/ai/ai-service.ts`, which DocBlocks' desktop now
 * replaces with this host.
 */

import {
  type AiChatCompletion,
  type AiChatEvent,
  type AiChatHandle,
  type AiChatRequest,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnHandle,
  type AiTurnHandlers,
  type AiTurnRequest,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
  parseAiChatRequest,
  parseAiTurnRequest,
  parseAiTurnToolResult,
} from '../port/chat.js';
import {
  type AiChatKnowledge,
  type AiKnowledgeAPI,
  type AiKnowledgeArticle,
  type AiKnowledgeArticlePage,
  type AiKnowledgeState,
  WORKSPACE_KNOWLEDGE_NAME,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeQuery,
} from '../port/knowledge.js';
import type { ModelLibrary } from '../port/library.js';
import { isModelReady, selectModel } from '../port/models.js';
import type {
  AiConnectionStep,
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
  AiUnavailableReason,
} from '../port/types.js';
import { AI_WIRE_LIMITS, isBoundedString } from '../port/wire.js';
import {
  type ChatBodyInput,
  type ChatChunk,
  type KitAppClient,
  type ProviderTurnEvent,
  type ProviderTurnRunner,
  type RequestLimits,
  buildChatCompletionBody,
  chatMessages,
  partialTranscript,
  requestLimitsOf,
  toChatChunk,
  turnRunner,
  withinRequestLimits,
} from './chat.js';
import {
  AiHostError,
  type ErrorTranslator,
  type ErrorWording,
  createErrorTranslator,
} from './errors.js';
import {
  type KitKnowledgeClient,
  type KitKnowledgeContext,
  knowledgeState,
  readArticle,
  searchArticles,
  updateKnowledge,
  withKnowledge,
} from './knowledge.js';
import { type HostModelLibrary, createModelLibrary } from './library.js';
import {
  type KitModelEntry,
  type ModelPolicy,
  toAiModelDownloadList,
  toAiModelList,
} from './models.js';

/** What the person's own provider install looks like right now. */
export interface KitDetection {
  /** The person's own Gezel is installed. */
  readonly installed: boolean;
  readonly running: boolean;
  readonly version: string | null;
  /**
   * The app can run a provider itself when the person's own is absent or will
   * not connect. When true, a missing provider is not a reason to stop.
   */
  readonly canHost: boolean;
  /** A concrete explanation when the provider this app hosts cannot run here. */
  readonly hostUnavailableReason?: string;
}

export interface KitConnectOptions {
  /**
   * False for a silent reconnect: reuse a stored grant or host privately,
   * and never start a consent handshake.
   */
  readonly interactive: boolean;
  /** Present only on an interactive attempt. */
  onVerificationCode?(code: string): void;
}

/** Download or preparation progress, as the SDK's `ModelProgress` reports it. */
export interface KitModelProgress {
  readonly phase: string;
  readonly message: string;
  readonly percent?: number;
  readonly bytesWritten?: number;
  readonly totalBytes?: number;
}

/** The part of the SDK's `ModelImportReview` the host reads. */
export interface KitModelImportReview {
  readonly source: { readonly kind: 'huggingface' | 'local-file' };
  readonly engine: string;
  readonly name: string;
  readonly author?: string | undefined;
  readonly license?: string | undefined;
  readonly selectedFile: string;
  readonly choices: readonly {
    readonly key: string;
    readonly quant?: string | undefined;
    readonly sizeBytes: number;
    readonly fit?: unknown;
  }[];
  readonly downloadBytes: number;
  readonly checks: readonly {
    readonly status: 'pass' | 'warn' | 'fail';
    readonly title: string;
    readonly detail: string;
  }[];
  readonly blocked: boolean;
  readonly alreadyInstalled: boolean;
  readonly catalogMatch?: { readonly id: string; readonly name: string } | undefined;
}

export interface KitModelImports {
  review(reference: string, options?: { file?: string }): Promise<KitModelImportReview>;
  reviewFiles(paths: readonly string[]): Promise<KitModelImportReview>;
  // Methods, so that an SDK review, which has more, is accepted back.
  confirm(review: KitModelImportReview): Promise<string>;
  discard(review: KitModelImportReview): Promise<void>;
}

/** The part of the SDK's `ModelManager` the host uses. */
export interface KitModelCommandLines {
  look(): Promise<
    readonly {
      readonly id: string;
      readonly name: string;
      readonly company: string;
      readonly state: 'ready' | 'missing' | 'signed-out' | 'unsuitable';
      readonly reason?: string | undefined;
      readonly models: readonly {
        readonly id: string;
        readonly name: string;
        readonly context_window?: number | undefined;
        readonly added: boolean;
      }[];
    }[]
  >;
  add(commandLine: string, model: string): Promise<string>;
}

export interface KitModelManager {
  list(options?: { signal?: AbortSignal | undefined }): Promise<readonly KitModelEntry[]>;
  /** One model's readiness. A hosted provider loads whatever it is asked for, so chat checks first. */
  inspect?(
    id: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<
    | (Pick<KitModelEntry, 'max_output_tokens' | 'supported_options'> & {
        readonly availability?: string | undefined;
        readonly unavailable_reason?: string | undefined;
      })
    | null
  >;
  /**
   * Resolves with the prepared model. Its `id` may differ from the one asked
   * for: a phone installs a catalog download under an id of its own.
   */
  prepare(
    id: string,
    options?: {
      allowDownload?: boolean;
      signal?: AbortSignal | undefined;
      onProgress?(progress: KitModelProgress): void;
    },
  ): Promise<unknown>;
  /** Models from outside the catalog, as the SDK's `ModelImports`. */
  readonly imports?: KitModelImports | undefined;
  /** Command lines that answer with text, as the SDK's `ModelCommandLines`. */
  readonly commandLines?: KitModelCommandLines | undefined;
  /** Absent where the models are not this app's to manage. */
  cancelDownload?(id: string): Promise<unknown>;
  remove?(id: string): Promise<void>;
}

/**
 * One live provider connection. An SDK `DesktopEmbeddingConnection` is one
 * as it stands; a Capacitor embedding connection is one with `mode: 'hosted'`.
 */
export interface KitConnection {
  readonly mode: 'installed' | 'hosted' | 'remote';
  /** The version actually serving, when it differs from detection. */
  readonly version?: string | null;
  readonly models: KitModelManager;
  /** Chat and tool turns: the SDK's `GezelApp`. Absent where the connection offers neither. */
  readonly app?: KitAppClient;
  /**
   * Knowledge catalogs: the SDK's knowledge client. Leave it out where the
   * provider can offer none, and say why in {@link knowledgeUnavailable}.
   */
  readonly knowledge?: KitKnowledgeClient;
  /** Why this connection offers no knowledge catalogs, in words for people. */
  readonly knowledgeUnavailable?: string;
  /** Withdraw this app's grant and forget the stored token. Absent for a hosted provider. */
  revoke?(): Promise<void>;
  close(): Promise<void>;
}

export interface KitConnector<C extends KitConnection = KitConnection> {
  /** Shown in "Connected to {name}". Defaults to "Gezel". */
  readonly providerName?: string;
  /**
   * Whether the person's own provider is installed and running. Absent where
   * there is none to find (a phone), which reads as not installed, hostable.
   */
  detect?(): Promise<KitDetection>;
  connect(options: KitConnectOptions): Promise<C>;
  /** Forget any stored grant without contacting the provider. */
  forget?(): Promise<void>;
}

export interface KitPreferenceStore {
  /**
   * What was last written. A store that has nothing yet answers the defaults,
   * `{ enabled: false, model: null }`.
   */
  read(): Promise<AiPreferences>;
  write(preferences: AiPreferences): Promise<void>;
}

export interface KitHostOptions<C extends KitConnection = KitConnection> {
  readonly connector: KitConnector<C>;
  readonly preferences: KitPreferenceStore;
  /** Error sentences in the app's words. */
  readonly wording?: ErrorWording;
  /** The app's rules for which models it recommends. */
  readonly models?: ModelPolicy;
  /** False keeps model downloads out of this app (no `availableModels`, no `installModel`). */
  readonly modelDownloads?: boolean;
  /** Model installs running at once. */
  readonly maxConcurrentInstalls?: number;
  /** A status read looks for an absent provider again at most this often. */
  readonly redetectIntervalMs?: number;
  readonly now?: () => number;
  /** False leaves knowledge catalogs out of this app (no `knowledge`). */
  readonly knowledge?: boolean;
  /** How the app's own passages are named among a request's sources. Defaults to "This workspace". */
  readonly workspaceName?: string;
  /**
   * The SDK functions the host reuses. Loaded from `@bendyline/gezel-app-sdk/browser`
   * on first use when absent; tests pass their own.
   */
  readonly sdk?: KitSdk;
  /** Diagnostics for the app's log. Never shown to the person. */
  readonly log?: (message: string) => void;
  /**
   * The chat body for one request, without streaming options. Defaults to
   * {@link buildChatCompletionBody}, DocBlocks' evaluated policy; an app that
   * benchmarks its own requests passes the function its benchmark sends.
   */
  readonly chatBody?: (input: ChatBodyInput) => object;
  /** Chats and turns running at once, across every caller. */
  readonly maxConcurrentChats?: number;
  /** Stop a stream that stalls this long between chunks once text is flowing. */
  readonly streamIdleTimeoutMs?: number;
  /**
   * Stop a stream that has produced no text after this long. Gezel owns the
   * real time-to-first-token deadline, sized to the prompt; this only catches
   * a connection that hangs without saying so.
   */
  readonly firstTextTimeoutMs?: number;
}

/** The SDK functions the host reuses rather than re-deriving. */
export interface KitSdk {
  readonly knowledgeContext: KitKnowledgeContext;
}

/** {@link AiHost} plus the lifecycle and the live connection, for app-only features. */
export interface KitHost<C extends KitConnection = KitConnection> extends AiHost {
  availableModels(): Promise<AiResult<readonly AiModelDownloadInfo[]>>;
  installModel(modelId: string, onProgress?: (progress: AiProgress) => void): AiModelInstallHandle;
  /** Absent with `modelDownloads: false`. */
  readonly library?: ModelLibrary;
  chat(request: AiChatRequest, onEvent: (event: AiChatEvent) => void): AiChatHandle;
  runTurn(request: AiTurnRequest, handlers: AiTurnHandlers): AiTurnHandle;
  /**
   * The knowledge calls of one caller, such as one window. `release(owner)`
   * cancels what that caller still waits on; `knowledge` is the default caller's.
   */
  knowledgeFor(owner: string): AiKnowledgeAPI | undefined;
  /** Cancel everything `owner` started that is still running. */
  release(owner: string): void;
  /** Load preferences and, when AI is on, reconnect silently. Call once at startup. */
  start(): Promise<void>;
  /**
   * The ready connection, or null. App-only features (DocBlocks' image
   * generation) read it on every call, so they follow the live connection.
   */
  currentConnection(): C | null;
  /** Stop everything and close the connection. */
  dispose(): Promise<void>;
}

export const DEFAULT_AI_PREFERENCES: AiPreferences = Object.freeze({
  enabled: false,
  model: null,
});

/** File errors that say a preference file is there and would not open just now. */
const UNREADABLE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EIO']);

const DEFAULT_REDETECT_INTERVAL_MS = 15_000;
const DEFAULT_MAX_CONCURRENT_INSTALLS = 2;
/** The caller behind the host's own `knowledge`, as opposed to a window's. */
const DEFAULT_OWNER = 'default';
// Across all callers. State reads coalesce per caller, so only a runaway one reaches this.
const MAX_KNOWLEDGE_REQUESTS = 16;
const KNOWLEDGE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_CHATS = 4;
// Between chunks once text flows: a stall this long means the stream is dead.
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 180_000;
// Before the first text a local model may load, prefill a long document and
// think; older providers report no progress until the reply. A shorter
// deadline here would cut a model off mid-thought.
const DEFAULT_FIRST_TEXT_TIMEOUT_MS = 30 * 60_000;

type ChatEnding = 'caller' | 'timeout' | 'teardown' | 'length';

interface ActiveChat {
  readonly controller: AbortController;
  ending: ChatEnding | null;
}

/** Split text into wire-sized deltas without separating a surrogate pair. */
function emitDeltas<K extends 'delta' | 'reasoning' = 'delta'>(
  text: string,
  emit: (event: { kind: K; text: string }) => void,
  kind: K = 'delta' as K,
): void {
  const limit = AI_WIRE_LIMITS.deltaCharacters;
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + limit, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    emit({ kind, text: text.slice(offset, end) });
    offset = end;
  }
}

/** A handle whose `done` settles from the stream's one terminal event. */
function settledBy<T>(): {
  readonly done: Promise<
    { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AiError }
  >;
  settle(result: { ok: true; value: T } | { ok: false; error: AiError }): void;
} {
  let settle: (result: { ok: true; value: T } | { ok: false; error: AiError }) => void = () =>
    undefined;
  const done = new Promise<
    { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AiError }
  >((resolve) => {
    settle = resolve;
  });
  return { done, settle };
}
const NOT_INSTALLED: KitDetection = Object.freeze({
  installed: false,
  running: false,
  version: null,
  canHost: true,
});

interface ConnectionAttempt {
  readonly interactive: boolean;
  readonly promise: Promise<AiResult<AiStatus>>;
}

function ok<T>(value: T): AiResult<T> {
  return { ok: true, value };
}

function fail<T>(error: AiError): AiResult<T> {
  return { ok: false, error };
}

function unavailable(reason: AiUnavailableReason): AiStatus {
  return { kind: 'unavailable', reason };
}

function connecting(step: AiConnectionStep, verificationCode: string | null = null): AiStatus {
  return { kind: 'connecting', step, verificationCode, progress: null };
}

function boundedLabel(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return isBoundedString(value, AI_WIRE_LIMITS.labelCharacters) ? value : null;
}

function boundedMessage(value: string | null | undefined): string | null {
  if (value === null || value === undefined || !value.trim()) return null;
  return isBoundedString(value, AI_WIRE_LIMITS.messageCharacters) ? value : null;
}

/** The id `prepare` resolved with, when it said; a phone installs a catalog download under its own. */
function preparedModelId(prepared: unknown): string | null {
  if (typeof prepared !== 'object' || prepared === null) return null;
  const id = (prepared as { readonly id?: unknown }).id;
  return isBoundedString(id, AI_WIRE_LIMITS.identifierCharacters, 1) ? id : null;
}

function boundedCode(code: string): string | null {
  return isBoundedString(code, AI_WIRE_LIMITS.verificationCodeCharacters, 1) ? code : null;
}

/** Progress as the port carries it: bounded text, a percent from 0 to 100 or null. */
export function toAiProgress(progress: KitModelProgress): AiProgress {
  const clean = (text: string, limit: number) => text.replaceAll('\0', '').slice(0, limit);
  const { bytesWritten, totalBytes } = progress;
  const raw =
    progress.percent ??
    (bytesWritten !== undefined && totalBytes !== undefined && totalBytes > 0
      ? (bytesWritten / totalBytes) * 100
      : null);
  return {
    phase: clean(progress.phase, AI_WIRE_LIMITS.progressPhaseCharacters) || 'preparing',
    message: clean(progress.message, AI_WIRE_LIMITS.messageCharacters),
    percent: raw === null || !Number.isFinite(raw) ? null : Math.min(100, Math.max(0, raw)),
  };
}

class KitHostService<C extends KitConnection> implements KitHost<C> {
  private readonly connector: KitConnector<C>;
  private readonly store: KitPreferenceStore;
  private readonly errors: ErrorTranslator;
  private readonly policy: ModelPolicy;
  private readonly downloads: boolean;
  private readonly maxInstalls: number;
  private readonly redetectIntervalMs: number;
  private readonly now: () => number;
  private readonly providerName: string;

  private current: AiStatus = unavailable('opt-out');
  private readonly listeners = new Set<(status: AiStatus) => void>();
  private preferences: AiPreferences = DEFAULT_AI_PREFERENCES;
  private preferencesLoaded: Promise<void> | null = null;
  private preferenceUpdates: Promise<void> = Promise.resolve();
  private connection: C | null = null;
  readonly library?: HostModelLibrary;
  private providerVersion: string | null = null;
  private listed: readonly AiModelInfo[] = [];
  /** What each model in a connection's last listing accepts, by id. */
  private readonly requestLimits = new WeakMap<C, ReadonlyMap<string, RequestLimits>>();
  private attempt: ConnectionAttempt | null = null;
  private detection: Promise<KitDetection> | null = null;
  private lastAttemptAt = Number.NEGATIVE_INFINITY;
  /** Bumped whenever the connection is torn down; stale async work checks it. */
  private epoch = 0;
  private readonly installs = new Set<AbortController>();
  private disposed = false;

  private readonly knowledgeEnabled: boolean;
  private readonly workspaceName: string;
  private readonly log: (message: string) => void;
  private sdk: Promise<KitSdk> | null;
  /** Knowledge requests in flight per caller, so closing a window cancels its own. */
  private readonly knowledgeRequests = new Map<string, Set<AbortController>>();
  /**
   * One catalog-state read per caller. A remount, a progress poll and a
   * Refresh click ask at once; they share the answer, never a rejection.
   */
  private readonly knowledgeStateReads = new Map<string, Promise<AiResult<AiKnowledgeState>>>();
  private readonly warned = new Set<string>();
  declare readonly knowledge?: AiKnowledgeAPI;

  private readonly chatBody: (input: ChatBodyInput) => object;
  private readonly appName: string;
  private readonly maxConcurrentChats: number;
  private readonly streamIdleTimeoutMs: number;
  private readonly firstTextTimeoutMs: number;
  /** Chats and turns in flight. */
  private readonly chats = new Set<ActiveChat>();

  constructor(options: KitHostOptions<C>) {
    this.chatBody = options.chatBody ?? buildChatCompletionBody;
    this.appName = boundedLabel(options.wording?.appName)?.trim() || 'this app';
    this.maxConcurrentChats = options.maxConcurrentChats ?? DEFAULT_MAX_CONCURRENT_CHATS;
    this.streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    this.firstTextTimeoutMs = options.firstTextTimeoutMs ?? DEFAULT_FIRST_TEXT_TIMEOUT_MS;
    this.knowledgeEnabled = options.knowledge !== false;
    this.workspaceName = boundedLabel(options.workspaceName)?.trim() || WORKSPACE_KNOWLEDGE_NAME;
    this.log = options.log ?? (() => undefined);
    this.sdk = options.sdk ? Promise.resolve(options.sdk) : null;
    if (this.knowledgeEnabled) {
      (this as { knowledge?: AiKnowledgeAPI }).knowledge = this.knowledgeFor(DEFAULT_OWNER);
    }
    this.connector = options.connector;
    this.store = options.preferences;
    this.errors = createErrorTranslator(options.wording);
    this.policy = options.models ?? {};
    this.downloads = options.modelDownloads !== false;
    if (this.downloads) this.library = this.createLibrary(options.wording);
    this.maxInstalls = options.maxConcurrentInstalls ?? DEFAULT_MAX_CONCURRENT_INSTALLS;
    this.redetectIntervalMs = options.redetectIntervalMs ?? DEFAULT_REDETECT_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.providerName = boundedLabel(options.connector.providerName)?.trim() || 'Gezel';
  }

  async start(): Promise<void> {
    await this.loadPreferences();
    if (this.preferences.enabled && !this.disposed && !this.attempt) {
      void this.beginAttempt(false);
    }
  }

  currentConnection(): C | null {
    if (this.disposed || this.current.kind !== 'ready') return null;
    return this.connection;
  }

  /**
   * The current status. A provider that was absent at the last look is looked
   * for again, silently and at most every `redetectIntervalMs`, so starting
   * Gezel after the app is noticed the next time the interface asks.
   */
  async status(): Promise<AiStatus> {
    await this.loadPreferences();
    const absent =
      this.current.kind === 'unavailable' &&
      (this.current.reason === 'not-running' ||
        this.current.reason === 'not-installed' ||
        this.current.reason === 'disconnected');
    if (
      this.preferences.enabled &&
      absent &&
      !this.attempt &&
      !this.disposed &&
      this.now() - this.lastAttemptAt >= this.redetectIntervalMs
    ) {
      void this.beginAttempt(false);
    }
    return this.current;
  }

  onStatus(listener: (status: AiStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getPreferences(): Promise<AiPreferences> {
    await this.loadPreferences();
    return this.preferences;
  }

  /** Only the person's own install; whether the app can host is irrelevant here. */
  async providerInstalled(): Promise<boolean> {
    try {
      return (await this.detectProvider()).installed;
    } catch {
      return false;
    }
  }

  setPreferences(patch: AiPreferencesPatch): Promise<AiPreferences> {
    const captured = { ...patch };
    const update = this.preferenceUpdates.then(() => this.applyPreferences(captured));
    this.preferenceUpdates = update.then(
      () => undefined,
      () => undefined,
    );
    return update;
  }

  private async applyPreferences(patch: AiPreferencesPatch): Promise<AiPreferences> {
    await this.loadPreferencesToUpdate();
    if (this.disposed) throw new Error('The AI host has been disposed.');
    const previous = this.preferences;
    const next: AiPreferences = { ...previous, ...patch };
    await this.store.write(next);
    this.preferences = next;
    this.preferencesLoaded = Promise.resolve();
    if (this.disposed) return next;

    if (previous.enabled && !next.enabled) {
      await this.teardown(false);
      this.setStatus(unavailable('opt-out'));
    } else if (!previous.enabled && next.enabled) {
      if (!this.attempt) void this.beginAttempt(false);
    } else if (
      next.enabled &&
      !this.connection &&
      !this.attempt &&
      (this.current.kind === 'error' || this.current.kind === 'unavailable')
    ) {
      // Writing the already-enabled preference is the retry Settings offers.
      // It stays silent: connecting the person's own Gezel is a separate gesture.
      void this.beginAttempt(false);
    } else if (this.current.kind === 'ready') {
      this.publishReady();
    }
    return next;
  }

  async connect(): Promise<AiResult<AiStatus>> {
    await this.loadPreferences();
    if (!this.preferences.enabled) {
      return fail(
        this.errors.error('provider-unavailable', 'Turn on AI features in Settings first.'),
      );
    }
    if (this.connection && this.current.kind === 'ready') {
      if (this.connection.mode !== 'hosted') return ok(this.current);
      // The hosted provider already works. An explicit Connect is a request
      // to replace it with the person's own Gezel.
      await this.teardown(false);
    }
    // A silent attempt may be running. Let it finish: if it reconnected with a
    // stored grant there is nothing left to ask the person.
    while (this.attempt) {
      const running = this.attempt;
      const result = await running.promise;
      if (running.interactive) return result;
      if (result.ok && this.connection?.mode !== 'hosted') return result;
      if (result.ok) await this.teardown(false);
    }
    return this.beginAttempt(true);
  }

  async disconnect(): Promise<AiResult<null>> {
    await this.loadPreferences();
    if (this.connection?.mode === 'hosted') return ok(null);
    const previousAttempt = this.attempt?.promise;
    await this.teardown(true);
    if (previousAttempt) await previousAttempt.catch(() => undefined);
    if (this.preferences.enabled && !this.disposed) {
      void this.beginAttempt(false);
    } else {
      this.setStatus(unavailable('opt-out'));
    }
    return ok(null);
  }

  async models(): Promise<AiResult<readonly AiModelInfo[]>> {
    const connection = this.connection;
    if (!connection) return fail(this.notConnectedError());
    try {
      const models = this.readListing(connection, await connection.models.list());
      if (this.connection === connection) {
        this.listed = models;
        this.publishReady();
      }
      return ok(models);
    } catch (error) {
      const failure = this.errors.from(error);
      this.handleProviderFailure(connection, failure);
      return fail(failure);
    }
  }

  async availableModels(): Promise<AiResult<readonly AiModelDownloadInfo[]>> {
    const connection = this.connection;
    if (!connection) return fail(this.notConnectedError());
    if (!this.downloads) {
      return fail(this.errors.error('unsupported', 'This app does not download models.'));
    }
    try {
      return ok(toAiModelDownloadList(await connection.models.list(), { policy: this.policy }));
    } catch (error) {
      const failure = this.errors.from(error);
      this.handleProviderFailure(connection, failure);
      return fail(failure);
    }
  }

  installModel(modelId: string, onProgress?: (progress: AiProgress) => void): AiModelInstallHandle {
    const controller = new AbortController();
    const done = this.runInstall(modelId, controller, onProgress);
    return { done, cancel: () => controller.abort() };
  }

  private async runInstall(
    modelId: string,
    controller: AbortController,
    onProgress: ((progress: AiProgress) => void) | undefined,
  ): Promise<AiResult<AiModelInfo>> {
    const connection = this.connection;
    if (!connection || this.current.kind !== 'ready') return fail(this.notConnectedError());
    if (!this.downloads) {
      return fail(this.errors.error('unsupported', 'This app does not download models.'));
    }
    if (!isBoundedString(modelId, AI_WIRE_LIMITS.identifierCharacters, 1)) {
      return fail(this.errors.error('model-unavailable', 'That model id is invalid.'));
    }
    if (this.installs.size >= this.maxInstalls) {
      return fail(
        this.errors.error(
          'budget-exceeded',
          this.maxInstalls === 1
            ? 'A model download is already running.'
            : `${this.maxInstalls} model downloads are already running.`,
        ),
      );
    }
    this.installs.add(controller);
    const report = (progress: AiProgress) => {
      if (controller.signal.aborted) return;
      try {
        onProgress?.(progress);
      } catch {
        // A throwing observer must not change the install's outcome.
      }
    };
    try {
      const prepared = await connection.models.prepare(modelId, {
        allowDownload: true,
        signal: controller.signal,
        onProgress: (progress) => report(toAiProgress(progress)),
      });
      if (controller.signal.aborted)
        throw new AiHostError('cancelled', 'The download was cancelled.');
      report({ phase: 'ready', message: 'Model is ready.', percent: 100 });
      const installedId = preparedModelId(prepared) ?? modelId;
      const models = this.readListing(connection, await connection.models.list());
      const model = models.find((candidate) => candidate.id === installedId);
      if (!model || !isModelReady(model)) {
        throw new AiHostError(
          'model-download-failed',
          'The download finished, but the model is not available yet.',
        );
      }
      if (this.connection === connection) {
        this.listed = models;
        this.publishReady();
      }
      return ok(model);
    } catch (error) {
      const failure = controller.signal.aborted
        ? this.errors.error('cancelled', 'The download was cancelled.')
        : this.errors.from(error);
      this.handleProviderFailure(connection, failure);
      return fail(failure);
    } finally {
      this.installs.delete(controller);
    }
  }

  private createLibrary(wording: ErrorWording | undefined): HostModelLibrary {
    return createModelLibrary({
      policy: this.policy,
      ...(wording ? { wording } : {}),
      models: async () => {
        if (this.connection) return this.connection.models;
        const { code, message } = this.notConnectedError();
        throw new AiHostError(code, message);
      },
      onReady: async ({ id }) => {
        const isFirst = !this.listed.some((model) => isModelReady(model) && !model.system);
        // The first model a person adds is the one they want to use. Later ones they choose.
        if (isFirst) await this.setPreferences({ model: id });
        await this.models();
      },
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.library?.close();
    await this.teardown(false);
    this.listeners.clear();
  }

  // ── chat ────────────────────────────────────────────────────────────

  chat(value: AiChatRequest, onEvent: (event: AiChatEvent) => void): AiChatHandle {
    const result = settledBy<AiChatCompletion>();
    let ended = false;
    const emit = (event: AiChatEvent) => {
      if (ended) return;
      if (event.kind === 'done' || event.kind === 'error') {
        ended = true;
        // Free the slot first, so a request sent on `done` is not refused.
        this.untrack(chat);
      }
      try {
        onEvent(event);
      } catch {
        // A throwing consumer must not strand the stream's bookkeeping.
      }
      if (event.kind === 'done') result.settle({ ok: true, value: event.completion });
      else if (event.kind === 'error') result.settle({ ok: false, error: event.error });
    };
    const chat: ActiveChat = { controller: new AbortController(), ending: null };
    const cancel = () => {
      chat.ending ??= 'caller';
      chat.controller.abort();
    };
    const request = parseAiChatRequest(value);
    const refusal = request ? this.refuseRequest() : this.invalidRequest();
    if (refusal || !request) {
      emit({ kind: 'error', error: refusal ?? this.invalidRequest() });
      return { done: result.done, cancel };
    }
    const connection = this.connection as C;
    const app = connection.app;
    if (!app) {
      emit({ kind: 'error', error: this.errors.error('unsupported') });
      return { done: result.done, cancel };
    }
    const model = request.model ?? selectModel(this.listed, this.preferences.model)?.id;
    if (!model) {
      emit({ kind: 'error', error: this.noModelError() });
      return { done: result.done, cancel };
    }
    this.track(chat);
    void this.runChat(connection, app, chat, request, model, emit).finally(() =>
      this.untrack(chat),
    );
    return { done: result.done, cancel };
  }

  runTurn(value: AiTurnRequest, handlers: AiTurnHandlers): AiTurnHandle {
    const result = settledBy<AiTurnCompletion>();
    let ended = false;
    const emit = (event: AiTurnEvent) => {
      if (ended) return;
      if (event.kind === 'done' || event.kind === 'error') {
        ended = true;
        this.untrack(chat);
      }
      try {
        handlers.onEvent(event);
      } catch {
        // A throwing consumer must not strand the turn's bookkeeping.
      }
      if (event.kind === 'done') result.settle({ ok: true, value: event.completion });
      else if (event.kind === 'error') result.settle({ ok: false, error: event.error });
    };
    const chat: ActiveChat = { controller: new AbortController(), ending: null };
    const cancel = () => {
      chat.ending ??= 'caller';
      chat.controller.abort();
    };
    const request = parseAiTurnRequest(value);
    const refusal = request ? this.refuseRequest() : this.invalidRequest();
    if (refusal || !request) {
      emit({ kind: 'error', error: refusal ?? this.invalidRequest() });
      return { done: result.done, cancel };
    }
    const connection = this.connection as C;
    const run = connection.app?.runTurn?.bind(connection.app);
    if (!run) {
      emit({ kind: 'error', error: this.errors.error('unsupported') });
      return { done: result.done, cancel };
    }
    const model = request.model ?? selectModel(this.listed, this.preferences.model)?.id;
    if (!model) {
      emit({ kind: 'error', error: this.noModelError() });
      return { done: result.done, cancel };
    }
    this.track(chat);
    const callTool = async (
      call: AiTurnToolCallPayload,
      signal: AbortSignal,
    ): Promise<AiTurnToolResult> => {
      try {
        const answer = parseAiTurnToolResult(
          await handlers.onToolCall({
            ...call,
            onCancel: (listener) => {
              if (signal.aborted) listener();
              else signal.addEventListener('abort', listener, { once: true });
            },
          }),
        );
        return (
          answer ?? {
            text: 'The tool returned a result that was too large or malformed to deliver.',
            isError: true,
          }
        );
      } catch (error) {
        return {
          text: error instanceof Error && error.message ? error.message : 'The tool failed.',
          isError: true,
        };
      }
    };
    void this.runTurnTo(
      connection,
      turnRunner(run),
      chat,
      { ...request, model },
      emit,
      callTool,
    ).finally(() => this.untrack(chat));
    return { done: result.done, cancel };
  }

  /** Why a request cannot start now, or null when it can. */
  private refuseRequest(): AiError | null {
    if (!this.connection || this.current.kind !== 'ready' || this.disposed)
      return this.notConnectedError();
    // A local bound, so it must not read as "Gezel is busy".
    if (this.chats.size >= this.maxConcurrentChats) return this.errors.error('budget-exceeded');
    return null;
  }

  private invalidRequest(): AiError {
    return this.errors.error(
      'invalid-request',
      'This request could not be sent: its shape or size is not one the AI connection accepts.',
    );
  }

  private noModelError(): AiError {
    return this.errors.error(
      'model-unavailable',
      'No AI models are available. Add one in Settings, then try again.',
    );
  }

  private track(chat: ActiveChat): void {
    this.chats.add(chat);
    if (this.current.kind === 'ready') this.publishReady();
  }

  private untrack(chat: ActiveChat): void {
    if (!this.chats.delete(chat)) return;
    if (this.current.kind === 'ready') this.publishReady();
  }

  /**
   * A hosted provider loads whatever it is asked for; only a ready model is
   * one the app offered. Returns what the model accepts, freshest known.
   */
  private async readyModelLimits(
    connection: C,
    model: string,
    signal: AbortSignal,
  ): Promise<RequestLimits | undefined> {
    const listed = this.requestLimits.get(connection)?.get(model);
    if (connection.mode !== 'hosted' || !connection.models.inspect) return listed;
    const found = await connection.models.inspect(model, { signal });
    if (!found || (found.availability !== undefined && found.availability !== 'available'))
      throw new AiHostError(
        'model-unavailable',
        boundedMessage(found?.unavailable_reason) ??
          `That model is not available in ${this.appName}.`,
      );
    return requestLimitsOf(found);
  }

  private async runChat(
    connection: C,
    app: KitAppClient,
    chat: ActiveChat,
    request: AiChatRequest,
    model: string,
    emit: (event: AiChatEvent) => void,
  ): Promise<void> {
    let text = '';
    let finishReason: AiChatCompletion['finishReason'] = 'stop';
    let usage: ChatChunk['usage'] = null;
    let answeredBy = model;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => {
          chat.ending ??= 'timeout';
          chat.controller.abort();
        },
        text ? this.streamIdleTimeoutMs : this.firstTextTimeoutMs,
      );
      // A watchdog must not be the only thing keeping a process alive.
      idle.unref?.();
    };
    armIdle();
    try {
      const signal = chat.controller.signal;
      const limits = await this.readyModelLimits(connection, model, signal);
      const workspacePassages = request.workspacePassages?.length
        ? request.workspacePassages
        : undefined;
      // A request may opt out, as a transcript tidy that must add nothing does.
      const catalogs =
        this.knowledgeEnabled && !!connection.knowledge && request.searchKnowledge !== false;
      const contextWindow = this.listed.find((entry) => entry.id === model)?.contextWindow ?? null;
      const context =
        catalogs || workspacePassages
          ? await withKnowledge(
              (await this.loadSdk()).knowledgeContext,
              connection.knowledge ?? null,
              chatMessages(request.messages),
              signal,
              {
                contextWindow,
                ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
                ...(request.knowledgeQuery === undefined ? {} : { query: request.knowledgeQuery }),
                citations: request.knowledgeCitations === true,
                catalogs,
                ...(workspacePassages ? { workspacePassages } : {}),
                workspaceName: this.workspaceName,
              },
              this.warnOnce,
            )
          : { messages: chatMessages(request.messages), knowledge: null };
      const opened = app.chat(
        {
          ...withinRequestLimits(
            this.chatBody({
              model,
              messages: context.messages,
              purpose: request.purpose,
              contextWindow,
              ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
              ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
              ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
            }),
            limits,
          ),
          stream: true,
          stream_options: { include_usage: true, include_progress: true },
        },
        { signal },
      );
      // Report what was cited at once: loading a large model can take minutes
      // before the stream opens. A failure to open still surfaces when read.
      if (context.knowledge) {
        opened.catch(() => undefined);
        if (!chat.ending) emit({ kind: 'knowledge', knowledge: context.knowledge });
      }
      const stream = (await opened) as AsyncIterable<unknown>;
      for await (const raw of stream) {
        if (chat.ending) break;
        const chunk = toChatChunk(raw);
        if (chunk.progress) emit({ kind: 'progress', progress: chunk.progress });
        if (chunk.model && isBoundedString(chunk.model, AI_WIRE_LIMITS.identifierCharacters, 1)) {
          answeredBy = chunk.model;
        }
        if (chunk.usage) usage = chunk.usage;
        if (chunk.text) {
          const clean = chunk.text.replaceAll('\0', '');
          const room = AI_WIRE_LIMITS.completionCharacters - text.length;
          const piece = clean.slice(0, room);
          if (piece) {
            text += piece;
            emitDeltas(piece, emit);
          }
          if (clean.length > room) {
            chat.ending ??= 'length';
            break;
          }
        }
        if (chunk.finishReason === 'length') finishReason = 'length';
        if (chat.ending) break;
        // After the text is counted, so the first words switch to the stall limit.
        armIdle();
      }
      if (chat.ending === 'timeout')
        throw new AiHostError('timeout', this.errors.error('timeout').message);
      if (chat.ending === 'teardown')
        throw new AiHostError('cancelled', 'The AI connection was closed.');
      if (chat.ending === 'caller') finishReason = 'cancelled';
      if (chat.ending === 'length') finishReason = 'length';
      emit({ kind: 'done', completion: { text, model: answeredBy, finishReason, usage } });
    } catch (error) {
      if (chat.ending === 'caller') {
        emit({
          kind: 'done',
          completion: { text, model: answeredBy, finishReason: 'cancelled', usage },
        });
        return;
      }
      if (chat.ending === 'timeout') {
        emit({ kind: 'error', error: this.errors.error('timeout') });
        return;
      }
      if (chat.ending === 'teardown') {
        emit({
          kind: 'error',
          error: this.errors.error('cancelled', 'The AI connection was closed.'),
        });
        return;
      }
      const failure = this.errors.from(error);
      // The interface shows only the sentence; the provider's reason is for logs.
      this.log(`request failed (${failure.code}): ${failure.detail ?? failure.message}`);
      emit({ kind: 'error', error: failure });
      this.handleProviderFailure(connection, failure);
    } finally {
      clearTimeout(idle);
      // Release the stream whatever ended it; aborting a finished request is a no-op.
      chat.controller.abort();
    }
  }

  private async runTurnTo(
    connection: C,
    run: ProviderTurnRunner,
    chat: ActiveChat,
    request: AiTurnRequest & { readonly model: string },
    emit: (event: AiTurnEvent) => void,
    callTool: (call: AiTurnToolCallPayload, signal: AbortSignal) => Promise<AiTurnToolResult>,
  ): Promise<void> {
    let sawText = false;
    let toolsRunning = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    // The stall limits watch the model. While a tool runs the model waits on
    // the app, and the provider's own deadline for the call applies.
    const armIdle = () => {
      clearTimeout(idle);
      if (toolsRunning > 0) return;
      idle = setTimeout(
        () => {
          chat.ending ??= 'timeout';
          chat.controller.abort();
        },
        sawText ? this.streamIdleTimeoutMs : this.firstTextTimeoutMs,
      );
      idle.unref?.();
    };
    const onEvent = (event: ProviderTurnEvent) => {
      if (chat.ending) return;
      if (event.kind === 'delta') {
        const text = event.text.replaceAll('\0', '');
        if (text) {
          sawText = true;
          emitDeltas(text, emit);
        }
      } else if (event.kind === 'reasoning') {
        // Thinking is activity, not the answer: it keeps the turn alive, and
        // the wait for the first text goes on.
        const text = event.text.replaceAll('\0', '');
        if (text) emitDeltas(text, emit, 'reasoning');
      } else {
        emit(event);
      }
      armIdle();
    };
    const onToolCall = async (call: AiTurnToolCallPayload, signal: AbortSignal) => {
      toolsRunning += 1;
      clearTimeout(idle);
      try {
        return await callTool(call, signal);
      } finally {
        toolsRunning -= 1;
        armIdle();
      }
    };
    const closed = () => this.errors.error('cancelled', 'The AI connection was closed.');
    armIdle();
    try {
      await this.readyModelLimits(connection, request.model, chat.controller.signal);
      const completion = await run(request, { onEvent, onToolCall }, chat.controller.signal);
      if (chat.ending === 'timeout') {
        emit({ kind: 'error', error: this.errors.error('timeout'), append: completion.append });
        return;
      }
      if (chat.ending === 'teardown') {
        emit({ kind: 'error', error: closed(), append: completion.append });
        return;
      }
      emit({
        kind: 'done',
        completion:
          chat.ending === 'caller' ? { ...completion, finishReason: 'cancelled' } : completion,
      });
    } catch (error) {
      const append = partialTranscript(error);
      const partial = append ? { append } : {};
      if (chat.ending === 'caller') {
        emit({
          kind: 'done',
          completion: {
            text: '',
            model: request.model,
            finishReason: 'cancelled',
            usage: null,
            append: append ?? [],
            complete: false,
          },
        });
        return;
      }
      if (chat.ending === 'timeout') {
        emit({ kind: 'error', error: this.errors.error('timeout'), ...partial });
        return;
      }
      if (chat.ending === 'teardown') {
        emit({ kind: 'error', error: closed(), ...partial });
        return;
      }
      const failure = this.errors.from(error);
      this.log(`turn failed (${failure.code}): ${failure.detail ?? failure.message}`);
      emit({ kind: 'error', error: failure, ...partial });
      this.handleProviderFailure(connection, failure);
    } finally {
      clearTimeout(idle);
      chat.controller.abort();
    }
  }

  // ── knowledge ───────────────────────────────────────────────────────

  knowledgeFor(owner: string): AiKnowledgeAPI | undefined {
    if (!this.knowledgeEnabled) return undefined;
    return {
      state: () => this.knowledgeState(owner),
      update: (action) => this.updateKnowledge(owner, action),
      find: (query) => this.findKnowledge(owner, query),
      search: (query) => this.searchKnowledge(owner, query),
      read: (request) => this.readKnowledge(owner, request),
    };
  }

  release(owner: string): void {
    for (const controller of this.knowledgeRequests.get(owner) ?? []) controller.abort();
  }

  private knowledgeState(owner: string): Promise<AiResult<AiKnowledgeState>> {
    const pending = this.knowledgeStateReads.get(owner);
    if (pending) return pending;
    const read = this.withKnowledgeClient(owner, async (client, connection, signal) => {
      const state = await knowledgeState(this.requireKnowledge(client, connection), signal);
      if (!state)
        throw new AiHostError('unknown', 'The AI provider returned invalid catalog information.');
      return state;
    }).finally(() => this.knowledgeStateReads.delete(owner));
    this.knowledgeStateReads.set(owner, read);
    return read;
  }

  private updateKnowledge(owner: string, value: unknown): Promise<AiResult<null>> {
    const action = parseAiKnowledgeAction(value);
    if (!action)
      return Promise.resolve(
        fail(this.errors.error('invalid-request', 'That is not a knowledge catalog action.')),
      );
    return this.withKnowledgeClient(owner, async (client, connection, signal) => {
      await updateKnowledge(this.requireKnowledge(client, connection), action, signal, this.log);
      return null;
    });
  }

  /** Passages for a turn with tools, whose request names no knowledge query. */
  private findKnowledge(owner: string, value: unknown): Promise<AiResult<AiChatKnowledge | null>> {
    const query = parseAiKnowledgeQuery(value);
    if (query === null)
      return Promise.resolve(
        fail(this.errors.error('invalid-request', 'That search is too long.')),
      );
    return this.withKnowledgeClient(owner, async (client, _connection, signal) => {
      if (!client) return null;
      const { knowledgeContext } = await this.loadSdk();
      const found = await withKnowledge(
        knowledgeContext,
        client,
        [{ role: 'user', content: query }],
        signal,
        { query, citations: true, workspaceName: this.workspaceName },
        this.warnOnce,
      );
      return found.knowledge;
    });
  }

  private searchKnowledge(
    owner: string,
    value: unknown,
  ): Promise<AiResult<readonly AiKnowledgeArticle[] | null>> {
    const query = parseAiKnowledgeQuery(value);
    if (query === null)
      return Promise.resolve(
        fail(this.errors.error('invalid-request', 'That search is too long.')),
      );
    return this.withKnowledgeClient(owner, async (client, _connection, signal) => {
      if (!client) return null;
      const found = await searchArticles(client, query, signal);
      if (found === null) return null;
      const articles = parseAiKnowledgeArticles(found);
      if (!articles)
        throw new AiHostError('unknown', 'The AI provider returned invalid catalog articles.');
      return articles;
    });
  }

  private readKnowledge(owner: string, value: unknown): Promise<AiResult<AiKnowledgeArticlePage>> {
    const request = parseAiKnowledgeArticleRequest(value);
    if (!request)
      return Promise.resolve(
        fail(this.errors.error('invalid-request', 'That is not a catalog article.')),
      );
    return this.withKnowledgeClient(owner, async (client, connection, signal) => {
      const read = await readArticle(this.requireKnowledge(client, connection), request, signal);
      if (!read) throw this.knowledgeUnsupported(connection);
      const page = parseAiKnowledgeArticlePage(read);
      if (!page || page.text.length > request.maxCharacters)
        throw new AiHostError('unknown', 'The AI provider returned an invalid catalog article.');
      return page;
    });
  }

  private requireKnowledge(client: KitKnowledgeClient | null, connection: C): KitKnowledgeClient {
    if (!client) throw this.knowledgeUnsupported(connection);
    return client;
  }

  private knowledgeUnsupported(connection: C): AiHostError {
    return new AiHostError(
      'unsupported',
      boundedMessage(connection.knowledgeUnavailable) ??
        'This AI provider does not offer knowledge catalogs.',
    );
  }

  private readonly warnOnce = (reason: string) => {
    if (this.warned.has(reason)) return;
    this.warned.add(reason);
    this.log(`sending AI requests without knowledge passages: ${reason}`);
  };

  private async withKnowledgeClient<T>(
    owner: string,
    run: (client: KitKnowledgeClient | null, connection: C, signal: AbortSignal) => Promise<T>,
  ): Promise<AiResult<T>> {
    const connection = this.connection;
    if (!connection || !this.preferences.enabled || this.disposed)
      return fail(this.notConnectedError());
    let inFlight = 0;
    for (const owned of this.knowledgeRequests.values()) inFlight += owned.size;
    // A local bound, so it must not read as "Gezel is busy".
    if (inFlight >= MAX_KNOWLEDGE_REQUESTS) return fail(this.errors.error('budget-exceeded'));
    const controller = new AbortController();
    const owned = this.knowledgeRequests.get(owner) ?? new Set<AbortController>();
    owned.add(controller);
    this.knowledgeRequests.set(owner, owned);
    const signal = controller.signal;
    const timer = setTimeout(
      () => controller.abort(new AiHostError('timeout', 'The catalog request timed out.')),
      KNOWLEDGE_TIMEOUT_MS,
    );
    timer.unref?.();
    const stopped = () =>
      signal.reason instanceof AiHostError
        ? signal.reason
        : new AiHostError('cancelled', 'The catalog request was cancelled.');
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(stopped());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const value = await Promise.race([
        run(connection.knowledge ?? null, connection, signal),
        aborted,
      ]);
      if (signal.aborted) throw stopped();
      if (this.connection !== connection)
        throw new AiHostError('cancelled', 'The AI connection changed.');
      return ok(value);
    } catch (error) {
      return fail(this.errors.from(signal.aborted ? stopped() : error));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      owned.delete(controller);
      if (owned.size === 0) this.knowledgeRequests.delete(owner);
    }
  }

  private loadSdk(): Promise<KitSdk> {
    this.sdk ??= import('@bendyline/gezel-app-sdk/browser').then(
      (module) => ({ knowledgeContext: module.knowledgeContext as unknown as KitKnowledgeContext }),
      (error: unknown) => {
        this.sdk = null;
        throw new AiHostError(
          'runtime-missing',
          'The AI runtime is incomplete. Update the app and try again.',
          error instanceof Error ? error.message : String(error),
        );
      },
    );
    return this.sdk;
  }

  // ── connection ──────────────────────────────────────────────────────

  /** For showing and connecting: a store that cannot be read counts as switched off. */
  private loadPreferences(): Promise<void> {
    return this.readPreferences().catch(() => undefined);
  }

  /**
   * For a change, which writes the whole record back. A store that is there
   * and would not open must stop it: the defaults would replace the person's
   * model and the app's own settings. Any other failure passes, because an
   * app's store may throw simply because nothing is saved yet.
   */
  private async loadPreferencesToUpdate(): Promise<void> {
    await this.loadPreferences();
    try {
      await this.readPreferences();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && UNREADABLE_CODES.has(code)) throw error;
    }
  }

  /** Read once. A failed read is not remembered, so the next use tries again. */
  private readPreferences(): Promise<void> {
    this.preferencesLoaded ??= this.store.read().then(
      (preferences) => {
        this.preferences = { ...DEFAULT_AI_PREFERENCES, ...preferences };
      },
      (error: unknown) => {
        this.preferencesLoaded = null;
        this.log(
          `could not read the AI preferences: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw error;
      },
    );
    return this.preferencesLoaded;
  }

  private beginAttempt(interactive: boolean): Promise<AiResult<AiStatus>> {
    this.lastAttemptAt = this.now();
    const promise = this.attemptConnection(interactive, this.epoch)
      .catch((error: unknown) => fail<AiStatus>(this.errors.from(error)))
      .finally(() => {
        if (this.attempt?.promise === promise) this.attempt = null;
      });
    this.attempt = { interactive, promise };
    return promise;
  }

  /** Share one detection between Settings and a connection attempt. */
  private detectProvider(): Promise<KitDetection> {
    if (this.detection) return this.detection;
    const pending = this.connector.detect
      ? this.connector.detect()
      : Promise.resolve(NOT_INSTALLED);
    this.detection = pending;
    const clear = () => {
      if (this.detection === pending) this.detection = null;
    };
    void pending.then(clear, clear);
    return pending;
  }

  private async attemptConnection(
    interactive: boolean,
    epoch: number,
  ): Promise<AiResult<AiStatus>> {
    const stale = () => this.disposed || epoch !== this.epoch;
    const closeStale = async (connection: C) => {
      await connection.close().catch(() => undefined);
      return fail<AiStatus>(this.errors.error('cancelled'));
    };
    this.setStatus(connecting('detecting'));

    let detection: KitDetection;
    try {
      detection = await this.detectProvider();
    } catch (error) {
      return this.failAttempt(error, epoch);
    }
    if (stale()) return fail(this.errors.error('cancelled'));
    if (!detection.canHost && !detection.running && detection.hostUnavailableReason) {
      return this.failAttempt(
        new AiHostError('runtime-missing', detection.hostUnavailableReason),
        epoch,
      );
    }
    // A provider this app can host makes the person's own install optional;
    // without one, their Gezel has to be installed and running.
    if (!detection.installed && !detection.canHost) {
      this.setStatus(unavailable('not-installed'));
      return fail(this.errors.error('provider-unavailable'));
    }
    if (!detection.running && !detection.canHost) {
      this.setStatus(unavailable('not-running'));
      return fail(this.errors.error('provider-unavailable'));
    }
    this.providerVersion = boundedLabel(detection.version);

    let connection: C;
    try {
      connection = await this.connector.connect({
        interactive,
        ...(interactive
          ? {
              onVerificationCode: (code: string) => {
                if (!stale()) this.setStatus(connecting('awaiting-approval', boundedCode(code)));
              },
            }
          : {}),
      });
    } catch (error) {
      return this.failAttempt(error, epoch);
    }
    if (stale()) return closeStale(connection);

    let models: AiModelInfo[] = [];
    try {
      models = this.readListing(connection, await connection.models.list());
    } catch (error) {
      const failure = this.errors.from(error);
      if (failure.code === 'approval-required' || failure.code === 'provider-unavailable') {
        await connection.close().catch(() => undefined);
        return this.failAttempt(error, epoch);
      }
      // Anything else leaves a working connection with an empty listing; the
      // next `models()` call tries again.
    }
    if (stale()) return closeStale(connection);

    // A hosted provider with no model is useful only when the person can add one.
    if (connection.mode === 'hosted' && models.length === 0 && !this.downloads) {
      await connection.close().catch(() => undefined);
      return this.failAttempt(
        new AiHostError('model-unavailable', 'This app has no AI model on this device.'),
        epoch,
      );
    }

    // A hosted provider may need an engine for the model it will run. Get it
    // now, with progress, so the first request is not a silent minute. This
    // never downloads weights: that takes a gesture.
    const selected = selectModel(models, this.preferences.model);
    if (selected) {
      this.setStatus(connecting('preparing-model'));
      try {
        await connection.models.prepare(selected.id, {
          onProgress: (progress) => {
            if (!stale()) {
              this.setStatus({
                kind: 'connecting',
                step: 'preparing-model',
                verificationCode: null,
                progress: toAiProgress(progress),
              });
            }
          },
        });
      } catch (error) {
        await connection.close().catch(() => undefined);
        return this.failAttempt(error, epoch);
      }
      if (stale()) return closeStale(connection);
    }

    this.connection = connection;
    if (connection.version !== undefined) this.providerVersion = boundedLabel(connection.version);
    this.listed = models;
    this.publishReady();
    return ok(this.current);
  }

  private failAttempt(error: unknown, epoch: number): AiResult<AiStatus> {
    const failure = this.errors.from(error);
    if (this.disposed || epoch !== this.epoch) return fail(failure);
    if (failure.code === 'provider-unavailable') {
      this.setStatus(unavailable('not-running'));
    } else if (failure.code === 'approval-required') {
      this.setStatus(unavailable('disconnected'));
    } else {
      this.setStatus({
        kind: 'error',
        error: failure,
        retryable: failure.code !== 'runtime-missing',
      });
    }
    return fail(failure);
  }

  private async teardown(revoke: boolean): Promise<void> {
    this.epoch += 1;
    for (const chat of this.chats) {
      chat.ending ??= 'teardown';
      chat.controller.abort();
    }
    for (const install of this.installs) install.abort();
    for (const owned of this.knowledgeRequests.values()) {
      for (const request of owned) request.abort();
    }
    const connection = this.connection;
    this.connection = null;
    this.listed = [];
    if (connection) {
      if (revoke) await connection.revoke?.().catch(() => undefined);
      await connection.close().catch(() => undefined);
    } else if (revoke) {
      await this.connector.forget?.().catch(() => undefined);
    }
  }

  /** A provider call proved the connection is gone; reflect it once. */
  private handleProviderFailure(connection: C, failure: AiError): void {
    if (this.connection !== connection) return;
    if (failure.code !== 'provider-unavailable' && failure.code !== 'approval-required') return;
    this.connection = null;
    this.listed = [];
    this.epoch += 1;
    void connection.close().catch(() => undefined);
    this.setStatus(unavailable('disconnected'));
    // Losing the person's own Gezel is not losing AI: reconnect silently,
    // which reuses a grant or starts the hosted provider.
    if (this.preferences.enabled && !this.disposed && !this.attempt) {
      void this.beginAttempt(false);
    }
  }

  /** A connection's models in the port's shape, remembering what each accepts. */
  private readListing(connection: C, entries: readonly KitModelEntry[]): AiModelInfo[] {
    this.requestLimits.set(
      connection,
      new Map(entries.map((entry) => [entry.id, requestLimitsOf(entry)])),
    );
    return toAiModelList(entries, {
      toolTurns: connection.app?.runTurn !== undefined,
      policy: this.policy,
    });
  }

  private notConnectedError(): AiError {
    return this.preferences.enabled
      ? this.errors.error(
          'provider-unavailable',
          'AI is still getting ready. Try again in a moment.',
        )
      : this.errors.error('provider-unavailable', 'Turn on AI features in Settings first.');
  }

  // ── status ──────────────────────────────────────────────────────────

  private publishReady(): void {
    const connection = this.connection;
    if (!connection) return;
    this.setStatus({
      kind: 'ready',
      provider: { name: this.providerName, version: this.providerVersion, mode: connection.mode },
      model: selectModel(this.listed, this.preferences.model),
      activeRequests: Math.min(this.chats.size, AI_WIRE_LIMITS.activeRequests),
    });
  }

  private setStatus(next: AiStatus): void {
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch {
        // A broken listener must not stop the others or the state machine.
      }
    }
  }
}

/**
 * An {@link AiHost} over the connections an app's connector makes. Call
 * `start()` once at app startup; call `dispose()` at shutdown.
 */
export function createKitHost<C extends KitConnection>(options: KitHostOptions<C>): KitHost<C> {
  return new KitHostService(options);
}
