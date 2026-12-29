import type { ModelInfo } from './schemas/api.js';

/**
 * What something cost, as a person reads it. One reply can cost a fraction of
 * a cent, so small amounts keep three decimals and never show as free.
 */
export function formatUsd(amount: number): string {
  if (amount <= 0) return '$0.00';
  if (amount < 0.001) return 'less than $0.001';
  return `$${amount.toFixed(amount < 0.1 ? 3 : 2)}`;
}

function perMillion(amount: number): string {
  return `$${Number(amount.toFixed(amount < 0.1 ? 3 : 2))}`;
}

/**
 * What a hosted model costs, in the words every model list uses: dollars for a
 * million tokens sent in and written out. Undefined when nobody listed a price.
 */
export function formatModelPrice(model: Pick<ModelInfo, 'free' | 'pricing'>): string | undefined {
  if (model.free) return 'Free';
  if (!model.pricing) return undefined;
  const { inputPerMillion, outputPerMillion } = model.pricing;
  return `${perMillion(inputPerMillion)} in, ${perMillion(outputPerMillion)} out`;
}
