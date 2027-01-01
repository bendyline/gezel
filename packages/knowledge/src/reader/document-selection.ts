/**
 * Which documents a search may return, and how ranked reads honor it. Pure:
 * nothing here imports Node, so a phone's reader uses the same code.
 */

/** The documents a filter leaves, as one byte for each document number (`documents.n`). */
export class DocumentSelection {
  constructor(
    /** `members[n]` is 1 when document `n` is in; index 0 is unused. */
    readonly members: Uint8Array,
    readonly size: number,
  ) {}

  has(n: number): boolean {
    return this.members[n] === 1;
  }

  /** The numbers in the selection, ascending. */
  numbers(): number[] {
    return membersOf(this.members, 0);
  }

  static of(numbers: Iterable<number>, documents: number): DocumentSelection {
    const members = new Uint8Array(documents + 1);
    let size = 0;
    for (const n of numbers) {
      if (n >= 1 && n <= documents && members[n] === 0) {
        members[n] = 1;
        size++;
      }
    }
    return new DocumentSelection(members, size);
  }
}

/**
 * The documents a search is limited to: the ids of a location search, or a
 * filter's selection. They stay two things because only index schema 6 numbers
 * its documents, and location works in every catalog.
 */
export type EligibleDocuments = ReadonlySet<string> | DocumentSelection;

/** Rows a ranked read may return: `bytes[i]` is 1 when row `i + 1` may. */
export interface RowMask {
  bytes: Uint8Array;
  /** How many bytes are set. */
  size: number;
}

export function rowMaskOf(selection: DocumentSelection): RowMask {
  return { bytes: selection.members.subarray(1), size: selection.size };
}

function membersOf(bytes: Uint8Array, first: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 1) out.push(i + first);
  return out;
}

/** Up to this many rows, SQLite gets their numbers and ranks only those. */
const LISTED_ROWS_MAX = 20_000;
/** How much further than expected the first read of a wide mask reaches. */
const REACH_MARGIN = 4;
const REACH_GROWTH = 16;

/**
 * The first `limit` rows of a ranked FTS read that a mask lets through.
 *
 * A narrow mask goes into the query, where it also saves ranking the rest. A
 * wide one would cost more to hand over than it saves (270,000 numbers take
 * SQLite about as long as the search), so the ranked rows are read in order and
 * checked here, further down until enough have passed or none are left.
 *
 * `read` gets a condition to add after the MATCH. Its `+rowid` keeps SQLite
 * from running the MATCH once for every number.
 */
export function rankedWithin<Row>(
  mask: RowMask,
  limit: number,
  read: (condition: string, params: string[], limit: number) => Row[],
  rowidOf: (row: Row) => number,
): Row[] {
  if (mask.size === 0 || limit <= 0) return [];
  if (mask.size <= LISTED_ROWS_MAX) {
    return read(
      'AND +rowid IN (SELECT value FROM json_each(?))',
      [JSON.stringify(membersOf(mask.bytes, 1))],
      limit,
    );
  }
  let reach = Math.ceil((limit * REACH_MARGIN * mask.bytes.length) / mask.size);
  for (;;) {
    const rows = read('', [], reach);
    const passed = rows.filter((row) => mask.bytes[rowidOf(row) - 1] === 1);
    if (passed.length >= limit || rows.length < reach) return passed.slice(0, limit);
    reach *= REACH_GROWTH;
  }
}
