#!/usr/bin/env node
/**
 * Publish the 2026-11-27 Windows Spark-X2.6 and Ternary Bonsai sweep from its local evidence.
 *
 *   node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-bonsai-scorecard.mjs --prepare [--gilde-repo=<gilde checkout>]
 *   node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-bonsai-scorecard.mjs
 *   node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-bonsai-scorecard.mjs --check
 *
 * `--prepare` freezes what later code could change into the archive's
 * `publication-inputs.json`: the judge plan from the scenario registry, each
 * judged deliverable's hash, and the model install records checked against
 * the Gilde commit the run read. Neither model is in a published Gilde
 * release, so the run pointed GEZEL_GILDE_DATA_DIR at a local checkout, and
 * `--prepare` reads that commit through git rather than the working tree,
 * which has moved since. The default mode reads only frozen evidence. It never
 * runs inference, the judge or a rescore.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ScorecardDatasetSchema } from '../packages/core/src/scorecard/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicationId = '2026-11-27-windows-spark-bonsai-native-0-1-63';
const comparedId = '2026-11-11-windows-small-outcome-bare';
const sourceRoot = `evals/runs/scorecard-${publicationId}`;
const destination = `docs/handboek/assets/scorecards/${publicationId}`;
const shardPath = `packages/core/src/scorecard/data/runs/${publicationId}.json`;
const comparedShardPath = `packages/core/src/scorecard/data/runs/${comparedId}.json`;
const inputsName = 'publication-inputs.json';
/**
 * The harness ran from the working tree at the start: f6fe5ac2 plus the
 * November publication and the scorecard-writer change, which were committed
 * as 5f5e2d87 while this round ran. The daemon and every package it loads ran
 * from dist built before f6fe5ac2: core, inference, mcp and service dist were
 * last written on 2026-11-27 between 16:23Z and 16:27Z, after f3e73d23 and
 * before f6fe5ac2 (17:02Z), and none has been rewritten since. f6fe5ac2 changed
 * the llama.cpp offload planner and reasoning depth, so it matters here: the
 * Bonsai offload plan below is the planner as of f3e73d23.
 */
const harnessCommit = '5f5e2d87';
const builtFrom = 'f3e73d23';
const gildeCommit = '58019bd1b4ea7d90c326fcb971973b3b3062683a';
const gildeVersion = '0.3.0+local.58019bd1b';
const nativeRelease = '0.1.63';
const llamaRevision = 'b1b770d90d94cad9e9ea5b993bdbc383a522fb28';
const llamaBuild = '12359';
const judgeId = 'anthropic-cli/claude-sonnet-5-5';
const hostname = 'mikeam-gdev';
const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const check = args.includes('--check');
const prepare = args.includes('--prepare');
assert(!(check && prepare), 'Choose --prepare or --check, not both');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const n = (value) => value.toLocaleString('en-US');
const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;
const at = (iso) => Date.parse(iso);

/**
 * Power state, in UTC, from the G-Helper log (`%APPDATA%\GHelper\log.txt`,
 * local time UTC-8). The plugged-in mode was Turbo ("Mode = 1") from
 * 2026-11-27 7:31:47 AM, an hour before the first trial, to the end. The one
 * change was "Power Mode StatusChange: Offline" at 2026-11-30 4:21:03 PM and
 * "Online" at 4:21:11 PM: eight seconds on battery, four of them in Balanced.
 * The Kernel-Power log has no Modern Standby (506/507) or sleep event in the
 * window; its other power-source events (105) have no G-Helper offline
 * transition beside them.
 */
const TURBO_FROM = '2026-11-27T15:31:47Z';
const BATTERY_BLIP = { from: '2026-12-01T00:21:03Z', to: '2026-12-01T00:21:11Z' };
const PERIOD = {
  id: 'turbo-77w',
  label: 'Plugged in, G-Helper Turbo · about 77 W GPU limit',
};
const overlaps = (trial, window) =>
  at(trial.startedAt) < at(window.to) && at(trial.finishedAt) > at(window.from);

const sourceFiles = {};
function evidence(name) {
  const path = resolve(root, sourceRoot, name);
  const bytes = readFileSync(path);
  sourceFiles[name] = sha(bytes);
  return bytes;
}
const json = (bytes) => JSON.parse(bytes.toString('utf8').replace(/^﻿/, ''));
const prior = JSON.parse(readFileSync(resolve(root, shardPath), 'utf8'));
const priorRun = prior.runs[0];
assert.equal(prior.runs.length, 1);
assert.equal(priorRun.id, publicationId);
const suites = priorRun.suites;
assert.deepEqual(suites, ['core', 'productivity', 'developer', 'complex-work']);
const models = [...new Set(prior.results.map((result) => result.modelId))].sort();
assert.deepEqual(models, ['spark-x2.6-4b-q4', 'ternary-bonsai-2.5-27b-q2']);
const scenarioCount = suites.reduce((sum, id) => sum + priorRun.scenariosBySuite[id].length, 0);
assert.equal(scenarioCount, 43);
const planned = models.length * scenarioCount * 3;

/** Trial directories in the order the cell summaries list them. */
function trialDirs() {
  const out = [];
  for (const modelId of models) {
    for (const suiteId of suites) {
      for (const scenarioId of priorRun.scenariosBySuite[suiteId]) {
        const cell = `${modelId}/${suiteId}/${scenarioId}`;
        const summary = json(evidence(`${cell}/summary.json`));
        const present = readdirSync(resolve(root, sourceRoot, cell)).filter((name) =>
          statSync(resolve(root, sourceRoot, cell, name)).isDirectory(),
        );
        assert.deepEqual(
          present.toSorted(),
          summary.trialIds.toSorted(),
          `Stray trials in ${cell}`,
        );
        assert.equal(summary.trialIds.length, 3, `${cell} needs three trials`);
        for (const trialId of summary.trialIds)
          out.push({ modelId, suiteId, scenarioId, trialId, dir: `${cell}/${trialId}` });
      }
    }
  }
  return out;
}

/** Mirrors evals/src/trial-llm-judge.ts `resolveJudgeArtifact` at the run's commit. */
function resolveJudgeArtifact(runDir, rubric) {
  if (rubric.rubric === 'scenario') {
    const walk = (dir) => {
      let names;
      try {
        names = readdirSync(dir);
      } catch {
        return null;
      }
      for (const name of names) {
        const full = join(dir, name);
        let stats;
        try {
          stats = statSync(full);
        } catch {
          continue;
        }
        const found = stats.isDirectory()
          ? walk(full)
          : name === rubric.artifactBasename
            ? full
            : null;
        if (found) return found;
      }
      return null;
    };
    return walk(join(runDir, 'workspace')) ?? walk(join(runDir, 'artifacts'));
  }
  let projects;
  try {
    projects = readdirSync(join(runDir, 'workspace'));
  } catch {
    return null;
  }
  for (const project of projects) {
    const candidate = join(runDir, 'workspace', project, rubric.htmlDeliverable);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not in this project.
    }
  }
  return null;
}

if (prepare) {
  const gildeRepo = resolve(flag('gilde-repo') ?? resolve(root, '..', 'gilde'));
  const git = (...gitArgs) =>
    execFileSync('git', ['-C', gildeRepo, ...gitArgs], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  const atCommit = (path) => git('show', `${gildeCommit}:${path}`);
  assert.equal(git('rev-parse', `${gildeCommit}^{commit}`).trim(), gildeCommit);
  assert.equal(JSON.parse(atCommit('package.json')).version, gildeVersion.split('+')[0]);
  const dataTree = git('rev-parse', `${gildeCommit}:data`).trim();
  const { SCENARIOS } = await import(
    pathToFileURL(resolve(root, 'evals/src/scenarios/index.ts')).href
  );
  const { suiteScenarios } = await import(pathToFileURL(resolve(root, 'evals/src/suites.ts')).href);
  const rubrics = {};
  for (const suiteId of suites) {
    assert.deepEqual(
      suiteScenarios(suiteId).map((scenario) => scenario.id),
      priorRun.scenariosBySuite[suiteId],
      `${suiteId} membership moved since the run`,
    );
    for (const scenarioId of priorRun.scenariosBySuite[suiteId]) {
      const scenario = SCENARIOS[scenarioId];
      rubrics[scenarioId] = scenario.judge
        ? {
            rubric: 'scenario',
            artifactBasename: scenario.judge.artifactBasename,
            artifactKind: scenario.judge.artifactKind ?? null,
            axes: scenario.judge.axes ?? null,
          }
        : scenario.htmlDeliverable
          ? { rubric: 'default-html', htmlDeliverable: scenario.htmlDeliverable }
          : null;
    }
  }
  const artifacts = {};
  for (const trial of trialDirs()) {
    const rubric = rubrics[trial.scenarioId];
    if (!rubric) continue;
    const runDir = resolve(root, sourceRoot, trial.dir);
    const found = resolveJudgeArtifact(runDir, rubric);
    artifacts[trial.trialId] = found
      ? {
          path: found.slice(runDir.length + 1).replaceAll('\\', '/'),
          bytes: statSync(found).size,
          sha256: sha(readFileSync(found)),
        }
      : null;
  }
  const entries = git('ls-tree', '-r', '--name-only', gildeCommit, 'data/chat-models').split('\n');
  const installs = {};
  for (const modelId of models) {
    const record = JSON.parse(
      readFileSync(
        join(
          homedir(),
          '.gezel-eval-cache',
          'engines',
          'llama-cpp',
          'models',
          modelId,
          'manifest.json',
        ),
        'utf8',
      ),
    );
    const identityPath = entries.find((path) => path.endsWith(`/${modelId}/manifest.json`));
    assert(identityPath, `${modelId} is not in Gilde ${gildeCommit}`);
    const identity = JSON.parse(atCommit(identityPath));
    const version = JSON.parse(
      atCommit(
        identityPath.replace(/manifest\.json$/, `versions/${record.catalogVersion}/manifest.json`),
      ),
    );
    assert.equal(record.id, modelId);
    assert.equal(record.name, identity.name, `${modelId} name differs from Gilde`);
    assert.equal(record.weightsFilename, version.llamaCpp.filename, `${modelId} weights differ`);
    assert.equal(record.sha256, version.llamaCpp.sha256, `${modelId} weights hash differs`);
    const mmproj = version.llamaCpp.mmproj ?? null;
    assert.equal(record.mmprojFilename ?? null, mmproj?.filename ?? null);
    if (mmproj) assert.equal(record.fileSha256[mmproj.filename], mmproj.sha256);
    installs[modelId] = {
      name: record.name,
      quantization: record.quantization,
      catalogVersion: record.catalogVersion,
      huggingfaceRepo: record.huggingfaceRepo,
      huggingfaceRevision: version.llamaCpp.revision ?? null,
      weightsFilename: record.weightsFilename,
      weightsSha256: record.sha256,
      mmproj: mmproj ? { filename: mmproj.filename, sha256: mmproj.sha256 } : null,
      installedAt: record.installedAt,
      architecture: record.architecture ?? null,
      catalogParameterSize: identity.parameterSize ?? null,
      catalogContextWindow: identity.contextWindow ?? null,
      catalogKvBytesPerTokenF16: identity.kvBytesPerTokenF16 ?? null,
    };
  }
  const inputs = {
    schemaVersion: 1,
    publicationId,
    harnessCommit,
    gilde: {
      version: gildeVersion,
      source: 'Local checkout read through GEZEL_GILDE_DATA_DIR; no published release',
      commit: gildeCommit,
      dataTree,
    },
    rubrics,
    artifacts,
    installs,
  };
  writeFileSync(resolve(root, sourceRoot, inputsName), `${JSON.stringify(inputs, null, 2)}\n`);
  console.log(
    JSON.stringify({
      mode: 'prepared',
      judgeable: Object.keys(artifacts).length,
      withArtifact: Object.values(artifacts).filter(Boolean).length,
      models: Object.keys(installs).length,
    }),
  );
  process.exit(0);
}

const inputs = json(evidence(inputsName));
assert.equal(inputs.harnessCommit, harnessCommit);
assert.equal(inputs.gilde.version, gildeVersion);
assert.equal(inputs.gilde.commit, gildeCommit);
const judgeReport = json(evidence('judge-report.json'));
assert.deepEqual(judgeReport.judgeModels, ['claude-sonnet-5-5']);
const reportByTrial = new Map(judgeReport.perTrial.map((entry) => [entry.trialId, entry]));

const LAUNCH = /\[llama-server\] launch (\{.*\})\s*$/;
const OFFLOAD = /offload plan \(([^)]+)\): (.*)$/;
const sanitize = (value) => {
  if (typeof value === 'string')
    return value
      .replaceAll(`${root.replaceAll('\\', '/')}/`, '')
      .replaceAll(`${root}\\`, '')
      .replaceAll(hostname, '<host>')
      .replace(/\b[A-Za-z]:\\Program Files(?: \(x86\))?\\/g, '<program-files>\\')
      .replace(/\b[A-Za-z]:[\\/][^\s"'<>)]*/g, '<local-path>');
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [sanitize(k), sanitize(v)]));
  return value;
};

const trials = trialDirs().map((entry) => {
  const files = {};
  const read = (name) => {
    const bytes = evidence(`${entry.dir}/${name}`);
    files[name] = sourceFiles[`${entry.dir}/${name}`];
    return bytes;
  };
  const result = json(read('result.json'));
  const metrics = json(read('metrics.json'));
  const host = json(read('host.json'));
  const log = read('daemon.log').toString('utf8');
  const judgePath = resolve(root, sourceRoot, entry.dir, 'llm-judge.json');
  const judge = existsSync(judgePath) ? json(read('llm-judge.json')) : null;
  assert.equal(result.trialId, entry.trialId);
  assert.equal(result.modelId, entry.modelId);
  assert.equal(result.scenarioId, entry.scenarioId);
  assert.equal(host.frameworkVariant, 'cuda');
  assert.equal(host.frameworkBuild.revision, llamaRevision);
  assert.equal(host.frameworkBuild.buildNumber, llamaBuild);
  const launches = [];
  const offload = new Set();
  for (const line of log.split(/\r?\n/)) {
    const launch = LAUNCH.exec(line);
    if (launch) launches.push(JSON.parse(launch[1]));
    const plan = OFFLOAD.exec(line);
    if (plan && plan[1] === entry.modelId) offload.add(plan[2]);
  }
  for (const launch of launches) {
    assert.equal(launch.nativeRelease, nativeRelease);
    assert.equal(launch.backend, 'cuda');
    assert.equal(launch.upstreamRevision, llamaRevision);
    assert.equal(launch.cudaToolkit, '12.8');
    assert.equal(launch.model, entry.modelId);
  }
  const engineRan = launches.length > 0;
  assert(engineRan || result.failureClass === 'infra', `${entry.trialId} never launched an engine`);
  const outcome = {
    success: result.success,
    failureMode: result.failureMode ?? null,
    failureClass: result.success ? null : result.failureClass,
    failureClassRule: result.success ? null : result.failureClassRule,
    reason: result.reason,
  };
  if (!result.success) assert(['model', 'infra'].includes(result.failureClass));
  const rubricPlan = inputs.rubrics[entry.scenarioId];
  const planned = rubricPlan ? inputs.artifacts[entry.trialId] : undefined;
  let review;
  if (!rubricPlan) {
    assert.equal(judge, null, `${entry.trialId} judged without a rubric`);
    review = { status: 'notApplicable' };
  } else if (!judge) {
    assert.equal(planned, null, `${entry.trialId} has a deliverable but no review`);
    assert(!reportByTrial.has(entry.trialId));
    review = { status: 'noArtifact', rubricId: rubricIdFor(rubricPlan, entry.scenarioId) };
  } else {
    assert(planned, `${entry.trialId} reviewed without a deliverable`);
    evidence(`${entry.dir}/${planned.path}`);
    assert.equal(sourceFiles[`${entry.dir}/${planned.path}`], planned.sha256);
    const fromReport = reportByTrial.get(entry.trialId);
    assert(fromReport, `${entry.trialId} missing from the judge report`);
    assert.equal(fromReport.meanScore, judge.meanScore);
    assert.equal(fromReport.rubric, rubricPlan.rubric);
    assert.deepEqual(fromReport.scoreAxes, judge.scoreAxes);
    assert.equal(judge.judgeProvider, 'anthropic-cli');
    assert.equal(judge.judgeModel, 'claude-sonnet-5-5');
    const axes = Object.values(judge.scoreAxes);
    assert(axes.length > 0 && axes.every((n) => Number.isInteger(n) && n >= 0 && n <= 10));
    assert(Math.abs(mean(axes) - judge.meanScore) <= 0.05 + 1e-9);
    review = {
      status: 'judged',
      rubricId: rubricIdFor(rubricPlan, entry.scenarioId),
      judgeProvider: judge.judgeProvider,
      judgeModel: judge.judgeModel,
      scoreAxes: judge.scoreAxes,
      axisMean: round(mean(axes), 4),
      recordedMeanScore: judge.meanScore,
      justification: judge.justification,
      reviewDurationMs: judge.durationMs,
      artifact: planned,
    };
  }
  const usage = metrics.usage ?? {};
  const derived = metrics.derived ?? {};
  const speed = usage.source === 'engine-log';
  const positive = (value) => (typeof value === 'number' && value > 0 ? value : null);
  const performance = {
    usageSource: usage.source ?? null,
    decodeTokensPerSec: speed ? positive(derived.genTokensPerSec) : null,
    prefillTokensPerSec: speed ? positive(derived.promptTokensPerSec) : null,
    inputTokens: speed ? (usage.totalInputTokens ?? null) : null,
    outputTokens: speed ? (usage.totalOutputTokens ?? null) : null,
    peakRssMb: engineRan ? positive(metrics.process?.peakRssMb) : null,
    peakCpuPercent: engineRan ? (metrics.process?.peakCpuPercent ?? null) : null,
    peakGpuMemMb: engineRan ? positive(metrics.gpu?.peakMemUsedMb) : null,
    peakGpuUtilPercent: engineRan ? (metrics.gpu?.peakUtilPercent ?? null) : null,
    gpuMemTotalMb: metrics.gpu?.memTotalMb ?? null,
    peakSystemMemMb: engineRan ? (metrics.systemMemory?.peakUsedMb ?? null) : null,
    systemMemTotalMb: metrics.systemMemory?.totalMb ?? null,
    telemetrySamples: metrics.process?.sampleCount ?? 0,
  };
  const first = launches[0];
  return {
    trialId: entry.trialId,
    modelId: entry.modelId,
    suiteId: entry.suiteId,
    scenarioId: entry.scenarioId,
    evidencePath: entry.dir,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    durationMs: result.durationMs,
    period: PERIOD.id,
    batteryBlip: overlaps(result, BATTERY_BLIP),
    outcome,
    capabilityEligible: result.success || result.failureClass === 'model',
    finalSniff: result.finalSniff ?? null,
    engine: first
      ? {
          launches: launches.length,
          nativeRelease: first.nativeRelease,
          upstreamRevision: first.upstreamRevision,
          cudaToolkit: first.cudaToolkit,
          driverVersion: first.driverVersion,
          gpu: first.gpu,
          contextPerSlot: first.contextPerSlot,
          slots: first.slots,
          kvCacheType: first.kvCacheType,
          specType: first.specType ?? null,
          reasoningBudgetTokens: first.reasoningBudgetTokens ?? null,
          offloadPlan: [...offload],
        }
      : null,
    performance,
    review,
    evidenceHashes: files,
  };
});

function rubricIdFor(plan, scenarioId) {
  return plan.rubric === 'default-html' ? 'default-html-v1' : scenarioId;
}

assert.equal(trials.length, planned);
for (const trial of trials)
  assert(at(trial.startedAt) > at(TURBO_FROM), `${trial.trialId} started before Turbo`);
const blipped = trials.filter((trial) => trial.batteryBlip).map((trial) => trial.trialId);
assert.deepEqual(blipped, [
  'craftbook-export-generalize-ternary-bonsai-2-5-27b-q2-2026-11-30T22-36-06-144Z-457r',
]);

/**
 * Spark fits the card whole. Bonsai's planner kept every non-FFN tensor and
 * 35 of 65 dense FFN blocks on the GPU and ran the other 30 on the CPU
 * (`--n-cpu-ffn 30`), at the 65,536-token floor with f16 KV.
 */
const fullGpu = /— full GPU residency$/;
const ffnSplit = /^dense FFN of 35\/65 layers fits VRAM .* — --n-cpu-ffn 30$/;
const residency = {};
for (const modelId of models) {
  const plans = trials
    .filter((trial) => trial.modelId === modelId && trial.engine)
    .flatMap((trial) => trial.engine.offloadPlan);
  const fits = plans.every((plan) => fullGpu.test(plan));
  const split = plans.every((plan) => ffnSplit.test(plan));
  assert(plans.length > 0 && (fits || split), `${modelId} has mixed offload plans`);
  residency[modelId] = fits ? 'full-gpu' : 'ffn-cpu-split';
}
assert.deepEqual(residency, {
  'spark-x2.6-4b-q4': 'full-gpu',
  'ternary-bonsai-2.5-27b-q2': 'ffn-cpu-split',
});
for (const [modelId, install] of Object.entries(inputs.installs)) {
  const firstTrial = trials
    .filter((trial) => trial.modelId === modelId)
    .map((trial) => trial.startedAt)
    .sort()[0];
  assert(at(install.installedAt) < at(firstTrial), `${modelId} reinstalled after its trials began`);
}

const observation = (values) => {
  const present = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (present.length === 0) return undefined;
  return {
    samples: present.length,
    median: round(median(present), 2),
    min: round(Math.min(...present), 2),
    max: round(Math.max(...present), 2),
  };
};
const priorRow = (modelId, suiteId) => {
  const row = prior.results.find((r) => r.modelId === modelId && r.suiteId === suiteId);
  assert(row, `${modelId}/${suiteId} missing from the ingested shard`);
  return row;
};
const results = [];
for (const suiteId of suites) {
  for (const modelId of models) {
    const selected = trials.filter((t) => t.modelId === modelId && t.suiteId === suiteId);
    const original = priorRow(modelId, suiteId);
    const cells = priorRun.scenariosBySuite[suiteId].map((scenarioId) => {
      const group = selected.filter((trial) => trial.scenarioId === scenarioId);
      return {
        scenarioId,
        trials: group.length,
        successes: group.filter((trial) => trial.outcome.success).length,
        nonModelFailures: group.filter((trial) => !trial.capabilityEligible).length,
        medianDurationMs: median(group.map((trial) => trial.durationMs)),
      };
    });
    assert.deepEqual(cells, original.cells, `${modelId}/${suiteId} cells differ from the ingest`);
    const granted = [
      ...new Set(selected.flatMap((t) => (t.engine ? [t.engine.contextPerSlot] : []))),
    ];
    assert.equal(granted.length, 1, `${modelId} context varied`);
    const judged = selected.filter((trial) => trial.review.status === 'judged');
    const rubricIds = [...new Set(judged.map((trial) => trial.review.rubricId))].sort();
    const taskMeasurements = [
      {
        id: PERIOD.id,
        label: PERIOD.label,
        trials: selected.length,
        source: 'engine-log',
        outputTokensPerSec: observation(selected.map((t) => t.performance.decodeTokensPerSec)),
        prefillTokensPerSec: observation(selected.map((t) => t.performance.prefillTokensPerSec)),
        durationMs: observation(selected.filter((t) => t.engine).map((t) => t.durationMs)),
        peakRssMb: observation(selected.map((t) => t.performance.peakRssMb)),
        peakGpuMemMb: observation(selected.map((t) => t.performance.peakGpuMemMb)),
        judgments: rubricIds.map((rubricId) => {
          const scored = judged.filter((trial) => trial.review.rubricId === rubricId);
          return {
            meanScore: round(mean(scored.map((trial) => trial.review.axisMean)), 4),
            artifacts: scored.length,
            judgeModel: judgeId,
            rubricId,
          };
        }),
        noArtifact: selected.filter((trial) => trial.review.status === 'noArtifact').length,
        excludedReviews: 0,
        notApplicableReviews: selected.filter((trial) => trial.review.status === 'notApplicable')
          .length,
      },
    ];
    const { judge: _ingestMean, ...kept } = original;
    results.push({
      ...kept,
      label: inputs.installs[modelId].name,
      quantization: inputs.installs[modelId].quantization,
      grantedContextTokens: granted[0],
      taskMeasurements,
      cells,
    });
  }
}

const count = (predicate) => trials.filter(predicate).length;
const counts = {
  planned,
  recorded: trials.length,
  passes: count((t) => t.outcome.success),
  modelFailures: count((t) => !t.outcome.success && t.outcome.failureClass === 'model'),
  infrastructureExclusions: count((t) => !t.capabilityEligible),
  judgeable: count((t) => t.review.status !== 'notApplicable'),
  judged: count((t) => t.review.status === 'judged'),
  noArtifact: count((t) => t.review.status === 'noArtifact'),
  notApplicable: count((t) => t.review.status === 'notApplicable'),
  excludedReviews: 0,
  speedSamples: count((t) => t.performance.decodeTokensPerSec !== null),
};
// PIN: fill in once the round is judged, then keep as a regression guard.
const PINNED_COUNTS = {
  planned: 258,
  recorded: 258,
  passes: 196,
  modelFailures: 61,
  infrastructureExclusions: 1,
  judgeable: 114,
  judged: 112,
  noArtifact: 2,
  notApplicable: 144,
  excludedReviews: 0,
  speedSamples: 258,
};
if (PINNED_COUNTS) assert.deepEqual(counts, PINNED_COUNTS);

const passesBy = (modelId, suiteId) =>
  count((t) => t.modelId === modelId && (!suiteId || t.suiteId === suiteId) && t.outcome.success);
const byModel = Object.fromEntries(
  models.map((modelId) => {
    const own = trials.filter((trial) => trial.modelId === modelId);
    const judged = own.filter((trial) => trial.review.status === 'judged');
    const failures = own.filter((trial) => trial.outcome.failureClass === 'model');
    const timedOut = failures.filter((t) => /hit hard ceiling/.test(t.outcome.reason ?? ''));
    return [
      modelId,
      {
        label: inputs.installs[modelId].name,
        residency: residency[modelId],
        contextPerSlot: own.find((trial) => trial.engine)?.engine.contextPerSlot,
        passes: passesBy(modelId),
        bySuite: Object.fromEntries(suites.map((suiteId) => [suiteId, passesBy(modelId, suiteId)])),
        trials: own.length,
        infrastructureExclusions: own.filter((trial) => !trial.capabilityEligible).length,
        // Model failures the wall-clock ceiling ended. The harness extends the
        // ceiling only while the work keeps advancing, so an extended one was
        // still progressing when it stopped, which slow decode makes likely.
        stoppedByTimeLimit: timedOut.length,
        stoppedWhileProgressing: timedOut.filter((t) =>
          /progress extensions/.test(t.outcome.reason ?? ''),
        ).length,
        modelFailures: failures.length,
        decodeTokensPerSec: observation(own.map((t) => t.performance.decodeTokensPerSec)),
        prefillTokensPerSec: observation(own.map((t) => t.performance.prefillTokensPerSec)),
        peakGpuMemMb: observation(own.map((t) => t.performance.peakGpuMemMb)),
        peakRssMb: observation(own.map((t) => t.performance.peakRssMb)),
        reviewMean: judged.length ? round(mean(judged.map((t) => t.review.axisMean)), 2) : null,
        reviewed: judged.length,
      },
    ];
  }),
);

/**
 * November's round, for context only. Its stack differs (see the note), so
 * these pass counts are a neighborhood, not a ranking. The Gemma 4 E4B run
 * planned on this round's stack is the comparison that bridges the two.
 */
const compared = JSON.parse(readFileSync(resolve(root, comparedShardPath), 'utf8'));
const comparedTotals = Object.values(
  compared.results.reduce((acc, row) => {
    acc[row.modelId] ??= { modelId: row.modelId, label: row.label, passes: 0, trials: 0 };
    for (const cell of row.cells) {
      acc[row.modelId].passes += cell.successes;
      acc[row.modelId].trials += cell.trials;
    }
    return acc;
  }, {}),
).toSorted((a, b) => b.passes - a.passes || a.modelId.localeCompare(b.modelId));
assert.equal(comparedTotals.length, 14);

const firstStart = trials.map((trial) => trial.startedAt).sort()[0];
const lastFinish = trials
  .map((trial) => trial.finishedAt)
  .sort()
  .at(-1);
const nativeLine = `Gezel native ${nativeRelease} · llama.cpp v1.0.0 build ${llamaBuild} · CUDA 12.8 · ${llamaRevision}`;
const spark = byModel['spark-x2.6-4b-q4'];
const bonsai = byModel['ternary-bonsai-2.5-27b-q2'];
const run = {
  ...priorRun,
  scope: 'suite',
  memoryCoverage: 'system-only',
  provenance: {
    ...priorRun.provenance,
    harnessCommit,
    // catalogHash is a SHA-256 of a release tarball. A local checkout has no
    // tarball; gildeVersion names its commit and the details record its tree.
    gildeVersion,
    judgeModelId: judgeId,
    engineBuilds: { 'llama-cpp': nativeLine },
  },
  note: `Not directly comparable with ${comparedId}: the laptop, suites, repetitions, task strategy and reviewer are the same, but the stack is newer. Gezel was built from ${builtFrom} instead of 7e7fb07c, the engine is native ${nativeRelease} with llama.cpp v1.0.0 (build ${llamaBuild}) instead of native 0.1.62 with build 12110, and the catalog came from a local Gilde checkout at ${gildeCommit.slice(0, 9)} instead of the Gilde 0.3.8 release, because neither model is in a release. Spark-X2.6 4B and Ternary Bonsai 2.5 27B ran every scenario in core, productivity, developer and complex-work three times on a 12 GB RTX 5070 Ti Laptop GPU, serially, under G-Helper Turbo: ${n(counts.recorded)} attempts, ${n(counts.passes)} passes, ${n(counts.modelFailures)} model failures and ${n(counts.infrastructureExclusions)} infrastructure exclusion${counts.infrastructureExclusions === 1 ? '' : 's'}. Spark ran entirely on the GPU with a ${n(spark.contextPerSlot)}-token context. Bonsai did not fit: at the 65,536-token floor with f16 KV, 30 of its 65 dense feed-forward blocks ran on the CPU in every trial, it decoded ${bonsai.decodeTokensPerSec.min}–${bonsai.decodeTokensPerSec.max} tokens/s with MTP drafting, and of its ${bonsai.modelFailures} model failures, ${bonsai.stoppedByTimeLimit} were stopped by the time limit, ${bonsai.stoppedWhileProgressing} of them after the harness had extended it because the work was still advancing, so its results are probably understated. Claude Sonnet 5.5 reviewed the ${n(counts.judged)} judgeable trials that produced a deliverable afterward, through the Claude CLI; ${n(counts.noArtifact)} produced none. Reviews are advisory and kept separate by rubric. The download has every trial's review, speeds, memory, engine record and evidence hashes.`,
};
// The ingest's order (evals mergeScorecard): suite, then model. Matching it
// keeps a later `eval:scorecard` ingest from rewriting this hash-pinned shard.
results.sort((a, b) => a.suiteId.localeCompare(b.suiteId) || a.modelId.localeCompare(b.modelId));
const dataset = ScorecardDatasetSchema.parse({ schemaVersion: 1, runs: [run], results });

const details = {
  schemaVersion: 1,
  kind: 'scorecard-details',
  publicationId,
  complete: true,
  newInferenceCalls: 0,
  counts,
  window: { firstTrialStartedAt: firstStart, lastTrialFinishedAt: lastFinish },
  comparability: {
    comparedWith: comparedId,
    same: [
      'Laptop (AMD Ryzen AI 9 HX 370, 12 GB RTX 5070 Ti Laptop GPU, NVIDIA driver 610.88)',
      'Suites core, productivity, developer and complex-work; three trials per scenario; serial',
      'Task strategy auto; f16 KV cache; one slot',
      'Reviewer anthropic-cli/claude-sonnet-5-5 afterward, with the same rubrics',
    ],
    different: [
      `Gezel built from ${builtFrom} (2026-11-26) instead of 7e7fb07c (2026-11-11)`,
      `Native ${nativeRelease}, llama.cpp v1.0.0 build ${llamaBuild}, instead of native 0.1.62, build 12110`,
      `Catalog from a local Gilde checkout at ${gildeCommit.slice(0, 9)} instead of the Gilde 0.3.8 release`,
      'G-Helper Turbo for every trial; November ran its Gemma models and some Qwen 3.5 9B trials under Silent',
    ],
    bridge:
      'Gemma 4 E4B is planned on this stack as a separate run; its result against its November 92/129 measures how much of a difference is the stack.',
    novemberTotals: comparedTotals,
  },
  provenance: {
    ...run.provenance,
    builtFrom,
    buildEvidence:
      'packages/{core,inference,mcp,service}/dist were last written 2026-11-27 16:23–16:27Z, after f3e73d23 and before f6fe5ac2 (17:02Z), and not rewritten since; the round started at 18:32Z.',
    gilde: inputs.gilde,
    models: inputs.installs,
    host: {
      cpu: 'AMD Ryzen AI 9 HX 370 w/ Radeon 890M',
      gpu: 'NVIDIA GeForce RTX 5070 Ti Laptop GPU, 12,227 MiB',
      systemMemoryMb: 31865,
      os: 'Windows 11 10.0.26300',
      nvidiaDriver: '610.88',
    },
  },
  power: {
    source: 'G-Helper log (local time UTC-8), Windows Kernel-Power events',
    turboFrom: TURBO_FROM,
    batteryBlip: { ...BATTERY_BLIP, trialIds: blipped },
    standbyWindows: [],
    periods: [{ ...PERIOD, trials: trials.length }],
    note: 'One period: G-Helper Turbo for every trial. An eight-second loss of AC power fell inside one Bonsai complex-work trial that ran 142 minutes; it is kept in the period and flagged as batteryBlip. No Modern Standby or sleep event falls in the run.',
  },
  residency,
  byModel,
  judging: {
    provider: 'anthropic-cli',
    model: 'claude-sonnet-5-5',
    command: `GEZEL_JUDGE_MODEL=claude-sonnet-5-5 pnpm eval:judge-sweep --run-id ${publicationId}`,
    when: 'After every trial finished, from the saved deliverables. The sweep ran twice, because a failed judge call is skipped silently; the second pass reused every review and retried only the gaps.',
    inputLimitBytes: 20480,
    blinding:
      'The judge saw the task prompt, scenario brief and the deliverable, not the pass/fail outcome or the model name.',
    aggregation:
      'Rubric means average each review’s unrounded axis mean; the judge rounded its own meanScore to one decimal.',
    rubrics: inputs.rubrics,
  },
  performance: {
    notes: [
      'Speeds are engine-log rates per trial (llama-server timings), excluding tool and scheduling time; wall time includes them.',
      'Bonsai decoded with MTP drafting from its own multi-token-prediction head (specType draft-mtp); Spark without drafting.',
      'RSS is the daemon and engine process tree in system memory; GPU memory is the discrete card, measured separately. MB fields are MiB. Do not add them.',
      'Admission-probe speeds on the page are separate from these per-trial medians.',
    ],
  },
  trials,
  evidence: {
    availability:
      'Transcripts, workspaces and deliverables stay in the local evaluation archive; they are not in this download.',
    pathConvention:
      'Evidence paths are relative to the archived sweep folder. Workstation paths and the hostname are redacted.',
    sourceFiles,
  },
};

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const csvRows = [
  [
    'model',
    'suite',
    'scenario',
    'trial_id',
    'started_at',
    'duration_min',
    'passed',
    'failure_class',
    'failure_rule',
    'decode_tok_s',
    'prefill_tok_s',
    'peak_rss_mib',
    'peak_gpu_mib',
    'review',
    'rubric',
    'review_mean',
  ],
  ...trials.map((t) => [
    t.modelId,
    t.suiteId,
    t.scenarioId,
    t.trialId,
    t.startedAt,
    round(t.durationMs / 60000, 2),
    t.outcome.success,
    t.outcome.failureClass,
    t.outcome.failureClassRule,
    t.performance.decodeTokensPerSec,
    t.performance.prefillTokensPerSec,
    t.performance.peakRssMb,
    t.performance.peakGpuMemMb,
    t.review.status,
    t.review.rubricId,
    t.review.axisMean,
  ]),
];
const csv = `${csvRows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`;

const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
const suiteCell = (m, suiteId) =>
  `${m.bySuite[suiteId]}/${priorRun.scenariosBySuite[suiteId].length * 3}`;
const modelTable = models
  .map((modelId) => byModel[modelId])
  .map(
    (m) =>
      `| ${m.label} | ${suites.map((suiteId) => suiteCell(m, suiteId)).join(' | ')} | **${m.passes}/${m.trials}** (${pct(m.passes, m.trials)}) | ${m.decodeTokensPerSec.median} | ${m.reviewMean ?? '—'} (${m.reviewed}) | ${m.residency === 'full-gpu' ? 'GPU' : 'GPU + CPU'} |`,
  );
const novemberTable = comparedTotals.map(
  (m) => `| ${m.label} | ${m.passes}/${m.trials} (${pct(m.passes, m.trials)}) |`,
);
const readme = `# Spark-X2.6 4B and Ternary Bonsai 2.5 27B on a 12 GB laptop GPU

> **Not directly comparable with the November small-model round
> (\`${comparedId}\`).** Same laptop, suites, repetitions, task strategy and
> reviewer, but a newer stack: Gezel built from \`${builtFrom}\`, native
> ${nativeRelease} with llama.cpp v1.0.0 (build ${llamaBuild}), and the catalog
> from a local Gilde checkout, because neither model is in a Gilde release.

Two models ran every scenario in core, productivity, developer and
complex-work three times on a Windows laptop with a 12 GB NVIDIA RTX 5070 Ti
Laptop GPU: ${n(counts.recorded)} attempts, ${n(counts.passes)} passes,
${n(counts.modelFailures)} model failures and ${n(counts.infrastructureExclusions)}
infrastructure exclusion${counts.infrastructureExclusions === 1 ? '' : 's'}. Trials ran one at a time from
${firstStart.slice(0, 10)} to ${lastFinish.slice(0, 10)}, from a checkout whose
daemon and packages were built from \`${builtFrom}\`, with Gezel native
${nativeRelease} (llama.cpp v1.0.0 build ${llamaBuild}, CUDA 12.8) and Gilde
${gildeVersion}.

- [scorecard.json](scorecard.json) is the page dataset, validated against
  ScorecardDatasetSchema v1: pass counts per scenario, per-trial speed and
  memory medians, and review means by rubric.
- [scorecard-details.json](scorecard-details.json) keeps all ${n(counts.recorded)}
  trials: outcome and failure class, engine launch record, speeds, tokens,
  memory and GPU telemetry, the full Sonnet 5.5 review with its axes and
  rationale, and a hash of every evidence file read. Its \`comparability\`
  section lists what matches November and what does not.
- [trials.csv](trials.csv) is the same trials as one spreadsheet row each.
- [verification.json](verification.json) records the coverage checks, and
  [manifest.json](manifest.json) the file hashes and the commands that
  regenerate or check this export from the local archive.

## Results

| Model | Core | Productivity | Developer | Complex work | Total | Median output (tok/s) | Review mean (reviews) | Ran on |
|---|---:|---:|---:|---:|---:|---:|---:|---|
${modelTable.join('\n')}

Passed counts every attempt, including infrastructure exclusions. Review
means are advisory, pooled here across rubrics for a quick read; the page and
the dataset keep each rubric separate, and a mean covers only trials that
produced a deliverable.

## What was run

Task strategy was \`auto\`, as in November. Each model used one slot with f16
KV cache. Spark-X2.6 4B fit entirely on the GPU, where the planner granted it
a ${n(spark.contextPerSlot)}-token context. Ternary Bonsai 2.5 27B did not fit
at the 65,536-token floor: in every trial the planner kept 35 of its 65 dense
feed-forward blocks and all other tensors on the GPU and ran the remaining 30
blocks on the CPU (\`--n-cpu-ffn 30\`). It decoded ${bonsai.decodeTokensPerSec.min}–${bonsai.decodeTokensPerSec.max}
tokens/s (median ${bonsai.decodeTokensPerSec.median}) with drafting from its own
multi-token-prediction head. Of its ${bonsai.modelFailures} model failures,
${bonsai.stoppedByTimeLimit} were stopped by the time limit, ${bonsai.stoppedWhileProgressing} of them after the
harness had extended it because the work was still advancing, so its results
are probably understated. Spark had ${spark.stoppedByTimeLimit} such stop${spark.stoppedByTimeLimit === 1 ? '' : 's'} in ${spark.modelFailures} model failures. Model weights match the catalog entries at
Gilde ${gildeCommit.slice(0, 9)} byte for byte (SHA-256 recorded per model).

The offload plan is the planner as built from \`${builtFrom}\`. The next
commit, f6fe5ac2, changed how the planner counts KV cache for hybrid
attention models such as Bonsai; it was not in the daemon that ran here.

## For context: November's totals

These ran on the older stack described above. Read them as a neighborhood,
not a ranking. A Gemma 4 E4B run on this round's stack is planned to measure
how much the stack itself moved results.

| November model | Passed |
|---|---:|
${novemberTable.join('\n')}

## Power

Every trial ran plugged in under G-Helper Turbo (about a 77 W GPU limit),
from ${TURBO_FROM}, an hour before the first trial. AC power dropped for eight
seconds on 2026-12-01 at 00:21Z, inside one 142-minute Bonsai complex-work
trial; it stays in the record, flagged \`batteryBlip\`. The Kernel-Power log
has no Modern Standby or sleep event during the run.

## Reviews

Claude Sonnet 5.5 reviewed each deliverable after the sweep, through the
Claude CLI (\`anthropic-cli/claude-sonnet-5-5\`), with up to 20 KiB of the
artifact. ${n(counts.judgeable)} trials had a rubric: ${n(counts.judged)} were
reviewed and ${n(counts.noArtifact)} produced no deliverable. The other
${n(counts.notApplicable)} trials have no qualitative rubric and are marked not
applicable. The three game anchors share the generic HTML rubric; every other
reviewed scenario has its own axes. Reviews never change pass/fail.

## Measurements

Speeds come from llama-server's own timings in each trial's engine log and
exclude tool and scheduling time. Wall time includes them. Memory fields are
MiB: system RSS covers the daemon and engine processes, GPU memory is the
card, and the two must not be added. The page's probe speeds are separate
admission probes, not task medians.

Regenerate or check this export with the commands in [manifest.json](manifest.json).
Nothing here required new inference.
`;

const verification = {
  counts,
  cells: models.length * scenarioCount,
  trialsPerCell: 3,
  checks: [
    'Every cell has exactly the three trials its summary lists, and no other directories.',
    'Recounted cells match the ingested shard exactly.',
    `Every engine launch was native ${nativeRelease}, CUDA 12.8, llama.cpp build ${llamaBuild} (${llamaRevision.slice(0, 8)}), for the trial's own model.`,
    `Model weights and Bonsai's vision projector match the Gilde ${gildeCommit.slice(0, 9)} entries and were installed before the model's first trial.`,
    'Every review matches the judge report and its deliverable hash; every unreviewed judgeable trial has no deliverable.',
    'Every trial started under G-Helper Turbo; exactly one overlaps the eight-second battery blip.',
    'Spark has a full-GPU offload plan in every trial; Bonsai has the same 35/65 FFN split in every trial.',
  ],
  evidenceFilesVerified: Object.keys(sourceFiles).length,
  sourceEvidenceModified: false,
  newInferenceCalls: 0,
};

const files = new Map();
const addJson = (name, value) => files.set(name, `${JSON.stringify(sanitize(value), null, 2)}\n`);
addJson(shardPath, dataset);
addJson(`${destination}/scorecard.json`, dataset);
addJson(`${destination}/scorecard-details.json`, details);
files.set(`${destination}/trials.csv`, sanitize(csv));
files.set(`${destination}/README.md`, readme);
addJson(`${destination}/verification.json`, verification);
const command =
  'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-bonsai-scorecard.mjs';
addJson(`${destination}/manifest.json`, {
  schemaVersion: 1,
  publicationId,
  regenerate: command,
  check: `${command} --check`,
  prepare: `${command} --prepare --gilde-repo=<gilde checkout containing ${gildeCommit.slice(0, 9)}>`,
  files: [...files].map(([name, value]) => ({
    path: name,
    bytes: Buffer.byteLength(value),
    sha256: sha(value),
  })),
});
for (const [name, value] of files) {
  // Serialized JSON doubles a path's backslashes; `Slide N:\"` is a quote, not a drive.
  const leak = /.{0,60}(?:\b[A-Za-z]:(?:\\\\|\/)\w|mikeam-gdev|\\Users\\|\/Users\/).{0,60}/.exec(
    value,
  );
  assert(!leak, `Workstation path in ${name}: ${leak?.[0]}`);
}
for (const [name, value] of files) {
  const target = resolve(root, name);
  if (check) assert.equal(readFileSync(target, 'utf8'), value, `Publication drift: ${name}`);
  else {
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target) || readFileSync(target, 'utf8') !== value) writeFileSync(target, value);
  }
}
console.log(
  JSON.stringify(
    {
      mode: check ? 'verified' : 'written',
      counts,
      byModel: Object.fromEntries(
        Object.entries(byModel).map(([id, m]) => [
          id,
          {
            passes: m.passes,
            bySuite: m.bySuite,
            decode: m.decodeTokensPerSec,
            reviewMean: m.reviewMean,
            reviewed: m.reviewed,
            stoppedByTimeLimit: m.stoppedByTimeLimit,
            stoppedWhileProgressing: m.stoppedWhileProgressing,
            modelFailures: m.modelFailures,
          },
        ]),
      ),
      files: [...files].map(([name, value]) => `${name} (${Buffer.byteLength(value)} bytes)`),
      evidenceFilesVerified: Object.keys(sourceFiles).length,
    },
    null,
    2,
  ),
);
