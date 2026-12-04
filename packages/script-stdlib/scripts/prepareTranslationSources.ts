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
  outputs: {
    ok: { type: 'boolean', description: 'True when the inventory was written; failures throw.' },
    file: { type: 'string', description: 'Drawer path of the inventory.' },
    sources: { type: 'number', description: 'Source documents listed.' },
    translated: {
      type: 'number',
      description: 'Sources that already have a translation in the chosen language.',
    },
  },
  requires: ['workspace.read', 'artifacts.write'],
} as const);

const file = String(gezel.input.file);
const sources = translationSourceInventory(await gezel.fs.listAll(), String(gezel.input.language));
await gezel.artifacts.write(file, `${JSON.stringify(sources, null, 2)}\n`);
gezel.output({
  ok: true,
  file,
  sources: sources.length,
  translated: sources.filter((entry) => entry.exists).length,
});
