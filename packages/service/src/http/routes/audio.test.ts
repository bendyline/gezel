import { describe, expect, it, vi } from 'vitest';
import { TextToSpeechNotReadyError } from '../../providers/audio/kokoro.js';
import { MockTextToSpeechProvider } from '../../providers/audio/mock-tts.js';
import type { ServiceContext } from '../context.js';
import { audioRoutes } from './audio.js';

function routes(
  provider: Pick<MockTextToSpeechProvider, 'synthesize'> = new MockTextToSpeechProvider(),
) {
  const writes: string[] = [];
  const ctx = {
    store: {
      getGezel: vi.fn(async () => null),
      writeProjectArtifactBinary: vi.fn(async (_projectId: string, relPath: string) => {
        writes.push(relPath);
        return `artifacts/${relPath}`;
      }),
    },
    tts: { providerForRequest: vi.fn(async () => provider) },
  } as unknown as ServiceContext;
  const app = audioRoutes(ctx);
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { post, writes };
}

describe('audio synthesis routes', () => {
  it('streams audio as a chunk even from an engine that cannot split it', async () => {
    // The mock delivers one WAV and never calls onChunk. Chat narration plays
    // chunks alone, so without this it would hear nothing at all.
    const { post } = routes();
    const body = await (await post('/synthesize-stream', { text: 'Hello.' })).text();
    const types = body
      .split('\n\n')
      .filter((frame) => frame.startsWith('data: '))
      .map((frame) => (JSON.parse(frame.slice(6)) as { type: string }).type);
    expect(types.filter((type) => type === 'chunk')).toHaveLength(1);
    expect(types.at(-1)).toBe('done');
  });

  it('saves the audio as an artifact by default', async () => {
    const { post, writes } = routes();
    const result = (await (await post('/synthesize', { text: 'Hello.' })).json()) as {
      artifactPath?: string;
    };
    expect(writes).toHaveLength(1);
    expect(result.artifactPath).toBe(`artifacts/${writes[0]}`);
  });

  it('saves nothing for speech that is only to be heard', async () => {
    const { post, writes } = routes();
    const stream = await (await post('/synthesize-stream', { text: 'Hi.', persist: false })).text();
    const result = (await (await post('/synthesize', { text: 'Hi.', persist: false })).json()) as {
      artifactPath?: string;
      meta: unknown;
    };
    expect(stream).toContain('"type":"done"');
    expect(result.meta).toBeDefined();
    expect(result.artifactPath).toBeUndefined();
    expect(writes).toEqual([]);
  });

  it('answers a missing voice model with its fix, never a bare 500', async () => {
    // A 5xx body is replaced with an opaque `internal_error`, so on a fresh npm
    // install `gezel create-audio` printed only "Gezel API error 500".
    const message = 'Download or update Kokoro from Settings → Audio before synthesizing.';
    const { post } = routes({
      synthesize: async () => {
        throw new TextToSpeechNotReadyError(message);
      },
    });
    const res = await post('/synthesize', { text: 'Hello.' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: message, code: 'text_to_speech_not_ready' });
  });
});
