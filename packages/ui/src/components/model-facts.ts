import { type ModelInfo, formatModelPrice } from '@bendyline/gezel';
import { formatContextWindow } from './model-context.js';

/**
 * What tells one hosted model from the next, in the order a person weighs it.
 * Only a listing with prices gets facts: the same details on a list of local
 * models would be clutter, since their own page already shows them.
 */
export function modelFacts(model: ModelInfo): string[] {
  const price = formatModelPrice(model);
  if (!price) return [];
  const facts = [price];
  if (model.contextWindow) facts.push(`${formatContextWindow(model.contextWindow)} context`);
  if (model.supportsImages) facts.push('images');
  if (model.retiresAt) facts.push(`ends ${model.retiresAt}`);
  return facts;
}

/** Says what a listing's prices mean; absent for a listing without any. */
export function priceNote(models: readonly ModelInfo[]): string | undefined {
  return models.some((model) => model.pricing && !model.free)
    ? 'Prices are for a million tokens, about 750,000 words: what you send in, and what the model writes out.'
    : undefined;
}
