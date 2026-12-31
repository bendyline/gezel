/** The hosted speech and transcription models offered in Settings → Audio. */
import type { OpenRouterAudioModel, OpenRouterAudioModelsResponse } from '@bendyline/gezel';
import { type OpenRouterMedia, type OpenRouterMediaModel, settingValues } from './media.js';
import { isFreeOpenRouterModel } from './models.js';

/**
 * Kokoro is the engine Gezel speaks with on this computer. OpenRouter's copy
 * has the same voices, so each gezel keeps the one it was given.
 */
export const DEFAULT_SPEECH_MODEL = 'hexgrad/kokoro-82m';
/** Gives the times of what was said, which document narration and lookouts use. */
export const DEFAULT_TRANSCRIPTION_MODEL = 'openai/whisper-large-v3-turbo';

const RECOMMENDED: ReadonlySet<string> = new Set([
  DEFAULT_SPEECH_MODEL,
  'google/gemini-3.8-flash-tts',
  'elevenlabs/eleven-flash-v2.5',
  DEFAULT_TRANSCRIPTION_MODEL,
  'nvidia/parakeet-tdt-0.6b-v3',
  'openai/gpt-transcribe',
]);

/** `company/model`. On-device model ids have no slash; a paired computer's start with `remote:`. */
export function isHostedModelId(id: string): boolean {
  return id.includes('/') && !id.startsWith('remote:');
}

function described(model: OpenRouterMediaModel): OpenRouterAudioModel {
  return {
    id: model.id,
    name: isFreeOpenRouterModel(model.id) ? `${model.name} (free)` : model.name,
    ...(model.description ? { description: model.description } : {}),
    voices: settingValues(model, 'voice'),
    ...(RECOMMENDED.has(model.id) ? { recommended: true } : {}),
  };
}

function recommendedFirst(models: OpenRouterAudioModel[]): OpenRouterAudioModel[] {
  return [
    ...models.filter((model) => model.recommended),
    ...models.filter((model) => !model.recommended),
  ];
}

export async function openRouterAudioModels(
  media: OpenRouterMedia,
): Promise<OpenRouterAudioModelsResponse> {
  const [speech, transcription] = await Promise.all([
    media.models('speech'),
    media.models('transcription'),
  ]);
  return {
    speech: recommendedFirst(speech.map(described)),
    transcription: recommendedFirst(transcription.map(described)),
  };
}
