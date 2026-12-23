import { describe, expect, it } from 'vitest';
import { stepToolKit } from './step-kit.js';
import { applyStepToolPolicy, stepEditsArtifacts } from './step-policy.js';

describe('stepToolKit gate-driven additions', () => {
  // 1.26300.100 audit: the nine Gilde code books' repair steps must show a
  // test run, but named the runner only in an "if it is not among your tools"
  // note. The kit dropped it, so a local model could never pass the step.
  it('gives a commandEvidence step the runner its receipt comes from', () => {
    const kit = (check: Record<string, unknown>) =>
      stepToolKit({
        advanceWhen: { file: 'src/fix.ts' },
        gate: { at: 'completion', checks: [{ kind: 'commandEvidence', expect: 'pass', ...check }] },
      } as Parameters<typeof stepToolKit>[0]);
    const script = kit({ script: 'test' });
    expect(script?.tools.has('run_package_script')).toBe(true);
    expect(script?.tools.has('run_npx')).toBe(false);
    const bin = kit({ bin: 'vitest', args: ['run'] });
    expect(bin?.tools.has('run_npx')).toBe(true);
    expect(bin?.tools.has('run_package_script')).toBe(false);
  });
});

type Step = Parameters<typeof stepToolKit>[0];

describe('changing part of a saved report', () => {
  const report = {
    advanceWhen: { file: 'tasks/3/report.md', artifact: true },
    toolPolicy: { outputMedium: 'artifact' },
  } as Step;

  it('goes wherever saving the report does', () => {
    const kit = stepToolKit(report);
    expect(kit?.tools.has('write_artifact')).toBe(true);
    expect(kit?.tools.has('replace_in_artifact')).toBe(true);
    expect(stepEditsArtifacts(report)).toBe(true);
  });

  it('is taken from a step that writes only the workspace', () => {
    const code = {
      advanceWhen: { file: 'src/total.ts' },
      toolPolicy: { outputMedium: 'workspace' },
    } as Step;
    expect(stepEditsArtifacts(code)).toBe(false);
    const roster = new Set(['read_artifact', 'write_artifact', 'replace_in_artifact']);
    expect([...(applyStepToolPolicy(roster, code) ?? [])]).toEqual(['read_artifact']);
  });
});

describe('working out a figure', () => {
  it('is offered to a step that writes a report, and a query runner to one that needs SQL', () => {
    const kit = (file: string) =>
      stepToolKit({ advanceWhen: { file, artifact: file.endsWith('.md') } } as Step)?.tools;
    expect(kit('tasks/3/report.md')?.has('calculate')).toBe(true);
    expect(kit('tasks/3/report.md')?.has('run_sql')).toBe(false);
    expect(kit('query.sql')?.has('run_sql')).toBe(true);
  });
});
