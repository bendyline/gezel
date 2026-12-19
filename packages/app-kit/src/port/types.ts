/**
 * The host-neutral AI port.
 *
 * An app's interface talks only to {@link AiHost}. Which provider sits behind
 * it, and which process runs it, is the host's business: `@bendyline/gezel-app-kit/host`
 * implements it over the Gezel app SDK, `./electron-preload` carries it across
 * Electron's process boundary, and an app may implement it itself.
 *
 * Every operation that can fail for an expected reason returns
 * {@link AiResult} instead of rejecting. A provider that is not running, a
 * person who declines approval and a model that is still downloading are
 * ordinary states, and an interface must be able to show them without a
 * try/catch around every call. Rejections are reserved for bugs.
 *
 * The shapes match DocBlocks' `DocBlocksHostAiAPI`, which this port was
 * extracted from, so an implementation of that interface is also an
 * implementation of this one.
 */

/** An expected-failure envelope. */
export type AiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AiError };

export type AiErrorCode =
  /** No provider is installed, running, or reachable. */
  | 'provider-unavailable'
  | 'approval-denied'
  | 'approval-timeout'
  | 'approval-expired'
  /** The stored credential no longer carries the scopes this operation needs. */
  | 'approval-required'
  /** The provider is reachable but has its connected-app surface switched off. */
  | 'inference-disabled'
  /** The provider believes this app already holds a credential it no longer has. */
  | 'already-connected'
  | 'model-unavailable'
  | 'model-download-failed'
  /** A hosted runtime was expected but is missing or unusable on this build. */
  | 'runtime-missing'
  /** Kept so older hosts that report it still type-check; nothing in the kit sends it. */
  | 'workspace-not-registered'
  /** The host does not implement this operation at all. */
  | 'unsupported'
  /** The host refused the request's shape or size before any model saw it: a bug in the app. */
  | 'invalid-request'
  | 'budget-exceeded'
  | 'rate-limited'
  | 'timeout'
  | 'cancelled'
  | 'unknown';

export interface AiError {
  readonly code: AiErrorCode;
  /** Shown to the person. A provider's own explanation goes in `detail`, never here. */
  readonly message: string;
  /** Diagnostic detail for logs; not for display. */
  readonly detail?: string;
}

/**
 * Why AI is not on offer. `opt-out` is first-class, because "the person has
 * not switched this on" must never read as a broken provider. While it holds,
 * a host may check whether a companion provider is installed, so settings can
 * explain the connection, but it must not connect or start a hosted provider.
 */
export type AiUnavailableReason =
  | 'opt-out'
  | 'platform-unsupported'
  | 'not-installed'
  | 'not-running'
  | 'disconnected';

export type AiConnectionStep =
  | 'detecting'
  | 'awaiting-approval'
  | 'preparing-model'
  /** Kept for older hosts; nothing in the kit reports it. */
  | 'preparing-workspace';

export interface AiProgress {
  /** A short machine-ish label such as `downloading`. Bounded; not prose. */
  readonly phase: string;
  readonly message: string;
  /** 0–100, or null when the work reports no measurable total. */
  readonly percent: number | null;
}

export interface AiProviderInfo {
  readonly name: string;
  readonly version: string | null;
  /** Whether the provider is a separate install, runs inside this app, or is elsewhere. */
  readonly mode: 'installed' | 'hosted' | 'remote';
}

/** A provider-measured docbench result: a judged 0–100 score for document work. */
export interface AiModelDocbench {
  readonly score: number;
  /** Rank band within its round; models in one band are not reliably different. */
  readonly band: number;
  /** The docbench version that measured it; scores compare only within one. */
  readonly version: string;
  /** Per-family scores, 0–100, keyed by family id (`review`, `writing`, …). */
  readonly families: Readonly<Record<string, number>>;
}

/** Whether, and how, a model can run tool turns. */
export interface AiModelToolTurns {
  readonly supported: boolean;
  readonly maxTools: number;
  /** `wire`: a returned transcript replays tool calls exactly. `text`: only what was said. */
  readonly transcript: 'wire' | 'text';
  /** Whether a tool round trip was measured for this model on this device. */
  readonly reliability: 'verified' | 'failed' | 'unverified';
}

export interface AiModelInfo {
  readonly id: string;
  readonly label: string;
  /** True when inference happens on this device. */
  readonly local: boolean;
  /** Token budget the model was trained with, when the provider reports one. */
  readonly contextWindow: number | null;
  readonly isDefault: boolean;
  /** Omitted by hosts whose listing contains only ready models. */
  readonly availability?: 'available' | 'unavailable' | 'download-required' | 'downloading';
  /** The provider's readiness explanation, suitable for the model picker. */
  readonly unavailableReason?: string;
  readonly docbench?: AiModelDocbench;
  /** The operating system supplies this model (Apple Foundation Models), not a download. */
  readonly system?: boolean;
  /** Whether this model can run tool turns. Omitted where it cannot. */
  readonly toolTurns?: AiModelToolTurns;
  /** The window the model runs with on this device, which can be far below `contextWindow`. */
  readonly launchContextWindow?: number;
}

/** How a downloadable model fits this device. A model too big to run never crosses the wire. */
export interface AiModelFit {
  /** `fits-offload` runs a Mixture-of-Experts model partly from system memory. */
  readonly tier: 'fits' | 'fits-offload' | 'tight';
  /** A short phrase, such as "may run slowly". */
  readonly label: string;
  /** One sentence explaining the verdict. */
  readonly detail: string;
}

/** A provider-catalog model that can be added to this device. */
export interface AiModelDownloadInfo {
  readonly id: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly downloadBytes: number | null;
  readonly state: 'download-required' | 'downloading';
  /** Null when the provider did not rate this device. */
  readonly fit: AiModelFit | null;
  /** How well the model suits this device, 0–100; null when unrated. */
  readonly score: number | null;
  /** The provider's one recommendation for this device. */
  readonly recommended: boolean;
  readonly docbench?: AiModelDocbench;
}

export type AiStatus =
  | { readonly kind: 'unavailable'; readonly reason: AiUnavailableReason }
  | {
      readonly kind: 'connecting';
      readonly step: AiConnectionStep;
      /**
       * A short challenge the person types into the provider to approve this
       * app. A one-time proof of presence, not a credential, which is why it
       * may cross to the interface for display.
       */
      readonly verificationCode: string | null;
      readonly progress: AiProgress | null;
    }
  | {
      readonly kind: 'ready';
      readonly provider: AiProviderInfo;
      readonly model: AiModelInfo | null;
      readonly activeRequests: number;
    }
  | { readonly kind: 'error'; readonly error: AiError; readonly retryable: boolean };

/**
 * The person's AI preferences. A host may keep app-specific preferences
 * beside these (DocBlocks keeps `reviewMode`); they pass through a patch and
 * the Electron bridge unchanged when they are short strings, numbers,
 * booleans or null.
 */
export interface AiPreferences {
  readonly enabled: boolean;
  /** Preferred model id, or null to take the provider's default. */
  readonly model: string | null;
}

export type AiPreferencesPatch = Partial<AiPreferences>;

/**
 * One explicitly requested model install. Cancelling stops this caller's
 * progress stream; a provider-owned background download may still finish
 * and appear in the next model listing.
 */
export interface AiModelInstallHandle {
  readonly done: Promise<AiResult<AiModelInfo>>;
  cancel(): void;
}

export type AiModelInstallEvent =
  | { readonly kind: 'progress'; readonly progress: AiProgress }
  | { readonly kind: 'done'; readonly model: AiModelInfo }
  | { readonly kind: 'error'; readonly error: AiError };

/**
 * What an app's interface talks to.
 *
 * Optional members fail independently: a host may list models without being
 * able to download any. A host that cannot do AI at all omits the whole
 * object rather than exposing one that always fails.
 */
export interface AiHost {
  /** Knowledge catalogs. Absent where the host offers none at all. */
  readonly knowledge?: import('./knowledge.js').AiKnowledgeAPI;
  /**
   * The models this host has and can add, as one list. Newer than `models`,
   * `availableModels` and `installModel`, which stay for apps that draw those.
   */
  readonly library?: import('./library.js').ModelLibrary;
  /** Whether the person's own companion provider (a Gezel install) is present. */
  providerInstalled(): Promise<boolean>;
  status(): Promise<AiStatus>;
  onStatus(listener: (status: AiStatus) => void): () => void;
  getPreferences(): Promise<AiPreferences>;
  setPreferences(patch: AiPreferencesPatch): Promise<AiPreferences>;
  /**
   * Detect and approve. Call only from an explicit gesture, never at startup,
   * where a silent reconnect is the host's own business.
   */
  connect(): Promise<AiResult<AiStatus>>;
  /** Leave the person's own provider and fall back to the one this app hosts. */
  disconnect(): Promise<AiResult<null>>;
  models(): Promise<AiResult<readonly AiModelInfo[]>>;
  /** Catalog models this host can download. Absent where it cannot download any. */
  availableModels?(): Promise<AiResult<readonly AiModelDownloadInfo[]>>;
  /** Start a model download from an explicit gesture. */
  installModel?(modelId: string, onProgress?: (progress: AiProgress) => void): AiModelInstallHandle;
  /**
   * Start a streamed completion. It ends with exactly one `done` or `error`
   * event, however it ends. Across a bridge the request id is minted by the
   * bridge, never the caller, so a page cannot address another's stream.
   */
  chat?(
    request: import('./chat.js').AiChatRequest,
    onEvent: (event: import('./chat.js').AiChatEvent) => void,
  ): import('./chat.js').AiChatHandle;
  /**
   * Run one chat turn to its end, with tools the app runs: the host runs every
   * round of the model and calls `handlers.onToolCall` each time the model
   * asks for a tool. A model says whether it can in {@link AiModelInfo.toolTurns}.
   */
  runTurn?(
    request: import('./chat.js').AiTurnRequest,
    handlers: import('./chat.js').AiTurnHandlers,
  ): import('./chat.js').AiTurnHandle;
}
