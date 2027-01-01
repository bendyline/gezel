import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LlamaVisionProvider } from './llama-vision.js';

/**
 * The pre-model reader has to survive its own budget.
 *
 * Wild-caught: a healthy granite-vision-4b decoding at ~26 tok/s was cut off
 * at exactly 45s having produced 953 tokens of correct transcription, all of
 * which was discarded — because `ocr` permits 1600 tokens and 1600 tokens do
 * not fit in 45 seconds at that speed. The turn then reached the chat model
 * with no description of the screenshot at all.
 */

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-vision-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function sse(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const c of chunks) {
        controller.enqueue(
          enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`),
        );
      }
      controller.enqueue(enc.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** A stream that emits `chunks`, then hangs forever without closing. */
function sseThenHang(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const c of chunks) {
        controller.enqueue(
          enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`),
        );
      }
      // Never closes — the model has gone silent mid-transcription.
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function provider(fetchImpl: typeof fetch, timeoutMs?: number): LlamaVisionProvider {
  return new LlamaVisionProvider({
    baseUrl: 'http://vision.test',
    modelsRoot: home,
    modelId: 'granite-vision-4.1-4b-q4',
    fetchImpl,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('LlamaVisionProvider — streaming and partial salvage', () => {
  it('streams a complete transcription and reports ok', async () => {
    const p = provider((async () => sse(['Score: ', '1200', '\nLives: 3'])) as typeof fetch);
    const out = await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    expect(out.status).toBe('ok');
    expect(out.ocrText).toBe('Score: 1200\nLives: 3');
    expect(out.failureReason).toBeUndefined();
  });

  it('requests a stream — a non-streaming POST cannot be salvaged', async () => {
    let body: Record<string, unknown> = {};
    const p = provider((async (_u: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body ?? '{}'));
      return sse(['ok']);
    }) as unknown as typeof fetch);
    await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });
    expect(body.stream).toBe(true);
  });

  it('keeps what streamed when the ceiling cuts a still-producing model', async () => {
    // The exact 2026-08-30 shape: real output, then the budget expires.
    const p = provider(
      (async () => sseThenHang(['Browser state: ', '1 console event captured'])) as typeof fetch,
      1_500,
    );
    const out = await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    // Partial, not failed — and the text survives.
    expect(out.status).toBe('partial');
    expect(out.ocrText).toBe('Browser state: 1 console event captured');
    expect(out.failureReason).toMatch(/incomplete/);
    expect(out.failureReason).toMatch(/ceiling/);
  }, 20_000);

  it('still fails when the engine produced nothing at all', async () => {
    const p = provider((async () => sseThenHang([])) as typeof fetch, 1_500);
    const out = await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    // Nothing to salvage — this really is a failure, and the caller's
    // static-metadata floor takes over.
    expect(out.status).toBe('failed');
    expect(out.ocrText).toBeUndefined();
  }, 20_000);

  it('surfaces a transport failure as failed, not as an empty partial', async () => {
    const p = provider((async () => {
      throw new Error('connection refused');
    }) as typeof fetch);
    const out = await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    expect(out.status).toBe('failed');
    expect(out.failureReason).toMatch(/connection refused/);
  });

  it('surfaces a non-200 verbatim rather than swallowing it as a partial', async () => {
    const p = provider(
      (async () => new Response('no mmproj loaded', { status: 500 })) as typeof fetch,
    );
    const out = await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    expect(out.status).toBe('failed');
    expect(out.failureReason).toMatch(/500/);
    expect(out.failureReason).toMatch(/no mmproj loaded/);
  });
});

describe('LlamaVisionProvider — downloads', () => {
  const ID = 'granite-vision-4.1-4b-q4';
  const files = [
    { role: 'weights' as const, filename: 'weights.gguf', body: 'the weights' },
    { role: 'mmproj' as const, filename: 'mmproj.gguf', body: 'the projector' },
  ];
  const spec = {
    name: 'Granite Vision',
    files: files.map((f) => ({
      role: f.role,
      filename: f.filename,
      downloadUrl: `https://models.test/${f.filename}`,
      sha256: createHash('sha256').update(f.body).digest('hex'),
      approxSizeBytes: f.body.length,
    })),
  };

  /** Serves `files`, and records which URLs were asked for. */
  function downloads(): { fetchImpl: typeof fetch; asked: string[] } {
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url);
      const file = files.find((f) => url.endsWith(f.filename));
      return file ? new Response(file.body) : new Response('', { status: 404 });
    }) as typeof fetch;
    return { fetchImpl, asked };
  }

  async function pull(p: LlamaVisionProvider): Promise<void> {
    for await (const event of p.pullModel(ID, spec)) {
      if (event.type === 'error') throw new Error(event.error);
    }
  }

  // The engine's fetch carries its key and holds a download to one connection,
  // so the model host must never be reached through it.
  it('never sends a download through the engine fetch, or the reverse', async () => {
    const { fetchImpl, asked } = downloads();
    const engineAsked: string[] = [];
    const p = new LlamaVisionProvider({
      baseUrl: 'http://vision.test',
      modelsRoot: home,
      modelId: ID,
      fetchImpl,
      engineFetchImpl: (async (input: string | URL | Request) => {
        engineAsked.push(String(input));
        return sse(['ok']);
      }) as typeof fetch,
    });

    await pull(p);
    await p.recognize({ bytes: PNG, mimeType: 'image/png', mode: 'ocr' });

    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((url) => url.startsWith('https://models.test/'))).toBe(true);
    expect(engineAsked).toEqual(['http://vision.test/v1/chat/completions']);
  });

  it('keeps a file an interrupted pull had already finished', async () => {
    await mkdir(join(home, ID), { recursive: true });
    await writeFile(join(home, ID, 'weights.gguf'), 'the weights');
    await writeFile(join(home, ID, 'weights.gguf.partial'), 'the we');
    const { fetchImpl, asked } = downloads();

    await pull(new LlamaVisionProvider({ baseUrl: '', modelsRoot: home, modelId: ID, fetchImpl }));

    expect(asked.some((url) => url.endsWith('weights.gguf'))).toBe(false);
    expect((await readdir(join(home, ID))).some((f) => f.endsWith('.partial'))).toBe(false);
    expect(await readFile(join(home, ID, 'mmproj.gguf'), 'utf8')).toBe('the projector');
  });

  it('downloads a file again when what is on disk is not the published one', async () => {
    await mkdir(join(home, ID), { recursive: true });
    await writeFile(join(home, ID, 'weights.gguf'), 'something else');
    const { fetchImpl } = downloads();

    await pull(new LlamaVisionProvider({ baseUrl: '', modelsRoot: home, modelId: ID, fetchImpl }));

    expect(await readFile(join(home, ID, 'weights.gguf'), 'utf8')).toBe('the weights');
  });
});
