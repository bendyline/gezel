/**
 * Data files as rows a calculation can use: CSV, TSV and JSON arrays, with
 * one type per column.
 *
 * A column counts as numbers only when every filled cell is a plain number.
 * Converting cell by cell would leave a stray "n/a" as text beside numbers,
 * and JavaScript then adds by joining the two into a longer string. When a
 * column is numbers apart from a few cells, a note says which cell kept it as
 * text, because a sum over it would be wrong without any error.
 */
import { parseCsv } from '@bendyline/gezel/checks';

export type CellValue = string | number | null;

export interface TabularData {
  columns: Array<{ name: string; numeric: boolean }>;
  rows: CellValue[][];
  /** What the reader should know before adding a column up. */
  notes: string[];
}

/** Leading zeros, a plus sign and digits past what a double holds mark an identifier. */
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)?(?:\.\d+)?(?:[eE][+-]?\d{1,3})?$/;

function plainNumber(cell: string): number | undefined {
  if (!PLAIN_NUMBER.test(cell) || !/\d/.test(cell)) return undefined;
  if (cell.replace(/[eE].*$/, '').replace(/\D/g, '').length > 15) return undefined;
  const value = Number(cell);
  return Number.isFinite(value) ? value : undefined;
}

/** Share of filled cells that must be numbers before a stray text cell is worth a note. */
const MOSTLY_NUMERIC = 0.6;

function typed(
  path: string,
  names: readonly string[],
  cells: ReadonlyArray<readonly string[]>,
): TabularData {
  const notes: string[] = [];
  const columns = names.map((name, index) => {
    let filled = 0;
    let numbers = 0;
    let stray: { row: number; cell: string } | undefined;
    for (const [row, line] of cells.entries()) {
      const cell = (line[index] ?? '').trim();
      if (!cell) continue;
      filled++;
      if (plainNumber(cell) !== undefined) numbers++;
      else stray ??= { row: row + 1, cell };
    }
    if (stray && numbers / filled >= MOSTLY_NUMERIC) {
      notes.push(
        `Column "${name}" in ${path} is text, not numbers: row ${stray.row} holds "${stray.cell.slice(0, 40)}". Convert it before adding it up.`,
      );
    }
    return { name, numeric: filled > 0 && numbers === filled };
  });
  const rows = cells.map((line) =>
    columns.map((column, index): CellValue => {
      const cell = line[index] ?? '';
      if (!column.numeric) return cell;
      return cell.trim() ? (plainNumber(cell.trim()) ?? null) : null;
    }),
  );
  return { columns, rows, notes };
}

function uniqueNames(header: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return header.map((raw, index) => {
    const name = raw.trim() || `column_${index + 1}`;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name}_${count}`;
  });
}

/** The separator a delimited file uses, judged from its header line. */
function delimiterOf(path: string, text: string): string {
  if (/\.tsv$/i.test(path)) return '\t';
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const count = (separator: string) => header.split(separator).length - 1;
  if (count(',') > 0) return ',';
  if (count(';') > 0) return ';';
  return count('\t') > 0 ? '\t' : ',';
}

/** Read a delimited file with a header row. */
export function readDelimited(path: string, text: string): TabularData {
  const grid = parseCsv(text, delimiterOf(path, text)).filter((row) =>
    row.some((cell) => cell.trim() !== ''),
  );
  const header = grid[0];
  if (!header) throw new Error(`${path} has no rows`);
  return typed(path, uniqueNames(header), grid.slice(1));
}

function jsonRecords(value: unknown): Array<Record<string, unknown>> | undefined {
  const isRecord = (item: unknown): item is Record<string, unknown> =>
    typeof item === 'object' && item !== null && !Array.isArray(item);
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isRecord) ? value : undefined;
  }
  if (!isRecord(value)) return undefined;
  const lists = Object.values(value).filter(
    (item): item is Array<Record<string, unknown>> =>
      Array.isArray(item) && item.length > 0 && item.every(isRecord),
  );
  return lists.length === 1 ? lists[0] : undefined;
}

/** Read a JSON array of records, or an object that holds exactly one such array. */
export function readJsonRecords(path: string, text: string): TabularData {
  const records = jsonRecords(JSON.parse(text));
  if (!records) {
    throw new Error(`${path} is not a list of records, so it cannot be loaded as a table`);
  }
  const names = [...new Set(records.flatMap((record) => Object.keys(record)))];
  const cell = (value: unknown): CellValue => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  const rows = records.map((record) => names.map((name) => cell(record[name])));
  return {
    columns: names.map((name, index) => ({
      name,
      numeric: rows.every((row) => typeof row[index] === 'number' || row[index] === null),
    })),
    rows,
    notes: [],
  };
}

const MAX_TABLE_ROWS = 200;
const MAX_CELL_CHARS = 500;

/** A value as a table shows it, short enough that a wide one is not held whole. */
export function clippedCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : formatCell(value);
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

/**
 * A Markdown table of a result, cut to a readable size with the cut stated.
 * `total` counts rows the caller left out of `rows`.
 */
export function markdownTable(
  columns: readonly string[],
  rows: ReadonlyArray<readonly unknown[]>,
  total = rows.length,
): string {
  const cell = (value: unknown): string =>
    clippedCell(value)
      .replace(/\s*\r?\n\s*/g, ' ')
      .replace(/\|/g, '\\|');
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  const shown = rows.slice(0, MAX_TABLE_ROWS);
  const out = [
    line(columns.map(cell)),
    line(columns.map(() => '---')),
    ...shown.map((row) => line(columns.map((_, index) => cell(row[index])))),
  ];
  if (total > shown.length) out.push(`… ${total - shown.length} more rows`);
  return out.join('\n');
}

/** 3000.0800000000004 is 3000.08: binary fractions leave digits nobody asked for. */
export function cleanNumber(value: number): number {
  if (Object.is(value, -0)) return 0;
  return Number.isFinite(value) && !Number.isInteger(value) ? Number(value.toPrecision(14)) : value;
}

function formatCell(value: unknown): string {
  if (typeof value === 'number') return String(cleanNumber(value));
  if (value instanceof Uint8Array) return `(${value.length} bytes)`;
  return String(value);
}
