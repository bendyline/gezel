/**
 * OpenRouter's failures in words a person can act on. Each message says what
 * happened and what to do next; none carries the key or the prompt.
 */
import type { OpenRouterErrorKind } from '@bendyline/gezel';

export class OpenRouterRequestError extends Error {
  readonly isActionable = true;
  constructor(
    readonly kind: OpenRouterErrorKind,
    message: string,
    readonly details: {
      status?: number;
      /** How long OpenRouter asked us to wait. */
      retryAfterMs?: number;
      /** When a used-up allowance starts over. */
      resetsAt?: Date;
    } = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'OpenRouterRequestError';
  }
}

/**
 * Failures no retry can get past: money or permission ran out. A task that
 * hits one pauses at once instead of spending its retries on it.
 */
const NEEDS_THE_PERSON: ReadonlySet<OpenRouterErrorKind> = new Set([
  'key_refused',
  'out_of_credit',
  'key_limit',
  'free_limit',
  'blocked',
  'not_supported',
]);

export function openRouterErrorNeedsPerson(err: unknown): boolean {
  return err instanceof OpenRouterRequestError && NEEDS_THE_PERSON.has(err.kind);
}

interface ErrorBody {
  message: string;
  code?: number;
  metadata: Record<string, unknown>;
}

/** The error object of a JSON error body or a mid-stream error frame. */
export function parseOpenRouterErrorBody(body: unknown): ErrorBody {
  let value = body;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { message: '', metadata: {} };
    }
  }
  const error = (value as { error?: unknown } | null)?.error;
  if (typeof error === 'string') return { message: error, metadata: {} };
  if (typeof error !== 'object' || error === null) return { message: '', metadata: {} };
  const { message, code, metadata } = error as Record<string, unknown>;
  return {
    message: typeof message === 'string' ? message : '',
    ...(typeof code === 'number' ? { code } : {}),
    metadata:
      typeof metadata === 'object' && metadata !== null
        ? (metadata as Record<string, unknown>)
        : {},
  };
}

const MAX_QUOTED_CHARS = 240;

function quoted(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  return clean.length > MAX_QUOTED_CHARS ? `${clean.slice(0, MAX_QUOTED_CHARS)}…` : clean;
}

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const raw = headers?.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function resetTime(
  headers: Headers | undefined,
  metadata: Record<string, unknown>,
): Date | undefined {
  const nested = metadata.headers as Record<string, unknown> | undefined;
  const epoch = Number(headers?.get('x-ratelimit-reset') ?? nested?.['X-RateLimit-Reset']);
  if (Number.isFinite(epoch) && epoch > 0) return new Date(epoch);
  const iso = typeof metadata.resets_at === 'string' ? Date.parse(metadata.resets_at) : Number.NaN;
  return Number.isNaN(iso) ? undefined : new Date(iso);
}

/** "at 7:00 PM", or with the day when it is not today. In this computer's own time zone. */
export function describeResetTime(at: Date, now: Date = new Date()): string {
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return `at ${time}`;
  const day = at.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  return `on ${day} at ${time}`;
}

function keyLimitMessage(resetsAt: Date | undefined): string {
  return `Your OpenRouter key has reached its spending limit${resetsAt ? `, which starts over ${describeResetTime(resetsAt)}` : ''}. Raise the limit on OpenRouter's keys page (there is a link in Settings → OpenRouter), or pick another model.`;
}

export function describeOpenRouterFailure(args: {
  status: number;
  body?: unknown;
  headers?: Headers | undefined;
  model?: string | undefined;
}): OpenRouterRequestError {
  const { message, code, metadata } = parseOpenRouterErrorBody(args.body);
  // A failure inside a stream arrives on a 200 and carries its status as `code`.
  const status = args.status >= 400 ? args.status : (code ?? args.status);
  const model = args.model ? `"${args.model}"` : 'this model';
  const wait = retryAfterMs(args.headers);
  const resetsAt = resetTime(args.headers, metadata);
  const details = {
    status,
    ...(wait !== undefined ? { retryAfterMs: wait } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
  const fail = (kind: OpenRouterErrorKind, text: string) =>
    new OpenRouterRequestError(kind, text, details);
  const source = `${metadata.limit_source ?? ''}`;

  if (status === 401) {
    return fail(
      'key_refused',
      'OpenRouter refused the saved key. It may have been deleted or have expired. Sign in again in Settings → OpenRouter.',
    );
  }
  if (source === 'openrouter_in_flight_budget') {
    return fail(
      'busy',
      'OpenRouter is still settling the cost of your other requests. Try again in a moment.',
    );
  }
  if (source === 'openrouter_key_limit' || (status === 403 && /key limit/i.test(message))) {
    return fail('key_limit', keyLimitMessage(resetsAt));
  }
  if (/budget/.test(source)) {
    return fail(
      'key_limit',
      `A budget set in your OpenRouter workspace has been used up${resetsAt ? ` until ${describeResetTime(resetsAt).replace(/^(at|on) /, '')}` : ''}. Whoever manages the workspace can raise it, or you can pick another model.`,
    );
  }
  if (status === 402) {
    return fail(
      'out_of_credit',
      /can only afford/i.test(message)
        ? 'Your OpenRouter account does not have enough credit left for this request. Add credit on OpenRouter, or pick a free or cheaper model.'
        : 'Your OpenRouter account is out of credit. Add credit on OpenRouter, or pick a free model.',
    );
  }
  if (status === 403) {
    const reasons = Array.isArray(metadata.reasons)
      ? metadata.reasons.filter((reason): reason is string => typeof reason === 'string')
      : [];
    return fail(
      'blocked',
      reasons.length > 0
        ? `${model} refused this message under its content rules (${reasons.join(', ')}). Say it another way, or pick another model.`
        : `OpenRouter did not allow this request${message ? `: ${quoted(message)}` : ''}. Pick another model, or check your settings on OpenRouter.`,
    );
  }
  if (/data policy|privacy|zero data retention|\bzdr\b|allowed providers/i.test(message)) {
    return fail(
      'blocked',
      `No company running ${model} fits your privacy choices. Change them in Settings → OpenRouter, or pick another model.`,
    );
  }
  if (/support (?:tool|the provided 'tool_choice')|tool use/i.test(message)) {
    return fail(
      'not_supported',
      `${model} can't use tools through OpenRouter, and Gezel's crew needs them. Pick another model.`,
    );
  }
  if (/not a valid model id/i.test(message)) {
    return fail('not_supported', `OpenRouter has no model called ${model}. Pick another model.`);
  }
  if (/can handle the requested parameters/i.test(message)) {
    return fail(
      'not_supported',
      `No company running ${model} accepts every setting in this request. If you changed the model's settings, reset them, or pick another model.`,
    );
  }
  if (status === 404) {
    return fail(
      'not_supported',
      `OpenRouter does not offer ${model} right now. Pick another model.`,
    );
  }
  if (status === 429) {
    if (/free-models-per-day/i.test(message)) {
      return fail(
        'free_limit',
        `You have used today's free OpenRouter requests${resetsAt ? `. They start over ${describeResetTime(resetsAt)}` : ''}. Until then, use a paid model or one on this computer.`,
      );
    }
    return fail(
      'busy',
      /free-models-per-min/i.test(message)
        ? 'OpenRouter allows only so many free requests a minute. Try again in a minute.'
        : `${model} is busy on OpenRouter. Try again in a minute, or pick another model.`,
    );
  }
  if (status === 408 || status === 504 || status === 524) {
    return fail('unavailable', `${model} took too long to answer on OpenRouter. Try again.`);
  }
  if (status >= 500) {
    return fail(
      'unavailable',
      `The company running ${model} for OpenRouter is having trouble. Try again in a minute, or pick another model.`,
    );
  }
  return fail(
    'other',
    `OpenRouter could not run this request on ${model}${message ? `: ${quoted(message)}` : ` (it answered ${status})`}.`,
  );
}
