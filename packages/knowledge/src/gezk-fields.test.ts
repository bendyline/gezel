/**
 * Format 0.9 typed fields, from the compiler to every query. What a filter
 * means is `matchesFieldFilter`, a loop over documents; each query here is
 * compared with that loop on random catalogs, values and filters, in one shard
 * and in several.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type CatalogDocument,
  type KnowledgeField,
  type KnowledgeFieldClause,
  type KnowledgeFieldFilter,
  type KnowledgeFieldValue,
  type KnowledgeFieldValues,
  knowledgeDatePeriod,
  matchesFieldFilter,
} from '@bendyline/gezk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractGezkVerified, readGezkManifest } from './archive/read.js';
import {
  type CompileKnowledgeCatalogOptions,
  type CompileReport,
  compileKnowledgeCatalog,
} from './compiler/compile.js';
import { DatabaseSync } from './format/node-sqlite.js';
import { profileUnitVector } from './format/quantize.js';
import { CatalogHandle } from './reader/catalog-handle.js';
import { DocumentSelection } from './reader/document-selection.js';
import { validateExtractedCatalog } from './reader/validate.js';
import {
  FIXTURE_ASSETS,
  FIXTURE_CHUNKING_PROFILE,
  FIXTURE_EMBEDDING_PROFILE,
  FIXTURE_EMBEDDING_PROFILE_08,
  FIXTURE_FIELDS,
  FIXTURE_MP4,
  FIXTURE_TOPICS,
  FIXTURE_WAV,
  fakeCountTokens,
  fakeEmbed,
  fakeEmbedMedia,
  fixtureFields,
  generateFixtureCorpus,
} from './test/fixture.js';

let dir: string;
const open: CatalogHandle[] = [];

interface Built {
  report: CompileReport;
  archive: string;
  extracted: string;
  handle: CatalogHandle;
}

async function build(
  name: string,
  documents: CatalogDocument[],
  options: Partial<CompileKnowledgeCatalogOptions> = {},
): Promise<Built> {
  const archive = join(dir, `${name}.gezk`);
  const report = await compileKnowledgeCatalog({
    catalog: {
      id: name,
      version: '1.0.0',
      name,
      language: 'en',
      publisher: { id: 'gezel-tests', name: 'Gezel Tests' },
      createdAt: '2026-01-01T00:00:00.000Z',
      license: { name: 'MIT', attributionRequired: false },
    },
    topics: FIXTURE_TOPICS,
    documents: (async function* () {
      yield* documents;
    })(),
    outputPath: archive,
    embeddingProfile: FIXTURE_EMBEDDING_PROFILE,
    chunkingProfile: FIXTURE_CHUNKING_PROFILE,
    embed: fakeEmbed,
    countTokens: fakeCountTokens,
    workDir: join(dir, `work-${name}`),
    assets: FIXTURE_ASSETS,
    ...options,
  });
  const extracted = join(dir, `extracted-${name}`);
  await extractGezkVerified(archive, extracted);
  const handle = CatalogHandle.open(extracted);
  open.push(handle);
  return { report, archive, extracted, handle };
}

/** Every document has fields, every third a place, and two are listed under a second topic. */
function corpus(count: number, seed: number): CatalogDocument[] {
  return generateFixtureCorpus(count, seed).map((doc, i) => {
    const fields = fixtureFields(i);
    return {
      ...doc,
      fields,
      ...(i === 0 || i === 2 ? { tocReferences: [{ topicPath: ['nature'], ordinal: i }] } : {}),
      ...(i % 3 === 0
        ? {
            locations: [
              { id: 'here', latitude: (i % 60) - 30, longitude: i % 90, role: 'subject' as const },
            ],
          }
        : {}),
    };
  });
}

function random(seed: number): { next: () => number; pick: <T>(list: readonly T[]) => T } {
  let state = seed;
  const next = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length)] as (typeof list)[number] };
}

const DATES = ['2001', '2001-02', '2001-02-28', '2001-03-01', '2001-12', '2002-01', '2002', '1999'];
const MORE_DATES = ['1999-12-31', '2000-02-29', '2001-01-01', '2001-12-31', '2003-07-04'];

function randomValue(field: KnowledgeField, { next, pick }: ReturnType<typeof random>) {
  switch (field.type) {
    case 'keyword':
      return pick(['ash', 'celadon', 'K2', 'k2', 'salt glaze', 'émail', '東京']);
    case 'date':
      return pick([...DATES, ...MORE_DATES]);
    case 'number':
      return pick([-2, 0, 0.5, 1, 7, 1e21, Math.round(next() * 10) / 4]);
    case 'boolean':
      return next() < 0.5;
  }
}

function randomFilter(fields: readonly KnowledgeField[], seed: number): KnowledgeFieldFilter {
  const source = random(seed);
  const { next, pick } = source;
  return Array.from({ length: 1 + Math.floor(next() * 3) }, (): KnowledgeFieldClause => {
    const field = pick(fields);
    const kind = next();
    if (kind < 0.15) return { field: field.id, exists: next() < 0.5 };
    const list = {
      in: Array.from({ length: 1 + Math.floor(next() * 2) }, () => randomValue(field, source)),
    } as Extract<KnowledgeFieldClause, { in: unknown }>;
    const ordered = field.type === 'date' || field.type === 'number';
    if (!ordered || kind < 0.5) {
      return next() < 0.5 ? { ...list, field: field.id } : { field: field.id, not: list };
    }
    const ends = [randomValue(field, source), randomValue(field, source)] as Array<string | number>;
    const start = (end: string | number) =>
      typeof end === 'string' ? (knowledgeDatePeriod(end)?.first ?? '') : end;
    ends.sort((a, b) => (start(a) < start(b) ? -1 : 1));
    const shape = pick(['from', 'to', 'both']);
    const range = {
      ...(shape === 'to' ? {} : { from: ends[0] as string | number }),
      ...(shape === 'from' ? {} : { to: ends[1] as string | number }),
    };
    return next() < 0.5 ? { field: field.id, ...range } : { field: field.id, not: range };
  });
}

/** Every answer of a catalog under one filter against a loop over its documents. */
function compareWithScan(
  handle: CatalogHandle,
  documents: readonly CatalogDocument[],
  filter: KnowledgeFieldFilter,
): number {
  const said = JSON.stringify(filter);
  const expected = documents
    .filter((doc) => matchesFieldFilter(handle.fields, doc.fields, filter))
    .map((doc) => doc.id)
    .sort();
  const page = handle.documentsPage({ filter, limit: 200 });
  expect(page.total, said).toBe(expected.length);
  expect(page.documents.map((doc) => doc.id).sort(), said).toEqual(expected);
  expect(handle.selectDocuments({ filter })?.eligible.size, said).toBe(expected.length);
  for (const field of handle.fields) {
    const counts = new Map<KnowledgeFieldValue, number>();
    let answered = 0;
    let none = 0;
    for (const doc of documents) {
      const value = doc.fields?.[field.id];
      if (value === undefined || !expected.includes(doc.id)) continue;
      const values = new Set(Array.isArray(value) ? value : [value]);
      if (values.size === 0) none++;
      else answered++;
      for (const one of values) counts.set(one, (counts.get(one) ?? 0) + 1);
    }
    const counted = handle.fieldCounts({ field: field.id, filter });
    expect(counted, `${field.id} under ${said}`).toMatchObject({
      documents: expected.length,
      answered,
      none,
    });
    expect(
      new Map(counted?.values.map((count) => [count.value, count.documents])),
      `${field.id} under ${said}`,
    ).toEqual(counts);
  }
  return expected.length;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezk-fields-'));
});

afterAll(async () => {
  for (const handle of open) handle.close();
  await rm(dir, { recursive: true, force: true });
});

describe('a catalog with fields', () => {
  const documents = corpus(120, 5);
  let shards: Built;
  let media: Built;

  beforeAll(async () => {
    const withMedia = corpus(60, 9);
    for (const i of [3, 20, 41]) {
      (withMedia[i] as CatalogDocument).markdown +=
        '\n\n## Sounds\n\n![Brass chime](assets/chime.wav)\n\n![](assets/clip.mp4)\n';
    }
    [shards, media] = await Promise.all([
      build('sharded', documents, {
        fields: FIXTURE_FIELDS,
        shardTargetChunks: 40,
      }),
      build('with-media', withMedia, {
        fields: FIXTURE_FIELDS,
        embeddingProfile: FIXTURE_EMBEDDING_PROFILE_08,
        embedMedia: fakeEmbedMedia,
        assets: [
          ...FIXTURE_ASSETS,
          { path: 'assets/chime.wav', content: FIXTURE_WAV },
          { path: 'assets/clip.mp4', content: FIXTURE_MP4 },
        ],
      }),
    ]);
  }, 120_000);

  it('is written as 0.9 and passes deep validation', async () => {
    for (const built of [shards, media]) {
      const manifest = await readGezkManifest(built.archive);
      expect(manifest).toMatchObject({
        formatVersion: '0.9',
        indexSchemaVersion: 6,
        fields: FIXTURE_FIELDS,
      });
      const { checks } = await validateExtractedCatalog(built.extracted, { deep: true });
      expect(checks.filter((check) => !check.ok)).toEqual([]);
      expect(checks.map((check) => check.name)).toEqual(
        expect.arrayContaining(['fields-echo', 'document-fields']),
      );
    }
    expect(shards.handle.shards.length).toBeGreaterThan(2);
    expect(media.report.manifest.counts.media).toEqual({ image: 1, video: 6, audio: 6 });
  });

  it('gives back what each document said, and whether it said "none"', () => {
    for (const [i, doc] of documents.entries()) {
      const { fields } = shards.handle.getDocument(doc.id) ?? {};
      const given: KnowledgeFieldValues = fixtureFields(i);
      expect(fields ?? {}).toEqual(given);
    }
    expect(documents.some((doc) => doc.fields?.['manuals.product']?.toString() === '')).toBe(true);
    const [first] = shards.handle.documentsPage({ limit: 1 }).documents;
    expect(first?.fields).toEqual(documents.find((doc) => doc.id === first?.id)?.fields);
  });

  const filters: Record<string, KnowledgeFieldFilter> = {
    few: [
      { field: 'manuals.product', in: ['k1'] },
      { field: 'manuals.published', from: '2003', to: '2008' },
    ],
    most: [{ field: 'manuals.product', not: { in: ['k9'] } }],
    unasked: [{ field: 'gezk.advisories', exists: false }],
    none: [{ field: 'manuals.product', in: ['k9'] }],
  };

  it.each(Object.entries(filters))('ranks only what the filter leaves: %s', async (_, filter) => {
    for (const { handle } of [shards, media]) {
      const own = handle === shards.handle ? documents : corpus(60, 9);
      const allowed = new Set(
        own.filter((doc) => matchesFieldFilter(handle.fields, doc.fields, filter)).map((d) => d.id),
      );
      const scope = handle.selectDocuments({ filter });
      expect(scope?.eligible.size).toBe(allowed.size);
      const eligible = scope?.eligible ?? new Set<string>();
      const every = handle.shards.map((shard) => shard.id);
      const kept = <T extends { documentId: string }>(hits: T[]): T[] =>
        hits.filter((hit) => allowed.has(hit.documentId));

      const words = 'harbor quill glacier';
      const byChunk = (hits: Array<{ chunkUid: string }>) => hits.map((hit) => hit.chunkUid);
      expect(byChunk(handle.searchChunksFts(words, every, 10_000, eligible))).toEqual(
        byChunk(kept(handle.searchChunksFts(words, every, 10_000))),
      );
      const titles = (hits: Array<{ documentId: string }>) => hits.map((hit) => hit.documentId);
      expect(titles(handle.searchDocumentsFts(words, 500, eligible))).toEqual(
        titles(kept(handle.searchDocumentsFts(words, 500))),
      );

      const profile =
        handle === shards.handle ? FIXTURE_EMBEDDING_PROFILE : FIXTURE_EMBEDDING_PROFILE_08;
      const [raw] = await fakeEmbed(['which kiln fires celadon']);
      const query = profileUnitVector(profile, raw as number[]);
      expect(
        byChunk(handle.searchSemantic(query, { finalK: 10_000, allowedDocumentIds: eligible })),
      ).toEqual(byChunk(kept(handle.searchShards(query, every, 10_000))));
      expect(
        byChunk(handle.searchMedia(query, { perModality: 99, allowedDocumentIds: eligible })),
      ).toEqual(byChunk(kept(handle.searchMedia(query, { perModality: 99 }))));
      // The same answer with few results asked for: the scan spends none of its
      // candidates on documents that the filter leaves out.
      const few = handle.searchSemantic(query, { finalK: 4, allowedDocumentIds: eligible });
      expect(few.length >= Math.min(4, allowed.size)).toBe(true);
      expect(few.every((hit) => allowed.has(hit.documentId))).toBe(true);
      const inShards = new Set(
        kept(handle.searchShards(query, every, 10_000)).map((hit) => hit.shardId),
      );
      expect(handle.shardsForDocuments(eligible)).toEqual([...inShards].sort((a, b) => a - b));
    }
  });

  it('lists, counts initials and finds positions under a topic, a filter and a place', () => {
    const { handle } = shards;
    const filter = filters.few as KnowledgeFieldFilter;
    const spatial = { latitude: 0, longitude: 45, radiusMeters: 4_000_000 };
    const near = new Set(handle.spatialMatches(spatial).keys());
    const all = handle.documentsPage({ limit: 200 }).documents;
    const passes = new Set(
      all.filter((doc) => matchesFieldFilter(handle.fields, doc.fields, filter)).map((d) => d.id),
    );
    for (const topicId of [undefined, 'craft', 'nature', 'metals']) {
      for (const descendants of [true, false]) {
        for (const scope of [{ filter }, { spatial }, { filter, spatial }]) {
          const listing = { topicId, descendants };
          const expected = handle
            .documentsPage({ ...listing, limit: 200 })
            .documents.filter(
              (doc) =>
                (!('filter' in scope) || passes.has(doc.id)) &&
                (!('spatial' in scope) || near.has(doc.id)),
            )
            .map((doc) => doc.id);
          const page = handle.documentsPage({ ...listing, ...scope, limit: 200 });
          expect(page.documents.map((doc) => doc.id)).toEqual(expected);
          expect(page.total).toBe(expected.length);
          expect(
            handle.documentsPage({ ...listing, ...scope, offset: 1, limit: 2 }).documents,
          ).toEqual(page.documents.slice(1, 3));
          const curated = page.documents.filter((doc) => doc.ordinal !== null).length;
          const initials = handle.documentInitials({ ...listing, ...scope });
          expect(initials.reduce((sum, initial) => sum + initial.count, 0)).toBe(
            expected.length - curated,
          );
          const last = expected.at(-1);
          if (last) {
            expect(handle.documentPosition(last, { ...listing, ...scope })).toBe(
              expected.length - 1,
            );
          }
          expect(
            handle.fieldCounts({ field: 'manuals.published', ...listing, ...scope })?.documents,
          ).toBe(expected.length);
          if (topicId) {
            const topic = handle.topics(scope).find((entry) => entry.id === topicId);
            expect(descendants ? topic?.totalDocumentCount : topic?.documentCount).toBe(
              expected.length,
            );
          }
        }
      }
    }
  });

  it('filters what is near, and what is in an area', () => {
    const { handle } = shards;
    const spatial = { latitude: 0, longitude: 45, radiusMeters: 6_000_000 };
    const filter: KnowledgeFieldFilter = [{ field: 'manuals.illustrated', in: [true] }];
    const all = handle.nearbyDocuments(spatial, { limit: 500 });
    const illustrated = all.documents.filter((doc) => doc.fields?.['manuals.illustrated'] === true);
    expect(illustrated.length).toBeGreaterThan(3);
    expect(illustrated.length).toBeLessThan(all.total);
    expect(handle.nearbyDocuments(spatial, { limit: 500, filter })).toEqual({
      documents: illustrated,
      total: illustrated.length,
    });
    const places = handle.placesIn(spatial, { limit: 500, filter });
    expect(places.documents.map((doc) => doc.id).sort()).toEqual(
      illustrated.map((doc) => doc.id).sort(),
    );
    const { eligible, places: found } = handle.selectDocuments({ filter, spatial }) ?? {};
    expect(eligible).toBeInstanceOf(DocumentSelection);
    expect([...(found?.keys() ?? [])].sort()).toEqual(illustrated.map((doc) => doc.id).sort());
  });

  it('reads the facts about a place from the specification’s fields', () => {
    const world = [{ west: -180, south: -90, east: 180, north: 90 }];
    const { documents: places } = shards.handle.placesIn(world, { limit: 500 });
    const place = places.find((doc) => doc.id === 'doc-0048');
    expect(place).toMatchObject({ kind: 'museum', prominence: 0.48, advisories: ['tragedy'] });
    expect(places.find((doc) => doc.id === 'doc-0096')).toMatchObject({
      kind: 'museum',
      advisories: [],
    });
    expect(places.find((doc) => doc.id === 'doc-0003')).not.toHaveProperty('kind');
  });

  it('names values and counts dates by year', () => {
    const products = shards.handle.fieldCounts({ field: 'manuals.product' });
    expect(products?.values).toEqual(
      ['k1', 'k2', 'k3']
        .map((value) => ({
          value,
          ...(value === 'k3' ? {} : { name: `K${value[1]} kiln` }),
          documents: documents.filter((doc) =>
            (doc.fields?.['manuals.product'] as string[] | undefined)?.includes(value),
          ).length,
        }))
        .sort((a, b) => b.documents - a.documents || (a.value < b.value ? -1 : 1)),
    );
    const years = shards.handle.fieldCounts({ field: 'manuals.published', period: 'year' });
    expect(years?.values.every((count) => /^\d{4}$/.test(String(count.value)))).toBe(true);
    expect(years?.values.reduce((sum, count) => sum + count.documents, 0)).toBe(years?.answered);
    expect(shards.handle.fieldCounts({ field: 'manuals.pages', period: 'year' })).toBeNull();
    expect(shards.handle.fieldCounts({ field: 'glaze' })).toBeNull();
  });

  it('matches nothing when asked for a field it lacks, and says which', () => {
    const { handle } = shards;
    const asks: KnowledgeFieldFilter[] = [
      [{ field: 'glaze', exists: false }],
      [{ field: 'manuals.pages', in: ['12'] }],
    ];
    for (const filter of asks) {
      expect(handle.unansweredFields(filter)).toEqual([filter[0]?.field]);
      expect(handle.documentsPage({ filter })).toEqual({ documents: [], total: 0 });
      expect(handle.selectDocuments({ filter })?.eligible.size).toBe(0);
      expect(handle.fieldCounts({ field: 'manuals.pages', filter })).toBeNull();
    }
    // No clauses ask for nothing.
    expect(handle.selectDocuments({ filter: [] })).toBeNull();
    expect(handle.documentsPage({ filter: [] }).total).toBe(documents.length);
  });

  it('notices a router whose numbers or values are wrong', async () => {
    const spoiled = join(dir, 'spoiled');
    await extractGezkVerified(shards.archive, spoiled);
    const db = new DatabaseSync(join(spoiled, 'index/router.db'));
    db.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO field_values VALUES (0, 'k1', 999);
      INSERT INTO field_values VALUES (1, 'spring', 4);
      INSERT INTO field_empty VALUES (3, 1);
      UPDATE documents SET chunk_first = chunk_first + 1 WHERE n = 2;
    `);
    db.close();
    const handle = CatalogHandle.open(spoiled);
    open.push(handle);
    const problems = handle.fieldProblems().join('\n');
    expect(problems).toMatch(/1 rows of field_values name no document/);
    expect(problems).toMatch(/1 documents both give a field values and say it has none/);
    expect(problems).toMatch(/"spring" is not a date/);
  });
});

describe('the compiler', () => {
  const [doc] = generateFixtureCorpus(2, 3) as [CatalogDocument];
  const attempt = (fields: KnowledgeField[], values: KnowledgeFieldValues) =>
    build('refused', [{ ...doc, fields: values }], { fields });

  it('refuses an undeclared field, a wrong value and an unknown reserved id', async () => {
    await expect(attempt(FIXTURE_FIELDS, { glaze: 'ash' })).rejects.toThrow(
      /document doc-0000 gives a value for 'glaze', which the catalog does not declare/,
    );
    await expect(attempt(FIXTURE_FIELDS, { 'manuals.pages': 'twelve' })).rejects.toThrow(
      /document doc-0000: field 'manuals.pages': "twelve" is not a number/,
    );
    await expect(
      attempt([{ id: 'gezk.later', type: 'number', name: 'Later' }], {}),
    ).rejects.toThrow(/belong to the specification, which has no gezk.later/);
    await expect(attempt([], { glaze: 'ash' })).rejects.toThrow(/does not declare/);
  });
});

describe('a catalog from before fields', () => {
  it('keeps its format, and answers a filter with nothing', async () => {
    const { handle, report } = await build('plain', generateFixtureCorpus(12, 3));
    expect(report.manifest.formatVersion).toBe('0.7');
    expect(report.manifest).not.toHaveProperty('fields');
    expect(handle.fields).toEqual([]);
    const filter: KnowledgeFieldFilter = [{ field: 'manuals.product', exists: false }];
    expect(handle.unansweredFields(filter)).toEqual(['manuals.product']);
    expect(handle.documentsPage({ filter })).toEqual({ documents: [], total: 0 });
    expect(handle.documentsPage({ filter, topicId: 'craft' }).total).toBe(0);
    expect(handle.topics({ filter }).every((topic) => topic.totalDocumentCount === 0)).toBe(true);
    const spatial = { latitude: 0, longitude: 0, radiusMeters: 1_000 };
    expect(handle.selectDocuments({ filter, spatial })?.eligible.size).toBe(0);
    expect(handle.nearbyDocuments(spatial, { filter })).toEqual({ documents: [], total: 0 });
    expect(handle.placesIn(spatial, { filter })).toEqual({ documents: [], total: 0 });
    expect(handle.fieldCounts({ field: 'manuals.product' })).toBeNull();
    expect(handle.documentsPage().documents[0]).not.toHaveProperty('fields');
  });
});

describe('random catalogs and filters', () => {
  it.each([1, 2, 3, 4])('agree with a scan of every document (%i)', async (seed) => {
    const source = random(seed);
    const fields: KnowledgeField[] = (['keyword', 'date', 'number', 'boolean'] as const).flatMap(
      (type) => [
        { id: `one.${type}`, type, name: type },
        { id: `many.${type}`, type, name: type, many: true },
      ],
    );
    const documents = generateFixtureCorpus(90, seed).map((doc) => ({
      ...doc,
      fields: Object.fromEntries(
        fields.flatMap((field): Array<[string, KnowledgeFieldValues[string]]> => {
          const chance = source.next();
          if (chance < 0.25) return [];
          if (chance < 0.35) return [[field.id, []]];
          if (!field.many) return [[field.id, randomValue(field, source)]];
          const count = 1 + Math.floor(source.next() * 3);
          return [[field.id, Array.from({ length: count }, () => randomValue(field, source))]];
        }),
      ) as KnowledgeFieldValues,
    }));
    const { handle } = await build(`random-${seed}`, documents, {
      fields,
      shardTargetChunks: seed % 2 ? 60 : 100_000,
    });
    const sizes = Array.from({ length: 120 }, (_, i) =>
      compareWithScan(handle, documents, randomFilter(fields, seed * 1_000 + i)),
    );
    // Filters that leave everything or nothing prove little.
    expect(sizes.filter((size) => size > 0 && size < 90).length).toBeGreaterThan(60);
  });
});
