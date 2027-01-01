import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { type KnowledgeEmbeddingProfile, canonicalizeJson } from '@bendyline/gezk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractGezkVerified, readGezkManifest } from '../archive/read.js';
import { compileKnowledgeCatalog } from '../compiler/compile.js';
import { openCatalogDatabase } from '../reader/open.js';
import {
  FIXTURE_ASSETS,
  FIXTURE_CHUNKING_PROFILE,
  FIXTURE_EMBEDDING_PROFILE,
  FIXTURE_FIELDS,
  FIXTURE_TOPICS,
  fakeCountTokens,
  fakeEmbed,
  fixtureFields,
  fixtureMeta,
  fixtureOrdinal,
  generateFixtureCorpus,
} from '../test/fixture.js';
import { duckdbVersion, runDuckdbScript } from './duckdb.js';
import {
  PARQUET_EXPORT_VERSION,
  PARQUET_REPORT_PATH,
  exportCatalogParquet,
  findDuckdbBinary,
  parquetKvMetadata,
} from './parquet.js';

const binaryPath = await findDuckdbBinary();

let dir: string;
let archivePath: string;
let centeredArchivePath: string;

/**
 * A `centered-sign` twin of the fixture profile. The alternating ±0.04 center
 * is large next to the fixture's ~±0.09 components, so sign(x) and
 * sign(x − c) disagree on roughly a fifth of the bits — enough to tell which
 * rule a file's bits actually follow.
 */
const CENTER = Array.from({ length: 384 }, (_, i) => (i % 2 === 0 ? 0.04 : -0.04));
const CENTERED_PROFILE: KnowledgeEmbeddingProfile = {
  ...FIXTURE_EMBEDDING_PROFILE,
  id: 'test-hash-embed@2',
  quantization: {
    ...FIXTURE_EMBEDDING_PROFILE.quantization,
    binary: { method: 'centered-sign', threshold: 0, packing: 'lsb-first', center: CENTER },
  },
};

async function compileFixture(
  outputPath: string,
  embeddingProfile: KnowledgeEmbeddingProfile,
  count: number,
  {
    withLocation = true,
    withFields = false,
  }: { withLocation?: boolean; withFields?: boolean } = {},
): Promise<void> {
  const docs = generateFixtureCorpus(count, 7);
  if (withLocation) {
    docs[0]!.locations = [
      { id: 'subject', latitude: 47.6062, longitude: -122.3321, role: 'subject' },
    ];
  }
  if (withFields) for (const [i, doc] of docs.entries()) doc.fields = fixtureFields(i);
  await compileKnowledgeCatalog({
    ...(withFields ? { fields: FIXTURE_FIELDS } : {}),
    catalog: {
      id: 'fixture-en',
      version: '1.0.0',
      name: 'Fixture Catalog',
      description: 'Synthetic corpus for Parquet export tests.',
      language: 'en',
      publisher: { id: 'gezel-tests', name: 'Gezel Tests' },
      createdAt: '2026-01-01T00:00:00.000Z',
      license: { name: 'MIT', attributionRequired: false },
    },
    topics: FIXTURE_TOPICS,
    documents: (async function* () {
      for (const doc of docs) yield doc;
    })(),
    outputPath,
    embeddingProfile,
    chunkingProfile: FIXTURE_CHUNKING_PROFILE,
    embed: fakeEmbed,
    countTokens: fakeCountTokens,
    workDir: `${outputPath}.work`,
    assets: FIXTURE_ASSETS,
  });
}

async function query(sql: string): Promise<Array<Record<string, unknown>>> {
  if (!binaryPath) throw new Error('no duckdb');
  const out = await runDuckdbScript({ binaryPath }, `.mode json\n${sql}`);
  return out.trim() ? (JSON.parse(out) as Array<Record<string, unknown>>) : [];
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezk-parquet-'));
  archivePath = join(dir, 'fixture-en-1.0.0.gezk');
  centeredArchivePath = join(dir, 'centered', 'fixture-en-1.0.0.gezk');
  await compileFixture(archivePath, FIXTURE_EMBEDDING_PROFILE, 120);
  await compileFixture(centeredArchivePath, CENTERED_PROFILE, 40);
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(!binaryPath)('exportCatalogParquet', () => {
  it('writes deterministic Parquet tables that mirror the archive byte for byte', async () => {
    if (!binaryPath) return;
    const cli = { binaryPath, expectedVersion: await duckdbVersion(binaryPath) };
    const first = await exportCatalogParquet({
      source: { archivePath },
      outDir: join(dir, 'out-1'),
      duckdb: cli,
    });
    const second = await exportCatalogParquet({
      source: { archivePath },
      outDir: join(dir, 'out-2'),
      duckdb: cli,
    });
    expect(first.files.map((f) => f.path)).toEqual([
      'topics.parquet',
      'document-locations.parquet',
      'documents-000.parquet',
      'chunks-000.parquet',
    ]);
    expect(second.files.map((f) => f.sha256)).toEqual(first.files.map((f) => f.sha256));
    for (const file of first.files) {
      const bytes = await readFile(join(dir, 'out-1', file.path));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256);
      expect(bytes.length).toBe(file.sizeBytes);
    }
    expect(await stat(join(dir, 'out-1', PARQUET_REPORT_PATH))).toBeTruthy();
    expect(first.duckdbVersion).toBe(cli.expectedVersion);
    expect(first.catalogId).toBe('fixture-en');

    // Row counts follow the sealed manifest, not the staging.
    const manifest = await readGezkManifest(archivePath);
    const chunks = join(dir, 'out-1', 'chunks-000.parquet');
    const documents = join(dir, 'out-1', 'documents-000.parquet');
    const topics = join(dir, 'out-1', 'topics.parquet');
    const locations = await query(
      `SELECT * FROM '${join(dir, 'out-1', 'document-locations.parquet')}';`,
    );
    expect(locations).toHaveLength(1);
    expect(locations[0]?.latitude).toBe(47.6062);
    expect(locations[0]?.role).toBe('subject');
    const [counts] = await query(
      `SELECT (SELECT count(*) FROM '${chunks}') AS chunks, (SELECT count(*) FROM '${documents}') AS documents, (SELECT count(*) FROM '${topics}') AS topics;`,
    );
    expect(Number(counts?.chunks)).toBe(manifest.counts.chunks);
    expect(Number(counts?.documents)).toBe(manifest.counts.documents);
    expect(Number(counts?.topics)).toBe(FIXTURE_TOPICS.length);
    expect(first.files.find((f) => f.table === 'chunks')?.rows).toBe(manifest.counts.chunks);

    // Embeddings are the archive's int8 and bit blobs, unchanged.
    const extracted = join(dir, 'extracted');
    await extractGezkVerified(archivePath, extracted);
    const shard = openCatalogDatabase(join(extracted, manifest.router.shards[0]?.path ?? ''));
    try {
      const sampled = await query(
        `SELECT id, chunk_uid, embedding, hex(embedding_bit) AS bits, heading_path FROM '${chunks}' ORDER BY id LIMIT 5;`,
      );
      expect(sampled.length).toBe(5);
      for (const row of sampled) {
        const stored = shard.db
          .prepare(
            'SELECT c.chunk_uid, i.v AS int8, b.v AS bits FROM chunks c JOIN chunk_vectors_int8 i ON i.chunk_id = c.id JOIN chunk_vectors_bit b ON b.chunk_id = c.id WHERE c.id = ?',
          )
          .get(Number(row.id)) as { chunk_uid: string; int8: Uint8Array; bits: Uint8Array };
        expect(row.chunk_uid).toBe(stored.chunk_uid);
        const int8 = Buffer.from(stored.int8);
        expect(row.embedding).toEqual(
          Array.from(new Int8Array(int8.buffer, int8.byteOffset, int8.length)),
        );
        expect(String(row.bits).toLowerCase()).toBe(Buffer.from(stored.bits).toString('hex'));
        expect(Array.isArray(row.heading_path)).toBe(true);
      }
    } finally {
      shard.close();
    }

    // Document bodies are decoded, and the topic path is materialised.
    const router = openCatalogDatabase(join(extracted, 'index', 'router.db'));
    try {
      const [doc] = await query(
        `SELECT id, markdown, topic_id, topic_path, aliases FROM '${documents}' ORDER BY id LIMIT 1;`,
      );
      const stored = router.db
        .prepare('SELECT body_codec, body_blob, topic_id FROM documents WHERE id = ?')
        .get(doc?.id as string) as { body_codec: string; body_blob: Uint8Array; topic_id: string };
      const body =
        stored.body_codec === 'br'
          ? brotliDecompressSync(Buffer.from(stored.body_blob)).toString('utf8')
          : Buffer.from(stored.body_blob).toString('utf8');
      expect(doc?.markdown).toBe(body);
      expect(doc?.topic_id).toBe(stored.topic_id);
      expect((doc?.topic_path as string[]).at(-1)).toBe(stored.topic_id);

      // 0.6 columns: the ordinal and the canonical metadata travel too.
      const extras = await query(
        `SELECT id, ordinal, meta FROM '${documents}' WHERE id IN ('doc-0005', 'doc-0007') ORDER BY id;`,
      );
      expect(extras).toEqual([
        { id: 'doc-0005', ordinal: fixtureOrdinal(5), meta: null },
        { id: 'doc-0007', ordinal: null, meta: canonicalizeJson(fixtureMeta(7)) },
      ]);
    } finally {
      router.close();
    }

    // The dequantisation rule travels with the file.
    const metadata = await query(
      `SELECT key::VARCHAR AS key, value::VARCHAR AS value FROM parquet_kv_metadata('${chunks}');`,
    );
    const byKey = new Map(metadata.map((m) => [m.key, m.value]));
    expect(byKey.get('gezk_catalog_id')).toBe('fixture-en');
    expect(byKey.get('gezk_embedding_int8')).toContain('x = q / 127');
    expect(byKey.get('gezk_embedding_dimensions')).toBe(
      String(FIXTURE_EMBEDDING_PROFILE.dimensions),
    );
    expect(byKey.get('gezk_embedding_bit_method')).toBe('sign');
    expect(byKey.get('gezk_embedding_bit')).toContain('bit = x > 0');
    expect(byKey.has('gezk_embedding_bit_center')).toBe(false);
    expect(byKey.get('gezk_parquet_export_version')).toBe(String(PARQUET_EXPORT_VERSION));
  }, 120_000);

  it('states the centered-sign rule and its center, and that rule reproduces the stored bits', async () => {
    if (!binaryPath) return;
    const out = join(dir, 'out-centered');
    await exportCatalogParquet({
      source: { archivePath: centeredArchivePath },
      outDir: out,
      duckdb: { binaryPath },
    });
    const chunks = join(out, 'chunks-000.parquet');
    const metadata = await query(
      `SELECT key::VARCHAR AS key, value::VARCHAR AS value FROM parquet_kv_metadata('${chunks}');`,
    );
    const byKey = new Map(metadata.map((m) => [m.key, m.value]));
    expect(byKey.get('gezk_embedding_bit_method')).toBe('centered-sign');
    expect(byKey.get('gezk_embedding_bit')).toContain('bit = (x - c) > 0');
    const center = JSON.parse(String(byKey.get('gezk_embedding_bit_center'))) as number[];
    expect(center).toEqual(CENTER);

    // The bits were taken from the float vector, so recomputing them from the
    // int8 column flips only dimensions within rounding error of the center.
    // The stated rule must explain the bits; the plain-sign rule must not.
    const rows = await query(
      `SELECT embedding, hex(embedding_bit) AS bits FROM '${chunks}' ORDER BY id;`,
    );
    expect(rows.length).toBeGreaterThan(20);
    let centeredAgree = 0;
    let plainAgree = 0;
    let total = 0;
    for (const row of rows) {
      const q = row.embedding as number[];
      const bits = Buffer.from(String(row.bits), 'hex');
      for (let i = 0; i < q.length; i++) {
        const stored = ((bits[i >> 3] ?? 0) >> (i & 7)) & 1;
        const x = (q[i] ?? 0) / 127;
        if (Number(x - (center[i] ?? 0) > 0) === stored) centeredAgree++;
        if (Number(x > 0) === stored) plainAgree++;
        total++;
      }
    }
    expect(centeredAgree / total).toBeGreaterThan(0.97);
    expect(plainAgree / total).toBeLessThan(0.9);
  }, 120_000);

  it('exports an extracted catalog directory the same way', async () => {
    if (!binaryPath) return;
    const fromArchive = JSON.parse(
      await readFile(join(dir, 'out-1', PARQUET_REPORT_PATH), 'utf8'),
    ) as { files: Array<{ sha256: string }> };
    const report = await exportCatalogParquet({
      source: { rootDir: join(dir, 'extracted') },
      outDir: join(dir, 'out-3'),
      duckdb: { binaryPath },
    });
    expect(report.files.map((f) => f.sha256)).toEqual(fromArchive.files.map((f) => f.sha256));
  }, 120_000);

  it('exports what documents say about typed fields, one row for each value', async () => {
    if (!binaryPath) return;
    const withFields = join(dir, 'fields', 'fixture-en-1.0.0.gezk');
    await compileFixture(withFields, FIXTURE_EMBEDDING_PROFILE, 20, { withFields: true });
    const report = await exportCatalogParquet({
      source: { archivePath: withFields },
      outDir: join(dir, 'out-fields'),
      duckdb: { binaryPath },
    });
    const file = join(dir, 'out-fields', 'document-fields.parquet');
    const rows = await query(`SELECT * FROM '${file}' ORDER BY document_id, field, value;`);
    expect(report.files.find((f) => f.table === 'document_fields')?.rows).toBe(rows.length);
    const expected = Array.from({ length: 20 }, (_, i) =>
      Object.entries(fixtureFields(i)).flatMap(([field, given]): Array<Record<string, unknown>> => {
        const values = Array.isArray(given) ? given : [given];
        const { type } = FIXTURE_FIELDS.find((entry) => entry.id === field) ?? {};
        const row = { document_id: `doc-${String(i).padStart(4, '0')}`, field, type };
        return values.length === 0
          ? [{ ...row, value: null, value_number: null }]
          : values.map((value) => ({
              ...row,
              value: String(value),
              value_number: typeof value === 'string' ? null : Number(value),
            }));
      }),
    ).flat();
    const key = (row: Record<string, unknown>) => `${row.document_id} ${row.field} ${row.value}`;
    const byKey = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      key(a) < key(b) ? -1 : 1;
    expect(rows.sort(byKey)).toEqual(expected.sort(byKey));
    const [declared] = await query(
      `SELECT decode(value) AS fields FROM parquet_kv_metadata('${file}') WHERE decode(key) = 'gezk_fields';`,
    );
    expect(JSON.parse(String(declared?.fields))).toEqual(FIXTURE_FIELDS);
  }, 120_000);

  it('exports a catalog with no geolocated documents', async () => {
    if (!binaryPath) return;
    const unlocatedPath = join(dir, 'unlocated', 'fixture-en-1.0.0.gezk');
    await compileFixture(unlocatedPath, FIXTURE_EMBEDDING_PROFILE, 20, { withLocation: false });
    const report = await exportCatalogParquet({
      source: { archivePath: unlocatedPath },
      outDir: join(dir, 'out-unlocated'),
      duckdb: { binaryPath },
    });
    expect(report.files.map((f) => f.path)).toContain('document-locations.parquet');
    const rows = await query(
      `SELECT count(*)::INTEGER AS n FROM read_parquet('${join(dir, 'out-unlocated', 'document-locations.parquet')}')`,
    );
    expect(rows[0]?.n).toBe(0);
    const columns = await query(
      `DESCRIBE SELECT * FROM read_parquet('${join(dir, 'out-unlocated', 'document-locations.parquet')}')`,
    );
    expect(columns.map((c) => c.column_name)).toEqual([
      'document_id',
      'location_id',
      'latitude',
      'longitude',
      'role',
      'provenance_json',
    ]);
  }, 120_000);
});

describe('parquetKvMetadata', () => {
  it('describes a sign profile with the plain rule and no center', async () => {
    const metadata = parquetKvMetadata(await readGezkManifest(archivePath));
    expect(metadata.gezk_embedding_bit_method).toBe('sign');
    expect(metadata.gezk_embedding_bit).toContain('bit = x > 0');
    expect(metadata.gezk_embedding_bit_center).toBeUndefined();
  });

  it('describes a centered-sign profile with its rule and center', async () => {
    const metadata = parquetKvMetadata(await readGezkManifest(centeredArchivePath));
    expect(metadata.gezk_embedding_bit_method).toBe('centered-sign');
    expect(metadata.gezk_embedding_bit).toContain('bit = (x - c) > 0');
    expect(metadata.gezk_embedding_bit).not.toContain('bit = x > 0');
    expect(JSON.parse(metadata.gezk_embedding_bit_center ?? 'null')).toEqual(CENTER);
    expect(metadata.gezk_parquet_export_version).toBe(String(PARQUET_EXPORT_VERSION));
  });

  it('refuses a centered-sign profile that has lost its center', async () => {
    const manifest = await readGezkManifest(centeredArchivePath);
    const { center: _center, ...binary } = manifest.embedding.quantization.binary;
    const broken = {
      ...manifest,
      embedding: {
        ...manifest.embedding,
        quantization: { ...manifest.embedding.quantization, binary },
      },
    };
    expect(() => parquetKvMetadata(broken)).toThrow(/centered-sign requires/);
  });
});
