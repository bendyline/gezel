/**
 * Meshbench scoring. Nothing is blended into one opaque number. Each outcome passes or fails a
 * funnel (usable → identified blind → features present → soundly built), and the headline is the
 * conjunction: the share of outcomes a person would accept,
 *
 *   acceptable = usable ∧ identified ∧ checklist ≥ 0.7 ∧ construction ≥ 2 (of 4).
 *
 * Craft (the three axes' mean) and features (the checklist share) are reported beside it, and
 * pairwise ratings beside those. Infrastructure failures are excluded, never scored as zero.
 *
 * Intervals come from one cluster bootstrap: cases are resampled within family and trials within
 * each drawn case, so repeats of one case never count as independent evidence. Family and tier
 * margins use the same bootstrap; the cross of the two (about two cases a cell) is never reported.
 */
import type { BenchCaseOutcome } from '@bendyline/gezel/eval';
import { holm, pairedEffect } from '../ab-stats.ts';
import { type Interval, interval, mean, mulberry32 } from '../bench/bootstrap.ts';
import type { DefectLabel, JudgedOutcomeRecord } from './judge.ts';
import { checklistScore } from './judge.ts';

export const ACCEPTABLE = { checklist: 0.7, construction: 2 } as const;

export interface CaseMeta {
  readonly family: string;
  readonly tier: number;
  readonly tags: readonly string[];
}

/** One outcome, scored. */
export interface ScoredOutcome {
  readonly contestant: string;
  readonly caseId: string;
  readonly family: string;
  readonly tier: number;
  readonly trial: number;
  readonly usable: boolean;
  /** A verdict exists (or the outcome is unusable, which needs none). */
  readonly judged: boolean;
  readonly identified: boolean;
  readonly checklist: number;
  readonly axes: {
    readonly proportions: number;
    readonly construction: number;
    readonly appearance: number;
  };
  /** Mean axis over 4, 0–1. */
  readonly craft: number;
  readonly acceptable: boolean;
  readonly defects: readonly DefectLabel[];
  /** Weighted lint score of the final attempt, 0–1 (diagnostic). */
  readonly lint: number;
  readonly lintFailures: readonly string[];
  readonly rounds: number;
  readonly finalRound: number | null;
  readonly outputTokens: number;
  readonly seconds: number;
  readonly stage: string;
}

function lintScore(outcome: BenchCaseOutcome): { score: number; failures: string[] } {
  const weighted = outcome.checks.filter((check) => check.weight > 0);
  const total = weighted.reduce((n, check) => n + check.weight, 0);
  return {
    score:
      total === 0 ? 1 : weighted.reduce((n, check) => n + check.weight * check.score, 0) / total,
    failures: outcome.checks.filter((check) => check.score < 1).map((check) => check.id),
  };
}

/** Scores one outcome; null for an infrastructure failure, which says nothing about the model. */
export function scoreOutcome(
  contestant: string,
  outcome: BenchCaseOutcome,
  meta: CaseMeta,
  record: JudgedOutcomeRecord | null,
): ScoredOutcome | null {
  if (outcome.error?.class === 'infra') return null;
  const lint = lintScore(outcome);
  const tokens = outcome.calls.reduce((n, call) => n + (call.completionTokens ?? 0), 0);
  const base = {
    contestant,
    caseId: outcome.caseId,
    family: meta.family,
    tier: meta.tier,
    trial: outcome.trial,
    lint: outcome.usable ? lint.score : 0,
    lintFailures: outcome.usable ? lint.failures : [],
    rounds: outcome.trace?.length ?? outcome.calls.length,
    finalRound: typeof outcome.metrics?.finalRound === 'number' ? outcome.metrics.finalRound : null,
    outputTokens: tokens,
    seconds: outcome.ms / 1000,
    stage: outcome.usable ? 'built' : (outcome.trace?.at(-1)?.stage ?? 'no answer'),
  };
  if (!outcome.usable) {
    return {
      ...base,
      usable: false,
      judged: true,
      identified: false,
      checklist: 0,
      axes: { proportions: 0, construction: 0, appearance: 0 },
      craft: 0,
      acceptable: false,
      defects: [],
    };
  }
  const verdict = record && !record.error ? record.verdict : undefined;
  if (!verdict || !outcome.judgeInput?.checklist) {
    return {
      ...base,
      usable: true,
      judged: false,
      identified: false,
      checklist: 0,
      axes: { proportions: 0, construction: 0, appearance: 0 },
      craft: 0,
      acceptable: false,
      defects: [],
    };
  }
  const checklist = checklistScore(outcome.judgeInput.checklist, verdict.checklist);
  const identified = record?.identification?.identified ?? false;
  const craft =
    (verdict.axes.proportions + verdict.axes.construction + verdict.axes.appearance) / 12;
  return {
    ...base,
    usable: true,
    judged: record?.identification !== undefined,
    identified,
    checklist,
    axes: verdict.axes,
    craft,
    acceptable:
      identified &&
      checklist >= ACCEPTABLE.checklist &&
      verdict.axes.construction >= ACCEPTABLE.construction,
    defects: verdict.defects,
  };
}

export type Metric = (row: ScoredOutcome) => number;
export const METRICS = {
  acceptable: (row: ScoredOutcome) => (row.acceptable ? 1 : 0),
  usable: (row: ScoredOutcome) => (row.usable ? 1 : 0),
  identified: (row: ScoredOutcome) => (row.identified ? 1 : 0),
  features: (row: ScoredOutcome) => row.checklist,
  craft: (row: ScoredOutcome) => row.craft,
  lint: (row: ScoredOutcome) => row.lint,
} satisfies Record<string, Metric>;
export type MetricName = keyof typeof METRICS;

/** family → case → trial values */
function nest(rows: readonly ScoredOutcome[], metric: Metric): Map<string, Map<string, number[]>> {
  const out = new Map<string, Map<string, number[]>>();
  for (const row of rows) {
    const cases = out.get(row.family) ?? new Map<string, number[]>();
    cases.set(row.caseId, [...(cases.get(row.caseId) ?? []), metric(row)]);
    out.set(row.family, cases);
  }
  return out;
}

/** Mean over cases of each case's mean over trials. */
export function caseMean(rows: readonly ScoredOutcome[], metric: Metric): number {
  const cases = new Map<string, number[]>();
  for (const row of rows) cases.set(row.caseId, [...(cases.get(row.caseId) ?? []), metric(row)]);
  return mean([...cases.values()].map(mean));
}

/** A cluster-bootstrap interval for the case mean: cases within family, then trials within case. */
export function clusterInterval(
  rows: readonly ScoredOutcome[],
  metric: Metric,
  options: { iterations?: number; seed?: number } = {},
): Interval {
  const nested = [...nest(rows, metric).values()].map((cases) => [...cases.values()]);
  if (nested.length === 0) return [Number.NaN, Number.NaN];
  const random = mulberry32(options.seed ?? 0x5eed);
  const draws: number[] = [];
  for (let i = 0; i < (options.iterations ?? 2000); i += 1) {
    const caseMeans: number[] = [];
    for (const cases of nested) {
      for (let n = 0; n < cases.length; n += 1) {
        const trials = cases[Math.floor(random() * cases.length)]!;
        caseMeans.push(mean(trials.map(() => trials[Math.floor(random() * trials.length)]!)));
      }
    }
    draws.push(mean(caseMeans));
  }
  return interval(draws);
}

export interface MetricSummary {
  readonly value: number;
  readonly ci: Interval;
}

export interface ContestantSummary {
  readonly contestant: string;
  readonly outcomes: number;
  readonly cases: number;
  readonly infraExcluded: number;
  readonly judgedShare: number;
  readonly metrics: Readonly<Record<MetricName, MetricSummary>>;
  readonly families: Readonly<Record<string, MetricSummary>>;
  readonly tiers: Readonly<Record<string, MetricSummary>>;
  /** Outcomes reaching each funnel stage, as shares of all scored outcomes. */
  readonly funnel: {
    readonly usable: number;
    readonly identified: number;
    readonly features: number;
    readonly acceptable: number;
  };
  /** How often each defect label appears, per judged outcome. */
  readonly defects: Readonly<Record<string, number>>;
  /** Where unusable outcomes stopped: extract, parse, compile, build, glb, done. */
  readonly failedAt: Readonly<Record<string, number>>;
  /**
   * How often each lint check failed, per usable outcome. Read beside the judge's defects:
   * `grounded` catches whole models off the ground, which the judge often misses.
   */
  readonly lintFailures: Readonly<Record<string, number>>;
  readonly medianOutputTokens: number | null;
  readonly medianSeconds: number | null;
}

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function summarizeContestant(
  contestant: string,
  rows: readonly ScoredOutcome[],
  infraExcluded: number,
  options: { iterations?: number } = {},
): ContestantSummary {
  const summary = (
    subset: readonly ScoredOutcome[],
    metric: Metric,
    seed: number,
  ): MetricSummary => ({
    value: caseMean(subset, metric),
    ci: clusterInterval(subset, metric, { seed, iterations: options.iterations ?? 2000 }),
  });
  const metrics = Object.fromEntries(
    (Object.keys(METRICS) as MetricName[]).map((name, i) => [
      name,
      summary(rows, METRICS[name], 0x5eed + i),
    ]),
  ) as Record<MetricName, MetricSummary>;
  const families = Object.fromEntries(
    [...new Set(rows.map((r) => r.family))].map((family) => [
      family,
      summary(
        rows.filter((r) => r.family === family),
        METRICS.acceptable,
        17,
      ),
    ]),
  );
  const tiers = Object.fromEntries(
    [...new Set(rows.map((r) => r.tier))].sort().map((tier) => [
      `tier-${tier}`,
      summary(
        rows.filter((r) => r.tier === tier),
        METRICS.acceptable,
        23,
      ),
    ]),
  );
  const judged = rows.filter((r) => r.usable && r.judged);
  const defects: Record<string, number> = {};
  for (const row of judged)
    for (const d of row.defects) defects[d] = (defects[d] ?? 0) + 1 / judged.length;
  const failedAt: Record<string, number> = {};
  for (const row of rows.filter((r) => !r.usable))
    failedAt[row.stage] = (failedAt[row.stage] ?? 0) + 1;
  const usableRows = rows.filter((r) => r.usable);
  const lintFailures: Record<string, number> = {};
  for (const row of usableRows) {
    for (const check of row.lintFailures) {
      lintFailures[check] = (lintFailures[check] ?? 0) + 1 / usableRows.length;
    }
  }
  const n = rows.length || 1;
  return {
    contestant,
    outcomes: rows.length,
    cases: new Set(rows.map((r) => r.caseId)).size,
    infraExcluded,
    judgedShare: rows.filter((r) => r.judged).length / n,
    metrics,
    families,
    tiers,
    funnel: {
      usable: rows.filter((r) => r.usable).length / n,
      identified: rows.filter((r) => r.identified).length / n,
      features: rows.filter((r) => r.identified && r.checklist >= ACCEPTABLE.checklist).length / n,
      acceptable: rows.filter((r) => r.acceptable).length / n,
    },
    defects,
    failedAt,
    lintFailures,
    medianOutputTokens: median(rows.map((r) => r.outputTokens)),
    medianSeconds: median(rows.map((r) => r.seconds)),
  };
}

export interface ContrastResult {
  readonly name: string;
  readonly model: string;
  readonly control: string;
  readonly treatment: string;
  readonly metric: MetricName;
  /** Cases both contestants answered. */
  readonly cases: number;
  readonly meanDelta: number | null;
  readonly ci: readonly [number, number] | null;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly p: number;
  /** Holm-adjusted across the contrasts given together. */
  readonly pHolm: number;
}

/**
 * Paired contrasts: per case, the treatment's mean over trials minus the control's, bootstrapped
 * within family, with an exact sign test; Holm-adjusted across the set.
 */
export function contrasts(
  specs: readonly {
    name: string;
    model: string;
    control: string;
    treatment: string;
    metric?: MetricName;
  }[],
  rowsFor: (contestant: string) => readonly ScoredOutcome[],
): ContrastResult[] {
  const results = specs.map((spec) => {
    const metric = METRICS[spec.metric ?? 'acceptable'];
    const byCase = (rows: readonly ScoredOutcome[]) => {
      const cases = new Map<string, { family: string; values: number[] }>();
      for (const row of rows) {
        const entry = cases.get(row.caseId) ?? { family: row.family, values: [] };
        entry.values.push(metric(row));
        cases.set(row.caseId, entry);
      }
      return cases;
    };
    const control = byCase(rowsFor(spec.control));
    const treatment = byCase(rowsFor(spec.treatment));
    const shared = [...treatment.keys()].filter((id) => control.has(id)).sort();
    const deltas = shared.map(
      (id) => mean(treatment.get(id)!.values) - mean(control.get(id)!.values),
    );
    const effect = pairedEffect(deltas, {
      strata: shared.map((id) => treatment.get(id)!.family),
      iterations: 5000,
    });
    return {
      name: spec.name,
      model: spec.model,
      control: spec.control,
      treatment: spec.treatment,
      metric: spec.metric ?? 'acceptable',
      cases: shared.length,
      meanDelta: effect.meanDelta,
      ci: effect.bootstrap ? ([effect.bootstrap.low, effect.bootstrap.high] as const) : null,
      wins: effect.wins,
      losses: effect.losses,
      ties: effect.ties,
      p: effect.signTestP,
      pHolm: Number.NaN,
    };
  });
  const adjusted = holm(results.map((r) => r.p));
  return results.map((r, i) => ({ ...r, pHolm: adjusted[i] ?? Number.NaN }));
}
