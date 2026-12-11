import { randomUUID } from 'node:crypto';
import {
  CancelSessionTurnRequestSchema,
  type ChatSessionSource,
  CreateChatSessionRequestSchema,
  GEZEL_VERSION,
  InterruptSessionRequestSchema,
  IntroduceCrewRequestSchema,
  type IntroduceCrewResponse,
  LaunchTaskFromSessionRequestSchema,
  type LaunchTaskFromSessionResponse,
  type ProviderName,
  ProviderNameSchema,
  SearchSessionsRequestSchema,
  SendToSessionRequestSchema,
  TurnIntentPreviewRequestSchema,
  UpdateQueuedMessageRequestSchema,
  buildAtifTrajectory,
  composeCraftbookLaunch,
  createLogger,
  deriveTaskTitle,
  errorMessageWithCause,
  getEngagementMode,
  isEngagementAllowed,
  isSafeEntityId,
  nowIso,
  parseTaskRef,
  rewritePromptDraftFileRefs,
  stringifyCraftbookParamValues,
} from '@bendyline/gezel';
import { Hono } from 'hono';
import { sessionModelFitNow } from '../../chat/model-fit-now.js';
import { chatLaunchInvocationKey } from '../../tasks/chat-launch-key.js';
import { launchErrorResponse } from '../../tasks/launcher.js';
import { pauseTaskStoppedByUser } from '../../tasks/step-pause.js';
import { isOwnerCaller } from '../auth.js';
import type { ServiceContext } from '../context.js';
import { withoutKeptLocalSessions } from '../kept-local-gate.js';
import { noteMessageSurface } from './app-tools.js';

const log = createLogger('http');

/**
 * A session's chosen model, `<provider>:<model>`. The provider ends at the
 * first colon: a model server's ids carry slashes, an Ollama tag a colon.
 */
export function parseChosenModel(value: string): { provider: ProviderName; model: string } | null {
  const colon = value.indexOf(':');
  if (colon <= 0) return null;
  const provider = ProviderNameSchema.safeParse(value.slice(0, colon).trim());
  const modelId = value.slice(colon + 1).trim();
  if (!provider.success || modelId.length === 0) return null;
  return { provider: provider.data, model: modelId };
}

async function externalReadOnlySource(
  ctx: ServiceContext,
  sessionId: string,
): Promise<ChatSessionSource | null> {
  const record = await ctx.chat.getSessionRecord(sessionId);
  return record?.source?.kind === 'external' && record.source.readOnly ? record.source : null;
}

function externalReadOnlyError(source: ChatSessionSource) {
  return {
    error: `This conversation is controlled by ${source.appName} and is read-only in Gezel.`,
    code: 'external_session_read_only',
  };
}

export function sessionRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const gezelId = c.req.query('gezel') || undefined;
    const projectId = c.req.query('project') || undefined;
    // `subject` (repeatable): only threads about these app items — the
    // Office pane asks for its document's path key and its own surface key.
    const subjectKeys = new Set(c.req.queries('subject') ?? []);
    // `craftbook`: only the threads editing this craftbook (its AI assist).
    const craftbookRef = c.req.query('craftbook') || undefined;
    const sessions = await ctx.chat.listSessions({ gezelId, projectId });
    return c.json({
      sessions: sessions.filter(
        (s) =>
          (subjectKeys.size === 0 || (s.subject && subjectKeys.has(s.subject.key))) &&
          (!craftbookRef || s.craftbookRef === craftbookRef),
      ),
    });
  });

  app.post('/', async (c) => {
    const body = CreateChatSessionRequestSchema.parse(await c.req.json());
    // A display name or a stale id is the caller's mistake. Unchecked, the
    // id assertion in the path helpers threw a TypeError that surfaced as a
    // bare 500 (`gezel run --gezel "Ship Tester"`, 2026-10-15 npm audit).
    if (!isSafeEntityId(body.gezelId)) {
      return c.json(
        { error: `invalid gezel id ${JSON.stringify(body.gezelId)}`, code: 'invalid_entity_id' },
        400,
      );
    }
    if (!(await ctx.store.getGezel(body.gezelId))) {
      return c.json({ error: `gezel ${body.gezelId} not found`, code: 'gezel_not_found' }, 404);
    }
    const { model, ...request } = body;
    // Choosing a provider the gezel was never given, or keeping a trace of
    // every tool result, is the person's call, never an approved app's.
    if (
      (model !== undefined || body.reasoningEffort !== undefined || body.recordTrajectory) &&
      !isOwnerCaller(c)
    ) {
      return c.json(
        {
          error:
            "only the person's own app or CLI may choose a session's model or record its trajectory",
          code: 'owner_only',
        },
        403,
      );
    }
    const chosenModel = model === undefined ? undefined : parseChosenModel(model);
    if (chosenModel === null) {
      return c.json(
        {
          error: `model ${JSON.stringify(model)} is not <provider>:<model> for a provider this build knows (for example openai-compatible:my-server/qwen4)`,
          code: 'invalid_model',
        },
        400,
      );
    }
    const session = await ctx.chat.createSession({
      ...request,
      ...(chosenModel ? { chosenModel } : {}),
    });
    return c.json(session, 201);
  });

  // Register before `/:id` — Hono matches in insertion order, and
  // /:id would otherwise swallow `/search` as `id = 'search'`.
  app.get('/search', async (c) => {
    const params = SearchSessionsRequestSchema.parse({
      q: c.req.query('q'),
      gezel: c.req.query('gezel') || undefined,
      project: c.req.query('project') || undefined,
      maxResults: c.req.query('maxResults')
        ? Number.parseInt(c.req.query('maxResults')!, 10)
        : undefined,
    });
    const results = await ctx.globalIndex.searchSessions(params.q, {
      ...(params.gezel ? { gezelId: params.gezel } : {}),
      ...(params.project ? { projectId: params.project } : {}),
      ...(params.maxResults ? { maxResults: params.maxResults } : {}),
    });
    const status = await ctx.globalIndex.status();
    const shown = await withoutKeptLocalSessions(ctx, c, results, (r) => r.sessionId);
    return c.json({ results: shown, engine: status.available ? 'fts' : 'unavailable' });
  });

  // Register before `/:id` — Hono matches in insertion order, and
  // /:id would otherwise swallow `/inflight` as `id = 'inflight'`
  // and return 404. Surfaced as spurious console errors in the UI
  // ("Failed to load /api/sessions/inflight: 404").
  app.get('/inflight', async (c) => {
    const projectId = c.req.query('project') || undefined;
    const gezelId = c.req.query('gezel') || undefined;
    const all = ctx.chat.listInflight();
    const filtered = all.filter(
      (e) =>
        (projectId === undefined || e.projectId === projectId) &&
        (gezelId === undefined || e.gezelId === gezelId),
    );
    return c.json({ inflight: filtered });
  });

  // Register before `/:id`: this is a composer planning endpoint, not a
  // session id. It also works before the first session exists.
  app.post('/turn-intent-preview', async (c) => {
    const body = TurnIntentPreviewRequestSchema.parse(await c.req.json());
    try {
      return c.json(await ctx.chat.previewTurnIntent(body));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('not found')) return c.json({ error: message }, 404);
      if (message.includes('does not match')) return c.json({ error: message }, 409);
      throw err;
    }
  });

  // Register before `/:id` for the same insertion-order reason as
  // `/inflight` above. Live per-session progress counters — in-memory,
  // reset on daemon restart. Consumed by the eval harness (instead of
  // scraping daemon logs) and by stall diagnostics.
  app.get('/telemetry', (c) => {
    const projectId = c.req.query('project') || undefined;
    const gezelId = c.req.query('gezel') || undefined;
    const sessions = ctx.chat.listSessionTelemetry({
      ...(projectId ? { projectId } : {}),
      ...(gezelId ? { gezelId } : {}),
    });
    return c.json({ version: 1, capturedAt: Date.now(), sessions });
  });

  // Install-wide panic stop. Register before `/:id` so Hono does not treat
  // `emergency-stop` as a session id. This remains on the per-user product
  // daemon: the machine engine broker deliberately has no chat or config
  // authority. ChatManager switches its runtime gate to reactive before its
  // first await; this route then persists the same mode while cancellations
  // unwind, preventing autonomous work from racing back in.
  app.post('/emergency-stop', async (c) => {
    const stopPromise = ctx.chat.emergencyStop();
    // Cameras stop watching and stay paused until the person resumes each
    // one; a sound a lookout is playing stops now.
    ctx.lookouts?.stopSounds();
    // A page capture in flight closes its browser now.
    ctx.connectors?.cancelPasses({}, 'emergency stop');
    void ctx.websites?.closeAll();
    const camerasStopped = (ctx.liveConnectors?.emergencyStop() ?? Promise.resolve(0)).catch(
      (err) => {
        log.warn(
          `[sessions] emergency-stop could not pause cameras: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 0;
      },
    );
    try {
      const previous = await ctx.store.readConfig();
      if (previous.aiEngagementMode !== 'reactive') {
        await ctx.store.writeConfig({ aiEngagementMode: 'reactive' });
        await ctx.history
          .log({
            kind: 'config.engagementMode.changed',
            summary: `AI engagement mode: ${previous.aiEngagementMode ?? 'proactive'} → reactive`,
            details: { previous: previous.aiEngagementMode ?? 'proactive', next: 'reactive' },
          })
          .catch((err) => {
            log.warn(
              `[sessions] emergency-stop history write failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
      }
      // Re-assert after disk I/O as well as at emergencyStop entry. This
      // closes the narrow startup race where ChatManager's constructor-time
      // config read could resolve with the old mode while this request was
      // persisting the new one.
      ctx.chat.setEngagementMode('reactive');
      const stopped = await stopPromise;
      await camerasStopped;
      return c.json({
        ok: true,
        engagementMode: 'reactive' as const,
        persisted: true,
        ...stopped,
      });
    } catch (err) {
      // The runtime stop still wins even if config persistence fails. Report
      // the partial outcome explicitly: Gezel is reactive for this daemon
      // lifetime, but the user must know the mode may not survive a restart.
      const stopped = await stopPromise;
      const message = err instanceof Error ? err.message : String(err);
      log.error(`[sessions] emergency-stop mode persistence failed: ${message}`);
      return c.json(
        {
          ok: false,
          engagementMode: 'reactive' as const,
          persisted: false,
          ...stopped,
          error: 'Chats were stopped, but Reactive mode could not be saved.',
        },
        500,
      );
    }
  });

  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    const record = await ctx.chat.getSessionRecord(id);
    if (!record) return c.json({ error: 'not found' }, 404);
    return c.json(record);
  });

  // The session's turns as ATIF (`trajectory/atif.ts`), for a benchmark
  // harness that reads `trajectory.json`. It holds every tool result the
  // model saw, so only the person's own app or CLI reads it. `settle=1`
  // waits for a turn in flight to end first.
  app.get('/:id/trajectory', async (c) => {
    if (!isOwnerCaller(c)) {
      return c.json(
        { error: "only the person's own app or CLI may read a trajectory", code: 'owner_only' },
        403,
      );
    }
    const id = c.req.param('id');
    if (!isSafeEntityId(id)) return c.json({ error: 'not found' }, 404);
    const found = await ctx.chat.sessionTrajectory(id, { settle: c.req.query('settle') === '1' });
    if (!found) return c.json({ error: 'not found' }, 404);
    if (!found.record.recordTrajectory) {
      return c.json(
        {
          error: 'this session does not record a trajectory; open it with recordTrajectory: true',
          code: 'not_recorded',
        },
        409,
      );
    }
    const { record, events } = found;
    return c.json(
      buildAtifTrajectory({
        events,
        sessionId: record.id,
        agent: {
          name: 'gezel',
          version: GEZEL_VERSION,
          ...(record.model ? { modelName: `${record.providerName}:${record.model}` } : {}),
        },
        ...(record.reasoningEffort ? { reasoningEffort: record.reasoningEffort } : {}),
      }),
    );
  });

  // Debug snapshot — returns the freshly-computed system prompt + the
  // metadata that drove how it was built. Audience is engineers
  // debugging prompt issues from the UI's debug-mode "copy debug
  // bundle" button. Optional `at=<ISO timestamp>` slices messages
  // with `at <= that` (the assistant message's `at` from
  // ChatMessage); `limit=N` caps the message context window.
  app.get('/:id/debug', async (c) => {
    const id = c.req.param('id');
    const at = c.req.query('at') || undefined;
    const limitStr = c.req.query('limit');
    const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
    try {
      const snapshot = await ctx.chat.getSessionDebug(id, {
        ...(at ? { atMessageTimestamp: at } : {}),
        ...(limit && Number.isFinite(limit) && limit > 0 ? { messageContextLimit: limit } : {}),
      });
      return c.json(snapshot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('not found')) return c.json({ error: message }, 404);
      throw err;
    }
  });

  app.post('/:id/send', async (c) => {
    const id = c.req.param('id');
    const body = SendToSessionRequestSchema.parse(await c.req.json());
    const target = await ctx.chat.getSessionRecord(id);
    if (!target) return c.json({ error: 'not found' }, 404);
    if (target.source?.kind === 'external' && target.source.readOnly) {
      return c.json(externalReadOnlyError(target.source), 409);
    }
    const cfg = await ctx.store.readConfig();
    if (!isEngagementAllowed(cfg)) {
      return c.json({ error: `engagement mode is ${getEngagementMode(cfg)}; AI is disabled` }, 403);
    }
    // A message written in a prompt draft carries its refs in the draft's own
    // document-relative form. The transcript needs them project-relative, so
    // the rewrite happens once, here, before any dispatch path sees the text —
    // the fan-out copies and the passive CC ghosts must show the same images
    // the sender saw.
    let text = body.message;
    if (body.draftId) {
      const draft = await ctx.promptDrafts.get(target.projectId, body.draftId);
      if (!draft) {
        return c.json(
          { error: 'prompt draft not found in this project', code: 'prompt_draft_not_found' },
          404,
        );
      }
      text = rewritePromptDraftFileRefs(body.message, body.draftId);
    }
    await noteMessageSurface(ctx, c, id);
    // Accept immediately; the live reply streams over /events/chat.
    // Mentioned gezels (if any) get the same verbatim user text in their
    // own session via the fan-out helper — no `from` metadata, so their
    // bubble renders as an ordinary user message. Nudge sends always
    // take the plain branch: the composer never combines a mid-turn
    // nudge with mention fan-out, and fanning out a nudge would engage
    // gezels on a message written to steer a turn they never ran.
    if (body.mentions && body.mentions.length > 0 && body.nudge !== true) {
      ctx.chat.trackBackground(
        ctx.chat
          .sendWithMentions({
            primarySessionId: id,
            text,
            mentionGezelIds: body.mentions,
            ...(body.fileTurnIntent ? { fileTurnIntent: body.fileTurnIntent } : {}),
            ...(body.draftId ? { draftId: body.draftId } : {}),
            ...(body.turnIntent ? { turnIntent: body.turnIntent } : {}),
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            log.warn(`[sessions] send-with-mentions failed for ${id}: ${message}`);
          }),
      );
    } else {
      ctx.chat.trackBackground(
        ctx.chat
          .send(id, text, {
            ...(body.fileTurnIntent ? { fileTurnIntent: body.fileTurnIntent } : {}),
            ...(body.nudge ? { nudge: true } : {}),
            ...(body.draftId ? { draftId: body.draftId } : {}),
            ...(body.turnIntent ? { turnIntent: body.turnIntent } : {}),
            ...(body.imageSettings ? { imageSettings: body.imageSettings } : {}),
            ...(body.imageCues ? { imageCues: body.imageCues } : {}),
          })
          .catch((err) => {
            log.warn(`[sessions] send failed for ${id}: ${errorMessageWithCause(err)}`);
          }),
      );
    }
    // Passive CC fan-out — drops a transcript-only ghost on each
    // listed gezel's session in the primary's project. No provider
    // call (the recipient sees a user-role bubble in their timeline
    // and that's it). Drives the project-chat voorman-CC pattern:
    // when the user @-mention-pivots into a non-voorman gezel, the
    // composer passes the voorman's id here so they still see the
    // message land in their queue without being engaged. Resolved
    // best-effort and fire-and-forget — if a CC target has been
    // deleted between client and server, log it and move on.
    if (body.passiveCcGezelIds && body.passiveCcGezelIds.length > 0) {
      ctx.chat.trackBackground(
        (async () => {
          const primary = await ctx.chat.getSessionRecord(id).catch(() => null);
          if (!primary) return;
          for (const ccId of body.passiveCcGezelIds!) {
            try {
              const ccSession = await ctx.chat.ensureOrCreateSession({
                gezelId: ccId,
                projectId: primary.projectId,
              });
              if (ccSession.id === id) continue;
              await ctx.chat.notifyUserMessage(ccSession.id, text);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              log.warn(`[sessions] passive CC to ${ccId} failed: ${message}`);
            }
          }
        })(),
      );
    }
    // Mark it sent only after dispatch has been accepted. The draft keeps its
    // ORIGINAL text — the rewritten form belongs to the transcript, while the
    // draft stays an editable document whose Files panel still resolves.
    // Best-effort: the message is already on its way, and failing the request
    // now would tell the user their message did not send when it did.
    if (body.draftId) {
      try {
        await ctx.promptDrafts.markSent(target.projectId, body.draftId, {
          sessionId: id,
          content: body.message,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn(`[sessions] marking draft ${body.draftId} sent failed: ${message}`);
      }
    }
    return c.json({ accepted: true, sessionId: id }, 202);
  });

  // The composer's attached task: create the craftbook task from this
  // message without a model turn. The preamble mirrors `/send` exactly —
  // same 404/409/403, same draft lookup and ref rewrite — because the
  // message lands in the thread the same way; only the reply differs.
  app.post('/:id/launch-task', async (c) => {
    const id = c.req.param('id');
    const body = LaunchTaskFromSessionRequestSchema.parse(await c.req.json());
    const target = await ctx.chat.getSessionRecord(id);
    if (!target) return c.json({ error: 'not found' }, 404);
    if (target.source?.kind === 'external' && target.source.readOnly) {
      return c.json(externalReadOnlyError(target.source), 409);
    }
    const cfg = await ctx.store.readConfig();
    if (!isEngagementAllowed(cfg)) {
      return c.json({ error: `engagement mode is ${getEngagementMode(cfg)}; AI is disabled` }, 403);
    }
    let text = body.message;
    if (body.draftId) {
      const draft = await ctx.promptDrafts.get(target.projectId, body.draftId);
      if (!draft) {
        return c.json(
          { error: 'prompt draft not found in this project', code: 'prompt_draft_not_found' },
          404,
        );
      }
      text = rewritePromptDraftFileRefs(body.message, body.draftId);
    }
    const { launch } = body;
    const book = await ctx.tasks.describeCraftbook(target.projectId, launch.craftbookId, {
      ...(launch.craftbookSourceId ? { sourceId: launch.craftbookSourceId } : {}),
    });
    if (!book) {
      return c.json(
        { error: `craftbook "${launch.craftbookId}" is not available in this project` },
        404,
      );
    }
    const composed = composeCraftbookLaunch({
      message: text,
      craftbookName: book.name,
      paramSchema: book.paramSchema,
      params: stringifyCraftbookParamValues(launch.params),
    });
    const craftbookInvocationKey = chatLaunchInvocationKey({
      sessionId: id,
      ...(body.draftId ? { draftId: body.draftId } : {}),
      message: body.message,
      launch,
    });

    // A retried POST finds the task it already made; the receipt it wrote
    // is the earlier one, and nothing is appended to the thread twice.
    const priorTask = await ctx.taskLauncher.findLive(target.projectId, craftbookInvocationKey);
    if (priorTask) {
      const receipt = [...target.messages]
        .reverse()
        .find(
          (message) =>
            message.synthetic === 'craftbook-launch' &&
            message.toolCalls?.some((call) => call.card?.taskRef === priorTask.ref),
        );
      const receiptIndex = receipt ? target.messages.lastIndexOf(receipt) : -1;
      const userMessage = receiptIndex > 0 ? target.messages[receiptIndex - 1] : undefined;
      if (receipt && userMessage?.role === 'user') {
        const out: LaunchTaskFromSessionResponse = {
          task: priorTask,
          userMessage,
          receipt,
          reused: true,
        };
        return c.json(out, 200);
      }
    }

    // The person's message is written after the task exists (its receipt
    // names the task), so its identity is chosen first and stamped on both.
    const message = { id: randomUUID(), at: nowIso() };
    let task: LaunchTaskFromSessionResponse['task'];
    let dispatched = false;
    try {
      const launched = await ctx.taskLauncher.launch(
        target.projectId,
        {
          // Named for what the person asked for, not for the plan that runs it.
          title: launch.title?.trim() || deriveTaskTitle(text) || book.name,
          description: composed.description,
          craftbookId: launch.craftbookId,
          ...(launch.craftbookSourceId ? { craftbookSourceId: launch.craftbookSourceId } : {}),
          ...(Object.keys(composed.params).length > 0 ? { craftbookParams: composed.params } : {}),
          ...(launch.inputs && Object.keys(launch.inputs).length > 0
            ? { inputs: launch.inputs }
            : {}),
          ...(launch.assignee ? { assignee: launch.assignee } : {}),
          ...(launch.tonight ? { nightShift: { enabled: true } } : {}),
          createdBy: { kind: 'user' },
          launchSessionId: id,
        },
        {
          craftbookInvocationKey,
          dispatchEntry: true,
          requestRef: { sessionId: id, at: message.at, messageId: message.id },
        },
      );
      task = launched.task;
      dispatched = launched.dispatch?.enqueued === true;
    } catch (err) {
      const rejection = launchErrorResponse(err);
      if (rejection) return c.json(rejection.body, rejection.status);
      throw err;
    }

    const recorded = await ctx.chat.recordCraftbookLaunch(id, {
      userText: text,
      ...(body.draftId ? { draftId: body.draftId } : {}),
      task,
      message,
    });
    if (body.draftId) {
      try {
        await ctx.promptDrafts.markSent(target.projectId, body.draftId, {
          sessionId: id,
          content: body.message,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn(`[sessions] marking draft ${body.draftId} sent failed: ${message}`);
      }
    }
    // No history kind of its own: `task.created` (from the manager) and
    // `task.entry.dispatched` (from the dispatch) already record the launch,
    // and a new kind would put every gilde release between this branch and
    // green — the generated schemas carry the enum.
    log.info(
      `[chat] craftbook-launch session=${id} task=${task.ref} craftbook=${launch.craftbookId} reused=false dispatched=${dispatched}`,
    );
    const out: LaunchTaskFromSessionResponse = {
      task,
      userMessage: recorded.userMessage,
      receipt: recorded.receipt,
      reused: false,
    };
    return c.json(out, 201);
  });

  // A hiring tool's follow-up: introduce the gezels this session's turn just
  // hired, in the thread the person reads. Answered at once: the card waits
  // for the hiring turn to reply, and that turn is waiting on this call.
  app.post('/:id/crew-introduction', async (c) => {
    const id = c.req.param('id');
    const body = IntroduceCrewRequestSchema.parse(await c.req.json());
    if (!(await ctx.chat.getSessionRecord(id))) return c.json({ error: 'not found' }, 404);
    void ctx.chat
      .postHireIntroduction(id, body.gezelIds)
      .catch((err) => log.warn(`[http] crew introduction failed for ${id}: ${String(err)}`));
    const out: IntroduceCrewResponse = { accepted: true };
    return c.json(out, 202);
  });

  // Read by the failed-turn card after a capacity denial: whether Retry can
  // help yet, and which model already on this computer would start instead.
  app.get('/:id/model-fit', async (c) => {
    const fit = await sessionModelFitNow(
      { store: ctx.store, chat: ctx.chat, catalog: ctx.catalog },
      c.req.param('id'),
    );
    return fit ? c.json(fit) : c.json({ error: 'not found' }, 404);
  });

  app.post('/:id/retry', async (c) => {
    const id = c.req.param('id');
    const target = await ctx.chat.getSessionRecord(id);
    if (!target) return c.json({ error: 'not found' }, 404);
    if (target.source?.kind === 'external' && target.source.readOnly) {
      return c.json(externalReadOnlyError(target.source), 409);
    }
    const cfg = await ctx.store.readConfig();
    if (!isEngagementAllowed(cfg)) {
      return c.json({ error: `engagement mode is ${getEngagementMode(cfg)}; AI is disabled` }, 403);
    }
    try {
      const result = await ctx.chat.retryLastTurn(id);
      return c.json(result, 202);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 409);
    }
  });

  app.post('/:id/reset', async (c) => {
    const id = c.req.param('id');
    const source = await externalReadOnlySource(ctx, id);
    if (source) return c.json(externalReadOnlyError(source), 409);
    await ctx.chat.reset(id);
    return c.json({ ok: true });
  });

  app.post('/:id/compact', async (c) => {
    const id = c.req.param('id');
    const source = await externalReadOnlySource(ctx, id);
    if (source) return c.json(externalReadOnlyError(source), 409);
    const cfg = await ctx.store.readConfig();
    // Compaction is an LLM one-shot on the session's own provider, so it is
    // AI work and answers to the engagement switch like any other turn.
    if (!isEngagementAllowed(cfg)) {
      return c.json({ error: `engagement mode is ${getEngagementMode(cfg)}; AI is disabled` }, 403);
    }
    const result = await ctx.chat.compactSessionNow(id);
    if (result.reason === 'not-found') return c.json({ error: 'not found' }, 404);
    if (!result.compacted) {
      const message =
        result.reason === 'busy'
          ? 'This thread is mid-turn — wait for it to finish, then compact.'
          : result.reason === 'too-short'
            ? 'This thread is too short to compact; there is nothing older to summarize yet.'
            : result.reason === 'unsupported'
              ? 'This thread’s model keeps its own history, so there is nothing here to compact.'
              : 'Compaction could not summarize this thread. The runtime will still fit the prompt on the next turn.';
      return c.json({ error: message, code: result.reason }, 409);
    }
    return c.json(result);
  });

  app.get('/:id/inflight', async (c) => {
    const info = ctx.chat.inflightInfo(c.req.param('id'));
    return c.json({ inflight: info });
  });

  app.get('/:id/telemetry', (c) => {
    const telemetry = ctx.chat.sessionTelemetry(c.req.param('id'));
    return c.json({ telemetry });
  });

  app.post('/:id/cancel', async (c) => {
    const id = c.req.param('id');
    const body = CancelSessionTurnRequestSchema.parse(await c.req.json().catch(() => ({})));
    const source = await externalReadOnlySource(ctx, id);
    if (source) return c.json(externalReadOnlyError(source), 409);
    const res = await ctx.chat.cancelInflight(id, 'user-stop');
    // Ending the turn is not enough to stop a task: the stuck-step sweep and
    // a restart both pick an active step back up. Pause it instead.
    let taskPaused = false;
    if (body.stopTask) {
      const record = await ctx.chat.getSessionRecord(id).catch(() => null);
      const ref = record?.taskRef ? parseTaskRef(record.taskRef) : null;
      if (ref && record?.taskRef && record.stepId) {
        taskPaused = await pauseTaskStoppedByUser(ctx.tasks, {
          ...ref,
          stepId: record.stepId,
          taskRef: record.taskRef,
        });
      }
    }
    return c.json({ ...res, ...(taskPaused ? { taskPaused } : {}) });
  });

  // Interrupt: cancel the in-flight turn (salvaged exactly like
  // /cancel) and run `message` immediately, ahead of any queued
  // entries. Same fire-and-forget 202 shape as /send — the reply
  // streams over /events/chat. On an idle session this degrades to a
  // plain send.
  app.post('/:id/interrupt', async (c) => {
    const id = c.req.param('id');
    const body = InterruptSessionRequestSchema.parse(await c.req.json());
    const source = await externalReadOnlySource(ctx, id);
    if (source) return c.json(externalReadOnlyError(source), 409);
    const cfg = await ctx.store.readConfig();
    if (!isEngagementAllowed(cfg)) {
      return c.json({ error: `engagement mode is ${getEngagementMode(cfg)}; AI is disabled` }, 403);
    }
    // Same draft contract as /send: rewrite the refs, stamp the message,
    // mark the draft sent. An interrupt is still a message the user wrote.
    let interruptText = body.message;
    if (body.draftId) {
      const record = await ctx.chat.getSessionRecord(id).catch(() => null);
      const draft = record
        ? await ctx.promptDrafts.get(record.projectId, body.draftId).catch(() => null)
        : null;
      if (!draft) {
        return c.json(
          { error: 'prompt draft not found in this project', code: 'prompt_draft_not_found' },
          404,
        );
      }
      interruptText = rewritePromptDraftFileRefs(body.message, body.draftId);
      await ctx.promptDrafts
        .markSent(record!.projectId, body.draftId, { sessionId: id, content: body.message })
        .catch((err) => {
          log.warn(`[sessions] marking draft sent failed: ${String(err)}`);
        });
    }
    await noteMessageSurface(ctx, c, id);
    ctx.chat.trackBackground(
      ctx.chat
        .interruptWithMessage(id, interruptText, body.draftId ? { draftId: body.draftId } : {})
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          log.warn(`[sessions] interrupt failed for ${id}: ${message}`);
        }),
    );
    return c.json({ accepted: true, sessionId: id }, 202);
  });

  // Full-text snapshot of the session's pending queue — the ghost
  // bubbles' edit affordance loads from here (the SSE event only
  // carries a truncated preview). Lenient like the DELETE below:
  // an idle or unknown session returns an empty list.
  app.get('/:id/queue', (c) => {
    const sessionId = c.req.param('id');
    return c.json({ sessionId, entries: ctx.chat.listSessionQueue(sessionId) });
  });

  // Edit a queued entry in place (FIFO position preserved). 404 when
  // the entry already started or was discarded — the UI treats that
  // as "the moment passed" and drops its editor.
  app.patch('/:id/queue/:queueId', async (c) => {
    const sessionId = c.req.param('id');
    const queueId = c.req.param('queueId');
    const body = UpdateQueuedMessageRequestSchema.parse(await c.req.json());
    const entry = ctx.chat.updateQueuedMessage(sessionId, queueId, body.message);
    if (!entry) {
      return c.json({ error: 'queued message not found (already started or removed)' }, 404);
    }
    return c.json({ updated: true, entry });
  });

  // Drop a specific queued entry without running it. Used by the
  // in-bubble "Discard" action on ghost queue bubbles. Returns
  // `{cancelled: true}` when found + removed, `{cancelled: false}`
  // when the id didn't match (e.g. the entry already started).
  app.delete('/:id/queue/:queueId', async (c) => {
    const sessionId = c.req.param('id');
    const queueId = c.req.param('queueId');
    const cancelled = ctx.chat.cancelQueuedMessage(sessionId, queueId);
    return c.json({ cancelled });
  });

  app.post('/:id/archive', async (c) => {
    const id = c.req.param('id');
    const record = await ctx.chat.archiveSession(id);
    return c.json(record);
  });

  app.delete('/:id', async (c) => {
    const sessionId = c.req.param('id');
    const projectId = (await ctx.chat.getSessionRecord(sessionId).catch(() => null))?.projectId;
    await ctx.chat.deleteSession(sessionId);
    // Pages the person saved "just for this chat" go with it.
    if (projectId) await ctx.websites?.forgetSessionPages(projectId, sessionId).catch(() => {});
    return c.json({ ok: true });
  });

  return app;
}
