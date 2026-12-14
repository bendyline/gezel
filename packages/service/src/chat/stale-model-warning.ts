import type { ChatEvent } from '@bendyline/gezel';

type WarningEvent = Extract<ChatEvent, { type: 'warning' }>;

/**
 * The warning a session gets when the catalog has a newer version of the
 * downloaded model it runs on, or null when there is nothing this home can do.
 *
 * A copy another Gezel home shares is updated by that home, so it gets no
 * warning: `gezel run` repeated one on every run for a model it could not
 * update (2026-12-13 npm ship audit). `modelId` rides on the action so a
 * client without the desktop's Settings screen can name its own way to get
 * it, as the CLI does with `gezel model pull <id>`.
 */
export function staleModelWarning(input: {
  updateAvailable: boolean;
  sharedCopy: boolean;
  /** The catalog's display name; people never see an id like "qwen3.8-27b-q4". */
  name: string;
  catalogId: string;
  section: 'llamaCpp' | 'ds4' | 'mlx';
}): WarningEvent | null {
  if (!input.updateAvailable || input.sharedCopy) return null;
  return {
    type: 'warning',
    message: `A newer version of ${input.name} is available. You can download it in Settings.`,
    action: { kind: 'settings', section: input.section, modelId: input.catalogId },
  };
}
