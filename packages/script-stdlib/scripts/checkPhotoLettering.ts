import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkPhotoLettering',
  kind: 'gate',
  description: 'Carry the lettering used to select photos into their final handoff.',
  inputs: {
    criteriaFile: {
      type: 'string',
      required: true,
      description: 'Scoring criteria in the drawer.',
    },
    scoresFile: { type: 'string', required: true, description: 'Scored photos in the drawer.' },
    reportFile: { type: 'string', description: 'Final photo selection in the drawer.' },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction for the selection.' },
  },
  requires: ['artifacts.read'],
} as const);

const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
async function verify() {
  const criteria = await gezel.artifacts.read(String(gezel.input.criteriaFile));
  if (
    !/^\s*(?:[-*]\s+)?(?:\*\*)?Read lettering(?:\*\*)?:(?:\*\*)?\s*(?:yes|required)\b/im.test(
      criteria,
    )
  )
    return '';
  const scores = JSON.parse(await gezel.artifacts.read(String(gezel.input.scoresFile)));
  if (!Array.isArray(scores) || !scores.length) return 'Save a row per considered photograph.';
  const report = gezel.input.reportFile
    ? await gezel.artifacts.read(String(gezel.input.reportFile))
    : undefined;
  const normalized = report === undefined ? undefined : ' ' + normalize(report) + ' ';
  for (const row of scores) {
    if (
      !row ||
      typeof row.file !== 'string' ||
      typeof row.visibleText !== 'string' ||
      !row.visibleText.trim()
    )
      return 'For each selected original, record the readable lettering under visibleText or mark it illegible.';
    const illegible = /^(?:\[?illegible\]?|\[?unreadable\]?|no readable text)$/i.test(
      row.visibleText.trim(),
    );
    if (row.decision === 'keep' && illegible)
      return 'Move the unreadable photograph to review or reject: ' + row.file;
    if (row.decision !== 'keep' || !normalized) continue;
    for (const line of row.visibleText.split(/\r?\n/)) {
      const words = normalize(line);
      if (words && !normalized.includes(' ' + words + ' '))
        return 'Include the readable wording for ' + row.file + ' in the handoff: ' + line;
    }
  }
  return '';
}
const issue = await verify();
gezel.output(gateResult(!issue, issue || 'The required photo readings were preserved.'));
