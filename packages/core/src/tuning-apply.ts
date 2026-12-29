/**
 * Write a resolved tuning into a provider's request body.
 *
 * {@link applyTuning} writes a `ResolvedTuning` (see tuning-resolve.ts) into
 * a request body using a per-provider {@link TuningMap}. Fields a provider
 * doesn't support are silently dropped — the map's `null` entry signals
 * "drop". Shared by the daemon's providers and the portable runtime, so a
 * phone writes the same request fields the desktop does.
 */

import { fitsOpenAIStrictMode } from './openai-strict-schema.js';
import type { ProviderName } from './schemas/gezel.js';
import type { ResolvedTuning } from './tuning-resolve.js';

// ─────────────────────────────────────────────────────────────────────
// Per-provider mapping + applyTuning helper

/**
 * A {@link TuningMap} value: either a target key on the request body /
 * options dict (string), or `null` meaning "this provider doesn't support
 * this field — drop it." The flat key form covers 90% of the surface;
 * nested cases (DRY → three separate fields, structured output → a
 * compound object) carry their own writer functions.
 */
type SimpleMapEntry = { key: string };
type NestedMapEntry = { write: (target: Record<string, unknown>, value: unknown) => void };
type DroppedMapEntry = null;
export type TuningMapEntry = SimpleMapEntry | NestedMapEntry | DroppedMapEntry;

/**
 * Map a flat path inside `ResolvedTuning` to a write rule. Keys are dotted
 * paths (e.g. `'sampling.temperature'`). Absent paths in the map are
 * treated the same as `null` — silently dropped.
 */
export type TuningMap = Partial<Record<TuningPath, TuningMapEntry>>;

export type TuningPath =
  | 'sampling.temperature'
  | 'sampling.topP'
  | 'sampling.topK'
  | 'sampling.minP'
  | 'sampling.maxTokens'
  | 'sampling.seed'
  | 'sampling.repetitionPenalty'
  | 'sampling.repetitionContext'
  | 'sampling.frequencyPenalty'
  | 'sampling.presencePenalty'
  | 'sampling.dry'
  | 'sampling.xtc'
  | 'reasoning.effort'
  | 'reasoning.thinkingBudget'
  | 'reasoning.enableThinking'
  | 'reasoning.templateKwargs'
  | 'output.responseFormat'
  | 'output.jsonSchema'
  | 'output.grammar'
  | 'toolChoice';

function pluck(tuning: ResolvedTuning, path: TuningPath): unknown {
  switch (path) {
    case 'sampling.temperature':
      return tuning.sampling.temperature;
    case 'sampling.topP':
      return tuning.sampling.topP;
    case 'sampling.topK':
      return tuning.sampling.topK;
    case 'sampling.minP':
      return tuning.sampling.minP;
    case 'sampling.maxTokens':
      return tuning.sampling.maxTokens;
    case 'sampling.seed':
      return tuning.sampling.seed;
    case 'sampling.repetitionPenalty':
      return tuning.sampling.repetitionPenalty;
    case 'sampling.repetitionContext':
      return tuning.sampling.repetitionContext;
    case 'sampling.frequencyPenalty':
      return tuning.sampling.frequencyPenalty;
    case 'sampling.presencePenalty':
      return tuning.sampling.presencePenalty;
    case 'sampling.dry':
      return tuning.sampling.dry;
    case 'sampling.xtc':
      return tuning.sampling.xtc;
    case 'reasoning.effort':
      return tuning.reasoning.effort;
    case 'reasoning.thinkingBudget':
      return tuning.reasoning.thinkingBudget;
    case 'reasoning.enableThinking':
      return tuning.reasoning.enableThinking;
    case 'reasoning.templateKwargs':
      return tuning.reasoning.templateKwargs;
    case 'output.responseFormat':
      return tuning.output.responseFormat;
    case 'output.jsonSchema':
      return tuning.output.jsonSchema;
    case 'output.grammar':
      return tuning.output.grammar;
    case 'toolChoice':
      return tuning.toolChoice;
    default: {
      const _exhaustive: never = path;
      return _exhaustive;
    }
  }
}

/**
 * Walk a `ResolvedTuning` and write its set fields into `target` according
 * to the provider's mapping. Skips:
 *   - undefined values (not set anywhere in the resolution stack)
 *   - map entries that are `null` (provider doesn't support)
 *   - paths absent from the map (treated as unsupported)
 */
export function applyTuning(
  target: Record<string, unknown>,
  tuning: ResolvedTuning,
  map: TuningMap,
): void {
  const paths = Object.keys(map) as TuningPath[];
  for (const path of paths) {
    const entry = map[path];
    if (!entry) continue;
    const value = pluck(tuning, path);
    if (value === undefined) continue;
    if ('write' in entry) {
      entry.write(target, value);
    } else {
      target[entry.key] = value;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────
// Per-provider maps

/**
 * Map cloud effort tiers → Anthropic `thinking.budget_tokens`. Mirrors the
 * existing hand-rolled remap in providers/anthropic.ts.
 */
const ANTHROPIC_EFFORT_BUDGET: Record<'low' | 'medium' | 'high', number> = {
  low: 2048,
  medium: 8192,
  high: 24_576,
};

/**
 * Build a writer that sets `thinking.budget_tokens` (Anthropic shape).
 * Direct `thinkingBudget` wins over `effort`; this writer only fires for
 * `effort` so the two never both land.
 */
function writeAnthropicEffort(target: Record<string, unknown>, value: unknown): void {
  if (typeof value !== 'string') return;
  const budget = ANTHROPIC_EFFORT_BUDGET[value as 'low' | 'medium' | 'high'];
  if (budget === undefined) return;
  // Don't clobber a direct thinkingBudget if it was set first; the caller
  // writes `reasoning.thinkingBudget` BEFORE `reasoning.effort` in the
  // map, so this branch only fires when the direct budget was absent.
  if (target.thinking && typeof target.thinking === 'object' && target.thinking !== null) {
    const t = target.thinking as Record<string, unknown>;
    if (t.budget_tokens !== undefined) return;
    t.budget_tokens = budget;
    return;
  }
  target.thinking = { type: 'enabled', budget_tokens: budget };
}

function writeAnthropicThinkingBudget(target: Record<string, unknown>, value: unknown): void {
  if (typeof value !== 'number') return;
  target.thinking = { type: 'enabled', budget_tokens: value };
}

/**
 * Build a writer that sets a chat-template kwarg without clobbering
 * sibling kwargs the caller may have already set.
 */
function writeChatTemplateKwarg(name: string) {
  return (target: Record<string, unknown>, value: unknown): void => {
    const existing = target.chat_template_kwargs;
    if (existing && typeof existing === 'object' && existing !== null) {
      (existing as Record<string, unknown>)[name] = value;
    } else {
      target.chat_template_kwargs = { [name]: value };
    }
  };
}

/**
 * Merge a manifest-declared `reasoning.templateKwargs` record into the
 * request's `chat_template_kwargs`, one key at a time so it composes with
 * whatever `enableThinking` (and any per-turn override) already wrote
 * rather than replacing the whole object.
 */
function writeChatTemplateKwargs(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [name, kwarg] of Object.entries(value as Record<string, unknown>)) {
    if (kwarg === undefined) continue;
    writeChatTemplateKwarg(name)(target, kwarg);
  }
}

/** OpenAI-flavored `response_format` writer. */
function writeOpenAIResponseFormat(target: Record<string, unknown>, value: unknown): void {
  if (value === 'text') return; // Default; sending it is noise.
  if (value === 'json_object') {
    target.response_format = { type: 'json_object' };
  }
}

function writeOpenAIJsonSchema(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  target.response_format = {
    type: 'json_schema',
    json_schema: { name: 'response', strict: true, schema: value },
  };
}

/** The Responses API takes the format of its reply inside `text`. */
function writeOpenAITextFormat(target: Record<string, unknown>, value: unknown): void {
  // A schema, when also set, is the more specific ask: never replace it.
  if (value === 'json_object' && target.text === undefined) {
    target.text = { format: { type: 'json_object' } };
  }
}

function writeOpenAITextSchema(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  target.text = {
    format: {
      type: 'json_schema',
      name: 'response',
      strict: fitsOpenAIStrictMode(value),
      schema: value,
    },
  };
}

function writeLlamaCppResponseFormat(target: Record<string, unknown>, value: unknown): void {
  if (value === 'text') return;
  if (value === 'json_object') {
    target.response_format = { type: 'json_object' };
  }
}

function writeLlamaCppJsonSchema(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  target.json_schema = value;
}

function writeOllamaResponseFormat(target: Record<string, unknown>, value: unknown): void {
  if (value === 'text') return;
  if (value === 'json_object') {
    target.format = 'json';
  }
}

function writeOllamaJsonSchema(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  target.format = value;
}

function writeMlxResponseFormat(target: Record<string, unknown>, value: unknown): void {
  if (value === 'text') return;
  // A schema, when also set, is the more specific ask: never replace it.
  if (value === 'json_object' && target.response_format === undefined) {
    target.response_format = { type: 'json_object' };
  }
}

/**
 * The MLX sidecar enforces OpenAI's `json_schema` shape with an llguidance
 * JSON grammar (`providers/mlx/python/response_format.py`). This was mapped
 * to null, and the sidecar also lacked the field, so every structured-output
 * request on MLX — gezel's default engine on Apple silicon — came back as
 * unconstrained text with no error.
 */
function writeMlxJsonSchema(target: Record<string, unknown>, value: unknown): void {
  if (value === undefined || value === null) return;
  target.response_format = { type: 'json_schema', json_schema: { schema: value } };
}

function writeDrySplit(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const v = value as { multiplier?: number; base?: number; allowedLength?: number };
  if (v.multiplier !== undefined) target.dry_multiplier = v.multiplier;
  if (v.base !== undefined) target.dry_base = v.base;
  if (v.allowedLength !== undefined) target.dry_allowed_length = v.allowedLength;
}

function writeXtcSplit(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const v = value as { probability?: number; threshold?: number };
  if (v.probability !== undefined) target.xtc_probability = v.probability;
  if (v.threshold !== undefined) target.xtc_threshold = v.threshold;
}

/**
 * Ollama's API splits sampling into a nested `options` dict and keeps
 * `think` / `format` at the body root. We export two maps so the
 * provider can target each shape correctly.
 */
export const OLLAMA_OPTIONS_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': { key: 'min_p' },
  'sampling.maxTokens': { key: 'num_predict' },
  'sampling.seed': { key: 'seed' },
  'sampling.repetitionPenalty': { key: 'repeat_penalty' },
  'sampling.repetitionContext': { key: 'repeat_last_n' },
  'sampling.frequencyPenalty': { key: 'frequency_penalty' },
  'sampling.presencePenalty': { key: 'presence_penalty' },
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': null,
  'reasoning.thinkingBudget': null,
  'reasoning.enableThinking': null,
  'reasoning.templateKwargs': null,
  'output.responseFormat': null,
  'output.jsonSchema': null,
  'output.grammar': null,
  toolChoice: null,
};

export const OLLAMA_BODY_TUNING_MAP: TuningMap = {
  'sampling.temperature': null,
  'sampling.topP': null,
  'sampling.topK': null,
  'sampling.minP': null,
  'sampling.maxTokens': null,
  'sampling.seed': null,
  'sampling.repetitionPenalty': null,
  'sampling.repetitionContext': null,
  'sampling.frequencyPenalty': null,
  'sampling.presencePenalty': null,
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': null,
  'reasoning.thinkingBudget': null,
  'reasoning.enableThinking': { key: 'think' },
  'reasoning.templateKwargs': null,
  'output.responseFormat': { write: writeOllamaResponseFormat },
  'output.jsonSchema': { write: writeOllamaJsonSchema },
  'output.grammar': null,
  toolChoice: null,
};

/**
 * Back-compat alias — pre-split this was a single map. Equals
 * `OLLAMA_OPTIONS_TUNING_MAP` (the larger of the two). New callers
 * should use the specific options/body maps so they target the right
 * shape; this alias keeps existing tests + downstream importers
 * compiling without a coordinated rename.
 */
export const OLLAMA_TUNING_MAP: TuningMap = OLLAMA_OPTIONS_TUNING_MAP;

export const LLAMA_CPP_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': { key: 'min_p' },
  'sampling.maxTokens': { key: 'max_tokens' },
  'sampling.seed': { key: 'seed' },
  'sampling.repetitionPenalty': { key: 'repeat_penalty' },
  'sampling.repetitionContext': { key: 'repeat_last_n' },
  'sampling.frequencyPenalty': { key: 'frequency_penalty' },
  'sampling.presencePenalty': { key: 'presence_penalty' },
  'sampling.dry': { write: writeDrySplit },
  'sampling.xtc': { write: writeXtcSplit },
  'reasoning.effort': null,
  // The pinned llama-server supports request budgets, so profile and user
  // overrides must reach the wire even when gezels share one engine.
  // An absent budget leaves the launch default in effect; request -1 also
  // inherits that default, while 0 forces thinking to end immediately.
  // The shared tuning schema accepts only positive integer budgets.
  'reasoning.thinkingBudget': { key: 'reasoning_budget_tokens' },
  'reasoning.enableThinking': { write: writeChatTemplateKwarg('enable_thinking') },
  'reasoning.templateKwargs': { write: writeChatTemplateKwargs },
  'output.responseFormat': { write: writeLlamaCppResponseFormat },
  'output.jsonSchema': { write: writeLlamaCppJsonSchema },
  'output.grammar': { key: 'grammar' },
  toolChoice: { key: 'tool_choice' },
};

/**
 * OpenAI Chat Completions, as any OpenAI-compatible server takes it: only the
 * fields the public API defines. Reasoning effort is the top-level
 * `reasoning_effort` (the Responses API's nested `reasoning` is
 * {@link OPENAI_TUNING_MAP}). Samplers only llama.cpp, MLX or Ollama know stay
 * off, because a strict server rejects a field it does not define.
 */
export const OPENAI_CHAT_COMPLETIONS_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': null,
  'sampling.minP': null,
  'sampling.maxTokens': { key: 'max_tokens' },
  'sampling.seed': { key: 'seed' },
  'sampling.repetitionPenalty': null,
  'sampling.repetitionContext': null,
  'sampling.frequencyPenalty': { key: 'frequency_penalty' },
  'sampling.presencePenalty': { key: 'presence_penalty' },
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': { key: 'reasoning_effort' },
  'reasoning.thinkingBudget': null,
  'reasoning.enableThinking': null,
  'reasoning.templateKwargs': null,
  'output.responseFormat': { write: writeOpenAIResponseFormat },
  'output.jsonSchema': { write: writeOpenAIJsonSchema },
  'output.grammar': null,
  toolChoice: { key: 'tool_choice' },
};

/**
 * LM Studio's `/v1/chat/completions`: the public fields plus the samplers its
 * docs list (`top_k`, `repeat_penalty`) and `reasoning_effort` (0.4.8+).
 * `min_p` and `chat_template_kwargs` are not documented (the latter was
 * accepted and ignored on 0.4.15), so they stay off. Read from
 * lmstudio.ai/docs/developer/openai-compat 2026-12-06; not yet measured
 * against a running LM Studio.
 */
export const LM_STUDIO_TUNING_MAP: TuningMap = {
  ...OPENAI_CHAT_COMPLETIONS_TUNING_MAP,
  'sampling.topK': { key: 'top_k' },
  'sampling.repetitionPenalty': { key: 'repeat_penalty' },
};

/**
 * vLLM's `/v1/chat/completions` (ChatCompletionRequest, v0.34): the public
 * fields plus `top_k`, `min_p`, `repetition_penalty`, `chat_template_kwargs`
 * (thinking on or off and a template's own dials) and `thinking_token_budget`.
 * vLLM ignores fields it does not know, so an older server drops a newer one
 * quietly. Read from vLLM's source 2026-12-06; not yet measured against a
 * running vLLM.
 */
export const VLLM_TUNING_MAP: TuningMap = {
  ...OPENAI_CHAT_COMPLETIONS_TUNING_MAP,
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': { key: 'min_p' },
  'sampling.repetitionPenalty': { key: 'repetition_penalty' },
  'reasoning.thinkingBudget': { key: 'thinking_token_budget' },
  'reasoning.enableThinking': { write: writeChatTemplateKwarg('enable_thinking') },
  'reasoning.templateKwargs': { write: writeChatTemplateKwargs },
};

/**
 * OpenRouter's `/chat/completions`: the public fields plus the samplers its API
 * documents. Reasoning controls are written the way a local engine takes them
 * and turned into OpenRouter's one `reasoning` object by the provider, which
 * knows what the model supports (service `providers/openrouter/request.ts`).
 */
export const OPENROUTER_TUNING_MAP: TuningMap = {
  ...OPENAI_CHAT_COMPLETIONS_TUNING_MAP,
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': { key: 'min_p' },
  'sampling.repetitionPenalty': { key: 'repetition_penalty' },
  'reasoning.thinkingBudget': { key: 'reasoning_budget_tokens' },
  'reasoning.enableThinking': { write: writeChatTemplateKwarg('enable_thinking') },
};

export const MLX_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': { key: 'min_p' },
  'sampling.maxTokens': { key: 'max_tokens' },
  'sampling.seed': { key: 'seed' },
  'sampling.repetitionPenalty': { key: 'repetition_penalty' },
  'sampling.repetitionContext': { key: 'repetition_context_size' },
  'sampling.frequencyPenalty': null,
  'sampling.presencePenalty': null,
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': null,
  // Enforced by the sidecar's ThinkBudgetProcessor (llama parity with
  // `--reasoning-budget`). Dropping this was wild-caught twice: the
  // 2026-07 "qwen unbounded-thinking loops" finding, and 2026-08-05's
  // 44K-char/70-hesitation single think block against a 4,096 budget.
  'reasoning.thinkingBudget': { key: 'max_thinking_tokens' },
  'reasoning.enableThinking': { write: writeChatTemplateKwarg('enable_thinking') },
  'reasoning.templateKwargs': { write: writeChatTemplateKwargs },
  'output.responseFormat': { write: writeMlxResponseFormat },
  'output.jsonSchema': { write: writeMlxJsonSchema },
  'output.grammar': null,
  toolChoice: { key: 'tool_choice' },
};

export const ANTHROPIC_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': { key: 'top_k' },
  'sampling.minP': null,
  'sampling.maxTokens': { key: 'max_tokens' },
  'sampling.seed': null,
  'sampling.repetitionPenalty': null,
  'sampling.repetitionContext': null,
  'sampling.frequencyPenalty': null,
  'sampling.presencePenalty': null,
  'sampling.dry': null,
  'sampling.xtc': null,
  // thinkingBudget wins; effort writer skips if budget already set.
  'reasoning.thinkingBudget': { write: writeAnthropicThinkingBudget },
  'reasoning.effort': { write: writeAnthropicEffort },
  'reasoning.enableThinking': null,
  'reasoning.templateKwargs': null,
  'output.responseFormat': null,
  'output.jsonSchema': null,
  'output.grammar': null,
  toolChoice: { key: 'tool_choice' },
};

/**
 * OpenAI's Responses API, which refuses a field it does not define. It has no
 * `seed` or penalties, and Chat Completions' `max_tokens` and
 * `response_format` go by other names here. Every request that set one of
 * them failed until 2026-12, when this map still sent the old names.
 */
export const OPENAI_TUNING_MAP: TuningMap = {
  'sampling.temperature': { key: 'temperature' },
  'sampling.topP': { key: 'top_p' },
  'sampling.topK': null,
  'sampling.minP': null,
  'sampling.maxTokens': { key: 'max_output_tokens' },
  'sampling.seed': null,
  'sampling.repetitionPenalty': null,
  'sampling.repetitionContext': null,
  'sampling.frequencyPenalty': null,
  'sampling.presencePenalty': null,
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': {
    write: (target, value) => {
      if (typeof value !== 'string') return;
      target.reasoning = { effort: value };
    },
  },
  'reasoning.thinkingBudget': null,
  'reasoning.enableThinking': null,
  'reasoning.templateKwargs': null,
  'output.responseFormat': { write: writeOpenAITextFormat },
  'output.jsonSchema': { write: writeOpenAITextSchema },
  'output.grammar': null,
  toolChoice: { key: 'tool_choice' },
};

/**
 * Copilot intentionally drops nearly everything. The CLI doesn't accept
 * sampling at all; reasoning effort flows via a separate explicit
 * parameter handled outside the request body. Map is here for symmetry
 * and explicitness.
 */
export const COPILOT_TUNING_MAP: TuningMap = {
  'sampling.temperature': null,
  'sampling.topP': null,
  'sampling.topK': null,
  'sampling.minP': null,
  'sampling.maxTokens': null,
  'sampling.seed': null,
  'sampling.repetitionPenalty': null,
  'sampling.repetitionContext': null,
  'sampling.frequencyPenalty': null,
  'sampling.presencePenalty': null,
  'sampling.dry': null,
  'sampling.xtc': null,
  'reasoning.effort': null,
  'reasoning.thinkingBudget': null,
  'reasoning.enableThinking': null,
  'reasoning.templateKwargs': null,
  'output.responseFormat': null,
  'output.jsonSchema': null,
  'output.grammar': null,
  toolChoice: null,
};

/**
 * Convenience: pick the right map for a provider name. Cloud variants
 * (`anthropic-cli`, `codex-cli`) fall back to their parent provider's
 * map — the CLI surface doesn't accept sampling either way, but the
 * `tool_choice` and effort fields still apply when the provider supports
 * them via its own command-line flags.
 */
export function tuningMapFor(provider: ProviderName): TuningMap {
  switch (provider) {
    case 'ollama':
      return OLLAMA_TUNING_MAP;
    case 'llama-cpp':
      return LLAMA_CPP_TUNING_MAP;
    case 'mlx':
      return MLX_TUNING_MAP;
    case 'ds4':
      // ds4 (DwarfStar) serves its supported models over an OpenAI-compatible body with
      // the same sampling surface (temperature / top_p / max_tokens / tool_choice)
      // as llama-server, so it shares llama.cpp's tuning map.
      return LLAMA_CPP_TUNING_MAP;
    case 'anthropic':
    case 'anthropic-cli':
      return ANTHROPIC_TUNING_MAP;
    case 'openai':
    case 'codex-cli':
      return OPENAI_TUNING_MAP;
    case 'copilot':
      return COPILOT_TUNING_MAP;
    case 'apple-foundation-models':
    case 'android-mlkit':
      // Native system providers expose no daemon sampling surface.
      return {};
    case 'remote':
      // Remote inference applies its engine-specific tuning map on the SERVER
      // (Device B); A ships the ResolvedTuning verbatim on the wire and maps
      // nothing onto the request body locally. An empty map is the no-op.
      return {};
    case 'openai-compatible':
      // The public API's fields. A server's flavor can widen this (llama.cpp
      // takes its own samplers); its session reads the flavor's wire profile.
      return OPENAI_CHAT_COMPLETIONS_TUNING_MAP;
    case 'openrouter':
      return OPENROUTER_TUNING_MAP;
    default: {
      const _exhaustive: never = provider;
      return _exhaustive;
    }
  }
}
