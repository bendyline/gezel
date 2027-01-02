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
 * One check's outcome: what the SDK predicates return (`{ ok, detail }`), or
 * what a gate script builds for its own checks (`{ name, ok, message }`).
 */
export interface GateCheckOutcome {
  readonly ok: boolean;
  readonly detail?: string | readonly string[];
  readonly message?: string;
  readonly label?: string;
  readonly name?: string;
}

const NOT_A_VERDICT =
  'gateResult expects a boolean first argument, or a check result with a boolean `ok`, or a list of them. Pass the check result’s .ok value, or the checks themselves.';

/**
 * Convenience for gate scripts: stamp a GateResult-shaped output from a
 * pass/fail + the failure lines the checks produced.
 *
 *   const r = await fileMinBytes(ws, input.file, input.minBytes);
 *   gezel.output(gateResult(r.ok, r.detail));
 *
 * A list of failure lines is joined into one message, one line each.
 *
 * It also takes the checks themselves, one result or a list, and approves
 * only when every one passed; a rejection names each failed check:
 *
 *   gezel.output(gateResult([parses, coversInventory, totalsMatch]));
 *
 * Authors write that list form far more often than the boolean: 9 of 14
 * author-gate-script trials in the 2026-12-23 scorecard passed their check
 * array, and each attempt was spent on "expects a boolean" until the step
 * ran out. Anything else (an empty list, an item without a boolean `ok`, a
 * truthy non-boolean) still rejects, so no script approves by accident.
 */
export function gateResult(ok: boolean, detail: string | readonly string[]): GateScriptResult;
export function gateResult(
  checks: GateCheckOutcome | readonly GateCheckOutcome[],
  detail?: string | readonly string[],
): GateScriptResult;
export function gateResult(
  verdict: boolean | GateCheckOutcome | readonly GateCheckOutcome[],
  detail?: string | readonly string[],
): GateScriptResult {
  if (typeof verdict === 'boolean') {
    const message = lines(detail);
    if (verdict) return { decision: 'approve', message };
    return {
      decision: 'reject',
      message: message || 'The gate’s check failed and gave no reason.',
    };
  }
  const checks: readonly unknown[] = Array.isArray(verdict) ? verdict : [verdict];
  if (checks.length === 0) {
    return {
      decision: 'reject',
      message:
        'gateResult got an empty list of checks, so nothing was checked. Pass the checks the gate ran.',
    };
  }
  if (!checks.every(isCheckOutcome)) return { decision: 'reject', message: NOT_A_VERDICT };
  const failed = checks.filter((check) => !check.ok);
  if (failed.length === 0) {
    const passed = checks.map(checkText).filter(Boolean).join('\n');
    return {
      decision: 'approve',
      message: lines(detail) || passed || `All ${checks.length} checks passed.`,
    };
  }
  return {
    decision: 'reject',
    message: failed
      .map((check) => {
        const text = checkText(check);
        const label = checkLabel(check);
        if (text) return text;
        return label
          ? `${label} failed`
          : `check ${checks.indexOf(check) + 1} of ${checks.length} failed`;
      })
      .join('\n'),
  };
}

function lines(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((line) => typeof line === 'string').join('\n');
  return '';
}

function isCheckOutcome(value: unknown): value is GateCheckOutcome {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { ok?: unknown }).ok === 'boolean'
  );
}

function checkLabel(check: GateCheckOutcome): string {
  const label = check.label ?? check.name;
  return typeof label === 'string' ? label.trim() : '';
}

function checkText(check: GateCheckOutcome): string {
  const body = lines(check.detail) || (typeof check.message === 'string' ? check.message : '');
  const label = checkLabel(check);
  if (!body) return '';
  return label && !body.startsWith(label) ? `${label}: ${body}` : body;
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
