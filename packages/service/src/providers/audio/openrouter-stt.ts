/**
 * Transcription through the person's OpenRouter account. Used only for what
 * the person or a gezel asks to have written down (see `providerForRequest`);
 * file indexing and everything unattended stays on this computer.
 */
import { createLogger } from '@bendyline/gezel';
import type {
  AudioEngineHealth,
  AudioInputBytes,
  AudioModelPullEvent,
  InstalledAudioModelInfo,
  SpeechToTextProvider,
  TranscribeInput,
  TranscribeOutput,
  TranscribeSegment,
} from '@bendyline/gezel-inference/internal/providers/audio/types';
import { OPENROUTER_API_ROOT } from '../openrouter/attribution.js';
import { DEFAULT_TRANSCRIPTION_MODEL } from '../openrouter/audio-models.js';
import { type OpenRouterMedia, settingValues } from '../openrouter/media.js';
import { decodePcm16Wav, encodePcm16Wav, splitPcm } from '../openrouter/wav.js';

const log = createLogger('audio');

/**
 * A company gets 60 seconds to answer, and hears a couple of minutes of speech
 * well inside that. Longer recordings go in pieces.
 */
const MAX_PIECE_SECONDS = 120;
/** OpenRouter takes 25 MB; base64 adds a third. */
const MAX_PIECE_BYTES = 18 * 1024 * 1024;
/** How much of what was just heard goes with the next piece, for its spelling. */
const CARRIED_CHARS = 200;

const FORMATS: ReadonlyArray<[RegExp, string]> = [
  [/wav|wave/, 'wav'],
  [/mpeg|mp3/, 'mp3'],
  [/webm/, 'webm'],
  [/ogg|opus/, 'ogg'],
  [/flac/, 'flac'],
  [/mp4|m4a/, 'm4a'],
  [/aac/, 'aac'],
];

const notManagedHere = () =>
  new Error('OpenRouter runs its own models. Pick an on-device engine to download one.');

export class OpenRouterSttProvider implements SpeechToTextProvider {
  readonly name = 'openrouter';

  constructor(private readonly media: OpenRouterMedia) {}

  async transcribe(input: TranscribeInput): Promise<TranscribeOutput> {
    const startedAt = Date.now();
    const config = await this.media.config();
    const modelId =
      input.model ?? config.openrouter?.transcriptionModel ?? DEFAULT_TRANSCRIPTION_MODEL;
    const model = await this.media.model('transcription', modelId);
    const timed =
      input.timestamps === true && settingValues(model, 'response_format').includes('verbose_json');
    const pieces = recordingPieces(input.audio);
    const texts: string[] = [];
    const segments: TranscribeSegment[] = [];
    let language = input.language;
    for (const piece of pieces) {
      const heard = texts.join(' ').slice(-CARRIED_CHARS);
      const prompt = heard || input.prompt;
      const res = await this.media.post('/audio/transcriptions', {
        model: modelId,
        input_audio: { data: piece.data.toString('base64'), format: piece.format },
        ...(input.language ? { language: input.language } : {}),
        ...(prompt ? { prompt } : {}),
        ...(timed ? { response_format: 'verbose_json', timestamp_granularities: ['segment'] } : {}),
      });
      const answer = (await res.json()) as {
        text?: unknown;
        language?: unknown;
        segments?: Array<{ start?: unknown; end?: unknown; text?: unknown }>;
      };
      if (typeof answer.text === 'string' && answer.text.trim()) texts.push(answer.text.trim());
      if (!language && typeof answer.language === 'string') language = answer.language;
      for (const segment of Array.isArray(answer.segments) ? answer.segments : []) {
        if (typeof segment.start !== 'number' || typeof segment.end !== 'number') continue;
        segments.push({
          start: piece.startSeconds + segment.start,
          end: piece.startSeconds + segment.end,
          text: typeof segment.text === 'string' ? segment.text.trim() : '',
        });
      }
    }
    const durationMs = Date.now() - startedAt;
    log.info(`[openrouter-stt] ${modelId}: ${pieces.length} piece(s) in ${durationMs} ms`);
    return {
      text: texts.join(' '),
      ...(timed && segments.length > 0 ? { segments } : {}),
      ...(language ? { language } : {}),
      durationMs,
      model: modelId,
    };
  }

  async listInstalledModels(): Promise<InstalledAudioModelInfo[]> {
    return (await this.media.models('transcription')).map((model) => ({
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

interface RecordingPiece {
  startSeconds: number;
  data: Buffer;
  format: string;
}

export function recordingPieces(audio: AudioInputBytes): RecordingPiece[] {
  const pcm = decodePcm16Wav(audio.data);
  if (pcm) {
    const bytesPerSecond = pcm.rate * pcm.channels * 2;
    return splitPcm(pcm, Math.min(MAX_PIECE_SECONDS, MAX_PIECE_BYTES / bytesPerSecond)).map(
      (piece) => ({
        startSeconds: piece.startSeconds,
        data: encodePcm16Wav(piece.audio),
        format: 'wav',
      }),
    );
  }
  if (audio.data.length > MAX_PIECE_BYTES) {
    throw Object.assign(
      new Error(
        'This recording is too large to send to OpenRouter in one piece. Save it as a WAV file, or transcribe it on this computer in Settings → Audio.',
      ),
      { isActionable: true },
    );
  }
  const mime = audio.mimeType.toLowerCase();
  const format = FORMATS.find(([pattern]) => pattern.test(mime))?.[1] ?? 'wav';
  return [{ startSeconds: 0, data: audio.data, format }];
}
