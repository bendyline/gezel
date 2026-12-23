/**
 * Constrained-turn reasoning suppression, shared by the local engines.
 *
 * A "constrained turn" is one where the harness needs a specific tool call
 * promptly (the immediate-file-write surface being the common case). Long
 * reasoning is actively harmful there: it consumes the same output budget the
 * tool call needs, so the call truncates mid-argument and has to be salvaged
 * from partial markup.
 *
 * Two dials matter and BOTH have to move:
 *
 *  - `enable_thinking` — the on/off switch.
 *  - `reasoning_effort` / `reasoning_strength` — the DEPTH, which several
 *    templates resolve independently of the switch. Qwen 3.8's HF template
 *    resolves `reasoning_effort|default('xhigh')` inside its thinking branch,
 *    so a turn that isn't fully suppressed runs at the most expensive setting
 *    the model has.
 *
 * Setting only the switch is what let MLX and llama-cpp diverge on the same
 * model: llama-cpp downgraded depth to `low`, MLX left it at the template
 * default. Measured 2026-08-16 over 30 paired trials of qwen3.8-27b-q4 —
 * MLX produced 7.4x the reasoning volume (334,776 vs 45,335 chars), took 5.4x
 * longer to its first artifact (435s vs 81s median, p=0.002), used 2.4x the
 * turn budget, and needed 19 tool-call salvages against llama-cpp's zero.
 *
 * Keep the two engines calling this one function rather than re-deriving the
 * key set; the whole failure mode was one engine knowing something the other
 * didn't.
 */

/**
 * Chat-template variables that name reasoning DEPTH rather than an on/off
 * switch. A template typically reads exactly one of these; we downgrade
 * whichever the model actually declared instead of keeping a per-model branch.
 */
export const REASONING_DEPTH_TEMPLATE_KWARGS: ReadonlySet<string> = new Set([
  'reasoning_effort',
  'reasoning_strength',
]);

/** The value every depth dial is pinned to for a constrained turn. */
export const CONSTRAINED_TURN_REASONING_DEPTH = 'low';

/**
 * Models whose depth dial has a value that thinks least, matched by catalog-id
 * prefix so sibling quants inherit it. For these, `low` is the wrong value for
 * a turn with thinking off:
 *
 *  - Inkling 2 Mini's template has no `enable_thinking` switch. It reads only
 *    `reasoning_effort`, as a "Thinking effort level" line the model is free
 *    to ignore: `none` 0, `minimal` 0.1, `low` 0.2. At 0 it thinks MORE than
 *    at 0.1. On the same DocBlocks requests and seed, `minimal` thought
 *    188-830 tokens (mean ~540), `low` 231-1,004, and `none` ran every review
 *    past a 1,024-token budget; cut there, 6 of its replies came back empty
 *    (docbench 0.5.0 A/B, 2026-12-07). With `low`, an immediate-write turn
 *    reasoned past the 1,024-character limit and was aborted six times in a
 *    row (wikipedia-research-brief, 2026-11-27).
 *  - Qwen4's template has the switch but raises "Conflicting thinking
 *    settings" when the depth disagrees with it: `enable_thinking=false`
 *    renders only beside `reasoning_effort` `off` or no effort at all. Its
 *    levels are xhigh, high, low and off, and any other value raises too.
 *  - Mistral 5 always thinks: its levels are low, high and max. Its template
 *    reads `enable_thinking=false` as `low`, but only when no
 *    `reasoning_effort` came with it, so a turn with thinking off beside the
 *    catalog's `high` would think at `high`.
 */
const REASONING_OFF_DEPTH_BY_MODEL_PREFIX: ReadonlyArray<readonly [prefix: string, depth: string]> =
  [
    ['inkling', 'minimal'],
    ['qwen4-', 'off'],
    ['mistral-5-', 'low'],
  ];

/** This model's least-thinking depth value, when its template has one. */
function reasoningOffDepth(model: string | undefined): string | undefined {
  if (!model) return undefined;
  for (const [prefix, depth] of REASONING_OFF_DEPTH_BY_MODEL_PREFIX) {
    if (model.startsWith(prefix)) return depth;
  }
  return undefined;
}

/** The depth a constrained turn pins this model's declared dials to. */
export function constrainedTurnReasoningDepth(model: string | undefined): string {
  return reasoningOffDepth(model) ?? CONSTRAINED_TURN_REASONING_DEPTH;
}

/**
 * Downgrade every declared reasoning-depth kwarg on `body` to the model's
 * constrained-turn depth (`low`, or the off value named above). The model is
 * read from `body.model`, which both local engines set to the catalog id.
 *
 * Only rewrites keys the model already declared: writing a dial the template
 * does not read is at best inert and at worst raises inside the template (the
 * Qwen 3.8 jinja calls `raise_exception` on an unexpected effort value), so
 * inventing keys here would trade a silent divergence for a hard failure.
 *
 * Returns the keys it changed, so callers can log what actually moved rather
 * than asserting an effect they did not verify.
 */
export function downgradeReasoningDepthKwargs(
  body: Record<string, unknown>,
  model: string | undefined = typeof body.model === 'string' ? body.model : undefined,
): string[] {
  const declared = body.chat_template_kwargs;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) return [];
  const kwargs = declared as Record<string, unknown>;
  const depth = constrainedTurnReasoningDepth(model);
  const changed: string[] = [];
  for (const key of Object.keys(kwargs)) {
    if (!REASONING_DEPTH_TEMPLATE_KWARGS.has(key)) continue;
    if (kwargs[key] === depth) continue;
    kwargs[key] = depth;
    changed.push(key);
  }
  return changed;
}

/**
 * When a request turns thinking off, move every declared depth dial to the
 * model's off value, for the templates whose dial has one (the list above).
 * Every other model is left exactly as the earlier layers wrote it.
 *
 * Call it at each engine's final request boundary. Several layers write these
 * kwargs independently and any of them can leave `enable_thinking: false`
 * beside a reasoning level: a profile's `enableThinking: false` deep-merges
 * over the catalog base's `reasoning_effort`, the OpenAI facade's
 * `withoutReasoning` writes `low`, and a constrained turn flips the switch
 * on whatever profile is active. On Qwen4 each of those failed in the
 * template instead of answering. On Inkling, which has no switch, the dial is
 * the only way to turn thinking down: all 249 DocBlocks requests that asked
 * for no reasoning went out at `low` and thought, and on the small reply caps
 * (charts, design briefs, slide wording) the thinking left no room for the
 * reply (docbench 0.5.0, 2026-12-06).
 *
 * Returns the keys it changed.
 */
export function alignReasoningDepthWithThinkingSwitch(
  body: Record<string, unknown>,
  model: string | undefined = typeof body.model === 'string' ? body.model : undefined,
): string[] {
  if (reasoningOffDepth(model) === undefined) return [];
  const declared = body.chat_template_kwargs;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) return [];
  if ((declared as Record<string, unknown>).enable_thinking !== false) return [];
  return downgradeReasoningDepthKwargs(body, model);
}

/**
 * The usual reasoning-effort scale, least thinking first. Templates name its
 * floor differently: Qwen4 says `off`, Mistral and Kolibri say `none`.
 */
const EFFORT_SCALE: Readonly<Record<string, number>> = Object.freeze({
  none: 0,
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
});

/** Where an effort sits on the usual scale; undefined for a name outside it. */
export function reasoningEffortRank(effort: string): number | undefined {
  return EFFORT_SCALE[effort.trim().toLowerCase()];
}

/** The reasoning-depth variable a template-kwargs record declares, if any. */
export function declaredReasoningDepthKwarg(
  kwargs: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!kwargs) return undefined;
  return Object.keys(kwargs).find((key) => REASONING_DEPTH_TEMPLATE_KWARGS.has(key));
}

/**
 * The model's value for a requested effort: the same name; else the nearest
 * level at or below it on the usual scale, else the nearest above, as
 * `clampReasoningEffort` picks for cloud models. A request to think never
 * lands on a level that turns thinking off, and a request not to think lands
 * on the model's off level, or its least-thinking one. Undefined when the
 * request names nothing on the scale and nothing the model has.
 */
export function matchReasoningEffortLevel(
  requested: string,
  levels: readonly string[],
): string | undefined {
  const wanted = requested.trim().toLowerCase();
  const same = levels.find((level) => level.toLowerCase() === wanted);
  if (same !== undefined) return same;
  const rank = reasoningEffortRank(wanted);
  if (rank === undefined) return undefined;
  const ranked = levels
    .map((level) => ({ level, rank: reasoningEffortRank(level) }))
    .filter((entry): entry is { level: string; rank: number } => entry.rank !== undefined)
    .sort((a, b) => a.rank - b.rank);
  if (rank === 0) return ranked[0]?.level;
  const thinking = ranked.filter((entry) => entry.rank > 0);
  const below = thinking.filter((entry) => entry.rank <= rank).at(-1);
  return (below ?? thinking[0])?.level;
}
