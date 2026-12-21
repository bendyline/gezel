import type { KnowledgeDocumentInitial, KnowledgeDocumentSummary } from '../port/catalog-source.js';

/** Digits and symbols sort first in a slug listing, so `#` leads the index. */
const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

export interface LetterIndexEntry {
  readonly letter: string;
  /** Where the first document under this letter sits; null when there is none. */
  readonly offset: number | null;
}

/** The letter a slug's first character files under: its base Latin letter (é is E), or `#`. */
export function letterFor(initial: string): string {
  const base = initial.normalize('NFD').charAt(0).toUpperCase();
  return base >= 'A' && base <= 'Z' ? base : '#';
}

/** Null for a document with a place of its own, which no letter explains. */
export function letterForDocument(document: KnowledgeDocumentSummary): string | null {
  return document.ordinal === null ? letterFor(document.slug) : null;
}

export function buildLetterIndex(
  initials: readonly KnowledgeDocumentInitial[],
): readonly LetterIndexEntry[] {
  const first = new Map<string, number>();
  for (const { initial, offset } of initials) {
    const letter = letterFor(initial);
    first.set(letter, Math.min(offset, first.get(letter) ?? offset));
  }
  return LETTERS.map((letter) => ({ letter, offset: first.get(letter) ?? null }));
}

/** Letters help once a listing runs past one page and covers at least two of them. */
export function showsLetterIndex(
  entries: readonly LetterIndexEntry[],
  total: number,
  pageSize: number,
): boolean {
  return total > pageSize && entries.filter((entry) => entry.offset !== null).length >= 2;
}
