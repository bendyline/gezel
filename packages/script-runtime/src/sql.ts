/**
 * Run SQL against a throwaway SQLite database built from a project's files.
 *
 * The database lives in memory and is gone when the call ends. The
 * WebAssembly build has no path to the machine's files: ATTACH and VACUUM INTO
 * see only the module's own file system, which is memory too, and there is no
 * readfile() or load_extension(). A browser adds storage that outlives the
 * page, so `keepInMemory` takes that away. The SQL then needs no filtering, and
 * the only data in reach is what the host loaded.
 *
 * Typed structurally, as in @bendyline/gezel-retrieval: the host passes in the
 * sqlite-wasm module it loaded.
 */
import {
  type CellValue,
  type TabularData,
  clippedCell,
  markdownTable,
  readDelimited,
  readJsonRecords,
} from './tabular.js';

interface SqlStatement {
  readonly columnCount: number;
  bind(values: readonly CellValue[]): unknown;
  step(): boolean;
  get(target: unknown[]): unknown[];
  getColumnNames(): string[];
  reset(): unknown;
  finalize(): unknown;
}

interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): unknown;
  changes(): number | bigint;
  close(): unknown;
}

export interface SqlEngine {
  readonly oo1: { readonly DB: new (filename: string) => SqlDatabase };
  readonly capi: {
    sqlite3_complete(sql: string): number;
    sqlite3_js_vfs_list(): string[];
    sqlite3_vfs_find(name: string): number;
    sqlite3_vfs_unregister(vfs: number): number;
  };
}

export interface SqlRequest {
  /** Files to build the database from, in order: .sql scripts, and data files as tables. */
  load: ReadonlyArray<{ path: string; text: string }>;
  /** Statements to run and show, in order. */
  run: ReadonlyArray<{ path?: string; text: string }>;
}

export interface SqlResult {
  ok: boolean;
  output: string;
  error?: string;
  notes: string[];
}

export interface SqlLimits {
  /** What the database and a running query may hold, together. */
  memoryBytes?: number;
}

export const SQL_MAX_OUTPUT_CHARS = 20_000;
const SQL_MEMORY_BYTES = 512 * 1024 * 1024;
const MAX_ROWS_READ = 50_000;
const MAX_ROWS_SHOWN = 200;
const MAX_TABLES_LISTED = 20;

/** File systems that end with the worker. Browser builds also register ones that do not. */
const MEMORY_FILE_SYSTEM = /^(?:unix(?:-\w+)?|memdb)$/;

function keepInMemory({ capi }: SqlEngine): void {
  for (const name of capi.sqlite3_js_vfs_list()) {
    if (!MEMORY_FILE_SYSTEM.test(name)) capi.sqlite3_vfs_unregister(capi.sqlite3_vfs_find(name));
  }
}

interface Statement {
  sql: string;
  line: number;
}

/**
 * Cut a script into statements. SQLite's own completeness test decides where
 * one ends, so a semicolon in a string, a comment or a trigger body does not.
 */
export function splitStatements(engine: Pick<SqlEngine, 'capi'>, script: string): Statement[] {
  const out: Statement[] = [];
  let start = 0;
  let line = 1;
  const push = (end: number) => {
    const text = script.slice(start, end);
    const lead = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/.exec(text)?.[0] ?? '';
    const sql = text.slice(lead.length).trim();
    if (sql && sql !== ';') out.push({ sql, line: line + newlines(lead) });
    line += newlines(text);
    start = end;
  };
  for (let at = script.indexOf(';'); at !== -1; at = script.indexOf(';', at + 1)) {
    if (engine.capi.sqlite3_complete(script.slice(start, at + 1))) push(at + 1);
  }
  push(script.length);
  return out;
}

function newlines(text: string): number {
  return text.split('\n').length - 1;
}

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** `data/2026 sales.csv` becomes the table `t_2026_sales`. */
export function tableNameFor(path: string): string {
  const base = (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');
  const name = base.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'data';
  return /^\d/.test(name) ? `t_${name}` : name;
}

function loadTable(db: SqlDatabase, path: string, data: TabularData): void {
  const table = quoted(tableNameFor(path));
  const columns = data.columns
    .map((column) => `${quoted(column.name)} ${column.numeric ? 'NUMERIC' : 'TEXT'}`)
    .join(', ');
  db.exec(`CREATE TABLE ${table} (${columns})`);
  if (data.rows.length === 0) return;
  const insert = db.prepare(
    `INSERT INTO ${table} VALUES (${data.columns.map(() => '?').join(', ')})`,
  );
  try {
    db.exec('BEGIN');
    for (const row of data.rows) {
      insert.bind(row);
      insert.step();
      insert.reset();
    }
    db.exec('COMMIT');
  } finally {
    insert.finalize();
  }
}

function sqlMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const message = text.replace(/^SQLITE_\w+: sqlite3 result code \d+: /, '');
  if (/^out of memory/i.test(message)) {
    return 'The query ran out of memory. Work on fewer rows or columns at a time.';
  }
  return /no such function/i.test(message)
    ? `${message}. This is SQLite, which lacks some functions other databases have.`
    : message;
}

class StatementError extends Error {}

function readRows(db: SqlDatabase, statement: Statement, where: string): string {
  let prepared: SqlStatement | undefined;
  try {
    prepared = db.prepare(statement.sql);
    if (prepared.columnCount === 0) {
      prepared.step();
      if (!/^\s*(?:insert|update|delete|replace)\b/i.test(statement.sql)) return '';
      const changed = Number(db.changes());
      return `${changed} ${changed === 1 ? 'row' : 'rows'} changed`;
    }
    const names = prepared.getColumnNames();
    const shown: string[][] = [];
    let rows = 0;
    for (; rows < MAX_ROWS_READ && prepared.step(); rows++) {
      if (rows < MAX_ROWS_SHOWN) shown.push(prepared.get([]).map(clippedCell));
    }
    const count = `${rows}${rows === MAX_ROWS_READ ? ' or more' : ''} ${rows === 1 ? 'row' : 'rows'}`;
    return `${markdownTable(names, shown, rows)}\n${count}`;
  } catch (error) {
    throw new StatementError(`${where} line ${statement.line}: ${sqlMessage(error)}`);
  } finally {
    prepared?.finalize();
  }
}

/** What the database holds after loading, so a query can be written against it. */
function describeTables(db: SqlDatabase): string {
  const all = (sql: string): unknown[][] => {
    const statement = db.prepare(sql);
    const rows: unknown[][] = [];
    try {
      while (statement.step()) rows.push(statement.get([]));
    } finally {
      statement.finalize();
    }
    return rows;
  };
  const tables = all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
  ).map(([name]) => String(name));
  const shown = tables.slice(0, MAX_TABLES_LISTED).map((name) => {
    const columns = all(`SELECT name FROM pragma_table_info(${`'${name.replace(/'/g, "''")}'`})`);
    const count = all(`SELECT count(*) FROM ${quoted(name)}`)[0]?.[0];
    return `${name} (${columns.map(([column]) => column).join(', ')}): ${count} rows`;
  });
  if (tables.length > shown.length) shown.push(`… ${tables.length - shown.length} more tables`);
  return shown.join('\n');
}

export function runSql(engine: SqlEngine, request: SqlRequest, limits: SqlLimits = {}): SqlResult {
  keepInMemory(engine);
  const db = new engine.oo1.DB(':memory:');
  const parts: string[] = [];
  const notes: string[] = [];
  const result = (error?: string): SqlResult => {
    const text = parts.filter(Boolean).join('\n\n');
    const output =
      text.length > SQL_MAX_OUTPUT_CHARS
        ? `${text.slice(0, SQL_MAX_OUTPUT_CHARS)}\n… output cut: select fewer columns or rows, or add up in the query.`
        : text;
    return { ok: error === undefined, output, ...(error === undefined ? {} : { error }), notes };
  };
  try {
    // A statement can lower this limit and cannot raise it.
    db.exec(`PRAGMA hard_heap_limit = ${limits.memoryBytes ?? SQL_MEMORY_BYTES}`);
    for (const file of request.load) {
      if (/\.sql$/i.test(file.path)) {
        for (const statement of splitStatements(engine, file.text)) {
          readRows(db, statement, file.path);
        }
        continue;
      }
      try {
        const data = /\.json$/i.test(file.path)
          ? readJsonRecords(file.path, file.text)
          : readDelimited(file.path, file.text);
        loadTable(db, file.path, data);
        notes.push(...data.notes);
      } catch (error) {
        throw new StatementError(`${file.path}: ${sqlMessage(error)}`);
      }
    }
    if (request.load.length > 0) parts.push(`Tables loaded:\n${describeTables(db)}`);
    for (const script of request.run) {
      for (const statement of splitStatements(engine, script.text)) {
        parts.push(readRows(db, statement, script.path ?? 'sql'));
      }
    }
    return result();
  } catch (error) {
    if (error instanceof StatementError) return result(error.message);
    throw error;
  } finally {
    db.close();
  }
}
