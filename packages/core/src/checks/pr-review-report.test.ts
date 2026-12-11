import { describe, expect, it } from 'vitest';
import {
  parsePrReviewFindings,
  parsePrReviewSuggestions,
  withoutPlacedSuggestions,
} from './pr-review-report.js';

const REPORT = [
  '# Pull Request Review — PR #12: Faster widgets',
  '',
  '## Summary',
  'Changes the cache.',
  '',
  'Coverage: 3/3 changed files across 1 batches.',
  '',
  '## Findings',
  '| # | Severity | Source | File | Line | Finding | Recommendation |',
  '|---|----------|--------|------|------|---------|----------------|',
  '| 1 | major | B1-1 | `src/cache.ts` | 42 | When `get` misses, the entry is never stored. | Store the value after the fetch. |',
  '| 2 | **minor** | V1-1 | src/a\\|b.ts | L7-9 | Pipes \\| in a cell stay in the cell. | Keep it. |',
  '| 3 | nit | B1-2 | `src/v2:5` | — | Reads the line from the file cell. | |',
  '| x | major | B1-3 | src/skip.ts | 3 | Not a numbered row. | |',
  '',
  '## Verdict',
  'Verdict: request-changes',
  'One major finding.',
  '',
  '## Suggested changes',
  '',
  '### Finding 1 — `src/cache.ts:41-42`',
  '',
  '```suggestion',
  '  const value = await fetch(key);',
  '  cache.set(key, value);',
  '```',
  '',
  '### 3 — `src/v2:5`',
  '',
  '```suggestion',
  'export const answer = 42;',
  '```',
  '',
  '### Finding 2 — no range here',
  '',
  '```suggestion',
  'ignored',
  '```',
].join('\n');

describe('reading a finished pull request review', () => {
  it('reads the findings table by its header, tolerating how models write cells', () => {
    expect(parsePrReviewFindings(REPORT)).toEqual([
      {
        number: 1,
        severity: 'major',
        source: 'B1-1',
        path: 'src/cache.ts',
        line: 42,
        finding: 'When `get` misses, the entry is never stored.',
        recommendation: 'Store the value after the fetch.',
      },
      {
        number: 2,
        severity: 'minor',
        source: 'V1-1',
        path: 'src/a|b.ts',
        line: 7,
        finding: 'Pipes | in a cell stay in the cell.',
        recommendation: 'Keep it.',
      },
      {
        number: 3,
        severity: 'nit',
        source: 'B1-2',
        path: 'src/v2',
        line: 5,
        finding: 'Reads the line from the file cell.',
      },
    ]);
  });

  it('reads no rows from a report without the findings table', () => {
    expect(
      parsePrReviewFindings('## Summary\nNo findings.\n\n## Verdict\nVerdict: approve'),
    ).toEqual([]);
  });

  it('reads each suggested change with the finding and the lines it replaces', () => {
    expect(parsePrReviewSuggestions(REPORT)).toEqual([
      {
        number: 1,
        path: 'src/cache.ts',
        startLine: 41,
        line: 42,
        code: '  const value = await fetch(key);\n  cache.set(key, value);',
      },
      { number: 3, path: 'src/v2', startLine: 5, line: 5, code: 'export const answer = 42;' },
    ]);
  });

  it('reads a heading whether or not the path is in backticks', () => {
    const plain = REPORT.replace('`src/cache.ts:41-42`', 'src/cache.ts:41-42');
    expect(parsePrReviewSuggestions(plain)[0]).toMatchObject({
      number: 1,
      path: 'src/cache.ts',
      startLine: 41,
      line: 42,
    });
  });

  it('leaves out a range too large to be a suggestion', () => {
    const big = REPORT.replace('`src/cache.ts:41-42`', '`src/cache.ts:1-90`');
    expect(parsePrReviewSuggestions(big).map((s) => s.number)).toEqual([3]);
  });

  it('takes placed suggestions out of the summary, and the heading with the last', () => {
    const one = withoutPlacedSuggestions(REPORT, new Set([1]));
    expect(one).not.toContain('cache.set(key, value)');
    expect(one).toContain('## Suggested changes');
    expect(one).toContain('export const answer = 42;');
    const all = withoutPlacedSuggestions(REPORT, new Set([1, 3]));
    expect(all).not.toContain('## Suggested changes');
    expect(all).toContain('Verdict: request-changes');
    expect(withoutPlacedSuggestions(REPORT, new Set())).toBe(REPORT);
  });
});
