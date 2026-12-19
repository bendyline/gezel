import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BenchCaseOutcome,
  BenchCaseOutcomeSchema,
  BenchPackManifestSchema,
} from '@bendyline/gezel/eval';
import { describe, expect, it } from 'vitest';
import { resolveLiniebenchPack } from './pack.ts';
import { renderReport, summarizeRound } from './report.ts';

const CASES = Array.from({ length: 12 }, (_, index) => `case-${String(index)}`);
const task = (id: string, family: string, cases: string[]) => ({
  ...{ id, family, label: id, description: '', trials: 1, judge: null },
  scoring: { checks: 1, judge: 0 },
  cases: cases.map((name) => ({ id: name, label: name })),
});
const manifest = BenchPackManifestSchema.parse({
  ...{ schemaVersion: 2, id: 'liniebench', version: '0.1.0' },
  fixtures: { id: 'dev', sha256: 'a'.repeat(64) },
  families: [
    { id: 'files', label: 'Files', weight: 0.35 },
    { id: 'quiet', label: 'Quiet on safe files', weight: 0 },
  ],
  tasks: [task('file-pairs', 'files', CASES), task('file-decoys', 'quiet', ['safe'])],
  arms: [
    { id: 'product', label: 'What people get' },
    { id: 'bundles', label: 'Bundles' },
  ],
});

function outcome(
  caseId: string,
  score: number,
  changes: Partial<BenchCaseOutcome> = {},
): BenchCaseOutcome {
  return BenchCaseOutcomeSchema.parse({
    ...{ schemaVersion: 2, packVersion: '0.1.0', taskId: 'file-pairs', caseId, trial: 0, seed: 1 },
    ...{ model: 'm', contextWindow: 32_768, usable: true, error: null, notes: [], ms: 1 },
    checks: [
      { id: 'pair', label: 'Pair', score, weight: 1 },
      // Shown, and not counted.
      { id: 'found', label: 'Found', score: 1, weight: 0 },
    ],
    ...{ artifact: null, judgeInput: null, arm: 'product' },
    calls: [{ promptTokens: 10, completionTokens: 100, finishReason: 'stop', ms: 1 }],
    ...changes,
  });
}
const solved = (count: number) => CASES.map((id, index) => outcome(id, index < count ? 1 : 0));
const round = { runId: 'test', launchContext: 32_768 };

describe('a round', () => {
  it('scores each model and arm, and ranks models on the same arm', () => {
    const summary = summarizeRound(
      manifest,
      new Map([
        ['weak@product', solved(1)],
        ['strong@product', solved(11)],
        ['strong@bundles', solved(12)],
      ]),
      round,
    );
    expect(summary.rows.map(({ contestant }) => contestant)).toEqual([
      'strong@bundles',
      'strong@product',
      'weak@product',
    ]);
    expect(summary.rows.map(({ score }) => Math.round(score))).toEqual([100, 92, 8]);
    // Bundles is alone on its arm, so it takes no place from the others.
    expect(summary.rows.map(({ band }) => band)).toEqual([1, 1, 2]);
    expect(summary.rows[0]).toMatchObject({ questionsPerCase: 1, answerTokensPerCase: 100 });
  });

  it('compares arms case by case, and adjusts for how many there are', () => {
    const arms = new Map([
      ['m@product', solved(2)],
      ['m@bundles', solved(10)],
      ['m@links', solved(2)],
    ]);
    const { contrasts } = summarizeRound(manifest, arms, round);
    expect(contrasts).toMatchObject([
      { arm: 'bundles', cases: 12, wins: 8, losses: 0 },
      { arm: 'links', wins: 0, losses: 0, points: 0, p: 1 },
    ]);
    const [bundles] = contrasts;
    expect(bundles?.points).toBeCloseTo(66.7, 0);
    expect(bundles?.p).toBeCloseTo(2 / 2 ** 8);
    expect(bundles?.pHolm).toBeCloseTo(4 / 2 ** 8);
  });

  it('leaves out what the endpoint failed, and safe files from comparisons', () => {
    const failed = outcome('case-0', 0, {
      ...{ usable: false, checks: [], error: { class: 'infra', message: 'gone' } },
    });
    const noisy = outcome('safe', 0, { taskId: 'file-decoys' });
    const { rows, contrasts } = summarizeRound(
      manifest,
      new Map([
        ['m@product', solved(12)],
        ['m@bundles', [failed, ...solved(12).slice(1), noisy]],
      ]),
      round,
    );
    expect(rows.find(({ arm }) => arm === 'bundles')).toMatchObject({
      ...{ score: 100, infraFailures: 1 },
      families: { files: 1, quiet: 0 },
    });
    expect(contrasts).toMatchObject([{ cases: 11, wins: 0, losses: 0 }]);
  });

  it('gives nothing to an arm that only claims more', () => {
    const eager = CASES.map((id, index) =>
      // Right in four cases, and the wrong way round in four others.
      outcome(id, index < 4 ? 1 : 0, { metrics: { appeared: index >= 8 ? 1 : 0 } }),
    );
    const arms = new Map([
      ['m@product', solved(0)],
      ['m@bundles', eager],
    ]);
    const { contrasts } = summarizeRound(manifest, arms, round);
    expect(contrasts).toMatchObject([{ points: 0, wins: 4, losses: 4, p: 1 }]);
  });

  it('is reported with its limits', () => {
    const outcomes = new Map([
      ['m@product', solved(6)],
      ['m@bundles', solved(12)],
    ]);
    const report = renderReport(summarizeRound(manifest, outcomes, round), manifest);
    expect(report).toContain('| 1 | m | bundles | **100** |');
    expect(report).toContain('| m | bundles | +50 |');
    expect(report).toContain('Not the set for official scores.');
  });
});

describe('the pack', () => {
  it('can be somewhere else, with another set of cases', () => {
    const folder = mkdtempSync(join(tmpdir(), 'liniebench-'));
    try {
      expect(() => resolveLiniebenchPack(folder)).toThrow('pnpm build');
      expect(() => resolveLiniebenchPack(folder, './nothing/here')).toThrow('No fixture set');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
