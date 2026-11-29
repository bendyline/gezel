/**
 * `pnpm --filter @bendyline/gezel-evals run all --count N [...flags]`
 *
 * Run every registered scenario × N passes and write a single
 * cross-scenario aggregate. The matrix runner inside writes:
 *
 *   evals/runs/matrix-<ts>/
 *   ├── summary.json                 ← MatrixSummary (overall + per scenario)
 *   ├── tictactoe/
 *   │   ├── summary.json             ← BatchSummary
 *   │   └── tictactoe-<ts>-aaaa/     ← per-trial dir (log.txt, history.jsonl, …)
 *   └── petshop/
 *       ├── summary.json
 *       └── petshop-<ts>-cccc/
 *
 * Flags:
 *   --count <N>          trials per scenario (required). Saturated scenarios
 *                        (`suggestedTrials`) still cap below N unless
 *                        --count-strict is passed.
 *   --count-strict       honor --count exactly; ignore per-scenario
 *                        suggestedTrials saturation caps (use for variance
 *                        runs that need real repetition statistics)
 *   --parallel <K>       within a scenario, run trials in parallel chunks
 *                        of K (default 1). Scenarios themselves always run
 *                        sequentially.
 *   --scenarios a,b      comma-separated allowlist (default: all registered).
 *                        Useful when one scenario is broken and you want
 *                        the rest of the matrix to still complete.
 *   --suite <id>         run a named suite from src/suites.ts (core,
 *                        smoke, productivity, productivity-smoke,
 *                        extended-coding, extended-grounding,
 *                        extended-retrieval, extended-writing, headroom).
 *                        `core` is the standard model scorecard. Combine
 *                        with --scenarios to run a SUBSET of the suite,
 *                        in suite order; unknown ids are an error.
 *   --model <id>         chat model catalog id, default `gemma4-e4b-q4`
 *   --image-model <id>   image model catalog id; falls back to each
 *                        scenario's `defaultImageModelId` when unset.
 *   --timeout <duration> override scenario.timeoutMs, e.g. `20m`, `300000`
 *   --runs-dir <path>    override the matrix root path
 *   --cache-root <path>  override `~/.gezel-eval-cache`
 *   --offline            refuse providers or model setup that could use the network
 *   --llama-bin <path>   override the auto-resolved llama-server binary
 *   --image-bin <path>   override the auto-resolved sd-server binary
 *   --list               list scenarios and exit
 *   --source-home <dir>  read every local model from this gezel home (plus any
 *                        GEZEL_EVAL_MODEL_ROOTS overlay) and never download;
 *                        a missing or stale install fails the trial
 *   --preflight-dir <p>  where the preflight probe keeps reports + its cache
 *   --write-reports      write score.json + postmortem.md as each trial ends
 *   --events             print `[eval-event] {json}` progress lines
 *   --retrieval <mode>   retrieval arm (off|lean|balanced|deep), with
 *                        --references/--embeddings/--library-recall on|off
 *   --ignore-gpu-panic   proceed even if macOS recorded a recent GPU-driver
 *                        kernel panic (MLX engine only). Default: refuse to
 *                        auto-relaunch after a panic (crash-loop prevention).
 *                        Env: GEZEL_EVAL_IGNORE_GPU_PANIC=1.
 */
import { isSuccessfulMatrix, runMatrix } from '../batch.ts';
import { acquireEvalDeviceLockIfNeeded } from '../eval-device-lock.ts';
import { createEvalEventSink } from '../eval-events.ts';
import { checkGpuPanicGate } from '../gpu-panic-guard.ts';
import { assertLocalEngineSource } from '../model-sources.ts';
import { PreflightExcludedError } from '../preflight.ts';
import { defaultModelFor, defaultProvider } from '../providers.ts';
import { QUALIFICATION_FLAGS, resolveQualificationFlags } from '../qualification/config.ts';
import { getScenario, listScenarios } from '../scenarios/index.ts';
import { installEvalSignalHandlers } from '../signal-handler.ts';
import { formatPassClaim } from '../stats-discipline.ts';
import { listSuites, suiteScenarios } from '../suites.ts';
import { valueRequiredAllFlagError } from './all-args.ts';
import {
  assertKnownFlags,
  parseArgs,
  parseDuration,
  printScenarios,
  resolveEfficiencyFlag,
  resolveGeneralistFlag,
  resolveKeurmeesterFlag,
  resolveProviderFlag,
  resolveRepairPolicyFlag,
  resolveRetrievalFlags,
} from './args.ts';

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  assertKnownFlags(args.flags, [
    ...QUALIFICATION_FLAGS,
    'cache-root',
    'count',
    'count-strict',
    'embeddings',
    'events',
    'force-behaviors',
    'ignore-gpu-panic',
    'image-bin',
    'image-model',
    'list',
    'llm-judge',
    'library-recall',
    'llama-bin',
    'mlx-source-home',
    'model',
    'no-triage',
    'offline',
    'parallel',
    'preflight-dir',
    'references',
    'remove-behaviors',
    'retrieval',
    'runs-dir',
    'scenarios',
    'skip-preflight',
    'source-home',
    'suite',
    'timeout',
    'triage-k',
    'write-reports',
  ]);

  // parseArgs represents a bare long flag as boolean `true`. For flags
  // whose value is required, accepting that sentinel is dangerous:
  // Number(true) is 1, so bare `--count` previously launched a real
  // one-trial matrix, while bare `--scenarios` silently selected every
  // registered scenario.
  const valueFlagError = valueRequiredAllFlagError(args.flags);
  if (valueFlagError) {
    console.error(valueFlagError);
    process.exit(2);
  }

  if (args.flags.list) {
    printScenarios(listScenarios());
    console.log('\nAvailable suites (--suite <id>):');
    for (const suite of listSuites()) {
      console.log(`  ${suite.id.padEnd(20)} [${suite.scenarios.length}] ${suite.description}`);
    }
    return;
  }

  // Scenario selection: `--suite <id>`, `--scenarios a,b`, both (a subset
  // of the suite, in suite order), or neither (everything registered).
  //
  // The pair used to be rejected outright, on the grounds that silently
  // intersecting a curated set with an ad-hoc list would misreport what
  // ran. The reporting concern is real; the ban was the wrong fix. Suites
  // are now long enough that "no way to run part of one" is the difference
  // between a suite people try and a suite people don't — so the
  // intersection is allowed, every requested id must actually belong to
  // the suite (a typo is an error, never a silent no-op), and the run
  // announces itself as a subset.
  if (args.flags.suite === true) {
    console.error('--suite requires a value (run with --list to see suites)');
    process.exit(2);
  }
  const filter =
    typeof args.flags.scenarios === 'string'
      ? args.flags.scenarios
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
  let scenarios: ReturnType<typeof listScenarios>;
  if (typeof args.flags.suite === 'string') {
    const suiteId = args.flags.suite;
    const members = suiteScenarios(suiteId);
    if (filter) {
      const memberIds = new Set(members.map((scenario) => scenario.id));
      const unknown = filter.filter((id) => !memberIds.has(id));
      if (unknown.length > 0) {
        console.error(
          `[evals] not in suite "${suiteId}": ${unknown.join(', ')}\n` +
            `        suite members: ${members.map((s) => s.id).join(', ')}`,
        );
        process.exit(2);
      }
      // Keep SUITE order, not the order the operator typed — the suite
      // orders cheapest-first so a run that gets cut short still covers
      // the broadest ground.
      scenarios = members.filter((scenario) => filter.includes(scenario.id));
      console.log(
        `[evals] running ${scenarios.length}/${members.length} of suite "${suiteId}" (SUBSET — not a suite scorecard)`,
      );
    } else {
      scenarios = members;
    }
  } else if (filter) {
    scenarios = filter.map((id) => getScenario(id));
  } else {
    scenarios = listScenarios();
  }
  if (scenarios.length === 0) {
    console.error('[evals] no scenarios registered — nothing to run');
    process.exit(2);
  }

  const count = Number(args.flags.count);
  if (!Number.isInteger(count) || count < 1) {
    console.error('--count must be a positive integer');
    process.exit(2);
  }
  const parallel = args.flags.parallel ? Number(args.flags.parallel) : 1;
  if (!Number.isInteger(parallel) || parallel < 1) {
    console.error('--parallel must be a positive integer');
    process.exit(2);
  }
  const triageK = args.flags['no-triage']
    ? 0
    : args.flags['triage-k'] !== undefined
      ? Number(args.flags['triage-k'])
      : undefined;
  if (triageK !== undefined && (!Number.isInteger(triageK) || triageK < 0)) {
    console.error('--triage-k must be a non-negative integer');
    process.exit(2);
  }
  if (args.flags['llm-judge']) {
    // Accepted, deliberately not honored inline: judging a multi-cell run
    // cell-by-cell scores each one with whatever the backend resolved to at
    // that moment, which is exactly the drift the post-hoc pass exists to
    // remove. Silently ignoring it was worse — every sweep passed this flag
    // and no one noticed nothing judged.
    console.warn(
      '[evals] --llm-judge is not run inline for multi-trial batches.\n' +
        '        Judge the finished run in one pass instead, so every score shares a judge:\n' +
        '          pnpm eval:judge-sweep --run-id <id>',
    );
  }
  const qualification = await resolveQualificationFlags(args.flags);
  const provider = resolveProviderFlag(args.flags) ?? defaultProvider();
  const modelId = String(args.flags.model ?? defaultModelFor(provider));
  assertLocalEngineSource(provider, modelId);

  // macOS GPU kernel-panic guard. Heavy MLX Metal sweeps can trip a latent
  // Apple GPU-driver panic (IOGPUMemory underflow). If macOS recorded a recent
  // GPU-driver panic, refuse to auto-relaunch — a re-run risks another panic +
  // reboot loop — unless the operator overrides. Crash-loop prevention; see
  // gpu-panic-guard.ts.
  const panicGate = checkGpuPanicGate({
    engine: provider,
    ignore: Boolean(args.flags['ignore-gpu-panic']),
  });
  if (panicGate.block) {
    console.error(panicGate.message);
    process.exit(2);
  }

  const timeoutOverride = args.flags.timeout
    ? parseDuration(String(args.flags.timeout))
    : undefined;
  const parseCsv = (v: unknown): string[] =>
    typeof v === 'string'
      ? v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const forceBehaviors = parseCsv(args.flags['force-behaviors']);
  const removeBehaviors = parseCsv(args.flags['remove-behaviors']);
  const generalistMode = resolveGeneralistFlag(args.flags);
  const efficiency = resolveEfficiencyFlag(args.flags);
  const retrieval = resolveRetrievalFlags(args.flags);
  const repairPolicy = resolveRepairPolicyFlag(args.flags);
  const keurmeester = resolveKeurmeesterFlag(args.flags);

  const deviceLock = acquireEvalDeviceLockIfNeeded({
    provider,
    scenarios,
    ...(args.flags['image-model'] ? { imageModelId: String(args.flags['image-model']) } : {}),
  });
  try {
    const ac = installEvalSignalHandlers();
    const matrix = await runMatrix(scenarios, {
      ...(qualification ? { qualification } : {}),
      modelId,
      count,
      ...(args.flags['count-strict'] ? { countStrict: true } : {}),
      parallel,
      ...(forceBehaviors.length > 0 ? { forceBehaviors } : {}),
      ...(removeBehaviors.length > 0 ? { removeBehaviors } : {}),
      engine: provider,
      ...(generalistMode ? { generalistMode } : {}),
      ...(efficiency ? { efficiency } : {}),
      ...(retrieval ? { retrieval } : {}),
      ...(repairPolicy ? { repairPolicy } : {}),
      ...(keurmeester ? { keurmeester } : {}),
      ...(args.flags['mlx-source-home']
        ? { mlxSourceHome: String(args.flags['mlx-source-home']) }
        : {}),
      ...(typeof args.flags['source-home'] === 'string'
        ? { modelSourceHome: args.flags['source-home'] }
        : {}),
      ...(typeof args.flags['preflight-dir'] === 'string'
        ? { preflightRunsDir: args.flags['preflight-dir'] }
        : {}),
      ...(args.flags['write-reports'] ? { writeReports: true } : {}),
      ...(args.flags.events ? { events: createEvalEventSink() } : {}),
      ...(args.flags['image-model'] ? { imageModelId: String(args.flags['image-model']) } : {}),
      ...(timeoutOverride !== undefined ? { timeoutMs: timeoutOverride } : {}),
      ...(args.flags['runs-dir'] ? { runsDir: String(args.flags['runs-dir']) } : {}),
      ...(args.flags['cache-root'] ? { cacheRoot: String(args.flags['cache-root']) } : {}),
      ...(args.flags.offline ? { offline: true } : {}),
      ...(args.flags['llama-bin'] ? { llamaBin: String(args.flags['llama-bin']) } : {}),
      ...(args.flags['image-bin'] ? { sdBin: String(args.flags['image-bin']) } : {}),
      // Preflight's own exclusion message tells the operator to "pass
      // --skip-preflight to override", so the flag has to work on the command
      // that printed it — it was only wired into `batch`, making that advice a
      // silent no-op here.
      ...(args.flags['skip-preflight'] ? { skipPreflight: true } : {}),
      ...(triageK !== undefined ? { triageK } : {}),
      signal: ac.signal,
    });

    console.log('');
    console.log(
      `Matrix ${matrix.status} — ${formatPassClaim(matrix.totalSuccesses, matrix.totalTrials)} across ${matrix.scenarios.length}/${matrix.requestedScenarios.length} requested scenarios`,
    );
    process.exitCode = isSuccessfulMatrix(matrix) ? 0 : 1;
  } finally {
    deviceLock?.release();
  }
}

main().catch((err) => {
  console.error('[evals] fatal:', err);
  // Exit 3 means "the probe refused this model", which a sweep driver can
  // retry; exit 2 stays "operator/setup error", which it must not. Without
  // the split, `scorecard.ts` saw one code for both and skipped the cell.
  process.exit(err instanceof PreflightExcludedError ? 3 : 2);
});
