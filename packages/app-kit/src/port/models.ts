import type { AiModelInfo } from './types.js';

/** A model a request may use now: listed, and not waiting on a download or the system. */
export function isModelReady(model: AiModelInfo): boolean {
  return model.availability === undefined || model.availability === 'available';
}

/**
 * The model in use: the person's choice while it is still ready, else the
 * provider's default, else the first ready model. Null when none is ready.
 * Both the host and the interface read the choice through this, so the model
 * a request runs on is the one the picker names.
 */
export function selectModel(
  models: readonly AiModelInfo[],
  preferred: string | null,
): AiModelInfo | null {
  const ready = models.filter(isModelReady);
  if (preferred) {
    const match = ready.find((model) => model.id === preferred);
    if (match) return match;
  }
  return ready.find((model) => model.isDefault) ?? ready[0] ?? null;
}
