import { readFileSync } from 'node:fs';
import { isBinaryDocumentDeliverablePath } from '../handoff.ts';
import { evaluateCraftbookGateChecks } from './gates.ts';
import { successChecksForSpec } from './scenario.ts';
import type { CraftbookEvalSpec } from './types.ts';

export interface PlaceholderProbe {
  craftbookId: string;
  version?: string;
  verdict: 'accepted' | 'rejected' | 'unprobed';
  detail: string;
}

const pureFileChecks = new Set([
  'minBytes',
  'sniff',
  'contains',
  'notContains',
  'csvShape',
  'jsonPathEquals',
  'tableShape',
  'markdownChecklist',
  'jsonRowsMatch',
  'csvRowsMatch',
  'narratedSources',
  'htmlBodyText',
  'markdownTableCell',
  'binaryDocument',
  'htmlLint',
  'jsParses',
  'esmImports',
  'sourceParses',
]);

export function newPlaceholderAcceptances(probes: PlaceholderProbe[]): PlaceholderProbe[] {
  // A release can inherit neither the exception nor the evidence of its predecessor.
  const baseline = new Set<string>(
    JSON.parse(readFileSync(new URL('./placeholder-baseline.json', import.meta.url), 'utf8')),
  );
  return probes.filter(
    (p) => p.verdict === 'accepted' && !baseline.has(`${p.craftbookId}@${p.version}`),
  );
}

function placeholder(path: string, minimum: number): string | undefined {
  if (minimum > 256_000) return;
  if (isBinaryDocumentDeliverablePath(path))
    return 'Plain text in place of a binary document. '.repeat(Math.ceil(minimum / 40));
  if (/\.html?$/i.test(path))
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sample</title></head><body><main><h1>Sample</h1><p>${'Generic content. '.repeat(Math.ceil(minimum / 16))}</p></main></body></html>`;
  if (/\.[cm]?[jt]sx?$/i.test(path))
    return `/* ${'Generic comment. '.repeat(Math.ceil(minimum / 16))} */\nexport const sample = 1;\n`;
  if (/\.json$/i.test(path)) return JSON.stringify({ placeholder: 'x'.repeat(minimum) });
  if (/\.csv$/i.test(path))
    return `label,value\n${'example,1\n'.repeat(Math.ceil(minimum / 10) + 1)}`;
  if (/\.(md|txt|ya?ml)$/i.test(path)) {
    return `# Sample\n\n${'Generic example text.\n'.repeat(Math.ceil(minimum / 21) + 1)}`;
  }
}

/** Only probes deliverable file checks. Task execution, protected input,
 * cross-file, judge and simulator checks have their own independent evidence. */
export async function probePlaceholder(spec: CraftbookEvalSpec): Promise<PlaceholderProbe> {
  const result = (verdict: PlaceholderProbe['verdict'], detail: string): PlaceholderProbe => ({
    craftbookId: spec.craftbookId,
    version: spec.testSpecVersion,
    verdict,
    detail,
  });
  const deliverables = spec.success.deliverables ?? [];
  if (!deliverables.length) return result('unprobed', 'No declared deliverable files.');
  const unprobed: string[] = [];
  for (const d of deliverables) {
    const checks = successChecksForSpec({
      ...spec,
      success: { summary: spec.success.summary, deliverables: [d] },
    });
    // Include top-level checks on this same file and surface. All other state is
    // outside this probe, including the task graph and model-read receipts.
    for (const c of spec.success.checks ?? []) {
      if (
        'file' in c &&
        c.file === d.path &&
        ('artifact' in c && c.artifact === true) === !!d.artifact
      )
        checks.push(c);
    }
    const local = checks.filter(
      (c) =>
        'file' in c &&
        c.file === d.path &&
        ('artifact' in c && c.artifact === true) === !!d.artifact &&
        pureFileChecks.has(c.kind),
    );
    const minimum = Math.max(
      256,
      ...local.map((c) =>
        c.kind === 'minBytes' ? c.bytes : c.kind === 'binaryDocument' ? (c.minBytes ?? 1000) : 0,
      ),
    );
    const example = placeholder(d.path, minimum);
    if (!example) {
      unprobed.push(
        `${d.path} needs a sample in its file format at the required size (${minimum} bytes).`,
      );
      continue;
    }
    const remaining = checks.filter((c) => !local.includes(c));
    if (remaining.length) {
      const kinds = [...new Set(remaining.map((c) => c.kind))];
      unprobed.push(`${d.path} requires ${kinds.join(', ')} outside the single-file probe.`);
    }
    if (!local.length) {
      if (!remaining.length) unprobed.push(`${d.path} has no single-file checks.`);
      continue;
    }
    const read = async (path: string) => (path === d.path ? example : null);
    const readBytes = async (path: string) =>
      path === d.path ? new TextEncoder().encode(example) : null;
    const empty = async () => null;
    const evaluation = await evaluateCraftbookGateChecks(local, {
      read: d.artifact ? empty : read,
      readArtifact: d.artifact ? read : empty,
      readBytes: d.artifact ? empty : readBytes,
      readArtifactBytes: d.artifact ? readBytes : empty,
      list: async () => (d.artifact ? [] : [d.path]),
      listArtifacts: async () => (d.artifact ? [d.path] : []),
    });
    if (!evaluation.pass) return result('rejected', evaluation.failures[0]!);
  }
  return unprobed.length
    ? result('unprobed', unprobed.join(' '))
    : result('accepted', 'All declared deliverable file checks accepted unrelated filler.');
}
