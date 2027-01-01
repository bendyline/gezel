import { describe, expect, it } from 'vitest';
import { SCORECARD } from './index.js';
import { measuredResultFor, measuredRowsFor } from './lookup.js';
import { scoreModel } from './report.js';

const runId = '2026-12-09-spark-qwen4-sizes';
const results = SCORECARD.results.filter((result) => result.runId === runId);
const groups = results.flatMap((result) => result.taskMeasurements ?? []);
const spark = { platform: 'linux', arch: 'arm64', label: 'DGX Spark Class' };
const ARMS = [
  'qwen4-35b-a3b-q2',
  'qwen4-35b-a3b-q3',
  'qwen4-35b-a3b-q4',
  'qwen4-35b-a3b-q4-ud',
  'qwen4-35b-a3b-q8',
];
// The four catalog builds, four task sets each. The eval-only unsloth Q4 id carries no
// quantization suffix, so it is its own family and stays off the catalog model's page.
const FAMILY_ROWS = 16;
const passesOf = (modelId: string) =>
  results
    .filter((r) => r.modelId === modelId)
    .flatMap((r) => r.cells)
    .reduce((n, cell) => n + cell.successes, 0);

describe('published DGX Spark round of Qwen4 35B-A3B at five quantizations', () => {
  it('keeps all 645 trials, three per arm and scenario', () => {
    const run = SCORECARD.runs.find((entry) => entry.id === runId);
    expect(run?.scope).toBe('suite');
    expect(run?.memoryCoverage).toBe('incomplete');
    expect(run?.provenance.count).toBe(3);
    expect(run?.provenance.judgeModelId).toBe('anthropic-cli/claude-sonnet-5-5');
    expect(results).toHaveLength(20);
    const cells = results.flatMap((result) => result.cells);
    expect(cells).toHaveLength(215);
    expect(cells.every((cell) => cell.trials === 3)).toBe(true);
    expect(cells.reduce((n, cell) => n + cell.successes, 0)).toBe(619);
    expect(cells.reduce((n, cell) => n + cell.nonModelFailures, 0)).toBe(0);
    expect(results.every((result) => scoreModel(result, 3).passRate !== null)).toBe(true);
  });

  it('records each quantization under its own id, all with MTP', () => {
    expect(ARMS.map(passesOf)).toEqual([123, 124, 125, 122, 125]);
    expect(new Set(results.map((r) => r.label))).toEqual(
      new Set([
        'Qwen4 (35B-A3B, Q2) · MTP',
        'Qwen4 (35B-A3B, Q3) · MTP',
        'Qwen4 (35B-A3B, Q4) · MTP',
        'Qwen4 (35B-A3B, unsloth Q4) · MTP',
        'Qwen4 (35B-A3B, Q8) · MTP',
      ]),
    );
    expect(new Set(results.map((r) => r.quantization))).toEqual(
      new Set(['UD-Q2_K_XL', 'UD-Q3_K_XL', 'Q4_K_M', 'UD-Q4_K_XL', 'Q8_0']),
    );
  });

  it('is the newest round model pages quote for these builds on this machine', () => {
    for (const modelId of ARMS) {
      // The catalog Q4 ran again in the December 23 seven-model round.
      expect(measuredResultFor(SCORECARD, modelId, spark)?.run.id).toBe(
        modelId === 'qwen4-35b-a3b-q4' ? '2026-12-23-spark-native-0-1-69' : runId,
      );
      const rows = measuredRowsFor(SCORECARD, modelId).filter((row) => row.run.id === runId);
      expect(rows.filter((row) => row.result.modelId === modelId)).toHaveLength(4);
    }
    // A model page lists its sibling quantizations too.
    expect(
      measuredRowsFor(SCORECARD, 'qwen4-35b-a3b-q4').filter((row) => row.run.id === runId),
    ).toHaveLength(FAMILY_ROWS);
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

  it('reviews every rubric scenario, the code-change books on their work record', () => {
    const reviewed = groups.reduce(
      (n, group) => n + group.judgments.reduce((sum, judge) => sum + judge.artifacts, 0),
      0,
    );
    expect(reviewed).toBe(285);
    expect(groups.reduce((n, group) => n + group.noArtifact, 0)).toBe(0);
    expect(groups.reduce((n, group) => n + group.excludedReviews, 0)).toBe(0);
    expect(groups.reduce((n, group) => n + (group.notApplicableReviews ?? 0), 0)).toBe(360);
    const workRecord = groups.flatMap((group) =>
      group.judgments.filter((judge) => judge.rubricId.endsWith('/work-record')),
    );
    expect(new Set(workRecord.map((judge) => judge.rubricId))).toEqual(
      new Set([
        'craftbook-bug-fix-tdd/work-record',
        'craftbook-codemod-sweep/work-record',
        'craftbook-refactor-module/work-record',
      ]),
    );
    expect(workRecord.reduce((n, judge) => n + judge.artifacts, 0)).toBe(45);
    const judges = new Set(groups.flatMap((group) => group.judgments.map((j) => j.judgeModel)));
    expect([...judges]).toEqual(['anthropic-cli/claude-sonnet-5-5']);
  });
});
