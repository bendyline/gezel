import { describe, expect, it } from 'vitest';
import type { KnowledgeDocumentSummary } from '../port/catalog-source.js';
import {
  buildLetterIndex,
  letterFor,
  letterForDocument,
  showsLetterIndex,
} from './letter-index.js';

const document: KnowledgeDocumentSummary = {
  id: 'a',
  title: 'A',
  slug: 'éclair',
  summary: null,
  ordinal: null,
};

describe('letter index', () => {
  it('files accents under their base letter and everything else under #', () => {
    expect(['é', 'z', '4', '-', '漢', ''].map(letterFor)).toEqual(['E', 'Z', '#', '#', '#', '#']);
    expect(letterForDocument(document)).toBe('E');
    expect(letterForDocument({ ...document, ordinal: 3 })).toBeNull();
  });

  it('keeps the first place of each letter', () => {
    const index = buildLetterIndex([
      { initial: '1', offset: 0 },
      { initial: 'é', offset: 40 },
      { initial: 'e', offset: 10 },
    ]);
    expect(index).toHaveLength(27);
    expect(index.filter(({ offset }) => offset !== null)).toEqual([
      { letter: '#', offset: 0 },
      { letter: 'E', offset: 10 },
    ]);
  });

  it('is for listings longer than a page that cover more than one letter', () => {
    const one = buildLetterIndex([{ initial: 'a', offset: 0 }]);
    const two = buildLetterIndex([
      { initial: 'a', offset: 0 },
      { initial: 'b', offset: 9 },
    ]);
    expect(showsLetterIndex(two, 51, 50)).toBe(true);
    expect(showsLetterIndex(two, 50, 50)).toBe(false);
    expect(showsLetterIndex(one, 500, 50)).toBe(false);
  });
});
