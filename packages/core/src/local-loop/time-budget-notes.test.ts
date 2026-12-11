import { describe, expect, it } from 'vitest';
import { timeBudgetNotes, withRuntimeNote } from './time-budget-notes.js';

function clock(budgetMs: number) {
  let remaining = budgetMs;
  return {
    budgetMs,
    remainingMs: () => remaining,
    spend: (ms: number) => {
      remaining = Math.max(0, remaining - ms);
    },
  };
}

describe('time budget notes', () => {
  it('says each note once, at 60% and at 90% of the budget', () => {
    const c = clock(20 * 60_000);
    const next = timeBudgetNotes(c);
    expect(next()).toBeUndefined();
    c.spend(11 * 60_000);
    expect(next()).toBeUndefined();
    c.spend(60_000);
    const deliver = next();
    expect(deliver).toMatch(/^\[runtime\] You have about 8 minutes left\./);
    expect(deliver).toMatch(/complete version/);
    expect(next()).toBeUndefined();
    c.spend(6 * 60_000);
    const wrapUp = next();
    expect(wrapUp).toMatch(/almost up \(about 2 minutes left\)/);
    expect(wrapUp).toMatch(/Start nothing new/);
    expect(next()).toBeUndefined();
  });

  it('skips straight to the last note when the first moment passed unseen', () => {
    const c = clock(10 * 60_000);
    const next = timeBudgetNotes(c);
    c.spend(9.5 * 60_000);
    expect(next()).toMatch(/almost up/);
    expect(next()).toBeUndefined();
  });

  it('adds a due note after a tool result, and nothing otherwise', () => {
    expect(withRuntimeNote('ok', undefined)).toBe('ok');
    expect(withRuntimeNote('ok', () => undefined)).toBe('ok');
    expect(withRuntimeNote('ok', () => '[runtime] hurry')).toBe('ok\n\n[runtime] hurry');
  });
});
