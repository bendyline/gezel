import { expect, it } from 'vitest';
import { formatModelPrice, formatUsd } from './format-usd.js';

it('never shows a small cost as free', () => {
  expect(formatUsd(0)).toBe('$0.00');
  expect(formatUsd(0.0002)).toBe('less than $0.001');
  expect(formatUsd(0.0123)).toBe('$0.012');
  expect(formatUsd(0.25)).toBe('$0.25');
  expect(formatUsd(12)).toBe('$12.00');
});

it('says what a hosted model costs, and nothing about one with no price', () => {
  expect(formatModelPrice({ free: true })).toBe('Free');
  expect(formatModelPrice({ pricing: { inputPerMillion: 3, outputPerMillion: 15 } })).toBe(
    '$3 in, $15 out',
  );
  expect(formatModelPrice({ pricing: { inputPerMillion: 0.055, outputPerMillion: 0.25 } })).toBe(
    '$0.055 in, $0.25 out',
  );
  expect(formatModelPrice({})).toBeUndefined();
});
