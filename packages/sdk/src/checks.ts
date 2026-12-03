/**
 * `@bendyline/gezel-sdk/checks` — the shared deliverable-check predicates,
 * re-exported for use INSIDE sandboxed scripts.
 *
 * Source of truth is `@bendyline/gezel/checks` (packages/core/src/checks).
 * This entry is built with `noExternal` so the bundle is self-contained:
 * the script runner vendors the SDK dist into each sandbox scratch dir,
 * and sandboxed scripts can only import from this package. The stdlib
 * gate scripts import their checks from here — a lint test enforces it —
 * which is what keeps gate verdicts identical to the gate engine's
 * declarative checks and the eval harness's sniffs.
 */
export * from '@bendyline/gezel/checks';
export { planTranslationChanges, translationSourceInventory } from './translation-changes.js';

import type { GezelSDK } from './portable.js';
import type { GateScriptResult } from './types.js';
export type { GateScriptResult };

/** Enumerate the owner's chosen receipt folder without asking the model to copy paths. */
export async function receiptFolderSources(
  sdk: Pick<GezelSDK, 'artifacts' | 'fs'>,
  folderPath: string,
  surface: string,
): Promise<Array<{ surface: 'workspace' | 'artifact'; path: string }>> {
  if (surface !== 'artifact' && surface !== 'workspace')
    throw new Error('Choose the drawer or the workspace for the receipt folder.');
  const folder = folderPath === '.' ? '' : folderPath.replace(/\/$/, '');
  if (
    folderPath !== '.' &&
    (!folder ||
      folder
        .split('/')
        .some(
          (part) =>
            !part || part === '..' || part === '.' || part.includes('\0') || /[\\:]/.test(part),
        ))
  )
    throw new Error('Choose a project-relative receipt folder.');
  const prefix = folder ? `${folder}/` : '';
  const paths =
    surface === 'workspace'
      ? (await sdk.fs.list(folder))
          .filter((entry) => !entry.isDirectory)
          .map((entry) => prefix + entry.name)
      : (await sdk.artifacts.list(folder))
          .filter((entry) => !('isDirectory' in entry && entry.isDirectory))
          .map((entry) => entry.path);
  const sources = paths
    .filter(
      (p) =>
        p.startsWith(prefix) &&
        !p.slice(prefix.length).includes('/') &&
        /\.(?:png|jpe?g|webp|gif|heic|heif|tiff?|bmp|pdf)$/i.test(p),
    )
    .sort();
  if (!sources.length)
    throw new Error(
      `No receipt scans found in the selected ${surface} folder "${folderPath}". Check its location or select individual files.`,
    );
  return sources.map((path) => ({ surface, path }));
}

/**
 * Convenience for gate scripts: stamp a GateResult-shaped output from a
 * pass/fail + the failure lines the checks produced.
 *
 *   const r = await fileMinBytes(ws, input.file, input.minBytes);
 *   gezel.output(gateResult(r.ok, r.detail));
 */
export function gateResult(ok: boolean, detail: string): GateScriptResult {
  if (typeof ok !== 'boolean') {
    return {
      decision: 'reject',
      message:
        'gateResult expects a boolean first argument. Pass the check result’s .ok value, or explicitly combine multiple checks into a boolean.',
    };
  }
  return ok ? { decision: 'approve', message: detail } : { decision: 'reject', message: detail };
}

import type { WorkspaceLike } from '@bendyline/gezel/checks';

/**
 * Adapt the `gezel` object to the `WorkspaceLike` interface every file
 * check takes. Structural parameter (not an import of the gezel
 * singleton) — this entry is bundled standalone, and importing the main
 * entry's module state from here would duplicate the stdin init.
 *
 *   const ws = workspaceFromGezel(gezel);
 *   const r = await fileMinBytes(ws, input.file, input.minBytes);
 */
export function workspaceFromGezel(g: {
  fs: { read(path: string): Promise<string>; listAll(): Promise<string[]> };
}): WorkspaceLike {
  return {
    read: async (file) => {
      try {
        return await g.fs.read(file);
      } catch {
        return null;
      }
    },
    list: () => g.fs.listAll(),
  };
}
