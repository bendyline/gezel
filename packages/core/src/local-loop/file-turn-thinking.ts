import {
  THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS,
  thinkingDisabledOnRequest,
} from './reasoning-budget.js';

/**
 * Keep a request's thinking on for a turn that writes or repairs one file, when
 * the model's tuning asks for it (`tuning.reasoning.thinkOnFileTurns`).
 *
 * The loops switch thinking off on those turns: the job is one call, and most
 * models make it at once. Nemotron Cascade 3 cannot. On three small file jobs
 * (write a state machine from its tests, repair it, fix a type error) it got 0
 * of 18 right without thinking, 11 of 18 with 1,024 thinking tokens and 15 of
 * 18 with 2,048 (2026-12-23). A thought cut short often ends in no call at all,
 * so the turn gets the model's normal budget rather than a small one.
 *
 * Returns the budget the request now carries under `budgetKey`, which the
 * caller adds to `max_tokens` because both engines count thinking against it.
 * Null means the caller switches thinking off as usual: no such tuning, or a
 * request that already runs without thinking.
 */
export function keepFileTurnThinking(
  body: Record<string, unknown>,
  tuning: { reasoning?: { thinkOnFileTurns?: boolean } } | undefined,
  budgetKey: 'reasoning_budget_tokens' | 'max_thinking_tokens',
): number | null {
  if (tuning?.reasoning?.thinkOnFileTurns !== true || thinkingDisabledOnRequest(body)) return null;
  const current = body[budgetKey];
  const budget =
    typeof current === 'number' && Number.isSafeInteger(current) && current > 0
      ? current
      : THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS;
  body[budgetKey] = budget;
  return budget;
}
