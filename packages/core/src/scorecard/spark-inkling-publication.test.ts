import { describe, expect, it } from 'vitest';
import { SCORECARD } from './index.js';
import { measuredResultFor, measuredRowsFor } from './lookup.js';
import { scoreModel } from './report.js';

const runId = '2026-11-27-spark-inkling-qwen';
const results = SCORECARD.results.filter((result) => result.runId === runId);
const groups = results.flatMap((result) => result.taskMeasurements ?? []);
const spark = { platform: 'linux', arch: 'arm64', label: 'DGX Spark Class' };

describe('published DGX Spark Inkling 2 Mini vs Qwen 3.8 round', () => {
  it('keeps all 258 trials, three per model and scenario, with raw verdicts', () => {
    const run = SCORECARD.runs.find((entry) => entry.id === runId);
    expect(run?.scope).toBe('suite');
    expect(run?.memoryCoverage).toBe('incomplete');
    expect(run?.provenance.count).toBe(3);
    expect(results).toHaveLength(8);
    const cells = results.flatMap((result) => result.cells);
    expect(cells).toHaveLength(86);
    expect(cells.every((cell) => cell.trials === 3)).toBe(true);
    expect(cells.reduce((n, cell) => n + cell.successes, 0)).toBe(240);
    expect(cells.reduce((n, cell) => n + cell.nonModelFailures, 0)).toBe(0);
    expect(results.every((result) => scoreModel(result, 3).passRate !== null)).toBe(true);
  });

  it('records each model at its catalog speculation, under its plain id', () => {
    const byModel = (modelId: string) =>
      results
        .filter((r) => r.modelId === modelId)
        .flatMap((r) => r.cells)
        .reduce((n, cell) => n + cell.successes, 0);
    expect(byModel('qwen3.8-27b-q4')).toBe(124);
    expect(byModel('inkling2-mini-26b-nvfp4')).toBe(116);
    expect(new Set(results.map((r) => r.label))).toEqual(
      new Set(['Qwen 3.8 (27B, Q4) · DFlash2', 'Inkling 2 Mini (26B, NVFP4) · DSpark']),
    );
  });

  it('stays listed for both models on this machine after a newer round', () => {
    const qwen = measuredResultFor(SCORECARD, 'qwen3.8-27b-q4', spark);
    expect(qwen?.run.id).toBe('2026-12-04-spark-native-0-1-66');
    expect(qwen?.result.label).toContain('DFlash2');
    for (const modelId of ['qwen3.8-27b-q4', 'inkling2-mini-26b-nvfp4']) {
      const rows = measuredRowsFor(SCORECARD, modelId);
      expect(rows.filter((row) => row.run.id === runId)).toHaveLength(4);
    }
  });

  it('shows engine-log task speeds, not a probe, a pooled judge mean or memory', () => {
    expect(results.every((result) => !result.judge && !result.performance)).toBe(true);
    expect(groups).toHaveLength(8);
    for (const group of groups) {
      expect(group.trials).toBe(group.durationMs?.samples);
      expect(group.outputTokensPerSec?.samples).toBe(group.trials);
      expect(group.prefillTokensPerSec?.samples).toBe(group.trials);
      expect(group.peakRssMb).toBeUndefined();
      expect(group.peakGpuMemMb).toBeUndefined();
    }
  });

  it('accounts for every review, one column per rubric', () => {
    const reviewed = groups.reduce(
      (n, group) => n + group.judgments.reduce((sum, judge) => sum + judge.artifacts, 0),
      0,
    );
    expect(reviewed).toBe(114);
    expect(groups.reduce((n, group) => n + group.excludedReviews, 0)).toBe(0);
    expect(groups.reduce((n, group) => n + group.noArtifact, 0)).toBe(0);
    expect(groups.reduce((n, group) => n + (group.notApplicableReviews ?? 0), 0)).toBe(144);
    const judges = new Set(groups.flatMap((group) => group.judgments.map((j) => j.judgeModel)));
    expect([...judges]).toEqual(['anthropic-cli/claude-sonnet-5-5']);
  });
});
