import { existsSync, readFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelServer, ModelServerFlavor, ResolvedTuning } from '@bendyline/gezel';
import { tryParseContextOverflow } from '@bendyline/gezel/local-loop';
import { afterEach, describe, expect, it } from 'vitest';
import { buildModelServerConnection } from './build-provider.js';
import { MODEL_SERVER_FLAVORS, suggestModelServerFlavor } from './flavors.js';
import { MODEL_SERVER_DEFAULT_CONTEXT_WINDOW } from './provider.js';

const fixture = (flavor: string, name: string): string =>
  readFileSync(new URL(`./__fixtures__/${flavor}/${name}`, import.meta.url), 'utf8');

/** A server that answers each path from a fixture, and records chat bodies. */
async function serve(routes: Record<string, string | { status: number; body: string }>) {
  const bodies: Array<Record<string, unknown>> = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (req.url?.endsWith('/chat/completions')) bodies.push(JSON.parse(raw));
      const route = routes[req.url ?? ''];
      if (route === undefined) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const { status, body } = typeof route === 'string' ? { status: 200, body: route } : route;
      const sse = body.startsWith('data:');
      res.writeHead(status, { 'content-type': sse ? 'text/event-stream' : 'application/json' });
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  servers.push(server);
  return { origin, bodies };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => resolve());
        }),
    ),
  );
});

const reply = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

function server(flavor: ModelServerFlavor, origin: string): ModelServer {
  return { id: 'box', name: 'Box', baseUrl: `${origin}/v1`, flavor };
}

describe('model server flavors', () => {
  it('each has a fixture of a real reply', () => {
    for (const flavor of Object.keys(MODEL_SERVER_FLAVORS)) {
      expect(
        existsSync(new URL(`./__fixtures__/${flavor}/models.json`, import.meta.url)),
        `__fixtures__/${flavor}/models.json`,
      ).toBe(true);
    }
  });

  it('reads LM Studio’s loaded window from its own model list', async () => {
    const { origin } = await serve({
      '/v1/models': fixture('lm-studio', 'models.json'),
      '/api/v1/models': fixture('lm-studio', 'api-v1-models.json'),
    });
    const listed = await buildModelServerConnection({
      server: server('lm-studio', origin),
      baseFetch: fetch,
    }).listModels();
    expect(listed.find((m) => m.id === 'qwen/qwen3-30b-a3b')?.contextWindow).toBe(16_384);
    expect(listed.find((m) => m.id.startsWith('text-embedding'))?.contextWindow).toBeUndefined();
  });

  it('falls back to LM Studio’s older list, and to the default without either', async () => {
    const older = await serve({
      '/v1/models': fixture('lm-studio', 'models.json'),
      '/api/v0/models': fixture('lm-studio', 'api-v0-models.json'),
    });
    const fromOlder = await buildModelServerConnection({
      server: server('lm-studio', older.origin),
      baseFetch: fetch,
    }).listModels();
    expect(fromOlder.find((m) => m.id === 'qwen/qwen3-30b-a3b')?.contextWindow).toBe(16_384);

    const neither = await serve({ '/v1/models': fixture('lm-studio', 'models.json') });
    const connection = buildModelServerConnection({
      server: server('lm-studio', neither.origin),
      baseFetch: fetch,
    });
    await connection.listModels();
    expect(connection.contextWindowFor('qwen/qwen3-30b-a3b').tokens).toBe(
      MODEL_SERVER_DEFAULT_CONTEXT_WINDOW,
    );
  });

  it('reads vLLM’s window from its model list', async () => {
    const { origin } = await serve({ '/v1/models': fixture('vllm', 'models.json') });
    const connection = buildModelServerConnection({
      server: server('vllm', origin),
      baseFetch: fetch,
    });
    await connection.listModels();
    expect(connection.contextWindowFor('Qwen/Qwen3-30B-A3B')).toEqual({
      tokens: 32_768,
      source: 'server',
    });
  });

  it('sends each server only the fields it takes', async () => {
    const tuning = {
      sampling: { temperature: 0.6, topK: 20, minP: 0.05, repetitionPenalty: 1.05 },
      reasoning: { enableThinking: false },
      output: {},
      promptTags: {},
      wasThinking: false,
    } as unknown as ResolvedTuning;
    const sent: Record<string, Record<string, unknown>> = {};
    for (const flavor of ['generic', 'lm-studio', 'vllm', 'llama-cpp'] as const) {
      const { origin, bodies } = await serve({ '/v1/chat/completions': reply });
      const session = await buildModelServerConnection({
        server: server(flavor, origin),
        baseFetch: fetch,
      })
        .provider('m')
        .createSession({ systemMessage: 'x', tuning });
      await session.sendAndWait('Hello.');
      await session.disconnect();
      sent[flavor] = bodies[0]!;
    }
    expect(sent.generic).not.toHaveProperty('top_k');
    expect(sent['lm-studio']).toMatchObject({ top_k: 20, repeat_penalty: 1.05 });
    expect(sent['lm-studio']).not.toHaveProperty('min_p');
    expect(sent['lm-studio']).not.toHaveProperty('chat_template_kwargs');
    expect(sent.vllm).toMatchObject({
      top_k: 20,
      min_p: 0.05,
      repetition_penalty: 1.05,
      chat_template_kwargs: { enable_thinking: false },
    });
    for (const flavor of ['generic', 'lm-studio', 'vllm'] as const) {
      expect(sent[flavor]).not.toHaveProperty('timings_per_token');
      expect(sent[flavor]).not.toHaveProperty('cache_prompt');
    }
    expect(sent['llama-cpp']).toMatchObject({ top_k: 20, min_p: 0.05, timings_per_token: true });
  });

  it('reads vLLM’s refusal of an oversized prompt', () => {
    expect(tryParseContextOverflow(fixture('vllm', 'overflow.json'))).toEqual({
      promptTokens: 300_012,
      nCtx: 32_768,
    });
  });

  it('says how to fix a vLLM started without tool calling', async () => {
    const { origin } = await serve({
      '/v1/chat/completions': { status: 400, body: fixture('vllm', 'tool-calling-off.json') },
    });
    const session = await buildModelServerConnection({
      server: server('vllm', origin),
      baseFetch: fetch,
    })
      .provider('m')
      .createSession({ systemMessage: 'x' });
    const err = (await session.sendAndWait('Hello.').catch((e: unknown) => e)) as Error;
    await session.disconnect();
    expect(err.message).toContain('--enable-auto-tool-choice');
    expect((err as Error & { isActionable?: boolean }).isActionable).toBe(true);
  });

  it('recognizes LM Studio by its model owner', () => {
    expect(suggestModelServerFlavor({ ownedBy: ['organization_owner'] })).toBe('lm-studio');
  });
});
