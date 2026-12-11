import { describe, expect, it } from 'vitest';
import { classifyModelTier } from './model-profile/local-model-tier.js';
import {
  isLoopbackAddress,
  joinModelServerModelId,
  modelServerCatalogLookupId,
  modelServerIdFromName,
  modelServerIsOnThisComputer,
  modelServerRestrictsPersonalData,
  normalizeModelServerBaseUrl,
  sameModelServerOrigin,
  splitModelServerModelId,
} from './model-servers.js';
import { GezelConfigSchema } from './schemas/api.js';
import { isLocalProvider, usesLocalTurnLoop } from './schemas/gezel.js';
import { ModelServerSchema } from './schemas/model-servers.js';

describe('model server model ids', () => {
  it('splits on the first slash and keeps the server’s own id verbatim', () => {
    expect(splitModelServerModelId('ghost/ghost-local/qwen3.8:27b')).toEqual({
      serverId: 'ghost',
      modelId: 'ghost-local/qwen3.8:27b',
    });
    expect(splitModelServerModelId('lab-box/Qwen/Qwen3-30B-A3B')).toEqual({
      serverId: 'lab-box',
      modelId: 'Qwen/Qwen3-30B-A3B',
    });
    expect(joinModelServerModelId('ghost', 'ghost-local/inkling-2:mini')).toBe(
      'ghost/ghost-local/inkling-2:mini',
    );
  });

  it('names no server for an id without one', () => {
    for (const id of [undefined, '', 'qwen3', '/qwen3', 'ghost/', 'Ghost Box/qwen3']) {
      expect(splitModelServerModelId(id)).toBeNull();
    }
  });

  it('matches the catalog on the text after the last slash', () => {
    expect(modelServerCatalogLookupId('ghost-local/qwen3.8:27b')).toBe('qwen3.8:27b');
    expect(modelServerCatalogLookupId('qwen3.8-27b')).toBe('qwen3.8-27b');
  });

  it('makes a unique id from a name', () => {
    expect(modelServerIdFromName('Ghost Core', [])).toBe('ghost-core');
    expect(modelServerIdFromName('Ghost Core', ['ghost-core'])).toBe('ghost-core-2');
    expect(modelServerIdFromName('Café LM Studio!', [])).toBe('cafe-lm-studio');
    expect(modelServerIdFromName('???', [])).toBe('server');
  });
});

describe('model server addresses', () => {
  it('keeps the path the server puts its API under and drops the rest', () => {
    expect(normalizeModelServerBaseUrl('https://box.local:3748/v1/openai/')).toBe(
      'https://box.local:3748/v1/openai',
    );
    expect(normalizeModelServerBaseUrl('192.168.1.20:1234/v1?x=1#y')).toBe(
      'http://192.168.1.20:1234/v1',
    );
  });

  it('refuses credentials in the address and other schemes', () => {
    expect(() => normalizeModelServerBaseUrl('https://user:pw@box.local/v1')).toThrow(/API key/);
    expect(() => normalizeModelServerBaseUrl('ftp://box.local/v1')).toThrow(/http/);
  });

  it('compares origins, not paths', () => {
    expect(
      sameModelServerOrigin('https://box.local:3748/v1/openai', 'https://box.local:3748/v1'),
    ).toBe(true);
    expect(sameModelServerOrigin('https://box.local:3748/v1', 'https://box.local:3749/v1')).toBe(
      false,
    );
    expect(sameModelServerOrigin('http://box.local/v1', 'https://box.local/v1')).toBe(false);
  });

  it('knows which addresses are this computer', () => {
    for (const a of ['http://localhost:1234/v1', 'http://127.0.0.1:8080', 'http://[::1]:1234/v1']) {
      expect(isLoopbackAddress(a)).toBe(true);
    }
    for (const a of ['http://192.168.7.188:1234/v1', 'https://box.local/v1', '', 'not a url']) {
      expect(isLoopbackAddress(a)).toBe(false);
    }
  });
});

describe('restricting personal data', () => {
  it('follows the address until the person chooses', () => {
    expect(modelServerRestrictsPersonalData({ baseUrl: 'http://localhost:1234/v1' })).toBe(false);
    expect(modelServerRestrictsPersonalData({ baseUrl: 'https://box.local:3748/v1' })).toBe(true);
    expect(
      modelServerRestrictsPersonalData({
        baseUrl: 'https://box.local:3748/v1',
        restrictPersonalData: false,
      }),
    ).toBe(false);
    expect(
      modelServerRestrictsPersonalData({
        baseUrl: 'http://localhost:1234/v1',
        restrictPersonalData: true,
      }),
    ).toBe(true);
  });

  it('restricts a server it cannot read', () => {
    expect(modelServerRestrictsPersonalData(undefined)).toBe(true);
    expect(modelServerRestrictsPersonalData({ baseUrl: 'not a url' })).toBe(true);
  });

  it('lets only a server on this computer count as here, whatever the switch says', () => {
    expect(modelServerIsOnThisComputer({ baseUrl: 'http://127.0.0.1:1234/v1' })).toBe(true);
    expect(modelServerIsOnThisComputer({ baseUrl: 'https://box.local/v1' })).toBe(false);
  });
});

describe('the openai-compatible provider', () => {
  it('runs Gezel’s own turn loop but is not a local provider', () => {
    expect(isLocalProvider('openai-compatible')).toBe(false);
    expect(usesLocalTurnLoop('openai-compatible')).toBe(true);
    expect(usesLocalTurnLoop('openai')).toBe(false);
    expect(usesLocalTurnLoop('llama-cpp')).toBe(true);
  });

  it('sizes a model by its id, and calls an unsized one small rather than tiny', () => {
    const tier = (modelId: string, parameterSize?: string) =>
      classifyModelTier({ providerName: 'openai-compatible', modelId, parameterSize });
    expect(tier('ghost/ghost-local/qwen3.8:27b')).toBe('medium');
    expect(tier('ghost/ghost-local/inkling-2:mini')).toBe('small');
    expect(tier('ghost/ghost-local/inkling-2:mini', '3B')).toBe('tiny');
    expect(tier('lab/Qwen/Qwen3-235B-A22B')).toBe('large');
    expect(classifyModelTier({ providerName: 'llama-cpp', modelId: 'mystery' })).toBe('tiny');
  });
});

describe('model server config', () => {
  const server = {
    id: 'ghost-core',
    name: 'Ghost Core',
    baseUrl: 'https://box.local:3748/v1/openai',
    flavor: 'llama-cpp',
  };

  it('reads an unknown flavor as generic and drops broken optional fields', () => {
    const parsed = ModelServerSchema.parse({
      ...server,
      flavor: 'some-future-server',
      concurrency: 'lots',
      models: { 'a/b': { contextWindow: -1, parameterSize: '27B' } },
    });
    expect(parsed.flavor).toBe('generic');
    expect(parsed.concurrency).toBeUndefined();
    expect(parsed.models?.['a/b']).toEqual({ parameterSize: '27B' });
  });

  it('reads a list with a broken server as unset instead of failing the config', () => {
    const config = GezelConfigSchema.parse({
      modelServers: [server, { ...server, id: 'Not A Slug' }],
    });
    expect(config.modelServers).toBeUndefined();
    expect(GezelConfigSchema.parse({ modelServers: [server] }).modelServers).toHaveLength(1);
  });
});
