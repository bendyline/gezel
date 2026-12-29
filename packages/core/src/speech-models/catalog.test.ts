import { expect, it } from 'vitest';
import {
  KOKORO_ENGLISH_VOICES,
  KOKORO_VOICES,
  KOKORO_VOICE_BYTES,
  KOKORO_WEIGHTS,
  SPEECH_MODEL_CATALOG,
  kokoroModelFiles,
} from './catalog.js';

it('pins every English voice once, the curated ones with the same bytes', () => {
  const ids = KOKORO_ENGLISH_VOICES.map((voice) => voice.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toHaveLength(28);
  for (const voice of KOKORO_ENGLISH_VOICES) {
    expect(voice.id).toMatch(/^[ab][fm]_[a-z]+$/);
    expect(voice.sha256).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(new Set(KOKORO_ENGLISH_VOICES.map((voice) => voice.sha256)).size).toBe(ids.length);
  for (const curated of KOKORO_VOICES)
    if (/^[ab]/.test(curated.id))
      expect(KOKORO_ENGLISH_VOICES.find((voice) => voice.id === curated.id)?.sha256).toBe(
        curated.sha256,
      );
});

it('names the files of a model an app ships, each voice once', () => {
  const files = kokoroModelFiles('int8', ['af_heart', 'bm_george', 'af_heart']);
  expect(files.map((file) => file.name)).toEqual([
    KOKORO_WEIGHTS.int8.name,
    'voices/af_heart.bin',
    'voices/bm_george.bin',
  ]);
  expect(files[2]?.size).toBe(KOKORO_VOICE_BYTES);
  expect(kokoroModelFiles('fp32', ['af_heart'])[0]).toBe(KOKORO_WEIGHTS.fp32);
  expect(() => kokoroModelFiles('int8', ['zz_nobody'])).toThrow('zz_nobody');
});

it('leaves the installable catalog as it was: full precision and the curated voices', () => {
  const kokoro = SPEECH_MODEL_CATALOG.find((model) => model.kind === 'tts');
  const voices = kokoro?.files.filter((file) => file.name.startsWith('voices/')) ?? [];
  expect(voices).toHaveLength(KOKORO_VOICES.length);
  expect(kokoro?.files.some((file) => file.name === KOKORO_WEIGHTS.int8.name)).toBe(false);
});
