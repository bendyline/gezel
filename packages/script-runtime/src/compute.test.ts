import { describe, expect, it } from 'vitest';
import { runCalculation, runSqlQuery } from './compute.js';

const readFile = async (path: string) => {
  if (path === 'ledger.csv') return 'amount\n1200.10\n1156.89\n';
  throw new Error(`${path} does not exist`);
};

describe('compute on a worker thread', () => {
  it('fetches the files a calculation asks for', async () => {
    const result = await runCalculation(
      "readCsv('ledger.csv').reduce((sum, row) => sum + row.amount, 0)",
      { readFile },
    );
    expect(result).toMatchObject({ ok: true, output: '2356.99', filesRead: ['ledger.csv'] });
    expect((await runCalculation("read('gone.csv')", { readFile })).error).toContain(
      'gone.csv does not exist',
    );
  });

  it('stops a calculation and a query that never end', async () => {
    const loop = await runCalculation('for (;;) {}', { readFile, limits: { timeoutMs: 300 } });
    expect(loop).toMatchObject({ ok: false });
    const endless =
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';
    const query = await runSqlQuery({ load: [], run: [{ text: endless }] }, { timeoutMs: 600 });
    expect(query).toMatchObject({ ok: false, error: expect.stringContaining('stopped after') });
  });

  it('ends when the caller cancels', async () => {
    const controller = new AbortController();
    const running = runCalculation('for (;;) {}', { readFile, signal: controller.signal });
    controller.abort();
    expect(await running).toMatchObject({ ok: false, error: 'It was cancelled.' });
  });

  it('answers a query', async () => {
    const result = await runSqlQuery({
      load: [{ path: 'ledger.csv', text: 'amount\n1200.10\n1156.89\n' }],
      run: [{ text: 'SELECT sum(amount) AS total FROM ledger' }],
    });
    expect(result.output).toContain('| 2356.99 |');
  });
});
