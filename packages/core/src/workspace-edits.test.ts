import { describe, expect, it } from 'vitest';
import { computeReplaceInFile, singleHunkPatch } from './workspace-edits.js';

describe('singleHunkPatch', () => {
  const before = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');

  it('shows the changed lines with three lines either side', () => {
    const after = before.replace('line 6', 'line six');
    expect(singleHunkPatch('report.md', before, after)).toBe(
      [
        '--- report.md',
        '+++ report.md',
        '@@ -3,7 +3,7 @@',
        ' line 3',
        ' line 4',
        ' line 5',
        '-line 6',
        '+line six',
        ' line 7',
        ' line 8',
        ' line 9',
        '',
      ].join('\n'),
    );
  });

  it('counts lines added at the start and taken from the end', () => {
    expect(singleHunkPatch('a', before, `new\n${before}`)).toContain('@@ -1,3 +1,4 @@\n+new\n');
    expect(singleHunkPatch('a', before, before.replace('\nline 12', ''))).toContain(
      '@@ -9,4 +9,3 @@',
    );
  });

  it('is empty when nothing changed', () => {
    expect(singleHunkPatch('a', before, before)).toBe('');
  });
});

describe('computeReplaceInFile', () => {
  it('names the tool that was called, and only the line editor its drawer has', () => {
    const same = { path: 'tasks/3/report.md', find: 'Total', replace: 'Total' };
    expect(() => computeReplaceInFile('Total', { ...same, tool: 'replace_in_artifact' })).toThrow(
      'replace_in_artifact is a no-op',
    );
    const twice = { ...same, find: 'Total:\n  46,900', replace: 'x' };
    const text = 'Total:\n    46,900\n\nTotal:\n      46,900\n';
    expect(() => computeReplaceInFile(text, twice)).toThrow('or use `replace_lines`');
    expect(() => computeReplaceInFile(text, { ...twice, tool: 'replace_in_artifact' })).toThrow(
      /so it is unique\.$/,
    );
  });
});
