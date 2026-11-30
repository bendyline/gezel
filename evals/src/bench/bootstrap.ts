/**
 * Statistics shared by the prompt-pack benchmarks: a seeded PRNG so a report's intervals are
 * reproducible, percentile intervals, and rank bands of models whose intervals overlap.
 * Moved here from docbench's score.ts unchanged (pinned by docbench/characterization.test.ts).
 */

/** A deterministic PRNG, so a report's intervals are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Interval = readonly [number, number];

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[index] ?? Number.NaN;
}

/** The 2.5th and 97.5th percentiles of the finite draws. */
export function interval(values: number[]): Interval {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return [percentile(sorted, 0.025), percentile(sorted, 0.975)];
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? null)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * Rank bands: models sorted by score share a band while their intervals
 * overlap the band leader's. Band 1 is the best. A model whose interval sits
 * wholly below its band leader's starts the next band.
 */
export function assignBands(
  models: readonly { readonly id: string; readonly score: number; readonly ci: Interval }[],
): Map<string, number> {
  const sorted = [...models].sort((a, b) => b.score - a.score);
  const bands = new Map<string, number>();
  let band = 0;
  let leader: (typeof sorted)[number] | undefined;
  for (const model of sorted) {
    if (!leader || model.ci[1] < leader.ci[0]) {
      band += 1;
      leader = model;
    }
    bands.set(model.id, band);
  }
  return bands;
}

/** A Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.959964): Interval {
  if (n === 0) return [Number.NaN, Number.NaN];
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}
