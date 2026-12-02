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
await gezel.artifacts.write(String(gezel.input.report), `${lines.join('\n')}\n`);
