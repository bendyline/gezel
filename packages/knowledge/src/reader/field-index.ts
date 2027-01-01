/**
 * Typed document fields in a router of index schema 6 (format 0.9): which
 * documents a filter leaves, what one document says, and how many documents
 * have each value. `matchesFieldFilter` in @bendyline/gezk defines what a
 * filter means; the SQL here has to agree with it, and the tests compare the
 * two on random catalogs.
 *
 * A filter is decided once, here in the router, whatever the number of shards.
 * The documents it leaves are numbers (`documents.n`), so a set of them is a
 * row of bytes that the shards' scans read directly. Sets come out of SQLite as
 * one JSON array each: 270,000 rows read one by one cost ten times as much.
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  type KnowledgeField,
  type KnowledgeFieldCount,
  type KnowledgeFieldFilter,
  KnowledgeFieldFilterSchema,
  type KnowledgeFieldTest,
  type KnowledgeFieldValue,
  type KnowledgeFieldValues,
  KnowledgeFieldsSchema,
  MAX_KNOWLEDGE_FIELD_VALUES,
  compareFieldValues,
  dateTestPeriods,
  fieldClauseTest,
  fieldValueList,
  unansweredFields,
} from '@bendyline/gezk';
import { DocumentSelection } from './document-selection.js';
import { CatalogOpenError } from './open.js';

/** A value as the index stores it: whole numbers and booleans as integers. */
export function storedFieldValue(value: KnowledgeFieldValue): string | number | bigint {
  if (typeof value === 'boolean') return value ? 1n : 0n;
  return typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value;
}

function readFieldValue(field: KnowledgeField, stored: unknown): KnowledgeFieldValue {
  if (field.type === 'boolean') return Number(stored) !== 0;
  if (field.type === 'number') return Number(stored);
  return String(stored);
}

/** SQL that yields document numbers, with what it binds. */
export interface NumberSet {
  sql: string;
  params: SQLInputValue[];
}

/** A set a document must be in, or must not be in. */
interface Requirement extends NumberSet {
  inside: boolean;
}

/** A condition on a document's number, for a query that lists or counts documents. */
export interface NumberCondition {
  sql: string;
  params: SQLInputValue[];
}

/** Sorts after every date that starts the same way, and after every date. */
const AFTER = '~';
const pad = (value: number, width: number): string => String(value).padStart(width, '0');

/**
 * The months (`YYYY-MM`) and years that lie wholly between two days, as the
 * first and last that do. An open end is null.
 */
function wholePeriods(first: string | null, last: string | null) {
  let monthFrom = first?.slice(0, 7) ?? '';
  let yearFrom = first?.slice(0, 4) ?? '';
  if (first !== null && first.slice(8) !== '01') {
    const [year, month] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))];
    monthFrom =
      month === 12 ? `${pad(year + 1, 4)}-01` : `${first.slice(0, 5)}${pad(month + 1, 2)}`;
    if (year === 9999 && month === 12) monthFrom = AFTER;
  }
  if (first !== null && first.slice(5) !== '01-01') {
    yearFrom = first.startsWith('9999') ? AFTER : pad(Number(first.slice(0, 4)) + 1, 4);
  }
  let monthTo = last?.slice(0, 7) ?? AFTER;
  let yearTo = last?.slice(0, 4) ?? AFTER;
  if (last !== null) {
    const [year, month, day] = last.split('-').map(Number) as [number, number, number];
    const lastOfMonth = new Date(Date.UTC(2000 + (year % 400), month, 0)).getUTCDate();
    if (day !== lastOfMonth) {
      monthTo = month === 1 ? `${pad(year - 1, 4)}-12` : `${last.slice(0, 5)}${pad(month - 1, 2)}`;
    }
    if (last.slice(5) !== '12-31') yearTo = pad(year - 1, 4);
  }
  return { monthFrom, monthTo, yearFrom, yearTo };
}

/**
 * Which stored dates lie between two days. `certain`: the date's whole period
 * does. Otherwise: some day of it does.
 */
function dateRangeCondition(
  first: string | null,
  last: string | null,
  certain: boolean,
): NumberCondition {
  const day = [first ?? '', last ?? AFTER];
  const whole = wholePeriods(first, last);
  const month = certain
    ? [whole.monthFrom, whole.monthTo]
    : [first?.slice(0, 7) ?? '', last?.slice(0, 7) ?? AFTER];
  const year = certain
    ? [whole.yearFrom, whole.yearTo]
    : [first?.slice(0, 4) ?? '', last?.slice(0, 4) ?? AFTER];
  return {
    // The outer bounds hold for all three spellings and let the key find them.
    sql: `value >= ? AND value <= ? AND (
      (length(value) = 10 AND value >= ? AND value <= ?) OR
      (length(value) = 7 AND value >= ? AND value <= ?) OR
      (length(value) = 4 AND value >= ? AND value <= ?))`,
    params: [first?.slice(0, 4) ?? '', last ?? AFTER, ...day, ...month, ...year] as string[],
  };
}

export class DocumentFieldIndex {
  /** The catalog's declared fields; empty before format 0.9. */
  readonly fields: readonly KnowledgeField[];
  private documentCount: number | undefined;
  private readonly valueStatements: {
    values: ReturnType<DatabaseSync['prepare']>;
    empty: ReturnType<DatabaseSync['prepare']>;
  } | null;

  constructor(
    private readonly db: DatabaseSync,
    /** Whether the router numbers its documents (index schema 6). */
    readonly numbered: boolean,
    fieldsJson: string | undefined,
  ) {
    if (!numbered) {
      this.fields = [];
      this.valueStatements = null;
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fieldsJson ?? 'null');
    } catch {
      raw = null;
    }
    const parsed = KnowledgeFieldsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new CatalogOpenError('router meta lacks a usable list of fields', 'corrupt');
    }
    this.fields = parsed.data;
    this.valueStatements = {
      values: db.prepare('SELECT field, value FROM field_values WHERE n = ? ORDER BY field, value'),
      // The table is keyed by field first, so ask it about each declared one.
      empty: db.prepare(
        `SELECT j.value AS field FROM json_each('${JSON.stringify(this.fields.map((_, i) => i))}') j
         WHERE EXISTS (SELECT 1 FROM field_empty e WHERE e.field = j.value AND e.n = ?)`,
      ),
    };
  }

  /** Documents in the catalog, which are numbered 1 to this. */
  get documents(): number {
    this.documentCount ??= Number(
      (this.db.prepare('SELECT COUNT(*) AS c FROM documents').get() as { c: number | bigint }).c,
    );
    return this.documentCount;
  }

  private position(id: string): number {
    return this.fields.findIndex((field) => field.id === id);
  }

  /** Fields the filter asks for that this catalog cannot answer (`unansweredFields`). */
  unanswered(filter: KnowledgeFieldFilter): string[] {
    return unansweredFields(this.fields, filter);
  }

  private given(field: number): NumberSet {
    return {
      sql: `SELECT n FROM field_values WHERE field = ?
            UNION ALL SELECT n FROM field_empty WHERE field = ?`,
      params: [field, field],
    };
  }

  /** Documents with a value that passes the test, for certain or possibly. */
  private passing(position: number, test: KnowledgeFieldTest, certain: boolean): NumberSet {
    const from = 'SELECT n FROM field_values WHERE field = ? AND';
    if (this.fields[position]?.type === 'date') {
      if (test.kind === 'values') return this.passingDates(position, test.values, certain);
      const [period] = dateTestPeriods(test);
      const inside = dateRangeCondition(period?.first ?? null, period?.last ?? null, certain);
      return { sql: `${from} ${inside.sql}`, params: [position, ...inside.params] };
    }
    if (test.kind === 'values') {
      return {
        sql: `${from} value IN (${test.values.map(() => '?').join(', ')})`,
        params: [position, ...test.values.map(storedFieldValue)],
      };
    }
    const ends = [
      ...(test.from === undefined ? [] : [{ sql: 'value >= ?', value: test.from }]),
      ...(test.to === undefined ? [] : [{ sql: 'value <= ?', value: test.to }]),
    ];
    return {
      sql: `${from} ${ends.map((end) => end.sql).join(' AND ')}`,
      params: [position, ...ends.map((end) => end.value)],
    };
  }

  /**
   * Dates inside one of those listed are the ones spelled with it in front:
   * `2019-04` and `2019-04-07` for `2019-04`. One that may be is less precise
   * (`2019`).
   */
  private passingDates(
    position: number,
    listed: readonly KnowledgeFieldValue[],
    certain: boolean,
  ): NumberSet {
    const from = 'SELECT n FROM field_values WHERE field = ? AND';
    const dates = listed.map(String);
    const sets = dates.map(() => `${from} value >= ? AND value <= ?`);
    const params: SQLInputValue[] = dates.flatMap((date) => [position, date, `${date}${AFTER}`]);
    const coarser = certain
      ? []
      : [
          ...new Set(
            dates.flatMap((date) =>
              [4, 7].filter((end) => end < date.length).map((end) => date.slice(0, end)),
            ),
          ),
        ];
    if (coarser.length > 0) {
      sets.push(`${from} value IN (${coarser.map(() => '?').join(', ')})`);
      params.push(position, ...coarser);
    }
    return { sql: sets.join(' UNION ALL '), params };
  }

  private requirements(filter: KnowledgeFieldFilter): Requirement[] {
    return filter.flatMap((clause): Requirement[] => {
      const position = this.position(clause.field);
      const parts = fieldClauseTest(clause);
      if (!parts) {
        return [{ ...this.given(position), inside: 'exists' in clause && clause.exists }];
      }
      if (!parts.negated) return [{ ...this.passing(position, parts.test, true), inside: true }];
      return [
        { ...this.given(position), inside: true },
        { ...this.passing(position, parts.test, false), inside: false },
      ];
    });
  }

  /**
   * The filter as a condition on the document number `column`, for queries that
   * list documents. Null when the catalog cannot answer it: nothing matches.
   */
  condition(raw: KnowledgeFieldFilter, column: string): NumberCondition | null {
    const filter = KnowledgeFieldFilterSchema.parse(raw);
    if (this.unanswered(filter).length > 0) return null;
    const required = this.requirements(filter);
    return {
      sql: required
        .map(({ sql, inside }) => `${column} ${inside ? 'IN' : 'NOT IN'} (${sql})`)
        .join(' AND '),
      params: required.flatMap(({ params }) => params),
    };
  }

  /** The documents the filter leaves. None when the catalog cannot answer it. */
  select(raw: KnowledgeFieldFilter): DocumentSelection {
    const filter = KnowledgeFieldFilterSchema.parse(raw);
    if (this.unanswered(filter).length > 0) return new DocumentSelection(new Uint8Array(1), 0);
    const total = this.documents;
    // `passed[n]` counts the requirements document n has met so far, and stays
    // behind for good once it misses one.
    const passed = new Uint8Array(total + 1);
    let met = 0;
    const out = 255;
    for (const { sql, params, inside } of this.requirements(filter)) {
      const numbers = this.numbers(sql, params);
      for (const n of numbers) {
        if (passed[n] === met) passed[n] = inside ? met + 1 : out;
      }
      if (inside) met++;
    }
    let size = 0;
    for (let n = 1; n <= total; n++) {
      const member = passed[n] === met ? 1 : 0;
      passed[n] = member;
      size += member;
    }
    passed[0] = 0;
    return new DocumentSelection(passed, size);
  }

  private numbers(sql: string, params: SQLInputValue[]): number[] {
    const row = this.db
      .prepare(`SELECT json_group_array(n) AS numbers FROM (${sql})`)
      .get(...params) as { numbers: string };
    return JSON.parse(row.numbers) as number[];
  }

  /** Document numbers by id, for the ids this catalog has. */
  numbersOf(ids: Iterable<string>): Map<string, number> {
    return new Map(
      (
        this.db
          .prepare('SELECT id, n FROM documents WHERE id IN (SELECT value FROM json_each(?))')
          .all(JSON.stringify([...ids])) as Array<{ id: string; n: number | bigint }>
      ).map((row) => [row.id, Number(row.n)]),
    );
  }

  /** What document `n` says, by field id; undefined when it says nothing. */
  valuesOf(n: number): KnowledgeFieldValues | undefined {
    if (!this.valueStatements || this.fields.length === 0) return undefined;
    const lists = new Map<number, KnowledgeFieldValue[]>();
    for (const row of this.valueStatements.values.all(n)) {
      const position = Number(row.field);
      const field = this.fields[position];
      if (!field) continue;
      const list = lists.get(position) ?? [];
      if (list.length < MAX_KNOWLEDGE_FIELD_VALUES) list.push(readFieldValue(field, row.value));
      lists.set(position, list);
    }
    for (const row of this.valueStatements.empty.all(n)) {
      lists.set(Number(row.field), []);
    }
    if (lists.size === 0) return undefined;
    const values: KnowledgeFieldValues = {};
    this.fields.forEach((field, position) => {
      const list = lists.get(position);
      if (list) values[field.id] = field.many || list.length === 0 ? list : (list[0] as string);
    });
    return values;
  }

  /** What the named documents say about some fields, by document id. */
  valuesFor(
    ids: readonly string[],
    fieldIds: readonly string[],
  ): Map<string, KnowledgeFieldValues> {
    const found = new Map<string, KnowledgeFieldValues>();
    const positions = fieldIds.map((id) => this.position(id)).filter((position) => position >= 0);
    if (!this.numbered || positions.length === 0 || ids.length === 0) return found;
    const rows = this.db
      .prepare(
        `WITH asked AS (SELECT id, n FROM documents WHERE id IN (SELECT value FROM json_each(?)))
         SELECT a.id, v.field, v.value, 0 AS none FROM asked a JOIN field_values v ON v.n = a.n
         WHERE v.field IN (SELECT value FROM json_each(?))
         UNION ALL
         SELECT a.id, e.field, NULL, 1 FROM asked a JOIN field_empty e ON e.n = a.n
         WHERE e.field IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids), JSON.stringify(positions), JSON.stringify(positions));
    for (const row of rows) {
      const field = this.fields[Number(row.field)];
      if (!field) continue;
      const values = found.get(String(row.id)) ?? {};
      found.set(String(row.id), values);
      if (Number(row.none) === 1) values[field.id] = [];
      else if (field.many) {
        const list = (values[field.id] as KnowledgeFieldValue[] | undefined) ?? [];
        list.push(readFieldValue(field, row.value));
        values[field.id] = list.sort(compareFieldValues);
      } else values[field.id] = readFieldValue(field, row.value);
    }
    return found;
  }

  /**
   * How many of the documents that meet `condition` have each value of a
   * field, exactly. `period` counts dates by year or month; a date less precise
   * than that stays as it is. Null when the catalog has no such field, or none
   * that `period` makes sense for.
   */
  counts(
    fieldId: string,
    condition: NumberCondition | null,
    period?: 'year' | 'month',
  ): Omit<FieldCounts, 'documents'> | null {
    const position = this.position(fieldId);
    const field = this.fields[position];
    if (!field || (period && field.type !== 'date')) return null;
    const scope = condition?.sql ? `AND ${condition.sql}` : '';
    const params = [position, ...(condition?.params ?? [])];
    const key = period ? `substr(value, 1, ${period === 'year' ? 4 : 7})` : 'value';
    const names = new Map(field.values?.map((value) => [value.id, value.name]));
    const values = this.db
      .prepare(
        `SELECT ${key} AS value, COUNT(${period && field.many ? 'DISTINCT n' : '*'}) AS c
         FROM field_values WHERE field = ? ${scope} GROUP BY 1`,
      )
      .all(...params)
      .map((row): KnowledgeFieldCount => {
        const value = readFieldValue(field, row.value);
        const name = names.get(String(value));
        return { value, ...(name ? { name } : {}), documents: Number(row.c) };
      })
      .sort(compareFieldCounts);
    const count = (sql: string): number =>
      Number((this.db.prepare(sql).get(...params) as { c: number | bigint }).c);
    return {
      values,
      answered: count(`SELECT COUNT(DISTINCT n) AS c FROM field_values WHERE field = ? ${scope}`),
      none: count(`SELECT COUNT(*) AS c FROM field_empty WHERE field = ? ${scope}`),
    };
  }

  /**
   * Validator support: the first few problems with what the router stores,
   * in words. Empty when the field tables hold what the format promises.
   */
  problems(cap = 5): string[] {
    if (!this.numbered) return [];
    const found: string[] = [];
    const report = (problem: string): void => {
      if (found.length < cap) found.push(problem);
    };
    const count = (sql: string): number =>
      Number((this.db.prepare(sql).get() as { c: number | bigint }).c);
    const span = this.db
      .prepare('SELECT COUNT(*) AS c, MIN(n) AS lo, MAX(n) AS hi FROM documents')
      .get() as { c: number | bigint; lo: number | bigint | null; hi: number | bigint | null };
    const documents = Number(span.c);
    if (documents > 0 && (Number(span.lo) !== 1 || Number(span.hi) !== documents)) {
      report(`document numbers span ${span.lo} to ${span.hi} for ${documents} documents`);
    }
    const unmatched = count(
      `SELECT COUNT(*) AS c FROM documents d LEFT JOIN fts_documents f ON f.rowid = d.n
       WHERE f.document_id IS NOT d.id`,
    );
    if (unmatched > 0) report(`${unmatched} documents have another number in fts_documents`);
    for (const table of ['field_values', 'field_empty']) {
      const stray = count(
        `SELECT COUNT(*) AS c FROM ${table} WHERE n NOT BETWEEN 1 AND ${documents}
         OR typeof(field) <> 'integer' OR field NOT BETWEEN 0 AND ${this.fields.length - 1}`,
      );
      if (stray > 0) report(`${stray} rows of ${table} name no document or no declared field`);
    }
    const both = count(
      'SELECT COUNT(*) AS c FROM field_empty e WHERE EXISTS (SELECT 1 FROM field_values v WHERE v.n = e.n AND v.field = e.field)',
    );
    if (both > 0) report(`${both} documents both give a field values and say it has none`);
    this.fields.forEach((field, position) => {
      const most = this.db
        .prepare(
          'SELECT n, COUNT(*) AS c FROM field_values WHERE field = ? GROUP BY n ORDER BY c DESC LIMIT 1',
        )
        .get(position) as { n: number | bigint; c: number | bigint } | undefined;
      const limit = field.many ? MAX_KNOWLEDGE_FIELD_VALUES : 1;
      if (most && Number(most.c) > limit) {
        report(`document ${most.n} gives '${field.id}' ${most.c} values; it may give ${limit}`);
      }
      const expected =
        field.type === 'keyword' || field.type === 'date' ? ['text'] : ['integer', 'real'];
      const distinct = this.db
        .prepare('SELECT DISTINCT value, typeof(value) AS kind FROM field_values WHERE field = ?')
        .iterate(position) as Iterable<{ value: unknown; kind: string }>;
      for (const { value, kind } of distinct) {
        if (found.length >= cap) break;
        if (!expected.includes(kind) || (field.type === 'boolean' && value !== 0 && value !== 1)) {
          report(`'${field.id}' is a ${field.type} and stores ${kind} ${String(value)}`);
          continue;
        }
        try {
          fieldValueList(field, readFieldValue(field, value));
        } catch (error) {
          report(error instanceof Error ? error.message : String(error));
        }
      }
    });
    return found;
  }
}

/** Most documents first; among equals in the order of the values. */
export function compareFieldCounts(a: KnowledgeFieldCount, b: KnowledgeFieldCount): number {
  return b.documents - a.documents || compareFieldValues(a.value, b.value);
}

/** How a field's values divide the documents a query leaves. All exact. */
export interface FieldCounts {
  /** Documents the query leaves. */
  documents: number;
  /** Of those, how many give the field a value. */
  answered: number;
  /** Of those, how many say it has none. The rest say nothing about it. */
  none: number;
  /** Every value they give, the most frequent first. */
  values: KnowledgeFieldCount[];
}
