/**
 * The saved OpenRouter key and what OpenRouter says about it: what has been
 * spent, what its limit leaves, and how many free requests remain today.
 * Settings shows these, the header meter and the night shift read them.
 */
import { createHash } from 'node:crypto';
import type {
  GezelConfig,
  OpenRouterKeyStatus,
  OpenRouterStart,
  OpenRouterStatus,
} from '@bendyline/gezel';
import type { SecretKey, SecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import type { QuotaBucket } from '@bendyline/gezel/local-loop';
import { OPENROUTER_API_ROOT, OPENROUTER_ORIGIN } from './attribution.js';
import { OpenRouterRequestError } from './errors.js';
import { createOpenRouterFetch } from './fetch.js';
import { OpenRouterMedia } from './media.js';
import { assertOpenRouterAllowed } from './request.js';

export const OPENROUTER_KEY: SecretKey = { kind: 'providerCredential', name: 'openrouterApiKey' };

/** Long enough that a meter's polling is one request, short enough to follow spending. */
const STATUS_TTL_MS = 60_000;
const STATUS_TIMEOUT_MS = 15_000;

export const KEY_LIMIT_BUCKET = 'spending_limit';
export const FREE_REQUESTS_BUCKET = 'free_requests';

interface Reading {
  at: number;
  fingerprint: string;
  key?: OpenRouterKeyStatus;
  error?: OpenRouterRequestError;
}

const amount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const amountOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function parseOpenRouterKeyStatus(body: unknown): OpenRouterKeyStatus {
  const data = ((body as { data?: unknown } | null)?.data ?? {}) as Record<string, unknown>;
  const free = data.free_model_daily_requests as Record<string, unknown> | null | undefined;
  const freeLimit = amountOrNull(free?.limit);
  return {
    spentToday: amount(data.usage_daily),
    spentThisMonth: amount(data.usage_monthly),
    limit: amountOrNull(data.limit),
    limitRemaining: amountOrNull(data.limit_remaining),
    limitReset: textOrNull(data.limit_reset),
    expiresAt: textOrNull(data.expires_at),
    freeTier: data.is_free_tier === true,
    freeRequests:
      freeLimit === null
        ? null
        : {
            used: amount(free?.used),
            limit: freeLimit,
            remaining: amountOrNull(free?.remaining) ?? Math.max(0, freeLimit - amount(free?.used)),
          },
  };
}

/** OpenRouter's allowances start over at midnight UTC; its week starts on Monday. */
export function nextOpenRouterReset(period: string | null, now: Date): string | undefined {
  const midnight = (days: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  if (period === 'daily') return midnight(1).toISOString();
  if (period === 'weekly') return midnight((8 - now.getUTCDay()) % 7 || 7).toISOString();
  if (period === 'monthly') {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  }
  return undefined;
}

function bucket(
  name: string,
  values: { limit: number; remaining: number },
  resetDate: string | undefined,
): QuotaBucket {
  const used = Math.max(0, values.limit - values.remaining);
  return {
    name,
    isUnlimited: false,
    limit: values.limit,
    used,
    remaining: values.remaining,
    remainingPercent: values.limit > 0 ? (values.remaining / values.limit) * 100 : 0,
    overage: Math.max(0, -values.remaining),
    ...(resetDate ? { resetDate } : {}),
  };
}

/** The one allowance that can stop this person's work: free requests, or the key's limit. */
export function openRouterQuotaBuckets(
  key: OpenRouterKeyStatus,
  start: OpenRouterStart | undefined,
  now: Date = new Date(),
): QuotaBucket[] {
  if (start === 'free') {
    return key.freeRequests
      ? [bucket(FREE_REQUESTS_BUCKET, key.freeRequests, nextOpenRouterReset('daily', now))]
      : [];
  }
  if (key.limit === null) return [];
  return [
    {
      ...bucket(
        KEY_LIMIT_BUCKET,
        { limit: key.limit, remaining: key.limitRemaining ?? key.limit },
        nextOpenRouterReset(key.limitReset, now),
      ),
      unit: 'usd',
    },
  ];
}

export interface OpenRouterAccountOptions {
  secrets: SecretStore;
  readConfig: () => Promise<GezelConfig>;
  /** The key was saved, replaced or removed: whatever was built with the old one is stale. */
  onKeyChange?: () => Promise<void>;
  baseFetch?: typeof fetch;
  now?: () => number;
}

export class OpenRouterAccount {
  private reading: Reading | null = null;
  private inFlight: { fingerprint: string; reading: Promise<Reading> } | null = null;
  private readonly now: () => number;
  private mediaClient: { fingerprint: string; media: OpenRouterMedia } | null = null;

  constructor(private readonly opts: OpenRouterAccountOptions) {
    this.now = opts.now ?? Date.now;
  }

  get baseFetch(): typeof fetch | undefined {
    return this.opts.baseFetch;
  }

  readKey(): Promise<string | null> {
    return this.opts.secrets.get(OPENROUTER_KEY);
  }

  /** Images, speech and transcription with the saved key; null while signed out. */
  async media(): Promise<OpenRouterMedia | null> {
    const apiKey = await this.readKey();
    if (!apiKey) return null;
    const mark = fingerprint(apiKey);
    if (this.mediaClient?.fingerprint !== mark) {
      this.mediaClient = {
        fingerprint: mark,
        media: new OpenRouterMedia({
          apiKey,
          readConfig: this.opts.readConfig,
          ...(this.opts.baseFetch ? { baseFetch: this.opts.baseFetch } : {}),
        }),
      };
    }
    return this.mediaClient.media;
  }

  /** The strictest security level keeps everything here, this account's figures included. */
  async assertAllowed(): Promise<void> {
    assertOpenRouterAllowed(await this.opts.readConfig());
  }

  /** Ask OpenRouter about a key before saving it. Throws what is wrong with it. */
  async check(apiKey: string): Promise<OpenRouterKeyStatus> {
    await this.assertAllowed();
    const send = createOpenRouterFetch({
      apiKey,
      ...(this.opts.baseFetch ? { baseFetch: this.opts.baseFetch } : {}),
    });
    const res = await send(`${OPENROUTER_API_ROOT}/key`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    return parseOpenRouterKeyStatus(await res.json());
  }

  async saveKey(apiKey: string): Promise<void> {
    const key = await this.check(apiKey);
    await this.opts.secrets.set(OPENROUTER_KEY, apiKey);
    this.reading = { at: this.now(), fingerprint: fingerprint(apiKey), key };
    await this.opts.onKeyChange?.();
  }

  /**
   * Keep a key OpenRouter has just issued. Its sign-in code is spent and
   * OpenRouter shows a key only once, so it is stored before anything that can
   * fail: checking it first lost the key to a dropped connection and left it
   * live on the person's account. A check that fails shows in `status` beside
   * the saved key.
   */
  async keepIssuedKey(apiKey: string): Promise<void> {
    await this.opts.secrets.set(OPENROUTER_KEY, apiKey);
    await this.read(apiKey, true);
    await this.opts.onKeyChange?.();
  }

  async removeKey(): Promise<void> {
    await this.opts.secrets.delete(OPENROUTER_KEY);
    this.reading = null;
    await this.opts.onKeyChange?.();
  }

  /** What OpenRouter last said about the key; null when there is none or it could not say. */
  async keyStatus(opts: { fresh?: boolean } = {}): Promise<OpenRouterKeyStatus | null> {
    const apiKey = await this.readKey();
    return apiKey ? ((await this.read(apiKey, opts.fresh === true)).key ?? null) : null;
  }

  async quotaBuckets(): Promise<QuotaBucket[]> {
    const key = await this.keyStatus();
    if (!key) return [];
    return openRouterQuotaBuckets(
      key,
      (await this.opts.readConfig()).openrouter?.start,
      new Date(this.now()),
    );
  }

  async status(opts: { fresh?: boolean } = {}): Promise<OpenRouterStatus> {
    const [apiKey, config] = await Promise.all([this.readKey(), this.opts.readConfig()]);
    const start = config.openrouter?.start;
    const links = {
      keys: `${OPENROUTER_ORIGIN}/keys`,
      activity: `${OPENROUTER_ORIGIN}/activity`,
      credits: `${OPENROUTER_ORIGIN}/credits`,
    };
    if (!apiKey) {
      return { connected: false, needsStart: false, ...(start ? { start } : {}), links };
    }
    const reading = await this.read(apiKey, opts.fresh === true);
    const hash = createHash('sha256').update(apiKey).digest('hex');
    return {
      connected: true,
      needsStart: start === undefined,
      ...(start ? { start } : {}),
      ...(reading.key ? { key: reading.key } : {}),
      ...(reading.error
        ? { error: { kind: reading.error.kind, message: reading.error.message } }
        : {}),
      checkedAt: new Date(reading.at).toISOString(),
      links: {
        ...links,
        // OpenRouter addresses a key's own pages by the key's hash.
        keys: `${OPENROUTER_ORIGIN}/keys/${hash}`,
        activity: `${OPENROUTER_ORIGIN}/logs?api_key_hash=${hash}`,
      },
    };
  }

  private async read(apiKey: string, fresh: boolean): Promise<Reading> {
    const mark = fingerprint(apiKey);
    const last = this.reading?.fingerprint === mark ? this.reading : null;
    if (last && !fresh && this.now() - last.at < STATUS_TTL_MS) return last;
    // A question about a key that has since been replaced says nothing about this one.
    if (this.inFlight?.fingerprint === mark) return this.inFlight.reading;
    const reading = this.check(apiKey).then(
      (key): Reading => ({ at: this.now(), fingerprint: mark, key }),
      (err: unknown): Reading => ({
        at: this.now(),
        fingerprint: mark,
        // The last good figures stay on screen beside the reason they are old.
        ...(last?.key ? { key: last.key } : {}),
        error:
          err instanceof OpenRouterRequestError
            ? err
            : new OpenRouterRequestError(
                'unreachable',
                "Can't reach OpenRouter. Check this computer's internet connection and try again.",
              ),
      }),
    );
    this.inFlight = { fingerprint: mark, reading };
    const result = await reading;
    if (this.inFlight?.reading === reading) {
      this.reading = result;
      this.inFlight = null;
    }
    return result;
  }
}

function fingerprint(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}
