import { existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { readOutcomes } from './pack.ts';
import { type CaseJudgement, outcomeHashFor } from './score.ts';

/** Where the judge's verdict on an outcome file is kept. */
export function judgementFileFor(outcomeFile: string): string {
  return outcomeFile.replace(/\.json$/u, '.judge.json');
}

/**
 * Remove the verdicts on outcomes a generation pass changed. A verdict that
 * records the outcome it read is dropped only when that outcome is now
 * different, so a regenerated case that came out the same keeps its verdict.
 * One written before verdicts recorded it is dropped when its outcome was
 * rewritten during the pass: Inkling's book-club-notes review, regenerated
 * with its thinking cut short, kept the verdict on its earlier review
 * (docbench 0.5.1, 2026-12-10). Returns the files removed.
 */
export async function dropStaleJudgements(casesDir: string, sinceMs: number): Promise<string[]> {
  const removed: string[] = [];
  for (const { file, outcome } of await readOutcomes(casesDir)) {
    const verdictFile = judgementFileFor(file);
    if (!existsSync(verdictFile)) continue;
    const verdict = JSON.parse(await readFile(verdictFile, 'utf8')) as Partial<CaseJudgement>;
    const stale =
      typeof verdict.outcomeHash === 'string'
        ? verdict.outcomeHash !== outcomeHashFor(outcome)
        : await rewrittenAfter(file, verdictFile, sinceMs);
    if (!stale) continue;
    await rm(verdictFile, { force: true });
    removed.push(verdictFile);
  }
  return removed;
}

async function rewrittenAfter(file: string, verdictFile: string, sinceMs: number) {
  const outcomeWritten = (await stat(file)).mtimeMs;
  return outcomeWritten >= sinceMs && (await stat(verdictFile)).mtimeMs < outcomeWritten;
}
