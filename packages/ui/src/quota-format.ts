import { formatUsd } from '@bendyline/gezel';
import type { QuotaBucket } from '@bendyline/gezel-client';

/**
 * A bucket's machine-style name ("premium_interactions") as a person reads it
 * ("Premium interactions"). Only the first word is capitalized, because it
 * reads as a sentence and not as a title.
 */
export function humanizeBucketName(raw: string): string {
  const spaced = raw.replace(/[_-]+/g, ' ').trim();
  if (!spaced) return raw;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** An amount in the bucket's own unit: dollars, or a count of requests. */
export function formatQuotaAmount(bucket: Pick<QuotaBucket, 'unit'>, value: number): string {
  return bucket.unit === 'usd' ? formatUsd(value) : value.toLocaleString('en-US');
}

/**
 * How much of a bucket is used, 0 to 100 and more when it is over. Derived
 * from the counts, because `remainingPercent` is already on a 0 to 100 scale
 * and reading it as a fraction once showed -2870%.
 */
export function quotaUsedPercent(bucket: Pick<QuotaBucket, 'used' | 'limit'>): number {
  return bucket.limit > 0 ? Math.round((bucket.used / bucket.limit) * 100) : 0;
}
