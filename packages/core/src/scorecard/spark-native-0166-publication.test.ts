import { describe, expect, it } from 'vitest';
import { SCORECARD } from './index.js';
import { measuredResultFor, measuredRowsFor } from './lookup.js';
import { scoreModel } from './report.js';

const runId = '2026-12-04-spark-native-0-1-66';
const results = SCORECARD.results.filter((result) => result.runId === runId);
const groups = results.flatMap((result) => result.taskMeasurements ?? []);
const spark = { platform: 'linux', arch: 'arm64', label: 'DGX Spark Class' };
const passesOf = (modelId: string) =>
  results
    .filter((r) => r.modelId === modelId)
    .flatMap((r) => r.cells)
    .reduce((n, cell) => n + cell.successes, 0);

describe('published DGX Spark five-model round on native 0.1.66', () => {
  it('keeps all 645 trials, three per model and scenario, with corrected verdicts', () => {
    const run = SCORECARD.runs.find((entry) => entry.id === runId);
    expect(run?.scope).toBe('suite');
    expect(run?.memoryCoverage).toBe('incomplete');
    expect(run?.provenance.count).toBe(3);
    expect(run?.provenance.judgeModelId).toBe('anthropic-cli/claude-sonnet-5-5');
    expect(results).toHaveLength(20);
    const cells = results.flatMap((result) => result.cells);
    expect(cells).toHaveLength(215);
    expect(cells.every((cell) => cell.trials === 3)).toBe(true);
    expect(cells.reduce((n, cell) => n + cell.successes, 0)).toBe(599);
    expect(cells.reduce((n, cell) => n + cell.nonModelFailures, 0)).toBe(0);
    expect(results.every((result) => scoreModel(result, 3).passRate !== null)).toBe(true);
  });

  it('records each model at its catalog settings, under its plain id', () => {
    expect(passesOf('qwen3.8-27b-q4')).toBe(127);
    expect(passesOf('qwen4-35b-a3b-q4')).toBe(124);
    expect(passesOf('inkling2-mini-26b-nvfp4')).toBe(122);
    expect(passesOf('qwen3.8-flash-next-iq4')).toBe(116);
    expect(passesOf('minicpm5-15b-a2.5b-q4')).toBe(110);
    expect(new Set(results.map((r) => r.label))).toEqual(
      new Set([
        'Qwen 3.8 (27B, Q4) · DFlash2',
        'Qwen4 (35B-A3B, Q4)',
        'Inkling 2 Mini (26B, NVFP4) · DSpark',
        'Qwen 3.8 Flash Next (180B-A6B, 4-bit)',
        'MiniCPM5 (15B-A2.5B, Q4)',
      ]),
    );
    expect(results.find((r) => r.modelId === 'qwen3.8-flash-next-iq4')?.tier).toBe('large');
  });

  it('applies the grader corrections to the five books every model failed live', () => {
    const books = new Set([
      'craftbook-powerpoint-deck',
      'craftbook-week-plan',
      'craftbook-codemod-sweep',
      'craftbook-refactor-module',
      'craftbook-bug-fix-tdd',
    ]);
    const cells = results.flatMap((r) => r.cells.filter((cell) => books.has(cell.scenarioId)));
    expect(cells).toHaveLength(25);
    expect(cells.reduce((n, cell) => n + cell.successes, 0)).toBe(73);
    expect(cells.every((cell) => cell.nonModelFailures === 0)).toBe(true);
    const note = SCORECARD.runs.find((entry) => entry.id === runId)?.note ?? '';
    expect(note).toContain('83 verdicts were corrected');
    expect(note).toContain('as graded live: 111, 108, 104, 101 and 92');
  });

  it('heads the pages of the models only it ran, and stays in every model’s history', () => {
    // Qwen 3.8 27B, Qwen4 and Inkling ran again in the December 23 seven-model round.
    for (const modelId of ['qwen3.8-27b-q4', 'qwen4-35b-a3b-q4', 'inkling2-mini-26b-nvfp4']) {
      expect(measuredResultFor(SCORECARD, modelId, spark)?.run.id).toBe(
        '2026-12-23-spark-native-0-1-69',
      );
    }
    for (const modelId of ['qwen3.8-flash-next-iq4', 'minicpm5-15b-a2.5b-q4']) {
      const measured = measuredResultFor(SCORECARD, modelId, spark);
      expect(measured?.run.id).toBe(runId);
      expect(measured?.result.suiteId).toBe('core');
    }
    for (const modelId of [
      'qwen3.8-27b-q4',
      'qwen4-35b-a3b-q4',
      'inkling2-mini-26b-nvfp4',
      'qwen3.8-flash-next-iq4',
      'minicpm5-15b-a2.5b-q4',
    ]) {
      expect(
        measuredRowsFor(SCORECARD, modelId).filter(
          (row) => row.run.id === runId && row.result.modelId === modelId,
        ),
      ).toHaveLength(4);
    }
  });

  it('shows engine-log task speeds, not a probe, a pooled judge mean or memory', () => {
    expect(results.every((result) => !result.judge && !result.performance)).toBe(true);
    expect(groups).toHaveLength(20);
    for (const group of groups) {
      expect(group.trials).toBe(group.durationMs?.samples);
      expect(group.outputTokensPerSec?.samples).toBe(group.trials);
      expect(group.prefillTokensPerSec?.samples).toBe(group.trials);
      expect(group.peakRssMb).toBeUndefined();
      expect(group.peakGpuMemMb).toBeUndefined();
    }
  });

  it('accounts for every review, one column per rubric, all by Claude Sonnet 5.5', () => {
    const reviewed = groups.reduce(
      (n, group) => n + group.judgments.reduce((sum, judge) => sum + judge.artifacts, 0),
      0,
    );
    expect(reviewed).toBe(283);
    expect(groups.reduce((n, group) => n + group.excludedReviews, 0)).toBe(0);
    expect(groups.reduce((n, group) => n + group.noArtifact, 0)).toBe(2);
    expect(groups.reduce((n, group) => n + (group.notApplicableReviews ?? 0), 0)).toBe(360);
    const judges = new Set(groups.flatMap((group) => group.judgments.map((j) => j.judgeModel)));
    expect([...judges]).toEqual(['anthropic-cli/claude-sonnet-5-5']);
  });
});
