import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, parseMarkdownTable } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkSubscriptionTotals',
  kind: 'gate',
  description:
    'Reconcile recurring bills and possible cancellation savings separately for each currency.',
  inputs: {
    analysisFile: {
      type: 'string',
      required: true,
      description: 'Billing table in the task drawer.',
    },
    file: {
      type: 'string',
      required: true,
      description: 'Analysis or final household report to check.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction with calculated totals when available.' },
  },
  requires: ['artifacts.read'],
} as const);

const billColumns = ['Service', 'Currency', 'Charge', 'Bills per year', 'Decision'];
const totalColumns = [
  'Currency',
  'Monthly total',
  'Annual total',
  'Monthly savings',
  'Annual savings',
];
const clean = (s: string) =>
  s
    .trim()
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim();

function rowsWithColumns(text: string, columns: string[]): string[][] | undefined {
  for (const block of text.match(/(?:^[^\n]*\|[^\n]*(?:\n|$))+/gm) ?? []) {
    const table = parseMarkdownTable(block);
    if (!table) continue;
    const headers = table.headers.map((v) =>
      clean(v)
        .toLowerCase()
        .replace(/\s*\((?:calculated|computed|derived)\)$/, ''),
    );
    const indexes = columns.map((c) => headers.indexOf(c.toLowerCase()));
    if (indexes.every((n) => n >= 0)) {
      return table.rows.map((row) => indexes.map((index) => clean(row[index] ?? '')));
    }
  }
  return undefined;
}

function minorUnits(value: string, currency: string, scale: number): number | undefined {
  const amount = value.replace(new RegExp(`^${currency}\\s*`, 'i'), '').replace(/^\p{Sc}\s*/u, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)) return undefined;
  const [whole = '', fraction = ''] = amount.replaceAll(',', '').split('.');
  if (fraction.slice(scale).replaceAll('0', '')) return undefined;
  const n = Number(whole + fraction.slice(0, scale).padEnd(scale, '0'));
  return Number.isSafeInteger(n) ? n : undefined;
}

async function reconcile(): Promise<string | undefined> {
  const analysis = await gezel.artifacts.read(String(gezel.input.analysisFile)).catch(() => null);
  if (analysis === null)
    return 'Restore the billing analysis in the task drawer before checking the report.';
  const output =
    gezel.input.file === gezel.input.analysisFile
      ? analysis
      : await gezel.artifacts.read(String(gezel.input.file)).catch(() => null);
  if (output === null)
    return 'Write the household report to its task drawer path and submit it again.';
  const bills = rowsWithColumns(analysis, billColumns);
  if (!bills?.length) {
    if (
      /^\s*No confirmed recurring charges[.!]?\s*$/im.test(analysis) &&
      /^\s*No confirmed recurring charges[.!]?\s*$/im.test(output)
    ) {
      const inconsistent = rowsWithColumns(output, totalColumns)?.some(([code, ...values]) => {
        const currency = code?.toUpperCase() ?? '';
        return !/^[A-Z]{3}$/.test(currency) || values.some((v) => minorUnits(v, currency, 4) !== 0);
      });
      if (inconsistent) {
        return 'The analysis confirms no recurring charges. Report zero confirmed spend and explain unresolved charges separately.';
      }
      return;
    }
    return `List confirmed recurring charges in a table with columns ${billColumns.join(' | ')}. If none can be confirmed, state “No confirmed recurring charges” in the analysis and report. Explain unpriced or uncertain charges separately.`;
  }
  const totals = new Map<string, { scale: number; annual: number; savings: number }>();
  for (const [service, code, charge, frequency, choice] of bills) {
    const currency = code?.toUpperCase() ?? '';
    if (!service || !/^[A-Z]{3}$/.test(currency))
      return 'Each confirmed service needs its name and the currency code from the source. Keep ambiguous currencies separate among the unresolved charges.';
    // Keep source precision through aggregation. Monthly equivalents are estimates
    // so show cents, or finer units when the statement uses them.
    const precision = Math.max(2, (charge?.split('.')[1] ?? '').replace(/0+$/, '').length);
    const amount = minorUnits(charge ?? '', currency, 4);
    const cycles = Number(frequency);
    if (
      amount === undefined ||
      !Number.isFinite(cycles) ||
      cycles <= 0 ||
      !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(frequency ?? '')
    ) {
      return `For ${service}, give the numeric charge per bill and the number of bills in a year. Separate subscriptions with unknown pricing or cadence so the report can explain them.`;
    }
    if (!/^(?:keep|review|cancel)$/i.test(choice ?? ''))
      return `Choose keep, review, or cancel for ${service}; explain the recommendation beside it.`;
    const total = totals.get(currency) ?? { scale: precision, annual: 0, savings: 0 };
    total.scale = Math.max(total.scale, precision);
    total.annual += amount * cycles;
    if (choice?.toLowerCase() === 'cancel') total.savings += amount * cycles;
    if (!Number.isSafeInteger(Math.ceil(total.annual)))
      return `Check the charge and billing frequency for ${service}. The amount exceeds the supported range.`;
    totals.set(currency, total);
  }
  const reported = rowsWithColumns(output, totalColumns);
  const expectedRows = [];
  let correct = reported?.length === totals.size;
  for (const [currency, { scale, annual, savings }] of totals) {
    const expected = [annual / 12, annual, savings / 12, savings].map((n) =>
      Math.round(n / 10 ** (4 - scale)),
    );
    const row = reported?.find(([code]) => code?.toUpperCase() === currency);
    if (!row || expected.some((n, i) => minorUnits(row[i + 1] ?? '', currency, scale) !== n))
      correct = false;
    expectedRows.push(
      [currency, ...expected.map((n) => (n / 10 ** scale).toFixed(scale))].join(' | '),
    );
  }
  if (!correct)
    return `The known recurring charges give the following summary. Use the calculated numbers and keep any unpriced charges separate.\n| ${totalColumns.join(' | ')} |\n| --- | --- | --- | --- | --- |\n${expectedRows.map((r) => `| ${r} |`).join('\n')}`;
}

const issue = await reconcile();
gezel.output(
  gateResult(!issue, issue ?? 'Recurring spend and possible savings reconcile by currency.'),
);
