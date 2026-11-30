/**
 * The meshbench report: summary.json for machines and report.md for people. Numbers that rest on
 * an unvalidated or uncalibrated judge say so at the top.
 */
import { type Interval, assignBands, interval, mean, mulberry32 } from '../bench/bootstrap.ts';
import type { BradleyTerryReport } from './bradley-terry.ts';
import type { DecidedPair } from './judging.ts';
import { flipRate } from './judging.ts';
import { ACCEPTABLE, type ContestantSummary, type ContrastResult } from './score.ts';

export interface MeshbenchValiditySummary {
  readonly judge: string;
  readonly secondJudge: string;
  readonly pass: boolean;
  readonly retestSd: number | null;
  readonly alpha: Readonly<Record<string, number | null>>;
  readonly defectsCaught: number | null;
  readonly controlsStable: number | null;
}

export interface CalibrationSummary {
  readonly pairs: number;
  readonly agreement: number | null;
  readonly kappa: number | null;
  readonly kappaCi: Interval | null;
  readonly pass: boolean;
}

export interface MeshbenchSummary {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly createdAt: string;
  readonly pack: {
    readonly id: string;
    readonly version: string;
    readonly fixtures?: { id: string; sha256: string };
  };
  readonly judge: string;
  readonly identifier: string;
  readonly launchContext: number;
  readonly device: unknown;
  readonly harnessCommit: string | null;
  readonly bestFormat: Readonly<Record<string, string>>;
  readonly contestants: readonly (ContestantSummary & {
    readonly band: number;
    readonly rating?: BradleyTerryReport['contestants'][number];
  })[];
  readonly contrasts: readonly ContrastResult[];
  readonly preferences: readonly PreferenceResult[];
  readonly pairwise: BradleyTerryReport | null;
  readonly flipRate: { readonly pairs: number; readonly changed: number } | null;
  readonly selfPreference: readonly SelfPreference[];
  readonly validity: MeshbenchValiditySummary | null;
  readonly calibration: CalibrationSummary | null;
  readonly publishable: boolean;
}

export interface PreferenceResult {
  readonly name: string;
  readonly treatment: string;
  readonly control: string;
  readonly comparisons: number;
  /** Share of comparisons the treatment won (ties half), with a cluster-bootstrap interval. */
  readonly winRate: number;
  readonly ci: Interval;
}

/** How often the treatment won its targeted comparisons, bootstrapped over cases. */
export function preferenceResults(
  decided: readonly DecidedPair[],
  targeted: readonly { name: string; control: string; treatment: string }[],
): PreferenceResult[] {
  return targeted.map((contrast) => {
    const rows = decided
      .filter((d) => d.y !== null && d.pair.purposes.includes(contrast.name))
      .map((d) => ({
        caseId: d.pair.caseId,
        family: d.pair.family,
        win: d.pair.x.contestant === contrast.treatment ? d.y! : 1 - d.y!,
      }));
    const byCase = new Map<string, number[]>();
    for (const row of rows) byCase.set(row.caseId, [...(byCase.get(row.caseId) ?? []), row.win]);
    const cases = [...byCase.values()];
    const random = mulberry32(0x9e3);
    const draws: number[] = [];
    for (let i = 0; i < 2000 && cases.length > 0; i += 1) {
      const sample: number[] = [];
      for (let n = 0; n < cases.length; n += 1)
        sample.push(mean(cases[Math.floor(random() * cases.length)]!));
      draws.push(mean(sample));
    }
    return {
      name: contrast.name,
      treatment: contrast.treatment,
      control: contrast.control,
      comparisons: rows.length,
      winRate: mean(cases.map(mean)),
      ci: interval(draws),
    };
  });
}

export interface SelfPreference {
  readonly contestant: string;
  /** Its win rate under each judge, on the comparisons both judged. */
  readonly byJudge: Readonly<Record<string, number>>;
  readonly comparisons: number;
}

const pct = (value: number) => (Number.isFinite(value) ? `${(value * 100).toFixed(0)}%` : '–');
const ci = (value: Interval) =>
  Number.isFinite(value[0]) ? `${(value[0] * 100).toFixed(0)}–${(value[1] * 100).toFixed(0)}` : '–';
const num = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value) ? '–' : value.toFixed(digits);

export function withBands(summaries: readonly ContestantSummary[]): Map<string, number> {
  return assignBands(
    summaries.map((s) => ({
      id: s.contestant,
      score: s.metrics.acceptable.value,
      ci: s.metrics.acceptable.ci,
    })),
  );
}

function isLocal(contestant: string): boolean {
  return !/^(claude|codex)-/u.test(contestant);
}

export function renderMeshbenchReport(
  summary: MeshbenchSummary,
  options: { readonly exploratoryArms: readonly string[] },
): string {
  const lines: string[] = [];
  const arm = (contestant: string) => contestant.slice(contestant.lastIndexOf('@') + 1);
  const model = (contestant: string) => contestant.slice(0, contestant.lastIndexOf('@'));
  const official = summary.contestants.filter(
    (c) => !options.exploratoryArms.includes(arm(c.contestant)),
  );
  lines.push(`# meshbench ${summary.runId}`, '');
  lines.push(
    `Pack ${summary.pack.id} ${summary.pack.version} (fixtures ${summary.pack.fixtures?.id ?? '?'} \`${summary.pack.fixtures?.sha256.slice(0, 12) ?? '?'}\`), judge ${summary.judge}, identification ${summary.identifier}, launch context ${String(summary.launchContext)} tokens.`,
    '',
  );
  const status: string[] = [];
  status.push(
    summary.validity
      ? summary.validity.pass
        ? `the judge passed its validity study (retest SD ${num(summary.validity.retestSd)}, planted defects caught ${pct(summary.validity.defectsCaught ?? Number.NaN)})`
        : '**the judge did not pass its validity study**'
      : '**no judge validity study for this judge yet**',
  );
  status.push(
    summary.calibration
      ? summary.calibration.pass
        ? `agreement with human labels passed (κ ${num(summary.calibration.kappa)} over ${String(summary.calibration.pairs)} pairs)`
        : `**agreement with human labels did not pass** (κ ${num(summary.calibration.kappa)} over ${String(summary.calibration.pairs)} pairs)`
      : '**no human labels yet**',
  );
  lines.push(
    `Status: ${status.join('; ')}. ${summary.publishable ? 'These scores are fit to publish.' : 'Read the scores as provisional.'}`,
    '',
  );
  if (summary.judge !== 'none') {
    const unjudged = summary.contestants
      .map((c) => ({ id: c.contestant, n: Math.round(c.outcomes * (1 - c.judgedShare)) }))
      .filter((c) => c.n > 0);
    const total = unjudged.reduce((n, c) => n + c.n, 0);
    if (total > 0) {
      lines.push(
        `**${total === 1 ? '1 model that built has no verdict and counts' : `${String(total)} models that built have no verdict and count`} as unacceptable** (${unjudged.map((c) => `${c.id} ${String(c.n)}`).join(', ')}). Run \`--stage judge\` again: it retries only those.`,
        '',
      );
    }
  }

  lines.push('## Can local models do this?', '');
  lines.push(
    `An outcome is **acceptable** when it built, a blind judge identified it among eight choices, at least ${pct(ACCEPTABLE.checklist)} of the requested features (weighted) are present, and construction scores at least ${String(ACCEPTABLE.construction)} of 4. Intervals are 95%, from a bootstrap over cases.`,
    '',
    '| Model | Best arm | Acceptable | Identified | Features | Craft | Built |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );
  const models = [...new Set(official.map((c) => model(c.contestant)))];
  for (const m of models) {
    const best = official
      .filter((c) => model(c.contestant) === m)
      .sort((a, b) => b.metrics.acceptable.value - a.metrics.acceptable.value)[0];
    if (!best) continue;
    lines.push(
      `| ${m}${isLocal(best.contestant) ? '' : ' (reference)'} | ${arm(best.contestant)} | **${pct(best.metrics.acceptable.value)}** (${ci(best.metrics.acceptable.ci)}) | ${pct(best.metrics.identified.value)} | ${pct(best.metrics.features.value)} | ${pct(best.metrics.craft.value)} | ${pct(best.metrics.usable.value)} |`,
    );
  }
  lines.push('');

  lines.push('## Every contestant', '');
  lines.push(
    "A contestant is a model asked one way. Bands group contestants whose acceptable-rate intervals overlap the band leader's. The rating is from blind pairwise comparisons (Bradley–Terry, 1000 = average), reported beside the rate, never blended into it.",
    '',
    '| Band | Contestant | Acceptable | Identified | Features | Craft | Lint | Built | Rating | Outcomes | Median tokens | Median s |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const c of [...official].sort(
    (a, b) => b.metrics.acceptable.value - a.metrics.acceptable.value,
  )) {
    lines.push(
      `| ${String(c.band)} | ${c.contestant} | ${pct(c.metrics.acceptable.value)} (${ci(c.metrics.acceptable.ci)}) | ${pct(c.metrics.identified.value)} | ${pct(c.metrics.features.value)} | ${pct(c.metrics.craft.value)} | ${pct(c.metrics.lint.value)} | ${pct(c.metrics.usable.value)} | ${c.rating ? `${c.rating.rating.toFixed(0)} (${c.rating.ci[0].toFixed(0)}–${c.rating.ci[1].toFixed(0)})` : '–'} | ${String(c.outcomes)}${c.infraExcluded ? ` (+${String(c.infraExcluded)} infra)` : ''} | ${c.medianOutputTokens?.toFixed(0) ?? '–'} | ${c.medianSeconds?.toFixed(0) ?? '–'} |`,
    );
  }
  lines.push('');

  if (summary.contrasts.length > 0) {
    lines.push('## Do the supports help? (pre-registered)', '');
    lines.push(
      "Paired by case: the treatment's acceptable rate minus the control's, per case, averaged. The sign test counts cases; Holm adjusts across the contrasts. The preference column is the treatment's win rate in blind side-by-side comparisons of the same case and trial.",
      '',
      '| Contrast | Model | Treatment vs control | Cases | Δ acceptable | 95% CI | Better / worse / same | p | Holm p | Preferred |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const r of summary.contrasts) {
      const preference = summary.preferences.find((p) => p.name === `${r.model}:${r.name}`);
      lines.push(
        `| ${r.name} | ${r.model} | ${arm(r.treatment)} vs ${arm(r.control)} | ${String(r.cases)} | ${r.meanDelta === null ? '–' : `${r.meanDelta >= 0 ? '+' : ''}${(r.meanDelta * 100).toFixed(0)} pts`} | ${r.ci ? `${(r.ci[0] * 100).toFixed(0)} to ${(r.ci[1] * 100).toFixed(0)}` : '–'} | ${String(r.wins)} / ${String(r.losses)} / ${String(r.ties)} | ${num(r.p, 3)} | ${num(r.pHolm, 3)} | ${preference ? `${pct(preference.winRate)} (${ci(preference.ci)}, n ${String(preference.comparisons)})` : '–'} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Where it works and where it does not', '');
  lines.push(
    "Acceptable rate of each local model's best arm by family and by tier (tier 1: under 10 parts; 3: 40 to 150).",
    '',
  );
  const locals = models
    .map(
      (m) =>
        official
          .filter((c) => model(c.contestant) === m)
          .sort((a, b) => b.metrics.acceptable.value - a.metrics.acceptable.value)[0],
    )
    .filter((c): c is NonNullable<typeof c> => !!c);
  const families = [...new Set(locals.flatMap((c) => Object.keys(c.families)))];
  const tiers = [...new Set(locals.flatMap((c) => Object.keys(c.tiers)))].sort();
  lines.push(
    `| Contestant | ${[...families, ...tiers].join(' | ')} |`,
    `| --- | ${[...families, ...tiers].map(() => '---').join(' | ')} |`,
  );
  for (const c of locals) {
    lines.push(
      `| ${c.contestant} | ${[...families.map((f) => c.families[f]), ...tiers.map((t) => c.tiers[t])].map((m) => (m ? `${pct(m.value)} (${ci(m.ci)})` : '–')).join(' | ')} |`,
    );
  }
  lines.push('');

  lines.push('## How models fail', '');
  lines.push(
    'Where unusable answers stopped, and how often the judge named each defect in a usable model.',
    '',
  );
  const stages = [...new Set(official.flatMap((c) => Object.keys(c.failedAt)))].sort();
  const defects = [...new Set(official.flatMap((c) => Object.keys(c.defects)))].sort();
  if (stages.length + defects.length === 0) {
    lines.push('Every answer built, and the judge named no defects.', '');
  } else {
    lines.push(
      `| Contestant | ${[...stages.map((s) => `stopped at ${s}`), ...defects].join(' | ')} |`,
      `| --- | ${[...stages, ...defects].map(() => '---').join(' | ')} |`,
    );
    for (const c of official) {
      lines.push(
        `| ${c.contestant} | ${[...stages.map((s) => String(c.failedAt[s] ?? 0)), ...defects.map((d) => pct(c.defects[d] ?? 0))].join(' | ')} |`,
      );
    }
    lines.push('');
  }
  const checks = [...new Set(official.flatMap((c) => Object.keys(c.lintFailures)))].sort();
  if (checks.length > 0) {
    lines.push(
      'Geometry lint, read from the model file, per usable model. `grounded` catches whole models raised off the ground or sunk into it, which the judge missed about half the time in its validity study.',
      '',
      `| Contestant | ${checks.join(' | ')} |`,
      `| --- | ${checks.map(() => '---').join(' | ')} |`,
    );
    for (const c of official) {
      lines.push(
        `| ${c.contestant} | ${checks.map((k) => pct(c.lintFailures[k] ?? 0)).join(' | ')} |`,
      );
    }
    lines.push('');
  }

  const exploratory = summary.contestants.filter((c) =>
    options.exploratoryArms.includes(arm(c.contestant)),
  );
  if (exploratory.length > 0) {
    lines.push(
      '## Exploratory arms',
      '',
      'One trial on the 15-case subset. Not pre-registered: read as leads for the next round, not findings.',
      '',
    );
    lines.push(
      '| Contestant | Acceptable | Features | Craft | Built |',
      '| --- | --- | --- | --- | --- |',
    );
    for (const c of exploratory) {
      lines.push(
        `| ${c.contestant} | ${pct(c.metrics.acceptable.value)} (${ci(c.metrics.acceptable.ci)}) | ${pct(c.metrics.features.value)} | ${pct(c.metrics.craft.value)} | ${pct(c.metrics.usable.value)} |`,
      );
    }
    lines.push('');
  }

  if (summary.pairwise) {
    const p = summary.pairwise;
    lines.push('## The pairwise judge', '');
    lines.push(
      `${String(p.comparisons)} comparisons. First-position preference ${num(p.order.estimate)} logits (${num(p.order.ci[0])} to ${num(p.order.ci[1])}); ${summary.flipRate ? `${String(summary.flipRate.changed)} of ${String(summary.flipRate.pairs)} pairs judged in both orders changed verdict` : 'no pairs judged in both orders'}. Circular triads ${String(p.circularTriads.cyclic)} of ${String(p.circularTriads.triples)}.${p.disconnected.length ? ` Not connected to the rest: ${p.disconnected.join(', ')}.` : ''}`,
      '',
    );
  }
  if (summary.selfPreference.length > 0) {
    lines.push(
      "Frontier contestants under each vendor's judge (a judge favoring its own vendor shows as a gap):",
      '',
    );
    const judges = [...new Set(summary.selfPreference.flatMap((s) => Object.keys(s.byJudge)))];
    lines.push(
      `| Contestant | ${judges.join(' | ')} | Comparisons |`,
      `| --- | ${judges.map(() => '---').join(' | ')} | --- |`,
    );
    for (const s of summary.selfPreference) {
      lines.push(
        `| ${s.contestant} | ${judges.map((j) => pct(s.byJudge[j] ?? Number.NaN)).join(' | ')} | ${String(s.comparisons)} |`,
      );
    }
    lines.push('');
  }
  lines.push(
    '## How to read this',
    '',
    '- Every model is rendered by one fixed renderer and judged from pixels alone; the judge never sees the source, the model or the arm.',
    "- Lint is computed from the model file and is a diagnostic: a check arm's lint improves by construction, so the support decision rests on the judge.",
    '- Infrastructure failures (an endpoint, not the model) are excluded and counted beside each contestant.',
    '- See MESHBENCH.md in evals/src/meshbench for the method.',
    '',
  );
  return lines.join('\n');
}

/** Frontier contestants' win rates under each judge, on comparisons both judges decided. */
export function selfPreference(
  byJudge: ReadonlyMap<string, readonly DecidedPair[]>,
): SelfPreference[] {
  const judges = [...byJudge.keys()];
  if (judges.length < 2) return [];
  const indexed = judges.map(
    (j) =>
      new Map(
        (byJudge.get(j) ?? [])
          .filter((d) => d.y !== null && d.judge !== 'rule')
          .map((d) => [d.pair.key, d]),
      ),
  );
  const shared = [...(indexed[0]?.keys() ?? [])].filter((key) => indexed.every((m) => m.has(key)));
  const contestants = new Set<string>();
  for (const key of shared) {
    const d = indexed[0]!.get(key)!;
    for (const c of [d.pair.x.contestant, d.pair.y.contestant]) if (!isLocal(c)) contestants.add(c);
  }
  return [...contestants].sort().map((contestant) => {
    const keys = shared.filter((key) => {
      const d = indexed[0]!.get(key)!;
      return d.pair.x.contestant === contestant || d.pair.y.contestant === contestant;
    });
    const rate = (m: Map<string, DecidedPair>) =>
      mean(
        keys.map((key) => {
          const d = m.get(key)!;
          return d.pair.x.contestant === contestant ? d.y! : 1 - d.y!;
        }),
      );
    return {
      contestant,
      byJudge: Object.fromEntries(judges.map((j, i) => [j, rate(indexed[i]!)])),
      comparisons: keys.length,
    };
  });
}

export { flipRate };
