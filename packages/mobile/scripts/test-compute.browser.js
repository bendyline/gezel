import { createMobileCompute } from '/src/compute.ts';

/** `calculate` and `run_sql` on the real Web Worker, from a gezel's call to its result. */
export async function testCompute({ store, leadId, executePortableTool, check }) {
  const compute = createMobileCompute();
  const project = await store.createProject({ name: 'Figures' });
  await store.addGezelToProject(project.id, leadId);
  const session = await store.createSession({
    gezelId: leadId,
    projectId: project.id,
    providerName: 'llama-cpp',
  });
  const call = async (name, input, signal) => {
    try {
      const actions = { compute, ...(signal ? { signal } : {}) };
      return await executePortableTool(store, session, name, input, actions);
    } catch (error) {
      return { ok: false, error: error.message };
    }
  };
  const equal = (actual, expected, label) =>
    check(actual === expected, `${label}: ${JSON.stringify(actual)}`);
  const write = (path, text) => store.writeFile('workspace', project.id, path, text);
  await write('ledger/oct.csv', 'payee,amount\nMill Lane,1200.10\nHarbor Street,1156.89\n');
  await write('src/rules.ts', 'export const limit: number = 40;');
  await write(
    'src/desk.ts',
    "import { limit } from './rules.ts';\nexport interface Ticket { cost: number }\nexport const over = (t: Ticket): boolean => t.cost > limit;",
  );
  await write('db/schema.sql', 'CREATE TABLE sales (shop TEXT, cents INTEGER);');
  await write(
    'db/seed.sql',
    "INSERT INTO sales VALUES ('Mill', 250), ('Harbor', 175), ('Mill', 50);",
  );
  await write(
    'query.sql',
    'SELECT shop, sum(cents) AS cents FROM sales GROUP BY shop ORDER BY 2 DESC;',
  );

  const total = await call('calculate', {
    code: "readCsv('ledger/oct.csv').reduce((sum, row) => sum + row.amount, 0)",
  });
  equal(total.output, '2356.99', 'a CSV did not add up');
  equal(total.filesRead?.join(), 'ledger/oct.csv', 'the source file was not named');
  const typed = await call('calculate', {
    code: "import { over } from './src/desk.ts';\n[over({ cost: 41 }), over({ cost: 4 })]",
  });
  equal(typed.output ?? typed.error, '[true,false]', 'a TypeScript module did not run');
  const probe = await call('calculate', {
    code: '[typeof fetch, typeof Worker, typeof indexedDB, typeof postMessage].join()',
  });
  equal(probe.output, 'undefined,undefined,undefined,undefined', 'code reached the platform');

  const answer = await call('run_sql', { load: ['db/schema.sql', 'db/seed.sql', 'query.sql'] });
  check(
    answer.output?.includes('| Mill | 300 |\n| Harbor | 175 |\n2 rows'),
    `a query did not run: ${JSON.stringify(answer)}`,
  );
  for (const vfs of ['opfs', 'opfs-sahpool', 'kvvfs']) {
    const kept = await call('run_sql', {
      sql: `ATTACH 'file:kept?vfs=${vfs}' AS kept; CREATE TABLE kept.t (a)`,
    });
    check(kept.error?.includes('no such vfs'), `a query reached browser storage: ${vfs}`);
  }

  // Work that never ends must neither hold up the app nor outlive its turn.
  let ticks = 0;
  const ticker = setInterval(() => ticks++, 10);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const endless =
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';
  const stopped = await Promise.all([
    call('calculate', { code: 'for (;;) {}' }, controller.signal),
    call('run_sql', { sql: endless }, controller.signal),
  ]);
  clearInterval(ticker);
  check(ticks > 5, 'a calculation held up the app');
  check(
    stopped.every(({ error }) => error?.includes('cancelled')),
    `stopping the turn left work running: ${JSON.stringify(stopped)}`,
  );
  const greedy = await call('calculate', {
    code: "const a = []; for (;;) a.push('x'.repeat(1e5) + a.length)",
  });
  check(greedy.error?.includes('ran out of memory'), `memory was not bounded: ${greedy.error}`);
  const wide = await call('run_sql', {
    sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000000) SELECT count(*) FROM (SELECT DISTINCT i || 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' FROM n)",
  });
  check(
    wide.error?.includes('ran out of memory'),
    `a query's memory was not bounded: ${wide.error}`,
  );
  equal((await call('calculate', { code: '6 * 7' })).output, '42', 'the next call did not run');
  return 13;
}
