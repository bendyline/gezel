import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlamaCppProvider } from '../llama-cpp/provider.js';
import type { LLMProvider } from '../types.js';
import { LocalEngineRuntime } from './local-engine-runtime.js';

/** Reaches the protected wiring the daemon runs for every llama.cpp provider. */
class WiringRuntime extends LocalEngineRuntime {
  wire(provider: LLMProvider): Promise<void> {
    return this.wireLocalProviderCacheAdapter('llama-cpp', provider, {});
  }
}

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-external-llama-key-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true });
});

describe('a llama-server at llamaCppBaseUrl', () => {
  it('is never sent the daemon’s engine key', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response('[]', { headers: { 'content-type': 'application/json' } });
    });
    const runtime = new WiringRuntime({
      home,
      store: { homePath: home, readConfig: async () => ({}), writeConfig: async () => ({}) },
      catalog: {} as never,
      cacheController: { registerAdapter: () => {} } as never,
    });
    const provider = new LlamaCppProvider({ baseUrl: 'http://192.168.1.20:8080' });
    expect(provider.isExternal).toBe(true);
    await runtime.wire(provider);
    await provider.getCacheAdapter()!.reportUsage();
    expect(seen.map((s) => s.url)).toEqual(['http://192.168.1.20:8080/slots']);
    expect(seen[0]!.auth).toBeNull();
  });
});
