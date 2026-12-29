/**
 * Speech through the person's OpenRouter account. Used only for what the
 * person or a gezel asks to hear (see `providerForRequest`); everything else
 * that speaks, such as a lookout, stays on this computer.
 */
import { createLogger } from '@bendyline/gezel';
import type {
  AudioEngineHealth,
  AudioModelPullEvent,
  AudioVoiceInfo,
  InstalledAudioModelInfo,
  SynthesizeInput,
  SynthesizeOutput,
  TextToSpeechProvider,
} from '@bendyline/gezel-inference/internal/providers/audio/types';
import { OPENROUTER_API_ROOT } from '../openrouter/attribution.js';
import { DEFAULT_SPEECH_MODEL } from '../openrouter/audio-models.js';
import {
  type OpenRouterMedia,
  type OpenRouterMediaModel,
  settingValues,
} from '../openrouter/media.js';
import {
  type PcmAudio,
  decodePcm16Wav,
  encodePcm16Wav,
  pcmDurationSeconds,
} from '../openrouter/wav.js';

const log = createLogger('audio');

/** What the companies' raw samples come at when the answer does not say. */
const DEFAULT_PCM_RATE = 24_000;
/**
 * Long text goes in pieces: companies cap one request at a few thousand
 * characters, and the first piece can play while the rest is spoken.
 */
const MAX_PIECE_CHARS = 1_200;

const notManagedHere = () =>
  new Error('OpenRouter runs its own voices. Pick an on-device engine to download one.');

export class OpenRouterTtsProvider implements TextToSpeechProvider {
  readonly name = 'openrouter';

  constructor(private readonly media: OpenRouterMedia) {}

  async synthesize(input: SynthesizeInput): Promise<SynthesizeOutput> {
    const startedAt = Date.now();
    const config = await this.media.config();
    const modelId = input.model ?? config.openrouter?.speechModel ?? DEFAULT_SPEECH_MODEL;
    const model = await this.media.model('speech', modelId);
    const voice = pickVoice(model, input.voice, config.openrouter?.speechVoice);
    const speed = model?.settings.speed;
    const format = settingValues(model, 'response_format').includes('wav') ? 'wav' : 'pcm';
    const pieces = speechPieces(input.text);
    const spoken: PcmAudio[] = [];
    let completedCharacters = 0;
    for (const [index, piece] of pieces.entries()) {
      await input.onProgress?.({
        phase: 'synthesizing',
        completedCharacters,
        totalCharacters: input.text.length,
        completedChunks: index,
      });
      const res = await this.media.post(
        '/audio/speech',
        {
          model: modelId,
          input: piece,
          response_format: format,
          ...(voice ? { voice } : {}),
          ...(input.speed !== undefined && speed
            ? {
                speed: Math.min(
                  Math.max(input.speed, speed.min ?? input.speed),
                  speed.max ?? input.speed,
                ),
              }
            : {}),
        },
        input.signal,
      );
      const audio = readSpeech(
        Buffer.from(await res.arrayBuffer()),
        res.headers.get('content-type') ?? '',
      );
      if (!audio) {
        throw new Error(
          `"${modelId}" answered with audio Gezel can't play. Pick another voice model in Settings → Audio.`,
        );
      }
      const first = spoken[0];
      if (first && (first.rate !== audio.rate || first.channels !== audio.channels)) {
        throw new Error(`"${modelId}" changed its audio format partway through. Try again.`);
      }
      spoken.push(audio);
      completedCharacters += piece.length;
      await input.onChunk?.({
        index,
        wav: encodePcm16Wav(audio),
        sampleRate: audio.rate,
        durationSeconds: pcmDurationSeconds(audio),
      });
    }
    const first = spoken[0];
    if (!first) throw new Error('There is nothing to say.');
    const whole: PcmAudio = { ...first, data: Buffer.concat(spoken.map((piece) => piece.data)) };
    const durationMs = Date.now() - startedAt;
    log.info(`[openrouter-tts] ${modelId}: ${pieces.length} piece(s) in ${durationMs} ms`);
    return {
      wav: encodePcm16Wav(whole),
      meta: {
        voice: voice ?? 'default',
        model: modelId,
        sampleRate: whole.rate,
        durationSeconds: pcmDurationSeconds(whole),
        durationMs,
      },
    };
  }

  async listVoices(): Promise<AudioVoiceInfo[]> {
    const modelId = (await this.media.config()).openrouter?.speechModel ?? DEFAULT_SPEECH_MODEL;
    const model = await this.media.model('speech', modelId);
    return settingValues(model, 'voice').map((id) => ({ id, name: id, language: '', modelId }));
  }

  async listInstalledModels(): Promise<InstalledAudioModelInfo[]> {
    return (await this.media.models('speech')).map((model) => ({
      id: model.id,
      name: model.name,
      approxSizeBytes: 0,
      installedAt: '',
    }));
  }

  // biome-ignore lint/correctness/useYield: a hosted engine has nothing to download.
  async *pullModel(): AsyncIterable<AudioModelPullEvent> {
    throw notManagedHere();
  }

  async deleteModel(): Promise<void> {
    throw notManagedHere();
  }

  async health(): Promise<AudioEngineHealth> {
    return { status: 'ok', baseUrl: OPENROUTER_API_ROOT };
  }
}

/** A gezel's own voice when this model has it, then the person's pick, then the model's first. */
function pickVoice(
  model: OpenRouterMediaModel | undefined,
  asked: string | undefined,
  chosen: string | undefined,
): string | undefined {
  const voices = settingValues(model, 'voice');
  if (voices.length === 0) return model ? undefined : (asked ?? chosen);
  for (const voice of [asked, chosen]) if (voice && voices.includes(voice)) return voice;
  return voices[0];
}

/** Samples from an answer: a WAV by its own header, else PCM at the rate the type states. */
export function readSpeech(bytes: Buffer, contentType: string): PcmAudio | null {
  if (bytes.length < 2) return null;
  const wav = decodePcm16Wav(bytes);
  if (wav) return wav;
  if (!/pcm|l16|octet-stream/i.test(contentType)) return null;
  const rate = Number(/rate=(\d+)/i.exec(contentType)?.[1]) || DEFAULT_PCM_RATE;
  const channels = Number(/channels=(\d+)/i.exec(contentType)?.[1]) || 1;
  const frame = channels * 2;
  return { data: bytes.subarray(0, Math.floor(bytes.length / frame) * frame), rate, channels };
}

/** Cut text after sentences, then after words, so no piece passes the limit. */
export function speechPieces(text: string, limit = MAX_PIECE_CHARS): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const sentence = Math.max(
      ...['. ', '! ', '? ', '\n', '。', '！', '？'].map((end) => window.lastIndexOf(end)),
    );
    const cut = sentence > limit / 4 ? sentence + 1 : window.lastIndexOf(' ');
    const at = cut > 0 ? cut : limit;
    pieces.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}
