import {
  type AppKnowledgeAction,
  AppKnowledgeActionSchema,
  type AppKnowledgeArticle,
  type AppKnowledgeArticleList,
  AppKnowledgeArticleListSchema,
  type AppKnowledgeArticleQuery,
  AppKnowledgeArticleQuerySchema,
  type AppKnowledgeArticleRead,
  AppKnowledgeArticleReadSchema,
  AppKnowledgeArticleSchema,
  type AppKnowledgeCounts,
  type AppKnowledgeCountsQuery,
  AppKnowledgeCountsQuerySchema,
  AppKnowledgeCountsSchema,
  type AppKnowledgeFields,
  type AppKnowledgeFieldsQuery,
  AppKnowledgeFieldsQuerySchema,
  AppKnowledgeFieldsSchema,
  type AppKnowledgePlaces,
  type AppKnowledgePlacesQuery,
  AppKnowledgePlacesQuerySchema,
  AppKnowledgePlacesSchema,
  type AppKnowledgeQuery,
  AppKnowledgeQuerySchema,
  type AppKnowledgeRelevance,
  AppKnowledgeRelevanceSchema,
  type AppKnowledgeRetrieval,
  AppKnowledgeRetrievalSchema,
  type AppKnowledgeState,
  AppKnowledgeStateSchema,
} from '@bendyline/gezel-client/app-models';
import { GezelSdkError, errorFromResponse } from './errors.js';
import { interleaveKnowledgeCandidates } from './knowledge-candidates.js';
import type { RequestOptions } from './types.js';

/** What `retrieve` takes. `rerank` defaults to `auto`. */
export type KnowledgeRetrieveInput = Omit<AppKnowledgeQuery, 'rerank'> & {
  rerank?: AppKnowledgeQuery['rerank'];
};

/** Catalog state, plus the one thing an app may offer to improve results. */
export interface KnowledgeState extends AppKnowledgeState {
  /**
   * A one-time model download that ranks passages better. Offered while a
   * catalog is enabled and the relevance model is missing; null when it is
   * installed, cannot be downloaded here, or no catalog would use it. Start it
   * with `update({ action: 'prepare-reranker' })`; `downloading` while it runs.
   * Name it for people as better results, never as a reranker.
   */
  improvement: {
    downloadBytes: number;
    downloading: boolean;
    percent: number | null;
  } | null;
}

/** What a Gezel answers to a field it does not know: 422 from the daemon, 400 from some transports. */
const isRefused = (error: unknown): error is GezelSdkError =>
  error instanceof GezelSdkError && (error.status === 400 || error.status === 422);

/**
 * The query passed this SDK's own schema, so a Gezel that refuses one with a
 * `filter` predates filters. Say that, and never search without the filter
 * instead: the answer would look filtered and not be.
 */
const filtersUnsupported = (error: unknown): unknown =>
  isRefused(error)
    ? new GezelSdkError(
        'This Gezel cannot filter knowledge by fields. Update Gezel and try again.',
        {
          code: 'unsupported',
          ...(error.status ? { status: error.status } : {}),
          cause: error,
        },
      )
    : error;

/** Narrow catalog authority. Never accepts file paths, URLs, or project IDs. */
export class KnowledgeClient {
  private readonly token: () => string;
  constructor(
    private readonly baseUrl: string,
    /** A function when the token can change, as it does after `GezelApp.requestScopes`. */
    token: string | (() => string),
    private readonly fetchFn: typeof fetch,
  ) {
    this.token = typeof token === 'string' ? () => token : token;
  }
  private async request(
    path: string,
    body: unknown | undefined,
    opts: RequestOptions,
  ): Promise<unknown> {
    const response = await this.fetchFn(`${this.baseUrl}/v1/knowledge/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${this.token()}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: opts.signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    if (!response.body)
      throw new GezelSdkError('Knowledge response has no body', {
        code: 'invalid_response',
      });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 4 * 1024 * 1024)
          throw new GezelSdkError('Knowledge response exceeds the budget', {
            code: 'invalid_response',
          });
        text += decoder.decode(chunk.value, { stream: true });
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  /** Set once a Gezel rejects `rerank: 'auto'`; it predates the mode. */
  private autoUnsupported = false;
  /** Set once a Gezel rejects `candidates`; it predates them. */
  private candidatesUnsupported = false;

  async state(opts: RequestOptions = {}): Promise<KnowledgeState> {
    const [raw, relevance] = await Promise.all([
      this.request('state', undefined, opts),
      this.relevance(opts),
    ]);
    const state = AppKnowledgeStateSchema.parse(raw);
    const used = state.catalogs.some(
      (catalog) => catalog.enabled && catalog.installedVersion !== null,
    );
    return {
      ...state,
      improvement:
        used && relevance && !relevance.ready && relevance.downloadBytes !== null
          ? {
              downloadBytes: relevance.downloadBytes,
              downloading: relevance.downloading,
              percent: relevance.percent,
            }
          : null,
    };
  }

  /**
   * Null from a Gezel that predates the route — a 404, or the UI shell's HTML
   * when that Gezel serves its interface for unknown paths. The offer is
   * optional, so no failure here may fail `state()`.
   */
  private async relevance(opts: RequestOptions): Promise<AppKnowledgeRelevance | null> {
    try {
      return AppKnowledgeRelevanceSchema.parse(await this.request('relevance', undefined, opts));
    } catch {
      opts.signal?.throwIfAborted();
      return null;
    }
  }
  async update(action: AppKnowledgeAction, opts: RequestOptions = {}): Promise<void> {
    const result = await this.request('update', AppKnowledgeActionSchema.parse(action), opts);
    if (
      typeof result !== 'object' ||
      result === null ||
      Object.keys(result).length !== 1 ||
      (result as { ok?: unknown }).ok !== true
    )
      throw new GezelSdkError('Invalid knowledge update response', {
        code: 'invalid_response',
      });
  }
  /**
   * Reference passages for a query. `auto` (the default) ranks them with the
   * relevance model when it is installed, and otherwise returns only what
   * Gezel's own bar for unranked passages admits — never an error for the
   * missing model. `required` refuses without it.
   *
   * `candidates` are the app's own passages (`knowledge://local/…`), ranked
   * with the catalogs' under one judgement. A Gezel that predates them gets
   * the query without them, and they take turns with its passages here.
   *
   * `filter` keeps to articles whose typed fields pass; `fields` lists what
   * there is to ask for. `notSearched` in the answer names the catalogs that
   * lack one of the fields, which were left out. A Gezel that predates filters
   * refuses with `unsupported`.
   */
  async retrieve(
    input: KnowledgeRetrieveInput,
    opts: RequestOptions = {},
  ): Promise<AppKnowledgeRetrieval> {
    const query = AppKnowledgeQuerySchema.parse({ ...input, rerank: input.rerank ?? 'auto' });
    // A Gezel that knows filters knows `candidates` and `auto` too: nothing to fall back to.
    if (query.filter) return this.filtered(query, () => this.send(query, opts));
    const { candidates, ...catalogs } = query;
    if (!candidates?.length) return this.retrieveCatalogs(catalogs, opts);
    if (!this.candidatesUnsupported) {
      try {
        return await this.send(query, opts);
      } catch (error) {
        // The query passed this schema, so an older Gezel can only be
        // rejecting `candidates` (or `auto`, which is older still).
        if (!isRefused(error)) throw error;
        this.candidatesUnsupported = true;
      }
    }
    return interleaveKnowledgeCandidates(
      await this.retrieveCatalogs(catalogs, opts),
      candidates,
      query,
    );
  }

  /**
   * Run a query that may have a `filter`, with a clear error from a Gezel that
   * predates filters. One that ignored the filter would not say which catalogs
   * it left out, so an answer without that is not taken for a filtered one.
   */
  private async filtered<Answer extends { notSearched?: unknown }>(
    query: { filter?: unknown },
    run: () => Promise<Answer>,
  ): Promise<Answer> {
    if (!query.filter) return run();
    let answer: Answer;
    try {
      answer = await run();
    } catch (error) {
      throw filtersUnsupported(error);
    }
    if (!answer.notSearched)
      throw new GezelSdkError('Knowledge was not filtered', { code: 'invalid_response' });
    return answer;
  }

  private async retrieveCatalogs(
    query: AppKnowledgeQuery,
    opts: RequestOptions,
  ): Promise<AppKnowledgeRetrieval> {
    if (query.rerank === 'auto' && this.autoUnsupported)
      return this.retrieveLegacyAuto(query, opts);
    try {
      return await this.send(query, opts);
    } catch (error) {
      // The query passed this schema, so an older Gezel can only be rejecting
      // `auto` (422 from the daemon, 400 from some transports).
      if (query.rerank === 'auto' && isRefused(error)) {
        this.autoUnsupported = true;
        return this.retrieveLegacyAuto(query, opts);
      }
      throw error;
    }
  }

  /** `auto` against a Gezel that only knows `required`: no model, no passages. */
  private async retrieveLegacyAuto(
    query: AppKnowledgeQuery,
    opts: RequestOptions,
  ): Promise<AppKnowledgeRetrieval> {
    try {
      return await this.send({ ...query, rerank: 'required' }, opts);
    } catch (error) {
      if (error instanceof GezelSdkError && error.code === 'reranker_required')
        return { reranked: false, passages: [] };
      throw error;
    }
  }

  /**
   * The articles in enabled catalogs that bear on a query, best first, as a
   * title and a line each: for an app's model to choose what to read with
   * `article`. Not held to the relevance bar; the model judges the list. A
   * Gezel that predates articles refuses with a 404.
   *
   * `spatial` keeps to articles about places in a circle, `catalogs` to some of
   * the enabled ones, and `passages` returns the parts that matched, for an app
   * with a bar of its own. A Gezel that predates those refuses with a 400.
   *
   * `filter` works as it does for `retrieve`, and `fields` adds what each
   * article says of its typed fields.
   */
  async articles(
    input: AppKnowledgeArticleQuery,
    opts: RequestOptions = {},
  ): Promise<AppKnowledgeArticleList> {
    const query = AppKnowledgeArticleQuerySchema.parse(input);
    const result = await this.filtered(query, async () =>
      AppKnowledgeArticleListSchema.parse(await this.request('articles', query, opts)),
    );
    if (
      result.articles.length > query.maxResults ||
      result.articles.some(
        (article) =>
          !article.uri.startsWith('knowledge://') ||
          (article.passages?.length ?? 0) > (query.passages ?? 0),
      )
    )
      throw new GezelSdkError('Knowledge articles exceed the request', {
        code: 'invalid_response',
      });
    return result;
  }

  /**
   * One article from an enabled catalog, a page at a time from `offset`;
   * `nextOffset` is null on the last page. Refused with a 404
   * (`article_not_found`) for an article no enabled catalog holds. `details`
   * adds its source, credit and licence, which an app that shows the text owes
   * its reader, and where its subject is. `fields` adds its typed fields.
   */
  async article(
    input: AppKnowledgeArticleRead,
    opts: RequestOptions = {},
  ): Promise<AppKnowledgeArticle> {
    const read = AppKnowledgeArticleReadSchema.parse(input);
    const result = AppKnowledgeArticleSchema.parse(await this.request('article', read, opts));
    if (result.text.length > read.maxCharacters)
      throw new GezelSdkError('Knowledge article exceeds the requested budget', {
        code: 'invalid_response',
      });
    return result;
  }

  /**
   * The articles about places in an area (a circle, or one or two rectangles),
   * the best known or the nearest first, up to `limit`. Reads no search model,
   * so it answers in a few milliseconds. A Gezel that predates it refuses with
   * a 404. `filter` and `fields` work as they do for `articles`.
   */
  async places(
    input: AppKnowledgePlacesQuery,
    opts: RequestOptions = {},
  ): Promise<AppKnowledgePlaces> {
    const query = AppKnowledgePlacesQuerySchema.parse(input);
    const result = await this.filtered(query, async () =>
      AppKnowledgePlacesSchema.parse(await this.request('places', query, opts)),
    );
    if (
      result.places.length > query.limit ||
      result.places.some((place) => !place.uri.startsWith('knowledge://'))
    )
      throw new GezelSdkError('Knowledge places exceed the request', {
        code: 'invalid_response',
      });
    return result;
  }

  /**
   * The typed fields that enabled catalogs declare: what a `filter` can ask
   * for, with a name to show. Catalogs that declare the same id and type share
   * one field; the same id with two types is two. A Gezel that predates it
   * refuses with a 404.
   */
  async fields(
    input: AppKnowledgeFieldsQuery = {},
    opts: RequestOptions = {},
  ): Promise<AppKnowledgeFields> {
    const query = AppKnowledgeFieldsQuerySchema.parse(input);
    return AppKnowledgeFieldsSchema.parse(await this.request('fields', query, opts));
  }

  /**
   * How many articles have each value of a field, for a list to choose from:
   * the most common first, up to `limit`, exact, and added up over catalogs.
   * `period` counts a date field by year or month. A Gezel that predates it
   * refuses with a 404.
   */
  async counts(
    input: AppKnowledgeCountsQuery,
    opts: RequestOptions = {},
  ): Promise<AppKnowledgeCounts> {
    const query = AppKnowledgeCountsQuerySchema.parse(input);
    const result = AppKnowledgeCountsSchema.parse(await this.request('counts', query, opts));
    if (result.values.length > query.limit)
      throw new GezelSdkError('Knowledge counts exceed the request', {
        code: 'invalid_response',
      });
    return result;
  }

  private async send(
    query: AppKnowledgeQuery,
    opts: RequestOptions,
  ): Promise<AppKnowledgeRetrieval> {
    const result = AppKnowledgeRetrievalSchema.parse(await this.request('retrieve', query, opts));
    if (query.rerank === 'required' && !result.reranked)
      throw new GezelSdkError('Knowledge passages were not ranked', {
        code: 'invalid_response',
      });
    if (
      result.passages.length > query.maxResults ||
      result.passages.some(
        (passage) => !passage.uri.startsWith('knowledge://') || !passage.text.length,
      ) ||
      result.passages.reduce((total, passage) => total + passage.text.length, 0) >
        query.maxCharacters
    )
      throw new GezelSdkError('Knowledge passages exceed the requested budget', {
        code: 'invalid_response',
      });
    return result;
  }
}
