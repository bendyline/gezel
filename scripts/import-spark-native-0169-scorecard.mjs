#!/usr/bin/env node
// Publish the 2026-12-23 DGX Spark seven-model round on native 0.1.69 from its evidence, without inference, judging or rescoring.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScorecardDatasetSchema } from '../packages/core/src/scorecard/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = '2026-12-23-spark-native-0-1-69';
const studyRoot = 'evals/runs/sevenmodel-scorecard-2026-12-23';
const ROUNDS = ['r1', 'r2'];
const roundRoot = (round) => `evals/runs/scorecard-sevenmodel-2026-12-23-${round}`;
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
// PLAN.md became the operator's running log (53 KB of process ids, backup
// paths and notes to self), so it stays in the archive and only its hash is
// published. The README says how the round was set up and what was corrected.
const LOG_POINTER = `; the plan and the running log of
the round, including every failure investigated, are in [PLAN.md](PLAN.md).`;
const readout = bytes(`${studyRoot}/REPORT.md`).toString();
assert(readout.includes(LOG_POINTER), 'REPORT.md no longer ends with its pointer to PLAN.md');
bytes(`${studyRoot}/PLAN.md`);
// Published under the names the readouts use for one another.
const study = {
  'report.md': readout.replace(LOG_POINTER, '.'),
  'results.md': bytes(`${studyRoot}/results.md`).toString(),
};
const studyResults = read(`${studyRoot}/results.json`);
const driverLog = bytes(`${studyRoot}/driver-all.log`).toString();
bytes(`${studyRoot}/analyze.mjs`);
bytes(`${studyRoot}/scripts/regrade.mts`);
bytes(`${studyRoot}/scripts/judge-work-record.mts`);

// The two earlier Spark rounds these models ran in, published and verified by
// their own importers: the descriptive baseline for the regression check.
const PRIOR_ROUNDS = [
  {
    runId: '2026-12-04-spark-native-0-1-66',
    label: '2026-12-04 (native 0.1.66, regraded)',
    models: ['qwen3.8-27b-q4', 'qwen4-35b-a3b-q4', 'inkling2-mini-26b-nvfp4'],
  },
  {
    runId: '2026-12-09-spark-qwen4-sizes',
    label: '2026-12-09 sizes (native 0.1.66)',
    models: ['qwen4-35b-a3b-q4'],
  },
];
const priorTrials = Object.fromEntries(
  PRIOR_ROUNDS.map((prior) => [
    prior.runId,
    read(`docs/handboek/assets/scorecards/${prior.runId}/scorecard-details.json`).trials,
  ]),
);

// Grader corrections and annotations (scripts/regrade.mts in the study folder).
// A correction is applied only when it leaves nothing failing; a flag marks a
// failure something other than the model shaped, and the failure stands.
const regrade = read(`${studyRoot}/regrade.json`);
const CORRECTION_RULES = {
  'labeled-source-citation':
    'The deck cites its source as “Source: source/brief.md”, a labeled form the citation reader did not count, though the runtime already treats the check as advisory. The corrected reader (fixed in core during the run) counts a Source: label before a file path; the cited file exists.',
  'test-floor-above-contract':
    'The report was 977 bytes against the test’s 1,000-byte floor, which copies the recipe’s step gate. The task ran as an outcome under a contract that asks for 500 bytes, and every other check passed.',
  'edit-midtask-seeded-task':
    'The grader judged the newest task from the book instead of the seeded task the kickoff names (fixed in the harness during round 1). The seeded task finished with every check met. The model also ran the recipe a second time, against the kickoff’s instructions.',
  'dri-interrogative':
    'The owner check read the open question “Who owns the launch event and contractor workstreams?” as a claim that someone owns the launch. With question words excluded, every check passes.',
  'meeting-wording':
    'Two wording checks misread correct text: the stale-plan guard flagged “at risk vs. original September 7 plan.” under Risks, and the action check did not accept “Migrate dry-run completed” as the migration dry run. With both corrected, every other check still passes.',
};
const FLAG_KINDS = {
  'execution-bug':
    'A Gezel bug found during the run caused the failure or held the model back from fixing it. It is fixed in source for later rounds; the trial stays a failure.',
  'grader-feedback':
    'A genuine miss, but the harness’s repair feedback pointed the model at the wrong thing.',
  'harness-nudge':
    'The harness’s repair messages went to a gezel that could not act on them, or arrived after they were out of date.',
  'harness-setup': 'The scenario’s setup created two gezels of one name for this trial.',
};
const corrections = new Map();
for (const entry of regrade.entries) {
  assert(CORRECTION_RULES[entry.rule], `Unknown correction rule ${entry.rule}`);
  if (!entry.pass) continue;
  assert.deepEqual(entry.remaining, [], `Correction with failures left: ${entry.trialId}`);
  assert(!corrections.has(entry.trialId), `Two corrections for ${entry.trialId}`);
  corrections.set(entry.trialId, entry);
}
const flags = new Map();
for (const flag of regrade.flags) {
  assert(FLAG_KINDS[flag.flag], `Unknown flag ${flag.flag}`);
  assert(!flags.has(flag.trialId), `Two flags for ${flag.trialId}`);
  flags.set(flag.trialId, flag);
}

const HARNESS_COMMIT = 'e0129087d';
const DIST = '2026-12-23 23:24:21,2026-12-23 23:23:20,2026-12-23 23:22:58';
const GILDE_VERSION = '@bendyline/gilde 0.3.26 (frozen copy)';
const NATIVE_RELEASE = '0.1.69';
const LLAMA_BUILD = '13368';
const LLAMA_REVISION = '7b923e60af99239b876f33c192b736623ab573cf';
// Native 0.1.69's llama.cpp does not know Mistral 5 Nano's architecture, so its
// cells ran an upstream llama.cpp built on this machine. The launch stamp still
// names the checkout's native pin; the build number and revision identify it.
const MISTRAL_BUILD = '13683';
const MISTRAL_REVISION = 'd5805a310531ead22814f7be4c148252bb0bcb4b';
const DS4_BUILD = 'main-2026-12-16 (f9d70f7b)';
const CUDA_TOOLKIT = '13.0';
const CONTEXT = 262144;
const DS4_CONTEXT = 131072;
const SUITES = ['core', 'productivity', 'developer', 'complex-work'];
const QWEN = 'qwen3.8-27b-q4';
const QWEN4 = 'qwen4-35b-a3b-q4';
const INKLING = 'inkling2-mini-26b-nvfp4';
const MUSE = 'muse-glimmer-1.5-30b-q4';
const CASCADE = 'nemotron-cascade3-30b-q4';
const MISTRAL = 'mistral-5-nano-95b-a7b-mxfp4';
const DEEPSEEK = 'deepseek-v4.1-flash-552b-q2';
const REFERENCE = QWEN;
const SPECULATION = { dflash: 'DFlash2', dspark: 'DSpark', mtp: 'MTP', none: 'no speculation' };
const ARMS = [
  {
    model: QWEN,
    short: 'Qwen 3.8 27B',
    name: 'Qwen 3.8 (27B, Q4)',
    parameterSize: '27B',
    quantization: 'UD-Q4_K_M',
    tier: 'medium',
    catalogVersion: '1.0.7',
    speculation: 'dflash',
    specType: 'draft-dflash',
    drafter: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf',
    reasoningBudgetTokens: 4096,
    ubatchSize: '512',
  },
  {
    model: QWEN4,
    short: 'Qwen4 35B-A3B',
    name: 'Qwen4 (35B-A3B, Q4)',
    parameterSize: '35B',
    quantization: 'Q4_K_M',
    tier: 'medium',
    catalogVersion: '1.0.2',
    speculation: 'mtp',
    specType: 'draft-mtp',
    drafter: 'mtp-Qwen4-35B-A3B-Q4_0.gguf',
    reasoningBudgetTokens: 4096,
    ubatchSize: '512',
  },
  {
    model: INKLING,
    short: 'Inkling 2 Mini',
    name: 'Inkling 2 Mini (26B-A3B, NVFP4)',
    parameterSize: '26B',
    quantization: 'NVFP4',
    tier: 'medium',
    catalogVersion: '1.0.0',
    speculation: 'dspark',
    specType: 'draft-dflash',
    drafter: 'dspark-Inkling-2-Mini-Q8_0.gguf',
    reasoningBudgetTokens: 8192,
    ubatchSize: '128',
  },
  {
    model: MUSE,
    short: 'Muse Glimmer 1.5',
    name: 'Muse Glimmer 1.5 (30B, Q4)',
    parameterSize: '30B',
    quantization: 'Q4_K_S',
    tier: 'medium',
    catalogVersion: '1.0.0',
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    // The entry's DFlash drafter is for Metal only.
    catalogDrafterBackends: ['metal'],
    reasoningBudgetTokens: 4096,
    ubatchSize: '512',
  },
  {
    model: CASCADE,
    short: 'Nemotron Cascade 3',
    name: 'Nemotron Cascade 3 (30B-A3B, Q4)',
    parameterSize: '30B',
    quantization: 'Q4_K_M',
    tier: 'medium',
    catalogVersion: '1.0.0',
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    reasoningBudgetTokens: 4096,
    ubatchSize: '512',
  },
  {
    model: MISTRAL,
    short: 'Mistral 5 Nano',
    name: 'Mistral 5 Nano (95B-A7B, MXFP4)',
    suffix: `llama.cpp b${MISTRAL_BUILD}`,
    parameterSize: '95B',
    quantization: 'MXFP4',
    tier: 'large',
    catalogVersion: '1.1.0',
    speculation: 'none',
    specType: 'default',
    drafter: 'none',
    reasoningBudgetTokens: 8192,
    ubatchSize: '512',
    build: MISTRAL_BUILD,
    revision: MISTRAL_REVISION,
  },
  {
    model: DEEPSEEK,
    short: 'DeepSeek V4.1 Flash 1214',
    name: 'DeepSeek V4.1 Flash 1214 (552B, 2-bit)',
    suffix: 'ds4',
    parameterSize: '552B',
    quantization: 'IQ2_XXS/Q2_K',
    tier: 'large',
    catalogVersion: '1.1.0',
    engine: 'ds4',
    speculation: 'none',
    drafter: 'none',
  },
].map((a) => ({
  engine: 'llama-cpp',
  build: LLAMA_BUILD,
  revision: LLAMA_REVISION,
  ...a,
  arm: a.model,
  modelId: a.model,
  label: [a.name, a.speculation === 'none' ? null : SPECULATION[a.speculation], a.suffix]
    .filter(Boolean)
    .join(' · '),
}));
// Each model's catalog entry, as the round's frozen catalog copy holds it.
for (const arm of ARMS) {
  const manifest = read(
    `${studyRoot}/gilde/data/chat-models/${arm.model.slice(0, 2)}/${arm.model}/versions/${arm.catalogVersion}/manifest.json`,
  );
  assert.equal(manifest.version, arm.catalogVersion);
  if (arm.engine === 'ds4') {
    assert.equal(manifest.ds4.quantization, arm.quantization, `Catalog quantization ${arm.model}`);
    arm.catalog = {
      version: manifest.version,
      revision: manifest.ds4.revision,
      downloadBytes: manifest.ds4.approxSizeBytes,
      residentBytes: manifest.ds4.residentBytes,
    };
    continue;
  }
  const llama = manifest.llamaCpp;
  assert.equal(llama.quantization, arm.quantization, `Catalog quantization for ${arm.model}`);
  const draft = llama.draftModel;
  if (arm.catalogDrafterBackends) {
    assert.deepEqual(draft?.backends, arm.catalogDrafterBackends, `Drafter backends ${arm.model}`);
  } else {
    assert.equal(draft?.filename ?? 'none', arm.drafter, `Catalog drafter for ${arm.model}`);
  }
  arm.catalog = {
    version: manifest.version,
    revision: llama.revision,
    downloadBytes: llama.shards
      ? llama.shards.reduce((n, s) => n + s.sizeBytes, 0)
      : llama.approxSizeBytes,
    ...(arm.drafter !== 'none' ? { drafterBytes: draft.sizeBytes } : {}),
    ...(llama.residentBytes ? { residentBytes: llama.residentBytes } : {}),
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

/** The ds4 server's launches and the context it sized, from its own lines in the daemon log. */
function ds4Engine(log) {
  const launches = [...log.matchAll(/\[ds4-server\] launch (\{.*\})/g)].length;
  const contexts = [
    ...new Set(
      [...log.matchAll(/ds4: memory detail: ctx=(\d+) .*backend=(\w+)/g)].map(
        (m) => `${m[1]}/${m[2]}`,
      ),
    ),
  ];
  return { launches, contexts };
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

// The judge sweep books a judge call that fails the same way as a missing
// deliverable, and logs neither. This trial's readout is where every other
// model's is and passed all 19 checks, so it is an excluded review, not a
// missing artifact.
const REVIEW_GAPS = {
  'craftbook-ab-test-readout-mistral-5-nano-95b-a7b-mxfp4-2026-12-30T09-20-23-863Z-avu8': {
    deliverable: 'artifacts/a-b-test-readout-eval/tasks/eval/readout.md',
    because:
      'The round-2 judge sweep recorded no review, though the readout exists where every other model’s does and passed all 19 checks. The sweep books a failed judge call as a missing artifact, so this review is excluded rather than counted as missing.',
  },
};

function tableReview(scenarioId, trialId, trialDir, judge, judgeSource, ledgerRubric) {
  if (judgeSource === 'work-record') {
    assert(WORK_RECORD_BOOKS.has(scenarioId));
    return { status: 'judged', rubricId: `${scenarioId}/work-record` };
  }
  const gap = REVIEW_GAPS[trialId];
  if (gap) {
    assert(!judge && DECLARED_RUBRIC.has(scenarioId), `Review gap ${trialId}`);
    assert(existsSync(resolve(root, trialDir, gap.deliverable)), `No deliverable: ${trialId}`);
    return { status: 'excluded', because: gap.because };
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
const cellKey = (round, arm, suite) => `${round} ${arm} ${suite}`;
const starts = [
  ...driverLog.matchAll(
    /^\[driver\] cell start sevenmodel-2026-12-23-(r\d) (\S+) (\S+) provider=(\S+) attempt=(\d+) head=(\S+) dirty=(\d+) dist=(.*?), llama=(build \d+) sandbox=(\S+) (\S+)$/gm,
  ),
].map((m) => ({
  round: m[1],
  arm: m[2],
  suite: m[3],
  provider: m[4],
  attempt: Number(m[5]),
  head: m[6],
  dirty: Number(m[7]),
  dist: m[8],
  llama: m[9],
  startedAt: m[11],
}));
const ends = [
  ...driverLog.matchAll(
    /^\[driver\] cell end sevenmodel-2026-12-23-(r\d) (\S+) (\S+) rc=(\d+) (\S+)$/gm,
  ),
].map((m) => ({ round: m[1], arm: m[2], suite: m[3], rc: Number(m[4]), endedAt: m[5] }));
// Two cells are irregular, and both are named here rather than tolerated in
// general. Muse's round-1 core cell was started by the driver that was swapped
// out at 01:55 on December 24 and ran on to the end without logging it; its
// summary records the finish. DeepSeek's round-1 complex-work cell was cut off
// when the machine shut down on December 25 and started again on December 28;
// its two finished trials from the first start are kept aside, unscored.
const NO_END_LINE = cellKey('r1', MUSE, 'core');
const RESTARTED = cellKey('r1', DEEPSEEK, 'complex-work');
const keys = [...new Set(starts.map((s) => cellKey(s.round, s.arm, s.suite)))];
assert.equal(keys.length, ROUNDS.length * ARMS.length * SUITES.length);
const cells = keys.map((key) => {
  const mine = starts.filter((s) => cellKey(s.round, s.arm, s.suite) === key);
  const end = ends.filter((e) => cellKey(e.round, e.arm, e.suite) === key);
  assert.equal(mine.length, key === RESTARTED ? 2 : 1, `Starts of ${key}`);
  assert.equal(end.length, key === NO_END_LINE ? 0 : 1, `Ends of ${key}`);
  const start = mine.at(-1);
  const cell = { ...start };
  if (key === NO_END_LINE) {
    const summary = read(`${roundRoot(start.round)}/${start.arm}/${start.suite}/summary.json`);
    cell.rc = null;
    cell.endedAt = summary.finishedAt;
    cell.endedFrom = 'summary.json (no end line: the driver that started it was replaced)';
  } else {
    cell.rc = end[0].rc;
    cell.endedAt = end[0].endedAt;
  }
  if (key === RESTARTED) {
    cell.firstStart = mine[0].startedAt;
    cell.restartedAfterShutdown = true;
  }
  return cell;
});
for (const c of cells) {
  const where = cellKey(c.round, c.arm, c.suite);
  assert.equal(c.attempt, 1, `Attempt ${where}`);
  assert.equal(c.head, HARNESS_COMMIT, `Head ${where}`);
  assert.equal(c.dist, DIST, `Daemon build ${where}`);
  assert.equal(c.llama, `build ${LLAMA_BUILD}`, `Native build ${where}`);
  assert.equal(c.provider, armOf[c.arm].engine, `Provider ${where}`);
  assert(c.rc === null || c.rc === 0 || c.rc === 1, `A cell ended on a setup failure: ${where}`);
}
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
      workRecordReviews.push({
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
      });
      workRecordFor.set(report.trialId, report);
    }
  }
}
assert.equal(workRecordReviews.length, ROUNDS.length * ARMS.length * WORK_RECORD_BOOKS.size);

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
      assert.deepEqual(
        scenarios.toSorted(),
        scenariosBySuite[suiteId].toSorted(),
        `Scenario set moved: ${suiteDir}`,
      );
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
        const harnessLog = bytes(`${trialDir}/log.txt`).toString('utf8');
        assert.equal(result.trialId, trialId);
        assert.equal(facts.trialId, trialId);
        assert.equal(result.modelId, arm.model);
        assert.equal(result.scenarioId, scenarioId);
        assert.equal(result.engine, arm.engine);
        assert.equal(result.modelTier, arm.tier, `Tier: ${trialDir}`);
        assert.equal(facts.outcome.success, result.success);
        if (judgeSource === 'artifact' && facts.judge) assert.deepEqual(facts.judge, judge);
        assert.equal(metrics.usage?.source, 'engine-log');
        assert.equal(
          metrics.derived?.genTokensPerSec,
          facts.perf?.derived?.genTokensPerSec,
          `Speed sources disagree: ${trialDir}`,
        );
        const started = Date.parse(result.startedAt);
        assert(
          started >= Date.parse(cell.startedAt) && started <= Date.parse(cell.endedAt),
          `Trial outside its cell: ${trialDir}`,
        );
        if (facts.host?.hostname) hostnames.add(facts.host.hostname);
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
        let engine;
        if (arm.engine === 'ds4') {
          assert.equal(facts.host.framework, 'ds4');
          const ds4 = ds4Engine(daemonLog);
          const llama = observedSpeculation(daemonLog, arm.model);
          assert(ds4.launches > 0, `No ds4 launch recorded: ${trialDir}`);
          assert.equal(llama.launches.length, 0, `llama-server served DeepSeek: ${trialDir}`);
          assert.deepEqual(ds4.contexts, [`${DS4_CONTEXT}/cuda`], `ds4 context: ${trialDir}`);
          engine = {
            observedSpeculation: 'none',
            drafter: 'none',
            launches: ds4.launches,
            draftAccepted: 0,
            draftGenerated: 0,
            contextTokens: DS4_CONTEXT,
            kvCacheType: null,
            ubatchSize: null,
          };
        } else {
          assert.equal(facts.host.frameworkBuild?.buildNumber, arm.build, `Build: ${trialDir}`);
          assert.equal(facts.host.frameworkBuild?.revision, arm.revision, `Revision: ${trialDir}`);
          const speculation = observedSpeculation(daemonLog, arm.model);
          assert.equal(speculation.mode, arm.speculation, `Wrong speculation mode: ${trialDir}`);
          assert(speculation.launches.length > 0, `No engine launch recorded: ${trialDir}`);
          if (arm.speculation !== 'none') {
            assert(speculation.generated > 0, `No drafted tokens: ${trialDir}`);
          }
          for (const launch of speculation.launches) {
            assert.equal(launch.nativeRelease, NATIVE_RELEASE);
            assert.equal(launch.upstreamRevision, arm.revision);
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
          engine = {
            observedSpeculation: speculation.mode,
            drafter: arm.drafter,
            launches: speculation.launches.length,
            draftAccepted: speculation.accepted,
            draftGenerated: speculation.generated,
            contextTokens: result.engineContext?.grantedPerSlotTokens ?? null,
            kvCacheType: result.engineContext?.kvCacheType ?? null,
            ubatchSize: Number(speculation.launches[0].ubatchSize),
          };
          assert.equal(engine.contextTokens, CONTEXT, `Granted context: ${trialDir}`);
        }
        const unit = `${suiteId}/${scenarioId}`;
        const correction = corrections.get(trialId);
        if (correction) {
          assert.equal(result.success, false, `Correction for a passing trial: ${trialId}`);
          assert.deepEqual(
            [correction.round, correction.arm, correction.unit],
            [round, arm.arm, unit],
          );
        }
        const success = result.success || Boolean(correction);
        const flag = flags.get(trialId);
        if (flag) {
          assert.equal(success, false, `A flag on a passing trial: ${trialId}`);
          assert.deepEqual([flag.round, flag.arm, flag.unit], [round, arm.arm, unit]);
        }
        const reason = String(result.reason ?? '');
        const failed = !success;
        const failureClass = failed ? (result.failureClass ?? null) : null;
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
          engineId: arm.engine,
          speculation: arm.speculation,
          suiteId,
          scenarioId,
          unit,
          round,
          repetition: roundIndex + 1,
          trialId,
          build: `${cell.head}+${cell.dirty} uncommitted (dist ${DIST.split(',').at(-1)})`,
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
          ...(flag ? { flag: { kind: flag.flag, note: flag.note } } : {}),
          failureClass,
          nonModelFailure: failed && NON_MODEL_CLASSES.has(failureClass ?? ''),
          speedSensitive,
          ...(speedSensitive
            ? {
                speedSensitiveBecause: ceiling
                  ? 'hard ceiling'
                  : `turn ${Math.round(turnMs / 1000)} s old`,
              }
            : {}),
          engine,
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
          tableReview: tableReview(
            scenarioId,
            trialId,
            trialDir,
            judge,
            judgeSource,
            entry?.rubric,
          ),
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
  assert.deepEqual(judgeReports[round].judgeModels, ['claude-sonnet-5-5']);
  assert.equal(
    judgeReports[round].trials + judgeReports[round].skipped,
    ARMS.length * 43,
    `Judge ledger does not cover round ${round}`,
  );
}
assert.deepEqual(Object.keys(scenariosBySuite), SUITES);
assert.equal(Object.values(scenariosBySuite).flat().length, 43);
const TRIALS = ROUNDS.length * ARMS.length * 43;
assert.equal(trials.length, TRIALS);
assert.equal(new Set(trials.map((t) => t.trialId)).size, TRIALS);
assert.equal(
  trials.filter((t) => t.correction).length,
  corrections.size,
  'A correction names no trial',
);
assert.equal(trials.filter((t) => t.flag).length, flags.size, 'A flag names no trial');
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

// The cell the shutdown cut off: kept as evidence, never scored.
const shutdownRoot = `${studyRoot}/interrupted-2026-12-25/deepseek-complex-work`;
const shutdownTrials = dirs(shutdownRoot).flatMap((scenarioId) =>
  dirs(`${shutdownRoot}/${scenarioId}`).map((trialId) => {
    const dir = `${shutdownRoot}/${scenarioId}/${trialId}`;
    const resultPath = `${dir}/result.json`;
    const result = read(resultPath);
    const interrupted = /^interrupted \(SIGINT\/SIGTERM\)/.test(String(result.reason));
    return {
      arm: DEEPSEEK,
      round: 'r1',
      unit: `complex-work/${scenarioId}`,
      trialId,
      finished: !interrupted,
      success: result.success,
      reason: String(result.reason ?? '').slice(0, 240),
      evidence: { path: resultPath, sha256: sourceHashes[resultPath] },
    };
  }),
);
assert.deepEqual(
  shutdownTrials.map((t) => [t.unit, t.finished, t.success]),
  [
    ['complex-work/craftbook-edit-midtask', false, false],
    ['complex-work/craftbook-find-vs-create', true, true],
  ],
);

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
 * Exact two-sided sign-flip test over the scenarios whose models differ. A
 * pass-rate difference is a whole multiple of 1/lcm(rounds A, rounds B), so
 * its sums are counted exactly by dynamic programming; review means are
 * enumerated (at most 19 scenarios).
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
const gcd = (x, y) => (y ? gcd(y, x % y) : x);
const passGrain = (rowsA, rowsB) => {
  const na = new Set(rowsA.map((t) => t.round)).size;
  const nb = new Set(rowsB.map((t) => t.round)).size;
  return 1 / ((na * nb) / gcd(na, nb));
};
const passValue = (t) => (t.success ? 1 : 0);
const judgeValue = (t) => t.judge?.meanScore ?? null;
const rowsOf = (arm) => trials.filter((t) => t.arm === arm);
const compare = (rowsA, rowsB) => {
  const grain = passGrain(rowsA, rowsB);
  return {
    passGrain: grain,
    pass: paired(rowsA, rowsB, passValue, grain),
    judge: paired(rowsA, rowsB, judgeValue),
    outputSpeed: pairedRatio(rowsA, rowsB, (t) => t.metrics.derived?.genTokensPerSec),
    trialTime: pairedRatio(rowsA, rowsB, (t) => t.result.durationMs),
    bySuite: Object.fromEntries(
      SUITES.map((suiteId) => {
        const a = rowsA.filter((t) => t.suiteId === suiteId);
        const b = rowsB.filter((t) => t.suiteId === suiteId);
        return [suiteId, { pass: paired(a, b, passValue, grain), judge: paired(a, b, judgeValue) }];
      }),
    ),
  };
};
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
    `${label} interval drift`,
  );
};
const sameComparison = (ours, theirs, label) => {
  sameNumbers(ours.pass, theirs.pass, `${label} pass`);
  sameNumbers(ours.judge, theirs.judge, `${label} judge`);
  sameRatio(ours.outputSpeed, theirs.genSpeed, `${label} speed`);
  sameRatio(ours.trialTime, theirs.trialTime, `${label} time`);
  for (const suiteId of SUITES) {
    sameNumbers(ours.bySuite[suiteId].pass, theirs.bySuite[suiteId].pass, `${label} ${suiteId}`);
    sameNumbers(
      ours.bySuite[suiteId].judge,
      theirs.bySuite[suiteId].judge,
      `${label} ${suiteId} judge`,
    );
  }
};
for (const ours of comparisons) {
  sameComparison(
    ours,
    studyResults.comparisons.find((c) => c.a === ours.a && c.b === ours.b),
    ours.a,
  );
}

// Descriptive only: the models the two earlier Spark rounds also ran, against
// their published (corrected) verdicts. Native, framework and grading all
// changed between the rounds, so a difference here is drift, not an effect.
const priorComparisons = PRIOR_ROUNDS.flatMap((prior) =>
  prior.models.map((model) => {
    const then = priorTrials[prior.runId]
      .filter((t) => t.arm === model)
      .map((t) => ({
        round: t.round,
        unit: t.unit,
        suiteId: t.suiteId,
        success: t.success,
        judge: (t.judgeSource ?? 'artifact') === 'artifact' ? t.judge : null,
        metrics: t.metrics,
        result: t.result,
      }));
    assert.equal(then.length, 129, `${prior.runId} ${model}`);
    const entry = {
      model,
      prior: prior.runId,
      note: 'Reviews compare artifact rubrics only: this round reviews the three code-change books on their work record, which the December 4 round did not, so those books are left out of the review difference.',
      nowPassed: rowsOf(model).filter((t) => t.success).length,
      nowTrials: rowsOf(model).length,
      thenPassed: then.filter((t) => t.success).length,
      thenTrials: then.length,
      ...compare(
        rowsOf(model).map((t) => (t.judgeSource === 'work-record' ? { ...t, judge: null } : t)),
        then,
      ),
    };
    const theirs = studyResults.priorComparisons.find(
      (c) => c.model === model && c.prior === prior.label,
    );
    assert.equal(entry.thenPassed, theirs.thenPassed, `${model} ${prior.runId} passes`);
    sameComparison(entry, theirs, `${model} against ${prior.runId}`);
    return entry;
  }),
);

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
  const flagged = {};
  for (const t of rows.filter((r) => r.flag))
    flagged[t.flag.kind] = (flagged[t.flag.kind] ?? 0) + 1;
  const memory = rows.map((t) => t.machineMemoryPeakMb).filter((n) => typeof n === 'number');
  return {
    arm: arm.arm,
    modelId: arm.modelId,
    label: arm.label,
    engine: arm.engine,
    engineBuild:
      arm.engine === 'ds4'
        ? `ds4 ${DS4_BUILD}`
        : `llama.cpp build ${arm.build}${arm.build === LLAMA_BUILD ? '' : ' (upstream, built locally)'}`,
    quantization: arm.quantization,
    drafter: arm.drafter,
    contextTokens: arm.engine === 'ds4' ? DS4_CONTEXT : CONTEXT,
    downloadGb: round1(arm.catalog.downloadBytes / 1e9),
    trials: rows.length,
    passes: rows.length - failed.length,
    rawPasses: rows.filter((t) => t.rawSuccess).length,
    corrections: rows.filter((t) => t.correction).length,
    flaggedFailures: flagged,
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
if (process.env.PRINT_COUNTS) {
  console.log(
    JSON.stringify(
      armSummaries.map((s) => [s.arm, s.passes, s.rawPasses, s.byRound, s.judged, s.judgeMean]),
    ),
  );
}
assert.deepEqual(
  Object.fromEntries(
    armSummaries.map((s) => [s.arm, [s.passes, s.rawPasses, s.byRound, s.judged]]),
  ),
  {
    [QWEN]: [84, 84, [42, 42], 38],
    [QWEN4]: [85, 85, [42, 43], 38],
    [INKLING]: [84, 83, [41, 43], 38],
    [MUSE]: [83, 82, [41, 42], 38],
    [CASCADE]: [74, 72, [35, 39], 36],
    [MISTRAL]: [81, 79, [41, 40], 37],
    [DEEPSEEK]: [85, 85, [43, 42], 38],
  },
);
for (const s of armSummaries) {
  const theirs = studyResults.arms.find((a) => a.model === s.arm);
  assert.equal(s.passes, theirs.passed);
  assert.deepEqual(s.byRound, theirs.byRound.slice(0, ROUNDS.length));
  assert.equal(s.judged, theirs.judged);
  assert(Math.abs(s.judgeMean - theirs.judgeMean) < 0.005);
  assert.equal(s.artifactReviews.reviewed, theirs.artifactReviews.judged);
  assert.equal(s.workRecordReviews.reviewed, theirs.workRecordReviews.judged);
  assert.equal(s.constrainedTurnCutoffs, theirs.constrainedAborts);
  assert.equal(s.rambleCutoffs, theirs.rambleAborts);
  assert.equal(s.medianOutputTokensPerSec, theirs.medianGenTps);
}

// ── The scorecard round ────────────────────────────────────────────────────
const judgeModel = 'anthropic-cli/claude-sonnet-5-5';
const by = Object.fromEntries(armSummaries.map((s) => [s.arm, s]));
const cmp = Object.fromEntries(comparisons.map((c) => [c.a, c]));
const pct = (ratio) => Math.round((ratio - 1) * 100);
const note = `Seven models on a DGX Spark (NVIDIA GB10, Linux) with native ${NATIVE_RELEASE}: llama.cpp v1.2.0 (build ${LLAMA_BUILD}) on CUDA ${CUDA_TOOLKIT}, and ds4 for DeepSeek. Qwen 3.8 27B (DFlash2 drafter), Qwen4 35B-A3B (MTP drafter), Inkling 2 Mini (DSpark drafter), Muse Glimmer 1.5, Nemotron Cascade 3, Mistral 5 Nano and DeepSeek V4.1 Flash 1214 each ran every scenario twice at its catalog settings: ${TRIALS} trials, December 24–31, 2026. Mistral 5 Nano needs a newer llama.cpp than any Gezel release carries, so it ran on an upstream build (${MISTRAL_BUILD}) compiled on this machine; its row is a preview. DeepSeek and Qwen4 passed ${by[DEEPSEEK].passes} of 86, Qwen 3.8 27B and Inkling ${by[QWEN].passes}, Muse ${by[MUSE].passes}, Mistral ${by[MISTRAL].passes} and Cascade ${by[CASCADE].passes}, after ${corrections.size} verdicts were corrected for grader defects found during the run (as graded live: DeepSeek ${by[DEEPSEEK].rawPasses}, Qwen4 ${by[QWEN4].rawPasses}, Qwen 3.8 27B ${by[QWEN].rawPasses}, Inkling ${by[INKLING].rawPasses}, Muse ${by[MUSE].rawPasses}, Mistral ${by[MISTRAL].rawPasses}, Cascade ${by[CASCADE].rawPasses}). Only Cascade differs clearly from Qwen 3.8 27B. DeepSeek's work was reviewed highest (${by[DEEPSEEK].judgeMean}) but it decodes at ${round1(by[DEEPSEEK].medianOutputTokensPerSec)} tokens a second and took ${by[DEEPSEEK].totalHours} hours; Qwen4 matched it in ${by[QWEN4].totalHours}. Some failures trace to Gezel bugs found and fixed during the run; they stay failures and are marked in the full results. Memory is not shown: the GB10 shares its memory with the GPU in a way the measurement cannot see. Reviews are by Claude Sonnet 5.5, one column per rubric.`;
assert(pct(cmp[QWEN4].outputSpeed.ratio) > 0);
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
    count: ROUNDS.length,
    judgeModelId: judgeModel,
    engineBuilds: {
      'llama-cpp': `Gezel native ${NATIVE_RELEASE} · llama.cpp v1.2.0 (build ${LLAMA_BUILD}) · CUDA ${CUDA_TOOLKIT} · ${LLAMA_REVISION}`,
      'llama-cpp (Mistral 5 Nano)': `Upstream llama.cpp (build ${MISTRAL_BUILD}) compiled on this machine · CUDA ${CUDA_TOOLKIT} · ${MISTRAL_REVISION}`,
      ds4: `Gezel native ${NATIVE_RELEASE} · ds4 ${DS4_BUILD} · CUDA`,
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
        ROUNDS.map((_, i) => i + 1),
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
    const kvCacheType = [...kvTypes][0];
    const engineLabel =
      arm.engine === 'ds4'
        ? `Native ${NATIVE_RELEASE} · ds4 · CUDA`
        : arm.build === LLAMA_BUILD
          ? `Native ${NATIVE_RELEASE} · CUDA · ${SPECULATION[arm.speculation]}`
          : `Upstream llama.cpp ${MISTRAL_BUILD} · CUDA · ${SPECULATION[arm.speculation]}`;
    return {
      modelId: arm.modelId,
      label: arm.label,
      engine: arm.engine,
      tier: arm.tier,
      parameterSize: arm.parameterSize,
      quantization: arm.quantization,
      runId,
      suiteId,
      runtime: {
        contextTokens: arm.engine === 'ds4' ? DS4_CONTEXT : CONTEXT,
        peakMemoryMb: Math.round(median(selected.map((t) => t.metrics.process.peakRssMb))),
        ...(kvCacheType ? { kvCacheType } : {}),
      },
      taskMeasurements: [
        {
          id: 'all-attempts',
          label: `${engineLabel} · all attempts`,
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
          excludedReviews: selected.filter((t) => t.tableReview.status === 'excluded').length,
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
  flaggedFailures: trials.filter((t) => t.flag).length,
  flaggedFailuresByKind: Object.fromEntries(
    Object.keys(FLAG_KINDS).map((kind) => [
      kind,
      trials.filter((t) => t.flag?.kind === kind).length,
    ]),
  ),
  taskFailures: trials.filter((t) => !t.success && !t.nonModelFailure).length,
  nonModelFailures: trials.filter((t) => t.nonModelFailure).length,
  speedSensitiveFailures: trials.filter((t) => t.speedSensitive).length,
  judged: trials.filter((t) => t.judge).length,
  artifactReviews: trials.filter((t) => t.judgeSource === 'artifact').length,
  workRecordReviews: trials.filter((t) => t.judgeSource === 'work-record').length,
  tableJudged: trials.filter((t) => t.tableReview.status === 'judged').length,
  tableNoArtifact: trials.filter((t) => t.tableReview.status === 'noArtifact').length,
  tableExcludedReviews: trials.filter((t) => t.tableReview.status === 'excluded').length,
  tableNotApplicable: trials.filter((t) => t.tableReview.status === 'notApplicable').length,
  shutdownTrials: shutdownTrials.length,
};
if (process.env.PRINT_COUNTS) {
  console.log(
    JSON.stringify(
      {
        counts,
        speed: trials
          .filter((t) => t.speedSensitive)
          .map((t) => [t.arm, t.round, t.unit, t.speedSensitiveBecause]),
        noArtifact: trials
          .filter((t) => t.tableReview.status === 'noArtifact')
          .map((t) => [t.arm, t.round, t.unit]),
        nonModel: trials
          .filter((t) => t.nonModelFailure)
          .map((t) => [t.arm, t.round, t.unit, t.failureClass]),
      },
      null,
      2,
    ),
  );
}
assert.deepEqual(counts, {
  trials: 602,
  passes: 576,
  rawPasses: 570,
  graderCorrections: 6,
  graderCorrectionsByRule: {
    'labeled-source-citation': 2,
    'test-floor-above-contract': 1,
    'edit-midtask-seeded-task': 1,
    'dri-interrogative': 1,
    'meeting-wording': 1,
  },
  flaggedFailures: 17,
  flaggedFailuresByKind: {
    'execution-bug': 10,
    'grader-feedback': 3,
    'harness-nudge': 3,
    'harness-setup': 1,
  },
  taskFailures: 26,
  nonModelFailures: 0,
  speedSensitiveFailures: 0,
  judged: 263,
  artifactReviews: 221,
  workRecordReviews: 42,
  tableJudged: 263,
  tableNoArtifact: 1,
  tableExcludedReviews: 1,
  tableNotApplicable: 337,
  shutdownTrials: 2,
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

// The multiple-tests sentence below states these facts; hold them to the data.
const BONFERRONI = 0.05 / comparisons.length;
const clears = comparisons.flatMap((c) =>
  [
    ['pass', c.pass.exact.p],
    ['judge', c.judge.exact.p],
  ]
    .filter(([, p]) => p < BONFERRONI)
    .map(([kind]) => `${c.a} ${kind}`),
);
assert.deepEqual(clears, [`${CASCADE} judge`]);
assert(cmp[CASCADE].pass.exact.p > BONFERRONI && cmp[CASCADE].pass.exact.p < 0.012);
const analysis = {
  method:
    'Verdicts are the corrected ones (see graderCorrections); rawComparisons repeats the analysis on the raw verdicts. Paired by scenario: each model’s mean over its two trials of a scenario, the difference averaged over scenarios (each model minus Qwen 3.8 27B), with a 95% bootstrap interval over scenarios (10,000 resamples, seed 20261209) and an exact two-sided sign-flip test over the scenarios whose models differ, counted in the grain the pass rates allow (halves here, sixths against a three-round round). Pass rate covers all 43 scenarios; the review mean covers the 19 scenarios with a rubric. Output speed and trial time are the geometric mean over scenarios of the ratio of per-scenario means, with a bootstrap interval and no test.',
  multipleTests:
    'Six models are each compared with one reference, so the Bonferroni threshold is 0.0083. Only Nemotron Cascade 3’s review difference clears it; its pass-rate difference (p = 0.011) is just above. The per-suite rows are descriptive.',
  speedSensitiveRule:
    'A failure is speed-sensitive when it hit the hard ceiling, or when a stop triggered by elapsed time (the craftbook stale no-write repair loop, or the retry loop’s stall or long path) cut off a model turn that was still running. None did. DeepSeek’s time limits were stretched by its measured decode rate, as the harness does for any slow model.',
  reviews: {
    artifact:
      'The round’s judge sweep: Claude Sonnet 5.5 through the anthropic-cli provider, each deliverable on its scenario’s rubric (13 scenarios, plus the three games on the default HTML rubric).',
    workRecord:
      'bug-fix-tdd, codemod-sweep and refactor-module run as outcome tasks, so the model writes none of the notes their rubrics name. Each trial’s work record (every tool call, test run and edit from the project History in order, the final change against the seeded files, and the notes and task notes the model did write) was scored by Claude Sonnet 5.5 on the book’s own rubric axes, told that the recipe and its notes were not asked for. Published in judging/work-record-reviews.json, with each record.',
  },
  reviewGaps: REVIEW_GAPS,
  graderCorrections: Object.fromEntries(
    Object.entries(CORRECTION_RULES).map(([rule, because]) => [
      rule,
      {
        because,
        trials: trials
          .filter((t) => t.correction?.rule === rule)
          .map((t) => ({ arm: t.arm, round: t.round, unit: t.unit, trialId: t.trialId })),
      },
    ]),
  ),
  flaggedFailures: Object.fromEntries(
    Object.entries(FLAG_KINDS).map(([kind, meaning]) => [
      kind,
      {
        meaning,
        trials: trials
          .filter((t) => t.flag?.kind === kind)
          .map((t) => ({
            arm: t.arm,
            round: t.round,
            unit: t.unit,
            trialId: t.trialId,
            note: t.flag.note,
          })),
      },
    ]),
  ),
  arms: armSummaries,
  comparisons,
  rawComparisons,
  priorComparisons,
  failures: trials
    .filter((t) => !t.success)
    .map((t) => ({
      arm: t.arm,
      round: t.round,
      unit: t.unit,
      trialId: t.trialId,
      failureClass: t.failureClass,
      failureMode: t.facts.outcome?.failureMode ?? null,
      flag: t.flag?.kind ?? null,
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
    engine: arm.engine,
    engineBuild: by[arm.arm].engineBuild,
    quantization: arm.quantization,
    parameterSize: arm.parameterSize,
    tier: arm.tier,
    catalogEntry: arm.catalog,
    speculation: arm.speculation,
    drafter: arm.drafter,
    contextPerSlot: arm.engine === 'ds4' ? DS4_CONTEXT : CONTEXT,
    ...(arm.engine === 'ds4'
      ? {}
      : { reasoningBudgetTokens: arm.reasoningBudgetTokens, ubatchSize: Number(arm.ubatchSize) }),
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
      'Two rounds, each running every suite once per model (count 1), with the model order rotating by round and suite, and scenario default time limits stretched by each model’s measured decode rate. A repetition is a round. The plan was three rounds; the owner stopped after two. A verify pass (one tictactoe per model) ran first and is not scored. One frozen catalog copy served every model: the pinned @bendyline/gilde 0.3.26. Workflow craftbook scenarios were graded on the first handoff, with harness repair turns.',
    engineLaunch: `Every llama.cpp launch recorded one slot, a ${CONTEXT.toLocaleString('en-US')}-token context, an f16 KV cache and CUDA ${CUDA_TOOLKIT}, with each model’s catalog drafter, micro-batch and reasoning budget. Six models ran native ${NATIVE_RELEASE}’s llama.cpp build ${LLAMA_BUILD} (${LLAMA_REVISION}). Mistral 5 Nano ran upstream llama.cpp build ${MISTRAL_BUILD} (${MISTRAL_REVISION}), compiled on this machine because native ${NATIVE_RELEASE} does not know its architecture; its launch stamp names the checkout’s native pin, and the build number and revision identify the engine. DeepSeek ran native ${NATIVE_RELEASE}’s ds4 (${DS4_BUILD}) on CUDA with a ${DS4_CONTEXT.toLocaleString('en-US')}-token context. Every drafted model’s trials show drafted tokens.`,
    builds: `One daemon build served every cell: gezel ${HARNESS_COMMIT}, dist built 2026-12-23 23:22–23:24. The test harness runs from source, and five harness fixes went in during the run (each cell’s uncommitted-file count is under cells): the deep-security-review oracle reads the artifacts drawer (from Mistral’s round-1 developer cell), the edit-midtask kickoff names its task and the grader judges the seeded task, and the re-engage nudge goes to the Meester’s own project (both from Mistral’s round-1 complex-work cell), author-fanout’s repair messages go to the author (from Qwen4’s round-1 complex-work cell), and edit-midtask’s setup makes one author (from round 2). Runtime fixes found during the run were made in source only and are not in this build.`,
    shutdown:
      'The machine shut down on December 25 at 10:11, during DeepSeek’s round-1 complex-work cell, and was off until December 28. One scenario had finished and one was in progress. Both are listed under shutdownTrials and not scored. The cell was started again from the beginning on December 28, with the same build and tree.',
    memory:
      'The scorecard table shows none: on the GB10 the per-process measurement cannot see the GPU’s share of the shared memory. The whole machine’s memory in use at each trial’s peak is given under trials and arms; it includes the GPU’s share and every other process.',
    cells: cells.map((c) => ({
      round: c.round,
      arm: c.arm,
      suite: c.suite,
      provider: c.provider,
      head: c.head,
      dirty: c.dirty,
      dist: c.dist,
      llama: c.llama,
      startedAt: c.startedAt,
      endedAt: c.endedAt,
      rc: c.rc,
      ...(c.endedFrom ? { endedFrom: c.endedFrom } : {}),
      ...(c.firstStart ? { firstStart: c.firstStart, restartedAfterShutdown: true } : {}),
    })),
    judging:
      'Each round was judged after it finished, by Claude Sonnet 5.5 through the anthropic-cli provider, and the three code-change books on their work record. Every trial with a rubric and a deliverable was reviewed.',
  },
  analysis,
  trials,
  shutdownTrials,
  judging: { judgeReports },
  reports: study,
  evidence: {
    availability:
      'Structured outcomes, score-trial facts (without the miscEvents, continuity and retrieval event lists), metrics, judge reports, work-record reviews with their records, the regrade ledger, the study’s readout and tables, and the driver log’s per-cell provenance are included. Generated artifacts, session transcripts, process logs and the study’s working notes remain in the local archive; their hashes are listed here.',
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
  ['engine', (t) => t.engineId],
  ['quantization', (t) => armOf[t.arm].quantization],
  ['suite', (t) => t.suiteId],
  ['scenario', (t) => t.scenarioId],
  ['round', (t) => t.repetition],
  ['trialId', (t) => t.trialId],
  ['success', (t) => t.success],
  ['rawSuccess', (t) => t.rawSuccess],
  ['correction', (t) => t.correction?.rule ?? ''],
  ['flag', (t) => t.flag?.kind ?? ''],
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
addJson(`${destination}/corrections.json`, {
  method:
    'scripts/regrade.mts in the study folder re-runs a scenario’s checks on a failed trial’s saved files with one grader defect corrected. An entry is applied only when nothing is left failing. Flags mark failures that stand but that something other than the model shaped.',
  rules: CORRECTION_RULES,
  flagKinds: FLAG_KINDS,
  ledger: regrade,
});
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
  modelScenarioCells: ARMS.length * 43,
  repetitions: ROUNDS.length,
  exactRepetitions: true,
  everyTrialRanItsCatalogSpeculationAndDrafter: true,
  everyDraftedTrialDraftedTokens: true,
  everyLlamaTrialRanItsContextMicroBatchAndReasoningBudget: true,
  everyLlamaTrialOnItsRecordedBuild: true,
  everyDeepSeekTrialOnDs4AtItsContext: true,
  everyTrialInsideItsRecordedCell: true,
  everyJudgmentByClaudeSonnet55: true,
  workRecordReviewsMatchTheirRecords: true,
  cellBuilds: 'one daemon build; harness tree per cell as recorded under condition.cells',
  pairedAnalysisMatchesStudy: true,
  priorComparisonsMatchStudy: true,
  originalEvidenceModified: false,
  newInferenceCalls: 0,
  newJudgeCalls: 0,
  graderCorrections: corrections.size,
  flaggedFailures: flags.size,
  judgeLedgerMatchesTrialReports: true,
  evidenceFilesVerified: Object.keys(sourceHashes).length,
  schemas: ['ScorecardDatasetSchema v1'],
});
addJson(`${destination}/manifest.json`, {
  schemaVersion: 1,
  publicationId: runId,
  regenerate:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0169-scorecard.mjs',
  check:
    'node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0169-scorecard.mjs --check',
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
