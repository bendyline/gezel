/**
 * What `<KnowledgeCatalogViewer>` needs to browse one knowledge catalog.
 *
 * It is apart from {@link AiHost} on purpose: reading a catalog takes no
 * model, no provider and no AI switched on, so an app's own help can be one.
 * The shapes are those of Gezel's client and of `CatalogHandle` in
 * `@bendyline/gezel-knowledge`, so either can answer these calls as it stands.
 */

/** A catalog's identity and the facts its reader should see. */
export interface KnowledgeCatalogInfo {
  readonly id: string;
  readonly publisherId: string;
  readonly version: string;
  readonly name: string;
  /** As shown, such as "CC BY-SA 4.0". */
  readonly license?: string;
  readonly documents?: number;
}

export interface KnowledgeTopic {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  /** Its own documents and those of every topic under it. */
  readonly totalDocumentCount: number;
}

/** A keyword, a date (`2019`, `2019-04` or `2019-04-30`), a number, or yes and no. */
export type KnowledgeFieldValue = string | number | boolean;

/** A typed field a catalog declares for its documents. */
export interface KnowledgeField {
  readonly id: string;
  readonly type: 'keyword' | 'date' | 'number' | 'boolean';
  /** As people see it. It says the unit of a number. */
  readonly name: string;
  /** Names for keywords, as people see them. A keyword without one is shown as it is. */
  readonly values?: readonly { readonly id: string; readonly name: string }[];
}

export interface KnowledgeDocumentSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly summary: string | null;
  /** Its place in a curated listing; null when the listing is alphabetical. */
  readonly ordinal: number | null;
  /**
   * What the document says of the catalog's typed fields, by field id: a value,
   * or a list for a field that takes several. An empty list says "none", and a
   * field left out says nothing.
   */
  readonly fields?: Readonly<Record<string, KnowledgeFieldValue | readonly KnowledgeFieldValue[]>>;
}

export interface KnowledgeDocument extends KnowledgeDocumentSummary {
  readonly markdown: string;
  readonly topicId: string;
  readonly sourceUrl: string | null;
  readonly sourceUpdatedAt: string | null;
  /** `text` or `notice` is the line a license asks to show. `license` is for a catalog with several. */
  readonly attribution: Readonly<Record<string, string>> | null;
}

export interface KnowledgeDocumentRequest {
  /** Only documents of this topic and the topics under it. */
  readonly topicId?: string;
  readonly offset?: number;
  /** Return the page that holds this document instead of the one at `offset`. */
  readonly around?: string;
  readonly limit: number;
}

export interface KnowledgeDocumentPage {
  readonly documents: readonly KnowledgeDocumentSummary[];
  readonly total: number;
  /** Where the page starts. Needed for `around`. */
  readonly offset?: number;
}

/** Where the documents that start with one character begin in a listing. */
export interface KnowledgeDocumentInitial {
  readonly initial: string;
  readonly offset: number;
}

export interface KnowledgeSearchHit {
  readonly id: string;
  readonly documentId: string;
  readonly title: string;
  readonly snippet?: string | null;
  /** A few words on what matched, such as "Video · 1:30–2:00". */
  readonly note?: string;
}

/**
 * One open catalog. Every argument can come from a catalog's own text, such
 * as a link in an article, so check it like any other input.
 *
 * `Hit` is for an app whose search finds more than articles. The viewer hands
 * such a hit back as it came.
 */
export interface KnowledgeCatalogSource<Hit extends KnowledgeSearchHit = KnowledgeSearchHit> {
  topics(): Promise<readonly KnowledgeTopic[]>;
  documents(request: KnowledgeDocumentRequest): Promise<KnowledgeDocumentPage>;
  /** Leave it out, and a long listing has no letters to jump to. */
  initials?(topicId?: string): Promise<readonly KnowledgeDocumentInitial[]>;
  /** Null when the catalog has no such document. */
  read(documentId: string): Promise<KnowledgeDocument | null>;
  search(query: string): Promise<readonly Hit[]>;
  /**
   * The typed fields to show with an article, in the order to show them. Leave
   * it out, and none are. Leave out a field that only sorts or selects, such as
   * `gezk.prominence`, which tells a reader nothing.
   */
  fields?(): Promise<readonly KnowledgeField[]>;
}

/** The document a `knowledge://publisher/catalog/document` link names. */
export interface KnowledgeCatalogLink {
  readonly publisherId: string;
  readonly catalogId: string;
  readonly documentId: string;
}

const KNOWLEDGE_LINK = /^knowledge:\/\/([a-z0-9-]+)\/([a-z0-9-]+)\/([^?#]{1,512})(?:#|$)/;

/** Null for any other link. The grammar is `parseKnowledgeUri`'s in `@bendyline/gezk`. */
export function parseKnowledgeLink(href: string): KnowledgeCatalogLink | null {
  const [, publisherId, catalogId, path] = KNOWLEDGE_LINK.exec(href) ?? [];
  if (!publisherId || !catalogId || !path) return null;
  try {
    return {
      publisherId,
      catalogId,
      documentId: path.split('/').map(decodeURIComponent).join('/'),
    };
  } catch {
    return null;
  }
}
