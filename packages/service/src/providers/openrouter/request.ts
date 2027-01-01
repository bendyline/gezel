/**
 * The last change to a chat request before it goes to OpenRouter: say how the
 * model should think in OpenRouter's one field for it, drop what this model
 * does not take, and state the person's privacy choices.
 *
 * Trimming comes first because of `require_parameters`. Without that flag a
 * company that cannot do tool calling may serve the request and quietly ignore
 * the tools; with it, one stray field would leave nobody able to serve it.
 */
import {
  type GezelConfig,
  type OpenRouterConfig,
  clampReasoningEffort,
  resolveSecurityPolicy,
} from '@bendyline/gezel';
import { OpenRouterRequestError } from './errors.js';
import { type OpenRouterModel, isFreeOpenRouterModel } from './models.js';

/** Request fields OpenRouter's list says a model takes or does not. */
const LISTED_FIELDS: readonly string[] = [
  'temperature',
  'top_p',
  'top_k',
  'top_a',
  'min_p',
  'frequency_penalty',
  'presence_penalty',
  'repetition_penalty',
  'seed',
  'stop',
  'tool_choice',
  'parallel_tool_calls',
  'reasoning',
];

export interface OpenRouterRequestContext {
  /** Undefined when the list has not been read or does not name the model. */
  model: OpenRouterModel | undefined;
  /** The person's reasoning effort for this session. */
  effort?: string | undefined;
  /** Keeps a conversation on one company's servers, where its prefix is cached. */
  sessionKey: string;
  privacy: OpenRouterConfig | undefined;
}

/** Throws when the person's security level keeps everything on this computer. */
export function assertOpenRouterAllowed(config: GezelConfig): void {
  if (resolveSecurityPolicy(config).allowExternalChat) return;
  throw new OpenRouterRequestError(
    'blocked',
    'Your security level keeps everything on this computer, so OpenRouter is off. Change it in Settings → Security & compliance.',
  );
}

/** Which companies may serve a request, from the person's privacy choices. */
export function openRouterPrivacy(
  modelId: string,
  privacy: OpenRouterConfig | undefined,
): Record<string, unknown> {
  const mayTrain = privacy?.allowTrainingOnFreeModels === true && isFreeOpenRouterModel(modelId);
  return {
    data_collection: mayTrain ? 'allow' : 'deny',
    ...(privacy?.zeroDataRetention ? { zdr: true } : {}),
  };
}

const WEAKEST_FIRST = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function reasoningFor(
  body: Record<string, unknown>,
  ctx: OpenRouterRequestContext,
): Record<string, unknown> | undefined {
  const reasoning = ctx.model?.reasoning;
  if (!reasoning) return undefined;
  const kwargs = body.chat_template_kwargs as { enable_thinking?: unknown } | undefined;
  if (kwargs?.enable_thinking === false) {
    if (!reasoning.mandatory) {
      return reasoning.efforts.length === 0 || reasoning.efforts.includes('none')
        ? { effort: 'none' }
        : { enabled: false };
    }
    const weakest = WEAKEST_FIRST.find((effort) => reasoning.efforts.includes(effort));
    return weakest ? { effort: weakest } : undefined;
  }
  const asked =
    ctx.effort ?? (typeof body.reasoning_effort === 'string' ? body.reasoning_effort : undefined);
  const effort = clampReasoningEffort(asked, reasoning.efforts);
  if (effort) return { effort };
  const budget = body.reasoning_budget_tokens;
  if (reasoning.takesTokenBudget && typeof budget === 'number' && budget > 0) {
    return { max_tokens: budget };
  }
  return undefined;
}

const CACHE_HERE = { type: 'ephemeral' } as const;

/**
 * Claude caches a prompt only where it is asked to. The request-wide mark
 * covers a conversation up to its last message, so the next conversation finds
 * nothing. A mark on the system prompt, which the tools come before, lets every
 * conversation with the same gezel reuse both.
 */
function cacheSystemPrompt(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  const [system, ...rest] = messages as Array<{ role?: unknown; content?: unknown }>;
  if (system?.role !== 'system' || typeof system.content !== 'string' || !system.content) {
    return messages;
  }
  const content = [{ type: 'text', text: system.content, cache_control: CACHE_HERE }];
  return [{ ...system, content }, ...rest];
}

export function prepareOpenRouterBody(
  body: Record<string, unknown>,
  ctx: OpenRouterRequestContext,
): Record<string, unknown> {
  const modelId = String(body.model);
  const next: Record<string, unknown> = { ...body };
  const reasoning = reasoningFor(body, ctx);
  if (reasoning) next.reasoning = reasoning;

  const listed = ctx.model && ctx.model.parameters.size > 0 ? ctx.model.parameters : undefined;
  const hasTools = Array.isArray(next.tools) && next.tools.length > 0;
  if (listed) {
    if (hasTools && !listed.has('tools')) {
      throw new OpenRouterRequestError(
        'not_supported',
        `"${modelId}" can't use tools through OpenRouter, and Gezel's crew needs them. Pick another model.`,
      );
    }
    for (const field of LISTED_FIELDS) if (!listed.has(field)) delete next[field];
    const format = (next.response_format as { type?: unknown } | undefined)?.type;
    if (
      format === 'json_schema' ? !listed.has('structured_outputs') : !listed.has('response_format')
    ) {
      delete next.response_format;
    }
    if (!listed.has('max_tokens') && next.max_tokens !== undefined) {
      if (listed.has('max_completion_tokens')) next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
    }
  }
  if (!hasTools) {
    delete next.tool_choice;
    delete next.parallel_tool_calls;
  }
  const ceiling = ctx.model?.maxOutputTokens;
  for (const field of ['max_tokens', 'max_completion_tokens']) {
    const value = next[field];
    if (ceiling && typeof value === 'number' && value > ceiling) next[field] = ceiling;
  }

  next.provider = {
    ...openRouterPrivacy(modelId, ctx.privacy),
    ...(listed || hasTools ? { require_parameters: true } : {}),
  };
  next.session_id = ctx.sessionKey;
  // The other companies cache on their own.
  if (/^~?anthropic\//.test(modelId)) {
    next.cache_control = CACHE_HERE;
    next.messages = cacheSystemPrompt(next.messages);
  }
  return next;
}
