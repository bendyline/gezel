/**
 * Generating meshbench outcomes. A contestant is a model asked one way (an arm): its outcomes go
 * under `<runDir>/<model>@<arm>/cases/`. Each local model gets one trial daemon for all its arms,
 * so a 27B model loads once; a frontier reference runs behind the CLI endpoint with pictures
 * allowed for look-and-fix rounds.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BenchEvent } from '@bendyline/gezel/eval';
import { referenceModel, startCliEndpoint } from '../bench/cli-endpoint.ts';
import { type PackCommand, readOutcomes, runPackTrial } from '../bench/pack-launch.ts';
import { startTrialEndpoint } from '../bench/trial-daemon.ts';
import {
  cloneModelDirIntoTrial,
  defaultCacheRoot,
  ensureWarmModel,
  findReadOnlyModelDir,
  isModelInstalled,
  linkModelIntoTrial,
} from '../model-cache.ts';
import { chatModelInstallIdentity } from '../model-sources.ts';

/** Room for a primer, a long answer, thinking, and a repair round with pictures (see MESHBENCH.md). */
export const MESHBENCH_LAUNCH_CONTEXT = 65_536;

export interface ArmJob {
  readonly arm: string;
  readonly cases: readonly string[];
  readonly trials: number;
}

export interface ContestantResult {
  readonly contestant: string;
  readonly model: string;
  readonly arm: string;
  readonly outcomes: number;
  readonly infraRetried: number;
  readonly seconds: number;
  readonly catalogVersion?: string;
  readonly error?: string;
}

/** `<model>@<arm>`, and the directory it lives in (an arm's slash cannot be in a name). */
export const contestantId = (model: string, arm: string) => `${model}@${arm}`;
export const contestantDir = (runDir: string, contestant: string) =>
  join(runDir, contestant.replace('/', '~'));
export function parseContestant(id: string): { model: string; arm: string } {
  const at = id.lastIndexOf('@');
  if (at <= 0) throw new Error(`not a contestant id: ${id}`);
  return { model: id.slice(0, at), arm: id.slice(at + 1) };
}

/** What differs between the benchmarks that run a pack's arms this way. */
export interface ArmBenchProfile {
  /** For log lines and temporary folders. */
  readonly name: string;
  readonly launchContext: number;
  /** Flags the pack takes beside `--arm`. */
  readonly extraArgs: readonly string[];
  readonly allowImages: boolean;
}

const MESHBENCH_PROFILE: ArmBenchProfile = {
  name: 'meshbench',
  launchContext: MESHBENCH_LAUNCH_CONTEXT,
  extraArgs: ['--context', String(MESHBENCH_LAUNCH_CONTEXT), '--split', 'all'],
  allowImages: true,
};

export interface GenerateModelOptions {
  /** Meshbench's own when absent. */
  readonly profile?: ArmBenchProfile;
  readonly pack: PackCommand;
  readonly modelId: string;
  readonly jobs: readonly ArmJob[];
  readonly runDir: string;
  readonly seedBase: number;
  readonly llamaBin?: string;
  readonly claudeBin?: string;
  readonly codexBin?: string;
  readonly sourceHome?: string;
  readonly allowDownload: boolean;
  readonly keepHome: boolean;
  /** Skip a trial whose outcomes for every case already exist (resume). */
  readonly resume: boolean;
  readonly log: (line: string) => void;
}

async function materializeModel(
  options: GenerateModelOptions & { llamaBin: string },
  home: string,
): Promise<void> {
  const cacheRoot = defaultCacheRoot();
  const engine = 'llama-cpp';
  if (await isModelInstalled(cacheRoot, engine, options.modelId)) {
    await ensureWarmModel({
      cacheRoot,
      engine,
      modelId: options.modelId,
      llamaBin: options.llamaBin,
      offline: !options.allowDownload,
      log: options.log,
    });
    await linkModelIntoTrial({ cacheRoot, trialHome: home, engine, modelId: options.modelId });
    return;
  }
  const sourceDir = options.sourceHome
    ? await findReadOnlyModelDir({
        sourceHome: options.sourceHome,
        engine,
        modelId: options.modelId,
      })
    : null;
  if (sourceDir) {
    const { name } = options.profile ?? MESHBENCH_PROFILE;
    options.log(`[${name}] ${options.modelId}: cloning read-only from ${sourceDir}`);
    await cloneModelDirIntoTrial({ sourceDir, trialHome: home, engine, modelId: options.modelId });
    return;
  }
  if (!options.allowDownload) {
    throw new Error(
      `${options.modelId} is not in the eval cache (${cacheRoot})${options.sourceHome ? ` or ${options.sourceHome}` : ''}. Pass --allow-download, or --source-home <home> to borrow an installed copy.`,
    );
  }
  await ensureWarmModel({
    cacheRoot,
    engine,
    modelId: options.modelId,
    llamaBin: options.llamaBin,
    log: options.log,
  });
  await linkModelIntoTrial({ cacheRoot, trialHome: home, engine, modelId: options.modelId });
}

function describeEvent(event: BenchEvent): string | null {
  if (event.type === 'start')
    return `start: ${String(event.cases)} cases, context ${String(event.contextWindow)}`;
  if (event.type === 'case-done') {
    const status = event.error
      ? `${event.error} failure`
      : event.usable
        ? 'built'
        : 'nothing built';
    return `${event.caseId}: ${status} (${String(Math.round(event.ms / 100) / 10)}s)`;
  }
  return null;
}

/** Cases of one trial whose outcome file is already on disk. */
async function finishedCases(dir: string, trial: number): Promise<Set<string>> {
  const done = new Set<string>();
  for (const { outcome } of await readOutcomes(dir)) {
    if (outcome.trial === trial && outcome.error?.class !== 'infra') done.add(outcome.caseId);
  }
  return done;
}

interface Target {
  readonly endpoint: string;
  readonly model: string;
  readonly token?: string;
  readonly caFile?: string;
}

async function runJobs(
  options: GenerateModelOptions,
  target: Target,
  log: (line: string) => void,
): Promise<ContestantResult[]> {
  const { extraArgs } = options.profile ?? MESHBENCH_PROFILE;
  const results: ContestantResult[] = [];
  for (const job of options.jobs) {
    const contestant = contestantId(options.modelId, job.arm);
    const dir = contestantDir(options.runDir, contestant);
    const casesDir = join(dir, 'cases');
    await mkdir(casesDir, { recursive: true });
    const started = Date.now();
    let infraRetried = 0;
    try {
      for (let trial = 0; trial < job.trials; trial += 1) {
        const done = options.resume ? await finishedCases(casesDir, trial) : new Set<string>();
        const todo = job.cases.filter((id) => !done.has(id));
        if (todo.length === 0) continue;
        const request = (cases: readonly string[]) => ({
          endpoint: target.endpoint,
          model: target.model,
          ...(target.token ? { token: target.token } : {}),
          ...(target.caFile ? { caFile: target.caFile } : {}),
          trial,
          seed: options.seedBase + trial,
          tasks: [],
          cases,
          outDir: casesDir,
          extraArgs: ['--arm', job.arm, ...extraArgs],
          stderrPath: join(dir, 'pack.log'),
        });
        await runPackTrial(options.pack, {
          ...request(todo),
          onEvent: (event) => {
            const line = describeEvent(event);
            if (line) log(`${job.arm} t${String(trial)} ${line}`);
          },
        });
        // An endpoint failure says nothing about the model: run those cases once more.
        const infra = (await readOutcomes(casesDir))
          .filter(
            ({ outcome }) =>
              outcome.trial === trial &&
              todo.includes(outcome.caseId) &&
              outcome.error?.class === 'infra',
          )
          .map(({ outcome }) => outcome.caseId);
        if (infra.length > 0) {
          log(
            `${job.arm} t${String(trial)} retrying ${String(infra.length)} cases after endpoint failures`,
          );
          infraRetried += infra.length;
          await runPackTrial(options.pack, request(infra));
        }
      }
      results.push({
        contestant,
        model: options.modelId,
        arm: job.arm,
        outcomes: (await readOutcomes(casesDir)).length,
        infraRetried,
        seconds: Math.round((Date.now() - started) / 1000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`${job.arm} failed: ${message.slice(0, 400)}`);
      results.push({
        contestant,
        model: options.modelId,
        arm: job.arm,
        outcomes: (await readOutcomes(casesDir)).length,
        infraRetried,
        seconds: Math.round((Date.now() - started) / 1000),
        error: message.slice(0, 2000),
      });
    }
  }
  return results;
}

/** Every arm job for one model, on one daemon (or one CLI endpoint for a frontier reference). */
export async function generateModel(options: GenerateModelOptions): Promise<ContestantResult[]> {
  const { name, launchContext, allowImages } = options.profile ?? MESHBENCH_PROFILE;
  const log = (line: string) => options.log(`[${name}] ${options.modelId}: ${line}`);
  const reference = referenceModel(options.modelId);
  if (reference) {
    const endpoint = await startCliEndpoint({
      modelId: options.modelId,
      reference,
      contextWindow: launchContext,
      claudeBin: options.claudeBin ?? 'claude',
      codexBin: options.codexBin ?? 'codex',
      callLog: join(options.runDir, `${options.modelId}.cli-calls.jsonl`),
      allowImages,
      timeoutMs: 20 * 60_000,
      log,
    });
    log(`${reference.cli} CLI (${reference.model}) at ${endpoint.baseUrl}`);
    try {
      return await runJobs(options, { endpoint: endpoint.baseUrl, model: options.modelId }, log);
    } finally {
      await endpoint.close();
    }
  }
  const llamaBin = options.llamaBin;
  if (!llamaBin) throw new Error(`no llama-server binary to run ${options.modelId} on`);
  const home = await mkdtemp(join(tmpdir(), `gezel-${name}-${options.modelId}-`));
  const catalogVersion = chatModelInstallIdentity(options.modelId, 'llama-cpp')?.catalogVersion;
  try {
    await materializeModel({ ...options, llamaBin }, home);
    await mkdir(options.runDir, { recursive: true });
    const target = await startTrialEndpoint({
      home,
      provider: 'llama-cpp',
      modelId: options.modelId,
      launchContext,
      llamaBin,
      daemonLogPath: join(options.runDir, `${options.modelId}.daemon.log`),
      log,
    });
    try {
      const results = await runJobs(
        options,
        {
          endpoint: target.endpoint,
          model: target.model,
          token: target.token,
          ...(target.caFile ? { caFile: target.caFile } : {}),
        },
        log,
      );
      return results.map((r) => (catalogVersion ? { ...r, catalogVersion } : r));
    } finally {
      await target.close();
    }
  } finally {
    if (options.keepHome) log(`trial home kept at ${home}`);
    else if (existsSync(home))
      await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}
