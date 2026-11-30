import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../bench/bootstrap.ts';
import {
  type Comparison,
  circularTriads,
  fitBradleyTerry,
  rateContestants,
} from './bradley-terry.ts';

/** Simulated comparisons from known abilities, with an optional first-position bias. */
function simulate(
  abilities: Record<string, number>,
  options: {
    cases?: number;
    perCase?: number;
    orderBias?: number;
    seed?: number;
    ties?: number;
  } = {},
): Comparison[] {
  const random = mulberry32(options.seed ?? 1);
  const ids = Object.keys(abilities);
  const out: Comparison[] = [];
  for (let c = 0; c < (options.cases ?? 40); c += 1) {
    for (let n = 0; n < (options.perCase ?? 20); n += 1) {
      const a = ids[Math.floor(random() * ids.length)]!;
      let b = ids[Math.floor(random() * ids.length)]!;
      while (b === a) b = ids[Math.floor(random() * ids.length)]!;
      const order = random() < 0.5 ? 1 : -1;
      const p =
        1 /
        (1 +
          Math.exp(
            -((abilities[a] ?? 0) - (abilities[b] ?? 0) + (options.orderBias ?? 0) * order),
          ));
      const tie = random() < (options.ties ?? 0);
      out.push({
        a,
        b,
        caseId: `case-${c}`,
        family: `f${c % 3}`,
        y: tie ? 0.5 : random() < p ? 1 : 0,
        order,
      });
    }
  }
  return out;
}

describe('Bradley–Terry', () => {
  it('recovers known abilities', () => {
    const truth = { a: 1.2, b: 0.4, c: 0, d: -0.6, e: -1 };
    const fit = fitBradleyTerry(Object.keys(truth), simulate(truth, { cases: 80, perCase: 30 }));
    expect(fit.converged).toBe(true);
    const mean = Object.values(truth).reduce((s, v) => s + v, 0) / 5;
    for (const [id, value] of Object.entries(truth)) {
      expect(fit.lambda.get(id)!).toBeCloseTo(value - mean, 0);
    }
    expect([...fit.lambda.values()].reduce((s, v) => s + v, 0)).toBeCloseTo(0, 9);
  });

  it('does not depend on how contestants are labeled or listed', () => {
    const truth = { x: 0.8, y: 0, z: -0.8 };
    const comparisons = simulate(truth, { seed: 4 });
    const one = fitBradleyTerry(['x', 'y', 'z'], comparisons);
    const two = fitBradleyTerry(['z', 'x', 'y'], comparisons);
    for (const id of ['x', 'y', 'z'])
      expect(one.lambda.get(id)).toBeCloseTo(two.lambda.get(id)!, 9);
  });

  it('gives equal ratings when every comparison is a tie', () => {
    const comparisons = simulate({ a: 2, b: 0, c: -2 }, { ties: 1 });
    const fit = fitBradleyTerry(['a', 'b', 'c'], comparisons);
    for (const value of fit.lambda.values()) expect(Math.abs(value)).toBeLessThan(1e-9);
  });

  it('estimates a judge preferring the first picture, and only then gets abilities right', () => {
    const truth = { a: 0.5, b: 0, c: -0.5 };
    const comparisons = simulate(truth, { cases: 80, perCase: 30, orderBias: 0.8, seed: 7 });
    const fit = fitBradleyTerry(Object.keys(truth), comparisons);
    expect(fit.order).toBeGreaterThan(0.6);
    expect(fit.order).toBeLessThan(1.0);
    expect(fit.lambda.get('a')! - fit.lambda.get('c')!).toBeCloseTo(1, 0);
  });

  it('keeps a contestant that wins everything finite', () => {
    const comparisons: Comparison[] = Array.from({ length: 30 }, (_, i) => ({
      a: 'champion',
      b: i % 2 ? 'x' : 'y',
      caseId: `c${i % 5}`,
      family: 'f',
      y: 1,
      order: 0,
    }));
    const fit = fitBradleyTerry(['champion', 'x', 'y'], comparisons);
    expect(Number.isFinite(fit.lambda.get('champion')!)).toBe(true);
    expect(fit.lambda.get('champion')!).toBeGreaterThan(1);
  });

  it('flags a contestant nobody compared it with', () => {
    const report = rateContestants(
      ['a', 'b', 'loner'],
      simulate({ a: 0.5, b: 0 }, { cases: 10, perCase: 5 }),
      { iterations: 50 },
    );
    expect(report.disconnected).toEqual(['loner']);
  });

  it('does not narrow its interval when each case contributes more comparisons of the same kind', () => {
    const truth = { a: 0.6, b: 0, c: -0.6 };
    const base = simulate(truth, { cases: 30, perCase: 6, seed: 11 });
    const repeated = base.flatMap((c) => Array.from({ length: 20 }, () => c));
    const width = (comparisons: Comparison[]) => {
      const report = rateContestants(['a', 'b', 'c'], comparisons, { iterations: 300, seed: 3 });
      const a = report.contestants.find((x) => x.id === 'a')!;
      return a.ci[1] - a.ci[0];
    };
    const ratio = width(repeated) / width(base);
    // A comparison-level bootstrap would shrink by about √20 ≈ 4.5; the cluster bootstrap does not.
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.4);
  });

  it('is reproducible from its seed', () => {
    const comparisons = simulate({ a: 0.3, b: 0, c: -0.3 }, { cases: 12, perCase: 8 });
    const one = rateContestants(['a', 'b', 'c'], comparisons, { iterations: 100, seed: 9 });
    const two = rateContestants(['a', 'b', 'c'], comparisons, { iterations: 100, seed: 9 });
    expect(one).toEqual(two);
  });

  it('counts a rock-paper-scissors cycle', () => {
    const cycle: Comparison[] = [
      { a: 'rock', b: 'scissors', caseId: 'c', family: 'f', y: 1, order: 0 },
      { a: 'scissors', b: 'paper', caseId: 'c', family: 'f', y: 1, order: 0 },
      { a: 'paper', b: 'rock', caseId: 'c', family: 'f', y: 1, order: 0 },
    ];
    expect(circularTriads(['rock', 'paper', 'scissors'], cycle)).toEqual({ cyclic: 1, triples: 1 });
    const ordered: Comparison[] = [
      { a: 'a', b: 'b', caseId: 'c', family: 'f', y: 1, order: 0 },
      { a: 'b', b: 'c', caseId: 'c', family: 'f', y: 1, order: 0 },
      { a: 'a', b: 'c', caseId: 'c', family: 'f', y: 1, order: 0 },
    ];
    expect(circularTriads(['a', 'b', 'c'], ordered)).toEqual({ cyclic: 0, triples: 1 });
  });
});
