import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { translationSourceInventory } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'prepareTranslationSources',
  kind: 'action',
  description:
    'List source documents and show which already have a translation in the chosen language.',
  inputs: {
    language: { type: 'string', required: true, description: 'Target language folder.' },
    file: { type: 'string', required: true, description: 'Inventory file in the task drawer.' },
  },
  requires: ['workspace.read', 'artifacts.write'],
} as const);

const sources = translationSourceInventory(await gezel.fs.listAll(), String(gezel.input.language));
await gezel.artifacts.write(String(gezel.input.file), `${JSON.stringify(sources, null, 2)}\n`);
