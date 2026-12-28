/**
 * Narrow type definitions for the public SDK. These intentionally
 * mirror the OpenAI Chat Completions API shape (with a few gezel-
 * specific extensions for ensure-model) so that an app written
 * against `@bendyline/gezel-app-sdk` can swap to any OpenAI-compatible
 * backend with minimal code changes.
 *
 * Model-management schemas are owned by core and exposed through the client's
 * dedicated public subpath. Product-service internals remain outside this contract.
 */

import type { AppChatProgress } from '@bendyline/gezel-client/app-models';
export type {
  AppAiActivity,
  AppAiActivityMemory,
  AppAiActivityModel,
  AppChatProgress,
} from '@bendyline/gezel-client/app-models';

export interface DetectResult {
  /**
   * The daemon has been launched at least once on this machine and
   * wrote runtime files under its gezel home's `runtime/` directory
   * (default `~/.gezel`, `GEZEL_HOME` overrides). The runtime files
   * are NOT proof that the daemon is currently up — that's `running`.
   */
  installed: boolean;
  /**
   * Health probe succeeded — the daemon is up right now.
   */
  running: boolean;
  /**
   * Base URL the daemon is listening on (e.g. `https://127.0.0.1:54321`).
   * Present when the runtime files exist, regardless of `running`.
   */
  baseUrl?: string;
  /** Daemon version (semver) when health probe succeeded. */
  version?: string;
  /**
   * Whether this SDK can use the running daemon: its `apiCompat` range
   * includes this SDK's API generation. Present when `running`. A daemon
   * can be up and still unusable — one predating the handshake, or one
   * that no longer serves this SDK's generation — and `connect` then fails
   * with `daemon_incompatible` rather than `daemon_not_running`.
   */
  compatible?: boolean;
}

export interface ConnectInput {
  /**
   * Stable identifier the user sees in Settings → Integrations. Lowercase
   * letters / digits / `._-`, 1–64 chars. Pick something unique to your
   * app — e.g. `docblocks`, `acme.notes`.
   */
  appId: string;
  /** Display name shown in the consent dialog and Settings list. */
  appName: string;
  /**
   * The scope set you're asking for. For OpenAI-shaped chat /
   * embeddings / models / ensure, request `['openai']`. External clients
   * that manage reference catalogs add `knowledge`; this triggers the code
   * handshake and grants only `/v1/knowledge/*`. Apps that use ordinary
   * Gezel product APIs request `['product']`; the Gezel CLI
   * requests `['cli']`. Both stateful scopes trigger the requester-visible
   * code handshake. Third-party apps should request the narrowest available
   * scope.
   */
  scopes: string[];
  /**
   * Require the daemon-generated connection-code step even when all requested
   * scopes are inference-only. Useful for first-party clients such as the
   * VS Code extension that want stronger proof of user intent without asking
   * for broader authority.
   */
  requireVerificationCode?: boolean;
  /** Optional icon URL surfaced in the consent dialog. */
  iconUrl?: string;
  /**
   * Explicit base URL override. When omitted, the SDK runs
   * {@link DetectResult.baseUrl}. Useful for browser apps that can't
   * read the gezel home's `runtime/` directory.
   */
  baseUrl?: string;
  /**
   * Pre-existing token to reuse instead of running the register +
   * grant-poll handshake. When set, the SDK skips registration and
   * goes straight to `chat`/`models`/`ensure`. Useful for apps that
   * already persisted the token from a prior session.
   */
  existingToken?: string;
  /**
   * Persistence hooks for the issued token. The SDK calls
   * `save(appId, token)` on successful approval and automatically calls
   * `load(appId)` on subsequent connections. Default is no persistence.
   * Call {@link authorize} when your integration needs the raw authorized
   * connection to pass into another client.
   */
  tokenStorage?: {
    save(appId: string, token: string): Promise<void> | void;
    load?(appId: string): Promise<string | null> | string | null;
    /**
     * Remove a rejected or superseded token. When omitted, the SDK still
     * replaces it through `save`, but stores with an explicit delete operation
     * can avoid briefly retaining a credential that the daemon rejected.
     */
    delete?(appId: string): Promise<void> | void;
  };
  /**
   * Max seconds to wait for the user to approve the grant. Default
   * 120s (2 min). Set higher for apps where the user might Alt-Tab to
   * the gezel desktop app, scroll to Settings, and approve manually.
   */
  approvalTimeoutSec?: number;
  /**
   * Called with the daemon-generated verification code for grants carrying
   * stateful authority. Show this code in the requesting application so the
   * user can type it into Gezel's approval dialog. The desktop app never
   * receives or displays the code.
   */
  onVerificationCode?(code: string): Promise<void> | void;
  /**
   * Gezel home to discover the daemon under, instead of
   * `GEZEL_HOME ?? ~/.gezel`.
   *
   * Without this a consumer's test suite has to mutate `process.env.GEZEL_HOME`
   * to point at a fixture daemon, which is process-wide and so breaks as soon
   * as two suites run in parallel. Ignored when `baseUrl` is set.
   */
  home?: string;
  /** Override the underlying fetch (tests inject; Node default trusts the loopback cert). */
  fetch?: typeof fetch;
}

/**
 * Per-call options common to every request.
 *
 * A second parameter rather than a field on the body, matching the OpenAI SDK
 * shape — an `AbortSignal` is not part of the JSON that goes on the wire.
 */
export interface RequestOptions {
  /**
   * Abort the request. An aborted fetch rejects with the platform's
   * `AbortError`, deliberately not wrapped in {@link GezelSdkError}, so callers
   * that already handle OpenAI-style cancellation need no special case.
   */
  signal?: AbortSignal;
}

/**
 * Generic result of the discovery + consent protocol. Consumers that only
 * need the OpenAI-compatible API can use {@link connect}; integrations that
 * also have a typed product client can pass this token and transport into it.
 */
export interface AuthorizedConnection {
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
  /** Release an SDK-owned transport after consuming/cancelling active streams. Borrowed fetches are not closed. */
  close?: () => Promise<void>;
}

/** How the Node SDK reached the logged-in user's product daemon. */
export type LocalDaemonMode = 'configured' | 'legacy-full' | 'adopted' | 'spawned';

/**
 * Optional lifecycle support for native clients that bundle a compatible
 * `gezeld` entry. Ordinary third-party apps omit `daemonEntry`; they discover
 * the daemon started by Gezel and return `daemon_not_running` when it is off.
 */
export interface LocalDaemonOptions {
  /** Path to the Node entry that starts `gezeld`. */
  daemonEntry?: string;
  /** Start the bundled entry when no live per-user runtime exists. Default false. */
  spawnIfMissing?: boolean;
  /**
   * When a spawn happens, let the daemon try to claim the canonical port
   * 6228 (with ephemeral fallback) instead of pinning an ephemeral port.
   * For first-party callers that have confirmed no machine service is
   * registered on this host — on machine installs the canonical port
   * belongs to the machine engine. Default false: SDK-started daemons
   * never race the broker.
   */
  preferCanonicalPort?: boolean;
  /** Alternate `GEZEL_HOME`, primarily for managed installs and tests. */
  home?: string;
  /** Startup/adoption deadline. Default 20 seconds. */
  timeoutMs?: number;
  /** Optional host logger. */
  logger?: {
    info?(message: string): void;
    warn?(message: string): void;
  };
}

/** Input for the complete Node-native discovery + consent protocol. */
export interface LocalConnectInput extends ConnectInput {
  daemon?: LocalDaemonOptions;
  /**
   * PEM certificate path for an explicitly configured self-signed HTTPS
   * daemon. Runtime-discovered daemons do not need this; their certificate is
   * loaded automatically from the per-user runtime directory.
   */
  tlsCertPath?: string;
  /**
   * For Gezel's own add-ins only. When the SDK adopts or starts this user's
   * own daemon (`daemon.daemonEntry`), it trades the owner credential read
   * from the protected runtime directory for this app's grant instead of
   * asking for a connection code: being able to read that directory already
   * makes the caller the owner. The owner credential serves that one request
   * and is never returned. The daemon refuses any app id that is not a Gezel
   * add-in, and a configured URL or a legacy machine service still consents.
   */
  gezelAddIn?: boolean;
}

/** Authorized app transport plus non-sensitive local-daemon diagnostics. */
export interface LocalAuthorizedConnection extends AuthorizedConnection {
  daemon: {
    mode: LocalDaemonMode;
    pid?: number;
    /** Public loopback trust anchor; never the daemon's private key. */
    cert: string | null;
  };
}

/**
 * First-party, same-user connection input. The returned credential is the
 * daemon's rotating owner/UI token from its protected runtime directory, so
 * this surface is for Gezel's own desktop/CLI clients—not third-party apps.
 */
export interface LocalOwnerConnectInput {
  daemon: LocalDaemonOptions & { daemonEntry: string };
  /** Override the runtime-derived pinned-TLS transport (primarily for tests). */
  fetch?: typeof fetch;
}

export type ChatMessageRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * OpenAI multimodal content. Either a plain string (the common case)
 * or an array of parts. For image_url parts, the SDK accepts data:
 * URIs natively — pass `{type: 'image_url', image_url: {url: 'data:image/png;base64,...'}}`.
 * HTTP image URLs are not yet wired through gezel's daemon (would
 * require the daemon to make outbound fetches with user network).
 */
export type ChatMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | {
          type: 'image_url';
          image_url: { url: string; detail?: 'auto' | 'low' | 'high' };
        }
    >;

/**
 * One tool definition advertised to the model. Mirrors OpenAI's
 * `tools[].function` shape exactly. The model can call any of these
 * tools by name; the daemon halts on the first call and returns the
 * captured calls in {@link ChatCompletionResponse} so the caller
 * executes them and posts results back in a follow-up turn.
 */
export interface ChatTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

/**
 * One captured tool invocation in OpenAI's `tool_calls[]` shape. The
 * SDK consumer parses `function.arguments` as JSON and dispatches to
 * its tool implementation; the result is fed back via a follow-up
 * message with `role: 'tool'` and `tool_call_id: <id>`.
 */
export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/**
 * Discriminated message shape that mirrors OpenAI's broader chat
 * message variants. Assistant messages may carry `tool_calls` (the
 * past model turn that requested tools). Tool messages carry the
 * result of a prior tool call and MUST set `tool_call_id`.
 */
export type ChatMessage =
  | {
      role: 'system' | 'user';
      content: ChatMessageContent;
      name?: string;
    }
  | {
      role: 'assistant';
      content: ChatMessageContent | null;
      tool_calls?: ChatToolCall[];
      name?: string;
    }
  | {
      role: 'tool';
      content: string;
      tool_call_id: string;
    };

export interface ChatRequest {
  /**
   * Qualified gezel model id: `<provider>:<model>` (e.g.
   * `llama-cpp:gemma4-e2b-q4`). Bare provider names
   * (e.g. `copilot`) ask gezel to pick the provider's configured
   * default.
   */
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  /** Older daemons ignore include_progress; percentages/counters are never estimated. */
  stream_options?: { include_usage?: boolean; include_progress?: boolean };
  temperature?: number;
  max_tokens?: number;
  /**
   * OpenAI's reasoning control. `none` or `minimal` turns a local model's
   * thinking phase off. Apps never receive that reasoning, so for a thinking
   * model it is silent time before the first token; send `none` unless the
   * extra depth is worth the wait.
   */
  reasoning_effort?: string;
  /**
   * Tool definitions advertised to the model. The daemon halts on the
   * first tool call and returns the calls in the response — the
   * caller executes them locally and posts results back via a
   * follow-up request with `role: 'tool'` messages.
   *
   * Providers that don't yet support external tool calling return
   * `400 tools_not_supported_for_provider`.
   */
  tools?: ChatTool[];
  /**
   * OpenAI's structured output. A `json_schema` reply follows the schema:
   * llama.cpp enforces it with a grammar and Apple's on-device model with
   * guided generation. A model whose listing lacks
   * `capabilities.structuredOutput` may not honour it, so validate the reply.
   * A reply that ends with `finish_reason: 'length'` is partial: Apple closes
   * the unfinished JSON, so it parses, but its last item can lack keys.
   */
  response_format?:
    | { type: 'text' }
    | { type: 'json_object' }
    | { type: 'json_schema'; json_schema: { name?: string; schema: unknown; strict?: boolean } };
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: 'assistant';
      content: string;
      tool_calls?: ChatToolCall[];
    };
    finish_reason: 'stop' | 'tool_calls' | 'length';
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  /**
   * The reply cap the model actually applied, present only when it differs
   * from the request's `max_tokens`. Apple's on-device model stops every
   * reply at 1,024 tokens whatever was asked; size requests from a model's
   * listed `max_output_tokens` to avoid the cut.
   */
  gezel_max_tokens?: number;
}

export interface ChatCompletionChunk {
  /** Opt-in, validated metadata; choices is empty on a progress-only chunk. */
  gezel_progress?: AppChatProgress;
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: 'assistant';
      content?: string;
      tool_calls?: Array<{
        index: number;
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: 'stop' | 'tool_calls' | 'length' | null;
  }>;
  usage?: ChatCompletionResponse['usage'] | null;
  /** Sent with the finishing chunk; see {@link ChatCompletionResponse.gezel_max_tokens}. */
  gezel_max_tokens?: number;
}

/** Opt-in cross-host replies: native providers may not report token usage. */
export type ChatResponseFormat = 'openai' | 'portable';
export type PortableFinishReason = 'stop' | 'tool_calls' | 'length' | 'cancelled';
export type PortableChatCompletionResponse = Omit<ChatCompletionResponse, 'usage' | 'choices'> & {
  choices: Array<
    Omit<ChatCompletionResponse['choices'][number], 'finish_reason'> & {
      finish_reason: PortableFinishReason;
    }
  >;
  usage?: ChatCompletionResponse['usage'];
};
export type PortableChatCompletionChunk = Omit<ChatCompletionChunk, 'choices'> & {
  choices: Array<
    Omit<ChatCompletionChunk['choices'][number], 'finish_reason'> & {
      finish_reason: PortableFinishReason | null;
    }
  >;
};
export type ChatResponseFor<F extends ChatResponseFormat> = F extends 'portable'
  ? PortableChatCompletionResponse
  : ChatCompletionResponse;
export type ChatStreamFor<F extends ChatResponseFormat> = AsyncIterable<
  F extends 'portable' ? PortableChatCompletionChunk : ChatCompletionChunk
>;

export type {
  AppModel as ModelListEntry,
  AppModelList as ModelListResponse,
  AppEnsureResult as EnsureModelResult,
  AppEnsureEvent as EnsureModelEvent,
} from '@bendyline/gezel-client/app-models';

export interface EmbeddingsRequest {
  /** Qualified gezel model id, e.g. `openai:text-embedding-3-small`. */
  model: string;
  /** Single string or batch. The route preserves caller order. */
  input: string | string[];
}

export interface EmbeddingsResponse {
  object: 'list';
  data: Array<{
    object: 'embedding';
    index: number;
    embedding: number[];
  }>;
  model: string;
  usage: { prompt_tokens: number; total_tokens: number };
  id: string;
}

export interface EnsureModelInput {
  /** Backend-qualified model id, e.g. `llama-cpp:gemma4-e2b-q4`. */
  model: string;
}

export type ChatStream = AsyncIterable<ChatCompletionChunk>;

export interface SdkError extends Error {
  code?: string;
  /** HTTP status when the error came from a route response. */
  status?: number;
}

// ── App tools (tools your application runs itself) ────────────────────────

/**
 * What every tool handler is given, however the tool was reached. A handler
 * written against this alone works both in a project chat
 * (`registerAppTools`) and in a turn (`runTurn`).
 */
export interface AppToolBaseContext {
  callId: string;
  /** Aborted when the call's deadline passes or its turn is stopped. */
  signal: AbortSignal;
}

/** Context handed to a tool handler for one call from a project chat. */
export interface AppToolCallContext extends AppToolBaseContext {
  sessionId: string;
  gezelId: string;
  projectId: string;
}

/** Context handed to a tool handler for one call during `runTurn`. */
export interface AppTurnToolContext extends AppToolBaseContext {
  turnId: string;
  conversationId?: string;
  /** 1 for the turn's first call. */
  ordinal: number;
  /**
   * Characters of result the model's context window has room for. A longer
   * result is cut, so a tool that can page (a file reader) should return a
   * whole first part within this and say how to ask for the rest.
   */
  budgetChars: number;
  /** The model's window on this machine, in tokens. */
  contextWindow: number;
}

export type AppToolHandlerResult =
  | string
  | {
      content:
        | string
        | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
      /** The tool ran and failed; `content` says why, for the model to read. */
      isError?: boolean;
      /**
       * `runTurn` only: end the turn after this result. With `text`, that is
       * the turn's reply, up to 2,000 characters (a longer one is cut);
       * without, the reply is what the model already said.
       */
      endTurn?: boolean | { text: string };
    }
  // A handler that just does the thing and returns nothing is fine.
  | undefined;

export interface AppToolDefinition<C extends AppToolBaseContext = AppToolCallContext> {
  /** snake_case, 2-64 characters; must not collide with a built-in Gezel tool. */
  name: string;
  description: string;
  /** JSON Schema for the arguments; must be an object schema. */
  inputSchema: Record<string, unknown>;
  /** How long the engine waits for this handler. Default 60s, max 300s. */
  timeoutMs?: number;
  /**
   * `runTurn` only: kept when the roster has to shrink to fit a small
   * context window. Mark the few tools a turn cannot do without.
   */
  core?: boolean;
  handler(
    args: Record<string, unknown>,
    context: C,
  ): Promise<AppToolHandlerResult> | AppToolHandlerResult;
}

export interface RegisterAppToolsInput {
  projectId: string;
  /** Limit these tools to specific gezels. Omitted means the whole project. */
  gezelIds?: string[];
  /**
   * Limit these tools to the chat your app shows. Pick an id (8-128 letters,
   * digits, `-` or `_`) and send that chat's messages with an
   * `x-gezel-app-surface` header carrying it: a session is offered the tools
   * only while its latest message from a person came through your chat.
   */
  surfaceId?: string;
  /**
   * The item your chat is about — the document open beside it. Needs
   * `surfaceId`. Gezel then treats your chat's threads as conversations
   * about that item: it names the item to the gezel, narrows the gezel's
   * tools to yours plus a small core, and stamps the threads so your chat
   * can list only those about this item.
   */
  subject?: AppSubject;
  tools: AppToolDefinition[];
  /** Human-readable provenance shown in Gezel's connected-app views. */
  label?: string;
  onStatus?(status: 'connected' | 'reconnecting' | 'closed'): void;
  onError?(error: unknown): void;
}

/** What your chat is about. Facts only: Gezel writes everything the model reads. */
export interface AppSubject {
  kind: 'document' | 'spreadsheet' | 'presentation' | 'item';
  /** Your app's name as a person says it: `Word`. */
  app: string;
  /** What the person calls the item: its file name, or `Untitled document`. */
  title: string;
  /** Where it is saved. Omit while it is unsaved. */
  path?: string;
  /** `item` (default): the item is the whole job. `context`: where the person is looking. */
  focus?: 'item' | 'context';
  /** Whether the person lets your tools change it. */
  editable?: boolean;
  /**
   * One of your read-only tools. Gezel calls it with `{}` when a person
   * sends a message and opens their turn with what it returns: a JSON object
   * with `text` (the selection), `isEmpty`, `truncated` and `documentIsEmpty`.
   */
  stateTool?: string;
}

export interface AppToolsRegistration {
  readonly relayId: string;
  /** Resolves once the daemon has accepted the registration. */
  ready: Promise<void>;
  /**
   * Replace the registered tools, and the subject when `opts.subject` is
   * given (`null` removes it).
   */
  update(tools: AppToolDefinition[], opts?: { subject?: AppSubject | null }): Promise<void>;
  /** Withdraw the tools and stop listening. */
  close(): Promise<void>;
}
