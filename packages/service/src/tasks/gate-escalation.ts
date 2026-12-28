/**
 * Gate-plateau escalation: pure helpers deciding WHEN a repair loop has
 * stopped moving and WHAT to say next. The eval synthesis's
 * top cross-model failure is the "last-criterion plateau" — a model gets
 * N−1 of N checks green, then rewrites 3-5 times without ever touching
 * the named defect, while each rejection is deduped into silence. The
 * ladder replaces that silence with strategy changes:
 *
 *   stage 0 — normal rejection (the gate's own verdict).
 *   stage 1 — targeted-edit directive: smallest edit on the named check;
 *             do NOT recreate the file. (Counters the under-editor's
 *             rewrite storm and the frozen resubmitter equally.)
 *   stage 2 — full-rewrite directive: targeted edits aren't landing,
 *             replace the deliverable whole. Deliberately worded to trip
 *             the llama-cpp immediate-write turn mode (write_file-only
 *             surface, low temp, thinking off).
 *   stage 3 — stop: pause with the full attempt trail as diagnosis.
 *
 * The plateau signature hashes failing-check IDENTITY (GateCheckOutcome
 * labels) plus any outstanding-item count those checks report, not prose
 * and not content bytes: byte churn with an unmoved failure set IS the
 * plateau (the eval harness's retryLoopSniffKey lesson), while clearing a
 * check — or covering more of what a counting check still wants — changes
 * the signature and resets the ladder. The count matters because some
 * craftbooks are DESIGNED to fail a gate repeatedly (bounded batch loops
 * over a corpus too large for one context); identity alone cannot tell
 * those from a stall, and calling them a stall pushes the assignee toward
 * the smallest edit that clears the check rather than the work.
 * Kill-switch: GEZEL_DISABLE_GATE_ESCALATION=1 restores the legacy
 * quiet-damper behavior.
 */

import { createHash } from 'node:crypto';
import type { GateAttemptRecord } from '@bendyline/gezel';
import type { GateCheckOutcome } from './gate-eval.js';

export type EscalationStage = 0 | 1 | 2 | 3;

/** Trail cap — matches the schema comment on `gateAttemptHistory`. */
export const GATE_ATTEMPT_TRAIL_CAP = 8;

export function escalationDisabled(): boolean {
  return process.env.GEZEL_DISABLE_GATE_ESCALATION === '1';
}

/**
 * Outstanding items summed across the failing checks that count in items
 * at all ({@link GateCheckOutcome.remaining}). `undefined` when no failing
 * check reports one, which is every gate that isn't a coverage loop.
 *
 * A sum is lossy across several counting checks — A 10→5 while B 5→10
 * holds the total at 15 and reads as no progress. That direction is the
 * safe one: it under-reports progress and leaves the ladder as it is
 * today, rather than resetting the plateau on a check that regressed.
 */
export function gateRemaining(
  checkResults: readonly GateCheckOutcome[] | undefined,
): number | undefined {
  let total: number | undefined;
  for (const check of checkResults ?? []) {
    if (check.ok || check.remaining === undefined) continue;
    total = (total ?? 0) + check.remaining;
  }
  return total;
}

/**
 * Hash of the failing-check identity set, plus the outstanding-item count
 * when the failing checks report one. Sorted so check order never
 * matters; `script:<name>` entries cover script-gate rejects (which
 * carry no failing declarative checks).
 *
 * The count is in the hash because identity alone cannot tell a stall
 * from a bounded batch loop: a craftbook that reviews a 68-file PR 25 at
 * a time fails the SAME coverage check every pass while genuinely
 * converging, so the ladder read attempt 2 (25→50 files) as a plateau
 * and fired the stage-1 targeted-edit directive at a reviewer that was
 * working correctly. Falling count = the failure moved, ladder resets;
 * a count frozen across attempts still climbs, which is the real stall.
 * Checks that report no count behave exactly as before.
 */
export function gateFailureSignature(
  checkResults: readonly GateCheckOutcome[] | undefined,
  runs: readonly { scriptName: string; decision?: string; error?: string }[],
): string {
  const labels = (checkResults ?? []).filter((c) => !c.ok).map((c) => c.label);
  for (const run of runs) {
    if (run.decision === 'reject' || run.error) labels.push(`script:${run.scriptName}`);
  }
  const remaining = gateRemaining(checkResults);
  const canonical = [...labels].sort().join('\n');
  const withProgress = remaining === undefined ? canonical : `${canonical}\nremaining:${remaining}`;
  return createHash('sha256').update(withProgress).digest('hex').slice(0, 16);
}

/**
 * Trailing run length of `currentSignature` (including the attempt being
 * scored, which is NOT yet in the trail): 1 + consecutive matching
 * entries from the trail's tail. A signature change anywhere breaks the
 * run — the ladder resets the moment real progress shows.
 */
export function plateauScore(
  trail: readonly GateAttemptRecord[] | undefined,
  currentSignature: string,
): number {
  let score = 1;
  for (let i = (trail?.length ?? 0) - 1; i >= 0; i--) {
    if (trail![i]!.signatureHash !== currentSignature) break;
    score += 1;
  }
  return score;
}

/**
 * A review gate: its rejections send the task to another step (`onReject`
 * or a check's `goto` names the step that made the work). The gated file
 * is the reviewer's verdict, and a FAIL in it is the review doing its job,
 * so the edit and rewrite stages must never fire there: on week-plan
 * (qwen3.8-27b, 2026-10-22) they told whoever read the notes to rewrite
 * verdict.md until "contains FAIL" cleared, while each review pass was
 * finding a different, real gap in the report. The pause at stage 3 stays:
 * it is the bound a review loop promises ("a review that keeps failing
 * pauses the task"), because a loop back to an earlier step starts the
 * gate's attempt count again.
 */
export function routesRejectionAway(
  stepId: string,
  loopTarget: string | undefined,
): loopTarget is string {
  return loopTarget !== undefined && loopTarget !== stepId;
}

export function stageForPlateau(score: number): EscalationStage {
  if (score >= 4) return 3;
  if (score === 3) return 2;
  if (score === 2) return 1;
  return 0;
}

/** Append with the rolling cap. Returns a new array; input untouched. */
export function appendGateAttempt(
  trail: readonly GateAttemptRecord[] | undefined,
  entry: GateAttemptRecord,
): GateAttemptRecord[] {
  const next = [...(trail ?? []), entry];
  return next.length > GATE_ATTEMPT_TRAIL_CAP ? next.slice(-GATE_ATTEMPT_TRAIL_CAP) : next;
}

/**
 * Which tree the deliverable lives in — decides which write tool the
 * stage directives name. A directive that demands `write_file` for a
 * drawer deliverable (or on a surface that has no workspace write tools
 * at all) sends the model chasing a tool it does not have; the molen
 * dependency-audit night shift burned its whole gate budget exactly
 * that way. Default 'workspace' keeps legacy call sites byte-stable.
 *
 * `'note'` is the fileless case: the gate judges the TASK RECORD, so
 * there is no deliverable on disk to claim exists or to patch. Pull
 * Request Review's `scope` gate is one (`checkTaskNoteContains`), and it
 * rendered as "The file the deliverable EXISTS … use replace_in_file" —
 * broken grammar, an unprovable existence claim, and a tool that had
 * been stripped from the roster because workspace writes were off.
 */
export type DeliverableSurface = 'workspace' | 'artifact' | 'note' | 'evidence' | 'script';

/**
 * Classify a step's deliverable surface from what its gate actually
 * reads. What FAILED wins when the caller knows it; otherwise an
 * explicit `advanceWhen` deliverable, then the gate's own checks, and a
 * gate that names no file anywhere while carrying scripts has an opaque
 * repair target. A script may read artifacts, notes, or external state.
 *
 * `failedChecks` matters because a step can carry a declarative
 * deliverable AND a script that judges something else. Pull Request
 * Review's `scope` gate does: its `advanceWhen` batch file passes every
 * time (the runtime writes it onEnter, the prompt forbids touching it)
 * while `checkTaskNoteContains` is the only thing rejecting. Classifying
 * from `advanceWhen` there aimed both stage directives at the one file
 * the step forbids rewriting. When every failing check is a script the
 * declarative deliverable is passing, so it is not what needs repair —
 * and since a script's inputs are opaque to us, its own rejection must
 * identify what to repair. Assuming it judges a task note is equally wrong
 * for a custom script that validates the contents of an output artifact.
 *
 * The artifact verdict requires EVERY file-naming check to be drawer-
 * flagged: a mixed gate still needs workspace wording, because the
 * failure the model must repair may well be the workspace half.
 */
export function deliverableSurface(opts: {
  advanceWhen?: { file?: string; artifact?: boolean } | undefined;
  checks?: ReadonlyArray<Record<string, unknown>> | undefined;
  scripts?: ReadonlyArray<unknown> | undefined;
  failedChecks?: readonly string[] | undefined;
}): DeliverableSurface {
  const failed = opts.failedChecks ?? [];
  if (failed.length > 0 && failed.every((label) => label.startsWith('script:'))) return 'script';
  if (
    failed.length > 0 &&
    failed.every((label) => /^(?:corpusReadEvidence|artifactReadEvidence) /.test(label))
  ) {
    return 'evidence';
  }
  if (opts.advanceWhen?.file) return opts.advanceWhen.artifact ? 'artifact' : 'workspace';
  const fileChecks = (opts.checks ?? []).filter(
    (check) =>
      typeof check.file === 'string' ||
      Array.isArray(check.files) ||
      typeof check.dir === 'string' ||
      Array.isArray(check.ext),
  );
  if (fileChecks.length > 0) {
    return fileChecks.every((check) => check.artifact === true) ? 'artifact' : 'workspace';
  }
  if ((opts.scripts?.length ?? 0) > 0) return 'script';
  return 'workspace';
}

/**
 * Stage 0, converging — the rejection a bounded batch loop is SUPPOSED to
 * get. Prefixed to the gate's own verdict when the outstanding-item count
 * fell against the same failing checks, so the assignee reads "keep going"
 * rather than inferring a stall from bullets it saw last attempt too. The
 * surrounding note still says "Gate — not yet met (attempt N/M)", which on
 * its own reads as failure to a mid-tier local model.
 *
 * Deliberately carries no marker any provider turn-mode keys on: this turn
 * wants the assignee to continue its normal procedure, not to be clamped
 * to a write-only surface the way GATE_TARGETED_EDIT and GATE_FULL_REWRITE
 * clamp theirs.
 */
export function buildProgressPreamble(opts: {
  previousRemaining: number;
  remaining: number;
}): string {
  const cleared = opts.previousRemaining - opts.remaining;
  return `Progress: ${cleared} more item(s) covered since your last attempt — ${opts.remaining} still outstanding. This rejection is the expected loop, not a stall: keep working the same way and do NOT restart, re-plan, or redo what already passed. Continue with the next batch of outstanding items below.`;
}

/**
 * Stage 1 — smallest-targeted-edit directive. Ports the eval harness's
 * state-aware pre-trigger wording ("your file EXISTS but fails the
 * check; do NOT recreate it"). The GATE_TARGETED_EDIT marker MUST trip
 * the llama-cpp `isGateSurgicalEditTurn` mode (low-temp, patch-only
 * tool surface) and MUST NOT contain any immediate-write trigger phrase
 * or scenario-check header — this stage wants a surgical edit, not a
 * whole-file rewrite (both directions pinned by unit tests). An artifact is
 * edited with `replace_in_artifact` when the step offers it (`artifactEdit`),
 * and otherwise saved back whole; the note surface has no file at all, so it
 * neither claims existence nor names a file tool.
 */
export function buildStageOneNudge(opts: {
  file?: string;
  failingBullets: string;
  frozen: boolean;
  surface?: DeliverableSurface;
  /** The step can change part of a saved artifact; see `stepEditsArtifacts`. */
  artifactEdit?: boolean;
}): string {
  const artifact = opts.surface === 'artifact';
  const note = opts.surface === 'note';
  if (opts.surface === 'script') {
    return `GATE_SCRIPT_REPAIR: The gate script still rejects the result. Use its current findings below and the step instructions to identify the actual repair target and the appropriate allowed tools. A script can check an artifact, a task note, or other state; do not assume which one it reads. Preserve work that already passes and repair the named defects before advancing again. If a finding is unclear or impossible, report that specific blocker rather than modifying unrelated files or notes.\n\n${opts.failingBullets}`;
  }
  if (opts.surface === 'evidence') {
    return `GATE_EVIDENCE_REQUIRED: Use the available artifact-reading tools to perform the missing reads named below. This gate measures delivered tool results; writing, editing, or merely claiming completion cannot satisfy it. Cover every named record and line range, then follow the step's completion procedure.\n\n${opts.failingBullets}`;
  }
  const fileRef = opts.file ? `\`${opts.file}\`` : 'the deliverable';
  const missing =
    !note && !!opts.file && deliverableMissingInVerdict(opts.file, opts.failingBullets);
  if (missing) {
    const drawer = artifact ? 'artifacts drawer' : 'workspace';
    const create = artifact
      ? 'Create it now: save the complete content with write_artifact at exactly that path. A file saved with write_file lands in the workspace, which this gate does not read.'
      : 'Create it now with write_file at exactly that path in the workspace, not the artifacts drawer.';
    return `GATE_TARGETED_EDIT: Continue. The deliverable still does not exist — reading, planning and narrating do not create it. The ${artifact ? 'artifact' : 'file'} ${fileRef} does NOT exist yet: the gate found nothing at that path in the ${drawer}, and fails exactly these checks:

${opts.failingBullets}

${create} Do NOT reply that it already exists.`;
  }
  const opener = note
    ? opts.frozen
      ? 'Continue. You wrote the SAME note again and the gate rejected it for the same reason — reposting unchanged content cannot pass.'
      : 'Continue. Your last attempt did not move the gate — the same checks fail after each attempt.'
    : opts.frozen
      ? 'Continue. You resubmitted the SAME deliverable and the gate rejected it again for the same reasons — resubmitting unchanged content cannot pass.'
      : 'Continue. Your last edits did not move the gate — the same checks fail after each attempt.';
  const fix = note
    ? 'Fix the FIRST failure above by recording it on the task itself — write_task_note for a required note, or whichever task tool the failure names. Do NOT edit workspace files, do NOT re-read everything, and do NOT reply that you already finished. If you are confident the note already satisfies the check, say so plainly and stop: escalate to the task owner rather than reshaping the note to match the checker.'
    : artifact
      ? `Fix the FIRST failure above with the smallest change — read the artifact with read_artifact, ${opts.artifactEdit ? 'then change only the section the check names with replace_in_artifact, and leave the rest of the file as it is' : 'correct only the section the check names, and save it back with write_artifact'}. Do NOT switch to a different file, do NOT re-read everything, and do NOT reply that you already finished.`
      : 'Fix the FIRST failure above with the smallest targeted edit — use replace_in_file on the exact section the check names. Do NOT recreate the file, do NOT re-read everything, and do NOT reply that you already finished.';
  // A note gate has no artifact on disk, so the existence claim the file
  // and drawer surfaces open with would be a fabrication.
  const subject = note
    ? 'This gate reads the task record, not a file, and it still fails exactly these checks:'
    : `The ${artifact ? 'artifact' : 'file'} ${fileRef} EXISTS but fails exactly these checks:`;
  return `GATE_TARGETED_EDIT: ${opener} ${subject}

${opts.failingBullets}

${fix}`;
}

/**
 * Whether the verdict says the deliverable is absent rather than present
 * and failing. The stage-one wording opens with "EXISTS but fails", and on
 * codemod-sweep (2026-09-18) that sentence sat directly above three bullets
 * reading "tasks/1/sites.md not found": the model concluded the gate was
 * stale, kept re-reading a same-named workspace file, and never wrote the
 * artifact.
 */
export function deliverableMissingInVerdict(file: string, failingBullets: string): boolean {
  return failingBullets.includes(`${file} not found`);
}

/**
 * First-rejection drawer hint. The raw verdict says "not found — write the
 * deliverable before advancing" and nothing about WHERE; on invoice-run
 * (2026-09-18) the model answered a missing `tasks/1/scope.md` by reading
 * that path five times with the workspace tool. Stage one and two carry
 * their own wording; this covers the very first verdict.
 */
export function withMissingDeliverableHint(
  verdict: string,
  file: string | undefined,
  surface: DeliverableSurface | undefined,
): string {
  if (!file || (surface !== 'artifact' && surface !== 'workspace')) return verdict;
  if (!deliverableMissingInVerdict(file, verdict)) return verdict;
  const hint =
    surface === 'artifact'
      ? `\`${file}\` does not exist yet. It lives in the artifacts drawer: create it with write_artifact at exactly that path — a write_file lands in the workspace, which this gate does not read, and reading the path cannot create it.`
      : `\`${file}\` does not exist yet. Create it with write_file at exactly that path in the workspace (not the artifacts drawer); reading the path cannot create it.`;
  return `${verdict}\n\n${hint}`;
}

/**
 * Stage 2 — complete-rewrite directive. The workspace wording embeds two
 * verified llama-cpp immediate-write trigger phrases ("Do not end your
 * turn until `write_file`", "write_file({ path:") plus the
 * GATE_FULL_REWRITE marker (the eval TICTACTOE_FULL_REWRITE convention)
 * so the provider clamps the turn to a write_file-only surface with
 * thinking off. The artifact wording deliberately avoids both trigger
 * phrases — a write_file-only clamp on a drawer deliverable would strand
 * the turn — and names `write_artifact` instead.
 */
export function buildStageTwoNudge(opts: {
  file: string;
  failingBullets: string;
  repeats: number;
  surface?: DeliverableSurface;
}): string {
  const tool = opts.surface === 'artifact' ? 'write_artifact' : 'write_file';
  return `GATE_FULL_REWRITE: targeted edits have not cleared the gate after ${opts.repeats} attempts — replace the deliverable whole. Do not end your turn until \`${tool}\` has rewritten \`${opts.file}\` as one complete corrected version fixing every failure below:

${opts.failingBullets}

Call ${tool}({ path: "${opts.file}", content: <the complete corrected file> }) as your next tool call. No planning prose, no reads first, no partial appends.`;
}

/**
 * The converging-loop pause. Distinct from the plateau diagnosis because
 * the failure is the opposite one: every pass DID move the gate, just not
 * fast enough to be worth more sessions. Handing the resumer a "failed the
 * same checks N times without progress" note here would send them hunting
 * a defect in a deliverable that is steadily getting more correct, when
 * the actual lever is the batch size (or finishing the tail by hand).
 */
export function buildProgressExhaustionNote(opts: {
  stepName: string;
  stepId: string;
  passes: number;
  remaining: number;
  lastMessage: string;
}): string {
  return `# Gate progress budget spent — paused for help

Step "${opts.stepName}" (${opts.stepId}) advanced on all ${opts.passes} of its passes — the gate was never stalled — but ${opts.remaining} item(s) are still outstanding, so it would need many more sessions to finish at this rate.

Latest verdict:

${opts.lastMessage}

This is a throughput problem, not a stuck assignee. Raise the per-pass batch size in the step procedure, split the work across more steps, cover the remaining items by hand, or accept the partial coverage — then set the task active again.`;
}

/**
 * Stage 3 — the pause-for-help diagnosis. Carries the whole trail so
 * whoever resumes (the user, or a stronger model) starts with the
 * investigation already done instead of a bare "paused" status.
 */
export function buildPlateauDiagnosisNote(opts: {
  stepName: string;
  stepId: string;
  trail: readonly GateAttemptRecord[];
  lastMessage: string;
}): string {
  const trailLines = opts.trail
    .map((t) => {
      const time = t.at.slice(11, 16);
      const checks =
        t.failedChecks && t.failedChecks.length > 0 ? t.failedChecks.join(', ') : 'gate rejected';
      return `- attempt ${t.attempt} (${time}Z): failed ${checks}${t.frozen ? ' — content unchanged (frozen resubmit)' : ''}`;
    })
    .join('\n');
  return `# Gate plateau — paused for help

Step "${opts.stepName}" (${opts.stepId}) failed the same gate checks ${opts.trail.length} attempts in a row without progress:

${trailLines}

Last verdict:

${opts.lastMessage}

Re-assign the step, adjust the step or its gate, or fix the file by hand — then set the task active again.`;
}
