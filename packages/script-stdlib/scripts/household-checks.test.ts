import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => {
  const files = new Map<string, string>();
  const artifacts = new Map<string, string>();
  const read = (store: Map<string, string>) => async (path: string) => {
    const text = store.get(path);
    if (text === undefined) throw new Error(`Missing ${path}`);
    return text;
  };
  return {
    files,
    artifacts,
    gezel: {
      input: { file: '', scopeFile: 'scope.md', analysisFile: 'analysis.md' },
      fs: { read: read(files) },
      artifacts: { read: read(artifacts) },
      output: vi.fn(),
    },
  };
});
vi.mock('@bendyline/gezel-sdk', () => ({
  defineScript: (meta: unknown) => meta,
  gezel: host.gezel,
}));

beforeEach(() => {
  host.files.clear();
  host.artifacts.clear();
  host.gezel.output.mockClear();
});

async function grade(name: 'expense' | 'calendar' | 'resume' | 'subscriptions') {
  vi.resetModules();
  if (name === 'expense') await import('./checkExpenseLedger.js');
  else if (name === 'calendar') await import('./checkCalendarLabels.js');
  else if (name === 'subscriptions') await import('./checkSubscriptionTotals.js');
  else await import('./checkResumeIdentity.js');
  return host.gezel.output.mock.lastCall?.[0]?.decision;
}

it('supplies the subscription arithmetic and checks the reported totals in each currency', async () => {
  host.gezel.input.file = 'report.md';
  const bills = [
    '| Service | Currency | Charge | Bills per year | Decision |',
    '|---|---|---|---|---|',
    '| Music | USD | $9 | 12 | Keep |',
    '| Maps | USD | $84 | 1 | Cancel |',
    '| Journal | EUR | 10.01 | 4 | Review |',
    '| Calls | KWD | 1.005 | 12 | Cancel |',
  ].join('\n');
  const totals = [
    '| Currency | Monthly total | Annual total | Monthly savings | Annual savings |',
    '|---|---|---|---|---|',
    '| USD | 16 | 192 | 7 | 84 |',
    '| EUR | 3.34 | 40.04 | 0 | 0 |',
    '| KWD | 1.005 | 12.06 | 1.005 | 12.06 |',
  ].join('\n');
  host.artifacts.set('analysis.md', bills);
  const check = async (text: string) => {
    host.artifacts.set('report.md', text);
    return grade('subscriptions');
  };
  expect(await check('Could not be verified')).toBe('reject');
  expect(host.gezel.output.mock.lastCall?.[0]?.message).toContain(
    '| USD | 16.00 | 192.00 | 7.00 | 84.00 |',
  );
  expect(await check(totals)).toBe('approve');
  const annotated = totals
    .replace(/(Monthly total|Annual total)/g, '$1 (Calculated)')
    .replace(/(Monthly savings|Annual savings)/g, '$1 (Derived)');
  expect(await check(annotated)).toBe('approve');
  expect(await check(annotated.replace('16 | 192', '192 | 16'))).toBe('reject');
  for (const incorrect of [
    totals.replace('| 7 |', '| 84 |'),
    totals.replace('EUR', 'USD'),
    totals.replace('3.34', '3.33'),
  ]) {
    expect(await check(incorrect)).toBe('reject');
  }
  host.artifacts.set('analysis.md', bills.replace('$84', 'unknown'));
  expect(await check(totals)).toBe('reject');
  host.artifacts.set('analysis.md', 'No confirmed recurring charges.');
  expect(await check('No confirmed recurring charges.')).toBe('approve');
  expect(await check(`No confirmed recurring charges.\n\n${totals}`)).toBe('reject');
  host.artifacts.delete('analysis.md');
  expect(await check(totals)).toBe('reject');
});

it('preserves the chosen résumé identity and omits contacts the applicant withheld', async () => {
  host.gezel.input.file = 'resume.html';
  host.artifacts.set(
    'scope.md',
    '**Name to publish:** Martín Vega\nEmail to publish: m_vega@example.test\nPhone to publish: omit',
  );
  const check = async (html: string) => {
    host.files.set('resume.html', html);
    return grade('resume');
  };
  const right = '<h1>Martín Vega</h1><p>m_vega@example.test</p><p>2018–2023</p>';
  expect(await check(right)).toBe('approve');
  for (const wrong of [
    right.replace('Martín Vega', '[Candidate Name]'),
    right.replace('m_vega', 'someone'),
    right.replace('</h1>', '</h1>(555) 012-3456'),
    '<title>Martín Vega</title><h1>Applicant</h1><p>m_vega@example.test</p>',
  ])
    expect(await check(wrong)).toBe('reject');
  host.artifacts.set(
    'scope.md',
    'Name to publish: Anonymous\nEmail to publish: omit m_vega@example.test\nPhone to publish: omit',
  );
  expect(await check('<h1>Experience</h1>')).toBe('approve');
  expect(await check(right)).toBe('reject');
  host.artifacts.set(
    'scope.md',
    'Name to publish: Martín Vega\nEmail to publish: none\nPhone to publish: (415) 555-1234',
  );
  expect(await check('<h1>Martín Vega</h1><p>415-555-1234</p>')).toBe('approve');
});

it('checks both the source spelling and the reconciliation before delivering a ledger', async () => {
  host.gezel.input.file = 'ledger.json';
  host.artifacts.set(
    'scope.md',
    'Source statement: March bank.csv\nImport instructions: guide.md (household mappings)',
  );
  host.files.set(
    'guide.md',
    'transactions, amount_cents, category, needs_review and net_amount_cents',
  );
  host.files.set('March bank.csv', 'id,amount_cents,merchant\nr,900,"A, B"\ns,-300,"A, B"');
  const transactions = [
    { id: 's', amount_cents: -300, merchant: 'A, B', category: 'Food', needs_review: false },
    { id: 'r', amount_cents: 900, merchant: 'A, B', category: 'Food', needs_review: false },
  ];
  const check = async (doc: unknown) => {
    host.files.set('ledger.json', JSON.stringify(doc));
    return grade('expense');
  };
  expect(await check({ transactions, net_amount_cents: 600 })).toBe('approve');
  expect(await check({ transactions, summary: { net_amount_cents: 600 } })).toBe('reject');
  expect(await check({ transactions: transactions.slice(1), net_amount_cents: 900 })).toBe(
    'reject',
  );
  expect(
    await check({ transactions: [...transactions, transactions[0]], net_amount_cents: 300 }),
  ).toBe('reject');
  expect(
    await check({
      transactions: transactions.map((row) => ({
        ...row,
        amount_cents: Math.abs(row.amount_cents),
      })),
      net_amount_cents: 1200,
    }),
  ).toBe('reject');
  expect(
    await check({
      transactions: transactions.map(({ amount_cents, ...row }) => ({
        ...row,
        signed_amount_cents: amount_cents,
      })),
      net_amount_cents: 600,
    }),
  ).toBe('reject');
  host.files.set('guide.md', 'Use transactions, amount_cents and summary.net_amount_cents.');
  expect(await check({ transactions, summary: { net_amount_cents: 600 } })).toBe('approve');
  host.gezel.input.file = '';
  host.files.delete('guide.md');
  expect(await grade('expense')).toBe('reject');
});

it('checks dated weekdays across a year boundary and accepts a requested weekday on its own', async () => {
  host.gezel.input.file = 'report.md';
  host.artifacts.set('scope.md', '**Reference date:** 2026-12-31');
  const check = async (text: string) => {
    host.artifacts.set('report.md', text);
    return grade('calendar');
  };
  expect(await check('Saturday: wash the laundry screen')).toBe('approve');
  expect(await check('Saturday, January 2: wash the laundry screen')).toBe('approve');
  expect(await check('January 2 (Friday): wash the laundry screen')).toBe('reject');
  expect(await check('Sunday, February 30, 2026')).toBe('reject');
  host.artifacts.set('scope.md', 'Plan for the weekend.');
  expect(await check('Saturday, January 2')).toBe('reject');
  expect(await check('2027-01-02 (Saturday)')).toBe('approve');
});
