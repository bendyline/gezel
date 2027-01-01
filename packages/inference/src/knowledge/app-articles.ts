/**
 * What the app knowledge surface makes of catalog documents: an article list
 * from search hits, one page of an article, and the places in an area. The
 * daemon's routes (`http/routes/v1-knowledge.ts`) and the phone's host
 * (`capacitor/src/knowledge/manager.ts`) both answer through these, so an app
 * reads the same catalog the same way on either. Platform-neutral: no Node,
 * no HTTP, and the caller has already decided which catalogs may answer.
 */
import {
  type KnowledgeCountsResponse,
  type KnowledgeFieldInfo,
  type KnowledgeFieldValues,
  type KnowledgeLocation,
  type KnowledgeNotSearched,
  type UnifiedSearchResult,
  formatKnowledgeUri,
  parseKnowledgeUri,
} from '@bendyline/gezel';
import { placeFacts } from '@bendyline/gezel-knowledge/browser';
import type {
  AppKnowledgeArticle,
  AppKnowledgeArticleDetails,
  AppKnowledgeArticleQuery,
  AppKnowledgeArticleRead,
  AppKnowledgeArticleSummary,
  AppKnowledgeCounts,
  AppKnowledgeFields,
  AppKnowledgeLocation,
  AppKnowledgeNotSearched,
  AppKnowledgePassage,
  AppKnowledgePlace,
  AppKnowledgePlaces,
  AppKnowledgePlacesQuery,
} from '@bendyline/gezel/app-models';
import { type FieldCatalog, answeringCatalogs } from './catalog-fields.js';
import type { KnowledgeCatalogHost } from './catalog-host.js';
import { spatialDocumentIdentity } from './spatial-query.js';

/** Search hits per article listed: enough that one article's sections do not crowd others out. */
const ARTICLE_HITS_PER_RESULT = 3;
const MAX_TITLE = 256;
const MAX_DESCRIPTION = 400;
const MAX_PASSAGE = 4000;

/** An article's reference: a passage reference with its fragment dropped. */
export function articleUri(uri: string): string {
  const hash = uri.indexOf('#');
  return hash === -1 ? uri : uri.slice(0, hash);
}

/** The catalog's summary of an article, or the first sentence of its lead. */
export function describeArticle(summary: string | null | undefined, markdown = ''): string | null {
  const stated = summary?.replace(/\s+/g, ' ').trim();
  if (stated) return stated.slice(0, MAX_DESCRIPTION);
  const lead = markdown
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    // A heading, list, table, quote or picture is not the lead; "**Yakima** is…" is.
    .find((block) => block && !/^(?:#|[-*+]\s|[|>]|\d+[.)]\s|!\[)/.test(block));
  if (!lead) return null;
  const sentence = lead.replace(/\s+/g, ' ').replace(/\*\*|__|\[([^\]]*)\]\([^)]*\)/g, '$1');
  const end = sentence.search(/[.!?](?:\s|$)/);
  return (end > 0 ? sentence.slice(0, end + 1) : sentence).slice(0, MAX_DESCRIPTION);
}

const appLocation = (location: KnowledgeLocation): AppKnowledgeLocation => ({
  id: location.id,
  latitude: location.latitude,
  longitude: location.longitude,
});

/** The catalogs a filter left out, as an app knows them: by catalog id. */
export const appNotSearched = (
  catalogs: readonly KnowledgeNotSearched[],
): AppKnowledgeNotSearched[] => catalogs.map(({ catalogId, fields }) => ({ catalogId, fields }));

/** What the catalogs declare, as an app is told it. */
export const appFields = (fields: readonly KnowledgeFieldInfo[]): AppKnowledgeFields => ({
  fields: fields.map(({ many, catalogs, ...field }) => ({
    ...field,
    many: Boolean(many),
    catalogs: catalogs.map(({ catalogId }) => catalogId),
  })),
});

/** The counts of a field's values, as an app is told them. */
export const appCounts = ({
  field: _,
  notSearched,
  ...counts
}: KnowledgeCountsResponse): AppKnowledgeCounts => ({
  ...counts,
  notSearched: appNotSearched(notSearched),
});

// ── search ────────────────────────────────────────────────────────────────

/** What to ask the catalog search for, to list this many articles with their passages. */
export function articleSearchOptions(query: AppKnowledgeArticleQuery) {
  const passages = query.passages ?? 1;
  return {
    vector: null,
    localModelsOnly: true,
    maxResults: query.maxResults * Math.max(ARTICLE_HITS_PER_RESULT, passages),
    queryEmbedBudgetMs: 5000,
    chunksPerDocument: passages,
    ...(query.spatial ? { spatial: query.spatial } : {}),
    ...(query.filter ? { filter: query.filter } : {}),
  };
}

function passageOf(hit: UnifiedSearchResult, articleTitle: string): AppKnowledgePassage | null {
  const text = hit.snippet?.trim().slice(0, MAX_PASSAGE);
  if (!hit.uri || !text) return null;
  // A passage's title is its article's, then the sections it is in: the first
  // of them repeats the article's own heading.
  const sections = hit.title.startsWith(`${articleTitle} › `)
    ? hit.title
        .slice(articleTitle.length + 3)
        .split(' › ')
        .filter((section, index) => index > 0 || section !== articleTitle)
    : [];
  return {
    uri: hit.uri,
    heading: sections.length ? sections.join(' › ').slice(0, MAX_DESCRIPTION) : null,
    text,
    match: hit.arm === 'vector' ? 'meaning' : 'words',
  };
}

/** The articles the hits belong to, each once, in the order the search ranked them. */
export async function listArticles(
  hits: readonly UnifiedSearchResult[],
  query: AppKnowledgeArticleQuery,
  getDocument: (
    catalogId: string,
    documentId: string,
  ) => Promise<{
    title: string;
    summary?: string | null;
    markdown: string;
    meta?: Record<string, unknown> | null;
    fields?: KnowledgeFieldValues;
  } | null>,
): Promise<AppKnowledgeArticleSummary[]> {
  const found = new Map<string, UnifiedSearchResult[]>();
  for (const hit of hits) {
    if (!hit.uri || hit.media) continue;
    const uri = articleUri(hit.uri);
    const passages = found.get(uri);
    if (passages) passages.push(hit);
    else found.set(uri, [hit]);
  }
  const articles: AppKnowledgeArticleSummary[] = [];
  for (const [uri, passages] of found) {
    if (articles.length >= query.maxResults) break;
    const parsed = parseKnowledgeUri(uri);
    const document =
      parsed && (await getDocument(parsed.catalogId, parsed.documentId).catch(() => null));
    if (!parsed || !document) continue;
    const placed = query.spatial ? passages.find((hit) => hit.matchedLocation) : undefined;
    const advisories =
      query.spatial && placeFacts(document.meta?.place, document.fields).advisories;
    articles.push({
      uri,
      catalogId: parsed.catalogId,
      title: document.title.slice(0, MAX_TITLE),
      description: describeArticle(document.summary, document.markdown),
      ...(placed?.matchedLocation ? { location: appLocation(placed.matchedLocation) } : {}),
      ...(placed?.distanceMeters !== undefined ? { distanceMeters: placed.distanceMeters } : {}),
      ...(advisories ? { advisories } : {}),
      ...(query.passages
        ? {
            passages: passages
              .map((hit) => passageOf(hit, document.title))
              .filter((passage) => passage !== null)
              .slice(0, query.passages),
          }
        : {}),
      ...(query.fields && document.fields ? { fields: document.fields } : {}),
    });
  }
  return articles;
}

// ── reading ───────────────────────────────────────────────────────────────

/** Where a page of `text` from `offset` ends: at a paragraph break in its second half, if one. */
function pageEnd(text: string, offset: number, maxCharacters: number): number {
  const limit = Math.min(text.length, offset + maxCharacters);
  if (limit === text.length) return limit;
  const paragraph = text.lastIndexOf('\n\n', limit - 2);
  return paragraph > offset + maxCharacters / 2 ? paragraph + 2 : limit;
}

/** One page of an article. */
export function readArticle(
  article: {
    uri: string;
    catalogId: string;
    title: string;
    markdown: string;
    fields?: KnowledgeFieldValues;
  },
  request: Pick<AppKnowledgeArticleRead, 'offset' | 'maxCharacters' | 'fields'>,
  details?: AppKnowledgeArticleDetails,
): AppKnowledgeArticle {
  const { markdown } = article;
  const offset = Math.min(request.offset ?? 0, markdown.length);
  const end = pageEnd(markdown, offset, request.maxCharacters);
  return {
    uri: article.uri,
    catalogId: article.catalogId,
    title: article.title.slice(0, MAX_TITLE),
    text: markdown.slice(offset, end),
    offset,
    nextOffset: end < markdown.length ? end : null,
    totalCharacters: markdown.length,
    ...(details ? { details } : {}),
    ...(request.fields && article.fields ? { fields: article.fields } : {}),
  };
}

/** Where an article comes from and what it is about on a map. */
export function articleDetails(
  document: {
    sourceUrl: string | null;
    sourceUpdatedAt: string | null;
    attribution: Record<string, string> | null;
    locations?: readonly KnowledgeLocation[];
  },
  license: string | null | undefined,
): AppKnowledgeArticleDetails {
  // A producer writes the link; only a web page may become one an app opens.
  const sourceUrl =
    document.sourceUrl && /^https?:\/\//i.test(document.sourceUrl) ? document.sourceUrl : null;
  return {
    sourceUrl: sourceUrl && sourceUrl.length <= 2048 ? sourceUrl : null,
    sourceUpdatedAt: document.sourceUpdatedAt?.slice(0, 64) ?? null,
    attribution: document.attribution?.source?.slice(0, MAX_DESCRIPTION) || null,
    license: license?.slice(0, MAX_TITLE) || null,
    locations: (document.locations ?? [])
      .filter((location) => location.role === 'subject')
      .map(appLocation),
  };
}

// ── places ────────────────────────────────────────────────────────────────

/** One catalog that may answer a places query. */
export interface PlacesCatalog extends FieldCatalog {
  topicNames: ReadonlyMap<string, string>;
}

/** The places in an area, over every catalog given, an article two of them hold counted once. */
export async function findPlaces(
  host: Pick<KnowledgeCatalogHost, 'placesIn'>,
  catalogs: readonly PlacesCatalog[],
  query: AppKnowledgePlacesQuery,
): Promise<AppKnowledgePlaces> {
  const area = query.spatial ?? query.bounds ?? [];
  const order = query.order ?? 'prominence';
  const unique = new Map<string, AppKnowledgePlace>();
  let more = false;
  const { catalogs: answering, notSearched } = answeringCatalogs(catalogs, query.filter);
  for (const { key, ref, topicNames } of answering) {
    const { documents, total } = await host.placesIn(key, area, {
      order,
      limit: query.limit,
      ...(query.filter ? { filter: query.filter } : {}),
    });
    more ||= total > documents.length;
    for (const document of documents) {
      const identity = spatialDocumentIdentity(ref.publisherId, ref.catalogId, document.id);
      const known = unique.get(identity);
      if (known && known.prominence >= document.prominence) continue;
      unique.set(identity, {
        uri: formatKnowledgeUri({
          publisherId: ref.publisherId,
          catalogId: ref.catalogId,
          documentId: document.id,
        }),
        catalogId: ref.catalogId,
        title: document.title.slice(0, MAX_TITLE),
        description: describeArticle(document.summary),
        topic: {
          id: document.topicId,
          name: (topicNames.get(document.topicId) ?? document.topicId).slice(0, MAX_TITLE),
        },
        location: appLocation(document.matchedLocation),
        distanceMeters: document.distanceMeters ?? null,
        prominence: document.prominence,
        ...(document.kind ? { kind: document.kind } : {}),
        ...(document.advisories ? { advisories: document.advisories } : {}),
        ...(document.precision ? { precision: document.precision } : {}),
        ...(query.fields && document.fields ? { fields: document.fields } : {}),
      });
    }
  }
  const places = [...unique.values()].sort(
    (a, b) =>
      (order === 'distance' ? (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0) : 0) ||
      b.prominence - a.prominence ||
      (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0),
  );
  return {
    places: places.slice(0, query.limit),
    more: more || places.length > query.limit,
    ...(query.filter ? { notSearched: appNotSearched(notSearched) } : {}),
  };
}
