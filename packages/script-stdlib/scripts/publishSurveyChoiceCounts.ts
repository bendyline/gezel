import { defineScript, gezel } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: 'publishSurveyChoiceCounts',
  kind: 'action',
  description: 'File the verified single-choice counts alongside the survey analysis.',
  inputs: {
    responseFile: { type: 'string', description: 'Selected workspace survey CSV.' },
    choiceColumn: { type: 'string', description: 'Selected single-choice question.' },
    tallyFile: {
      type: 'string',
      required: true,
      description: 'Counts prepared from the original responses.',
    },
    file: {
      type: 'string',
      required: true,
      description: 'Workspace results file prepared by the analyst.',
    },
  },
  requires: ['workspace.read', 'workspace.write', 'artifacts.read'],
} as const);

const source = String(gezel.input.responseFile ?? '').trim();
const question = String(gezel.input.choiceColumn ?? '').trim();
if (source || question) {
  const tally = JSON.parse(await gezel.artifacts.read(String(gezel.input.tallyFile)));
  if (
    !source ||
    !question ||
    tally?.source !== source ||
    tally?.question !== question ||
    !Array.isArray(tally.choices)
  )
    throw new Error(
      'Reopen the survey scope and count the selected CSV question before publishing.',
    );
  const file = String(gezel.input.file);
  const previous = await gezel.fs.read(file);
  const document = JSON.parse(previous);
  const results =
    document && typeof document === 'object' && !Array.isArray(document)
      ? document
      : { analysis: document };
  const { respondents, answered, unanswered, choices } = tally;
  Object.assign(results, { respondents, answered, unanswered, choices });
  const published = `${JSON.stringify(results, null, 2)}\n`;
  if (published !== previous) await gezel.fs.writeIfUnchanged(file, previous, published);
}
