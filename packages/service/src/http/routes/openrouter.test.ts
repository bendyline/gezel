import type { GezelConfig, OpenRouterStatus } from '@bendyline/gezel';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { OpenRouterAccount } from '../../providers/openrouter/account.js';
import { OpenRouterConnection, OpenRouterProvider } from '../../providers/openrouter/provider.js';
import { FAKE_KEY, FakeOpenRouter } from '../../providers/openrouter/testing/fake-openrouter.js';
import { MemorySecretStore } from '../../secrets/memory-store.js';
import type { ServiceContext } from '../context.js';
import { openRouterRoutes } from './openrouter.js';

function setup(initial: Partial<GezelConfig> = {}, opts: { localModels?: string[] } = {}) {
  const fake = new FakeOpenRouter();
  const secrets = new MemorySecretStore();
  let config = initial as GezelConfig;
  const readConfig = async () => config;
  const evictProvider = vi.fn(async () => {});
  const resetClient = vi.fn(async () => {});
  const account = new OpenRouterAccount({ secrets, readConfig, baseFetch: fake.fetch });
  const ctx = {
    home: 'unused',
    secrets,
    openRouterAccount: account,
    store: {
      readConfig,
      writeConfig: async (patch: Partial<GezelConfig>) => {
        config = { ...config, ...patch };
      },
    },
    chat: {
      evictProvider,
      resetClient,
      listModelsForProvider: async () => (opts.localModels ?? []).map((id) => ({ id })),
      getProvider: async () =>
        new OpenRouterProvider(
          new OpenRouterConnection({
            apiKey: FAKE_KEY,
            readPreferences: async () => config.openrouter,
            baseFetch: fake.fetch,
          }),
        ),
    },
  } as unknown as ServiceContext;
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('auth', { appId: 'test', scopes: [c.req.header('x-test-scope') ?? 'ui'] } as never);
    await next();
  });
  app.route('/', openRouterRoutes(ctx));
  const call = async (method: string, path: string, body?: unknown, scope?: string) => {
    const res = await app.request(path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(scope ? { 'x-test-scope': scope } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(text, `${method} ${path}`).not.toContain(FAKE_KEY);
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
  };
  return { fake, secrets, call, evictProvider, resetClient, config: () => config };
}

describe('/api/openrouter', () => {
  it('is for the person’s own app only', async () => {
    const { call } = setup();
    for (const scope of ['session', 'harness', 'openai', 'product', 'cli']) {
      for (const [method, path] of [
        ['GET', '/'],
        ['POST', '/sign-in'],
        ['POST', '/sign-in/complete'],
        ['POST', '/key'],
        ['DELETE', '/key'],
        ['POST', '/start'],
        ['GET', '/audio-models'],
      ] as const) {
        const answer = await call(method, path, method === 'POST' ? {} : undefined, scope);
        expect(answer.status, `${scope} ${method} ${path}`).toBe(403);
      }
    }
  });

  it('signs in, then asks how to start', async () => {
    const { fake, call } = setup();
    const started = await call('POST', '/sign-in', {
      redirectUri: 'http://localhost:51234/callback',
      limitUsd: 10,
    });
    const { code, state } = fake.approve(String(started.body.authorizeUrl));
    const wrong = await call('POST', '/sign-in/complete', {
      signInId: started.body.signInId,
      code,
      state: 'wrong',
    });
    expect(wrong.status).toBe(400);
    const again = await call('POST', '/sign-in', {
      redirectUri: 'http://localhost:51234/callback',
    });
    const approved = fake.approve(String(again.body.authorizeUrl));
    expect(state).not.toBe(approved.state);
    const done = await call('POST', '/sign-in/complete', {
      signInId: again.body.signInId,
      ...approved,
    });
    expect(done.status).toBe(200);
    expect(done.body as unknown as OpenRouterStatus).toMatchObject({
      connected: true,
      needsStart: true,
    });
  });

  it('starts free on a free model, and lets only free models’ companies train', async () => {
    const { call, config, evictProvider } = setup(
      { provider: 'llama-cpp' },
      { localModels: ['x'] },
    );
    await call('POST', '/key', { apiKey: ` ${FAKE_KEY}\n` });
    const { body } = await call('POST', '/start', { start: 'free' });
    expect(body).toMatchObject({
      needsStart: false,
      start: 'free',
      model: 'z-ai/glm-5.3:free',
      madeDefault: false,
    });
    expect(config().openrouter).toMatchObject({ start: 'free', allowTrainingOnFreeModels: true });
    // The working on-device model stays the default.
    expect(config().provider).toBe('llama-cpp');
    expect(evictProvider).toHaveBeenCalledWith('openrouter');
    const credits = await call('POST', '/start', { start: 'credits' });
    expect(credits.body).toMatchObject({ model: 'anthropic/claude-sonnet-5.5' });
    expect(config().openrouter).toMatchObject({ allowTrainingOnFreeModels: false });
  });

  it('becomes the default for someone whose Gezel had no model to answer with', async () => {
    const { call, config, resetClient } = setup({ provider: 'llama-cpp' });
    await call('POST', '/key', { apiKey: FAKE_KEY });
    expect((await call('POST', '/start', { start: 'credits' })).body.madeDefault).toBe(true);
    expect(config().provider).toBe('openrouter');
    expect(resetClient).toHaveBeenCalledTimes(1);
  });

  it('keeps a model the person already chose when it fits the choice', async () => {
    const { call, config } = setup({ defaultModel: { openrouter: 'openai/gpt-6.1-sol' } });
    await call('POST', '/key', { apiKey: FAKE_KEY });
    await call('POST', '/start', { start: 'credits' });
    expect(config().defaultModel?.openrouter).toBe('openai/gpt-6.1-sol');
  });

  it('explains a refused key and keeps nothing', async () => {
    const { call, secrets } = setup();
    const refused = await call('POST', '/key', { apiKey: 'sk-or-v1-wrong' });
    expect(refused).toMatchObject({ status: 400, body: { kind: 'key_refused' } });
    expect((await call('POST', '/start', { start: 'free' })).status).toBe(409);
    expect(await secrets.has({ kind: 'providerCredential', name: 'openrouterApiKey' })).toBe(false);
  });

  it('goes back to the voice and ears on this computer when signed out', async () => {
    const { call, config } = setup({
      speechEngine: 'openrouter',
      transcriptionEngine: 'openrouter',
    });
    await call('POST', '/key', { apiKey: FAKE_KEY });
    expect((await call('GET', '/audio-models')).body).toMatchObject({
      speech: [{ id: 'hexgrad/kokoro-82m' }, {}, {}],
    });
    const { body } = await call('DELETE', '/key');
    expect(body.connected).toBe(false);
    expect(config()).toMatchObject({ speechEngine: 'local', transcriptionEngine: 'local' });
    expect((await call('GET', '/audio-models')).status).toBe(409);
  });
});
