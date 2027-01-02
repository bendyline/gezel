import { describe, expect, it } from 'vitest';
import {
  GEZK_FORMAT_GENERATIONS,
  GEZK_FORMAT_VERSION,
  GEZK_INDEX_SCHEMA_VERSION,
  GEZK_SUPPORTED_FORMAT_VERSIONS,
  GEZK_SUPPORTED_INDEX_SCHEMA_VERSIONS,
  type GezkFormatVersion,
  formatAtLeast,
  isSupportedFormatVersion,
  isSupportedIndexSchemaVersion,
} from '../format/constants.js';
import {
  KNOWLEDGE_MANIFEST_INDEX_SCHEMA_VERSIONS,
  KnowledgeCatalogManifestSchema,
} from './manifest.js';
import { KnowledgeRegistryIndexSchema } from './registry.js';

const SHA = 'a'.repeat(64);

function manifestFor(formatVersion: GezkFormatVersion, patch: Record<string, unknown> = {}) {
  return {
    kind: 'gezk-catalog',
    formatVersion,
    indexSchemaVersion: GEZK_FORMAT_GENERATIONS[formatVersion],
    id: 'notes',
    version: '1.0.0',
    name: 'Notes',
    language: 'en',
    publisher: { id: 'tests', name: 'Tests' },
    createdAt: '2026-01-01T00:00:00.000Z',
    license: { name: 'MIT', noticePath: 'LICENSES/catalog.txt', attributionRequired: false },
    embedding: {
      id: 'test-hash-embed@1',
      model: { repo: 'tests/hash', revision: 'none' },
      tokenizer: { kind: 'whitespace' },
      pooling: 'mean',
      normalized: true,
      dimensions: 384,
      maxTokens: 512,
      queryInstruction: '',
      passageInstruction: '',
      vectorEncoding: 'bit+int8',
      distance: { stage1: 'hamming', stage2: 'cosine' },
      quantization: {
        int8: { method: 'symmetric-linear', scale: 127 },
        binary: { method: 'sign', threshold: 0, packing: 'lsb-first' },
      },
    },
    chunking: {
      id: 'markdown-chunks@2',
      unit: 'tokens',
      tokenizer: 'profile',
      target: 420,
      overlap: 64,
      contextHeader: { max: 64 },
    },
    topics: [{ id: 'general', name: 'General' }],
    router: {
      shardTargetChunks: 200000,
      shards: [
        { id: 0, path: 'index/router.db', chunks: 1, documents: 1, centroids: 1, sha256: SHA },
      ],
      totalCentroids: 1,
    },
    counts: {
      documents: 1,
      chunks: 1,
      shards: 1,
      ...(formatAtLeast(formatVersion, '0.8') ? { media: { image: 0, video: 0, audio: 0 } } : {}),
    },
    files: [{ path: 'index/router.db', sizeBytes: 1, sha256: SHA }],
    requires: { formatVersion, features: [] },
    ...(formatAtLeast(formatVersion, '0.9') ? { fields: [] } : {}),
    ...(formatAtLeast(formatVersion, '0.7')
      ? {
          spatial: {
            schema: 'document-points@1',
            crs: 'EPSG:4326',
            distanceModel: 'sphere-6371000',
            locationCount: 0,
            locatedDocuments: 0,
            coverage: [],
          },
        }
      : {}),
    ...patch,
  };
}

describe('format generations', () => {
  it('the writer emits the newest supported pair', () => {
    expect(GEZK_FORMAT_GENERATIONS[GEZK_FORMAT_VERSION]).toBe(GEZK_INDEX_SCHEMA_VERSION);
    expect(GEZK_SUPPORTED_FORMAT_VERSIONS).toEqual(['0.5', '0.6', '0.7', '0.8', '0.9']);
    expect(GEZK_SUPPORTED_INDEX_SCHEMA_VERSIONS).toEqual([2, 3, 4, 5, 6]);
    expect(KNOWLEDGE_MANIFEST_INDEX_SCHEMA_VERSIONS).toEqual(GEZK_SUPPORTED_INDEX_SCHEMA_VERSIONS);
  });

  it('answers membership for both axes', () => {
    expect(isSupportedFormatVersion('0.5')).toBe(true);
    expect(isSupportedFormatVersion('0.6')).toBe(true);
    expect(isSupportedFormatVersion('0.7')).toBe(true);
    expect(isSupportedFormatVersion('0.8')).toBe(true);
    expect(isSupportedFormatVersion('0.9')).toBe(true);
    expect(isSupportedFormatVersion('1.0')).toBe(false);
    expect(isSupportedFormatVersion('0.4')).toBe(false);
    expect(isSupportedFormatVersion(0.6)).toBe(false);
    expect(isSupportedIndexSchemaVersion(2)).toBe(true);
    expect(isSupportedIndexSchemaVersion(3)).toBe(true);
    expect(isSupportedIndexSchemaVersion(4)).toBe(true);
    expect(isSupportedIndexSchemaVersion(5)).toBe(true);
    expect(isSupportedIndexSchemaVersion(6)).toBe(true);
    expect(isSupportedIndexSchemaVersion(7)).toBe(false);
  });

  it('orders generations by index schema', () => {
    expect(formatAtLeast('0.8', '0.7')).toBe(true);
    expect(formatAtLeast('0.7', '0.7')).toBe(true);
    expect(formatAtLeast('0.6', '0.7')).toBe(false);
  });
});

describe('KnowledgeCatalogManifestSchema across generations', () => {
  it('requires the 0.7 spatial summary and refuses it in published older formats', () => {
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.7', { spatial: undefined })).success,
    ).toBe(false);
    const spatial = {
      schema: 'document-points@1',
      crs: 'EPSG:4326',
      distanceModel: 'sphere-6371000',
      locationCount: 1,
      locatedDocuments: 1,
      coverage: [],
    };
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6', { spatial })).success).toBe(
      false,
    );
  });
  it('parses 0.5, 0.6 and 0.7 manifests', () => {
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.5')).success).toBe(true);
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6')).success).toBe(true);
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.7')).success).toBe(true);
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.7', { indexSchemaVersion: 3 }))
        .success,
    ).toBe(false);
  });

  it('reserves the local publisher for app passages', () => {
    const local = KnowledgeCatalogManifestSchema.safeParse(
      manifestFor('0.8', { publisher: { id: 'local', name: 'Local' } }),
    );
    expect(local.success).toBe(false);
    expect(local.error?.issues.map((issue) => issue.path.join('.'))).toContain('publisher.id');
  });

  it('rejects a mismatched format/index pairing', () => {
    const r05 = KnowledgeCatalogManifestSchema.safeParse(
      manifestFor('0.5', { indexSchemaVersion: 3 }),
    );
    const r06 = KnowledgeCatalogManifestSchema.safeParse(
      manifestFor('0.6', { indexSchemaVersion: 2 }),
    );
    expect(r05.success).toBe(false);
    expect(r06.success).toBe(false);
    expect(JSON.stringify(r06.error?.issues)).toContain('index schema 3');
  });

  it('rejects an unknown version and a requires mismatch', () => {
    expect(
      KnowledgeCatalogManifestSchema.safeParse(
        manifestFor('0.6', { formatVersion: '0.8', indexSchemaVersion: 4 }),
      ).success,
    ).toBe(false);
    expect(
      KnowledgeCatalogManifestSchema.safeParse(
        manifestFor('0.6', { requires: { formatVersion: '0.5' } }),
      ).success,
    ).toBe(false);
  });

  it('admits the 0.6 fields only where they belong', () => {
    const counts = { documents: 1, chunks: 1, shards: 1, assets: 2 };
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6', { counts })).success).toBe(
      true,
    );
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.5', { counts })).success).toBe(
      false,
    );
  });

  it('carries the topic tree and refuses a dangling or duplicated topic', () => {
    const tree = [
      { id: 'craft', name: 'Craft', sortKey: '00' },
      { id: 'metals', name: 'Metals', parentId: 'craft', sortKey: '01', description: 'Alloys' },
    ];
    const ok = KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6', { topics: tree }));
    expect(ok.success).toBe(true);
    expect(ok.data?.topics[1]?.parentId).toBe('craft');
    const dangling = [{ id: 'metals', name: 'Metals', parentId: 'craft' }];
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6', { topics: dangling })).success,
    ).toBe(false);
    const duplicated = [
      { id: 'craft', name: 'Craft' },
      { id: 'craft', name: 'Craft again' },
    ];
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.6', { topics: duplicated })).success,
    ).toBe(false);
  });
});

describe('KnowledgeRegistryIndexSchema', () => {
  it('accepts every supported format version', () => {
    for (const formatVersion of GEZK_SUPPORTED_FORMAT_VERSIONS) {
      const result = KnowledgeRegistryIndexSchema.safeParse({
        kind: 'gezk-registry',
        formatVersion,
        publisher: { id: 'tests', name: 'Tests' },
        generatedAt: '2026-01-01T00:00:00.000Z',
        catalogs: [],
      });
      expect(result.success, formatVersion).toBe(true);
    }
  });
});

describe('KnowledgeCatalogManifestSchema at 0.8', () => {
  const truncatedEmbedding = {
    ...manifestFor('0.7').embedding,
    id: 'test-hash-embed@2',
    dimensions: 256,
    truncation: { method: 'prefix', sourceDimensions: 384 },
  };

  it('accepts a 0.8 manifest with spatial and counts.media', () => {
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.8')).success).toBe(true);
  });

  it('requires counts.media in 0.8 and refuses it before', () => {
    const base = manifestFor('0.8');
    const missing = manifestFor('0.8', {
      counts: { documents: 1, chunks: 1, shards: 1 },
    });
    expect(KnowledgeCatalogManifestSchema.safeParse(missing).success).toBe(false);
    const early = manifestFor('0.7', { counts: base.counts });
    expect(KnowledgeCatalogManifestSchema.safeParse(early).success).toBe(false);
  });

  it('refuses 0.8 profile vocabulary in an older format', () => {
    expect(
      KnowledgeCatalogManifestSchema.safeParse(
        manifestFor('0.7', { embedding: truncatedEmbedding }),
      ).success,
    ).toBe(false);
    expect(
      KnowledgeCatalogManifestSchema.safeParse(
        manifestFor('0.8', { embedding: truncatedEmbedding }),
      ).success,
    ).toBe(true);
  });

  it('needs a media block for every modality it counts, within counts.chunks', () => {
    const counts = { documents: 1, chunks: 3, shards: 1, media: { image: 2, video: 0, audio: 0 } };
    expect(KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.8', { counts })).success).toBe(
      false,
    );
    const embedding = {
      ...manifestFor('0.8').embedding,
      media: {
        image: {
          encoder: { onnxFile: 'onnx/vision.onnx' },
          tokenBudget: 280,
          resample: 'bicubic',
          alpha: 'composite-white',
        },
      },
    };
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.8', { counts, embedding })).success,
    ).toBe(true);
    const tooMany = { ...counts, chunks: 1 };
    expect(
      KnowledgeCatalogManifestSchema.safeParse(manifestFor('0.8', { counts: tooMany, embedding }))
        .success,
    ).toBe(false);
  });
});

describe('KnowledgeCatalogManifestSchema at 0.9', () => {
  const issues = (manifest: unknown) =>
    KnowledgeCatalogManifestSchema.safeParse(manifest).error?.issues.map((i) => i.message) ?? [];

  it('lists its fields, also when there are none, and no older format may', () => {
    const fields = [{ id: 'published', type: 'date', name: 'Published' }];
    expect(issues(manifestFor('0.9'))).toEqual([]);
    expect(issues(manifestFor('0.9', { fields }))).toEqual([]);
    expect(issues(manifestFor('0.9', { fields: undefined }))).toEqual([
      '0.9 requires fields, including catalogs that declare none',
    ]);
    expect(issues(manifestFor('0.8', { fields }))).toEqual(['fields need 0.9 or later']);
    expect(issues(manifestFor('0.9', { fields: [...fields, ...fields] }))).toEqual([
      "duplicate field id 'published'",
    ]);
  });

  it('keeps what 0.8 asks for', () => {
    const counts = { documents: 1, chunks: 1, shards: 1 };
    expect(issues(manifestFor('0.9', { counts }))).toEqual([
      '0.8+ requires counts.media, including catalogs with no media rows',
    ]);
  });
});
