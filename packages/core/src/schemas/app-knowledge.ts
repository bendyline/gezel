import {
  KNOWLEDGE_FIELD_TYPES,
  KnowledgeBoundsSchema,
  KnowledgeFieldCountSchema,
  KnowledgeFieldFilterSchema,
  KnowledgeFieldIdSchema,
  KnowledgeFieldValuesSchema,
  KnowledgeIdSchema,
  KnowledgeRadiusSchema,
  isLocalKnowledgeUri,
} from '@bendyline/gezk';
import { z } from 'zod';

const label = z.string().min(1).max(256);
const message = z.string().max(2000);
/** Only these catalogs, among those that are enabled; none named means none searched. */
const catalogs = z.array(KnowledgeIdSchema).max(64);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
/**
 * A catalog a `filter` left out, and the fields it lacks: undeclared, or of
 * another type than the filter asks for. An empty list means the catalog could
 * not be opened at all (released SDKs refuse a key of its own for that). An app that shows "nothing found" has
 * to say this too, since these articles were not looked at.
 */
export const AppKnowledgeNotSearchedSchema = z
  .object({ catalogId: KnowledgeIdSchema, fields: z.array(KnowledgeFieldIdSchema).max(64) })
  .strict();
/**
 * In every answer to a query with a `filter`, empty when each catalog was
 * searched; absent otherwise, because an SDK that predates it reads answers
 * strictly.
 */
const notSearched = z.array(AppKnowledgeNotSearchedSchema).max(512).optional();
export const AppKnowledgeCatalogSchema = z
  .object({
    id: KnowledgeIdSchema,
    name: label,
    description: message,
    version: label,
    installedVersion: label.nullable(),
    enabled: z.boolean(),
    updateAvailable: z.boolean(),
    downloadBytes: count,
    documents: count,
    state: z.enum(['available', 'installed', 'downloading', 'error']),
    percent: z.number().min(0).max(100).nullable(),
    message: message.nullable(),
  })
  .strict();
export const AppKnowledgeStateSchema = z
  .object({
    catalogs: z.array(AppKnowledgeCatalogSchema).max(512),
    reranker: z
      .object({
        ready: z.boolean(),
        downloading: z.boolean(),
        message: message.nullable(),
      })
      .strict(),
  })
  .strict();
export const AppKnowledgeActionSchema = z.union([
  z
    .object({
      action: z.enum(['install', 'remove', 'enable', 'disable', 'cancel']),
      catalogId: KnowledgeIdSchema,
    })
    .strict(),
  /**
   * `searchModel: 'skip'` installs a catalog without its query model (487 MB
   * for the published catalogs, more than most of them weigh): it is searched
   * by keyword. Updates keep the choice. A Gezel that predates it refuses the
   * action rather than download the model.
   */
  z
    .object({
      action: z.literal('install'),
      catalogId: KnowledgeIdSchema,
      searchModel: z.enum(['download', 'skip']),
    })
    .strict(),
  z.object({ action: z.literal('prepare-reranker') }).strict(),
]);
/**
 * A passage the app found in its own content, such as one of the person's
 * notes, offered for ranking beside catalog passages. With the relevance
 * model both are judged together and held to the same bar; without it the
 * app's passages count as admitted (the app applied its own bar) and are
 * interleaved with the catalog passages, a catalog passage first. A chosen
 * candidate comes back as a passage whose `catalogId` is its reference's
 * collection and whose `version` is `local`.
 */
export const AppKnowledgeCandidateSchema = z
  .object({
    uri: z
      .string()
      .min(1)
      .max(2048)
      .refine(isLocalKnowledgeUri, 'A candidate must be a knowledge://local/ reference'),
    title: label,
    text: z.string().min(1).max(6000),
  })
  .strict();
const MAX_CANDIDATE_CHARACTERS = 24000;
export const AppKnowledgeQuerySchema = z
  .object({
    query: z.string().min(1).max(8192),
    /**
     * `required` refuses (409 `reranker_required`) without the relevance
     * model. `auto` uses the model when it is installed and otherwise admits
     * only hits that clear Gezel's own bar for unjudged catalog passages.
     */
    rerank: z.enum(['required', 'auto']),
    maxResults: z.number().int().min(1).max(8),
    maxCharacters: z.number().int().min(1).max(24000),
    /** Optional; a Gezel that predates them refuses the query (400/422). */
    candidates: z
      .array(AppKnowledgeCandidateSchema)
      .max(8)
      .refine(
        (candidates) =>
          candidates.reduce((sum, candidate) => sum + candidate.text.length, 0) <=
          MAX_CANDIDATE_CHARACTERS,
        `Candidates may carry at most ${MAX_CANDIDATE_CHARACTERS} characters`,
      )
      .optional(),
    /** Only articles about a place in this circle. A Gezel that predates it refuses the query. */
    spatial: KnowledgeRadiusSchema.optional(),
    /** Only articles whose typed fields pass. A Gezel that predates it refuses the query. */
    filter: KnowledgeFieldFilterSchema.optional(),
    catalogs: catalogs.optional(),
  })
  .strict();
export const AppKnowledgeRetrievalSchema = z
  .object({
    /** False only when an `auto` query was answered without the relevance model. */
    reranked: z.boolean(),
    passages: z
      .array(
        z
          .object({
            uri: z.string().min(1).max(2048),
            title: label,
            text: z.string().max(24000),
            catalogId: KnowledgeIdSchema,
            version: label,
          })
          .strict(),
      )
      .max(8),
    notSearched,
  })
  .strict();
/**
 * `POST /v1/knowledge/articles`: the articles in the person's enabled catalogs
 * that bear on a query, best first, as a title and a line each, for an app's
 * model to choose what to read (`/v1/knowledge/article`). Passages
 * (`/retrieve`) are what to cite at once; articles are what there is to read.
 * Not held to the relevance bar: the model judges a list of titles itself,
 * and the page it wants may rank below the passages a fixed bar admits.
 *
 * `spatial` keeps to articles about a place in a circle, `filter` to those whose
 * typed fields pass, and `catalogs` to some of the enabled ones. `passages` adds
 * the parts of each article that matched, for an app that applies a bar of its
 * own: they are what the search found, not what is known to answer the
 * question. `fields` adds what each article says of its typed fields. A Gezel
 * that predates any of these refuses the query.
 */
export const AppKnowledgeArticleQuerySchema = z
  .object({
    query: z.string().min(1).max(8192),
    maxResults: z.number().int().min(1).max(25),
    spatial: KnowledgeRadiusSchema.optional(),
    filter: KnowledgeFieldFilterSchema.optional(),
    catalogs: catalogs.optional(),
    /** Passages per article. */
    passages: z.number().int().min(1).max(3).optional(),
    fields: z.literal(true).optional(),
  })
  .strict();
/**
 * Why a reader may want warning, or an app may want to leave an article out,
 * in the catalog's own words: `tragedy`. Absent when the catalog does not say.
 */
const advisories = z.array(KnowledgeIdSchema).max(8);
/** Where an article's subject is. `id` is the producer's own id for the point. */
export const AppKnowledgeLocationSchema = z
  .object({
    id: z.string().min(1).max(256),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })
  .strict();
export const AppKnowledgePassageSchema = z
  .object({
    /** The passage's own reference, or the article's when only its title matched. */
    uri: z.string().min(1).max(2048),
    /** The section it is in, outermost first (`History › Construction`); null in the lead. */
    heading: z.string().max(400).nullable(),
    text: z.string().min(1).max(4000),
    /** `meaning`: over the measured bar for its search model. `words`: it shares words with the query. */
    match: z.enum(['meaning', 'words']),
  })
  .strict();
export const AppKnowledgeArticleSummarySchema = z
  .object({
    /** The article's `knowledge://` reference, without a passage fragment. */
    uri: z.string().min(1).max(2048),
    catalogId: KnowledgeIdSchema,
    title: label,
    /** The catalog's one-line summary of the article, when it has one. */
    description: z.string().max(400).nullable(),
    /** With `spatial`: the point that placed it in the circle, and how far that is from the centre. */
    location: AppKnowledgeLocationSchema.optional(),
    distanceMeters: z.number().nonnegative().optional(),
    /** With `spatial`, where the catalog states them. */
    advisories: advisories.optional(),
    /** With `passages`, best first. */
    passages: z.array(AppKnowledgePassageSchema).max(3).optional(),
    /** With `fields`, where the article says anything about one. */
    fields: KnowledgeFieldValuesSchema.optional(),
  })
  .strict();
export const AppKnowledgeArticleListSchema = z
  .object({ articles: z.array(AppKnowledgeArticleSummarySchema).max(25), notSearched })
  .strict();
/**
 * `POST /v1/knowledge/article`: one article from an enabled catalog, a page at
 * a time. `offset` counts characters into its Markdown; a page ends at a
 * paragraph break where one falls in its second half. `details` adds where the
 * text comes from and what it is about on a map, which an app that shows the
 * article owes its reader, and `fields` what it says of its typed fields; a Gezel
 * that predates either refuses the request.
 */
export const AppKnowledgeArticleReadSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    offset: z.number().int().min(0).optional(),
    maxCharacters: z.number().int().min(1).max(24000),
    details: z.literal(true).optional(),
    fields: z.literal(true).optional(),
  })
  .strict();
export const AppKnowledgeArticleDetailsSchema = z
  .object({
    /** The page the article was made from. */
    sourceUrl: z.string().max(2048).nullable(),
    /** When that page was last changed, as the catalog recorded it. */
    sourceUpdatedAt: z.string().max(64).nullable(),
    /** Who to credit, such as "Wikipedia contributors". */
    attribution: z.string().max(400).nullable(),
    /** The catalog's licence, such as "CC BY-SA 4.0". */
    license: label.nullable(),
    /** What the article is about, on a map. */
    locations: z.array(AppKnowledgeLocationSchema).max(256),
  })
  .strict();
export const AppKnowledgeArticleSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    catalogId: KnowledgeIdSchema,
    title: label,
    text: z.string().max(24000),
    offset: z.number().int().min(0),
    /** Where the next page starts; null at the end of the article. */
    nextOffset: z.number().int().min(0).nullable(),
    totalCharacters: z.number().int().min(0),
    details: AppKnowledgeArticleDetailsSchema.optional(),
    /** With `fields`, where the article says anything about one. */
    fields: KnowledgeFieldValuesSchema.optional(),
  })
  .strict();
/**
 * `POST /v1/knowledge/places`: the articles about places in an area, for a map
 * or for what surrounds a person. `spatial` is a circle; `bounds` one rectangle,
 * or two for an area across the antimeridian. An area can hold thousands, so
 * they come best first and up to `limit`: by `prominence` (the default), or by
 * `distance` from a circle's centre. An article in several overlapping catalogs
 * is one place. `filter` and `fields` do what they do for articles, and a Gezel
 * that predates them refuses the query.
 */
export const AppKnowledgePlacesQuerySchema = z
  .object({
    spatial: KnowledgeRadiusSchema.optional(),
    bounds: z.array(KnowledgeBoundsSchema).min(1).max(2).optional(),
    order: z.enum(['prominence', 'distance']).optional(),
    limit: z.number().int().min(1).max(200),
    filter: KnowledgeFieldFilterSchema.optional(),
    catalogs: catalogs.optional(),
    fields: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (query) => (query.spatial === undefined) !== (query.bounds === undefined),
    'Name an area: either spatial or bounds',
  )
  .refine(
    (query) => query.order !== 'distance' || query.spatial !== undefined,
    'Only a circle has a distance to order by',
  );
export const AppKnowledgePlaceSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    catalogId: KnowledgeIdSchema,
    title: label,
    description: z.string().max(400).nullable(),
    /** What the catalog files it under. */
    topic: z.object({ id: KnowledgeIdSchema, name: label }).strict(),
    location: AppKnowledgeLocationSchema,
    /** From the centre of a circle; null for rectangles. */
    distanceMeters: z.number().nonnegative().nullable(),
    /**
     * How well known the subject is, 0 to 1, for ordering and thinning: what the
     * catalog states, or an estimate from how much it holds about the subject.
     */
    prominence: z.number().min(0).max(1),
    /** What the catalog says it is, in its own words: `museum`, `park`. Absent when it does not say. */
    kind: KnowledgeIdSchema.optional(),
    advisories: advisories.optional(),
    /** `area`: the point is only the middle of something larger. Absent when the catalog does not say. */
    precision: z.enum(['spot', 'area']).optional(),
    fields: KnowledgeFieldValuesSchema.optional(),
  })
  .strict();
export const AppKnowledgePlacesSchema = z
  .object({
    places: z.array(AppKnowledgePlaceSchema).max(200),
    /** The area holds more than `limit`. */
    more: z.boolean(),
    notSearched,
  })
  .strict();
/**
 * `POST /v1/knowledge/fields`: the typed fields the person's enabled catalogs
 * declare, which is what a `filter` can ask for. One id with two types is two
 * fields. An older Gezel has no such route (404).
 */
export const AppKnowledgeFieldsQuerySchema = z.object({ catalogs: catalogs.optional() }).strict();
export const AppKnowledgeFieldsSchema = z
  .object({
    fields: z
      .array(
        z
          .object({
            id: KnowledgeFieldIdSchema,
            type: z.enum(KNOWLEDGE_FIELD_TYPES),
            name: label,
            description: message.optional(),
            /** An article may have several values. */
            many: z.boolean(),
            catalogs: z.array(KnowledgeIdSchema).max(512),
          })
          .strict(),
      )
      .max(4096),
  })
  .strict();
/**
 * `POST /v1/knowledge/counts`: how many articles have each value of a field,
 * for a list to pick from. Exact, and added up across catalogs by value id.
 * `period` counts a date field by year or month.
 */
export const AppKnowledgeCountsQuerySchema = z
  .object({
    field: KnowledgeFieldIdSchema,
    period: z.enum(['year', 'month']).optional(),
    filter: KnowledgeFieldFilterSchema.optional(),
    spatial: KnowledgeRadiusSchema.optional(),
    catalogs: catalogs.optional(),
    limit: z.number().int().min(1).max(1000),
  })
  .strict();
export const AppKnowledgeCountsSchema = z
  .object({
    /** Null when none of the catalogs has the field. */
    type: z.enum(KNOWLEDGE_FIELD_TYPES).nullable(),
    /** Articles counted over, those with a value, and those that say they have none. */
    documents: z.number().int().nonnegative(),
    answered: z.number().int().nonnegative(),
    none: z.number().int().nonnegative(),
    values: z.array(KnowledgeFieldCountSchema.strict()).max(1000),
    more: z.boolean(),
    /** Catalogs without the counted field, or without one the filter names. */
    notSearched: z.array(AppKnowledgeNotSearchedSchema).max(512),
  })
  .strict();
/**
 * `GET /v1/knowledge/relevance`: the optional model that ranks passages. A
 * separate route rather than new `/state` fields, because SDKs parse `/state`
 * strictly and older ones would reject an unknown key.
 */
export const AppKnowledgeRelevanceSchema = z
  .object({
    ready: z.boolean(),
    downloading: z.boolean(),
    percent: z.number().min(0).max(100).nullable(),
    /** Approximate download size; null when this Gezel cannot download it. */
    downloadBytes: count,
  })
  .strict();
export type AppKnowledgeState = z.infer<typeof AppKnowledgeStateSchema>;
export type AppKnowledgeRelevance = z.infer<typeof AppKnowledgeRelevanceSchema>;
export type AppKnowledgeAction = z.infer<typeof AppKnowledgeActionSchema>;
export type AppKnowledgeQuery = z.infer<typeof AppKnowledgeQuerySchema>;
export type AppKnowledgeCandidate = z.infer<typeof AppKnowledgeCandidateSchema>;
export type AppKnowledgeRetrieval = z.infer<typeof AppKnowledgeRetrievalSchema>;
export type AppKnowledgeArticleQuery = z.infer<typeof AppKnowledgeArticleQuerySchema>;
export type AppKnowledgeArticleSummary = z.infer<typeof AppKnowledgeArticleSummarySchema>;
export type AppKnowledgeArticleList = z.infer<typeof AppKnowledgeArticleListSchema>;
export type AppKnowledgeArticleRead = z.infer<typeof AppKnowledgeArticleReadSchema>;
export type AppKnowledgeArticle = z.infer<typeof AppKnowledgeArticleSchema>;
export type AppKnowledgeArticleDetails = z.infer<typeof AppKnowledgeArticleDetailsSchema>;
export type AppKnowledgeLocation = z.infer<typeof AppKnowledgeLocationSchema>;
export type AppKnowledgePassage = z.infer<typeof AppKnowledgePassageSchema>;
export type AppKnowledgePlacesQuery = z.infer<typeof AppKnowledgePlacesQuerySchema>;
export type AppKnowledgePlace = z.infer<typeof AppKnowledgePlaceSchema>;
export type AppKnowledgePlaces = z.infer<typeof AppKnowledgePlacesSchema>;
export type AppKnowledgeNotSearched = z.infer<typeof AppKnowledgeNotSearchedSchema>;
/** What `filter` takes: clauses over typed fields, all of which have to pass. */
export type AppKnowledgeFilter = z.infer<typeof KnowledgeFieldFilterSchema>;
/** What an article says of its typed fields. An empty list means it says it has none. */
export type AppKnowledgeFieldValues = z.infer<typeof KnowledgeFieldValuesSchema>;
export type AppKnowledgeFieldsQuery = z.infer<typeof AppKnowledgeFieldsQuerySchema>;
export type AppKnowledgeFields = z.infer<typeof AppKnowledgeFieldsSchema>;
export type AppKnowledgeCountsQuery = z.infer<typeof AppKnowledgeCountsQuerySchema>;
export type AppKnowledgeCounts = z.infer<typeof AppKnowledgeCountsSchema>;
