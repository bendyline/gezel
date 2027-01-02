import { describe, expect, it } from 'vitest';
import {
  type KnowledgeField,
  type KnowledgeFieldFilter,
  KnowledgeFieldFilterSchema,
  KnowledgeFieldIdSchema,
  KnowledgeFieldsSchema,
  KnowledgeKeywordSchema,
  MAX_KNOWLEDGE_FIELDS,
  MAX_KNOWLEDGE_FIELD_VALUES,
  MAX_KNOWLEDGE_FILTER_CLAUSES,
  fieldValueList,
  knowledgeDatePeriod,
  matchesFieldFilter,
  unansweredFields,
  unknownReservedFields,
} from './fields.js';

const published: KnowledgeField = { id: 'manuals.published', type: 'date', name: 'Published' };
const product: KnowledgeField = {
  id: 'manuals.product',
  type: 'keyword',
  many: true,
  name: 'Product',
};
const pages: KnowledgeField = { id: 'manuals.pages', type: 'number', name: 'Pages' };
const illustrated: KnowledgeField = { id: 'illustrated', type: 'boolean', name: 'Illustrated' };
const FIELDS = [published, product, pages, illustrated];

const matches = (
  values: Parameters<typeof matchesFieldFilter>[1],
  ...filter: KnowledgeFieldFilter
): boolean => matchesFieldFilter(FIELDS, values, KnowledgeFieldFilterSchema.parse(filter));

describe('field declarations', () => {
  it('accepts up to four dotted labels', () => {
    for (const id of ['published', 'manuals.type', 'a.b-c.d.e1']) {
      expect(KnowledgeFieldIdSchema.safeParse(id).success).toBe(true);
    }
    for (const id of ['', 'Manuals', 'a..b', '.a', 'a.', 'a_b', '-a', 'a.b.c.d.e']) {
      expect(KnowledgeFieldIdSchema.safeParse(id).success).toBe(false);
    }
  });

  it('refuses duplicates, names for values that are not keywords, and too many fields', () => {
    const problem = (fields: unknown) =>
      KnowledgeFieldsSchema.safeParse(fields).error?.issues[0]?.message;
    expect(problem([published, published])).toBe("duplicate field id 'manuals.published'");
    expect(problem([{ ...pages, values: [{ id: '1', name: 'One' }] }])).toMatch(
      /only keyword fields/,
    );
    expect(
      problem([
        {
          ...product,
          values: [
            { id: 'k2', name: 'K2' },
            { id: 'k2', name: 'Two' },
          ],
        },
      ]),
    ).toMatch(/names 'k2' twice/);
    expect(
      problem(
        Array.from({ length: MAX_KNOWLEDGE_FIELDS + 1 }, (_, i) => ({ ...pages, id: `f${i}` })),
      ),
    ).toBeDefined();
    expect(KnowledgeFieldsSchema.parse(FIELDS)).toEqual(FIELDS);
  });

  it('holds the specification’s own fields to their type', () => {
    const kind = { id: 'gezk.kind', type: 'keyword', name: 'Kind' };
    expect(KnowledgeFieldsSchema.safeParse([kind]).success).toBe(true);
    expect(KnowledgeFieldsSchema.safeParse([{ ...kind, many: true }]).success).toBe(false);
    expect(KnowledgeFieldsSchema.safeParse([{ ...kind, type: 'number' }]).success).toBe(false);
    // A reader takes an id it does not know: a later version may have added it.
    const later = { ...kind, id: 'gezk.later' };
    expect(KnowledgeFieldsSchema.safeParse([later]).success).toBe(true);
    expect(unknownReservedFields([kind, later])).toEqual(['gezk.later']);
  });
});

describe('field values', () => {
  it('reads dates of three lengths and refuses what the calendar lacks', () => {
    expect(knowledgeDatePeriod('2019')).toEqual({ first: '2019-01-01', last: '2019-12-31' });
    expect(knowledgeDatePeriod('2020-02')).toEqual({ first: '2020-02-01', last: '2020-02-29' });
    expect(knowledgeDatePeriod('1900-02')?.last).toBe('1900-02-28');
    for (const bad of ['', '19', '0000', '2019-13', '2019-02-29', '2019-4', '2019-04-07T00:00']) {
      expect(knowledgeDatePeriod(bad)).toBeNull();
    }
  });

  it('sorts a list, drops repeats and names what does not fit', () => {
    expect(fieldValueList(product, ['k2', 'k1', 'k2'])).toEqual(['k1', 'k2']);
    expect(fieldValueList(product, [])).toEqual([]);
    expect(fieldValueList(pages, 12)).toEqual([12]);
    expect(fieldValueList(pages, [])).toEqual([]);
    expect(() => fieldValueList(pages, [1, 2])).toThrow(/holds one value, and 2/);
    expect(() => fieldValueList(pages, '12')).toThrow(/"12" is not a number/);
    expect(() => fieldValueList(published, '2019-02-30')).toThrow(/is not a date/);
    expect(() => fieldValueList(illustrated, 1)).toThrow(/is not true or false/);
    expect(() =>
      fieldValueList(
        product,
        Array.from({ length: MAX_KNOWLEDGE_FIELD_VALUES + 1 }, (_, i) => `v${i}`),
      ),
    ).toThrow(/the limit is 1000/);
    expect(() =>
      fieldValueList({ id: 'gezk.prominence', type: 'number', name: 'Prominence' }, 1.5),
    ).toThrow(/between 0 and 1/);
  });

  it('gives a keyword one spelling', () => {
    expect(KnowledgeKeywordSchema.safeParse('K2 kiln').success).toBe(true);
    for (const bad of ['', ' k2', 'k2\n', 'e\u0301', 'é'.repeat(129)]) {
      expect(KnowledgeKeywordSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('field filters', () => {
  it('accepts the four kinds of clause and nothing else', () => {
    const good: unknown[] = [
      { field: 'product', in: ['k2', 'k3'] },
      { field: 'published', from: '2015-01-01', to: '2019-12-31' },
      { field: 'published', from: '2015' },
      { field: 'pages', to: 30 },
      { field: 'gezk.advisories', exists: false },
      { field: 'product', not: { in: ['k1'] } },
      { field: 'published', not: { from: '2019', to: '2019' } },
    ];
    for (const clause of good) {
      expect(KnowledgeFieldFilterSchema.safeParse([clause]).success, JSON.stringify(clause)).toBe(
        true,
      );
    }
    const bad: unknown[] = [
      { field: 'product' },
      { field: 'product', in: [] },
      { field: 'product', in: ['k2', 3] },
      { field: 'product', in: ['k2'], from: 1 },
      { field: 'product', in: ['k2'], exists: true },
      { field: 'published', from: '2019', to: 5 },
      { field: 'published', from: '2020', to: '2019' },
      { field: 'published', from: 'yesterday' },
      { field: 'product', not: { exists: true } },
      { field: 'product', equals: 'k2' },
    ];
    for (const clause of bad) {
      expect(KnowledgeFieldFilterSchema.safeParse([clause]).success, JSON.stringify(clause)).toBe(
        false,
      );
    }
    expect(
      KnowledgeFieldFilterSchema.safeParse(
        Array.from({ length: MAX_KNOWLEDGE_FILTER_CLAUSES + 1 }, () => good[0]),
      ).success,
    ).toBe(false);
  });

  it('never matches a document that says nothing, also when negated', () => {
    const clauses: KnowledgeFieldFilter = [
      { field: 'manuals.product', in: ['k1'] },
      { field: 'manuals.product', not: { in: ['k1'] } },
      { field: 'manuals.published', not: { from: '2019' } },
      { field: 'manuals.product', exists: true },
    ];
    for (const clause of clauses) expect(matches({}, clause)).toBe(false);
    expect(matches({}, { field: 'manuals.product', exists: false })).toBe(true);
  });

  it('tells "none" from nothing', () => {
    const none = { 'manuals.product': [] };
    expect(matches(none, { field: 'manuals.product', exists: true })).toBe(true);
    expect(matches(none, { field: 'manuals.product', exists: false })).toBe(false);
    expect(matches(none, { field: 'manuals.product', in: ['k1'] })).toBe(false);
    expect(matches(none, { field: 'manuals.product', not: { in: ['k1'] } })).toBe(true);
  });

  it('matches any of several values, and negates all of them', () => {
    const both = { 'manuals.product': ['k1', 'k2'] };
    expect(matches(both, { field: 'manuals.product', in: ['k2', 'k9'] })).toBe(true);
    expect(matches(both, { field: 'manuals.product', not: { in: ['k2'] } })).toBe(false);
    expect(matches(both, { field: 'manuals.product', not: { in: ['k3'] } })).toBe(true);
    expect(matches(both, { field: 'manuals.product', in: ['K2'] })).toBe(false);
  });

  it('claims only what a partial date makes certain', () => {
    const april = { field: 'manuals.published', from: '2019-04-01', to: '2019-04-30' };
    const at = (date: string) => ({ 'manuals.published': date });
    expect(matches(at('2019-04'), april)).toBe(true);
    expect(matches(at('2019-04-30'), april)).toBe(true);
    expect(matches(at('2019'), april)).toBe(false);
    const notApril = { field: april.field, not: { from: april.from, to: april.to } };
    expect(matches(at('2019-05'), notApril)).toBe(true);
    expect(matches(at('2019'), notApril)).toBe(false);
    // A partial date in the filter stands for its whole period too.
    expect(matches(at('2019-04-07'), { field: april.field, in: ['2019-04'] })).toBe(true);
    expect(matches(at('2019-04-07'), { field: april.field, from: '2018', to: '2019' })).toBe(true);
    expect(matches(at('2019'), { field: april.field, in: ['2019-04'] })).toBe(false);
  });

  it('needs every clause', () => {
    const values = { 'manuals.pages': 12, illustrated: true };
    expect(
      matches(
        values,
        { field: 'manuals.pages', from: 10, to: 12 },
        { field: 'illustrated', in: [true] },
      ),
    ).toBe(true);
    expect(
      matches(values, { field: 'manuals.pages', from: 10 }, { field: 'illustrated', in: [false] }),
    ).toBe(false);
    expect(matches(values)).toBe(true);
  });

  it('names the fields a catalog does not have or has with another type', () => {
    const ask = (...filter: KnowledgeFieldFilter) => unansweredFields(FIELDS, filter);
    expect(ask({ field: 'glaze', exists: false }, { field: 'glaze', in: ['ash'] })).toEqual([
      'glaze',
    ]);
    expect(ask({ field: 'manuals.pages', in: ['12'] })).toEqual(['manuals.pages']);
    expect(ask({ field: 'manuals.product', from: '2019' })).toEqual(['manuals.product']);
    expect(ask({ field: 'illustrated', in: [1] })).toEqual(['illustrated']);
    expect(ask({ field: 'manuals.published', in: ['spring'] })).toEqual(['manuals.published']);
    // `many` may differ, and a text list asks a date field for dates.
    expect(ask({ field: 'manuals.published', in: ['2019-04'] })).toEqual([]);
    expect(matches({ 'manuals.pages': 12 }, { field: 'manuals.pages', in: ['12'] })).toBe(false);
  });
});
