import { describe, expect, it } from 'vitest';
import { SCORECARD } from './index.js';
import { measuredResultFor, measuredRowsFor } from './lookup.js';
import { scoreModel } from './report.js';

const runId = '2026-12-23-spark-native-0-1-69';
const results = SCORECARD.results.filter((result) => result.runId === runId);
const groups = results.flatMap((result) => result.taskMeasurements ?? []);
const spark = { platform: 'linux', arch: 'arm64', label: 'DGX Spark Class' };
const MODELS = [
  'qwen3.8-27b-q4',
  'qwen4-35b-a3b-q4',
  'inkling2-mini-26b-nvfp4',
  'muse-glimmer-1.5-30b-q4',
  'nemotron-cascade3-30b-q4',
  'mistral-5-nano-95b-a7b-mxfp4',
  'deepseek-v4.1-flash-552b-q2',
];
const passesOf = (modelId: string) =>
  results
    .filter((r) => r.modelId === modelId)
    .flatMap((r) => r.cells)
    .reduce((n, cell) => n + cell.successes, 0);

describe('published DGX Spark seven-model round on native 0.1.69', () => {
  it('keeps all 602 trials, two per model and scenario, with corrected verdicts', () => {
    const run = SCORECARD.runs.find((entry) => entry.id === runId);
    expect(run?.scope).toBe('suite');
    expect(run?.memoryCoverage).toBe('incomplete');
    expect(run?.provenance.count).toBe(2);
    expect(run?.provenance.judgeModelId).toBe('anthropic-cli/claude-sonnet-5-5');
    expect(results).toHaveLength(28);
    const cells = results.flatMap((result) => result.cells);
    expect(cells).toHaveLength(301);
    expect(cells.every((cell) => cell.trials === 2)).toBe(true);
    expect(cells.reduce((n, cell) => n + cell.successes, 0)).toBe(576);
    expect(cells.reduce((n, cell) => n + cell.nonModelFailures, 0)).toBe(0);
    // Two rounds: the scorecard quotes counts, not rates, below three runs a scenario.
    for (const result of results) {
      const score = scoreModel(result, 2);
      expect(score.passRate).toBeNull();
      expect(score.weakestCellTrials).toBe(2);
      expect(score.claim).toBe(
        `${score.successes}/${score.attributableTrials} (some tasks run 2× — count not rate)`,
      );
    }
    const note = run?.note ?? '';
    expect(note).toContain('after 6 verdicts were corrected');
    expect(note).toContain('its row is a preview');
  });

  it('records each model at its catalog settings, under its plain id', () => {
    expect(Object.fromEntries(MODELS.map((id) => [id, passesOf(id)]))).toEqual({
      'qwen3.8-27b-q4': 84,
      'qwen4-35b-a3b-q4': 85,
      'inkling2-mini-26b-nvfp4': 84,
      'muse-glimmer-1.5-30b-q4': 83,
      'nemotron-cascade3-30b-q4': 74,
      'mistral-5-nano-95b-a7b-mxfp4': 81,
      'deepseek-v4.1-flash-552b-q2': 85,
    });
    expect(new Set(results.map((r) => r.label))).toEqual(
      new Set([
        'Qwen 3.8 (27B, Q4) · DFlash2',
        'Qwen4 (35B-A3B, Q4) · MTP',
        'Inkling 2 Mini (26B-A3B, NVFP4) · DSpark',
        'Muse Glimmer 1.5 (30B, Q4)',
        'Nemotron Cascade 3 (30B-A3B, Q4)',
        'Mistral 5 Nano (95B-A7B, MXFP4) · llama.cpp b13683',
        'DeepSeek V4.1 Flash 1214 (552B, 2-bit) · ds4',
      ]),
    );
  });

  it('names the engine each model ran, and labels the one no release ships', () => {
    const engineOf = (modelId: string) =>
      new Set(results.filter((r) => r.modelId === modelId).map((r) => r.engine));
    expect(engineOf('deepseek-v4.1-flash-552b-q2')).toEqual(new Set(['ds4']));
    for (const modelId of MODELS.filter((id) => !id.startsWith('deepseek'))) {
      expect(engineOf(modelId)).toEqual(new Set(['llama-cpp']));
    }
    const builds = SCORECARD.runs.find((entry) => entry.id === runId)?.provenance.engineBuilds;
    expect(builds?.['llama-cpp']).toContain('build 13368');
    expect(builds?.['llama-cpp (Mistral 5 Nano)']).toContain('build 13683');
    expect(builds?.ds4).toContain('main-2026-12-16');
    const mistral = results.filter((r) => r.modelId === 'mistral-5-nano-95b-a7b-mxfp4');
    expect(
      mistral.every((r) => r.taskMeasurements?.[0]?.label.startsWith('Upstream llama.cpp 13683')),
    ).toBe(true);
    const deepseek = results.filter((r) => r.modelId === 'deepseek-v4.1-flash-552b-q2');
    expect(deepseek.every((r) => r.runtime?.contextTokens === 131072)).toBe(true);
    expect(deepseek.every((r) => r.runtime?.kvCacheType === undefined)).toBe(true);
  });

  it('is the newest round model pages quote for every model it ran on this machine', () => {
    for (const modelId of MODELS) {
      const measured = measuredResultFor(SCORECARD, modelId, spark);
      expect(measured?.run.id).toBe(runId);
      expect(measured?.result.suiteId).toBe('core');
      expect(
        measuredRowsFor(SCORECARD, modelId).filter(
          (row) => row.run.id === runId && row.result.modelId === modelId,
        ),
      ).toHaveLength(4);
    }
  });

  it('shows engine-log task speeds, not a probe, a pooled judge mean or memory', () => {
    expect(results.every((result) => !result.judge && !result.performance)).toBe(true);
    expect(groups).toHaveLength(28);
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
    expect(reviewed).toBe(263);
    // Mistral's round-2 A/B test readout: the judge call failed, not the deliverable.
    expect(groups.reduce((n, group) => n + group.excludedReviews, 0)).toBe(1);
    expect(groups.reduce((n, group) => n + group.noArtifact, 0)).toBe(1);
    expect(groups.reduce((n, group) => n + (group.notApplicableReviews ?? 0), 0)).toBe(337);
    const judges = new Set(groups.flatMap((group) => group.judgments.map((j) => j.judgeModel)));
    expect([...judges]).toEqual(['anthropic-cli/claude-sonnet-5-5']);
  });
});
