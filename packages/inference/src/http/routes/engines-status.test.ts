import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enginesRoutes } from './engines.js';

function makeApp(config: Record<string, unknown>) {
  const ctx = {
    home: 'unused',
    store: { readConfig: async () => config },
  } as unknown as Parameters<typeof enginesRoutes>[0];
  const app = new Hono();
  app.route('/api/engines', enginesRoutes(ctx));
  return app;
}

const backendFor = async (config: Record<string, unknown>) => {
  const res = await makeApp(config).request('/api/engines/binaries/status');
  expect(res.status).toBe(200);
  return ((await res.json()) as { llamaBackend?: string }).llamaBackend;
};

describe('native engine status', () => {
  beforeEach(() => {
    vi.stubEnv('GEZEL_LLAMA_SERVER_BIN', undefined);
    vi.stubEnv('GEZEL_LLAMA_SERVER_BACKEND', undefined);
    vi.stubEnv('GEZEL_LLAMA_DETECTED_BACKEND', 'cuda');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('names the pinned llama-server build before the detected one', async () => {
    expect(await backendFor({ llamaCppBackendOverride: 'cpu' })).toBe('cpu');
  });

  it('names the detected build where nothing is pinned', async () => {
    expect(await backendFor({})).toBe('cuda');
    expect(await backendFor({ llamaCppBackendOverride: 'auto' })).toBe('cuda');
  });

  it('names the build in use once there is one', async () => {
    vi.stubEnv('GEZEL_LLAMA_SERVER_BACKEND', 'vulkan');
    expect(await backendFor({ llamaCppBackendOverride: 'cpu' })).toBe('vulkan');
  });
});
