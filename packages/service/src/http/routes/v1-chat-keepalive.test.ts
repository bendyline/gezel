import {
  V1_STREAM_KEEPALIVE_INTERVAL_MS,
  v1ChatRoutes,
} from '@bendyline/gezel-inference/internal/http/routes/v1-chat';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockProvider } from '../../providers/mock.js';
import type { ServiceContext } from '../context.js';
import { mountAuthenticatedRoute } from '../local-bridge.js';

function context(provider: MockProvider): ServiceContext {
  const record = {
    appId: 'desktop-client',
    appName: 'Desktop client',
    scopes: ['openai'],
    token: 'openai-token',
    createdAt: 1,
    lastUsedAt: 0,
  };
  return {
    tokenStore: {
      lookup: (token: string) => (token === record.token ? record : null),
      touch: () => undefined,
    },
    store: {
      readConfig: async () => ({ openaiEndpoints: {} }),
      listGezels: async () => [],
      getGezel: async () => null,
    },
    catalog: { list: async () => [] },
    chat: {
      listModelsForProvider: async () => [],
      getProviderForModel: async () => provider,
      providerForGezel: async () => 'copilot',
      resolveModelSessionDefaults: async () => null,
      recordExternalUsage: () => undefined,
    },
    history: { log: async () => undefined },
  } as unknown as ServiceContext;
}

function app(provider: MockProvider, keepaliveIntervalMs?: number): Hono {
  const ctx = context(provider);
  const hono = new Hono();
  mountAuthenticatedRoute(hono, '/v1/chat', ctx);
  hono.route(
    '/v1/chat',
    v1ChatRoutes(ctx, keepaliveIntervalMs === undefined ? {} : { keepaliveIntervalMs }),
  );
  return hono;
}

/** A streamed reply whose model stays silent past one keepalive interval. */
async function silentStream(hono: Hono): Promise<string> {
  const response = await hono.request('http://127.0.0.1/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer openai-token', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'copilot:mock-fast',
      messages: [{ role: 'user', content: 'Think it over' }],
      stream: true,
    }),
  });
  expect(response.status).toBe(200);
  const body = response.text();
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.advanceTimersByTime(V1_STREAM_KEEPALIVE_INTERVAL_MS + 1);
  return body;
}

/** The reply text, joined from the stream's content deltas. */
function replyText(body: string): string {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)).choices[0]?.delta?.content ?? '')
    .join('');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('/v1/chat/completions keepalives', () => {
  it('keeps a silent stream alive by default, so a thinking model outlasts a client idle timeout', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const provider = new MockProvider();
    provider.scriptSendDelay(300);
    provider.script('Eventually visible.');

    const body = await silentStream(app(provider));

    expect(body).toContain(': keepalive\n\n');
    expect(replyText(body)).toBe('Eventually visible.');
    expect(body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('sends none when a mount turns keepalives off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const provider = new MockProvider();
    provider.scriptSendDelay(300);
    provider.script('Eventually visible.');

    const body = await silentStream(app(provider, 0));

    expect(body).not.toContain(': keepalive');
    expect(replyText(body)).toBe('Eventually visible.');
  });
});
