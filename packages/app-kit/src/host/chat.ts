/**
 * Chat and tool turns over the Gezel app SDK's app client.
 *
 * Ported from DocBlocks' `gezel-connector.ts` (the stream), `ai-transport.ts`
 * (the request body) and `ai-provider-turns.ts` (tool turns). The SDK's calls
 * are taken structurally; the kit imports no SDK code here.
 */

import {
  AI_TURN_LIMITS,
  type AiChatMessage,
  type AiChatProgress,
  type AiChatPurpose,
  type AiResponseFormat,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnFinishReason,
  type AiTurnMessage,
  type AiTurnRequest,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
  parseAiChatProgress,
} from '../port/chat.js';

/** A turn event as the SDK reports it, read as data: any release may add kinds and fields. */
export interface KitTurnWireEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

/** What the SDK's `runTurn` resolves with. */
export interface KitTurnResult {
  readonly text: string;
  readonly finishReason: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  readonly transcript: readonly unknown[];
  readonly complete: boolean;
}

/** The SDK's `GezelApp`, as far as chat and tool turns use it. */
export interface KitAppClient {
  /** Called with `stream: true`; resolves with the chunk stream. */
  chat(request: object, options?: { signal?: AbortSignal }): Promise<unknown>;
  /** Absent on a provider without tool turns. */
  runTurn?(
    input: object,
    options: { signal: AbortSignal; onEvent(event: KitTurnWireEvent): void },
  ): Promise<KitTurnResult>;
}

// ── the request body ─────────────────────────────────────────────────

/** What the host knows about a chat request when it builds the body. */
export interface ChatBodyInput {
  /** Qualified provider model id, such as `llama-cpp:gemma4-e4b-q4`. */
  readonly model: string;
  readonly messages: readonly unknown[];
  readonly purpose?: AiChatPurpose;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly responseFormat?: AiResponseFormat;
  /** The model's context window, a local writing request's default cap. */
  readonly contextWindow?: number | null;
}

/** An OpenAI-compatible chat body, without streaming options. */
export interface ChatBody {
  model: string;
  messages: unknown[];
  reasoning_effort?: 'none';
  temperature?: number;
  max_tokens?: number;
  seed?: number;
  response_format?: {
    type: 'json_schema';
    json_schema: { name: string; schema: Record<string, unknown>; strict: true };
  };
}

/** Engines that run on the person's own machine, named by the model id's provider prefix. */
const LOCAL_ENGINE_MODEL = /^(?:mlx|llama-cpp|ollama|ds4):/u;

/** Whether a qualified model id names an on-device engine. */
export function isLocalEngineModel(model: string): boolean {
  return LOCAL_ENGINE_MODEL.test(model);
}

/**
 * Whether a request keeps the model's own thinking. Only `write` may reason,
 * and `review` on an on-device engine: in DocBlocks' docbench 0.5.0 thinking
 * raised review on local models, and gained nothing or lost on everything
 * else, at 3 to 10 times the wait.
 */
export function requestMayReason(request: {
  readonly model: string;
  readonly purpose?: AiChatPurpose;
}): boolean {
  if (request.purpose === 'write') return true;
  return request.purpose === 'review' && isLocalEngineModel(request.model);
}

/**
 * The body for one chat request: DocBlocks' evaluated policy, the kit's
 * default. A local writing request without its own cap may use the whole
 * context window, so a long draft is not cut short by an engine default.
 * Structured output is asked for only when the caller gave a schema.
 */
export function buildChatCompletionBody(
  request: ChatBodyInput,
  options: { readonly seed?: number } = {},
): ChatBody {
  const maxTokens =
    request.maxTokens ??
    (request.purpose === 'write' && isLocalEngineModel(request.model)
      ? request.contextWindow
      : undefined);
  return {
    model: request.model,
    messages: [...request.messages],
    ...(requestMayReason(request) ? {} : { reasoning_effort: 'none' as const }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(maxTokens == null ? {} : { max_tokens: maxTokens }),
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    ...(request.responseFormat
      ? {
          response_format: {
            type: 'json_schema' as const,
            json_schema: {
              name: request.responseFormat.name,
              schema: { ...request.responseFormat.schema },
              strict: true as const,
            },
          },
        }
      : {}),
  };
}

/** What a model's listing says a request to it may carry. */
export interface RequestLimits {
  /** The most a reply may ask for, or null when the provider does not say. */
  readonly maxOutputTokens: number | null;
  /** The request options the model accepts, or null when the provider does not say. */
  readonly options: ReadonlySet<string> | null;
}

/**
 * Kept whatever the model lists. `max_tokens` is capped instead, and a schema
 * stays so a model that cannot honor it fails rather than answering in prose.
 */
const ALWAYS_SENT = new Set([
  'model',
  'messages',
  'max_tokens',
  'stream',
  'stream_options',
  'response_format',
]);

export function requestLimitsOf(entry: {
  readonly max_output_tokens?: unknown;
  readonly supported_options?: unknown;
}): RequestLimits {
  const cap = entry.max_output_tokens;
  const options = entry.supported_options;
  return {
    maxOutputTokens: typeof cap === 'number' && Number.isSafeInteger(cap) && cap > 0 ? cap : null,
    options:
      Array.isArray(options) && options.every((option) => typeof option === 'string')
        ? new Set(options)
        : null,
  };
}

/**
 * A body kept within what its model reports it accepts. Gezel on a phone
 * refuses an option a model does not list and a `max_tokens` above its cap;
 * desktop engines report neither, so their bodies go out as built.
 */
export function withinRequestLimits(body: object, limits: RequestLimits | undefined): object {
  if (!limits) return body;
  const kept: Record<string, unknown> = { ...body };
  if (limits.options) {
    for (const key of Object.keys(kept)) {
      if (!ALWAYS_SENT.has(key) && !limits.options.has(key)) delete kept[key];
    }
  }
  const asked = kept.max_tokens;
  if (
    limits.maxOutputTokens !== null &&
    typeof asked === 'number' &&
    asked > limits.maxOutputTokens
  )
    kept.max_tokens = limits.maxOutputTokens;
  return kept;
}

// ── the stream ───────────────────────────────────────────────────────

/** One streamed chunk as the host reads it. */
export interface ChatChunk {
  readonly progress?: AiChatProgress;
  readonly text: string;
  readonly finishReason: 'stop' | 'length' | null;
  readonly model: string | null;
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

interface WireChunk {
  readonly gezel_progress?: unknown;
  readonly model?: unknown;
  readonly usage?: {
    readonly prompt_tokens?: unknown;
    readonly completion_tokens?: unknown;
  } | null;
  readonly choices?: ReadonlyArray<{
    readonly finish_reason?: unknown;
    readonly delta?: { readonly content?: unknown } | null;
  }>;
}

/** An OpenAI-style chunk, with Gezel's progress extension, as the host reads it. */
export function toChatChunk(raw: unknown): ChatChunk {
  const chunk = (typeof raw === 'object' && raw !== null ? raw : {}) as WireChunk;
  const progress = parseAiChatProgress(chunk.gezel_progress);
  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
  const reason = choice?.finish_reason ?? null;
  const promptTokens = count(chunk.usage?.prompt_tokens);
  const completionTokens = count(chunk.usage?.completion_tokens);
  return {
    ...(progress ? { progress } : {}),
    text: typeof choice?.delta?.content === 'string' ? choice.delta.content : '',
    finishReason: reason === 'length' ? 'length' : reason === null ? null : 'stop',
    model: typeof chunk.model === 'string' && chunk.model ? chunk.model : null,
    usage:
      promptTokens !== null && completionTokens !== null
        ? { promptTokens, completionTokens }
        : null,
  };
}

/** A chat message list as the SDK's chat takes it. */
export function chatMessages(messages: readonly AiChatMessage[]): AiChatMessage[] {
  return messages.map((message) => ({ role: message.role, content: message.content }));
}

// ── tool turns ───────────────────────────────────────────────────────

/** A turn as the host hands it to the provider: the model is resolved by then. */
export interface ProviderTurnRequest extends Omit<AiTurnRequest, 'model'> {
  readonly model: string;
}

/** Everything a turn reports before it ends. */
export type ProviderTurnEvent = Exclude<AiTurnEvent, { kind: 'done' | 'error' }>;

export interface ProviderTurnHooks {
  onEvent(event: ProviderTurnEvent): void;
  onToolCall(call: AiTurnToolCallPayload, signal: AbortSignal): Promise<AiTurnToolResult>;
}

export type ProviderTurnRunner = (
  request: ProviderTurnRequest,
  hooks: ProviderTurnHooks,
  signal: AbortSignal,
) => Promise<AiTurnCompletion>;

const FINISH_REASONS: Readonly<Record<string, AiTurnFinishReason>> = {
  stop: 'stop',
  length: 'length',
  cancelled: 'cancelled',
  tool_limit: 'tool-limit',
  end_turn: 'end-turn',
};

/** A kept transcript entry, sent back to the provider unchanged. */
function providerMessage(message: AiTurnMessage): Record<string, unknown> {
  if (message.role !== 'assistant') return { ...message };
  const { toolCalls, ...rest } = message;
  return toolCalls ? { ...rest, toolCalls: toolCalls.map((call) => ({ ...call })) } : rest;
}

/** One of the provider's turn events as the app reads it; null for those it does not. */
export function providerTurnEvent(event: KitTurnWireEvent): ProviderTurnEvent | null {
  switch (event.type) {
    case 'turn.started': {
      const window = count(event.contextWindow);
      const history = event.history as Record<string, unknown> | undefined;
      const listing = event.toolListing;
      if (!window || (listing !== 'full' && listing !== 'compact' && listing !== 'core'))
        return null;
      return {
        kind: 'started',
        contextWindow: window,
        maxOutputTokens: count(event.maxOutputTokens) || null,
        toolListing: listing,
        history: {
          kept: count(history?.kept) ?? 0,
          trimmed: count(history?.trimmed) ?? 0,
          condensed: count(history?.condensed) ?? 0,
        },
      };
    }
    case 'progress': {
      const progress = parseAiChatProgress(event.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return typeof event.content === 'string' && event.content
        ? { kind: 'delta', text: event.content }
        : null;
    case 'reasoning':
      return typeof event.content === 'string' && event.content
        ? { kind: 'reasoning', text: event.content }
        : null;
    case 'notice':
      return typeof event.message === 'string'
        ? { kind: 'notice', message: event.message.slice(0, 2_000) }
        : null;
    case 'tool.finished':
      return typeof event.callId === 'string' && typeof event.name === 'string'
        ? {
            kind: 'tool-finished',
            callId: event.callId,
            name: event.name,
            isError: event.isError === true,
            durationMs:
              typeof event.durationMs === 'number' && event.durationMs >= 0 ? event.durationMs : 0,
            truncated: event.truncated === true,
          }
        : null;
    case 'context': {
      const used = count(event.usedTokens);
      const window = count(event.window);
      return used !== null && window ? { kind: 'context', usedTokens: used, window } : null;
    }
    default:
      return null;
  }
}

/** The transcript a failed turn had produced, when the provider's error carries one. */
export function partialTranscript(error: unknown): readonly AiTurnMessage[] | undefined {
  const transcript = (error as { transcript?: unknown } | null)?.transcript;
  return Array.isArray(transcript) ? (transcript as readonly AiTurnMessage[]) : undefined;
}

/** A turn runner over the SDK's `runTurn`. */
export function turnRunner(run: NonNullable<KitAppClient['runTurn']>): ProviderTurnRunner {
  return async (request, hooks, signal) => {
    let model = request.model;
    const result = await run(
      {
        model: request.model,
        instructions: request.instructions,
        messages: request.history.map(providerMessage),
        input: request.input,
        ...(request.context ? { context: request.context } : {}),
        ...(request.limits ? { limits: { ...request.limits } } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: { ...tool.parameters },
          ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
          ...(tool.core ? { core: true } : {}),
          handler: async (
            args: Record<string, unknown>,
            context: {
              callId: string;
              signal: AbortSignal;
              ordinal: number;
              budgetChars: number;
              contextWindow: number;
            },
          ) => {
            const outcome = await hooks.onToolCall(
              {
                callId: context.callId,
                name: tool.name,
                arguments: args,
                ordinal: context.ordinal,
                budgetCharacters: Math.max(
                  1,
                  Math.min(Math.floor(context.budgetChars), AI_TURN_LIMITS.toolResultCharacters),
                ),
                contextWindow: context.contextWindow,
              },
              context.signal,
            );
            return {
              content: outcome.text,
              ...(outcome.isError ? { isError: true } : {}),
              ...(outcome.endTurn ? { endTurn: outcome.endTurn } : {}),
            };
          },
        })),
      },
      {
        signal,
        onEvent: (event) => {
          if (event.type === 'turn.started' && typeof event.model === 'string' && event.model) {
            model = event.model;
          }
          const mapped = providerTurnEvent(event);
          if (mapped) hooks.onEvent(mapped);
        },
      },
    );
    return {
      text: result.text,
      model,
      finishReason: FINISH_REASONS[result.finishReason] ?? 'stop',
      usage: result.usage
        ? {
            promptTokens: count(result.usage.inputTokens) ?? 0,
            completionTokens: count(result.usage.outputTokens) ?? 0,
          }
        : null,
      append: result.transcript as readonly AiTurnMessage[],
      complete: result.complete,
    };
  };
}
