import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BenchCaseOutcome } from '@bendyline/gezel/eval';
import { afterEach, describe, expect, it } from 'vitest';
import { outcomeHashFor, verdictReadOutcome } from './score.ts';
import { dropStaleJudgements, judgementFileFor } from './stale-judgements.ts';

function outcome(caseId: string, reply = '[]'): BenchCaseOutcome {
  return {
    schemaVersion: 1,
    packVersion: '0.1.0',
    taskId: 'review-strunk',
    caseId,
    trial: 0,
    seed: 1000,
    model: 'llama-cpp:m',
    contextWindow: 32768,
    usable: true,
    checks: [{ id: 'ok', label: 'ok', score: 1, weight: 1 }],
    artifact: { kind: 'json', content: reply },
    judgeInput: null,
    calls: [{ promptTokens: 10, completionTokens: 100, finishReason: 'stop', ms: 5 }],
    error: null,
    notes: [],
    ms: 5,
  };
}

const at = (ms: number) => new Date(ms);

describe('dropStaleJudgements', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function caseFiles(caseId: string, outcomeMs: number, verdictMs: number | null) {
    const file = join(dir, 'review-strunk', `${caseId}-t0.json`);
    await writeFile(file, JSON.stringify(outcome(caseId)));
    await utimes(file, at(outcomeMs), at(outcomeMs));
    if (verdictMs !== null) {
      await writeFile(judgementFileFor(file), '{}');
      await utimes(judgementFileFor(file), at(verdictMs), at(verdictMs));
    }
    return file;
  }

  it('removes a verdict that records a different outcome, whenever it was written', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-docbench-stale-'));
    await mkdir(join(dir, 'review-strunk'));
    const changed = join(dir, 'review-strunk', 'book-club-notes-t0.json');
    const same = join(dir, 'review-strunk', 'winter-garden-t0.json');
    await writeFile(changed, JSON.stringify(outcome('book-club-notes', '[{"quote":"new"}]')));
    await writeFile(same, JSON.stringify(outcome('winter-garden')));
    const hashOf = (reply: string) => outcomeHashFor(outcome('x', reply));
    await writeFile(judgementFileFor(changed), JSON.stringify({ outcomeHash: hashOf('[]') }));
    await writeFile(judgementFileFor(same), JSON.stringify({ outcomeHash: hashOf('[]') }));

    // Both outcomes were rewritten after their verdicts; only one changed.
    const removed = await dropStaleJudgements(dir, 0);

    expect(removed).toEqual([judgementFileFor(changed)]);
    expect(existsSync(judgementFileFor(same))).toBe(true);
  });

  it('removes a verdict without a recorded outcome when the pass rewrote its outcome', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-docbench-stale-'));
    await mkdir(join(dir, 'review-strunk'));
    const passStarted = 2_000_000_000_000;
    // Judged earlier, rewritten by this pass: stale.
    const rewritten = await caseFiles('book-club-notes', passStarted + 5_000, passStarted - 60_000);
    // Untouched by this pass: its verdict stands.
    const untouched = await caseFiles('winter-garden', passStarted - 90_000, passStarted - 60_000);
    // Rewritten and already judged again afterwards: current.
    const rejudged = await caseFiles('inventory-memo', passStarted + 5_000, passStarted + 9_000);
    // Rewritten, never judged: nothing to remove.
    await caseFiles('session-summary', passStarted + 5_000, null);

    const removed = await dropStaleJudgements(dir, passStarted);

    expect(removed).toEqual([judgementFileFor(rewritten)]);
    expect(existsSync(judgementFileFor(rewritten))).toBe(false);
    expect(existsSync(judgementFileFor(untouched))).toBe(true);
    expect(existsSync(judgementFileFor(rejudged))).toBe(true);
  });

  it('names the verdict beside its outcome', () => {
    expect(judgementFileFor('/r/cases/review-un/a-t2.json')).toBe(
      '/r/cases/review-un/a-t2.judge.json',
    );
  });
});

describe('verdictReadOutcome', () => {
  it('matches a verdict to the outcome it read, and trusts one that predates the hash', () => {
    const reviewed = outcome('a', '[{"quote":"one"}]');
    expect(verdictReadOutcome({ outcomeHash: outcomeHashFor(reviewed) }, reviewed)).toBe(true);
    expect(verdictReadOutcome({ outcomeHash: outcomeHashFor(outcome('a')) }, reviewed)).toBe(false);
    expect(verdictReadOutcome({}, reviewed)).toBe(true);
  });
});
