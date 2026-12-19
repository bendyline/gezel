/**
 * Liniebench's numbers: how well models review code for security in Linie, and which way of asking
 * them works best. Linie's pack decides each case with an answer key, so there is no judge.
 *
 * A contestant is `<model>@<arm>`. The score is docbench's: the weighted mean of the families that
 * ran, with one nested bootstrap (cases, then trials). Arms are compared case by case within a
 * model, with Holm's adjustment over a model's arms.
 */
import type { BenchCaseOutcome, BenchPackManifest } from '@bendyline/gezel/eval';
import { holm, pairedEffect } from '../ab-stats.ts';
import { type Interval, assignBands, mean } from '../bench/bootstrap.ts';
import { type ModelScore, caseScore, scoreModel } from '../docbench/score.ts';
import { parseContestant } from '../meshbench/generate.ts';
import { PRODUCT_ARM } from './pack.ts';

export const LINIEBENCH_SUMMARY_SCHEMA_VERSION = 1;

export interface LiniebenchRow {
  readonly contestant: string;
  readonly model: string;
  readonly arm: string;
  /** 0–100. */
  readonly score: number;
  readonly ci: Interval;
  /** Rank band among the models on the same arm: overlapping ranges share one. */
  readonly band: number;
  /** 0–1 for each family, also those that do not count toward the score. */
  readonly families: Readonly<Record<string, number>>;
  readonly usableRate: number;
  readonly cases: number;
  /** Questions and answer tokens for each case, which hold on every computer. */
  readonly questionsPerCase: number;
  readonly answerTokensPerCase: number;
  readonly infraFailures: number;
}

export interface ArmContrast {
  readonly model: string;
  readonly arm: string;
  readonly cases: number;
  /** Mean difference with the product arm, in points of 100. */
  readonly points: number;
  readonly ci: Interval | null;
  readonly wins: number;
  readonly losses: number;
  readonly p: number;
  /** Adjusted over the arms of the model. */
  readonly pHolm: number;
}

export interface LiniebenchSummary {
  readonly schemaVersion: typeof LINIEBENCH_SUMMARY_SCHEMA_VERSION;
  readonly runId: string;
  readonly pack: { readonly version: string; readonly fixtures?: { id: string; sha256: string } };
  readonly launchContext: number;
  readonly rows: readonly LiniebenchRow[];
  readonly contrasts: readonly ArmContrast[];
}

export type Outcomes = ReadonlyMap<string, readonly BenchCaseOutcome[]>;

export function summarizeRound(
  manifest: BenchPackManifest,
  outcomes: Outcomes,
  round: Pick<LiniebenchSummary, 'runId' | 'launchContext'>,
): LiniebenchSummary {
  const scored = [...outcomes]
    .filter(([, list]) => list.length > 0)
    .map(([contestant, list]) => ({
      ...{ contestant, list, ...parseContestant(contestant) },
      result: scoreModel(manifest, list, new Map()),
    }));
  const bands = new Map<string, number>();
  for (const arm of new Set(scored.map((item) => item.arm))) {
    const field = scored
      .filter((item) => item.arm === arm && Number.isFinite(item.result.docbench))
      .map(({ contestant, result }) => ({
        id: contestant,
        score: result.docbench,
        ci: result.ci,
      }));
    for (const [id, band] of assignBands(field)) bands.set(id, band);
  }
  return {
    schemaVersion: LINIEBENCH_SUMMARY_SCHEMA_VERSION,
    ...round,
    pack: {
      version: manifest.version,
      ...(manifest.fixtures ? { fixtures: manifest.fixtures } : {}),
    },
    rows: scored
      .map((item) => row(item, bands.get(item.contestant) ?? 0))
      .sort((a, b) => b.score - a.score),
    contrasts: [...new Set(scored.map((item) => item.model))].flatMap((model) =>
      contrastsFor(model, manifest, outcomes),
    ),
  };
}

function row(
  item: {
    contestant: string;
    model: string;
    arm: string;
    list: readonly BenchCaseOutcome[];
    result: ModelScore;
  },
  band: number,
): LiniebenchRow {
  const { contestant, model, arm, list, result } = item;
  const tokens = (outcome: BenchCaseOutcome) =>
    outcome.calls.reduce((sum, call) => sum + (call.completionTokens ?? 0), 0);
  return {
    ...{ contestant, model, arm, band },
    score: result.docbench,
    ci: result.ci,
    families: Object.fromEntries(
      Object.entries(result.families).map(([id, family]) => [id, family.score]),
    ),
    usableRate: result.usableRate,
    cases: Object.values(result.tasks).reduce((sum, task) => sum + task.cases, 0),
    questionsPerCase: mean(list.map((outcome) => outcome.calls.length)),
    answerTokensPerCase: mean(list.map(tokens)),
    infraFailures: Object.values(result.tasks).reduce((sum, task) => sum + task.infraFailures, 0),
  };
}

/** Each arm of a model against the product arm, on the cases that both ran and that count. */
function contrastsFor(
  model: string,
  manifest: BenchPackManifest,
  outcomes: Outcomes,
): ArmContrast[] {
  const baseline = caseMeans(manifest, outcomes.get(`${model}@${PRODUCT_ARM}`) ?? []);
  const found = [...outcomes].flatMap(([contestant, list]) => {
    const { model: owner, arm } = parseContestant(contestant);
    if (owner !== model || arm === PRODUCT_ARM) return [];
    const pairs = [...caseMeans(manifest, list)].flatMap(([id, { score, family }]) => {
      const before = baseline.get(id);
      return before ? [{ delta: score - before.score, family }] : [];
    });
    if (pairs.length === 0) return [];
    const effect = pairedEffect(
      pairs.map((pair) => pair.delta),
      { strata: pairs.map((pair) => pair.family) },
    );
    const { bootstrap, wins, losses, signTestP: p } = effect;
    const ci: Interval | null = bootstrap ? [100 * bootstrap.low, 100 * bootstrap.high] : null;
    const points = 100 * (effect.meanDelta ?? 0);
    return [{ model, arm, cases: pairs.length, points, ci, wins, losses, p }];
  });
  const adjusted = holm(found.map((contrast) => contrast.p));
  return found.map((contrast, index) => ({ ...contrast, pHolm: adjusted[index] ?? contrast.p }));
}

/**
 * A case's mean over its trials, for the families that count toward the score. On flaws of real
 * projects, a claim that appears only after the fix counts against an arm. Otherwise one that just
 * claims more would win.
 */
function caseMeans(
  manifest: BenchPackManifest,
  outcomes: readonly BenchCaseOutcome[],
): Map<string, { score: number; family: string }> {
  const trials = new Map<string, { scores: number[]; family: string }>();
  for (const outcome of outcomes) {
    const task = manifest.tasks.find(({ id }) => id === outcome.taskId);
    const family = manifest.families.find(({ id }) => id === task?.family);
    if (!task || !family || family.weight === 0 || outcome.error?.class === 'infra') continue;
    const id = `${outcome.taskId}/${outcome.caseId}`;
    const entry = trials.get(id) ?? { scores: [], family: family.id };
    const { score } = caseScore(outcome, task, undefined);
    entry.scores.push(score - (outcome.metrics?.appeared ?? 0));
    trials.set(id, entry);
  }
  return new Map(
    [...trials].map(([id, { scores, family }]) => [id, { score: mean(scores), family }]),
  );
}

export function renderReport(summary: LiniebenchSummary, manifest: BenchPackManifest): string {
  const families = manifest.families.map(({ id, label }) => ({ id, label }));
  const percent = (value: number | undefined) =>
    value === undefined || Number.isNaN(value) ? '–' : `${Math.round(100 * value)}%`;
  const range = (ci: Interval) => `${ci[0].toFixed(0)}–${ci[1].toFixed(0)}`;
  const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(0)}`;
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  const table = (header: readonly string[], rows: readonly (readonly string[])[]) => [
    line(header),
    line(header.map(() => '---')),
    ...rows.map(line),
  ];
  const { fixtures, version } = summary.pack;
  const isOfficial = fixtures?.id === 'test';
  return `${[
    `# Liniebench ${version}: ${summary.runId}`,
    '',
    `Fixtures ${fixtures ? `\`${fixtures.id}\` (${fixtures.sha256.slice(0, 12)})` : 'unknown'}, ${summary.launchContext.toLocaleString('en-US')} tokens for each question. Decided by answer keys, without a judge.${isOfficial ? '' : ' Not the set for official scores.'}`,
    '',
    ...table(
      [
        ...['Band', 'Model', 'Arm', 'Score', '95% range'],
        ...families.map(({ label }) => label),
        ...['Usable', 'Questions a case', 'Answer tokens a case', 'Left out'],
      ],
      summary.rows.map((item) => [
        ...[
          String(item.band),
          item.model,
          item.arm,
          `**${item.score.toFixed(0)}**`,
          range(item.ci),
        ],
        ...families.map(({ id }) => percent(item.families[id])),
        percent(item.usableRate),
        item.questionsPerCase.toFixed(1),
        item.answerTokensPerCase.toFixed(0),
        String(item.infraFailures),
      ]),
    ),
    '',
    'Models in one band cannot be told apart. Bands compare models on the same arm.',
    ...(summary.contrasts.length === 0
      ? []
      : [
          '',
          `## Compared with \`${PRODUCT_ARM}\`, case by case`,
          '',
          ...table(
            ['Model', 'Arm', 'Points', '95% range', 'Better / worse', 'Cases', 'p', 'Adjusted p'],
            summary.contrasts.map((item) => [
              ...[item.model, item.arm, signed(item.points), item.ci ? range(item.ci) : '–'],
              ...[`${String(item.wins)} / ${String(item.losses)}`, String(item.cases)],
              ...[item.p.toFixed(3), item.pHolm.toFixed(3)],
            ]),
          ),
          '',
          'The p is from a sign test on the cases that differ, and is adjusted for the number of arms.',
        ]),
  ].join('\n')}\n`;
}
