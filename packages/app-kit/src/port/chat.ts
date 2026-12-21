/**
 * Chat: one streamed completion, and tool turns the host runs while the app
 * runs the tools.
 *
 * Ported from DocBlocks' `ai.ts` (its chat half), `ai-wire-policy.ts` and
 * `ai-turns.ts`; shapes and bounds are the same. One thing is wider: a
 * request's `purpose` is any short word, where DocBlocks names five. It never
 * reaches the model; the host reads it to choose a budget.
 */

import {
  hasExactKeys,
  hasKeysWithin,
  isBoundedString,
  isFiniteInRange,
  isNonNegativeInteger,
  isRecord,
} from './guards.js';
import {
  type AiChatKnowledge,
  type AiWorkspacePassage,
  parseAiChatKnowledge,
  parseAiWorkspacePassages,
} from './knowledge.js';
import type { AiError, AiResult } from './types.js';
import { AI_WIRE_LIMITS, parseAiError } from './wire.js';

export interface AiChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/**
 * What a request is for, so the host can budget a person waiting on a draft
 * apart from a background pass. Never sent to the model. The kit's default
 * host lets only `write` reason, and `review` on an on-device engine; an app
 * may name its own purposes and its own rules.
 */
export type AiChatPurpose = string;

/**
 * Structured output: the reply should be one JSON value matching `schema`.
 * Hosts that can enforce it do; callers still validate the reply.
 */
export interface AiResponseFormat {
  readonly type: 'json_schema';
  /** A short identifier for the shape, such as `presentation_slide`. */
  readonly name: string;
  readonly schema: Readonly<Record<string, unknown>>;
}

export interface AiChatRequest {
  readonly messages: readonly AiChatMessage[];
  /** Opaque provider model id. Omitted means the host's current choice. */
  readonly model?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly purpose: AiChatPurpose;
  readonly responseFormat?: AiResponseFormat;
  /** What to search knowledge catalogs for; otherwise the last user message. */
  readonly knowledgeQuery?: string;
  /** False: search no catalog for this request (nothing to query, cite or merge then). */
  readonly searchKnowledge?: boolean;
  /** Number passages and ask the model to cite them as `[n]`. */
  readonly knowledgeCitations?: boolean;
  /** The app's own passages for this request, offered with the catalogs'. */
  readonly workspacePassages?: readonly AiWorkspacePassage[];
}

export interface AiChatCompletion {
  readonly text: string;
  readonly model: string;
  readonly finishReason: 'stop' | 'length' | 'cancelled';
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null;
}

/** Request-local metadata. Unknown counts stay null; streamed chunks are not tokens. */
export interface AiChatProgress {
  readonly phase: 'starting' | 'queued' | 'loading_model' | 'prefill' | 'reasoning' | 'generating';
  /** Engine-reported percentage, for model loading or prompt processing only. */
  readonly percent: number | null;
  readonly outputTokens: number | null;
  readonly tokensPerSecond: number | null;
}

export type AiChatEvent =
  | { readonly kind: 'knowledge'; readonly knowledge: AiChatKnowledge }
  | { readonly kind: 'progress'; readonly progress: AiChatProgress }
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'done'; readonly completion: AiChatCompletion }
  | { readonly kind: 'error'; readonly error: AiError };

export interface AiChatHandle {
  /** Resolves once, with what the `done` or `error` event carried. */
  readonly done: Promise<AiResult<AiChatCompletion>>;
  /** Stops the stream. It still ends with `done`, `finishReason: 'cancelled'`. */
  cancel(): void;
}

// ── tool turns ───────────────────────────────────────────────────────

export const AI_TURN_LIMITS = Object.freeze({
  tools: 32,
  toolDescriptionCharacters: 1_000,
  /** A tool's argument schema, serialized. */
  toolSchemaCharacters: 16 * 1024,
  toolTimeoutMs: 300_000,
  instructionsCharacters: 65_536,
  inputCharacters: 32_768,
  contextCharacters: 32_768,
  historyEntries: 512,
  /** Every transcript entry together; a transcript carries whole tool results. */
  historyCharacters: 4 * 1024 * 1024,
  toolCallsPerMessage: 32,
  argumentsCharacters: 256 * 1024,
  toolResultCharacters: 80_000,
  endTextCharacters: 2_000,
  maxToolCalls: 96,
  maxOutputTokens: 1_000_000,
  identifierCharacters: 128,
  durationMs: 24 * 60 * 60 * 1000,
});

/** A tool offered to the model for a turn. */
export interface AiTurnTool {
  /** snake_case, 2-64 characters. A host may refuse names it reserves. */
  readonly name: string;
  readonly description: string;
  /** JSON Schema for the arguments; an object schema. */
  readonly parameters: Readonly<Record<string, unknown>>;
  /** How long one call may run. Hosts default to a minute. */
  readonly timeoutMs?: number;
  /** Kept when the host shrinks the roster to fit a small context window. */
  readonly core?: boolean;
}

export interface AiTurnToolCallRecord {
  readonly id: string;
  readonly name: string;
  /** The arguments as the model wrote them: JSON text. */
  readonly arguments: string;
}

/**
 * One transcript entry. The app never builds assistant or tool entries: it
 * keeps what a turn returned and sends it back unchanged, which is what lets
 * a host reuse its prompt cache.
 */
export type AiTurnMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly AiTurnToolCallRecord[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

export interface AiTurnRequest {
  readonly model?: string;
  /** The system prompt. Keep it identical across a conversation's turns. */
  readonly instructions: string;
  readonly history: readonly AiTurnMessage[];
  readonly input: string;
  /** Facts that change every turn, such as today's date. Sent with the message. */
  readonly context?: string;
  readonly tools: readonly AiTurnTool[];
  readonly limits?: {
    /** Tool calls before the model is asked to answer. */
    readonly maxToolCalls?: number;
    readonly maxOutputTokens?: number;
  };
  /** Ties consecutive turns to one prompt cache. The host stores nothing under it. */
  readonly conversationId?: string;
}

export type AiTurnFinishReason = 'stop' | 'length' | 'cancelled' | 'tool-limit' | 'end-turn';

export interface AiTurnCompletion {
  readonly text: string;
  readonly model: string;
  readonly finishReason: AiTurnFinishReason;
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null;
  /** Entries to append to the conversation, the user entry first. */
  readonly append: readonly AiTurnMessage[];
  /** False when the turn stopped part way; the entries are still true. */
  readonly complete: boolean;
}

export type AiTurnEvent =
  | {
      readonly kind: 'started';
      /** The window the model runs with on this device, in tokens. */
      readonly contextWindow: number;
      readonly maxOutputTokens: number | null;
      /** How much of each tool's description the model was shown. */
      readonly toolListing: 'full' | 'compact' | 'core';
      /** How the sent history was fitted to the window. */
      readonly history: {
        readonly kept: number;
        readonly trimmed: number;
        readonly condensed: number;
      };
    }
  | { readonly kind: 'progress'; readonly progress: AiChatProgress }
  | { readonly kind: 'delta'; readonly text: string }
  /** More of what the model thinks before it answers. Not part of the answer. */
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'notice'; readonly message: string }
  | {
      readonly kind: 'tool-finished';
      readonly callId: string;
      readonly name: string;
      readonly isError: boolean;
      readonly durationMs: number;
      /** The result was longer than the window had room for, and was cut. */
      readonly truncated: boolean;
    }
  | { readonly kind: 'context'; readonly usedTokens: number; readonly window: number }
  | { readonly kind: 'done'; readonly completion: AiTurnCompletion }
  | {
      readonly kind: 'error';
      readonly error: AiError;
      /** What the turn had produced before it failed; a tool may already have run. */
      readonly append?: readonly AiTurnMessage[];
    };

/** One call the model made, as it crosses to the app. */
export interface AiTurnToolCallPayload {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** 1 for the turn's first call. */
  readonly ordinal: number;
  /** Characters of result the context window has room for; a longer result is cut. */
  readonly budgetCharacters: number;
  readonly contextWindow: number;
}

export interface AiTurnToolCall extends AiTurnToolCallPayload {
  /**
   * Registers a listener for when the call runs out of time or the turn is
   * stopped. A function, not an `AbortSignal`: a bridge can carry a function
   * between isolated worlds and cannot carry a signal. See {@link aiTurnToolSignal}.
   */
  onCancel(listener: () => void): void;
}

/** An `AbortSignal` for one tool call, made in the caller's own realm. */
export function aiTurnToolSignal(call: Pick<AiTurnToolCall, 'onCancel'>): AbortSignal {
  const controller = new AbortController();
  call.onCancel(() => controller.abort());
  return controller.signal;
}

export interface AiTurnToolResult {
  readonly text: string;
  /** The tool ran and failed; `text` says why, for the model to read. */
  readonly isError?: boolean;
  /** End the turn after this result; `text` gives the turn's reply. */
  readonly endTurn?: boolean | { readonly text: string };
}

export interface AiTurnHandlers {
  onEvent(event: AiTurnEvent): void;
  /** Runs one tool call. A rejection is reported to the model as a failed call. */
  onToolCall(call: AiTurnToolCall): Promise<AiTurnToolResult>;
}

export interface AiTurnHandle {
  /** Resolves once, with what the `done` or `error` event carried. */
  readonly done: Promise<AiResult<AiTurnCompletion>>;
  /** Stops the turn. It still ends with `done`, `finishReason: 'cancelled'`. */
  cancel(): void;
}

// ── chat parsers ─────────────────────────────────────────────────────

const CHAT_ROLES: ReadonlySet<string> = new Set(['system', 'user', 'assistant']);
const PURPOSE = /^[a-z][a-z0-9-]*$/u;
const CHAT_FINISH_REASONS: ReadonlySet<string> = new Set(['stop', 'length', 'cancelled']);
const RESPONSE_FORMAT_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

/** A request purpose: one short lowercase word. */
export function isAiChatPurpose(value: unknown): value is AiChatPurpose {
  return isBoundedString(value, AI_WIRE_LIMITS.purposeCharacters, 1) && PURPOSE.test(value);
}

function parseAiChatMessage(value: unknown): AiChatMessage | null {
  if (!isRecord(value) || !hasExactKeys(value, ['role', 'content'])) return null;
  if (typeof value.role !== 'string' || !CHAT_ROLES.has(value.role)) return null;
  if (!isBoundedString(value.content, AI_WIRE_LIMITS.promptCharacters)) return null;
  return { role: value.role as AiChatMessage['role'], content: value.content };
}

/** A JSON Schema object, bounded by its serialized size and copied as plain JSON. */
function parseAiResponseFormat(value: unknown): AiResponseFormat | null {
  if (!isRecord(value) || !hasExactKeys(value, ['type', 'name', 'schema'])) return null;
  if (value.type !== 'json_schema') return null;
  if (typeof value.name !== 'string' || !RESPONSE_FORMAT_NAME.test(value.name)) return null;
  if (!isRecord(value.schema)) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(value.schema);
  } catch {
    return null;
  }
  if (serialized.length > AI_WIRE_LIMITS.responseSchemaCharacters) return null;
  return {
    type: 'json_schema',
    name: value.name,
    schema: JSON.parse(serialized) as Record<string, unknown>,
  };
}

/**
 * A request from an app's interface. The per-message bound is not enough on
 * its own: sixty-four messages each just under it would be sixteen megabytes
 * of prompt, so the total is what is checked.
 */
export function parseAiChatRequest(value: unknown): AiChatRequest | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['messages', 'purpose'],
      [
        'model',
        'temperature',
        'maxTokens',
        'responseFormat',
        'knowledgeQuery',
        'knowledgeCitations',
        'searchKnowledge',
        'workspacePassages',
      ],
    )
  )
    return null;
  if (!isAiChatPurpose(value.purpose)) return null;
  if (!Array.isArray(value.messages)) return null;
  if (value.messages.length < 1 || value.messages.length > AI_WIRE_LIMITS.messageEntries)
    return null;
  const messages: AiChatMessage[] = [];
  let total = 0;
  for (const entry of value.messages) {
    const message = parseAiChatMessage(entry);
    if (!message) return null;
    total += message.content.length;
    if (total > AI_WIRE_LIMITS.promptCharacters) return null;
    messages.push(message);
  }
  if (
    value.model !== undefined &&
    !isBoundedString(value.model, AI_WIRE_LIMITS.identifierCharacters, 1)
  )
    return null;
  if (
    value.temperature !== undefined &&
    !isFiniteInRange(value.temperature, 0, AI_WIRE_LIMITS.temperatureCeiling)
  )
    return null;
  if (
    value.maxTokens !== undefined &&
    !isNonNegativeInteger(value.maxTokens, AI_WIRE_LIMITS.maxTokensCeiling)
  )
    return null;
  const responseFormat =
    value.responseFormat === undefined ? undefined : parseAiResponseFormat(value.responseFormat);
  if (responseFormat === null) return null;
  if (
    value.knowledgeQuery !== undefined &&
    !isBoundedString(value.knowledgeQuery, AI_WIRE_LIMITS.knowledgeQueryCharacters, 1)
  )
    return null;
  if (value.knowledgeCitations !== undefined && typeof value.knowledgeCitations !== 'boolean')
    return null;
  const workspacePassages =
    value.workspacePassages === undefined
      ? undefined
      : parseAiWorkspacePassages(value.workspacePassages);
  if (workspacePassages === null) return null;
  if (value.searchKnowledge !== undefined && typeof value.searchKnowledge !== 'boolean')
    return null;
  // A request that searches nothing has nothing to search for, cite or merge.
  if (
    value.searchKnowledge === false &&
    (value.knowledgeQuery !== undefined ||
      value.knowledgeCitations === true ||
      workspacePassages !== undefined)
  )
    return null;
  return {
    messages,
    purpose: value.purpose,
    ...(value.model === undefined ? {} : { model: value.model as string }),
    ...(value.temperature === undefined ? {} : { temperature: value.temperature as number }),
    ...(value.maxTokens === undefined ? {} : { maxTokens: value.maxTokens as number }),
    ...(responseFormat === undefined ? {} : { responseFormat }),
    ...(value.knowledgeQuery === undefined
      ? {}
      : { knowledgeQuery: value.knowledgeQuery as string }),
    ...(value.knowledgeCitations === undefined
      ? {}
      : { knowledgeCitations: value.knowledgeCitations as boolean }),
    ...(value.searchKnowledge === undefined
      ? {}
      : { searchKnowledge: value.searchKnowledge as boolean }),
    ...(workspacePassages === undefined ? {} : { workspacePassages }),
  };
}

export function parseAiChatProgress(value: unknown): AiChatProgress | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['phase', 'percent', 'outputTokens', 'tokensPerSecond'])) return null;
  if (
    value.phase !== 'starting' &&
    value.phase !== 'queued' &&
    value.phase !== 'loading_model' &&
    value.phase !== 'prefill' &&
    value.phase !== 'reasoning' &&
    value.phase !== 'generating'
  )
    return null;
  if (
    value.percent !== null &&
    ((value.phase !== 'loading_model' && value.phase !== 'prefill') ||
      !isFiniteInRange(value.percent, 0, 100))
  )
    return null;
  if (
    value.outputTokens !== null &&
    !isNonNegativeInteger(value.outputTokens, Number.MAX_SAFE_INTEGER)
  )
    return null;
  if (value.tokensPerSecond !== null && !isFiniteInRange(value.tokensPerSecond, 0, 10_000_000))
    return null;
  return {
    phase: value.phase,
    percent: value.percent as number | null,
    outputTokens: value.outputTokens as number | null,
    tokensPerSecond: value.tokensPerSecond as number | null,
  };
}

function parseUsage(value: unknown): AiChatCompletion['usage'] | undefined {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, ['promptTokens', 'completionTokens']))
    return undefined;
  if (
    !isNonNegativeInteger(value.promptTokens, Number.MAX_SAFE_INTEGER) ||
    !isNonNegativeInteger(value.completionTokens, Number.MAX_SAFE_INTEGER)
  )
    return undefined;
  return { promptTokens: value.promptTokens, completionTokens: value.completionTokens };
}

export function parseAiChatEvent(value: unknown): AiChatEvent | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case 'knowledge': {
      if (!hasExactKeys(value, ['kind', 'knowledge'])) return null;
      const knowledge = parseAiChatKnowledge(value.knowledge);
      return knowledge ? { kind: 'knowledge', knowledge } : null;
    }
    case 'progress': {
      if (!hasExactKeys(value, ['kind', 'progress'])) return null;
      const progress = parseAiChatProgress(value.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return hasExactKeys(value, ['kind', 'text']) &&
        isBoundedString(value.text, AI_WIRE_LIMITS.deltaCharacters)
        ? { kind: 'delta', text: value.text }
        : null;
    case 'done': {
      if (!hasExactKeys(value, ['kind', 'completion'])) return null;
      const completion = value.completion;
      if (!isRecord(completion)) return null;
      if (!hasExactKeys(completion, ['text', 'model', 'finishReason', 'usage'])) return null;
      if (!isBoundedString(completion.text, AI_WIRE_LIMITS.completionCharacters)) return null;
      if (!isBoundedString(completion.model, AI_WIRE_LIMITS.identifierCharacters, 1)) return null;
      if (
        typeof completion.finishReason !== 'string' ||
        !CHAT_FINISH_REASONS.has(completion.finishReason)
      )
        return null;
      const usage = parseUsage(completion.usage);
      if (usage === undefined) return null;
      return {
        kind: 'done',
        completion: {
          text: completion.text,
          model: completion.model,
          finishReason: completion.finishReason as AiChatCompletion['finishReason'],
          usage,
        },
      };
    }
    case 'error': {
      if (!hasExactKeys(value, ['kind', 'error'])) return null;
      const error = parseAiError(value.error);
      return error ? { kind: 'error', error } : null;
    }
    default:
      return null;
  }
}

// ── turn parsers ─────────────────────────────────────────────────────

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/u;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{8,128}$/u;
const TOOL_LISTINGS: ReadonlySet<string> = new Set(['full', 'compact', 'core']);
const TURN_FINISH_REASONS: ReadonlySet<string> = new Set([
  'stop',
  'length',
  'cancelled',
  'tool-limit',
  'end-turn',
]);

function isCount(value: unknown, maximum: number, minimum = 0): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum
  );
}

const isId = (value: unknown): value is string =>
  isBoundedString(value, AI_TURN_LIMITS.identifierCharacters, 1);

/** The serialized size of a JSON value, or null when it cannot be serialized. */
function jsonCharacters(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text.length : null;
  } catch {
    return null;
  }
}

export function parseAiTurnTool(value: unknown): AiTurnTool | null {
  if (!isRecord(value)) return null;
  if (!hasKeysWithin(value, ['name', 'description', 'parameters'], ['timeoutMs', 'core']))
    return null;
  if (typeof value.name !== 'string' || !TOOL_NAME.test(value.name)) return null;
  if (!isBoundedString(value.description, AI_TURN_LIMITS.toolDescriptionCharacters, 1)) return null;
  if (!isRecord(value.parameters) || value.parameters.type !== 'object') return null;
  const size = jsonCharacters(value.parameters);
  if (size === null || size > AI_TURN_LIMITS.toolSchemaCharacters) return null;
  if (
    value.timeoutMs !== undefined &&
    !isCount(value.timeoutMs, AI_TURN_LIMITS.toolTimeoutMs, 1_000)
  )
    return null;
  if (value.core !== undefined && typeof value.core !== 'boolean') return null;
  return {
    name: value.name,
    description: value.description,
    parameters: value.parameters,
    ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs as number }),
    ...(value.core === undefined ? {} : { core: value.core as boolean }),
  };
}

function parseToolCallRecord(value: unknown): AiTurnToolCallRecord | null {
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'name', 'arguments'])) return null;
  if (!isId(value.id) || !isBoundedString(value.name, 64, 1)) return null;
  if (!isBoundedString(value.arguments, AI_TURN_LIMITS.argumentsCharacters)) return null;
  return { id: value.id, name: value.name, arguments: value.arguments };
}

export function parseAiTurnMessage(value: unknown): AiTurnMessage | null {
  if (!isRecord(value)) return null;
  const content = value.content;
  if (!isBoundedString(content, AI_TURN_LIMITS.historyCharacters)) return null;
  if (value.role === 'user') {
    return hasExactKeys(value, ['role', 'content']) ? { role: 'user', content } : null;
  }
  if (value.role === 'tool') {
    if (!hasExactKeys(value, ['role', 'content', 'toolCallId']) || !isId(value.toolCallId))
      return null;
    return { role: 'tool', toolCallId: value.toolCallId, content };
  }
  if (value.role !== 'assistant' || !hasKeysWithin(value, ['role', 'content'], ['toolCalls']))
    return null;
  if (value.toolCalls === undefined) return { role: 'assistant', content };
  if (
    !Array.isArray(value.toolCalls) ||
    value.toolCalls.length === 0 ||
    value.toolCalls.length > AI_TURN_LIMITS.toolCallsPerMessage
  )
    return null;
  const toolCalls: AiTurnToolCallRecord[] = [];
  for (const entry of value.toolCalls) {
    const call = parseToolCallRecord(entry);
    if (!call) return null;
    toolCalls.push(call);
  }
  return { role: 'assistant', content, toolCalls };
}

/** A transcript within the entry and size bounds, or null. */
export function parseAiTurnMessages(value: unknown): AiTurnMessage[] | null {
  if (!Array.isArray(value) || value.length > AI_TURN_LIMITS.historyEntries) return null;
  const messages: AiTurnMessage[] = [];
  let characters = 0;
  for (const entry of value) {
    const message = parseAiTurnMessage(entry);
    if (!message) return null;
    characters += message.content.length;
    if (message.role === 'assistant' && message.toolCalls) {
      for (const call of message.toolCalls) characters += call.arguments.length;
    }
    if (characters > AI_TURN_LIMITS.historyCharacters) return null;
    messages.push(message);
  }
  return messages;
}

export function parseAiTurnRequest(value: unknown): AiTurnRequest | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['instructions', 'history', 'input', 'tools'],
      ['model', 'context', 'limits', 'conversationId'],
    )
  )
    return null;
  if (
    value.model !== undefined &&
    !isBoundedString(value.model, AI_WIRE_LIMITS.identifierCharacters, 1)
  )
    return null;
  if (!isBoundedString(value.instructions, AI_TURN_LIMITS.instructionsCharacters)) return null;
  if (!isBoundedString(value.input, AI_TURN_LIMITS.inputCharacters, 1)) return null;
  if (
    value.context !== undefined &&
    !isBoundedString(value.context, AI_TURN_LIMITS.contextCharacters)
  )
    return null;
  const history = parseAiTurnMessages(value.history);
  if (!history) return null;
  if (!Array.isArray(value.tools) || value.tools.length > AI_TURN_LIMITS.tools) return null;
  const tools: AiTurnTool[] = [];
  const names = new Set<string>();
  for (const entry of value.tools) {
    const tool = parseAiTurnTool(entry);
    if (!tool || names.has(tool.name)) return null;
    names.add(tool.name);
    tools.push(tool);
  }
  let limits: AiTurnRequest['limits'];
  if (value.limits !== undefined) {
    if (
      !isRecord(value.limits) ||
      !hasKeysWithin(value.limits, [], ['maxToolCalls', 'maxOutputTokens'])
    )
      return null;
    const { maxToolCalls, maxOutputTokens } = value.limits;
    if (maxToolCalls !== undefined && !isCount(maxToolCalls, AI_TURN_LIMITS.maxToolCalls))
      return null;
    if (
      maxOutputTokens !== undefined &&
      !isCount(maxOutputTokens, AI_TURN_LIMITS.maxOutputTokens, 1)
    )
      return null;
    limits = {
      ...(maxToolCalls === undefined ? {} : { maxToolCalls: maxToolCalls as number }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens: maxOutputTokens as number }),
    };
  }
  if (
    value.conversationId !== undefined &&
    (typeof value.conversationId !== 'string' || !CONVERSATION_ID.test(value.conversationId))
  )
    return null;
  return {
    ...(value.model === undefined ? {} : { model: value.model as string }),
    instructions: value.instructions,
    history,
    input: value.input,
    ...(value.context === undefined ? {} : { context: value.context as string }),
    tools,
    ...(limits === undefined ? {} : { limits }),
    ...(value.conversationId === undefined
      ? {}
      : { conversationId: value.conversationId as string }),
  };
}

export function parseAiTurnToolCall(value: unknown): AiTurnToolCallPayload | null {
  if (!isRecord(value)) return null;
  if (
    !hasExactKeys(value, [
      'callId',
      'name',
      'arguments',
      'ordinal',
      'budgetCharacters',
      'contextWindow',
    ])
  )
    return null;
  if (!isId(value.callId) || typeof value.name !== 'string' || !TOOL_NAME.test(value.name))
    return null;
  if (!isRecord(value.arguments)) return null;
  const size = jsonCharacters(value.arguments);
  if (size === null || size > AI_TURN_LIMITS.argumentsCharacters) return null;
  if (!isCount(value.ordinal, AI_TURN_LIMITS.maxToolCalls + 1, 1)) return null;
  if (!isCount(value.budgetCharacters, AI_TURN_LIMITS.toolResultCharacters, 1)) return null;
  if (!isCount(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling, 1)) return null;
  return {
    callId: value.callId,
    name: value.name,
    arguments: value.arguments,
    ordinal: value.ordinal,
    budgetCharacters: value.budgetCharacters,
    contextWindow: value.contextWindow,
  };
}

export function parseAiTurnToolResult(value: unknown): AiTurnToolResult | null {
  if (!isRecord(value) || !hasKeysWithin(value, ['text'], ['isError', 'endTurn'])) return null;
  if (!isBoundedString(value.text, AI_TURN_LIMITS.toolResultCharacters)) return null;
  if (value.isError !== undefined && typeof value.isError !== 'boolean') return null;
  let endTurn: AiTurnToolResult['endTurn'];
  if (value.endTurn !== undefined) {
    if (typeof value.endTurn === 'boolean') endTurn = value.endTurn;
    else if (
      isRecord(value.endTurn) &&
      hasExactKeys(value.endTurn, ['text']) &&
      isBoundedString(value.endTurn.text, AI_TURN_LIMITS.endTextCharacters)
    )
      endTurn = { text: value.endTurn.text };
    else return null;
  }
  return {
    text: value.text,
    ...(value.isError === undefined ? {} : { isError: value.isError as boolean }),
    ...(endTurn === undefined ? {} : { endTurn }),
  };
}

export function parseAiTurnCompletion(value: unknown): AiTurnCompletion | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['text', 'model', 'finishReason', 'usage', 'append', 'complete']))
    return null;
  if (!isBoundedString(value.text, AI_WIRE_LIMITS.completionCharacters)) return null;
  if (!isBoundedString(value.model, AI_WIRE_LIMITS.identifierCharacters)) return null;
  if (typeof value.finishReason !== 'string' || !TURN_FINISH_REASONS.has(value.finishReason))
    return null;
  const usage = parseUsage(value.usage);
  if (usage === undefined) return null;
  const append = parseAiTurnMessages(value.append);
  if (!append || typeof value.complete !== 'boolean') return null;
  return {
    text: value.text,
    model: value.model,
    finishReason: value.finishReason as AiTurnFinishReason,
    usage,
    append,
    complete: value.complete,
  };
}

export function parseAiTurnEvent(value: unknown): AiTurnEvent | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  switch (value.kind) {
    case 'started': {
      if (
        !hasExactKeys(value, ['kind', 'contextWindow', 'maxOutputTokens', 'toolListing', 'history'])
      )
        return null;
      if (!isCount(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling, 1)) return null;
      if (
        value.maxOutputTokens !== null &&
        !isCount(value.maxOutputTokens, AI_TURN_LIMITS.maxOutputTokens, 1)
      )
        return null;
      if (typeof value.toolListing !== 'string' || !TOOL_LISTINGS.has(value.toolListing))
        return null;
      const history = value.history;
      if (!isRecord(history) || !hasExactKeys(history, ['kept', 'trimmed', 'condensed']))
        return null;
      const limit = AI_TURN_LIMITS.historyEntries;
      if (
        !isCount(history.kept, limit) ||
        !isCount(history.trimmed, limit) ||
        !isCount(history.condensed, limit)
      )
        return null;
      return {
        kind: 'started',
        contextWindow: value.contextWindow,
        maxOutputTokens: value.maxOutputTokens as number | null,
        toolListing: value.toolListing as 'full' | 'compact' | 'core',
        history: { kept: history.kept, trimmed: history.trimmed, condensed: history.condensed },
      };
    }
    case 'progress': {
      if (!hasExactKeys(value, ['kind', 'progress'])) return null;
      const progress = parseAiChatProgress(value.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return hasExactKeys(value, ['kind', 'text']) &&
        isBoundedString(value.text, AI_WIRE_LIMITS.deltaCharacters)
        ? { kind: 'delta', text: value.text }
        : null;
    case 'reasoning':
      return hasExactKeys(value, ['kind', 'text']) &&
        isBoundedString(value.text, AI_WIRE_LIMITS.deltaCharacters)
        ? { kind: 'reasoning', text: value.text }
        : null;
    case 'notice':
      return hasExactKeys(value, ['kind', 'message']) &&
        isBoundedString(value.message, AI_WIRE_LIMITS.messageCharacters)
        ? { kind: 'notice', message: value.message }
        : null;
    case 'tool-finished': {
      if (!hasExactKeys(value, ['kind', 'callId', 'name', 'isError', 'durationMs', 'truncated']))
        return null;
      if (!isId(value.callId) || !isBoundedString(value.name, 64, 1)) return null;
      if (typeof value.isError !== 'boolean' || typeof value.truncated !== 'boolean') return null;
      if (!isFiniteInRange(value.durationMs, 0, AI_TURN_LIMITS.durationMs)) return null;
      return {
        kind: 'tool-finished',
        callId: value.callId,
        name: value.name,
        isError: value.isError,
        durationMs: value.durationMs,
        truncated: value.truncated,
      };
    }
    case 'context':
      return hasExactKeys(value, ['kind', 'usedTokens', 'window']) &&
        isCount(value.usedTokens, Number.MAX_SAFE_INTEGER) &&
        isCount(value.window, AI_WIRE_LIMITS.contextWindowCeiling, 1)
        ? { kind: 'context', usedTokens: value.usedTokens, window: value.window }
        : null;
    case 'done': {
      if (!hasExactKeys(value, ['kind', 'completion'])) return null;
      const completion = parseAiTurnCompletion(value.completion);
      return completion ? { kind: 'done', completion } : null;
    }
    case 'error': {
      if (!hasKeysWithin(value, ['kind', 'error'], ['append'])) return null;
      const error = parseAiError(value.error);
      if (!error) return null;
      if (value.append === undefined) return { kind: 'error', error };
      const append = parseAiTurnMessages(value.append);
      return append ? { kind: 'error', error, append } : null;
    }
    default:
      return null;
  }
}
