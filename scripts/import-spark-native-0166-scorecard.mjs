#!/usr/bin/env node
// Publish the 2026-12-04 DGX Spark five-model round on native 0.1.66 from its evidence, without inference, judging or rescoring.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScorecardDatasetSchema } from '../packages/core/src/scorecard/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = '2026-12-04-spark-native-0-1-66';
const studyRoot = 'evals/runs/native0166-scorecard-2026-12-04';
const ROUNDS = ['r1', 'r2', 'r3'];
const roundRoot = (round) => `evals/runs/scorecard-native0166-2026-12-04-${round}`;
const destination = `docs/handboek/assets/scorecards/${runId}`;
// The November Inkling and Qwen round, published and verified by its own
// importer: the descriptive baseline for the two models both rounds ran.
const novemberDetails =
  'docs/handboek/assets/scorecards/2026-11-27-spark-inkling-qwen/scorecard-details.json';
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
};
const study = Object.fromEntries(
  Object.entries(studyFiles).map(([name, path]) => [name, bytes(path).toString()]),
);
const studyResults = read(`${studyRoot}/results.json`);
// Grader corrections (scripts/regrade.mts in the study folder): failed trials
// a corrected grader passes, judged from the files each trial left. Only an
// entry whose remaining failures are empty is applied.
const regrade = read(`${studyRoot}/regrade.json`);
const CORRECTION_RULES = {
  'outcome-contract':
    'The task rendered as an outcome under a contract, so the model never saw the recipe; it is judged on the contract (its deliverables, the code oracles and a finished task), not on the recipe’s process files, task notes, required tool calls or History evidence.',
  'artifact-drawer':
    'week-plan’s test looked for its report in the workspace; the book writes it to the artifacts drawer (corrected in week-plan 1.0.6).',
  'runtime-repair-reads':
    'With no harness repair turns, an unread seeded input (here a brief that repeats the request) is reported, not judged.',
  'fanout-best-host':
    'author-fanout counted the children of an earlier run of the book without a fan-out; it now counts the host that fanned out, whose four per-store runs the project history records.',
};
const corrections = new Map();
for (const entry of regrade.entries) {
  assert(CORRECTION_RULES[entry.rule], `Unknown correction rule ${entry.rule}`);
  if (!entry.pass) continue;
  assert.deepEqual(entry.remaining, [], `Correction with failures left: ${entry.trialId}`);
  assert(!corrections.has(entry.trialId), `Two corrections for ${entry.trialId}`);
  corrections.set(entry.trialId, entry);
}
const driverMain = bytes(`${studyRoot}/driver-main.log`).toString();

const HARNESS_COMMIT = 'f96a4c40';
const EARLY_COMMIT = '02049428';
const DIST = '2026-12-04 20:46:21,2026-12-04 20:45:14,2026-12-04 20:44:39';
const GILDE_VERSION = 'gilde 26181e0d8 + corrected Qwen4 and MiniCPM5 entries';
const NATIVE_RELEASE = '0.1.66';
// The launch stamp reads the repository's native pin, compiled into the Dec 4
// build while it still named 0.1.65. The installed binaries were 0.1.66's,
// which the build number and upstream revision identify.
const NATIVE_PIN_STAMP = '0.1.65';
const LLAMA_BUILD = '12977';
const LLAMA_REVISION = '1579b02545274244eb159d204218d8dfab37baf0';
const CUDA_TOOLKIT = '13.0';
const SUITES = ['core', 'productivity', 'developer', 'complex-work'];
const QWEN = 'qwen3.8-27b-q4';
const QWEN4 = 'qwen4-35b-a3b-q4';
const INKLING = 'inkling2-mini-26b-nvfp4';
const FLASH = 'qwen3.8-flash-next-iq4';
const MINICPM = 'minicpm5-15b-a2.5b-q4';
const REFERENCE = QWEN;
const MODELS = {
  [QWEN]: {
    name: 'Qwen 3.8 (27B, Q4)',
    parameterSize: '27B',
    quantization: 'UD-Q4_K_M',
    tier: 'medium',
  },
  [QWEN4]: {
    name: 'Qwen4 (35B-A3B, Q4)',
    parameterSize: '35B',
    quantization: 'Q4_K_M',
    tier: 'medium',
  },
  [INKLING]: {
    name: 'Inkling 2 Mini (26B, NVFP4)',
    parameterSize: '26B',
    quantization: 'NVFP4',
    tier: 'medium',
  },
  [FLASH]: {
    name: 'Qwen 3.8 Flash Next (180B-A6B, 4-bit)',
    parameterSize: '180B',
    quantization: 'UD-IQ4_XS',
    tier: 'large',
  },
  [MINICPM]: {
    name: 'MiniCPM5 (15B-A2.5B, Q4)',
    parameterSize: '15B',
    quantization: 'Q4_K_M',
    tier: 'medium',
  },
};
const SPECULATION = { dflash: 'DFlash2', dspark: 'DSpark', none: 'no speculation' };
// Every model ran its catalog settings for CUDA, so every one carries its plain id.
const ARMS = [
  {
    model: QWEN,
    speculation: 'dflash',
    specType: 'draft-dflash',
    drafter: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf',
    reasoningBudgetTokens: 4096,
    contextPerSlot: 262144,
    ubatchSize: '512',
  },
  {
    model: QWEN4,
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    reasoningBudgetTokens: 4096,
    contextPerSlot: 1048576,
    ubatchSize: '512',
  },
  {
    model: INKLING,
    speculation: 'dspark',
    specType: 'draft-dflash',
    drafter: 'dspark-Inkling-2-Mini-Q8_0.gguf',
    reasoningBudgetTokens: 8192,
    contextPerSlot: 262144,
    ubatchSize: '128',
  },
  {
    model: FLASH,
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    reasoningBudgetTokens: 4096,
    contextPerSlot: 65536,
    ubatchSize: '512',
  },
  {
    model: MINICPM,
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    reasoningBudgetTokens: 4096,
    contextPerSlot: 524288,
    ubatchSize: '512',
  },
].map((a) => ({
  ...a,
  arm: a.model,
  modelId: a.model,
  label:
    a.speculation === 'none'
      ? MODELS[a.model].name
      : `${MODELS[a.model].name} · ${SPECULATION[a.speculation]}`,
}));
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
// Outcome-rendered books whose `test.json` checks section headings the task
// never asks for, under first-handoff grading: 0 of 15 for every model here.
const CAVEAT_BOOKS = new Set([
  'productivity/craftbook-powerpoint-deck',
  'productivity/craftbook-week-plan',
  'developer/craftbook-codemod-sweep',
  'developer/craftbook-refactor-module',
  'developer/craftbook-bug-fix-tdd',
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
 * running. The same rule as the November rounds.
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

// ── Cell provenance, from the driver log ───────────────────────────────────
const starts = [
  ...driverMain.matchAll(
    /^\[driver\] cell start native0166-2026-12-04-(r\d) (\S+) (\S+) attempt=(\d+) head=(\S+) dirty=(\d+) dist=(.*?), llama=(build \d+) (\S+)$/gm,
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
    /^\[driver\] cell end native0166-2026-12-04-(r\d) (\S+) (\S+) rc=(\d+) (\S+)$/gm,
  ),
].map((m) => ({ round: m[1], arm: m[2], suite: m[3], rc: Number(m[4]), endedAt: m[5] }));
// The power outage of 2026-12-08 ended one cell without an end line. resume.sh
// ran its two unfinished scenarios into the same cell and logged its own pair.
const resumeStarts = [
  ...driverMain.matchAll(
    /^\[driver\] resume cell start native0166-2026-12-04-(r\d) (\S+) (\S+) scenarios=(\S+) attempt=(\d+) (\S+)$/gm,
  ),
];
const resumeEnds = [...driverMain.matchAll(/^\[driver\] resume cell end rc=(\d+) (\S+)$/gm)];
assert.equal(resumeStarts.length, 1);
assert.equal(resumeEnds.length, 1);
const resume = {
  round: resumeStarts[0][1],
  arm: resumeStarts[0][2],
  suite: resumeStarts[0][3],
  scenarios: resumeStarts[0][4].split(',').map((s) => `craftbook-${s}`),
  startedAt: resumeStarts[0][6],
  rc: Number(resumeEnds[0][1]),
  endedAt: resumeEnds[0][2],
};
assert.deepEqual(
  [resume.round, resume.arm, resume.suite, resume.scenarios],
  ['r3', MINICPM, 'complex-work', ['craftbook-author-gate-script', 'craftbook-author-fanout']],
);
assert.equal(starts.length, 60);
assert.equal(ends.length, 59);
const cells = starts.map((start) => {
  const end = ends.filter(
    (e) => e.round === start.round && e.arm === start.arm && e.suite === start.suite,
  );
  const key = `${start.round} ${start.arm} ${start.suite}`;
  if (key === `${resume.round} ${resume.arm} ${resume.suite}`) {
    assert.equal(end.length, 0, 'The interrupted cell has an end line');
    return {
      ...start,
      rc: resume.rc,
      endedAt: resume.endedAt,
      interrupted: true,
      resume: { scenarios: resume.scenarios, startedAt: resume.startedAt, endedAt: resume.endedAt },
    };
  }
  assert.equal(end.length, 1, `Cell ${key}`);
  return { ...start, rc: end[0].rc, endedAt: end[0].endedAt, interrupted: false };
});
assert.equal(new Set(cells.map((c) => `${c.round} ${c.arm} ${c.suite}`)).size, 60);
assert(
  cells.every((c) => c.attempt === 1 && c.llama === `build ${LLAMA_BUILD}` && c.dist === DIST),
);
assert(
  cells.every((c) => c.rc === 0 || c.rc === 1),
  'A cell ended on a setup failure',
);
// Two harness trees, one daemon build. Round 1's first four core cells ran
// 02049428 with the lazy-table and model-cache fixes uncommitted; the owner
// committed them in the Dec 5 pull, and every later cell ran f96a4c40.
const EARLY_CELLS = new Set([QWEN4, MINICPM, FLASH, QWEN].map((arm) => `r1 ${arm} core`));
for (const c of cells) {
  const early = EARLY_CELLS.has(`${c.round} ${c.arm} ${c.suite}`);
  assert.equal(
    c.head,
    early ? EARLY_COMMIT : HARNESS_COMMIT,
    `Head for ${c.round} ${c.arm} ${c.suite}`,
  );
  assert.equal(c.dirty, early ? 6 : 0, `Tree for ${c.round} ${c.arm} ${c.suite}`);
}
const cellFor = (round, arm, suite) =>
  cells.find((c) => c.round === round && c.arm === arm && c.suite === suite);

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
        const judge = existsSync(resolve(root, judgePath)) ? read(judgePath) : null;
        const daemonLog = bytes(`${trialDir}/daemon.log`).toString('latin1');
        const harnessLog = bytes(`${trialDir}/log.txt`).toString('latin1');
        assert.equal(result.trialId, trialId);
        assert.equal(facts.trialId, trialId);
        assert.equal(result.modelId, arm.model);
        assert.equal(result.scenarioId, scenarioId);
        assert.equal(facts.outcome.success, result.success);
        if (facts.judge) assert.deepEqual(facts.judge, judge);
        assert.equal(metrics.usage?.source, 'engine-log');
        // The trial ran inside the cell the driver log records for it; in the
        // interrupted cell, the resumed scenarios ran in the resume segment.
        const started = Date.parse(result.startedAt);
        assert(
          started >= Date.parse(cell.startedAt) && started <= Date.parse(cell.endedAt),
          `Trial outside its cell: ${trialDir}`,
        );
        if (cell.interrupted) {
          const resumed = cell.resume.scenarios.includes(scenarioId);
          assert.equal(
            started >= Date.parse(cell.resume.startedAt),
            resumed,
            `Segment: ${trialDir}`,
          );
        }
        if (facts.host?.hostname) hostnames.add(facts.host.hostname);
        assert.equal(facts.host.frameworkBuild?.buildNumber, LLAMA_BUILD);
        assert.equal(facts.host.frameworkBuild?.revision, LLAMA_REVISION);
        const entry = ledger.get(trialId);
        assert.equal(Boolean(entry), Boolean(judge), `Judge ledger disagrees: ${trialId}`);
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
        assert.equal(speculation.mode, arm.speculation, `Wrong speculation mode: ${trialDir}`);
        assert(speculation.launches.length > 0, `No engine launch recorded: ${trialDir}`);
        for (const launch of speculation.launches) {
          assert.equal(launch.nativeRelease, NATIVE_PIN_STAMP);
          assert.equal(launch.upstreamRevision, LLAMA_REVISION);
          assert.equal(launch.cudaToolkit, CUDA_TOOLKIT);
          assert.equal(launch.backend, 'cuda');
          assert.equal(launch.specType, arm.specType);
          assert.equal(launch.specDraftModel, arm.drafter);
          assert.equal(launch.slots, 1);
          assert.equal(launch.contextPerSlot, arm.contextPerSlot, `Context: ${trialDir}`);
          assert.equal(launch.ubatchSize, arm.ubatchSize);
          assert.equal(launch.reasoningBudgetTokens, arm.reasoningBudgetTokens);
        }
        const reason = String(result.reason ?? '');
        const correction = corrections.get(trialId);
        if (correction) {
          assert.equal(result.success, false, `Correction for a passing trial: ${trialId}`);
          assert.deepEqual(
            [correction.round, correction.arm, correction.unit],
            [round, arm.arm, `${suiteId}/${scenarioId}`],
          );
        }
        const success = result.success || Boolean(correction);
        const failed = !success;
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
          build: `${cell.head}${cell.dirty ? `+${cell.dirty} uncommitted` : ''} (dist ${DIST.split(',').at(-1)})`,
          caveatBook: CAVEAT_BOOKS.has(unit),
          success,
          rawSuccess: result.success,
          ...(correction
            ? {
                correction: {
                  rule: correction.rule,
                  rawFailures: correction.original,
                  notes: correction.notes,
                },
              }
            : {}),
          nonModelFailure: failed && NON_MODEL_CLASSES.has(result.failureClass ?? ''),
          speedSensitive,
          ...(speedSensitive
            ? {
                speedSensitiveBecause: ceiling
                  ? 'hard ceiling'
                  : `turn ${Math.round(turnMs / 1000)} s old`,
              }
            : {}),
          ...(cell.interrupted && cell.resume.scenarios.includes(scenarioId)
            ? { ranAfterOutage: true }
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
          machineMemoryPeakMb: facts.perf?.systemMemory?.peakUsedMb ?? null,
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
assert.equal(trials.length, 645);
assert.equal(new Set(trials.map((t) => t.trialId)).size, 645);
assert.equal(
  trials.filter((t) => t.correction).length,
  corrections.size,
  'A correction names no trial',
);
assert(trials.every((t) => t.facts.host.frameworkVariant === 'cuda'));
assert(trials.every((t) => t.facts.host.gpuModel === 'NVIDIA GB10'));
const osReleases = new Set(trials.map((t) => t.facts.host.osRelease));
assert.equal(osReleases.size, 1);
const ramGb = new Set(trials.map((t) => t.facts.host.totalRamGb));
assert.equal(ramGb.size, 1);

// The trial the outage interrupted: kept as evidence, never scored.
const interruptedRoot = `${studyRoot}/interrupted-2026-12-08/r3-minicpm5-complex-work/craftbook-author-gate-script`;
const [interruptedTrialId, ...moreInterrupted] = dirs(interruptedRoot);
assert(interruptedTrialId && moreInterrupted.length === 0);
const interruptedDir = `${interruptedRoot}/${interruptedTrialId}`;
assert(
  !existsSync(resolve(root, `${interruptedDir}/result.json`)),
  'The interrupted trial has a result',
);
const interrupted = {
  round: 'r3',
  arm: MINICPM,
  unit: 'complex-work/craftbook-author-gate-script',
  trialId: interruptedTrialId,
  reason:
    'The machine lost power during the trial; it has no result and was run again by resume.sh.',
  evidence: Object.fromEntries(
    ['daemon.log', 'log.txt', 'status.json', 'host.json'].map((name) => {
      bytes(`${interruptedDir}/${name}`);
      return [
        name,
        { path: `${interruptedDir}/${name}`, sha256: sourceHashes[`${interruptedDir}/${name}`] },
      ];
    }),
  ),
};
// The first attempt, on the build before the lazy-table fix: kept, never scored.
const supersededRoot = `${studyRoot}/superseded-pre-lazy-fix/scorecard-native0166-2026-12-04-r1`;
const superseded = [];
for (const arm of dirs(supersededRoot)) {
  for (const suiteId of dirs(`${supersededRoot}/${arm}`)) {
    for (const scenarioId of dirs(`${supersededRoot}/${arm}/${suiteId}`)) {
      for (const trialId of dirs(`${supersededRoot}/${arm}/${suiteId}/${scenarioId}`)) {
        const path = `${supersededRoot}/${arm}/${suiteId}/${scenarioId}/${trialId}/result.json`;
        if (!existsSync(resolve(root, path))) continue;
        const result = read(path);
        superseded.push({
          arm,
          unit: `${suiteId}/${scenarioId}`,
          trialId,
          success: result.success,
          evidence: { path, sha256: sourceHashes[path] },
        });
      }
    }
  }
}

const startedAt = trials
  .map((t) => t.result.startedAt)
  .sort()
  .at(0);
const finishedAt = trials
  .map((t) => t.result.finishedAt)
  .sort()
  .at(-1);

// ── Paired analysis: every model against Qwen 3.8 27B ──────────────────────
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
 * Exact two-sided sign-flip test over the scenarios whose models differ. Pass
 * rates over three rounds are whole thirds, so their sums are counted exactly
 * by dynamic programming; review means are enumerated (at most 19 scenarios).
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
    [...byUnit].map(([unit, values]) => [
      unit,
      { mean: mean(values), n: values.length, sum: sum(values) },
    ]),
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
    perUnit: units.map((unit, i) => ({ unit, a: a.get(unit), b: b.get(unit), diff: diffs[i] })),
  };
}
const passValue = (t) => (t.success ? 1 : 0);
const judgeValue = (t) => t.judge?.meanScore ?? null;
const rowsOf = (arm) => trials.filter((t) => t.arm === arm);
const notCaveat = (t) => !CAVEAT_BOOKS.has(t.unit);
const compare = (rowsA, rowsB) => ({
  pass: paired(rowsA, rowsB, passValue, 1 / 3),
  passExSpeed: paired(rowsA, rowsB, (t) => (t.speedSensitive ? null : passValue(t))),
  judge: paired(rowsA, rowsB, judgeValue),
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
const asRaw = (rows) => rows.map((t) => ({ ...t, success: t.rawSuccess }));
const rawComparisons = others.map((arm) => ({
  a: arm.arm,
  b: REFERENCE,
  scope: 'raw verdicts, before the grader corrections',
  ...compare(asRaw(rowsOf(arm.arm)), asRaw(rowsOf(REFERENCE))),
}));
const comparisonsExCaveat = others.map((arm) => ({
  a: arm.arm,
  b: REFERENCE,
  scope: 'the 38 scenarios outside the five caveat books',
  ...compare(rowsOf(arm.arm).filter(notCaveat), rowsOf(REFERENCE).filter(notCaveat)),
}));

// The importer must reach the study's own numbers from the raw evidence.
const sameNumbers = (ours, theirs, label) => {
  assert.equal(ours.units, theirs.units, `${label} scenarios`);
  assert(Math.abs(ours.diff - theirs.diff) < 1e-12, `${label} drift`);
  assert.deepEqual(ours.ci, theirs.ci, `${label} interval drift`);
  assert(Math.abs(ours.exact.p - theirs.p) < 1e-12, `${label} p drift`);
};
for (const [list, theirList] of [
  [comparisons, studyResults.comparisons],
  [comparisonsExCaveat, studyResults.comparisonsExCaveat],
  [rawComparisons, studyResults.rawComparisons],
]) {
  for (const ours of list) {
    const theirs = theirList.find((c) => c.a === ours.a && c.b === ours.b);
    sameNumbers(ours.pass, theirs.pass, `${ours.a} pass`);
    sameNumbers(ours.judge, theirs.judge, `${ours.a} judge`);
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
}

// Descriptive only: the two models the November round also ran, against that
// round (llama.cpp v1.1.0, gezel f6fe5ac2, harness repair turns). Grading,
// engine and framework all changed, so a difference here is drift.
const novemberTrials = JSON.parse(bytes(novemberDetails).toString()).trials.map((t) => ({
  arm: t.arm,
  unit: t.unit,
  success: t.success,
  judge: t.judge,
}));
const drift = [QWEN, INKLING].map((arm) => {
  const nov = novemberTrials.filter((t) => t.arm === arm);
  assert.equal(nov.length, 129);
  const ours = rowsOf(arm);
  const caveatPasses = (rows) => rows.filter((t) => CAVEAT_BOOKS.has(t.unit) && t.success).length;
  const entry = {
    a: `${arm} (this round)`,
    b: `${arm} (2026-11-27-spark-inkling-qwen)`,
    exCaveat: {
      pass: paired(ours.filter(notCaveat), nov.filter(notCaveat), passValue, 1 / 3),
      judge: paired(ours.filter(notCaveat), nov.filter(notCaveat), judgeValue),
    },
    allScenarios: {
      pass: paired(ours, nov, passValue, 1 / 3),
      judge: paired(ours, nov, judgeValue),
    },
    caveatBookPasses: { thisRound: caveatPasses(ours), november: caveatPasses(nov), of: 15 },
  };
  const theirs = studyResults.novemberComparisons.find((c) => c.novemberSummary.model === arm);
  sameNumbers(entry.exCaveat.pass, theirs.pass, `${arm} drift pass`);
  sameNumbers(entry.exCaveat.judge, theirs.judge, `${arm} drift judge`);
  return entry;
});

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
  const memory = rows.map((t) => t.machineMemoryPeakMb).filter((n) => typeof n === 'number');
  return {
    arm: arm.arm,
    modelId: arm.modelId,
    label: arm.label,
    trials: rows.length,
    passes: rows.length - failed.length,
    rawPasses: rows.filter((t) => t.rawSuccess).length,
    passesOutsideCaveatBooks: rows.filter((t) => t.success && !t.caveatBook).length,
    trialsOutsideCaveatBooks: rows.filter((t) => !t.caveatBook).length,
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
    machineMemoryPeakGb: {
      median: round1(median(memory) / 1024),
      max: round1(Math.max(...memory) / 1024),
    },
    constrainedTurnCutoffs: sum(rows.map((t) => t.reasoningCutoffs.constrainedTurn)),
    trialsWithConstrainedTurnCutoffs: rows.filter((t) => t.reasoningCutoffs.constrainedTurn > 0)
      .length,
    rambleCutoffs: sum(rows.map((t) => t.reasoningCutoffs.ramble)),
  };
};
const armSummaries = ARMS.map((arm) => armSummary(arm, rowsOf(arm.arm)));
assert.deepEqual(
  Object.fromEntries(armSummaries.map((s) => [s.arm, [s.passes, s.byRound, s.judged]])),
  {
    [QWEN]: [127, [42, 42, 43], 57],
    [QWEN4]: [124, [41, 40, 43], 57],
    [INKLING]: [122, [42, 39, 41], 56],
    [FLASH]: [116, [39, 40, 37], 57],
    [MINICPM]: [110, [37, 36, 37], 56],
  },
);
for (const s of armSummaries) {
  const theirs = studyResults.arms.find((a) => a.model === s.arm);
  assert.equal(s.passes, theirs.passed);
  assert.equal(s.rawPasses, studyResults.rawArms.find((a) => a.model === s.arm).passed);
  assert.equal(s.passesOutsideCaveatBooks, theirs.passedExCaveat);
  assert.equal(s.judged, theirs.judged);
  assert(Math.abs(s.judgeMean - theirs.judgeMean) < 0.005);
  assert.equal(s.constrainedTurnCutoffs, theirs.constrainedAborts);
  assert.equal(s.rambleCutoffs, theirs.rambleAborts);
}

// ── The scorecard round ────────────────────────────────────────────────────
const judgeModel = 'anthropic-cli/claude-sonnet-5-5';
const by = Object.fromEntries(armSummaries.map((s) => [s.arm, s]));
const note = `Five models on a DGX Spark (NVIDIA GB10, Linux) with native ${NATIVE_RELEASE}: llama.cpp v1.1.1 (build ${LLAMA_BUILD}) on CUDA ${CUDA_TOOLKIT}. Qwen 3.8 27B (DFlash2 drafter), Qwen4 35B-A3B, Inkling 2 Mini (DSpark drafter), Qwen 3.8 Flash Next and MiniCPM5 15B-A2.5B each ran every scenario three times at its catalog settings: 645 trials, December 4–9, 2026. None was repeated, replaced or set aside, except one trial a power outage interrupted, which was run again. Qwen 3.8 27B passed ${by[QWEN].passes} of 129, Qwen4 ${by[QWEN4].passes}, Inkling ${by[INKLING].passes}, Flash Next ${by[FLASH].passes} and MiniCPM5 ${by[MINICPM].passes}, after ${corrections.size} verdicts were corrected for four grader defects found after the round (as graded live: ${by[QWEN].rawPasses}, ${by[QWEN4].rawPasses}, ${by[INKLING].rawPasses}, ${by[FLASH].rawPasses} and ${by[MINICPM].rawPasses}). The corrections re-judged each trial's own files, with nothing rerun: books that run as outcome tasks are judged on their contract, not on recipe steps the model never saw; week-plan's report is read from the artifacts drawer, where the book writes it; an unread seeded brief is reported instead of failed; and author-fanout counts the run that fanned out. Qwen4 matched Qwen 3.8 27B in ${by[QWEN4].totalHours} hours against ${by[QWEN].totalHours}. Flash Next's work was reviewed highest (${by[FLASH].judgeMean} against ${by[QWEN].judgeMean}), but it finished less and took longest. Qwen4 and Flash Next ran without the MTP drafters their repositories publish, which their catalog entries do not use yet. Memory is not shown: the GB10 shares its memory with the GPU in a way the measurement cannot see. Artifact reviews are by Claude Sonnet 5.5, one column per rubric.`;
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
      tier: MODELS[arm.model].tier,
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
  rawPasses: trials.filter((t) => t.rawSuccess).length,
  graderCorrections: trials.filter((t) => t.correction).length,
  graderCorrectionsByRule: Object.fromEntries(
    Object.keys(CORRECTION_RULES).map((rule) => [
      rule,
      trials.filter((t) => t.correction?.rule === rule).length,
    ]),
  ),
  taskFailures: trials.filter((t) => !t.success && !t.nonModelFailure).length,
  rawNonModelFailures: trials.filter((t) => t.nonModelFailure).length,
  speedSensitiveFailures: trials.filter((t) => t.speedSensitive).length,
  caveatBookFailures: trials.filter((t) => t.caveatBook && !t.success).length,
  rawCaveatBookFailures: trials.filter((t) => t.caveatBook && !t.rawSuccess).length,
  judged: trials.filter((t) => t.judge).length,
  tableJudged: trials.filter((t) => t.tableReview.status === 'judged').length,
  tableNoArtifact: trials.filter((t) => t.tableReview.status === 'noArtifact').length,
  tableExcludedReviews: 0,
  tableNotApplicable: trials.filter((t) => t.tableReview.status === 'notApplicable').length,
  wrongSpeculationMode: 0,
  trialsRunAfterOutage: trials.filter((t) => t.ranAfterOutage).length,
  interruptedTrials: 1,
  supersededFirstAttemptTrials: superseded.length,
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
        noArtifact: trials
          .filter((t) => t.tableReview.status === 'noArtifact')
          .map((t) => [t.arm, t.round, t.unit]),
      },
      null,
      2,
    ),
  );
}
assert.deepEqual(counts, EXPECTED_COUNTS());
function EXPECTED_COUNTS() {
  return {
    trials: 645,
    passes: 599,
    rawPasses: 516,
    graderCorrections: 83,
    graderCorrectionsByRule: {
      'outcome-contract': 58,
      'artifact-drawer': 15,
      'runtime-repair-reads': 7,
      'fanout-best-host': 3,
    },
    taskFailures: 46,
    rawNonModelFailures: 0,
    speedSensitiveFailures: 3,
    caveatBookFailures: 2,
    rawCaveatBookFailures: 75,
    judged: 283,
    tableJudged: 283,
    tableNoArtifact: 2,
    tableExcludedReviews: 0,
    tableNotApplicable: 360,
    wrongSpeculationMode: 0,
    trialsRunAfterOutage: 2,
    interruptedTrials: 1,
    supersededFirstAttemptTrials: 34,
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
    'Verdicts are the corrected ones (see graderCorrections); rawComparisons repeats the analysis on the raw verdicts. Paired by scenario: each model’s mean over its three trials of a scenario, the difference averaged over scenarios (each model minus Qwen 3.8 27B), with a 95% bootstrap interval over scenarios (10,000 resamples, seed 20261209) and an exact two-sided sign-flip test over the scenarios whose models differ. Pass rate covers all 43 scenarios, and again the 38 outside the five caveat books; the review mean covers the 19 scenarios with a rubric (14 outside the caveat books). passExSpeed leaves speed-sensitive failures out, which favors the model that had them, so it bounds rather than estimates.',
  multipleTests:
    'Four models are each compared with one reference, so a p near 0.04 is weak evidence: at a Bonferroni threshold of 0.0125, only MiniCPM5’s pass rate and the Flash Next and MiniCPM5 review differences clear it. The per-suite rows are descriptive.',
  speedSensitiveRule:
    'A failure is speed-sensitive when it hit the hard ceiling, or when a stop triggered by elapsed time (the craftbook stale no-write repair loop, or the retry loop’s stall or long path) cut off a model turn that was still running: the daemon logged that turn as stopped within 20 seconds of the harness’s stop. Attempt-counted stops never count, whatever was running.',
  caveatBooks: {
    units: [...CAVEAT_BOOKS],
    explanation:
      'As graded live, all 75 trials of these five books failed. Four render as outcome tasks under a contract, so the model never sees the recipe, yet the test checked the recipe’s section headings, verdict line and task notes; week-plan’s test looked for its report in the workspace although the book writes it to the artifacts drawer. Claude Sonnet 5.5 reviewed every deliverable, with mean reviews of 4.5 to 7.5 per model and book. The corrected graders pass 73 of the 75; the two that still fail are a codemod whose code oracle failed and a refactor whose task never finished.',
  },
  graderCorrections: {
    explanation:
      'Grader defects found after the round, corrected in the harness and in Gilde, and applied to the round’s own evidence without rerunning or re-judging anything: each trial’s saved files were re-judged by the corrected checks (scripts/regrade.mts in the study folder). A trial is corrected only when nothing is left failing. A trial whose run itself went wrong keeps its verdict: export-generalize’s first check reached the Meester, who started a parallel task, and one refactor-module stalled on a consultation deadlock in Gezel.',
    rules: CORRECTION_RULES,
    total: corrections.size,
    trials: trials
      .filter((t) => t.correction)
      .map((t) => ({
        arm: t.arm,
        round: t.round,
        unit: t.unit,
        trialId: t.trialId,
        rule: t.correction.rule,
        rawFailures: t.correction.rawFailures,
      })),
  },
  arms: armSummaries,
  comparisons,
  rawComparisons,
  comparisonsExCaveat,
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
      caveatBook: t.caveatBook,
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
  arms: ARMS.map(
    ({
      arm,
      modelId,
      model,
      speculation,
      drafter,
      label,
      reasoningBudgetTokens,
      contextPerSlot,
      ubatchSize,
    }) => ({
      arm,
      modelId,
      catalogModelId: model,
      label,
      speculation,
      catalogDefault: true,
      drafter: drafter === 'none' ? null : drafter,
      reasoningBudgetTokens,
      contextPerSlot,
      ubatchSize: Number(ubatchSize),
    }),
  ),
  condition: {
    runId,
    scope: 'suite',
    note,
    startedAt,
    finishedAt,
    provenance: run.provenance,
    scenariosBySuite,
    design:
      'Three rounds, each running every suite once per model (count 1, count-strict), with the model order rotating by round and suite, and scenario default time limits. A repetition is a round. One catalog copy served every model: gilde at 26181e0d8, with the Qwen4 entry regenerated from a corrected recipe (the committed one names files that do not exist) and MiniCPM5’s placeholder version floor removed. Workflow craftbook scenarios were graded on the first handoff, with no harness repair turns (gezel 1e89cbf9 onward). Four grader defects found after the round were corrected and applied to the saved evidence; see analysis.graderCorrections.',
    engineLaunch: `Every launch recorded one slot, an f16 KV cache, and each model’s catalog context, micro-batch and reasoning budget: Qwen 3.8 27B and Inkling 262,144 tokens, Qwen4 1,048,576, MiniCPM5 524,288 and Flash Next 65,536; a micro-batch of 128 for Inkling and 512 for the others; a reasoning budget of 8,192 tokens for Inkling and 4,096 for the others. On this integrated GPU gezel passes llama.cpp --lazy-mode on for Qwen4’s and Flash Next’s per-layer tables, so they are read from disk as needed rather than held in memory. Launch stamps read native ${NATIVE_PIN_STAMP} because the repository pin compiled into the build had not moved off it; the binaries were ${NATIVE_RELEASE}’s, llama.cpp build ${LLAMA_BUILD} at ${LLAMA_REVISION}, which every trial’s host record confirms.`,
    builds: `One daemon build served every cell (dist built 2026-12-04 20:44–20:46). The harness ran from two trees: round 1’s core cells for Qwen4, MiniCPM5, Flash Next and Qwen 3.8 27B ran gezel ${EARLY_COMMIT} with the lazy-table and model-cache fixes uncommitted, and every later cell ran ${HARNESS_COMMIT}, where those fixes are committed. The only other harness change between the two adds a memory benchmark no scorecard scenario uses.`,
    outage: `The machine lost power at about 12:17 on December 8, during MiniCPM5’s round-3 complex-work cell. Seven of its nine scenarios had finished. The trial in progress (author-gate-script) has no result and is listed under interrupted; it is not scored. The harness cannot resume a cell, so author-gate-script and author-fanout were run on their own into the same cell (${resume.startedAt} to ${resume.endedAt}), and the cell summary was rebuilt from all nine scenario results. No finished trial was run again.`,
    cells: cells.map(
      ({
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
        interrupted: cut,
        resume: res,
      }) => ({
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
        ...(cut ? { interruptedByOutage: true, resume: res } : {}),
      }),
    ),
    judging:
      'Each round was judged after it finished, by Claude Sonnet 5.5 through the anthropic-cli provider. Every trial with a deliverable and a rubric was judged: 19 per model per round, except one MiniCPM5 trial in round 1 and one Inkling trial in round 2 that left no deliverable to review.',
    excludedAttempts: `Two sets of trials are kept as evidence and not scored. The first attempt at round 1 (December 4, 18:44 to 20:25, ${superseded.length} trials) ran on the build before the lazy-table fix and was stopped so every cell would run the fixed build; it is listed under supersededFirstAttempt. The trial the outage interrupted is listed under interrupted.`,
  },
  analysis,
  interrupted,
  supersededFirstAttempt: superseded,
  trials,
  judging: { judgeReports },
  reports: study,
  evidence: {
    availability:
      'Structured outcomes, score-trial facts (without the miscEvents, continuity and retrieval event lists), metrics, judge reports, the study plan and readout, and the driver log’s per-cell provenance are included. Generated artifacts, session transcripts and process logs remain in the local archive; their hashes are listed here.',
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
  ['caveatBook', (t) => t.caveatBook],
  ['rawSuccess', (t) => t.rawSuccess],
  ['correction', (t) => t.correction?.rule ?? ''],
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
addJson(`${destination}/corrections.json`, regrade);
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
  everyTrialRanItsCatalogContextAndMicroBatch: true,
  everyTrialInsideItsRecordedCell: true,
  everyTrialOnNative0166Build: true,
  everyJudgmentByClaudeSonnet55: true,
  cellBuilds: 'one daemon build, two harness trees, as recorded under condition.builds',
  outageResume: 'one cell, two scenarios, as recorded under condition.outage',
  pairedAnalysisMatchesStudy: true,
  originalEvidenceModified: false,
  newInferenceCalls: 0,
  newJudgeCalls: 0,
  rawClassificationCorrections: corrections.size,
  correctionsFromRegradeLedger: true,
  correctionsLeaveNoFailure: true,
  judgeLedgerMatchesTrialReports: true,
  evidenceFilesVerified: Object.keys(sourceHashes).length,
  schemas: ['ScorecardDatasetSchema v1'],
});
addJson(`${destination}/manifest.json`, {
  schemaVersion: 1,
  publicationId: runId,
  regenerate:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0166-scorecard.mjs',
  check:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0166-scorecard.mjs --check',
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
