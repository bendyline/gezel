import type { ProviderName } from '@bendyline/gezel';
import type { TurnUsage } from '@bendyline/gezel/local-loop';

/**
 * Providers whose reported cost is US dollars. Copilot reports one too, in
 * premium requests, which must never be shown as money.
 */
const DOLLAR_COSTS: ReadonlySet<ProviderName> = new Set<ProviderName>(['openrouter']);

/** What `usage` cost in dollars, or undefined when it cost nothing or the provider counts otherwise. */
export function dollarCost(provider: ProviderName, usage: TurnUsage): number | undefined {
  return DOLLAR_COSTS.has(provider) && usage.cost ? usage.cost : undefined;
}

/**
 * What the reply being written has cost so far, held until its message is
 * saved. A session reports usage just before it hands the reply back, or as it
 * fails, so taking the total when the message is made catches both.
 */
export class TurnCosts {
  private readonly bySession = new Map<string, number>();

  add(sessionId: string, provider: ProviderName, usage: TurnUsage): void {
    const cost = dollarCost(provider, usage);
    if (cost === undefined) return;
    this.bySession.set(sessionId, (this.bySession.get(sessionId) ?? 0) + cost);
  }

  /** The total as a message field, and start over. */
  take(sessionId: string): { costUsd?: number } {
    const costUsd = this.bySession.get(sessionId);
    this.bySession.delete(sessionId);
    return costUsd === undefined ? {} : { costUsd };
  }
}
