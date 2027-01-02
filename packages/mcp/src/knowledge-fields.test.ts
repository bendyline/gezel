import { KnowledgeFieldFilterSchema } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  KnowledgeFilterInputSchema,
  knowledgeCountsText,
  knowledgeFieldsText,
  notSearchedText,
  readKnowledgeFilter,
} from './knowledge-fields.js';

describe('the knowledge filter a model writes', () => {
  it('accepts every clause of the contract, in a third of the tool-list space', () => {
    const filter = [
      { field: 'manuals.product', in: ['k2', 'k3'] },
      { field: 'manuals.published', from: '2019-04', to: '2021' },
      { field: 'manuals.pages', not: { from: 100 } },
      { field: 'manuals.printed', exists: false },
    ];
    expect(readKnowledgeFilter(KnowledgeFilterInputSchema.parse(filter))).toEqual(filter);
    const size = (schema: z.ZodType) =>
      JSON.stringify(z.toJSONSchema(schema, { io: 'input' })).length;
    expect(size(KnowledgeFilterInputSchema)).toBeLessThan(1_100);
    expect(size(KnowledgeFieldFilterSchema)).toBeGreaterThan(2_000);
  });

  it('is no filter when empty, and names the clause it cannot read', () => {
    expect(readKnowledgeFilter(undefined)).toBeUndefined();
    expect(readKnowledgeFilter([])).toBeUndefined();
    expect(() =>
      readKnowledgeFilter([
        { field: 'manuals.product', in: ['k2'] },
        { field: 'manuals.pages', in: [1], from: 2 },
      ]),
    ).toThrow('cannot be read: {"field":"manuals.pages","in":[1],"from":2}');
    expect(() => readKnowledgeFilter([{ field: 'Product', in: ['k2'] }])).toThrow('Product');
  });
});

describe('fields as text', () => {
  const plants = { publisherId: 'acme', catalogId: 'plants', fields: ['manuals.product'] };

  it('says which catalogs were not searched, and nothing when all were', () => {
    expect(notSearchedText([plants])).toBe(
      'Not searched: plants (no manuals.product to filter by).',
    );
    expect(notSearchedText([plants, { ...plants, catalogId: 'kilns', fields: [] }])).toBe(
      'Not searched: plants (no manuals.product to filter by); kilns (could not be opened).',
    );
    expect(notSearchedText([])).toBe('');
    expect(notSearchedText(undefined)).toBe('');
  });

  it('lists fields with their type and catalogs', () => {
    expect(
      knowledgeFieldsText([
        {
          id: 'manuals.product',
          type: 'keyword',
          name: 'Product',
          description: 'What it is about.',
          many: true,
          catalogs: [{ publisherId: 'acme', catalogId: 'kilns' }],
        },
      ]),
    ).toBe('manuals.product (keyword, may have several) — Product: What it is about. [kilns]');
    expect(knowledgeFieldsText([])).toContain('no typed fields');
  });

  it('keeps "none" apart from "does not say"', () => {
    const counts = {
      field: 'manuals.product',
      type: 'keyword' as const,
      documents: 1200,
      answered: 1000,
      none: 50,
      values: [{ value: 'k2', name: 'Kiln 2', documents: 900 }],
      more: true,
      notSearched: [plants],
    };
    expect(knowledgeCountsText(counts)).toBe(
      [
        'manuals.product: 1,200 articles; 1,000 have a value, 50 say they have none, 150 do not say.',
        'k2 (Kiln 2): 900',
        'There are more values; raise `limit` or add a filter.',
        'Not searched: plants (no manuals.product to filter by).',
      ].join('\n'),
    );
    expect(knowledgeCountsText({ ...counts, type: null })).toContain('can count manuals.product');
  });
});
