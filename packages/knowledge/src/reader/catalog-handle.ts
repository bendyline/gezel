/**
 * One mounted catalog: the router database plus lazily opened shards, and
 * the two-stage query flow (the gezk spec §8 and §9):
 *
 *   embed query (caller) → centroid routing → per shard: sign-bit scan
 *   top-K → int8 rerank → fuse.
 *
 * Stage 1 runs in memory: a shard's sign-bit rows are loaded once into a
 * contiguous array (9.6 MB for a full 200k-chunk shard) and scanned with
 * the float query (`asymmetricTopK`), so no vector extension is needed to
 * read a catalog. The catalog's own profile echo says how its bits were
 * derived: a `centered-sign` profile's bits come from `vector − center`, so
 * the query is centered the same way before the scan. The int8 rerank is
 * identical for both kinds of bits.
 *
 * The handle is synchronous (node:sqlite) and single-threaded by design —
 * the daemon confines every handle to its knowledge worker thread; the CLI
 * and tests call it directly.
 */

import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { brotliDecompressSync } from 'node:zlib';
import {
  GEZK_FIELDS,
  type GezkIndexSchemaVersion,
  type KnowledgeBounds,
  KnowledgeEmbeddingProfileSchema,
  type KnowledgeField,
  type KnowledgeFieldFilter,
  type KnowledgeFieldValues,
  type KnowledgeLocation,
  type KnowledgeRadius,
  assetContentType,
  embeddingProfileCenter,
  isKnowledgeAssetPath,
  maxKnowledgeAssetBytes,
} from '@bendyline/gezk';
import {
  MANIFEST_PATH,
  MAX_KNOWLEDGE_DOCUMENT_BYTES,
  RERANK_FINAL_K,
  ROUTER_DB_PATH,
  ROUTE_SHARDS_EXPLICIT,
  rerankK,
} from '../format/constants.js';
import { centerVector, rerankScore } from '../format/quantize.js';
import { type ShardBitIndex, asymmetricTopK, hammingTopK } from './bit-scan.js';
import { ChunkLayout } from './chunk-layout.js';
import {
  DocumentSelection,
  type EligibleDocuments,
  type RowMask,
  rankedWithin,
} from './document-selection.js';
import { DocumentFieldIndex, type FieldCounts, type NumberCondition } from './field-index.js';
import {
  compareScores,
  documentFtsTopIds,
  namedTitleMatches,
  selectiveFtsQuery,
} from './fts-query.js';
import {
  type CatalogDb,
  CatalogOpenError,
  CatalogQueryError,
  openCatalogDatabase,
} from './open.js';
import { type PlaceFacts, placeFacts } from './place-facts.js';
import { estimateProminence } from './prominence.js';
import { DocumentSpatialIndex, type SpatialMatch } from './spatial-index.js';

export interface CatalogTopic {
  id: string;
  parentId: string | null;
  name: string;
  description: string | null;
  sortKey: string;
  /** Unique documents listed directly at this topic, including shared references. */
  documentCount: number;
  /** Unique documents in this topic and its descendants, deduplicated at read time. */
  totalDocumentCount: number;
}

export interface CatalogDocumentMeta {
  id: string;
  title: string;
  slug: string;
  summary: string | null;
  language: string;
  /** Listing placement for a scoped page; primary topic for getDocument/search/global listings. */
  topicId: string;
  /** Listing position among the documents of its topic; null when unordered. */
  ordinal: number | null;
  sourceUrl: string | null;
  sourceRevision: string | null;
  sourceUpdatedAt: string | null;
  attribution: Record<string, string> | null;
  /** Producer-defined metadata (`meta_json`), opaque to the reader. */
  meta: Record<string, unknown> | null;
  locations?: KnowledgeLocation[];
  /** What the document says about the catalog's declared fields (0.9); absent when nothing. */
  fields?: KnowledgeFieldValues;
}

/** What limits a search or a listing to some documents. Both must hold. */
export interface DocumentScope {
  /** Clauses on the catalog's fields. A catalog that cannot answer one has no matches. */
  filter?: KnowledgeFieldFilter;
  spatial?: KnowledgeRadius;
}

/** Which documents a listing holds: those of a topic, of a scope, or both. */
export interface DocumentListing extends DocumentScope {
  topicId?: string;
  /** Include documents filed under the topic's descendants. Default true. */
  descendants?: boolean;
}

/** A document found by where it is: the location that placed it, and how it ranks there. */
export interface CatalogPlace extends CatalogDocumentMeta, Omit<PlaceFacts, 'prominence'> {
  matchedLocation: KnowledgeLocation;
  /** From the centre of a circle; absent for rectangles. */
  distanceMeters?: number;
  /** 0 to 1: the producer's, or estimated from how much the catalog holds about it. */
  prominence: number;
}

/** One slug initial of a listing: where it first appears and how many documents share it. */
export interface CatalogDocumentInitial {
  /** The slug's first character, as stored (slugs are usually lowercase ASCII). */
  initial: string;
  /** Zero-based position of its first document in `documentsPage` order. */
  offset: number;
  count: number;
}

export interface CatalogAssetInfo {
  /** Archive path under `assets/`. */
  path: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

/** A declared asset's file on disk, for streaming (extraction already verified its hash). */
export interface CatalogAssetFile extends CatalogAssetInfo {
  absPath: string;
}

export interface CatalogAssetRead extends CatalogAssetInfo {
  bytes: Uint8Array;
}

/**
 * Descendant walks are bounded so a hostile `parent_id` cycle terminates;
 * the validator refuses cycles and depth beyond MAX_KNOWLEDGE_TOPIC_DEPTH.
 */
const TOPIC_WALK_MAX_DEPTH = 32;

/**
 * The browse order of `documentsPage`, over `listingRows` columns: curated
 * documents by ordinal first, then the rest alphabetically by slug.
 */
const LISTING_ORDER = '(ordinal IS NULL), ordinal, slug, id';

/** Ranks each document's placements so a shared reference lists once, at its first. */
const SHARED_PLACEMENT_RANK = `ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY document_id
    ORDER BY (ordinal IS NULL), ordinal, sort_key, topic_id) AS placement_rank FROM scoped
)`;

/** What a media row (0.8) carries beyond its text: the asset, its kind, and the span. */
export interface CatalogChunkMedia {
  modality: 'image' | 'video' | 'audio';
  assetPath: string;
  mimeType: string;
  width?: number;
  height?: number;
  startMs?: number;
  endMs?: number;
  thumbnailAssetPath?: string;
  attribution?: Record<string, unknown>;
}

export interface CatalogChunkHit {
  chunkUid: string;
  documentId: string;
  title: string;
  headingPath: string[];
  lineStart: number;
  lineEnd: number;
  text: string;
  /** Rerank cosine (semantic hits) — absent for FTS-only hits. */
  cosine?: number;
  source: 'vector' | 'fts';
  shardId: number;
  /** Present on a media row (index schema 5). */
  media?: CatalogChunkMedia;
}

/** Media rows one shard holds: ids, kinds and int8 vectors, loaded once for the exact media scan. */
interface ShardMediaIndex {
  ids: number[];
  modalities: Array<CatalogChunkMedia['modality']>;
  int8: Int8Array;
  idSet: ReadonlySet<number>;
}

/** Approximate heap held by one media index: the vectors plus its id lists. */
function mediaIndexBytes(index: ShardMediaIndex): number {
  return index.int8.byteLength + index.ids.length * 16;
}

const CHUNK_COLUMNS = 'chunk_uid, document_id, title, heading_path, line_start, line_end, text';
const MEDIA_COLUMNS =
  'modality, asset_path, mime_type, width, height, start_ms, end_ms, thumbnail_path, attribution_json';

/** The media facts of a schema-5 chunk row, or undefined for a text row. */
function mediaOf(row: Record<string, unknown>): CatalogChunkMedia | undefined {
  const modality = row.modality as string | undefined;
  if (!modality || modality === 'text') return undefined;
  const num = (v: unknown): number | undefined =>
    v === null || v === undefined ? undefined : Number(v);
  let attribution: Record<string, unknown> | undefined;
  if (typeof row.attribution_json === 'string') {
    try {
      const parsed = JSON.parse(row.attribution_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        attribution = parsed as Record<string, unknown>;
      }
    } catch {
      attribution = undefined;
    }
  }
  const media: CatalogChunkMedia = {
    modality: modality as CatalogChunkMedia['modality'],
    assetPath: row.asset_path as string,
    mimeType: row.mime_type as string,
  };
  const width = num(row.width);
  const height = num(row.height);
  const startMs = num(row.start_ms);
  const endMs = num(row.end_ms);
  if (width !== undefined) media.width = width;
  if (height !== undefined) media.height = height;
  if (startMs !== undefined) media.startMs = startMs;
  if (endMs !== undefined) media.endMs = endMs;
  if (typeof row.thumbnail_path === 'string') media.thumbnailAssetPath = row.thumbnail_path;
  if (attribution) media.attribution = attribution;
  return media;
}

interface ShardInfo {
  id: number;
  path: string;
  chunkCount: number;
}

/** Resident sign-bit budget across mounted shards before the oldest is dropped. */
const BIT_INDEX_BUDGET_BYTES = 256 * 1024 * 1024;
/** Chunk-FTS term row counts cached per handle before the cache is reset. */
const CHUNK_TERM_ROWS_CACHE_MAX = 50_000;
/**
 * Shards a single-catalog search adds for the pages its query names by
 * title (`titleRouteShards`), on top of the centroid-routed budget.
 */
export const TITLE_ROUTE_SHARDS = 1;

export class CatalogHandle {
  private readonly connections = new Map<string, CatalogDb>();
  private readonly bitIndexes = new Map<string, ShardBitIndex>();
  private readonly mediaIndexes = new Map<string, ShardMediaIndex>();
  /** `shard path \0 phrase` → rows the phrase matches in that shard's `fts_chunks`. */
  private readonly chunkTermRows = new Map<string, number>();
  private readonly spatial: DocumentSpatialIndex;
  private readonly fieldIndex: DocumentFieldIndex;
  private chunkLayout: ChunkLayout | null = null;
  private assetsByPath: Map<string, CatalogAssetInfo> | null = null;
  /** Lazily parsed from the profile echo; `undefined` until first needed. */
  private binaryCenterCache: Float32Array | null | undefined;
  readonly meta: Record<string, string>;
  readonly shards: ShardInfo[];
  /** The router's `PRAGMA user_version` generation; decides which columns exist. */
  readonly schemaVersion: GezkIndexSchemaVersion;

  private constructor(
    readonly rootDir: string,
    private readonly router: CatalogDb,
  ) {
    this.schemaVersion = router.schemaVersion;
    this.spatial = new DocumentSpatialIndex(router.db);
    this.meta = {};
    for (const row of router.db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>) {
      this.meta[row.key] = row.value;
    }
    this.fieldIndex = new DocumentFieldIndex(
      router.db,
      this.schemaVersion >= 6,
      this.meta.fields_json,
    );
    this.shards = (
      router.db.prepare('SELECT id, path, chunk_count FROM shards ORDER BY id').all() as Array<{
        id: number | bigint;
        path: string;
        chunk_count: number | bigint;
      }>
    ).map((r) => ({ id: Number(r.id), path: r.path, chunkCount: Number(r.chunk_count) }));
    this.connections.set(ROUTER_DB_PATH, router);
  }

  /** Open a catalog's extracted version directory (the dir holding manifest.json). */
  static open(rootDir: string): CatalogHandle {
    const router = openCatalogDatabase(join(rootDir, ROUTER_DB_PATH));
    try {
      return new CatalogHandle(rootDir, router);
    } catch (error) {
      router.close();
      throw error;
    }
  }

  close(): void {
    for (const conn of this.connections.values()) conn.close();
    this.connections.clear();
    this.bitIndexes.clear();
    this.mediaIndexes.clear();
    this.chunkLayout = null;
  }

  /** Bytes of scan data held in memory: shard sign bits, media vectors and chunk ranges. */
  residentVectorBytes(): number {
    let bytes = this.chunkLayout?.bytes ?? 0;
    for (const index of this.bitIndexes.values()) bytes += index.bits.byteLength;
    for (const index of this.mediaIndexes.values()) bytes += mediaIndexBytes(index);
    return bytes;
  }

  /**
   * Drop the in-memory vector data, keeping the catalog open. The next search
   * loads what it needs again; a host calls this when the catalog has gone
   * unsearched for a while. Returns the bytes released.
   */
  releaseVectors(): number {
    const bytes = this.residentVectorBytes();
    this.bitIndexes.clear();
    this.mediaIndexes.clear();
    this.chunkLayout = null;
    return bytes;
  }

  /** Integrity check for the router connection, used by deep validation. */
  routerQuickCheck(): string {
    const row = this.router.db.prepare('PRAGMA quick_check').get() as {
      quick_check?: string;
    };
    return row.quick_check ?? 'no result';
  }

  /** Metadata-only body profile; SQLite's length() does not materialize blobs. */
  documentBodyProfile(): {
    maxRawBytes: number;
    maxCompressedBytes: number;
    unknownCodecs: number;
  } {
    const row = this.router.db
      .prepare(
        `SELECT
           COALESCE(MAX(CASE WHEN body_codec = 'none' THEN length(body_blob) ELSE 0 END), 0) AS max_raw,
           COALESCE(MAX(CASE WHEN body_codec = 'br' THEN length(body_blob) ELSE 0 END), 0) AS max_br,
           COALESCE(SUM(CASE WHEN body_codec IN ('none', 'br') THEN 0 ELSE 1 END), 0) AS unknown
         FROM documents`,
      )
      .get() as { max_raw: number | bigint; max_br: number | bigint; unknown: number | bigint };
    return {
      maxRawBytes: Number(row.max_raw),
      maxCompressedBytes: Number(row.max_br),
      unknownCodecs: Number(row.unknown),
    };
  }

  private shardDb(shard: ShardInfo): DatabaseSync {
    let conn = this.connections.get(shard.path);
    if (!conn) {
      // Shard paths come from the catalog's own router.db, but confine them
      // to the catalog root anyway — defense in depth on a signed artifact.
      const abs = this.resolveCatalogPath(shard.path);
      conn = openCatalogDatabase(abs);
      this.connections.set(shard.path, conn);
    }
    return conn.db;
  }

  /**
   * A shard's sign-bit rows as one contiguous array, loaded on first use and
   * kept while the resident budget allows. Chunk ids must be dense from 1 —
   * the row index IS the id — so a gap is a corrupt shard, not a sparse one.
   */
  private shardBits(shard: ShardInfo): ShardBitIndex {
    const cached = this.bitIndexes.get(shard.path);
    if (cached) return cached;
    const db = this.shardDb(shard);
    const span = db
      .prepare(
        'SELECT COUNT(*) AS n, MIN(chunk_id) AS lo, MAX(chunk_id) AS hi FROM chunk_vectors_bit',
      )
      .get() as { n: number | bigint; lo: number | bigint | null; hi: number | bigint | null };
    const rows = Number(span.n);
    if (rows > 0 && (Number(span.lo) !== 1 || Number(span.hi) !== rows)) {
      throw new CatalogOpenError(`chunk ids are not dense in ${shard.path}`, 'corrupt');
    }
    const bytesPerRow = Math.ceil(this.dimensions() / 8);
    const bits = new Uint8Array(rows * bytesPerRow);
    const rowsIter = db
      .prepare('SELECT chunk_id, v FROM chunk_vectors_bit ORDER BY chunk_id')
      .iterate() as Iterable<{ chunk_id: number | bigint; v: Uint8Array }>;
    for (const row of rowsIter) {
      if (row.v.byteLength !== bytesPerRow) {
        throw new CatalogOpenError(
          `bit vector width ${row.v.byteLength} != ${bytesPerRow} in ${shard.path}`,
          'corrupt',
        );
      }
      bits.set(row.v, (Number(row.chunk_id) - 1) * bytesPerRow);
    }
    const index: ShardBitIndex = { bits, bytesPerRow, rows };
    let resident = bits.byteLength;
    for (const other of this.bitIndexes.values()) resident += other.bits.byteLength;
    for (const [key, other] of this.bitIndexes) {
      if (resident <= BIT_INDEX_BUDGET_BYTES) break;
      this.bitIndexes.delete(key);
      resident -= other.bits.byteLength;
    }
    this.bitIndexes.set(shard.path, index);
    return index;
  }

  /**
   * Load the next shard's sign bits that are not resident yet, if they fit
   * the resident budget. False when nothing is left to load. One shard per
   * call, so a host can keep answering queries between shards while it warms
   * a large catalog, and never evicts a shard it loaded a moment ago.
   */
  prewarmNextShard(): boolean {
    const bytesPerRow = Math.ceil(this.dimensions() / 8);
    let resident = 0;
    for (const index of this.bitIndexes.values()) resident += index.bits.byteLength;
    for (const shard of this.shards) {
      if (this.bitIndexes.has(shard.path)) continue;
      if (resident + shard.chunkCount * bytesPerRow > BIT_INDEX_BUDGET_BYTES) return false;
      this.shardBits(shard);
      return true;
    }
    return false;
  }

  /**
   * The stage-1 center the catalog's bits were derived with (a
   * `centered-sign` profile), or null for plain sign bits. Read from the
   * router's profile echo, never from this reader's registry: the echo is
   * the statement of how THIS catalog was built.
   */
  private binaryCenter(): Float32Array | null {
    if (this.binaryCenterCache !== undefined) return this.binaryCenterCache;
    const raw = this.meta.embedding_profile_json;
    let parsed: unknown = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    const profile = KnowledgeEmbeddingProfileSchema.safeParse(parsed);
    if (!profile.success) {
      throw new CatalogOpenError('router meta lacks a usable embedding profile', 'corrupt');
    }
    this.binaryCenterCache = embeddingProfileCenter(profile.data);
    return this.binaryCenterCache;
  }

  /** The chunk columns this catalog's schema has. */
  private chunkColumns(): string {
    return this.schemaVersion >= 5 ? `${CHUNK_COLUMNS}, ${MEDIA_COLUMNS}` : CHUNK_COLUMNS;
  }

  /** A shard's media rows with their int8 vectors (empty before index schema 5). */
  private shardMedia(shard: ShardInfo): ShardMediaIndex {
    const cached = this.mediaIndexes.get(shard.path);
    if (cached) return cached;
    const empty: ShardMediaIndex = {
      ids: [],
      modalities: [],
      int8: new Int8Array(0),
      idSet: new Set(),
    };
    if (this.schemaVersion < 5) {
      this.mediaIndexes.set(shard.path, empty);
      return empty;
    }
    const dims = this.dimensions();
    const rows = this.shardDb(shard)
      .prepare(
        `SELECT c.id, c.modality, v.v FROM chunks c JOIN chunk_vectors_int8 v ON v.chunk_id = c.id
         WHERE c.modality <> 'text' ORDER BY c.id`,
      )
      .all() as Array<{ id: number | bigint; modality: string; v: Uint8Array }>;
    const int8 = new Int8Array(rows.length * dims);
    rows.forEach((row, i) => {
      if (row.v.byteLength !== dims) {
        throw new CatalogOpenError(`int8 vector width ${row.v.byteLength} != ${dims}`, 'corrupt');
      }
      int8.set(new Int8Array(row.v.buffer, row.v.byteOffset, dims), i * dims);
    });
    const ids = rows.map((r) => Number(r.id));
    const index: ShardMediaIndex = {
      ids,
      modalities: rows.map((r) => r.modality as CatalogChunkMedia['modality']),
      int8,
      idSet: new Set(ids),
    };
    this.mediaIndexes.set(shard.path, index);
    return index;
  }

  /** Media rows this catalog holds, by modality (all zero before index schema 5). */
  mediaCounts(): { image: number; video: number; audio: number } {
    const counts = { image: 0, video: 0, audio: 0 };
    for (const shard of this.shards) {
      for (const modality of this.shardMedia(shard).modalities) counts[modality] += 1;
    }
    return counts;
  }

  /**
   * The media lane: every media row of every shard scored exactly against
   * the query (int8 rerank), keeping the best `perModality` of each kind.
   * Images sit at a lower cosine than text in a shared space, so in the text
   * lane's sign-bit pre-filter they would rarely survive the cut; media rows
   * are few enough (capped per catalog) to score them all.
   */
  searchMedia(
    queryVector: Float32Array,
    opts: { perModality?: number; allowedDocumentIds?: EligibleDocuments } = {},
  ): CatalogChunkHit[] {
    this.assertQueryWidth(queryVector);
    const eligible = opts.allowedDocumentIds;
    const eligibleIds = eligible instanceof DocumentSelection ? undefined : eligible;
    const perModality = opts.perModality ?? 4;
    const dims = this.dimensions();
    const best = new Map<
      CatalogChunkMedia['modality'],
      Array<{ shard: ShardInfo; id: number; cosine: number }>
    >();
    for (const shard of this.shards) {
      const index = this.shardMedia(shard);
      if (index.ids.length === 0) continue;
      const mask =
        eligible instanceof DocumentSelection ? this.layout().mask(shard.id, eligible) : undefined;
      for (let i = 0; i < index.ids.length; i++) {
        if (mask && mask.bytes[(index.ids[i] as number) - 1] !== 1) continue;
        let dot = 0;
        const base = i * dims;
        for (let d = 0; d < dims; d++)
          dot += (queryVector[d] as number) * ((index.int8[base + d] as number) / 127);
        const modality = index.modalities[i] as CatalogChunkMedia['modality'];
        const list = best.get(modality) ?? [];
        list.push({ shard, id: index.ids[i] as number, cosine: dot });
        best.set(modality, list);
      }
    }
    const hits: CatalogChunkHit[] = [];
    for (const list of best.values()) {
      list.sort((a, b) => b.cosine - a.cosine || a.id - b.id);
      let kept = 0;
      for (const candidate of list) {
        if (kept >= perModality) break;
        const row = this.shardDb(candidate.shard)
          .prepare(`SELECT ${this.chunkColumns()} FROM chunks WHERE id = ?`)
          .get(BigInt(candidate.id)) as Record<string, unknown> | undefined;
        if (!row) continue;
        if (eligibleIds && !eligibleIds.has(row.document_id as string)) continue;
        kept++;
        hits.push({
          ...this.hitFromRow(row, candidate.shard.id),
          cosine: candidate.cosine,
          source: 'vector',
        });
      }
    }
    return hits.sort((a, b) => (b.cosine ?? 0) - (a.cosine ?? 0));
  }

  private hitFromRow(
    row: Record<string, unknown>,
    shardId: number,
  ): Omit<CatalogChunkHit, 'cosine' | 'source'> {
    const media = mediaOf(row);
    return {
      chunkUid: row.chunk_uid as string,
      documentId: row.document_id as string,
      title: row.title as string,
      headingPath: parseHeadingPath(row.heading_path as string),
      lineStart: Number(row.line_start),
      lineEnd: Number(row.line_end),
      text: row.text as string,
      shardId,
      ...(media ? { media } : {}),
    };
  }

  /**
   * Refuse a query vector whose width is not the catalog's stored width,
   * before any scan: routing and rerank would otherwise score a silent
   * prefix or fail deep inside a shard with an untyped error.
   */
  private assertQueryWidth(queryVector: ArrayLike<number>): void {
    const dims = this.dimensions();
    if (queryVector.length !== dims) {
      throw new CatalogQueryError(
        `query vector has ${queryVector.length} dimensions, the catalog stores ${dims}`,
        'dimension',
      );
    }
  }

  /** The embedding dimension from the router's profile echo. */
  private dimensions(): number {
    const raw = this.meta.embedding_profile_json;
    if (raw) {
      try {
        const dims = (JSON.parse(raw) as { dimensions?: unknown }).dimensions;
        if (typeof dims === 'number' && dims > 0) return dims;
      } catch {
        /* fall through to the corrupt error */
      }
    }
    throw new CatalogOpenError('router meta lacks a usable embedding profile', 'corrupt');
  }

  /** Resolve a manifest/router path without allowing it to escape the catalog. */
  resolveCatalogPath(path: string): string {
    const root = resolve(this.rootDir);
    const target = resolve(root, path);
    const rel = relative(root, target);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new CatalogOpenError(`path escapes catalog root: ${path}`, 'corrupt');
    }
    return target;
  }

  // ── browsing (the shipped table of contents) ──────────────────────────────

  /** The format version the router was written with (`meta.format_version`). */
  get formatVersion(): string {
    return this.meta.format_version ?? '';
  }

  private documentColumns(documentPrefix = '', placementPrefix = documentPrefix): string {
    const base =
      'id, title, slug, summary, language, topic_id, source_url, source_revision, source_updated_at, attribution_json';
    const older = this.schemaVersion >= 3 ? `${base}, ordinal, meta_json` : base;
    const columns = this.schemaVersion >= 6 ? `${older}, n` : older;
    return columns
      .split(', ')
      .map((column) => {
        const prefix =
          column === 'topic_id' || column === 'ordinal' ? placementPrefix : documentPrefix;
        return prefix ? `${prefix}.${column} AS ${column}` : column;
      })
      .join(', ');
  }

  private documentOrder(): string {
    return this.schemaVersion >= 3
      ? 'ORDER BY (ordinal IS NULL), ordinal, slug, id'
      : 'ORDER BY slug, id';
  }

  /**
   * Every topic with its direct count and a rollup over its subtree, of all
   * documents or those of a scope. On a 0.5 catalog every document sits at a
   * root, so both counts agree there.
   */
  topics(scope: DocumentScope = {}): CatalogTopic[] {
    const within = this.scopeCondition(scope, 'd');
    const placed =
      this.schemaVersion >= 4
        ? 'SELECT p.topic_id, p.document_id FROM topic_documents p'
        : 'SELECT p.topic_id, p.id AS document_id FROM documents p';
    const counted = within
      ? `counted AS MATERIALIZED (${placed}
           WHERE ${this.schemaVersion >= 4 ? 'p.document_id' : 'p.id'} IN
             (SELECT d.id FROM documents d WHERE ${within.sql})),`
      : '';
    const rollup = within
      ? `SELECT sub.root AS id, COUNT(DISTINCT c.document_id) AS total
         FROM sub LEFT JOIN counted c ON c.topic_id = sub.id GROUP BY sub.root`
      : this.schemaVersion >= 4
        ? `SELECT sub.root AS id, COUNT(DISTINCT td.document_id) AS total
         FROM sub LEFT JOIN topic_documents td ON td.topic_id = sub.id GROUP BY sub.root`
        : `SELECT sub.root AS id, SUM(t.document_count) AS total
         FROM sub JOIN topics t ON t.id = sub.id GROUP BY sub.root`;
    const direct = within
      ? '(SELECT COUNT(*) FROM counted c WHERE c.topic_id = t.id) AS document_count'
      : 't.document_count';
    return (
      this.router.db
        .prepare(
          `WITH RECURSIVE sub(root, id, depth) AS (
             SELECT id, id, 0 FROM topics
             UNION ALL
             SELECT sub.root, t.id, sub.depth + 1 FROM topics t JOIN sub ON t.parent_id = sub.id
             WHERE sub.depth < ${TOPIC_WALK_MAX_DEPTH}
           ),
           ${counted}
           rollup AS (
             ${rollup}
           )
           SELECT t.id, t.parent_id, t.name, t.description, t.sort_key, ${direct},
                  rollup.total AS total_document_count
           FROM topics t JOIN rollup ON rollup.id = t.id
           ORDER BY t.sort_key, t.id`,
        )
        .all(...(within?.params ?? [])) as Array<{
        id: string;
        parent_id: string | null;
        name: string;
        description: string | null;
        sort_key: string;
        document_count: number | bigint;
        total_document_count: number | bigint;
      }>
    ).map((r) => ({
      id: r.id,
      parentId: r.parent_id,
      name: r.name,
      description: r.description,
      sortKey: r.sort_key,
      documentCount: Number(r.document_count),
      totalDocumentCount: Number(r.total_document_count),
    }));
  }

  // ── fields (0.9) ──────────────────────────────────────────────────────────

  /** The fields this catalog declares; empty before format 0.9. */
  get fields(): readonly KnowledgeField[] {
    return this.fieldIndex.fields;
  }

  /**
   * The fields a filter asks for that this catalog does not have, or has with
   * another type. Any at all means it has no matches, whatever the clause asks,
   * and that a caller must say it was not searched.
   */
  unansweredFields(filter: KnowledgeFieldFilter): string[] {
    return this.fieldIndex.unanswered(filter);
  }

  /** Validator support: what is wrong with the numbered documents and their values. */
  fieldProblems(): string[] {
    return this.fieldIndex.problems();
  }

  /** Validator support: documents by shard and first chunk, as schema 6 states them. */
  chunkRanges(shardId: number): IterableIterator<{ id: string; first: number; count: number }> {
    const rows = this.router.db
      .prepare(
        `SELECT id, chunk_first, chunk_count FROM documents
         WHERE shard_id = ? AND chunk_count > 0 ORDER BY chunk_first`,
      )
      .iterate(shardId) as Iterable<Record<string, unknown>>;
    return (function* () {
      for (const row of rows) {
        yield {
          id: String(row.id),
          first: Number(row.chunk_first),
          count: Number(row.chunk_count),
        };
      }
    })();
  }

  /**
   * How many documents of a listing have each value of a field. Exact, however
   * many there are. Null when the catalog cannot answer: it has no such field,
   * `period` does not fit it, or the filter asks for something it lacks.
   */
  fieldCounts(
    opts: DocumentListing & { field: string; period?: 'year' | 'month' },
  ): FieldCounts | null {
    if (opts.filter?.length && this.unansweredFields(opts.filter).length > 0) return null;
    const conditions = [this.filterCondition(opts, 'n'), this.numbersInListing(opts)].filter(
      (condition) => condition !== null,
    );
    const within: NumberCondition | null =
      conditions.length === 0
        ? null
        : {
            sql: conditions.map(({ sql }) => sql).join(' AND '),
            params: conditions.flatMap(({ params }) => params),
          };
    const counts = this.fieldIndex.counts(opts.field, within, opts.period);
    if (!counts) return null;
    const documents = within
      ? Number(
          (
            this.router.db
              .prepare(`SELECT COUNT(*) AS c FROM documents WHERE ${within.sql}`)
              .get(...within.params) as { c: number | bigint }
          ).c,
        )
      : this.fieldIndex.documents;
    return { documents, ...counts };
  }

  /** The numbers of a listing's documents as far as its topic and location go. */
  private numbersInListing(listing: DocumentListing): NumberCondition | null {
    const inTopic = listing.topicId
      ? {
          sql: `id IN (${this.sharedScope(listing.descendants ?? true)} SELECT document_id FROM scoped)`,
          params: [listing.topicId],
        }
      : null;
    const near = listing.spatial
      ? {
          sql: 'id IN (SELECT value FROM json_each(?))',
          params: [JSON.stringify([...this.spatialMatches(listing.spatial).keys()])],
        }
      : null;
    const parts = [inTopic, near].filter((part) => part !== null);
    if (parts.length === 0) return null;
    return {
      sql: `n IN (SELECT n FROM documents WHERE ${parts.map(({ sql }) => sql).join(' AND ')})`,
      params: parts.flatMap(({ params }) => params),
    };
  }

  private filterCondition(scope: DocumentScope, column: string): NumberCondition | null {
    if (!scope.filter?.length) return null;
    return this.fieldIndex.condition(scope.filter, column) ?? { sql: '0', params: [] };
  }

  /** A scope as a condition on rows of `documents`, or null when it limits nothing. */
  private scopeCondition(scope: DocumentScope, documents: string): NumberCondition | null {
    const filter = this.filterCondition(scope, `${documents}.n`);
    if (!scope.spatial) return filter;
    const near = JSON.stringify([...this.spatialMatches(scope.spatial).keys()]);
    return {
      sql: `${documents}.id IN (SELECT value FROM json_each(?))${filter ? ` AND ${filter.sql}` : ''}`,
      params: [near, ...(filter?.params ?? [])],
    };
  }

  private layout(): ChunkLayout {
    this.chunkLayout ??= new ChunkLayout(this.router.db, this.shards);
    return this.chunkLayout;
  }

  /**
   * The documents a search may return under a scope, which the searches below
   * take; null when the scope limits nothing. `places` has
   * where each was found, when the scope asks for a place.
   */
  selectDocuments(
    scope: DocumentScope,
  ): { eligible: EligibleDocuments; places?: ReadonlyMap<string, SpatialMatch> } | null {
    const near = scope.spatial ? this.spatialMatches(scope.spatial) : undefined;
    if (!scope.filter?.length)
      return near ? { eligible: new Set(near.keys()), places: near } : null;
    const selected = this.fieldIndex.select(scope.filter);
    if (!near) return { eligible: selected };
    if (selected.size === 0) return { eligible: selected, places: new Map() };
    const numbers = this.fieldIndex.numbersOf(near.keys());
    const places = new Map([...near].filter(([id]) => selected.has(numbers.get(id) ?? 0)));
    return {
      eligible: DocumentSelection.of(
        [...places.keys()].map((id) => numbers.get(id) as number),
        this.fieldIndex.documents,
      ),
      places,
    };
  }

  /**
   * A page of documents, by default including those filed under the topic's
   * descendants (`descendants: false` lists only the topic's own).
   */
  documentsPage(opts: DocumentListing & { offset?: number; limit?: number } = {}): {
    documents: CatalogDocumentMeta[];
    total: number;
  } {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const offset = Math.max(0, opts.offset ?? 0);
    if (this.schemaVersion >= 4 && opts.topicId) {
      return this.sharedDocumentsPage(opts.topicId, opts, limit, offset);
    }
    const { scope, where, params } = this.plainScope(opts);
    const total = Number(
      (
        this.router.db
          .prepare(`${scope} SELECT COUNT(*) AS n FROM documents ${where}`)
          .get(...(params as [])) as { n: number | bigint }
      ).n,
    );
    const documents = (
      this.router.db
        .prepare(
          `${scope} SELECT ${this.documentColumns()}
           FROM documents ${where} ${this.documentOrder()} LIMIT ? OFFSET ?`,
        )
        .all(...(params as []), limit, offset) as Array<Record<string, unknown>>
    ).map((row) => this.documentMeta(row));
    return { documents, total };
  }

  /**
   * Where each slug initial first appears in `documentsPage` order, for an
   * A–Z index over the listing. Only the alphabetical part counts: documents
   * with an ordinal are listed first in their curated order, so a fully
   * curated listing has no initials.
   */
  documentInitials(opts: DocumentListing = {}): CatalogDocumentInitial[] {
    const { sql, params } = this.listingRows(opts);
    const rows = this.router.db
      .prepare(
        `SELECT initial, MIN(position) AS position, COUNT(*) AS n FROM (
           SELECT substr(slug, 1, 1) AS initial, ordinal,
                  ROW_NUMBER() OVER (ORDER BY ${LISTING_ORDER}) - 1 AS position
           FROM (${sql})
         ) WHERE ordinal IS NULL GROUP BY initial ORDER BY position`,
      )
      .all(...(params as [])) as Array<{
      initial: string;
      position: number | bigint;
      n: number | bigint;
    }>;
    return rows.map((r) => ({
      initial: r.initial,
      offset: Number(r.position),
      count: Number(r.n),
    }));
  }

  /** A document's zero-based position in `documentsPage` order; null when the listing lacks it. */
  documentPosition(documentId: string, opts: DocumentListing = {}): number | null {
    const { sql, params } = this.listingRows(opts);
    const row = this.router.db
      .prepare(
        `SELECT position FROM (
           SELECT id, ROW_NUMBER() OVER (ORDER BY ${LISTING_ORDER}) - 1 AS position FROM (${sql})
         ) WHERE id = ?`,
      )
      .get(...(params as []), documentId) as { position: number | bigint } | undefined;
    return row ? Number(row.position) : null;
  }

  /** A listing's documents as `id, slug, ordinal` rows, ordered by LISTING_ORDER. */
  private listingRows(listing: DocumentListing): { sql: string; params: unknown[] } {
    if (this.schemaVersion >= 4 && listing.topicId) {
      const within = this.scopeCondition(listing, '+d');
      return {
        sql: `${this.sharedScope(listing.descendants ?? true, within)}, ${SHARED_PLACEMENT_RANK}
          SELECT d.id AS id, d.slug AS slug, p.ordinal AS ordinal
          FROM ranked p CROSS JOIN documents d ON d.id = p.document_id
          WHERE p.placement_rank = 1`,
        params: [listing.topicId, ...(within?.params ?? [])],
      };
    }
    const { scope, where, params } = this.plainScope(listing);
    const ordinal = this.schemaVersion >= 3 ? 'ordinal' : 'NULL';
    return {
      sql: `${scope} SELECT id, slug, ${ordinal} AS ordinal FROM documents ${where}`,
      params,
    };
  }

  private plainScope(listing: DocumentListing): {
    scope: string;
    where: string;
    params: unknown[];
  } {
    const inTopic = this.topicScope(listing.topicId, listing.descendants ?? true);
    const within = this.scopeCondition(listing, 'documents');
    if (!within) return inTopic;
    return {
      scope: inTopic.scope,
      where: `${inTopic.where ? `${inTopic.where} AND` : 'WHERE'} ${within.sql}`,
      params: [...inTopic.params, ...within.params],
    };
  }

  private topicScope(
    topicId: string | undefined,
    descendants: boolean,
  ): { scope: string; where: string; params: unknown[] } {
    if (topicId && descendants) {
      return {
        scope: `WITH RECURSIVE sub(id, depth) AS (
                 SELECT ?, 0
                 UNION ALL
                 SELECT t.id, sub.depth + 1 FROM topics t JOIN sub ON t.parent_id = sub.id
                 WHERE sub.depth < ${TOPIC_WALK_MAX_DEPTH}
               )`,
        where: 'WHERE topic_id IN (SELECT id FROM sub)',
        params: [topicId],
      };
    }
    if (topicId) return { scope: '', where: 'WHERE topic_id = ?', params: [topicId] };
    return { scope: '', where: '', params: [] };
  }

  /**
   * The topic's placements (schema 4) as `scoped`, limited to `within` (a
   * condition on `+d`): binds the topic id, then what `within` binds. The
   * cross join and the plus keep SQLite walking the topic once and testing each
   * document. Left to choose, it tries every match against every document: 13
   * seconds for a topic of 25,000 in a catalog of 300,000.
   */
  private sharedScope(descendants: boolean, within?: NumberCondition | null): string {
    const sub = descendants
      ? `SELECT ?, 0 UNION ALL SELECT t.id, sub.depth + 1 FROM topics t
         JOIN sub ON t.parent_id = sub.id WHERE sub.depth < ${TOPIC_WALK_MAX_DEPTH}`
      : 'SELECT ?, 0';
    return `WITH RECURSIVE sub(id, depth) AS (${sub}), scoped AS (
      SELECT td.document_id, td.topic_id, td.ordinal, t.sort_key
      FROM topic_documents td JOIN topics t ON t.id = td.topic_id
      ${within ? 'CROSS JOIN documents d ON d.id = td.document_id' : ''}
      WHERE td.topic_id IN (SELECT id FROM sub) ${within ? `AND ${within.sql}` : ''}
    )`;
  }

  /** A reference is a placement, not a duplicate result or a redirect page. */
  private sharedDocumentsPage(
    topicId: string,
    listing: DocumentListing,
    limit: number,
    offset: number,
  ): {
    documents: CatalogDocumentMeta[];
    total: number;
  } {
    const within = this.scopeCondition(listing, '+d');
    const scope = this.sharedScope(listing.descendants ?? true, within);
    const params = [topicId, ...(within?.params ?? [])];
    const total = Number(
      (
        this.router.db
          .prepare(`${scope} SELECT COUNT(DISTINCT document_id) AS n FROM scoped`)
          .get(...params) as { n: number | bigint }
      ).n,
    );
    const documents = (
      this.router.db
        .prepare(
          `${scope}, ${SHARED_PLACEMENT_RANK} SELECT ${this.documentColumns('d', 'p')}
        FROM ranked p CROSS JOIN documents d ON d.id = p.document_id
        WHERE p.placement_rank = 1
        ORDER BY (p.ordinal IS NULL), p.ordinal, d.slug, d.id LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as Array<Record<string, unknown>>
    ).map((row) => this.documentMeta(row));
    return { documents, total };
  }

  /** Integrity facts kept separate from browse counts, which include shared references. */
  tocIntegrity(): {
    placements: number;
    invalidReferences: number;
    missingPrimary: number;
    incorrectCounts: number;
    duplicateReferences: number;
  } {
    const count = (sql: string) =>
      Number((this.router.db.prepare(sql).get() as { n: number | bigint }).n);
    const relation = this.schemaVersion >= 4 ? 'topic_documents' : 'documents';
    const incorrectCounts = count(
      `SELECT COUNT(*) AS n FROM topics t LEFT JOIN
       (SELECT topic_id, COUNT(*) AS n FROM ${relation} GROUP BY topic_id) r ON r.topic_id = t.id
       WHERE t.document_count != COALESCE(r.n, 0)`,
    );
    if (this.schemaVersion < 4)
      return {
        placements: count('SELECT COUNT(*) AS n FROM documents'),
        invalidReferences: 0,
        missingPrimary: 0,
        incorrectCounts,
        duplicateReferences: 0,
      };
    return {
      placements: count('SELECT COUNT(*) AS n FROM topic_documents'),
      invalidReferences: count(
        `SELECT COUNT(*) AS n FROM topic_documents r
         LEFT JOIN documents d ON d.id = r.document_id LEFT JOIN topics t ON t.id = r.topic_id
         WHERE d.id IS NULL OR t.id IS NULL OR
           (r.ordinal IS NOT NULL AND (typeof(r.ordinal) != 'integer' OR r.ordinal < -2147483648 OR r.ordinal > 2147483647))`,
      ),
      missingPrimary: count(
        `SELECT COUNT(*) AS n FROM documents d WHERE NOT EXISTS (
           SELECT 1 FROM topic_documents r WHERE r.document_id = d.id AND r.topic_id = d.topic_id AND r.ordinal IS d.ordinal)`,
      ),
      incorrectCounts,
      duplicateReferences: count(
        'SELECT COUNT(*) AS n FROM (SELECT topic_id, document_id FROM topic_documents GROUP BY topic_id, document_id HAVING COUNT(*) > 1)',
      ),
    };
  }

  getDocument(id: string): (CatalogDocumentMeta & { markdown: string }) | null {
    const row = this.router.db
      .prepare(
        `SELECT ${this.documentColumns()}, body_codec, body_blob
         FROM documents WHERE id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...this.documentMeta(row), markdown: this.decodeBody(id, row) };
  }

  /**
   * One passage by its citation id (`knowledge://…#chunk=<uid>`), from the
   * shard the document's chunks live in. Null when the document or the
   * passage is not in this catalog, which is what a fabricated or stale
   * citation looks like.
   */
  getChunk(
    documentId: string,
    chunkUid: string,
  ): Omit<CatalogChunkHit, 'cosine' | 'source'> | null {
    const doc = this.router.db
      .prepare('SELECT shard_id FROM documents WHERE id = ?')
      .get(documentId) as { shard_id: number | bigint } | undefined;
    if (!doc) return null;
    const shardId = Number(doc.shard_id);
    const shard = this.shards.find((s) => s.id === shardId);
    if (!shard) return null;
    const row = this.shardDb(shard)
      .prepare(`SELECT ${this.chunkColumns()} FROM chunks WHERE chunk_uid = ? AND document_id = ?`)
      .get(chunkUid, documentId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hitFromRow(row, shardId);
  }

  /** Documents whose `topic_id` names no declared topic (a validator check). */
  documentsWithUndeclaredTopic(): number {
    return Number(
      (
        this.router.db
          .prepare(
            'SELECT COUNT(*) AS n FROM documents d LEFT JOIN topics t ON t.id = d.topic_id WHERE t.id IS NULL',
          )
          .get() as { n: number | bigint }
      ).n,
    );
  }

  /**
   * Validator support: every `meta_json` must be a JSON object within the
   * byte limit. Returns the offending ids (capped) rather than throwing.
   */
  checkDocumentMeta(maxBytes: number, cap = 5): { invalid: string[]; oversize: string[] } {
    const invalid: string[] = [];
    const oversize: string[] = [];
    if (this.schemaVersion < 3) return { invalid, oversize };
    const rows = this.router.db
      .prepare('SELECT id, meta_json FROM documents WHERE meta_json IS NOT NULL')
      .iterate() as Iterable<{ id: string; meta_json: string }>;
    for (const row of rows) {
      if (invalid.length >= cap && oversize.length >= cap) break;
      if (Buffer.byteLength(row.meta_json, 'utf8') > maxBytes) {
        if (oversize.length < cap) oversize.push(row.id);
        continue;
      }
      if (parseJsonObject(row.meta_json) === null && invalid.length < cap) invalid.push(row.id);
    }
    return { invalid, oversize };
  }

  /** Validator support: decoded bodies, streamed one at a time. */
  *documentBodies(): IterableIterator<{ id: string; markdown: string }> {
    const rows = this.router.db
      .prepare('SELECT id, body_codec, body_blob FROM documents ORDER BY id')
      .iterate() as Iterable<Record<string, unknown>>;
    for (const row of rows) {
      const id = row.id as string;
      yield { id, markdown: this.decodeBody(id, row) };
    }
  }

  private decodeBody(id: string, row: Record<string, unknown>): string {
    const blob = row.body_blob as Uint8Array;
    if (blob.byteLength > MAX_KNOWLEDGE_DOCUMENT_BYTES + 1024) {
      throw new CatalogOpenError(`document body exceeds the stored-size limit: ${id}`, 'corrupt');
    }
    let body: Buffer;
    if (row.body_codec === 'br') {
      try {
        body = brotliDecompressSync(blob, { maxOutputLength: MAX_KNOWLEDGE_DOCUMENT_BYTES });
      } catch (error) {
        throw new CatalogOpenError(
          `document body is invalid or exceeds the decompression limit: ${id} (${error instanceof Error ? error.message : String(error)})`,
          'corrupt',
        );
      }
    } else if (row.body_codec === 'none') {
      body = Buffer.from(blob);
      if (body.byteLength > MAX_KNOWLEDGE_DOCUMENT_BYTES) {
        throw new CatalogOpenError(`document body exceeds the size limit: ${id}`, 'corrupt');
      }
    } else {
      throw new CatalogOpenError(`unknown document body codec for ${id}`, 'corrupt');
    }
    return body.toString('utf8');
  }

  // ── assets ────────────────────────────────────────────────────────────────

  /**
   * The manifest's `files` entries under `assets/`, read lazily: the
   * declaration in the manifest is what authorizes serving a file, since
   * extraction reconciled and hashed every declared entry.
   */
  private assetIndex(): Map<string, CatalogAssetInfo> {
    if (this.assetsByPath) return this.assetsByPath;
    const index = new Map<string, CatalogAssetInfo>();
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(this.rootDir, MANIFEST_PATH), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.assetsByPath = index;
        return index;
      }
      throw new CatalogOpenError(
        `cannot read ${MANIFEST_PATH}: ${error instanceof Error ? error.message : String(error)}`,
        'corrupt',
      );
    }
    const files = (raw as { files?: unknown } | null)?.files;
    if (Array.isArray(files)) {
      for (const file of files as Array<Record<string, unknown>>) {
        const path = file?.path;
        if (typeof path !== 'string' || !isKnowledgeAssetPath(path)) continue;
        const contentType = assetContentType(path);
        if (!contentType || typeof file.sizeBytes !== 'number' || typeof file.sha256 !== 'string') {
          continue;
        }
        index.set(path, { path, contentType, sizeBytes: file.sizeBytes, sha256: file.sha256 });
      }
    }
    this.assetsByPath = index;
    return index;
  }

  /** Declared assets, sorted by path. */
  assets(): CatalogAssetInfo[] {
    return [...this.assetIndex().values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * Where a declared asset lives on disk, so a large one (video, audio) can be
   * streamed with byte ranges instead of read whole. Checks containment and
   * the manifest size; the content hash was verified once, at extraction.
   */
  assetFile(path: string): CatalogAssetFile | null {
    const info = this.assetIndex().get(path);
    if (!info) return null;
    if (info.sizeBytes > maxKnowledgeAssetBytes(path)) {
      throw new CatalogOpenError(`asset exceeds the size limit: ${path}`, 'corrupt');
    }
    const absPath = this.resolveCatalogPath(path);
    let size: number;
    try {
      size = statSync(absPath).size;
    } catch (error) {
      throw new CatalogOpenError(
        `cannot read asset ${path}: ${error instanceof Error ? error.message : String(error)}`,
        'corrupt',
      );
    }
    if (size !== info.sizeBytes) {
      throw new CatalogOpenError(`asset size differs from the manifest: ${path}`, 'corrupt');
    }
    return { ...info, absPath };
  }

  /** One declared asset's bytes, or null when the catalog declares no such asset. */
  readAsset(path: string): CatalogAssetRead | null {
    const info = this.assetIndex().get(path);
    if (!info) return null;
    if (info.sizeBytes > maxKnowledgeAssetBytes(path)) {
      throw new CatalogOpenError(`asset exceeds the size limit: ${path}`, 'corrupt');
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.resolveCatalogPath(path));
    } catch (error) {
      throw new CatalogOpenError(
        `cannot read asset ${path}: ${error instanceof Error ? error.message : String(error)}`,
        'corrupt',
      );
    }
    if (bytes.byteLength !== info.sizeBytes) {
      throw new CatalogOpenError(`asset size differs from the manifest: ${path}`, 'corrupt');
    }
    return { ...info, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  }

  private documentMeta(row: Record<string, unknown>): CatalogDocumentMeta {
    const document = rowToDocumentMeta(row);
    const locations = this.spatial.locations(document.id);
    const fields = this.fields.length > 0 ? this.fieldIndex.valuesOf(Number(row.n)) : undefined;
    return {
      ...document,
      ...(locations.length > 0 ? { locations } : {}),
      ...(fields ? { fields } : {}),
    };
  }

  documentLocations(documentId: string): KnowledgeLocation[] {
    return this.spatial.locations(documentId);
  }
  documentLocationRows() {
    return this.spatial.rows();
  }
  spatialIntegrity() {
    return this.spatial.integrity();
  }
  spatialMatches(radius: KnowledgeRadius): Map<string, SpatialMatch> {
    return this.spatial.matches(radius);
  }

  nearbyDocuments(
    radius: KnowledgeRadius,
    opts: { offset?: number; limit?: number; filter?: KnowledgeFieldFilter } = {},
  ): {
    documents: Array<CatalogDocumentMeta & SpatialMatch>;
    total: number;
  } {
    const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
    const limit = Math.max(1, Math.min(500, Math.trunc(opts.limit ?? 50)));
    const scope = this.selectDocuments({ spatial: radius, filter: opts.filter });
    const ordered = [...(scope?.places ?? [])].sort(
      (a, b) =>
        a[1].distanceMeters - b[1].distanceMeters || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    );
    const get = this.router.db.prepare(
      `SELECT ${this.documentColumns()} FROM documents d WHERE d.id = ?`,
    );
    return {
      total: ordered.length,
      documents: ordered.slice(offset, offset + limit).map(([id, match]) => ({
        ...this.documentMeta(get.get(id) as Record<string, unknown>),
        ...match,
      })),
    };
  }

  /**
   * The documents about places in an area, the most prominent first (or the
   * nearest, in a circle). For a map or a person's surroundings, where an area
   * holds far more documents than anyone can be shown; `nearbyDocuments` pages
   * through all of them. `prominence` and what kind of place it is are the
   * producer's where the catalog says (place-facts.ts); without, prominence is
   * estimated (prominence.ts).
   */
  placesIn(
    area: KnowledgeRadius | readonly KnowledgeBounds[],
    opts: {
      order?: 'prominence' | 'distance';
      limit?: number;
      filter?: KnowledgeFieldFilter;
    } = {},
  ): { documents: CatalogPlace[]; total: number } {
    const limit = Math.max(1, Math.min(500, Math.trunc(opts.limit ?? 50)));
    let found: Array<Pick<CatalogPlace, 'id' | 'matchedLocation' | 'distanceMeters'>> =
      'radiusMeters' in area
        ? [...this.spatial.matches(area)].map(([id, match]) => ({ id, ...match }))
        : [...this.spatial.within(area)].map(([id, matchedLocation]) => ({ id, matchedLocation }));
    if (found.length > 0 && opts.filter?.length) {
      const selected = this.fieldIndex.select(opts.filter);
      const numbers =
        selected.size > 0
          ? this.fieldIndex.numbersOf(found.map((place) => place.id))
          : new Map<string, number>();
      found = found.filter((place) => selected.has(numbers.get(place.id) ?? 0));
    }
    if (!found.length) return { documents: [], total: 0 };
    const ids = found.map((place) => place.id);
    const said = this.fieldIndex.valuesFor(ids, Object.values(GEZK_FIELDS));
    const aliases = this.aliasCounts();
    const stated =
      this.schemaVersion >= 3 ? "json_extract(meta_json, '$.place') AS place" : 'NULL AS place';
    const facts = new Map(
      this.router.db
        .prepare(
          `SELECT id, length(body_blob) AS bytes, body_codec AS codec, ${stated} FROM documents
           WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(ids))
        .map((row) => {
          const id = String(row.id);
          const estimated = estimateProminence({
            bodyBytes: Number(row.bytes),
            bodyCodec: String(row.codec),
            aliases: aliases.get(id) ?? 0,
          });
          const stated = placeFacts(parseJsonObject(row.place), said.get(id));
          return [id, { prominence: estimated, ...stated }];
        }),
    );
    const ranked = found.map((place) => ({ ...place, prominence: 0, ...facts.get(place.id) }));
    const nearest = opts.order === 'distance';
    ranked.sort(
      (a, b) =>
        (nearest ? (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0) : 0) ||
        b.prominence - a.prominence ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const get = this.router.db.prepare(
      `SELECT ${this.documentColumns()} FROM documents d WHERE d.id = ?`,
    );
    return {
      total: ranked.length,
      documents: ranked.slice(0, limit).map((place) => ({
        ...this.documentMeta(get.get(place.id) as Record<string, unknown>),
        ...place,
      })),
    };
  }

  private aliasCountsCache: ReadonlyMap<string, number> | undefined;
  /** Other names per document. Counted once: the table is keyed by alias, not document. */
  private aliasCounts(): ReadonlyMap<string, number> {
    this.aliasCountsCache ??= new Map(
      this.router.db
        .prepare('SELECT document_id AS id, COUNT(*) AS c FROM aliases GROUP BY document_id')
        .all()
        .map((row) => [String(row.id), Number(row.c)]),
    );
    return this.aliasCountsCache;
  }

  /** The shards that hold any of the documents, in order. */
  shardsForDocuments(eligible: EligibleDocuments): number[] {
    if (!eligible.size) return [];
    if (eligible instanceof DocumentSelection) return this.layout().shardsOf(eligible);
    return this.router.db
      .prepare(
        'SELECT DISTINCT shard_id FROM documents WHERE id IN (SELECT value FROM json_each(?)) ORDER BY shard_id',
      )
      .all(JSON.stringify([...eligible]))
      .map((row) => Number(row.shard_id));
  }

  // ── search ────────────────────────────────────────────────────────────────

  /**
   * Catalog-wide title/summary/alias FTS — always runs regardless of routing.
   * Name-first: an exact title, then title-weighted BM25 (see fts-query.ts).
   */
  searchDocumentsFts(
    query: string,
    limit = 10,
    eligible?: EligibleDocuments,
  ): Array<{ documentId: string; rank: number }> {
    try {
      return documentFtsTopIds(this.router.db, query, limit, eligible).map((documentId, i) => ({
        documentId,
        rank: i,
      }));
    } catch {
      return [];
    }
  }

  /**
   * Router-level shape stats: topic-tree size and total route centroids.
   * Read-only counts for inspectors and recall/routing diagnostics — a
   * single-topic catalog fills shards in documentId order, which is the
   * first thing to check when centroid routing underperforms.
   */
  routerStats(): { topics: number; routeCentroids: number } {
    const count = (table: string): number =>
      Number(
        (
          this.router.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as {
            c: number | bigint;
          }
        ).c,
      );
    return { topics: count('topics'), routeCentroids: count('route_centroids') };
  }

  /**
   * Score every shard against the (unit float32) query: shard score = max
   * cosine over its centroids (§3.4). This is the cross-catalog routing
   * primitive — the daemon merges scores from every active catalog and
   * takes the top-S GLOBALLY, so multiple catalogs share one scan budget.
   */
  scoreShards(queryVector: Float32Array): Array<{ shardId: number; score: number }> {
    this.assertQueryWidth(queryVector);
    const rows = this.router.db
      .prepare('SELECT shard_id, embedding FROM route_centroids')
      .all() as Array<{ shard_id: number | bigint; embedding: Uint8Array }>;
    const best = new Map<number, number>();
    for (const row of rows) {
      const centroid = new Float32Array(
        row.embedding.buffer,
        row.embedding.byteOffset,
        Math.floor(row.embedding.byteLength / 4),
      );
      let dot = 0;
      for (let i = 0; i < queryVector.length; i++) dot += centroid[i]! * queryVector[i]!;
      const id = Number(row.shard_id);
      if (dot > (best.get(id) ?? Number.NEGATIVE_INFINITY)) best.set(id, dot);
    }
    // A shard with no centroid row (empty shard) simply never routes.
    return [...best.entries()].map(([shardId, score]) => ({ shardId, score }));
  }

  /**
   * Top-S shard ids within THIS catalog (single-catalog callers, tests).
   * With the raw `query`, also the shard of the page it names by title
   * (`titleRouteShards`), so the result can exceed S by `TITLE_ROUTE_SHARDS`.
   */
  routeShards(queryVector: Float32Array, shardBudget: number, query?: string): number[] {
    if (this.shards.length <= shardBudget) return this.shards.map((s) => s.id);
    const routed = this.scoreShards(queryVector)
      .sort((a, b) => b.score - a.score)
      .slice(0, shardBudget)
      .map((s) => s.shardId);
    if (query) {
      for (const named of this.titleRouteShards(query, TITLE_ROUTE_SHARDS)) {
        if (!routed.includes(named.shardId)) routed.push(named.shardId);
      }
    }
    return routed;
  }

  /**
   * Title-assisted routing: the shards holding the pages `query` names by
   * title (`namedTitleMatches`), most specific name first, at most `limit`
   * distinct shards. Centroid routing compares a question with averages of
   * whole shards, and e5 scores those in a band a few hundredths wide, so
   * the shard holding the very page a question names can rank 8th of 10:
   * "Who were the members of ABBA?" never reached the ABBA article in the
   * Wikipedia music catalog. Its title does — the vector arm scans that
   * shard too. Measured on the 10-shard music and film-tv catalogs, one such
   * shard lifted end-to-end recall@8 on "What is <title>?" questions from
   * 86% to 92% and 84% to 91%, at about 0.15 extra shard scans per query.
   *
   * `score` is the named match's specificity (fts-query.ts), comparable
   * across catalogs closely enough for the daemon to choose which catalogs'
   * shards to add when several name a page. Empty on any FTS error.
   */
  titleRouteShards(query: string, limit: number): Array<{ shardId: number; score: number }> {
    if (limit <= 0) return [];
    try {
      const shardOf = this.router.db.prepare('SELECT shard_id FROM documents WHERE id = ?');
      const out: Array<{ shardId: number; score: number }> = [];
      for (const named of namedTitleMatches(this.router.db, query, limit * 4)) {
        const row = shardOf.get(named.documentId) as { shard_id: number | bigint } | undefined;
        if (!row) continue;
        const shardId = Number(row.shard_id);
        if (out.some((o) => o.shardId === shardId)) continue;
        out.push({ shardId, score: named.score });
        if (out.length >= limit) break;
      }
      return out.sort((a, b) => compareScores(b.score, a.score));
    } catch {
      return [];
    }
  }

  /**
   * Two-stage semantic search over the routed shards: sign-bit scan
   * (stage 1) → int8 rerank (stage 2). Sequential by design (§9).
   */
  searchSemantic(
    queryVector: Float32Array,
    opts: {
      shardBudget?: number;
      finalK?: number;
      /** Only these (`selectDocuments`), in every shard that holds any. */
      allowedDocumentIds?: EligibleDocuments;
      /** The raw query text: adds the shard of the page it names (`routeShards`). */
      query?: string;
    } = {},
  ): CatalogChunkHit[] {
    const shardIds = opts.allowedDocumentIds
      ? this.shardsForDocuments(opts.allowedDocumentIds)
      : this.routeShards(queryVector, opts.shardBudget ?? ROUTE_SHARDS_EXPLICIT, opts.query);
    return this.searchShards(
      queryVector,
      shardIds,
      opts.finalK ?? RERANK_FINAL_K,
      opts.allowedDocumentIds,
    );
  }

  /**
   * The scan stage against an EXPLICIT shard list — what the daemon calls
   * after global cross-catalog routing has already spent the S budget.
   */
  searchShards(
    queryVector: Float32Array,
    shardIds: number[],
    finalK: number,
    eligible?: EligibleDocuments,
  ): CatalogChunkHit[] {
    this.assertQueryWidth(queryVector);
    // Centered bits need a centered query; the int8 rerank below always
    // uses the raw unit query, since int8 vectors are never centered.
    const center = this.binaryCenter();
    const scanQuery = center ? centerVector(queryVector, center) : queryVector;
    const hits: CatalogChunkHit[] = [];
    for (const shardId of shardIds) {
      const shard = this.shards.find((s) => s.id === shardId);
      if (!shard) continue;
      const db = this.shardDb(shard);
      const media = this.shardMedia(shard);
      const rows = this.eligibleTextChunks(shard, media, eligible);
      const candidates = asymmetricTopK(
        this.shardBits(shard),
        scanQuery,
        rerankK(finalK, rows.size),
        rows.eligible,
        rows.excluded,
      ).map((hit) => ({
        chunk_id: hit.chunkId,
      }));
      if (candidates.length === 0) continue;
      const getInt8 = db.prepare('SELECT v FROM chunk_vectors_int8 WHERE chunk_id = ?');
      const reranked = candidates
        .map((c) => {
          const row = getInt8.get(BigInt(c.chunk_id)) as { v: Uint8Array } | undefined;
          if (!row) return null;
          const int8 = new Int8Array(row.v.buffer, row.v.byteOffset, row.v.byteLength);
          return { chunkId: Number(c.chunk_id), cosine: rerankScore(queryVector, int8) };
        })
        .filter((r): r is { chunkId: number; cosine: number } => r !== null)
        .sort((a, b) => b.cosine - a.cosine)
        .slice(0, finalK);
      const getChunk = db.prepare(`SELECT ${this.chunkColumns()} FROM chunks WHERE id = ?`);
      for (const r of reranked) {
        const row = getChunk.get(BigInt(r.chunkId)) as Record<string, unknown> | undefined;
        if (!row) continue;
        hits.push({ ...this.hitFromRow(row, shardId), cosine: r.cosine, source: 'vector' });
      }
    }
    hits.sort((a, b) => (b.cosine ?? 0) - (a.cosine ?? 0));
    return hits;
  }

  /** What the text scan of one shard may return, and how many rows that leaves. */
  private eligibleTextChunks(
    shard: ShardInfo,
    media: ShardMediaIndex,
    documents: EligibleDocuments | undefined,
  ): {
    size: number;
    eligible?: ReadonlySet<number> | Uint8Array;
    excluded?: ReadonlySet<number>;
  } {
    if (documents instanceof DocumentSelection) {
      const { bytes, size } = this.layout().mask(shard.id, documents);
      let left = size;
      for (const id of media.ids) {
        left -= bytes[id - 1] as number;
        bytes[id - 1] = 0;
      }
      return { size: left, eligible: bytes };
    }
    const excluded = media.ids.length > 0 ? { excluded: media.idSet } : {};
    if (!documents) return { size: shard.chunkCount - media.ids.length, ...excluded };
    const eligible = new Set(
      this.shardDb(shard)
        .prepare('SELECT id FROM chunks WHERE document_id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify([...documents]))
        .map((row) => Number(row.id)),
    );
    return { size: eligible.size, eligible, ...excluded };
  }

  /** Chunk-body FTS over the routed shards (explicit search only). */
  searchChunksFts(
    query: string,
    shardIds: number[],
    limitPerShard = 12,
    eligible?: EligibleDocuments,
  ): CatalogChunkHit[] {
    const hits: CatalogChunkHit[] = [];
    for (const shardId of shardIds) {
      const shard = this.shards.find((s) => s.id === shardId);
      if (!shard) continue;
      const db = this.shardDb(shard);
      try {
        const match = selectiveFtsQuery(query, shard.chunkCount, (phrase) =>
          this.chunkFtsRows(shard, db, phrase),
        );
        if (!match) return hits;
        if (eligible instanceof DocumentSelection) {
          const mask = this.layout().mask(shard.id, eligible);
          for (const row of this.maskedChunksFts(db, match, limitPerShard, mask)) {
            hits.push({ ...this.hitFromRow(row, shardId), source: 'fts' });
          }
          continue;
        }
        const rows = db
          .prepare(
            `SELECT ${this.chunkColumns()
              .split(', ')
              .map((column) => `c.${column}`)
              .join(', ')}
             FROM fts_chunks f JOIN chunks c ON c.id = f.rowid
             WHERE fts_chunks MATCH ? ${eligible ? 'AND c.document_id IN (SELECT value FROM json_each(?))' : ''} ORDER BY f.rank LIMIT ?`,
          )
          .all(
            ...(eligible
              ? [match, JSON.stringify([...eligible]), limitPerShard]
              : [match, limitPerShard]),
          ) as Array<Record<string, unknown>>;
        for (const row of rows) {
          hits.push({ ...this.hitFromRow(row, shardId), source: 'fts' });
        }
      } catch {
        /* malformed FTS query after escaping — treat as no hits */
      }
    }
    return hits;
  }

  /** The best chunks a mask lets through. Ranks by row number, then reads the text. */
  private maskedChunksFts(
    db: DatabaseSync,
    match: string,
    limit: number,
    mask: RowMask,
  ): Array<Record<string, unknown>> {
    const ranked = rankedWithin(
      mask,
      limit,
      (condition, params, reach) =>
        db
          .prepare(
            `SELECT rowid FROM fts_chunks WHERE fts_chunks MATCH ? ${condition}
             ORDER BY rank LIMIT ?`,
          )
          .all(match, ...params, reach),
      (row) => Number(row.rowid),
    );
    const read = db.prepare(`SELECT ${this.chunkColumns()} FROM chunks WHERE id = ?`);
    return ranked.flatMap((row) => {
      const chunk = read.get(row.rowid as number | bigint) as Record<string, unknown> | undefined;
      return chunk ? [chunk] : [];
    });
  }

  /** Rows of one shard's `fts_chunks` an FTS5 phrase matches — what `selectiveFtsQuery` prunes on. */
  private chunkFtsRows(shard: ShardInfo, db: DatabaseSync, phrase: string): number {
    const key = `${shard.path}\u0000${phrase}`;
    let rows = this.chunkTermRows.get(key);
    if (rows === undefined) {
      if (this.chunkTermRows.size >= CHUNK_TERM_ROWS_CACHE_MAX) this.chunkTermRows.clear();
      const row = db
        .prepare('SELECT COUNT(*) AS c FROM fts_chunks WHERE fts_chunks MATCH ?')
        .get(phrase) as { c: number | bigint };
      rows = Number(row.c);
      this.chunkTermRows.set(key, rows);
    }
    return rows;
  }

  /**
   * Embedder-free integrity smoke: chunk 1's own bit vector must be its own
   * nearest neighbor — proves the shard's vectors load and scan. Returns
   * false instead of throwing (callers report a reason).
   */
  selfKnnSmoke(shardId: number): boolean {
    const shard = this.shards.find((s) => s.id === shardId);
    if (!shard) return false;
    try {
      const index = this.shardBits(shard);
      if (index.rows === 0) return false;
      const first = index.bits.subarray(0, index.bytesPerRow);
      const nearest = hammingTopK(index, first, 1)[0];
      return nearest !== undefined && nearest.chunkId === 1 && nearest.distance === 0;
    } catch {
      return false;
    }
  }
}

function parseJsonObject<T>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as T)
      : null;
  } catch {
    return null;
  }
}

function rowToDocumentMeta(row: Record<string, unknown>): CatalogDocumentMeta {
  const ordinal = row.ordinal;
  return {
    id: row.id as string,
    title: row.title as string,
    slug: row.slug as string,
    summary: (row.summary as string | null) ?? null,
    language: row.language as string,
    topicId: row.topic_id as string,
    ordinal: typeof ordinal === 'number' || typeof ordinal === 'bigint' ? Number(ordinal) : null,
    sourceUrl: (row.source_url as string | null) ?? null,
    sourceRevision: (row.source_revision as string | null) ?? null,
    sourceUpdatedAt: (row.source_updated_at as string | null) ?? null,
    attribution: parseJsonObject<Record<string, string>>(row.attribution_json),
    meta: parseJsonObject<Record<string, unknown>>(row.meta_json),
  };
}

function parseHeadingPath(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}
