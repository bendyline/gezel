import { expect, it } from 'vitest';
import { modelFacts, priceNote } from './model-facts.js';

it('says what a hosted model costs and can do', () => {
  expect(
    modelFacts({
      id: 'a',
      name: 'A',
      pricing: { inputPerMillion: 3, outputPerMillion: 15 },
      contextWindow: 1_000_000,
      supportsImages: true,
      retiresAt: '2027-02-01',
    }),
  ).toEqual(['$3 in, $15 out', '1M context', 'images', 'ends 2027-02-01']);
  expect(
    modelFacts({ id: 'b', name: 'B', pricing: { inputPerMillion: 0.055, outputPerMillion: 0.25 } }),
  ).toEqual(['$0.055 in, $0.25 out']);
  expect(modelFacts({ id: 'c', name: 'C', free: true })).toEqual(['Free']);
});

it('leaves a list without prices as it was', () => {
  const local = { id: 'q', name: 'Qwen', contextWindow: 32_768, supportsImages: true };
  expect(modelFacts(local)).toEqual([]);
  expect(priceNote([local])).toBeUndefined();
});
