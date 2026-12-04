/**
 * MLX cache adapter for the oMLX engine inside `gezel_mlx_server.py`.
 *
 * oMLX keys its prompt cache by content: a request whose tokens start with
 * ones it has already prefilled reuses them, from memory or from its paged
 * cache on disk, and it ages blocks out within its own budgets. So, as with
 * ds4, there is nothing to evict or inspect per session: `evict` and
 * `reportUsage` are the contract's permitted no-ops. What the adapter does:
 *
 *   - Puts `cache_id` (the session id) on every request. The engine tags its
 *     `[batch]` and `[cache] reuse` lines with it, and the provider routes
 *     per-request prefill markers back to the right session by it.
 *   - Warms: `warm` prefills a conversation when the person opens it, and
 *     `prepareForSend` prefills a tool-less system prompt once per process,
 *     so the real turn finds those tokens cached.
 *   - `flushAll` waits for the engine to finish in-flight work before a stop.
 */

import { createHash } from 'node:crypto';

import type {
  CacheWarmMessage,
  EngineCacheAdapter,
  EngineCacheUsage,
  SystemPromptLayers,
} from '../../cache/adapter.js';

export interface MlxCacheAdapterOptions {
  /**
   * URL of the wrapped MLX server. Resolved lazily on each call so a
   * supervisor-restart-with-new-port stays correct without re-creating
   * the adapter.
   */
  resolveBaseUrl: () => Promise<string | null>;
  /** Test seam — defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Serializes engine-touching requests with chat completions. Cache
   * warming performs model prefill too; letting it run beside a chat
   * stream can starve the stream pre-first-byte on large MLX models.
   */
  runExclusive?: <T>(label: string, work: () => Promise<T>) => Promise<T>;
}

/**
 * Order-independent signature of the tool roster: names + argument keys,
 * sorted. Stable against harmless description churn while separating real
 * rosters. The roster is part of a prompt's identity because Qwen-family
 * templates render the tool block at the TOP of the system message: two
 * renders whose rosters differ share ~3 tokens no matter how identical the
 * prompt text is.
 */
function toolRosterSignature(tools: readonly unknown[]): string {
  return tools
    .map((t) => {
      const fn = (t as { function?: { name?: string; parameters?: { properties?: object } } })
        ?.function;
      const props = fn?.parameters?.properties ?? {};
      return `${fn?.name ?? '?'}:${Object.keys(props).sort().join(',')}`;
    })
    .sort()
    .join('|');
}

/**
 * A stable id for one rendered system prompt: its text plus its tool roster,
 * truncated to 16 hex chars. Dedupes prefix warms within a process and tags
 * the warm request's engine log lines.
 */
export function gezelPrefixId(systemPrompt: string, tools?: readonly unknown[]): string {
  const h = createHash('sha256').update(systemPrompt, 'utf8');
  if (tools && tools.length > 0) {
    h.update('\u0000tools\u0000', 'utf8').update(toolRosterSignature(tools), 'utf8');
  }
  return `prefix-${h.digest('hex').slice(0, 16)}`;
}

export class MlxCacheAdapter implements EngineCacheAdapter {
  readonly providerName = 'mlx' as const;
  private readonly resolveBaseUrl: MlxCacheAdapterOptions['resolveBaseUrl'];
  private readonly fetchImpl: typeof fetch;
  private readonly runExclusive: NonNullable<MlxCacheAdapterOptions['runExclusive']>;
  /** Prefixes already warmed in this process, so back-to-back session opens
   *  don't issue redundant warm requests. */
  private readonly warmedPrefixes = new Set<string>();
  /**
   * Prefix warms already in progress. `warmedPrefixes` is only populated after
   * the HTTP request succeeds, so without this single-flight map two app turns
   * arriving together can submit duplicate warm sequences into one MLX wave.
   */
  private readonly warmingPrefixes = new Map<string, Promise<void>>();

  constructor(opts: MlxCacheAdapterOptions = { resolveBaseUrl: async () => null }) {
    this.resolveBaseUrl = opts.resolveBaseUrl;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.runExclusive = opts.runExclusive ?? (async (_label, work) => work());
  }

  /**
   * Prefill the session's system prompt ahead of its first turn, once per
   * process per distinct prompt. Only a prompt whose warm renders the same
   * tokens the real turn will gets warmed:
   *   - No tools: a system-only render is the real turn's prefix. Warm.
   *   - Tools: a system-only render takes the template's no-tools branch,
   *     which on Qwen shares ~3 tokens with the real turn, so it is skipped
   *     unless GEZEL_MLX_STABLE_PREFIX asks for a warm with the roster.
   *   - Layered or shared-band prompts were never warmed system-only, and
   *     still are not.
   */
  async prepareForSend(
    _sessionId: string,
    systemPrompt?: string,
    layers?: SystemPromptLayers,
    tools?: readonly unknown[],
    sharedPrefix?: string,
  ): Promise<void> {
    if (!systemPrompt || layers || sharedPrefix) return;
    const hasTools = !!tools && tools.length > 0;
    const stablePrefix =
      process.env.GEZEL_MLX_STABLE_PREFIX === '1' || process.env.GEZEL_MLX_STABLE_PREFIX === 'true';
    if (hasTools && !stablePrefix) return;
    await this.warmPrefix(
      gezelPrefixId(systemPrompt, tools),
      systemPrompt,
      hasTools ? tools : undefined,
    );
  }

  buildRequestExtras(sessionId: string): Record<string, unknown> {
    return { cache_id: sessionId };
  }

  /** No per-session eviction: oMLX ages content-keyed blocks out itself. */
  async evict(_sessionIds: readonly string[]): Promise<void> {}

  /** No inspection API — the controller treats oMLX's cache as opaque. */
  async reportUsage(): Promise<readonly EngineCacheUsage[]> {
    return [];
  }

  async warm(sessionId: string, messages: readonly CacheWarmMessage[]): Promise<void> {
    const baseUrl = await this.resolveBaseUrl().catch(() => null);
    if (!baseUrl) return;
    await this.runExclusive(`cache-warm:${sessionId}`, async () => {
      try {
        await this.fetchImpl(`${baseUrl}/v1/cache/warm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cache_id: sessionId,
            messages: messages.map((m) => ({ role: m.role, content: m.content ?? '' })),
          }),
        });
      } catch {
        // Warming is best-effort. The next real send will prefill cold.
      }
    });
  }

  /**
   * Wait for the engine to finish in-flight requests before it is frozen or
   * stopped. oMLX writes cache blocks to disk as it goes, so there is nothing
   * to save; settling is what keeps a just-cancelled turn from being cut off.
   */
  async flushAll(opts?: {
    /** Engine to flush; defaults to the live one. A stopping engine passes its own. */
    baseUrl?: string;
    /** Wait up to this long for the engine to go idle. */
    settleMs?: number;
  }): Promise<void> {
    const baseUrl = opts?.baseUrl ?? (await this.resolveBaseUrl().catch(() => null));
    if (!baseUrl) return;
    const query =
      opts?.settleMs && opts.settleMs > 0 ? `?settle_ms=${Math.round(opts.settleMs)}` : '';
    try {
      const res = await this.fetchImpl(`${baseUrl}/admin/flush${query}`, { method: 'POST' });
      await res.text().catch(() => '');
    } catch {
      // Best-effort. The server's own SIGTERM handler is the
      // belt-and-braces fallback even if this round-trip fails.
    }
  }

  /**
   * Prefill one system prompt so later sessions that start with it reuse the
   * tokens. Idempotent across a single process lifetime, and concurrent
   * callers for the same prefix share one request.
   */
  async warmPrefix(
    prefixId: string,
    systemPrompt: string,
    tools?: readonly unknown[],
  ): Promise<void> {
    if (this.warmedPrefixes.has(prefixId)) return;
    const existing = this.warmingPrefixes.get(prefixId);
    if (existing) return existing;

    const warming = this.warmPrefixOnce(prefixId, systemPrompt, tools);
    this.warmingPrefixes.set(prefixId, warming);
    try {
      await warming;
    } finally {
      if (this.warmingPrefixes.get(prefixId) === warming) {
        this.warmingPrefixes.delete(prefixId);
      }
    }
  }

  private async warmPrefixOnce(
    prefixId: string,
    systemPrompt: string,
    tools?: readonly unknown[],
  ): Promise<void> {
    if (this.warmedPrefixes.has(prefixId)) return;
    const baseUrl = await this.resolveBaseUrl().catch(() => null);
    if (!baseUrl) return;
    await this.runExclusive(`cache-prefix:${prefixId}`, async () => {
      if (this.warmedPrefixes.has(prefixId)) return;
      try {
        await this.fetchImpl(`${baseUrl}/v1/cache/warm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cache_id: prefixId,
            messages: [{ role: 'system', content: systemPrompt }],
            // Render through the same tool-aware template branch the real
            // turns use, or the warmed tokens are not their prefix.
            ...(tools && tools.length > 0 ? { tools } : {}),
          }),
        });
        this.warmedPrefixes.add(prefixId);
      } catch {
        // Best-effort — first turn just pays cold prefill cost.
      }
    });
  }
}
