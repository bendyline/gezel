import { join } from 'node:path';
import { type GezelConfig, createLogger } from '@bendyline/gezel';
import type { ProviderName } from '@bendyline/gezel-inference/internal/providers/types';
import type { QuotaBucket, UsageTracker } from '../chat/usage.js';
import {
  type ClaudeQuotaSnapshot,
  readClaudeQuotaSnapshot,
} from '../providers/anthropic-cli/quota.js';
import { getCliPresence } from '../providers/cli-detection.js';
import { readCodexQuotaBucketsCached } from '../providers/codex-cli/quota.js';
import { resolveDefaultProviderName } from '../providers/default-provider.js';
import { hostedProviderDefaultModel } from '../providers/hosted-default-models.js';
import { KEY_LIMIT_BUCKET, type OpenRouterAccount } from '../providers/openrouter/account.js';
import { isFreeOpenRouterModel } from '../providers/openrouter/models.js';

const log = createLogger('night-shift');

export const DEFAULT_QUOTA_RESERVE_OVERALL_PERCENT = 20;
export const DEFAULT_QUOTA_RESERVE_PER_DAY_PERCENT = 10;

/** The only providers that report account quota today. */
export const QUOTA_RESERVE_PROVIDERS = [
  'copilot',
  'anthropic-cli',
  'codex-cli',
  'openrouter',
] as const;

/**
 * The providers that bill an API key and report neither a quota nor a limit
 * (`nightShift.allowApiKeys`). A Claude or Codex CLI the person signed in with
 * an API key is not seen here: the CLI does not say which it is using.
 */
export const API_KEY_PROVIDERS = ['openai', 'anthropic'] as const;

const API_KEY_BUCKET = 'api_key';

/**
 * `no-limit` is OpenRouter's own rule and `needs-permission` the one for
 * {@link API_KEY_PROVIDERS}; both are in force whatever the reserve says.
 */
export type QuotaReserveRule = 'overall' | 'per-day' | 'no-limit' | 'needs-permission';

export type QuotaReserveConfig = NonNullable<
  NonNullable<GezelConfig['nightShift']>['quotaReserve']
>;

/** Why one bucket failed the reserve check (provider attached by the gate). */
export interface QuotaReserveViolation {
  /** Provider bucket id that tripped the reserve (e.g. "premium_interactions"). */
  bucket: string;
  /** Derived remaining, 0-100, one decimal. */
  remainingPercent: number;
  /** Effective floor that triggered the hold, 0-100, one decimal. */
  floorPercent: number;
  /** Which enabled rule produced the winning floor ('overall' on ties). */
  rule: QuotaReserveRule;
  resetDate?: string;
}

export interface QuotaReserveHold extends QuotaReserveViolation {
  provider: ProviderName;
}

/**
 * Whether any reserve rule is in force. The overall rule is ON by default
 * (absent config = enabled at 20%); the per-day rule is opt-in.
 */
export function quotaReserveEnabled(reserve: QuotaReserveConfig | undefined): boolean {
  return reserve?.overall?.enabled !== false || reserve?.perDay?.enabled === true;
}

/**
 * Pure reserve policy for one provider's quota buckets. Returns the most
 * severe violation (smallest remaining-minus-floor margin; ties broken by
 * bucket order) or null to allow.
 *
 * Per bucket: skip unlimited buckets and buckets with no measurable
 * consumption (`limit <= 0 && used <= 0` — Copilot's parser defaults a
 * missing `remainingPercentage` to 1, which would otherwise read as "1%
 * left" for a bucket that never reported data). Remaining% derives from
 * `used / limit` when a real limit exists, else trusts `remainingPercent`
 * (0-100 for every quota provider). The effective floor is the max of the
 * applicable rules, clamped to 0-100; a bucket without a future
 * `resetDate` skips the per-day rule. Hold when remaining <= floor.
 */
export function evaluateQuotaReserve(
  buckets: QuotaBucket[],
  reserve: QuotaReserveConfig | undefined,
  now: Date,
): QuotaReserveViolation | null {
  const overallOn = reserve?.overall?.enabled !== false;
  const perDayOn = reserve?.perDay?.enabled === true;
  if (!overallOn && !perDayOn) return null;
  const overallFloor = clampPercent(
    reserve?.overall?.percent ?? DEFAULT_QUOTA_RESERVE_OVERALL_PERCENT,
  );
  const perDayPercent = clampPercent(
    reserve?.perDay?.percent ?? DEFAULT_QUOTA_RESERVE_PER_DAY_PERCENT,
  );

  let worst: QuotaReserveViolation | null = null;
  let worstMargin = Number.POSITIVE_INFINITY;
  for (const bucket of buckets) {
    if (bucket.isUnlimited) continue;
    if (bucket.limit <= 0 && bucket.used <= 0) continue;
    const remaining =
      bucket.limit > 0
        ? clampPercent(100 - (bucket.used / bucket.limit) * 100)
        : clampPercent(bucket.remainingPercent);

    let floor = -1;
    let rule: QuotaReserveRule = 'overall';
    if (overallOn) {
      floor = overallFloor;
    }
    if (perDayOn) {
      const daysLeft = fractionalDaysUntil(bucket.resetDate, now);
      if (daysLeft !== null) {
        const perDayFloor = clampPercent(perDayPercent * daysLeft);
        if (perDayFloor > floor) {
          floor = perDayFloor;
          rule = 'per-day';
        }
      }
    }
    if (floor < 0 || remaining > floor) continue;

    const margin = remaining - floor;
    if (margin < worstMargin) {
      worstMargin = margin;
      worst = {
        bucket: bucket.name,
        remainingPercent: roundOne(remaining),
        floorPercent: roundOne(floor),
        rule,
        ...(bucket.resetDate ? { resetDate: bucket.resetDate } : {}),
      };
    }
  }
  return worst;
}

/**
 * The models crew members would spend on through OpenRouter. A member with a
 * model and no provider of their own runs it on the install default, or on the
 * Night Shift's provider, so those count as much as an explicit pin.
 */
export function openRouterModelsInUse(
  config: GezelConfig,
  gezels: readonly { provider?: ProviderName; model?: string }[],
): string[] {
  const night = config.nightShift?.modelOverride;
  const inherited = night?.enabled && night.provider ? night.provider : undefined;
  const fallback = inherited ?? resolveDefaultProviderName(config);
  return gezels.flatMap((gezel) =>
    gezel.model && (gezel.provider ?? fallback) === 'openrouter' ? [gezel.model] : [],
  );
}

export interface NightShiftQuotaGateOptions {
  store: { readConfig(): Promise<GezelConfig> };
  usage: UsageTracker;
  /** GEZEL_HOME — locates the anthropic-cli runtime snapshot. */
  home: string;
  /** What OpenRouter says about the saved key; absent = never hold on it. */
  openRouter?: Pick<OpenRouterAccount, 'keyStatus' | 'quotaBuckets'>;
  /** Models night work may run on OpenRouter besides the default. */
  openRouterModelsInUse?: () => Promise<readonly string[]>;
  /** Clock override for tests. */
  now?: () => Date;
  /** Probe seams for tests; production uses the real readers. */
  probes?: {
    claude?: (runtimeDir: string) => Promise<ClaudeQuotaSnapshot | null>;
    codex?: (opts: { binaryPath: string }) => Promise<QuotaBucket[]>;
  };
}

/**
 * Verdict source for the Night Shift quota reserve. `TaskRunner` asks it
 * per night handoff at admission ("may this provider take another turn?"),
 * `NightShiftManager` asks it per pending night task to tell held work from
 * dispatchable work, and the night index sweep asks it about the model it is
 * about to summarize with. Verdicts are recomputed per call — quota
 * only decreases until a window resets, and a mid-window reset must
 * reopen the gate on the next tick, so nothing here latches.
 *
 * Freshness per provider mirrors the usage route: Copilot only reports
 * through turn events (empty tracker = allow, optimistically — the first
 * night turn populates it); anthropic-cli reports the same way, since
 * Claude Code runs the `statusLine` capture only for its interactive UI
 * and a headless worker's sole quota channel is the `rate_limit_event`
 * stream that `ChatWorker` folds into each turn's usage;
 * codex-cli probes `codex app-server` behind its 60s success/failure
 * cache, and only ever from here when a night handoff actually resolves
 * to codex-cli; openrouter asks for the key's own figures, cached for a minute.
 */
export class NightShiftQuotaGate {
  private readonly store: { readConfig(): Promise<GezelConfig> };
  private readonly usage: UsageTracker;
  private readonly home: string;
  private readonly now: () => Date;
  private readonly openRouter: NightShiftQuotaGateOptions['openRouter'];
  private readonly openRouterModelsInUse: () => Promise<readonly string[]>;
  private readonly claudeProbe: (runtimeDir: string) => Promise<ClaudeQuotaSnapshot | null>;
  private readonly codexProbe: (opts: { binaryPath: string }) => Promise<QuotaBucket[]>;
  /**
   * Last verdict per question asked, to log transitions rather than every
   * call. A free model and the whole crew can get different answers about one
   * provider, which would otherwise read as a hold that keeps flipping.
   */
  private readonly lastVerdict = new Map<string, string | null>();

  constructor(opts: NightShiftQuotaGateOptions) {
    this.store = opts.store;
    this.usage = opts.usage;
    this.home = opts.home;
    this.now = opts.now ?? (() => new Date());
    this.openRouter = opts.openRouter;
    this.openRouterModelsInUse = opts.openRouterModelsInUse ?? (async () => []);
    this.claudeProbe = opts.probes?.claude ?? readClaudeQuotaSnapshot;
    this.codexProbe = opts.probes?.codex ?? readCodexQuotaBucketsCached;
  }

  /**
   * Reserve verdict for one provider. Never throws; unknown or absent
   * quota data allows. Fast-paths to null — before any probe — when no
   * rule is enabled or the provider does not report quota.
   *
   * `model` narrows the spending-limit rule to the one model a caller is about
   * to run; without it, any paid model tonight's work could use counts.
   */
  async holdFor(
    provider: ProviderName,
    opts: { model?: string } = {},
  ): Promise<QuotaReserveHold | null> {
    if ((API_KEY_PROVIDERS as readonly string[]).includes(provider)) {
      const hold = await this.permissionHoldFor(provider);
      this.logTransition(provider, opts.model, hold);
      return hold;
    }
    try {
      if (!(QUOTA_RESERVE_PROVIDERS as readonly string[]).includes(provider)) return null;
      const config = await this.store.readConfig();
      if (
        provider === 'openrouter' &&
        (await this.openRouterSpendsWithoutLimit(config, opts.model))
      ) {
        const hold: QuotaReserveHold = {
          provider,
          bucket: KEY_LIMIT_BUCKET,
          remainingPercent: 100,
          floorPercent: 100,
          rule: 'no-limit',
        };
        this.logTransition(provider, opts.model, hold);
        return hold;
      }
      const reserve = config.nightShift?.quotaReserve;
      if (!quotaReserveEnabled(reserve)) return null;
      const buckets = await this.bucketsFor(provider, config);
      const violation = evaluateQuotaReserve(buckets, reserve, this.now());
      const hold = violation ? { provider, ...violation } : null;
      this.logTransition(provider, opts.model, hold);
      return hold;
    } catch {
      return null;
    }
  }

  /**
   * Whether night work on this provider waits for the person to allow it. Reads
   * only the setting, never a service, so it can be asked by day about work
   * queued for tonight. Settings that will not open hold: nobody is watching,
   * and a wrong yes costs money where a wrong no costs a tick.
   */
  async permissionHoldFor(provider: ProviderName): Promise<QuotaReserveHold | null> {
    if (!(API_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
    const config = await this.store.readConfig().catch(() => null);
    if (config?.nightShift?.allowApiKeys === true) return null;
    return {
      provider,
      bucket: API_KEY_BUCKET,
      remainingPercent: 100,
      floorPercent: 100,
      rule: 'needs-permission',
    };
  }

  /**
   * Whether tonight's OpenRouter work could spend the person's credit with
   * nothing to stop it. Nobody is watching at night, so the limit has to be on
   * the key, where OpenRouter enforces it. Free models cost nothing, an account
   * that never bought credit has none to spend, and a key OpenRouter will not
   * describe cannot run anything either.
   */
  private async openRouterSpendsWithoutLimit(
    config: GezelConfig,
    model: string | undefined,
  ): Promise<boolean> {
    if (!this.openRouter || config.openrouter?.nightWorkWithoutLimit) return false;
    const key = await this.openRouter.keyStatus();
    if (!key || key.limit !== null || key.freeTier) return false;
    if (model !== undefined) return !isFreeOpenRouterModel(model);
    const night = config.nightShift?.modelOverride;
    const models = [
      config.defaultModel?.openrouter ?? hostedProviderDefaultModel('openrouter'),
      ...(night?.provider === 'openrouter' ? [night.model] : []),
      ...(await this.openRouterModelsInUse()),
    ];
    return models.some((model) => model !== undefined && !isFreeOpenRouterModel(model));
  }

  private async bucketsFor(provider: ProviderName, config: GezelConfig): Promise<QuotaBucket[]> {
    if (provider === 'anthropic-cli') {
      const snapshot = await this.claudeProbe(join(this.home, 'runtime', 'anthropic-cli')).catch(
        () => null,
      );
      if (snapshot) {
        // A snapshot with zero windows is authoritative (post-logout clear).
        this.usage.recordQuotaBuckets('anthropic-cli', snapshot.buckets, snapshot.capturedAt);
        return snapshot.buckets;
      }
      // Fall back to what completed turns reported, minus any window that
      // has since reset. Unlike Copilot and Codex this reading is never
      // re-probed: Claude Code emits `rate_limit_event` only mid-turn, so
      // a hold on an expired window would block the very turn that would
      // refresh it — the one way this gate could latch shut. Prune rather
      // than let `evaluateQuotaReserve` judge it, because a past reset is
      // a staleness fact about this source, not a policy question.
      const tracked = this.usage.quotaBucketsFor('anthropic-cli');
      const live = tracked.filter((b) => !hasReset(b.resetDate, this.now()));
      if (live.length !== tracked.length) {
        this.usage.recordQuotaBuckets('anthropic-cli', live);
      }
      return live;
    }
    if (provider === 'codex-cli') {
      const detections = getCliPresence(config.codexCli ? { codexCli: config.codexCli } : {});
      const binaryPath = detections.codexCli.installed ? detections.codexCli.path : undefined;
      if (binaryPath) {
        const buckets = await this.codexProbe({ binaryPath }).catch(() => null);
        if (buckets) {
          this.usage.recordQuotaBuckets('codex-cli', buckets);
          return buckets;
        }
      }
      return this.usage.quotaBucketsFor('codex-cli');
    }
    if (provider === 'openrouter' && this.openRouter) {
      const buckets = await this.openRouter.quotaBuckets();
      this.usage.recordQuotaBuckets('openrouter', buckets);
      return buckets;
    }
    return this.usage.quotaBucketsFor(provider);
  }

  private logTransition(
    provider: ProviderName,
    model: string | undefined,
    hold: QuotaReserveHold | null,
  ): void {
    const asked = model ? `${provider}:${model}` : provider;
    const prev = this.lastVerdict.get(asked);
    const key = hold ? `${hold.bucket}:${hold.rule}` : null;
    if (prev === key) return;
    this.lastVerdict.set(asked, key);
    if (hold?.rule === 'needs-permission') {
      log.info(
        `[night-shift] holding ${asked}: night work may not use this API key until the person allows it`,
      );
    } else if (hold) {
      log.info(
        `[night-shift] quota reserve holding ${asked}: ${hold.bucket} at ` +
          `${hold.remainingPercent}% remaining (floor ${hold.floorPercent}%, ${hold.rule})`,
      );
    } else if (typeof prev === 'string') {
      log.info(`[night-shift] quota reserve released ${asked}`);
    }
  }
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function hasReset(resetDate: string | undefined, now: Date): boolean {
  if (!resetDate) return false;
  const resetAt = new Date(resetDate).getTime();
  if (Number.isNaN(resetAt)) return false;
  return resetAt <= now.getTime();
}

function fractionalDaysUntil(resetDate: string | undefined, now: Date): number | null {
  if (!resetDate) return null;
  const resetAt = new Date(resetDate).getTime();
  if (Number.isNaN(resetAt)) return null;
  const ms = resetAt - now.getTime();
  if (ms <= 0) return null;
  return ms / 86_400_000;
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}
