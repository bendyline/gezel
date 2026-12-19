import type { GezelClient } from '@bendyline/gezel-client/node';
import type { LocalConnectInput, LocalDaemonMode } from './types.js';

/**
 * Types for hosting a Gezel daemon inside your own application.
 *
 * As in `types.ts`, nothing here imports `@bendyline/gezel`: the service is an
 * optional peer, and an app that only connects to a running Gezel must be able
 * to install this SDK without it.
 */

/** Minimal shape of `@bendyline/gezel-service` this SDK depends on. */
export interface HostServiceModule {
  verifyNativeBinaries?(options: {
    candidates: string[];
    allowStandaloneMacPayload?: boolean;
  }): Promise<{ reused: boolean; reason: string; nativeBinDir?: string }>;
  startService(opts: Record<string, unknown>): Promise<{
    port: number;
    clientToken: string;
    cert: { certPem: string } | null;
    /** Identifies the service scope that actually started. */
    profile?: 'full' | 'embedded-inference';
    /** Direct authenticated app transport for an in-process service. */
    fetch?: typeof fetch;
    stop: () => Promise<void>;
  }>;
}

export interface HostLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

export interface HostOptions {
  /**
   * Where this app's Gezel state lives. Defaults to
   * `<GEZEL_HOME ?? ~/.gezel>/apps/<appId>`.
   *
   * An app gets its own home rather than sharing the user's. Two reasons: the
   * user's daemon is a single-writer process that Gezel's desktop shell owns
   * and may restart, and an app's projects and gezels are the app's own
   * furniture — they would otherwise appear in the user's workshop as
   * something they never made and cannot safely edit.
   */
  home?: string;
  /**
   * Absolute path to a `node` binary for the daemon's child processes (the
   * MCP tool server, sandboxed scripts). Required under Electron, where
   * `process.execPath` is the app binary rather than Node.
   */
  nodePath?: string;
  /** A verified native-engine directory this app ships, if it ships one. */
  nativeBinDir?: string;
  /**
   * Other Gezel homes whose installed models this daemon may read. Defaults
   * to the user's own `~/.gezel`, so a model the user already downloaded is
   * not downloaded a second time. Read-only in both directions: the app never
   * writes there, and the user's Gezel never sees the app's projects.
   */
  readOnlyModelHomes?: string[];
  /**
   * Run the daemon's system bootstrap (Playwright plus a ~280 MB Chromium)
   * and its first-run model pin. Off by default — an app that ships a chat
   * bot should not make the user pay for a browser it will never open.
   */
  systemBootstrap?: boolean;
  /**
   * How the daemon runs.
   *
   * - `child` spawns `gezeld` under {@link HostOptions.nodePath}. The daemon's
   *   native dependencies then load under real Node, so an Electron consumer
   *   needs no ABI-matched rebuild of `sqlite-vec`, `@napi-rs/keyring` and the
   *   rest. This is what Gezel's own desktop shell does.
   * - `in-process` imports the service into this process. Faster to start and
   *   there is no second process to supervise, but every native dependency
   *   must match this process's ABI.
   *
   * Defaults to `child` under Electron and `in-process` everywhere else, which
   * keeps existing Node embedders on the path they already use.
   */
  mode?: 'child' | 'in-process';
  /**
   * Where an `in-process` daemon writes its log records. Defaults to
   * `'stderr'`, so your app's stdout carries only what your app writes.
   * `'split'` is Node's convention: info and debug on stdout, warnings and
   * errors on stderr. Restored when the daemon closes. `GEZEL_LOG_LEVEL`
   * still sets how much is written (`'silent'` for nothing).
   */
  logOutput?: 'stderr' | 'split';
  /**
   * Host only the inference surface, owned by `@bendyline/gezel-inference`:
   * on-device model listing and installation, OpenAI-compatible chat and
   * Responses, embeddings (`gezel:embeddings`) and knowledge search. No
   * product API (projects, chats, app tools), schedulers, channels, editor
   * bridges, indexing or background maintenance.
   *
   * It also keeps the daemon out of everything a standalone Gezel needs for
   * remote connectivity: it opens no secret store (nothing reaches the OS
   * keychain or a secrets file), creates no device identity, and offers no
   * pairing, identity, or LAN-serving endpoints.
   *
   * Both modes serve the same surface. `in-process` loads
   * `@bendyline/gezel-inference` and needs no separate Node executable;
   * `child` runs it inside `gezeld`, so it needs `@bendyline/gezel-service`.
   */
  inferenceOnly?: boolean;
  /**
   * Also offer the command lines that the person is signed in to, such as
   * Claude Code and Codex, as models that answer with text and get no tools
   * (ADR 0047). Off by default, because what those models are asked leaves
   * this computer. Only with `inferenceOnly` and `in-process`.
   */
  commandLines?: boolean;
  /**
   * How this build was distributed. Pass `store` from a Mac App Store or
   * Microsoft Store build: the daemon then refuses every runtime download of
   * executable code — engines, toolsets, the Python runtime — while still
   * allowing data such as model weights.
   *
   * Without this the daemon reads the ambient `GEZEL_DISTRIBUTION_PROFILE`,
   * which a store-packaged consumer would otherwise have to set by hand before
   * the SDK loads.
   */
  distributionProfile?: 'standard' | 'store';
  /**
   * Absolute path to the daemon entry for `child` mode. Defaults to resolving
   * `@bendyline/gezel-service/dist/bin/gezeld.js` from this SDK.
   */
  daemonEntry?: string;
  /**
   * How long to wait for a spawned daemon to bind and answer. Default 60s —
   * a cold first start does more work than a restart, and a budget tuned to
   * the warm case turns a slow machine into a failed launch.
   */
  startTimeoutMs?: number;
  /** Pre-loaded service module, for apps that bundle it under another name. */
  serviceModule?: HostServiceModule;
  /** Import specifier or file URL for the service module. */
  serviceEntry?: string;
  onUnexpectedHttpError?: (event: unknown) => void;
  logger?: HostLogger;
}

/**
 * How the connection was obtained. The first four come from
 * {@link LocalDaemonMode}; hosting adds two of its own.
 */
export type ConnectionMode = LocalDaemonMode | 'hosted' | 'hosted-adopted' | 'hosted-child';

export interface ConnectOrHostInput extends Omit<LocalConnectInput, 'scopes'> {
  /** Defaults to `['product', 'openai']` — projects, chats, and inference. */
  scopes?: string[];
  /**
   * Host a daemon in this process when none is running. Opt-in, like
   * `daemon.spawnIfMissing`: hosting writes to disk and owns a process, so an
   * app asks for it explicitly.
   */
  host?: HostOptions;
  /**
   * Try the user's own running Gezel first (with the consent handshake).
   * Default true. Set false for an app that should always stay in its own
   * home, whatever else is installed.
   */
  adoptUserDaemon?: boolean;
  /**
   * Also host when the running Gezel will not connect this app: the user
   * declined, the approval expired or went unanswered, Gezel already lists a
   * connection it will not reissue, its connected-app surface is switched
   * off, or a stored grant can no longer be reused. Default false — then only
   * a Gezel that is not running falls through to `host`, because a private
   * daemon started after the person said no does what they declined.
   *
   * For an app that obtains its own consent: its AI is optional and the
   * person switched it on inside the app. A daemon that is alive but unwell
   * still fails loudly either way. Ignored without `host`.
   */
  hostWhenRefused?: boolean;
}

/**
 * The resolved daemon behind a {@link import('./gezel.js').Gezel}: where it
 * is, how to reach it, and how it was obtained.
 */
export interface DaemonConnection {
  mode: ConnectionMode;
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
  client: GezelClient;
  /** Set for hosted modes: the gezel home this daemon owns. */
  home?: string;
  pid?: number;
  cert: string | null;
  /** Stops a daemon this process started; otherwise releases the transport. */
  close(): Promise<void>;
}

/**
 * On-device engines this SDK can provision.
 *
 * Deliberately closed, and deliberately the daemon's own provider names: the
 * value is used to pin the default provider, so a name this SDK invented would
 * be rejected there. A new engine is therefore a coordinated minor release of
 * the SDK and the daemon together, not a string a caller can pass through.
 */
export type EnsureModelEngine = 'llama-cpp' | 'mlx' | 'ds4';

export interface EnsureModelOptions {
  /** Catalog id, e.g. `gemma4-e2b-q4`. */
  model: string;
  /** Defaults to the engine this platform runs best. */
  engine?: EnsureModelEngine | 'auto';
  /**
   * A `.gezmodel` bundle this app ships, used when the model is not already
   * installed. Lets a first run work with no network at all.
   */
  bundle?: string;
  /** Make this the daemon's default model. Defaults to true when hosting. */
  pinAsDefault?: boolean;
  /**
   * Whether Gezel may download model weights when the model is not already
   * present and no bundle was supplied. Defaults to true. Set false when an
   * app may prepare an engine automatically but requires a separate user
   * gesture before downloading model data.
   */
  allowWeightDownload?: boolean;
  onEvent?(event: EnsureProgressEvent): void;
  signal?: AbortSignal;
}

export type EnsureProgressEvent =
  | { phase: 'engine'; engine: string; message: string; percent?: number }
  | { phase: 'weights'; message: string; bytesWritten?: number; totalBytes?: number }
  | { phase: 'bundle'; message: string; bytesCompleted?: number; bytesTotal?: number }
  | { phase: 'ready'; model: string; engine: EnsureModelEngine; source: EnsureModelSource };

export type EnsureModelSource = 'present' | 'bundle' | 'download';

export interface EnsureModelResult {
  /** The catalog id, as requested. */
  model: string;
  /**
   * The id to pass to `gezel.openai.chat()`: the model qualified with its
   * engine (`llama-cpp:qwen3.5-0.8b-q4`). A bare id works only while it is the
   * pinned default.
   */
  chatModel: string;
  engine: EnsureModelEngine;
  source: EnsureModelSource;
  pinned: boolean;
}

export interface EnsureProjectOptions {
  /**
   * The `.gezapp` this application ships, as bytes or a path. Omit it to bind
   * the folder to a project without applying an AI App.
   */
  package?: Uint8Array | string;
  /** Folder that becomes the project's working directory. */
  folder: string;
  params?: Record<string, unknown>;
  version?: string;
  /** Ensure the app's declared chat-model dependencies. Defaults to true. */
  ensureModels?: boolean;
  /** `.gezmodel` bundles by catalog id, for offline model dependencies. */
  bundles?: Record<string, string>;
  /** Adopt a folder that another app's project already claims. */
  force?: boolean;
  onEvent?(event: EnsureProgressEvent): void;
}

/** What ensuring the project produced. Surfaced through the project handle. */
export interface EnsureProjectResult {
  /** Absent when no `.gezapp` was applied. */
  appId?: string;
  version?: string;
  projectId: string;
  /** Gezel id by role template id, e.g. `{ 'travel-guide': 'mira' }`. */
  gezels: Record<string, string>;
  /** The gezel the app's project type marks as its lead, when it names one. */
  leadGezelId?: string;
  /** False when this exact package was already installed; absent with no app. */
  imported?: boolean;
  modelsEnsured: string[];
}

export interface OpenChatOptions {
  projectId: string;
  /** Default, with no `role` either: the project's lead (`leadGezelId`). */
  gezelId?: string;
  /** Role template id or role name, when the app did not keep the gezel id. */
  role?: string;
  /** Continue the most recent thread instead of starting one. Default true. */
  reuseLatestSession?: boolean;
}

/**
 * The events an app needs from a turn. Deliberately a narrow union over the
 * daemon's much larger event vocabulary: anything else arrives as `other` with
 * the raw payload, so a new daemon event is never a breaking change here.
 */
export type ChatTurnEvent =
  | { type: 'delta'; content: string }
  | { type: 'reasoning_delta'; content: string }
  | { type: 'tool'; name: string; success: boolean; errorMessage?: string }
  | { type: 'tool_args_delta'; name: string; content: string }
  | { type: 'complete'; content: string }
  | { type: 'question_asked'; question: unknown }
  | { type: 'question_answered'; question: unknown }
  | { type: 'warning'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done' }
  | { type: 'other'; event: unknown };
