import { randomUUID } from 'node:crypto';
import {
  AnswerQuestionRequestSchema,
  AskQuestionRequestSchema,
  KeyedLock,
  type Question,
  answeredQuestion,
  createLogger,
  findQuestion,
  nowIso,
  parseTaskRef,
  prettifyToolName,
  resolveAsk,
} from '@bendyline/gezel';
import { Hono } from 'hono';
import { formatAnswerSeed } from '../../chat/question-format.js';
import { planToolsDecision, recordPlanDecision } from '../../craftbook/plan-approvals.js';
import { withQuestionFileReferences } from '../../references/question-files.js';
import { normalizeNightShiftReportAttachment } from '../../tasks/night-review.js';
import { answerOwnerStep } from '../../tasks/owner-step.js';
import { retryPausedTask } from '../../tasks/retry.js';
import { unattendedNightWork, unattendedQuestionDecline } from '../../tasks/unattended.js';
import { applyCommandApprovalAnswer } from '../../workspace/command-approval-answer.js';
import { applyNpmInstallApprovals, intentPackages } from '../../workspace/npm.js';
import {
  requestWorkspaceWritePermission,
  workspacePermissionAnswerSeed,
  workspacePermissionDecision,
} from '../../workspace/permission-question.js';
import type { ServiceContext } from '../context.js';

const log = createLogger('http');

/** The step of `taskRef` the asking session works, else the task's active step. */
async function askingStepId(
  ctx: ServiceContext,
  sessionId: string,
  taskRef: string,
): Promise<string | undefined> {
  const session = sessionId ? await ctx.store.findSessionById(sessionId).catch(() => null) : null;
  if (session?.taskRef === taskRef && session.stepId) return session.stepId;
  const ref = parseTaskRef(taskRef);
  if (!ref) return undefined;
  return (await ctx.tasks.get(ref.projectId, ref.num).catch(() => null))?.activeStepId;
}

/**
 * Routes for the structured ask-user-question system.
 *
 * - `POST /` — gezel posts a question (called by the MCP tool).
 * - `GET /` — list (filterable by `project=`, `pending=true` and one or more
 *   `taskRef=` attachments).
 * - `POST /:id/answer` — user submits a structured answer (or declines);
 *   the answer text is injected back into the originating session via
 *   `ChatManager.deliverQuestionAnswer`, which kicks off the gezel's
 *   next turn.
 */
export function questionRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  const answerLocks = new KeyedLock();
  app.use('/:id/answer', (c, next) => answerLocks.run(c.req.param('id'), next));

  app.post('/', async (c) => {
    const body = AskQuestionRequestSchema.parse(await c.req.json());

    // The runtime's own night work runs unattended: nobody is awake to answer
    // it, and its questions are about its own plumbing, never the person's
    // business. Decline instead of filing a card.
    const readRef = async (ref: string | undefined) => {
      const parsed = ref ? parseTaskRef(ref) : null;
      return parsed
        ? await ctx.store.readTask(parsed.projectId, parsed.num).catch(() => null)
        : null;
    };
    const askingTask = await readRef(body.taskRef);
    const unattended = askingTask
      ? unattendedNightWork(askingTask, await readRef(askingTask.parentTaskRef))
      : null;
    if (askingTask && unattended) {
      log.info(`[questions] declined a question from ${askingTask.ref}: unattended ${unattended}`);
      return c.json({ questionId: '', declined: unattendedQuestionDecline(unattended) }, 200);
    }

    // Turn-to-turn dedup: never stack a second unanswered question card
    // on a session. A gezel that re-asks a reworded version of the same
    // clarifying question every turn (wild-caught: a Meester on
    // gemma4-e4b re-asking the same problem-discovery questions, piling
    // up as "Question 7 of 7" in the Needs-your-input panel) would
    // otherwise mint a fresh Question record each time. The provider
    // per-turn dedup only collapses repeats within a single turn; this
    // is the across-turns guard. Permission requests use their own scoped
    // dedup; the plain-question filter never substitutes a text answer for
    // a permission decision.
    let resolved: ReturnType<typeof resolveAsk>;
    try {
      resolved = body.permissionRequest
        ? await requestWorkspaceWritePermission(ctx.store, body)
        : resolveAsk(await ctx.store.listProjectQuestions(body.projectId), body, {
            id: randomUUID(),
            at: nowIso(),
          });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
    const { deduped } = resolved;
    let question = resolved.question;
    if (deduped) {
      log.info(
        `[questions] dedup: session ${body.sessionId} already has unanswered question ${question.id}; suppressing re-ask`,
      );
      return c.json({ questionId: question.id, deduped: true }, 200);
    }
    // Record which task step asked, so a later `runWhen` step can be decided
    // from this answer without a model turn.
    if (question.taskRef && !question.stepId) {
      const stepId = await askingStepId(ctx, question.sessionId, question.taskRef);
      if (stepId) question = { ...question, stepId };
    }
    await ctx.store.writeQuestion(question);
    // Correlate the question with its chat bubble. During an active model
    // turn ChatManager holds the id until that turn's assistant message is
    // committed; outside a turn it falls back to the most recent assistant.
    // Best effort — the panel + badge surfaces still work without the
    // in-chat correlation.
    await ctx.chat
      .stampPendingQuestion(question.gezelId, question.sessionId, question.id)
      .catch((err) => {
        log.warn('[questions] stamp pendingQuestionId failed:', err);
      });
    ctx.chatEvents.publish(
      {
        sessionId: question.sessionId,
        gezelId: question.gezelId,
        projectId: question.projectId,
      },
      { type: 'question_asked', question },
    );
    await ctx.history
      .log({
        kind: 'user.question.asked',
        projectId: question.projectId,
        gezelId: question.gezelId,
        summary: `Question posted: ${truncate(question.prompt, 80)}`,
        details: { questionId: question.id, sessionId: question.sessionId },
      })
      .catch((err) => {
        log.warn('[questions] history log failed:', err);
      });
    return c.json({ questionId: question.id }, 201);
  });

  app.get('/', async (c) => {
    const projectId = c.req.query('project') || undefined;
    const pending = c.req.query('pending') === 'true';
    const taskRefs = new Set(c.req.queries('taskRef') ?? []);
    let questions: Question[];
    if (projectId) {
      questions = await ctx.store.listProjectQuestions(projectId);
      if (pending) questions = questions.filter((q) => !q.answer);
    } else if (pending) {
      questions = await ctx.store.listAllPendingQuestions();
    } else {
      // Without a project filter, default to pending — listing every
      // question across every project would be a lot, and the UI never
      // wants that today.
      questions = await ctx.store.listAllPendingQuestions();
    }
    // Filter before resolving file references, which stats paths in every
    // returned prompt: an observer watching one task needs only its cards.
    if (taskRefs.size > 0) {
      questions = questions.filter((q) => q.taskRef !== undefined && taskRefs.has(q.taskRef));
    }
    return c.json({
      questions: await withQuestionFileReferences(
        ctx.store,
        questions.map(normalizeNightShiftReportAttachment),
      ),
    });
  });

  app.post('/:id/answer', async (c) => {
    const id = c.req.param('id');
    const body = AnswerQuestionRequestSchema.parse(await c.req.json());

    // Find the question — it lives under one of the projects, but we
    // don't know which from the URL. Pull every pending question and
    // match by id; cheap because the file is small.
    const all = await ctx.store.listAllPendingQuestions();
    const q = findQuestion(all, id);
    // Fall back to scanning all-and-answered too, so the API behaves
    // correctly when a stale UI submits twice.
    let question = q;
    if (!question) {
      // Walk every project explicitly.
      const projects = await ctx.store.listProjects();
      for (const p of projects) {
        const found = await ctx.store.getQuestion(p.id, id);
        if (found) {
          question = found;
          break;
        }
      }
    }
    if (!question) return c.json({ error: 'question not found' }, 404);
    if (
      question.intent?.kind === 'workspace-write-permission' ||
      question.intent?.kind === 'web-request-approval' ||
      question.intent?.kind === 'connector-action-approval'
    ) {
      const scopes = c.get('auth')?.scopes ?? [];
      if (!scopes.includes('root') && !scopes.includes('ui')) {
        return c.json({ error: 'Permission decisions require the first-party app.' }, 403);
      }
    }
    // The person's own terminal may answer this one too: their launch asked it.
    if (question.intent?.kind === 'plan-tools-approval') {
      const scopes = c.get('auth')?.scopes ?? [];
      if (!['root', 'ui', 'cli'].some((scope) => scopes.includes(scope))) {
        return c.json({ error: "Only the person's own app can allow a plan to use tools." }, 403);
      }
    }
    if (question.answer) {
      // Already answered — return the existing record idempotently
      // rather than re-injecting into the session.
      return c.json(question);
    }

    // Plain questions are checked against their choices the way the portable
    // host checks them. Intent questions belong to desktop-only flows whose
    // answer shapes are those flows' own.
    try {
      question = answeredQuestion(question, body, nowIso(), { validate: !question.intent });
      if (question.intent?.kind === 'web-request-approval') {
        // The held request goes (or not) before the answer is recorded, and a
        // request that stopped waiting refuses the answer: an approval is
        // never written for a request that already went nowhere.
        const answer = question.answer!;
        const allow = !answer.declined && !answer.silentSkip && answer.selectedChoices?.[0] === 0;
        if (!ctx.websiteActing?.settleHold(question.id, allow)) {
          return c.json({ error: 'This request is no longer waiting.' }, 409);
        }
      }
      if (question.intent?.kind === 'connector-action-approval') {
        // "Send it" is the person's own commit, through the same consent
        // check as Approve in the Connections tab. It is recorded only once
        // the action went; a refusal leaves the card open with the reason.
        const answer = question.answer!;
        if (!answer.declined && !answer.silentSkip && answer.selectedChoices?.[0] === 0) {
          const project = await ctx.store.getProject(question.projectId);
          if (!project) return c.json({ error: 'project not found' }, 404);
          const sent = await ctx.connectorActions.commit(project, question.intent.draftId, {
            attended: true,
          });
          if (sent.status !== 'committed') {
            return c.json({ error: 'It was not sent. Try again from the Connections tab.' }, 409);
          }
        }
      }
      if (question.intent?.kind === 'workspace-write-permission') {
        const decision = workspacePermissionDecision(question.answer!);
        if (decision === 'grant') {
          await ctx.store.grantProjectWorkspaceWrites(
            question.projectId,
            question.intent.workspaceDir,
            question.intent.realWorkspaceDir,
          );
          await ctx.chat.resetProjectToolsets(question.projectId, question.sessionId);
        }
      }
      if (question.intent?.kind === 'plan-tools-approval') {
        const decision = planToolsDecision(question.answer!);
        if (decision) {
          await recordPlanDecision(ctx.home, question.projectId, question.intent, decision);
        }
      }
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
    await ctx.store.writeQuestion(question);

    ctx.chatEvents.publish(
      {
        sessionId: question.sessionId,
        gezelId: question.gezelId,
        projectId: question.projectId,
      },
      { type: 'question_answered', question },
    );
    await ctx.history
      .log({
        kind: 'user.question.answered',
        projectId: question.projectId,
        gezelId: question.gezelId,
        summary:
          question.intent?.kind === 'workspace-write-permission'
            ? `Project file permission ${workspacePermissionDecision(question.answer!) === 'grant' ? 'granted' : 'unchanged'}: ${question.intent.workspaceDir}`
            : question.answer?.silentSkip
              ? `Question skipped: ${truncate(question.prompt, 80)}`
              : question.answer?.declined
                ? `Question dismissed (proceed with defaults): ${truncate(question.prompt, 80)}`
                : `Question answered: ${truncate(question.prompt, 80)}`,
        details: {
          questionId: question.id,
          sessionId: question.sessionId,
          intent: question.intent,
        },
      })
      .catch((err) => {
        log.warn('[questions] history log failed:', err);
      });

    // Image-generation-approval questions are also answered
    // SYNCHRONOUSLY by the `POST /api/image-gen/generate` long-poll
    // — the route's await loop reads the persisted answer on its next
    // tick. No follow-up turn to seed; just persist the choice so the
    // polling endpoint can resume. The route applies the
    // `Always allow → config flip` itself so the answer flow stays
    // simple here.
    // A held web request was settled above; the gezel's tool call is still
    // waiting on it and carries the outcome. No follow-up turn.
    if (question.intent?.kind === 'web-request-approval') return c.json(question);
    // A held send was committed above (or left in the outbox). No follow-up turn.
    if (question.intent?.kind === 'connector-action-approval') return c.json(question);
    // The plan's tools were settled above, and no gezel asked. No follow-up turn.
    if (question.intent?.kind === 'plan-tools-approval') return c.json(question);

    if (question.intent?.kind === 'image-generation-approval') {
      const declined = question.answer?.declined === true;
      const choice = question.answer?.selectedChoices?.[0];
      const label = declined
        ? 'declined image generation'
        : choice === 1
          ? 'approved image generation (always)'
          : choice === 0
            ? 'approved image generation'
            : 'declined image generation';
      ctx.chat.recordSessionIntent(
        {
          sessionId: question.sessionId,
          gezelId: question.gezelId,
          projectId: question.projectId,
        },
        label,
      );
      return c.json(question);
    }

    // Tool-permission questions are answered SYNCHRONOUSLY by the
    // long-polling `POST /api/permissions/request-and-wait` endpoint —
    // the Claude subprocess is alive and waiting on its return value,
    // so there's no follow-up turn to seed. Skip the deliver step
    // entirely; the polling loop reads the persisted answer on its
    // next tick.
    if (question.intent?.kind === 'tool-permission') {
      // Mirror the verdict into the chat stream as an `intent`
      // breadcrumb so the user sees "approved: <tool>" / "denied:
      // <tool>" inline alongside the upcoming tool row, completing
      // the loop they started by approving the question card.
      const intent = question.intent;
      const declined = question.answer?.declined === true;
      const approved = !declined && (question.answer?.selectedChoices ?? []).includes(0);
      const friendlyName = prettifyToolName(intent.toolName);
      const label = approved ? `approved: ${friendlyName}` : `denied: ${friendlyName}`;
      ctx.chat.recordSessionIntent(
        {
          sessionId: question.sessionId,
          gezelId: question.gezelId,
          projectId: question.projectId,
        },
        label,
      );
      return c.json(question);
    }

    // Claude CLI `AskUserQuestion` cards ride the same synchronous
    // long-poll as tool-permission — the `claude` subprocess is mid-turn,
    // awaiting the verdict with the user's answer folded into
    // `updatedInput.answers`. No follow-up turn to seed; just breadcrumb
    // the outcome into the stream.
    if (question.intent?.kind === 'claude-user-question') {
      const unanswered = question.answer?.declined === true || question.answer?.silentSkip === true;
      ctx.chat.recordSessionIntent(
        {
          sessionId: question.sessionId,
          gezelId: question.gezelId,
          projectId: question.projectId,
        },
        unanswered ? 'question dismissed' : 'question answered',
      );
      return c.json(question);
    }

    // Craftbook dependency requests also hold the originating MCP call
    // open. The catalog route polls this answer and performs the install
    // itself after Allow, so seeding a second model turn here would race
    // the still-live invocation and duplicate the user's request.
    if (question.intent?.kind === 'toolset-install-approval') {
      const intent = question.intent;
      const declined = question.answer?.declined === true;
      const approved = !declined && (question.answer?.selectedChoices ?? []).includes(0);
      ctx.chat.recordSessionIntent(
        {
          sessionId: question.sessionId,
          gezelId: question.gezelId,
          projectId: question.projectId,
        },
        approved ? `approved: install ${intent.toolsetId}` : `denied: install ${intent.toolsetId}`,
      );
      return c.json(question);
    }

    // Night-shift-review questions are a synthesized morning summary —
    // no live session (sessionId is '') and nothing to arm. Answering
    // (Dismiss) just collapses the card everywhere.
    if (question.intent?.kind === 'night-shift-review') {
      return c.json(question);
    }

    // Task-paused cards are the same shape: service-synthesized, no live
    // session. Dismiss collapses the card; "Try again" (choice 1) also
    // restarts the task. Fixing it otherwise happens through "Open task".
    // Task-finished cards point at the wrap-up thread only for "Open in
    // chat"; dismissing one must not seed a turn there.
    if (question.intent?.kind === 'task-paused' || question.intent?.kind === 'task-finished') {
      // Choice 1 on a pause card is "Try again": the same restart the task
      // page offers. The card still collapses if the retry is held.
      const tryAgain =
        question.intent.kind === 'task-paused' &&
        (question.answer?.selectedChoices ?? []).includes(1) &&
        question.answer?.declined !== true;
      const ref = tryAgain && question.taskRef ? parseTaskRef(question.taskRef) : null;
      if (ref) {
        await retryPausedTask(ctx, ref.projectId, ref.num).catch((err) =>
          log.warn(`[questions] try-again failed for ${question.taskRef}:`, err),
        );
      }
      return c.json(question);
    }

    // An owner step: the answer IS the owner's action on the task — approve
    // it, or send the work back with their note. There is no session to seed.
    if (question.intent?.kind === 'step-awaits-owner') {
      try {
        await answerOwnerStep(ctx.tasks, question);
      } catch (err) {
        // The card still collapses; the task page shows where the step stands.
        log.warn(`[questions] owner-step answer failed for ${question.intent.taskRef}:`, err);
      }
      return c.json(question);
    }

    // Schedule-approval questions come from project-type adoption —
    // there is no live session to seed (sessionId is ''). Approving
    // arms the paused host: the cron update re-derives `nextTickAt`
    // from NOW (otherwise the stale creation-time tick would fire
    // immediately on arm), then the status flips to active. Declining
    // leaves it paused; the Tasks view remains the manual enable path.
    if (question.intent?.kind === 'schedule-approval') {
      const intent = question.intent;
      const declined = question.answer?.declined === true || question.answer?.silentSkip === true;
      const approved = !declined && (question.answer?.selectedChoices ?? []).includes(0);
      if (approved && question.taskRef) {
        const ref = parseTaskRef(question.taskRef);
        if (ref) {
          try {
            await ctx.tasks.update(ref.projectId, ref.num, {
              cron: {
                expression: intent.cron,
                ...(intent.overlap ? { overlap: intent.overlap } : {}),
              },
            });
            await ctx.tasks.setStatus(ref.projectId, ref.num, 'active');
          } catch (err) {
            // Host deleted or otherwise unarmable — collapse the card
            // anyway; the Tasks view is the source of truth.
            log.warn(`[questions] schedule-approval arm failed for ${question.taskRef}:`, err);
          }
        }
      }
      return c.json(question);
    }

    // Silent skip: user dismissed the card but doesn't want the
    // gezel to do anything in response. Persist + emit the answered
    // event (so the card collapses everywhere) but skip seed
    // delivery — the gezel's session is left as-is. Its turn
    // already ended when it called `ask_user_question`; without the
    // synthetic user message, no new turn fires.
    if (question.answer?.silentSkip) {
      return c.json(question);
    }

    // Fire-and-forget: route the answer back into the asking gezel's
    // session. `deliverQuestionAnswer` is patient (busy-retry) and
    // tolerates a deleted session, so the HTTP response can return
    // promptly without waiting on the gezel's reply turn.
    //
    // Specialized-intent questions override the default seed: an
    // `npm-install-approval` answer maps its chosen button to an
    // actual install (or decline record), and the follow-up text is
    // about the install result rather than the raw answer.
    let seed: string;
    if (question.intent?.kind === 'workspace-write-permission') {
      seed = workspacePermissionAnswerSeed(question);
    } else if (question.intent?.kind === 'npm-install-approval') {
      const decisions = resolveNpmInstallDecisions(question);
      seed = await applyNpmInstallApprovals(ctx.store, ctx.home, question.projectId, decisions);
    } else if (question.intent?.kind === 'command-approval') {
      seed = await applyCommandApprovalAnswer({
        home: ctx.home,
        projectId: question.projectId,
        intent: question.intent,
        answer: question.answer,
      });
    } else {
      seed = formatAnswerSeed(question);
    }
    // npm-install-approval follow-ups coalesce in the session queue.
    // When the user approves a multi-package install, each package
    // completion produces its own `[npm_install follow-up: …]` seed,
    // and those pile up as separate turns otherwise. Merging them
    // into one turn is more efficient AND reads more naturally: the
    // gezel sees "10 packages installed" in a single batch rather
    // than reacting 10 times. Regular answers stay uncoalesced —
    // they usually represent distinct user decisions.
    const coalescable = question.intent?.kind === 'npm-install-approval';
    void ctx.chat
      .deliverQuestionAnswer({
        sessionId: question.sessionId,
        seed,
        ...(coalescable ? { coalescable: true } : {}),
      })
      .catch((err) => {
        log.error('[questions] answer delivery failed:', err);
      });

    return c.json(question);
  });

  return app;
}

function truncate(s: string, n: number): string {
  const collapsed = s.replace(/\s+/g, ' ').trim();
  return collapsed.length > n ? `${collapsed.slice(0, n - 1)}…` : collapsed;
}

/**
 * Turn an answered `npm-install-approval` question into a flat list of
 * per-package decisions. Three shapes to handle:
 *   - Batch answers (new UI): `answer.npmInstallDecisions` is the source
 *     of truth.
 *   - Legacy single-package answers (old UI): a selectedChoices of [0]
 *     (Install), [1] (Install and always allow), or [2] (Decline); fall
 *     back to decline if the user dismissed the card.
 *   - Dismissed without a decision: every package → decline, safest
 *     default.
 */
function resolveNpmInstallDecisions(question: Question): Array<{
  package: string;
  version: string;
  decision: 'install' | 'always' | 'decline';
}> {
  const packages = intentPackages(question.intent);
  const batch = question.answer?.npmInstallDecisions;
  if (batch && batch.length > 0) {
    const packageSet = new Set(packages.map((p) => `${p.package}@${p.version}`));
    return batch.filter((d) => packageSet.has(`${d.package}@${d.version}`));
  }
  const legacyChoice = (() => {
    if (question.answer?.declined) return 'decline' as const;
    const first = question.answer?.selectedChoices?.[0];
    if (first === 0) return 'install' as const;
    if (first === 1) return 'always' as const;
    return 'decline' as const;
  })();
  return packages.map((p) => ({
    package: p.package,
    version: p.version,
    decision: legacyChoice,
  }));
}
