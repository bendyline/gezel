import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import {
  type IncomingMessage,
  type ServerResponse,
  createServer as createHttpServer,
} from 'node:http';
import { type Server, createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SECURITY_PRESETS } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { readServerCertificate } from '@bendyline/gezel-inference/internal/providers/openai-compatible/certificate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatEventBus } from '../../chat/events.js';
import { ChatManager } from '../../chat/manager.js';
import { Store } from '../../fs/store.js';
import { HistoryManager } from '../../history/manager.js';
import { type LoopbackCert, generateLoopbackCert } from '../../http/cert.js';
import { modelServerView } from '../../http/routes/model-servers.js';
import type { MemoryManager } from '../../memory/manager.js';
import { FileSecretStore } from '../../secrets/file-store.js';
import { collectProviderSecretValues } from '../../secrets/registry.js';
import { testModelServer } from './probe.js';
import { ModelServerConfigError, ModelServerRegistry } from './registry.js';

const KEY = 'sk-model-server-test-0123456789';

interface Seen {
  path: string;
  auth: string | undefined;
  body: Record<string, unknown> | null;
}

/** A small OpenAI-compatible server: `/v1/models` and a one-line chat reply. */
function openAiHandler(
  seen: Seen[],
  reply = 'Hello from the model server.',
  models: Array<Record<string, unknown>> = [
    { id: 'lab/qwen3.8:27b', object: 'model', owned_by: 'llamacpp' },
  ],
) {
  return (req: IncomingMessage, res: ServerResponse) => {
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
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: models,
          }),
        );
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply }, finish_reason: 'stop' }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } })}\n\ndata: [DONE]\n\n`,
        );
        return;
      }
      res.writeHead(404);
      res.end('Cannot GET');
    });
  };
}

let home: string;
let store: Store;
let secrets: FileSecretStore;
let registry: ModelServerRegistry;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-model-servers-'));
  store = new Store({ home, history: new HistoryManager(home) });
  await store.ensureLayout();
  secrets = new FileSecretStore(home);
  registry = new ModelServerRegistry({
    store,
    secrets,
    home,
    resolveHost: async (host) =>
      host === 'metadata.test' ? ['169.254.169.254'] : ['192.168.1.20'],
  });
});

afterEach(async () => {
  await registry.shutdown();
  await rm(home, { recursive: true, force: true });
});

describe('ModelServerRegistry', () => {
  it('adds a server with its key in the secret store, never in config', async () => {
    const server = await registry.add({
      name: 'Lab Box',
      baseUrl: '192.168.1.20:1234/v1/',
      apiKey: KEY,
    });
    expect(server).toMatchObject({
      id: 'lab-box',
      baseUrl: 'http://192.168.1.20:1234/v1',
      flavor: 'generic',
    });
    expect(await readFile(join(home, 'config.json'), 'utf8')).not.toContain(KEY);
    expect(await registry.hasKey('lab-box')).toBe(true);
    expect(await collectProviderSecretValues(secrets, store)).toContain(KEY);
  });

  it('changes one per-model setting at a time, so clearing the context size keeps an images choice', async () => {
    await registry.add({
      name: 'Lab',
      baseUrl: 'http://192.168.1.20:1234/v1',
      models: { qwen: { contextWindow: 32768, contextWindowSource: 'person', images: true } },
    });
    await registry.update('lab', {
      models: { qwen: { contextWindow: null, contextWindowSource: null } },
    });
    expect((await registry.get('lab'))?.models).toEqual({ qwen: { images: true } });
    await registry.update('lab', { models: { qwen: { images: null } } });
    expect((await registry.get('lab'))?.models).toBeUndefined();
  });

  it('refuses an address that belongs to the network itself', async () => {
    await expect(
      registry.add({ name: 'Meta', baseUrl: 'http://metadata.test/v1' }),
    ).rejects.toThrow(/instance metadata/);
  });

  it('asks for the key again when the address moves to another server, and forgets the old choices', async () => {
    await registry.add({
      name: 'Lab',
      baseUrl: 'http://192.168.1.20:1234/v1',
      apiKey: KEY,
      restrictPersonalData: false,
    });
    await expect(
      registry.update('lab', { baseUrl: 'http://192.168.1.21:1234/v1' }),
    ).rejects.toThrow(/Enter the API key again/);
    const samePlace = await registry.update('lab', { baseUrl: 'http://192.168.1.20:1234/api/v1' });
    expect(samePlace.restrictPersonalData).toBe(false);
    const moved = await registry.update('lab', {
      baseUrl: 'http://192.168.1.21:1234/v1',
      apiKey: 'sk-other',
    });
    expect(moved.restrictPersonalData).toBeUndefined();
  });

  it('records each change in history, saying what the restriction switch now does', async () => {
    await registry.add({ name: 'Lab', baseUrl: 'http://192.168.1.20:1234/v1' });
    await registry.update('lab', { restrictPersonalData: false });
    await registry.update('lab', { restrictPersonalData: null });
    const events = (await store.historyManager!.listEvents({ limit: 10 })).filter(
      (e) => 'kind' in e && String(e.kind).startsWith('model-server.'),
    );
    const summaries = events.map((e) => ('summary' in e ? e.summary : ''));
    expect(summaries.some((s) => s.includes('may now be sent personal and cloud data'))).toBe(true);
    expect(summaries.some((s) => s.includes('Personal and cloud data is now kept from Lab'))).toBe(
      true,
    );
    expect(JSON.stringify(events)).not.toContain(KEY);
  });

  it('cleans up what named a removed server', async () => {
    await registry.add({ name: 'Lab', baseUrl: 'http://192.168.1.20:1234/v1', apiKey: KEY });
    await store.writeConfig({
      defaultModel: { 'openai-compatible': 'lab/qwen3', 'llama-cpp': 'gemma' },
      modelTuning: { 'lab/qwen3': { sampling: { temperature: 0.2 } }, gemma: {} },
    });
    await registry.remove('lab');
    const config = await store.readConfig();
    expect(config.modelServers).toBeUndefined();
    expect(config.defaultModel).toEqual({ 'llama-cpp': 'gemma' });
    expect(Object.keys(config.modelTuning ?? {})).toEqual(['gemma']);
    expect(await registry.hasKey('lab')).toBe(false);
  });

  it('will not write over a list in config.json it cannot read', async () => {
    const raw = JSON.parse(await readFile(join(home, 'config.json'), 'utf8').catch(() => '{}'));
    raw.modelServers = [{ id: 'Bad Id', name: 'Hand edited', baseUrl: 'http://x/v1' }];
    await writeFile(join(home, 'config.json'), JSON.stringify(raw));
    await expect(
      registry.add({ name: 'Lab', baseUrl: 'http://192.168.1.20:1234/v1' }),
    ).rejects.toThrow(/could not be read/);
    expect(await readFile(join(home, 'config.json'), 'utf8')).toContain('Hand edited');
  });

  it('allows only servers on this computer at the strictest security level', async () => {
    await registry.add({
      name: 'Lab',
      baseUrl: 'http://192.168.1.20:1234/v1',
      restrictPersonalData: false,
    });
    await registry.add({ name: 'Here', baseUrl: 'http://127.0.0.1:1234/v1' });
    await store.writeConfig({
      securityPolicy: { level: 'super-lockdown', ...SECURITY_PRESETS['super-lockdown'] },
    });
    const err = await registry.providerFor('lab/qwen3').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelServerConfigError);
    expect((err as Error).message).toMatch(/only model servers on this computer/);
    await expect(registry.providerFor('here/qwen3')).resolves.toBeDefined();
  });

  it('names a removed server plainly', async () => {
    await expect(registry.providerFor('gone/qwen3')).rejects.toThrow(/no longer set up/);
    await expect(registry.providerFor('qwen3')).rejects.toThrow(/No model server model/);
  });
});

describe('Settings says which settings each model runs with', () => {
  it('names the entry a model borrows by name, and says when there is none', async () => {
    await registry.add({
      name: 'Lab',
      baseUrl: 'http://192.168.1.20:1234/v1',
      models: {
        'Qwen/Qwen3.6-35B-A3B': { contextWindow: 65536, contextWindowSource: 'person' },
        'house-blend-7b': { images: false },
      },
    });
    const server = await registry.get('lab');
    if (!server) throw new Error('server not saved');
    const view = await modelServerView(registry, server, true, new CatalogService());
    expect(view.modelSettingsFrom['Qwen/Qwen3.6-35B-A3B']).toMatchObject({
      catalogId: 'qwen3.6-35b-a3b-q4',
      name: expect.stringContaining('Qwen'),
    });
    expect(view.modelSettingsFrom['house-blend-7b']).toBeNull();
  });
});

describe('Test reads which models take images', () => {
  it('records the models whose listing says they take images', async () => {
    const http = createHttpServer(
      openAiHandler([], undefined, [
        {
          id: 'qwen4-vision',
          object: 'model',
          owned_by: 'llamacpp',
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        },
        {
          id: 'qwen4-text',
          object: 'model',
          owned_by: 'llamacpp',
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        },
      ]),
    );
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    try {
      const baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}/v1`;
      const result = await testModelServer({
        registry,
        server: { id: 'box', name: 'Box', baseUrl, flavor: 'llama-cpp' },
        apiKey: KEY,
        readCertificate: async () => null,
      });
      expect(result.probe.modelIds).toEqual(['qwen4-vision', 'qwen4-text']);
      expect(result.probe.imageModelIds).toEqual(['qwen4-vision']);
    } finally {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});

describe('a chat turn on a model server', () => {
  let server: ReturnType<typeof createHttpServer>;
  let root: string;
  const seen: Seen[] = [];

  beforeAll(async () => {
    server = createHttpServer(openAiHandler(seen));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('runs through ChatManager with Gezel’s own transcript and the key', async () => {
    await registry.add({ name: 'Lab', baseUrl: root, apiKey: KEY });
    await store.createGezel({ name: 'Ada', role: 'Developer' });
    await store.createProject({ name: 'Default' });
    await store.updateGezelSettings('ada', {
      provider: 'openai-compatible',
      model: 'lab/lab/qwen3.8:27b',
    });
    const manager = new ChatManager({
      store,
      events: new ChatEventBus(),
      memory: {
        save: async () => {},
        search: async () => [],
        searchAll: async () => [],
        reindex: async () => 0,
        writeSummary: async () => {},
        getRecent: async () => '',
      } as unknown as MemoryManager,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      catalog: new CatalogService(),
      secrets,
    });
    manager.setModelServers(registry);
    try {
      expect((await manager.listModelsForProvider('openai-compatible')).map((m) => m.id)).toEqual([
        'lab/lab/qwen3.8:27b',
      ]);
      const session = await manager.createSession({ gezelId: 'ada' });
      expect(session.providerName).toBe('openai-compatible');
      const reply = await manager.send(session.id, 'Say hello.');
      expect(reply.content).toContain('Hello from the model server.');
      const chats = seen.filter((s) => s.path === '/v1/chat/completions');
      expect(chats.length).toBeGreaterThan(0);
      expect(chats[0]!.auth).toBe(`Bearer ${KEY}`);
      expect(chats[0]!.body).toMatchObject({ model: 'lab/qwen3.8:27b', stream: true });
      expect(chats[0]!.body).not.toHaveProperty('timings_per_token');
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
    }
  }, 30_000);
});

describe('the restriction switch decides what a session may be shown', () => {
  it('keeps personal data from a server elsewhere until the person allows it', async () => {
    await store.createGezel({ name: 'Ada', role: 'Developer' });
    await store.createProject({ name: 'Default' });
    await registry.add({ name: 'Lab', baseUrl: 'http://192.168.1.20:1234/v1' });
    await registry.add({ name: 'Here', baseUrl: 'http://127.0.0.1:1234/v1' });
    const manager = new ChatManager({
      store,
      events: new ChatEventBus(),
      memory: {} as unknown as MemoryManager,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      catalog: new CatalogService(),
      secrets,
    });
    manager.setModelServers(registry);
    try {
      const answers = async () => {
        const session = await manager.createSession({ gezelId: 'ada' });
        return [
          await manager.sessionRunsOnThisComputer(session.id),
          await manager.gezelRunsOnThisComputer('ada'),
          await manager.gezelRunsOnThisComputer('ada', { nightShift: true }),
        ];
      };
      await store.updateGezelSettings('ada', { provider: 'openai-compatible', model: 'lab/qwen3' });
      expect(await answers()).toEqual([false, false, false]);

      await registry.update('lab', { restrictPersonalData: false });
      expect(await answers()).toEqual([true, true, true]);

      await store.updateGezelSettings('ada', { model: 'here/qwen3' });
      expect(await answers()).toEqual([true, true, true]);
      await registry.update('here', { restrictPersonalData: true });
      expect(await answers()).toEqual([false, false, false]);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
    }
  });
});

describe('Test against a self-signed server', () => {
  let cert: LoopbackCert;
  let other: LoopbackCert;
  let server: Server;
  let root: string;
  const seen: Seen[] = [];

  beforeAll(async () => {
    [cert, other] = await Promise.all([generateLoopbackCert(), generateLoopbackCert()]);
    server = createHttpsServer({ key: cert.keyPem, cert: cert.certPem }, openAiHandler(seen));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    root = `https://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  }, 30_000);

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    seen.length = 0;
  });

  it('shows the certificate and sends nothing until it is confirmed', async () => {
    const draft = { id: 'draft', name: 'Box', baseUrl: root, flavor: 'generic' as const };
    const first = await testModelServer({
      registry,
      server: draft,
      apiKey: KEY,
      readCertificate: readServerCertificate,
    });
    expect(first.needsCertificateConfirmation).toBe(true);
    expect(first.certificate?.trusted).toBe(false);
    expect(seen).toHaveLength(0);

    const confirmed = await testModelServer({
      registry,
      server: draft,
      apiKey: KEY,
      confirmedFingerprint: first.certificate!.fingerprint256,
      readCertificate: readServerCertificate,
    });
    expect(confirmed.probe.stages.map((s) => [s.id, s.ok])).toEqual([
      ['reach', true],
      ['certificate', true],
      ['api-root', true],
      ['key', true],
      ['models', true],
      ['server-type', true],
    ]);
    expect(confirmed.probe.suggestedFlavor).toBe('llama-cpp');
    expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
  });

  it('stores the confirmed certificate, talks through it, and refuses a different one', async () => {
    const shown = await readServerCertificate(root);
    await registry.add({
      name: 'Box',
      baseUrl: root,
      apiKey: KEY,
      confirmCertificate: shown!.fingerprint256,
    });
    const models = await registry.listModelInfos();
    expect(models.map((m) => m.id)).toEqual(['box/lab/qwen3.8:27b']);

    const saved = (await registry.get('box'))!;
    expect(saved.tlsCertificate?.fingerprint256).toBe(shown!.fingerprint256);
    server.setSecureContext({ key: other.keyPem, cert: other.certPem });
    try {
      const swapped = await testModelServer({
        registry,
        server: saved,
        apiKey: KEY,
        readCertificate: readServerCertificate,
      });
      expect(swapped.needsCertificateConfirmation).toBe(true);
      expect(swapped.probe.stages.at(-1)!.detail).toMatch(/different certificate/);
      const fresh = registry.draftConnection(saved, KEY);
      const err = (await fresh
        .listModels(undefined, { fresh: true })
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toMatch(/different certificate/);
    } finally {
      server.setSecureContext({ key: cert.keyPem, cert: cert.certPem });
    }
  });
});
