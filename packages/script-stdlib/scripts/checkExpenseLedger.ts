import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, parseCsv } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkExpenseLedger',
  kind: 'gate',
  description:
    'Reconcile a household ledger against the statement and the import guide it came with.',
  inputs: {
    file: { type: 'string', description: 'Workspace ledger, once written.' },
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Rules and source paths in the drawer.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Import or reconciliation issue to correct.' },
  },
  requires: ['workspace.read', 'artifacts.read'],
} as const);

function sourcePath(scope: string, name: string) {
  const line = scope
    .replace(/[*\x60]/g, '')
    .split(/\r?\n/)
    .find((s) =>
      s
        .replace(/^[\s>#-]+/, '')
        .toLowerCase()
        .startsWith(`${name}:`),
    );
  const value = line?.slice(line.indexOf(':') + 1).trim();
  // A source citation may carry a parenthetical explanation after the filename.
  return value?.replace(/(\.[a-z0-9]{1,10})\s+(?:\(|[—–]).*$/i, '$1');
}
async function verify(): Promise<string | null> {
  const scope = await gezel.artifacts.read(String(gezel.input.scopeFile));
  const statement = sourcePath(scope, 'source statement');
  const guidePath = sourcePath(scope, 'import instructions');
  if (!statement || !guidePath)
    return 'Add separate Source statement: and Import instructions: lines to the rules scope, naming each relative file or inline when no file was supplied.';
  const pasted = /^(?:inline|none)\b/i;
  const guide = pasted.test(guidePath) ? '' : await gezel.fs.read(guidePath).catch(() => null);
  if (guide === null)
    return `Correct the Import instructions path in the scope. Cannot open ${guidePath}`;
  const csv = /\.csv$/i.test(statement) ? await gezel.fs.read(statement).catch(() => null) : '';
  if (csv === null)
    return `Correct the Source statement path in the scope. Cannot open ${statement}`;
  if (!gezel.input.file) return null;
  // The household importer declares these two top-level fields. Different
  // import formats keep their own schema and go through the normal review.
  if (
    !['transactions', 'amount_cents', 'net_amount_cents'].every((field) =>
      new RegExp(`\\b${field}\\b`).test(guide),
    )
  )
    return null;
  let ledger: {
    transactions?: unknown;
    net_amount_cents?: unknown;
    summary?: { net_amount_cents?: unknown };
  } | null;
  try {
    ledger = JSON.parse(await gezel.fs.read(String(gezel.input.file)));
  } catch {
    return 'Write the ledger as valid JSON before requesting the import check.';
  }
  if (!Array.isArray(ledger?.transactions))
    return 'The import guide calls for a top-level transactions array. Correct the ledger structure.';
  const rows: Record<string, unknown>[] = ledger.transactions;
  if (!rows.every((row) => row !== null && typeof row === 'object'))
    return 'Write one transaction record per bank row.';
  if (rows.some((row) => !Number.isSafeInteger(row.amount_cents)))
    return 'Use the exact amount_cents field on each transaction with its original signed integer value. Keep the CSV header spelling.';
  const net = rows.reduce((sum, row) => sum + Number(row.amount_cents), 0);
  const nestedNet = /\bsummary\.net_amount_cents\b|"summary"\s*:\s*\{[^}]*"net_amount_cents"/.test(
    guide,
  );
  const reportedNet = nestedNet ? ledger.summary?.net_amount_cents : ledger.net_amount_cents;
  if (!Number.isSafeInteger(net) || reportedNet !== net)
    return `Put numeric net_amount_cents ${nestedNet ? 'inside summary' : 'at the top level beside transactions'}. Its signed sum must be ${net}.`;
  for (const row of rows) {
    if (/\bneeds_review\b/.test(guide) && typeof row.needs_review !== 'boolean')
      return 'Use a boolean needs_review on each transaction as required by the importer.';
    if (/\bcategory\b/.test(guide) && (typeof row.category !== 'string' || !row.category.trim()))
      return 'Supply a category from the household rules on every row.';
  }
  if (!/\.csv$/i.test(statement)) return null;
  const [header = [], ...body] = parseCsv(csv).filter((r) => r.some((v) => v.trim()));
  const id = header.indexOf('id');
  const amount = header.indexOf('amount_cents');
  const merchant = header.indexOf('merchant');
  if (id < 0 || amount < 0) return null;
  const source = new Map<string, string[]>();
  for (const row of body) {
    if (!row[id] || source.has(row[id]!))
      return 'The source has missing or repeated bank IDs. Clarify these before reconciling the ledger.';
    source.set(row[id]!, row);
  }
  for (const row of rows) {
    const key = String(row.id);
    const input = source.get(key);
    if (!input) return `Unexpected or duplicate bank ID ${key}. Keep each source ID exactly once.`;
    if (
      row.amount_cents !== Number(input[amount]) ||
      (merchant >= 0 && row.merchant !== input[merchant])
    )
      return `Restore the signed amount and merchant from the original bank row ${key}.`;
    source.delete(key);
  }
  return source.size ? `Missing bank transactions: ${[...source.keys()].join(', ')}` : null;
}
const problem = await verify();
gezel.output(gateResult(!problem, problem ?? 'Ledger and declared import checks passed.'));
