/**
 * The catalog host boundary: everything that touches catalog SQLite goes
 * through this interface. Two implementations — the in-process host below
 * (tests, and the fallback when the worker cannot boot) and the worker
 * host (worker-host.ts), which confines node:sqlite's synchronous scans to
 * a dedicated thread so a 100 ms shard scan never stalls the daemon loop
 * (docs/gezk-format.md). The in-process implementation is test/CLI-only;
 * production fails closed if its worker becomes unavailable.
 */

import type {
  CatalogAssetFile,
  CatalogAssetInfo,
  CatalogAssetRead,
  CatalogChunkHit,
  CatalogDocumentInitial,
  CatalogDocumentMeta,
  CatalogHandle,
  CatalogPlace,
  CatalogTopic,
  CatalogValidationReport,
  DocumentListing,
  DocumentScope,
  FieldCounts,
  KnowledgeField,
  KnowledgeFieldFilter,
} from '@bendyline/gezel-knowledge';

import type {
  KnowledgeBounds,
  KnowledgeFieldCount,
  KnowledgeFieldValue,
  KnowledgeRadius,
} from '@bendyline/gezel';
import type { SpatialMatch } from '@bendyline/gezel-knowledge';

type OpenHandle = CatalogHandle & { catalogId: string };

/**
 * Vector data a prewarm may load across every mounted catalog together. A
 * search can still load a shard it needs beyond this (each catalog keeps its
 * own cap), but warming ahead of time never holds more than this in total.
 */
const PREWARM_BUDGET_BYTES = 256 * 1024 * 1024;

/** A catalog unsearched this long gives its vector data back. */
const VECTOR_IDLE_MS = 15 * 60_000;
const VECTOR_IDLE_CHECK_MS = 60_000;

export interface MountSpec {
  /** `publisherId/catalogId` — stable across versions. */
  key: string;
  rootDir: string;
  catalogId: string;
  version: string;
}

export interface GlobalSearchHit extends CatalogChunkHit, Partial<SpatialMatch> {
  catalogKey: string;
  catalogId: string;
}

/** A passage read by its citation id, without search scoring. */
export type KnowledgeChunk = Omit<CatalogChunkHit, 'cosine' | 'source'>;

export interface GlobalSearchRequest {
  /** Unit query vector, or absent for FTS-only search. */
  vector?: Float32Array;
  query: string;
  /** Global shard budget across every mounted catalog (S). */
  shardBudget: number;
  /**
   * Extra shards, beyond S and across every catalog, holding a page the
   * query names by title (`CatalogHandle.titleRouteShards`), most specific
   * name first. Default 0.
   */
  titleRouteShards?: number;
  finalK: number;
  /** Chunk-body FTS over routed shards (explicit search only). */
  includeChunkFts: boolean;
  /** Restrict to these catalog keys (default: all mounted). */
  catalogKeys?: string[];
  docFtsLimit?: number;
  /** Chunk-body FTS hits per shard (default 8). */
  chunkFtsLimit?: number;
  spatial?: KnowledgeRadius;
  /**
   * Only documents whose typed fields pass. Like `spatial`, it is applied
   * before any candidate is chosen, in every shard that holds a match, so the
   * shard budget does not apply. A catalog without the fields has no matches.
   */
  filter?: KnowledgeFieldFilter;
  /**
   * Media rows to return per modality per catalog from the exact media lane
   * (`CatalogHandle.searchMedia`). Needs `vector`; default 0, so proactive
   * retrieval stays text-only unless it asks.
   */
  mediaK?: number;
}

export interface GlobalSearchResponse {
  chunks: GlobalSearchHit[];
  documents: Array<
    {
      catalogKey: string;
      catalogId: string;
      documentId: string;
      rank: number;
    } & Partial<SpatialMatch>
  >;
}

/** What to count over, in each catalog, and how many values to return. */
export interface FieldCountsRequest extends DocumentListing {
  field: string;
  period?: 'year' | 'month';
  limit: number;
}

export interface KnowledgeCatalogHost {
  mount(spec: MountSpec): Promise<void>;
  unmount(key: string): Promise<void>;
  /** Load a mounted catalog's vector bits ahead of its first search; resolves to the shards loaded. */
  prewarm(key: string): Promise<number>;
  /** Deep or shallow validation of an extracted catalog dir (quarantine gate). */
  validate(rootDir: string, deep: boolean): Promise<CatalogValidationReport>;
  /** The typed fields the catalog declares. */
  fields(key: string): Promise<readonly KnowledgeField[]>;
  /**
   * How many documents have each value of a field, over the named catalogs
   * together, added up by value. Done here because a catalog can hold hundreds
   * of thousands of values and only `limit` of them need to leave the worker.
   */
  fieldCounts(
    keys: readonly string[],
    request: FieldCountsRequest,
  ): Promise<FieldCounts & { more: boolean }>;
  /** The topic tree, its counts limited to a scope when there is one. */
  topics(key: string, scope?: DocumentScope): Promise<CatalogTopic[]>;
  documentsPage(
    key: string,
    opts: DocumentListing & { offset?: number; limit?: number },
  ): Promise<{ documents: CatalogDocumentMeta[]; total: number }>;
  documentInitials(key: string, opts: DocumentListing): Promise<CatalogDocumentInitial[]>;
  documentPosition(key: string, documentId: string, opts: DocumentListing): Promise<number | null>;
  nearbyDocuments(
    key: string,
    radius: KnowledgeRadius,
    opts: { offset?: number; limit?: number; filter?: KnowledgeFieldFilter },
  ): Promise<{
    documents: Array<CatalogDocumentMeta & SpatialMatch>;
    total: number;
  }>;
  /** An area's documents, most prominent or nearest first, up to a limit. */
  placesIn(
    key: string,
    area: KnowledgeRadius | readonly KnowledgeBounds[],
    opts: {
      order?: 'prominence' | 'distance';
      limit?: number;
      filter?: KnowledgeFieldFilter;
    },
  ): Promise<{ documents: CatalogPlace[]; total: number }>;
  getDocument(
    key: string,
    documentId: string,
  ): Promise<(CatalogDocumentMeta & { markdown: string }) | null>;
  /** One passage by its citation id; null when the catalog does not hold it. */
  getChunk(key: string, documentId: string, chunkUid: string): Promise<KnowledgeChunk | null>;
  /** The catalog's declared `assets/` files. */
  assets(key: string): Promise<CatalogAssetInfo[]>;
  /** One declared asset's bytes, or null when the catalog ships no such asset. */
  readAsset(key: string, path: string): Promise<CatalogAssetRead | null>;
  /** A declared asset's verified file on disk, for range-streaming large media. */
  assetFile(key: string, path: string): Promise<CatalogAssetFile | null>;
  search(request: GlobalSearchRequest): Promise<GlobalSearchResponse>;
  dispose(): Promise<void>;
}

/** Direct CatalogHandle host — used by tests and as the no-worker fallback. */
export async function createInProcessCatalogHost(): Promise<KnowledgeCatalogHost> {
  const {
    CatalogHandle: Handle,
    compareFieldCounts,
    validateExtractedCatalog,
  } = await import('@bendyline/gezel-knowledge');
  const handles = new Map<string, OpenHandle>();
  /** When each catalog last served a search or warm-up, wall clock. */
  const lastUsed = new Map<string, number>();
  let idleTimer: ReturnType<typeof setInterval> | null = null;

  const residentBytes = (): number => {
    let bytes = 0;
    for (const handle of handles.values()) bytes += handle.residentVectorBytes();
    return bytes;
  };

  // Plain wall clock: this runs in the knowledge worker, which loads none of
  // core, and a nap only releases vectors that a later search reloads.
  const releaseIdleVectors = (): void => {
    const now = Date.now();
    let held = 0;
    for (const [key, handle] of handles) {
      const resident = handle.residentVectorBytes();
      if (resident === 0) continue;
      if (now - (lastUsed.get(key) ?? 0) >= VECTOR_IDLE_MS) handle.releaseVectors();
      else held += resident;
    }
    if (held === 0 && idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
  };

  const markUsed = (key: string): void => {
    lastUsed.set(key, Date.now());
    if (idleTimer) return;
    idleTimer = setInterval(releaseIdleVectors, VECTOR_IDLE_CHECK_MS);
    idleTimer.unref?.();
  };

  const searchImpl = (request: GlobalSearchRequest): GlobalSearchResponse => {
    const keys = request.catalogKeys ?? [...handles.keys()];
    const scoped = Boolean(request.spatial || request.filter?.length);
    const active = keys
      .map((key) => ({ key, handle: handles.get(key) }))
      .filter((e): e is { key: string; handle: OpenHandle } => Boolean(e.handle))
      .map(({ key, handle }) => ({
        key,
        handle,
        // Which documents may answer, and where each was found.
        ...handle.selectDocuments({ spatial: request.spatial, filter: request.filter }),
      }))
      .filter(({ eligible }) => !eligible || eligible.size > 0);
    for (const { key } of active) markUsed(key);

    const documents: GlobalSearchResponse['documents'] = [];
    for (const { key, handle, eligible, places } of active) {
      for (const hit of handle.searchDocumentsFts(
        request.query,
        request.docFtsLimit ?? 8,
        eligible,
      )) {
        documents.push({
          catalogKey: key,
          catalogId: handle.catalogId,
          documentId: hit.documentId,
          rank: hit.rank,
          ...places?.get(hit.documentId),
        });
      }
    }

    const chunks: GlobalSearchHit[] = [];
    /** Global routing: score shards across all catalogs, spend S once. */
    const routed = new Map<string, number[]>();
    for (const { key, handle, eligible } of active) {
      if (eligible) routed.set(key, handle.shardsForDocuments(eligible));
    }
    if (request.vector) {
      const scored: Array<{ key: string; shardId: number; score: number }> = [];
      for (const { key, handle } of active) {
        if (scoped) continue;
        for (const s of handle.scoreShards(request.vector)) {
          scored.push({ key, shardId: s.shardId, score: s.score });
        }
      }
      for (const pick of scored.sort((a, b) => b.score - a.score).slice(0, request.shardBudget)) {
        const list = routed.get(pick.key) ?? [];
        list.push(pick.shardId);
        routed.set(pick.key, list);
      }
      // Title-assisted routing: centroid scores alone can leave out the
      // shard holding the very page the question names, so scan it too.
      const extra = scoped ? 0 : (request.titleRouteShards ?? 0);
      if (extra > 0) {
        const named: Array<{ key: string; shardId: number; score: number }> = [];
        for (const { key, handle } of active) {
          for (const s of handle.titleRouteShards(request.query, extra)) named.push({ key, ...s });
        }
        // Exact-title matches score Infinity, so compare rather than subtract.
        named.sort((a, b) => (a.score === b.score ? 0 : a.score < b.score ? 1 : -1));
        let added = 0;
        for (const pick of named) {
          if (added >= extra) break;
          const list = routed.get(pick.key) ?? [];
          if (list.includes(pick.shardId)) continue;
          list.push(pick.shardId);
          routed.set(pick.key, list);
          added++;
        }
      }
      for (const { key, handle, eligible, places } of active) {
        const shardIds = routed.get(key);
        if (!shardIds || shardIds.length === 0) continue;
        for (const hit of handle.searchShards(request.vector, shardIds, request.finalK, eligible)) {
          chunks.push({
            ...hit,
            catalogKey: key,
            catalogId: handle.catalogId,
            ...places?.get(hit.documentId),
          });
        }
      }
    }
    if (request.vector && (request.mediaK ?? 0) > 0) {
      for (const { key, handle, eligible, places } of active) {
        for (const hit of handle.searchMedia(request.vector, {
          perModality: request.mediaK,
          ...(eligible ? { allowedDocumentIds: eligible } : {}),
        })) {
          chunks.push({
            ...hit,
            catalogKey: key,
            catalogId: handle.catalogId,
            ...places?.get(hit.documentId),
          });
        }
      }
    }
    if (request.includeChunkFts) {
      for (const { key, handle, eligible, places } of active) {
        const shardIds = routed.get(key) ?? handle.shards.map((s) => s.id);
        for (const hit of handle.searchChunksFts(
          request.query,
          shardIds,
          request.chunkFtsLimit ?? 8,
          eligible,
        )) {
          chunks.push({
            ...hit,
            catalogKey: key,
            catalogId: handle.catalogId,
            ...places?.get(hit.documentId),
          });
        }
      }
    }
    return { chunks, documents };
  };

  const countsImpl = (
    keys: readonly string[],
    { limit, ...listing }: FieldCountsRequest,
  ): FieldCounts & { more: boolean } => {
    const sum = { documents: 0, answered: 0, none: 0 };
    const byValue = new Map<KnowledgeFieldValue, KnowledgeFieldCount>();
    for (const key of keys) {
      const counts = mustGet(handles, key).fieldCounts(listing);
      if (!counts) continue;
      sum.documents += counts.documents;
      sum.answered += counts.answered;
      sum.none += counts.none;
      for (const { value, name, documents } of counts.values) {
        const known = byValue.get(value);
        // Named as the first catalog that has a name for it.
        const label = known?.name ?? name;
        byValue.set(value, {
          value,
          ...(label ? { name: label } : {}),
          documents: documents + (known?.documents ?? 0),
        });
      }
    }
    const values = [...byValue.values()].sort(compareFieldCounts);
    return { ...sum, values: values.slice(0, limit), more: values.length > limit };
  };

  return {
    mount: async (spec) => {
      if (handles.has(spec.key)) return;
      const handle = Handle.open(spec.rootDir) as OpenHandle;
      handle.catalogId = spec.catalogId;
      const metaCatalog = handle.meta.catalog_id;
      if (metaCatalog !== spec.catalogId) {
        handle.close();
        throw new Error(`catalog identity mismatch: router says '${metaCatalog}'`);
      }
      handles.set(spec.key, handle);
    },
    unmount: async (key) => {
      handles.get(key)?.close();
      handles.delete(key);
      lastUsed.delete(key);
    },
    prewarm: async (key) => {
      const handle = mustGet(handles, key);
      markUsed(key);
      let loaded = 0;
      // Stop if the catalog is unmounted mid-warm: a closed handle would
      // reopen its shard connections to load the next one. Stop too once the
      // catalogs together hold the prewarm budget.
      while (
        handles.get(key) === handle &&
        residentBytes() < PREWARM_BUDGET_BYTES &&
        handle.prewarmNextShard()
      ) {
        loaded++;
        // Yield between shards so searches queued behind a large catalog's
        // warm-up are answered instead of waiting for all of it.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return loaded;
    },
    validate: async (rootDir, deep) => validateExtractedCatalog(rootDir, { deep }),
    fields: async (key) => mustGet(handles, key).fields,
    fieldCounts: async (keys, request) => countsImpl(keys, request),
    topics: async (key, scope) => mustGet(handles, key).topics(scope),
    documentsPage: async (key, opts) => mustGet(handles, key).documentsPage(opts),
    documentInitials: async (key, opts) => mustGet(handles, key).documentInitials(opts),
    documentPosition: async (key, documentId, opts) =>
      mustGet(handles, key).documentPosition(documentId, opts),
    nearbyDocuments: async (key, radius, opts) =>
      mustGet(handles, key).nearbyDocuments(radius, opts),
    placesIn: async (key, area, opts) => mustGet(handles, key).placesIn(area, opts),
    getDocument: async (key, documentId) => mustGet(handles, key).getDocument(documentId),
    getChunk: async (key, documentId, chunkUid) =>
      mustGet(handles, key).getChunk(documentId, chunkUid),
    assets: async (key) => mustGet(handles, key).assets(),
    readAsset: async (key, path) => mustGet(handles, key).readAsset(path),
    assetFile: async (key, path) => mustGet(handles, key).assetFile(path),
    search: async (request) => searchImpl(request),
    dispose: async () => {
      if (idleTimer) clearInterval(idleTimer);
      idleTimer = null;
      for (const handle of handles.values()) handle.close();
      handles.clear();
      lastUsed.clear();
    },
  };
}

function mustGet<V>(map: Map<string, V>, key: string): V {
  const value = map.get(key);
  if (!value) throw new Error(`catalog not mounted: ${key}`);
  return value;
}
