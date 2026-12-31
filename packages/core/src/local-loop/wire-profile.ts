import {
  LLAMA_CPP_TUNING_MAP,
  OPENAI_CHAT_COMPLETIONS_TUNING_MAP,
  OPENROUTER_TUNING_MAP,
} from '../tuning-apply.js';
import type { TuningMap } from '../tuning-apply.js';

/**
 * What a `/chat/completions` server accepts and sends beyond the shared OpenAI
 * shape, as data. {@link LlamaCppSession} reads these fields and never a
 * server's name, so a new kind of server is a new profile, not a new branch.
 *
 * Sessions on Gezel's own engines (llama-server, ds4, the phone) pass none and
 * get {@link LLAMA_SERVER_WIRE_PROFILE}, which is exactly what they sent
 * before profiles existed (pinned by the service's wire-shapes golden). The
 * reasoning controls (thinking-off shape, effort shape, reasoning replay, the
 * usage chunk) stay separate session deps: ds4 sets them and profiles do not.
 */
export interface ChatWireProfile {
  /** For logs and diagnostics only. */
  id: string;
  /** Appended to the session's base URL for every chat request. */
  chatPath: string;
  /** How resolved tuning is written onto the request body. */
  tuningMap: TuningMap;
  /** Ask llama-server for its per-request `timings` block (decode and prefill rates). */
  requestTimings: boolean;
  /**
   * Send `cache_prompt: true` when no cache adapter supplies slot fields.
   * llama-server reuses a slot's prefix with it; other servers cache on their own.
   */
  promptCacheDefault: boolean;
  /** Stream delta fields that carry private reasoning, read in this order. */
  reasoningFields: readonly ReasoningDeltaField[];
  /** Read `usage.prompt_tokens_details.cached_tokens` when no `timings` block carries a count. */
  standardCachedTokens: boolean;
  /**
   * Top-level body fields a request may carry. Everything else a request
   * builder wrote (a llama.cpp sampler, `chat_template_kwargs`, a slot id) is
   * dropped where the body is serialized, so no helper needs its own gate.
   * Absent: no filter.
   */
  allowedBodyKeys?: ReadonlySet<string>;
  /**
   * Keep each reply's `reasoning_details` and send them back unchanged for as
   * long as this session's transcript lives. Dropping them at the end of a
   * turn would rewrite the prefix the model has cached.
   */
  replayReasoningDetails?: boolean;
  /**
   * Every request is paid for, so a turn reports the tokens and the cost of
   * all its tool rounds. Absent: usage is the last request's, which is what a
   * local engine's context meter needs.
   */
  billedUsage?: boolean;
}

export type ReasoningDeltaField = 'reasoning_content' | 'reasoning';

/** llama-server, ds4-server and the phone's engine: what every session sent before profiles. */
export const LLAMA_SERVER_WIRE_PROFILE: ChatWireProfile = Object.freeze({
  id: 'llama-server',
  chatPath: '/v1/chat/completions',
  tuningMap: LLAMA_CPP_TUNING_MAP,
  requestTimings: true,
  promptCacheDefault: true,
  reasoningFields: Object.freeze(['reasoning_content'] as const),
  standardCachedTokens: false,
});

/** Fields the public OpenAI Chat Completions API defines for a request. */
export const OPENAI_CHAT_COMPLETIONS_BODY_KEYS: ReadonlySet<string> = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'temperature',
  'top_p',
  'max_tokens',
  'max_completion_tokens',
  'seed',
  'stop',
  'frequency_penalty',
  'presence_penalty',
  'response_format',
  'reasoning_effort',
]);

/**
 * Any OpenAI-compatible server, assuming nothing beyond the public API. The
 * session's base URL is the API root a person pastes (`http://host:1234/v1`),
 * so the chat path has no `/v1` of its own.
 */
export const OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE: ChatWireProfile = Object.freeze({
  id: 'openai',
  chatPath: '/chat/completions',
  tuningMap: OPENAI_CHAT_COMPLETIONS_TUNING_MAP,
  requestTimings: false,
  promptCacheDefault: false,
  reasoningFields: Object.freeze(['reasoning_content', 'reasoning'] as const),
  standardCachedTokens: true,
  allowedBodyKeys: OPENAI_CHAT_COMPLETIONS_BODY_KEYS,
});

/** Fields OpenRouter documents beyond the public ones. */
export const OPENROUTER_BODY_KEYS: ReadonlySet<string> = new Set([
  ...[...OPENAI_CHAT_COMPLETIONS_BODY_KEYS].filter((key) => key !== 'reasoning_effort'),
  'top_k',
  'min_p',
  'top_a',
  'repetition_penalty',
  'reasoning',
  'provider',
  'models',
  'session_id',
  'cache_control',
]);

/** OpenRouter, whose base URL already ends in `/api/v1`. */
export const OPENROUTER_WIRE_PROFILE: ChatWireProfile = Object.freeze({
  id: 'openrouter',
  chatPath: '/chat/completions',
  tuningMap: OPENROUTER_TUNING_MAP,
  requestTimings: false,
  promptCacheDefault: false,
  reasoningFields: Object.freeze(['reasoning', 'reasoning_content'] as const),
  standardCachedTokens: true,
  allowedBodyKeys: OPENROUTER_BODY_KEYS,
  replayReasoningDetails: true,
  billedUsage: true,
});

/** The request body as it goes on the wire: only the fields the profile allows. */
export function applyWireProfileBodyFilter(
  body: Record<string, unknown>,
  profile: ChatWireProfile,
): Record<string, unknown> {
  const allowed = profile.allowedBodyKeys;
  if (!allowed) return body;
  let dropped = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (allowed.has(key)) out[key] = value;
    else dropped = true;
  }
  return dropped ? out : body;
}

/** The first non-empty reasoning chunk among the profile's fields, or null. */
export function reasoningDeltaOf(
  delta: Partial<Record<ReasoningDeltaField, string | null | undefined>> | undefined,
  profile: ChatWireProfile,
): string | null {
  if (!delta) return null;
  for (const field of profile.reasoningFields) {
    const value = delta[field];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  // Keep the pre-profile contract for llama-server: an empty string is
  // returned as-is, so callers see the same "present but empty" chunk.
  const first = delta[profile.reasoningFields[0]!];
  return first ?? null;
}
