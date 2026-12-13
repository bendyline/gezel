import { type UnifiedSearchResult, parseKnowledgeUri } from '@bendyline/gezel';
import {
  AppKnowledgeActionSchema,
  AppKnowledgeArticleListSchema,
  AppKnowledgeArticleQuerySchema,
  AppKnowledgeArticleReadSchema,
  AppKnowledgeArticleSchema,
  type AppKnowledgeArticleSummary,
  AppKnowledgeQuerySchema,
  AppKnowledgeRelevanceSchema,
  AppKnowledgeRetrievalSchema,
  type AppKnowledgeState,
  AppKnowledgeStateSchema,
} from '@bendyline/gezel/app-models';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { admitsUnjudgedKnowledge } from '../../knowledge/admission.js';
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

/** An article's reference: a passage reference with its fragment dropped. */
function articleUri(uri: string): string {
  const hash = uri.indexOf('#');
  return hash === -1 ? uri : uri.slice(0, hash);
}

/** The catalog's summary of an article, or the first sentence of its lead. */
function describe(summary: string | null, markdown: string): string | null {
  const stated = summary?.replace(/\s+/g, ' ').trim();
  if (stated) return stated.slice(0, 400);
  const lead = markdown
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    // A heading, list, table, quote or picture is not the lead; "**Yakima** is…" is.
    .find((block) => block && !/^(?:#|[-*+]\s|[|>]|\d+[.)]\s|!\[)/.test(block));
  if (!lead) return null;
  const sentence = lead.replace(/\s+/g, ' ').replace(/\*\*|__|\[([^\]]*)\]\([^)]*\)/g, '$1');
  const end = sentence.search(/[.!?](?:\s|$)/);
  return (end > 0 ? sentence.slice(0, end + 1) : sentence).slice(0, 400);
}

/** Where a page of `text` from `offset` ends: at a paragraph break in its second half, if one. */
function pageEnd(text: string, offset: number, maxCharacters: number): number {
  const limit = Math.min(text.length, offset + maxCharacters);
  if (limit === text.length) return limit;
  const paragraph = text.lastIndexOf('\n\n', limit - 2);
  return paragraph > offset + maxCharacters / 2 ? paragraph + 2 : limit;
}

/** Search hits per article listed: enough that one article's sections do not crowd others out. */
const ARTICLE_HITS_PER_RESULT = 3;

/** Public app surface: registered catalogs and reference passages only. */
export function v1KnowledgeRoutes(ctx: Pick<ServiceContext, 'knowledge' | 'relevance'>): Hono {
  const app = new Hono();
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
    const enabled = installed.filter((entry) => entry.enabled && appCatalog(entry));
    if (enabled.some((entry) => !entry.mounted))
      return c.json(
        {
          error: {
            code: 'knowledge_unavailable',
            message: 'An enabled knowledge catalog is unavailable.',
          },
        },
        409,
      );
    if (enabled.length === 0 && own.length === 0)
      return c.json({ reranked: true as const, passages: [] });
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
          catalogs: enabled.map((entry) => entry.ref.catalogId),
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
        }),
      );
    if (!activeModel) return unjudged();
    // One judgement over catalog and app passages, held to the same bar.
    const pool = [...candidates.map(({ passage }) => passage), ...own];
    if (!pool.length) return c.json({ reranked: true as const, passages: [] });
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
      }),
    );
  });
  app.post('/articles', async (c) => {
    const query = AppKnowledgeArticleQuerySchema.parse(await c.req.json());
    const manager = ctx.knowledge!;
    const enabled = (await manager.list()).filter((entry) => entry.enabled && appCatalog(entry));
    if (enabled.some((entry) => !entry.mounted))
      return c.json(
        {
          error: {
            code: 'knowledge_unavailable',
            message: 'An enabled knowledge catalog is unavailable.',
          },
        },
        409,
      );
    if (enabled.length === 0) return c.json(AppKnowledgeArticleListSchema.parse({ articles: [] }));
    c.req.raw.signal.throwIfAborted();
    const hits = await manager.searchUnified(query.query, {
      vector: null,
      localModelsOnly: true,
      maxResults: query.maxResults * ARTICLE_HITS_PER_RESULT,
      queryEmbedBudgetMs: 5000,
      catalogs: enabled.map((entry) => entry.ref.catalogId),
      chunksPerDocument: 1,
    });
    c.req.raw.signal.throwIfAborted();
    const articles: AppKnowledgeArticleSummary[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      if (articles.length >= query.maxResults) break;
      if (!hit.uri || hit.media) continue;
      const uri = articleUri(hit.uri);
      const parsed = parseKnowledgeUri(uri);
      if (!parsed || seen.has(uri)) continue;
      seen.add(uri);
      const document = await manager
        .getDocument(parsed.catalogId, parsed.documentId)
        .catch(() => null);
      if (!document) continue;
      articles.push({
        uri,
        catalogId: parsed.catalogId,
        title: document.title.slice(0, 256),
        description: describe(document.summary, document.markdown),
      });
    }
    return c.json(AppKnowledgeArticleListSchema.parse({ articles }));
  });
  app.post('/article', async (c) => {
    const request = AppKnowledgeArticleReadSchema.parse(await c.req.json());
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
    const entry = (await ctx.knowledge!.list()).find(
      (candidate) => candidate.ref.catalogId === parsed.catalogId,
    );
    if (!entry?.enabled || !entry.mounted || !appCatalog(entry)) return notFound();
    const citation = await ctx.knowledge!.resolveCitation(uri);
    if (!citation.ok || citation.markdown === undefined) return notFound();
    const markdown = citation.markdown;
    const offset = Math.min(request.offset ?? 0, markdown.length);
    const end = pageEnd(markdown, offset, request.maxCharacters);
    return c.json(
      AppKnowledgeArticleSchema.parse({
        uri,
        catalogId: parsed.catalogId,
        title: citation.title.slice(0, 256),
        text: markdown.slice(offset, end),
        offset,
        nextOffset: end < markdown.length ? end : null,
        totalCharacters: markdown.length,
      }),
    );
  });
  return app;
}
