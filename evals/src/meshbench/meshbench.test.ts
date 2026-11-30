import type { BenchCaseOutcome, BenchChecklistItem } from '@bendyline/gezel/eval';
import { describe, expect, it } from 'vitest';
import {
  NONE_OF_THESE,
  UnreadPictureError,
  checklistScore,
  identifySchema,
  readIdentification,
  readPairwise,
  readVerdict,
  sameCode,
  shuffledChoices,
  verdictPrompt,
  verdictSchema,
} from './judge.ts';
import type { LoadedOutcome } from './judging.ts';
import { schedulePairs, toComparisons } from './judging.ts';
import { cohensKappa, sampleLabelTasks } from './labels.ts';
import { type MeshbenchSummary, renderMeshbenchReport } from './report.ts';
import {
  type ScoredOutcome,
  caseMean,
  clusterInterval,
  contrasts,
  scoreOutcome,
  summarizeContestant,
} from './score.ts';

const checklist: BenchChecklistItem[] = [
  { id: 'legs', feature: 'Four legs', importance: 3 },
  { id: 'seat', feature: 'A seat', importance: 2 },
  { id: 'slats', feature: 'Slats', importance: 1 },
];
const spec = {
  rubricId: 'meshbench-visual@1',
  mode: 'visual' as const,
  instructions: 'A sheet of six views.',
  axes: [
    { id: 'proportions', label: 'Proportions', description: 'True to life.' },
    { id: 'construction', label: 'Construction', description: 'Attached.' },
    { id: 'appearance', label: 'Appearance', description: 'Reads clearly.' },
  ],
};

function outcome(
  caseId: string,
  trial: number,
  usable: boolean,
  extra: Partial<BenchCaseOutcome> = {},
): BenchCaseOutcome {
  return {
    schemaVersion: 2,
    packVersion: '0.1.0',
    taskId: 'objects',
    caseId,
    trial,
    seed: 1000 + trial,
    model: 'm',
    contextWindow: 65536,
    usable,
    checks: [{ id: 'grounded', label: 'Stands', score: 1, weight: 2 }],
    artifact: null,
    judgeInput: usable
      ? {
          rubricId: 'meshbench-visual@1',
          context: 'A chair.',
          checklist,
          identify: { answer: 'chair', choices: ['chair', 'stool'] },
          sheetCode: 'KX3PA',
        }
      : null,
    calls: [{ promptTokens: 100, completionTokens: 400, finishReason: 'stop', ms: 1000 }],
    error: null,
    notes: [],
    ms: 2000,
    arm: 'parts/guide',
    ...extra,
  };
}

const verdict = (
  identified: boolean,
  marks: Record<string, 'present' | 'partial' | 'absent'>,
  construction: number,
) => ({
  kind: 'meshbench-verdict' as const,
  promptVersion: 1,
  judgeModel: 'j',
  glbSha256: 'g',
  at: '',
  identification: {
    choice: identified ? 'chair' : 'stool',
    identified,
    confidence: 'high',
    observed: '',
  },
  verdict: {
    observations: '',
    defects: [],
    checklist: marks,
    axes: { proportions: 3, construction, appearance: 3 },
  },
});

describe('the judge', () => {
  it('asks the same identification question on a retest', () => {
    const choices = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    expect(shuffledChoices(choices, 'case#0#arm')).toEqual(shuffledChoices(choices, 'case#0#arm'));
    expect(shuffledChoices(choices, 'case#0#arm').sort()).toEqual(choices);
    expect(identifySchema(choices)).toMatchObject({
      properties: { choice: { enum: [...choices, NONE_OF_THESE] } },
    });
  });

  it('refuses a verdict that did not read the sheet code', () => {
    const raw = {
      sheetCode: 'WRONG',
      observations: '',
      defects: [],
      checklist: { legs: 'present', seat: 'present', slats: 'absent' },
      proportions: 3,
      construction: 3,
      appearance: 3,
    };
    expect(() => readVerdict(raw, 'KX3PA', checklist)).toThrow(UnreadPictureError);
    expect(
      readVerdict({ ...raw, sheetCode: 'sheet code kx3pa' }, 'KX3PA', checklist).axes.construction,
    ).toBe(3);
  });

  it('forgives one slip in a five-letter sheet code, never two', () => {
    expect(sameCode('H9VFVF', 'H9VFV')).toBe(true);
    expect(sameCode('H9VFX', 'H9VFV')).toBe(true);
    expect(sameCode('H9FV', 'H9VFV')).toBe(true);
    expect(sameCode('H9VFVFF', 'H9VFV')).toBe(false);
    expect(sameCode('HXVFX', 'H9VFV')).toBe(false);
    expect(sameCode('X', 'B')).toBe(false);
    expect(sameCode(42, 'H9VFV')).toBe(false);
    expect(
      readPairwise({ codeA: 'KX3PAA', codeB: 'TRM7W', better: 'B' }, 'KX3PA', 'TRM7W').better,
    ).toBe('B');
    // Swapped sheets still fail, slip or not.
    expect(() =>
      readPairwise({ codeA: 'TRM7W', codeB: 'KX3PA', better: 'A' }, 'KX3PA', 'TRM7W'),
    ).toThrow(UnreadPictureError);
    // A reading that passes for either sheet says nothing about which was which.
    expect(() =>
      readPairwise({ codeA: 'KX3PA', codeB: 'KX3PW', better: 'A' }, 'KX3PA', 'KX3PW'),
    ).toThrow(UnreadPictureError);
  });

  it('refuses unanswered checklist items, invalid axes and off-list choices', () => {
    const raw = {
      sheetCode: 'A',
      observations: '',
      defects: ['floating-part', 'made-up'],
      checklist: { legs: 'present', seat: 'present' },
      proportions: 3,
      construction: 3,
      appearance: 3,
    };
    expect(() => readVerdict(raw, 'A', checklist)).toThrow(/slats/);
    expect(() =>
      readVerdict(
        { ...raw, checklist: { ...raw.checklist, slats: 'absent' }, construction: 5 },
        'A',
        checklist,
      ),
    ).toThrow(/construction/);
    expect(
      readVerdict({ ...raw, checklist: { ...raw.checklist, slats: 'absent' } }, 'A', checklist)
        .defects,
    ).toEqual(['floating-part']);
    expect(() =>
      readIdentification(
        { sheetCode: 'A', choice: 'rocket', observed: '', confidence: 'low' },
        'A',
        'chair',
        ['chair', 'stool'],
      ),
    ).toThrow(/listed/);
    expect(
      readIdentification(
        { sheetCode: 'A', choice: NONE_OF_THESE, observed: '', confidence: 'low' },
        'A',
        'chair',
        ['chair', 'stool'],
      ).identified,
    ).toBe(false);
    expect(() => readPairwise({ codeA: 'A', codeB: 'X', better: 'A' }, 'A', 'B')).toThrow(
      UnreadPictureError,
    );
  });

  it('weights the checklist by importance', () => {
    expect(
      checklistScore(checklist, { legs: 'present', seat: 'partial', slats: 'absent' }),
    ).toBeCloseTo((3 + 1) / 6);
  });

  it('puts observations before scores in its schema and prompt', () => {
    const schema = verdictSchema(checklist) as { required: string[] };
    expect(schema.required.slice(0, 4)).toEqual([
      'sheetCode',
      'observations',
      'defects',
      'checklist',
    ]);
    const prompt = verdictPrompt(spec, 'A chair.', checklist);
    expect(prompt.indexOf('observations')).toBeLessThan(prompt.indexOf('`construction`'));
    expect(prompt).not.toMatch(/parts@1|function build/);
  });
});

describe('scoring', () => {
  const meta = { family: 'objects', tier: 1, tags: ['test'] };

  it('is acceptable only when every condition holds', () => {
    const all = { legs: 'present', seat: 'present', slats: 'present' } as const;
    expect(scoreOutcome('c', outcome('x', 0, true), meta, verdict(true, all, 2))?.acceptable).toBe(
      true,
    );
    expect(scoreOutcome('c', outcome('x', 0, true), meta, verdict(false, all, 4))?.acceptable).toBe(
      false,
    );
    expect(scoreOutcome('c', outcome('x', 0, true), meta, verdict(true, all, 1))?.acceptable).toBe(
      false,
    );
    expect(
      scoreOutcome(
        'c',
        outcome('x', 0, true),
        meta,
        verdict(true, { legs: 'present', seat: 'absent', slats: 'present' }, 4),
      )?.acceptable,
    ).toBe(false);
    const unusable = scoreOutcome(
      'c',
      outcome('x', 0, false, { trace: [{ round: 0, usable: false, stage: 'compile' }] }),
      meta,
      null,
    );
    expect(unusable).toMatchObject({ usable: false, acceptable: false, stage: 'compile' });
    expect(
      scoreOutcome(
        'c',
        outcome('x', 0, false, { error: { class: 'infra', message: 'down' } }),
        meta,
        null,
      ),
    ).toBeNull();
  });

  it('averages trials within a case before cases, and bootstraps cases', () => {
    const rows = [
      { caseId: 'a', family: 'f', acceptable: true },
      { caseId: 'a', family: 'f', acceptable: true },
      { caseId: 'a', family: 'f', acceptable: true },
      { caseId: 'b', family: 'f', acceptable: false },
    ] as ScoredOutcome[];
    expect(caseMean(rows, (r) => (r.acceptable ? 1 : 0))).toBe(0.5);
    const ci = clusterInterval(rows, (r) => (r.acceptable ? 1 : 0), { iterations: 500 });
    expect(ci[0]).toBeLessThanOrEqual(0.5);
    expect(ci[1]).toBeGreaterThanOrEqual(0.5);
  });

  it('pairs contrasts by case and adjusts them together', () => {
    const rows = (contestant: string, rate: number): ScoredOutcome[] =>
      Array.from(
        { length: 12 },
        (_, i) =>
          ({
            contestant,
            caseId: `c${i}`,
            family: i % 2 ? 'f' : 'g',
            acceptable: i / 12 < rate,
          }) as ScoredOutcome,
      );
    const data = new Map([
      ['m@three/guide', rows('m@three/guide', 0.25)],
      ['m@parts/guide', rows('m@parts/guide', 0.75)],
    ]);
    const [result] = contrasts(
      [{ name: 'format', model: 'm', control: 'm@three/guide', treatment: 'm@parts/guide' }],
      (c) => data.get(c) ?? [],
    );
    expect(result).toMatchObject({ cases: 12, wins: 6, losses: 0 });
    expect(result!.meanDelta).toBeCloseTo(0.5);
    expect(result!.pHolm).toBeCloseTo(result!.p);
  });

  it('summarizes a contestant with its funnel and failure stages', () => {
    const meta2 = { family: 'objects', tier: 2, tags: ['test'] };
    const rows = [
      scoreOutcome(
        'c',
        outcome('a', 0, true),
        meta2,
        verdict(true, { legs: 'present', seat: 'present', slats: 'present' }, 3),
      )!,
      scoreOutcome(
        'c',
        outcome('b', 0, false, { trace: [{ round: 0, usable: false, stage: 'parse' }] }),
        meta2,
        null,
      )!,
    ];
    const summary = summarizeContestant('c', rows, 1, { iterations: 100 });
    expect(summary.funnel).toEqual({
      usable: 0.5,
      identified: 0.5,
      features: 0.5,
      acceptable: 0.5,
    });
    expect(summary.failedAt).toEqual({ parse: 1 });
    expect(summary.infraExcluded).toBe(1);
  });

  it('says at the top when a model that built has no verdict', () => {
    const meta2 = { family: 'objects', tier: 1, tags: ['test'] };
    const rows = [
      scoreOutcome(
        'q@three/guide',
        outcome('a', 0, true),
        meta2,
        verdict(true, { legs: 'present', seat: 'present', slats: 'present' }, 3),
      )!,
      scoreOutcome('q@three/guide', outcome('b', 0, true), meta2, null)!,
    ];
    const contestant = {
      ...summarizeContestant('q@three/guide', rows, 0, { iterations: 50 }),
      band: 1,
    };
    const summary: MeshbenchSummary = {
      schemaVersion: 1,
      runId: 'r',
      createdAt: '2026-11-30T00:00:00Z',
      pack: { id: 'meshbench', version: '0.1.0' },
      judge: 'claude-opus-5-5',
      identifier: 'claude-opus-5-5',
      launchContext: 65536,
      device: null,
      harnessCommit: null,
      bestFormat: {},
      contestants: [contestant],
      contrasts: [],
      preferences: [],
      pairwise: null,
      flipRate: null,
      selfPreference: [],
      validity: null,
      calibration: null,
      publishable: false,
    };
    const report = renderMeshbenchReport(summary, { exploratoryArms: [] });
    expect(report).toMatch(/1 model that built has no verdict.*q@three\/guide 1/u);
    const judgedAll = renderMeshbenchReport(
      { ...summary, contestants: [{ ...contestant, judgedShare: 1 }] },
      { exploratoryArms: [] },
    );
    expect(judgedAll).not.toMatch(/no verdict/u);
  });
});

describe('the pairwise schedule', () => {
  const loaded = (
    contestant: string,
    caseId: string,
    trial: number,
    usable = true,
  ): LoadedOutcome => ({
    contestant,
    file: `${contestant}/${caseId}-t${trial}.json`,
    outcome: outcome(caseId, trial, usable),
    sheet: usable ? 'sheet.png' : null,
    glbSha256: usable ? `${contestant}-${caseId}-${trial}` : null,
  });

  it('gives every contestant comparisons on every case, plus the targeted ones, without duplicates', () => {
    const contestants = ['a', 'b', 'c', 'd'];
    const outcomes = new Map(
      contestants.map((c) => [
        c,
        ['k1', 'k2', 'k3'].flatMap((k) => [loaded(c, k, 0), loaded(c, k, 1)]),
      ]),
    );
    const pairs = schedulePairs({
      outcomes,
      familyOf: () => 'f',
      rounds: 1,
      targeted: [{ name: 'm:format', control: 'a', treatment: 'b' }],
    });
    const keys = new Set(pairs.map((p) => p.key));
    expect(keys.size).toBe(pairs.length);
    for (const c of contestants)
      expect(pairs.some((p) => p.x.contestant === c || p.y.contestant === c)).toBe(true);
    const targeted = pairs.filter((p) => p.purposes.includes('m:format'));
    expect(targeted.length).toBe(6);
    for (const p of targeted) expect(p.x.outcome.trial).toBe(p.y.outcome.trial);
  });

  it('keeps a contrast purpose when the balanced design drew the same pair first', () => {
    // Two contestants on one case: the balanced round draws exactly the targeted pair.
    const outcomes = new Map(['a', 'b'].map((c) => [c, [loaded(c, 'k1', 0)]]));
    const pairs = schedulePairs({
      outcomes,
      familyOf: () => 'f',
      rounds: 1,
      targeted: [{ name: 'm:sight', control: 'a', treatment: 'b' }],
    });
    expect(pairs).toHaveLength(1);
    expect([...pairs[0]!.purposes].sort()).toEqual(['balanced', 'm:sight']);
  });

  it('turns decided pairs into comparisons, counting a both-orders judgment twice', () => {
    const pair = {
      key: 'k',
      caseId: 'k1',
      family: 'f',
      x: loaded('a', 'k1', 0),
      y: loaded('b', 'k1', 0),
      purposes: ['balanced'],
      xFirst: true,
      bothOrders: true,
    };
    const comparisons = toComparisons([{ pair, judge: 'j', y: 1, order: 1, flipped: 0.5 }]);
    expect(comparisons).toEqual([
      { a: 'a', b: 'b', caseId: 'k1', family: 'f', y: 1, order: 1 },
      { a: 'a', b: 'b', caseId: 'k1', family: 'f', y: 0.5, order: -1 },
    ]);
  });
});

describe('human labels', () => {
  it("computes Cohen's kappa", () => {
    expect(
      cohensKappa([
        ['x', 'x'],
        ['y', 'y'],
        ['x', 'x'],
        ['y', 'y'],
      ]),
    ).toBe(1);
    expect(
      cohensKappa([
        ['x', 'y'],
        ['y', 'x'],
      ]),
    ).toBeLessThan(0);
    expect(cohensKappa([])).toBeNull();
  });

  it('samples at most four pairs a case and repeats one in ten in the other order', () => {
    const make = (caseId: string, i: number) => ({
      pair: {
        key: `${caseId}-${i}`,
        caseId,
        family: 'f',
        x: { contestant: 'a', glbSha256: `a${caseId}${i}` } as unknown as LoadedOutcome,
        y: { contestant: 'b', glbSha256: `b${caseId}${i}` } as unknown as LoadedOutcome,
        purposes: ['balanced'],
        xFirst: true,
        bothOrders: false,
      },
      judge: 'j',
      y: 1 as number | null,
      order: 1 as const,
      prompt: `prompt ${caseId}`,
      xSheet: 'a.png',
      ySheet: 'b.png',
    });
    const decided = Array.from({ length: 30 }, (_, c) =>
      Array.from({ length: 10 }, (_, i) => make(`case${c}`, i)),
    ).flat();
    const tasks = sampleLabelTasks(
      decided,
      (_c, sha) => (sha.startsWith('a') ? 0.8 : Number(sha.slice(-1)) / 10),
      { target: 60 },
    );
    const firsts = tasks.filter((t) => !t.repeatOf);
    const perCase = new Map<string, number>();
    for (const t of firsts) perCase.set(t.caseId, (perCase.get(t.caseId) ?? 0) + 1);
    expect(Math.max(...perCase.values())).toBeLessThanOrEqual(4);
    const repeats = tasks.filter((t) => t.repeatOf);
    expect(repeats.length).toBeGreaterThan(0);
    for (const r of repeats) expect(r.left).not.toBe(firsts.find((t) => t.id === r.repeatOf)!.left);
  });
});
