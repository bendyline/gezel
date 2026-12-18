/**
 * Knowledge catalogs over the Gezel app SDK's knowledge client.
 *
 * Ported from DocBlocks' `main/ai/gezel-knowledge.ts`. The SDK's calls are
 * taken structurally, so the kit imports no SDK code here; the one SDK
 * function it reuses, `knowledgeContext`, is handed in by the host.
 */

import {
  AI_KNOWLEDGE_ARTICLE_LIMITS,
  type AiChatKnowledge,
  type AiKnowledgeAction,
  type AiKnowledgeArticle,
  type AiKnowledgeArticlePage,
  type AiKnowledgeArticleRequest,
  type AiKnowledgeCatalog,
  type AiKnowledgeState,
  type AiWorkspacePassage,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  knowledgeChatEvent,
  parseAiKnowledgeCatalog,
  withWorkspaceCatalogId,
} from '../port/knowledge.js';
import { AI_WIRE_LIMITS } from '../port/wire.js';

interface Signal {
  readonly signal?: AbortSignal;
}

/** The SDK's `KnowledgeClient`, or the part of it a provider has. */
export interface KitKnowledgeClient {
  state(options?: Signal): Promise<{
    readonly catalogs: readonly unknown[];
    readonly improvement?: {
      readonly downloadBytes: number;
      readonly downloading: boolean;
    } | null;
  }>;
  update(
    action:
      | { action: 'install' | 'remove' | 'enable' | 'disable' | 'cancel'; catalogId: string }
      | { action: 'prepare-reranker' },
    options?: Signal,
  ): Promise<void>;
  retrieve(input: never, options?: Signal): Promise<unknown>;
  /** Absent on an SDK from before article listing. */
  articles?(
    input: { query: string; maxResults: number },
    options: { signal: AbortSignal },
  ): Promise<{
    readonly articles: ReadonlyArray<{
      readonly uri: string;
      readonly catalogId: string;
      readonly title: string;
      readonly description: string | null;
    }>;
  }>;
  article?(
    input: { uri: string; offset?: number; maxCharacters: number },
    options: { signal: AbortSignal },
  ): Promise<{
    readonly uri: string;
    readonly catalogId: string;
    readonly title: string;
    readonly text: string;
    readonly offset: number;
    readonly nextOffset: number | null;
    readonly totalCharacters: number;
  }>;
}

/** A chat message as the SDK's `knowledgeContext` takes and returns one. */
export interface KitChatMessage {
  readonly role: string;
  readonly content: unknown;
}

/** One passage `knowledgeContext` put in the request. */
export interface KitKnowledgePassage {
  readonly uri: string;
  readonly title: string;
  readonly catalogId: string;
  readonly text: string;
}

/** The SDK's `knowledgeContext`, as the host calls it. */
export type KitKnowledgeContext = (
  client: KitKnowledgeClient | null,
  messages: readonly KitChatMessage[],
  options: {
    signal?: AbortSignal;
    maxPromptCharacters: number;
    maxMessages: number;
    contextWindow?: number | null;
    maxOutputTokens?: number;
    query?: string;
    citations?: 'numbered';
    candidates?: readonly AiWorkspacePassage[];
    onUnavailable?(reason: string): void;
  },
) => Promise<{
  readonly messages: readonly KitChatMessage[];
  readonly status: 'used' | 'none' | 'skipped';
  readonly passages: readonly KitKnowledgePassage[];
}>;

interface CatalogSnapshot {
  readonly at: number;
  readonly names: ReadonlyMap<string, string>;
  readonly enabled: boolean;
}

/**
 * Catalog names and whether any is enabled, for labeling requests. Gezel
 * serves at most four knowledge requests at once, so a chat reads this at
 * most once per interval rather than once per request.
 */
const CATALOG_SNAPSHOT_MS = 30_000;
const CATALOG_STATE_TIMEOUT_MS = 2_000;
const snapshots = new WeakMap<KitKnowledgeClient, CatalogSnapshot>();

function remember(client: KitKnowledgeClient, catalogs: readonly unknown[]): CatalogSnapshot {
  const names = new Map<string, string>();
  let enabled = false;
  for (const catalog of catalogs) {
    if (typeof catalog !== 'object' || catalog === null) continue;
    const { id, name } = catalog as { id?: unknown; name?: unknown };
    if (typeof id !== 'string' || !id) continue;
    names.set(id, typeof name === 'string' && name ? name : id);
    if ((catalog as { enabled?: unknown }).enabled === true) enabled = true;
  }
  const snapshot = { at: Date.now(), names, enabled };
  snapshots.set(client, snapshot);
  return snapshot;
}

async function snapshotFor(
  client: KitKnowledgeClient,
  signal: AbortSignal,
  needed: readonly string[],
): Promise<CatalogSnapshot | null> {
  const cached = snapshots.get(client);
  if (
    cached &&
    Date.now() - cached.at < CATALOG_SNAPSHOT_MS &&
    needed.every((id) => cached.names.has(id))
  ) {
    return cached;
  }
  try {
    const { catalogs } = await client.state({
      signal: AbortSignal.any([signal, AbortSignal.timeout(CATALOG_STATE_TIMEOUT_MS)]),
    });
    return remember(client, catalogs);
  } catch {
    signal.throwIfAborted();
    // A label is never worth failing or stalling the request over.
    return cached ?? null;
  }
}

/** The catalog state in the port's shape; null when the provider's answer is unusable. */
export async function knowledgeState(
  client: KitKnowledgeClient,
  signal: AbortSignal,
): Promise<AiKnowledgeState | null> {
  const { catalogs, improvement } = await client.state({ signal });
  if (catalogs.length > AI_WIRE_LIMITS.knowledgeCatalogs) return null;
  remember(client, catalogs);
  const parsed: AiKnowledgeCatalog[] = [];
  const ids = new Set<string>();
  for (const raw of catalogs) {
    // Exactly the port's keys: a provider release that adds one must not break this one.
    const picked =
      typeof raw === 'object' && raw !== null
        ? Object.fromEntries(
            [
              'id',
              'name',
              'description',
              'version',
              'installedVersion',
              'enabled',
              'updateAvailable',
              'downloadBytes',
              'documents',
              'state',
              'percent',
              'message',
            ].map((key) => [key, (raw as Record<string, unknown>)[key]]),
          )
        : raw;
    const catalog = parseAiKnowledgeCatalog(picked);
    if (!catalog || ids.has(catalog.id)) return null;
    ids.add(catalog.id);
    parsed.push(catalog);
  }
  const downloadBytes = improvement?.downloadBytes;
  return {
    catalogs: parsed,
    improvement:
      improvement && typeof downloadBytes === 'number' && Number.isSafeInteger(downloadBytes)
        ? { downloadBytes, downloading: improvement.downloading === true }
        : null,
  };
}

/**
 * Start the download of the model that finds a catalog's passages.
 *
 * Gezel returns a passage its relevance model has not judged only when the
 * passage clears a high bar of its own, so a catalog in use without the model
 * finds next to nothing: two requests about Entity Framework drew nothing from
 * the Entity Framework catalog, and the same requests cited three of its
 * articles once the model was installed. A refusal (no network, a Gezel from
 * before the action) leaves the catalog change standing, and Settings keeps
 * offering the download.
 */
async function startRelevanceModel(
  client: KitKnowledgeClient,
  signal: AbortSignal,
  log: (message: string) => void,
): Promise<void> {
  try {
    await client.update({ action: 'prepare-reranker' }, { signal });
  } catch (error: unknown) {
    signal.throwIfAborted();
    log(
      `could not start the knowledge relevance model download: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function updateKnowledge(
  client: KitKnowledgeClient,
  action: AiKnowledgeAction,
  signal: AbortSignal,
  log: (message: string) => void,
): Promise<void> {
  // Enabling or disabling changes what the next request may cite.
  snapshots.delete(client);
  if (action.action === 'improve') {
    await client.update({ action: 'prepare-reranker' }, { signal });
    return;
  }
  await client.update({ action: action.action, catalogId: action.catalogId }, { signal });
  // Downloading a catalog or switching one on puts it to use.
  if (action.action === 'install' || action.action === 'enable') {
    await startRelevanceModel(client, signal, log);
  }
}

export interface KnowledgeRequestOptions {
  readonly contextWindow?: number | null;
  readonly maxTokens?: number;
  /** What to search for; otherwise the last user message. */
  readonly query?: string;
  /** Number the passages and ask for `[n]` citations of them. */
  readonly citations?: boolean;
  /** Search the catalogs (default true); false offers only the app's own passages. */
  readonly catalogs?: boolean;
  /** The app's own passages, ranked with the catalogs' and still offered when retrieval fails. */
  readonly workspacePassages?: readonly AiWorkspacePassage[];
  /** How the app's own passages are named among the sources. */
  readonly workspaceName: string;
}

export interface KnowledgeRequest {
  readonly messages: readonly KitChatMessage[];
  /** Null when no catalog is enabled, or the provider could not say whether one is. */
  readonly knowledge: AiChatKnowledge | null;
}

/** `messages` with reference passages added, and the report of what they were. */
export async function withKnowledge(
  knowledgeContext: KitKnowledgeContext,
  client: KitKnowledgeClient | null,
  messages: readonly KitChatMessage[],
  signal: AbortSignal,
  options: KnowledgeRequestOptions,
  warn: (reason: string) => void,
): Promise<KnowledgeRequest> {
  const catalogs = options.catalogs === false ? null : client;
  const workspace = options.workspacePassages?.length ? options.workspacePassages : undefined;
  const context = await knowledgeContext(catalogs, messages, {
    signal,
    contextWindow: options.contextWindow,
    ...(options.maxTokens === undefined ? {} : { maxOutputTokens: options.maxTokens }),
    maxPromptCharacters: AI_WIRE_LIMITS.promptCharacters,
    maxMessages: AI_WIRE_LIMITS.messageEntries,
    // Numbered when the caller checks citations: each sentence then says
    // which passage it rests on, and is checked against exactly that passage.
    ...(options.citations ? { citations: 'numbered' as const } : {}),
    ...(options.query?.trim() ? { query: options.query } : {}),
    ...(workspace ? { candidates: workspace } : {}),
    onUnavailable: warn,
  });
  const cited = withWorkspaceCatalogId(context.passages);
  const snapshot = catalogs
    ? await snapshotFor(
        catalogs,
        signal,
        cited
          .map((passage) => passage.catalogId)
          .filter((id) => id !== WORKSPACE_KNOWLEDGE_CATALOG_ID),
      )
    : null;
  const names = new Map(snapshot?.names ?? []);
  if (workspace) names.set(WORKSPACE_KNOWLEDGE_CATALOG_ID, options.workspaceName);
  return {
    messages: context.messages,
    knowledge: knowledgeChatEvent(
      context.status,
      cited,
      names,
      context.status === 'used' || snapshot?.enabled === true || workspace !== undefined,
    ),
  };
}

/** Articles in enabled catalogs for `query`, best first, each named with its catalog. */
export async function searchArticles(
  client: KitKnowledgeClient,
  query: string,
  signal: AbortSignal,
): Promise<AiKnowledgeArticle[] | null> {
  if (!client.articles || !client.article) return null;
  const { articles } = await client.articles(
    { query, maxResults: AI_KNOWLEDGE_ARTICLE_LIMITS.articles },
    { signal },
  );
  const snapshot = await snapshotFor(
    client,
    signal,
    articles.map((article) => article.catalogId),
  );
  return articles.map((article) => ({
    uri: article.uri,
    catalogId: article.catalogId,
    catalogName: snapshot?.names.get(article.catalogId) ?? article.catalogId,
    title: article.title,
    description: article.description,
  }));
}

/** One page of an article from an enabled catalog; null where the provider cannot read one. */
export async function readArticle(
  client: KitKnowledgeClient,
  request: AiKnowledgeArticleRequest,
  signal: AbortSignal,
): Promise<AiKnowledgeArticlePage | null> {
  if (!client.article) return null;
  const page = await client.article(
    {
      uri: request.uri,
      ...(request.offset === undefined ? {} : { offset: request.offset }),
      maxCharacters: request.maxCharacters,
    },
    { signal },
  );
  return {
    uri: page.uri,
    catalogId: page.catalogId,
    title: page.title,
    text: page.text,
    offset: page.offset,
    nextOffset: page.nextOffset,
    totalCharacters: page.totalCharacters,
  };
}
