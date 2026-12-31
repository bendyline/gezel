import { expect, it } from 'vitest';
import { formatQuotaAmount, humanizeBucketName, quotaUsedPercent } from './quota-format.js';

it('names a bucket as a sentence', () => {
  expect(humanizeBucketName('premium_interactions')).toBe('Premium interactions');
  expect(humanizeBucketName('spending_limit')).toBe('Spending limit');
});

it('writes a spending limit as money and a request limit as a count', () => {
  expect(formatQuotaAmount({ unit: 'usd' }, 3.5)).toBe('$3.50');
  expect(formatQuotaAmount({}, 1500)).toBe('1,500');
});

it('works out the used share from the counts', () => {
  expect(quotaUsedPercent({ used: 12, limit: 50 })).toBe(24);
  expect(quotaUsedPercent({ used: 60, limit: 50 })).toBe(120);
  expect(quotaUsedPercent({ used: 1, limit: 0 })).toBe(0);
});
