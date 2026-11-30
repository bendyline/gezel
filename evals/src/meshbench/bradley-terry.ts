/**
 * Bradley–Terry ratings from blind pairwise comparisons.
 *
 * Each comparison of contestants i and j on one case is a Bernoulli trial (a tie counts as half a
 * win each) with log-odds  η = λi − λj + δ·o,  where o is +1 when i was shown first, −1 when j
 * was, and 0 when no judge was asked (a usable model beats an unusable one outright). δ measures
 * the judge's preference for whichever picture comes first; estimating it, rather than judging
 * both orders, keeps the cost down while the order stays balanced. A ridge prior (λ ~ N(0, 3²))
 * keeps a contestant that wins or loses everything finite and fixes the ratings' sum at zero.
 *
 * Intervals come from a cluster bootstrap: cases are resampled within family and every
 * comparison made on a drawn case comes with it. Resampling comparisons instead would treat the
 * dozens of comparisons on one case as independent evidence and understate the width by about the
 * square root of comparisons per case.
 */
import { type Interval, interval, mulberry32 } from '../bench/bootstrap.ts';

/** Elo points per unit of λ: 400 / ln 10. */
export const ELO_PER_LOGIT = 400 / Math.LN10;
const PRIOR_SD = 3;
const ORDER_PRIOR_SD = 3;

export interface Comparison {
  readonly a: string;
  readonly b: string;
  readonly caseId: string;
  readonly family: string;
  /** 1 when a won, 0 when b won, 0.5 for a tie. */
  readonly y: number;
  /** +1 a was shown first, −1 b was, 0 no judge was asked. */
  readonly order: -1 | 0 | 1;
}

export interface BradleyTerryFit {
  /** λ per contestant, summing to zero. */
  readonly lambda: ReadonlyMap<string, number>;
  /** 1000 + λ in Elo points. */
  readonly ratings: ReadonlyMap<string, number>;
  /** The judge's first-position preference in logits. */
  readonly order: number;
  readonly iterations: number;
  readonly converged: boolean;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Solves A x = b by Gaussian elimination with partial pivoting; A is small (contestants + 1). */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i] ?? 0]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    }
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const p = m[col]![col]!;
    if (Math.abs(p) < 1e-14) continue;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const f = m[row]![col]! / p;
      if (f === 0) continue;
      for (let k = col; k <= n; k += 1) m[row]![k]! -= f * m[col]![k]!;
    }
  }
  return m.map((row, i) => (Math.abs(row[i]!) < 1e-14 ? 0 : row[n]! / row[i]!));
}

/** The maximum a-posteriori ratings by Newton's method. */
export function fitBradleyTerry(
  contestants: readonly string[],
  comparisons: readonly Comparison[],
  options: { readonly maxIterations?: number } = {},
): BradleyTerryFit {
  const index = new Map(contestants.map((c, i) => [c, i]));
  const k = contestants.length;
  const theta = new Array<number>(k + 1).fill(0);
  let iterations = 0;
  let converged = false;
  for (; iterations < (options.maxIterations ?? 100); iterations += 1) {
    const gradient = new Array<number>(k + 1).fill(0);
    const hessian = Array.from({ length: k + 1 }, () => new Array<number>(k + 1).fill(0));
    for (const comparison of comparisons) {
      const i = index.get(comparison.a);
      const j = index.get(comparison.b);
      if (i === undefined || j === undefined || i === j) continue;
      const o = comparison.order;
      const p = sigmoid(theta[i]! - theta[j]! + theta[k]! * o);
      const r = comparison.y - p;
      const h = p * (1 - p);
      gradient[i]! += r;
      gradient[j]! -= r;
      gradient[k]! += r * o;
      hessian[i]![i]! -= h;
      hessian[j]![j]! -= h;
      hessian[i]![j]! += h;
      hessian[j]![i]! += h;
      hessian[k]![k]! -= h * o * o;
      hessian[i]![k]! -= h * o;
      hessian[k]![i]! -= h * o;
      hessian[j]![k]! += h * o;
      hessian[k]![j]! += h * o;
    }
    for (let i = 0; i < k; i += 1) {
      gradient[i]! -= theta[i]! / PRIOR_SD ** 2;
      hessian[i]![i]! -= 1 / PRIOR_SD ** 2;
    }
    gradient[k]! -= theta[k]! / ORDER_PRIOR_SD ** 2;
    hessian[k]![k]! -= 1 / ORDER_PRIOR_SD ** 2;
    // Newton: θ ← θ − H⁻¹ g, with H negative definite.
    const step = solve(hessian, gradient);
    let largest = 0;
    for (let i = 0; i <= k; i += 1) {
      const delta = step[i] ?? 0;
      theta[i] = (theta[i] ?? 0) - delta;
      largest = Math.max(largest, Math.abs(delta));
    }
    if (largest < 1e-9) {
      converged = true;
      iterations += 1;
      break;
    }
  }
  const mean = theta.slice(0, k).reduce((s, v) => s + v, 0) / Math.max(1, k);
  const lambda = new Map(contestants.map((c, i) => [c, theta[i]! - mean]));
  return {
    lambda,
    ratings: new Map([...lambda].map(([c, l]) => [c, 1000 + ELO_PER_LOGIT * l])),
    order: theta[k]!,
    iterations,
    converged,
  };
}

export interface RatedContestant {
  readonly id: string;
  readonly rating: number;
  readonly ci: Interval;
  /** Rank 1 is best; the interval of ranks across bootstrap draws. */
  readonly rank: number;
  readonly rankInterval: readonly [number, number];
  readonly comparisons: number;
  /** Wins plus half the ties, over comparisons. */
  readonly winRate: number;
}

export interface BradleyTerryReport {
  readonly contestants: readonly RatedContestant[];
  /** The judge's first-position preference, in logits, with its interval. */
  readonly order: { readonly estimate: number; readonly ci: Interval };
  /** Contestants with no comparison path to the largest connected group. */
  readonly disconnected: readonly string[];
  /** Share of fully compared triples whose majority preferences form a cycle. */
  readonly circularTriads: { readonly cyclic: number; readonly triples: number };
  readonly comparisons: number;
  readonly iterations: number;
}

function disconnectedFrom(
  contestants: readonly string[],
  comparisons: readonly Comparison[],
): string[] {
  const parent = new Map(contestants.map((c) => [c, c]));
  const find = (c: string): string => {
    const p = parent.get(c) ?? c;
    if (p === c) return c;
    const root = find(p);
    parent.set(c, root);
    return root;
  };
  for (const comparison of comparisons) {
    if (!parent.has(comparison.a) || !parent.has(comparison.b)) continue;
    parent.set(find(comparison.a), find(comparison.b));
  }
  const groups = new Map<string, string[]>();
  for (const c of contestants) groups.set(find(c), [...(groups.get(find(c)) ?? []), c]);
  const largest = [...groups.values()].sort((x, y) => y.length - x.length)[0] ?? [];
  return contestants.filter((c) => !largest.includes(c));
}

/** Majority preference cycles among triples where every pair was compared. */
export function circularTriads(contestants: readonly string[], comparisons: readonly Comparison[]) {
  const wins = new Map<string, number>();
  const key = (a: string, b: string) => `${a}\u0000${b}`;
  for (const c of comparisons) {
    wins.set(key(c.a, c.b), (wins.get(key(c.a, c.b)) ?? 0) + c.y);
    wins.set(key(c.b, c.a), (wins.get(key(c.b, c.a)) ?? 0) + (1 - c.y));
  }
  const beats = (a: string, b: string) => {
    const ab = wins.get(key(a, b));
    const ba = wins.get(key(b, a));
    if (ab === undefined || ba === undefined) return null;
    return ab > ba ? 1 : ab < ba ? -1 : 0;
  };
  let cyclic = 0;
  let triples = 0;
  for (let i = 0; i < contestants.length; i += 1) {
    for (let j = i + 1; j < contestants.length; j += 1) {
      for (let l = j + 1; l < contestants.length; l += 1) {
        const [a, b, c] = [contestants[i]!, contestants[j]!, contestants[l]!];
        const ab = beats(a, b);
        const bc = beats(b, c);
        const ca = beats(c, a);
        if (ab === null || bc === null || ca === null) continue;
        triples += 1;
        if (ab !== 0 && ab === bc && bc === ca) cyclic += 1;
      }
    }
  }
  return { cyclic, triples };
}

/** Ratings with cluster-bootstrap intervals over cases within family. */
export function rateContestants(
  contestants: readonly string[],
  comparisons: readonly Comparison[],
  options: { readonly iterations?: number; readonly seed?: number } = {},
): BradleyTerryReport {
  const fit = fitBradleyTerry(contestants, comparisons);
  // family → case → comparisons
  const families = new Map<string, Map<string, Comparison[]>>();
  for (const c of comparisons) {
    const cases = families.get(c.family) ?? new Map<string, Comparison[]>();
    cases.set(c.caseId, [...(cases.get(c.caseId) ?? []), c]);
    families.set(c.family, cases);
  }
  const random = mulberry32(options.seed ?? 0x5eed);
  const draws = new Map(contestants.map((c) => [c, [] as number[]]));
  const rankDraws = new Map(contestants.map((c) => [c, [] as number[]]));
  const orderDraws: number[] = [];
  for (let iteration = 0; iteration < (options.iterations ?? 400); iteration += 1) {
    const sample: Comparison[] = [];
    for (const cases of families.values()) {
      const list = [...cases.values()];
      for (let n = 0; n < list.length; n += 1)
        sample.push(...list[Math.floor(random() * list.length)]!);
    }
    const drawn = fitBradleyTerry(contestants, sample, { maxIterations: 50 });
    orderDraws.push(drawn.order);
    const ranked = [...drawn.ratings].sort((x, y) => y[1] - x[1]).map(([c]) => c);
    for (const c of contestants) {
      draws.get(c)!.push(drawn.ratings.get(c)!);
      rankDraws.get(c)!.push(ranked.indexOf(c) + 1);
    }
  }
  const counts = new Map(contestants.map((c) => [c, { n: 0, won: 0 }]));
  for (const c of comparisons) {
    const a = counts.get(c.a);
    const b = counts.get(c.b);
    if (a) {
      a.n += 1;
      a.won += c.y;
    }
    if (b) {
      b.n += 1;
      b.won += 1 - c.y;
    }
  }
  const pointRanks = [...fit.ratings].sort((x, y) => y[1] - x[1]).map(([c]) => c);
  const rated = contestants
    .map((c) => {
      const ranks = [...(rankDraws.get(c) ?? [])].sort((x, y) => x - y);
      const ci = interval(draws.get(c) ?? []);
      return {
        id: c,
        rating: fit.ratings.get(c) ?? 1000,
        ci,
        rank: pointRanks.indexOf(c) + 1,
        rankInterval: [
          ranks[Math.floor(ranks.length * 0.025)] ?? 1,
          ranks[Math.ceil(ranks.length * 0.975) - 1] ?? contestants.length,
        ] as const,
        comparisons: counts.get(c)?.n ?? 0,
        winRate: (counts.get(c)?.n ?? 0) === 0 ? Number.NaN : counts.get(c)!.won / counts.get(c)!.n,
      };
    })
    .sort((x, y) => y.rating - x.rating);
  return {
    contestants: rated,
    order: { estimate: fit.order, ci: interval(orderDraws) },
    disconnected: disconnectedFrom(contestants, comparisons),
    circularTriads: circularTriads(contestants, comparisons),
    comparisons: comparisons.length,
    iterations: options.iterations ?? 400,
  };
}
