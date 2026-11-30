import { describe, expect, it } from 'vitest';
import { gateCheckPatternProblems, stepGatePatternProblems } from './gate-pattern-problems.js';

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
