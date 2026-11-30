#!/usr/bin/env node
// Publish the 2026-11-27 DGX Spark Inkling 2 Mini vs Qwen 3.8 27B round from its evidence, without inference, judging or rescoring.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScorecardDatasetSchema } from '../packages/core/src/scorecard/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = '2026-11-27-spark-inkling-qwen';
const studyRoot = 'evals/runs/inkling-qwen-2026-11-27';
const ROUNDS = ['r1', 'r2', 'r3'];
const roundRoot = (round) => `evals/runs/scorecard-inkling-qwen-2026-11-27-${round}`;
const destination = `docs/handboek/assets/scorecards/${runId}`;
// The November speculative-decoding round, published and verified by its own
// importer: its Qwen DFlash2 arm is the descriptive baseline below.
const novemberDetails =
  'docs/handboek/assets/scorecards/2026-11-13-spark-speculative-decoding/scorecard-details.json';
const check = process.argv.includes('--check');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const sourceHashes = {};
const bytes = (path, expected) => {
  const value = readFileSync(resolve(root, path));
  const hash = sha(value);
  if (expected) assert.equal(hash, expected, `Evidence changed: ${path}`);
  sourceHashes[path] = hash;
  return value;
};
const read = (path, expected) => JSON.parse(bytes(path, expected));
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
  'inkling-tuning.md': 'evals/runs/tune-inkling2-mini-26b-nvfp4/REPORT.md',
};
const study = Object.fromEntries(
  Object.entries(studyFiles).map(([name, path]) => [name, bytes(path).toString()]),
);
const studyResults = read(`${studyRoot}/results.json`);
const driverMain = bytes(`${studyRoot}/driver-main.log`).toString();
const driverRerun = bytes(`${studyRoot}/driver-rerun.log`).toString();

const HARNESS_COMMIT = 'f6fe5ac2';
const PRE_COMMIT = 'f3e73d23';
// The eval catalog copy: gilde 0.3.14's data (the service pin at f6fe5ac2,
// Qwen entry byte-identical) plus the uncommitted Inkling 2 Mini entry.
const GILDE_VERSION = '0.3.14 + Inkling 2 Mini draft entry';
const NATIVE_RELEASE = '0.1.65';
// The launch stamp reads the repo's native pin, which stayed at 0.1.63 because
// pin-native-release refuses a draft release. The installed binaries were
// 0.1.65's, which the build number and upstream revision identify.
const NATIVE_PIN_STAMP = '0.1.63';
const LLAMA_BUILD = '12774';
const LLAMA_REVISION = '171527522610996f5f0acf12334e185156ca8f44';
const CUDA_TOOLKIT = '13.0';
const SUITES = ['core', 'productivity', 'developer', 'complex-work'];
const QWEN = 'qwen3.8-27b-q4';
const INKLING = 'inkling2-mini-26b-nvfp4';
const MODELS = {
  [QWEN]: { name: 'Qwen 3.8 (27B, Q4)', parameterSize: '27B', quantization: 'UD-Q4_K_M' },
  [INKLING]: { name: 'Inkling 2 Mini (26B, NVFP4)', parameterSize: '26B', quantization: 'NVFP4' },
};
const SPECULATION = { dflash: 'DFlash2', dspark: 'DSpark' };
// Both models ran their catalog settings for CUDA, so both carry the plain id.
const ARMS = [
  {
    arm: QWEN,
    model: QWEN,
    speculation: 'dflash',
    drafter: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf',
    reasoningBudgetTokens: 4096,
  },
  {
    arm: INKLING,
    model: INKLING,
    speculation: 'dspark',
    drafter: 'dspark-Inkling-2-Mini-Q8_0.gguf',
    reasoningBudgetTokens: 8192,
  },
].map((a) => ({
  ...a,
  modelId: a.model,
  label: `${MODELS[a.model].name} · ${SPECULATION[a.speculation]}`,
}));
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
const GAME_SCENARIOS = new Set(['tictactoe', 'petshop', 'tankcombat']);
const NON_MODEL_CLASSES = new Set(['infra', 'operator', 'grader']);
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
 * running. The same rule as the November round.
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

function tableReview(scenarioId, judge, ledgerRubric) {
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

// ── Cell provenance, from both driver logs ─────────────────────────────────
const parseCells = (log, source) => {
  const starts = [
    ...log.matchAll(
      /^\[driver\] cell start inkling-qwen-2026-11-27-(r\d) (\S+) (\S+) attempt=(\d+) head=(\S+) dirty=(\d+) dist=(.*?), llama=(build \d+) (\S+)$/gm,
    ),
  ].map((m) => ({
    source,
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
    ...log.matchAll(
      /^\[driver\] cell end inkling-qwen-2026-11-27-(r\d) (\S+) (\S+) rc=(\d+) (\S+)$/gm,
    ),
  ].map((m) => ({ round: m[1], arm: m[2], suite: m[3], rc: Number(m[4]), endedAt: m[5] }));
  assert.equal(starts.length, ends.length, `Unmatched cells in ${source}`);
  return starts.map((start) => {
    const end = ends.filter(
      (e) => e.round === start.round && e.arm === start.arm && e.suite === start.suite,
    );
    assert.equal(end.length, 1, `Cell ${start.round} ${start.arm} ${start.suite} in ${source}`);
    return { ...start, rc: end[0].rc, endedAt: end[0].endedAt };
  });
};
const mainCells = parseCells(driverMain, 'driver-main.log');
const rerunCells = parseCells(driverRerun, 'driver-rerun.log');
assert.equal(mainCells.length, 24);
assert.deepEqual(
  rerunCells.map((c) => `${c.round} ${c.arm} ${c.suite}`),
  [`r1 ${INKLING} core`, `r1 ${INKLING} productivity`],
);
const superseded = (c) =>
  c.source === 'driver-main.log' &&
  c.round === 'r1' &&
  c.arm === INKLING &&
  (c.suite === 'core' || c.suite === 'productivity');
const cells = [...mainCells.filter((c) => !superseded(c)), ...rerunCells];
assert.equal(cells.length, 24);
assert(cells.every((c) => c.attempt === 1 && c.llama === `build ${LLAMA_BUILD}`));
assert(
  cells.every((c) => c.rc === 0 || c.rc === 1),
  'A cell ended on a setup failure',
);
// Three builds. The core dist the first two Qwen cells ran on predates the
// constrained-turn fix, whose branches are Inkling-only; f6fe5ac2 is exactly
// the uncommitted tree the next three cells ran on (PLAN.md, round 1 notes).
const BEFORE_FIX = { head: PRE_COMMIT, dirty: 8, distCore: '2026-11-26 23:05:54' };
const FIX_UNCOMMITTED = { head: PRE_COMMIT, dirty: 12, distCore: '2026-11-27 05:18:49' };
const COMMITTED = { head: HARNESS_COMMIT, dirty: 0, distCore: '2026-11-27 05:18:49' };
const buildOf = (c) => {
  const key = `${c.round} ${c.arm} ${c.suite}`;
  if ([`r1 ${QWEN} core`, `r1 ${QWEN} productivity`].includes(key)) return BEFORE_FIX;
  if (
    [`r1 ${QWEN} developer`, `r1 ${INKLING} developer`, `r1 ${INKLING} complex-work`].includes(key)
  )
    return FIX_UNCOMMITTED;
  return COMMITTED;
};
for (const c of cells) {
  const build = buildOf(c);
  assert.equal(c.head, build.head, `Head for ${c.round} ${c.arm} ${c.suite}`);
  assert.equal(c.dirty, build.dirty, `Tree for ${c.round} ${c.arm} ${c.suite}`);
  assert.equal(
    c.dist.split(',').at(-1).trim(),
    build.distCore,
    `Build for ${c.round} ${c.arm} ${c.suite}`,
  );
}
for (const c of mainCells.filter(superseded)) assert.equal(c.head, PRE_COMMIT);
const cellFor = (round, arm, suite) =>
  cells.find((c) => c.round === round && c.arm === arm && c.suite === suite);

// ── Trials ─────────────────────────────────────────────────────────────────
const trials = [];
const scenariosBySuite = {};
const hostnames = new Set();
for (const [roundIndex, round] of ROUNDS.entries()) {
  const ledger = new Map(judgeReports[round].perTrial.map((entry) => [entry.trialId, entry]));
  assert.deepEqual(
    dirs(roundRoot(round)),
    round === 'r1' ? [INKLING, 'pre-fix', QWEN] : [INKLING, QWEN],
  );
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
        const judge = existsSync(resolve(root, judgePath)) ? read(judgePath) : null;
        const daemonLog = bytes(`${trialDir}/daemon.log`).toString('latin1');
        const harnessLog = bytes(`${trialDir}/log.txt`).toString('latin1');
        assert.equal(result.trialId, trialId);
        assert.equal(facts.trialId, trialId);
        assert.equal(result.modelId, arm.model);
        assert.equal(result.scenarioId, scenarioId);
        assert.equal(facts.outcome.success, result.success);
        assert.deepEqual(facts.judge ?? null, judge);
        assert.equal(metrics.usage?.source, 'engine-log');
        // The trial ran inside the cell the driver log records for it.
        const started = Date.parse(result.startedAt);
        assert(
          started >= Date.parse(cell.startedAt) && started <= Date.parse(cell.endedAt),
          `Trial outside its cell: ${trialDir}`,
        );
        if (facts.host?.hostname) hostnames.add(facts.host.hostname);
        assert.equal(facts.host.frameworkBuild?.buildNumber, LLAMA_BUILD);
        assert.equal(facts.host.frameworkBuild?.revision, LLAMA_REVISION);
        const entry = ledger.get(trialId);
        assert.equal(Boolean(entry), Boolean(judge), `Judge ledger disagrees: ${trialId}`);
        if (entry) {
          assert.equal(entry.modelId, arm.model);
          assert.equal(entry.meanScore, judge.meanScore);
          assert.equal(
            `${judge.judgeProvider}/${judge.judgeModel}`,
            'anthropic-cli/claude-sonnet-5-5',
          );
        }
        const speculation = observedSpeculation(daemonLog, arm.model);
        assert.equal(speculation.mode, arm.speculation, `Wrong speculation mode: ${trialDir}`);
        assert(speculation.launches.length > 0, `No engine launch recorded: ${trialDir}`);
        for (const launch of speculation.launches) {
          assert.equal(launch.nativeRelease, NATIVE_PIN_STAMP);
          assert.equal(launch.upstreamRevision, LLAMA_REVISION);
          assert.equal(launch.cudaToolkit, CUDA_TOOLKIT);
          assert.equal(launch.backend, 'cuda');
          assert.equal(launch.specType, 'draft-dflash');
          assert.equal(launch.specDraftModel, arm.drafter);
          assert.equal(launch.slots, 1);
          assert.equal(launch.contextPerSlot, 262144);
          assert.equal(launch.ubatchSize, '512');
          assert.equal(launch.reasoningBudgetTokens, arm.reasoningBudgetTokens);
        }
        const reason = String(result.reason ?? '');
        const failed = !result.success;
        const ceiling = failed && hardCeiling(reason);
        const turnMs = failed ? interruptedTurnMs(harnessLog, daemonLog) : null;
        const speedSensitive =
          failed && (ceiling || (turnMs !== null && TIME_TRIGGERED.test(reason)));
        const trimmedFacts = Object.fromEntries(
          Object.entries(facts).filter(([key]) => !FACT_KEYS_LEFT_OUT.includes(key)),
        );
        trials.push({
          arm: arm.arm,
          modelId: arm.modelId,
          catalogModelId: arm.model,
          speculation: arm.speculation,
          suiteId,
          scenarioId,
          unit: `${suiteId}/${scenarioId}`,
          round,
          repetition: roundIndex + 1,
          trialId,
          build: `${cell.head}${cell.dirty ? `+${cell.dirty} uncommitted` : ''} (core dist ${buildOf(cell).distCore})`,
          success: result.success,
          nonModelFailure: failed && NON_MODEL_CLASSES.has(result.failureClass ?? ''),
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
            launches: speculation.launches.length,
            draftAccepted: speculation.accepted,
            draftGenerated: speculation.generated,
            contextTokens: result.engineContext?.grantedPerSlotTokens ?? null,
            kvCacheType: result.engineContext?.kvCacheType ?? null,
            ubatchSize: Number(speculation.launches[0].ubatchSize),
          },
          reasoningCutoffs: {
            constrainedTurn: (daemonLog.match(/no-tool-signal \(reasoningCharLimit/g) ?? []).length,
            ramble: (daemonLog.match(/ABORT-FIRED reason=ramble/g) ?? []).length,
          },
          result,
          metrics,
          facts: trimmedFacts,
          judge,
          tableReview: tableReview(scenarioId, judge, entry?.rubric),
          evidence: Object.fromEntries(
            [
              'result.json',
              'facts.json',
              'metrics.json',
              'daemon.log',
              'log.txt',
              ...(judge ? ['llm-judge.json'] : []),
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
assert.equal(trials.length, 258);
assert.equal(new Set(trials.map((t) => t.trialId)).size, 258);
assert(trials.every((t) => t.facts.host.frameworkVariant === 'cuda'));
assert(trials.every((t) => t.facts.host.gpuModel === 'NVIDIA GB10'));
const osReleases = new Set(trials.map((t) => t.facts.host.osRelease));
assert.equal(osReleases.size, 1);
const ramGb = new Set(trials.map((t) => t.facts.host.totalRamGb));
assert.equal(ramGb.size, 1);

// Inkling's first round-1 core and productivity cells, before the
// constrained-turn fix. Kept as evidence, never scored.
const preFixRoot = `${roundRoot('r1')}/pre-fix/${INKLING}`;
const preFix = ['core', 'productivity'].flatMap((suiteId) =>
  scenariosBySuite[suiteId].map((scenarioId) => {
    const [trialId] = dirs(`${preFixRoot}/${suiteId}/${scenarioId}`);
    const path = `${preFixRoot}/${suiteId}/${scenarioId}/${trialId}/result.json`;
    const result = read(path);
    return {
      suiteId,
      scenarioId,
      trialId,
      success: result.success,
      reason: result.success ? '' : String(result.reason ?? '').slice(0, 240),
      evidence: { path, sha256: sourceHashes[path] },
    };
  }),
);
assert.equal(preFix.length, 24);
assert.equal(preFix.filter((t) => t.success).length, 21);

const startedAt = trials
  .map((t) => t.result.startedAt)
  .sort()
  .at(0);
const finishedAt = trials
  .map((t) => t.result.finishedAt)
  .sort()
  .at(-1);

// ── The paired analysis the plan fixed in advance ──────────────────────────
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
  const r = rng(20261127);
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < diffs.length; j++) s += diffs[Math.floor(r() * diffs.length)];
    means.push(s / diffs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * iters)], means[Math.floor(0.975 * iters)]];
}
/** Exact two-sided sign-flip test over the scenarios whose models differ. */
function signFlip(diffs) {
  const nonzero = diffs.filter((d) => Math.abs(d) > 1e-12);
  const observed = Math.abs(nonzero.reduce((a, b) => a + b, 0));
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
    [...byUnit].map(([unit, values]) => [
      unit,
      { mean: mean(values), n: values.length, sum: sum(values) },
    ]),
  );
}
function paired(rowsA, rowsB, pick) {
  const a = unitMeans(rowsA, pick);
  const b = unitMeans(rowsB, pick);
  const units = [...a.keys()].filter((unit) => b.has(unit)).sort();
  const diffs = units.map((unit) => a.get(unit).mean - b.get(unit).mean);
  return {
    units: units.length,
    diff: units.length ? mean(diffs) : null,
    ci: bootstrapCi(diffs),
    exact: signFlip(diffs),
    perUnit: units.map((unit, i) => ({ unit, a: a.get(unit), b: b.get(unit), diff: diffs[i] })),
  };
}
const passValue = (t) => (t.success ? 1 : 0);
const judgeValue = (t) => t.judge?.meanScore ?? null;
const inkling = trials.filter((t) => t.arm === INKLING);
const qwen = trials.filter((t) => t.arm === QWEN);
const compare = (rowsA, rowsB) => ({
  pass: paired(rowsA, rowsB, passValue),
  passExSpeed: paired(rowsA, rowsB, (t) => (t.speedSensitive ? null : passValue(t))),
  judge: paired(rowsA, rowsB, judgeValue),
  bySuite: Object.fromEntries(
    SUITES.map((suiteId) => {
      const a = rowsA.filter((t) => t.suiteId === suiteId);
      const b = rowsB.filter((t) => t.suiteId === suiteId);
      return [suiteId, { pass: paired(a, b, passValue), judge: paired(a, b, judgeValue) }];
    }),
  ),
});
const main = { a: INKLING, b: QWEN, ...compare(inkling, qwen) };

// The importer must reach the study's own numbers from the raw evidence.
const theirs = studyResults.comparisons.find((c) => c.a === INKLING && c.b === QWEN);
const sameNumbers = (ours, study, label) => {
  assert.equal(ours.units, study.units, `${label} scenarios`);
  assert(Math.abs(ours.diff - study.diff) < 1e-12, `${label} drift`);
  assert.deepEqual(ours.ci, study.ci, `${label} interval drift`);
};
sameNumbers(main.pass, theirs.pass, 'pass');
sameNumbers(main.judge, theirs.judge, 'judge');
for (const suiteId of SUITES) {
  sameNumbers(main.bySuite[suiteId].pass, theirs.bySuite[suiteId].pass, `${suiteId} pass`);
  sameNumbers(main.bySuite[suiteId].judge, theirs.bySuite[suiteId].judge, `${suiteId} judge`);
}

// Descriptive only: this Qwen against the November round's Qwen DFlash2 arm
// (llama.cpp v0.9.0, native 0.1.62, gezel 9e5fd58f). Engine and framework both
// changed, so a difference here is drift, not an engine-only effect.
const november = JSON.parse(bytes(novemberDetails).toString())
  .trials.filter((t) => t.arm === 'qwen3.8-27b-q4.dflash')
  .map((t) => ({ unit: t.unit, success: t.success, judge: t.judge }));
assert.equal(november.length, 129);
const drift = {
  a: `${QWEN} (this round)`,
  b: `${QWEN} (2026-11-13-spark-speculative-decoding, DFlash2 arm)`,
  pass: paired(qwen, november, passValue),
  judge: paired(qwen, november, judgeValue),
};
const theirDrift = studyResults.comparisons.find((c) => c.b.includes('spec-ab'));
sameNumbers(drift.pass, theirDrift.pass, 'drift pass');
sameNumbers(drift.judge, theirDrift.judge, 'drift judge');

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
  return {
    arm: arm.arm,
    modelId: arm.modelId,
    label: arm.label,
    trials: rows.length,
    passes: rows.length - failed.length,
    byRound: ROUNDS.map((round) => rows.filter((t) => t.round === round && t.success).length),
    bySuite,
    speedSensitiveFailures: rows.filter((t) => t.speedSensitive).length,
    failureModes,
    judged: judged.length,
    judgeMean: round2(mean(judged.map((t) => t.judge.meanScore))),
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
    constrainedTurnCutoffs: sum(rows.map((t) => t.reasoningCutoffs.constrainedTurn)),
    trialsWithConstrainedTurnCutoffs: rows.filter((t) => t.reasoningCutoffs.constrainedTurn > 0)
      .length,
    rambleCutoffs: sum(rows.map((t) => t.reasoningCutoffs.ramble)),
  };
};
const armSummaries = [armSummary(ARMS[1], inkling), armSummary(ARMS[0], qwen)];
assert.deepEqual(
  Object.fromEntries(armSummaries.map((s) => [s.arm, [s.passes, s.byRound, s.judged]])),
  {
    [INKLING]: [116, [41, 38, 37], 57],
    [QWEN]: [124, [42, 41, 41], 57],
  },
);
for (const s of armSummaries) {
  const study = studyResults.arms.find((a) => a.arm === s.arm);
  assert.equal(s.passes, study.passed);
  assert.equal(s.judged, study.judged);
  assert(Math.abs(s.judgeMean - study.judgeMean) < 0.005);
  assert.equal(s.constrainedTurnCutoffs, study.constrainedAborts);
  assert.equal(s.rambleCutoffs, study.rambleAborts);
}

// ── The scorecard round ────────────────────────────────────────────────────
const judgeModel = 'anthropic-cli/claude-sonnet-5-5';
const [ink, qw] = armSummaries;
const note = `Inkling 2 Mini (26B NVFP4, DSpark drafter) against Qwen 3.8 27B Q4 (DFlash2 drafter) on a DGX Spark (NVIDIA GB10, Linux) with native ${NATIVE_RELEASE}: llama.cpp v1.1.0 (build ${LLAMA_BUILD}) on CUDA ${CUDA_TOOLKIT}. Each model ran every scenario three times, at its catalog settings except one: the test harness capped every llama.cpp micro-batch at 512, which raised Inkling's catalog value of 128. 258 trials ran November 27–29, 2026. None was repeated, replaced or set aside, except that Inkling's first round-1 core and productivity runs (21 of 24 passed) were re-run after a Gezel fix to its reasoning on single-action turns, so that every Inkling trial ran the same code. Qwen passed ${qw.passes} of 129 and Inkling ${ink.passes}. Inkling matched Qwen on core and productivity and was reviewed higher on the three games, but passed 18 of 27 complex workflows to Qwen's 26 and was reviewed lower on engineering work (−0.88 points). It decoded faster (${ink.medianOutputTokensPerSec} against ${qw.medianOutputTokensPerSec} tokens a second, engine-log medians) but read prompts at half Qwen's speed. Memory is not shown: the GB10 shares its memory with the GPU in a way the measurement cannot see. Artifact reviews are by Claude Sonnet 5.5, one column per rubric.`;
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
      'llama-cpp': `Gezel native ${NATIVE_RELEASE} · llama.cpp v1.1.0 (build ${LLAMA_BUILD}) · CUDA ${CUDA_TOOLKIT} · ${LLAMA_REVISION}`,
    },
  },
  scope: 'suite',
  memoryCoverage: 'incomplete',
  suites: SUITES,
  scenariosBySuite,
  note,
};

const mode = (values) => {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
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
      tier: 'medium',
      parameterSize: MODELS[arm.model].parameterSize,
      quantization: MODELS[arm.model].quantization,
      runId,
      suiteId,
      runtime: {
        contextTokens: mode(selected.map((t) => t.engine.contextTokens)),
        peakMemoryMb: Math.round(median(selected.map((t) => t.metrics.process.peakRssMb))),
        kvCacheType: [...kvTypes][0],
      },
      taskMeasurements: [
        {
          id: 'all-attempts',
          label: `Native ${NATIVE_RELEASE} · CUDA · ${SPECULATION[arm.speculation]} · all attempts`,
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
  rawNonModelFailures: trials.filter((t) => t.nonModelFailure).length,
  speedSensitiveFailures: trials.filter((t) => t.speedSensitive).length,
  judged: trials.filter((t) => t.judge).length,
  tableJudged: trials.filter((t) => t.tableReview.status === 'judged').length,
  tableNoArtifact: trials.filter((t) => t.tableReview.status === 'noArtifact').length,
  tableExcludedReviews: 0,
  tableNotApplicable: trials.filter((t) => t.tableReview.status === 'notApplicable').length,
  wrongSpeculationMode: 0,
  supersededPreFixTrials: preFix.length,
};
if (process.env.PRINT_COUNTS) {
  console.log(
    JSON.stringify(
      {
        counts,
        armSummaries,
        speed: trials
          .filter((t) => t.speedSensitive)
          .map((t) => [t.arm, t.round, t.unit, t.speedSensitiveBecause]),
      },
      null,
      2,
    ),
  );
}
assert.deepEqual(counts, EXPECTED_COUNTS());
function EXPECTED_COUNTS() {
  return {
    trials: 258,
    passes: 240,
    taskFailures: 18,
    rawNonModelFailures: 0,
    speedSensitiveFailures: 4,
    judged: 114,
    tableJudged: 114,
    tableNoArtifact: 0,
    tableExcludedReviews: 0,
    tableNotApplicable: 144,
    wrongSpeculationMode: 0,
    supersededPreFixTrials: 24,
  };
}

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
    'Paired by scenario: each model’s mean over its three trials of a scenario, the difference averaged over scenarios (Inkling minus Qwen), with a 95% bootstrap interval over scenarios (10,000 resamples, seed 20261127) and an exact two-sided sign-flip test over the scenarios whose models differ. Pass rate covers all 43 scenarios; the review mean covers the 19 scenarios with a rubric. passExSpeed leaves speed-sensitive failures out, which favors the model that had them, so it bounds rather than estimates.',
  multipleTests:
    'Ten tests decide nothing on their own here: the plan fixed two endpoints (pass rate and review mean, all scenarios), and the per-suite rows are descriptive.',
  speedSensitiveRule:
    'A failure is speed-sensitive when it hit the hard ceiling, or when a stop triggered by elapsed time (the craftbook stale no-write repair loop, or the retry loop’s stall or long path) cut off a model turn that was still running: the daemon logged that turn as stopped within 20 seconds of the harness’s stop. Attempt-counted stops never count, whatever was running.',
  arms: armSummaries,
  comparison: main,
  descriptiveDrift: drift,
  speedSensitive: trials
    .filter((t) => t.speedSensitive)
    .map((t) => ({
      arm: t.arm,
      round: t.round,
      unit: t.unit,
      trialId: t.trialId,
      because: t.speedSensitiveBecause,
      reason: String(t.result.reason ?? ''),
    })),
  failures: trials
    .filter((t) => !t.success)
    .map((t) => ({
      arm: t.arm,
      round: t.round,
      unit: t.unit,
      trialId: t.trialId,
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
  models: MODELS,
  arms: ARMS.map(({ arm, modelId, model, speculation, drafter, label, reasoningBudgetTokens }) => ({
    arm,
    modelId,
    catalogModelId: model,
    label,
    speculation,
    catalogDefault: true,
    drafter,
    reasoningBudgetTokens,
    ubatchSize: 512,
    catalogUbatchSize: model === INKLING ? 128 : null,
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
      'Three rounds, each running every suite once per model (count 1, count-strict), with the model order alternating by round and suite, and scenario default time limits. A repetition is a round. One catalog copy served both models: gilde 0.3.14’s data, whose Qwen entry is the shipped one, plus the uncommitted Inkling 2 Mini entry.',
    engineLaunch: `Every launch recorded one slot, 262,144 tokens of context, an f16 KV cache and a micro-batch (ubatch) of 512. The 512 comes from the harness’s device-safety guard, an install-wide setting that outranks a model’s own: it matches what Qwen gets by default, but it raised Inkling’s catalog value of 128, which on this engine reserves an attention compute buffer about four times as large (about 25.6 GB instead of 6.4 GB at this context). The guard is now a cap. Launch stamps read native ${NATIVE_PIN_STAMP} because the repository pin had not moved off it (pin-native-release refuses a draft release); the binaries were ${NATIVE_RELEASE}’s, llama.cpp build ${LLAMA_BUILD} at ${LLAMA_REVISION}, which every trial’s host record confirms.`,
    builds:
      'Every cell ran a clean, single build except round 1’s first five. Qwen’s round-1 core and productivity ran gezel f3e73d23 with the uncommitted loopSpan (looped-KV pricing) change. Then a constrained-turn fix whose branches apply only to Inkling was added and the service rebuilt, and Qwen’s round-1 developer and Inkling’s round-1 developer and complex-work ran that uncommitted tree. It was committed unchanged as f6fe5ac2, which every later cell ran without a rebuild. Inkling’s round-1 core and productivity were re-run on it after round 3.',
    cells: cells.map(
      ({ source, round, arm, suite, head, dirty, dist, llama, startedAt: at, endedAt, rc }) => ({
        source,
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
      'Each round was judged after it finished; the rerun pass re-judged round 1 after its two Inkling cells were replaced, and rewrote the round 2 and 3 ledgers unchanged in substance. Every trial with a deliverable and a rubric was judged: 19 per model per round.',
    excludedAttempts:
      'Inkling’s first round-1 core and productivity runs (24 trials, 21 passed) ran before the constrained-turn fix and were replaced by the rerun. They are listed under supersededPreFix with their outcomes and evidence hashes and are not scored. The tuning pass (evals/runs/tune-inkling2-mini-26b-nvfp4/) and its arm B and C checks are separate studies.',
  },
  analysis,
  supersededPreFix: preFix,
  trials,
  judging: { judgeReports },
  reports: study,
  evidence: {
    availability:
      'Structured outcomes, score-trial facts (without the miscEvents, continuity and retrieval event lists), metrics, judge reports, the study plan and readout, the Inkling onboarding report, and both driver logs’ per-cell provenance are included. Generated artifacts, session transcripts and process logs remain in the local archive; their hashes are listed here.',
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
  ['speculation', (t) => t.speculation],
  ['suite', (t) => t.suiteId],
  ['scenario', (t) => t.scenarioId],
  ['round', (t) => t.repetition],
  ['trialId', (t) => t.trialId],
  ['success', (t) => t.success],
  ['failureClass', (t) => (t.success ? '' : t.result.failureClass)],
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
files.set(`${destination}/trials.csv`, `${sanitize(csv)}\n`);
for (const [name, text] of Object.entries(study))
  files.set(`${destination}/${name}`, sanitize(text));
addJson(`${destination}/verification.json`, {
  counts,
  models: ARMS.length,
  modelScenarioCells: ARMS.length * 43,
  repetitions: 3,
  exactRepetitions: true,
  everyTrialRanItsModelsSpeculation: true,
  everyTrialInsideItsRecordedCell: true,
  everyTrialOnNative0165Build: true,
  cellBuilds: 'three, as recorded under condition.builds',
  pairedAnalysisMatchesStudy: true,
  originalEvidenceModified: false,
  newInferenceCalls: 0,
  newJudgeCalls: 0,
  rawClassificationCorrections: 0,
  judgeLedgerMatchesTrialReports: true,
  evidenceFilesVerified: Object.keys(sourceHashes).length,
  schemas: ['ScorecardDatasetSchema v1'],
});
addJson(`${destination}/manifest.json`, {
  schemaVersion: 1,
  publicationId: runId,
  regenerate:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-inkling-qwen-scorecard.mjs',
  check:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-inkling-qwen-scorecard.mjs --check',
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
