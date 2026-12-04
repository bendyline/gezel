import { describe, expect, it } from 'vitest';
import { condensePresentedToolOutput, requestTermsOf } from './condense-presented-output.js';

const filler = (count: number, from = 0) =>
  Array.from(
    { length: count },
    (_, i) =>
      `Item ${from + i}: the harbor group reviewed the budget schedule and moved the pilot review to the following week.`,
  ).join(' ');

describe('what a shortened response keeps for the request', () => {
  const terms = requestTermsOf(
    'Read part-1.md through part-8.md. Four of them contain a line starting DECISION. List the four decisions.',
  );

  it('reads a request for its words, without filler or plurals', () => {
    expect([...terms]).toEqual(
      expect.arrayContaining(['read', 'part', 'contain', 'line', 'starting', 'decision', 'list']),
    );
    expect(terms.has('decisions')).toBe(false);
    for (const word of ['the', 'of', 'them', 'a', 'md', '1']) expect(terms.has(word)).toBe(false);
  });

  it('keeps a mid-file line that uses the request’s words', () => {
    const file = `${filler(60)}\n\nDECISION: distances are always in nautical miles.\n\n${filler(60, 60)}`;

    const plain = condensePresentedToolOutput(file, 200);
    const aware = condensePresentedToolOutput(file, 200, { requestTerms: terms });

    expect(plain).not.toContain('nautical miles');
    expect(aware).toContain('DECISION: distances are always in nautical miles.');
    expect(aware).toContain('kept because the request mentions them');
    expect(aware).toContain('Item 0:');
    expect(aware.trimEnd().endsWith('following week.')).toBe(true);
    expect(aware.length).toBeLessThanOrEqual(1_000);
  });

  it('finds the sentence inside one long paragraph, and leaves numbers whole', () => {
    const file = `${filler(60)} DECISION: the build moves to part-3.md at version 3.14 next. ${filler(60, 60)}`;

    const aware = condensePresentedToolOutput(file, 200, { requestTerms: terms });

    expect(aware).toContain('DECISION: the build moves to part-3.md at version 3.14 next.');
  });

  it('passes over a word that is on every line', () => {
    const everyLine = Array.from(
      { length: 80 },
      (_, i) => `row ${i}: the decision log has nothing new here to report at all`,
    );
    everyLine[40] = 'row 40: launch day is March 14, starting at noon';
    const aware = condensePresentedToolOutput(everyLine.join('\n'), 200, { requestTerms: terms });

    expect(aware).toContain('row 40: launch day is March 14');
    expect(aware).not.toContain('row 39:');
  });

  it('is the plain excerpt when nothing in the response uses the request’s words', () => {
    const file = filler(120);
    expect(condensePresentedToolOutput(file, 200, { requestTerms: terms })).toBe(
      condensePresentedToolOutput(file, 200),
    );
    expect(condensePresentedToolOutput(file, 200, { requestTerms: new Set() })).toBe(
      condensePresentedToolOutput(file, 200),
    );
  });

  it('leaves a response it already shortened alone', () => {
    const file = `${filler(60)}\nDECISION: launch day is March 14.\n${filler(60, 60)}`;
    const once = condensePresentedToolOutput(file, 200, { requestTerms: terms });

    expect(once.length).toBeGreaterThan(500);
    expect(condensePresentedToolOutput(once, 200, { requestTerms: terms })).toBe(once);
    expect(condensePresentedToolOutput(once, 200)).toBe(once);
  });
});

describe('already presented tool output', () => {
  it('distinguishes context shortening from an initially incomplete read', () => {
    const result = condensePresentedToolOutput(`SOURCE START ${'x'.repeat(4000)} SOURCE END`, 200);
    expect(result.length).toBeLessThanOrEqual(500);
    expect(result).toContain('after being presented');
    expect(result).toContain('Do not restart completed reads');
    expect(result).toContain('SOURCE START');
    expect(result).toContain('SOURCE END');
    expect(result).not.toContain('tool output truncated');
    expect(result).not.toContain('re-run');
  });
  it('never claims an initially truncated source was fully read', () => {
    const original = `${'x'.repeat(4000)}\n…[tool output truncated: 2,000 additional chars dropped; re-run with a narrower request]`;
    const result = condensePresentedToolOutput(original);
    expect(result).toContain('original response was also truncated; unread content may remain');
    expect(result).not.toContain('fully read');
  });
  it('preserves an execution failure header and error tail', () => {
    const result = condensePresentedToolOutput(
      `✗ compile failed (exit 2)\n${'x'.repeat(4000)}\nSyntaxError: missing closing brace`,
    );
    expect(result).toContain('failed (exit 2)');
    expect(result).toContain('SyntaxError: missing closing brace');
  });
  it('keeps short responses unchanged and does not repeatedly shorten its own notice', () => {
    expect(condensePresentedToolOutput('Read completed.')).toBe('Read completed.');
    const first = condensePresentedToolOutput('x'.repeat(4000));
    expect(condensePresentedToolOutput(first)).toBe(first);
  });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 200, 500, 1000])(
    'bounds excerpts for budget %s',
    (budget) => {
      const result = condensePresentedToolOutput('x'.repeat(4000), budget);
      expect(result.length).toBeLessThanOrEqual(
        Number.isFinite(budget) ? Math.max(500, budget) : 500,
      );
    },
  );
});
