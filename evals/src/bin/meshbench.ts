/**
 * meshbench: how well models author 3D models, judged from rendered pixels.
 *
 *   pnpm eval:meshbench --run-id <id> --models qwen3.8-27b-q4,inkling2-mini-26b-nvfp4,claude-opus-5-5
 *        [--stage all|dev|oneshot|feedback|explore|judge|pairwise|report]
 *
 * Stages (each resumable; `all` runs them in order):
 *   dev       three formats (three.js, parts document, OBJ) on the 12 dev cases, one trial
 *   oneshot   three/bare, three/guide, parts/guide on the 48 test cases (local 3 trials, references 1)
 *   feedback  <best>/retry, <best>/check, <best>/look on the 30 grid cases (local 2 trials)
 *   explore   <best>/describe, <best>/plan, parts/schema on the 15 explore cases, one trial
 *   judge     identification + verdict for every usable outcome
 *   pairwise  blind comparisons: a balanced design plus the three pre-registered contrasts
 *   report    summary.json, report.md, compare/index.html
 * `<best>` is each model's better format on the dev cases (or --best-format model=parts).
 *
 * Flags:
 *   --pack <dir>            the task pack (default GEZEL_MESHBENCH_PACK or ../molen/scripts/meshbench)
 *   --fixtures <dir>        a holdout fixture set laid out like the pack's own
 *   --llama-bin <path>      llama-server for local models (default: the eval resolver's pick)
 *   --source-home <dir>     borrow installed weights read-only from this Gezel home
 *   --allow-download        fetch weights the eval cache lacks
 *   --claude-bin, --codex-bin   the CLIs for references and judges
 *   --judge <model>         the official judge (default claude-opus-5-5; `none` to skip judging)
 *   --identifier <model>    the identification judge (default: the official judge)
 *   --second-judge <model>  a Codex model that also judges comparisons involving a frontier
 *                           contestant (default gpt-6.1-sol; `none` to skip)
 *   --judge-concurrency <n> judge calls at once (default 3)
 *   --pair-rounds <n>       balanced pairings per case (default 2)
 *   --best-format <m=f,...> fix a model's best format instead of measuring it
 *   --trials-oneshot <n>, --trials-feedback <n>   local trials (defaults 3 and 2)
 *   --cases <a,b>           restrict to these cases (smoke runs)
 *   --seed-base <n>         trial n uses seed base + n (default 1000)
 *   --keep-homes            keep trial homes for inspection
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchPackManifest } from '@bendyline/gezel/eval';
import { referenceModel } from '../bench/cli-endpoint.ts';
import {
  type VisionJudge,
  claudeVisionJudge,
  codexVisionJudge,
  resolveClaudeCli,
  resolveCodexCli,
} from '../bench/judge-cli.ts';
import { describePack } from '../bench/pack-launch.ts';
import { acquireEvalDeviceLock } from '../eval-device-lock.ts';
import { rateContestants } from '../meshbench/bradley-terry.ts';
import {
  type ArmJob,
  type ContestantResult,
  MESHBENCH_LAUNCH_CONTEXT,
  contestantDir,
  contestantId,
  generateModel,
  parseContestant,
} from '../meshbench/generate.ts';
import {
  MESHBENCH_OFFICIAL_JUDGE,
  MESHBENCH_SECOND_JUDGE,
  MESHBENCH_VERDICT_EFFORT,
} from '../meshbench/judge.ts';
import {
  type DecidedPair,
  type LoadedOutcome,
  flipRate,
  judgePairs,
  judgeVerdicts,
  loadContestant,
  readVerdict,
  schedulePairs,
  slug,
  toComparisons,
} from '../meshbench/judging.ts';
import { readCalibration } from '../meshbench/labels.ts';
import { resolveMeshbenchPack } from '../meshbench/pack.ts';
import {
  type MeshbenchSummary,
  preferenceResults,
  renderMeshbenchReport,
  selfPreference,
  withBands,
} from '../meshbench/report.ts';
import {
  type CaseMeta,
  type ScoredOutcome,
  contrasts,
  scoreOutcome,
  summarizeContestant,
} from '../meshbench/score.ts';
import { readValiditySummary } from '../meshbench/validity.ts';
import { type ViewerEntry, writeViewer } from '../meshbench/viewer.ts';
import { resolveLlamaBinary } from '../native-bin.ts';
import { captureDevice } from '../scorecard.ts';
import { assertKnownFlags, parseArgs } from './args.ts';

const ONE_SHOT = ['three/bare', 'three/guide', 'parts/guide'];
const DEV_FORMATS = ['three/guide', 'parts/guide', 'obj/guide'];
const FEEDBACK = ['retry', 'check', 'look'];
const EXPLORATORY_KINDS = ['describe', 'plan', 'schema'];
const STAGES = ['dev', 'oneshot', 'feedback', 'explore', 'judge', 'pairwise', 'report'] as const;

const KNOWN_FLAGS = [
  'run-id',
  'models',
  'stage',
  'pack',
  'fixtures',
  'llama-bin',
  'source-home',
  'allow-download',
  'claude-bin',
  'codex-bin',
  'judge',
  'identifier',
  'second-judge',
  'judge-concurrency',
  'pair-rounds',
  'best-format',
  'trials-oneshot',
  'trials-feedback',
  'cases',
  'seed-base',
  'keep-homes',
  'validity',
];

interface RunRecord {
  runId: string;
  createdAt: string;
  pack: { id: string; version: string; fixtures?: { id: string; sha256: string } };
  launchContext: number;
  models: string[];
  bestFormat: Record<string, string>;
  generation: Record<string, ContestantResult>;
  harnessCommit: string | null;
}

const list = (value: string | boolean | undefined) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
const text = (value: string | boolean | undefined) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const log = (line: string) => console.log(line);

function harnessCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function caseMeta(manifest: BenchPackManifest): Map<string, CaseMeta & { label: string }> {
  const out = new Map<string, CaseMeta & { label: string }>();
  for (const task of manifest.tasks) {
    for (const c of task.cases) {
      const tags = c.tags ?? [];
      const tier = Number(tags.find((t) => t.startsWith('tier-'))?.slice(5) ?? 0);
      out.set(c.id, { family: task.family, tier, tags, label: c.label });
    }
  }
  return out;
}

function casesTagged(meta: Map<string, CaseMeta>, tag: string, only: readonly string[]): string[] {
  return [...meta]
    .filter(([id, m]) => m.tags.includes(tag) && (only.length === 0 || only.includes(id)))
    .map(([id]) => id);
}

function judgeFor(
  model: string,
  claudeBin: string | undefined,
  codexBin: string | undefined,
  effort: 'medium' | 'high' = MESHBENCH_VERDICT_EFFORT,
): VisionJudge {
  return model.startsWith('codex-') || model.startsWith('gpt-')
    ? codexVisionJudge(model.replace(/^codex-/u, ''), resolveCodexCli(codexBin), effort)
    : claudeVisionJudge(model, resolveClaudeCli(claudeBin), effort);
}

async function writeRecord(file: string, record: RunRecord) {
  const onDisk = existsSync(file)
    ? (JSON.parse(await readFile(file, 'utf8')) as Partial<RunRecord>)
    : null;
  record.generation = { ...(onDisk?.generation ?? {}), ...record.generation };
  record.bestFormat = { ...(onDisk?.bestFormat ?? {}), ...record.bestFormat };
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
}

function contestantsOnDisk(runDir: string): string[] {
  if (!existsSync(runDir)) return [];
  return readdirSync(runDir, { withFileTypes: true })
    .filter(
      (e) => e.isDirectory() && e.name.includes('@') && existsSync(join(runDir, e.name, 'cases')),
    )
    .map((e) => e.name.replace('~', '/'))
    .sort();
}

const armOf = (contestant: string) => parseContestant(contestant).arm;
const isExploratory = (contestant: string) =>
  EXPLORATORY_KINDS.includes(armOf(contestant).split('/')[1] ?? '');

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  assertKnownFlags(flags, KNOWN_FLAGS);
  const runId = text(flags['run-id']) ?? new Date().toISOString().slice(0, 10);
  const runDir = resolve(
    fileURLToPath(new URL('../../runs', import.meta.url)),
    `meshbench-${runId}`,
  );
  await mkdir(runDir, { recursive: true });
  const stage = text(flags.stage) ?? 'all';
  const stages = stage === 'all' ? [...STAGES] : stage.split(',');
  for (const s of stages)
    if (!(STAGES as readonly string[]).includes(s))
      throw new Error(`unknown stage ${s}; one of all, ${STAGES.join(', ')}`);

  const pack = resolveMeshbenchPack(text(flags.pack), text(flags.fixtures));
  const manifest = await describePack(pack, ['--split', 'all']);
  const meta = caseMeta(manifest);
  const recordFile = join(runDir, 'run.json');
  const previous = existsSync(recordFile)
    ? (JSON.parse(await readFile(recordFile, 'utf8')) as RunRecord)
    : null;
  if (
    previous?.pack.fixtures &&
    manifest.fixtures &&
    previous.pack.fixtures.sha256 !== manifest.fixtures.sha256
  ) {
    throw new Error(
      `This round was made with fixtures ${previous.pack.fixtures.sha256.slice(0, 12)}; the pack now has ${manifest.fixtures.sha256.slice(0, 12)}. Prompts, cases or compilers changed: start a new --run-id.`,
    );
  }
  const models = list(flags.models).length ? list(flags.models) : (previous?.models ?? []);
  const record: RunRecord = {
    runId,
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    pack: {
      id: manifest.id,
      version: manifest.version,
      ...(manifest.fixtures ? { fixtures: manifest.fixtures } : {}),
    },
    launchContext: MESHBENCH_LAUNCH_CONTEXT,
    models,
    bestFormat: { ...(previous?.bestFormat ?? {}) },
    generation: {},
    harnessCommit: harnessCommit(),
  };
  for (const pair of list(flags['best-format'])) {
    const [model, format] = pair.split('=');
    if (model && (format === 'parts' || format === 'three')) record.bestFormat[model] = format;
  }
  const only = list(flags.cases);
  const claudeBin = text(flags['claude-bin']);
  const codexBin = text(flags['codex-bin']);
  const judgeModel = text(flags.judge) ?? MESHBENCH_OFFICIAL_JUDGE;
  const concurrency = Number(text(flags['judge-concurrency']) ?? 3);
  const trialsOneShot = Number(text(flags['trials-oneshot']) ?? 3);
  const trialsFeedback = Number(text(flags['trials-feedback']) ?? 2);
  const seedBase = Number(text(flags['seed-base']) ?? 1000);
  const locals = models.filter((m) => !referenceModel(m));
  const llamaBin =
    locals.length > 0 ? resolveLlamaBinary(text(flags['llama-bin'])).path : undefined;
  if (llamaBin) log(`[meshbench] llama-server: ${llamaBin}`);

  const judge = judgeModel === 'none' ? null : judgeFor(judgeModel, claudeBin, codexBin);
  // Identification is a simpler question than the verdict: medium effort.
  const identifier = judge
    ? judgeFor(text(flags.identifier) ?? judgeModel, claudeBin, codexBin, 'medium')
    : null;

  const generate = async (jobsFor: (model: string) => ArmJob[]) => {
    const lease = locals.some((m) => jobsFor(m).length > 0) ? acquireEvalDeviceLock() : null;
    try {
      for (const model of models) {
        const jobs = jobsFor(model).filter((job) => job.cases.length > 0);
        if (jobs.length === 0) continue;
        log(
          `[meshbench] ${model}: ${jobs.map((j) => `${j.arm} ×${String(j.cases.length)}×${String(j.trials)}`).join(', ')}`,
        );
        try {
          const results = await generateModel({
            pack,
            modelId: model,
            jobs,
            runDir,
            seedBase,
            ...(llamaBin ? { llamaBin } : {}),
            ...(claudeBin ? { claudeBin } : {}),
            ...(codexBin ? { codexBin } : {}),
            ...(text(flags['source-home']) ? { sourceHome: text(flags['source-home'])! } : {}),
            allowDownload: flags['allow-download'] === true,
            keepHome: flags['keep-homes'] === true,
            resume: true,
            log,
          });
          for (const r of results) record.generation[r.contestant] = r;
        } catch (error) {
          log(
            `[meshbench] ${model} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await writeRecord(recordFile, record);
      }
    } finally {
      lease?.release();
    }
  };
  const trials = (model: string, local: number) => (referenceModel(model) ? 1 : local);
  const best = (model: string) => record.bestFormat[model] ?? 'parts';

  if (stages.includes('dev')) {
    await generate((model) =>
      DEV_FORMATS.map((arm) => ({ arm, cases: casesTagged(meta, 'dev', only), trials: 1 })),
    );
    if (judge && identifier) {
      const dev = contestantsOnDisk(runDir).filter(
        (c) => models.includes(parseContestant(c).model) && DEV_FORMATS.includes(armOf(c)),
      );
      await judgeVerdicts({
        runDir,
        manifest,
        contestants: dev,
        judge,
        identifier,
        concurrency,
        log,
      });
    }
    // The better of three.js and the parts document on the dev cases; OBJ is the floor, never chosen.
    for (const model of models) {
      if (list(flags['best-format']).some((p) => p.startsWith(`${model}=`))) continue;
      const rate = async (format: string) => {
        const contestant = contestantId(model, `${format}/guide`);
        // Dev cases only: the choice must never see a reported case.
        const rows = (await scoreContestant(runDir, contestant, meta, judge?.model ?? null)).filter(
          (r) => meta.get(r.caseId)?.tags.includes('dev'),
        );
        if (rows.length === 0) return -1;
        return judge
          ? rows.filter((r) => r.acceptable).length / rows.length
          : rows.reduce((n, r) => n + r.lint * (r.usable ? 1 : 0), 0) / rows.length;
      };
      const [three, parts] = [await rate('three'), await rate('parts')];
      record.bestFormat[model] = three > parts ? 'three' : 'parts';
      log(
        `[meshbench] ${model}: best format ${record.bestFormat[model]} (three ${three.toFixed(2)}, parts ${parts.toFixed(2)} on the dev cases)`,
      );
    }
    await writeRecord(recordFile, record);
  }
  if (stages.includes('oneshot')) {
    await generate((model) =>
      ONE_SHOT.map((arm) => ({
        arm,
        cases: casesTagged(meta, 'test', only),
        trials: trials(model, trialsOneShot),
      })),
    );
  }
  if (stages.includes('feedback')) {
    await generate((model) =>
      FEEDBACK.map((kind) => ({
        arm: `${best(model)}/${kind}`,
        cases: casesTagged(meta, 'grid', only),
        trials: trials(model, trialsFeedback),
      })),
    );
  }
  if (stages.includes('explore')) {
    await generate((model) =>
      [`${best(model)}/describe`, `${best(model)}/plan`, 'parts/schema'].map((arm) => ({
        arm,
        cases: casesTagged(meta, 'explore', only),
        trials: 1,
      })),
    );
  }

  // Every contestant of the selected models. A contestant holding only dev cases (obj/guide)
  // is judged but has no test rows, so the report leaves it out of the tables.
  const testContestants = () =>
    contestantsOnDisk(runDir).filter(
      (c) => models.length === 0 || models.includes(parseContestant(c).model),
    );

  if (stages.includes('judge') && judge && identifier) {
    await judgeVerdicts({
      runDir,
      manifest,
      contestants: testContestants(),
      judge,
      identifier,
      concurrency,
      log,
    });
  }

  const targeted = locals.flatMap((model) => [
    {
      name: `${model}:format`,
      control: contestantId(model, 'three/guide'),
      treatment: contestantId(model, 'parts/guide'),
    },
    {
      name: `${model}:feedback`,
      control: contestantId(model, `${best(model)}/retry`),
      treatment: contestantId(model, `${best(model)}/check`),
    },
    {
      name: `${model}:sight`,
      control: contestantId(model, `${best(model)}/check`),
      treatment: contestantId(model, `${best(model)}/look`),
    },
  ]);
  const pairwiseFile = (judgeName: string) =>
    join(runDir, 'pairwise', `${slug(judgeName)}.decided.json`);

  if (stages.includes('pairwise') && judge) {
    const official = testContestants().filter((c) => !isExploratory(c));
    const outcomes = new Map<string, LoadedOutcome[]>();
    for (const c of official)
      outcomes.set(
        c,
        (await loadContestant(runDir, c)).filter((o) =>
          meta.get(o.outcome.caseId)?.tags.includes('test'),
        ),
      );
    const pairs = schedulePairs({
      outcomes,
      familyOf: (id) => meta.get(id)?.family ?? 'unknown',
      rounds: Number(text(flags['pair-rounds']) ?? 2),
      targeted: targeted.filter((t) => outcomes.has(t.control) && outcomes.has(t.treatment)),
    });
    const decided = await judgePairs({ runDir, manifest, pairs, judge, concurrency, log });
    await writeFile(pairwiseFile(judge.model), `${JSON.stringify(decided.map(strip))}\n`);
    const secondName = text(flags['second-judge']) ?? MESHBENCH_SECOND_JUDGE;
    if (secondName !== 'none') {
      const frontier = pairs.filter(
        (p) =>
          referenceModel(parseContestant(p.x.contestant).model) ||
          referenceModel(parseContestant(p.y.contestant).model),
      );
      if (frontier.length > 0) {
        const second = judgeFor(
          secondName.startsWith('codex-') ? secondName : `codex-${secondName}`,
          claudeBin,
          codexBin,
        );
        const decidedSecond = await judgePairs({
          runDir,
          manifest,
          pairs: frontier,
          judge: second,
          concurrency,
          log,
        });
        await writeFile(
          pairwiseFile(second.model),
          `${JSON.stringify(decidedSecond.map(strip))}\n`,
        );
      }
    }
  }

  if (stages.includes('report')) {
    const contestants = testContestants();
    const scored = new Map<string, ScoredOutcome[]>();
    const entries = new Map<string, ViewerEntry[]>();
    const summaries = [];
    for (const contestant of contestants) {
      const loaded = (await loadContestant(runDir, contestant)).filter(
        (o) =>
          meta.get(o.outcome.caseId)?.tags.includes('test') ||
          DEV_FORMATS.includes(armOf(contestant)),
      );
      const rows: ScoredOutcome[] = [];
      const viewer: ViewerEntry[] = [];
      let infra = 0;
      for (const item of loaded) {
        const m = meta.get(item.outcome.caseId);
        if (!m) continue;
        const record = judge ? await readVerdict(item.file, judge.model) : null;
        const row = scoreOutcome(contestant, item.outcome, m, record);
        if (row) rows.push(row);
        else infra += 1;
        viewer.push({ loaded: item, scored: row, record });
      }
      const testRows = rows.filter((r) => meta.get(r.caseId)?.tags.includes('test'));
      scored.set(contestant, testRows);
      entries.set(contestant, viewer);
      if (testRows.length > 0) summaries.push(summarizeContestant(contestant, testRows, infra));
    }
    const bands = withBands(summaries);
    const decided: DecidedPair[] =
      judge && existsSync(pairwiseFile(judge.model))
        ? JSON.parse(await readFile(pairwiseFile(judge.model), 'utf8'))
        : [];
    const ratingIds = [
      ...new Set(decided.flatMap((d) => [d.pair.x.contestant, d.pair.y.contestant])),
    ].sort();
    const bt = decided.length ? rateContestants(ratingIds, toComparisons(decided)) : null;
    const byJudge = new Map<string, DecidedPair[]>();
    if (existsSync(join(runDir, 'pairwise'))) {
      for (const file of readdirSync(join(runDir, 'pairwise')).filter((f) =>
        f.endsWith('.decided.json'),
      )) {
        byJudge.set(
          file.replace(/\.decided\.json$/u, ''),
          JSON.parse(await readFile(join(runDir, 'pairwise', file), 'utf8')),
        );
      }
    }
    const contrastSpecs = targeted
      .filter((t) => scored.has(t.control) && scored.has(t.treatment))
      .map((t) => ({
        name: t.name.split(':')[1]!,
        model: t.name.split(':')[0]!,
        control: t.control,
        treatment: t.treatment,
      }));
    const validity = readValiditySummary(
      text(flags.validity) ?? join(runDir, 'validity'),
      judge?.model ?? '',
    );
    const calibration = judge ? await readCalibration(judge.model) : null;
    const summary: MeshbenchSummary = {
      schemaVersion: 1,
      runId,
      createdAt: record.createdAt,
      pack: record.pack,
      judge: judge?.model ?? 'none',
      identifier: identifier?.model ?? 'none',
      launchContext: MESHBENCH_LAUNCH_CONTEXT,
      device: captureDevice(),
      harnessCommit: record.harnessCommit,
      bestFormat: record.bestFormat,
      contestants: summaries.map((s) => ({
        ...s,
        band: bands.get(s.contestant) ?? 0,
        ...(bt?.contestants.find((r) => r.id === s.contestant)
          ? { rating: bt.contestants.find((r) => r.id === s.contestant)! }
          : {}),
      })),
      contrasts: contrasts(contrastSpecs, (c) => scored.get(c) ?? []),
      preferences: preferenceResults(decided, targeted),
      pairwise: bt,
      flipRate: decided.length ? flipRate(decided) : null,
      selfPreference: selfPreference(byJudge),
      validity,
      calibration,
      publishable: !!validity?.pass && !!calibration?.pass,
    };
    await writeFile(join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    await writeFile(
      join(runDir, 'report.md'),
      renderMeshbenchReport(summary, {
        exploratoryArms: contestants.filter(isExploratory).map(armOf),
      }),
    );
    const cases = [...meta]
      .filter(([, m]) => m.tags.includes('test') || m.tags.includes('dev'))
      .map(([id, m]) => {
        const first = [...entries.values()].flat().find((e) => e.loaded.outcome.caseId === id)
          ?.loaded.outcome.judgeInput;
        return {
          id,
          family: m.family,
          tier: m.tier,
          prompt: first?.context ?? m.label,
          ...(first?.checklist ? { checklist: first.checklist } : {}),
        };
      });
    const viewer = await writeViewer({ runDir, cases, contestants, entries });
    log(`[meshbench] report: ${join(runDir, 'report.md')}\n[meshbench] viewer: ${viewer}`);
  }
}

/** A decided pair without the loaded outcomes' bulk, keeping what the report reads. */
function strip(d: DecidedPair): DecidedPair {
  const slim = (o: LoadedOutcome) =>
    ({
      ...o,
      outcome: { caseId: o.outcome.caseId, trial: o.outcome.trial, usable: o.outcome.usable },
    }) as unknown as LoadedOutcome;
  return { ...d, pair: { ...d.pair, x: slim(d.pair.x), y: slim(d.pair.y) } };
}

async function scoreContestant(
  runDir: string,
  contestant: string,
  meta: Map<string, CaseMeta>,
  judgeName: string | null,
): Promise<ScoredOutcome[]> {
  const rows: ScoredOutcome[] = [];
  if (!existsSync(join(contestantDir(runDir, contestant), 'cases'))) return rows;
  for (const item of await loadContestant(runDir, contestant)) {
    const m = meta.get(item.outcome.caseId);
    if (!m) continue;
    const row = scoreOutcome(
      contestant,
      item.outcome,
      m,
      judgeName ? await readVerdict(item.file, judgeName) : null,
    );
    if (row) rows.push(row);
  }
  return rows;
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
