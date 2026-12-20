import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockProvider } from '../providers/mock.js';
import type { ServiceContext } from './context.js';
import {
  PI_BRIDGE_MARKER_HEADER,
  buildPiBridgeApp,
  createPiBridgeController,
} from './pi-bridge.js';

function context(
  opts: {
    enabled?: boolean;
    provider?: MockProvider;
    beginExternalConversation?: (...args: unknown[]) => Promise<unknown>;
  } = {},
): ServiceContext {
  const records = new Map([
    [
      'openai-token',
      {
        appId: 'pi-test',
        appName: 'pi test',
        scopes: ['openai'],
        token: 'openai-token',
        createdAt: 1,
        lastUsedAt: 0,
      },
    ],
    [
      'cli-token',
      {
        appId: 'cli-test',
        appName: 'CLI test',
        scopes: ['cli'],
        token: 'cli-token',
        createdAt: 1,
        lastUsedAt: 0,
      },
    ],
  ]);
  const openaiEndpoints = opts.enabled === false ? { enabled: false } : {};
  return {
    tokenStore: {
      lookup: (token: string) => records.get(token) ?? null,
      touch: () => undefined,
    },
    store: {
      readConfig: async () => ({ openaiEndpoints }),
      listGezels: async () => [{ id: 'sipho', name: 'Sipho' }],
      getGezel: async (id: string) =>
        id === 'sipho'
          ? {
              id: 'sipho',
              name: 'Sipho',
              about: 'You are Sipho.',
              parsed: { frontmatter: {} },
            }
          : null,
    },
    catalog: {
      list: async () => [],
    },
    // `/v1/models` lists downloaded and downloading models beside what each
    // provider reports.
    ensureModel: {
      installed: async () => [],
      downloads: async () => [],
    },
    chat: {
      listModelsForProvider: async () => [],
      getProviderForModel: async () => opts.provider!,
      providerForGezel: async () => 'copilot',
      resolveModelSessionDefaults: async () => null,
      recordExternalUsage: () => undefined,
      ...(opts.beginExternalConversation
        ? { beginExternalConversation: opts.beginExternalConversation }
        : {}),
    },
    history: { log: async () => undefined },
  } as unknown as ServiceContext;
}

function auth(token = 'openai-token'): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

const controllers: Array<{ stop: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.stop()));
});

describe('buildPiBridgeApp', () => {
  it('exposes authenticated chat completions and nothing under /api', async () => {
    const app = buildPiBridgeApp(context());

    const noToken = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(noToken.status).toBe(401);
    await expect(noToken.json()).resolves.toMatchObject({
      error: { code: 'invalid_api_key' },
    });

    const wrongScope = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth('cli-token'), 'content-type': 'application/json' },
      body: '{',
    });
    expect(wrongScope.status).toBe(403);
    await expect(wrongScope.json()).resolves.toMatchObject({
      error: { code: 'missing_scope:openai' },
    });

    // Invalid JSON reaches the real chat route after auth — cheap proof of
    // route wiring that does not initialize a provider.
    const authorized = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: '{',
    });
    expect(authorized.status).toBe(400);

    // The whole point of assembling this app separately: product surface is
    // absent by construction, not filtered.
    for (const path of ['/api/config', '/api/gezels', '/v1/apps', '/v1/responses']) {
      const response = await app.request(`http://127.0.0.1${path}`, { headers: auth() });
      expect(response.status, path).toBe(404);
    }
  });

  it('serves the OpenAI model listing shape, authenticated', async () => {
    const app = buildPiBridgeApp(context());

    expect((await app.request('http://127.0.0.1/v1/models')).status).toBe(401);

    const listed = await app.request('http://127.0.0.1/v1/models', { headers: auth() });
    expect(listed.status).toBe(200);
    // Codex's bridge answers `{ models: [...] }`; pi reads its roster
    // from the managed config and expects the ordinary OpenAI envelope here.
    await expect(listed.json()).resolves.toMatchObject({ object: 'list' });
  });

  it('streams the provider reasoning channel as pi thinking deltas', async () => {
    const provider = new MockProvider();
    provider.scriptReasoning('Checking ', 'the files.');
    provider.script('The files look good.');
    const app = buildPiBridgeApp(context({ provider }));

    const response = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'copilot:mock-reasoning',
        messages: [{ role: 'user', content: 'Inspect the files' }],
        stream: true,
      }),
    });

    expect(response.status).toBe(200);
    const chunks = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
      .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);
    const deltas = chunks.flatMap((chunk) => {
      const choices = chunk.choices as Array<{ delta?: Record<string, unknown> }> | undefined;
      return choices?.map((choice) => choice.delta ?? {}) ?? [];
    });

    expect(deltas.map((delta) => delta.reasoning_content ?? '').join('')).toBe(
      'Checking the files.',
    );
    expect(deltas.map((delta) => delta.content ?? '').join('')).toBe('The files look good.');
  });

  it('sends SSE comment keepalives while a pi model is silent', async () => {
    const provider = new MockProvider();
    provider.scriptSendDelay(30);
    provider.script('Eventually visible.');
    const app = buildPiBridgeApp(context({ provider }), { keepaliveIntervalMs: 5 });

    const response = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'copilot:mock-fast',
        messages: [{ role: 'user', content: 'Take your time' }],
        stream: true,
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(': keepalive\n\n');
    const visible = body
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice('data: '.length)))
      .map((chunk) => chunk.choices?.[0]?.delta?.content ?? '')
      .join('');
    expect(visible).toBe('Eventually visible.');
    expect(body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('forwards Pi session affinity and working-directory hints to the mirror', async () => {
    const provider = new MockProvider();
    provider.script('Mirrored reply.');
    const finish = vi.fn(async () => undefined);
    const beginExternalConversation = vi.fn(async () => ({
      sessionId: 'external-pi-test',
      projectId: 'default',
      onContentDelta: vi.fn(),
      onReasoningDelta: vi.fn(),
      onToolArgsDelta: vi.fn(),
      finish,
      fail: vi.fn(async () => undefined),
    }));
    const app = buildPiBridgeApp(context({ provider, beginExternalConversation }));

    const response = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: {
        ...auth(),
        'content-type': 'application/json',
        'x-session-affinity': 'pi-session-42',
        'x-gezel-working-directory': '/work/racing-game',
      },
      body: JSON.stringify({
        model: 'gezel:sipho',
        messages: [{ role: 'user', content: 'Build a racing game' }],
      }),
    });

    expect(response.status).toBe(200);
    expect(beginExternalConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'pi',
        sourceName: 'Pi',
        externalConversationId: 'pi-session-42',
        workingDirectory: '/work/racing-game',
        gezelId: 'sipho',
        messages: [{ role: 'user', content: 'Build a racing game' }],
      }),
    );
    expect(finish).toHaveBeenCalledWith({ content: 'Mirrored reply.', finishReason: 'stop' });
  });

  it('applies the Integrations master switch before inference', async () => {
    const app = buildPiBridgeApp(context({ enabled: false }));

    const response = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: '{}',
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'openai_endpoints_disabled' },
    });
  });

  it('adds security/ownership headers, rejects rebound hosts, and does not enable CORS', async () => {
    const app = buildPiBridgeApp(context());

    const forbidden = await app.request('http://127.0.0.1/v1/chat/completions', {
      method: 'POST',
      headers: { host: 'evil.example', ...auth() },
    });

    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get(PI_BRIDGE_MARKER_HEADER)).toBe('1');
    expect(forbidden.headers.get('x-content-type-options')).toBe('nosniff');
    expect(forbidden.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('createPiBridgeController', () => {
  it('binds loopback, reports its origin, and stops idempotently', async () => {
    const app = buildPiBridgeApp(context());
    const controller = createPiBridgeController({
      fetch: () => app.fetch.bind(app),
      port: 0,
    });
    controllers.push(controller);

    expect(controller.status().listening).toBe(false);
    expect(controller.baseUrl()).toBeNull();

    const started = await controller.start();
    expect(started.listening).toBe(true);
    expect(controller.baseUrl()).toBe(`http://127.0.0.1:${started.port}`);

    const response = await fetch(`${controller.baseUrl()}/v1/models`, {
      headers: auth(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get(PI_BRIDGE_MARKER_HEADER)).toBe('1');

    await controller.stop();
    await controller.stop();
    expect(controller.status().listening).toBe(false);
  });

  it('rejects an out-of-range port', () => {
    expect(() =>
      createPiBridgeController({ fetch: () => () => new Response(), port: 70_000 }),
    ).toThrow(/Invalid pi bridge port/);
  });
});
