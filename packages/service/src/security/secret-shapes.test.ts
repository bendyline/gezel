import { describe, expect, it } from 'vitest';
import { looksLikeSecret } from './secret-shapes.js';

describe('looksLikeSecret', () => {
  it('knows the keys Gezel itself holds', () => {
    expect(looksLikeSecret(`sk-or-v1-${'0a1b2c3d'.repeat(8)}`)).toBe(true);
    expect(looksLikeSecret(`sk-ant-api03-${'a'.repeat(40)}`)).toBe(true);
    expect(looksLikeSecret(`sk-proj-${'a'.repeat(40)}`)).toBe(true);
  });

  it('leaves ordinary text alone', () => {
    expect(looksLikeSecret('Paste the key that starts with sk-or-v1- into Settings.')).toBe(false);
  });
});
