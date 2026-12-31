import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KOKORO_VOICE_BYTES } from '@bendyline/gezel/speech-models';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type KokoroChannel, KokoroEngine, type KokoroEngineError } from './engine.js';
import {
  KokoroFrontend,
  type KokoroUtterance,
  kokoroLanguageForVoice,
  splitSentences,
  styleOffset,
} from './frontend.js';
import { KOKORO_MODEL_ID, readStagedKokoro } from './models.js';
import type { KokoroReply, KokoroRequest, KokoroSpeechEvent } from './protocol.js';
import {
  KokoroRuntime,
  type OrtLike,
  type OrtTensorLike,
  kokoroIntraOpThreads,
} from './runtime.js';
import { stageKokoro } from './staging.js';
import { kokoroDurationFrames, kokoroWordTimings } from './timing.js';

const LEXICON_DIR = fileURLToPath(new URL('../../inference/assets/kokoro', import.meta.url));

let root: string;
let voiceFile: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'gezel-speech-'));
  voiceFile = path.join(root, 'af_heart.bin');
  await writeFile(voiceFile, new Uint8Array(KOKORO_VOICE_BYTES));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface FakeOrtOptions {
  failLoad?: boolean;
  runs?: number[];
  durations?: boolean;
  sessionOptions?: unknown[];
}

/** A fake ONNX Runtime: 100 samples of audio per token, or 600 with durations. */
function fakeOrt(options: FakeOrtOptions = {}): OrtLike {
  class Tensor {
    constructor(
      readonly type: string,
      readonly data: BigInt64Array | Float32Array,
      readonly dims: readonly number[],
    ) {}
  }
  return {
    Tensor,
    InferenceSession: {
      async create(_path, sessionOptions) {
        options.sessionOptions?.push(sessionOptions);
        if (options.failLoad) throw new Error('bad model');
        return {
          async run(feeds): Promise<Record<string, OrtTensorLike>> {
            const ids = (feeds.input_ids as Tensor).data;
            options.runs?.push(ids.length);
            return options.durations
              ? {
                  waveform: { data: new Float32Array(ids.length * 600).fill(0.25) },
                  durations: { data: new Float32Array(ids.length).fill(1) },
                }
              : { waveform: { data: new Float32Array(ids.length * 100).fill(0.25) } };
          },
        };
      },
    },
  };
}

describe('frontend', () => {
  it('splits sentences and keeps their offsets in the source text', () => {
    const text = '  First one.  Second?\nThird…  ';
    const sentences = splitSentences(text);
    expect(sentences.map((s) => s.text)).toEqual(['First one.', 'Second?', 'Third…']);
    for (const s of sentences) expect(text.slice(s.start, s.end)).toBe(s.text);
  });

  it('picks the British dictionary for b* voices', () => {
    expect(kokoroLanguageForVoice('bf_emma')).toBe('gb');
    expect(kokoroLanguageForVoice('af_heart')).toBe('us');
  });

  it('plans padded utterances per sentence with offsets', async () => {
    const text = 'Hello world. It costs $3.50 today.';
    const utterances = await new KokoroFrontend(LEXICON_DIR).plan(text, 'af_heart');
    expect(utterances).toHaveLength(2);
    expect(text.slice(utterances[1]?.textStart, utterances[1]?.textEnd)).toBe(
      'It costs $3.50 today.',
    );
    for (const { tokens } of utterances) expect([tokens[0], tokens.at(-1)]).toEqual([0, 0]);
  });

  it('indexes style vectors like kokoro-js', () => {
    expect([2, 79, 10_000].map(styleOffset)).toEqual([0, 77 * 256, 509 * 256]);
  });
});

describe('word timings', () => {
  const utterance: KokoroUtterance = {
    textStart: 10,
    textEnd: 19,
    phonemes: 'ab c',
    tokens: [0, 1, 2, 3, 4, 0],
    words: [
      { textStart: 10, textEnd: 13, tokenStart: 1, tokenEnd: 3 },
      { textStart: 14, textEnd: 19, tokenStart: 4, tokenEnd: 5 },
    ],
  };
  const predictions = new Float32Array([2.5, 0.3, 3.5, 1.5, 4.5, 0]);

  it('rounds ties to even and clips to one frame, as the model does', () => {
    expect([0, 0.5, 1.5, 2.5, 3.5, 4.5, 3.6].map(kokoroDurationFrames)).toEqual([
      1, 1, 2, 2, 4, 4, 4,
    ]);
  });

  it('gives padding and spaces to no word', () => {
    expect(kokoroWordTimings(utterance, predictions, 8400)).toEqual([
      { textStart: 10, textEnd: 13, startSec: 0.05, endSec: 0.175 },
      { textStart: 14, textEnd: 19, startSec: 0.225, endSec: 0.325 },
    ]);
  });

  it('omits timings that do not account for the audio', () => {
    for (const invalid of [undefined, predictions.slice(1), new Float32Array([2, 1, -1, 2, 4, 1])])
      expect(kokoroWordTimings(utterance, invalid, 8400)).toBeUndefined();
    expect(kokoroWordTimings(utterance, predictions, 8401)).toBeUndefined();
  });
});

describe('KokoroRuntime', () => {
  const run = (runtime: KokoroRuntime, request: KokoroRequest): Promise<KokoroReply[]> =>
    new Promise((resolve) => {
      const replies: KokoroReply[] = [];
      runtime.handle(request, (reply) => {
        replies.push(reply);
        if (reply.type === 'done' || reply.type === 'error') resolve(replies);
      });
    });
  const synth = (text: string, id = 'r1'): KokoroRequest => ({
    type: 'synthesize',
    id,
    modelFile: '/models/kokoro.onnx',
    voiceFile,
    voice: 'af_heart',
    text,
    speed: 1,
    lexiconDir: LEXICON_DIR,
  });

  it('streams one chunk per sentence and then a summary', async () => {
    const replies = await run(new KokoroRuntime(fakeOrt()), synth('One sentence. Two sentences.'));
    expect(replies[0]).toMatchObject({ type: 'progress', phase: 'loading' });
    const chunks = replies.filter((r) => r.type === 'chunk');
    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toMatchObject({ sampleRate: 24_000, textStart: 'One sentence. '.length });
    expect(replies.at(-1)).toMatchObject({ type: 'done', chunks: 2 });
  });

  it('uses half the processors, at most four', async () => {
    expect([24, 8, 4, 2, 1].map(kokoroIntraOpThreads)).toEqual([4, 4, 2, 1, 1]);
    const sessionOptions: unknown[] = [];
    const runtime = new KokoroRuntime(fakeOrt({ sessionOptions }), { intraOpNumThreads: 3 });
    await run(runtime, synth('Hi.'));
    expect(sessionOptions).toEqual([{ intraOpNumThreads: 3 }]);
  });

  it('serves one request at a time and never starts a cancelled one', async () => {
    const runtime = new KokoroRuntime(fakeOrt());
    const first = run(runtime, synth('A. B. C.', 'a'));
    const second: KokoroReply[] = [];
    runtime.handle({ type: 'cancel', id: 'b' }, () => undefined);
    runtime.handle(synth('D. E.', 'b'), (reply) => second.push(reply));
    const third = run(runtime, synth('F.', 'c'));
    expect((await first).filter((r) => r.type === 'chunk')).toHaveLength(3);
    await third;
    expect(second).toEqual([]);
  });

  it('reports load failures and unspeakable text as errors', async () => {
    const failed = await run(new KokoroRuntime(fakeOrt({ failLoad: true })), synth('Hi.'));
    expect(failed.at(-1)).toMatchObject({ type: 'error', message: 'bad model' });
    const empty = await run(new KokoroRuntime(fakeOrt()), synth('*** ###'));
    expect(empty.at(-1)?.type).toBe('error');
  });
});

/** Runs a real KokoroRuntime over an in-memory channel, with knobs for failure. */
class FakeChannel implements KokoroChannel {
  private message: (reply: KokoroReply) => void = () => undefined;
  private exit: (code: number) => void = () => undefined;
  killed = false;
  constructor(
    private readonly behaviour: 'ok' | 'stall' | 'crash' = 'ok',
    private readonly runtime = new KokoroRuntime(fakeOrt({ durations: true })),
  ) {}
  postMessage(message: KokoroRequest): void {
    if (this.behaviour === 'stall') return;
    if (this.behaviour === 'crash') {
      setTimeout(() => this.exit(9), 5);
      return;
    }
    this.runtime.handle(message, (reply) => {
      if (!this.killed) this.message(reply);
    });
  }
  onMessage(listener: (reply: KokoroReply) => void): void {
    this.message = listener;
  }
  onExit(listener: (code: number) => void): void {
    this.exit = listener;
  }
  kill(): void {
    this.killed = true;
  }
}

describe('KokoroEngine', () => {
  const input = (text = 'Read me. Then this.') => ({
    modelFile: '/m.onnx',
    voiceFile,
    voice: 'af_heart',
    text,
    speed: 1,
  });
  const failure = (work: Promise<unknown>): Promise<KokoroEngineError> =>
    work.then(
      () => {
        throw new Error('expected a failure');
      },
      (error: KokoroEngineError) => error,
    );

  it('relays chunks as transferable audio and sums up', async () => {
    const engine = new KokoroEngine({ lexiconDir: LEXICON_DIR, fork: () => new FakeChannel() });
    const events: KokoroSpeechEvent[] = [];
    const summary = await engine.synthesize(input(), (event) => events.push(event));
    const chunks = events.flatMap((event) => (event.kind === 'chunk' ? [event.chunk] : []));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.pcm).toBeInstanceOf(ArrayBuffer);
    expect(chunks[0]?.wordTimings?.length).toBeGreaterThan(0);
    expect(summary).toMatchObject({ voice: 'af_heart', model: KOKORO_MODEL_ID, chunks: 2 });
    await engine.stop();
  });

  it('kills a stalled process, fails the request, and respawns for the next', async () => {
    let behaviour: 'stall' | 'ok' = 'stall';
    const channels: FakeChannel[] = [];
    const options = {
      lexiconDir: LEXICON_DIR,
      loadTimeoutMs: 50,
      fork: () => {
        const channel = new FakeChannel(behaviour);
        channels.push(channel);
        return channel;
      },
    };
    const engine = new KokoroEngine(options);
    expect((await failure(engine.synthesize(input(), () => undefined))).code).toBe('timeout');
    expect(channels[0]?.killed).toBe(true);
    behaviour = 'ok';
    // A healthy process reads the real dictionary first; that must not race the stall.
    options.loadTimeoutMs = 10_000;
    expect((await engine.synthesize(input('Again.'), () => undefined)).chunks).toBe(1);
    expect(channels).toHaveLength(2);
    await engine.stop();
  });

  it('fails in-flight work when the process exits, and stops respawning a crash loop', async () => {
    const engine = new KokoroEngine({
      lexiconDir: LEXICON_DIR,
      fork: () => new FakeChannel('crash'),
    });
    for (let attempt = 0; attempt < 3; attempt += 1)
      expect((await failure(engine.synthesize(input(), () => undefined))).code).toBe(
        'engine-failed',
      );
    expect((await failure(engine.synthesize(input(), () => undefined))).message).toContain(
      'keeps stopping',
    );
  });

  it('cancels a request without killing the process', async () => {
    const channel = new FakeChannel('stall');
    const engine = new KokoroEngine({ lexiconDir: LEXICON_DIR, fork: () => channel });
    const controller = new AbortController();
    const pending = failure(engine.synthesize(input(), () => undefined, controller.signal));
    controller.abort();
    expect((await pending).code).toBe('cancelled');
    expect(channel.killed).toBe(false);
    await engine.stop();
  });

  it('unloads an idle process', async () => {
    const channel = new FakeChannel();
    const engine = new KokoroEngine({
      lexiconDir: LEXICON_DIR,
      idleUnloadMs: 30,
      fork: () => channel,
    });
    await engine.synthesize(input('Once.'), () => undefined);
    await expect.poll(() => channel.killed).toBe(true);
  });
});

describe('staged models', () => {
  const stage = (options: { fetchImpl: typeof fetch; voices?: string[] }) =>
    stageKokoro({ root, precision: 'int8', voices: ['bm_fable'], gezelHome: null, ...options });

  it('refuses an unknown voice or bytes that do not match the pin, and leaves no marker', async () => {
    const fetchImpl = (async () => new Response('not the model')) as typeof fetch;
    await expect(stage({ fetchImpl, voices: ['af_nobody'] })).rejects.toThrow('af_nobody');
    await expect(stage({ fetchImpl })).rejects.toThrow();
    expect(readStagedKokoro(root)).toBeNull();
    expect(existsSync(path.join(root, KOKORO_MODEL_ID, 'installed.json'))).toBe(false);
  });

  it('reads a staged folder, and treats a missing file as no model', async () => {
    const folder = path.join(root, KOKORO_MODEL_ID);
    await mkdir(path.join(folder, 'onnx'), { recursive: true });
    await mkdir(path.join(folder, 'voices'));
    const files = { 'onnx/model.onnx': 'a', 'voices/bm_fable.bin': 'b', 'voices/af_kore.bin': 'c' };
    for (const name of Object.keys(files)) await writeFile(path.join(folder, name), name);
    await writeFile(path.join(folder, 'installed.json'), JSON.stringify({ files }));
    const staged = readStagedKokoro(root);
    expect(staged?.voices).toEqual(['af_kore', 'bm_fable']);
    expect(await readFile(staged?.voiceFile('bm_fable') as string, 'utf8')).toBe(
      'voices/bm_fable.bin',
    );
    expect(staged?.voiceFile('af_heart')).toBeNull();
    await rm(path.join(folder, 'onnx/model.onnx'));
    expect(readStagedKokoro(root)).toBeNull();
  });
});
