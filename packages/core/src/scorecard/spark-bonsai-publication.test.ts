import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCORECARD } from './index.js';

const id = '2026-11-27-windows-spark-bonsai-native-0-1-63';
const run = SCORECARD.runs.find((entry) => entry.id === id)!;
const results = SCORECARD.results.filter((result) => result.runId === id);
const groups = results.flatMap((result) => result.taskMeasurements ?? []);
const sum = <T>(items: T[], value: (item: T) => number) =>
  items.reduce((total, item) => total + value(item), 0);
const PASSES = 196;
const INFRA = 1;
const JUDGED = 112;
const NO_ARTIFACT = 2;
const NOT_APPLICABLE = 144;

describe('published Spark-X2.6 and Ternary Bonsai round on native 0.1.63', () => {
  it('says plainly that it is not comparable with the November round', () => {
    expect(run.note).toMatch(
      /^Not directly comparable with 2026-11-11-windows-small-outcome-bare:/,
    );
    expect(run.provenance).toMatchObject({
      harnessCommit: '5f5e2d87',
      gildeVersion: '0.3.0+local.58019bd1b',
      count: 3,
      judgeModelId: 'anthropic-cli/claude-sonnet-5-5',
      engineBuilds: { 'llama-cpp': expect.stringContaining('native 0.1.63 · llama.cpp v1.0.0') },
    });
  });

  it('keeps every attempt, with infrastructure exclusions separate from model failures', () => {
    expect(run.scope).toBe('suite');
    expect(run.memoryCoverage).toBe('system-only');
    expect(results).toHaveLength(8);
    expect(new Set(results.map((result) => result.modelId))).toEqual(
      new Set(['spark-x2.6-4b-q4', 'ternary-bonsai-2.5-27b-q2']),
    );
    const cells = results.flatMap((result) => result.cells);
    expect(cells).toHaveLength(2 * 43);
    expect(cells.every((cell) => cell.trials === 3)).toBe(true);
    expect(sum(cells, (cell) => cell.successes)).toBe(PASSES);
    expect(sum(cells, (cell) => cell.nonModelFailures)).toBe(INFRA);
  });

  it('records Bonsai as split between the GPU and the CPU at the context floor', () => {
    const context = (modelId: string) =>
      new Set(results.filter((r) => r.modelId === modelId).map((r) => r.grantedContextTokens));
    expect(context('ternary-bonsai-2.5-27b-q2')).toEqual(new Set([65536]));
    expect(context('spark-x2.6-4b-q4')).toEqual(new Set([166912]));
    expect(run.note).toContain('30 of its 65 dense feed-forward blocks ran on the CPU');
    expect(groups.every((group) => group.id === 'turbo-77w')).toBe(true);
    expect(sum(groups, (group) => group.trials)).toBe(258);
  });

  it('publishes Sonnet 5.5 reviews by rubric, never as one combined score', () => {
    expect(results.every((result) => result.judge === undefined)).toBe(true);
    const judgments = groups.flatMap((group) => group.judgments);
    expect(sum(judgments, (judge) => judge.artifacts)).toBe(JUDGED);
    expect(judgments.every((judge) => judge.judgeModel === 'anthropic-cli/claude-sonnet-5-5')).toBe(
      true,
    );
    expect(sum(groups, (group) => group.noArtifact)).toBe(NO_ARTIFACT);
    expect(sum(groups, (group) => group.notApplicableReviews ?? 0)).toBe(NOT_APPLICABLE);
    expect(sum(groups, (group) => group.excludedReviews)).toBe(0);
  });

  it('ships matching downloads, verified hashes and working links', () => {
    const root = resolve(import.meta.dirname, '../../../..');
    const assets = resolve(root, 'docs/handboek/assets/scorecards', id);
    const read = (name: string) => JSON.parse(readFileSync(resolve(assets, name), 'utf8'));
    const published = read('scorecard.json');
    expect(published.runs).toEqual([run]);
    expect(published.results).toEqual(results);
    for (const file of read('manifest.json').files) {
      const content = readFileSync(resolve(root, file.path));
      expect(createHash('sha256').update(content).digest('hex'), file.path).toBe(file.sha256);
      expect(content.byteLength).toBe(file.bytes);
      if (!file.path.endsWith('.md')) continue;
      for (const [, link] of content.toString().matchAll(/\]\(([^)]+)\)/g)) {
        if (/^(https?:|#)/.test(link!)) continue;
        expect(existsSync(resolve(assets, link!)), `${file.path}: ${link}`).toBe(true);
      }
    }
    const note = readFileSync(
      resolve(root, 'docs/handboek/technical/scorecard-rounds', `${id}.md`),
      'utf8',
    );
    expect(note).toContain(`  - ${id}`);
    expect(note).toContain('not directly comparable');
    for (const [, link] of note.matchAll(/\]\(([^)]+)\)/g)) {
      expect(
        existsSync(resolve(root, 'docs/handboek/technical/scorecard-rounds', link!)),
        link,
      ).toBe(true);
    }
    const details = read('scorecard-details.json');
    expect(details.counts).toMatchObject({ recorded: 258, judged: JUDGED });
    expect(details.newInferenceCalls).toBe(0);
    expect(details.trials).toHaveLength(258);
    expect(details.comparability.comparedWith).toBe('2026-11-11-windows-small-outcome-bare');
  });
});
