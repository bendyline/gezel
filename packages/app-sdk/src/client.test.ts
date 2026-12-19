import { describe, expect, it } from 'vitest';
import { GezelApp } from './client.js';
import { GezelSdkError } from './errors.js';

function streamFromText(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encoder.encode(text));
      c.close();
    },
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(text: string): Response {
  return new Response(streamFromText(text), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** Build a fetch that returns the given response for the next call only. */
function singleResponse(response: Response): typeof fetch {
  let consumed = false;
  return (async () => {
    if (consumed) throw new Error('fetch called twice');
    consumed = true;
    return response;
  }) as unknown as typeof fetch;
}

function recordingFetch(response: Response): {
  fetch: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return response;
  }) as unknown as typeof fetch;
  return { fetch: f, calls };
}

describe('GezelApp.chat — non-streaming', () => {
  it('POSTs to /v1/chat/completions and returns the OpenAI envelope', async () => {
    const envelope = {
      id: 'chatcmpl-x',
      object: 'chat.completion',
      created: 1,
      model: 'copilot:mock-fast',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'hi' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    const { fetch, calls } = recordingFetch(jsonResponse(200, envelope));
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    const res = await app.chat({
      model: 'copilot:mock-fast',
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect(res).toEqual(envelope);
    expect(calls[0]?.url).toBe('http://x/v1/chat/completions');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tk');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('throws a GezelSdkError carrying status + code on a non-2xx', async () => {
    const app = new GezelApp({
      baseUrl: 'http://x',
      token: 'tk',
      fetch: singleResponse(
        jsonResponse(403, {
          error: {
            message: 'Tool calling is not supported in gezel /v1 yet.',
            code: 'tool_calling_not_supported_v1',
            type: 'invalid_request_error',
          },
        }),
      ),
    });
    try {
      await app.chat({
        model: 'copilot:mock-fast',
        messages: [{ role: 'user', content: 'x' }],
      });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(GezelSdkError);
      const e = err as GezelSdkError;
      expect(e.status).toBe(403);
      expect(e.code).toBe('tool_calling_not_supported_v1');
    }
  });
});

describe('GezelApp.chat — streaming', () => {
  it('yields parsed chunks until [DONE]', async () => {
    const sse = [
      'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
      'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"hel"},"finish_reason":null}]}\n\n',
      'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
      'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const app = new GezelApp({
      baseUrl: 'http://x',
      token: 'tk',
      fetch: singleResponse(sseResponse(sse)),
    });
    const stream = await app.chat({
      model: 'copilot:mock-fast',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    expect(chunks).toHaveLength(4);
    const reassembled = chunks.map((c) => c.choices[0]?.delta?.content ?? '').join('');
    expect(reassembled).toBe('hello');
    expect(chunks[chunks.length - 1]?.choices[0]?.finish_reason).toBe('stop');
  });

  it('throws a GezelSdkError when the stream contains an error envelope', async () => {
    const sse = [
      'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
      'data: {"error":{"message":"provider died","code":"provider_error","type":"server_error"}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const app = new GezelApp({
      baseUrl: 'http://x',
      token: 'tk',
      fetch: singleResponse(sseResponse(sse)),
    });
    const stream = await app.chat({
      model: 'copilot:mock-fast',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    let saw: unknown;
    try {
      for await (const _ of stream) {
        /* drain */
      }
    } catch (err) {
      saw = err;
    }
    expect(saw).toBeInstanceOf(GezelSdkError);
    expect((saw as GezelSdkError).code).toBe('provider_error');
  });
});

describe('GezelApp.models', () => {
  it('GETs /v1/models', async () => {
    const { fetch, calls } = recordingFetch(
      jsonResponse(200, {
        object: 'list',
        data: [
          { id: 'copilot:mock-fast', object: 'model', created: 1, owned_by: 'copilot' },
          {
            id: 'llama-cpp:small-writer',
            object: 'model',
            created: 1,
            owned_by: 'llama-cpp',
            availability: 'download-required',
            locality: 'on-device',
            download_bytes: 2_147_483_648,
          },
        ],
      }),
    );
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    const res = await app.models();
    expect(res.object).toBe('list');
    expect(res.data.map((m) => m.id)).toContain('copilot:mock-fast');
    expect(res.data[1]?.download_bytes).toBe(2_147_483_648);
    expect(calls[0]?.url).toBe('http://x/v1/models');
  });
});

describe('GezelApp.ensureModel', () => {
  it('POSTs to /v1/models/ensure and returns the result', async () => {
    const { fetch, calls } = recordingFetch(
      jsonResponse(202, {
        status: 'downloading',
        model_id: 'llama-cpp:test',
        job_id: 'job-1',
      }),
    );
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    const res = await app.ensureModel({ model: 'llama-cpp:test' });
    expect(res.status).toBe('downloading');
    expect(res.job_id).toBe('job-1');
    expect(calls[0]?.url).toBe('http://x/v1/models/ensure');
    expect(calls[0]?.init.method).toBe('POST');
  });
});

describe('GezelApp.streamEnsureEvents', () => {
  it('yields parsed events until terminal done', async () => {
    const sse = [
      'data: {"type":"progress","jobId":"j","modelId":"m","bytesWritten":10,"totalBytes":100}\n\n',
      'data: {"type":"progress","jobId":"j","modelId":"m","bytesWritten":100,"totalBytes":100}\n\n',
      'data: {"type":"done","jobId":"j","modelId":"m"}\n\n',
    ].join('');
    const app = new GezelApp({
      baseUrl: 'http://x',
      token: 'tk',
      fetch: singleResponse(sseResponse(sse)),
    });
    const events = [];
    for await (const ev of app.streamEnsureEvents('j')) events.push(ev);
    expect(events.map((e) => e.type)).toEqual(['progress', 'progress', 'done']);
  });
});

describe('GezelApp.embeddings', () => {
  it('POSTs to /v1/embeddings and returns the OpenAI envelope', async () => {
    const envelope = {
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
      model: 'copilot:mock-embedding',
      usage: { prompt_tokens: 5, total_tokens: 5 },
      id: 'embd-abc',
    };
    const { fetch, calls } = recordingFetch(jsonResponse(200, envelope));
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    const res = await app.embeddings({
      model: 'copilot:mock-embedding',
      input: 'hello',
    });
    expect(res).toEqual(envelope);
    expect(calls[0]?.url).toBe('http://x/v1/embeddings');
    expect(calls[0]?.init.method).toBe('POST');
  });

  it('surfaces embeddings_not_supported as a GezelSdkError', async () => {
    const app = new GezelApp({
      baseUrl: 'http://x',
      token: 'tk',
      fetch: singleResponse(
        jsonResponse(400, {
          error: {
            message: 'Provider "anthropic-cli" does not support embeddings.',
            code: 'embeddings_not_supported',
            type: 'invalid_request_error',
          },
        }),
      ),
    });
    try {
      await app.embeddings({ model: 'anthropic-cli:claude', input: 'x' });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(GezelSdkError);
      const e = err as GezelSdkError;
      expect(e.code).toBe('embeddings_not_supported');
      expect(e.status).toBe(400);
    }
  });
});

describe('GezelApp.revokeMyToken', () => {
  it('DELETEs /v1/apps/:appId/token', async () => {
    const { fetch, calls } = recordingFetch(jsonResponse(200, { ok: true }));
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    await app.revokeMyToken('docblocks');
    expect(calls[0]?.url).toBe('http://x/v1/apps/docblocks/token');
    expect(calls[0]?.init.method).toBe('DELETE');
  });
});

describe('GezelApp cancellation', () => {
  /** Record the RequestInit each call receives, so we can assert on `signal`. */
  function recordingFetch(response: () => Response): {
    fetch: typeof fetch;
    calls: RequestInit[];
  } {
    const calls: RequestInit[] = [];
    const impl = (async (_url: string, init?: RequestInit) => {
      calls.push(init ?? {});
      return response();
    }) as unknown as typeof fetch;
    return { fetch: impl, calls };
  }

  const options = (fetchImpl: typeof fetch) => ({
    baseUrl: 'https://127.0.0.1:1',
    token: 't',
    fetch: fetchImpl,
  });

  it('passes the signal through on every request-shaped method', async () => {
    const controller = new AbortController();
    const cases: Array<[string, (app: GezelApp) => Promise<unknown>]> = [
      ['chat', (app) => app.chat({ model: 'm', messages: [] }, { signal: controller.signal })],
      [
        'embeddings',
        (app) => app.embeddings({ model: 'm', input: 'x' }, { signal: controller.signal }),
      ],
      ['models', (app) => app.models({ signal: controller.signal })],
      ['ensureModel', (app) => app.ensureModel({ model: 'm' }, { signal: controller.signal })],
      ['revokeMyToken', (app) => app.revokeMyToken('a', { signal: controller.signal })],
    ];

    for (const [name, run] of cases) {
      const { fetch: impl, calls } = recordingFetch(() =>
        jsonResponse(
          200,
          name === 'models'
            ? { object: 'list', data: [] }
            : name === 'ensureModel'
              ? { status: 'ready', model_id: 'm' }
              : {},
        ),
      );
      await run(new GezelApp(options(impl)));
      expect(calls[0]?.signal, name).toBe(controller.signal);
    }
  });

  it('omits the signal entirely when the caller passes none', async () => {
    // An explicit `signal: undefined` is not the same as no signal at all to
    // every fetch implementation, so the field must simply be absent.
    const { fetch: impl, calls } = recordingFetch(() =>
      jsonResponse(200, { object: 'list', data: [] }),
    );
    await new GezelApp(options(impl)).models();
    expect('signal' in (calls[0] ?? {})).toBe(false);
  });

  it('aborts a streamed generation rather than only stopping the read', async () => {
    // A cancelled draft has to stop the provider too; a generation that keeps
    // running after the user hit Stop is still occupying the device.
    const controller = new AbortController();
    const impl = (async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return sseResponse('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
    }) as unknown as typeof fetch;

    controller.abort();
    await expect(
      new GezelApp(options(impl)).chat(
        { model: 'm', messages: [], stream: true },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not wrap an abort in a GezelSdkError', async () => {
    // Callers that already handle OpenAI-style cancellation should need no
    // special case for this SDK.
    const controller = new AbortController();
    const impl = (async () => {
      throw new DOMException('Aborted', 'AbortError');
    }) as unknown as typeof fetch;
    controller.abort();

    const error = await new GezelApp(options(impl))
      .models({ signal: controller.signal })
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(GezelSdkError);
    expect((error as Error).name).toBe('AbortError');
  });
});

describe('GezelApp.chat progress extension', () => {
  it('requests and validates phase metadata separately from content', async () => {
    const progress = { phase: 'prefill', percent: 50, outputTokens: null, tokensPerSecond: null };
    const frame = {
      id: 'test',
      object: 'chat.completion.chunk',
      model: 'test',
      created: 0,
      choices: [],
    };
    const { fetch, calls } = recordingFetch(
      sseResponse(
        `${[
          { ...frame, gezel_progress: progress },
          { ...frame, gezel_progress: { ...progress, percent: 101 } },
          { ...frame, choices: [{ index: 0, delta: { content: 'Reply' }, finish_reason: null }] },
        ]
          .map((value) => `data: ${JSON.stringify(value)}\n\n`)
          .join('')}data: [DONE]\n\n`,
      ),
    );
    const app = new GezelApp({ baseUrl: 'http://x', token: 'tk', fetch });
    const stream = await app.chat({
      model: 'test',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
      stream_options: { include_progress: true, include_usage: true },
    });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    expect(JSON.parse(String(calls[0]?.init.body)).stream_options).toEqual({
      include_progress: true,
      include_usage: true,
    });
    expect(chunks[0]?.gezel_progress).toEqual(progress);
    expect(chunks[1]?.gezel_progress).toBeUndefined();
    expect(chunks[2]?.choices[0]?.delta.content).toBe('Reply');
  });
});

describe('GezelApp.activity', () => {
  const ask = (response: Response) => {
    const { fetch, calls } = recordingFetch(response);
    const app = new GezelApp({ baseUrl: 'http://gezel.local', token: 'secret', fetch });
    return { answer: app.activity(), calls };
  };

  it('asks with the token and checks the answer', async () => {
    const activity = {
      models: [
        {
          id: 'llama-cpp:gemma',
          state: 'working',
          running: 1,
          waiting: 0,
          slots: 3,
          reservedBytes: 100,
          unloadsAt: null,
        },
      ],
      memory: {
        kind: 'unified',
        aiBytes: 100,
        approximate: true,
        otherBytes: null,
        totalBytes: 1_000,
      },
    };
    const { answer, calls } = ask(jsonResponse(200, activity));
    await expect(answer).resolves.toEqual(activity);
    expect(calls[0]?.url).toBe('http://gezel.local/v1/activity');
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: 'Bearer secret' });
    await expect(ask(jsonResponse(200, { models: 'many' })).answer).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('answers null from a Gezel without it, with or without a web interface', async () => {
    await expect(ask(new Response('', { status: 404 })).answer).resolves.toBeNull();
    const page = new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    await expect(ask(page).answer).resolves.toBeNull();
    await expect(ask(jsonResponse(500, { error: { message: 'broken' } })).answer).rejects.toThrow(
      GezelSdkError,
    );
  });
});
