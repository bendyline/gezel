import { describe, expect, it } from 'vitest';
import { computeReplaceInFile, computeReplaceLines, singleHunkPatch } from './workspace-edits.js';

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

describe('computeReplaceLines', () => {
  const edit = (text: string, startLine: number, endLine: number, content: string) =>
    computeReplaceLines(text, { path: 'notes.md', startLine, endLine, content });

  // Text appended to a CRLF file leaves one that ends in a bare LF. Editing
  // line 1 then took the last character off line 2.
  it('leaves the other lines as they were in a file with mixed line endings', () => {
    expect(edit('foo\r\nbar\n', 1, 1, 'x')).toBe('x\r\nbar\n');
    expect(edit('foo\r\nbar\nbaz\r\n', 2, 2, 'one\ntwo')).toBe('foo\r\none\ntwo\nbaz\r\n');
    expect(edit('foo\r\nbar\nbaz', 3, 3, 'end')).toBe('foo\r\nbar\nend');
    expect(edit('foo\nbar\r\n', 1, 1, '')).toBe('bar\r\n');
  });

  it('gives new lines the ending of the lines they replace', () => {
    expect(edit('a\r\nb\r\nc\r\n', 2, 2, 'x\ny\n')).toBe('a\r\nx\r\ny\r\nc\r\n');
    expect(edit('a\nb\n', 2, 2, 'x\r\ny')).toBe('a\nx\ny\n');
    expect(edit('a\r\nb', 2, 2, 'x\ny')).toBe('a\r\nx\r\ny');
  });

  it('keeps whether the file ends in a line break', () => {
    expect(edit('a\nb\nc', 3, 3, '')).toBe('a\nb');
    expect(edit('a\nb\nc\n', 2, 3, '')).toBe('a\n');
    expect(edit('a\nb\n', 1, 9, '')).toBe('');
    expect(edit('a', 1, 1, 'b\n')).toBe('b');
  });

  it('keeps blank lines, inside the edit and around it', () => {
    expect(edit('a\n\nb\n\n', 3, 3, 'c')).toBe('a\n\nc\n\n');
    expect(edit('a\nb\n', 1, 1, '\n')).toBe('\nb\n');
  });

  it('refuses a range past the end, and an edit that changes nothing', () => {
    expect(() => edit('a\r\nb\n', 3, 3, 'x')).toThrow('(2 line(s))');
    expect(() => edit('', 1, 1, 'x')).toThrow('(0 line(s))');
    expect(() => edit('a\r\nb\n', 1, 1, 'a')).toThrow('no-op');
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
