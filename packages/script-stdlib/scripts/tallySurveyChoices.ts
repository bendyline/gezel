import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { csvShape, parseCsv } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'tallySurveyChoices',
  kind: 'action',
  description: 'Count responses to a single-choice CSV question and record its actual denominator.',
  inputs: {
    responseFile: {
      type: 'string',
      description: 'Workspace CSV with one respondent per nonempty row.',
    },
    choiceColumn: { type: 'string', description: 'The exact single-choice question column.' },
    tallyFile: {
      type: 'string',
      required: true,
      description: 'Drawer file shared with the analyst and writer.',
    },
  },
  outputs: {
    ok: { type: 'boolean', description: 'True when the script finished; failures throw.' },
    written: { type: 'boolean', description: 'True when a tally was written.' },
    respondents: {
      type: 'number',
      description: 'Nonempty response rows counted (0 when no question was chosen).',
    },
  },
  requires: ['workspace.read', 'artifacts.write'],
} as const);

const source = String(gezel.input.responseFile ?? '').trim();
const question = String(gezel.input.choiceColumn ?? '').trim();
let respondents = 0;
if (source || question) {
  if (!source || !question)
    throw new Error(
      'Choose both the survey CSV and its single-choice column, or leave both empty.',
    );
  const csv = await gezel.fs.read(source);
  const shape = csvShape(csv, { requiredColumns: [question] });
  if (!shape.ok) throw new Error(`${source}: ${shape.detail}`);
  if (shape.headers.filter((h) => h === question).length !== 1)
    throw new Error(`The header repeats "${question}". Give the question a unique column name.`);
  const [, ...responses] = parseCsv(csv).filter((row) => row.some((cell) => cell.trim()));
  const column = shape.headers.indexOf(question);
  const counts = new Map<string, number>();
  let unanswered = 0;
  for (const response of responses) {
    const answer = response[column]!.trim();
    if (answer) counts.set(answer, (counts.get(answer) ?? 0) + 1);
    else unanswered++;
  }
  const tally = {
    source,
    question,
    respondents: responses.length,
    answered: responses.length - unanswered,
    unanswered,
    choices: Array.from(counts, ([answer, count]) => ({ answer, count })),
  };
  await gezel.artifacts.write(String(gezel.input.tallyFile), `${JSON.stringify(tally, null, 2)}\n`);
  respondents = tally.respondents;
}
gezel.output({ ok: true, written: Boolean(source), respondents });
