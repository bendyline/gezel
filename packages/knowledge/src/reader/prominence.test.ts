import { describe, expect, it } from 'vitest';
import { estimateProminence } from './prominence.js';

describe('estimateProminence', () => {
  const br = (bodyBytes: number, aliases = 0) =>
    estimateProminence({ bodyBytes, bodyCodec: 'br', aliases });

  it('rises with how much is written and how many names a subject has', () => {
    expect(br(400)).toBeLessThan(br(1_100));
    expect(br(1_100)).toBeLessThan(br(12_000));
    expect(br(1_100)).toBeLessThan(br(1_100, 4));
    // Other names tip the balance between similar articles, no more.
    expect(br(1_100, 4)).toBeLessThan(br(12_000));
  });

  it('stays between 0 and 1', () => {
    expect(br(0)).toBe(0);
    expect(br(5_000_000, 500)).toBe(1);
  });

  it('compares a body stored as text with one stored compressed', () => {
    expect(estimateProminence({ bodyBytes: 2_500, bodyCodec: 'none', aliases: 0 })).toBeCloseTo(
      br(1_000),
      3,
    );
  });
});
