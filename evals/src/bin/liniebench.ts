/**
 * liniebench: how well models review code for security in Linie, and which way of asking works best.
 *
 *   pnpm eval:liniebench --run-id <id> --models qwen4-35b-a3b-q4,claude-opus-5-5 [--arms product,bundles]
 *
 * Linie's pack (`../linie/packages/bench`, built with `pnpm build` there) owns the cases, the answer
 * keys and the arms; this harness owns models, statistics and the report. There is no judge.
 * Output: `evals/runs/liniebench-<id>/` with report.md, summary.json and every outcome. Running the
 * same id again continues, and adds models or arms.
 *
 * Flags:
 *   --models <a,b>          catalog ids, or references such as claude-opus-5-5 and codex-<model>
 *   --arms <a,b>            ways to review (default: product, which is what people get)
 *   --fixtures <set|dir>    another set of the pack (`dev`), or a folder such as the private holdout
 *   --tags <a,b>, --cases <a,b>   run fewer cases; `quick` is the short run
 *   --trials <n>            for local models (default: what the pack asks for); references run once
 *   --pack <dir>            the built pack (default GEZEL_LINIEBENCH_PACK or the sibling checkout)
 *   --llama-bin, --source-home, --allow-download, --claude-bin, --codex-bin, --seed-base, --keep-homes
 *                           as for eval:meshbench
 *   --report                only write the report again
 */
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchCaseOutcome } from '@bendyline/gezel/eval';
import { referenceModel } from '../bench/cli-endpoint.ts';
import { resolveClaudeCli, resolveCodexCli } from '../bench/judge-cli.ts';
import { describePack, readOutcomes } from '../bench/pack-launch.ts';
import { acquireEvalDeviceLock } from '../eval-device-lock.ts';
import {
  LINIEBENCH_LAUNCH_CONTEXT,
  LINIEBENCH_PROFILE,
  PRODUCT_ARM,
  resolveLiniebenchPack,
} from '../liniebench/pack.ts';
import { renderReport, summarizeRound } from '../liniebench/report.ts';
import { type ArmJob, generateModel } from '../meshbench/generate.ts';
import { resolveLlamaBinary } from '../native-bin.ts';
import { assertKnownFlags, parseArgs } from './args.ts';

const KNOWN_FLAGS = [
  ...['run-id', 'models', 'arms', 'fixtures', 'tags', 'cases', 'trials', 'pack', 'llama-bin'],
  ...['source-home', 'allow-download', 'claude-bin', 'codex-bin', 'seed-base', 'keep-homes'],
  'report',
];

interface RunRecord {
  pack: { version: string; sha256: string | null };
}

const text = (value: string | boolean | undefined) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const list = (value: string | boolean | undefined) =>
  (text(value) ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
const log = (line: string) => console.log(line);

async function readRound(runDir: string): Promise<Map<string, BenchCaseOutcome[]>> {
  const outcomes = new Map<string, BenchCaseOutcome[]>();
  for (const entry of readdirSync(runDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.includes('@')) continue;
    const found = await readOutcomes(join(runDir, entry.name, 'cases'));
    outcomes.set(
      entry.name.replace('~', '/'),
      found.map(({ outcome }) => outcome),
    );
  }
  return outcomes;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  assertKnownFlags(flags, KNOWN_FLAGS);
  const runId = text(flags['run-id']) ?? new Date().toISOString().slice(0, 10);
  const runDir = resolve(
    fileURLToPath(new URL('../../runs', import.meta.url)),
    `liniebench-${runId}`,
  );
  await mkdir(runDir, { recursive: true });
  const pack = resolveLiniebenchPack(text(flags.pack), text(flags.fixtures));
  const manifest = await describePack(pack);

  // Scores compare only within one version of the pack and one set of cases.
  const recordFile = join(runDir, 'run.json');
  const record: RunRecord = {
    pack: { version: manifest.version, sha256: manifest.fixtures?.sha256 ?? null },
  };
  if (existsSync(recordFile)) {
    const before = JSON.parse(await readFile(recordFile, 'utf8')) as RunRecord;
    if (JSON.stringify(before.pack) !== JSON.stringify(record.pack)) {
      throw new Error('The pack or its cases changed since this round began: use a new --run-id.');
    }
  }
  await writeFile(recordFile, `${JSON.stringify(record, null, 2)}\n`);

  const models = flags.report === true ? [] : list(flags.models);
  if (models.length === 0 && flags.report !== true) throw new Error('--models is required');
  const arms = list(flags.arms).length > 0 ? list(flags.arms) : [PRODUCT_ARM];
  const unknown = arms.filter((arm) => !manifest.arms?.some(({ id }) => id === arm));
  if (unknown.length > 0) {
    throw new Error(
      `No arm ${unknown.join(', ')}. The pack has ${(manifest.arms ?? []).map(({ id }) => id).join(', ')}.`,
    );
  }
  const only = { tags: list(flags.tags), cases: list(flags.cases) };
  const cases = manifest.tasks.flatMap((task) =>
    task.cases
      .filter(
        (item) =>
          only.tags.every((tag) => item.tags?.includes(tag)) &&
          (only.cases.length === 0 || only.cases.includes(item.id)),
      )
      .map((item) => item.id),
  );
  if (cases.length === 0) throw new Error('No case fits');
  const packTrials = Math.max(...manifest.tasks.map((task) => task.trials));
  const trials = Number(text(flags.trials) ?? packTrials);
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials needs a whole number');

  const locals = models.filter((model) => !referenceModel(model));
  const llamaBin =
    locals.length > 0 ? resolveLlamaBinary(text(flags['llama-bin'])).path : undefined;
  const references = models.map((model) => referenceModel(model)?.cli);
  const claudeBin = references.includes('claude')
    ? resolveClaudeCli(text(flags['claude-bin']))
    : undefined;
  const codexBin = references.includes('codex')
    ? resolveCodexCli(text(flags['codex-bin']))
    : undefined;
  const sourceHome = text(flags['source-home']);
  const lease = locals.length > 0 ? acquireEvalDeviceLock() : null;
  try {
    for (const modelId of models) {
      const jobs: ArmJob[] = arms.map((arm) => ({
        ...{ arm, cases },
        trials: referenceModel(modelId) ? 1 : trials,
      }));
      log(`[liniebench] ${modelId}: ${arms.join(', ')} on ${String(cases.length)} cases`);
      try {
        await generateModel({
          ...{ pack, modelId, jobs, runDir, log },
          profile: {
            ...LINIEBENCH_PROFILE,
            // Arms ask many of the same questions.
            extraArgs: ['--answers', join(runDir, 'answers', modelId)],
          },
          seedBase: Number(text(flags['seed-base']) ?? 1000),
          ...(llamaBin ? { llamaBin } : {}),
          ...(claudeBin ? { claudeBin } : {}),
          ...(codexBin ? { codexBin } : {}),
          ...(sourceHome ? { sourceHome } : {}),
          allowDownload: flags['allow-download'] === true,
          keepHome: flags['keep-homes'] === true,
          resume: true,
        });
      } catch (error) {
        log(`[liniebench] ${modelId} failed: ${error instanceof Error ? error.message : error}`);
        process.exitCode = 1;
      }
    }
  } finally {
    lease?.release();
  }

  const summary = summarizeRound(manifest, await readRound(runDir), {
    runId,
    launchContext: LINIEBENCH_LAUNCH_CONTEXT,
  });
  await writeFile(join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const report = renderReport(summary, manifest);
  await writeFile(join(runDir, 'report.md'), report);
  log(`\n${report}\nWrote ${runDir}`);
}

await main();
