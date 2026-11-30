/**
 * Is the meshbench judge measuring anything? Judges the pack's reference models clean (three
 * times), damaged in known ways, and changed in ways that must not matter, with a second judge
 * from another vendor alongside. Writes validity.json and validity.md.
 *
 *   pnpm eval:meshbench-validity [--run-id <id>] [--judge claude-opus-5-5] [--second-judge gpt-6.1-sol]
 *        [--identifier <model>] [--references a,b] [--retests 2] [--concurrency 2]
 *        [--pack <dir>] [--claude-bin <path>] [--codex-bin <path>]
 *
 * With --run-id the study is written to that round's `validity/`, where its report reads it.
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type VisionJudge,
  claudeVisionJudge,
  codexVisionJudge,
  resolveClaudeCli,
  resolveCodexCli,
} from '../bench/judge-cli.ts';
import {
  MESHBENCH_OFFICIAL_JUDGE,
  MESHBENCH_SECOND_JUDGE,
  MESHBENCH_VERDICT_EFFORT,
} from '../meshbench/judge.ts';
import { resolveMeshbenchPack } from '../meshbench/pack.ts';
import { runMeshbenchValidity } from '../meshbench/validity.ts';
import { assertKnownFlags, parseArgs } from './args.ts';

const text = (value: string | boolean | undefined) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function judgeFor(
  model: string,
  claudeBin?: string,
  codexBin?: string,
  effort: 'medium' | 'high' = MESHBENCH_VERDICT_EFFORT,
): VisionJudge {
  return model.startsWith('codex-') || model.startsWith('gpt-')
    ? codexVisionJudge(model.replace(/^codex-/u, ''), resolveCodexCli(codexBin), effort)
    : claudeVisionJudge(model, resolveClaudeCli(claudeBin), effort);
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  assertKnownFlags(flags, [
    'run-id',
    'judge',
    'second-judge',
    'identifier',
    'references',
    'retests',
    'concurrency',
    'pack',
    'claude-bin',
    'codex-bin',
  ]);
  const runs = fileURLToPath(new URL('../../runs', import.meta.url));
  const runId = text(flags['run-id']);
  const outDir = runId
    ? join(resolve(runs, `meshbench-${runId}`), 'validity')
    : resolve(runs, `meshbench-validity-${new Date().toISOString().slice(0, 10)}`);
  const claudeBin = text(flags['claude-bin']);
  const codexBin = text(flags['codex-bin']);
  const judge = judgeFor(text(flags.judge) ?? MESHBENCH_OFFICIAL_JUDGE, claudeBin, codexBin);
  const identifier = judgeFor(
    text(flags.identifier) ?? text(flags.judge) ?? MESHBENCH_OFFICIAL_JUDGE,
    claudeBin,
    codexBin,
    'medium',
  );
  const secondName = text(flags['second-judge']) ?? MESHBENCH_SECOND_JUDGE;
  const secondJudge = judgeFor(
    secondName.startsWith('claude-') ? secondName : `codex-${secondName.replace(/^codex-/u, '')}`,
    claudeBin,
    codexBin,
  );
  const validity = await runMeshbenchValidity({
    pack: resolveMeshbenchPack(text(flags.pack)),
    outDir,
    judge,
    identifier,
    secondJudge,
    retests: Number(text(flags.retests) ?? 2),
    concurrency: Number(text(flags.concurrency) ?? 2),
    only:
      typeof flags.references === 'string' ? flags.references.split(',').map((s) => s.trim()) : [],
    log: (line) => console.log(line),
  });
  console.log(`[validity] ${validity.pass ? 'PASS' : 'FAIL'}: ${join(outDir, 'validity.md')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});
