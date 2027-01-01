import { describe, expect, it } from 'vitest';
import { placeFacts } from './place-facts.js';

describe('placeFacts', () => {
  it('reads what the producer says about a place', () => {
    const facts = { prominence: 0.82, kind: 'museum', advisories: ['tragedy'], precision: 'spot' };
    expect(placeFacts(facts)).toEqual(facts);
  });

  it('has nothing to say about a document without it', () => {
    expect(placeFacts(undefined)).toEqual({});
    expect(placeFacts('museum')).toEqual({});
    expect(placeFacts({})).toEqual({});
  });

  it('tells a producer who found nothing from one who did not look', () => {
    expect(placeFacts({ advisories: [] })).toEqual({ advisories: [] });
    expect(placeFacts({ advisories: ['Not A Word'] })).toEqual({});
  });

  it('drops a malformed field and keeps the rest', () => {
    expect(
      placeFacts({
        prominence: 7,
        kind: 'park',
        advisories: ['tragedy', 'tragedy', 4, 'Not A Word'],
        precision: 'somewhere',
      }),
    ).toEqual({ kind: 'park', advisories: ['tragedy'] });
    expect(placeFacts({ prominence: Number.NaN, kind: '<b>', advisories: 'tragedy' })).toEqual({});
  });
});
