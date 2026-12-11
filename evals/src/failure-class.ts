/**
 * Failure classification — who broke the trial?
 *
 * Pass-rate tables built from raw `success` booleans systematically
 * understate model capability: the cross-history analysis of
 * 912 trials found large failure buckets that were NOT model failures —
 * operator SIGINTs counted as fails, capacity-broker denials
 * misclassified as "engine hung", GPU-arbiter evictions killing in-flight
 * renders, and grader bugs false-failing correct work. Optimizing tuning
 * against that scoreboard optimizes against noise.
 *
 * Every terminal trial therefore gets a coarse `failureClass` tag:
 *
 *   - `pass`     — trial succeeded.
 *   - `operator` — a human stopped it (SIGINT/SIGTERM). No signal at all.
 *   - `infra`    — the harness/daemon/engine broke it: capacity denial,
 *                  context overflow, wedged engine, scheduler deadlock,
 *                  chat-template 500s, a render killed mid-flight.
 *   - `grader`   — the success check itself was wrong (style-sensitive
 *                  sniff, unsatisfiable required signal). Only assigned
 *                  by the backfill script, which re-analyzes the final
 *                  workspace against the FIXED graders — live runs assume
 *                  current graders are correct.
 *   - `model`    — everything else: the model genuinely didn't deliver.
 *
 * Rules are deliberately high-precision: when in doubt a failure stays
 * `model`. An infra tag must be backed by an explicit signature in the
 * failure reason or the daemon log, because the whole point is that the
 * `model` column becomes trustworthy.
 *
 * This generalizes the `readCapacityDenialFromLog` pattern that runner.ts
 * grew one terminal-error reader at a time.
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import type { SessionTelemetry } from '@bendyline/gezel';
import { GRADER_UNAVAILABLE_PATTERN } from './grader-unavailable.ts';
import { parseDaemonActivityText } from './progress-fingerprint.ts';
import type { FailureClass, NativeEngineIncidentSummary } from './types.ts';

/**
 * Read the tail of a daemon.log for classification. Daemon logs commonly
 * grow past 100 MB; the terminal-error signatures we classify on always
 * live in the most recent window, so a bounded tail keeps backfill over
 * hundreds of historical trials cheap. Returns null when unreadable.
 */
export function readDaemonLogTailSync(path: string, capBytes = 16 * 1024 * 1024): string | null {
  if (!existsSync(path)) return null;
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - capBytes);
    const length = size - start;
    if (length <= 0) return '';
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, start);
    return buf.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export interface FailureClassification {
  failureClass: FailureClass;
  /** Stable rule id (e.g. 'capacity-denial'); 'model-default' when no
   * specific signature matched. */
  rule: string;
  /** Short excerpt of the matched reason/log text. */
  evidence?: string;
}

export interface ClassifyTrialInput {
  success: boolean;
  reason?: string | null;
  failureMode?: string | null;
  /** Independent qualification evidence remains relevant when artifact checks fail first. */
  qualificationIssues?: readonly string[];
  /** daemon.log text (tail is fine). Log-signature rules skip when absent. */
  daemonLog?: string | null;
  /** Structured JSONL copied from the trial home's native incident log. */
  nativeIncidentLog?: string | null;
  /** Final structured service snapshot captured before daemon shutdown. */
  sessionTelemetry?: readonly SessionTelemetry[] | null;
  /**
   * Refs of tasks run from a recipe saved during the trial
   * (`readTrialAuthoredTaskRefs`). A gate in one that cannot be evaluated is
   * a defect in what the model wrote, not in the runtime.
   */
  trialAuthoredTaskRefs?: ReadonlySet<string> | null;
  /**
   * Each task's status when the trial ended (`readTaskStatusesAtEnd`). A task
   * that paused for help and was running again by then was not left paused.
   */
  taskStatusesAtEnd?: ReadonlyMap<string, string> | null;
}

/** Failure modes where the trial died waiting/looping rather than on an
 * explicit terminal error — the modes a daemon-side defect can masquerade
 * behind. Log-signature rules only apply to these, so a trial that failed
 * for a crisp other reason can't be re-blamed on an incidental log line. */
const STALL_MODES = new Set(['chat-stalled', 'model-stuck', 'timeout', 'no-progress']);

function isStallish(input: ClassifyTrialInput): boolean {
  if (input.failureMode) return STALL_MODES.has(input.failureMode);
  // Legacy results (pre-failureMode) — fall back to reason shapes.
  const reason = input.reason ?? '';
  return /retry loop|stalled|hard ceiling|timed out|no real progress/.test(reason);
}

function excerpt(text: string, index: number, length = 140): string {
  return text.slice(index, index + length).split('\n')[0] ?? '';
}

function findInReasonOrLog(input: ClassifyTrialInput, pattern: RegExp): string | null {
  const reason = input.reason ?? '';
  const reasonMatch = reason.match(pattern);
  if (reasonMatch && reasonMatch.index !== undefined) {
    return excerpt(reason, reasonMatch.index);
  }
  const log = input.daemonLog ?? '';
  const logMatch = log.match(pattern);
  if (logMatch && logMatch.index !== undefined) {
    return excerpt(log, logMatch.index);
  }
  return null;
}

/** Every unevaluable gate the log names sits in a task run from a recipe saved during the trial. */
function unevaluableGatesAllTrialAuthored(input: ClassifyTrialInput): boolean {
  const authored = input.trialAuthoredTaskRefs;
  if (!authored || authored.size === 0) return false;
  const refs = new Set(
    [...`${input.reason ?? ''}\n${input.daemonLog ?? ''}`.matchAll(GATE_UNEVALUABLE_REF)].map(
      (match) => match[1]!,
    ),
  );
  return refs.size > 0 && [...refs].every((ref) => authored.has(ref));
}

/**
 * Refs of the tasks a trial ran from a recipe saved inside the trial home:
 * `craftbook.created` events name the recipes, and each `task.created` event
 * names the recipes its task came from. Reads the run directory's
 * `history.jsonl` and `project-history/*.jsonl`; missing files read as none.
 */
export function readTrialAuthoredTaskRefs(runDir: string): Set<string> {
  const files = [join(runDir, 'history.jsonl')];
  try {
    for (const name of readdirSync(join(runDir, 'project-history'))) {
      if (name.endsWith('.jsonl')) files.push(join(runDir, 'project-history', name));
    }
  } catch {
    // No per-project history captured.
  }
  const created = new Set<string>();
  const taskSources: Array<{ ref: string; ids: string[] }> = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('"craftbook.created"') && !line.includes('"task.created"')) continue;
      let event: { kind?: unknown; details?: Record<string, unknown> };
      try {
        event = JSON.parse(line) as typeof event;
      } catch {
        continue;
      }
      const details = event.details ?? {};
      if (event.kind === 'craftbook.created' && typeof details.id === 'string') {
        created.add(details.id);
      } else if (event.kind === 'task.created' && typeof details.ref === 'string') {
        const sources = Array.isArray(details.sourceCraftbookIds) ? details.sourceCraftbookIds : [];
        const ids = sources
          .map((source) => (source as { catalogId?: unknown }).catalogId)
          .filter((id): id is string => typeof id === 'string');
        taskSources.push({ ref: details.ref, ids });
      }
    }
  }
  return new Set(
    taskSources.filter((task) => task.ids.some((id) => created.has(id))).map((task) => task.ref),
  );
}

/**
 * The first "paused for help" line whose task was still paused when the trial
 * ended. Any such line used to match, so crewlog/1 on refactor-module, which
 * paused on a stalled step and was active again at the end, booked as a pause
 * nobody recovered (2026-12-08). Without end-of-trial statuses every line counts.
 */
function unrecoveredPause(input: ClassifyTrialInput): string | null {
  const statuses = input.taskStatusesAtEnd;
  for (const text of [input.reason ?? '', input.daemonLog ?? '']) {
    for (const match of text.matchAll(TASK_PAUSED_FOR_HELP)) {
      if (statuses && statuses.get(match[1]!) !== 'paused') continue;
      return excerpt(text, match.index ?? 0);
    }
  }
  return null;
}

/**
 * Each task's status in the run directory's `state.json`, captured as the
 * trial ended. Null when the file is missing or unreadable.
 */
export function readTaskStatusesAtEnd(runDir: string): Map<string, string> | null {
  try {
    const state = JSON.parse(readFileSync(join(runDir, 'state.json'), 'utf8')) as {
      tasks?: unknown;
    };
    const raw = state.tasks;
    const tasks = Array.isArray(raw) ? raw : (raw as { tasks?: unknown } | undefined)?.tasks;
    if (!Array.isArray(tasks)) return null;
    const statuses = new Map<string, string>();
    for (const task of tasks as Array<{ ref?: unknown; status?: unknown }>) {
      if (typeof task.ref === 'string' && typeof task.status === 'string') {
        statuses.set(task.ref, task.status);
      }
    }
    return statuses;
  } catch {
    return null;
  }
}

function countInLog(input: ClassifyTrialInput, pattern: RegExp): number {
  const log = input.daemonLog;
  if (!log) return 0;
  return log.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))?.length ?? 0;
}

// Shape contract with the product: ProviderPool logs
// `capacity broker denied <key>: <reason>` at both deny sites via
// capacityDenialLogLine (packages/inference/src/providers/native/provider-pool.ts).
// The broker has two terminal shapes. An immediate over-budget refusal emits
// the structured log line below; a temporarily unavailable host waits for its
// bounded admission window and then surfaces the user-facing retry message.
// The latter can be wrapped by the harness's repair-aborted/model-stuck text,
// but no provider request was made, so it is still infrastructure capacity.
const CAPACITY_DENIAL =
  /capacity broker denied [^\n]*budget exhausted|Not enough memory became available for this model\. Current engine work is still protected/;
const CONTEXT_OVERFLOW =
  /(?:On-device|The) model ran out of working memory|context overflow: [\d,]+ tokens|exceeds the available context size/;
const TOOL_ROSTER_LEAK_REASON =
  /\b(?:still had lookup tools|could not read the closed worker's tool roster)/;
const ENGINE_HUNG_REASON = /engine appears hung|no daemon activity for|image render wedged/;
/**
 * Hosted-provider overflow phrasings. The local `CONTEXT_OVERFLOW` shapes
 * never match these, so a generalist run that outgrew a cloud context window
 * (the `anthropic` SDK replays its whole transcript with no compaction)
 * booked as `model/timeout`. Same class as the local overflow: the box/model
 * cannot fit the work, or a craftbook over-feeds context.
 */
const CLOUD_CONTEXT_OVERFLOW =
  /prompt is too long|maximum context length|context_length_exceeded|input length and `?max_tokens`? exceed|exceeds the model's maximum context|request too large for the model/i;
/** The per-send compaction budget ran out: the model kept re-filling the window without progress. */
const COMPACTION_LOOP_HALT =
  /context compaction \d+ times without making progress|compactions exceeded the per-send budget/;
const COMPACT_FAILED = /COMPACT-END[^\n]*\bnope\b/;
const FORCE_FIT = /FORCE-FIT truncated=/;
const CLI_RESUME_FAILED = /could not resume|SessionResumeError|resume id not found/i;
const TASK_BUDGET_HARD = /\[task-budget\] \S+ HARD threshold/;
/** Read-shaped tools whose repeat aborts point at a stuck orientation loop, not a stuck write. */
const READ_TOOL_REPEAT_ABORT =
  /aborting — `(?:read_task_notes|get_task|read_file|read_files|list_artifacts|read_artifact|list_dir)`/;
const FANOUT_SKIPPED = /\[fanout\][^\n]*skipping fanout/;
const FANOUT_BARRIER_FAILED = /fanout barrier release failed/;
/** LLM compaction failing twice while force-fit carries the session is a degraded window, not a capable-model problem. */
const COMPACTION_DEGRADED_MIN_OCCURRENCES = 2;
const READ_TOOL_REPEAT_ABORT_MIN_OCCURRENCES = 3;
const NATIVE_ENGINE_CRASH_REASON = /native-engine-crash|on-device engine crashed/i;
const CUDA_INVALID_ARGUMENT = /CUDA error:\s*invalid (?:configuration )?argument/i;
const LLAMA_SIGABRT = /\[llama-server\][^\n]*(?:signal=SIGABRT|"signal":"SIGABRT")/i;
const STRUCTURED_CUDA_CRASH =
  /"expected":false[^\n]*"panicKind":"cuda-[^"]+"|"panicKind":"cuda-[^"]+"[^\n]*"expected":false/i;
const JINJA_TEMPLATE_500 = /Jinja Exception: Conversation roles must alternate/;
const VOORMAN_SCHEDULER_SKIP = /skip meester nudge — voorman is the Meester/;
/**
 * Every remaining task is a DRAFT awaiting activation. The scheduler is right
 * to hold off — a draft waits for a person — but an unattended eval has no
 * person, so nothing ever activates it and the run goes silent until a
 * watchdog fires. It then books as `chat-stalled`/`model`, which reads as a
 * capability failure when the model may well have done the right thing
 * (wild-caught on craftbook-practice-session: two follow-up drafts in
 * `piano-practice`, twenty skips, engine idled out).
 */
const DRAFT_ACTIVATION_SCHEDULER_SKIP =
  /skip meester nudge — only draft task\(s\) await activation/;
const PRE_PROVIDER_STALL_REASON = /pre-provider stall/i;
/**
 * The Linux gate-script sandbox could not start a script that needs both a
 * network-deny boundary and its RPC channel (sandbox/runner.ts). No model can
 * pass a gate that never runs: 17 author-gate-script trials booked as model
 * failures before this rule (2026-10-06 review).
 */
const SANDBOX_UNAVAILABLE = /denyNet requires an enforceable OS network boundary/;
/** A gate the runtime could not evaluate at all (unfilled placeholders, missing inputs). */
const GATE_UNEVALUABLE = /could not be evaluated — pausing without consuming an attempt/;
/** The same line with the task it names, as `[gate] <ref> step "<id>" could not…`. */
const GATE_UNEVALUABLE_REF =
  /\[gate\] (\S+) step "[^"\n]*" could not be evaluated — pausing without consuming an attempt/g;
/**
 * A step's onEnter script rejected its inputs before any model turn ran.
 * Early hooks prepare runtime-owned data (a connector corpus, batches), so
 * the cause is the fixture: pull-request-review-workflow paused 0.2s after
 * creation on a stale corpus format and booked as `model-default` (2026-10-10).
 * A later step's hook can instead merge what models wrote (pull-request-review's
 * `mergeCorpusCoverage` fails closed on a malformed shard), so a line marked
 * `after completed steps` is left to the model rules.
 */
const ONENTER_SCRIPT_FAILED = /step onEnter script failed[^\n]*/;
/** The task paused for help and nothing brought it back. */
const TASK_PAUSED_FOR_HELP = /\[tasks\] (\S+) paused for help \(/g;

/** Minimum repeats before a log signature counts as the cause: a single
 * Jinja 500 can be recovered from; a single scheduler skip is routine. */
const JINJA_MIN_OCCURRENCES = 3;
const VOORMAN_SKIP_MIN_OCCURRENCES = 10;
/** Same reasoning as the voorman skip: one is routine, ten is a deadlock. */
const DRAFT_ACTIVATION_SKIP_MIN_OCCURRENCES = 10;

/**
 * Return high-precision evidence that every currently in-flight turn is still
 * owned by service-side preparation and has never issued a provider request.
 * This is an infra/harness stall, not evidence about model capability.
 */
export function describePreProviderStall(
  sessions: readonly SessionTelemetry[] | null | undefined,
): string | null {
  const inflight = (sessions ?? []).filter((session) => session.inflight && session.currentTurn);
  if (inflight.length === 0) return null;
  if (inflight.some((session) => (session.currentTurn?.providerRequestsStarted ?? 0) > 0)) {
    return null;
  }
  const phases = [...new Set(inflight.map((session) => session.currentTurn?.phase ?? 'preparing'))];
  return `pre-provider stall in ${phases.join('/')} (${inflight.length} in-flight turn${inflight.length === 1 ? '' : 's'}, 0 provider requests started)`;
}

export function classifyTrial(input: ClassifyTrialInput): FailureClassification {
  if (input.success) {
    return { failureClass: 'pass', rule: 'pass' };
  }

  const reason = input.reason ?? '';

  if (input.failureMode === 'interrupted' || /interrupted \(SIG(INT|TERM)/.test(reason)) {
    return { failureClass: 'operator', rule: 'operator-interrupt', evidence: reason.slice(0, 140) };
  }

  const qualificationIssues = input.qualificationIssues?.filter(
    (issue) => !issue.startsWith('assisted diagnostic;'),
  );
  const qualificationReason = qualificationIssues?.length
    ? `Qualification failed: ${qualificationIssues.join('; ')}`
    : reason;
  if (
    /Qualification failed:/.test(qualificationReason) &&
    /API (?:provider returned \d+ incomplete response|stream ended without a terminal event)/.test(
      qualificationReason,
    )
  ) {
    return {
      failureClass: 'infra',
      rule: 'api-response-incomplete',
      evidence: qualificationReason.slice(0, 240),
    };
  }

  if (
    /Qualification (?:failed:|blocked evaluator|blocked provider|blocked an undeclared evaluator)/.test(
      qualificationReason,
    ) &&
    /(?:measurement|provenance|observation|telemetry|unobservable|not be observed|not observed|lifecycle evidence|undeclared evaluator|blocked evaluator|blocked provider|assisted diagnostic)/.test(
      qualificationReason,
    )
  ) {
    return {
      failureClass: 'grader',
      rule: 'qualification-evidence',
      evidence: qualificationReason.slice(0, 240),
    };
  }

  const ungraded = reason.match(GRADER_UNAVAILABLE_PATTERN);
  if (ungraded && ungraded.index !== undefined) {
    return {
      failureClass: 'grader',
      rule: 'grader-unavailable',
      evidence: excerpt(reason, 0, 240),
    };
  }

  const capacity = findInReasonOrLog(input, CAPACITY_DENIAL);
  if (capacity) {
    return { failureClass: 'infra', rule: 'capacity-denial', evidence: capacity };
  }

  const overflow = findInReasonOrLog(input, CONTEXT_OVERFLOW);
  if (overflow) {
    return { failureClass: 'infra', rule: 'context-overflow', evidence: overflow };
  }
  const cloudOverflow = findInReasonOrLog(input, CLOUD_CONTEXT_OVERFLOW);
  if (cloudOverflow) {
    return { failureClass: 'infra', rule: 'cloud-context-overflow', evidence: cloudOverflow };
  }

  const incidentText = input.nativeIncidentLog ?? '';
  const combinedCrashText = `${reason}\n${input.daemonLog ?? ''}\n${incidentText}`;
  const typedNativeCrash = NATIVE_ENGINE_CRASH_REASON.test(combinedCrashText);
  const structuredCudaCrash = STRUCTURED_CUDA_CRASH.test(combinedCrashText);
  const rawCudaAbort =
    CUDA_INVALID_ARGUMENT.test(combinedCrashText) && LLAMA_SIGABRT.test(combinedCrashText);
  if (
    input.failureMode === 'engine-crash' ||
    ((isStallish(input) || input.failureMode === 'crash') &&
      (typedNativeCrash || structuredCudaCrash || rawCudaAbort))
  ) {
    const match = combinedCrashText.match(
      /[^\n]*(?:native-engine-crash|on-device engine crashed|"panicKind":"cuda-[^"]+"|CUDA error:\s*invalid (?:configuration )?argument)[^\n]*/i,
    );
    return {
      failureClass: 'infra',
      rule:
        structuredCudaCrash || rawCudaAbort || CUDA_INVALID_ARGUMENT.test(combinedCrashText)
          ? 'cuda-engine-crash'
          : 'native-engine-crash',
      evidence: (match?.[0] ?? reason).slice(0, 240),
    };
  }
  if (input.failureMode === 'crash') {
    return { failureClass: 'infra', rule: 'daemon-crash', evidence: reason.slice(0, 140) };
  }
  if (input.failureMode === 'spawn-error') {
    return { failureClass: 'infra', rule: 'spawn-error', evidence: reason.slice(0, 140) };
  }
  if (input.failureMode === 'setup-timeout') {
    return { failureClass: 'infra', rule: 'setup-timeout', evidence: reason.slice(0, 140) };
  }
  // A scenario that withholds tools found them wired anyway: the treatment
  // never happened, so the trial says nothing about the model.
  if (TOOL_ROSTER_LEAK_REASON.test(reason)) {
    return { failureClass: 'infra', rule: 'tool-roster-leak', evidence: reason.slice(0, 140) };
  }
  const preProvider =
    (isStallish(input) && describePreProviderStall(input.sessionTelemetry)) ||
    (PRE_PROVIDER_STALL_REASON.test(reason) ? reason.slice(0, 240) : null);
  if (preProvider) {
    return {
      failureClass: 'infra',
      rule: 'pre-provider-stall',
      evidence: preProvider,
    };
  }
  if (input.failureMode === 'engine-hung' || ENGINE_HUNG_REASON.test(reason)) {
    return { failureClass: 'infra', rule: 'engine-hung', evidence: reason.slice(0, 140) };
  }

  const onEnterFailed = input.daemonLog ? findInReasonOrLog(input, ONENTER_SCRIPT_FAILED) : null;
  if (onEnterFailed && /\bpaused\b/.test(reason) && !/after completed steps/.test(onEnterFailed)) {
    return { failureClass: 'infra', rule: 'onenter-script-failed', evidence: onEnterFailed };
  }

  if (isStallish(input) && input.daemonLog) {
    const sandbox = findInReasonOrLog(input, SANDBOX_UNAVAILABLE);
    if (sandbox) {
      return { failureClass: 'infra', rule: 'sandbox-unavailable', evidence: sandbox };
    }
    const unevaluable = findInReasonOrLog(input, GATE_UNEVALUABLE);
    if (unevaluable) {
      // A recipe the model wrote in this trial is its own work product: an
      // unfilled `{{workPath}}` or a gate script typed against the wrong
      // parameter is an authoring failure. Gemma's export-generalize and
      // Qwen's author-gate-script both booked as infra this way (DGX Spark,
      // 2026-10-30).
      if (unevaluableGatesAllTrialAuthored(input)) {
        return { failureClass: 'model', rule: 'authored-gate-unevaluable', evidence: unevaluable };
      }
      return { failureClass: 'infra', rule: 'gate-unevaluable', evidence: unevaluable };
    }
    // A render that opened and never completed at kill time means the
    // trial died waiting on (or was killed holding) a native image job —
    // the June 1-2 GPU-arbiter-vs-watchdog class.
    const activity = parseDaemonActivityText(input.daemonLog);
    if (activity.imageGenerationActive) {
      return {
        failureClass: 'infra',
        rule: 'render-killed',
        evidence: 'generate_image started with no completion before the trial ended',
      };
    }
    const jinja = countInLog(input, JINJA_TEMPLATE_500);
    if (jinja >= JINJA_MIN_OCCURRENCES) {
      return {
        failureClass: 'infra',
        rule: 'chat-template-500',
        evidence: `${jinja}× "Conversation roles must alternate" 500s from llama-server`,
      };
    }
    const voorman = countInLog(input, VOORMAN_SCHEDULER_SKIP);
    if (voorman >= VOORMAN_SKIP_MIN_OCCURRENCES) {
      return {
        failureClass: 'infra',
        rule: 'scheduler-voorman-deadlock',
        evidence: `${voorman}× "[scheduler] skip meester nudge — voorman is the Meester" (project never driven)`,
      };
    }
    const draftSkips = countInLog(input, DRAFT_ACTIVATION_SCHEDULER_SKIP);
    if (draftSkips >= DRAFT_ACTIVATION_SKIP_MIN_OCCURRENCES) {
      return {
        failureClass: 'infra',
        rule: 'scheduler-draft-deadlock',
        evidence: `${draftSkips}× "[scheduler] skip meester nudge — only draft task(s) await activation" (nothing in an unattended trial can activate a draft)`,
      };
    }
    // Generalist-mode continuity failures (docs/generalist-mode.md). Infra
    // first: a fanout that never fanned out, a barrier that never released,
    // a CLI session that could not be resumed, or a context window kept alive
    // only by force-fit are runtime defects; a compaction loop, a hard budget
    // trip or a read-tool repeat storm are the model failing inside a working
    // runtime.
    const fanoutSkipped = findInReasonOrLog(input, FANOUT_SKIPPED);
    if (fanoutSkipped) {
      return { failureClass: 'infra', rule: 'fanout-skipped', evidence: fanoutSkipped };
    }
    const barrierFailed = findInReasonOrLog(input, FANOUT_BARRIER_FAILED);
    if (barrierFailed) {
      return { failureClass: 'infra', rule: 'fanout-barrier-stuck', evidence: barrierFailed };
    }
    const resumeFailed = findInReasonOrLog(input, CLI_RESUME_FAILED);
    if (resumeFailed) {
      return { failureClass: 'infra', rule: 'cli-resume-failed', evidence: resumeFailed };
    }
    const compactFailed = countInLog(input, COMPACT_FAILED);
    const forceFits = countInLog(input, FORCE_FIT);
    if (
      compactFailed >= COMPACTION_DEGRADED_MIN_OCCURRENCES &&
      forceFits >= COMPACTION_DEGRADED_MIN_OCCURRENCES
    ) {
      return {
        failureClass: 'infra',
        rule: 'compaction-degraded',
        evidence: `${compactFailed}× LLM compaction returned nothing and ${forceFits}× FORCE-FIT carried the window`,
      };
    }
    const loopHalt = findInReasonOrLog(input, COMPACTION_LOOP_HALT);
    if (loopHalt) {
      return { failureClass: 'model', rule: 'compaction-loop', evidence: loopHalt };
    }
    const budgetHard = findInReasonOrLog(input, TASK_BUDGET_HARD);
    if (budgetHard) {
      return { failureClass: 'model', rule: 'task-budget-hard-pause', evidence: budgetHard };
    }
    const readAborts = countInLog(input, READ_TOOL_REPEAT_ABORT);
    if (readAborts >= READ_TOOL_REPEAT_ABORT_MIN_OCCURRENCES) {
      return {
        failureClass: 'model',
        rule: 'tool-repeat-abort-storm',
        evidence: `${readAborts}× read-tool repeat aborts in one trial`,
      };
    }
    const paused = unrecoveredPause(input);
    if (paused) {
      return { failureClass: 'model', rule: 'task-paused-unrecovered', evidence: paused };
    }
  }

  return { failureClass: 'model', rule: 'model-default' };
}

/** Parse the dedicated JSONL reliability log. Malformed/expected rows are ignored. */
export function summarizeNativeEngineIncidents(
  jsonl: string | null | undefined,
): NativeEngineIncidentSummary | undefined {
  if (!jsonl) return undefined;
  const kinds: Record<string, number> = {};
  const incidentIds: string[] = [];
  const evidence: string[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.expected !== false || typeof row.incidentId !== 'string') continue;
      const kind = typeof row.panicKind === 'string' ? row.panicKind : 'unexpected-exit';
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      incidentIds.push(row.incidentId);
      const panicLine = typeof row.panicLine === 'string' ? row.panicLine : '';
      const signal = typeof row.signal === 'string' ? row.signal : '';
      evidence.push((panicLine || `${kind}${signal ? ` (${signal})` : ''}`).slice(0, 240));
    } catch {
      // One partial line must not hide later complete incidents.
    }
  }
  if (incidentIds.length === 0) return undefined;
  return { count: incidentIds.length, kinds, incidentIds, evidence };
}
