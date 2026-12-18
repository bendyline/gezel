import { describe, expect, it } from 'vitest';
import type { AiPreferences } from '../port/types.js';
import { type KitConnection, type KitSdk, createKitHost } from './kit-host.js';
import type { KitKnowledgeClient, KitKnowledgeContext } from './knowledge.js';

const CATALOG = {
  id: 'science',
  name: 'Science',
  description: 'Science reference',
  version: '2',
  installedVersion: '1',
  enabled: true,
  updateAvailable: true,
  downloadBytes: 1_000,
  documents: 20,
  state: 'installed',
  percent: null,
  message: null,
};

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeKnowledge implements KitKnowledgeClient {
  readonly updates: unknown[] = [];
  stateReads = 0;
  stateImpl: (signal?: AbortSignal) => Promise<{ catalogs: unknown[]; improvement?: unknown }> =
    async () => ({
      catalogs: [{ ...CATALOG, futureField: true }],
      improvement: { downloadBytes: 23_000_000, downloading: false, percent: 0 },
    });
  articleImpl: KitKnowledgeClient['article'] = async (input) => ({
    uri: input.uri,
    catalogId: 'science',
    title: 'Roses',
    text: 'Roses are red.',
    offset: 0,
    nextOffset: null,
    totalCharacters: 14,
  });

  async state(options?: { signal?: AbortSignal }) {
    this.stateReads += 1;
    return (await this.stateImpl(options?.signal)) as Awaited<
      ReturnType<KitKnowledgeClient['state']>
    >;
  }
  async update(action: unknown) {
    this.updates.push(action);
  }
  async retrieve(): Promise<unknown> {
    return { reranked: true, passages: [] };
  }
  async articles() {
    return {
      articles: [
        {
          uri: 'knowledge://bendyline/science/roses',
          catalogId: 'science',
          title: 'Roses',
          description: null,
        },
      ],
    };
  }
  article(
    input: { uri: string; offset?: number; maxCharacters: number },
    options: { signal: AbortSignal },
  ) {
    return (this.articleImpl as NonNullable<KitKnowledgeClient['article']>)(input, options);
  }
}

function connection(knowledge?: KitKnowledgeClient, knowledgeUnavailable?: string): KitConnection {
  return {
    mode: 'hosted',
    models: {
      list: async () => [{ id: 'llama-cpp:qwen', owned_by: 'llama-cpp', locality: 'on-device' }],
      prepare: async () => undefined,
    },
    ...(knowledge ? { knowledge } : {}),
    ...(knowledgeUnavailable ? { knowledgeUnavailable } : {}),
    close: async () => undefined,
  };
}

async function readyHost(live: KitConnection, sdk?: Partial<KitSdk>, knowledge?: boolean) {
  let preferences: AiPreferences = { enabled: true, model: null };
  const contexts: Array<{ messages: unknown; options: unknown }> = [];
  const knowledgeContext: KitKnowledgeContext = async (client, messages, options) => {
    contexts.push({ messages, options });
    return {
      messages: [{ role: 'system', content: 'passages' }, ...messages],
      status: client ? 'used' : 'skipped',
      passages: client
        ? [
            {
              uri: 'knowledge://bendyline/science/roses#p1',
              title: 'Roses',
              catalogId: 'science',
              text: 'Roses are red.',
            },
          ]
        : [],
    };
  };
  const host = createKitHost({
    connector: { connect: async () => live },
    preferences: {
      read: async () => preferences,
      write: async (next) => {
        preferences = next;
      },
    },
    sdk: { knowledgeContext, ...sdk },
    ...(knowledge === undefined ? {} : { knowledge }),
  });
  await host.start();
  await settle();
  expect((await host.status()).kind).toBe('ready');
  return { host, contexts };
}

describe('kit host knowledge', () => {
  it('lists catalogs in the port’s shape, whatever the provider adds', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    const state = await host.knowledge?.state();
    expect(state).toEqual({
      ok: true,
      value: {
        catalogs: [CATALOG],
        improvement: { downloadBytes: 23_000_000, downloading: false },
      },
    });
  });

  it('starts the passage-finding model with a catalog that is put to use, and only then', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    await host.knowledge?.update({ action: 'install', catalogId: 'science' });
    await host.knowledge?.update({ action: 'disable', catalogId: 'science' });
    await host.knowledge?.update({ action: 'enable', catalogId: 'science' });
    await host.knowledge?.update({ action: 'improve' });
    expect(client.updates).toEqual([
      { action: 'install', catalogId: 'science' },
      { action: 'prepare-reranker' },
      { action: 'disable', catalogId: 'science' },
      { action: 'enable', catalogId: 'science' },
      { action: 'prepare-reranker' },
      { action: 'prepare-reranker' },
    ]);
  });

  it('refuses an action or search it cannot bound, before the provider sees it', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    const refused = await host.knowledge?.update({ action: 'prepare-reranker' } as never);
    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(await host.knowledge?.find?.('   ')).toMatchObject({ ok: false });
    expect(client.updates).toEqual([]);
  });

  it('explains a connection without catalogs instead of failing', async () => {
    const reason = 'Knowledge catalogs need a connected AI app.';
    const { host } = await readyHost(connection(undefined, reason));
    expect(await host.knowledge?.state()).toEqual({
      ok: false,
      error: { code: 'unsupported', message: reason },
    });
    // A turn simply gets no passages and no articles.
    expect(await host.knowledge?.find?.('roses')).toEqual({ ok: true, value: null });
    expect(await host.knowledge?.search?.('roses')).toEqual({ ok: true, value: null });
  });

  it('shares one catalog read among callers that ask at once', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    const reads = await Promise.all([host.knowledge?.state(), host.knowledge?.state()]);
    expect(reads[0]).toEqual(reads[1]);
    expect(client.stateReads).toBe(1);
  });

  it('finds passages numbered for citing, each source named', async () => {
    const client = new FakeKnowledge();
    const { host, contexts } = await readyHost(connection(client));
    const found = await host.knowledge?.find?.('red roses');
    expect(found).toEqual({
      ok: true,
      value: {
        outcome: 'used',
        sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
        evidence: [
          {
            title: 'Roses',
            catalogId: 'science',
            text: 'Roses are red.',
            uri: 'knowledge://bendyline/science/roses#p1',
          },
        ],
      },
    });
    expect(contexts[0]?.options).toMatchObject({ query: 'red roses', citations: 'numbered' });
  });

  it('lists articles with their catalog’s name and reads a page within its bound', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    expect(await host.knowledge?.search?.('roses')).toEqual({
      ok: true,
      value: [
        {
          uri: 'knowledge://bendyline/science/roses',
          catalogId: 'science',
          catalogName: 'Science',
          title: 'Roses',
          description: null,
        },
      ],
    });
    const request = { uri: 'knowledge://bendyline/science/roses', maxCharacters: 100 };
    expect(await host.knowledge?.read?.(request)).toMatchObject({ ok: true });
    // A page longer than asked for is the provider's bug, not the person's text.
    expect(await host.knowledge?.read?.({ ...request, maxCharacters: 5 })).toMatchObject({
      ok: false,
      error: { code: 'unknown' },
    });
  });

  it('cancels what one caller still waits on, and leaves the others', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    let release: () => void = () => undefined;
    client.stateImpl = (signal) =>
      new Promise((resolve, reject) => {
        release = () => resolve({ catalogs: [] });
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    const closing = host.knowledgeFor('renderer:1')?.state();
    const staying = host.knowledgeFor('renderer:2')?.state();
    host.release('renderer:1');
    expect(await closing).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    release();
    expect(await staying).toEqual({ ok: true, value: { catalogs: [], improvement: null } });
  });

  it('answers not connected while AI is off, and omits knowledge when the app has none', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    await host.setPreferences({ enabled: false });
    expect(await host.knowledge?.state()).toMatchObject({
      ok: false,
      error: { code: 'provider-unavailable' },
    });
    expect(client.stateReads).toBe(0);
    const { host: none } = await readyHost(connection(client), undefined, false);
    expect(none.knowledge).toBeUndefined();
    expect('knowledge' in none).toBe(false);
  });
});

describe('kit host knowledge: what DocBlocks pinned', () => {
  it('runs a catalog action while a state read is pending', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    let release: () => void = () => undefined;
    client.stateImpl = () =>
      new Promise((resolve) => {
        release = () => resolve({ catalogs: [] });
      });
    const reading = host.knowledge?.state();
    expect(await host.knowledge?.update({ action: 'disable', catalogId: 'science' })).toEqual({
      ok: true,
      value: null,
    });
    release();
    expect(await reading).toMatchObject({ ok: true });
  });

  it('drops an answer that arrives after AI was switched off', async () => {
    const client = new FakeKnowledge();
    const { host } = await readyHost(connection(client));
    let release: () => void = () => undefined;
    client.stateImpl = () =>
      new Promise((resolve) => {
        release = () => resolve({ catalogs: [CATALOG] });
      });
    const reading = host.knowledge?.state();
    await host.setPreferences({ enabled: false });
    release();
    expect(await reading).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });
});

describe('kit host knowledge in requests: what DocBlocks pinned', () => {
  const app = (bodies: unknown[]) => ({
    async chat(request: object) {
      bodies.push(request);
      return (async function* () {
        yield {
          model: 'llama-cpp:qwen',
          choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
        };
      })();
    },
  });
  const ask = (host: Awaited<ReturnType<typeof readyHost>>['host'], extra: object = {}) => {
    const events: unknown[] = [];
    return host
      .chat(
        { messages: [{ role: 'user', content: 'Roses?' }], purpose: 'chat', ...extra },
        (event) => events.push(event),
      )
      .done.then(() => events);
  };

  it('reads catalog names once per interval, and again after a catalog changes', async () => {
    const client = new FakeKnowledge();
    const bodies: unknown[] = [];
    const { host } = await readyHost({ ...connection(client), app: app(bodies) });
    await ask(host);
    await ask(host);
    expect(client.stateReads).toBe(1);
    await host.knowledge?.update({ action: 'disable', catalogId: 'science' });
    await ask(host);
    expect(client.stateReads).toBe(2);
  });

  it('still reports what was cited when catalog names cannot be read', async () => {
    const client = new FakeKnowledge();
    client.stateImpl = async () => {
      throw new Error('state is down');
    };
    const { host } = await readyHost({ ...connection(client), app: app([]) });
    const events = await ask(host);
    expect(events[0]).toEqual({
      kind: 'knowledge',
      knowledge: expect.objectContaining({
        outcome: 'used',
        sources: [{ catalogId: 'science', name: 'science', titles: ['Roses'] }],
      }),
    });
  });

  it('says nothing about knowledge when no catalog is enabled and nothing was found', async () => {
    const client = new FakeKnowledge();
    client.stateImpl = async () => ({ catalogs: [{ ...CATALOG, enabled: false }] });
    const { host } = await readyHost(
      { ...connection(client), app: app([]) },
      {
        knowledgeContext: async (_client, messages) => ({ messages, status: 'none', passages: [] }),
      },
    );
    const events = (await ask(host)) as Array<{ kind: string }>;
    expect(events.map((event) => event.kind)).toEqual(['delta', 'done']);
  });

  it('numbers passages for citing only when the caller checks citations', async () => {
    const client = new FakeKnowledge();
    const { host, contexts } = await readyHost({ ...connection(client), app: app([]) });
    await ask(host);
    await ask(host, { knowledgeCitations: true });
    expect(contexts[0]?.options).not.toHaveProperty('citations');
    expect(contexts[1]?.options).toMatchObject({ citations: 'numbered' });
  });

  it('searches for what the person asked rather than the templated prompt', async () => {
    const client = new FakeKnowledge();
    const { host, contexts } = await readyHost({ ...connection(client), app: app([]) });
    await ask(host, { knowledgeQuery: 'roses in winter' });
    expect(contexts[0]?.options).toMatchObject({ query: 'roses in winter' });
  });

  it('offers the app’s own passages as candidates, named as the app names them', async () => {
    const client = new FakeKnowledge();
    const passage = {
      uri: 'knowledge://local/workspace/garden.md#line=1-3',
      title: 'Garden',
      text: 'The roses are red.',
    };
    const knowledgeContext: KitKnowledgeContext = async (_client, messages, options) => ({
      messages,
      status: 'used',
      passages: (options.candidates ?? []).map((candidate) => ({
        ...candidate,
        catalogId: 'ws-1',
      })),
    });
    const { host } = await readyHost({ ...connection(client), app: app([]) }, { knowledgeContext });
    const events = await ask(host, { workspacePassages: [passage] });
    expect(events[0]).toEqual({
      kind: 'knowledge',
      knowledge: {
        outcome: 'used',
        sources: [{ catalogId: 'workspace', name: 'This workspace', titles: ['Garden'] }],
        evidence: [
          { title: 'Garden', catalogId: 'workspace', text: 'The roses are red.', uri: passage.uri },
        ],
      },
    });
  });

  it('grounds a request in the app’s own passages where the connection offers no catalogs', async () => {
    const offered: Array<readonly unknown[] | undefined> = [];
    const knowledgeContext: KitKnowledgeContext = async (client, messages, options) => {
      offered.push(options.candidates);
      expect(client).toBeNull();
      return { messages, status: 'skipped', passages: [] };
    };
    const { host } = await readyHost(
      { ...connection(undefined, 'No catalogs here.'), app: app([]) },
      { knowledgeContext },
    );
    const passage = { uri: 'knowledge://local/workspace/a.md#line=1', title: 'A', text: 'x' };
    await ask(host, { workspacePassages: [passage] });
    expect(offered).toEqual([[passage]]);
  });
});

describe('kit host catalog changes: what DocBlocks pinned', () => {
  it('keeps a catalog change when the relevance model download is refused', async () => {
    const client = new FakeKnowledge();
    client.update = async (action: unknown) => {
      client.updates.push(action);
      if ((action as { action: string }).action === 'prepare-reranker') throw new Error('offline');
    };
    const { host } = await readyHost(connection(client));
    expect(await host.knowledge?.update({ action: 'install', catalogId: 'science' })).toEqual({
      ok: true,
      value: null,
    });
  });

  it('does not ask for the relevance model when the catalog change itself fails', async () => {
    const client = new FakeKnowledge();
    client.update = async (action: unknown) => {
      client.updates.push(action);
      throw Object.assign(new Error('no such catalog'), { code: 'catalog_not_found' });
    };
    const { host } = await readyHost(connection(client));
    expect(await host.knowledge?.update({ action: 'enable', catalogId: 'science' })).toMatchObject({
      ok: false,
    });
    expect(client.updates).toEqual([{ action: 'enable', catalogId: 'science' }]);
  });
});
