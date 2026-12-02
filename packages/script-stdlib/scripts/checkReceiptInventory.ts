import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, receiptFolderSources } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkReceiptInventory',
  kind: 'gate',
  description: 'Verify receipt paths and check a household ledger against its import guide.',
  inputs: {
    scopeFile: { type: 'string', required: true, description: 'Receipt inventory in the drawer.' },
    file: { type: 'string', description: 'Extracted JSON ledger in the workspace.' },
    selectedFolder: {
      type: 'string',
      description: 'Exact folder the owner wants processed in full.',
    },
    selectedSurface: {
      type: 'string',
      description: 'Workspace or artifact drawer containing the folder.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction for the planner or extractor.' },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);

type Location = { surface: 'workspace' | 'artifact'; path: string };
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function isLocation(value: unknown): value is Location {
  return (
    isRecord(value) &&
    (value.surface === 'artifact' || value.surface === 'workspace') &&
    typeof value.path === 'string' &&
    !/^[a-z]:|\\/i.test(value.path) &&
    value.path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

// List just the named directory. Keep the actual names so a rejected step can repair its handoff.
const directories = new Map<string, string[]>();
async function filesIn(surface: Location['surface'], dir: string): Promise<string[]> {
  const key = `${surface}/${dir}`;
  const cached = directories.get(key);
  if (cached) return cached;
  const files =
    surface === 'artifact'
      ? (await gezel.artifacts.list(dir))
          .filter((e) => !('isDirectory' in e && e.isDirectory))
          .map((e) => e.path)
      : (await gezel.fs.list(dir))
          .filter((e) => !e.isDirectory)
          .map((e) => (dir ? `${dir}/${e.name}` : e.name));
  directories.set(key, files);
  return files;
}

async function missingSourceHint(source: Location, folder: string, files: string[]) {
  if (files.length) return ` Files here: ${files.slice(0, 8).join(', ')}`;
  if (!folder) return '';
  const parent = folder.split('/').slice(0, -1).join('/');
  const subdirs =
    source.surface === 'artifact'
      ? (await gezel.artifacts.list(parent))
          .filter((e) => 'isDirectory' in e && e.isDirectory)
          .map((e) => e.path)
      : (await gezel.fs.list(parent))
          .filter((e) => e.isDirectory)
          .map((e) => (parent ? `${parent}/${e.name}` : e.name));
  // A single bounded parent lookup gives the planner the actual spelling even when
  // the incorrect directory is empty. The owner still chooses the intended folder.
  return subdirs.length
    ? ` Folders under ${parent || 'the root'}: ${subdirs.slice(0, 12).join(', ')}`
    : '';
}

function checkLedger(value: unknown, sources: Location[], guide: string): string | null {
  // Apply these field rules only to the receipt import contract that declares them.
  if (
    !['receipts', 'file', 'grand_total', 'total', 'needs_review'].every((k) =>
      new RegExp(`\\b${k}\\b`).test(guide),
    )
  )
    return null;
  if (!isRecord(value) || !Array.isArray(value.receipts))
    return 'Use the top-level receipts array named in the original import instructions.';
  const pending = sources.map((s) => s.path.split('/').pop()!);
  let sum = 0;
  let readable = 0;
  const currencies = new Set<string>();
  for (const row of value.receipts) {
    const name = isRecord(row) && typeof row.file === 'string' ? row.file : '';
    const index = pending.indexOf(name);
    if (!isRecord(row) || index < 0)
      return `Unexpected or duplicate receipt "${name}". Copy each source filename exactly once.`;
    pending.splice(index, 1);
    if (typeof row.needs_review !== 'boolean') return `Give ${name} a boolean needs_review field.`;
    for (const key of ['subtotal', 'tax', 'total']) {
      if (!new RegExp(`\\b${key}\\b`).test(guide)) continue;
      if (row[key] !== null && !Number.isFinite(row[key]))
        return `Use the exact numeric field ${key} on ${name}, or null and a review flag for an unreadable amount.`;
      if (row[key] === null && !row.needs_review)
        return `Flag unreadable amounts on ${name} for review.`;
    }
    if (
      row.total === 0 &&
      (!row.vendor || /^(?:unknown|unreadable)$/i.test(String(row.vendor))) &&
      (!row.date || /^(?:unknown|unreadable)$/i.test(String(row.date))) &&
      (!Array.isArray(row.line_items) || !row.line_items.length)
    ) {
      return `The unreadable receipt ${name} has a zero total without supporting details. Reopen the source or record null and flag it for review.`;
    }
    if (typeof row.total === 'number') {
      sum += row.total;
      readable++;
      if (typeof row.currency === 'string') currencies.add(row.currency);
    }
  }
  if (pending.length) return `Add the missing receipts: ${pending.join(', ')}`;
  // Exchange rates and cross-currency aggregation belong to the owner's import rules.
  if (currencies.size > 1) return null;
  if (readable === 0) {
    if (value.grand_total !== null)
      return 'No printed total could be read. Set grand_total to null and flag the affected receipts.';
  } else if (
    typeof value.grand_total !== 'number' ||
    Math.abs(value.grand_total - sum) > Math.max(1e-8, Number.EPSILON * Math.abs(sum) * readable)
  ) {
    return `Set grand_total to the sum of readable printed totals: ${Number(sum.toFixed(8))}.`;
  }
  return null;
}

async function verify(): Promise<string | null> {
  let inventory: unknown;
  try {
    inventory = JSON.parse(await gezel.artifacts.read(String(gezel.input.scopeFile)));
  } catch {
    return 'Save a JSON inventory in the task drawer.';
  }
  if (!isRecord(inventory)) return 'Save the receipt inventory as a JSON object.';
  if (gezel.input.selectedFolder) {
    try {
      inventory.sources = await receiptFolderSources(
        gezel,
        String(gezel.input.selectedFolder),
        String(gezel.input.selectedSurface ?? 'artifact'),
      );
      delete inventory.folders;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  if (
    !Array.isArray(inventory.sources) ||
    !inventory.sources.length ||
    !inventory.sources.every(isLocation)
  )
    return 'List the selected receipts in sources, each with surface (workspace or artifact) and its exact relative path.';
  const sources: Location[] = inventory.sources;
  const selected = new Set(sources.map((s) => `${s.surface}/${s.path}`));
  if (selected.size !== sources.length)
    return 'Remove duplicate receipt entries from the inventory.';
  const instructions = inventory.importInstructions;
  if (instructions !== null && !isLocation(instructions))
    return 'Set importInstructions to its source location, or null if there is no guide file.';
  for (const source of instructions ? [...sources, instructions] : sources) {
    const folder = source.path.split('/').slice(0, -1).join('/');
    const files = await filesIn(source.surface, folder);
    if (!files.includes(source.path))
      return `Cannot find ${source.surface} file ${source.path}. List the exact folder from the original request and copy its paths.${await missingSourceHint(source, folder, files)}`;
  }
  if (inventory.folders !== undefined) {
    if (!Array.isArray(inventory.folders) || !inventory.folders.every(isLocation))
      return 'Use an array of locations for folders requested in full.';
    for (const folder of inventory.folders) {
      const missing = (await filesIn(folder.surface, folder.path)).filter(
        (path) =>
          /\.(?:png|jpe?g|webp|gif|heic|heif|tiff?|bmp|pdf)$/i.test(path) &&
          !selected.has(`${folder.surface}/${path}`),
      );
      if (missing.length)
        return `Include the selected folder’s remaining scans: ${missing.join(', ')}`;
    }
  }
  if (!gezel.input.file) return null;
  let ledger: unknown;
  try {
    ledger = JSON.parse(await gezel.fs.read(String(gezel.input.file)));
  } catch {
    return 'Save the expense ledger as valid JSON in the workspace.';
  }
  const guide = instructions
    ? await (instructions.surface === 'artifact'
        ? gezel.artifacts.read(instructions.path)
        : gezel.fs.read(instructions.path))
    : String(inventory.rules ?? '');
  return checkLedger(ledger, sources, guide);
}
const problem = await verify();
gezel.output(
  gateResult(!problem, problem ?? 'Receipt inventory and declared ledger checks passed.'),
);
