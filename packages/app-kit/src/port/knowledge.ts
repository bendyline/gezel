/**
 * Knowledge catalogs: reference material the person installs in their
 * provider, whose passages ground the app's requests.
 *
 * Ported from DocBlocks' `ai-knowledge.ts` and `ai-workspace-knowledge.ts`;
 * the shapes and bounds are the same, so DocBlocks' `host.ai.knowledge` is a
 * {@link AiKnowledgeAPI}.
 */

import { hasExactKeys, hasKeysWithin, isBoundedString, isRecord } from './guards.js';
import type { AiResult } from './types.js';
import { AI_WIRE_LIMITS } from './wire.js';

/** One catalog the provider offers. Ids never authorize filesystem access. */
export interface AiKnowledgeCatalog {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly installedVersion: string | null;
  readonly enabled: boolean;
  readonly updateAvailable: boolean;
  readonly downloadBytes: number | null;
  readonly documents: number | null;
  readonly state: 'available' | 'installed' | 'downloading' | 'error';
  readonly percent: number | null;
  readonly message: string | null;
}

export interface AiKnowledgeState {
  readonly catalogs: readonly AiKnowledgeCatalog[];
  /**
   * The one-time download of the model that finds relevant passages. A
   * catalog in use finds next to nothing without it, so hosts start it when a
   * catalog is installed or enabled. Non-null while that download runs and
   * while the model is still missing; null otherwise. The provider decides.
   */
  readonly improvement: { readonly downloadBytes: number; readonly downloading: boolean } | null;
}

export type AiKnowledgeAction =
  | {
      readonly action: 'install' | 'remove' | 'enable' | 'disable' | 'cancel';
      readonly catalogId: string;
    }
  /** Start the `improvement` download by hand, when it did not start with a catalog. */
  | { readonly action: 'improve' };

/** A reference passage the model was given; its citation number is its position from 1. */
export interface AiChatEvidence {
  readonly title: string;
  readonly catalogId: string;
  readonly text: string;
  /** Its `knowledge://` citation, when the provider reported one. */
  readonly uri?: string;
}

/** One knowledge catalog that contributed passages to a request. */
export interface AiChatKnowledgeSource {
  readonly catalogId: string;
  /** The catalog's display name, or its id when the provider did not name it. */
  readonly name: string;
  /** Distinct titles of the cited articles, best first. */
  readonly titles: readonly string[];
}

/**
 * What the person's enabled catalogs added to one request. A host sends it at
 * most once, before any text, and only when at least one catalog is enabled.
 */
export type AiChatKnowledge =
  | {
      readonly outcome: 'used';
      readonly sources: readonly AiChatKnowledgeSource[];
      /** In citation order: the model was asked to cite `evidence[0]` as `[1]`. */
      readonly evidence: readonly AiChatEvidence[];
    }
  /** The catalogs were searched and nothing relevant came back. */
  | { readonly outcome: 'none' }
  /** The catalogs could not be consulted: retrieval failed or the prompt left no room. */
  | { readonly outcome: 'skipped' };

/** How many articles a list offers, and how much of one article a page may hold. */
export const AI_KNOWLEDGE_ARTICLE_LIMITS = Object.freeze({
  articles: 20,
  descriptionCharacters: 400,
  pageCharacters: 24_000,
  uriCharacters: 2_048,
});

/** An article in one of the person's catalogs, as a list a model chooses from names it. */
export interface AiKnowledgeArticle {
  /** Its `knowledge://` reference, without a passage fragment. */
  readonly uri: string;
  readonly catalogId: string;
  readonly catalogName: string;
  readonly title: string;
  readonly description: string | null;
}

/** One article to read from `offset` (characters into its Markdown), at most `maxCharacters`. */
export interface AiKnowledgeArticleRequest {
  readonly uri: string;
  readonly offset?: number;
  readonly maxCharacters: number;
}

/** A page of one article. `nextOffset` is null on its last page. */
export interface AiKnowledgeArticlePage {
  readonly uri: string;
  readonly catalogId: string;
  readonly title: string;
  readonly text: string;
  readonly offset: number;
  readonly nextOffset: number | null;
  readonly totalCharacters: number;
}

/** Catalog management and retrieval. Each optional member fails on its own. */
export interface AiKnowledgeAPI {
  state(): Promise<AiResult<AiKnowledgeState>>;
  update(action: AiKnowledgeAction): Promise<AiResult<null>>;
  /**
   * Passages from enabled catalogs that bear on `query`, held to the bar a
   * chat request's passages are, in citation order. Null when no catalog is
   * enabled. For a turn with tools, whose request names no knowledge query.
   */
  find?(query: string): Promise<AiResult<AiChatKnowledge | null>>;
  /**
   * Articles in enabled catalogs that bear on `query`, best first, for a model
   * to choose what to `read`. Null where the provider cannot list articles.
   */
  search?(query: string): Promise<AiResult<readonly AiKnowledgeArticle[] | null>>;
  /** One page of an article from an enabled catalog. */
  read?(request: AiKnowledgeArticleRequest): Promise<AiResult<AiKnowledgeArticlePage>>;
}

// ── the app's own passages ────────────────────────────────────────────

/** The catalog id the app's own passages report, and the default name sources show for it. */
export const WORKSPACE_KNOWLEDGE_CATALOG_ID = 'workspace';
export const WORKSPACE_KNOWLEDGE_NAME = 'This workspace';

const LOCAL_PREFIX = 'knowledge://local/';
/** Gezel's id grammar for publishers and catalogs: a DNS label. */
const CATALOG_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
const LINES = /^line=(\d{1,9})(?:-(\d{1,9}))?$/u;
/** Gezel's document-id bounds, in UTF-16 units as its schema counts them. */
const MAX_DOCUMENT_ID = 256;
const MAX_ENCODED_DOCUMENT_ID = 512;

function hasControls(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function documentId(path: string): string | null {
  const id = path.replace(/^\/+/u, '').normalize('NFC');
  if (!id || id.length > MAX_DOCUMENT_ID || id !== id.trim() || hasControls(id)) return null;
  return id.split('/').every(Boolean) ? id : null;
}

/** Where one of the app's own passages came from: a document and its lines. */
export interface WorkspacePassageReference {
  readonly catalogId: string;
  /** The document's path, without a leading slash, NFC. */
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
}

/** One of the app's own passages offered as evidence with a chat request. */
export interface AiWorkspacePassage {
  /** `knowledge://local/<catalog>/<path>#line=a-b`, the citation grammar. */
  readonly uri: string;
  /** The document's title, with the headings above the passage. */
  readonly title: string;
  readonly text: string;
}

/**
 * `knowledge://local/<catalog>/<path>#line=a-b`, the citation Gezel accepts
 * for an app's own passages; null for a path it cannot express.
 */
export function workspacePassageUri(
  catalogId: string,
  path: string,
  lineStart: number,
  lineEnd: number,
): string | null {
  const id = documentId(path);
  if (!id || !CATALOG_ID.test(catalogId)) return null;
  if (!Number.isSafeInteger(lineStart) || !Number.isSafeInteger(lineEnd) || lineStart < 0) {
    return null;
  }
  const encoded = id.split('/').map(encodeURIComponent).join('/');
  if (encoded.length > MAX_ENCODED_DOCUMENT_ID) return null;
  const lines = lineEnd > lineStart ? `${lineStart}-${lineEnd}` : `${lineStart}`;
  return `${LOCAL_PREFIX}${catalogId}/${encoded}#line=${lines}`;
}

/** The document and lines a `knowledge://local/` citation names; null for anything else. */
export function parseWorkspacePassageUri(uri: string): WorkspacePassageReference | null {
  if (!uri.startsWith(LOCAL_PREFIX)) return null;
  const hash = uri.indexOf('#');
  const body = uri.slice(LOCAL_PREFIX.length, hash === -1 ? undefined : hash);
  const slash = body.indexOf('/');
  const catalogId = body.slice(0, slash);
  const encoded = body.slice(slash + 1);
  if (slash < 1 || !CATALOG_ID.test(catalogId) || encoded.length > MAX_ENCODED_DOCUMENT_ID) {
    return null;
  }
  let path: string;
  try {
    path = encoded
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    return null;
  }
  if (documentId(path) !== path) return null;
  if (hash === -1) return { catalogId, path, lineStart: 1, lineEnd: 1 };
  const lines = LINES.exec(uri.slice(hash + 1));
  if (!lines) return null;
  const lineStart = Number(lines[1]);
  const lineEnd = lines[2] === undefined ? lineStart : Number(lines[2]);
  return { catalogId, path, lineStart, lineEnd: Math.max(lineStart, lineEnd) };
}

/**
 * Passages with every one of the app's own under
 * {@link WORKSPACE_KNOWLEDGE_CATALOG_ID}, so the person sees one source. Gezel
 * returns a chosen own passage under its collection (`ws-…`); no catalog may
 * publish under `knowledge://local/`, so the reference alone says whose it is.
 */
export function withWorkspaceCatalogId<
  P extends { readonly uri: string; readonly catalogId: string },
>(passages: readonly P[]): P[] {
  return passages.map((passage) =>
    passage.catalogId !== WORKSPACE_KNOWLEDGE_CATALOG_ID && parseWorkspacePassageUri(passage.uri)
      ? { ...passage, catalogId: WORKSPACE_KNOWLEDGE_CATALOG_ID }
      : passage,
  );
}

// ── reports ──────────────────────────────────────────────────────────

/** A reference passage a provider gave the model, as a host receives it. */
export interface AiKnowledgePassage {
  readonly title: string;
  readonly catalogId: string;
  readonly text: string;
  readonly uri?: string;
}

/** Group cited passages by catalog, in the order the provider ranked them. */
export function knowledgeSources(
  passages: readonly AiKnowledgePassage[],
  names: ReadonlyMap<string, string> | undefined,
): AiChatKnowledgeSource[] {
  const sources = new Map<string, { name: string; titles: string[] }>();
  for (const passage of passages) {
    let source = sources.get(passage.catalogId);
    if (!source) {
      if (sources.size >= AI_WIRE_LIMITS.knowledgeSources) continue;
      const name = names?.get(passage.catalogId) ?? passage.catalogId;
      source = { name: name.slice(0, 256), titles: [] };
      sources.set(passage.catalogId, source);
    }
    const title = passage.title.trim().slice(0, AI_WIRE_LIMITS.knowledgeTitleCharacters);
    if (
      title &&
      !source.titles.includes(title) &&
      source.titles.length < AI_WIRE_LIMITS.knowledgeTitles
    ) {
      source.titles.push(title);
    }
  }
  return [...sources].map(([catalogId, { name, titles }]) => ({ catalogId, name, titles }));
}

/**
 * The report for one retrieval: what was cited, or that nothing was. Null
 * when no catalog is enabled, so no indicator appears.
 */
export function knowledgeChatEvent(
  status: 'used' | 'none' | 'skipped',
  passages: readonly AiKnowledgePassage[],
  names: ReadonlyMap<string, string> | undefined,
  anyEnabled: boolean,
): AiChatKnowledge | null {
  if (status === 'used')
    return {
      outcome: 'used',
      sources: knowledgeSources(passages, names),
      evidence: passages.map((passage) => ({
        title: passage.title.trim().slice(0, AI_WIRE_LIMITS.knowledgeTitleCharacters),
        catalogId: passage.catalogId,
        text: passage.text,
        ...(passage.uri?.startsWith('knowledge://') &&
        passage.uri.length <= AI_WIRE_LIMITS.workspacePassageUriCharacters
          ? { uri: passage.uri }
          : {}),
      })),
    };
  return anyEnabled ? { outcome: status } : null;
}

/**
 * What several requests in one run drew on, as one report: any citation
 * wins, then any search, so a repair call cannot hide the first call's sources.
 */
export function mergeAiKnowledge(
  current: AiChatKnowledge | null,
  next: AiChatKnowledge,
): AiChatKnowledge {
  if (!current) return next;
  if (current.outcome !== 'used' || next.outcome !== 'used') {
    if (current.outcome === 'used') return current;
    if (next.outcome === 'used') return next;
    return current.outcome === 'none' ? current : next;
  }
  const sources = current.sources.map((source) => ({ ...source, titles: [...source.titles] }));
  for (const source of next.sources) {
    const existing = sources.find((entry) => entry.catalogId === source.catalogId);
    if (!existing) {
      sources.push({ ...source, titles: [...source.titles] });
      continue;
    }
    for (const title of source.titles) {
      if (!existing.titles.includes(title)) existing.titles.push(title);
    }
  }
  const evidence = [...current.evidence];
  for (const passage of next.evidence) {
    if (!evidence.some((known) => known.text === passage.text)) evidence.push(passage);
  }
  return { outcome: 'used', sources, evidence };
}

// ── parsers ──────────────────────────────────────────────────────────

const label = (value: unknown): value is string =>
  isBoundedString(value, AI_WIRE_LIMITS.labelCharacters, 1);
const message = (value: unknown): value is string | null =>
  value === null || isBoundedString(value, AI_WIRE_LIMITS.messageCharacters);
const count = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
const offsetValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** A catalog article's reference: never the app's own (`knowledge://local/…`), never a passage. */
const articleUri = (value: unknown): value is string =>
  isBoundedString(value, AI_KNOWLEDGE_ARTICLE_LIMITS.uriCharacters, 1) &&
  value.startsWith('knowledge://') &&
  !value.startsWith('knowledge://local/') &&
  !value.includes('#');

/** A catalog search an interface may ask for: one bounded, non-blank query. */
export function parseAiKnowledgeQuery(value: unknown): string | null {
  return isBoundedString(value, AI_WIRE_LIMITS.knowledgeQueryCharacters, 1) && value.trim()
    ? value
    : null;
}

export function parseAiKnowledgeAction(value: unknown): AiKnowledgeAction | null {
  if (!isRecord(value)) return null;
  if (value.action === 'improve' && hasExactKeys(value, ['action'])) return { action: 'improve' };
  if (!hasExactKeys(value, ['action', 'catalogId']) || !label(value.catalogId)) return null;
  switch (value.action) {
    case 'install':
    case 'remove':
    case 'enable':
    case 'disable':
    case 'cancel':
      return { action: value.action, catalogId: value.catalogId };
    default:
      return null;
  }
}

const CATALOG_KEYS = [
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
] as const;

/** One catalog, with exactly the port's keys. */
export function parseAiKnowledgeCatalog(raw: unknown): AiKnowledgeCatalog | null {
  if (!isRecord(raw) || !hasExactKeys(raw, CATALOG_KEYS)) return null;
  if (
    !label(raw.id) ||
    !label(raw.name) ||
    !isBoundedString(raw.description, AI_WIRE_LIMITS.messageCharacters) ||
    !label(raw.version) ||
    !(raw.installedVersion === null || label(raw.installedVersion)) ||
    typeof raw.enabled !== 'boolean' ||
    typeof raw.updateAvailable !== 'boolean' ||
    !count(raw.downloadBytes) ||
    !count(raw.documents) ||
    !message(raw.message)
  )
    return null;
  if (
    raw.state !== 'available' &&
    raw.state !== 'installed' &&
    raw.state !== 'downloading' &&
    raw.state !== 'error'
  )
    return null;
  if (
    raw.percent !== null &&
    !(
      typeof raw.percent === 'number' &&
      Number.isFinite(raw.percent) &&
      raw.percent >= 0 &&
      raw.percent <= 100
    )
  )
    return null;
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description,
    version: raw.version,
    installedVersion: raw.installedVersion,
    enabled: raw.enabled,
    updateAvailable: raw.updateAvailable,
    downloadBytes: raw.downloadBytes,
    documents: raw.documents,
    state: raw.state,
    percent: raw.percent,
    message: raw.message,
  };
}

export function parseAiKnowledgeState(value: unknown): AiKnowledgeState | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['catalogs', 'improvement']) ||
    !Array.isArray(value.catalogs) ||
    value.catalogs.length > AI_WIRE_LIMITS.knowledgeCatalogs
  )
    return null;
  let improvement: AiKnowledgeState['improvement'] = null;
  if (value.improvement !== null) {
    const raw = value.improvement;
    if (
      !isRecord(raw) ||
      !hasExactKeys(raw, ['downloadBytes', 'downloading']) ||
      typeof raw.downloadBytes !== 'number' ||
      !count(raw.downloadBytes) ||
      typeof raw.downloading !== 'boolean'
    )
      return null;
    improvement = { downloadBytes: raw.downloadBytes, downloading: raw.downloading };
  }
  const catalogs: AiKnowledgeCatalog[] = [];
  const ids = new Set<string>();
  for (const raw of value.catalogs) {
    const catalog = parseAiKnowledgeCatalog(raw);
    if (!catalog || ids.has(catalog.id)) return null;
    ids.add(catalog.id);
    catalogs.push(catalog);
  }
  return { catalogs, improvement };
}

export function parseAiKnowledgeArticles(value: unknown): AiKnowledgeArticle[] | null {
  if (!Array.isArray(value) || value.length > AI_KNOWLEDGE_ARTICLE_LIMITS.articles) return null;
  const articles: AiKnowledgeArticle[] = [];
  for (const raw of value) {
    if (
      !isRecord(raw) ||
      !hasExactKeys(raw, ['uri', 'catalogId', 'catalogName', 'title', 'description']) ||
      !articleUri(raw.uri) ||
      !label(raw.catalogId) ||
      !label(raw.catalogName) ||
      !label(raw.title) ||
      !(
        raw.description === null ||
        isBoundedString(raw.description, AI_KNOWLEDGE_ARTICLE_LIMITS.descriptionCharacters)
      )
    )
      return null;
    articles.push({
      uri: raw.uri,
      catalogId: raw.catalogId,
      catalogName: raw.catalogName,
      title: raw.title,
      description: raw.description,
    });
  }
  return articles;
}

export function parseAiKnowledgeArticleRequest(value: unknown): AiKnowledgeArticleRequest | null {
  if (!isRecord(value)) return null;
  const keys =
    value.offset === undefined ? ['uri', 'maxCharacters'] : ['uri', 'offset', 'maxCharacters'];
  if (
    !hasExactKeys(value, keys) ||
    !articleUri(value.uri) ||
    !(value.offset === undefined || offsetValue(value.offset)) ||
    !offsetValue(value.maxCharacters) ||
    value.maxCharacters < 1 ||
    value.maxCharacters > AI_KNOWLEDGE_ARTICLE_LIMITS.pageCharacters
  )
    return null;
  return {
    uri: value.uri,
    ...(value.offset === undefined ? {} : { offset: value.offset as number }),
    maxCharacters: value.maxCharacters,
  };
}

export function parseAiKnowledgeArticlePage(value: unknown): AiKnowledgeArticlePage | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      'uri',
      'catalogId',
      'title',
      'text',
      'offset',
      'nextOffset',
      'totalCharacters',
    ]) ||
    !articleUri(value.uri) ||
    !label(value.catalogId) ||
    !label(value.title) ||
    !isBoundedString(value.text, AI_KNOWLEDGE_ARTICLE_LIMITS.pageCharacters) ||
    !offsetValue(value.offset) ||
    !(value.nextOffset === null || offsetValue(value.nextOffset)) ||
    !offsetValue(value.totalCharacters)
  )
    return null;
  return {
    uri: value.uri,
    catalogId: value.catalogId,
    title: value.title,
    text: value.text,
    offset: value.offset,
    nextOffset: value.nextOffset as number | null,
    totalCharacters: value.totalCharacters,
  };
}

function parseAiChatKnowledgeSource(value: unknown): AiChatKnowledgeSource | null {
  if (!isRecord(value) || !hasExactKeys(value, ['catalogId', 'name', 'titles'])) return null;
  if (!isBoundedString(value.catalogId, AI_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.name, AI_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (!Array.isArray(value.titles) || value.titles.length > AI_WIRE_LIMITS.knowledgeTitles) {
    return null;
  }
  const titles: string[] = [];
  for (const title of value.titles) {
    if (!isBoundedString(title, AI_WIRE_LIMITS.knowledgeTitleCharacters, 1)) return null;
    titles.push(title);
  }
  return { catalogId: value.catalogId, name: value.name, titles };
}

function parseAiChatEvidence(value: unknown): AiChatEvidence[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > AI_WIRE_LIMITS.knowledgeEvidence
  ) {
    return null;
  }
  const evidence: AiChatEvidence[] = [];
  let total = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasKeysWithin(entry, ['title', 'catalogId', 'text'], ['uri'])) {
      return null;
    }
    if (!isBoundedString(entry.title, AI_WIRE_LIMITS.knowledgeTitleCharacters)) return null;
    if (!isBoundedString(entry.catalogId, AI_WIRE_LIMITS.identifierCharacters, 1)) return null;
    if (!isBoundedString(entry.text, AI_WIRE_LIMITS.knowledgeEvidenceCharacters, 1)) return null;
    const { uri } = entry;
    if (
      uri !== undefined &&
      (!isBoundedString(uri, AI_WIRE_LIMITS.workspacePassageUriCharacters, 1) ||
        !uri.startsWith('knowledge://'))
    ) {
      return null;
    }
    total += entry.text.length;
    if (total > AI_WIRE_LIMITS.knowledgeEvidenceCharacters) return null;
    evidence.push({
      title: entry.title,
      catalogId: entry.catalogId,
      text: entry.text,
      ...(uri === undefined ? {} : { uri: uri as string }),
    });
  }
  return evidence;
}

export function parseAiChatKnowledge(value: unknown): AiChatKnowledge | null {
  if (!isRecord(value)) return null;
  if (value.outcome === 'none' || value.outcome === 'skipped') {
    return hasExactKeys(value, ['outcome']) ? { outcome: value.outcome } : null;
  }
  if (value.outcome !== 'used' || !hasExactKeys(value, ['outcome', 'sources', 'evidence'])) {
    return null;
  }
  const evidence = parseAiChatEvidence(value.evidence);
  if (!evidence) return null;
  if (
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    value.sources.length > AI_WIRE_LIMITS.knowledgeSources
  ) {
    return null;
  }
  const sources: AiChatKnowledgeSource[] = [];
  const ids = new Set<string>();
  for (const entry of value.sources) {
    const source = parseAiChatKnowledgeSource(entry);
    if (!source || ids.has(source.catalogId)) return null;
    ids.add(source.catalogId);
    sources.push(source);
  }
  return { outcome: 'used', sources, evidence };
}

/** The app's own passages on a chat request: bounded, `knowledge://local/` citations only. */
export function parseAiWorkspacePassages(value: unknown): AiWorkspacePassage[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.workspacePassages) return null;
  const passages: AiWorkspacePassage[] = [];
  let total = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasExactKeys(entry, ['uri', 'title', 'text'])) return null;
    const { uri, title, text } = entry;
    if (
      !isBoundedString(uri, AI_WIRE_LIMITS.workspacePassageUriCharacters, 1) ||
      !parseWorkspacePassageUri(uri)
    ) {
      return null;
    }
    if (!isBoundedString(title, AI_WIRE_LIMITS.knowledgeTitleCharacters, 1)) return null;
    if (!isBoundedString(text, AI_WIRE_LIMITS.workspacePassageCharacters, 1)) return null;
    total += text.length;
    if (total > AI_WIRE_LIMITS.workspacePassagesCharacters) return null;
    passages.push({ uri, title, text });
  }
  return passages;
}
