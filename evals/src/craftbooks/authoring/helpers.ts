import {
  type Craftbook,
  type CraftbookStep,
  type CraftbookSummary,
  type GateScriptRef,
  type Task,
  normalizeStepGate,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client/node';
import { postSniffFeedback } from '../../sniff-feedback.ts';
import {
  type TaskStepRoute,
  activeStepWithoutOwner,
  taskStepRouteFor,
} from '../../task-step-routing.ts';
import type { EvalContext, SuccessCheckResult } from '../../types.ts';
import { findProjectIdByName, taskProgressFingerprint } from '../shared.ts';

/**
 * Shared plumbing for the craftbook AUTHORING scenarios (the format A/B
 * matrix — see [bin/ab-craftbook-format.ts](../../bin/ab-craftbook-format.ts)).
 * These scenarios grade whether a model can author / repair / select a
 * craftbook, so the graders here read the craftbook catalog and the task
 * graph rather than sniffing one artifact. Everything workspace-shaped is
 * reused from [shared.ts](../shared.ts) and [gates.ts](../gates.ts).
 *
 * IMPORTANT: scenario prompts must stay format-blind — they never name the
 * craftbook document codec. The A/B lever is `GEZEL_CRAFTBOOK_DOC_FORMAT`
 * on the trial daemon, threaded via `TrialOptions.craftbookDocFormat`.
 */

/**
 * The anti-detour rule every authoring scenario pins into the project
 * about AND its kickoff message. The first smoke trial showed why: the
 * meester created a fresh project for "the craftbook work", stranding the
 * seeded fixture (and the grader) in the original project — the model
 * then authored a perfectly good book the eval couldn't credit.
 */
export const AUTHORING_PROJECT_PIN =
  'Do ALL work inside THIS project — never create another project for this job (do not call start_project). ' +
  "The seeded input files and the graded outputs live in THIS project's workspace; work done in any other project is invisible to the evaluation.";

/**
 * Steer the model onto the craftbook tool surface. The first matrix trial
 * showed the failure this prevents: the meester delegated the whole job as
 * ad-hoc file work (`delegate_builder` → bare `write_file`s) and never
 * touched a craftbook tool, so no reusable recipe ever existed. The A/B
 * measures whether a model can EMIT/EDIT the craftbook document — tool
 * discovery is not the variable under test, so the prompt names the
 * surface. Deliberately format-blind: tool names only, never the codec.
 */
export const AUTHORING_TOOL_STEER =
  'The deliverable of the authoring part is the CRAFTBOOK ITSELF, and you must author it YOURSELF, in this chat, ' +
  'BEFORE any delegation. You HAVE the two tools this needs: craftbook_read and craftbook_write. ' +
  'First call craftbook_read on any existing book with the full-document format to see the document shape, then save ' +
  'your new book in one call with craftbook_write (create: true, content: the full document). If craftbook_write ' +
  'reports validation problems, fix them and call it again with the corrected FULL document. ' +
  'Do NOT delegate the authoring to another gezel and do NOT have anyone write the output files by hand first — ' +
  'files written without a saved reusable craftbook do not count. Only after craftbook_write succeeds should you ' +
  'invoke the book (invoke_craftbook) and let the crew execute its steps. ' +
  'Work autonomously: never stop to ask which approach to take — author the book now.';

/**
 * About-prose for the dedicated authoring worker. The meester persona is
 * structurally wrong for the authoring scenarios: its role summary says
 * "does not build directly" and its prelude is delegation-heavy, so on a
 * 27B it confabulated "craftbook_read/craftbook_write are not in my
 * toolset" THREE runs in a row — with both tools verifiably present in
 * its post-cap tool list. A worker whose whole persona IS craftbook
 * authorship removes that friction; the A/B measures document emission,
 * not persona wrangling. Role 'Crew Lead' (the voorman) keeps the craftbooks toolset
 * group + a generous cap on medium tiers.
 */
const AUTHORING_WORKER_ABOUT = [
  'You are the recipe smith of this workshop: you author and maintain reusable craftbooks',
  '(step-by-step recipes with gated deliverables) and then run them.',
  'Your working loop: read an existing book with craftbook_read (full-document format) to see',
  'the document shape; author or edit a book and save it in ONE call with craftbook_write',
  '(create: true for a new book, content: the FULL document); if craftbook_write reports',
  'validation problems, fix them and resend the corrected full document; then invoke the book',
  'with invoke_craftbook and drive the resulting task to completion.',
  'You do the authoring YOURSELF — never delegate the authoring, never stop to ask which',
  'approach to take, and never substitute ad-hoc file writing for saving the craftbook.',
].join(' ');

const AUTHORING_WORKER_DESCRIPTION = 'Authors and runs reusable craftbooks.';

/**
 * Find-or-create the dedicated authoring worker and return its gezel id.
 * Looks first: `createGezel` takes a repeated name and suffixes the id, so
 * edit-midtask's two calls made `reza` own the seeded task and `reza-2` get
 * the kickoff, two actors on one task in every trial of 2026-12-23.
 */
export async function ensureAuthoringWorker(ctx: EvalContext, name: string): Promise<string> {
  const listed = await ctx.client
    .listGezels()
    .then((res) => res.gezels)
    .catch(() => []);
  const worker = listed.find(
    (gezel) => gezel.name === name && gezel.description === AUTHORING_WORKER_DESCRIPTION,
  );
  if (worker) {
    ctx.log(`[authoring:setup] reusing authoring worker "${name}" id=${worker.id}`);
    return worker.id;
  }
  try {
    const created = await ctx.client.createGezel({
      name,
      role: 'Crew Lead',
      description: AUTHORING_WORKER_DESCRIPTION,
      about: AUTHORING_WORKER_ABOUT,
    });
    ctx.log(`[authoring:setup] created authoring worker "${name}" id=${created.id}`);
    return created.id;
  } catch (err) {
    const { gezels } = await ctx.client.listGezels();
    const existing = gezels.find((gezel) => gezel.name === name);
    if (!existing) throw err;
    ctx.log(`[authoring:setup] reusing authoring worker "${name}" id=${existing.id}`);
    return existing.id;
  }
}

/** Per-trial state key: the worker the kickoff went to. */
const KICKOFF_WORKER = 'authoring-kickoff-worker';

/** Send the scenario kickoff directly to the authoring worker, scoped to the project. */
export async function sendWorkerKickoff(
  ctx: EvalContext,
  workerId: string,
  projectId: string,
  message: string,
): Promise<void> {
  await ctx.client.sendChatMessage(workerId, { message, projectId });
  ctx.state?.set(KICKOFF_WORKER, workerId);
  ctx.log(`[authoring:setup] sent kickoff to worker ${workerId} in project ${projectId}`);
}

/** The worker this trial's kickoff went to, when the runner keeps per-trial state. */
export function kickoffWorkerId(ctx: EvalContext): string | undefined {
  const id = ctx.state?.get(KICKOFF_WORKER);
  return typeof id === 'string' ? id : undefined;
}

/** Find-or-create the scenario project and return its id. */
export async function ensureAuthoringProject(
  ctx: EvalContext,
  opts: { name: string; about: string; missionObjectives: string },
): Promise<string> {
  const existing = await findProjectIdByName(ctx.client, opts.name);
  if (existing) {
    ctx.log(`[authoring:setup] reusing project "${opts.name}" id=${existing}`);
    return existing;
  }
  const created = await ctx.client.createProject({
    name: opts.name,
    about: `${opts.about}\n\n### Eval harness rules\n${AUTHORING_PROJECT_PIN}`,
    missionObjectives: `${opts.missionObjectives}\n${AUTHORING_PROJECT_PIN}`,
  });
  ctx.log(`[authoring:setup] created project "${opts.name}" id=${created.id}`);
  return created.id;
}

/**
 * Send the scenario kickoff to the Meester scoped to the scenario
 * project. Authoring scenarios use `skipInitialPrompt: true` because the
 * runner's default kickoff lands in the `default` project — the authored
 * book + task graph must live in the seeded project the grader watches.
 */
export async function sendMeesterKickoff(
  ctx: EvalContext,
  projectId: string,
  message: string,
): Promise<void> {
  await ctx.client.sendChatMessage(ctx.meesterId, { message, projectId });
  ctx.log(`[authoring:setup] sent kickoff to meester in project ${projectId}`);
}

/**
 * Model-authored (non-bundled) craftbooks visible to the project: local
 * books plus project-scoped books. Trial daemons boot with a fresh
 * GEZEL_HOME, so any non-bundled book was authored during this trial.
 */
export async function authoredCraftbookSummaries(
  client: GezelClient,
  projectId: string,
): Promise<CraftbookSummary[]> {
  const { craftbooks } = await client.listCraftbooks({ source: 'all', projectId });
  return craftbooks.filter((cb) => cb.source !== 'bundled');
}

/**
 * Best model-authored craftbook for the scenario: prefers a `nameHint`
 * match (id or name), then the highest step count. Returns `null` when no
 * authored book with at least `minSteps` steps exists yet.
 */
export async function findAuthoredCraftbook(
  client: GezelClient,
  opts: { projectId: string; minSteps: number; nameHint?: RegExp },
): Promise<Craftbook | null> {
  return (await findAuthoredCraftbooks(client, opts))[0] ?? null;
}

/** All eligible recipes, so a grader can evaluate actual task/output lineage
 * rather than treating the longest unused draft as the requested result. */
export async function findAuthoredCraftbooks(
  client: GezelClient,
  opts: { projectId: string; minSteps: number; nameHint?: RegExp },
): Promise<Craftbook[]> {
  const summaries = await authoredCraftbookSummaries(client, opts.projectId);
  const eligible = summaries.filter((cb) => cb.stepCount >= opts.minSteps);
  const hintScore = (cb: CraftbookSummary): number =>
    opts.nameHint && (opts.nameHint.test(cb.id) || opts.nameHint.test(cb.name)) ? 1 : 0;
  eligible.sort((a, b) => hintScore(b) - hintScore(a) || b.stepCount - a.stepCount);
  return Promise.all(
    eligible.map(async (summary) => {
      const { craftbook } = await client.getCraftbook(summary.id, {
        source: summary.source === 'bundled' ? undefined : summary.source,
        projectId: opts.projectId,
      });
      return craftbook;
    }),
  );
}

/** A task sourced from (or embedding) the given craftbook id. */
export function taskReferencesCraftbook(task: Task, craftbookId: string): boolean {
  if (task.craftbook.id === craftbookId) return true;
  return (task.sourceCraftbookIds ?? []).some((source) => source.catalogId === craftbookId);
}

export async function findTaskForCraftbook(
  client: GezelClient,
  projectId: string,
  craftbookId: string,
): Promise<Task | null> {
  const { tasks } = await client.listProjectTasks(projectId);
  const matching = tasks.filter((task) => taskReferencesCraftbook(task, craftbookId));
  return matching.find((task) => task.status === 'complete') ?? matching[0] ?? null;
}

/**
 * Grader resilience against the new-project detour: find the task sourced
 * from `craftbookId` in ANY project, preferring `preferredProjectId`.
 * Returns the task plus the project it actually lives in, so callers
 * grade THAT project's workspace. The prompt-side pin makes the detour
 * rare; this makes it non-fatal — real authored work still gets credit.
 */
export async function findTaskForCraftbookAnywhere(
  client: GezelClient,
  preferredProjectId: string,
  craftbookId: string,
): Promise<{ task: Task; projectId: string } | null> {
  const preferred = await findTaskForCraftbook(client, preferredProjectId, craftbookId);
  if (preferred) return { task: preferred, projectId: preferredProjectId };
  const { projects } = await client.listProjects();
  for (const project of projects) {
    if (project.id === preferredProjectId) continue;
    const task = await findTaskForCraftbook(client, project.id, craftbookId).catch(() => null);
    if (task) return { task, projectId: project.id };
  }
  return null;
}

/** Gated = the runtime can hold the step: a gate or an advanceWhen. */
export function isStepGated(step: Pick<CraftbookStep, 'gate' | 'advanceWhen'>): boolean {
  return step.gate !== undefined || step.advanceWhen !== undefined;
}

/** Ids of non-terminal (build) steps with neither a gate nor an advanceWhen. */
export function ungatedBuildStepIds(
  steps: ReadonlyArray<Pick<CraftbookStep, 'id' | 'terminal' | 'gate' | 'advanceWhen'>>,
): string[] {
  return steps.filter((step) => !step.terminal && !isStepGated(step)).map((step) => step.id);
}

/** `scope: 'craftbook'` script refs on a step's gate (normalized across gate generations). */
export function craftbookGateScriptRefs(step: Pick<CraftbookStep, 'gate'>): GateScriptRef[] {
  if (!step.gate) return [];
  return normalizeStepGate(step.gate).scripts.filter((ref) => ref.scope === 'craftbook');
}

/**
 * Anti-stub floor for custom inline gate scripts. A bare always-approve
 * (`gezel.output(gateResult(true))` and nothing else) must not pass:
 * require real length, an import from `@bendyline/gezel-sdk/checks`, and
 * the `gezel.output(gateResult(...))` stamp the runtime contract demands.
 */
export function checkGateScriptSubstance(
  source: string | undefined,
): { ok: true } | { ok: false; reason: string } {
  const text = (source ?? '').trim();
  if (text.length < 200) {
    return {
      ok: false,
      reason: `gate script source is ${text.length} chars — too short to be a real check (a bare always-approve stub does not count); import from @bendyline/gezel-sdk/checks and verify the deliverable`,
    };
  }
  if (!/["']@bendyline\/gezel-sdk\/checks["']/.test(text)) {
    return {
      ok: false,
      reason:
        'gate script does not import from "@bendyline/gezel-sdk/checks" — use the checks helpers to verify the deliverable instead of approving unconditionally',
    };
  }
  if (/from\s+["'](?:node:)?fs(?:\/promises)?["']/.test(text)) {
    return {
      ok: false,
      reason:
        'gate script imports raw fs — it runs in an isolated scratch dir and can never see the workspace deliverable (reads ENOENT forever); use gezel.fs or workspaceFromGezel(gezel) instead',
    };
  }
  if (!/\bgateResult\s*\(/.test(text)) {
    return {
      ok: false,
      reason:
        'gate script never calls gateResult(...) — the gate contract requires stamping a structured result',
    };
  }
  if (!/\bgezel\.output\s*\(/.test(text)) {
    return {
      ok: false,
      reason:
        'gate script never calls gezel.output(...) — the runtime reads the gate decision from the script output stamp',
    };
  }
  return { ok: true };
}

/** Parse a JSON deliverable and require a non-empty array of objects. */
export function parseJsonRecords(
  text: string | null,
  path: string,
  minRecords: number,
): { ok: true; records: Array<Record<string, unknown>> } | { ok: false; reason: string } {
  if (text === null) return { ok: false, reason: `${path} does not exist yet` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `${path} is not valid JSON: ${msg.slice(0, 160)}` };
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      reason: `${path} must be a top-level array of records, got ${typeof parsed}`,
    };
  }
  if (parsed.length < minRecords) {
    return {
      ok: false,
      reason: `${path} has ${parsed.length} records; expected at least ${minRecords}`,
    };
  }
  for (const [index, record] of parsed.entries()) {
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      return { ok: false, reason: `${path} record ${index} is not an object` };
    }
  }
  return { ok: true, records: parsed as Array<Record<string, unknown>> };
}

/** Parse a JSON deliverable and require any object or array payload. */
export function parseJsonValue(
  text: string | null,
  path: string,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (text === null) return { ok: false, reason: `${path} does not exist yet` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `${path} is not valid JSON: ${msg.slice(0, 160)}` };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, reason: `${path} must contain a structured (object or array) payload` };
  }
  return { ok: true, value: parsed };
}

export interface AuthoringPollArgs {
  /** Pin launch/catalog repairs to a coordinator, not a task worker. */
  targetGezelId?: string;
  scenarioId: string;
  projectId: string;
  /** Total number of graded milestones — `score = total - failures`. */
  totalChecks: number;
  /** Ordered failure list; the first entry drives the repair nudge. */
  failures: string[];
  /**
   * Size of the CONTENT the scenario has produced so far — nothing else.
   *
   * These expressions used to append `500 * craftbookToolCalls`, which made
   * the number monotonic but meant an authoring scenario reported hundreds
   * of "bytes" having written nothing. The runner reads this field as
   * evidence that a deliverable EXISTS and arms its retry-loop paths on it,
   * so the synthetic term manufactured artifacts. It bought nothing either:
   * the hard-progress fingerprint counts tool calls itself, from service
   * telemetry (\`daemonActivity.toolCalls\`).
   *
   * The term was introduced so a slow model iterating on \`craftbook_write\`
   * validation — each full-document attempt is ~90s of generation on a 27B —
   * would not read as a stall, after a v6-matrix trial where the book landed
   * seconds after the kill fired. It could never have worked:
   * \`retryLoopSniffKey\` deliberately excludes \`bytes\`, so the term moved the
   * fingerprint and never the retry-loop plateau, and both authoring trials
   * in the 2026-08-31 sweep were guillotined anyway. That case is now held
   * by the artifact predicate instead, which stands every retry-loop path
   * down while there is no content to be stubborn about.
   */
  bytes: number;
  /**
   * Count of scenario-declared units of work actually completed. Unlike
   * `bytes` this reaches the retry-loop plateau key, so a finished fanout
   * run restarts the stall clock.
   */
  milestones?: number;
  /** A counted unit has started and not finished; see `recordSniff`. */
  unitsUnderway?: boolean;
  /**
   * The graded task's live position (`runningTaskProgress`), passed while
   * that task is still running. The repair ladder then counts a nudge as
   * failed only when the task did not move after it, instead of counting each
   * write to `repairPath`.
   *
   * Without it, route-multi charged the recipe's own steps as failed repairs:
   * four gezels each wrote the press release in their step, every write read
   * as a completed post-nudge mutation with the "not finished" failure
   * unchanged, and the ladder ended two qwen3.8-27b trials while the task was
   * still walking its steps, one 80 seconds into the last (2026-10-29).
   */
  taskProgress?: string;
  /**
   * The graded task, passed only when every failure left is that task's work
   * (its steps or its deliverables) rather than the recipe's authoring.
   * Nudges then go into the active step's session, and hold while the runner
   * is queueing that step, the way the craftbook scenarios route them.
   *
   * Without it a nudge went to whichever gezel was active last. On
   * route-multi (qwen3.8-27b, 2026-10-31) that was the drafter, whose step was
   * over: four nudges took the one engine slot the queued review step was
   * waiting for, and the ladder ran out on the drafter's replies.
   */
  executingTask?: { task: Task; projectId: string } | null;
  /** Virtual surface named in the feedback message (not a real file). */
  repairPath: string;
  /**
   * The scenario's real workspace deliverable does not exist, or is empty.
   *
   * Pass it whenever the scenario knows. Every retry-loop path asks whether
   * there is an artifact to be stubborn about, and infers it from `bytes`
   * when nothing better is available — which is wrong here in both
   * directions, since an authoring scenario's `bytes` is a progress proxy
   * over several surfaces rather than the size of one file.
   */
  deliverableMissing?: boolean;
  repairDirective: string;
  successReason: string;
}

/**
 * Terminal bookkeeping shared by every authoring `successCheck` poll:
 * record the sniff for the progress fingerprint, log the changed state,
 * finish on zero failures, otherwise post one deduped repair nudge and
 * keep polling. `expectedDeliverable: null` — the fixes are craftbook /
 * task tool calls, not a direct file write.
 */
export async function finishAuthoringPoll(
  ctx: EvalContext,
  args: AuthoringPollArgs,
): Promise<SuccessCheckResult> {
  const score = Math.max(0, args.totalChecks - args.failures.length);
  ctx.recordSniff?.({
    key: args.scenarioId,
    score,
    bytes: args.bytes,
    ...(args.deliverableMissing === undefined
      ? {}
      : { deliverableMissing: args.deliverableMissing }),
    ...(args.milestones !== undefined ? { milestones: args.milestones } : {}),
    ...(args.unitsUnderway ? { unitsUnderway: true } : {}),
    ...(args.failures[0] !== undefined ? { failReason: args.failures[0] } : {}),
  });
  // `bytes` belongs in the line even though the craftbook variant is what
  // score-trial's parser was written against: with no `bytes=` token the
  // parser records ZERO, which is indistinguishable from a real zero in
  // facts.json. Triaging the 2026-08-30 sweep, every authoring trial read
  // "bytes=0" while its sniff had reported hundreds — the one number that
  // says whether the model produced anything.
  ctx.logChanged(
    `authoring:${args.scenarioId}`,
    `[scenario] ${args.scenarioId} bytes=${args.bytes} checks=${score}/${args.totalChecks} failures=${args.failures.join(' | ') || 'none'}`,
  );
  if (args.failures.length === 0) {
    return { done: true, success: true, reason: args.successReason };
  }
  const taskStep = args.executingTask
    ? await executingTaskStepRoute(ctx.client, args.executingTask)
    : undefined;
  const targetGezelId = args.executingTask
    ? (unownedTaskCreator(args.executingTask.task) ?? args.targetGezelId)
    : args.targetGezelId;
  await postSniffFeedback(
    ctx,
    args.repairPath,
    {
      ok: false,
      signals: [],
      score,
      failReason: args.failures[0],
      missingRequiredSignals: args.failures.slice(0, 4),
    },
    {
      projectId: args.projectId,
      targetGezelId,
      expectedDeliverable: null,
      repairDirective: args.repairDirective,
      ...(args.taskProgress !== undefined ? { progressSourceText: args.taskProgress } : {}),
      ...(taskStep ? { taskStep } : {}),
    },
  );
  return { done: false };
}

/**
 * Who should hear about a task whose active step no gezel owns: the gezel
 * that started it. `invoke_craftbook` told that gezel to assign the step,
 * while the most recently active gezel may know nothing about the task.
 */
function unownedTaskCreator(task: Task): string | undefined {
  if (!activeStepWithoutOwner(task)) return undefined;
  return task.createdBy?.kind === 'gezel' ? task.createdBy.gezelId : undefined;
}

/**
 * The executing task's active-step route, read fresh with the runner's
 * `waiting` list. `undefined` (ordinary routing) once the task has finished,
 * or when the listing fails.
 */
async function executingTaskStepRoute(
  client: GezelClient,
  executing: { task: Task; projectId: string },
): Promise<TaskStepRoute | undefined> {
  try {
    const listed = await client.listProjectTasks(executing.projectId);
    const live = listed.tasks.find((task) => task.ref === executing.task.ref) ?? executing.task;
    return taskStepRouteFor(live, executing.projectId, listed.waiting ?? []);
  } catch {
    return undefined;
  }
}

/**
 * Has NONE of the scenario's real deliverables been written?
 *
 * Pass the deliverable texts only — not the authored craftbook, not the
 * task graph, and never a seeded fixture. This answers the one question
 * every retry-loop path asks ("is there an artifact to be stubborn
 * about?"), which the runner otherwise has to infer from `bytes` — and
 * `bytes` here is a progress proxy across several surfaces, so the
 * inference is wrong in both directions. craftbook-author-params reported
 * 33 bytes of authored STEP IDS while both of its summaries were 0 bytes,
 * and was killed on the stall path as an artifact that never closed.
 */
export function noDeliverableWritten(...texts: Array<string | null | undefined>): boolean {
  return texts.every((text) => !text || text.length === 0);
}

/**
 * The "your task is not finished" failure line, for a task that exists and
 * has not reached a terminal step.
 *
 * It forbids re-invocation explicitly, because that is what models actually
 * do when told only that the task is unfinished. On the 2026-09-02 sweep
 * `craftbook-author-gate-script` received **24** nudges reading *"task
 * inventory-health-check/1 has status active — drive it to completion"* and
 * responded by minting `/2` and then `/3` from the same craftbook — one
 * `craftbook.created` event, three task refs. Each re-invocation resets the
 * work and changes the failing detail, so the score sits frozen while the
 * text churns; `craftbook-export-generalize` failed the same way the same
 * night. "Drive it to completion" names the goal and not the move, and the
 * move a model reaches for is to start over.
 */
export function unfinishedTaskFailure(args: {
  ref: string;
  status: string;
  /** Parenthetical provenance, e.g. `from craftbook "csv-order-cleanup"`. */
  source?: string;
  /**
   * The active step, when no gezel owns it (`activeStepWithoutOwner`). Then
   * "advance it" is the wrong move: gemma4-12b's own recipe named no roles,
   * the nudge went to an unrelated gezel, and it advanced a step it never
   * worked on until the gate paused the task (2026-10-31).
   */
  unownedStep?: { id: string; name?: string };
}): string {
  const source = args.source ? ` (${args.source})` : '';
  // The grader credits whichever run of the recipe completes, so the line
  // must not claim a second task cannot count; it costs the work done so far.
  const again =
    'Do NOT invoke the recipe again or create a second task: a new task starts the work over from the beginning and throws away what this one has done.';
  if (args.unownedStep) {
    const step = args.unownedStep.name ?? args.unownedStep.id;
    return `task ${args.ref}${source} is waiting on its step "${step}", which no gezel owns, so nobody is working on it — assign it with assign_task({ ref: "${args.ref}", assignee: "<a gezel's name or a role>" }), which starts the step. Do not complete the step yourself. ${again}`;
  }
  return `task ${args.ref}${source} has status "${args.status}" — advance THIS task to a terminal step with advance_task_step/set_task_status. ${again}`;
}

/**
 * The graded task's live position while it is unfinished — the authoring
 * scenarios' `taskProgress`. A finished task has nothing left to walk, so its
 * repairs are judged on the deliverable again.
 */
export function runningTaskProgress(task: Task | null | undefined): string | undefined {
  return task && task.status !== 'complete' ? taskProgressFingerprint([task]) : undefined;
}

/**
 * Steps the graded task has finished — the authoring scenarios' `milestones`.
 *
 * Once the deliverable is right, the only failure left is "task not finished",
 * and its text does not change as the task walks its steps. The retry-loop
 * plateau key therefore froze while the task advanced, and a slower model was
 * killed as stuck mid-recipe: Super VL on route-multi (10/11 checks, killed in
 * Editorial review after finishing Draft) and author-linear, and qwen3.8-27b on
 * route-multi with the identical key (2026-10-16). A finished step is a unit
 * of work, the same as a finished fanout run.
 */
export function completedTaskSteps(
  task: { craftbook?: { steps?: ReadonlyArray<{ completedAt?: string }> } } | null | undefined,
): number | undefined {
  const steps = task?.craftbook?.steps;
  return steps ? steps.filter((step) => step.completedAt !== undefined).length : undefined;
}

/** Sum of text lengths — a cheap monotonic-ish progress proxy. */
export function progressBytes(...parts: Array<string | null | undefined>): number {
  return parts.reduce((acc, part) => acc + (part?.length ?? 0), 0);
}
