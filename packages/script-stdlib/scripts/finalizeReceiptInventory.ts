import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { receiptFolderSources } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'finalizeReceiptInventory',
  kind: 'action',
  description: 'File the actual scan paths from a folder the owner selected in full.',
  inputs: {
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Approved receipt inventory in the drawer.',
    },
    selectedFolder: { type: 'string', description: 'Exact folder to include in full.' },
    selectedSurface: {
      type: 'string',
      description: 'Workspace or artifact drawer containing the folder.',
    },
  },
  outputs: {
    ok: { type: 'boolean', description: 'True when the script finished; failures throw.' },
    written: {
      type: 'boolean',
      description: 'True when the inventory was rewritten from the selected folder.',
    },
    sources: {
      type: 'number',
      description: 'Scan paths filed from the selected folder (0 when no folder was selected).',
    },
  },
  requires: ['artifacts.read', 'artifacts.write', 'workspace.read'],
} as const);

let sources = 0;
if (gezel.input.selectedFolder) {
  const file = String(gezel.input.scopeFile);
  const inventory = JSON.parse(await gezel.artifacts.read(file));
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory))
    throw new Error('The receipt handoff must be a JSON object.');
  inventory.sources = await receiptFolderSources(
    gezel,
    String(gezel.input.selectedFolder),
    String(gezel.input.selectedSurface ?? 'artifact'),
  );
  sources = inventory.sources.length;
  delete inventory.folders;
  await gezel.artifacts.write(file, `${JSON.stringify(inventory, null, 2)}\n`);
}
gezel.output({ ok: true, written: Boolean(gezel.input.selectedFolder), sources });
