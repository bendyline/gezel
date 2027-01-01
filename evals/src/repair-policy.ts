import type { EvalScenario } from './types.ts';

/**
 * Who may send the model feedback during a trial.
 *
 * - `harness`: the grader's own findings go back to the model: which checks
 *   failed, the grader's failure text, per-scenario repair directives, a
 *   recruited Developer when no one is writing the file. A diagnostic
 *   setting, never a published score: in the 2026-12-23 seven-model round
 *   207 of 570 passes came after this feedback, and some of it named the
 *   answer (large-pr-review was told which API its review had wrongly
 *   called missing).
 * - `review`: the default. The harness still reviews the result and sends
 *   feedback, but only what a reviewer without the answer key could see: the
 *   file is missing, it does not parse, the page throws, or an observation
 *   the scenario declares as observable. Never a signal name, an expected
 *   value or the fix. See [review-feedback.ts](./review-feedback.ts).
 * - `runtime`: no harness feedback at all; the product's own gates, retries
 *   and stall handling decide.
 */
export type RepairPolicy = 'harness' | 'review' | 'runtime';

export const REPAIR_POLICIES: readonly RepairPolicy[] = ['harness', 'review', 'runtime'];

/** The policy a trial runs under when neither the scenario nor the run names one. */
export const DEFAULT_REPAIR_POLICY: RepairPolicy = 'review';

/**
 * Whether the harness may send the grader's own findings, coach, recruit, or
 * end a trial on a grader plateau. `undefined` is the behavior before
 * `review` existed, for modules and tests that build a context directly; the
 * runner always resolves a policy first (see {@link withDefaultRepairPolicy}).
 */
export function harnessCoaches(policy: RepairPolicy | undefined): boolean {
  return policy === undefined || policy === 'harness';
}

/**
 * Apply a trial-level `--repair-policy` to a scenario.
 *
 * The runner's repair channel — re-engage nudges, plateau kills,
 * poisoned-session recovery — applies to every scenario, so the override
 * does too. An earlier version skipped scenarios that did not declare
 * `repairPolicy` themselves, on the theory that only craftbook scenarios
 * took part; the breadth run of 2026-09-18 then re-engaged a Meester-driven
 * authoring scenario under a campaign that was meant to leave the runtime
 * alone. A scenario's own `runtime` declaration is kept as is.
 *
 * Why an override exists at all: the generalist A/B dry run (2026-09-18)
 * showed the default `harness` policy measuring itself instead of the
 * runtime. Twenty milliseconds after a five-step invoice book was dispatched
 * the harness told its owner, in a plain session, that the task "has not
 * reached a terminal step"; two minutes in it recruited a Developer to write
 * the book's LAST deliverable because the owner's role did not score as an
 * implementer; the trial was then failed on that Developer's file while the
 * real task sat on step one. `runtime` leaves the craftbook's own gates,
 * retries and stall sweep in charge and lets the watchdogs bound a hang.
 */
export function withRepairPolicy(
  scenario: EvalScenario,
  policy: RepairPolicy | undefined,
): EvalScenario {
  if (policy === undefined) return scenario;
  if (scenario.repairPolicy === policy) return scenario;
  return { ...scenario, repairPolicy: policy };
}

/**
 * Give a scenario that declares no policy the default one, so every trial
 * records the policy it ran under and no trial falls back to `harness` by
 * omission.
 */
export function withDefaultRepairPolicy(scenario: EvalScenario): EvalScenario {
  if (scenario.repairPolicy) return scenario;
  return { ...scenario, repairPolicy: DEFAULT_REPAIR_POLICY };
}
