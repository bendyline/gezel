import { describe, expect, it } from 'vitest';
import { containsPattern, grepMatches, notContainsPattern } from './files.js';
import {
  compileGatePattern,
  gateCheckPatternProblems,
  stepGatePatternProblems,
} from './gate-pattern.js';
import type { WorkspaceLike } from './types.js';

const ws = (files: Record<string, string>): WorkspaceLike => ({
  read: async (path) => files[path] ?? null,
  list: async () => Object.keys(files),
});

describe('compileGatePattern', () => {
  it('reads a leading inline-flag group as flags', () => {
    // Inkling 2 Mini authored this gate (craftbook-author-linear, 2026-11-27);
    // gilde's tailor-resume 1.0.0-1.0.4 shipped `(?i)^#+\s.*gap`.
    const r = compileGatePattern('(?i)PASS');
    expect(r.ok && r.re.test('verdict: pass')).toBe(true);
    const gap = compileGatePattern('(?i)^#+\\s.*gap', 'm');
    expect(gap.ok && gap.re.flags).toBe('im');
    expect(gap.ok && gap.re.test('intro\n## Gaps')).toBe(true);
  });

  it('keeps an anchor that comes before the group, and stacks groups', () => {
    const r = compileGatePattern('^(?s)(?i)a.b');
    expect(r.ok && r.re.source).toBe('^a.b');
    expect(r.ok && r.re.flags).toBe('is');
    expect(r.ok && r.re.test('A\nB')).toBe(true);
  });

  it('leaves the scoped form and flags it does not know to JavaScript', () => {
    expect(compileGatePattern('(?i:pass)').ok).toBe(true);
    const x = compileGatePattern('(?x)a b');
    expect(x.ok).toBe(false);
    expect(!x.ok && x.error).toMatch(/Invalid group/);
    expect(compileGatePattern('pass', 'q').ok).toBe(false);
  });

  it('does not repeat a flag the author also set', () => {
    const r = compileGatePattern('(?i)pass', 'gi');
    expect(r.ok && r.re.flags).toBe('gi');
  });
});

describe('gate checks with an inline flag', () => {
  it('pass where they used to fail on every attempt', async () => {
    const files = ws({ 'out/report.md': '# Review\n\nVerdict: Pass' });
    expect((await containsPattern(files, 'out/report.md', '(?i)PASS')).ok).toBe(true);
    expect((await notContainsPattern(files, 'out/report.md', '(?i)FAIL')).ok).toBe(true);
    expect((await grepMatches(files, '(?i)verdict')).ok).toBe(true);
  });

  it('say the check is broken, not the file, when the pattern cannot run', async () => {
    const files = ws({ 'out/report.md': 'PASS' });
    const r = await containsPattern(files, 'out/report.md', '(?x)PASS');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/this check's own pattern/);
    expect(r.detail).toMatch(/Rewriting the file will not help/);
  });
});

describe('save-time pattern problems', () => {
  it('names each pattern that cannot run, across check kinds', () => {
    expect(
      gateCheckPatternProblems({ kind: 'contains', file: 'a.md', pattern: '(?i)PASS' }),
    ).toEqual([]);
    expect(gateCheckPatternProblems({ kind: 'contains', file: 'a.md', pattern: 'a(b' })[0]).toMatch(
      /^contains pattern \/a\(b\/ is not a regular expression JavaScript can run/,
    );
    expect(
      gateCheckPatternProblems({
        kind: 'valueGrounding',
        file: 'a.md',
        facts: [{ id: 'year', required: ['18(43'], forbidden: ['1844'] }],
      }),
    ).toHaveLength(1);
    expect(
      gateCheckPatternProblems({
        kind: 'unsupportedClaims',
        file: 'a.md',
        sourceFiles: ['s.md'],
        patterns: [{ pattern: 'first[' }, { pattern: 'only' }],
      }),
    ).toHaveLength(1);
  });

  it('checks stdlib pattern scripts and skips patterns filled from parameters', () => {
    expect(
      stepGatePatternProblems({
        at: 'completion',
        scripts: [
          { name: 'checkContains', scope: 'standard', inputs: { file: 'a.md', pattern: 'x)' } },
          {
            name: 'checkContains',
            scope: 'standard',
            inputs: { file: 'a.md', pattern: '{{topic}}(' },
          },
          { name: 'checkContains', scope: 'project', inputs: { pattern: 'x)' } },
        ],
      }),
    ).toHaveLength(1);
  });
});
