import { mkdtemp, rm } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelServerFlavor } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../fs/store.js';
import { FileSecretStore } from '../../secrets/file-store.js';
import { findContextSize, tryShortReply } from './probe.js';
import { ModelServerRegistry } from './registry.js';

type Behavior = 'native-tool' | 'text-tool' | 'refuse-oversized' | 'accept-oversized';

const sse = (chunks: unknown[]) =>
  `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;

function chatReply(behavior: Behavior, body: Record<string, unknown>) {
  const oversized = body.max_tokens === 1;
  if (oversized && behavior === 'refuse-oversized') {
    return {
      status: 400,
      body: JSON.stringify({
        error: {
          message:
            'request (300004 tokens) exceeds the available context size (131072 tokens), try increasing it',
          type: 'exceed_context_size_error',
          code: 'upstream_error',
        },
      }),
    };
  }
  if (oversized)
    return { status: 200, body: sse([{ choices: [{ index: 0, delta: { content: 'x' } }] }]) };
  const fingerprint = { system_fingerprint: 'b12973-59b716523' };
  const call =
    behavior === 'native-tool'
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'c1',
              type: 'function',
              function: { name: 'get_time', arguments: '{}' },
            },
          ],
        }
      : { content: '{"name":"get_time","arguments":{}}' };
  return {
    status: 200,
    body: sse([
      { ...fingerprint, choices: [{ index: 0, delta: { reasoning_content: 'Call it.' } }] },
      { ...fingerprint, choices: [{ index: 0, delta: call, finish_reason: 'tool_calls' }] },
      {
        ...fingerprint,
        choices: [],
        usage: {
          prompt_tokens: 40,
          completion_tokens: 9,
          prompt_tokens_details: { cached_tokens: 0 },
        },
        timings: { predicted_per_second: 50 },
      },
    ]),
  };
}

let home: string;
let registry: ModelServerRegistry;
let server: Server;
let behavior: Behavior;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-probe-pressed-'));
  const store = new Store({ home });
  await store.ensureLayout();
  registry = new ModelServerRegistry({ store, secrets: new FileSecretStore(home), home });
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const reply = chatReply(behavior, JSON.parse(raw || '{}'));
      res.writeHead(reply.status, {
        'content-type': reply.status === 200 ? 'text/event-stream' : 'application/json',
      });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await registry.shutdown();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(home, { recursive: true, force: true });
});

async function connection(flavor: ModelServerFlavor) {
  const port = (server.address() as AddressInfo).port;
  const saved = await registry.add({
    name: `Box ${flavor}`,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    flavor,
  });
  return registry.connectionFor(saved);
}

describe('Test: a short reply', () => {
  it('reports a native tool call, its reasoning field and token counts', async () => {
    behavior = 'native-tool';
    const result = await tryShortReply({ connection: await connection('generic'), modelId: 'm' });
    expect(result.stage.ok).toBe(true);
    expect(result.stage.detail).toMatch(/called the tool through tool calling/);
    expect(result.stage.detail).toMatch(/reasoning_content/);
    expect(result.stage.detail).toMatch(/including reused prompt tokens/);
    expect(result.firstTokenSeconds).toBeGreaterThanOrEqual(0);
    expect(result.suggestedFlavor).toBe('llama-cpp');
  });

  it('notices a tool call written as text', async () => {
    behavior = 'text-tool';
    const result = await tryShortReply({ connection: await connection('generic'), modelId: 'm' });
    expect(result.stage.detail).toMatch(/wrote the tool call as text/);
  });

  it('is recorded beside the stored Test result', async () => {
    behavior = 'native-tool';
    const conn = await connection('generic');
    const result = await tryShortReply({ connection: conn, modelId: 'm' });
    await registry.recordPressedStage(conn.server.id, result.stage, {
      firstTokenSeconds: result.firstTokenSeconds!,
    });
    const probe = (await registry.get(conn.server.id))?.probe;
    expect(probe?.stages.map((s) => s.id)).toEqual(['turn']);
    expect(probe?.firstTokenSeconds).toBe(result.firstTokenSeconds);
  });
});

describe('Test: finding the context size', () => {
  it('reads the window from a server that refuses an oversized prompt', async () => {
    behavior = 'refuse-oversized';
    const result = await findContextSize({
      connection: await connection('llama-cpp'),
      modelId: 'm',
    });
    expect(result).toMatchObject({ contextWindow: 131_072, stage: { ok: true } });
  });

  it('stops at once when the server starts on it instead', async () => {
    behavior = 'accept-oversized';
    const result = await findContextSize({
      connection: await connection('llama-cpp'),
      modelId: 'm',
    });
    expect(result.contextWindow).toBeUndefined();
    expect(result.stage.detail).toMatch(/at least that large/);
  });

  it('is not offered for a server type that may trim or bill the prompt', async () => {
    behavior = 'refuse-oversized';
    const result = await findContextSize({ connection: await connection('generic'), modelId: 'm' });
    expect(result.contextWindow).toBeUndefined();
    expect(result.stage.detail).toMatch(/offered only for server types/);
  });
});
