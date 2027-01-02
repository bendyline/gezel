import {
  type KnowledgeFieldFilter,
  type UnifiedSearchResult,
  parseKnowledgeUri,
} from '@bendyline/gezel';
import {
  AppKnowledgeActionSchema,
  AppKnowledgeArticleListSchema,
  AppKnowledgeArticleQuerySchema,
  AppKnowledgeArticleReadSchema,
  AppKnowledgeArticleSchema,
  AppKnowledgeCountsQuerySchema,
  AppKnowledgeCountsSchema,
  AppKnowledgeFieldsQuerySchema,
  AppKnowledgeFieldsSchema,
  AppKnowledgePlacesQuerySchema,
  AppKnowledgePlacesSchema,
  AppKnowledgeQuerySchema,
  AppKnowledgeRelevanceSchema,
  AppKnowledgeRetrievalSchema,
  type AppKnowledgeState,
  AppKnowledgeStateSchema,
} from '@bendyline/gezel/app-models';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { admitsUnjudgedKnowledge } from '../../knowledge/admission.js';
import {
  appCounts,
  appFields,
  appNotSearched,
  articleDetails,
  articleSearchOptions,
  articleUri,
  listArticles,
  readArticle,
} from '../../knowledge/app-articles.js';
import type { InferenceContext as ServiceContext } from '../inference-context.js';

interface Passage {
  uri: string;
  title: string;
  text: string;
  catalogId: string;
  version: string;
}

/**
 * Bundled catalogs (the Handboek, Gezel's own manual) belong to Gezel, not to
 * connected apps. They are enabled on every install, so exposing them would
 * hand each app a catalog the person never chose — and with it a relevance
 * model requirement and Gezel help text in unrelated prompts.
 */
function appCatalog(entry: { source?: string }): boolean {
  return entry.source !== 'bundled';
}

/** The catalogs a query may read: enabled, meant for apps, and among those it names. */
const searchable =
  (named: readonly string[] | undefined) =>
  (entry: { enabled: boolean; source?: string; ref: { catalogId: string } }): boolean =>
    entry.enabled && appCatalog(entry) && (!named || named.includes(entry.ref.catalogId));

/**
 * The catalogs an answer to a filter accounts for: also those that failed their
 * checks, which turned them off. Nobody else would tell the app.
 */
const accountable = (named: readonly string[] | undefined) => {
  const reads = searchable(named);
  return (entry: Parameters<typeof reads>[0] & { disabledReason?: string }): boolean =>
    reads({ ...entry, enabled: entry.enabled || entry.disabledReason !== undefined });
};
const catalogIds = (entries: ReadonlyArray<{ ref: { catalogId: string } }>): string[] =>
  entries.map((entry) => entry.ref.catalogId);

const unavailable = (c: Context) =>
  c.json(
    {
      error: {
        code: 'knowledge_unavailable',
        message: 'An enabled knowledge catalog is unavailable.',
      },
    },
    409,
  );

/** `first[0], second[0], first[1], second[1], …` — an order for passages with no shared score. */
function interleave(first: readonly Passage[], second: readonly Passage[]): Passage[] {
  const merged: Passage[] = [];
  for (let index = 0; index < Math.max(first.length, second.length); index++) {
    if (index < first.length) merged.push(first[index]!);
    if (index < second.length) merged.push(second[index]!);
  }
  return merged;
}

/**
 * Room for a query and its candidates (up to 24,000 characters of passage text
 * plus references and titles) in multi-byte UTF-8 and JSON escaping.
 */
const MAX_BODY_BYTES = 192_000;

/** Public app surface: registered catalogs and reference passages only. */
export function v1KnowledgeRoutes(ctx: Pick<ServiceContext, 'knowledge' | 'relevance'>): Hono {
  const app = new Hono();
  /** What an answer to a filter says of the catalogs it could not be asked of. */
  const leftOut = async (filter: KnowledgeFieldFilter | undefined, catalogs: readonly string[]) =>
    filter
      ? { notSearched: appNotSearched(await ctx.knowledge!.notSearched(filter, { catalogs })) }
      : {};
  let active = 0;
  app.use('*', bodyLimit({ maxSize: MAX_BODY_BYTES }));
  app.use('*', async (c, next) => {
    if (!ctx.knowledge)
      return c.json(
        {
          error: {
            code: 'knowledge_unavailable',
            message: 'Knowledge catalogs are unavailable in this service.',
          },
        },
        503,
      );
    if (active >= 4)
      return c.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Knowledge service is busy.',
          },
        },
        429,
      );
    active++;
    try {
      await next();
    } finally {
      active--;
    }
  });
  app.get('/state', async (c) => {
    const manager = ctx.knowledge!;
    const [listed, available, relevance] = await Promise.all([
      manager.list(),
      manager.available(),
      ctx.relevance.status(),
    ]);
    const installed = listed.filter(appCatalog);
    const hidden = new Set(
      listed.filter((entry) => !appCatalog(entry)).map((entry) => entry.ref.catalogId),
    );
    const jobs = new Map(manager.activeInstalls().map((job) => [job.catalogId, job]));
    const catalogs = new Map<string, AppKnowledgeState['catalogs'][number]>();
    for (const entry of available) {
      if (hidden.has(entry.id)) continue;
      catalogs.set(entry.id, {
        id: entry.id,
        name: entry.name,
        description: entry.description,
        version: entry.version,
        installedVersion: null,
        enabled: false,
        updateAvailable: false,
        downloadBytes: entry.archiveBytes,
        documents: entry.documents,
        state: 'available',
        percent: null,
        message: null,
      });
    }
    for (const entry of installed) {
      const previous = catalogs.get(entry.ref.catalogId);
      catalogs.set(entry.ref.catalogId, {
        id: entry.ref.catalogId,
        name: entry.name ?? entry.ref.catalogId,
        description: entry.description ?? '',
        version: entry.availableVersion ?? entry.ref.version,
        installedVersion: entry.ref.version,
        enabled: entry.enabled,
        updateAvailable: entry.updateAvailable,
        downloadBytes: previous?.downloadBytes ?? null,
        documents: entry.documents ?? null,
        state: entry.disabledReason ? 'error' : 'installed',
        percent: null,
        message: entry.disabledReason ?? null,
      });
    }
    for (const entry of catalogs.values()) {
      const job = jobs.get(entry.id);
      const snapshot = manager.getJob(entry.id);
      if (job) {
        entry.state = 'downloading';
        entry.percent =
          job.bytesTotal > 0 ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : null;
        entry.message = 'Downloading catalog…';
      } else if (snapshot?.error) {
        entry.state = 'error';
        entry.message = 'The catalog download failed. Try downloading it again.';
      }
    }
    const selected = relevance.models.find((model) => model.id === relevance.modelId);
    return c.json(
      AppKnowledgeStateSchema.parse({
        catalogs: [...catalogs.values()],
        reranker: {
          ready: selected?.installed === true,
          downloading: relevance.progress !== undefined,
          message:
            relevance.error ??
            (selected?.installed
              ? null
              : 'Download the relevance model before using knowledge catalogs.'),
        },
      }),
    );
  });
  app.post('/update', async (c) => {
    const action = AppKnowledgeActionSchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    if (action.action === 'prepare-reranker') {
      const setting = await ctx.relevance.setting();
      if (!setting.spec)
        return c.json(
          {
            error: {
              code: 'reranker_unavailable',
              message: 'No relevance model is configured.',
            },
          },
          409,
        );
      const result = await ctx.relevance.install(setting.spec.id);
      if (!result.started && !result.installed)
        return c.json(
          {
            error: {
              code: 'reranker_unavailable',
              message: result.reason ?? 'The relevance model could not be downloaded.',
            },
          },
          409,
        );
    } else if (action.action === 'install') {
      const available = await manager.available();
      if (!available.some((entry) => entry.id === action.catalogId))
        return c.json(
          {
            error: {
              code: 'catalog_not_found',
              message: 'That catalog is not available.',
            },
          },
          404,
        );
      if (manager.activeInstalls().length >= 2)
        return c.json(
          {
            error: {
              code: 'rate_limited',
              message: 'Wait for a catalog download to finish.',
            },
          },
          429,
        );
      manager.startInstall({
        kind: 'catalog',
        id: action.catalogId,
        placement: 'user',
        ...('searchModel' in action ? { searchModel: action.searchModel } : {}),
      });
    } else if (action.action === 'cancel') {
      manager.cancelJob(action.catalogId);
    } else {
      const target = (await manager.list()).find(
        (entry) => entry.ref.catalogId === action.catalogId,
      );
      const changed =
        target !== undefined &&
        appCatalog(target) &&
        (action.action === 'remove'
          ? await manager.remove(action.catalogId)
          : await manager.setEnabled(action.catalogId, action.action === 'enable'));
      if (!changed)
        return c.json(
          {
            error: {
              code: 'catalog_not_found',
              message: 'That catalog is not installed.',
            },
          },
          404,
        );
    }
    return c.json({ ok: true });
  });
  app.get('/relevance', async (c) => {
    const relevance = await ctx.relevance.status();
    const selected = relevance.models.find((model) => model.id === relevance.modelId);
    const progress = relevance.progress;
    return c.json(
      AppKnowledgeRelevanceSchema.parse({
        ready: selected?.installed === true,
        downloading: progress !== undefined,
        percent:
          progress && progress.bytesTotal > 0
            ? Math.min(100, (progress.bytesDone / progress.bytesTotal) * 100)
            : null,
        downloadBytes:
          selected && !selected.installed && relevance.status !== 'blocked-network'
            ? selected.approxBytes
            : null,
      }),
    );
  });
  app.post('/retrieve', async (c) => {
    const query = AppKnowledgeQuerySchema.parse(await c.req.json());
    const required = query.rerank === 'required';
    // The app's own passages (a person's notes), already past the app's bar.
    const own: Passage[] = (query.candidates ?? []).map((candidate) => ({
      uri: candidate.uri,
      title: candidate.title,
      text: candidate.text,
      // The schema admits only well-formed knowledge://local/ references.
      catalogId: parseKnowledgeUri(candidate.uri)!.catalogId,
      version: 'local',
    }));
    const manager = ctx.knowledge!;
    const installed = await manager.list();
    const enabled = installed.filter(searchable(query.catalogs));
    if (enabled.some((entry) => !entry.mounted)) return unavailable(c);
    const catalogs = catalogIds(enabled);
    const notSearched = await leftOut(
      query.filter,
      catalogIds(installed.filter(accountable(query.catalogs))),
    );
    if (enabled.length === 0 && own.length === 0)
      return c.json({ reranked: true as const, passages: [], ...notSearched });
    const activeModel = await ctx.relevance.forSurface('search', {
      enabled: true,
    });
    if (!activeModel && required)
      return c.json(
        {
          error: {
            code: 'reranker_required',
            message: 'Download the relevance model in AI settings before using knowledge catalogs.',
          },
        },
        409,
      );
    c.req.raw.signal.throwIfAborted();
    const hits = !enabled.length
      ? []
      : await manager.searchUnified(query.query, {
          vector: null,
          localModelsOnly: true,
          maxResults: 24,
          queryEmbedBudgetMs: 5000,
          catalogs,
          ...(query.spatial ? { spatial: query.spatial } : {}),
          ...(query.filter ? { filter: query.filter } : {}),
          // Let the reranker choose among an article's sections: one passage per
          // article, picked by embedding similarity, sent an infobox in place of
          // the history the person asked about.
          chunksPerDocument: 3,
        });
    c.req.raw.signal.throwIfAborted();
    const candidates: Array<{ hit: UnifiedSearchResult; passage: Passage }> = [];
    for (const hit of hits.slice(0, 24)) {
      if (!hit.uri) continue;
      // Without the model, skip what the unjudged bar would drop anyway.
      if (!activeModel && !admitsUnjudgedKnowledge(hit)) continue;
      const citation = await manager.resolveCitation(hit.uri);
      if (!citation.ok) continue;
      const text = (citation.chunk?.text ?? citation.markdown ?? '').slice(0, 6000);
      if (!text) continue;
      candidates.push({
        hit,
        passage: {
          uri: hit.uri,
          title: citation.title.slice(0, 256),
          text,
          catalogId: citation.uri.catalogId,
          version: citation.catalogVersion,
        },
      });
    }
    const fit = (ranked: readonly Passage[]): Passage[] => {
      const selected: Passage[] = [];
      let remaining = query.maxCharacters;
      for (const passage of ranked) {
        if (!remaining || selected.length >= query.maxResults) break;
        const text = passage.text.slice(0, remaining);
        selected.push({ ...passage, text });
        remaining -= text.length;
      }
      return selected;
    };
    // `auto` without a usable model: Gezel's own bar, in fused order, taking
    // turns with the app's passages (the two share no score).
    const unjudged = () =>
      c.json(
        AppKnowledgeRetrievalSchema.parse({
          reranked: false,
          passages: fit(
            interleave(
              candidates
                .filter(({ hit }) => admitsUnjudgedKnowledge(hit))
                .map(({ passage }) => passage),
              own,
            ),
          ),
          ...notSearched,
        }),
      );
    if (!activeModel) return unjudged();
    // One judgement over catalog and app passages, held to the same bar.
    const pool = [...candidates.map(({ passage }) => passage), ...own];
    if (!pool.length) return c.json({ reranked: true as const, passages: [], ...notSearched });
    const result = await ctx.relevance.scorer.score({
      model: activeModel.model,
      query: query.query,
      passages: pool.map((passage) => passage.text),
      waitForLoad: true,
      budgetMs: 30_000,
    });
    c.req.raw.signal.throwIfAborted();
    if (
      result.status !== 'scored' ||
      result.scores?.length !== pool.length ||
      result.scores.some((score) => score === null || !Number.isFinite(score))
    ) {
      if (!required) return unjudged();
      return c.json(
        {
          error: {
            code: 'reranker_required',
            message: 'The relevance model could not score every passage. Retry the request.',
          },
        },
        409,
      );
    }
    const ordered = pool
      .map((passage, index) => ({ passage, score: result.scores![index]! }))
      .filter(({ score }) => !activeModel.thresholds || score >= activeModel.thresholds.keep)
      .sort((a, b) => b.score - a.score);
    return c.json(
      AppKnowledgeRetrievalSchema.parse({
        reranked: true,
        passages: fit(ordered.map(({ passage }) => passage)),
        ...notSearched,
      }),
    );
  });
  app.post('/articles', async (c) => {
    const query = AppKnowledgeArticleQuerySchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const installed = await manager.list();
    const enabled = installed.filter(searchable(query.catalogs));
    if (enabled.some((entry) => !entry.mounted)) return unavailable(c);
    const catalogs = catalogIds(enabled);
    const notSearched = await leftOut(
      query.filter,
      catalogIds(installed.filter(accountable(query.catalogs))),
    );
    if (enabled.length === 0)
      return c.json(AppKnowledgeArticleListSchema.parse({ articles: [], ...notSearched }));
    c.req.raw.signal.throwIfAborted();
    const hits = await manager.searchUnified(query.query, {
      ...articleSearchOptions(query),
      catalogs,
    });
    c.req.raw.signal.throwIfAborted();
    const articles = await listArticles(hits, query, (catalogId, documentId) =>
      manager.getDocument(catalogId, documentId),
    );
    return c.json(AppKnowledgeArticleListSchema.parse({ articles, ...notSearched }));
  });
  app.post('/places', async (c) => {
    const query = AppKnowledgePlacesQuerySchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const installed = await manager.list();
    if (installed.some((entry) => searchable(query.catalogs)(entry) && !entry.mounted))
      return unavailable(c);
    return c.json(
      AppKnowledgePlacesSchema.parse(
        await manager.places(query, catalogIds(installed.filter(accountable(query.catalogs)))),
      ),
    );
  });
  app.post('/fields', async (c) => {
    const query = AppKnowledgeFieldsQuerySchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const enabled = (await manager.list()).filter(searchable(query.catalogs));
    if (enabled.some((entry) => !entry.mounted)) return unavailable(c);
    const fields = await manager.fields({ catalogs: catalogIds(enabled) });
    return c.json(AppKnowledgeFieldsSchema.parse(appFields(fields)));
  });
  app.post('/counts', async (c) => {
    const query = AppKnowledgeCountsQuerySchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const installed = await manager.list();
    if (installed.some((entry) => searchable(query.catalogs)(entry) && !entry.mounted))
      return unavailable(c);
    const counts = await manager.counts({
      ...query,
      catalogs: catalogIds(installed.filter(accountable(query.catalogs))),
    });
    return c.json(AppKnowledgeCountsSchema.parse(appCounts(counts)));
  });
  app.post('/article', async (c) => {
    const request = AppKnowledgeArticleReadSchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const notFound = () =>
      c.json(
        {
          error: {
            code: 'article_not_found',
            message: 'That article is not in an enabled knowledge catalog.',
          },
        },
        404,
      );
    const uri = articleUri(request.uri.trim());
    const parsed = parseKnowledgeUri(uri);
    if (!parsed) return notFound();
    // Only an article an app could have been shown: an enabled, app-visible catalog's.
    const entry = (await manager.list()).find(
      (candidate) => candidate.ref.catalogId === parsed.catalogId,
    );
    if (!entry?.enabled || !entry.mounted || !appCatalog(entry)) return notFound();
    const citation = await manager.resolveCitation(uri);
    if (!citation.ok || citation.markdown === undefined) return notFound();
    const document =
      request.details || request.fields
        ? await manager.getDocument(parsed.catalogId, parsed.documentId)
        : null;
    return c.json(
      AppKnowledgeArticleSchema.parse(
        readArticle(
          {
            uri,
            catalogId: parsed.catalogId,
            title: citation.title,
            markdown: citation.markdown,
            fields: document?.fields,
          },
          request,
          document && request.details
            ? articleDetails(document, manager.mountedCatalog(parsed.catalogId)?.license)
            : undefined,
        ),
      ),
    );
  });
  return app;
}
