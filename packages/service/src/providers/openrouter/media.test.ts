import { type GezelConfig, securityPolicyForLevel } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import { status } from '../../connectors/testing/fake-http.js';
import { recordingPieces } from '../audio/openrouter-stt.js';
import { readSpeech, speechPieces } from '../audio/openrouter-tts.js';
import { SpeechToTextProviderManager } from '../audio/stt-manager.js';
import { TextToSpeechProviderManager } from '../audio/tts-manager.js';
import {
  DEFAULT_OPENROUTER_IMAGE_MODEL,
  OpenRouterImageProvider,
} from '../image/openrouter-image.js';
import { openRouterAudioModels } from './audio-models.js';
import { OpenRouterMedia } from './media.js';
import { FAKE_KEY, FakeOpenRouter, TINY_PNG } from './testing/fake-openrouter.js';
import { decodePcm16Wav, encodePcm16Wav, pcmDurationSeconds, splitPcm } from './wav.js';

const FLUX = 'black-forest-labs/flux-3-image';
const REMOVE_BACKGROUND = 'recraft/remove-background';

function setup(config: Partial<GezelConfig> = {}) {
  const fake = new FakeOpenRouter();
  const media = new OpenRouterMedia({
    apiKey: FAKE_KEY,
    readConfig: async () => config as GezelConfig,
    baseFetch: fake.fetch,
  });
  const sent = (path: string) =>
    fake.http.calls
      .filter((call) => call.method === 'POST' && call.url.pathname === `/api/v1${path}`)
      .map((call) => call.json<Record<string, unknown>>());
  return { fake, media, sent, config };
}

const picture = { data: Buffer.from(TINY_PNG, 'base64'), mimeType: 'image/png' };

describe('pictures through OpenRouter', () => {
  const engine = (config: Partial<GezelConfig> = {}) => {
    const parts = setup(config);
    return { ...parts, images: new OpenRouterImageProvider({ media: async () => parts.media }) };
  };

  it('asks for the nearest shape and size the model has, and reports the cost', async () => {
    const { images, sent } = engine();
    const out = await images.generate({ prompt: 'a barn', width: 1920, height: 1080 });
    expect(out.meta).toMatchObject({
      model: DEFAULT_OPENROUTER_IMAGE_MODEL,
      widthPx: 1,
      heightPx: 1,
      costUsd: 0.039,
    });
    expect(sent('/images')).toEqual([
      {
        model: DEFAULT_OPENROUTER_IMAGE_MODEL,
        prompt: 'a barn',
        aspect_ratio: '16:9',
        resolution: '2K',
        provider: { data_collection: 'deny' },
      },
    ]);
  });

  it('sends only settings the model lists', async () => {
    const { images, sent } = engine();
    const ask = { prompt: 'x', aspectRatio: '3:2', quality: 'draft', seed: 7 } as const;
    await images.generate({ ...ask, model: 'openai/gpt-image-2.6-flare' });
    await images.generate({ ...ask, model: 'tencent/hy-world-2.1-panorama' });
    expect(sent('/images')[0]).toMatchObject({
      aspect_ratio: '3:2',
      quality: 'low',
      output_format: 'png',
    });
    expect(sent('/images')[0]).not.toHaveProperty('resolution');
    expect(sent('/images')[0]).not.toHaveProperty('seed');
    expect(Object.keys(sent('/images')[1]!).sort()).toEqual(['model', 'prompt', 'provider']);
  });

  it('edits with the pictures it is given, up to what the model reads', async () => {
    const { images, sent } = engine();
    await images.generate({ prompt: 'make it red', inputImages: [picture] });
    expect(sent('/images')[0]!.input_references).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${TINY_PNG}` } },
    ]);
    const many = await images.generate({
      prompt: 'combine',
      model: FLUX,
      inputImages: Array.from({ length: 12 }, () => picture),
    });
    expect(sent('/images')[1]!.input_references).toHaveLength(10);
    expect(many.meta.settingsNotes).toEqual([expect.stringContaining('first 10')]);
    await expect(
      images.generate({
        prompt: 'x',
        model: 'tencent/hy-world-2.1-panorama',
        inputImages: [picture],
      }),
    ).rejects.toThrow(/can't change one/);
    await expect(images.generate({ prompt: 'x', model: REMOVE_BACKGROUND })).rejects.toMatchObject({
      code: 'image_source_required',
    });
  });

  it('says what one will cost only where OpenRouter charges by the picture', async () => {
    const { images } = engine();
    expect(await images.estimateCostUsd({ model: FLUX })).toBe(0.048);
    expect(await images.estimateCostUsd({ model: FLUX, quality: 'high' })).toBe(0.1);
    expect(await images.estimateCostUsd({ model: DEFAULT_OPENROUTER_IMAGE_MODEL })).toBeUndefined();
  });

  it('lists models that draw pixels, the suggested ones first', async () => {
    const { images } = engine();
    const models = await images.listInstalledModels();
    expect(models[0]!.id).toBe(DEFAULT_OPENROUTER_IMAGE_MODEL);
    expect(models.map((model) => model.id)).not.toContain('recraft/recraft-v4-vector');
    expect(models.find((model) => model.id === REMOVE_BACKGROUND)?.editOnly).toBe(true);
  });

  it('says how to sign in while signed out', async () => {
    const images = new OpenRouterImageProvider({ media: async () => null });
    await expect(images.generate({ prompt: 'x' })).rejects.toThrow(/Sign in/);
    expect(await images.health()).toMatchObject({ status: 'not-configured' });
    expect(await images.listInstalledModels()).toEqual([]);
  });
});

/** `seconds` of tone, silent where `quiet` says. */
function recording(seconds: number, quiet: [number, number] = [0, 0], rate = 8_000) {
  const data = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < seconds * rate; i++) {
    const at = i / rate;
    data.writeInt16LE(at >= quiet[0] && at < quiet[1] ? 0 : 8_000, i * 2);
  }
  return { data, rate, channels: 1 };
}

describe('speech through OpenRouter', () => {
  const engines = (config: Partial<GezelConfig>, parts = setup(config)) => {
    const store = { readConfig: async () => config as GezelConfig };
    const openRouter = { media: async () => parts.media };
    const opts = { home: 'unused', store, openRouter, env: { GEZEL_MOCK_PROVIDER: '1' } };
    return {
      ...parts,
      tts: new TextToSpeechProviderManager(opts),
      stt: new SpeechToTextProviderManager(opts),
    };
  };
  /** The engine a test home has in place of the one on this computer. */
  const LOCAL = /^mock/;
  const hosted = { speechEngine: 'openrouter', transcriptionEngine: 'openrouter' } as const;

  it('speaks with the gezel’s own voice when the model has it', async () => {
    const { tts, sent } = engines(hosted);
    const engine = await tts.providerForRequest(undefined, { stayHere: false });
    const out = await engine.synthesize({ text: 'Good morning.', voice: 'bm_george' });
    expect(sent('/audio/speech')).toEqual([
      {
        model: 'hexgrad/kokoro-82m',
        input: 'Good morning.',
        voice: 'bm_george',
        response_format: 'pcm',
        provider: { data_collection: 'deny' },
      },
    ]);
    expect(out.meta).toMatchObject({
      voice: 'bm_george',
      sampleRate: 24_000,
      durationSeconds: 0.5,
    });
    expect(decodePcm16Wav(out.wav)).toMatchObject({ rate: 24_000, channels: 1 });
  });

  it('falls back to the person’s pick, then the model’s first voice', async () => {
    const pick = async (speechVoice?: string) => {
      const { tts, sent } = engines({
        ...hosted,
        openrouter: {
          speechModel: 'google/gemini-3.8-flash-tts',
          ...(speechVoice ? { speechVoice } : {}),
        },
      });
      const engine = await tts.providerForRequest(undefined, { stayHere: false });
      const out = await engine.synthesize({ text: 'Hi.', voice: 'af_heart' });
      expect(sent('/audio/speech')[0]).toMatchObject({ response_format: 'wav' });
      return out.meta.voice;
    };
    expect(await pick('Kore')).toBe('Kore');
    expect(await pick()).not.toBe('af_heart');
  });

  it('plays the first piece of a long text while the rest is spoken', async () => {
    const { tts, sent } = engines(hosted);
    const text = Array.from({ length: 60 }, (_, i) => `This is sentence number ${i}.`).join(' ');
    const chunks: number[] = [];
    const engine = await tts.providerForRequest(undefined, { stayHere: false });
    const out = await engine.synthesize({
      text,
      onChunk: (chunk) => {
        chunks.push(chunk.index);
      },
    });
    expect(chunks).toEqual([0, 1]);
    expect(out.meta.durationSeconds).toBe(1);
    const inputs = sent('/audio/speech').map((body) => String(body.input));
    expect(inputs.join(' ')).toBe(text);
    for (const input of inputs) expect(input).toMatch(/\.$/);
  });

  it('cuts text that has no sentences, and never loses a word', () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const pieces = speechPieces(words, 100);
    expect(pieces.every((piece) => piece.length <= 100)).toBe(true);
    expect(pieces.join(' ')).toBe(words);
    expect(speechPieces('x'.repeat(250), 100).join('')).toBe('x'.repeat(250));
  });

  it('reads a WAV whose header was written before the audio was done', () => {
    const wav = encodePcm16Wav(recording(1));
    wav.writeUInt32LE(0xffffffff, 4);
    wav.writeUInt32LE(0xffffffff, 40);
    expect(pcmDurationSeconds(readSpeech(wav, 'audio/wav')!)).toBe(1);
    expect(readSpeech(Buffer.from('ID3 not samples'), 'audio/mpeg')).toBeNull();
  });

  it('splits a long recording at a pause and keeps the times straight', async () => {
    const { stt, fake, sent } = engines(hosted);
    fake.heard = ['The first half.', 'The second half.'];
    const engine = await stt.providerForRequest(undefined, { stayHere: false });
    const wav = encodePcm16Wav(recording(150, [114, 115]));
    const out = await engine.transcribe({
      audio: { data: wav, mimeType: 'audio/wav' },
      timestamps: true,
    });
    expect(out).toMatchObject({
      text: 'The first half. The second half.',
      language: 'en',
      model: 'openai/whisper-large-v3-turbo',
    });
    const [first, second] = sent('/audio/transcriptions') as Array<{
      input_audio: { data: string; format: string };
      prompt?: string;
      response_format?: string;
    }>;
    expect(first).toMatchObject({ response_format: 'verbose_json' });
    expect(first!.prompt).toBeUndefined();
    expect(second!.prompt).toBe('The first half.');
    const cut = pcmDurationSeconds(decodePcm16Wav(Buffer.from(first!.input_audio.data, 'base64'))!);
    expect(cut).toBeGreaterThan(114);
    expect(cut).toBeLessThan(115);
    expect(out.segments?.[1]?.start).toBeCloseTo(cut + 0.5);
  });

  it('loses no samples however a recording is cut', () => {
    const audio = recording(37);
    const pieces = splitPcm(audio, 12);
    expect(pieces.every((piece) => pcmDurationSeconds(piece.audio) <= 12)).toBe(true);
    expect(Buffer.concat(pieces.map((piece) => piece.audio.data)).equals(audio.data)).toBe(true);
  });

  it('sends other formats whole, and refuses one too large to send', () => {
    expect(recordingPieces({ data: Buffer.from('OggS'), mimeType: 'audio/ogg' })).toEqual([
      { startSeconds: 0, data: Buffer.from('OggS'), format: 'ogg' },
    ]);
    expect(() =>
      recordingPieces({ data: Buffer.alloc(19 * 1024 * 1024), mimeType: 'audio/mpeg' }),
    ).toThrow(/too large/);
  });

  it('uses the engine here unless the person picked OpenRouter, and whenever the data must stay', async () => {
    const local = engines({});
    expect((await local.tts.providerForRequest(undefined, { stayHere: false })).name).toMatch(
      LOCAL,
    );
    const cloud = engines(hosted);
    for (const manager of [cloud.tts, cloud.stt]) {
      const name = async (model: string | undefined, stayHere: boolean) =>
        (await manager.providerForRequest(model, { stayHere })).name;
      expect(await name(undefined, false)).toBe('openrouter');
      expect(await name(undefined, true)).toMatch(LOCAL);
      // A model on this computer was asked for by name.
      expect(await name('whisper-base', false)).toMatch(LOCAL);
      // Everything unattended asks for these.
      expect((await manager.providerForModel(undefined)).name).toMatch(LOCAL);
      expect((await manager.current()).name).toMatch(LOCAL);
    }
    expect(cloud.fake.http.calls).toEqual([]);
  });

  it('says how to sign in when the choice outlives the key', async () => {
    const manager = new SpeechToTextProviderManager({
      home: 'unused',
      store: { readConfig: async () => hosted as GezelConfig },
      openRouter: { media: async () => null },
    });
    await expect(manager.providerForRequest(undefined, { stayHere: false })).rejects.toThrow(
      /not signed in to OpenRouter/,
    );
  });

  it('lists the voices and models Settings offers', async () => {
    const { media } = setup();
    const { speech, transcription } = await openRouterAudioModels(media);
    expect(speech[0]).toMatchObject({ id: 'hexgrad/kokoro-82m', recommended: true });
    expect(speech[0]!.voices).toContain('af_heart');
    expect(transcription[0]!.id).toBe('openai/whisper-large-v3-turbo');
  });
});

describe('every kind of media', () => {
  it('sends nothing while the security level keeps everything here', async () => {
    const { media, fake } = setup({ securityPolicy: securityPolicyForLevel('super-lockdown') });
    await expect(media.post('/images', { model: 'x', prompt: 'y' })).rejects.toMatchObject({
      kind: 'blocked',
    });
    await expect(media.models('speech')).rejects.toMatchObject({ kind: 'blocked' });
    expect(fake.http.calls).toEqual([]);
  });

  it('applies the person’s privacy choices to the next request', async () => {
    const { media, sent, config } = setup();
    await media.post('/images', { model: 'a/b' });
    config.openrouter = { zeroDataRetention: true, allowTrainingOnFreeModels: true };
    await media.post('/images', { model: 'a/b' });
    await media.post('/images', { model: 'a/b:free' });
    expect(sent('/images').map((body) => body.provider)).toEqual([
      { data_collection: 'deny' },
      { data_collection: 'deny', zdr: true },
      { data_collection: 'allow', zdr: true },
    ]);
  });

  it('still runs a job when the model list cannot be read, but not without permission', async () => {
    const { media, fake } = setup();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    fake.http.failNext({ url: /images\/models/ }, () => status(500, {}), 3);
    const reading = media.model('image', FLUX);
    await vi.runAllTimersAsync();
    expect(await reading).toBeUndefined();
    vi.useRealTimers();
    fake.keys.clear();
    await expect(media.model('speech', 'x')).rejects.toMatchObject({ kind: 'key_refused' });
  });
});
