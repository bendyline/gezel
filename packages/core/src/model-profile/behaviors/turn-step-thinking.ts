/**
 * `turn.step-thinking` — marker behavior, on by default for the `medium`
 * tier (registry.ts `SCOPED_DEFAULT_BEHAVIORS`). In an unattended send, each
 * request after the first (they follow tool results) thinks on
 * `reducedThinkingBudget` of the session's budget, a quarter of it. The
 * first request of each send keeps the whole budget for planning. Attended
 * chats are never touched.
 *
 * Why: on the unattended long-write scenario (2026-12-10) Qwen 3.6 35B-A3B
 * spent about 132k of its ~157k generated tokens thinking, a median of 3,500
 * before each step, most of them before one debugging command whose
 * arguments were a hundred tokens; the run hit its 90-minute ceiling. With
 * this on it passed in 31.6 minutes, and the short suite held 12/12 with 45%
 * less output. On Qwen 3.5 9B, whose budget is already 2,048, it saved little
 * and lost a pass, so `small` stays off. Remove it per run with
 * `GEZEL_REMOVE_BEHAVIORS=turn.step-thinking`; force it on another tier with
 * `GEZEL_FORCE_BEHAVIORS`. Read in the chat manager, which sets
 * `SendAndWaitOpts.reducedStepThinking`. The runs are in
 * evals/harbor/LEVERS.md.
 */

import type { Behavior } from '../types.js';

export const TurnStepThinking: Behavior = {
  id: 'turn.step-thinking',
  description:
    'In an unattended send, requests after a tool result think on a quarter of the thinking budget; the first request keeps all of it. On by default for medium models.',
};
