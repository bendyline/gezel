import { describe, expect, it, vi } from 'vitest';
import { DocumentSelection, rankedWithin, rowMaskOf } from './document-selection.js';

/** Rows ranked from the highest number down, as `read` of a ranked query would give them. */
function ranked(total: number) {
  return vi.fn((_condition: string, _params: string[], limit: number) =>
    Array.from({ length: Math.min(limit, total) }, (_, i) => total - i),
  );
}

describe('DocumentSelection', () => {
  it('counts each document once and leaves out numbers the catalog lacks', () => {
    const selection = DocumentSelection.of([3, 1, 3, 0, 9], 5);
    expect(selection.size).toBe(2);
    expect(selection.numbers()).toEqual([1, 3]);
    expect([0, 1, 2, 3, 9].map((n) => selection.has(n))).toEqual([false, true, false, true, false]);
  });
});

describe('rankedWithin', () => {
  it('hands a narrow mask to the query', () => {
    const read = vi.fn(() => [2]);
    const mask = rowMaskOf(DocumentSelection.of([2, 4], 10));
    expect(rankedWithin(mask, 3, read, (row) => row)).toEqual([2]);
    expect(read).toHaveBeenCalledWith(expect.stringContaining('+rowid IN'), ['[2,4]'], 3);
  });

  it('reads nothing for an empty mask', () => {
    const read = ranked(10);
    expect(rankedWithin(rowMaskOf(DocumentSelection.of([], 10)), 3, read, (row) => row)).toEqual(
      [],
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('gives the same rows for a wide mask, however far down they are', () => {
    const total = 60_000;
    const all = Array.from({ length: total }, (_, i) => i + 1);
    const cases = {
      'one read': all.filter((n) => n % 10 !== 0),
      // All of the allowed rows rank below the 30,000 that are not.
      'at the bottom': all.filter((n) => n <= 30_000),
    };
    for (const [name, members] of Object.entries(cases)) {
      const mask = rowMaskOf(DocumentSelection.of(members, total));
      const read = ranked(total);
      expect(
        rankedWithin(mask, 5, read, (row) => row),
        name,
      ).toEqual(members.slice(-5).reverse());
      expect(read.mock.calls.length > 1, name).toBe(name === 'at the bottom');
    }
  });

  it('stops when the ranked rows run out', () => {
    const total = 50_000;
    const mask = rowMaskOf(
      DocumentSelection.of(
        Array.from({ length: 25_000 }, (_, i) => i + 1),
        total,
      ),
    );
    // Only 30 rows match the words, of which the two lowest may be returned.
    const read = vi.fn((_condition: string, _params: string[], limit: number) =>
      Array.from({ length: Math.min(limit, 30) }, (_, i) => 25_028 - i),
    );
    expect(rankedWithin(mask, 5, read, (row) => row)).toEqual([25_000, 24_999]);
  });
});
