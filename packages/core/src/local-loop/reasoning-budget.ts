const POSITIVE_INTEGER = /^[1-9]\d*$/;

/**
 * Parse the launch-time reasoning-budget override used by controlled evals.
 * Invalid authored values fail loudly instead of silently collapsing an A/B
 * arm back onto the catalog default.
 */
export function parseReasoningBudgetEnv(raw: string | undefined): number | undefined {
  const normalized = raw?.trim();
  if (!normalized) return undefined;
  if (!POSITIVE_INTEGER.test(normalized)) {
    throw new Error('GEZEL_LLAMA_REASONING_BUDGET_TOKENS must be a positive integer');
  }
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error('GEZEL_LLAMA_REASONING_BUDGET_TOKENS exceeds the safe integer range');
  }
  return parsed;
}

/**
 * Keep launch-time experiment overrides authoritative on request budgets too.
 *
 * Returns the resolved budget the engine cannot enforce itself, so the turn
 * loop can enforce it client-side (see {@link clientThinkingBudgetForRequest});
 * `undefined` when the engine enforces its own budget or none was resolved.
 */
export function applyLlamaCppReasoningBudgetOverride(
  body: Record<string, unknown>,
  supportsReasoningBudget: boolean,
  rawBudget: string | undefined,
): number | undefined {
  // DS4 shares the llama.cpp turn loop but does not accept this budget field.
  if (!supportsReasoningBudget) {
    const unenforced = body.reasoning_budget_tokens;
    delete body.reasoning_budget_tokens;
    return typeof unenforced === 'number' && Number.isSafeInteger(unenforced) && unenforced > 0
      ? unenforced
      : undefined;
  }
  const budgetTokens = parseReasoningBudgetEnv(rawBudget);
  if (budgetTokens !== undefined) body.reasoning_budget_tokens = budgetTokens;
  return undefined;
}

/** A reduced thinking budget never goes below this, or above the normal one. */
export const REDUCED_THINKING_FLOOR_TOKENS = 512;

/**
 * The thinking budget for a turn that only repairs what a gate already named:
 * a quarter of the normal one. Every generation of the pull-request review that
 * prompted this spent its whole 4,096-token budget, including repair turns
 * whose job was one targeted rewrite, about three minutes each on a 27B.
 */
export function reducedThinkingBudget(normal: number): number {
  return Math.min(normal, Math.max(REDUCED_THINKING_FLOOR_TOKENS, Math.floor(normal / 4)));
}

/**
 * Lower the thinking budget a request carries under `key` to its reduced
 * value. Returns the change, or null when there is nothing to lower: a request
 * with no budget keeps thinking as its model does.
 */
export function applyReducedThinkingBudget(
  body: Record<string, unknown>,
  key: 'reasoning_budget_tokens' | 'max_thinking_tokens',
): { from: number; to: number } | null {
  const current = body[key];
  if (typeof current !== 'number' || !Number.isSafeInteger(current) || current <= 0) return null;
  const reduced = reducedThinkingBudget(current);
  if (reduced >= current) return null;
  body[key] = reduced;
  return { from: current, to: reduced };
}

/**
 * Streamed reasoning chars per token, for engines that report no live decode
 * count (ds4-server sends usage only at the end of the stream). Measured on
 * deepseek-v4-flash-284b-q2 in the 2026-09-29 sweep: a 16,384-token
 * reasoning-only turn streamed 65,384 chars of `reasoning_content` (3.99).
 */
export const REASONING_CHARS_PER_TOKEN = 4;

export function thinkingDisabledOnRequest(body: Record<string, unknown>): boolean {
  const kwargs = body.chat_template_kwargs;
  if (
    kwargs &&
    typeof kwargs === 'object' &&
    !Array.isArray(kwargs) &&
    (kwargs as Record<string, unknown>).enable_thinking === false
  ) {
    return true;
  }
  if (body.think === false) return true;
  const thinking = body.thinking;
  return (
    !!thinking &&
    typeof thinking === 'object' &&
    (thinking as Record<string, unknown>).type === 'disabled'
  );
}

/**
 * Keep a reply cap for the reply when a model reasons that was asked not to.
 *
 * A caller that switches thinking off and sends `max_tokens` means the cap for
 * what it will read. A model whose template cannot stop reasoning (Inkling 2
 * Mini, LFM2.5-24B) thinks anyway, and on llama-server every thinking token
 * counts against `max_tokens`: DocBlocks' 400-token chart and design-brief
 * requests came back cut off inside the thinking, with no usable reply, in 14
 * of Inkling's 18 chart cases and all 5 design briefs (docbench 0.5.0,
 * 2026-12-06). So the thinking
 * gets its own engine budget, at most `allowanceTokens`, the request grows by
 * that budget, and the stream holds the visible reply to the caller's cap.
 *
 * Returns that visible cap, or null when the request is left as it was: no
 * allowance, thinking not switched off, or no numeric `max_tokens`.
 */
export function applyUnrequestedReasoningAllowance(
  body: Record<string, unknown>,
  allowanceTokens: number | undefined,
): number | null {
  if (allowanceTokens === undefined || !Number.isSafeInteger(allowanceTokens)) return null;
  if (allowanceTokens <= 0 || !thinkingDisabledOnRequest(body)) return null;
  const replyCap = body.max_tokens;
  if (typeof replyCap !== 'number' || !Number.isSafeInteger(replyCap) || replyCap <= 0) {
    return null;
  }
  const current = body.reasoning_budget_tokens;
  const budget =
    typeof current === 'number' && Number.isSafeInteger(current) && current > 0
      ? Math.min(current, allowanceTokens)
      : allowanceTokens;
  body.reasoning_budget_tokens = budget;
  body.max_tokens = replyCap + budget;
  return replyCap;
}

/** The thinking budget for {@link applyThinkingOutsideReplyCap} when the model declares none. */
export const THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS = 4096;

/**
 * Keep a caller's reply cap for the reply when it leaves thinking on.
 *
 * An app that sends `max_tokens` means the cap for what it will read; it does
 * not know how long the model thinks first. On llama-server and the MLX
 * sidecar every thinking token counts against `max_tokens`, so a capped
 * request could come back cut off inside the thinking. The thinking gets its
 * own engine budget under `budgetKey` (the model's own budget, else the
 * fallback), the request grows by that budget, and the stream holds the
 * visible reply to the caller's cap. DocBlocks' review, the first capped
 * feature to think, gained 7 points on both Qwen 3.8 27B and Gemma 4 E4B
 * this way (docbench 0.5.0 thinking arm, 2026-12-07).
 *
 * Same contract as {@link applyUnrequestedReasoningAllowance}: returns the
 * visible cap to enforce, or null when the request is left as it was
 * (thinking switched off, or no numeric `max_tokens`).
 */
export function applyThinkingOutsideReplyCap(
  body: Record<string, unknown>,
  budgetKey: 'reasoning_budget_tokens' | 'max_thinking_tokens' = 'reasoning_budget_tokens',
  fallbackBudgetTokens: number = THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS,
): number | null {
  if (thinkingDisabledOnRequest(body)) return null;
  const replyCap = body.max_tokens;
  if (typeof replyCap !== 'number' || !Number.isSafeInteger(replyCap) || replyCap <= 0) {
    return null;
  }
  const current = body[budgetKey];
  const budget =
    typeof current === 'number' && Number.isSafeInteger(current) && current > 0
      ? current
      : fallbackBudgetTokens;
  body[budgetKey] = budget;
  body.max_tokens = replyCap + budget;
  return replyCap;
}

/**
 * Counts the visible tokens of a reply whose thinking does not count against
 * its cap, from the engine's running decode count: llama-server's
 * `predicted_n` (sent on every chunk with `timings_per_token`), or the MLX
 * sidecar's `output_tokens`, which it also sends on every chunk. Each step of
 * the count goes to the channel of the chunk it arrived on, so thinking that
 * resumes after the reply started is still left out.
 */
export class VisibleReplyTokenCounter {
  private decoded = 0;
  private visible = 0;

  /** Record one chunk's running count, sent with a thinking chunk or not. */
  observe(predictedN: unknown, reasoningChunk: boolean): void {
    if (
      typeof predictedN === 'number' &&
      Number.isFinite(predictedN) &&
      predictedN > this.decoded
    ) {
      if (!reasoningChunk) this.visible += predictedN - this.decoded;
      this.decoded = predictedN;
    }
  }

  /** The reply's tokens so far, thinking left out. */
  get visibleTokens(): number {
    return this.visible;
  }

  /** Every token decoded so far, thinking included. */
  get decodedTokens(): number {
    return this.decoded;
  }
}

/**
 * The thinking budget the turn loop must enforce for this exact request, or
 * null when there is nothing to enforce: the engine honors its own budget,
 * none was resolved, or the request already runs with thinking off (a
 * constrained turn, or the retry this enforcement issues — which is what keeps
 * that retry from re-triggering it).
 */
export function clientThinkingBudgetForRequest(
  body: Record<string, unknown>,
  unenforcedBudget: number | undefined,
): number | null {
  if (unenforcedBudget === undefined) return null;
  return thinkingDisabledOnRequest(body) ? null : unenforcedBudget;
}

/**
 * How far past an engine-enforced thinking budget a request may decode, with
 * no reply yet, before the turn loop treats the model as thinking again. A
 * model that accepts the engine's end of its thinking starts the reply within
 * a few tokens: Inkling 2 Mini, 6 tokens past a 512-token budget.
 */
export const REOPENED_THINKING_MARGIN_TOKENS = 512;

/**
 * The decode count past which a request whose thinking budget the engine
 * enforces has started thinking again, or null when there is nothing to
 * watch: the engine cannot enforce a budget (see
 * {@link clientThinkingBudgetForRequest}), the request carries none, or it
 * already runs with thinking off.
 *
 * llama-server ends thinking at the budget by forcing the end marker once. It
 * cannot stop a model from opening a second thinking block, and Inkling 2 Mini
 * does: with an 8,192-token budget it ended, reopened, and thought until
 * `max_tokens`, so six of its 31 DocBlocks reviews came back empty after
 * 16,384 tokens and ~460 s each (docbench 0.5.1, 2026-12-09). The turn loop
 * compares this limit only with the engine's own decode count, never the
 * character estimate, which can overshoot a budget the engine honored.
 */
export function reopenedThinkingLimitForRequest(
  body: Record<string, unknown>,
  unenforcedBudget: number | undefined,
): number | null {
  if (unenforcedBudget !== undefined || thinkingDisabledOnRequest(body)) return null;
  const budget = body.reasoning_budget_tokens;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget <= 0) return null;
  return budget + REOPENED_THINKING_MARGIN_TOKENS;
}

/**
 * Whether a request whose thinking budget the engine enforced ended right
 * there, with no reply and no call. Some models stop on the spot once the
 * engine closes their thinking: Nemotron Cascade 3 did on three tries in a
 * row, 2,050 tokens each against a 2,048-token budget, and its code-review
 * task sat with no report until the eval gave up (2026-12-24). The re-prompts
 * only made it plan again into the same wall. Judged on the engine's decode
 * count alone, like {@link reopenedThinkingLimitForRequest}.
 */
export function thinkingStoppedAtEngineBudget(
  body: Record<string, unknown>,
  reopenedLimit: number | null,
  decodedTokens: number | undefined,
): boolean {
  if (reopenedLimit === null || decodedTokens === undefined) return false;
  const budget = body.reasoning_budget_tokens;
  return typeof budget === 'number' && decodedTokens >= budget;
}

/** Prefer the engine's live decode count; fall back to the char estimate. */
export function estimateReasoningTokens(
  reasoningChars: number,
  engineDecodedTokens?: number,
): number {
  if (typeof engineDecodedTokens === 'number' && engineDecodedTokens > 0) {
    return engineDecodedTokens;
  }
  return Math.ceil(reasoningChars / REASONING_CHARS_PER_TOKEN);
}

/** User-channel corrective for the thinking-off retry. */
export function buildThinkingBudgetCorrective(hasTools: boolean): string {
  return hasTools
    ? '[runtime] Your thinking ran past its budget and was cut off. Thinking is off for this reply. Do not plan again: make your next tool call now, or give your answer if the work is done.'
    : '[runtime] Your thinking ran past its budget and was cut off. Thinking is off for this reply. Do not plan again: give your answer now.';
}
