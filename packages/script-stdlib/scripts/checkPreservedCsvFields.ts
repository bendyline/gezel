import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { csvShape, gateResult, parseCsv } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkPreservedCsvFields',
  kind: 'gate',
  description: 'Keep selected fields together with their original identifiers during CSV cleanup.',
  inputs: {
    sourceFile: { type: 'string', description: 'Original CSV in the workspace.' },
    file: { type: 'string', required: true, description: 'Cleaned CSV in the workspace.' },
    columns: {
      type: 'string',
      description: 'Exact column names to preserve together, one per line.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction for the person cleaning the file.' },
  },
  requires: ['workspace.read'],
} as const);

async function combinations(file: string, columns: string[]) {
  const csv = await gezel.fs.read(file);
  const shape = csvShape(csv, { requiredColumns: columns });
  if (!shape.ok) throw new Error(`${file}: ${shape.detail}`);
  const indices = columns.map((c) => {
    const index = shape.headers.indexOf(c);
    if (shape.headers.lastIndexOf(c) !== index)
      throw new Error(`The header "${c}" is repeated in ${file}.`);
    return index;
  });
  const [, ...rows] = parseCsv(csv).filter((row) => row.some((value) => value.trim()));
  return new Set(rows.map((row) => JSON.stringify(indices.map((index) => row[index]))));
}

async function check(): Promise<string | null> {
  const columns = String(gezel.input.columns ?? '')
    .split(/\r?\n/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (!columns.length) return null;
  const source = String(gezel.input.sourceFile ?? '').trim();
  if (!source) return 'Choose the original CSV for the protected columns.';
  const original = await combinations(source, columns);
  const cleaned = await combinations(String(gezel.input.file), columns);
  for (const tuple of cleaned) {
    if (!original.delete(tuple))
      return `The cleaned CSV changed or introduced values in ${columns.join(', ')}: ${tuple}. Restore the fields from the same original row.`;
  }
  if (original.size)
    return `The cleaned CSV dropped values in ${columns.join(', ')}: ${original.values().next().value}. Restore the missing source row.`;
  return null;
}

try {
  const problem = await check();
  gezel.output(gateResult(!problem, problem ?? 'The selected column combinations are preserved.'));
} catch (error) {
  gezel.output(gateResult(false, error instanceof Error ? error.message : String(error)));
}
