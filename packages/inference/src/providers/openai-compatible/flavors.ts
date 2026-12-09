/**
 * Kinds of OpenAI-compatible server, as data. Each entry is the wire profile
 * its chat requests use plus what Test and the model listing can learn from
 * it. A new kind of server is a new entry here with a fixture of a real reply
 * (`__fixtures__/<flavor>/`), never a branch in the session.
 *
 * Where each entry's facts come from is stated on it: measured against a
 * running server, or read from the project's docs and source and not yet
 * measured.
 */
import { LM_STUDIO_TUNING_MAP, type ModelServerFlavor, VLLM_TUNING_MAP } from '@bendyline/gezel';
import {
  type ChatWireProfile,
  LLAMA_SERVER_WIRE_PROFILE,
  OPENAI_CHAT_COMPLETIONS_BODY_KEYS,
  OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
} from '@bendyline/gezel/local-loop';

/**
 * An endpoint on the server's origin (not under the API root) that reports
 * the context window each loaded model runs with, when the OpenAI model list
 * does not. Tried in order; the first that answers is used.
 */
export interface ContextListing {
  path: string;
  /** Model id (as the OpenAI model list names it) to its loaded window. */
  parse(body: unknown): Map<string, number>;
}

export interface ModelServerFlavorEntry {
  flavor: ModelServerFlavor;
  /** What Settings calls it. */
  label: string;
  wire: ChatWireProfile;
  /** A gateway to hosted models: never counts as on this computer. */
  gateway: boolean;
  /**
   * Whether the server refuses an oversized prompt before processing it, so
   * Test may find the context size by sending one. Never true for a server
   * that could process, and bill, a prompt that size, or quietly trim it.
   */
  refusesOversizedPrompt: boolean;
  /** The context window a `/models` entry reports, when this kind of server reports one. */
  contextWindowOf(entry: Record<string, unknown>): number | undefined;
  contextListings?: readonly ContextListing[];
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** vLLM lists `max_model_len` on each model; other servers sometimes reuse the name. */
function maxModelLen(entry: Record<string, unknown>): number | undefined {
  return positiveInt(entry.max_model_len);
}

/**
 * llama.cpp's server, directly or behind a gateway: takes its own samplers,
 * `cache_prompt` and `timings_per_token`, under the API root the person gave.
 * Measured 2026-12-06 against a gateway in front of llama-server b12973.
 */
const LLAMA_CPP_SERVER_WIRE: ChatWireProfile = Object.freeze({
  ...LLAMA_SERVER_WIRE_PROFILE,
  id: 'llama-cpp-server',
  chatPath: '/chat/completions',
  standardCachedTokens: true,
});

/**
 * LM Studio: the public fields plus `top_k` and `repeat_penalty`. Reasoning
 * arrives as `reasoning_content` (on by default since 0.4.7) or, for gpt-oss
 * since 0.3.23, `reasoning`. Read from lmstudio.ai/docs and its changelog
 * 2026-12-06; not yet measured against a running LM Studio.
 */
const LM_STUDIO_WIRE: ChatWireProfile = Object.freeze({
  ...OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
  id: 'lm-studio',
  tuningMap: LM_STUDIO_TUNING_MAP,
  allowedBodyKeys: new Set([...OPENAI_CHAT_COMPLETIONS_BODY_KEYS, 'top_k', 'repeat_penalty']),
});

/**
 * vLLM: the public fields plus `top_k`, `min_p`, `repetition_penalty`,
 * `chat_template_kwargs` and `thinking_token_budget`. Reasoning is `reasoning`
 * (v0.11.1+; only that since v0.16.0), `reasoning_content` before. Read from
 * vLLM v0.34.0's source 2026-12-06; not yet measured against a running vLLM.
 */
const VLLM_WIRE: ChatWireProfile = Object.freeze({
  ...OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
  id: 'vllm',
  tuningMap: VLLM_TUNING_MAP,
  allowedBodyKeys: new Set([
    ...OPENAI_CHAT_COMPLETIONS_BODY_KEYS,
    'top_k',
    'min_p',
    'repetition_penalty',
    'chat_template_kwargs',
    'thinking_token_budget',
  ]),
});

/**
 * LM Studio 0.4+'s native list: `{ models: [{ key, loaded_instances: [{ id,
 * config: { context_length } }] }] }`. A model with no loaded instance has no
 * window yet.
 */
const LM_STUDIO_V1_MODELS: ContextListing = {
  path: '/api/v1/models',
  parse(body) {
    const out = new Map<string, number>();
    const models = record(body)?.models;
    if (!Array.isArray(models)) return out;
    for (const model of models) {
      const entry = record(model);
      const instances = Array.isArray(entry?.loaded_instances) ? entry.loaded_instances : [];
      for (const instance of instances) {
        const loaded = record(instance);
        const window = positiveInt(record(loaded?.config)?.context_length);
        if (!window) continue;
        if (typeof loaded?.id === 'string') out.set(loaded.id, window);
        if (typeof entry?.key === 'string' && !out.has(entry.key)) out.set(entry.key, window);
      }
    }
    return out;
  },
};

/**
 * LM Studio 0.3.6+'s beta list: `{ data: [{ id, state, max_context_length,
 * loaded_context_length }] }`. Only `loaded_context_length` is the window the
 * model runs with (`max_context_length` is what it could take); it is not in
 * the docs but real servers send it.
 */
const LM_STUDIO_V0_MODELS: ContextListing = {
  path: '/api/v0/models',
  parse(body) {
    const out = new Map<string, number>();
    const data = record(body)?.data;
    if (!Array.isArray(data)) return out;
    for (const model of data) {
      const entry = record(model);
      const window = positiveInt(entry?.loaded_context_length);
      if (window && typeof entry?.id === 'string') out.set(entry.id, window);
    }
    return out;
  },
};

export const MODEL_SERVER_FLAVORS: Readonly<Record<ModelServerFlavor, ModelServerFlavorEntry>> =
  Object.freeze({
    generic: {
      flavor: 'generic',
      label: 'Any OpenAI-compatible server',
      wire: OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
      gateway: false,
      refusesOversizedPrompt: false,
      contextWindowOf: maxModelLen,
    },
    'llama-cpp': {
      flavor: 'llama-cpp',
      label: 'llama.cpp server',
      wire: LLAMA_CPP_SERVER_WIRE,
      gateway: false,
      // llama-server tokenizes and compares with the slot's window first:
      // a 150,016-token prompt came back refused in 360 ms (2026-12-06).
      refusesOversizedPrompt: true,
      contextWindowOf: () => undefined,
    },
    'lm-studio': {
      flavor: 'lm-studio',
      label: 'LM Studio',
      wire: LM_STUDIO_WIRE,
      gateway: false,
      // Its default overflow policy trims the middle of a long prompt
      // (`truncateMiddle`), so an oversized prompt says nothing about the window.
      refusesOversizedPrompt: false,
      contextWindowOf: () => undefined,
      contextListings: [LM_STUDIO_V1_MODELS, LM_STUDIO_V0_MODELS],
    },
    vllm: {
      flavor: 'vllm',
      label: 'vLLM',
      wire: VLLM_WIRE,
      gateway: false,
      // Checked while the prompt is prepared, before any generation, and
      // returned as a 400 even on a streamed request.
      refusesOversizedPrompt: true,
      contextWindowOf: maxModelLen,
    },
  });

/**
 * Whether a `/models` entry says the model takes images: true or false when
 * it lists `architecture.input_modalities`, undefined when it says nothing.
 * Read for every kind of server, because the field means the same wherever it
 * appears. Measured against llama-server b12977, which lists `["text"]` for a
 * model started without its vision projector and adds `"image"` with one.
 */
export function listedImageInput(entry: Record<string, unknown>): boolean | undefined {
  const inputs = record(entry.architecture)?.input_modalities;
  if (!Array.isArray(inputs)) return undefined;
  return inputs.includes('image');
}

export function modelServerFlavor(flavor: ModelServerFlavor | undefined): ModelServerFlavorEntry {
  return MODEL_SERVER_FLAVORS[flavor ?? 'generic'] ?? MODEL_SERVER_FLAVORS.generic;
}

/** What a server's replies showed, for suggesting a flavor. */
export interface ModelServerEvidence {
  /** `owned_by` values from `/models`. */
  ownedBy?: readonly string[];
  /** Whether any `/models` entry carried `max_model_len`. */
  maxModelLen?: boolean;
  /** `system_fingerprint` of a chat reply. */
  systemFingerprint?: string;
  /** Whether a chat reply's usage carried llama.cpp's `timings`. */
  llamaTimings?: boolean;
}

/** The flavor the evidence points to, or undefined when it points nowhere. */
export function suggestModelServerFlavor(
  evidence: ModelServerEvidence,
): ModelServerFlavor | undefined {
  if (evidence.llamaTimings) return 'llama-cpp';
  if (evidence.systemFingerprint && /^b\d+-[0-9a-f]+$/i.test(evidence.systemFingerprint)) {
    return 'llama-cpp';
  }
  const owners = (evidence.ownedBy ?? []).map((o) => o.toLowerCase());
  if (owners.includes('llamacpp')) return 'llama-cpp';
  if (owners.includes('vllm') || evidence.maxModelLen) return 'vllm';
  // LM Studio's OpenAI model list names every model's owner this way.
  if (owners.includes('organization_owner')) return 'lm-studio';
  return undefined;
}
