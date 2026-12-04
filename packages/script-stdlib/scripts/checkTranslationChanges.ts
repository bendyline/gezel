import { defineScript, gezel } from '@bendyline/gezel-sdk';
import {
  gateResult,
  planTranslationChanges,
  workspaceFromGezel,
} from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkTranslationChanges',
  description: 'Verify source passages and existing translations before publishing a batch.',
  kind: 'gate',
  inputs: {
    file: {
      type: 'string',
      required: true,
      description: 'Proposed changes in the artifacts drawer.',
    },
    language: { type: 'string', required: true, description: 'Target language folder.' },
    protectedTerms: { type: 'string', description: 'Names to preserve literally, one per line.' },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction to make before publication.' },
  },
  requires: ['workspace.read', 'artifacts.read'],
} as const);

try {
  const batch = JSON.parse(await gezel.artifacts.read(String(gezel.input.file)));
  const changes = await planTranslationChanges(
    workspaceFromGezel(gezel),
    String(gezel.input.language),
    batch,
    String(gezel.input.protectedTerms ?? ''),
  );
  gezel.output(gateResult(true, `Checked ${changes.length} source files.`));
} catch (error) {
  gezel.output(gateResult(false, error instanceof Error ? error.message : String(error)));
}
