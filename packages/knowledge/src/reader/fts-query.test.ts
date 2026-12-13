/**
 * The document-FTS ranking is the exact-name arm of knowledge search, and the
 * same query the compiler's smoke verification and the validator run. These
 * fixtures are the real rows that ranked wrong under FTS5's default `rank`
 * (every column weighted alike), trimmed to what the ranking sees.
 */

import { describe, expect, it } from 'vitest';
import { ROUTER_DDL } from '../format/ddl.js';
import { DatabaseSync } from '../format/node-sqlite.js';
import {
  contentFtsQuery,
  documentFtsTopIds,
  documentSmokeQueryMisses,
  namedTitleMatches,
  selectiveFtsQuery,
} from './fts-query.js';

function routerWith(
  rows: Array<{ id: string; title: string; summary?: string; aliases?: string }>,
) {
  const db = new DatabaseSync(':memory:');
  db.exec(ROUTER_DDL);
  const insert = db.prepare(
    'INSERT INTO fts_documents (title, summary, aliases, document_id) VALUES (?, ?, ?, ?)',
  );
  for (const r of rows) insert.run(r.title, r.summary ?? '', r.aliases ?? '', r.id);
  return db;
}

function top(db: DatabaseSync, query: string, limit = 5): string[] {
  return documentFtsTopIds(db, query, limit);
}

describe('documentFtsTopIds', () => {
  it('finds a series page by its own title, not the siblings whose summary repeats its words', () => {
    // Siblings carry the Wikidata description "vice presidential candidate
    // selection" as their summary — four query words in a four-word column —
    // and outranked the 1944 page, which differs only by its year.
    const siblings = [1948, 1952, 1956, 1960, 1964, 1968, 1976, 1988].map((year) => ({
      id: `vp-${year}`,
      title: `${year} Republican Party vice presidential candidate selection`,
      summary: 'vice presidential candidate selection',
      aliases: `${year} Republican Party vice presidential candidate selection`,
    }));
    // A real catalog is mostly unrelated documents, which is what gives the
    // shared words their weight: with nine rows alone every word is in every
    // row, BM25 ignores them, and the year decides.
    const filler = Array.from({ length: 300 }, (_, i) => ({
      id: `f${i}`,
      title: `Unrelated article ${i}`,
      summary: 'a document about something else entirely',
    }));
    const db = routerWith([
      ...filler,
      ...siblings,
      {
        id: 'vp-1944',
        title: '1944 Republican Party vice presidential candidate selection',
        summary:
          'This article lists those who were potential candidates for the Republican nomination for Vice President of the United States in the 1944 election.',
        aliases: '1944 Republican Party vice presidential candidate selection',
      },
    ]);
    // The column weights alone must rank it first: without "Party" the query
    // neither spells nor names the title, so tiers 1 and 2 cannot decide.
    expect(top(db, '1944 Republican vice presidential candidate selection')[0]).toBe('vp-1944');
    db.close();
  });

  it('ranks an exact title first, ahead of longer titles that contain it', () => {
    const db = routerWith([
      {
        id: 'coronation',
        title: 'Coronation quiche',
        summary: 'British quiche; a quiche created for the coronation, a quiche of spinach',
        aliases: 'Coronation quiche',
      },
      { id: 'lorraine', title: 'Quiche Lorraine', summary: 'quiche with bacon' },
      {
        id: 'quiche',
        title: 'Quiche',
        summary: 'French tart consisting of pastry crust filled with savoury custard',
      },
    ]);
    expect(top(db, 'Quiche')[0]).toBe('quiche');
    expect(top(db, 'quiche')[0]).toBe('quiche'); // case-insensitive
    db.close();
  });

  it('never ranks a title on request filler alone', () => {
    const db = routerWith([
      ...Array.from({ length: 300 }, (_, i) => ({
        id: `f${i}`,
        title: `Unrelated article ${i}`,
        summary: 'a document on something else entirely',
      })),
      { id: 'faq', title: 'What can you tell me about it' },
      { id: 'blob', title: 'Blob lifecycle', summary: 'Storage tiers for blobs' },
    ]);
    const ids = top(db, 'Can you tell me about blob storage?');
    expect(ids[0]).toBe('blob');
    expect(ids).not.toContain('faq');
    db.close();
  });

  // "Can you create a document about the history of Yakima?" in the Pacific
  // Northwest catalog: the city's page, "Yakima, Washington", was never named
  // because the question does not say "Washington", so a museum and a library
  // whose titles say "Yakima" next to "history" outranked it (2026-12-12).
  it('names a page by the name its title gives ahead of a qualifier', () => {
    const db = routerWith([
      ...Array.from({ length: 300 }, (_, i) => ({
        id: `f${i}`,
        title: `Unrelated article ${i}`,
        summary: 'a document on something else entirely',
      })),
      { id: 'city', title: 'Yakima, Washington', summary: 'City in Washington' },
      { id: 'museum', title: 'Yakima Valley Museum', summary: 'local history museum in Yakima' },
      { id: 'libraries', title: 'Yakima Valley Libraries', summary: 'Yakima history libraries' },
      { id: 'seattle', title: 'History of Seattle', summary: 'history of the city' },
      { id: 'planet', title: 'Mercury (planet)', summary: 'Smallest planet' },
      { id: 'paris', title: 'Paris', summary: 'Capital of France' },
      { id: 'paris-tx', title: 'Paris, Texas', summary: 'City in Texas' },
      { id: 'csny', title: 'Crosby, Stills, Nash & Young', summary: 'Folk rock band' },
      { id: 'band', title: 'Earth, Wind & Fire', summary: 'American band' },
    ]);
    expect(top(db, 'Can you create a document about the history of Yakima?')[0]).toBe('city');
    expect(top(db, 'Yakima')[0]).toBe('city');
    expect(top(db, 'How far is Mercury from the sun?')[0]).toBe('planet');
    // A whole title named outranks one named only by its name.
    expect(top(db, 'the history of Paris').slice(0, 2)).toEqual(['paris', 'paris-tx']);
    // A list of names is a name, not a name and its place: neither is named by one word.
    const named = (query: string) => namedTitleMatches(db, query, 5).map((m) => m.documentId);
    expect(named('songs by David Crosby')).toEqual([]);
    expect(named('What is the Earth made of?')).toEqual([]);
    expect(named('history of Yakima')).toEqual(['city']);
    db.close();
  });

  it('keeps the smoke check in lockstep with search', () => {
    const db = routerWith([
      { id: 'a', title: 'Abbey', summary: 'monastery' },
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `x${i}`,
        title: `Something ${i}`,
        summary: 'an abbey, near the abbey, beside another abbey',
      })),
    ]);
    expect(documentSmokeQueryMisses(db, { query: 'Abbey', expectedDocumentIds: ['a'] })).toEqual(
      [],
    );
    db.close();
  });
});

describe('selectiveFtsQuery', () => {
  // Row counts from a real 199,984-chunk Azure-docs shard.
  const rows = 199_984;
  const counts: Record<string, number> = {
    '"azure"': 164_766,
    '"to"': 144_238,
    '"with"': 83_634,
    '"you"': 84_854,
    '"tell"': 4_211,
    '"integrate"': 3_124,
    '"search"': 5_560,
    '"blob"': 7_408,
    '"storage"': 19_779,
    '"services"': 120_512,
  };
  const rowsMatching = (phrase: string) => counts[phrase.toLowerCase()] ?? 0;

  it('drops request filler and terms in more than half the rows', () => {
    expect(
      selectiveFtsQuery(
        'Can you tell me how to integrate Azure search with blob storage?',
        rows,
        rowsMatching,
      ),
    ).toBe('"integrate" OR "search" OR "blob" OR "storage"');
  });

  it('keeps the rarest term when every term is that common', () => {
    expect(selectiveFtsQuery('Azure services', rows, rowsMatching)).toBe('"services"');
    expect(selectiveFtsQuery('Azure', rows, rowsMatching)).toBe('"Azure"');
  });

  it('keeps a query made only of function words', () => {
    expect(selectiveFtsQuery('how can you', rows, () => 10)).toBe('"how" OR "can" OR "you"');
  });

  it('answers null when there is nothing to match', () => {
    expect(selectiveFtsQuery('?!', rows, rowsMatching)).toBeNull();
  });
});

describe('contentFtsQuery', () => {
  it('drops request filler but keeps a query made only of it', () => {
    expect(contentFtsQuery('Please tell me about Shellac')).toBe('"Shellac"');
    // What a request asks to have made is not what it is about.
    expect(contentFtsQuery('Can you create a document about the history of Yakima?')).toBe(
      '"history" OR "Yakima"',
    );
    expect(contentFtsQuery('write a short note summarizing Spokane')).toBe(
      '"short" OR "summarizing" OR "Spokane"',
    );
    expect(contentFtsQuery('write a summary')).toBe('"write" OR "a" OR "summary"');
    expect(contentFtsQuery('how to')).toBe('"how" OR "to"');
    expect(contentFtsQuery('?!')).toBeNull();
  });
});
