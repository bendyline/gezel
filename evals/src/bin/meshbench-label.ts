/**
 * Label blind pairs from a judged meshbench round, then score the judge against the labels.
 *
 *   pnpm eval:meshbench-label --run-id <id> [--rater <name>] [--target 180] [--port 0]
 *   pnpm eval:meshbench-label --run-id <id> --stats     # agreement; writes calibration-<judge>.json
 *
 * Labels go to evals/meshbench-labels/labels.jsonl, keyed by the models' file hashes.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MESHBENCH_OFFICIAL_JUDGE } from '../meshbench/judge.ts';
import { checklistScore } from '../meshbench/judge.ts';
import { type DecidedPair, loadContestant, readVerdict, slug } from '../meshbench/judging.ts';
import {
  agreement,
  pairIdOf,
  readLabels,
  sampleLabelTasks,
  serveLabels,
  writeCalibration,
} from '../meshbench/labels.ts';
import { assertKnownFlags, parseArgs } from './args.ts';

const text = (value: string | boolean | undefined) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  assertKnownFlags(flags, ['run-id', 'rater', 'target', 'port', 'stats', 'judge']);
  const runId = text(flags['run-id']);
  if (!runId) throw new Error('--run-id <id> names the judged round to label');
  const runDir = resolve(
    fileURLToPath(new URL('../../runs', import.meta.url)),
    `meshbench-${runId}`,
  );
  const judge = text(flags.judge) ?? MESHBENCH_OFFICIAL_JUDGE;
  const decidedFile = join(runDir, 'pairwise', `${slug(judge)}.decided.json`);
  if (!existsSync(decidedFile))
    throw new Error(`No pairwise verdicts by ${judge} in ${runDir}; run the pairwise stage first.`);
  const decided = JSON.parse(await readFile(decidedFile, 'utf8')) as DecidedPair[];

  // Prompts, sheets and the judge's absolute scores, from the round's outcomes.
  const contestants = [
    ...new Set(decided.flatMap((d) => [d.pair.x.contestant, d.pair.y.contestant])),
  ];
  const sheets = new Map<string, string>();
  const prompts = new Map<string, string>();
  const quality = new Map<string, number>();
  for (const contestant of contestants) {
    for (const item of await loadContestant(runDir, contestant)) {
      if (!item.glbSha256 || !item.sheet) continue;
      const key = `${contestant}#${item.glbSha256}`;
      sheets.set(key, item.sheet);
      prompts.set(item.outcome.caseId, item.outcome.judgeInput?.context ?? '');
      const record = await readVerdict(item.file, judge);
      if (record?.verdict && item.outcome.judgeInput?.checklist) {
        const v = record.verdict;
        quality.set(
          key,
          0.5 * checklistScore(item.outcome.judgeInput.checklist, v.checklist) +
            (0.5 * (v.axes.proportions + v.axes.construction + v.axes.appearance)) / 12,
        );
      }
    }
  }
  const withSheets = decided.map((d) => ({
    ...d,
    prompt: prompts.get(d.pair.caseId) ?? '',
    xSheet: d.pair.x.glbSha256
      ? (sheets.get(`${d.pair.x.contestant}#${d.pair.x.glbSha256}`) ?? null)
      : null,
    ySheet: d.pair.y.glbSha256
      ? (sheets.get(`${d.pair.y.contestant}#${d.pair.y.glbSha256}`) ?? null)
      : null,
  }));

  if (flags.stats) {
    const judged = new Map<string, number>();
    for (const d of withSheets) {
      if (d.y === null || d.judge === 'rule' || !d.pair.x.glbSha256 || !d.pair.y.glbSha256)
        continue;
      const id = pairIdOf(d.pair.caseId, d.prompt, d.pair.x.glbSha256, d.pair.y.glbSha256);
      // A label's x and y follow the pair's own order, so the judge's y needs no flipping.
      judged.set(id, d.y);
    }
    const labels = await readLabels();
    const result = agreement(labels, judged);
    await writeCalibration(judge, result);
    console.log(JSON.stringify(result, null, 2));
    console.log(
      result.pass
        ? '[labels] the judge agrees with the labels well enough to publish'
        : '[labels] not yet: see the numbers above',
    );
    return;
  }
  const tasks = sampleLabelTasks(
    withSheets,
    (contestant, sha) => quality.get(`${contestant}#${sha}`) ?? null,
    {
      target: Number(text(flags.target) ?? 180),
    },
  );
  await serveLabels({
    tasks,
    runId,
    rater: text(flags.rater) ?? 'owner',
    ...(text(flags.port) ? { port: Number(text(flags.port)) } : {}),
    log: (line) => console.log(line),
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
