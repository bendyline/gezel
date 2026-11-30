/**
 * Is the meshbench judge measuring anything? Run on the pack's hand-built reference models, so the
 * study does not depend on a round producing good outputs:
 *
 * 1. **Retest**: each clean reference judged three times; the composite score must not wander
 *    (mean standard deviation at most 0.7 on a 0–10 scale).
 * 2. **Second judge**: a model from another vendor judges the clean and damaged references; the
 *    two must agree (interval Krippendorff's alpha at least 0.6), per component.
 * 3. **Planted defects**: each reference damaged in known ways (a feature group detached, a support
 *    floated, a feature buried, a slab turned, a part rescaled, one of a pair or half a row removed);
 *    the component each defect targets must drop in at least 90% of cases. Two easy canaries
 *    (the whole model floating, every color near-black) are reported apart from that rate.
 * 4. **Negative controls**: the same model rescaled, turned 5 degrees or re-triangulated must not
 *    move any component, in at least 90% of cases.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BenchCaseOutcome, BenchChecklistItem, BenchJudgeSpec } from '@bendyline/gezel/eval';
import type { VisionJudge } from '../bench/judge-cli.ts';
import type { PackCommand } from '../bench/pack-launch.ts';
import { krippendorffAlphaInterval } from '../strategy/judge-validity.ts';
import { type JudgedOutcomeRecord, checklistScore, judgeOutcomeVisual } from './judge.ts';
import { pool } from './judging.ts';
import type { MeshbenchValiditySummary } from './report.ts';

export const MESHBENCH_VALIDITY = {
  retestSd: 0.7,
  alpha: 0.6,
  defectsCaught: 0.9,
  controlsStable: 0.9,
  axisDrop: 1,
  checklistDrop: 0.15,
} as const;
const CANARIES = new Set(['float', 'dark']);

interface PackCase {
  readonly id: string;
  readonly prompt: string;
  readonly checklist: BenchChecklistItem[];
  readonly identify: { answer: string; choices: string[] };
}

function runPack(
  pack: PackCommand,
  args: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(pack.command, [...pack.args, ...args], {
      cwd: pack.root,
      env: { ...process.env, ...pack.env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

async function packJson<T>(pack: PackCommand, args: readonly string[]): Promise<T> {
  const result = await runPack(pack, args);
  if (result.code !== 0) throw new Error(`pack ${args[0]} failed: ${result.stderr.slice(-800)}`);
  return JSON.parse(result.stdout) as T;
}

const code = () =>
  Math.random()
    .toString(36)
    .slice(2, 7)
    .toUpperCase()
    .replace(/[0OIL1]/gu, 'X');

interface Measured {
  readonly identified: boolean | null;
  readonly checklist: number;
  readonly axes: Record<string, number>;
  /** 0–10: half features, half craft. */
  readonly composite: number;
}

function measure(
  record: JudgedOutcomeRecord,
  checklist: readonly BenchChecklistItem[],
): Measured | null {
  if (record.error || !record.verdict) return null;
  const features = checklistScore(checklist, record.verdict.checklist);
  const axes = record.verdict.axes;
  const craft = (axes.proportions + axes.construction + axes.appearance) / 12;
  return {
    identified: record.identification?.identified ?? null,
    checklist: features,
    axes: { ...axes },
    composite: 10 * (0.5 * features + 0.5 * craft),
  };
}

/** The mean of several judgments of one model; identified when most judgments identified it. */
function meanMeasured(runs: readonly Measured[]): Measured | null {
  if (runs.length === 0) return null;
  const avg = (pick: (m: Measured) => number) =>
    runs.reduce((s, m) => s + pick(m), 0) / runs.length;
  const axes = Object.fromEntries(
    Object.keys(runs[0]!.axes).map((axis) => [axis, avg((m) => m.axes[axis] ?? 0)]),
  );
  const votes = runs.filter((m) => m.identified !== null);
  return {
    identified: votes.length ? votes.filter((m) => m.identified).length * 2 > votes.length : null,
    checklist: avg((m) => m.checklist),
    axes,
    composite: avg((m) => m.composite),
  };
}

/** Which components fell by enough to count: an axis by a point, features by 0.15, or identification lost. */
function drops(clean: Measured, damaged: Measured): string[] {
  const out: string[] = [];
  for (const [axis, value] of Object.entries(clean.axes)) {
    if (value - (damaged.axes[axis] ?? value) >= MESHBENCH_VALIDITY.axisDrop) out.push(axis);
  }
  if (clean.checklist - damaged.checklist >= MESHBENCH_VALIDITY.checklistDrop)
    out.push('checklist');
  if (clean.identified === true && damaged.identified === false) out.push('identified');
  return out;
}

const sd = (values: readonly number[]) => {
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, values.length - 1));
};

export interface DefectTrial {
  readonly reference: string;
  readonly kind: string;
  readonly changed: string;
  readonly expects: readonly string[];
  readonly dropped: readonly string[];
  readonly caught: boolean;
  /** Some component fell, targeted or not: the judge saw damage, if not where expected. */
  readonly detected: boolean;
  readonly canary: boolean;
  readonly clean: number;
  readonly damaged: number | null;
}

export interface MeshbenchValidity {
  readonly judge: string;
  readonly secondJudge: string;
  readonly references: number;
  readonly identifiedClean: number;
  readonly retest: {
    readonly meanSd: number | null;
    readonly pass: boolean;
    readonly byComponent: Record<string, number | null>;
  };
  readonly agreement: {
    readonly units: number;
    readonly alpha: Record<string, number | null>;
    readonly pass: boolean;
  };
  readonly defects: {
    readonly planted: number;
    readonly caught: number;
    readonly rate: number | null;
    /** Reported beside the gate, never instead of it. */
    readonly detected: number;
    readonly pass: boolean;
    readonly canaries: { planted: number; caught: number };
  };
  readonly controls: {
    readonly planted: number;
    readonly stable: number;
    readonly rate: number | null;
    readonly pass: boolean;
  };
  readonly trials: readonly DefectTrial[];
  readonly controlTrials: readonly {
    reference: string;
    kind: string;
    dropped: readonly string[];
  }[];
  readonly pass: boolean;
}

export async function runMeshbenchValidity(options: {
  readonly pack: PackCommand;
  readonly outDir: string;
  readonly judge: VisionJudge;
  readonly identifier: VisionJudge;
  readonly secondJudge: VisionJudge;
  readonly retests?: number;
  readonly concurrency?: number;
  readonly only?: readonly string[];
  readonly log: (line: string) => void;
}): Promise<MeshbenchValidity> {
  const { pack, outDir, log } = options;
  await mkdir(outDir, { recursive: true });
  const refs = await packJson<{
    references: { id: string; glb: string; case: string | null; hints: Record<string, unknown> }[];
    defects: Record<string, { expects: string[]; label: string }>;
    controls: Record<string, { label: string }>;
  }>(pack, ['references', '--out', join(outDir, 'references')]);
  const suite = await packJson<{ judge: BenchJudgeSpec; cases: PackCase[] }>(pack, ['cases']);
  const references = refs.references.filter(
    (r) => r.case && (!options.only?.length || options.only.includes(r.id)),
  );

  /** Renders a GLB with a fresh code and judges it; returns the sheet path and record. */
  const judgeGlb = async (
    glb: string,
    tag: string,
    c: PackCase,
    judge: VisionJudge,
    identifier: VisionJudge,
  ): Promise<JudgedOutcomeRecord> => {
    const sheetCode = code();
    const dir = join(outDir, 'renders', tag);
    const rendered = await runPack(pack, [
      'render',
      '--glb',
      glb,
      '--out',
      dir,
      '--code',
      sheetCode,
    ]);
    if (rendered.code !== 0)
      throw new Error(`render failed for ${tag}: ${rendered.stderr.slice(-400)}`);
    const outcome = {
      caseId: c.id,
      trial: 0,
      arm: `validity-${tag}`,
      judgeInput: {
        rubricId: 'meshbench-visual@1',
        context: c.prompt,
        checklist: c.checklist,
        identify: c.identify,
        sheetCode,
      },
    } as unknown as BenchCaseOutcome;
    return judgeOutcomeVisual(judge, identifier, outcome, suite.judge, join(dir, 'sheet.png'), tag);
  };

  const cleanRuns = new Map<string, Measured[]>();
  const secondClean = new Map<string, Measured | null>();
  const trials: DefectTrial[] = [];
  const controlTrials: { reference: string; kind: string; dropped: string[] }[] = [];
  const agreementUnits: Record<string, number[][]> = { composite: [], checklist: [], craft: [] };
  const addUnit = (a: Measured | null, b: Measured | null) => {
    if (!a || !b) return;
    agreementUnits.composite!.push([a.composite, b.composite]);
    agreementUnits.checklist!.push([a.checklist * 10, b.checklist * 10]);
    const craft = (m: Measured) =>
      ((m.axes.proportions ?? 0) + (m.axes.construction ?? 0) + (m.axes.appearance ?? 0)) / 1.2;
    agreementUnits.craft!.push([craft(a), craft(b)]);
  };

  await pool(references, options.concurrency ?? 2, async (ref) => {
    const c = suite.cases.find((x) => x.id === ref.case)!;
    const runs: Measured[] = [];
    for (let i = 0; i <= (options.retests ?? 2); i += 1) {
      const record = await judgeGlb(
        ref.glb,
        `${ref.id}-clean-${String(i)}`,
        c,
        options.judge,
        options.identifier,
      );
      const m = measure(record, c.checklist);
      if (m) runs.push(m);
      else log(`[validity] ${ref.id} clean judging failed: ${record.error ?? ''}`);
    }
    cleanRuns.set(ref.id, runs);
    const second = measure(
      await judgeGlb(
        ref.glb,
        `${ref.id}-clean-second`,
        c,
        options.secondJudge,
        options.secondJudge,
      ),
      c.checklist,
    );
    secondClean.set(ref.id, second);
    addUnit(runs[0] ?? null, second);
    log(
      `[validity] ${ref.id}: clean ${runs.map((m) => m.composite.toFixed(1)).join(' / ')}; second judge ${second?.composite.toFixed(1) ?? '–'}; identified ${String(runs[0]?.identified)}`,
    );
    // The baseline is the mean of the clean judgments: one judgment against one would count the
    // judge's own retest noise as a reaction to the damage.
    const clean = meanMeasured(runs);
    if (!clean) return;
    for (const [kind, info] of Object.entries(refs.defects)) {
      const glb = join(outDir, 'defects', `${ref.id}-${kind}.glb`);
      const planted = await runPack(pack, [
        'plant-defect',
        '--glb',
        ref.glb,
        '--kind',
        kind,
        '--reference',
        ref.id,
        '--out',
        glb,
      ]);
      if (planted.code === 2) continue;
      if (planted.code !== 0)
        throw new Error(`plant-defect ${kind} on ${ref.id}: ${planted.stderr.slice(-400)}`);
      const changed = (JSON.parse(planted.stdout) as { changed?: string }).changed ?? '';
      const damaged = measure(
        await judgeGlb(glb, `${ref.id}-${kind}`, c, options.judge, options.identifier),
        c.checklist,
      );
      const second = measure(
        await judgeGlb(
          glb,
          `${ref.id}-${kind}-second`,
          c,
          options.secondJudge,
          options.secondJudge,
        ),
        c.checklist,
      );
      addUnit(damaged, second);
      const dropped = damaged ? drops(clean, damaged) : [];
      const expected = info.expects.flatMap((e) =>
        e === 'checklist' ? ['checklist', 'identified'] : [e],
      );
      const caught = dropped.some((d) => expected.includes(d));
      trials.push({
        reference: ref.id,
        kind,
        changed,
        expects: info.expects,
        dropped,
        caught,
        detected: dropped.length > 0,
        canary: CANARIES.has(kind),
        clean: clean.composite,
        damaged: damaged?.composite ?? null,
      });
      log(
        `[validity] ${ref.id} ${kind}: ${clean.composite.toFixed(1)} → ${damaged?.composite.toFixed(1) ?? '–'} dropped [${dropped.join(', ')}]${caught ? '' : ' (missed)'}`,
      );
    }
    for (const kind of Object.keys(refs.controls)) {
      const glb = join(outDir, 'controls', `${ref.id}-${kind}.glb`);
      const planted = await runPack(pack, [
        'plant-defect',
        '--glb',
        ref.glb,
        '--kind',
        kind,
        '--out',
        glb,
      ]);
      if (planted.code !== 0) continue;
      const damaged = measure(
        await judgeGlb(glb, `${ref.id}-${kind}`, c, options.judge, options.identifier),
        c.checklist,
      );
      const dropped = damaged ? drops(clean, damaged) : ['no verdict'];
      controlTrials.push({ reference: ref.id, kind, dropped });
      log(
        `[validity] ${ref.id} control ${kind}: ${dropped.length ? `moved [${dropped.join(', ')}]` : 'stable'}`,
      );
    }
  });

  const spreads = [...cleanRuns.values()].filter((r) => r.length > 1);
  const meanOf = (values: number[]) =>
    values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
  const retestSd = meanOf(spreads.map((r) => sd(r.map((m) => m.composite))));
  const byComponent = {
    checklist: meanOf(spreads.map((r) => sd(r.map((m) => m.checklist * 10)))),
    proportions: meanOf(spreads.map((r) => sd(r.map((m) => (m.axes.proportions ?? 0) * 2.5)))),
    construction: meanOf(spreads.map((r) => sd(r.map((m) => (m.axes.construction ?? 0) * 2.5)))),
    appearance: meanOf(spreads.map((r) => sd(r.map((m) => (m.axes.appearance ?? 0) * 2.5)))),
  };
  const alpha = Object.fromEntries(
    Object.entries(agreementUnits).map(([k, units]) => [k, krippendorffAlphaInterval(units)]),
  );
  const scored = trials.filter((t) => !t.canary);
  const canaries = trials.filter((t) => t.canary);
  const caught = scored.filter((t) => t.caught).length;
  const stable = controlTrials.filter((t) => t.dropped.length === 0).length;
  const validity: MeshbenchValidity = {
    judge: options.judge.model,
    secondJudge: options.secondJudge.model,
    references: references.length,
    identifiedClean: [...cleanRuns.values()].filter((r) => r[0]?.identified).length,
    retest: {
      meanSd: retestSd,
      pass: retestSd !== null && retestSd <= MESHBENCH_VALIDITY.retestSd,
      byComponent,
    },
    agreement: {
      units: agreementUnits.composite!.length,
      alpha,
      pass: ['composite', 'checklist', 'craft'].every(
        (k) => (alpha[k] ?? -1) >= MESHBENCH_VALIDITY.alpha,
      ),
    },
    defects: {
      planted: scored.length,
      caught,
      rate: scored.length ? caught / scored.length : null,
      detected: scored.filter((t) => t.detected).length,
      pass: scored.length > 0 && caught / scored.length >= MESHBENCH_VALIDITY.defectsCaught,
      canaries: { planted: canaries.length, caught: canaries.filter((t) => t.caught).length },
    },
    controls: {
      planted: controlTrials.length,
      stable,
      rate: controlTrials.length ? stable / controlTrials.length : null,
      pass:
        controlTrials.length > 0 &&
        stable / controlTrials.length >= MESHBENCH_VALIDITY.controlsStable,
    },
    trials,
    controlTrials,
    pass: false,
  };
  const pass =
    validity.retest.pass &&
    validity.agreement.pass &&
    validity.defects.pass &&
    validity.controls.pass;
  const final = { ...validity, pass };
  await writeFile(join(outDir, 'validity.json'), `${JSON.stringify(final, null, 2)}\n`);
  await writeFile(join(outDir, 'validity.md'), renderValidity(final));
  return final;
}

export function renderValidity(v: MeshbenchValidity): string {
  const mark = (pass: boolean) => (pass ? 'pass' : '**fail**');
  const n = (value: number | null | undefined, digits = 2) =>
    value === null || value === undefined ? '–' : value.toFixed(digits);
  const byKind = new Map<string, DefectTrial[]>();
  for (const t of v.trials) byKind.set(t.kind, [...(byKind.get(t.kind) ?? []), t]);
  return [
    '# meshbench judge validity',
    '',
    `Judge ${v.judge}; second judge ${v.secondJudge}; ${String(v.references)} reference models (${String(v.identifiedClean)} identified blind when clean).`,
    '',
    `**${v.pass ? 'The judge passes' : 'The judge does not pass'}**: scores from it are ${v.pass ? '' : 'not '}fit to publish.`,
    '',
    '| Test | Result | Threshold | |',
    '| --- | --- | --- | --- |',
    `| Retest spread, composite (mean SD, 0–10) | ${n(v.retest.meanSd)} | ≤ ${String(MESHBENCH_VALIDITY.retestSd)} | ${mark(v.retest.pass)} |`,
    `| Agreement with the second judge (alpha: composite, features, craft) over ${String(v.agreement.units)} models | ${n(v.agreement.alpha.composite)}, ${n(v.agreement.alpha.checklist)}, ${n(v.agreement.alpha.craft)} | ≥ ${String(MESHBENCH_VALIDITY.alpha)} each | ${mark(v.agreement.pass)} |`,
    `| Planted defects caught (${String(v.defects.caught)} of ${String(v.defects.planted)}) | ${v.defects.rate === null ? '–' : `${Math.round(v.defects.rate * 100)}%`} | ≥ ${String(MESHBENCH_VALIDITY.defectsCaught * 100)}% | ${mark(v.defects.pass)} |`,
    `| Negative controls stable (${String(v.controls.stable)} of ${String(v.controls.planted)}) | ${v.controls.rate === null ? '–' : `${Math.round(v.controls.rate * 100)}%`} | ≥ ${String(MESHBENCH_VALIDITY.controlsStable * 100)}% | ${mark(v.controls.pass)} |`,
    `| Planted defects noticed on any component (${String(v.defects.detected)} of ${String(v.defects.planted)}) | ${v.defects.planted ? `${Math.round((v.defects.detected / v.defects.planted) * 100)}%` : '–'} | reported only | |`,
    `| Canaries caught (whole model floating, near-black) | ${String(v.defects.canaries.caught)} of ${String(v.defects.canaries.planted)} | reported only | |`,
    '',
    `Retest spread by component (0–10): features ${n(v.retest.byComponent.checklist)}, proportions ${n(v.retest.byComponent.proportions)}, construction ${n(v.retest.byComponent.construction)}, appearance ${n(v.retest.byComponent.appearance)}.`,
    '',
    'A defect is caught when a component it targets falls: an axis by at least one point of 4, features by at least 0.15, or identification lost, against the mean of the clean judgments.',
    '',
    '| Defect | Planted | Caught |',
    '| --- | --- | --- |',
    ...[...byKind].map(
      ([kind, list]) =>
        `| ${kind}${CANARIES.has(kind) ? ' (canary)' : ''} | ${String(list.length)} | ${String(list.filter((t) => t.caught).length)} |`,
    ),
    '',
    ...v.trials
      .filter((t) => !t.caught)
      .map(
        (t) =>
          `- Missed: ${t.kind} on ${t.reference} (${t.changed}; ${t.clean.toFixed(1)} → ${t.damaged?.toFixed(1) ?? 'no verdict'}; fell: ${t.dropped.join(', ') || 'nothing'})`,
      ),
    ...v.controlTrials
      .filter((t) => t.dropped.length > 0)
      .map((t) => `- Control moved: ${t.kind} on ${t.reference} (${t.dropped.join(', ')})`),
    '',
  ].join('\n');
}

/** The study's summary for a report, when it was made with this judge. */
export function readValiditySummary(dir: string, judge: string): MeshbenchValiditySummary | null {
  const file = join(dir, 'validity.json');
  if (!existsSync(file)) return null;
  const v = JSON.parse(readFileSync(file, 'utf8')) as MeshbenchValidity;
  if (v.judge !== judge) return null;
  return {
    judge: v.judge,
    secondJudge: v.secondJudge,
    pass: v.pass,
    retestSd: v.retest.meanSd,
    alpha: v.agreement.alpha,
    defectsCaught: v.defects.rate,
    controlsStable: v.controls.rate,
  };
}
