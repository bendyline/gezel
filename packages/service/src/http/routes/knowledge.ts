/**
 * Knowledge catalogs (docs/knowledge-catalogs.md route table):
 *
 *   GET    /api/knowledge/catalogs                     installed refs + health + enabled state + update flags
 *   GET    /api/knowledge/available                    gilde entries joined with this user's state
 *   GET    /api/knowledge/updates                      installed catalogs with a newer gilde version
 *   POST   /api/knowledge/install                      { source } → { jobId, alreadyRunning }
 *   POST   /api/knowledge/catalogs/:id/install         install a gilde entry, events as SSE
 *   DELETE /api/knowledge/catalogs/:id/install         cancel that install
 *   GET    /api/knowledge/active-installs              running installs with their latest progress
 *   GET    /api/knowledge/incomplete                   partial downloads no job is writing
 *   DELETE /api/knowledge/incomplete/:key              delete one
 *   GET    /api/knowledge/jobs/:jobId                  job snapshot
 *   GET    /api/knowledge/jobs/:jobId/events           SSE progress stream
 *   DELETE /api/knowledge/jobs/:jobId                  cancel
 *   PATCH  /api/knowledge/catalogs/:catalogId          enable / disable / auto-update
 *   DELETE /api/knowledge/catalogs/:catalogId          remove ref + private bytes
 *   POST   /api/knowledge/search                       browser/global catalog search
 *   POST   /api/knowledge/nearby                       articles about places in a circle
 *   GET    /api/knowledge/fields?catalog=<id>          the typed fields the enabled catalogs declare
 *   POST   /api/knowledge/counts                       how many documents have each value of a field
 *   GET    /api/knowledge/catalogs/:catalogId/topics   the shipped TOC
 *   GET    /api/knowledge/catalogs/:catalogId/documents?topic=&offset=&limit=&descendants=0&around=<docId>
 *   GET    /api/knowledge/catalogs/:catalogId/documents/initials?topic=&descendants=0   A–Z index
 *   GET    /api/knowledge/catalogs/:catalogId/document?id=<docId>   body + metadata
 *   GET    /api/knowledge/catalogs/:catalogId/passage?id=<docId>&chunk=<uid>   one cited passage
 *   GET    /api/knowledge/catalogs/:catalogId/assets                the declared image assets
 *   GET    /api/knowledge/catalogs/:catalogId/assets/<path>?v=      one asset's bytes
 *
 * Installs run as background jobs owned by the KnowledgeManager's registry;
 * the SSE routes are subscribers, so a client disconnect detaches the
 * consumer without abandoning the download. Cancel is the explicit DELETE.
 * Catalog ids resolve against THIS user's registry — never against request-
 * supplied paths. The document read uses a query param because document ids
 * legitimately contain slashes.
 *
 * Browsing (topics, documents, initials) takes the request's `filter` and
 * `spatial` as JSON in the query, and like every route answers a filter with
 * `notSearched`: the catalogs that lack a field it names.
 *
 * Installs are not gated on the security policy. The policy governs what
 * gezels do; these routes are first-party only (the scope guard refuses
 * session tokens), so every install here is a person's own download — and a
 * catalog is how a locked-down machine gets knowledge it can use offline.
 * Background auto-updates stay gated inside the KnowledgeManager.
 */

import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import {
  type KnowledgeFieldFilter,
  type KnowledgeUpdatesResponse,
  isHarnessHiddenCatalog,
} from '@bendyline/gezel';
import {
  KnowledgeAssetPathSchema,
  KnowledgeCountsRequestSchema,
  KnowledgeFieldFilterSchema,
  KnowledgeInstallRequestSchema,
  KnowledgeNearbyRequestSchema,
  KnowledgeRadiusSchema,
  KnowledgeSearchRequestSchema,
  UpdateKnowledgeCatalogRequestSchema,
} from '@bendyline/gezel';
import { KnowledgeNotFoundError } from '@bendyline/gezel-inference/internal/knowledge/manager';
import { KnowledgeSpatialCursorError } from '@bendyline/gezel-inference/internal/knowledge/spatial-query';
import { embedQuery } from '@bendyline/gezel-inference/internal/memory/embeddings';
import { type Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ZodType } from 'zod';
import { parseByteRange } from '../byte-range.js';
import type { ServiceContext } from '../context.js';
import { subscribeToInstallSse } from './install-sse.js';

/** A query parameter that holds JSON. Text that is not JSON fails its schema. */
function jsonQuery<T>(c: Context, name: string, schema: ZodType<T>): T | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  let value: unknown = raw;
  try {
    value = JSON.parse(raw);
  } catch {
    /* the schema says what was expected */
  }
  return schema.parse(value);
}

/** What a browse request keeps to. */
function listingOf(c: Context) {
  const topicId = c.req.query('topic');
  const filter = jsonQuery(c, 'filter', KnowledgeFieldFilterSchema);
  const spatial = jsonQuery(c, 'spatial', KnowledgeRadiusSchema);
  return {
    ...(topicId ? { topicId } : {}),
    descendants: c.req.query('descendants') !== '0',
    ...(filter ? { filter } : {}),
    ...(spatial ? { spatial } : {}),
  };
}

export function knowledgeRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  const manager = () => {
    if (!ctx.knowledge) throw new KnowledgeNotFoundError('knowledge subsystem not available');
    return ctx.knowledge;
  };
  const leftOut = async (
    filter: KnowledgeFieldFilter | undefined,
    catalogs: readonly string[] | undefined,
  ) => (filter ? { notSearched: await manager().notSearched(filter, { catalogs }) } : {});

  app.onError((err, c) => {
    if (err instanceof KnowledgeSpatialCursorError) return c.json({ error: err.message }, 400);
    if (err instanceof KnowledgeNotFoundError) return c.json({ error: err.message }, 404);
    throw err;
  });

  app.get('/catalogs', async (c) => {
    const catalogs = await manager().list();
    // The Knowledge view lists catalogs as it opens; a search follows.
    manager().prewarmAll();
    // An outside AI app never sees Gezel's own documentation.
    const harness = c.get('auth')?.scopes.includes('harness') === true;
    return c.json({
      catalogs: harness
        ? catalogs.filter((entry) => !isHarnessHiddenCatalog(entry.ref.catalogId))
        : catalogs,
    });
  });

  app.get('/available', async (c) => c.json({ catalogs: await manager().available() }));

  /**
   * Installed catalogs for which the shipped gilde content carries a newer
   * version. Read-only and offline: the answer comes from the pinned content,
   * and installing an update is `POST /catalogs/:id/install`.
   */
  app.get('/updates', async (c) => {
    const body: KnowledgeUpdatesResponse = {
      source: 'gilde',
      checkedAt: new Date().toISOString(),
      updates: await manager().updates(),
    };
    return c.json(body);
  });

  app.get('/active-installs', (c) => c.json({ installs: manager().activeInstalls() }));

  app.get('/incomplete', async (c) =>
    c.json({ incomplete: await manager().listIncompleteDownloads() }),
  );

  app.delete('/incomplete/:key', async (c) => {
    const removed = await manager().deleteIncompleteDownload(c.req.param('key'));
    if (!removed) return c.json({ error: 'no such download' }, 404);
    return c.json({ ok: true });
  });

  app.post('/install', async (c) => {
    const body = KnowledgeInstallRequestSchema.parse(await c.req.json());
    const { jobId, alreadyRunning } = manager().startInstall(body.source);
    return c.json({ jobId, alreadyRunning }, 202);
  });

  app.get('/jobs/:jobId', (c) => {
    const job = manager().getJob(c.req.param('jobId'));
    if (!job) return c.json({ error: 'job not found' }, 404);
    return c.json(job);
  });

  app.get('/jobs/:jobId/events', (c) => {
    const jobId = c.req.param('jobId');
    const knowledge = manager();
    if (!knowledge.getJob(jobId)) return c.json({ error: 'job not found' }, 404);
    return streamSSE(c, (stream) =>
      subscribeToInstallSse(knowledge.installRegistry, jobId, stream),
    );
  });

  app.delete('/jobs/:jobId', (c) => {
    const cancelled = manager().cancelJob(c.req.param('jobId'));
    return c.json({ cancelled });
  });

  /**
   * Install a gilde `knowledge-catalog` entry. The job id is the catalog id,
   * so a second POST for a running id attaches to the in-flight install
   * rather than starting a parallel one; the auto-updater lands on the same
   * job. `?version=` pins an older release; `?placement=user` keeps the
   * bytes private even when a machine-shared store is available.
   */
  app.post('/catalogs/:catalogId/install', async (c) => {
    const version = c.req.query('version');
    const placement = c.req.query('placement');
    const { source } = KnowledgeInstallRequestSchema.parse({
      source: {
        kind: 'catalog',
        id: c.req.param('catalogId'),
        ...(version ? { version } : {}),
        ...(placement ? { placement } : {}),
      },
    });
    const knowledge = manager();
    const { jobId } = knowledge.startInstall(source);
    return streamSSE(c, (stream) =>
      subscribeToInstallSse(knowledge.installRegistry, jobId, stream),
    );
  });

  /** Explicitly cancel an in-flight catalog install. Disconnect alone does not cancel. */
  app.delete('/catalogs/:catalogId/install', (c) =>
    c.json({ aborted: manager().cancelJob(c.req.param('catalogId')) }),
  );

  app.patch('/catalogs/:catalogId', async (c) => {
    const catalogId = c.req.param('catalogId');
    const body = UpdateKnowledgeCatalogRequestSchema.parse(await c.req.json());
    if (body.enabled !== undefined) {
      const ok = await manager().setEnabled(catalogId, body.enabled);
      if (!ok) return c.json({ error: 'catalog not found' }, 404);
    }
    return c.json({ ok: true });
  });

  app.delete('/catalogs/:catalogId', async (c) => {
    const removed = await manager().remove(c.req.param('catalogId'));
    if (!removed) return c.json({ error: 'catalog not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/nearby', async (c) =>
    c.json(await manager().nearby(KnowledgeNearbyRequestSchema.parse(await c.req.json()))),
  );

  app.post('/search', async (c) => {
    const body = KnowledgeSearchRequestSchema.parse(await c.req.json());
    let vector: number[] | null = null;
    try {
      vector = await embedQuery(body.query);
    } catch {
      vector = null;
    }
    const results = await manager().searchUnified(body.query, {
      vector,
      maxResults: body.maxResults ?? 20,
      catalogs: body.catalogs,
      spatial: body.spatial,
      filter: body.filter,
      media: true,
    });
    return c.json({
      results: results.slice(0, body.maxResults ?? 20),
      ...(await leftOut(body.filter, body.catalogs)),
    });
  });

  app.get('/fields', async (c) =>
    c.json({ fields: await manager().fields({ catalogs: c.req.queries('catalog') }) }),
  );

  app.post('/counts', async (c) =>
    c.json(await manager().counts(KnowledgeCountsRequestSchema.parse(await c.req.json()))),
  );

  app.get('/catalogs/:catalogId/topics', async (c) => {
    const catalogId = c.req.param('catalogId');
    const { filter, spatial } = listingOf(c);
    const topics = await manager().topics(catalogId, { filter, spatial });
    return c.json({ topics, ...(await leftOut(filter, [catalogId])) });
  });

  app.get('/catalogs/:catalogId/documents', async (c) => {
    const catalogId = c.req.param('catalogId');
    const scope = listingOf(c);
    const limit = Math.min(
      200,
      Math.max(1, Number.parseInt(c.req.query('limit') ?? '50', 10) || 50),
    );
    let offset = Math.max(0, Number.parseInt(c.req.query('offset') ?? '0', 10) || 0);
    // A client returning to an open document asks for the page around it,
    // so the list can show that document without paging up to it.
    const around = c.req.query('around');
    if (around) {
      const position = await manager().documentPosition(catalogId, around, scope);
      if (position !== null) offset = Math.max(0, position - Math.floor(limit / 2));
    }
    const page = await manager().documentsPage(catalogId, { ...scope, offset, limit });
    return c.json({ ...page, offset, ...(await leftOut(scope.filter, [catalogId])) });
  });

  app.get('/catalogs/:catalogId/documents/initials', async (c) => {
    const catalogId = c.req.param('catalogId');
    const scope = listingOf(c);
    const initials = await manager().documentInitials(catalogId, scope);
    return c.json({ initials, ...(await leftOut(scope.filter, [catalogId])) });
  });

  app.get('/catalogs/:catalogId/assets', async (c) => {
    const assets = await manager().assets(c.req.param('catalogId'));
    return c.json({ assets });
  });

  // Served for the viewer's media provider and players. The manifest
  // declaration is the authorization (extraction reconciled and hashed every
  // entry), the sha256 doubles as the ETag, video and audio seek with byte
  // ranges (206), and an SVG is sandboxed in case a person opens the URL
  // directly — the format already refuses active SVG content.
  app.get('/catalogs/:catalogId/assets/:path{.+}', async (c) => {
    const catalogId = c.req.param('catalogId');
    const parsed = KnowledgeAssetPathSchema.safeParse(`assets/${c.req.param('path')}`);
    if (!parsed.success) return c.json({ error: 'invalid asset path' }, 400);
    const version = c.req.query('v');
    if (version && version !== manager().mountedVersion(catalogId)) {
      return c.json({ error: 'catalog version not mounted' }, 404);
    }
    const asset = await manager().assetFile(catalogId, parsed.data);
    if (!asset) return c.json({ error: 'asset not found' }, 404);
    const etag = `"${asset.sha256}"`;
    const headers: Record<string, string> = {
      'Content-Type': asset.contentType,
      ETag: etag,
      'Accept-Ranges': 'bytes',
      'Cache-Control': version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Disposition': 'inline',
      ...(asset.contentType === 'image/svg+xml'
        ? { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" }
        : {}),
    };
    if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
    const ifRange = c.req.header('if-range');
    const range =
      ifRange && ifRange !== etag ? null : parseByteRange(c.req.header('range'), asset.sizeBytes);
    if (range === 'unsatisfiable') {
      return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${asset.sizeBytes}` });
    }
    if (asset.sizeBytes === 0) return c.body(null, 200, { ...headers, 'Content-Length': '0' });
    const { start, end } = range ?? { start: 0, end: asset.sizeBytes - 1 };
    const body = Readable.toWeb(createReadStream(asset.absPath, { start, end })) as ReadableStream;
    return c.body(body, range ? 206 : 200, {
      ...headers,
      'Content-Length': String(end - start + 1),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${asset.sizeBytes}` } : {}),
    });
  });

  app.get('/catalogs/:catalogId/document', async (c) => {
    const documentId = c.req.query('id');
    if (!documentId) return c.json({ error: 'id query parameter required' }, 400);
    const doc = await manager().getDocument(c.req.param('catalogId'), documentId);
    if (!doc) return c.json({ error: 'document not found' }, 404);
    return c.json(doc);
  });

  // The passage a `knowledge://…#chunk=<uid>` citation names, so a citation
  // opens what it cites rather than the whole article.
  app.get('/catalogs/:catalogId/passage', async (c) => {
    const documentId = c.req.query('id');
    const chunk = c.req.query('chunk');
    if (!documentId || !chunk)
      return c.json({ error: 'id and chunk query parameters required' }, 400);
    const passage = await manager().getPassage(c.req.param('catalogId'), documentId, chunk);
    if (!passage) return c.json({ error: 'passage not found' }, 404);
    return c.json(passage);
  });

  return app;
}
