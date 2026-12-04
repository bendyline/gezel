/**
 * The one context-window policy every local turn shares.
 *
 * There was a threshold per mechanism: the pre-turn summary at 70% of the
 * window (85% for MLX), the mid-turn fold at 70%, the tool-output budget at
 * 75% counted at a different chars-per-token, and a forced fold wherever that
 * budget ran short, which in practice was near 55%. The context meter showed
 * the first, tool-carrying threads compacted at the last, and across 1,950
 * eval logs the summary never ran once.
 *
 * Now there is one limit: the share of the window a prompt may fill, with the
 * rest kept for the reply. Everything is measured against it in the same
 * tokens, and each mechanism acts at the point its own job requires:
 *
 *  - tool output is budgeted up to the limit;
 *  - a turn makes room mid-flight when its next tool result would not fit;
 *  - a new turn compacts before it starts when it would begin with less than
 *    one useful tool result of room, which is the same point the mid-turn
 *    rule would reach on its first step. Between turns the engine is free, so
 *    that is where the summary runs, and it runs first.
 */

/** Share of the window a prompt may fill; the rest is the reply's. */
export const DEFAULT_CONTEXT_COMPACT_RATIO = 0.85;
const MIN_CONTEXT_COMPACT_RATIO = 0.3;
const MAX_CONTEXT_COMPACT_RATIO = 0.98;

/** Room a turn needs before it starts: one tool result worth reading. */
const TURN_ROOM_TOKENS = 3_000;
const TURN_ROOM_WINDOW_SHARE = 0.1;
/**
 * Tokens the tool-output budget always holds back for message framing and
 * chat-template overhead the character count never sees.
 */
export const TOOL_BUDGET_RESERVE_TOKENS = 512;

/** Chars per token before the engine has reported a count for this session. */
export const UNMEASURED_CHARS_PER_TOKEN = 4;
/**
 * Chars per token for text added since the engine's last count. Dense-leaning:
 * tool output (JSON, listings, code) runs 2.6-3.0, and under-counting what was
 * just appended is the mistake that overflows.
 */
export const ADDED_CHARS_PER_TOKEN = 3.2;
const PLAUSIBLE_CHARS_PER_TOKEN = { min: 1, max: 8 } as const;

const environment = typeof process === 'undefined' ? undefined : process.env;

/**
 * The limit as a share of the window. `GEZEL_CONTEXT_COMPACT_RATIO` overrides
 * the default for a daemon, which is how the eval sweep compares values.
 */
export function contextCompactRatio(): number {
  const raw = environment?.GEZEL_CONTEXT_COMPACT_RATIO;
  if (raw === undefined || raw.trim() === '') return DEFAULT_CONTEXT_COMPACT_RATIO;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_CONTEXT_COMPACT_RATIO;
  return Math.min(MAX_CONTEXT_COMPACT_RATIO, Math.max(MIN_CONTEXT_COMPACT_RATIO, parsed));
}

/** Tokens a prompt may occupy in a window of `numCtx`. */
export function contextLimitTokens(numCtx: number): number {
  return Math.floor(numCtx * contextCompactRatio());
}

/**
 * How much of the limit tool output may fill in a session that has only a
 * character count to go on (Ollama, a paired server or the machine engine).
 * Dense output runs a third more tokens than its characters suggest, and
 * those sessions cannot shorten a result the engine then refuses: the whole
 * turn is compacted and run again, tools included. At the default limit this
 * is the three quarters of the window they budgeted to before there was one.
 */
const UNMEASURED_TOOL_OUTPUT_SHARE = 0.88;

/** {@link contextLimitTokens} for tool output in a session that counts characters. */
export function unmeasuredToolOutputLimitTokens(numCtx: number): number {
  return Math.floor(contextLimitTokens(numCtx) * UNMEASURED_TOOL_OUTPUT_SHARE);
}

/** Tokens of room a turn should have under the limit before it starts. */
export function turnRoomTokens(numCtx: number): number {
  return Math.min(TURN_ROOM_TOKENS, Math.floor(numCtx * TURN_ROOM_WINDOW_SHARE));
}

/**
 * Prompt size at which a new turn compacts first: where the tool budget
 * would hold less than a turn's room, so this check is never later than the
 * mid-turn one it has to run ahead of.
 */
export function turnStartCompactTokens(numCtx: number): number {
  return Math.max(
    0,
    contextLimitTokens(numCtx) - turnRoomTokens(numCtx) - TOOL_BUDGET_RESERVE_TOKENS,
  );
}

/** The same point as a share of the window, for the context meter. */
export function turnStartCompactRatio(numCtx: number): number {
  if (!(numCtx > 0)) return contextCompactRatio();
  return Math.round((turnStartCompactTokens(numCtx) / numCtx) * 100) / 100;
}

/** The engine's own count of a prompt, beside the character count it was estimated from. */
export interface PromptTokenAnchor {
  chars: number;
  tokens: number;
}

/**
 * An anchor from an engine-reported count, or null when the pair is not
 * believable (a request sent with a different tool surface than the estimate
 * counted, or a count of zero).
 */
export function promptTokenAnchor(chars: number, tokens: number): PromptTokenAnchor | null {
  if (!(chars > 0) || !(tokens > 0)) return null;
  const ratio = chars / tokens;
  if (ratio < PLAUSIBLE_CHARS_PER_TOKEN.min || ratio > PLAUSIBLE_CHARS_PER_TOKEN.max) return null;
  return { chars, tokens };
}

/**
 * Tokens in a prompt of `chars` characters.
 *
 * Characters over four was the only estimate there was, and it was never
 * checked against the counts the engine returns with every reply. One file
 * read tokenized at 1.2 characters per token: the estimate said 31,112 tokens,
 * the engine counted 79,799, and the turn died. With an anchor, the estimate
 * is the engine's last count plus what has been added since, at a dense rate.
 */
export function estimatePromptTokens(chars: number, anchor?: PromptTokenAnchor | null): number {
  if (!anchor) return Math.ceil(chars / UNMEASURED_CHARS_PER_TOKEN);
  if (chars >= anchor.chars) {
    return anchor.tokens + Math.ceil((chars - anchor.chars) / ADDED_CHARS_PER_TOKEN);
  }
  return Math.ceil(anchor.tokens * (chars / anchor.chars));
}

/** Characters one token stands for in this prompt, as last measured. */
export function measuredCharsPerToken(anchor?: PromptTokenAnchor | null): number {
  return anchor ? anchor.chars / anchor.tokens : UNMEASURED_CHARS_PER_TOKEN;
}
