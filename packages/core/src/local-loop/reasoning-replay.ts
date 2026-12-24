/**
 * Whether a model gets its own earlier reasoning back in every request
 * (`tuning.reasoning.replayHistory`).
 *
 * Some chat templates render a past assistant message that carries no
 * reasoning as `<think></think>`. The loops drop reasoning by default, so such
 * a model reads a history of itself never thinking, copies it, stops
 * reasoning and repeats the same call. Nemotron Cascade 3 on 2026-12-23,
 * finishing a small tool job across three turns: 2 of 6 with the reasoning
 * dropped, 2 of 6 with it kept only until the turn ended, 5 of 6 with it kept
 * for the whole conversation.
 *
 * It lives in the tuning, not in a model behavior, because the tuning is what
 * reaches the machine engine, which rebuilds each forward pass from the
 * transcript it is sent.
 */
export function replaysReasoning(
  tuning: { reasoning?: { replayHistory?: boolean } } | undefined,
): boolean {
  return tuning?.reasoning?.replayHistory === true;
}
