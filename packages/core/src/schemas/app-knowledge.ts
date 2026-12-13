import { KnowledgeIdSchema, isLocalKnowledgeUri } from '@bendyline/gezk';
import { z } from 'zod';

const label = z.string().min(1).max(256);
const message = z.string().max(2000);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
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
  })
  .strict();
/**
 * `POST /v1/knowledge/articles`: the articles in the person's enabled catalogs
 * that bear on a query, best first, as a title and a line each, for an app's
 * model to choose what to read (`/v1/knowledge/article`). Passages
 * (`/retrieve`) are what to cite at once; articles are what there is to read.
 * Not held to the relevance bar: the model judges a list of titles itself,
 * and the page it wants may rank below the passages a fixed bar admits.
 */
export const AppKnowledgeArticleQuerySchema = z
  .object({
    query: z.string().min(1).max(8192),
    maxResults: z.number().int().min(1).max(25),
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
  })
  .strict();
export const AppKnowledgeArticleListSchema = z
  .object({ articles: z.array(AppKnowledgeArticleSummarySchema).max(25) })
  .strict();
/**
 * `POST /v1/knowledge/article`: one article from an enabled catalog, a page at
 * a time. `offset` counts characters into its Markdown; a page ends at a
 * paragraph break where one falls in its second half.
 */
export const AppKnowledgeArticleReadSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    offset: z.number().int().min(0).optional(),
    maxCharacters: z.number().int().min(1).max(24000),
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
