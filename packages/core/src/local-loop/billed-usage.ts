/** What one request reported in its `usage` chunk, on a server that bills. */
export interface BilledRequestUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** US dollars, where the server prices the request itself (OpenRouter). */
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

/**
 * Everything the requests of one turn were billed for. A turn makes one
 * request per tool round, and each is paid for, so the last round's usage
 * alone would report a fraction of the tokens and the cost.
 */
export class BilledUsage {
  private readonly requests = new Map<object, BilledRequestUsage>();
  private reported = false;

  /** Record what `request` (its body) was billed; a later chunk for it replaces the earlier. */
  observe(request: object, usage: BilledRequestUsage): void {
    this.requests.set(request, usage);
    this.reported = false;
  }

  markReported(): void {
    this.reported = true;
  }

  /** True when a request was billed after the last time usage was reported. */
  get unreported(): boolean {
    return this.requests.size > 0 && !this.reported;
  }

  totals(): {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cost?: number;
  } | null {
    if (this.requests.size === 0) return null;
    let inputTokens = 0;
    let outputTokens = 0;
    let cached = 0;
    let cost: number | undefined;
    for (const usage of this.requests.values()) {
      inputTokens += usage.prompt_tokens ?? 0;
      outputTokens += usage.completion_tokens ?? 0;
      cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
      if (typeof usage.cost === 'number' && Number.isFinite(usage.cost)) {
        cost = (cost ?? 0) + usage.cost;
      }
    }
    return {
      inputTokens,
      outputTokens,
      ...(cached > 0 ? { cachedInputTokens: cached } : {}),
      ...(cost !== undefined ? { cost } : {}),
    };
  }
}
