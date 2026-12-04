import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { planTranslationChanges, workspaceFromGezel } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'publishTranslationChanges',
  description: 'Apply reviewed translations and record the outcome for each source file.',
  kind: 'action',
  inputs: {
    file: {
      type: 'string',
      required: true,
      description: 'Reviewed translation changes in the drawer.',
    },
    language: { type: 'string', required: true, description: 'Target language folder.' },
    protectedTerms: { type: 'string', description: 'Names to preserve literally, one per line.' },
    report: { type: 'string', required: true, description: 'Run note in the drawer.' },
  },
  outputs: {
    ok: { type: 'boolean', description: 'True when the run note was written; failures throw.' },
    report: { type: 'string', description: 'Drawer path of the run note.' },
    created: { type: 'number', description: 'New translations written.' },
    updated: { type: 'number', description: 'Existing translations replaced.' },
    kept: { type: 'number', description: 'Translations left unchanged.' },
    skipped: { type: 'number', description: 'Sources skipped, each with its reason in the note.' },
  },
  requires: ['artifacts.read', 'artifacts.write', 'workspace.read', 'workspace.write'],
} as const);

const language = String(gezel.input.language);
const batch = JSON.parse(await gezel.artifacts.read(String(gezel.input.file)));
const changes = await planTranslationChanges(
  workspaceFromGezel(gezel),
  language,
  batch,
  String(gezel.input.protectedTerms ?? ''),
);
const lines = ['# Translation update', '', `Language: ${language}`, ''];
const labels = {
  create: 'New translation',
  update: 'Updated translation',
  keep: 'Kept unchanged',
  skip: 'Skipped',
};
for (const change of changes) {
  if (change.write)
    await gezel.fs.writeIfUnchanged(change.target, change.write.expected, change.write.content);
  lines.push(
    `- ${labels[change.action]}: ${change.source}${change.reason ? ` — ${change.reason}` : ''}`,
  );
}
if (!changes.length) lines.push('No source documents were available to translate.');
const report = String(gezel.input.report);
await gezel.artifacts.write(report, `${lines.join('\n')}\n`);
const count = (action: (typeof changes)[number]['action']) =>
  changes.filter((change) => change.action === action).length;
gezel.output({
  ok: true,
  report,
  created: count('create'),
  updated: count('update'),
  kept: count('keep'),
  skipped: count('skip'),
});
