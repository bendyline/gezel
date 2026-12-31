import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import loadSqlite from '@sqlite.org/sqlite-wasm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type SqlEngine, type SqlRequest, runSql, splitStatements, tableNameFor } from './sql.js';

let engine: SqlEngine;
beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  engine = (await loadSqlite()) as unknown as SqlEngine;
});

const SCHEMA = `-- the shop; and its orders
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE orders (customer_id INTEGER REFERENCES customers(id), total REAL);
CREATE TRIGGER note AFTER INSERT ON orders BEGIN SELECT 1; SELECT 2; END;`;
const SEED = `INSERT INTO customers VALUES (1, 'Foundry; east'), (2, 'Mill Lane');
INSERT INTO orders VALUES (1, 100.1), (1, 227.9), (2, 166.25);`;

const run = (request: Partial<SqlRequest>) => runSql(engine, { load: [], run: [], ...request });

function databaseFile(sql: string): Uint8Array {
  const db = new engine.oo1.DB(':memory:');
  try {
    db.exec(sql);
    const { sqlite3_js_db_export } = engine.capi as unknown as {
      sqlite3_js_db_export(from: typeof db): Uint8Array;
    };
    return sqlite3_js_db_export(db);
  } finally {
    db.close();
  }
}

describe('runSql', () => {
  it('builds the database from the project scripts and answers the query file', () => {
    const result = run({
      load: [
        { path: 'db/schema.sql', text: SCHEMA },
        { path: 'db/seed.sql', text: SEED },
      ],
      run: [
        {
          path: 'query.sql',
          text: 'SELECT c.name, sum(o.total) AS spent FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY spent DESC;',
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.output).toBe(
      [
        'Tables loaded:',
        'customers (id, name): 2 rows',
        'orders (customer_id, total): 3 rows',
        '',
        '| name | spent |',
        '| --- | --- |',
        '| Foundry; east | 328 |',
        '| Mill Lane | 166.25 |',
        '2 rows',
      ].join('\n'),
    );
  });

  it('loads data files as tables that compare numbers as numbers', () => {
    const result = run({
      load: [
        { path: 'data/2026 sales.csv', text: 'region,Net Amount\nNorth,9\nSouth,10.5\nNorth,\n' },
        { path: 'regions.json', text: '[{"region":"North","open":true},{"region":"South"}]' },
      ],
      run: [
        {
          text: `SELECT region, "Net Amount" AS net FROM t_2026_sales WHERE net > 9.5;
            SELECT count(*) AS n FROM regions WHERE open = 1`,
        },
      ],
    });
    expect(result.output).toContain('t_2026_sales (region, Net Amount): 3 rows');
    expect(result.output).toContain('| South | 10.5 |\n1 row');
    expect(result.output).toContain('| n |\n| --- |\n| 1 |');
  });

  it('names the file and line a statement failed on', () => {
    const result = run({
      load: [{ path: 'schema.sql', text: SCHEMA }],
      run: [{ path: 'query.sql', text: '-- totals\nSELECT 1;\n\nSELECT missing FROM orders;' }],
    });
    expect(result).toMatchObject({
      ok: false,
      error: 'query.sql line 4: no such column: missing',
    });
    expect(result.output).toContain('| 1 |');
    expect(run({ run: [{ text: 'SELECT date_trunc(1)' }] }).error).toContain('This is SQLite');
  });

  it('reports an empty result and a change as such', () => {
    const result = run({
      run: [
        { text: 'CREATE TABLE a (x); INSERT INTO a VALUES (1), (2); SELECT x FROM a WHERE x > 5' },
      ],
    });
    expect(result.output).toBe('2 rows changed\n\n| x |\n| --- |\n0 rows');
  });

  it('cannot open a file on the machine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gezel-sql-'));
    try {
      const secret = join(dir, 'secret.db');
      const contents = databaseFile("CREATE TABLE t (v); INSERT INTO t VALUES ('private')");
      writeFileSync(secret, contents);
      const outside = join(dir, 'escape.db');
      for (const text of [
        `ATTACH '${secret}' AS s; SELECT v FROM s.t`,
        `SELECT readfile('${secret}')`,
      ]) {
        const result = run({ run: [{ text }] });
        expect(result.ok, text).toBe(false);
        expect(result.output, text).not.toContain('private');
      }
      // These can succeed on Windows, where a path with no forward slash is a
      // plain file name in the build's own memory. The disk is what counts.
      for (const text of [
        `ATTACH '${secret}' AS s; CREATE TABLE s.added (x)`,
        `ATTACH '${outside}' AS e; CREATE TABLE e.t (x)`,
        `VACUUM INTO '${outside}'`,
      ]) {
        run({ run: [{ text }] });
      }
      expect(readdirSync(dir)).toEqual(['secret.db']);
      expect(readFileSync(secret).equals(contents)).toBe(true);
      // The build has a virtual /tmp of its own; the machine's stays untouched.
      const virtual = `/tmp/gezel-sql-${process.pid}-${Date.now()}.db`;
      run({ run: [{ text: `VACUUM INTO '${virtual}'` }] });
      expect(existsSync(virtual)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runSql limits', () => {
  it('leaves only file systems that end with the worker', () => {
    const { capi } = engine;
    run({ run: [{ text: 'SELECT 1' }] });
    expect(capi.sqlite3_js_vfs_list().sort()).toEqual([
      'memdb',
      'unix',
      'unix-dotfile',
      'unix-excl',
      'unix-none',
    ]);
    const kept = run({ run: [{ text: "ATTACH 'file:x?vfs=kvvfs' AS k; CREATE TABLE k.t (a)" }] });
    expect(kept.error).toContain('no such vfs: kvvfs');
  });

  it('counts every row and shows the first of them', () => {
    const numbers =
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)';
    const { output } = run({ run: [{ text: `${numbers} SELECT i FROM n` }] });
    expect(output).toContain('| 200 |\n… 800 more rows\n1000 rows');
    const wide = run({ run: [{ text: `${numbers} SELECT hex(zeroblob(100000)) AS h FROM n` }] });
    expect(wide.output.length).toBeLessThan(25_000);
  });

  it('stops a query that needs too much memory, whatever the query asks for', async () => {
    // The limit belongs to the whole module, and only ever goes down.
    vi.resetModules();
    const { default: load } = await import('@sqlite.org/sqlite-wasm');
    const own = (await load()) as unknown as SqlEngine;
    const greedy = `PRAGMA hard_heap_limit = 900000000;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000000)
      SELECT count(*) FROM (SELECT DISTINCT i || 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' FROM n)`;
    const result = runSql(
      own,
      { load: [], run: [{ text: greedy }] },
      { memoryBytes: 8 * 1024 * 1024 },
    );
    expect(result.error).toContain('ran out of memory');
  });
});

describe('splitStatements', () => {
  it('ends a statement where SQLite does', () => {
    expect(splitStatements(engine, SCHEMA).map(({ line }) => line)).toEqual([2, 3, 4]);
    expect(splitStatements(engine, "SELECT ';'; ;\n/* a; b */ SELECT 2")).toEqual([
      { sql: "SELECT ';';", line: 1 },
      { sql: 'SELECT 2', line: 2 },
    ]);
  });
});

it('names a table after its file', () => {
  expect(tableNameFor('data/2026 sales.csv')).toBe('t_2026_sales');
  expect(tableNameFor('ledger-oct.tsv')).toBe('ledger_oct');
});
