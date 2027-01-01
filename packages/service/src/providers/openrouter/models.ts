/** OpenRouter's model list, reduced to what Gezel asks of it. */
import type { ModelInfo } from '@bendyline/gezel-inference/internal/providers/types';

/**
 * Longest conversation Gezel sends, in tokens. Most of these models take a
 * million, but every tool round pays for the whole conversation again, and
 * some charge double past 272,000. Longer ones are summarized first.
 */
export const OPENROUTER_WORKING_WINDOW = 256_000;
/** Assumed until the list has been read, or for a model it does not name. */
const UNKNOWN_CONTEXT_WINDOW = 128_000;

/** Any model with no charge, chosen by OpenRouter request by request. */
export const OPENROUTER_FREE_ROUTER = 'openrouter/free';

/**
 * Paid models suggested first. The Claude and GPT ones are what Gezel already
 * runs on those companies' own APIs; the open ones are in its model catalog.
 * Ids checked against OpenRouter's list 2026-12-29. The first is the default.
 */
export const RECOMMENDED_PAID_MODELS: readonly string[] = [
  'anthropic/claude-sonnet-5.5',
  'anthropic/claude-opus-5.5',
  'openai/gpt-6.1-sol',
  'z-ai/glm-5.3',
  'qwen/qwen3.8-27b',
];

/** Free models suggested first; the first one OpenRouter still offers is the default. */
export const RECOMMENDED_FREE_MODELS: readonly string[] = [
  'z-ai/glm-5.3:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'google/gemma-4-31b-it:free',
  OPENROUTER_FREE_ROUTER,
];

/**
 * Free models served only by companies that train on what they receive, so
 * they refuse everyone who has not allowed that (checked 2027-01-01).
 */
const NEEDS_TRAINING_ALLOWED: ReadonlySet<string> = new Set([
  'nvidia/nemotron-3-ultra-550b-a55b:free',
]);

export interface OpenRouterModel {
  id: string;
  name: string;
  description?: string;
  created: number;
  contextWindow: number;
  maxOutputTokens?: number;
  inputs: ReadonlySet<string>;
  outputs: ReadonlySet<string>;
  /** Request fields the model takes; empty when the list did not say. */
  parameters: ReadonlySet<string>;
  /** US dollars per token; null for a router, whose price depends on what it picks. */
  price: { input: number; output: number } | null;
  free: boolean;
  reasoning: {
    mandatory: boolean;
    efforts: readonly string[];
    defaultEffort?: string;
    takesTokenBudget: boolean;
  } | null;
  retiresAt?: string;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseOpenRouterModel(raw: unknown): OpenRouterModel | null {
  const entry = record(raw);
  if (typeof entry.id !== 'string' || entry.id.length === 0) return null;
  const architecture = record(entry.architecture);
  const pricing = record(entry.pricing);
  const top = record(entry.top_provider);
  const input = Number(pricing.prompt);
  const output = Number(pricing.completion);
  const priced = Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0;
  // The model's own window can exceed what any company serving it accepts.
  const windows = [positive(entry.context_length), positive(top.context_length)].filter(
    (n): n is number => n !== undefined,
  );
  const reasoning = entry.reasoning ? record(entry.reasoning) : null;
  const maxOutputTokens = positive(top.max_completion_tokens);
  return {
    id: entry.id,
    name: typeof entry.name === 'string' ? entry.name : entry.id,
    ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
    created: positive(entry.created) ?? 0,
    contextWindow: windows.length > 0 ? Math.min(...windows) : UNKNOWN_CONTEXT_WINDOW,
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    inputs: new Set(strings(architecture.input_modalities)),
    outputs: new Set(strings(architecture.output_modalities)),
    parameters: new Set(strings(entry.supported_parameters)),
    price: priced ? { input, output } : null,
    free: priced && input === 0 && output === 0,
    reasoning: reasoning
      ? {
          mandatory: reasoning.mandatory === true,
          efforts: strings(reasoning.supported_efforts),
          ...(typeof reasoning.default_effort === 'string'
            ? { defaultEffort: reasoning.default_effort }
            : {}),
          takesTokenBudget: reasoning.supports_max_tokens === true,
        }
      : null,
    ...(typeof entry.expiration_date === 'string'
      ? { retiresAt: entry.expiration_date.slice(0, 10) }
      : {}),
  };
}

/** `:batch` answers hours later, so it can never hold a conversation. */
export function canRunACrew(model: OpenRouterModel): boolean {
  return model.outputs.has('text') && model.parameters.has('tools') && !model.id.endsWith(':batch');
}

export function workingWindow(model: OpenRouterModel | undefined): number {
  return Math.min(model?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW, OPENROUTER_WORKING_WINDOW);
}

export function isFreeOpenRouterModel(modelId: string | undefined): boolean {
  return modelId !== undefined && (modelId.endsWith(':free') || modelId === OPENROUTER_FREE_ROUTER);
}

/** The first suggestion the list still offers, or the best guess before it has been read. */
export function defaultOpenRouterModel(
  start: 'free' | 'credits' | undefined,
  models: ReadonlyMap<string, OpenRouterModel>,
  mayTrain = false,
): string {
  const wanted = start === 'free' ? RECOMMENDED_FREE_MODELS : RECOMMENDED_PAID_MODELS;
  return (
    wanted.find((id) => models.has(id) && (mayTrain || !NEEDS_TRAINING_ALLOWED.has(id))) ??
    (start === 'free' ? OPENROUTER_FREE_ROUTER : wanted[0]!)
  );
}

const perMillion = (perToken: number): number => Math.round(perToken * 1e6 * 10_000) / 10_000;

/** OpenRouter names a model "Maker: Model". */
function splitName(model: OpenRouterModel): { maker: string; name: string } {
  const at = model.name.indexOf(': ');
  if (at > 0) return { maker: model.name.slice(0, at), name: model.name.slice(at + 2) };
  return { maker: 'OpenRouter', name: model.name };
}

export function openRouterModelInfo(model: OpenRouterModel, recommended: boolean): ModelInfo {
  const { maker, name } = splitName(model);
  return {
    id: model.id,
    name,
    group: recommended ? 'Recommended' : maker,
    ...(recommended ? { recommended: true, description: maker } : {}),
    contextWindow: workingWindow(model),
    supportsTools: model.parameters.has('tools'),
    structuredOutput: model.parameters.has('structured_outputs'),
    supportsReasoning: model.reasoning !== null,
    ...(model.reasoning?.efforts.length ? { reasoningEfforts: [...model.reasoning.efforts] } : {}),
    ...(model.reasoning?.defaultEffort
      ? { defaultReasoningEffort: model.reasoning.defaultEffort }
      : {}),
    supportsImages: model.inputs.has('image'),
    ...(model.price
      ? {
          pricing: {
            inputPerMillion: perMillion(model.price.input),
            outputPerMillion: perMillion(model.price.output),
          },
        }
      : {}),
    ...(model.free ? { free: true } : {}),
    ...(model.retiresAt ? { retiresAt: model.retiresAt } : {}),
  };
}

/** The list a picker shows: suggestions first, then every maker's models, newest first. */
export function openRouterModelInfos(models: Iterable<OpenRouterModel>): ModelInfo[] {
  const usable = new Map([...models].filter(canRunACrew).map((model) => [model.id, model]));
  const recommended = [...RECOMMENDED_PAID_MODELS, ...RECOMMENDED_FREE_MODELS].flatMap((id) => {
    const model = usable.get(id);
    return model ? [model] : [];
  });
  const suggested = new Set(recommended.map((model) => model.id));
  const rest = [...usable.values()]
    .filter((model) => !suggested.has(model.id))
    .sort(
      (a, b) =>
        splitName(a).maker.localeCompare(splitName(b).maker, 'en') ||
        b.created - a.created ||
        a.id.localeCompare(b.id, 'en'),
    );
  return [
    ...recommended.map((model) => openRouterModelInfo(model, true)),
    ...rest.map((model) => openRouterModelInfo(model, false)),
  ];
}
