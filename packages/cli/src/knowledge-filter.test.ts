import { GezelApiError } from '@bendyline/gezel-client';
import { describe, expect, it, vi } from 'vitest';
import { installedKnowledgeFilter, parseKnowledgeFilter } from './knowledge-filter.js';

const declared = [
  { id: 'manuals.product', type: 'keyword' as const },
  { id: 'manuals.published', type: 'date' as const },
  { id: 'manuals.pages', type: 'number' as const },
  { id: 'manuals.illustrated', type: 'boolean' as const },
];
const parse = (...given: string[]) => parseKnowledgeFilter(given, declared, 'field-notes');

describe('parseKnowledgeFilter', () => {
  it.each([
    ['manuals.product=k1, k2', { field: 'manuals.product', in: ['k1', 'k2'] }],
    ['manuals.product!=k1', { field: 'manuals.product', not: { in: ['k1'] } }],
    // Only a date or a number has an order, so this is one product.
    ['manuals.product=a..b', { field: 'manuals.product', in: ['a..b'] }],
    ['manuals.product=a=b', { field: 'manuals.product', in: ['a=b'] }],
    ['manuals.published=2019', { field: 'manuals.published', in: ['2019'] }],
    [
      'manuals.published=2015..2019-06',
      { field: 'manuals.published', from: '2015', to: '2019-06' },
    ],
    ['manuals.published=2015..', { field: 'manuals.published', from: '2015' }],
    ['manuals.published!=..2019', { field: 'manuals.published', not: { to: '2019' } }],
    ['manuals.pages=12,40', { field: 'manuals.pages', in: [12, 40] }],
    ['manuals.pages=-1.5..40', { field: 'manuals.pages', from: -1.5, to: 40 }],
    ['manuals.illustrated=true', { field: 'manuals.illustrated', in: [true] }],
    ['manuals.product', { field: 'manuals.product', exists: true }],
    ['!manuals.product', { field: 'manuals.product', exists: false }],
    ['{"field":"manuals.product","in":["a, b"]}', { field: 'manuals.product', in: ['a, b'] }],
  ])('reads %s', (text, clause) => {
    expect(parse(text)).toEqual([clause]);
  });

  it('adds up several, and is nothing without any', () => {
    expect(parse('manuals.product=k1', '[{"field":"manuals.pages","from":3}]')).toEqual([
      { field: 'manuals.product', in: ['k1'] },
      { field: 'manuals.pages', from: 3 },
    ]);
    expect(parseKnowledgeFilter(undefined, declared, 'field-notes')).toBeUndefined();
  });

  it.each([
    ['manuals.color=red', "field-notes has no field 'manuals.color'. It has: manuals.product"],
    ['manuals.pages=many', "'many' is not a number"],
    ['manuals.illustrated=yes', "'yes' is not true or false"],
    ['manuals.published=spring', 'which cannot answer that clause'],
    ['manuals.published=2020..2019', 'from must not come after to'],
    ['manuals.pages=..', 'a range needs from, to or both'],
    ['manuals.product=', 'has an empty value'],
    ['manuals.pages=3,', 'has an empty value'],
    ['=k1', 'is not a clause'],
    ['!manuals.product=k1', 'is not a clause'],
    ['{"field":"manuals.product"', 'not valid JSON'],
    ['{"field":"manuals.product","from":3}', 'which cannot answer that clause'],
  ])('refuses %s and says why', (text, reason) => {
    expect(() => parse(text)).toThrow(reason);
  });
});

describe('installedKnowledgeFilter', () => {
  const from = (...ids: string[]) => ids.map((catalogId) => ({ publisherId: 'pub', catalogId }));

  it('reads a value as the type most catalogs give the field', async () => {
    const client = {
      knowledgeFields: async () => ({
        fields: [
          { id: 'cone', type: 'keyword' as const, name: 'Cone', catalogs: from('a') },
          { id: 'cone', type: 'number' as const, name: 'Cone', catalogs: from('b', 'c') },
        ],
      }),
    };
    expect(await installedKnowledgeFilter(client, ['cone=6'])).toEqual([
      { field: 'cone', in: [6] },
    ]);
    expect(await installedKnowledgeFilter(client, ['{"field":"cone","in":["6"]}'])).toEqual([
      { field: 'cone', in: ['6'] },
    ]);
  });

  it('asks nothing without a filter, and says when Gezel is too old for one', async () => {
    const knowledgeFields = vi.fn(async () => {
      throw new GezelApiError('Not found', 404);
    });
    expect(await installedKnowledgeFilter({ knowledgeFields }, undefined)).toBeUndefined();
    expect(knowledgeFields).not.toHaveBeenCalled();
    await expect(installedKnowledgeFilter({ knowledgeFields }, ['cone=6'])).rejects.toThrow(
      'Update Gezel and try again.',
    );
  });
});
