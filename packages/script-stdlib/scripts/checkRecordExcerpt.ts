import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, valuesSubsetOf } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkRecordExcerpt',
  kind: 'gate',
  description:
    'Verify that the scope quotes the supplied workspace record before drafting from it.',
  inputs: {
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Scope note in the artifacts drawer.',
    },
    sourceFile: {
      type: 'string',
      required: true,
      description: 'Expected record in the workspace, when available.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject the scope.' },
    message: { type: 'string', description: 'Evidence found or the correction to make.' },
  },
  requires: ['workspace.read', 'artifacts.read'],
} as const);

const sourcePath = String(gezel.input.sourceFile);
const scope = await gezel.artifacts.read(String(gezel.input.scopeFile));
const excerpt =
  /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Record excerpt(?:\*\*)?:(?:\*\*)?[ \t]*(.+?)[ \t]*$/gim;
const passages = [...scope.matchAll(excerpt)].map((match) =>
  match[1]!
    .trim()
    .replace(/(?:\s*\[\d+\])+\s*$/, '')
    .replace(/\s*\[([^\]\n]+)\]$/, (citation, path: string) =>
      path === sourcePath ? '' : citation,
    )
    .trim()
    .replace(/^["“](.*)["”]$/, '$1')
    .trim(),
);
const available = (await gezel.fs.listAll()).includes(sourcePath);
const source = available ? await gezel.fs.read(sourcePath) : '';
// Compare JSON values as the owner reads them, including quotes and newlines
// escaped in the file. Keys such as "people" are not evidence of a family event.
const values: string[] = [];
const records: string[] = [];
if (source.trim() && /\.json$/i.test(sourcePath)) {
  JSON.parse(source, (_key, value: unknown) => {
    if (typeof value === 'number' || (typeof value === 'string' && value.trim()))
      values.push(String(value));
    // A quoted passage can span adjacent fields of an individual record.
    // Keep field names and boundaries so a year from another entry cannot pass.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const fields = Object.entries(value);
      if (
        fields.length &&
        fields.every(([, field]) => field === null || typeof field !== 'object')
      ) {
        records.push(fields.map(([key, field]) => `${key}: ${JSON.stringify(field)}`).join(', '));
      }
    }
    return value;
  });
} else if (source.trim()) {
  values.push(source);
}
if (!values.length) {
  gezel.output(
    gateResult(
      !passages.length,
      passages.length
        ? `No record text is available at ${sourcePath}. Remove the attributed excerpt or select the correct source file.`
        : 'No separate record is available. Use the sources supplied by the owner.',
    ),
  );
} else {
  const failed = passages
    .map((passage) =>
      valuesSubsetOf(
        passage,
        /,\s*[\w.-]+:\s*\S/.test(passage) ? [...values, ...records] : values,
        { pattern: '^(.+)$', flags: 'm', minMatches: 1 },
      ),
    )
    .find((result) => !result.ok);
  const verified = passages.length > 0 && !failed;
  gezel.output(
    gateResult(
      verified,
      verified
        ? `The excerpt can be found in ${sourcePath}.`
        : `Open ${sourcePath} with read_file. Add a line to the scope beginning “Record excerpt:” followed by an exact passage relevant to the chapter. ${failed?.detail ?? 'The scope has no excerpt yet.'}`,
    ),
  );
}
