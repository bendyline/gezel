/**
 * Phase-2a exit tests over the real HTTP surface: install a real .gezk via
 * the route, browse it, search it (omni + knowledge routes), resume a
 * killed download from `.partial`, and verify the model-facing project
 * search carries cited knowledge results without disturbing project arms.
 */

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { securityPolicyForLevel } from '@bendyline/gezel';
import { GezelClient, type KnowledgeInstallEvent } from '@bendyline/gezel-client';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { knowledgeDownloadsDir } from '@bendyline/gezel/paths';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_PNG, buildTestCatalog } from '../../knowledge/test-catalog-fixture.js';
import { type RunningService, startService } from '../../service.js';

const priorMockFlag = process.env.GEZEL_MOCK_PROVIDER;

let dir: string;
let home: string;
let archivePath: string;
let svc: RunningService;
let client: GezelClient;

async function waitForJob(jobId: string): Promise<{ error?: string }> {
  for (let i = 0; i < 200; i++) {
    const job = await client.getKnowledgeJob(jobId);
    if (job.finished) return job;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('install job did not finish');
}

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  dir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-routes-'));
  home = join(dir, 'home');
  archivePath = join(dir, 'test-notes-1.0.0.gezk');
  await buildTestCatalog({
    outputPath: archivePath,
    workDir: join(dir, 'work'),
    withLocations: true,
  });
  svc = await startService({ home });
  const baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
  const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
  client = new GezelClient({ baseUrl, token: svc.context.token, fetch: httpFetch });
}, 60_000);

afterAll(async () => {
  await svc.stop();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  if (priorMockFlag === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMockFlag;
}, 30_000);

describe('knowledge routes', () => {
  it('installs from a file, lists, browses, and reads a document', async () => {
    const { jobId } = await client.installKnowledgeCatalog({
      source: { kind: 'file', path: archivePath },
    });
    const job = await waitForJob(jobId);
    expect(job.error).toBeUndefined();

    const { catalogs } = await client.listKnowledgeCatalogs();
    expect(catalogs.length).toBe(1);
    expect(catalogs[0]?.mounted).toBe(true);

    const { topics } = await client.knowledgeCatalogTopics('test-notes');
    expect(topics.map((t) => t.name).sort()).toEqual(['Finishing', 'Joinery']);

    const page = await client.knowledgeCatalogDocuments('test-notes', { topicId: 'joinery' });
    expect(page.total).toBe(1);
    expect(page.offset).toBe(0);

    const { initials } = await client.knowledgeCatalogDocumentInitials('test-notes');
    expect(initials).toEqual([
      { initial: 'd', offset: 0, count: 1 },
      { initial: 's', offset: 1, count: 1 },
    ]);
    const around = await client.knowledgeCatalogDocuments('test-notes', {
      around: 'shellac',
      limit: 1,
    });
    expect(around).toMatchObject({ offset: 1, total: 2 });
    expect(around.documents.map((d) => d.id)).toEqual(['shellac']);
    const elsewhere = await client.knowledgeCatalogDocuments('test-notes', {
      topicId: 'joinery',
      around: 'shellac',
    });
    expect(elsewhere.offset).toBe(0);
    expect(elsewhere.documents.map((d) => d.id)).toEqual(['dovetails']);

    const doc = await client.readKnowledgeDocument('test-notes', 'dovetails');
    expect(doc.markdown).toContain('Tails and pins');
  });

  it('answers the knowledge search route with cited results', async () => {
    const { results } = await client.searchKnowledge({ query: 'dovetail corner joint' });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.uri).toMatch(/^knowledge:\/\/gezel-tests\/test-notes\//);
  });

  it('discovers locations through first-party and project APIs and filters search before ranking', async () => {
    const spatial = { latitude: 47.6062, longitude: -122.3321, radiusMeters: 50_000 };
    const first = await client.nearbyKnowledge({ spatial, limit: 1 });
    expect(first.total).toBe(2);
    expect(first.documents[0]?.id).toBe('dovetails');
    expect(first.documents[0]?.distanceMeters).toBe(0);
    const next = await client.nearbyKnowledge({ spatial, limit: 1, cursor: first.nextCursor });
    expect(next.documents[0]?.id).toBe('shellac');
    expect((await client.toolKnowledgeNearby('default', { spatial })).total).toBe(2);
    const found = await client.searchKnowledge({
      query: 'dovetail',
      spatial,
      catalogs: ['test-notes'],
    });
    expect(found.results[0]?.distanceMeters).toBe(0);
    const scoped = await client.toolSearch('default', {
      query: 'dovetail',
      sources: ['knowledge'],
      spatial,
    });
    expect(scoped.results[0]?.matchedLocation?.id).toBe('seattle');
    expect(
      (await client.searchKnowledge({ query: 'dovetail', spatial, catalogs: [] })).results,
    ).toEqual([]);
    await expect(
      client.nearbyKnowledge({
        spatial: { ...spatial, radiusMeters: 1 },
        cursor: first.nextCursor,
      }),
    ).rejects.toThrow();
  });

  it('model-facing project search returns knowledge hits alongside project arms', async () => {
    const res = await client.toolSearch('default', {
      query: 'dovetail corner joint',
      sources: ['knowledge'],
    });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results.every((r) => r.kind === 'knowledge')).toBe(true);
    expect(res.results[0]?.retrievalSource).toBe('knowledge');
    expect(res.results[0]?.uri).toContain('knowledge://gezel-tests/test-notes/');
  });

  it('quarantine leaves project search unaffected', async () => {
    // Even with the catalog disabled, the project search route stays healthy.
    await client.updateKnowledgeCatalog('test-notes', { enabled: false });
    const res = await client.toolSearch('default', { query: 'dovetail corner joint' });
    expect(res.results.every((r) => r.kind !== 'knowledge')).toBe(true);
    await client.updateKnowledgeCatalog('test-notes', { enabled: true });
  });

  it('supports pinned and unpinned URL installs while preserving resume', async () => {
    const bytes = await readFile(archivePath);
    const digest = createHash('sha256').update(bytes).digest('hex');
    // First response sends half the file then destroys the socket; the
    // second honors Range and serves the rest.
    let requests = 0;
    const server: Server = createServer((req, res) => {
      requests++;
      const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
      const from = range ? Number.parseInt(range[1] as string, 10) : 0;
      if (requests === 1) {
        res.writeHead(200, {
          'content-length': String(bytes.length),
          'content-type': 'application/zip',
        });
        res.write(bytes.subarray(0, Math.floor(bytes.length / 2)));
        setTimeout(() => res.destroy(), 30);
        return;
      }
      if (from > 0) {
        res.writeHead(206, {
          'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}`,
          'content-length': String(bytes.length - from),
        });
        res.end(bytes.subarray(from));
      } else {
        res.writeHead(200, { 'content-length': String(bytes.length) });
        res.end(bytes);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      await client.removeKnowledgeCatalog('test-notes').catch(() => {});
      const { jobId } = await client.installKnowledgeCatalog({
        source: {
          kind: 'url',
          url: `http://127.0.0.1:${port}/test-notes.gezk`,
          expectedSha256: digest,
        },
      });
      const job = await waitForJob(jobId);
      expect(job.error, JSON.stringify(job)).toBeUndefined();
      expect(requests).toBeGreaterThanOrEqual(2);
      const { catalogs } = await client.listKnowledgeCatalogs();
      expect(catalogs.find((c) => c.ref.catalogId === 'test-notes')?.mounted).toBe(true);

      const { jobId: mismatchedJobId } = await client.installKnowledgeCatalog({
        source: {
          kind: 'url',
          url: `http://127.0.0.1:${port}/test-notes.gezk`,
          expectedSha256: '0'.repeat(64),
        },
      });
      const mismatchedJob = await waitForJob(mismatchedJobId);
      expect(mismatchedJob.error).toContain('archive sha256 mismatch');

      // The pin is optional for arbitrary untrusted imports. The daemon still
      // hashes the archive for its immutable identity and validates its contents.
      await client.removeKnowledgeCatalog('test-notes');
      const { jobId: unpinnedJobId } = await client.installKnowledgeCatalog({
        source: { kind: 'url', url: `http://127.0.0.1:${port}/test-notes.gezk` },
      });
      const unpinnedJob = await waitForJob(unpinnedJobId);
      expect(unpinnedJob.error, JSON.stringify(unpinnedJob)).toBeUndefined();
      const { catalogs: unpinnedCatalogs } = await client.listKnowledgeCatalogs();
      expect(
        unpinnedCatalogs.find((catalog) => catalog.ref.catalogId === 'test-notes')?.ref
          .contentDigest,
      ).toBe(digest);

      // The staging download is gone once installed.
      const leftovers = await stat(knowledgeDownloadsDir(home)).catch(() => null);
      if (leftovers) {
        const { readdir } = await import('node:fs/promises');
        const files = await readdir(knowledgeDownloadsDir(home));
        expect(files.filter((f) => f.endsWith('.partial'))).toEqual([]);
      }
    } finally {
      server.close();
    }
  }, 60_000);

  it('lets a person download catalogs under super-lockdown', async () => {
    // The security policy governs gezels. A catalog is how a locked-down
    // machine gets knowledge it can use offline, so the person's own
    // download must never be refused by it.
    const bytes = await readFile(archivePath);
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(bytes.length) });
      res.end(bytes);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const prior = (await svc.context.store.readConfig()).securityPolicy;
    await svc.context.store.writeConfig({
      securityPolicy: securityPolicyForLevel('super-lockdown'),
    });
    try {
      await client.removeKnowledgeCatalog('test-notes').catch(() => {});
      const { jobId } = await client.installKnowledgeCatalog({
        source: { kind: 'url', url: `http://127.0.0.1:${port}/test-notes.gezk` },
      });
      const job = await waitForJob(jobId);
      expect(job.error, JSON.stringify(job)).toBeUndefined();
      const { catalogs } = await client.listKnowledgeCatalogs();
      expect(catalogs.find((c) => c.ref.catalogId === 'test-notes')?.mounted).toBe(true);

      // The gilde route reaches catalog resolution rather than a policy refusal.
      const events: KnowledgeInstallEvent[] = [];
      await client.installKnowledgeCatalogFromCatalog('no-such-locked-catalog', (event) => {
        events.push(event);
      });
      const last = events.at(-1);
      expect(last?.type).toBe('error');
      if (last?.type === 'error') expect(last.error).toContain('no knowledge catalog');
    } finally {
      await svc.context.store.writeConfig({ securityPolicy: prior ?? null });
      server.close();
    }
  }, 60_000);

  it('read_document-style URI resolution rejects unknown catalogs', async () => {
    await expect(client.readKnowledgeDocument('no-such-catalog', 'x')).rejects.toThrow();
  });

  it('a keyword-only catalog is searchable but never injected into a turn unjudged', async () => {
    // The fixture catalog's embedding profile cannot load in tests, so every
    // hit it returns is keyword evidence. Per-turn injection admits an
    // unjudged catalog hit only when it cleared its catalog's cosine floor:
    // a shared word is no evidence against an encyclopedia ("Olive Oil
    // Times" for "What is 17 times 23?"). The search tool still finds it.
    // Ceilings and provenance of injected knowledge are pinned in
    // search/project-retrieval.test.ts with vector-labelled hits.
    const gezels = await client.listGezels();
    const gezelId = gezels.gezels[0]?.id;
    expect(gezelId).toBeDefined();
    if (!gezelId) return;

    // Sends are fire-and-forget (`accepted: true`); wait for the assistant
    // turn to land before reading the audit log.
    //
    // A reply appearing is NOT the end of the turn: the prose-deliverable
    // detector re-prompts this send, so one message yields a second
    // assistant bubble, persisted after the first. Returning on the first
    // one leaves that continuation in flight, and it then satisfies the
    // NEXT send's wait before that send has retrieved anything — the whole
    // point of the second half of this test. So wait for the reply, then
    // for the transcript to go quiet.
    const assistantCount = async (): Promise<number> =>
      (await client.chatHistory(gezelId, 'default')).messages.filter((m) => m.role === 'assistant')
        .length;
    // Poll cadence and the quiet window that has to elapse after the last
    // new message before the turn counts as settled. A continuation is
    // dispatched from inside the same send loop, so this only has to cover
    // one detector pass plus one MockProvider round trip.
    const POLL_MS = 200;
    const QUIET_POLLS = 8;
    const MAX_POLLS = 100;
    const sendAndWait = async (message: string): Promise<void> => {
      const before = await assistantCount();
      await client.sendChatMessage(gezelId, { message, projectId: 'default' });
      let replied = false;
      let last = before;
      let quiet = 0;
      for (let i = 0; i < MAX_POLLS; i++) {
        const now = await assistantCount();
        if (now > before) replied = true;
        if (now === last) quiet++;
        else quiet = 0;
        last = now;
        if (replied && quiet >= QUIET_POLLS) return;
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      throw new Error(
        replied
          ? 'assistant turn never settled (continuations still arriving)'
          : 'assistant turn never completed',
      );
    };

    const question = 'How do dovetail joints hold together without glue in fine woodworking?';
    await sendAndWait(question);

    const injected = await client.listHistory({ kind: 'retrieval.context-injected' });
    const events = injected.entries.filter(
      (entry): entry is Extract<typeof entry, { details?: Record<string, unknown> }> =>
        'details' in entry,
    );
    // Retrieval always leaves a trace: hits above the floor log the
    // injection, and nothing above the floor logs the zero-injection probe.
    // No event at all means the turn under test never ran retrieval.
    expect(
      events.length,
      'the turn logged no retrieval event — it never ran retrieval',
    ).toBeGreaterThan(0);
    for (const entry of events) {
      const hits = (entry.details as { hits?: Array<{ source?: string }> })?.hits ?? [];
      expect(hits.every((h) => h.source !== 'knowledge')).toBe(true);
    }

    const { results } = await client.searchKnowledge({ query: 'dovetail joints' });
    expect(results.some((r) => r.documentId === 'dovetails')).toBe(true);
    expect(results.every((r) => r.arm === 'fts')).toBe(true);
  }, 60_000);

  it('answers the gilde-backed browse, update and job surfaces', async () => {
    // Whatever the pinned gilde content offers, this home installed none of
    // it (test-notes came from a file and a URL), so nothing is updatable —
    // every surface still answers. Never pin the offered count: it moves
    // with every gilde release.
    const offered = (await client.listAvailableKnowledgeCatalogs()).catalogs;
    for (const catalog of offered) {
      expect(catalog, catalog.id).toMatchObject({ installing: false, incompleteDownload: false });
      expect(catalog.installed, catalog.id).toBeUndefined();
    }
    const updates = await client.knowledgeUpdates();
    expect(updates.source).toBe('gilde');
    expect(updates.updates).toEqual([]);
    expect((await client.listKnowledgeActiveInstalls()).installs).toEqual([]);
    expect((await client.listIncompleteKnowledgeDownloads()).incomplete).toEqual([]);
    const installed = (await client.listKnowledgeCatalogs()).catalogs.find(
      (c) => c.ref.catalogId === 'test-notes',
    );
    expect(installed).toMatchObject({ source: 'url', updateAvailable: false });

    // An unknown catalog id fails the SSE install with a terminal error, and
    // the finished job stays observable through the job surface.
    const events: KnowledgeInstallEvent[] = [];
    await client.installKnowledgeCatalogFromCatalog('no-such-catalog', (event) => {
      events.push(event);
    });
    const last = events.at(-1);
    expect(last?.type).toBe('error');
    if (last?.type === 'error') expect(last.error).toContain('no knowledge catalog');
    const job = await client.getKnowledgeJob('no-such-catalog');
    expect(job.finished).toBe(true);
    expect(job.error).toContain('no knowledge catalog');
    expect(
      await client.deleteIncompleteKnowledgeDownload('0'.repeat(16)).catch((e) => e),
    ).toBeInstanceOf(Error);
  }, 30_000);
});

describe('knowledge 0.6 browse surface', () => {
  it('rolls nested topics up, orders by ordinal, echoes metadata, and serves assets', async () => {
    const richPath = join(dir, 'rich-notes-1.0.0.gezk');
    await buildTestCatalog({
      outputPath: richPath,
      workDir: join(dir, 'work-rich'),
      id: 'rich-notes',
      withExtras: true,
    });
    const { jobId } = await client.installKnowledgeCatalog({
      source: { kind: 'file', path: richPath },
    });
    expect((await waitForJob(jobId)).error).toBeUndefined();

    const { topics } = await client.knowledgeCatalogTopics('rich-notes');
    const joinery = topics.find((t) => t.id === 'joinery');
    const variants = topics.find((t) => t.id === 'joinery-variants');
    expect(variants?.parentId).toBe('joinery');
    expect(variants?.documentCount).toBe(1);
    expect(joinery?.documentCount).toBe(1);
    expect(joinery?.totalDocumentCount).toBe(2);

    const rolled = await client.knowledgeCatalogDocuments('rich-notes', { topicId: 'joinery' });
    expect(rolled.total).toBe(2);
    expect(rolled.documents.map((d) => d.id)).toEqual(['half-blind', 'dovetails']);
    const direct = await client.knowledgeCatalogDocuments('rich-notes', {
      topicId: 'joinery',
      descendants: false,
    });
    expect(direct.total).toBe(1);
    expect(direct.documents[0]?.id).toBe('dovetails');

    const doc = await client.readKnowledgeDocument('rich-notes', 'dovetails');
    expect(doc.ordinal).toBe(2);
    expect(doc.meta).toEqual({ area: 'joinery', order: 2 });
    expect(doc.markdown).toContain('](assets/mark.png)');
    expect((await client.readKnowledgeDocument('rich-notes', 'shellac')).meta).toBeNull();

    const { assets } = await client.knowledgeCatalogAssets('rich-notes');
    expect(assets.map((a) => a.path)).toEqual(['assets/mark.png']);
    const blob = await client.fetchKnowledgeAsset('rich-notes', 'assets/mark.png', {
      version: '1.0.0',
    });
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(TEST_PNG.byteLength);

    const baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
    const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
    const headers = { Authorization: `Bearer ${svc.context.token}` };
    const assetUrl = `${baseUrl}/api/knowledge/catalogs/rich-notes/assets/mark.png`;
    const first = await httpFetch(`${assetUrl}?v=1.0.0`, { headers });
    expect(first.status).toBe(200);
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    expect(first.headers.get('cache-control')).toContain('immutable');
    expect(first.headers.get('etag')).toBe(`"${assets[0]?.sha256}"`);
    const again = await httpFetch(`${assetUrl}?v=1.0.0`, {
      headers: { ...headers, 'If-None-Match': first.headers.get('etag') ?? '' },
    });
    expect(again.status).toBe(304);
    expect(first.headers.get('accept-ranges')).toBe('bytes');
    const partial = await httpFetch(`${assetUrl}?v=1.0.0`, {
      headers: { ...headers, Range: 'bytes=0-7' },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-7/${TEST_PNG.byteLength}`);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(Buffer.from(TEST_PNG).subarray(0, 8));
    const pastEnd = await httpFetch(`${assetUrl}?v=1.0.0`, {
      headers: { ...headers, Range: `bytes=${TEST_PNG.byteLength}-` },
    });
    expect(pastEnd.status).toBe(416);
    expect(pastEnd.headers.get('content-range')).toBe(`bytes */${TEST_PNG.byteLength}`);
    const unpinned = await httpFetch(assetUrl, { headers });
    expect(unpinned.status).toBe(200);
    expect(unpinned.headers.get('cache-control')).toContain('no-cache');
    expect((await httpFetch(`${assetUrl}?v=9.9.9`, { headers })).status).toBe(404);
    expect(
      (
        await httpFetch(`${baseUrl}/api/knowledge/catalogs/rich-notes/assets/missing.png`, {
          headers,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await httpFetch(`${baseUrl}/api/knowledge/catalogs/rich-notes/assets/notes.txt`, {
          headers,
        })
      ).status,
    ).toBe(400);
  }, 60_000);
  // An app's model chooses what to read from a list of articles, then reads
  // one a page at a time: the real search, documents and paging, over HTTP.
  it('lists the articles an app asks about and reads one a page at a time', async () => {
    const baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
    const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
    const post = async (path: string, body: unknown) => {
      const response = await httpFetch(`${baseUrl}/v1/knowledge/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${svc.context.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const listed = await post('articles', { query: 'dovetail joints', maxResults: 5 });
    expect(listed.status).toBe(200);
    const articles = listed.body.articles as Array<{
      uri: string;
      title: string;
      catalogId: string;
    }>;
    expect(articles.length).toBeGreaterThan(0);
    expect(new Set(articles.map((article) => article.uri)).size).toBe(articles.length);
    const article = articles.find((entry) => entry.title === 'Dovetail Joints');
    expect(article).toMatchObject({ catalogId: 'test-notes' });
    expect(article!.uri).not.toContain('#');

    let text = '';
    let offset: number | null = 0;
    let total = -1;
    while (offset !== null) {
      const page = await post('article', { uri: article!.uri, offset, maxCharacters: 80 });
      expect(page.status).toBe(200);
      expect((page.body.text as string).length).toBeLessThanOrEqual(80);
      text += page.body.text as string;
      total = page.body.totalCharacters as number;
      offset = page.body.nextOffset as number | null;
    }
    expect(text.length).toBe(total);
    expect(text).toContain('Dovetail');
    expect(
      (await post('article', { uri: 'knowledge://nobody/test-notes/missing', maxCharacters: 80 }))
        .status,
    ).toBe(404);
  }, 90_000);

  it('filters by typed fields on every surface, and names the catalogs it could not ask', async () => {
    const path = join(dir, 'manuals.gezk');
    await buildTestCatalog({
      outputPath: path,
      workDir: join(dir, 'work-manuals'),
      id: 'manuals',
      fields: [
        { id: 'manuals.product', type: 'keyword', many: true, name: 'Product' },
        { id: 'manuals.published', type: 'date', name: 'Published' },
      ],
      manuals: [
        ['k2', '2019-04'],
        ['k3', '2021'],
      ].map(([product, published], i) => ({
        id: `manual-${product}`,
        title: `Kiln manual ${product}`,
        kilometresNorth: i,
        fields: {
          'manuals.product': [product as string],
          'manuals.published': published as string,
        },
      })),
    });
    const { jobId } = await client.installKnowledgeCatalog({ source: { kind: 'file', path } });
    expect((await waitForJob(jobId)).error).toBeUndefined();

    const filter = [
      { field: 'manuals.product', in: ['k2', 'k3'] },
      { field: 'manuals.published', from: '2020' },
    ];
    const both = ['manuals.product', 'manuals.published'];
    const catalogs = ['manuals', 'test-notes'];
    const spatial = { latitude: 47.6062, longitude: -122.3321, radiusMeters: 50_000 };
    const notSearched = [{ publisherId: 'gezel-tests', catalogId: 'test-notes', fields: both }];

    const found = await client.searchKnowledge({ query: 'kiln manual', filter, catalogs });
    expect([...new Set(found.results.map((hit) => hit.documentId))]).toEqual(['manual-k3']);
    expect(found.notSearched).toEqual(notSearched);
    expect(await client.searchKnowledge({ query: 'kiln', catalogs })).not.toHaveProperty(
      'notSearched',
    );
    expect(await client.nearbyKnowledge({ spatial, filter, catalogs })).toMatchObject({
      total: 1,
      documents: [{ id: 'manual-k3', fields: { 'manuals.published': '2021' } }],
      notSearched,
    });

    const tool = { query: 'kiln manual', sources: ['knowledge' as const], filter, catalogs };
    const scoped = await client.toolSearch('default', tool);
    expect(scoped.results[0]?.documentId).toBe('manual-k3');
    expect(scoped.notSearched).toEqual(notSearched);
    await expect(client.toolSearch('default', { query: 'kiln', filter })).rejects.toThrow('422');

    const page = await client.knowledgeCatalogDocuments('manuals', { filter });
    expect(page).toMatchObject({ total: 1, documents: [{ id: 'manual-k3' }], notSearched: [] });
    expect(await client.knowledgeCatalogDocuments('test-notes', { filter })).toMatchObject({
      total: 0,
      notSearched,
    });
    const near = { spatial: { ...spatial, radiusMeters: 10 } };
    expect((await client.knowledgeCatalogDocuments('manuals', near)).total).toBe(1);
    expect((await client.knowledgeCatalogDocumentInitials('manuals', { filter })).initials).toEqual(
      [{ initial: 'm', offset: 0, count: 1 }],
    );
    const { topics } = await client.knowledgeCatalogTopics('manuals', { filter });
    expect(topics.map((topic) => topic.documentCount)).toEqual([0, 1]);

    const { fields } = await client.knowledgeFields({ catalogs });
    expect(fields.map((field) => field.id)).toEqual(both);
    expect(await client.toolKnowledgeFields('default', { catalogs: ['manuals'] })).toEqual({
      fields,
    });
    const counted = await client.countKnowledge({ field: 'manuals.product', catalogs });
    expect(counted.values).toEqual([
      { value: 'k2', documents: 1 },
      { value: 'k3', documents: 1 },
    ]);
    expect(
      await client.toolKnowledgeCounts('default', { field: 'manuals.product', filter, catalogs }),
    ).toMatchObject({ documents: 1, values: [{ value: 'k3', documents: 1 }], notSearched });

    const baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
    const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
    const headers = {
      authorization: `Bearer ${svc.context.token}`,
      'content-type': 'application/json',
    };
    const malformed = await httpFetch(
      `${baseUrl}/api/knowledge/catalogs/manuals/documents?filter=product%3Dk2`,
      { headers },
    );
    expect(malformed.status).toBe(422);

    // The same for connected apps, which know a catalog by its id alone.
    const app = async (route: string, body: object) => {
      const response = await httpFetch(`${baseUrl}/v1/knowledge/${route}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as Record<string, unknown>;
    };
    const left = [{ catalogId: 'test-notes', fields: both }];
    const listed = await app('articles', {
      query: 'kiln manual',
      maxResults: 5,
      filter,
      catalogs,
      fields: true,
    });
    expect(listed).toMatchObject({
      articles: [{ title: 'Kiln manual k3', fields: { 'manuals.product': ['k3'] } }],
      notSearched: left,
    });
    const [article] = listed.articles as Array<{ uri: string }>;
    expect(
      await app('article', { uri: article?.uri, maxCharacters: 50, fields: true }),
    ).toMatchObject({ fields: { 'manuals.published': '2021' } });
    expect(await app('article', { uri: article?.uri, maxCharacters: 50 })).not.toHaveProperty(
      'fields',
    );
    const retrieved = await app('retrieve', {
      query: 'kiln manual',
      rerank: 'auto',
      maxResults: 5,
      maxCharacters: 5000,
      filter,
      catalogs,
    });
    expect(retrieved.notSearched).toEqual(left);
    expect(await app('places', { spatial, limit: 5, filter, catalogs })).toMatchObject({
      places: [{ title: 'Kiln manual k3' }],
      notSearched: left,
    });
    expect(await app('fields', { catalogs })).toEqual({
      fields: [
        {
          id: 'manuals.product',
          type: 'keyword',
          name: 'Product',
          many: true,
          catalogs: ['manuals'],
        },
        {
          id: 'manuals.published',
          type: 'date',
          name: 'Published',
          many: false,
          catalogs: ['manuals'],
        },
      ],
    });
    expect(
      await app('counts', { field: 'manuals.published', period: 'year', catalogs, limit: 10 }),
    ).toEqual({
      type: 'date',
      documents: 4,
      answered: 2,
      none: 0,
      values: [
        { value: '2019', documents: 1 },
        { value: '2021', documents: 1 },
      ],
      more: false,
      notSearched: [{ catalogId: 'test-notes', fields: ['manuals.published'] }],
    });
  }, 90_000);
});
