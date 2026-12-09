import { readFileSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelServer } from '@bendyline/gezel';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SessionOpts } from '../types.js';
import { buildModelServerConnection } from './build-provider.js';
import { suggestModelServerFlavor } from './flavors.js';
import { MODEL_SERVER_DEFAULT_CONTEXT_WINDOW } from './provider.js';
import { ModelServerRequestError, createModelServerFetch } from './server-fetch.js';

const KEY = 'sk-test-0123456789abcdef';

/**
 * A real gateway's reply (Express in front of llama-server, recorded
 * 2026-12-06, address and key removed): reasoning, one `read_file` call, and
 * a usage chunk with both standard cached tokens and llama.cpp timings.
 */
const GATEWAY_STREAM = readFileSync(
  new URL(
    '../../../../core/src/local-loop/__fixtures__/openai-compatible/llama-gateway-tool-call.sse',
    import.meta.url,
  ),
  'utf8',
);

describe('createModelServerFetch', () => {
  function recording(reply: (url: string) => Response = () => new Response('{}')) {
    const calls: Array<{ url: string; auth: string | null; redirect?: RequestInit['redirect'] }> =
      [];
    const baseFetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
        ...(init?.redirect ? { redirect: init.redirect } : {}),
      });
      return reply(url);
    }) as typeof fetch;
    return { calls, baseFetch };
  }

  it('sends the key as a bearer token to the configured origin only', async () => {
    const { calls, baseFetch } = recording();
    const f = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'https://box.test:3748/v1/openai',
      apiKey: KEY,
      baseFetch,
    });
    await f('https://box.test:3748/v1/openai/models');
    await f('https://elsewhere.test/v1/models', { headers: { Authorization: 'Bearer leaked' } });
    expect(calls[0]).toMatchObject({ auth: `Bearer ${KEY}`, redirect: 'manual' });
    expect(calls[1]!.auth).toBeNull();
  });

  it('refuses a redirect instead of following it', async () => {
    const { baseFetch } = recording(
      () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }),
    );
    const f = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'http://box.test/v1',
      apiKey: KEY,
      baseFetch,
    });
    const err = await f('http://box.test/v1/models').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelServerRequestError);
    expect((err as ModelServerRequestError).failure).toBe('redirect-refused');
  });

  it('turns a refused key into a message the person can act on', async () => {
    const refused = () =>
      new Response(
        JSON.stringify({
          error: { message: 'Invalid API key provided.', code: 'invalid_api_key' },
        }),
        {
          status: 401,
        },
      );
    const withKey = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'http://box.test/v1',
      apiKey: KEY,
      baseFetch: recording(refused).baseFetch,
    });
    const err = (await withKey('http://box.test/v1/models').catch(
      (e: unknown) => e,
    )) as ModelServerRequestError;
    expect(err.failure).toBe('key-refused');
    expect(err.isActionable).toBe(true);
    expect(err.message).toContain('refused the API key');
    expect(err.message).not.toContain(KEY);
    const withoutKey = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'http://box.test/v1',
      baseFetch: recording(refused).baseFetch,
    });
    const err2 = (await withoutKey('http://box.test/v1/models').catch((e: unknown) => e)) as Error;
    expect(err2.message).toContain('needs an API key');
  });

  it('says why a server cannot be reached, and tells certificate trouble apart', async () => {
    const failing = (code: string) =>
      (async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
      }) as unknown as typeof fetch;
    const reach = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'http://192.168.1.20:1234/v1',
      apiKey: KEY,
      baseFetch: failing('ECONNREFUSED'),
    });
    const unreachable = (await reach('http://192.168.1.20:1234/v1/models').catch(
      (e: unknown) => e,
    )) as ModelServerRequestError;
    expect(unreachable.failure).toBe('unreachable');
    expect(unreachable.message).toContain('192.168.1.20:1234');
    expect(unreachable.message).toContain('nothing is listening');

    const untrusted = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'https://box.test/v1',
      baseFetch: failing('DEPTH_ZERO_SELF_SIGNED_CERT'),
    });
    expect(
      (
        (await untrusted('https://box.test/v1/models').catch(
          (e: unknown) => e,
        )) as ModelServerRequestError
      ).failure,
    ).toBe('certificate-untrusted');

    const pinned = createModelServerFetch({
      serverName: 'Box',
      baseUrl: 'https://box.test/v1',
      certificatePem: 'pem',
      baseFetch: failing('ECONNREFUSED'),
      createPinned: () => failing('SELF_SIGNED_CERT_IN_CHAIN'),
    });
    expect(
      (
        (await pinned('https://box.test/v1/models').catch(
          (e: unknown) => e,
        )) as ModelServerRequestError
      ).failure,
    ).toBe('certificate-changed');
  });
});

describe('suggestModelServerFlavor', () => {
  it('recognizes llama.cpp by its build fingerprint or timings, and vLLM by its listing', () => {
    expect(suggestModelServerFlavor({ systemFingerprint: 'b12973-59b716523' })).toBe('llama-cpp');
    expect(suggestModelServerFlavor({ llamaTimings: true })).toBe('llama-cpp');
    expect(suggestModelServerFlavor({ ownedBy: ['llamacpp'] })).toBe('llama-cpp');
    expect(suggestModelServerFlavor({ ownedBy: ['vllm'] })).toBe('vllm');
    expect(suggestModelServerFlavor({ ownedBy: ['ghost-core'] })).toBeUndefined();
  });
});

describe('a model server end to end', () => {
  let server: Server;
  let root: string;
  const seen: Array<{
    path: string;
    auth: string | undefined;
    body: Record<string, unknown> | null;
  }> = [];
  let chatReplies: Array<(res: ServerResponse) => void> = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        seen.push({
          path: req.url ?? '',
          auth: req.headers.authorization,
          body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
        });
        if (req.headers.authorization !== `Bearer ${KEY}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid API key provided.' } }));
          return;
        }
        if (req.url === '/v1/openai/models') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              object: 'list',
              data: [
                { id: 'ghost-local/qwen3.8:27b', object: 'model', owned_by: 'ghost-core' },
                { id: 'ghost-local/inkling-2:mini', object: 'model', owned_by: 'ghost-core' },
              ],
            }),
          );
          return;
        }
        if (req.url === '/v1/openai/chat/completions') {
          const reply = chatReplies.shift();
          if (reply) reply(res);
          else {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
            );
          }
          return;
        }
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<pre>Cannot GET</pre>');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/openai`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    seen.length = 0;
    chatReplies = [];
  });

  const config = (over: Partial<ModelServer> = {}): ModelServer => ({
    id: 'ghost',
    name: 'Ghost Core',
    baseUrl: root,
    flavor: 'generic',
    ...over,
  });

  it('lists models under the server’s id and name, with the default window until one is known', async () => {
    const connection = buildModelServerConnection({
      server: config(),
      apiKey: KEY,
      baseFetch: fetch,
    });
    const models = await connection.listModelInfos();
    expect(models.map((m) => m.id)).toEqual([
      'ghost/ghost-local/qwen3.8:27b',
      'ghost/ghost-local/inkling-2:mini',
    ]);
    expect(models[0]).toMatchObject({
      name: 'ghost-local/qwen3.8:27b',
      group: 'Ghost Core',
      contextWindow: MODEL_SERVER_DEFAULT_CONTEXT_WINDOW,
    });
    expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
  });

  it('runs a tool turn on a generic server with only public API fields', async () => {
    chatReplies = [
      (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(GATEWAY_STREAM);
      },
    ];
    const connection = buildModelServerConnection({
      server: config(),
      apiKey: KEY,
      baseFetch: fetch,
    });
    const provider = connection.provider('ghost-local/inkling-2:mini');
    const session = await provider.createSession({ systemMessage: 'You are careful.' });
    const executed: unknown[] = [];
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
      isEmpty: () => false,
      getOpenAITools: () => [
        {
          name: 'read_file',
          description: 'Read a file.',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
          },
        },
      ],
      hasTool: (name: string) => name === 'read_file',
      callTool: async (_name: string, args: unknown) => {
        executed.push(args);
        return 'buy milk';
      },
      stop: async () => {},
    };
    const reply = await session.sendAndWait('Read notes.md.');
    await session.disconnect();

    expect(executed).toEqual([{ path: 'notes.md' }]);
    expect(reply).toBe('Done.');
    const chats = seen.filter((s) => s.path.endsWith('/chat/completions'));
    expect(chats).toHaveLength(2);
    for (const chat of chats) {
      expect(chat.auth).toBe(`Bearer ${KEY}`);
      expect(chat.body).toMatchObject({
        model: 'ghost-local/inkling-2:mini',
        stream: true,
        stream_options: { include_usage: true },
      });
      expect(chat.body).not.toHaveProperty('timings_per_token');
      expect(chat.body).not.toHaveProperty('cache_prompt');
    }
  });

  it('sends llama.cpp’s own fields to a llama.cpp server', async () => {
    const connection = buildModelServerConnection({
      server: config({ flavor: 'llama-cpp' }),
      apiKey: KEY,
      baseFetch: fetch,
    });
    const session = await connection.provider('ghost-local/inkling-2:mini').createSession({
      systemMessage: 'You are careful.',
    });
    await session.sendAndWait('Hello.');
    await session.disconnect();
    expect(seen.at(-1)!.body).toMatchObject({ timings_per_token: true, cache_prompt: true });
  });

  it('learns a model’s real window from the server’s refusal', async () => {
    const learned: Array<[string, number]> = [];
    chatReplies = [
      (res) => {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message:
                'request (20000 tokens) exceeds the available context size (8192 tokens), try increasing it',
              type: 'exceed_context_size_error',
              code: 'upstream_error',
            },
          }),
        );
      },
    ];
    const connection = buildModelServerConnection({
      server: config({ models: { 'ghost-local/inkling-2:mini': { contextWindow: 32_768 } } }),
      apiKey: KEY,
      baseFetch: fetch,
      onLearnedContextWindow: (model, tokens) => learned.push([model, tokens]),
    });
    const provider = connection.provider('ghost-local/inkling-2:mini');
    expect(provider.getContextWindow()).toBe(32_768);
    const session = await provider.createSession({ systemMessage: 'You are careful.' });
    await session.sendAndWait('Hello.').catch(() => undefined);
    await session.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(learned).toEqual([['ghost-local/inkling-2:mini', 8192]]);
    expect(connection.contextWindowFor('ghost-local/inkling-2:mini')).toEqual({
      tokens: 8192,
      source: 'overflow',
    });
  });

  it('stops new sessions once the server’s settings change', async () => {
    const connection = buildModelServerConnection({
      server: config(),
      apiKey: KEY,
      baseFetch: fetch,
    });
    const provider = connection.provider('ghost-local/inkling-2:mini');
    await connection.dispose();
    await expect(provider.createSession({ systemMessage: 'x' })).rejects.toThrow(/changed/);
  });

  it('reports a refused key without the key in the message', async () => {
    const connection = buildModelServerConnection({
      server: config(),
      apiKey: 'sk-wrong',
      baseFetch: fetch,
    });
    const err = (await connection.listModels().catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('refused the API key');
    expect(err.message).not.toContain('sk-wrong');
  });
});

describe('which models on a model server are sent images', () => {
  /** Recorded 2026-12-08 from llama-server b12977 started without a vision projector. */
  const TEXT_ONLY = readFileSync(
    new URL('./__fixtures__/llama-cpp/models-llama-server.json', import.meta.url),
    'utf8',
  );
  /** Recorded 2026-12-08 from the same server started with Qwen4's `--mmproj`. */
  const SEES_IMAGES = readFileSync(
    new URL('./__fixtures__/llama-cpp/models-llama-server-mmproj.json', import.meta.url),
    'utf8',
  );
  /** A gateway that lists models without saying what they take. */
  const SAYS_NOTHING = readFileSync(
    new URL('./__fixtures__/generic/models.json', import.meta.url),
    'utf8',
  );
  const MODEL = 'qwen4-35b-a3b-q4';

  const serving = (listing: string, models?: ModelServer['models']) =>
    buildModelServerConnection({
      server: {
        id: 'box',
        name: 'Box',
        baseUrl: 'http://127.0.0.1:9/v1',
        flavor: 'llama-cpp',
        ...(models ? { models } : {}),
      },
      apiKey: KEY,
      baseFetch: (async (input: Parameters<typeof fetch>[0]) =>
        String(input).endsWith('/v1/models')
          ? new Response(listing, { status: 200, headers: { 'content-type': 'application/json' } })
          : new Response('', { status: 404 })) as typeof fetch,
    });

  const sessionSees = async (connection: ReturnType<typeof serving>, model: string) => {
    const session = await connection.provider(model).createSession({ systemMessage: 'sys' });
    const sees = session.supportsImageInput;
    await session.disconnect();
    return sees;
  };

  it('follows the server’s own model list', async () => {
    const textOnly = serving(TEXT_ONLY);
    expect(await sessionSees(textOnly, MODEL)).toBe(false);
    expect(textOnly.imagesFor(MODEL)).toEqual({ enabled: false, source: 'server' });

    const seesImages = serving(SEES_IMAGES);
    expect(await sessionSees(seesImages, MODEL)).toBe(true);
    expect(seesImages.imagesFor(MODEL)).toEqual({ enabled: true, source: 'server' });
  });

  it('offers the picture reader only to a model the server says sees images', async () => {
    const offered = async (connection: ReturnType<typeof serving>) => {
      let seen: SessionOpts | undefined;
      const session = await connection.provider(MODEL).createSession({
        systemMessage: 'sys',
        toolAllowlist: new Set(['read_file', 'read_image_as_base64']),
        toolExecutorFactory: async (options) => {
          seen = options;
          return {
            isEmpty: () => true,
            getOpenAITools: () => [],
            hasTool: () => false,
            hasCallableRestriction: () => false,
            isRestrictedFromCalling: () => false,
            callTool: async () => '',
            callToolRich: async () => ({ text: '' }),
            stop: async () => {},
          } as never;
        },
      });
      await session.disconnect();
      return seen!.toolAllowlist!.has('read_image_as_base64');
    };
    expect(await offered(serving(TEXT_ONLY))).toBe(false);
    expect(await offered(serving(SEES_IMAGES))).toBe(true);
  });

  it('keeps images off when the server says nothing, and lets the person decide either way', async () => {
    const quiet = serving(SAYS_NOTHING);
    const quietModel = 'ghost-local/qwen3.8:27b';
    expect(await sessionSees(quiet, quietModel)).toBe(false);
    expect(quiet.imagesFor(quietModel)).toEqual({ enabled: false, source: 'none' });

    const chosen = serving(SAYS_NOTHING, { [quietModel]: { images: true } });
    expect(await sessionSees(chosen, quietModel)).toBe(true);

    const refused = serving(SEES_IMAGES, { [MODEL]: { images: false } });
    expect(await sessionSees(refused, MODEL)).toBe(false);
    expect(refused.imagesFor(MODEL)).toEqual({ enabled: false, source: 'person' });
  });
});
