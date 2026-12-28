import {
  AppendTaskNoteRequestSchema,
  CompleteStepRequestSchema,
  type Craftbook,
  CreateTaskRequestSchema,
  NewCraftbookStepSchema,
  SetTaskStatusRequestSchema,
  SpawnTaskInstancesRequestSchema,
  StepPositionSchema,
  type Task,
  type TaskNote,
  type TaskNoteAuthor,
  TaskStatusSchema,
  TaskTeammateRequestSchema,
  type TaskWaitState,
  UpdateTaskCraftbookRequestSchema,
  UpdateTaskNoteRequestSchema,
  UpdateTaskRequestSchema,
  UpdateTaskStepRequestSchema,
  taskRef as buildTaskRef,
  craftbookDocFormatFromEnv,
  craftbookFromDoc,
  createLogger,
  docFromCraftbook,
  explicitStepJump,
  formatCraftbookDocErrors,
  isOwnerStep,
  nowIso,
  parseCraftbookDoc,
  serializeCraftbookDoc,
  slugifyStepId,
} from '@bendyline/gezel';
import type {
  CraftbookDocError,
  CraftbookDocFormat,
  StepPatch,
  TaskCraftbookStep,
} from '@bendyline/gezel';
import { type Context, type Handler, Hono } from 'hono';
import { z } from 'zod';
import { taskArtifactFolder } from '../../connectors/kept-local.js';
import { addedPreApprovalErrors } from '../../craftbook/auto-allow.js';
import { newPlanProblems, saveNewPlan } from '../../craftbook/new-plan.js';
import { makeCraftbookResolver } from '../../craftbook/resolve.js';
import {
  type DiskProbeBudget,
  MAX_DISK_PROBES_PER_MESSAGE,
  createWorkspaceFileProbe,
  matchReferencedFilesWithIndex,
  mergeReferencedFiles,
  projectFileInventoryIndex,
  unresolvedQualifiedPaths,
} from '../../references/file-references.js';
import { craftbookScriptErrors } from '../../scripts/source.js';
import { loadTaskResult, placeTaskDeliverable } from '../../tasks/completion-wrapup.js';
import { dispatchNewlyOwnedEntry } from '../../tasks/entry-dispatch.js';
import { planFromTask } from '../../tasks/export-craftbook.js';
import { type TaskLaunchResult, launchErrorResponse } from '../../tasks/launcher.js';
import {
  type CompleteStepOutcome,
  StepCompletionBlockedError,
  TaskNotActiveError,
} from '../../tasks/manager.js';
import { taskOpenQuestions } from '../../tasks/open-questions.js';
import { retryPausedTask } from '../../tasks/retry.js';
import {
  sessionRecipeRefusal,
  stepOrderRefusal,
  stepPatchRefusal,
  stepRemovalRefusal,
} from '../../tasks/session-recipe-guard.js';
import { askTaskTeammate } from '../../tasks/teammates.js';
import type { ServiceContext } from '../context.js';
import { keptLocalRead, rememberKeptLocalWrite } from '../kept-local-gate.js';

const taskDocLog = createLogger('craftbooks');

/** A gezel's session token, as opposed to the person's own app. */
function isSessionCaller(c: Context): boolean {
  return c.get('auth')?.scopes.includes('session') === true;
}

function recipeRefused(c: Context, reason: string) {
  return c.json(
    { error: `${reason} Ask the person if it needs to change.`, code: 'recipe_locked' },
    403,
  );
}

function taskDocFormat(raw: string | undefined): CraftbookDocFormat {
  if (raw === 'json') return 'json';
  if (raw === 'md' || raw === 'markdown') return 'markdown';
  return craftbookDocFormatFromEnv(process.env.GEZEL_CRAFTBOOK_DOC_FORMAT);
}

function taskDocRejection(format: CraftbookDocFormat, errors: CraftbookDocError[]) {
  taskDocLog.info(
    `[craftbook-doc] validation rejected format=${format === 'markdown' ? 'md' : 'json'} problems=${errors.length}: ${errors[0]?.message ?? ''}`,
  );
  return { errors, formatted: formatCraftbookDocErrors(errors) };
}

const ListFilterSchema = z.object({
  status: TaskStatusSchema.optional(),
  assignee: z.string().optional(),
});

/**
 * Narrow the runner's live queue to the tasks in this response. Scoping
 * to what was actually listed keeps a project request from leaking other
 * projects' refs, and keeps the payload proportional to the page.
 */
function waitingFor(ctx: ServiceContext, tasks: Task[]): TaskWaitState[] {
  const refs = new Set(tasks.map((task) => task.ref));
  return ctx.taskRunner.waitingStates().filter((state) => refs.has(state.ref));
}

function parseNum(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0 || String(n) !== raw) return null;
  return n;
}

/**
 * Notes carry provenance: a gezel id from the MCP bridge resolves to that
 * gezel's name, otherwise the action is attributed to the user (UI calls
 * never set the header). The header is a hint, not a credential — the
 * daemon already authenticates the bearer token at a higher layer.
 */
async function resolveActor(
  ctx: ServiceContext,
  gezelIdHeader: string | undefined,
): Promise<TaskNoteAuthor> {
  if (!gezelIdHeader) return { kind: 'user' };
  try {
    const gezel = await ctx.store.getGezel(gezelIdHeader);
    if (gezel) return { kind: 'gezel', gezelId: gezel.id, name: gezel.name };
  } catch {
    // Fall through to user actor below.
  }
  return { kind: 'user' };
}

/**
 * Resolve the files each note names, as the chat does for a reply, so a
 * note's `powerpoint/task-13/deck.pptx` opens the deck instead of reading as
 * inert code. Computed per read, never stored, so a file written after the
 * note still links. One artifact walk and one index read serve every note.
 */
async function withNoteFileReferences(
  ctx: ServiceContext,
  projectId: string,
  notes: TaskNote[],
): Promise<TaskNote[]> {
  if (notes.length === 0) return notes;
  try {
    const workspaceFiles = (await ctx.workspaceIndex.readFiles(projectId).catch(() => [])).map(
      (f) => f.path,
    );
    const index = await projectFileInventoryIndex(ctx.store, projectId, workspaceFiles);
    const probe = createWorkspaceFileProbe(ctx.store, projectId);
    const budget: DiskProbeBudget = { remaining: MAX_DISK_PROBES_PER_MESSAGE * 2 };
    const out: TaskNote[] = [];
    for (const note of notes) {
      const matched = matchReferencedFilesWithIndex(note.text, index);
      const refs = mergeReferencedFiles(
        matched,
        await probe(unresolvedQualifiedPaths(note.text, matched), budget),
      );
      out.push(refs.length > 0 ? { ...note, referencedFiles: refs } : note);
    }
    return out;
  } catch {
    return notes;
  }
}

export function projectTaskRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();

  // Nested under /api/projects/:id/tasks — see http/server.ts
  app.get('/:projectId/tasks', async (c) => {
    const projectId = c.req.param('projectId');
    const filter = ListFilterSchema.parse({
      ...(c.req.query('status') ? { status: c.req.query('status') } : {}),
      ...(c.req.query('assignee') ? { assignee: c.req.query('assignee') } : {}),
    });
    const tasks = await ctx.tasks.list({
      projectId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.assignee ? { assigneeGezelId: filter.assignee } : {}),
    });
    return c.json({ tasks, waiting: waitingFor(ctx, tasks) });
  });

  const createTask: Handler = async (c) => {
    const projectId = c.req.param('projectId');
    if (!projectId) return c.json({ error: 'A project is required.' }, 400);
    const { dispatchEntry, craftbookInvocationKey, workflowInvocationKey, ...body } =
      CreateTaskRequestSchema.parse(await c.req.json());
    if (c.req.path.endsWith('/tasks/workflow') && !workflowInvocationKey) {
      return c.json({ error: 'A workflow request key is required.' }, 400);
    }
    if (body.trustScripts || workflowInvocationKey) {
      const auth = c.get('auth');
      if (
        !auth ||
        auth.scopes.includes('session') ||
        !auth.scopes.some((scope) => ['root', 'ui', 'cli'].includes(scope))
      ) {
        return c.json(
          {
            error:
              'Only an explicit owner or CLI launch may trust custom scripts or use workflow request keys.',
          },
          403,
        );
      }
    }
    // A task made from a gezel's session is the gezel's, whatever the body
    // claims; the phone runtime records it the same way. The settle hook reads
    // this to wake the step that made it (product-service.ts).
    const creator = c.get('auth');
    if (creator?.scopes.includes('session') && creator.gezelId) {
      body.createdBy = { kind: 'gezel', gezelId: creator.gezelId };
    }
    let launched: TaskLaunchResult;
    try {
      launched = await ctx.taskLauncher.launch(projectId, body, {
        ...(craftbookInvocationKey ? { craftbookInvocationKey } : {}),
        ...(workflowInvocationKey ? { workflowInvocationKey } : {}),
        ...(dispatchEntry ? { dispatchEntry: true } : {}),
      });
    } catch (err) {
      const rejection = launchErrorResponse(err);
      if (rejection) return c.json(rejection.body, rejection.status);
      throw err;
    }
    return c.json(launched.task, launched.reused ? 200 : 201);
  };
  app.post('/:projectId/tasks', createTask);
  // A distinct endpoint prevents old daemons from silently ignoring the key.
  app.post('/:projectId/tasks/workflow', createTask);

  app.get('/:projectId/tasks/:num', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const task = await ctx.tasks.get(projectId, num);
    if (!task) return c.json({ error: 'not found' }, 404);
    return c.json(task);
  });

  // What the task waits on the person for, readable by a gezel in the
  // project (the question routes are the app's alone).
  app.get('/:projectId/tasks/:num/open-questions', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const task = await ctx.tasks.get(projectId, num);
    if (!task) return c.json({ error: 'not found' }, 404);
    return c.json({ questions: await taskOpenQuestions(ctx.store, task) });
  });

  app.patch('/:projectId/tasks/:num', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = UpdateTaskRequestSchema.parse(await c.req.json());
    const before = body.assignee ? await ctx.tasks.get(projectId, num) : null;
    const task = await ctx.tasks.update(projectId, num, body);
    if (before) await dispatchNewlyOwnedEntry(ctx, before, task);
    return c.json(task);
  });

  app.post('/:projectId/tasks/:num/status', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = SetTaskStatusRequestSchema.parse(await c.req.json());
    const task = await ctx.tasks.setStatus(projectId, num, body.status);
    return c.json(task);
  });

  // An outcome task's owner hands a piece of the task to a teammate and
  // waits. The guard binds the origin to the session token; the handler
  // checks the session works this task.
  app.post('/:projectId/tasks/:num/teammates', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = TaskTeammateRequestSchema.parse(await c.req.json());
    return c.json(await askTaskTeammate(ctx, { ...body, projectId, num }));
  });

  // Activate a draft task: flip draft → active and kick off its entry step.
  // Optional `{ force: true }` bypasses the plan-readiness guardrails.
  app.post('/:projectId/tasks/:num/activate', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const task = await ctx.tasks.activate(projectId, num, { force: body.force === true });
    return c.json(task);
  });

  // "Try again" on a task that paused for help: clear the recovery
  // counters that tripped the pause, flip it back to active, and re-drive
  // the assignee now instead of waiting out the scheduler's stall window.
  app.post('/:projectId/tasks/:num/retry', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const result = await retryPausedTask(ctx, projectId, num);
    if (!result) return c.json({ error: 'not found' }, 404);
    return c.json(result);
  });

  app.post('/:projectId/tasks/:num/steps', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const raw = await c.req.json();
    const body = NewCraftbookStepSchema.parse(raw);
    // Optional placement: `after`/`before`/`index` may ride alongside the
    // step blueprint. Absent → append.
    const pos = StepPositionSchema.parse(raw);
    const hasPos = pos.after != null || pos.before != null || pos.index != null;
    const task = await ctx.tasks.addStep(projectId, num, body, hasPos ? pos : undefined);
    return c.json(task);
  });

  app.post('/:projectId/tasks/:num/steps/:stepId/activate', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const task = await ctx.tasks.activateStep(projectId, num, c.req.param('stepId'));
    return c.json(task);
  });

  app.post('/:projectId/tasks/:num/steps/:stepId/complete', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = CompleteStepRequestSchema.parse(await c.req.json().catch(() => ({})));
    // An owner step (review, approval, sign-off) moves only on the owner's
    // say-so. A gezel that reached it — a stale dispatch, a model reading
    // "Owner Review" as its own job — gets told to hand it over, not to do it.
    if (c.get('auth')?.scopes.includes('session')) {
      const current = await ctx.tasks.get(projectId, num).catch(() => null);
      const step = current?.craftbook.steps.find((s) => s.id === c.req.param('stepId'));
      if (current && isOwnerStep(step)) {
        return c.json(
          {
            error: `task ${current.ref}: "${step?.name ?? c.req.param('stepId')}" is the user's own step to approve. Do not complete it or do its work. Tell the user it is ready for their review and stop; they have a card to approve it.`,
            code: 'owner_step',
          },
          409,
        );
      }
    }
    // An explicit jump target that is not one of this task's steps used to
    // surface as an unhandled 500. A model reaching for a step it read about
    // elsewhere (a fanout child naming its host's `collect`) gets the step
    // list back instead, so its next call can be right.
    const jump = explicitStepJump(body.next);
    if (jump) {
      const current = await ctx.tasks.get(projectId, num);
      const stepId = c.req.param('stepId');
      if (current && !current.craftbook.steps.some((s) => s.id === jump)) {
        return c.json(
          {
            error: `task ${current.ref}: no step "${jump}" to activate. This task's steps: ${current.craftbook.steps.map((s) => s.id).join(', ')}. Omit \`next\` to follow the craftbook's own order.`,
          },
          400,
        );
      }
      // A step naming ITSELF as `next` completed and then re-activated
      // itself: the fanout-tally host did that on its terminal `merge` step
      // (2026-09-18), turning "done" into a self-loop the stall sweep had to
      // break nine minutes later. The same goes for any `next` on a final
      // step — completing it closes the task.
      if (current && jump === stepId) {
        return c.json(
          {
            error: `task ${current.ref}: step "${stepId}" cannot name itself as \`next\`. Omit \`next\` to complete it and let the craftbook's own order decide what follows.`,
          },
          400,
        );
      }
      const currentStep = current?.craftbook.steps.find((s) => s.id === stepId);
      if (current && currentStep?.terminal) {
        return c.json(
          {
            error: `task ${current.ref}: "${stepId}" is the final step — completing it closes the task. Omit \`next\`.`,
          },
          400,
        );
      }
    }
    let outcome: CompleteStepOutcome;
    try {
      outcome = await ctx.tasks.completeStepChecked(
        projectId,
        num,
        c.req.param('stepId'),
        body.next,
        body.force ? { force: true, cause: 'user' } : { cause: 'model' },
      );
    } catch (err) {
      if (err instanceof TaskNotActiveError) {
        return c.json(
          {
            error: err.message,
            code: err.responseCode,
            taskRef: err.taskRef,
            stepId: err.stepId,
            effectiveStatus: err.effectiveStatus,
          },
          409,
        );
      }
      // A completion the task's state refuses is a 409 the caller renders,
      // never a 500 — the catch-all scrubs the body, and the message IS
      // the instruction.
      if (err instanceof StepCompletionBlockedError) {
        return c.json({ error: err.message, code: err.code, reason: err.reason }, 409);
      }
      throw err;
    }
    if (outcome.status === 'held') {
      // 200 + structured gate info — a rejection is a first-class result
      // the caller renders (MCP tool text, UI banner), not a transport
      // error.
      return c.json({
        task: outcome.task,
        gate: {
          decision: 'reject' as const,
          message: outcome.gate.message,
          attempt: outcome.gate.attempt,
          maxAttempts: outcome.gate.maxAttempts,
          paused: outcome.gate.paused,
          ...(outcome.gate.infrastructureError ? { infrastructureError: true } : {}),
          ...(outcome.gate.hook ? { hook: outcome.gate.hook } : {}),
          ...(outcome.gate.scriptRuns ? { scriptRuns: outcome.gate.scriptRuns } : {}),
          ...(outcome.gate.review ? { review: outcome.gate.review } : {}),
        },
      });
    }
    return c.json({ task: outcome.task });
  });

  app.patch('/:projectId/tasks/:num/steps/:stepId', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = UpdateTaskStepRequestSchema.parse(await c.req.json());
    if (isSessionCaller(c)) {
      const current = await ctx.tasks.get(projectId, num);
      const refusal =
        current && stepPatchRefusal(current, c.req.param('stepId'), body as StepPatch);
      if (refusal) return recipeRefused(c, refusal);
    }
    const task = await ctx.tasks.updateStep(projectId, num, c.req.param('stepId'), body);
    if (!task) return c.json({ error: 'not found' }, 404);
    return c.json({ task });
  });

  app.delete('/:projectId/tasks/:num/steps/:stepId', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    if (isSessionCaller(c)) {
      const current = await ctx.tasks.get(projectId, num);
      const refusal = current && stepRemovalRefusal(current, c.req.param('stepId'));
      if (refusal) return recipeRefused(c, refusal);
    }
    const task = await ctx.tasks.removeStep(projectId, num, c.req.param('stepId'));
    if (!task) return c.json({ error: 'not found' }, 404);
    return c.json({ task });
  });

  // Reorder a task's embedded craftbook steps (a permutation of the ids).
  app.patch('/:projectId/tasks/:num/craftbook/steps/order', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = z.object({ order: z.array(z.string()).min(1) }).parse(await c.req.json());
    if (isSessionCaller(c)) {
      const current = await ctx.tasks.get(projectId, num);
      const refusal = current && stepOrderRefusal(current, body.order);
      if (refusal) return recipeRefused(c, refusal);
    }
    const task = await ctx.tasks.reorderSteps(projectId, num, body.order);
    return c.json({ task });
  });

  // Patch the overall metadata of a task's embedded craftbook + entry step.
  app.patch('/:projectId/tasks/:num/craftbook', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = UpdateTaskCraftbookRequestSchema.parse(await c.req.json());
    if (isSessionCaller(c) && body.entryStepId !== undefined) {
      const current = await ctx.tasks.get(projectId, num);
      const refusal =
        current &&
        sessionRecipeRefusal(current, {
          steps: current.craftbook.steps,
          entryStepId: body.entryStepId,
        });
      if (refusal) return recipeRefused(c, refusal);
    }
    const task = await ctx.tasks.updateCraftbookMeta(projectId, num, body);
    return c.json({ task });
  });

  // Whole-document read of a task's embedded craftbook — the round-
  // trippable format `craftbook_read`/`craftbook_write` speak.
  app.get('/:projectId/tasks/:num/craftbook/document', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const task = await ctx.tasks.get(projectId, num);
    if (!task) return c.json({ error: 'not found' }, 404);
    const format = taskDocFormat(c.req.query('format'));
    // Strip per-instance lifecycle fields; the doc is the recipe, not the run.
    const steps = task.craftbook.steps.map((s) => {
      const {
        createdAt,
        completedAt,
        attemptCount,
        lastActivatedAt,
        gateAttempts,
        lastGateReject,
        redriveCount,
        lastRedriveAt,
        ...rest
      } = s;
      void createdAt;
      void completedAt;
      void attemptCount;
      void lastActivatedAt;
      void gateAttempts;
      void lastGateReject;
      void redriveCount;
      void lastRedriveAt;
      return rest;
    });
    const content = serializeCraftbookDoc(
      docFromCraftbook({ ...task.craftbook, steps } as Craftbook),
      format,
    );
    return c.json({ format, content });
  });

  // Whole-document replace of a task's embedded craftbook. Lifecycle
  // fields survive for step ids that survive; 422 + repair-grade errors
  // (and no write) when the document doesn't validate.
  app.put('/:projectId/tasks/:num/craftbook/document', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const existing = await ctx.tasks.get(projectId, num);
    if (!existing) return c.json({ error: 'not found' }, 404);
    const body = z
      .object({ content: z.string().min(1), format: z.enum(['json', 'md', 'markdown']).optional() })
      .parse(await c.req.json());
    const format = taskDocFormat(body.format);
    const parsed = parseCraftbookDoc(body.content, format, { rejectUnknownKeys: true });
    if (!parsed.ok) return c.json(taskDocRejection(format, parsed.errors), 422);
    const built = craftbookFromDoc(parsed.doc, {
      now: nowIso(),
      id: existing.craftbook.id,
      createdAt: existing.craftbook.createdAt,
    });
    if (!built.ok) return c.json(taskDocRejection(format, built.errors), 422);
    if (built.craftbook.scripts) {
      const problems = craftbookScriptErrors(built.craftbook.scripts);
      if (problems.length > 0) {
        return c.json(
          taskDocRejection(
            format,
            problems.map((message) => ({ where: 'scripts', message })),
          ),
          422,
        );
      }
    }
    const book = built.craftbook;
    if (isSessionCaller(c)) {
      const refusedTools = addedPreApprovalErrors(existing.craftbook.toolsets, book.toolsets);
      if (refusedTools.length > 0) return c.json(taskDocRejection(format, refusedTools), 422);
      // A gezel's document that leaves the contract out is still held to it.
      if (!book.contract && existing.craftbook.contract) {
        book.contract = existing.craftbook.contract;
      }
      const refusal = sessionRecipeRefusal(existing, {
        steps: book.steps as TaskCraftbookStep[],
        entryStepId: book.entryStepId,
        scripts: book.scripts ?? null,
        ...(book.contract ? { contract: book.contract } : {}),
      });
      if (refusal) return recipeRefused(c, refusal);
    }
    const task = await ctx.tasks.replaceCraftbook(projectId, num, book);
    const gated = task.craftbook.steps.filter((s) => s.gate || s.advanceWhen).length;
    return c.json({ task, format, stepCount: task.craftbook.steps.length, gatedSteps: gated });
  });

  // Promote a task's embedded craftbook into a reusable LOCAL template —
  // the inverse of invoke_craftbook (template → task). `planFromTask` undoes
  // what the launch did to it, under a fresh, collision-free id.
  app.post('/:projectId/tasks/:num/export-craftbook', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = z
      .object({ id: z.string().optional(), name: z.string().min(1).optional() })
      .parse(await c.req.json().catch(() => ({})));
    const task = await ctx.tasks.get(projectId, num);
    if (!task) return c.json({ error: 'not found' }, 404);

    const from = task.sourceCraftbookIds?.find((entry) => entry.role === 'main');
    const resolver = makeCraftbookResolver(ctx.store, ctx.catalog);
    const source = from
      ? ((await resolver.resolve(from.catalogId, {
          projectId,
          ...(from.version ? { version: from.version } : {}),
        })) ?? (await resolver.resolve(from.catalogId, { projectId })))
      : null;
    const name = body.name ?? task.craftbook.name;
    const { book: plan, droppedInputs } = planFromTask(task, source?.craftbook ?? null, {
      id: slugifyStepId(body.id || name),
      name,
      now: nowIso(),
    });
    // The new plan's steps can be rewritten, so a gezel may not carry the
    // approvals of the one it came from into it (as for copying a plan).
    const clearedApprovals = isSessionCaller(c)
      ? (plan.toolsets ?? []).filter((need) => need.autoAllow).map((need) => need.toolsetId)
      : [];
    if (clearedApprovals.length > 0) {
      plan.toolsets = plan.toolsets?.map(({ autoAllow: _autoAllow, ...need }) => need);
    }
    const problems = newPlanProblems(plan);
    if (problems.length > 0) {
      return c.json({ error: `This task cannot be saved as a plan: ${problems.join('; ')}.` }, 422);
    }
    const book = await saveNewPlan(ctx, plan);
    await ctx.history?.log({
      kind: 'craftbook.created',
      projectId,
      summary: `Exported task ${task.ref} as craftbook "${book.name}" (${book.id})`,
      details: {
        id: book.id,
        name: book.name,
        stepCount: book.steps.length,
        fromTask: task.ref,
      },
    });
    return c.json(
      {
        craftbook: book,
        ...(droppedInputs.length > 0 ? { droppedInputs } : {}),
        ...(clearedApprovals.length > 0 ? { clearedApprovals } : {}),
      },
      201,
    );
  });

  app.get('/:projectId/tasks/:num/notes', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const step = c.req.query('step') || undefined;
    return keptLocalRead(ctx, c, projectId, taskArtifactFolder(num), async () => {
      const notes = await ctx.tasks.listNotes(projectId, num, step);
      // Opt-in: the UI links the paths a note names; the MCP reader passes
      // notes to a model, which has no use for them.
      if (c.req.query('refs') !== '1') return c.json({ notes });
      return c.json({ notes: await withNoteFileReferences(ctx, projectId, notes) });
    });
  });

  // What the task has made so far — its deliverable and every other output.
  // Read live so a running task's tracker shows the deck the moment it lands.
  app.get('/:projectId/tasks/:num/outputs', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    return keptLocalRead(ctx, c, projectId, taskArtifactFolder(num), async () => {
      const task = await ctx.tasks.get(projectId, num);
      if (!task) return c.json({ error: 'not found' }, 404);
      const result = await loadTaskResult(ctx.store, task);
      return c.json({
        ...result,
        deliverable: result.deliverable
          ? await placeTaskDeliverable(ctx.store, ctx.catalog, task, result.deliverable)
          : null,
      });
    });
  });

  app.post('/:projectId/tasks/:num/notes', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = AppendTaskNoteRequestSchema.parse(await c.req.json());
    const author = await resolveActor(ctx, c.req.header('x-gezel-actor'));
    // Note reads are gated by the task folder. Fence it before publishing the note.
    await rememberKeptLocalWrite(ctx, c, projectId, [taskArtifactFolder(num)]);
    const note = await ctx.tasks.appendNote(projectId, num, {
      text: body.text,
      author,
      ...(body.stepId ? { stepId: body.stepId } : {}),
    });
    return c.json({ note }, 201);
  });

  app.delete('/:projectId/tasks/:num/notes/:noteId', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const noteId = c.req.param('noteId');
    const actor = await resolveActor(ctx, c.req.header('x-gezel-actor'));
    const removed = await ctx.tasks.deleteNote(projectId, num, noteId, actor);
    if (!removed) return c.json({ error: 'not found' }, 404);
    return c.json({ ok: true });
  });

  app.patch('/:projectId/tasks/:num/notes/:noteId', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const noteId = c.req.param('noteId');
    const body = UpdateTaskNoteRequestSchema.parse(await c.req.json());
    const actor = await resolveActor(ctx, c.req.header('x-gezel-actor'));
    await rememberKeptLocalWrite(ctx, c, projectId, [taskArtifactFolder(num)]);
    const note = await ctx.tasks.updateNote(projectId, num, noteId, body.text, actor);
    if (!note) return c.json({ error: 'not found' }, 404);
    return c.json({ note });
  });

  app.get('/:projectId/tasks/:num/sessions', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const sessions = await ctx.tasks.listSessions(projectId, num);
    return c.json({ sessions });
  });

  // List children spawned from a parent task (cron instances or fanout).
  app.get('/:projectId/tasks/:num/children', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const ref = buildTaskRef(projectId, num);
    const statusRaw = c.req.query('status');
    const parsedStatus = statusRaw ? TaskStatusSchema.safeParse(statusRaw) : null;
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    const tasks = await ctx.tasks.listChildren(ref, {
      ...(parsedStatus?.success ? { status: parsedStatus.data } : {}),
      ...(Number.isFinite(limit) && limit && limit > 0 ? { limit } : {}),
    });
    return c.json({ tasks });
  });

  // Imperative fanout: spawn N children now. Also materializes declarative
  // fanout when present and unmaterialized (count omitted means "whatever
  // fanout.count says" — handy for retrying a failed materialization).
  app.post('/:projectId/tasks/:num/spawn', async (c) => {
    const projectId = c.req.param('projectId');
    const num = parseNum(c.req.param('num'));
    if (num == null) return c.json({ error: 'invalid num' }, 400);
    const body = SpawnTaskInstancesRequestSchema.parse(await c.req.json().catch(() => ({})));
    const ref = buildTaskRef(projectId, num);
    if (body.count == null) {
      const result = await ctx.tasks.materializeFanout(projectId, num);
      return c.json({ parent: result.parent, children: result.children }, 201);
    }
    const children = await ctx.tasks.spawnInstances(ref, body.count, body.variations);
    return c.json({ children }, 201);
  });

  return app;
}

/** Global `/api/tasks` — list across every project. */
export function globalTaskRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  app.get('/', async (c) => {
    const filter = ListFilterSchema.parse({
      ...(c.req.query('status') ? { status: c.req.query('status') } : {}),
      ...(c.req.query('assignee') ? { assignee: c.req.query('assignee') } : {}),
    });
    const tasks = await ctx.tasks.list({
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.assignee ? { assigneeGezelId: filter.assignee } : {}),
    });
    return c.json({ tasks, waiting: waitingFor(ctx, tasks) });
  });
  return app;
}
