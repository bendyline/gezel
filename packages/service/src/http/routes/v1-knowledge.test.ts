import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v1KnowledgeRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-knowledge';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { bearerAuth, requireScope } from '../auth.js';
import type { ServiceContext } from '../context.js';
import { createTokenStore } from '../token-store.js';

const catalog = {
  ref: { catalogId: 'science', version: '1' },
  enabled: true,
  mounted: true,
  source: 'gilde',
  updateAvailable: false,
};
const handboek = {
  ref: { catalogId: 'handboek', version: '1' },
  enabled: true,
  mounted: true,
  source: 'bundled',
  updateAvailable: false,
};
function fixture(installed: readonly object[] = [catalog]) {
  const score = vi.fn(async () => ({ status: 'scored', scores: [0.2, 0.9] }));
  const search = vi.fn(async () => [
    { uri: 'knowledge://pub/science/a' },
    { uri: 'knowledge://pub/science/b' },
  ]);
  const install = vi.fn(() => ({ jobId: 'science' }));
  const remove = vi.fn(async () => true);
  const setEnabled = vi.fn(async () => true);
  const status = vi.fn(async () => ({
    status: 'ready',
    models: [{ id: 'reranker', installed: true, approxBytes: 300_000_000 }],
    modelId: 'reranker',
  }));
  const forSurface = vi.fn(async () => ({
    model: { id: 'reranker' },
    thresholds: null,
  }));
  const ctx = {
    knowledge: {
      list: async () => installed,
      available: async () => [
        {
          id: 'science',
          name: 'Science',
          description: 'Reference',
          version: '2',
          archiveBytes: 20,
          documents: 2,
        },
      ],
      activeInstalls: () => [],
      getJob: () => undefined,
      startInstall: install,
      remove,
      setEnabled,
      cancelJob: vi.fn(),
      searchUnified: search,
      resolveCitation: async (uri: string) => ({
        ok: true,
        uri: { catalogId: 'science' },
        title: uri.endsWith('a') ? 'A' : 'B',
        catalogVersion: '1',
        chunk: { text: uri.endsWith('a') ? 'Less relevant' : 'Best passage' },
      }),
    },
    relevance: {
      forSurface,
      scorer: { score },
      status,
      setting: async () => ({ spec: { id: 'reranker' } }),
      install: vi.fn(async () => ({ started: true })),
    },
  } as unknown as Pick<ServiceContext, 'knowledge' | 'relevance'>;
  const app = new Hono();
  app.onError((error, c) => c.json({ error: error.message }, 400));
  app.route('/v1/knowledge', v1KnowledgeRoutes(ctx));
  const request = (path: string, body: unknown) =>
    app.request(`/v1/knowledge/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { app, ctx, request, score, search, forSurface, install, remove, setEnabled, status };
}
const query = {
  query: 'science',
  rerank: 'required',
  maxResults: 1,
  maxCharacters: 200,
};
describe('app knowledge boundary', () => {
  it('requires the dedicated knowledge grant', async () => {
    const { ctx } = fixture();
    const home = await mkdtemp(join(tmpdir(), 'app-knowledge-'));
    const tokens = await createTokenStore({ home, rootToken: 'root' });
    const denied = await tokens.issue({
      appId: 'plain',
      appName: 'Plain',
      scopes: ['openai'],
    });
    const granted = await tokens.issue({
      appId: 'reader',
      appName: 'Reader',
      scopes: ['knowledge'],
    });
    const app = new Hono();
    app.use('*', bearerAuth(tokens));
    app.use('*', requireScope('knowledge'));
    app.route('/v1/knowledge', v1KnowledgeRoutes(ctx));
    try {
      expect(
        (
          await app.request('/v1/knowledge/state', {
            headers: { authorization: `Bearer ${denied.token}` },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request('/v1/knowledge/state', {
            headers: { authorization: `Bearer ${granted.token}` },
          })
        ).status,
      ).toBe(200);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it('reranks before limiting and injects only bounded passages', async () => {
    const f = fixture();
    const response = await f.request('retrieve', query);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      reranked: true,
      passages: [{ title: 'B', text: 'Best passage' }],
    });
    expect(f.forSurface).toHaveBeenCalledWith('search', { enabled: true });
    expect(f.score).toHaveBeenCalledWith(
      expect.objectContaining({
        waitForLoad: true,
        passages: ['Less relevant', 'Best passage'],
      }),
    );
  });
  it('refuses missing, partial, cold, and failed reranking', async () => {
    for (const status of ['partial', 'cold', 'timeout', 'unavailable']) {
      const f = fixture();
      f.score.mockResolvedValue({ status, scores: [] });
      const response = await f.request('retrieve', query);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: 'reranker_required' },
      });
    }
    const f = fixture();
    f.forSurface.mockResolvedValue(null as never);
    expect((await f.request('retrieve', query)).status).toBe(409);
    expect(f.search).not.toHaveBeenCalled();
  });
  it('does not download during state reads or retrieval', async () => {
    const f = fixture();
    await f.app.request('/v1/knowledge/state');
    await f.request('retrieve', query);
    expect(f.install).not.toHaveBeenCalled();
    expect(f.search).toHaveBeenCalledWith(
      'science',
      // Several passages per article, so the reranker picks the section.
      expect.objectContaining({ localModelsOnly: true, vector: null, chunksPerDocument: 3 }),
    );
    expect(f.ctx.relevance.install).not.toHaveBeenCalled();
  });
  it('admits catalog IDs only, rejects path/URL installs and unknown fields', async () => {
    const f = fixture();
    for (const body of [
      { action: 'install', catalogId: '../secret' },
      { action: 'install', catalogId: 'science', url: 'https://example.com' },
      { action: 'install', path: 'C:/secret' },
    ])
      expect((await f.request('update', body)).status).toBe(400);
    expect(f.install).not.toHaveBeenCalled();
    expect((await f.request('update', { action: 'install', catalogId: 'science' })).status).toBe(
      200,
    );
    expect(f.install).toHaveBeenCalledWith({
      kind: 'catalog',
      id: 'science',
      placement: 'user',
    });
  });
  it("keeps Gezel's bundled Handboek out of the app surface", async () => {
    // Enabled on every install: exposing it would make a fresh Gezel demand a
    // relevance model from apps before the person chose any catalog.
    const alone = fixture([handboek]);
    const empty = await alone.request('retrieve', query);
    expect(await empty.json()).toEqual({ reranked: true, passages: [] });
    expect(alone.forSurface).not.toHaveBeenCalled();
    expect(alone.search).not.toHaveBeenCalled();

    const f = fixture([catalog, handboek]);
    const state = (await (await f.app.request('/v1/knowledge/state')).json()) as {
      catalogs: Array<{ id: string }>;
    };
    expect(state.catalogs.map((entry) => entry.id)).toEqual(['science']);
    expect((await f.request('retrieve', query)).status).toBe(200);
    expect(f.search).toHaveBeenCalledWith(
      'science',
      expect.objectContaining({ catalogs: ['science'] }),
    );
    for (const action of ['enable', 'disable', 'remove'])
      expect((await f.request('update', { action, catalogId: 'handboek' })).status).toBe(404);
    expect(f.setEnabled).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });
  it('answers an auto query without the relevance model by the unjudged bar', async () => {
    const f = fixture();
    f.forSurface.mockResolvedValue(null as never);
    f.search.mockResolvedValue([
      // A keyword-only hit: an encyclopedia always shares a word with the request.
      { uri: 'knowledge://pub/science/a', kind: 'knowledge', arm: 'fts', relevance: 0.95 },
      { uri: 'knowledge://pub/science/b', kind: 'knowledge', arm: 'vector', relevance: 0.9 },
    ] as never);
    const response = await f.request('retrieve', { ...query, rerank: 'auto' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      reranked: false,
      passages: [expect.objectContaining({ title: 'B', text: 'Best passage' })],
    });
    expect(f.score).not.toHaveBeenCalled();
    // `required` keeps refusing.
    expect((await f.request('retrieve', query)).status).toBe(409);
  });
  it('falls back to the unjudged bar when an auto query cannot be scored', async () => {
    const f = fixture();
    f.score.mockResolvedValue({ status: 'timeout', scores: [] } as never);
    f.search.mockResolvedValue([
      { uri: 'knowledge://pub/science/a', kind: 'knowledge', arm: 'vector', relevance: 0.1 },
      { uri: 'knowledge://pub/science/b', kind: 'knowledge', arm: 'vector', relevance: 0.9 },
    ] as never);
    expect(await (await f.request('retrieve', { ...query, rerank: 'auto' })).json()).toEqual({
      reranked: false,
      passages: [expect.objectContaining({ title: 'B' })],
    });
  });
  it('reports the relevance model download without starting it', async () => {
    const f = fixture();
    expect(await (await f.app.request('/v1/knowledge/relevance')).json()).toEqual({
      ready: true,
      downloading: false,
      percent: null,
      downloadBytes: null,
    });
    f.status.mockResolvedValue({
      status: 'not-installed',
      models: [{ id: 'reranker', installed: false, approxBytes: 300_000_000 }],
      modelId: 'reranker',
    });
    expect(await (await f.app.request('/v1/knowledge/relevance')).json()).toMatchObject({
      ready: false,
      downloadBytes: 300_000_000,
    });
    f.status.mockResolvedValue({
      status: 'blocked-network',
      models: [{ id: 'reranker', installed: false, approxBytes: 300_000_000 }],
      modelId: 'reranker',
    });
    expect(await (await f.app.request('/v1/knowledge/relevance')).json()).toMatchObject({
      downloadBytes: null,
    });
    f.status.mockResolvedValue({
      status: 'downloading',
      progress: { bytesDone: 75, bytesTotal: 300 },
      models: [{ id: 'reranker', installed: false, approxBytes: 300 }],
      modelId: 'reranker',
    } as never);
    expect(await (await f.app.request('/v1/knowledge/relevance')).json()).toMatchObject({
      downloading: true,
      percent: 25,
    });
    expect(f.ctx.relevance.install).not.toHaveBeenCalled();
  });
  describe("the app's own passages", () => {
    const own = (n: number, text = `Note ${n} text`) => ({
      uri: `knowledge://local/ws-0123456789abcdef/notes/${n}.md#line=1-4`,
      title: `Note ${n}`,
      text,
    });
    const local = (n: number) =>
      expect.objectContaining({
        uri: own(n).uri,
        catalogId: 'ws-0123456789abcdef',
        version: 'local',
      });
    it('are judged with catalog passages and held to the same bar', async () => {
      const f = fixture();
      f.score.mockResolvedValue({ status: 'scored', scores: [0.2, 0.9, 0.95, 0.1] });
      f.forSurface.mockResolvedValue({
        model: { id: 'reranker' },
        thresholds: { keep: 0.15 },
      } as never);
      const response = await f.request('retrieve', {
        ...query,
        maxResults: 4,
        maxCharacters: 2000,
        candidates: [own(1), own(2)],
      });
      expect(await response.json()).toEqual({
        reranked: true,
        passages: [
          local(1),
          expect.objectContaining({ title: 'B' }),
          expect.objectContaining({ title: 'A' }),
        ],
      });
      expect(f.score).toHaveBeenCalledWith(
        expect.objectContaining({
          passages: ['Less relevant', 'Best passage', 'Note 1 text', 'Note 2 text'],
        }),
      );
    });
    it('are judged alone when no catalog is enabled', async () => {
      const f = fixture([]);
      f.score.mockResolvedValue({ status: 'scored', scores: [0.1, 0.8] });
      const response = await f.request('retrieve', {
        ...query,
        maxResults: 2,
        candidates: [own(1), own(2)],
      });
      expect(await response.json()).toEqual({ reranked: true, passages: [local(2), local(1)] });
      expect(f.search).not.toHaveBeenCalled();
    });
    it('take turns with unjudged catalog passages without the model', async () => {
      const f = fixture();
      f.forSurface.mockResolvedValue(null as never);
      f.search.mockResolvedValue([
        { uri: 'knowledge://pub/science/a', kind: 'knowledge', arm: 'vector', relevance: 0.9 },
        { uri: 'knowledge://pub/science/b', kind: 'knowledge', arm: 'vector', relevance: 0.9 },
      ] as never);
      const response = await f.request('retrieve', {
        ...query,
        rerank: 'auto',
        maxResults: 3,
        maxCharacters: 2000,
        candidates: [own(1), own(2)],
      });
      expect(await response.json()).toEqual({
        reranked: false,
        passages: [
          expect.objectContaining({ title: 'A' }),
          local(1),
          expect.objectContaining({ title: 'B' }),
        ],
      });
      expect(f.score).not.toHaveBeenCalled();
      // `required` still refuses without the model.
      expect((await f.request('retrieve', { ...query, candidates: [own(1)] })).status).toBe(409);
    });
    it('must be bounded knowledge://local/ references', async () => {
      const f = fixture();
      for (const candidates of [
        [{ ...own(1), uri: 'knowledge://pub/science/a' }],
        [{ ...own(1), uri: 'file:///etc/passwd' }],
        Array.from({ length: 9 }, (_, n) => own(n)),
      ])
        expect((await f.request('retrieve', { ...query, candidates })).status).toBe(400);
      expect(f.search).not.toHaveBeenCalled();
      // 24,000 two-byte characters: past the old 40 KB body limit.
      const large = Array.from({ length: 4 }, (_, n) => own(n, '\u00e9'.repeat(6000)));
      const response = await f.request('retrieve', { ...query, rerank: 'auto', candidates: large });
      expect(response.status).toBe(200);
    });
  });
  it('rejects attempts to disable reranking', async () => {
    const f = fixture();
    expect((await f.request('retrieve', { ...query, rerank: false })).status).toBe(400);
    expect(f.score).not.toHaveBeenCalled();
  });
  describe('articles', () => {
    const ARTICLE =
      '# Yakima, Washington\n\n**Yakima** is a city in central Washington. It is the county seat.\n\n' +
      '## History\n\nThe Yakama people were the first known inhabitants of the Yakima Valley.\n\n' +
      '## Geography\n\nThe city lies in the Yakima Valley.';
    function articles(installed: readonly object[] = [catalog]) {
      const f = fixture(installed);
      const knowledge = f.ctx.knowledge as unknown as Record<string, unknown>;
      knowledge.searchUnified = vi.fn(async () => [
        { uri: 'knowledge://pub/science/yakima#chunk=history' },
        { uri: 'knowledge://pub/science/yakima#chunk=lead' },
        { uri: 'knowledge://pub/science/museum#chunk=lead' },
        { uri: 'knowledge://pub/science/photo', media: { modality: 'image', assetPath: 'a' } },
      ]);
      knowledge.getDocument = vi.fn(async (_catalog: string, id: string) =>
        id === 'yakima'
          ? { title: 'Yakima, Washington', summary: null, markdown: ARTICLE }
          : { title: 'Yakima Valley Museum', summary: 'Museum in Yakima', markdown: '' },
      );
      knowledge.resolveCitation = vi.fn(async (uri: string) =>
        uri === 'knowledge://pub/science/yakima'
          ? {
              ok: true,
              uri: { catalogId: 'science' },
              title: 'Yakima, Washington',
              markdown: ARTICLE,
            }
          : { ok: false, reason: 'no-document' },
      );
      return { ...f, knowledge };
    }

    it('lists each article once, best first, with its summary or its first sentence', async () => {
      const f = articles();
      const response = await f.request('articles', { query: 'history of Yakima', maxResults: 5 });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        articles: [
          {
            uri: 'knowledge://pub/science/yakima',
            catalogId: 'science',
            title: 'Yakima, Washington',
            description: 'Yakima is a city in central Washington.',
          },
          {
            uri: 'knowledge://pub/science/museum',
            catalogId: 'science',
            title: 'Yakima Valley Museum',
            description: 'Museum in Yakima',
          },
        ],
      });
      expect(f.knowledge.searchUnified).toHaveBeenCalledWith(
        'history of Yakima',
        expect.objectContaining({ catalogs: ['science'], chunksPerDocument: 1, maxResults: 15 }),
      );
    });

    it('lists nothing from Gezel’s own bundled catalogs', async () => {
      const f = articles([handboek]);
      const response = await f.request('articles', { query: 'help', maxResults: 5 });
      expect(await response.json()).toEqual({ articles: [] });
      expect(f.knowledge.searchUnified).not.toHaveBeenCalled();
    });

    it('reads an article a page at a time, ending pages at paragraph breaks', async () => {
      const f = articles();
      const read = async (offset?: number) => {
        const response = await f.request('article', {
          uri: 'knowledge://pub/science/yakima#chunk=history',
          maxCharacters: 120,
          ...(offset === undefined ? {} : { offset }),
        });
        return (await response.json()) as {
          text: string;
          offset: number;
          nextOffset: number | null;
          totalCharacters: number;
          uri: string;
        };
      };
      const first = await read();
      expect(first.uri).toBe('knowledge://pub/science/yakima');
      expect(first.text.endsWith('\n\n')).toBe(true);
      expect(first.text.length).toBeLessThanOrEqual(120);
      expect(first.totalCharacters).toBe(ARTICLE.length);
      let text = first.text;
      let next = first.nextOffset;
      while (next !== null) {
        const page = await read(next);
        expect(page.offset).toBe(next);
        text += page.text;
        next = page.nextOffset;
      }
      expect(text).toBe(ARTICLE);
    });

    it('reads only an article an enabled, app-visible catalog holds', async () => {
      const disabled = articles([{ ...catalog, enabled: false }]);
      expect(
        (
          await disabled.request('article', {
            uri: 'knowledge://pub/science/yakima',
            maxCharacters: 100,
          })
        ).status,
      ).toBe(404);
      const bundled = articles([handboek]);
      expect(
        (
          await bundled.request('article', {
            uri: 'knowledge://pub/handboek/start',
            maxCharacters: 100,
          })
        ).status,
      ).toBe(404);
      const f = articles();
      for (const uri of ['not a uri', 'knowledge://pub/science/missing']) {
        expect((await f.request('article', { uri, maxCharacters: 100 })).status).toBe(404);
      }
      expect(disabled.knowledge.resolveCitation).not.toHaveBeenCalled();
    });
  });
});
