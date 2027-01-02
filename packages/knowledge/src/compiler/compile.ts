/**
 * `.gezk` compiler (gezk 0.7 to 0.9; spec in bendyline/gezk). One owner of normalization, chunk
 * ids, embedding-profile conformance, SQLite schema, shard assignment,
 * centroid routing, and deterministic archive layout — the CLI's Markdown
 * adapter and Qualla's Wikipedia adapter both feed this API.
 *
 * Determinism contract (§11): identical inputs + identical toolchain
 * fingerprint ⇒ byte-identical archive. Everything time- or random-shaped is
 * an input (`createdAt`) or seeded (k-means); the embedder is injected so
 * callers control its determinism (tests inject a hash-based embedder; the
 * real pipeline's content-hash vector cache is the reproducibility
 * authority across machines).
 *
 * Memory note: documents are collected and sorted in-process. That is fine
 * for author-built catalogs (the CLI path); the Wikipedia-scale pipeline
 * spools per-catalog NDJSON partitions and feeds each partition separately
 * (its documents arrive pre-sorted), so the in-memory set stays bounded.
 */

import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import type {
  CatalogDocument,
  KnowledgeCatalogManifest,
  KnowledgeChunkingProfile,
  KnowledgeEmbeddingProfile,
  KnowledgeField,
  KnowledgeFieldValue,
} from '@bendyline/gezk';
import {
  GEZK_MANIFEST_KIND,
  KnowledgeCatalogManifestSchema,
  KnowledgeFieldsSchema,
  KnowledgeLocationsSchema,
  KnowledgeOrdinalSchema,
  KnowledgeTocReferenceSchema,
  canonicalizeJson,
  embeddingProfileMinimumFormat,
  fieldValueList,
  formatAtLeast,
  isKnowledgeMediaAssetPath,
  normalizeLongitude,
  spatialManifest,
  unknownReservedFields,
} from '@bendyline/gezk';
import { writeGezkArchive } from '../archive/write.js';
import { passageEmbedInput } from '../chunking/embed-input.js';
import { type MarkdownChunk, chunkMarkdownProfile } from '../chunking/markdown-chunker.js';
import {
  BODY_CODEC_MIN_BYTES,
  CENTROID_CHUNKS_PER,
  CENTROID_KMEANS_MAX_ITER,
  CENTROID_MAX_PER_SHARD,
  CENTROID_SAMPLE_MAX,
  GEZK_APPLICATION_ID,
  GEZK_FORMAT_GENERATIONS,
  type GezkFormatVersion,
  LICENSE_NOTICE_PATH,
  MANIFEST_PATH,
  MAX_KNOWLEDGE_DOCUMENT_BYTES,
  MAX_KNOWLEDGE_DOCUMENT_META_BYTES,
  MAX_KNOWLEDGE_TOPIC_DEPTH,
  README_PATH,
  ROUTER_DB_PATH,
  SHARD_MAX_CHUNKS,
  SHARD_TARGET_CHUNKS,
} from '../format/constants.js';
import { routerDdlFor, shardDdlFor } from '../format/ddl.js';
import { hashFileStreaming } from '../format/file-hash.js';
import { chunkContentHash, chunkUid, documentSlug } from '../format/ids.js';
import { DatabaseSync } from '../format/node-sqlite.js';
import {
  l2Normalize,
  profileUnitVector,
  quantizeBinaryForProfile,
  quantizeInt8,
} from '../format/quantize.js';
import { storedFieldValue } from '../reader/field-index.js';
import { SMOKE_QUERY_TOP_N, documentSmokeQueryMisses } from '../reader/fts-query.js';
import { KNOWLEDGE_TOOLCHAIN } from '../toolchain.js';
import {
  type CompileAsset,
  type PreparedAsset,
  omitSkippedAssetReferences,
  prepareAssets,
} from './assets.js';
import { type MediaEmbedder, type MediaRow, collectMediaRows } from './media-rows.js';

export type { CompileAsset } from './assets.js';

export interface CompileTopic {
  id: string;
  name: string;
  parentId?: string;
  description?: string;
  sortKey?: string;
}

export interface CompileKnowledgeCatalogOptions {
  catalog: {
    id: string;
    version: string;
    name: string;
    description?: string;
    language: string;
    publisher: { id: string; name: string; url?: string };
    /** Supplied, never wall-clock — determinism. */
    createdAt: string;
    license: { name: string; spdx?: string; noticePath?: string; attributionRequired: boolean };
    sourceSnapshot?: { name: string; date: string; taxonomyVersion?: string };
  };
  /** The shipped table of contents — the compiler REJECTS an empty list. */
  topics: CompileTopic[];
  /**
   * The typed fields documents may give values (`CatalogDocument.fields`), for
   * readers to filter and count on. Declaring any makes the catalog format 0.9;
   * an undeclared field or a value of the wrong type fails the build.
   */
  fields?: KnowledgeField[];
  documents: AsyncIterable<CatalogDocument>;
  outputPath: string;
  embeddingProfile: KnowledgeEmbeddingProfile;
  chunkingProfile: KnowledgeChunkingProfile;
  /**
   * Profile-conformant passage embedder: takes ALREADY-PREFIXED texts,
   * returns unit vectors at the profile's dimension. Injected so the CLI
   * wires the daemon's pipeline, Qualla wires its worker pool, and tests
   * wire a deterministic fake.
   */
  embed: (texts: string[]) => Promise<number[][]>;
  /** The profile tokenizer's counter (chunking + header truncation). */
  countTokens: (text: string) => number;
  /**
   * Embeds the images, audio and video the documents reference into the
   * profile's space (format 0.8 media rows; see media-rows.ts). Absent, a
   * catalog carries text rows only, whatever its assets.
   */
  embedMedia?: MediaEmbedder;
  /** Scratch directory for the staged databases (removed on success). */
  workDir: string;
  smokeQueries?: Array<{ query: string; expectedDocumentIds: string[] }>;
  /**
   * How to treat `smokeQueries` at seal time. Every recorded query is
   * verified against the BUILT index with the validator's exact semantics
   * (sanitize → fts_documents → top-N) before the manifest is written — a
   * catalog must never ship sanity queries it cannot answer (the arts-pilot
   * "smoke:Abbey (missing 1315)" install failure).
   *
   * - 'require' (default): every query must pass; a miss fails the build
   *   with the query, the missing ids, and guidance.
   * - 'select': the list is CANDIDATES — verify in order, record the first
   *   three that pass, and fail only when none do. For producers that
   *   derive queries mechanically (Qualla uses article titles) and cannot
   *   know in advance which titles win the BM25 rank race.
   */
  smokeQueryPolicy?: 'require' | 'select';
  /** Provenance; defaults to this package's identity. */
  toolchain?: KnowledgeCatalogManifest['toolchain'];
  /**
   * Extra archive files (path → utf8 content). `README.md` and
   * `LICENSES/catalog.txt` are always shipped: minimal ones are generated
   * from the catalog block unless supplied here. Paths under `assets/` are
   * refused here — images go through `assets`.
   */
  extraFiles?: Record<string, string>;
  /**
   * Images shipped under `assets/` for document bodies to reference by
   * archive path. Each is validated against the format's asset rules
   * (path grammar, size, leading bytes matching the extension, inert SVG)
   * and declared in `manifest.files` like every other entry.
   */
  assets?: CompileAsset[];
  /**
   * Invalid image content (type mismatch, oversized file, or active SVG)
   * fails by default. `warn` omits it and replaces its body references with
   * their text. Invalid paths, duplicates, and aggregate limits still fail.
   */
  invalidAssets?: 'error' | 'warn';
  onWarning?: (message: string) => void;
  /**
   * Last touch before the manifest is archived — the signing seam
   * (signatures/signing.ts `signManifest`). Must only add/replace the
   * `signature` field; the result is re-parsed, so structural edits fail
   * loudly rather than shipping.
   */
  finalizeManifest?: (manifest: KnowledgeCatalogManifest) => KnowledgeCatalogManifest;
  onProgress?: (progress: { phase: string; done: number; total: number }) => void;
  embedBatchSize?: number;
  /**
   * TEST/EVAL override of the 200k shard target (the gezk spec §8.1) —
   * lets a small corpus build multi-shard so routing recall can be measured
   * against a scan-all control without a 2M-document corpus. Production
   * builds must not set it: the constant IS the format's scale design.
   */
  shardTargetChunks?: number;
  /**
   * How a multi-shard catalog's documents are assigned to shards.
   *
   * - `'topic'` (default; the gezk spec §8.1): greedy fill in
   *   `(topicPathKey, documentId)` order, so shards are slices of the table
   *   of contents.
   * - `'semantic'`: embed every chunk first, then fill shards by balanced
   *   k-means over each document's mean chunk vector, so documents that
   *   answer the same queries share a shard and routing (§8.4) reaches them
   *   within its budget. Topic slices put an artist, their albums and their
   *   songs in different shards. Within a shard documents keep
   *   `(topicPathKey, documentId)` order. Every chunk is still embedded
   *   exactly once: vectors are staged in `workDir` between the passes.
   *
   * Measured on a 1.85M-chunk Wikipedia music catalog (155 queries,
   * routed recall@8 vs an exact scan): 10 shards, S=6 82.6% → 85.7% and
   * S=3 52.1% → 63.9%; recut to 37 shards, S=6 36.0% → 55.5%. The gain
   * grows with the shard count.
   */
  shardFill?: 'topic' | 'semantic';
}

export interface CompileReport {
  manifest: KnowledgeCatalogManifest;
  documents: number;
  /** Every row of the shard `chunks` tables: text chunks plus media rows. */
  chunks: number;
  /** Media rows by modality (all zero without `embedMedia`). */
  media: { image: number; video: number; audio: number };
  shards: number;
  archiveBytes: number;
}

interface PreparedDocument {
  doc: CatalogDocument;
  topicPathKey: string;
  /** The topic the document is filed at: the last segment of its path. */
  leafTopicId: string;
  placements: Array<{ topicId: string; ordinal: number | null }>;
  metaJson: string | null;
  chunks: MarkdownChunk[];
  /** Media rows, written after the text chunks (0.8). */
  media: MediaRow[];
  /** What the document says about each declared field, by its position (0.9). */
  fields: Array<{ field: number; values: KnowledgeFieldValue[] }>;
}

export async function compileKnowledgeCatalog(
  opts: CompileKnowledgeCatalogOptions,
): Promise<CompileReport> {
  if (opts.topics.length === 0) {
    throw new Error(
      'a catalog must ship a table of contents: provide at least one topic (a flat corpus gets a single root topic)',
    );
  }
  const topicById = assertTopicForest(opts.topics);
  const fields = declaredFields(opts.fields ?? []);
  const { assets: preparedAssets, skippedPaths } = prepareAssets(
    opts.assets ?? [],
    opts.extraFiles ?? {},
    opts,
  );
  const profile = opts.embeddingProfile;
  const chunkerOpts = {
    unit: opts.chunkingProfile.unit,
    target: opts.chunkingProfile.target,
    overlap: opts.chunkingProfile.overlap,
    countTokens: opts.countTokens,
  };

  // ── collect + sort + chunk ────────────────────────────────────────────────
  const prepared: PreparedDocument[] = [];
  const seenIds = new Set<string>();
  for await (const input of opts.documents) {
    const locations = KnowledgeLocationsSchema.parse(input.locations ?? [])
      .map((location) => ({
        ...location,
        longitude: normalizeLongitude(location.longitude),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const doc = {
      ...input,
      locations,
      markdown: omitSkippedAssetReferences(input.markdown, skippedPaths),
    };
    if (seenIds.has(doc.id)) throw new Error(`duplicate document id: ${doc.id}`);
    seenIds.add(doc.id);
    const leafTopicId = assertTopicPath(topicById, doc.id, doc.topicPath);
    const placements = [
      {
        topicId: leafTopicId,
        ordinal: doc.ordinal === undefined ? null : KnowledgeOrdinalSchema.parse(doc.ordinal),
      },
    ];
    const leaves = new Set([leafTopicId]);
    for (const raw of doc.tocReferences ?? []) {
      const reference = KnowledgeTocReferenceSchema.parse(raw);
      const topicId = assertTopicPath(topicById, doc.id, reference.topicPath);
      if (leaves.has(topicId))
        throw new Error(`document ${doc.id} has a repeated TOC placement at '${topicId}'`);
      leaves.add(topicId);
      placements.push({ topicId, ordinal: reference.ordinal ?? null });
    }
    placements.sort((a, b) => (a.topicId < b.topicId ? -1 : a.topicId > b.topicId ? 1 : 0));
    prepared.push({
      doc,
      topicPathKey: doc.topicPath.join('/'),
      leafTopicId,
      placements,
      metaJson: encodeDocumentMeta(doc),
      chunks: chunkMarkdownProfile(normalizeMarkdown(doc.markdown), chunkerOpts),
      media: [],
      fields: documentFields(fields, doc),
    });
  }
  prepared.sort((a, b) =>
    a.topicPathKey === b.topicPathKey
      ? a.doc.id < b.doc.id
        ? -1
        : a.doc.id > b.doc.id
          ? 1
          : 0
      : a.topicPathKey < b.topicPathKey
        ? -1
        : 1,
  );
  const totalChunks = prepared.reduce((sum, p) => sum + p.chunks.length, 0);

  // ── media pass: every referenced image/audio/video embedded once, before
  //    any database exists, so counts, shard fill and generation are known ──
  if (opts.embedMedia) {
    const rows = await collectMediaRows({
      documents: prepared.map((p) => ({
        id: p.doc.id,
        title: p.doc.title,
        markdown: normalizeMarkdown(p.doc.markdown),
        chunks: p.chunks,
      })),
      assets: preparedAssets,
      profile,
      embedMedia: opts.embedMedia,
      countTokens: opts.countTokens,
      onWarning: opts.onWarning,
    });
    for (const p of prepared) p.media = rows.get(p.doc.id) ?? [];
  }
  const mediaCounts = { image: 0, video: 0, audio: 0 };
  for (const p of prepared) for (const row of p.media) mediaCounts[row.modality] += 1;
  const totalMedia = mediaCounts.image + mediaCounts.video + mediaCounts.audio;
  /** Rows of the shard `chunks` tables: text chunks plus media rows. */
  const totalRows = totalChunks + totalMedia;
  const rowsOf = (p: PreparedDocument): number => p.chunks.length + p.media.length;

  const formatVersion = catalogFormatVersion(profile, preparedAssets, totalMedia, fields.length);
  const indexSchemaVersion = GEZK_FORMAT_GENERATIONS[formatVersion];
  const shardDdl = shardDdlFor(indexSchemaVersion);
  /** Schema 6 numbers its documents, which is what field values hang on. */
  const numbered = indexSchemaVersion >= 6;

  const shardTarget = opts.shardTargetChunks ?? SHARD_TARGET_CHUNKS;
  const embedded = totalRows <= shardTarget;
  const semanticFill = opts.shardFill === 'semantic' && !embedded;
  /** The exact passage text the embedder sees for one chunk (§5). */
  const embedInput = (p: PreparedDocument, chunk: MarkdownChunk): string =>
    passageEmbedInput({
      passageInstruction: profile.passageInstruction,
      title: p.doc.title,
      headingPath: chunk.headingPath,
      text: chunk.text,
      headerMaxTokens: opts.chunkingProfile.contextHeader.max,
      countTokens: opts.countTokens,
    });

  rmSync(opts.workDir, { recursive: true, force: true });
  mkdirSync(join(opts.workDir, 'index', 'shards'), { recursive: true });

  // ── semantic fill, pass 1: embed everything once, staged in prepared order ─
  const stagedPath = join(opts.workDir, 'staged-vectors.f32');
  let staged: StagedVectorReader | null = null;
  let docVectors: Float32Array[] = [];
  if (semanticFill) {
    docVectors = await stageVectors({
      prepared,
      stagedPath,
      profile,
      batchSize: opts.embedBatchSize ?? 32,
      embed: opts.embed,
      embedInput,
      onProgress: (done) => opts.onProgress?.({ phase: 'embed', done, total: totalChunks }),
    });
    staged = new StagedVectorReader(stagedPath, profile.dimensions);
  }

  // ── shard assignment (topic slices — §8.1 — or semantic clusters) ─────────
  const shardOf = new Map<string, number>();
  let shardCount = 1;
  if (embedded) {
    for (const p of prepared) shardOf.set(p.doc.id, 0);
  } else if (semanticFill) {
    shardCount = Math.ceil(totalRows / shardTarget);
    const capacity = Math.min(SHARD_MAX_CHUNKS, Math.ceil((totalRows / shardCount) * 1.02));
    const assignment = semanticShards(
      docVectors,
      prepared.map(rowsOf),
      shardCount,
      capacity,
      seedFor(`${opts.catalog.id}#shard-fill`, 0),
    );
    prepared.forEach((p, i) => shardOf.set(p.doc.id, assignment[i] as number));
    // Numbered by first appearance, so a centre that won nothing leaves no gap.
    shardCount = new Set(assignment).size;
    docVectors = [];
  } else {
    let current = 0;
    let filled = 0;
    for (const p of prepared) {
      if (filled > 0 && filled + rowsOf(p) > shardTarget) {
        current++;
        filled = 0;
      }
      shardOf.set(p.doc.id, current);
      filled += rowsOf(p);
    }
    shardCount = current + 1;
  }

  // ── staged database files ─────────────────────────────────────────────────
  const routerStaged = join(opts.workDir, ROUTER_DB_PATH);
  const shardPath = (id: number): string =>
    embedded ? ROUTER_DB_PATH : `index/shards/${String(id).padStart(3, '0')}.db`;

  // Every staged connection must close on ALL exit paths: an open handle
  // makes the workDir rmSync fail with EBUSY on Windows (both our own
  // cleanup and a caller's retry into the same workDir).
  const shardDbs = new Map<number, DatabaseSync>();
  const router = createCatalogDb(routerStaged, indexSchemaVersion);
  const closeAll = (): void => {
    for (const db of [router, ...shardDbs.values()]) {
      try {
        db.close();
      } catch {
        // already closed on the success path
      }
    }
  };
  try {
    router.exec(routerDdlFor(indexSchemaVersion));
    // One transaction per database for the whole build: without it every
    // insert autocommits (journal DELETE ⇒ an fsync each), which turns a
    // thousand-document build into minutes on Windows.
    router.exec('BEGIN');
    if (embedded) {
      router.exec(shardDdl.replace('CREATE TABLE meta', 'CREATE TABLE IF NOT EXISTS meta'));
    }

    const commonMeta: Record<string, string> = {
      format_version: String(formatVersion),
      index_schema_version: String(indexSchemaVersion),
      catalog_id: opts.catalog.id,
      catalog_version: opts.catalog.version,
      embedding_profile_id: profile.id,
      chunking_profile_id: opts.chunkingProfile.id,
    };
    const putMeta = (db: DatabaseSync, extra: Record<string, string>) => {
      const stmt = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
      for (const [k, v] of Object.entries({ ...commonMeta, ...extra })) stmt.run(k, v);
    };
    putMeta(router, {
      embedding_profile_json: JSON.stringify(profile),
      chunking_profile_json: JSON.stringify(opts.chunkingProfile),
      created_at: opts.catalog.createdAt,
      ...(numbered ? { fields_json: JSON.stringify(fields) } : {}),
      ...(opts.toolchain ? { toolchain_json: JSON.stringify(opts.toolchain) } : {}),
    });

    // topics (document_count filled below)
    const topicDocCount = new Map<string, number>();
    for (const p of prepared) {
      for (const placement of p.placements) {
        topicDocCount.set(placement.topicId, (topicDocCount.get(placement.topicId) ?? 0) + 1);
      }
    }
    {
      const stmt = router.prepare(
        'INSERT INTO topics (id, parent_id, name, description, sort_key, document_count) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const t of [...opts.topics].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        stmt.run(
          t.id,
          t.parentId ?? null,
          t.name,
          t.description ?? null,
          t.sortKey ?? t.name.toLowerCase(),
          topicDocCount.get(t.id) ?? 0,
        );
      }
    }

    // documents + aliases + doc-FTS (+ numbers and field values from schema 6)
    {
      const insertDoc = router.prepare(
        `INSERT INTO documents (id, title, slug, summary, language, topic_id, ordinal, shard_id,
        chunk_count, source_url, source_revision, source_updated_at, attribution_json, meta_json,
        body_codec, body_blob${numbered ? ', n, chunk_first' : ''})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${numbered ? ', ?, ?' : ''})`,
      );
      const insertValue = numbered
        ? router.prepare('INSERT INTO field_values (field, value, n) VALUES (?, ?, ?)')
        : null;
      const insertEmpty = numbered
        ? router.prepare('INSERT INTO field_empty (field, n) VALUES (?, ?)')
        : null;
      /** Chunks the documents before this one have put in each shard. */
      const chunksBefore = new Map<number, number>();
      const insertLocation = router.prepare(
        `INSERT INTO document_locations (document_id, location_id, latitude, longitude, role, provenance_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insertPlacement = router.prepare(
        'INSERT INTO topic_documents (topic_id, document_id, ordinal) VALUES (?, ?, ?)',
      );
      const insertAlias = router.prepare(
        'INSERT OR IGNORE INTO aliases (alias, document_id) VALUES (?, ?)',
      );
      const insertFts = router.prepare(
        numbered
          ? 'INSERT INTO fts_documents (title, summary, aliases, document_id, rowid) VALUES (?, ?, ?, ?, ?)'
          : 'INSERT INTO fts_documents (title, summary, aliases, document_id) VALUES (?, ?, ?, ?)',
      );
      for (const [index, p] of prepared.entries()) {
        const n = BigInt(index + 1);
        const shardId = shardOf.get(p.doc.id) as number;
        const before = chunksBefore.get(shardId) ?? 0;
        chunksBefore.set(shardId, before + rowsOf(p));
        const body = Buffer.from(normalizeMarkdown(p.doc.markdown), 'utf8');
        if (body.byteLength > MAX_KNOWLEDGE_DOCUMENT_BYTES) {
          throw new Error(
            `document ${p.doc.id} exceeds the ${MAX_KNOWLEDGE_DOCUMENT_BYTES} byte body limit`,
          );
        }
        const useBrotli = body.length >= BODY_CODEC_MIN_BYTES;
        const blob = useBrotli
          ? brotliCompressSync(body, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
                [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
              },
            })
          : body;
        insertDoc.run(
          p.doc.id,
          p.doc.title,
          p.doc.slug || documentSlug(p.doc.title),
          p.doc.summary ?? null,
          p.doc.language,
          p.leafTopicId,
          p.doc.ordinal === undefined ? null : BigInt(p.doc.ordinal),
          BigInt(shardId),
          BigInt(rowsOf(p)),
          p.doc.sourceUrl ?? null,
          p.doc.sourceRevision ?? null,
          p.doc.sourceUpdatedAt ?? null,
          p.doc.attribution ? JSON.stringify(p.doc.attribution) : null,
          p.metaJson,
          useBrotli ? 'br' : 'none',
          blob,
          ...(numbered ? [n, rowsOf(p) === 0 ? null : BigInt(before + 1)] : []),
        );
        for (const { field, values } of p.fields) {
          if (values.length === 0) insertEmpty?.run(BigInt(field), n);
          for (const value of values) {
            insertValue?.run(BigInt(field), storedFieldValue(value), n);
          }
        }
        for (const location of p.doc.locations ?? []) {
          const provenance = location.provenance ? canonicalizeJson(location.provenance) : null;
          if (provenance !== null && Buffer.byteLength(provenance) > 16_384) {
            throw new Error(
              `document ${p.doc.id} location ${location.id} provenance exceeds 16384 bytes`,
            );
          }
          insertLocation.run(
            p.doc.id,
            location.id,
            location.latitude,
            location.longitude,
            location.role,
            provenance,
          );
        }
        for (const placement of p.placements) {
          insertPlacement.run(
            placement.topicId,
            p.doc.id,
            placement.ordinal === null ? null : BigInt(placement.ordinal),
          );
        }
        const aliases = [...new Set(p.doc.aliases ?? [])].sort();
        for (const alias of aliases) insertAlias.run(alias, p.doc.id);
        insertFts.run(
          p.doc.title,
          p.doc.summary ?? '',
          aliases.join(' '),
          p.doc.id,
          ...(numbered ? [n] : []),
        );
      }
    }

    // ── per-shard chunk + vector writes ───────────────────────────────────────
    const shardChunkCounts = new Map<number, number>();
    const shardDocCounts = new Map<number, number>();
    const shardTopicIds = new Map<number, Set<string>>();
    /** Deterministic stride samples of float vectors per shard, for k-means. */
    const shardSamples = new Map<number, Float32Array[]>();

    const shardDb = (id: number): DatabaseSync => {
      if (embedded) return router;
      let db = shardDbs.get(id);
      if (!db) {
        db = createCatalogDb(join(opts.workDir, shardPath(id)), indexSchemaVersion);
        db.exec(shardDdl);
        db.exec('BEGIN');
        shardDbs.set(id, db);
      }
      return db;
    };

    /** Cached per-db insert statements — re-preparing per row is a hot cost. */
    const vecStmts = new Map<
      DatabaseSync,
      { vec: ReturnType<DatabaseSync['prepare']>; int8: ReturnType<DatabaseSync['prepare']> }
    >();
    const vecStmtsFor = (db: DatabaseSync) => {
      let stmts = vecStmts.get(db);
      if (!stmts) {
        stmts = {
          vec: db.prepare('INSERT INTO chunk_vectors_bit (chunk_id, v) VALUES (?, ?)'),
          int8: db.prepare('INSERT INTO chunk_vectors_int8 (chunk_id, v) VALUES (?, ?)'),
        };
        vecStmts.set(db, stmts);
      }
      return stmts;
    };

    const embedBatchSize = opts.embedBatchSize ?? 32;
    let pendingTexts: string[] = [];
    let pendingRows: Array<{ shardId: number; chunkId: number }> = [];
    let processedChunks = 0;

    const flushEmbeds = async (): Promise<void> => {
      if (pendingTexts.length === 0) return;
      // Semantic fill already embedded every chunk in this same order (pass 1).
      const vectors = staged ? staged.next(pendingTexts.length) : await opts.embed(pendingTexts);
      if (vectors.length !== pendingTexts.length) {
        throw new Error(
          `embedder returned ${vectors.length} vectors for ${pendingTexts.length} texts`,
        );
      }
      for (let i = 0; i < vectors.length; i++) {
        // Staged vectors were projected in pass 1; fresh ones are raw model output.
        const raw = vectors[i] as number[];
        const unit = staged ? l2Normalize(raw) : profileUnitVector(profile, raw);
        if (unit.length !== profile.dimensions) {
          throw new Error(
            `embedder returned dim ${unit.length}, profile expects ${profile.dimensions}`,
          );
        }
        const row = pendingRows[i] as { shardId: number; chunkId: number };
        const stmts = vecStmtsFor(shardDb(row.shardId));
        // Sign bits per the profile: raw for `sign`, from `unit − center` for
        // `centered-sign` (§6.2). Readers derive the query's side the same way.
        stmts.vec.run(BigInt(row.chunkId), Buffer.from(quantizeBinaryForProfile(profile, unit)));
        stmts.int8.run(BigInt(row.chunkId), Buffer.from(quantizeInt8(unit).buffer));
        // Deterministic stride sample for centroids (§3.3).
        const samples = shardSamples.get(row.shardId) ?? [];
        shardSamples.set(row.shardId, samples);
        const stride = Math.max(1, Math.ceil(totalChunks / CENTROID_SAMPLE_MAX));
        if ((row.chunkId - 1) % stride === 0) samples.push(unit);
      }
      processedChunks += pendingTexts.length;
      opts.onProgress?.({
        phase: staged ? 'write' : 'embed',
        done: processedChunks,
        total: totalChunks,
      });
      pendingTexts = [];
      pendingRows = [];
    };

    for (const p of prepared) {
      const shardId = shardOf.get(p.doc.id) as number;
      const db = shardDb(shardId);
      shardDocCounts.set(shardId, (shardDocCounts.get(shardId) ?? 0) + 1);
      const topics = shardTopicIds.get(shardId) ?? new Set<string>();
      topics.add(p.leafTopicId);
      shardTopicIds.set(shardId, topics);

      const insertChunk = db.prepare(
        `INSERT INTO chunks (chunk_uid, document_id, ordinal, title, heading_path, heading_text,
        line_start, line_end, token_count, content_hash, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      );
      const insertChunkFts = db.prepare(
        'INSERT INTO fts_chunks (rowid, title, heading_text, text) VALUES (?, ?, ?, ?)',
      );
      for (let ordinal = 0; ordinal < p.chunks.length; ordinal++) {
        const chunk = p.chunks[ordinal] as MarkdownChunk;
        const headingText = chunk.headingPath.join(' > ');
        const row = insertChunk.get(
          chunkUid(p.doc.id, ordinal, chunk.text),
          p.doc.id,
          BigInt(ordinal),
          p.doc.title,
          JSON.stringify(chunk.headingPath),
          headingText,
          BigInt(chunk.lineStart),
          BigInt(chunk.lineEnd),
          BigInt(opts.countTokens(chunk.text)),
          chunkContentHash(chunk.text),
          chunk.text,
        ) as { id: number | bigint };
        const chunkId = Number(row.id);
        insertChunkFts.run(BigInt(chunkId), p.doc.title, headingText, chunk.text);
        shardChunkCounts.set(shardId, (shardChunkCounts.get(shardId) ?? 0) + 1);

        // Embed input = title + heading path header (≤ contextHeader.maxTokens)
        // + chunk text, with the profile's passage instruction (§5).
        pendingTexts.push(embedInput(p, chunk));
        pendingRows.push({ shardId, chunkId });
        if (pendingTexts.length >= embedBatchSize) await flushEmbeds();
      }
      if (p.media.length > 0) {
        // Media rows follow the text, so every text chunk id is the id a
        // text-only build gives it. Their vectors are written here, never
        // sampled into routing centroids (those route text queries to text).
        const insertMedia = db.prepare(
          `INSERT INTO chunks (chunk_uid, document_id, ordinal, title, heading_path, heading_text,
          line_start, line_end, token_count, content_hash, text, modality, asset_path, mime_type,
          width, height, start_ms, end_ms, attribution_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        );
        const stmts = vecStmtsFor(db);
        p.media.forEach((media, index) => {
          const ordinal = p.chunks.length + index;
          const headingText = media.headingPath.join(' > ');
          const row = insertMedia.get(
            chunkUid(p.doc.id, ordinal, `media:${media.modality}:${media.contentHash}`),
            p.doc.id,
            BigInt(ordinal),
            p.doc.title,
            JSON.stringify(media.headingPath),
            headingText,
            BigInt(media.line),
            BigInt(media.line),
            BigInt(opts.countTokens(media.text)),
            media.contentHash,
            media.text,
            media.modality,
            media.assetPath,
            media.mimeType,
            media.width === null ? null : BigInt(media.width),
            media.height === null ? null : BigInt(media.height),
            media.startMs === null ? null : BigInt(media.startMs),
            media.endMs === null ? null : BigInt(media.endMs),
            media.attributionJson,
          ) as { id: number | bigint };
          const chunkId = Number(row.id);
          insertChunkFts.run(BigInt(chunkId), p.doc.title, headingText, media.text);
          shardChunkCounts.set(shardId, (shardChunkCounts.get(shardId) ?? 0) + 1);
          const unit = profileUnitVector(profile, media.vector);
          stmts.vec.run(BigInt(chunkId), Buffer.from(quantizeBinaryForProfile(profile, unit)));
          stmts.int8.run(BigInt(chunkId), Buffer.from(quantizeInt8(unit).buffer));
        });
      }
    }
    await flushEmbeds();
    staged?.close();
    rmSync(stagedPath, { force: true });

    // ── per-shard meta, then seal external shards so the router can record
    //    their real byte sizes ─────────────────────────────────────────────────
    for (let id = 0; id < shardCount; id++) {
      if (!embedded)
        putMeta(shardDb(id), {
          shard_id: String(id),
          chunk_count: String(shardChunkCounts.get(id) ?? 0),
        });
    }
    if (embedded) putMeta(router, { shard_id: '0', chunk_count: String(totalRows) });

    // VACUUM INTO final staged files (deterministic layout).
    const finalDir = join(opts.workDir, 'final');
    mkdirSync(join(finalDir, 'index', 'shards'), { recursive: true });
    const vacuumed: Array<{ archivePath: string; absPath: string }> = [];
    const vacuumInto = (db: DatabaseSync, archivePath: string): string => {
      db.exec('COMMIT');
      const dest = join(finalDir, archivePath);
      db.exec(`VACUUM INTO '${dest.replaceAll("'", "''").replaceAll('\\', '/')}'`);
      vacuumed.push({ archivePath, absPath: dest });
      return dest;
    };
    // The embedded shard IS the router, whose size is unknowable until it is
    // sealed: its shards row records 0 and the manifest carries the size.
    const shardBytes = new Map<number, number>();
    if (!embedded) {
      for (let id = 0; id < shardCount; id++) {
        shardBytes.set(id, statSync(vacuumInto(shardDb(id), shardPath(id))).size);
      }
    }

    // ── shards table + centroids (§3.3) ───────────────────────────────────────
    {
      const insertShard = router.prepare(
        'INSERT INTO shards (id, path, chunk_count, document_count, topic_ids_json, centroid_count, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      const insertCentroid = router.prepare(
        'INSERT INTO route_centroids (shard_id, embedding, weight) VALUES (?, ?, ?)',
      );
      for (let id = 0; id < shardCount; id++) {
        const chunkCount = shardChunkCounts.get(id) ?? 0;
        const samples = shardSamples.get(id) ?? [];
        const k = Math.max(
          1,
          Math.min(CENTROID_MAX_PER_SHARD, Math.ceil(chunkCount / CENTROID_CHUNKS_PER)),
        );
        const centroids = kMeans(samples, k, seedFor(opts.catalog.id, id));
        // Shard row first — route_centroids carries an FK to shards(id).
        insertShard.run(
          BigInt(id),
          shardPath(id),
          BigInt(chunkCount),
          BigInt(shardDocCounts.get(id) ?? 0),
          JSON.stringify([...(shardTopicIds.get(id) ?? [])].sort()),
          BigInt(centroids.length),
          BigInt(shardBytes.get(id) ?? 0),
        );
        for (const c of centroids) {
          insertCentroid.run(BigInt(id), Buffer.from(c.centroid.buffer.slice(0)), BigInt(c.weight));
        }
      }
    }
    vacuumInto(router, ROUTER_DB_PATH);
    router.close();
    for (const db of shardDbs.values()) db.close();

    // ── smoke-query verification (seal gate) ──────────────────────────────────
    // Run against the FINAL vacuumed router with the validator's own
    // semantics, so what the build proves is exactly what installs check.
    let smokeQueries = opts.smokeQueries;
    if (smokeQueries && smokeQueries.length > 0) {
      const routerFinal = new DatabaseSync(join(finalDir, ROUTER_DB_PATH), { readOnly: true });
      try {
        const verdicts = smokeQueries.map((smoke) => ({
          smoke,
          missing: documentSmokeQueryMisses(routerFinal, smoke),
        }));
        if ((opts.smokeQueryPolicy ?? 'require') === 'select') {
          smokeQueries = verdicts
            .filter((v) => v.missing.length === 0)
            .slice(0, 3)
            .map((v) => v.smoke);
          if (smokeQueries.length === 0) {
            throw new Error(
              `no smoke-query candidate passes against the built index (tried ${verdicts.length}: ${verdicts.map((v) => `"${v.smoke.query}"`).join(', ')}) — the fts_documents index cannot surface any candidate's expected document in the top ${SMOKE_QUERY_TOP_N}`,
            );
          }
        } else {
          const failed = verdicts.filter((v) => v.missing.length > 0);
          if (failed.length > 0) {
            throw new Error(
              `smoke queries failed against the built index: ${failed
                .map((v) => `"${v.smoke.query}" (missing ${v.missing.join(', ')})`)
                .join(
                  '; ',
                )} — every recorded sanity query must return its expected documents in the top ${SMOKE_QUERY_TOP_N} fts_documents results; pick more specific queries (distinctive titles beat common words in the rank race) or pass smokeQueryPolicy: 'select' with candidates`,
            );
          }
        }
      } finally {
        routerFinal.close();
      }
    }

    // ── manifest + archive ────────────────────────────────────────────────────
    const files: KnowledgeCatalogManifest['files'] = [];
    const routerShardStats: KnowledgeCatalogManifest['router']['shards'] = [];
    for (const f of vacuumed) {
      const { sha256, sizeBytes } = await hashFileStreaming(f.absPath);
      files.push({ path: f.archivePath, sizeBytes, sha256 });
      const idMatch = /(\d+)\.db$/.exec(f.archivePath);
      const shardId = f.archivePath === ROUTER_DB_PATH ? 0 : Number(idMatch?.[1] ?? -1);
      if (f.archivePath !== ROUTER_DB_PATH || embedded) {
        routerShardStats.push({
          id: shardId,
          path: f.archivePath,
          chunks: shardChunkCounts.get(shardId) ?? 0,
          documents: shardDocCounts.get(shardId) ?? 0,
          centroids: Math.max(
            1,
            Math.min(
              CENTROID_MAX_PER_SHARD,
              Math.ceil((shardChunkCounts.get(shardId) ?? 0) / CENTROID_CHUNKS_PER),
            ),
          ),
          sha256,
        });
      }
    }
    const extraFiles: Record<string, string> = {
      [README_PATH]: defaultReadme(opts),
      [LICENSE_NOTICE_PATH]: defaultLicenseNotice(opts),
      ...(opts.extraFiles ?? {}),
    };
    for (const [path, content] of Object.entries(extraFiles)) {
      const bytes = Buffer.from(content, 'utf8');
      files.push({
        path,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    for (const asset of preparedAssets) {
      files.push({ path: asset.path, sizeBytes: asset.sizeBytes, sha256: asset.sha256 });
    }
    assertAssetReferencesDeclared(prepared, preparedAssets);

    const unsignedManifest: KnowledgeCatalogManifest = KnowledgeCatalogManifestSchema.parse({
      kind: GEZK_MANIFEST_KIND,
      formatVersion,
      indexSchemaVersion,
      id: opts.catalog.id,
      version: opts.catalog.version,
      name: opts.catalog.name,
      ...(opts.catalog.description ? { description: opts.catalog.description } : {}),
      language: opts.catalog.language,
      publisher: opts.catalog.publisher,
      createdAt: opts.catalog.createdAt,
      ...(opts.catalog.sourceSnapshot ? { sourceSnapshot: opts.catalog.sourceSnapshot } : {}),
      license: {
        ...opts.catalog.license,
        noticePath: opts.catalog.license.noticePath ?? LICENSE_NOTICE_PATH,
      },
      embedding: profile,
      chunking: opts.chunkingProfile,
      topics: opts.topics.map((t) => ({
        id: t.id,
        name: t.name,
        ...(t.parentId ? { parentId: t.parentId } : {}),
        sortKey: t.sortKey ?? t.name.toLowerCase(),
        ...(t.description ? { description: t.description } : {}),
      })),
      router: {
        shardTargetChunks: shardTarget,
        shards: routerShardStats.sort((a, b) => a.id - b.id),
        totalCentroids: routerShardStats.reduce((sum, s) => sum + s.centroids, 0),
      },
      counts: {
        documents: prepared.length,
        chunks: totalRows,
        shards: shardCount,
        assets: preparedAssets.length,
        ...(formatAtLeast(formatVersion, '0.8') ? { media: mediaCounts } : {}),
      },
      files: [...files].sort((a, b) => (a.path < b.path ? -1 : 1)),
      spatial: spatialManifest(
        prepared.flatMap((p) =>
          (p.doc.locations ?? []).map((location) => ({ documentId: p.doc.id, location })),
        ),
      ),
      ...(numbered ? { fields } : {}),
      requires: { formatVersion, features: [] },
      ...(smokeQueries && smokeQueries.length > 0 ? { smokeQueries } : {}),
      toolchain: opts.toolchain ?? KNOWLEDGE_TOOLCHAIN,
    });
    const manifest = opts.finalizeManifest
      ? KnowledgeCatalogManifestSchema.parse(opts.finalizeManifest(unsignedManifest))
      : unsignedManifest;

    const archiveEntries: Array<{ path: string; absPath?: string; content?: Buffer }> = [
      {
        path: MANIFEST_PATH,
        content: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
      },
      ...vacuumed.map((f) => ({ path: f.archivePath, absPath: f.absPath })),
      ...Object.entries(extraFiles).map(([path, content]) => ({
        path,
        content: Buffer.from(content, 'utf8'),
      })),
      ...preparedAssets.map((asset) => ({ path: asset.path, content: asset.bytes })),
    ];
    await writeGezkArchive(opts.outputPath, archiveEntries);
    const archiveBytes = (await stat(opts.outputPath)).size;
    rmSync(opts.workDir, { recursive: true, force: true });

    return {
      manifest,
      documents: prepared.length,
      chunks: totalRows,
      media: mediaCounts,
      shards: shardCount,
      archiveBytes,
    };
  } finally {
    closeAll();
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * The topic list must be a forest: unique ids, every parent declared, no
 * cycles, no branch deeper than MAX_KNOWLEDGE_TOPIC_DEPTH.
 */
function assertTopicForest(topics: CompileTopic[]): Map<string, CompileTopic> {
  const byId = new Map<string, CompileTopic>();
  for (const topic of topics) {
    if (byId.has(topic.id)) throw new Error(`duplicate topic id: ${topic.id}`);
    byId.set(topic.id, topic);
  }
  for (const topic of topics) {
    const seen = new Set<string>();
    let depth = 0;
    let current: CompileTopic | undefined = topic;
    while (current) {
      if (seen.has(current.id)) throw new Error(`topic '${topic.id}' sits in a parent cycle`);
      seen.add(current.id);
      depth += 1;
      if (depth > MAX_KNOWLEDGE_TOPIC_DEPTH) {
        throw new Error(`topic '${topic.id}' is deeper than ${MAX_KNOWLEDGE_TOPIC_DEPTH}`);
      }
      if (current.parentId === undefined) break;
      const parent = byId.get(current.parentId);
      if (!parent) {
        throw new Error(`topic '${current.id}' names an undeclared parent '${current.parentId}'`);
      }
      current = parent;
    }
  }
  return byId;
}

/** Every segment must be declared and each must be the parent of the next; returns the leaf. */
function assertTopicPath(
  topicById: Map<string, CompileTopic>,
  docId: string,
  path: string[],
): string {
  for (let i = 0; i < path.length; i++) {
    const id = path[i] as string;
    const topic = topicById.get(id);
    if (!topic) {
      throw new Error(
        `document ${docId} names unknown topic '${id}' (segment ${i} of ${path.join('/')})`,
      );
    }
    const expectedParent = i === 0 ? undefined : path[i - 1];
    if (topic.parentId !== expectedParent) {
      throw new Error(
        `document ${docId}: topic path ${path.join('/')} does not follow the declared tree at '${id}' (its parent is '${topic.parentId ?? '(root)'}')`,
      );
    }
  }
  return path[path.length - 1] as string;
}

/** Canonical `meta_json`, or null when the document carries no metadata. */
function encodeDocumentMeta(doc: CatalogDocument): string | null {
  if (!doc.meta || Object.keys(doc.meta).length === 0) return null;
  let json: string;
  try {
    json = canonicalizeJson(doc.meta);
  } catch (error) {
    throw new Error(
      `document ${doc.id} has metadata that cannot be serialized: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_KNOWLEDGE_DOCUMENT_META_BYTES) {
    throw new Error(
      `document ${doc.id} has ${bytes} bytes of metadata; the limit is ${MAX_KNOWLEDGE_DOCUMENT_META_BYTES}`,
    );
  }
  return json;
}

/** The catalog's field declarations, checked. */
function declaredFields(input: KnowledgeField[]): KnowledgeField[] {
  const parsed = KnowledgeFieldsSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `the catalog's fields are not valid: ${parsed.error.issues
        .map((issue) => `${issue.message} (${issue.path.join('.')})`)
        .join('; ')}`,
    );
  }
  const unknown = unknownReservedFields(parsed.data);
  if (unknown.length > 0) {
    throw new Error(
      `field ids under 'gezk.' belong to the specification, which has no ${unknown.join(', ')}`,
    );
  }
  return parsed.data;
}

/** A document's values by field position, or a build failure that names the document. */
function documentFields(
  declared: KnowledgeField[],
  doc: CatalogDocument,
): PreparedDocument['fields'] {
  const given = Object.entries(doc.fields ?? {});
  for (const [id] of given) {
    if (!declared.some((field) => field.id === id)) {
      throw new Error(
        `document ${doc.id} gives a value for '${id}', which the catalog does not declare as a field`,
      );
    }
  }
  return declared.flatMap((field, index) => {
    const raw =
      doc.fields && Object.hasOwn(doc.fields, field.id) ? doc.fields[field.id] : undefined;
    if (raw === undefined) return [];
    try {
      return [{ field: index, values: fieldValueList(field, raw) }];
    } catch (error) {
      throw new Error(
        `document ${doc.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
}

/** A body may only reference assets the archive ships. */
function assertAssetReferencesDeclared(
  prepared: PreparedDocument[],
  assets: PreparedAsset[],
): void {
  const declared = new Set(assets.map((a) => a.path));
  for (const p of prepared) {
    for (const match of p.doc.markdown.matchAll(/\]\(\s*<?(assets\/[^)\s>]+)/g)) {
      const target = match[1] as string;
      if (!declared.has(target)) {
        throw new Error(
          `document ${p.doc.id} references '${target}', which is not among the catalog's assets`,
        );
      }
    }
  }
}

/**
 * The oldest generation that can express this catalog: 0.7, unless it declares
 * fields (0.9), the embedding profile uses 0.8 vocabulary or the catalog ships
 * audio or video (0.8).
 * Writing the oldest one keeps catalog updates reaching every reader that
 * can open them, instead of cutting installs off at each format bump.
 */
export function catalogFormatVersion(
  profile: KnowledgeEmbeddingProfile,
  assets: ReadonlyArray<{ path: string }>,
  mediaRows = 0,
  fields = 0,
): Extract<GezkFormatVersion, '0.7' | '0.8' | '0.9'> {
  if (fields > 0) return '0.9';
  const needsMedia = mediaRows > 0 || assets.some((asset) => isKnowledgeMediaAssetPath(asset.path));
  return needsMedia || embeddingProfileMinimumFormat(profile) === '0.8' ? '0.8' : '0.7';
}

function createCatalogDb(absPath: string, indexSchemaVersion: number): DatabaseSync {
  const db = new DatabaseSync(absPath);
  db.exec('PRAGMA page_size=8192');
  db.exec(`PRAGMA application_id=${GEZK_APPLICATION_ID}`);
  db.exec(`PRAGMA user_version=${indexSchemaVersion}`);
  db.exec('PRAGMA journal_mode=DELETE');
  return db;
}

/** Every catalog ships a README; producers usually supply a richer one. */
function defaultReadme(opts: CompileKnowledgeCatalogOptions): string {
  const c = opts.catalog;
  return [
    `# ${c.name}`,
    '',
    ...(c.description ? [c.description, ''] : []),
    `A gezk knowledge catalog (${c.id}@${c.version}) published by ${c.publisher.name}.`,
    `Language: ${c.language}. License: ${c.license.name} (see ${c.license.noticePath ?? LICENSE_NOTICE_PATH}).`,
    ...(c.sourceSnapshot
      ? [`Source snapshot: ${c.sourceSnapshot.name} (${c.sourceSnapshot.date}).`]
      : []),
    '',
  ].join('\n');
}

function defaultLicenseNotice(opts: CompileKnowledgeCatalogOptions): string {
  const c = opts.catalog;
  const publisher = c.publisher.url ? `${c.publisher.name} <${c.publisher.url}>` : c.publisher.name;
  const license = c.license.spdx ? `${c.license.name} (SPDX: ${c.license.spdx})` : c.license.name;
  return [
    `${c.name} (${c.id}@${c.version})`,
    `Publisher: ${publisher}`,
    `License: ${license}`,
    ...(c.license.attributionRequired
      ? ['Attribution is required when redistributing this content.']
      : []),
    '',
  ].join('\n');
}

function normalizeMarkdown(md: string): string {
  return md.replace(/\r\n/g, '\n').normalize('NFC');
}

/**
 * Semantic fill, pass 1: embed every chunk in `prepared` order (the same
 * order the write pass walks), append its unit vector to `stagedPath`, and
 * return each document's unit mean chunk vector.
 */
async function stageVectors(args: {
  prepared: PreparedDocument[];
  stagedPath: string;
  profile: KnowledgeEmbeddingProfile;
  batchSize: number;
  embed: (texts: string[]) => Promise<number[][]>;
  embedInput: (p: PreparedDocument, chunk: MarkdownChunk) => string;
  onProgress: (done: number) => void;
}): Promise<Float32Array[]> {
  const { prepared, profile } = args;
  const { dimensions } = profile;
  const docVectors = prepared.map(() => new Float32Array(dimensions));
  const fd = openSync(args.stagedPath, 'w');
  let texts: string[] = [];
  let owners: number[] = [];
  let done = 0;
  const flush = async (): Promise<void> => {
    if (texts.length === 0) return;
    const vectors = await args.embed(texts);
    if (vectors.length !== texts.length) {
      throw new Error(`embedder returned ${vectors.length} vectors for ${texts.length} texts`);
    }
    const block = new Float32Array(texts.length * dimensions);
    for (let i = 0; i < vectors.length; i++) {
      const unit = profileUnitVector(profile, vectors[i] as number[]);
      block.set(unit, i * dimensions);
      const sum = docVectors[owners[i] as number] as Float32Array;
      for (let d = 0; d < dimensions; d++) sum[d] = (sum[d] as number) + (unit[d] as number);
    }
    writeSync(fd, new Uint8Array(block.buffer));
    done += texts.length;
    args.onProgress(done);
    texts = [];
    owners = [];
  };
  try {
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i] as PreparedDocument;
      for (const chunk of p.chunks) {
        texts.push(args.embedInput(p, chunk));
        owners.push(i);
        if (texts.length >= args.batchSize) await flush();
      }
    }
    await flush();
  } finally {
    closeSync(fd);
  }
  // A document with no chunks (an article converted to nothing) has no mean
  // vector. It carries no load either, so it keeps a zero vector — kept out
  // of the k-means sample in `semanticShards` — instead of aborting the
  // build on a zero-norm normalize (Qualla's "Bibliography", 2026-10-07).
  return docVectors.map((v) =>
    v.some((x) => x !== 0) ? Float32Array.from(l2Normalize(Array.from(v))) : v,
  );
}

/** Semantic fill, pass 2: reads the staged vectors back in the order they were written. */
class StagedVectorReader {
  private readonly fd: number;
  private position = 0;

  constructor(
    path: string,
    private readonly dimensions: number,
  ) {
    this.fd = openSync(path, 'r');
  }

  next(count: number): number[][] {
    const bytes = count * this.dimensions * 4;
    const buffer = Buffer.alloc(bytes);
    let read = 0;
    while (read < bytes) {
      const n = readSync(this.fd, buffer, read, bytes - read, this.position + read);
      if (n === 0)
        throw new Error('staged vectors ended early: the write pass and pass 1 disagree');
      read += n;
    }
    this.position += bytes;
    const floats = new Float32Array(buffer.buffer, buffer.byteOffset, count * this.dimensions);
    const out: number[][] = [];
    for (let i = 0; i < count; i++) {
      out.push(Array.from(floats.subarray(i * this.dimensions, (i + 1) * this.dimensions)));
    }
    return out;
  }

  close(): void {
    closeSync(this.fd);
  }
}

/** Rounds of assign-then-recenter for the balanced fill; it settles in a handful. */
const SEMANTIC_FILL_ROUNDS = 6;

/**
 * Balanced semantic shard assignment. Seeds `shardCount` centres with the
 * seeded k-means++ used for routing centroids, then alternates a
 * capacity-constrained assignment — documents most decided about their
 * nearest centre choose first; a document whose nearest centre is full takes
 * the nearest with room — with recentring (chunk-weighted means). Shards are
 * numbered by their first document in `(topicPathKey, documentId)` order, so
 * the result is deterministic for identical vectors. Returns a shard id per
 * document, in `docVectors` order.
 */
function semanticShards(
  docVectors: Float32Array[],
  docChunks: number[],
  shardCount: number,
  capacity: number,
  seed: bigint,
): number[] {
  const n = docVectors.length;
  const dim = (docVectors[0] as Float32Array).length;
  const dot = (a: Float32Array, b: Float32Array): number => {
    let sum = 0;
    for (let d = 0; d < dim; d++) sum += (a[d] as number) * (b[d] as number);
    return sum;
  };
  const stride = Math.max(1, Math.ceil(n / 20_000));
  const sample = docVectors.filter((v, i) => i % stride === 0 && v.some((x) => x !== 0));
  const centers = kMeans(sample, shardCount, seed).map((c) => c.centroid);
  // k-means drops empty clusters; top up with evenly spaced documents.
  for (let i = 0; centers.length < shardCount; i++) {
    centers.push(
      Float32Array.from(docVectors[Math.floor((i * n) / shardCount) % n] as Float32Array),
    );
  }

  let assignment = new Array<number>(n).fill(-1);
  for (let round = 0; round < SEMANTIC_FILL_ROUNDS; round++) {
    const best = new Int32Array(n);
    const margin = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let first = Number.NEGATIVE_INFINITY;
      let second = Number.NEGATIVE_INFINITY;
      let arg = 0;
      for (let c = 0; c < shardCount; c++) {
        const s = dot(docVectors[i] as Float32Array, centers[c] as Float32Array);
        if (s > first) {
          second = first;
          first = s;
          arg = c;
        } else if (s > second) {
          second = s;
        }
      }
      best[i] = arg;
      margin[i] = first - (Number.isFinite(second) ? second : first);
    }
    const order = Array.from({ length: n }, (_, i) => i).sort(
      (a, b) => (margin[b] as number) - (margin[a] as number) || a - b,
    );
    const load = new Array<number>(shardCount).fill(0);
    const next = new Array<number>(n).fill(-1);
    for (const i of order) {
      const size = docChunks[i] as number;
      let shard = best[i] as number;
      if ((load[shard] as number) + size > capacity) {
        // Nearest centre with room; if none (fragmentation), the emptiest.
        const ranked = centers
          .map((c, id) => ({ id, s: dot(docVectors[i] as Float32Array, c) }))
          .sort((a, b) => b.s - a.s || a.id - b.id);
        const fit = ranked.find((r) => (load[r.id] as number) + size <= capacity);
        shard = fit
          ? fit.id
          : load.reduce((min, l, id) => (l < (load[min] as number) ? id : min), 0);
      }
      next[i] = shard;
      load[shard] = (load[shard] as number) + size;
    }
    const moved = next.some((s, i) => s !== assignment[i]);
    assignment = next;
    if (!moved) break;
    const sums = centers.map(() => new Float64Array(dim));
    for (let i = 0; i < n; i++) {
      const sum = sums[assignment[i] as number] as Float64Array;
      const v = docVectors[i] as Float32Array;
      const w = docChunks[i] as number;
      for (let d = 0; d < dim; d++) sum[d] = (sum[d] as number) + (v[d] as number) * w;
    }
    for (let c = 0; c < shardCount; c++) {
      const sum = sums[c] as Float64Array;
      let norm = 0;
      for (let d = 0; d < dim; d++) norm += (sum[d] as number) ** 2;
      if (norm === 0) continue; // an empty shard keeps its centre
      norm = Math.sqrt(norm);
      const center = centers[c] as Float32Array;
      for (let d = 0; d < dim; d++) center[d] = (sum[d] as number) / norm;
    }
  }

  // Number shards by first appearance in prepared (topic) order.
  const renumber = new Map<number, number>();
  for (const s of assignment) if (!renumber.has(s)) renumber.set(s, renumber.size);
  return assignment.map((s) => renumber.get(s) as number);
}

/** Low 64 bits of SHA-256(catalogId \0 shardId) as the k-means seed (§3.3). */
function seedFor(catalogId: string, shardId: number): bigint {
  const digest = createHash('sha256')
    .update(catalogId, 'utf8')
    .update(Buffer.from([0]))
    .update(String(shardId), 'utf8')
    .digest();
  return digest.readBigUInt64LE(24);
}

/** Deterministic xorshift64* PRNG for seeded k-means++. */
function makePrng(seed: bigint): () => number {
  let state = seed === 0n ? 0x9e3779b97f4a7c15n : seed;
  return () => {
    state ^= state >> 12n;
    state ^= (state << 25n) & 0xffffffffffffffffn;
    state ^= state >> 27n;
    const out = (state * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
    return Number(out >> 11n) / 2 ** 53;
  };
}

/** Bounded seeded k-means++ over unit vectors; returns unit centroids. */
function kMeans(
  samples: Float32Array[],
  k: number,
  seed: bigint,
): Array<{ centroid: Float32Array; weight: number }> {
  if (samples.length === 0) return [];
  const kk = Math.min(k, samples.length);
  const rand = makePrng(seed);
  const dim = (samples[0] as Float32Array).length;

  // k-means++ init: first pick uniform, then distance-weighted.
  const centroids: Float32Array[] = [
    Float32Array.from(samples[Math.floor(rand() * samples.length)] as Float32Array),
  ];
  const dist2 = (a: Float32Array, b: Float32Array): number => {
    let dot = 0;
    for (let i = 0; i < dim; i++) dot += (a[i] as number) * (b[i] as number);
    return Math.max(0, 2 - 2 * dot); // squared euclidean on unit vectors
  };
  while (centroids.length < kk) {
    const weights = samples.map((s) => Math.min(...centroids.map((c) => dist2(s, c))));
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (total <= 0) break;
    let target = rand() * total;
    let pick = 0;
    for (let i = 0; i < weights.length; i++) {
      target -= weights[i] as number;
      if (target <= 0) {
        pick = i;
        break;
      }
    }
    centroids.push(Float32Array.from(samples[pick] as Float32Array));
  }

  const assignment = new Array<number>(samples.length).fill(0);
  for (let iter = 0; iter < CENTROID_KMEANS_MAX_ITER; iter++) {
    let moved = 0;
    for (let s = 0; s < samples.length; s++) {
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centroids.length; c++) {
        const d = dist2(samples[s] as Float32Array, centroids[c] as Float32Array);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assignment[s] !== best) {
        assignment[s] = best;
        moved++;
      }
    }
    // Recompute means (re-normalized to unit — routing compares cosine).
    const sums = centroids.map(() => new Float64Array(dim));
    const counts = new Array<number>(centroids.length).fill(0);
    for (let s = 0; s < samples.length; s++) {
      const c = assignment[s] as number;
      counts[c] = (counts[c] as number) + 1;
      const sum = sums[c] as Float64Array;
      const sample = samples[s] as Float32Array;
      for (let i = 0; i < dim; i++) sum[i] = (sum[i] as number) + (sample[i] as number);
    }
    for (let c = 0; c < centroids.length; c++) {
      if ((counts[c] as number) === 0) continue;
      const sum = sums[c] as Float64Array;
      let norm = 0;
      for (let i = 0; i < dim; i++) norm += (sum[i] as number) ** 2;
      norm = Math.sqrt(norm) || 1;
      const centroid = centroids[c] as Float32Array;
      for (let i = 0; i < dim; i++) centroid[i] = (sum[i] as number) / norm;
    }
    if (moved === 0) break;
  }

  const weights = new Array<number>(centroids.length).fill(0);
  for (const a of assignment) weights[a] = (weights[a] as number) + 1;
  return centroids
    .map((centroid, i) => ({ centroid, weight: weights[i] as number }))
    .filter((c) => c.weight > 0);
}
