#!/usr/bin/env node
// Publish the 2026-12-09 DGX Spark round of Qwen4 35B-A3B at five quantizations from its evidence, without inference, judging or rescoring.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScorecardDatasetSchema } from '../packages/core/src/scorecard/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = '2026-12-09-spark-qwen4-sizes';
const studyRoot = 'evals/runs/qwen4-sizes-scorecard-2026-12-09';
const ROUNDS = ['r1', 'r2', 'r3'];
const roundRoot = (round) => `evals/runs/scorecard-qwen4-sizes-2026-12-09-${round}`;
const destination = `docs/handboek/assets/scorecards/${runId}`;
const check = process.argv.includes('--check');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const sourceHashes = {};
const bytes = (path) => {
  const value = readFileSync(resolve(root, path));
  sourceHashes[path] = sha(value);
  return value;
};
const read = (path) => JSON.parse(bytes(path));
const dirs = (path) =>
  readdirSync(resolve(root, path))
    .filter((name) => statSync(resolve(root, path, name)).isDirectory())
    .sort();

const judgeReports = Object.fromEntries(
  ROUNDS.map((round) => [round, read(`${roundRoot(round)}/judge-report.json`)]),
);
// Published under the names the readouts use for one another.
const studyFiles = {
  'report.md': `${studyRoot}/REPORT.md`,
  'PLAN.md': `${studyRoot}/PLAN.md`,
  'results.md': `${studyRoot}/results.md`,
};
const study = Object.fromEntries(
  Object.entries(studyFiles).map(([name, path]) => [name, bytes(path).toString()]),
);
const studyResults = read(`${studyRoot}/results.json`);
const driverMain = bytes(`${studyRoot}/driver-main.log`).toString();
bytes(`${studyRoot}/scripts/judge-work-record.mts`);

const HARNESS_COMMIT = '58eb4ba2';
const DIST = '2026-12-09 15:21:57,2026-12-09 15:19:36,2026-12-09 15:18:56';
const GILDE_VERSION =
  'gilde 6af06f315 + Qwen4 Q2/Q3/Q8 entries (unpublished) + eval-only unsloth Q4 entry';
const NATIVE_RELEASE = '0.1.66';
const LLAMA_BUILD = '12977';
const LLAMA_REVISION = '1579b02545274244eb159d204218d8dfab37baf0';
const CUDA_TOOLKIT = '13.0';
const CONTEXT = 262144;
const SUITES = ['core', 'productivity', 'developer', 'complex-work'];
const Q2 = 'qwen4-35b-a3b-q2';
const Q3 = 'qwen4-35b-a3b-q3';
const Q4 = 'qwen4-35b-a3b-q4';
const Q4UD = 'qwen4-35b-a3b-q4-ud';
const Q8 = 'qwen4-35b-a3b-q8';
const REFERENCE = Q4;
const SIDECAR = 'mtp-Qwen4-35B-A3B-Q4_0.gguf';
const ARMS = [
  {
    model: Q4,
    name: 'Qwen4 (35B-A3B, Q4)',
    quantization: 'Q4_K_M',
    source: 'ggml-org',
    drafter: SIDECAR,
    catalogVersion: '1.0.2',
  },
  {
    model: Q2,
    name: 'Qwen4 (35B-A3B, Q2)',
    quantization: 'UD-Q2_K_XL',
    source: 'unsloth',
    drafter: 'none',
    catalogVersion: '1.0.0',
  },
  {
    model: Q3,
    name: 'Qwen4 (35B-A3B, Q3)',
    quantization: 'UD-Q3_K_XL',
    source: 'unsloth',
    drafter: 'none',
    catalogVersion: '1.0.0',
  },
  {
    model: Q4UD,
    name: 'Qwen4 (35B-A3B, unsloth Q4)',
    quantization: 'UD-Q4_K_XL',
    source: 'unsloth',
    drafter: 'none',
    catalogVersion: '1.0.0',
    evalOnly: true,
  },
  {
    model: Q8,
    name: 'Qwen4 (35B-A3B, Q8)',
    quantization: 'Q8_0',
    source: 'ggml-org',
    drafter: SIDECAR,
    catalogVersion: '1.0.0',
  },
].map((a) => ({
  ...a,
  arm: a.model,
  modelId: a.model,
  label: `${a.name} · MTP`,
  speculation: 'mtp',
  specType: 'draft-mtp',
  ubatchSize: '512',
  reasoningBudgetTokens: 4096,
  parameterSize: '35B',
  tier: 'medium',
}));
// Each arm's catalog entry, as the round's frozen catalog copy holds it.
for (const arm of ARMS) {
  const manifest = read(
    `${studyRoot}/gilde/data/chat-models/qw/${arm.model}/versions/${arm.catalogVersion}/manifest.json`,
  );
  const llama = manifest.llamaCpp;
  assert.equal(llama.quantization, arm.quantization, `Catalog quantization for ${arm.model}`);
  assert.equal(
    llama.draftModel?.filename ?? 'none',
    arm.drafter,
    `Catalog drafter for ${arm.model}`,
  );
  arm.catalog = {
    version: manifest.version,
    revision: llama.revision,
    downloadBytes: llama.shards.reduce((n, s) => n + s.sizeBytes, 0),
    drafterBytes: llama.draftModel?.sizeBytes ?? 0,
    residentBytes: llama.residentBytes,
    drafterResidentBytes: llama.draftModel?.residentBytes ?? 0,
  };
}
const armOf = Object.fromEntries(ARMS.map((a) => [a.arm, a]));
// Scenarios that declare a judge rubric (`scenario.judge`) at the run's commit.
const DECLARED_RUBRIC = new Set([
  'meeting-followup',
  'craftbook-spreadsheet-model',
  'docblocks-theme-roundtrip',
  'craftbook-powerpoint-deck',
  'wikipedia-research-brief',
  'craftbook-week-plan',
  'craftbook-ab-test-readout',
  'craftbook-annotated-bibliography',
  'craftbook-research-to-document',
  'craftbook-code-review',
  'craftbook-api-contract-review',
  'craftbook-deep-security-review',
  'craftbook-codemod-sweep',
  'craftbook-refactor-module',
  'craftbook-bug-fix-tdd',
  'craftbook-invoice-run',
]);
// Outcome tasks whose rubric reviews recipe notes the model is never asked for; reviewed on
// their work record instead (scripts/judge-work-record.mts in the study folder).
const WORK_RECORD_BOOKS = new Set([
  'craftbook-bug-fix-tdd',
  'craftbook-codemod-sweep',
  'craftbook-refactor-module',
]);
const GAME_SCENARIOS = new Set(['tictactoe', 'petshop', 'tankcombat']);
const NON_MODEL_CLASSES = new Set(['infra', 'operator', 'grader']);
// The harness's failure classes, kept, with the one this publication overrides.
const CLASS_OVERRIDES = {
  'craftbook-author-fanout-qwen4-35b-a3b-q4-ud-2026-12-10T06-05-04-053Z-sgvp': {
    publishedAs: 'model',
    because:
      'The harness classed this as infrastructure (gate-unevaluable), but the gate that could not be evaluated was in the book the model wrote: it named a file by an unresolvable {{store.slug}}. A gate script the model writes is already classed as the model’s (authored-gate-unevaluable).',
  },
};
const FACT_KEYS_LEFT_OUT = ['miscEvents', 'continuity', 'retrieval'];

const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const observation = (values) => {
  const present = values.filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  return present.length
    ? {
        samples: present.length,
        median: median(present),
        min: Math.min(...present),
        max: Math.max(...present),
      }
    : undefined;
};

/** What the engine actually ran, from llama-server's own lines in the trial's daemon log. */
function observedSpeculation(log, modelId) {
  const launches = [...log.matchAll(/\[llama-server\] launch (\{.*\})/g)]
    .map((m) => {
      try {
        return JSON.parse(m[1]);
      } catch {
        return null;
      }
    })
    .filter((launch) => launch && launch.model === modelId);
  const kinds = [...log.matchAll(/common_speculative_init_result: ([^\n]*)/g)].map((m) => {
    if (/creating MTP draft context/i.test(m[1])) return 'mtp';
    if (/loading draft model .*dspark/i.test(m[1])) return 'dspark';
    if (/loading draft model .*dflash/i.test(m[1])) return 'dflash';
    if (/loading draft model .*mtp/i.test(m[1])) return 'mtp';
    return `other:${m[1].slice(0, 80)}`;
  });
  let accepted = 0;
  let generated = 0;
  let acceptanceLines = 0;
  for (const m of log.matchAll(
    /draft acceptance = [\d.]+ \(\s*(\d+) accepted \/\s*(\d+) generated\)/g,
  )) {
    accepted += Number(m[1]);
    generated += Number(m[2]);
    acceptanceLines += 1;
  }
  const distinct = [...new Set(kinds)];
  let mode;
  if (kinds.length === 0 && acceptanceLines === 0) mode = 'none';
  else if (distinct.length === 1 && kinds.length >= launches.length) mode = distinct[0];
  else mode = `mixed(${kinds.join(',') || 'accept-only'};launches=${launches.length})`;
  return { mode, launches, accepted, generated };
}

/**
 * A stop is speed-sensitive when it is the hard ceiling, or a stop triggered by
 * elapsed time (not by counted attempts) that cut off a model turn still
 * running. The same rule as the earlier rounds.
 */
function interruptedTurnMs(harnessLog, daemonLog) {
  const terminal = harnessLog.match(/^\[(\S+)\] \[poll\] terminal/m);
  if (!terminal) return null;
  const stopMs = Date.parse(terminal[1]);
  let longest = null;
  for (const m of daemonLog.matchAll(
    /^(\S+) DEBUG \[chat\] runSend#\w+ EXIT throw afterMs=(\d+) This turn was stopped before the model finished/gm,
  )) {
    const at = Date.parse(m[1]);
    if (at >= stopMs - 2000 && at <= stopMs + 20000) longest = Math.max(longest ?? 0, Number(m[2]));
  }
  return longest;
}
const hardCeiling = (reason) => /maxDuration|hard ceiling/i.test(reason);
const TIME_TRIGGERED = /stale no-write repair loop|retry loop \((stall|long)-path\)/;

function tableReview(scenarioId, judge, judgeSource, ledgerRubric) {
  if (judgeSource === 'work-record') {
    assert(WORK_RECORD_BOOKS.has(scenarioId));
    return { status: 'judged', rubricId: `${scenarioId}/work-record` };
  }
  if (DECLARED_RUBRIC.has(scenarioId)) {
    if (!judge) return { status: 'noArtifact' };
    assert.equal(ledgerRubric, 'scenario', `Unexpected rubric for ${scenarioId}`);
    return { status: 'judged', rubricId: scenarioId };
  }
  if (!judge) return { status: 'notApplicable' };
  assert(GAME_SCENARIOS.has(scenarioId), `Unexpected review of ${scenarioId}`);
  assert.equal(ledgerRubric, 'default-html', `Unexpected rubric for ${scenarioId}`);
  return { status: 'judged', rubricId: 'default-html-v1' };
}

// ── Cell provenance, from the driver log ───────────────────────────────────
const starts = [
  ...driverMain.matchAll(
    /^\[driver\] cell start qwen4-sizes-2026-12-09-(r\d) (\S+) (\S+) attempt=(\d+) head=(\S+) dirty=(\d+) dist=(.*?), llama=(build \d+) (\S+)$/gm,
  ),
].map((m) => ({
  round: m[1],
  arm: m[2],
  suite: m[3],
  attempt: Number(m[4]),
  head: m[5],
  dirty: Number(m[6]),
  dist: m[7],
  llama: m[8],
  startedAt: m[9],
}));
const ends = [
  ...driverMain.matchAll(
    /^\[driver\] cell end qwen4-sizes-2026-12-09-(r\d) (\S+) (\S+) rc=(\d+) (\S+)$/gm,
  ),
].map((m) => ({ round: m[1], arm: m[2], suite: m[3], rc: Number(m[4]), endedAt: m[5] }));
assert.equal(starts.length, 60);
assert.equal(ends.length, 60);
const cells = starts.map((start) => {
  const end = ends.filter(
    (e) => e.round === start.round && e.arm === start.arm && e.suite === start.suite,
  );
  assert.equal(end.length, 1, `Cell ${start.round} ${start.arm} ${start.suite}`);
  return { ...start, rc: end[0].rc, endedAt: end[0].endedAt };
});
assert.equal(new Set(cells.map((c) => `${c.round} ${c.arm} ${c.suite}`)).size, 60);
// One tree served every cell: the run's commit, with only docs/speculative-decoding.md
// uncommitted, and one daemon build.
assert(
  cells.every(
    (c) =>
      c.attempt === 1 &&
      c.head === HARNESS_COMMIT &&
      c.dirty === 1 &&
      c.dist === DIST &&
      c.llama === `build ${LLAMA_BUILD}`,
  ),
);
assert(
  cells.every((c) => c.rc === 0 || c.rc === 1),
  'A cell ended on a setup failure',
);
const cellFor = (round, arm, suite) =>
  cells.find((c) => c.round === round && c.arm === arm && c.suite === suite);

// ── Work-record reviews ────────────────────────────────────────────────────
const workRecordReviews = [];
const workRecordFor = new Map();
for (const round of ROUNDS) {
  for (const arm of ARMS) {
    for (const scenarioId of WORK_RECORD_BOOKS) {
      const base = `${studyRoot}/work-record-judging/${round}/${arm.arm}/${scenarioId}`;
      const report = read(`${base}/llm-judge.json`);
      const record = bytes(`${base}/work-record.md`).toString();
      assert.equal(
        sha(record.replace(/\n$/, '')),
        report.workRecordSha256,
        `Record changed: ${base}`,
      );
      assert.equal(report.artifactSource, 'work-record');
      assert.equal(
        `${report.judgeProvider}/${report.judgeModel}`,
        'anthropic-cli/claude-sonnet-5-5',
      );
      const entry = {
        round,
        arm: arm.arm,
        unit: `developer/${scenarioId}`,
        trialId: report.trialId,
        meanScore: report.meanScore,
        scoreAxes: report.scoreAxes,
        justification: report.justification,
        judgeModel: `${report.judgeProvider}/${report.judgeModel}`,
        workRecordSha256: report.workRecordSha256,
        workRecord: record,
      };
      workRecordReviews.push(entry);
      workRecordFor.set(report.trialId, report);
    }
  }
}
assert.equal(workRecordReviews.length, 45);

// ── Trials ─────────────────────────────────────────────────────────────────
const trials = [];
const scenariosBySuite = {};
const hostnames = new Set();
for (const [roundIndex, round] of ROUNDS.entries()) {
  const ledger = new Map(judgeReports[round].perTrial.map((entry) => [entry.trialId, entry]));
  assert.deepEqual(dirs(roundRoot(round)), ARMS.map((a) => a.arm).toSorted());
  for (const arm of ARMS) {
    assert.deepEqual(dirs(`${roundRoot(round)}/${arm.arm}`), SUITES.toSorted());
    for (const suiteId of SUITES) {
      const suiteDir = `${roundRoot(round)}/${arm.arm}/${suiteId}`;
      const cell = cellFor(round, arm.arm, suiteId);
      const summary = read(`${suiteDir}/summary.json`);
      assert.equal(summary.status, 'complete');
      assert.equal(summary.count, 1);
      assert(summary.requestedScenarios.every((s) => s.trials === 1));
      const scenarios = summary.requestedScenarios.map((s) => s.scenarioId);
      scenariosBySuite[suiteId] ??= scenarios;
      assert.deepEqual(scenarios, scenariosBySuite[suiteId], `Scenario set moved: ${suiteDir}`);
      assert.deepEqual(dirs(suiteDir), scenarios.toSorted());
      for (const scenarioId of scenarios) {
        const [trialId, ...extra] = dirs(`${suiteDir}/${scenarioId}`);
        assert(trialId && extra.length === 0, `Expected one trial: ${suiteDir}/${scenarioId}`);
        const trialDir = `${suiteDir}/${scenarioId}/${trialId}`;
        const result = read(`${trialDir}/result.json`);
        const facts = read(`${trialDir}/facts.json`);
        const metrics = read(`${trialDir}/metrics.json`);
        const judgePath = `${trialDir}/llm-judge.json`;
        let judge = existsSync(resolve(root, judgePath)) ? read(judgePath) : null;
        let judgeSource = judge ? 'artifact' : null;
        if (!judge && workRecordFor.has(trialId)) {
          judge = workRecordFor.get(trialId);
          judgeSource = 'work-record';
        }
        if (WORK_RECORD_BOOKS.has(scenarioId)) {
          assert.equal(judgeSource, 'work-record', `Expected a work-record review: ${trialDir}`);
        }
        const daemonLog = bytes(`${trialDir}/daemon.log`).toString('latin1');
        const harnessLog = bytes(`${trialDir}/log.txt`).toString('latin1');
        assert.equal(result.trialId, trialId);
        assert.equal(facts.trialId, trialId);
        assert.equal(result.modelId, arm.model);
        assert.equal(result.scenarioId, scenarioId);
        assert.equal(facts.outcome.success, result.success);
        if (judgeSource === 'artifact' && facts.judge) assert.deepEqual(facts.judge, judge);
        assert.equal(metrics.usage?.source, 'engine-log');
        const started = Date.parse(result.startedAt);
        assert(
          started >= Date.parse(cell.startedAt) && started <= Date.parse(cell.endedAt),
          `Trial outside its cell: ${trialDir}`,
        );
        if (facts.host?.hostname) hostnames.add(facts.host.hostname);
        assert.equal(facts.host.frameworkBuild?.buildNumber, LLAMA_BUILD);
        assert.equal(facts.host.frameworkBuild?.revision, LLAMA_REVISION);
        const entry = ledger.get(trialId);
        assert.equal(
          Boolean(entry),
          judgeSource === 'artifact',
          `Judge ledger disagrees: ${trialId}`,
        );
        if (entry) {
          assert.equal(entry.modelId, arm.model);
          assert.equal(entry.meanScore, judge.meanScore);
          assert.equal(entry.judgeModel, 'claude-sonnet-5-5');
          assert.equal(
            `${judge.judgeProvider}/${judge.judgeModel}`,
            'anthropic-cli/claude-sonnet-5-5',
          );
        }
        const speculation = observedSpeculation(daemonLog, arm.model);
        assert.equal(speculation.mode, 'mtp', `Wrong speculation mode: ${trialDir}`);
        assert(speculation.launches.length > 0, `No engine launch recorded: ${trialDir}`);
        assert(speculation.generated > 0, `No drafted tokens: ${trialDir}`);
        for (const launch of speculation.launches) {
          assert.equal(launch.nativeRelease, NATIVE_RELEASE);
          assert.equal(launch.upstreamRevision, LLAMA_REVISION);
          assert.equal(launch.cudaToolkit, CUDA_TOOLKIT);
          assert.equal(launch.backend, 'cuda');
          assert.equal(launch.specType, arm.specType);
          assert.equal(launch.specDraftModel, arm.drafter);
          assert.equal(launch.slots, 1);
          assert.equal(launch.contextPerSlot, CONTEXT, `Context: ${trialDir}`);
          assert.equal(launch.kvCacheType, 'f16');
          assert.equal(launch.ubatchSize, arm.ubatchSize);
          assert.equal(launch.reasoningBudgetTokens, arm.reasoningBudgetTokens);
        }
        const reason = String(result.reason ?? '');
        const success = result.success;
        const failed = !success;
        const override = CLASS_OVERRIDES[trialId];
        if (override) assert(failed && result.failureClass === 'infra', `Override for ${trialId}`);
        const failureClass = failed ? (override?.publishedAs ?? result.failureClass ?? null) : null;
        const ceiling = failed && hardCeiling(reason);
        const turnMs = failed ? interruptedTurnMs(harnessLog, daemonLog) : null;
        const speedSensitive =
          failed && (ceiling || (turnMs !== null && TIME_TRIGGERED.test(reason)));
        const trimmedFacts = Object.fromEntries(
          Object.entries(facts).filter(([key]) => !FACT_KEYS_LEFT_OUT.includes(key)),
        );
        const unit = `${suiteId}/${scenarioId}`;
        trials.push({
          arm: arm.arm,
          modelId: arm.modelId,
          catalogModelId: arm.model,
          speculation: arm.speculation,
          suiteId,
          scenarioId,
          unit,
          round,
          repetition: roundIndex + 1,
          trialId,
          build: `${cell.head}+${cell.dirty} uncommitted (docs only; dist ${DIST.split(',')[0]})`,
          success,
          failureClass,
          ...(override
            ? { failureClassOverride: { harness: result.failureClass, because: override.because } }
            : {}),
          nonModelFailure: failed && NON_MODEL_CLASSES.has(failureClass ?? ''),
          speedSensitive,
          ...(speedSensitive
            ? {
                speedSensitiveBecause: ceiling
                  ? 'hard ceiling'
                  : `turn ${Math.round(turnMs / 1000)} s old`,
              }
            : {}),
          engine: {
            observedSpeculation: speculation.mode,
            drafter: arm.drafter === 'none' ? 'built-in MTP head' : arm.drafter,
            launches: speculation.launches.length,
            draftAccepted: speculation.accepted,
            draftGenerated: speculation.generated,
            contextTokens: result.engineContext?.grantedPerSlotTokens ?? null,
            kvCacheType: result.engineContext?.kvCacheType ?? null,
            ubatchSize: Number(speculation.launches[0].ubatchSize),
          },
          machineMemoryPeakMb: facts.perf?.systemMemory?.peakUsedMb ?? null,
          reasoningCutoffs: {
            constrainedTurn: (daemonLog.match(/no-tool-signal \(reasoningCharLimit/g) ?? []).length,
            ramble: (daemonLog.match(/ABORT-FIRED reason=ramble/g) ?? []).length,
          },
          result,
          metrics,
          facts: trimmedFacts,
          judge,
          judgeSource,
          tableReview: tableReview(scenarioId, judge, judgeSource, entry?.rubric),
          evidence: Object.fromEntries(
            [
              'result.json',
              'facts.json',
              'metrics.json',
              'daemon.log',
              'log.txt',
              ...(judgeSource === 'artifact' ? ['llm-judge.json'] : []),
            ].map((name) => [
              name,
              { path: `${trialDir}/${name}`, sha256: sourceHashes[`${trialDir}/${name}`] },
            ]),
          ),
        });
      }
    }
  }
  assert.equal(judgeReports[round].perTrial.length, judgeReports[round].trials);
  assert.equal(
    judgeReports[round].trials + judgeReports[round].skipped,
    ARMS.length * 43,
    `Judge ledger does not cover round ${round}`,
  );
}
assert.deepEqual(Object.keys(scenariosBySuite), SUITES);
assert.equal(Object.values(scenariosBySuite).flat().length, 43);
assert.equal(trials.length, 645);
assert.equal(new Set(trials.map((t) => t.trialId)).size, 645);
assert.equal(
  trials.filter((t) => t.failureClassOverride).length,
  Object.keys(CLASS_OVERRIDES).length,
);
assert(trials.every((t) => t.facts.host.frameworkVariant === 'cuda'));
assert(trials.every((t) => t.facts.host.gpuModel === 'NVIDIA GB10'));
const osReleases = new Set(trials.map((t) => t.facts.host.osRelease));
assert.equal(osReleases.size, 1);
const ramGb = new Set(trials.map((t) => t.facts.host.totalRamGb));
assert.equal(ramGb.size, 1);
const startedAt = trials
  .map((t) => t.result.startedAt)
  .sort()
  .at(0);
const finishedAt = trials
  .map((t) => t.result.finishedAt)
  .sort()
  .at(-1);

// ── Paired analysis: every arm against the catalog Q4 ──────────────────────
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function bootstrapCi(diffs, iters = 10000) {
  if (diffs.length === 0) return [null, null];
  const r = rng(20261209);
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < diffs.length; j++) s += diffs[Math.floor(r() * diffs.length)];
    means.push(s / diffs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * iters)], means[Math.floor(0.975 * iters)]];
}
/**
 * Exact two-sided sign-flip test over the scenarios whose arms differ. Pass
 * rates over three rounds are whole thirds, so their sums are counted exactly
 * by dynamic programming; review means are enumerated (19 scenarios).
 */
function signFlip(diffs, grain = null) {
  const nonzero = diffs.filter((d) => Math.abs(d) > 1e-12);
  if (nonzero.length === 0) return { differingScenarios: 0, p: 1 };
  if (grain) {
    const steps = nonzero.map((d) => Math.round(Math.abs(d) / grain));
    const observed = Math.abs(Math.round(sum(nonzero) / grain));
    let dist = new Map([[0, 1]]);
    for (const x of steps) {
      const next = new Map();
      for (const [s, c] of dist) {
        next.set(s + x, (next.get(s + x) ?? 0) + c);
        next.set(s - x, (next.get(s - x) ?? 0) + c);
      }
      dist = next;
    }
    let extreme = 0;
    let total = 0;
    for (const [s, c] of dist) {
      total += c;
      if (Math.abs(s) >= observed) extreme += c;
    }
    return { differingScenarios: nonzero.length, p: extreme / total };
  }
  assert(nonzero.length <= 20, 'Too many scenarios to enumerate');
  const observed = Math.abs(sum(nonzero));
  let extreme = 0;
  const total = 2 ** nonzero.length;
  for (let mask = 0; mask < total; mask++) {
    let s = 0;
    for (let i = 0; i < nonzero.length; i++) s += (mask >> i) & 1 ? -nonzero[i] : nonzero[i];
    if (Math.abs(s) >= observed - 1e-9) extreme++;
  }
  return { differingScenarios: nonzero.length, p: extreme / total };
}
function unitMeans(rows, pick) {
  const byUnit = new Map();
  for (const t of rows) {
    const value = pick(t);
    if (value === null || value === undefined) continue;
    if (!byUnit.has(t.unit)) byUnit.set(t.unit, []);
    byUnit.get(t.unit).push(value);
  }
  return new Map(
    [...byUnit].map(([unit, values]) => [unit, { mean: mean(values), n: values.length }]),
  );
}
function paired(rowsA, rowsB, pick, grain = null) {
  const a = unitMeans(rowsA, pick);
  const b = unitMeans(rowsB, pick);
  const units = [...a.keys()].filter((unit) => b.has(unit)).sort();
  const diffs = units.map((unit) => a.get(unit).mean - b.get(unit).mean);
  return {
    units: units.length,
    diff: units.length ? mean(diffs) : null,
    ci: bootstrapCi(diffs),
    exact: signFlip(diffs, grain),
    perUnit: units.map((unit, i) => ({
      unit,
      a: a.get(unit).mean,
      b: b.get(unit).mean,
      diff: diffs[i],
    })),
  };
}
/** Geometric mean over scenarios of the ratio of per-scenario means, with a bootstrap interval. */
function pairedRatio(rowsA, rowsB, pick) {
  const positive = (t) => (pick(t) > 0 ? pick(t) : null);
  const a = unitMeans(rowsA, positive);
  const b = unitMeans(rowsB, positive);
  const units = [...a.keys()].filter((unit) => b.has(unit)).sort();
  const logs = units.map((unit) => Math.log(a.get(unit).mean / b.get(unit).mean));
  const [lo, hi] = bootstrapCi(logs);
  return {
    units: units.length,
    ratio: Math.exp(mean(logs)),
    ci: [Math.exp(lo), Math.exp(hi)],
    higherScenarios: logs.filter((x) => x > 0).length,
  };
}
const passValue = (t) => (t.success ? 1 : 0);
const judgeValue = (t) => t.judge?.meanScore ?? null;
const rowsOf = (arm) => trials.filter((t) => t.arm === arm);
const compare = (rowsA, rowsB) => ({
  pass: paired(rowsA, rowsB, passValue, 1 / 3),
  judge: paired(rowsA, rowsB, judgeValue),
  outputSpeed: pairedRatio(rowsA, rowsB, (t) => t.metrics.derived?.genTokensPerSec),
  trialTime: pairedRatio(rowsA, rowsB, (t) => t.result.durationMs),
  bySuite: Object.fromEntries(
    SUITES.map((suiteId) => {
      const a = rowsA.filter((t) => t.suiteId === suiteId);
      const b = rowsB.filter((t) => t.suiteId === suiteId);
      return [suiteId, { pass: paired(a, b, passValue, 1 / 3), judge: paired(a, b, judgeValue) }];
    }),
  ),
});
const others = ARMS.filter((a) => a.arm !== REFERENCE);
const comparisons = others.map((arm) => ({
  a: arm.arm,
  b: REFERENCE,
  ...compare(rowsOf(arm.arm), rowsOf(REFERENCE)),
}));

// The importer must reach the study's own numbers from the raw evidence.
const sameNumbers = (ours, theirs, label) => {
  assert.equal(ours.units, theirs.units, `${label} scenarios`);
  assert(Math.abs(ours.diff - theirs.diff) < 1e-12, `${label} drift`);
  assert.deepEqual(ours.ci, theirs.ci, `${label} interval drift`);
  assert(Math.abs(ours.exact.p - theirs.p) < 1e-12, `${label} p drift`);
};
const sameRatio = (ours, theirs, label) => {
  assert.equal(ours.units, theirs.units, `${label} scenarios`);
  assert(Math.abs(ours.ratio - theirs.ratio) < 1e-12, `${label} drift`);
  assert(
    Math.abs(ours.ci[0] - theirs.ci[0]) < 1e-12 && Math.abs(ours.ci[1] - theirs.ci[1]) < 1e-12,
  );
};
for (const ours of comparisons) {
  const theirs = studyResults.comparisons.find((c) => c.a === ours.a && c.b === ours.b);
  sameNumbers(ours.pass, theirs.pass, `${ours.a} pass`);
  sameNumbers(ours.judge, theirs.judge, `${ours.a} judge`);
  sameRatio(ours.outputSpeed, theirs.genSpeed, `${ours.a} speed`);
  sameRatio(ours.trialTime, theirs.trialTime, `${ours.a} time`);
  for (const suiteId of SUITES) {
    sameNumbers(
      ours.bySuite[suiteId].pass,
      theirs.bySuite[suiteId].pass,
      `${ours.a} ${suiteId} pass`,
    );
    sameNumbers(
      ours.bySuite[suiteId].judge,
      theirs.bySuite[suiteId].judge,
      `${ours.a} ${suiteId} judge`,
    );
  }
}

const armSummary = (arm, rows) => {
  const judged = rows.filter((t) => t.judge);
  const failed = rows.filter((t) => !t.success);
  const failureModes = {};
  for (const t of failed) {
    const mode = t.facts.outcome?.failureMode ?? 'unknown';
    failureModes[mode] = (failureModes[mode] ?? 0) + 1;
  }
  const accepted = sum(rows.map((t) => t.engine.draftAccepted));
  const generated = sum(rows.map((t) => t.engine.draftGenerated));
  const reviewsFrom = (source) => {
    const js = judged.filter((t) => t.judgeSource === source);
    return { reviewed: js.length, mean: round2(mean(js.map((t) => t.judge.meanScore))) };
  };
  const bySuite = Object.fromEntries(
    SUITES.map((suiteId) => {
      const s = rows.filter((t) => t.suiteId === suiteId);
      const sj = s.filter((t) => t.judge);
      return [
        suiteId,
        {
          trials: s.length,
          passes: s.filter((t) => t.success).length,
          judged: sj.length,
          judgeMean: sj.length ? round2(mean(sj.map((t) => t.judge.meanScore))) : null,
          hours: round1(sum(s.map((t) => t.result.durationMs)) / 3600000),
        },
      ];
    }),
  );
  const memory = rows.map((t) => t.machineMemoryPeakMb).filter((n) => typeof n === 'number');
  return {
    arm: arm.arm,
    modelId: arm.modelId,
    label: arm.label,
    source: arm.source,
    quantization: arm.quantization,
    evalOnly: Boolean(arm.evalOnly),
    drafter: arm.drafter === 'none' ? 'built-in MTP head' : arm.drafter,
    downloadGb: round1((arm.catalog.downloadBytes + arm.catalog.drafterBytes) / 1e9),
    residentWeightsGib: round1(arm.catalog.residentBytes / 2 ** 30),
    trials: rows.length,
    passes: rows.length - failed.length,
    byRound: ROUNDS.map((round) => rows.filter((t) => t.round === round && t.success).length),
    bySuite,
    speedSensitiveFailures: rows.filter((t) => t.speedSensitive).length,
    failureModes,
    judged: judged.length,
    judgeMean: round2(mean(judged.map((t) => t.judge.meanScore))),
    artifactReviews: reviewsFrom('artifact'),
    workRecordReviews: reviewsFrom('work-record'),
    medianOutputTokensPerSec: median(
      rows.map((t) => t.metrics.derived?.genTokensPerSec).filter((n) => n > 0),
    ),
    medianPrefillTokensPerSec: median(
      rows.map((t) => t.metrics.derived?.promptTokensPerSec).filter((n) => n > 0),
    ),
    draftAcceptance: generated ? round2(accepted / generated) : null,
    inputTokens: sum(rows.map((t) => t.metrics.usage?.totalInputTokens ?? 0)),
    outputTokens: sum(rows.map((t) => t.metrics.derived?.genTokens ?? 0)),
    medianTrialMinutes: round1(median(rows.map((t) => t.result.durationMs)) / 60000),
    totalHours: round1(sum(rows.map((t) => t.result.durationMs)) / 3600000),
    machineMemoryPeakGb: {
      median: round1(median(memory) / 1024),
      max: round1(Math.max(...memory) / 1024),
    },
    constrainedTurnCutoffs: sum(rows.map((t) => t.reasoningCutoffs.constrainedTurn)),
    rambleCutoffs: sum(rows.map((t) => t.reasoningCutoffs.ramble)),
  };
};
const armSummaries = ARMS.map((arm) => armSummary(arm, rowsOf(arm.arm)));
assert.deepEqual(
  Object.fromEntries(armSummaries.map((s) => [s.arm, [s.passes, s.byRound, s.judged]])),
  {
    [Q4]: [125, [41, 41, 43], 57],
    [Q2]: [123, [40, 41, 42], 57],
    [Q3]: [124, [42, 41, 41], 57],
    [Q4UD]: [122, [41, 39, 42], 57],
    [Q8]: [125, [43, 41, 41], 57],
  },
);
for (const s of armSummaries) {
  const theirs = studyResults.arms.find((a) => a.model === s.arm);
  assert.equal(s.passes, theirs.passed);
  assert.equal(s.judged, theirs.judged);
  assert(Math.abs(s.judgeMean - theirs.judgeMean) < 0.005);
  assert.equal(s.artifactReviews.reviewed, theirs.artifactReviews.judged);
  assert.equal(s.workRecordReviews.reviewed, theirs.workRecordReviews.judged);
  assert.equal(s.constrainedTurnCutoffs, theirs.constrainedAborts);
  assert.equal(s.rambleCutoffs, theirs.rambleAborts);
}

// ── The scorecard round ────────────────────────────────────────────────────
const judgeModel = 'anthropic-cli/claude-sonnet-5-5';
const by = Object.fromEntries(armSummaries.map((s) => [s.arm, s]));
const note = `Qwen4 35B-A3B at five quantizations on a DGX Spark (NVIDIA GB10, Linux) with native ${NATIVE_RELEASE}: llama.cpp v1.1.1 (build ${LLAMA_BUILD}) on CUDA ${CUDA_TOOLKIT}. unsloth's UD-Q2_K_XL and UD-Q3_K_XL, the catalog's ggml-org Q4_K_M, unsloth's UD-Q4_K_XL (an eval-only comparison, not in the catalog) and ggml-org's Q8_0 each ran every scenario three times at their catalog settings, all with MTP speculation: 645 trials, December 9–10, 2026. None was repeated, replaced or set aside. The Q4 passed ${by[Q4].passes} of 129, Q2 ${by[Q2].passes}, Q3 ${by[Q3].passes}, the unsloth Q4 ${by[Q4UD].passes} and Q8 ${by[Q8].passes}, and Claude Sonnet 5.5's reviews ranged from ${by[Q8].judgeMean} to ${by[Q4].judgeMean}; no difference from the catalog Q4 is significant. Smaller decodes faster: paired by scenario, Q2 ${Math.round((comparisons.find((c) => c.a === Q2).outputSpeed.ratio - 1) * 100)}% faster than the Q4 and Q8 ${Math.round((1 - comparisons.find((c) => c.a === Q8).outputSpeed.ratio) * 100)}% slower. Three code-change books are reviewed on their work record (tool calls, test runs, edits and the final change), since their outcome tasks write none of the notes their rubrics name. Memory is not shown: the GB10 shares its memory with the GPU in a way the measurement cannot see; the full results give each build's resident weights and the machine's peak memory. Artifact reviews are by Claude Sonnet 5.5, one column per rubric.`;
const run = {
  id: runId,
  provenance: {
    startedAt,
    device: {
      label: 'DGX Spark Class',
      platform: 'linux',
      arch: 'arm64',
      memoryGb: [...ramGb][0],
      osRelease: `linux ${[...osReleases][0]}`,
      cpuModel: 'Arm Cortex-X925 + Cortex-A725 (20 cores)',
      gpuModel: 'NVIDIA GB10',
    },
    harnessCommit: HARNESS_COMMIT,
    gildeVersion: GILDE_VERSION,
    count: 3,
    judgeModelId: judgeModel,
    engineBuilds: {
      'llama-cpp': `Gezel native ${NATIVE_RELEASE} · llama.cpp v1.1.1 (build ${LLAMA_BUILD}) · CUDA ${CUDA_TOOLKIT} · ${LLAMA_REVISION}`,
    },
  },
  scope: 'suite',
  memoryCoverage: 'incomplete',
  suites: SUITES,
  scenariosBySuite,
  note,
};

const results = ARMS.flatMap((arm) =>
  SUITES.map((suiteId) => {
    const selected = trials.filter((t) => t.arm === arm.arm && t.suiteId === suiteId);
    const cellRows = scenariosBySuite[suiteId].map((scenarioId) => {
      const observed = selected
        .filter((t) => t.scenarioId === scenarioId)
        .toSorted((a, b) => a.repetition - b.repetition);
      assert.deepEqual(
        observed.map((t) => t.repetition),
        [1, 2, 3],
      );
      return {
        scenarioId,
        trials: observed.length,
        successes: observed.filter((t) => t.success).length,
        nonModelFailures: observed.filter((t) => t.nonModelFailure).length,
        medianDurationMs: Math.round(median(observed.map((t) => t.result.durationMs))),
      };
    });
    const reviewed = selected.filter((t) => t.tableReview.status === 'judged');
    const rubricIds = [...new Set(reviewed.map((t) => t.tableReview.rubricId))].sort();
    const kvTypes = new Set(selected.map((t) => t.engine.kvCacheType));
    assert.equal(kvTypes.size, 1);
    return {
      modelId: arm.modelId,
      label: arm.label,
      engine: 'llama-cpp',
      tier: arm.tier,
      parameterSize: arm.parameterSize,
      quantization: arm.quantization,
      runId,
      suiteId,
      runtime: {
        contextTokens: CONTEXT,
        peakMemoryMb: Math.round(median(selected.map((t) => t.metrics.process.peakRssMb))),
        kvCacheType: [...kvTypes][0],
      },
      taskMeasurements: [
        {
          id: 'all-attempts',
          label: `Native ${NATIVE_RELEASE} · CUDA · MTP · all attempts`,
          trials: selected.length,
          source: 'engine-log',
          outputTokensPerSec: observation(selected.map((t) => t.metrics.derived?.genTokensPerSec)),
          prefillTokensPerSec: observation(
            selected.map((t) => t.metrics.derived?.promptTokensPerSec),
          ),
          durationMs: observation(selected.map((t) => t.result.durationMs)),
          judgments: rubricIds.map((rubricId) => {
            const reports = reviewed
              .filter((t) => t.tableReview.rubricId === rubricId)
              .map((t) => t.judge);
            return {
              rubricId,
              meanScore: mean(reports.map((j) => j.meanScore)),
              artifacts: reports.length,
              judgeModel,
            };
          }),
          noArtifact: selected.filter((t) => t.tableReview.status === 'noArtifact').length,
          excludedReviews: 0,
          notApplicableReviews: selected.filter((t) => t.tableReview.status === 'notApplicable')
            .length,
        },
      ],
      cells: cellRows,
    };
  }),
);
const dataset = ScorecardDatasetSchema.parse({ schemaVersion: 1, runs: [run], results });

const counts = {
  trials: trials.length,
  passes: trials.filter((t) => t.success).length,
  taskFailures: trials.filter((t) => !t.success && !t.nonModelFailure).length,
  nonModelFailures: trials.filter((t) => t.nonModelFailure).length,
  failureClassOverrides: trials.filter((t) => t.failureClassOverride).length,
  speedSensitiveFailures: trials.filter((t) => t.speedSensitive).length,
  judged: trials.filter((t) => t.judge).length,
  artifactReviews: trials.filter((t) => t.judgeSource === 'artifact').length,
  workRecordReviews: trials.filter((t) => t.judgeSource === 'work-record').length,
  tableJudged: trials.filter((t) => t.tableReview.status === 'judged').length,
  tableNoArtifact: trials.filter((t) => t.tableReview.status === 'noArtifact').length,
  tableExcludedReviews: 0,
  tableNotApplicable: trials.filter((t) => t.tableReview.status === 'notApplicable').length,
  wrongSpeculationMode: 0,
};
if (process.env.PRINT_COUNTS) console.log(JSON.stringify({ counts, armSummaries }, null, 2));
assert.deepEqual(counts, {
  trials: 645,
  passes: 619,
  taskFailures: 26,
  nonModelFailures: 0,
  failureClassOverrides: 1,
  speedSensitiveFailures: 0,
  judged: 285,
  artifactReviews: 240,
  workRecordReviews: 45,
  tableJudged: 285,
  tableNoArtifact: 0,
  tableExcludedReviews: 0,
  tableNotApplicable: 360,
  wrongSpeculationMode: 0,
});

// Public data uses repository-relative references, never personal machine paths.
const home = homedir();
const sanitize = (value) => {
  if (typeof value === 'string') {
    let out = value
      .replaceAll(`${root}/`, '')
      .replaceAll(home, '<home>')
      .replace(/\/home\/[^/\s"'<>]+/g, '<home>');
    for (const name of hostnames) out = out.replaceAll(name, '<host>');
    return out;
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [sanitize(k), sanitize(v)]));
  return value;
};

const analysis = {
  method:
    'Paired by scenario: each arm’s mean over its three trials of a scenario, the difference averaged over scenarios (each arm minus the catalog Q4, ggml-org Q4_K_M), with a 95% bootstrap interval over scenarios (10,000 resamples, seed 20261209) and an exact two-sided sign-flip test over the scenarios whose arms differ. Pass rate covers all 43 scenarios; the review mean covers the 19 scenarios with a rubric. Output speed and trial time are the geometric mean over scenarios of the ratio of per-scenario means, with a bootstrap interval and no test.',
  multipleTests:
    'Four arms are each compared with one reference, so the Bonferroni threshold is 0.0125. No pass-rate or review difference clears it; the smallest p is Q3’s review difference (0.021). The per-suite rows are descriptive.',
  speedSensitiveRule:
    'A failure is speed-sensitive when it hit the hard ceiling, or when a stop triggered by elapsed time (the craftbook stale no-write repair loop, or the retry loop’s stall or long path) cut off a model turn that was still running. None did.',
  reviews: {
    artifact:
      'The round’s judge sweep: Claude Sonnet 5.5 through the anthropic-cli provider, each deliverable on its scenario’s rubric (16 scenarios). One call failed during round 1’s sweep, which logs a failed call as a missing artifact; re-running the sweep, which reuses every existing report, judged that trial alone.',
    workRecord:
      'bug-fix-tdd, codemod-sweep and refactor-module run as outcome tasks, so the model writes none of the notes their rubrics name (fix-notes.md, verification.md, change-notes.md). Each trial’s work record (every tool call, test run and edit from the project History in order, the final change against the seeded files, and the notes and task notes the model did write) was scored by Claude Sonnet 5.5 on the book’s own rubric axes, told that the recipe and its notes were not asked for. Published in judging/work-record-reviews.json, with each record.',
  },
  failureClassOverrides: CLASS_OVERRIDES,
  arms: armSummaries,
  comparisons,
  failures: trials
    .filter((t) => !t.success)
    .map((t) => ({
      arm: t.arm,
      round: t.round,
      unit: t.unit,
      trialId: t.trialId,
      failureClass: t.failureClass,
      failureMode: t.facts.outcome?.failureMode ?? null,
      reason: String(t.result.reason ?? '').slice(0, 400),
    })),
};

const details = {
  schemaVersion: 1,
  kind: 'scorecard-details',
  publicationId: runId,
  scorecardFile: 'scorecard.json',
  complete: true,
  newInferenceCalls: 0,
  newJudgeCalls: 0,
  counts,
  arms: ARMS.map((arm) => ({
    arm: arm.arm,
    modelId: arm.modelId,
    catalogModelId: arm.model,
    label: arm.label,
    source: arm.source,
    quantization: arm.quantization,
    catalogEntry: arm.catalog,
    evalOnly: Boolean(arm.evalOnly),
    speculation: arm.speculation,
    drafter: arm.drafter === 'none' ? 'built-in MTP head' : arm.drafter,
    draftTokens: 2,
    contextPerSlot: CONTEXT,
    reasoningBudgetTokens: arm.reasoningBudgetTokens,
    ubatchSize: Number(arm.ubatchSize),
  })),
  condition: {
    runId,
    scope: 'suite',
    note,
    startedAt,
    finishedAt,
    provenance: run.provenance,
    scenariosBySuite,
    design:
      'Three rounds, each running every suite once per arm (count 1), with the arm order rotating by round and suite, and scenario default time limits. A repetition is a round. One frozen catalog copy served every arm: gilde at 6af06f315 plus the unpublished Q2, Q3 and Q8 entries and an eval-only unsloth UD-Q4_K_XL entry. Workflow craftbook scenarios were graded on the first handoff, with no harness repair turns, by the graders corrected after the December 4 round, so nothing was regraded.',
    engineLaunch: `Every launch recorded native ${NATIVE_RELEASE}, llama.cpp build ${LLAMA_BUILD} at ${LLAMA_REVISION}, CUDA ${CUDA_TOOLKIT}, one slot, a ${CONTEXT.toLocaleString('en-US')}-token context, an f16 KV cache, a micro-batch of 512 and a 4,096-token reasoning budget, with MTP drafting two tokens: unsloth's builds with the MTP head built into their weights, ggml-org's with the ${SIDECAR} sidecar. Every trial's log shows drafted tokens.`,
    builds: `One tree served every cell: gezel ${HARNESS_COMMIT} with docs/speculative-decoding.md uncommitted, and one daemon build (dist built 2026-12-09 15:18–15:21).`,
    memory:
      'The scorecard table shows none: on the GB10 the per-process measurement cannot see the GPU’s share of the shared memory. Each arm’s resident weights (from its catalog entry, measured in the setup bench) and the whole machine’s memory in use at each trial’s peak are given under arms and trials; the machine figure includes the GPU’s share and every other process.',
    cells: cells.map(
      ({ round, arm, suite, head, dirty, dist, llama, startedAt: at, endedAt, rc }) => ({
        round,
        arm,
        suite,
        head,
        dirty,
        dist,
        llama,
        startedAt: at,
        endedAt,
        rc,
      }),
    ),
    judging:
      'Each round was judged after it finished, by Claude Sonnet 5.5 through the anthropic-cli provider, and the three code-change books afterwards on their work record. Every trial with a rubric was reviewed: 19 per arm per round.',
  },
  analysis,
  trials,
  judging: { judgeReports },
  reports: study,
  evidence: {
    availability:
      'Structured outcomes, score-trial facts (without the miscEvents, continuity and retrieval event lists), metrics, judge reports, work-record reviews with their records, the study plan and readout, and the driver log’s per-cell provenance are included. Generated artifacts, session transcripts and process logs remain in the local archive; their hashes are listed here.',
    pathConvention:
      'Repository-relative archive references, not download URLs. Home paths and the hostname are redacted; hashes identify the original files.',
    sourceFiles: sourceHashes,
  },
};

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const csvColumns = [
  ['model', (t) => t.modelId],
  ['quantization', (t) => armOf[t.arm].quantization],
  ['suite', (t) => t.suiteId],
  ['scenario', (t) => t.scenarioId],
  ['round', (t) => t.repetition],
  ['trialId', (t) => t.trialId],
  ['success', (t) => t.success],
  ['failureClass', (t) => t.failureClass ?? ''],
  ['failureMode', (t) => (t.success ? '' : (t.facts.outcome?.failureMode ?? ''))],
  ['speedSensitive', (t) => t.speedSensitive],
  ['durationMin', (t) => round1(t.result.durationMs / 60000)],
  ['toolCalls', (t) => t.facts.toolUse?.totalToolCalls ?? ''],
  ['inputTokens', (t) => t.metrics.usage?.totalInputTokens ?? ''],
  ['outputTokens', (t) => t.metrics.derived?.genTokens ?? ''],
  ['outputTokensPerSec', (t) => t.metrics.derived?.genTokensPerSec ?? ''],
  ['prefillTokensPerSec', (t) => t.metrics.derived?.promptTokensPerSec ?? ''],
  ['draftAccepted', (t) => t.engine.draftAccepted],
  ['draftGenerated', (t) => t.engine.draftGenerated],
  ['machineMemoryPeakMb', (t) => t.machineMemoryPeakMb ?? ''],
  ['constrainedTurnCutoffs', (t) => t.reasoningCutoffs.constrainedTurn],
  ['tableReview', (t) => t.tableReview.status],
  ['rubricId', (t) => t.tableReview.rubricId ?? ''],
  ['judgeMean', (t) => t.judge?.meanScore ?? ''],
  ['build', (t) => t.build],
  ['reason', (t) => (t.success ? '' : String(t.result.reason ?? '').slice(0, 240))],
];
const csv = [
  csvColumns.map(([name]) => name).join(','),
  ...trials.map((t) => csvColumns.map(([, get]) => csvCell(get(t))).join(',')),
].join('\n');

const files = new Map();
const addJson = (path, value) => files.set(path, `${JSON.stringify(sanitize(value), null, 2)}\n`);
addJson(`packages/core/src/scorecard/data/runs/${runId}.json`, dataset);
addJson(`${destination}/runs/${runId}.json`, dataset);
addJson(`${destination}/scorecard.json`, dataset);
addJson(`${destination}/scorecard-details.json`, details);
addJson(`${destination}/paired-analysis.json`, analysis);
for (const round of ROUNDS)
  addJson(`${destination}/judging/judge-report-${round}.json`, judgeReports[round]);
addJson(`${destination}/judging/work-record-reviews.json`, {
  method: analysis.reviews.workRecord,
  script: `${studyRoot}/scripts/judge-work-record.mts`,
  reviews: workRecordReviews,
});
files.set(`${destination}/trials.csv`, `${sanitize(csv)}\n`);
for (const [name, text] of Object.entries(study))
  files.set(`${destination}/${name}`, sanitize(text));
addJson(`${destination}/verification.json`, {
  counts,
  arms: ARMS.length,
  armScenarioCells: ARMS.length * 43,
  repetitions: 3,
  exactRepetitions: true,
  everyTrialRanMtpWithItsDrafter: true,
  everyTrialDraftedTokens: true,
  everyTrialRanItsCatalogContextAndMicroBatch: true,
  everyTrialInsideItsRecordedCell: true,
  everyTrialOnNative0166Build: true,
  everyJudgmentByClaudeSonnet55: true,
  workRecordReviewsMatchTheirRecords: true,
  cellBuilds: 'one tree and one daemon build, as recorded under condition.builds',
  pairedAnalysisMatchesStudy: true,
  originalEvidenceModified: false,
  newInferenceCalls: 0,
  newJudgeCalls: 0,
  graderCorrections: 0,
  failureClassOverrides: Object.keys(CLASS_OVERRIDES).length,
  judgeLedgerMatchesTrialReports: true,
  evidenceFilesVerified: Object.keys(sourceHashes).length,
  schemas: ['ScorecardDatasetSchema v1'],
});
addJson(`${destination}/manifest.json`, {
  schemaVersion: 1,
  publicationId: runId,
  regenerate:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-qwen4-sizes-scorecard.mjs',
  check:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-qwen4-sizes-scorecard.mjs --check',
  files: [...files].map(([path, value]) => ({
    path,
    bytes: Buffer.byteLength(value),
    sha256: sha(value),
  })),
});
for (const [path, value] of files) {
  assert(!value.includes('/home/') && !value.includes(home), `Personal path in ${path}`);
  for (const name of hostnames) assert(!value.includes(name), `Hostname in ${path}`);
  assert(
    !/\bBearer\s+[A-Za-z0-9._~-]{20,}|\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/.test(value),
    `Potential credential in ${path}`,
  );
  if (check)
    assert.equal(readFileSync(resolve(root, path), 'utf8'), value, `Publication drift: ${path}`);
  else {
    mkdirSync(dirname(resolve(root, path)), { recursive: true });
    if (!existsSync(resolve(root, path)) || readFileSync(resolve(root, path), 'utf8') !== value)
      writeFileSync(resolve(root, path), value);
  }
}
console.log(
  `${check ? 'Verified' : 'Wrote'} ${files.size} publication files: ${trials.length} trials; ${Object.keys(sourceHashes).length} evidence hashes.`,
);
