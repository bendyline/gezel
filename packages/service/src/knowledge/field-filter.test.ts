/**
 * Typed fields over several real catalogs: one filter asks them all, a catalog
 * that lacks a field is left out and named, and counts add up by value id.
 *
 *   kilns    product (several each), published, pages    twelve manuals
 *   presses  product (one each), published               two manuals
 *   plants   product, but as a number                    one
 *   notes    no fields: a catalog older than format 0.9
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeField, KnowledgeFieldFilter } from '@bendyline/gezel';
import { createInProcessCatalogHost } from '@bendyline/gezel-inference/internal/knowledge/catalog-host';
import { KnowledgeManager } from '@bendyline/gezel-inference/internal/knowledge/manager';
import { knowledgeCatalogVersionDir } from '@bendyline/gezel/paths';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TestManual, buildTestCatalog } from './test-catalog-fixture.js';

const PRODUCT = 'manuals.product';
const PUBLISHED = 'manuals.published';
const SPATIAL = { latitude: 47.6062, longitude: -122.3321, radiusMeters: 50_000 };

const CATALOGS: Record<string, { fields?: KnowledgeField[]; manuals: TestManual[] }> = {
  kilns: {
    fields: [
      {
        id: PRODUCT,
        type: 'keyword',
        many: true,
        name: 'Product',
        values: [{ id: 'k2', name: 'Kiln 2' }],
      },
      { id: PUBLISHED, type: 'date', name: 'Published' },
      { id: 'manuals.pages', type: 'number', name: 'Pages' },
      { id: 'gezk.kind', type: 'keyword', name: 'Kind' },
      { id: 'gezk.prominence', type: 'number', name: 'Prominence' },
    ],
    manuals: Array.from({ length: 12 }, (_, i) => ({
      id: `kiln-${i}`,
      title: `Kiln manual ${i}`,
      // Ten of the twelve are about the k2; one says it is about no product.
      fields: {
        ...(i === 11 ? {} : { [PRODUCT]: i === 10 ? [] : i % 2 ? ['k2', 'k3'] : ['k2'] }),
        [PUBLISHED]: `20${String(10 + i)}-0${(i % 9) + 1}`,
        'manuals.pages': i * 10,
        ...(i < 2 ? { 'gezk.kind': 'workshop', 'gezk.prominence': i / 2 } : {}),
      },
      ...(i < 4 ? { kilometresNorth: i } : {}),
    })),
  },
  presses: {
    fields: [
      {
        id: PRODUCT,
        type: 'keyword',
        name: 'Machine',
        values: [
          { id: 'k2', name: 'The second kiln' },
          { id: 'p1', name: 'Press 1' },
        ],
      },
      { id: PUBLISHED, type: 'date', name: 'Date' },
    ],
    manuals: [
      { id: 'press-1', title: 'Press manual', fields: { [PRODUCT]: 'p1', [PUBLISHED]: '2015' } },
      {
        id: 'press-2',
        title: 'Press and kiln manual',
        fields: { [PRODUCT]: 'k2', [PUBLISHED]: '2019-04-02' },
        kilometresNorth: 2.5,
      },
    ],
  },
  plants: {
    fields: [{ id: PRODUCT, type: 'number', name: 'Product number' }],
    manuals: [{ id: 'plant-1', title: 'Plant manual', fields: { [PRODUCT]: 2 } }],
  },
  notes: { manuals: [{ id: 'note-1', title: 'Note manual', kilometresNorth: 1 }] },
};

let dir: string;
let manager: KnowledgeManager;

const search = (
  filter: KnowledgeFieldFilter | undefined,
  { query = 'manual', ...extra }: { query?: string } & Record<string, unknown> = {},
) => manager.searchUnified(query, { vector: null, maxResults: 50, filter, ...extra });
const ids = (hits: ReadonlyArray<{ documentId?: string }>) =>
  [...new Set(hits.map((hit) => hit.documentId))].sort();
const missing = (catalogId: string, ...fields: string[]) => ({
  publisherId: 'gezel-tests',
  catalogId,
  fields,
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-field-filter-'));
  manager = new KnowledgeManager({
    home: join(dir, 'home'),
    host: await createInProcessCatalogHost(),
    projectPolicy: async (id) =>
      id === 'kilns-only'
        ? { mode: 'selected', refs: [{ publisherId: 'gezel-tests', catalogId: 'kilns' }] }
        : { mode: 'inherit' },
    bundledHandboekArchive: null,
  });
  await manager.start();
  for (const [id, catalog] of Object.entries(CATALOGS)) {
    const path = join(dir, `${id}.gezk`);
    await buildTestCatalog({
      id,
      outputPath: path,
      workDir: join(dir, `${id}-work`),
      ...catalog,
    });
    const { jobId } = manager.startInstall({ kind: 'file', path });
    while (!manager.getJob(jobId)?.finished) await new Promise((done) => setTimeout(done, 20));
    expect(manager.getJob(jobId)?.error).toBeUndefined();
  }
}, 60_000);

afterAll(async () => {
  await manager?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('a filter over several catalogs', () => {
  const k2: KnowledgeFieldFilter = [{ field: PRODUCT, in: ['k2'] }];

  it('finds the same value in every catalog that has the field, and names the others', async () => {
    const hits = await search(k2);
    expect(ids(hits)).toEqual(
      [...Array.from({ length: 10 }, (_, i) => `kiln-${i}`), 'press-2'].sort(),
    );
    expect(await manager.notSearched(k2)).toEqual([
      missing('plants', PRODUCT),
      missing('notes', PRODUCT),
    ]);
  });

  it('has no cap per catalog, as an unfiltered search has', async () => {
    const from = (hits: Awaited<ReturnType<typeof search>>, catalogId: string) =>
      ids(hits.filter((hit) => hit.catalogId === catalogId)).length;
    expect(from(await search(undefined), 'kilns')).toBe(6);
    expect(from(await search(k2), 'kilns')).toBe(10);
    // Nothing to filter by is no filter.
    expect(from(await search([]), 'kilns')).toBe(6);
  });

  it('compares values exactly', async () => {
    expect(await search([{ field: PRODUCT, in: ['K2'] }])).toEqual([]);
  });

  it('leaves a catalog out whatever the clause asks, when the field has another type there', async () => {
    const numbers: KnowledgeFieldFilter = [{ field: PRODUCT, in: [2] }];
    expect(ids(await search(numbers))).toEqual(['plant-1']);
    expect((await manager.notSearched(numbers)).map((entry) => entry.catalogId)).toEqual([
      'kilns',
      'presses',
      'notes',
    ]);
    const absent: KnowledgeFieldFilter = [{ field: PUBLISHED, exists: false }];
    expect(ids(await search(absent, { query: 'dovetail shellac' }))).toEqual([
      'dovetails',
      'shellac',
    ]);
    expect((await manager.notSearched(absent)).map((entry) => entry.catalogId)).toEqual([
      'plants',
      'notes',
    ]);
    const pages: KnowledgeFieldFilter = [...k2, { field: 'manuals.pages', from: 80 }];
    expect(ids(await search(pages))).toEqual(['kiln-8', 'kiln-9']);
    expect(await manager.notSearched(pages)).toEqual([
      missing('presses', 'manuals.pages'),
      missing('plants', PRODUCT, 'manuals.pages'),
      missing('notes', PRODUCT, 'manuals.pages'),
    ]);
  });

  it('keeps to the catalogs a project and a request allow', async () => {
    expect(ids(await search(k2, { catalogs: ['presses', 'notes'] }))).toEqual(['press-2']);
    expect(await manager.notSearched(k2, { catalogs: ['presses', 'notes'] })).toEqual([
      missing('notes', PRODUCT),
    ]);
    expect(ids(await search(k2, { projectId: 'kilns-only' }))).not.toContain('press-2');
    expect(await manager.notSearched(k2, { projectId: 'kilns-only' })).toEqual([]);
  });
});

describe('a filter and a place', () => {
  const k3: KnowledgeFieldFilter = [{ field: PRODUCT, in: ['k3', 'k2'] }];

  it('both apply to search', async () => {
    expect(ids(await search(k3, { spatial: { ...SPATIAL, radiusMeters: 2_600 } }))).toEqual([
      'kiln-0',
      'kiln-1',
      'kiln-2',
      'press-2',
    ]);
  });

  it('both apply to what is near, and a cursor belongs to its filter', async () => {
    const first = await manager.nearby({ spatial: SPATIAL, filter: k3, limit: 2 });
    expect(first.total).toBe(5);
    expect(first.documents.map((document) => document.id)).toEqual(['kiln-0', 'kiln-1']);
    expect(first.documents[0]?.fields).toMatchObject({ [PRODUCT]: ['k2'] });
    expect(first.notSearched?.map((entry) => entry.catalogId)).toEqual(['notes', 'plants']);
    const next = { spatial: SPATIAL, limit: 2, cursor: first.nextCursor };
    expect(
      (await manager.nearby({ ...next, filter: k3 })).documents.map((document) => document.id),
    ).toEqual(['kiln-2', 'press-2']);
    await expect(manager.nearby(next)).rejects.toThrow('stale');
    expect((await manager.nearby({ spatial: SPATIAL })).notSearched).toBeUndefined();
  });

  it('both apply to the places on a map, which read their facts from the fields', async () => {
    const { places, notSearched } = await manager.places(
      { spatial: SPATIAL, limit: 10, filter: k3, fields: true },
      Object.keys(CATALOGS),
    );
    expect(places).toHaveLength(5);
    expect(notSearched).toEqual([
      { catalogId: 'plants', fields: [PRODUCT] },
      { catalogId: 'notes', fields: [PRODUCT] },
    ]);
    const workshop = places.find((place) => place.uri.endsWith('/kiln-1'));
    expect(workshop).toMatchObject({ kind: 'workshop', prominence: 0.5 });
    expect(workshop?.fields?.[PRODUCT]).toEqual(['k2', 'k3']);
    // Without a filter nothing is left out, and nothing is said about it.
    expect(
      await manager.places({ spatial: SPATIAL, limit: 1 }, Object.keys(CATALOGS)),
    ).not.toHaveProperty('notSearched');
  });
});

describe('counting a field', () => {
  it('adds up by value id, whatever a catalog calls the value', async () => {
    const counts = await manager.counts({ field: PRODUCT });
    expect(counts).toEqual({
      field: PRODUCT,
      type: 'keyword',
      // Twelve kilns and two presses, and the two articles each catalog also has.
      documents: 18,
      answered: 12,
      none: 1,
      values: [
        { value: 'k2', name: 'Kiln 2', documents: 11 },
        { value: 'k3', documents: 5 },
        { value: 'p1', name: 'Press 1', documents: 1 },
      ],
      more: false,
      notSearched: [missing('plants', PRODUCT), missing('notes', PRODUCT)],
    });
  });

  it('says when there are more values than asked for', async () => {
    const counts = await manager.counts({ field: PRODUCT, limit: 1 });
    expect(counts.values.map(({ value }) => value)).toEqual(['k2']);
    expect(counts.more).toBe(true);
    expect(counts.answered).toBe(12);
  });

  it('counts what a filter and a place leave, and dates by year', async () => {
    const counts = await manager.counts({
      field: PUBLISHED,
      period: 'year',
      filter: [{ field: PRODUCT, in: ['k2'] }],
      spatial: SPATIAL,
    });
    expect(counts.documents).toBe(5);
    expect(counts.values.map(({ value }) => value).sort()).toEqual([
      '2010',
      '2011',
      '2012',
      '2013',
      '2019',
    ]);
  });

  it('counts one type of a field, and names the catalogs that mean another', async () => {
    const numbers = await manager.counts({ field: PRODUCT, catalogs: ['plants', 'notes'] });
    expect(numbers).toMatchObject({ type: 'number', values: [{ value: 2, documents: 1 }] });
    expect(await manager.counts({ field: PRODUCT, period: 'year' })).toMatchObject({
      type: null,
      documents: 0,
      values: [],
      notSearched: { length: 4 },
    });
    expect(await manager.counts({ field: 'manuals.nobody' })).toMatchObject({ type: null });
  });

  it('counts within one topic of one catalog', async () => {
    const counts = await manager.counts({
      field: PRODUCT,
      catalogs: ['kilns'],
      topicId: 'joinery',
    });
    expect(counts).toMatchObject({ documents: 1, answered: 0, none: 0, values: [] });
    await expect(manager.counts({ field: PRODUCT, topicId: 'joinery' })).rejects.toThrow(
      'one catalog',
    );
  });
});

// Nothing said that such a catalog was not searched, so its silence read as
// "no such article".
describe('a catalog that cannot be opened', () => {
  const filter: KnowledgeFieldFilter = [{ field: PRODUCT, in: ['k2'] }];
  const named = async (extra: Record<string, unknown> = {}) =>
    (await manager.notSearched(filter, extra)).filter((entry) => entry.catalogId === 'presses');

  it('is named in every filtered answer, and one the person turned off is not', async () => {
    const ref = manager.registry.find('gezel-tests', 'presses')?.ref;
    const router = join(
      knowledgeCatalogVersionDir(
        join(dir, 'home'),
        'gezel-tests',
        'presses',
        ref?.version ?? '',
        ref?.contentDigest ?? '',
      ),
      'index',
      'router.db',
    );
    await manager.setEnabled('presses', false);
    expect(await named()).toEqual([]);

    const original = await readFile(router);
    const broken = Buffer.from(original);
    broken[broken.length >> 1]! ^= 0xff;
    await writeFile(router, broken);
    try {
      await manager.setEnabled('presses', true);
      const unopened = [missing('presses')];
      expect(ids(await search(filter))).not.toContain('press-2');
      expect(await named()).toEqual(unopened);
      expect(await named({ catalogs: ['presses'] })).toEqual(unopened);
      expect(await named({ catalogs: ['kilns'] })).toEqual([]);
      expect(await named({ projectId: 'kilns-only' })).toEqual([]);
      const last = <T>(list: T[] | undefined) => list?.at(-1);
      expect(last((await manager.nearby({ spatial: SPATIAL, filter })).notSearched)).toEqual(
        unopened[0],
      );
      expect(last((await manager.counts({ field: PRODUCT })).notSearched)).toEqual(unopened[0]);
      const places = await manager.places(
        { spatial: SPATIAL, limit: 5, filter },
        Object.keys(CATALOGS),
      );
      expect(last(places.notSearched)).toEqual({ catalogId: 'presses', fields: [] });
    } finally {
      await writeFile(router, original);
      await manager.setEnabled('presses', true);
    }
    expect(await named()).toEqual([]);
  });
});

describe('browsing and listing fields', () => {
  it('browses what a filter leaves', async () => {
    const filter: KnowledgeFieldFilter = [{ field: PRODUCT, in: ['k3'] }];
    const page = await manager.documentsPage('kilns', { filter, limit: 2 });
    expect(page.total).toBe(5);
    expect(page.documents.map((document) => document.id)).toEqual(['kiln-1', 'kiln-3']);
    expect(await manager.documentPosition('kilns', 'kiln-3', { filter })).toBe(1);
    expect(await manager.documentInitials('kilns', { filter })).toEqual([
      { initial: 'k', offset: 0, count: 5 },
    ]);
    expect(
      (await manager.topics('kilns', { filter })).map((topic) => [topic.id, topic.documentCount]),
    ).toEqual([
      ['joinery', 0],
      ['finishing', 5],
    ]);
    expect((await manager.documentsPage('notes', { filter })).total).toBe(0);
  });

  it('lists each field once for each type it has', async () => {
    const fields = await manager.fields();
    expect(
      fields
        .filter((field) => field.id === PRODUCT)
        .map(({ type, name, many, catalogs }) => [
          type,
          name,
          many,
          catalogs.map(({ catalogId }) => catalogId),
        ]),
    ).toEqual([
      ['keyword', 'Product', true, ['kilns', 'presses']],
      ['number', 'Product number', undefined, ['plants']],
    ]);
    expect((await manager.fields({ projectId: 'kilns-only' })).map(({ id }) => id)).toEqual([
      PRODUCT,
      PUBLISHED,
      'manuals.pages',
      'gezk.kind',
      'gezk.prominence',
    ]);
  });
});
