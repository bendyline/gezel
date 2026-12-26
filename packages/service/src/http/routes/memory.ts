import {
  type ChatMessage,
  MemorySearchRequestSchema,
  isEngagementAllowed,
  parseHarnessAppId,
} from '@bendyline/gezel';
import { type Context, Hono } from 'hono';
import {
  type MemoryScope,
  type MemorySource,
  USER_MEMORY_ID,
  isMemoryKind,
  isMemoryScope,
  parseMemoryDay,
  withoutKeptMemories,
} from '../../memory/daily-markdown.js';
import { draftLessons, runLessonsDistillation } from '../../memory/lessons.js';
import { readMemoryMaintenanceState } from '../../memory/maintenance-state.js';
import { isOwnerCaller } from '../auth.js';
import type { ServiceContext } from '../context.js';
import { callerKeptTag, callerRunsHere, markKeptLocalTags } from '../kept-local-gate.js';

const MEMORY_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MEMORY_ID_PATTERN = /^(?!\.{1,2}$)[^/\\]+$/;

/** The scope a request names, defaulting to the gezel's own as it always has. */
function requestScope(value: string | undefined): MemoryScope {
  return isMemoryScope(value) ? value : 'gezel';
}

/** The person's memories have one owner; any other scope is named by its id. */
function scopeId(scope: MemoryScope, id: string): string {
  return scope === 'user' ? USER_MEMORY_ID : id;
}

const OWNER_ONLY = 'Memory extraction and lessons distillation are started by the person.';

/** A transcript sent for a preview: far more than the extractor's window holds. */
const PREVIEW_MAX_MESSAGES = 400;

/** The `{ role, content }` turns of a preview request, or null when it is not a transcript. */
function previewMessages(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > PREVIEW_MAX_MESSAGES) {
    return null;
  }
  const at = new Date().toISOString();
  const messages: ChatMessage[] = [];
  for (const entry of value) {
    const { role, content } = (entry ?? {}) as Record<string, unknown>;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') return null;
    messages.push({ role, content, at });
  }
  return messages;
}

function requestSource(value: unknown): MemorySource | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { project, gezel } = value as Record<string, unknown>;
  const source: MemorySource = {
    ...(typeof project === 'string' && project ? { project } : {}),
    ...(typeof gezel === 'string' && gezel ? { gezel } : {}),
  };
  return source.project || source.gezel ? source : undefined;
}

export function memoryRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();

  /** A day file as this caller may read it: no kept-local entries for a model elsewhere. */
  const forCaller = async (c: Context, content: string): Promise<string> => {
    if (!(await callerRunsHere(ctx, c))) return withoutKeptMemories(content);
    await markKeptLocalTags(
      ctx,
      c,
      parseMemoryDay(content).flatMap((b) => (b.source?.kept ? [b.source.kept] : [])),
    );
    return content;
  };

  app.post('/search', async (c) => {
    const body = MemorySearchRequestSchema.parse(await c.req.json());
    const outcome = await ctx.memory.searchAllDetailed(
      body.gezelId,
      body.projectId,
      body.query,
      body.topK ?? 10,
    );
    if (!(await callerRunsHere(ctx, c))) {
      return c.json({ ...outcome, results: outcome.results.filter((r) => !r.source?.kept) });
    }
    await markKeptLocalTags(
      ctx,
      c,
      outcome.results.flatMap((r) => (r.source?.kept ? [r.source.kept] : [])),
    );
    return c.json(outcome);
  });

  app.post('/save', async (c) => {
    const body = (await c.req.json()) as {
      scope?: string;
      id: string;
      text: string;
      kind?: string;
      source?: unknown;
    };
    if (!isMemoryScope(body.scope)) return c.json({ error: 'invalid scope' }, 400);
    const kind = isMemoryKind(body.kind) ? body.kind : 'fact';
    // An outside AI app's save is stamped with the app by the daemon, never by
    // the request: project memory reaches every gezel's prompt in that project,
    // so where it came from has to be legible.
    const harnessApp = parseHarnessAppId(c.get('auth')?.appId ?? '');
    const requested = harnessApp ? { app: harnessApp.client } : requestSource(body.source);
    // A conversation that read kept-local data says so on what it remembers.
    const kept = await callerKeptTag(ctx, c);
    const source = kept ? { ...requested, kept } : requested;
    const outcome = await ctx.memory.save(
      body.scope,
      scopeId(body.scope, body.id),
      body.text,
      kind,
      source,
    );
    return c.json({ ok: true, ...outcome });
  });

  app.get('/recent', async (c) => {
    const scope = requestScope(c.req.query('scope'));
    const id = scopeId(scope, c.req.query('id') ?? '');
    const days = Number.parseInt(c.req.query('days') ?? '7', 10);
    return c.json({ content: await forCaller(c, await ctx.memory.getRecent(scope, id, days)) });
  });

  app.get('/days', async (c) => {
    const scope = requestScope(c.req.query('scope'));
    const id = scopeId(scope, c.req.query('id') ?? '');
    const days = await ctx.memory.listDays(scope, id);
    return c.json({ days });
  });

  app.get('/day', async (c) => {
    const scope = requestScope(c.req.query('scope'));
    const id = scopeId(scope, c.req.query('id') ?? '');
    const day = c.req.query('day') ?? '';
    // The scope guard checks whose memories these are, never the day, so a
    // day that is really a path would lead out of them.
    if (!MEMORY_DAY_PATTERN.test(day)) {
      return c.json({ error: 'missing or invalid ?day=YYYY-MM-DD' }, 400);
    }
    return c.json({ content: await forCaller(c, await ctx.memory.readDay(scope, id, day)) });
  });

  app.patch('/day', async (c) => {
    const scope = c.req.query('scope');
    const day = c.req.query('day') ?? '';
    if (!isMemoryScope(scope)) {
      return c.json({ error: 'missing or invalid ?scope=' }, 400);
    }
    const id = scopeId(scope, c.req.query('id') ?? '');
    if (!MEMORY_ID_PATTERN.test(id)) return c.json({ error: 'missing or invalid ?id=' }, 400);
    if (!MEMORY_DAY_PATTERN.test(day)) {
      return c.json({ error: 'missing or invalid ?day=YYYY-MM-DD' }, 400);
    }
    const target =
      scope === 'user'
        ? true
        : scope === 'project'
          ? await ctx.store.getProject(id)
          : await ctx.store.getGezel(id);
    if (!target) return c.json({ error: `${scope} not found` }, 404);
    const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
    if (typeof body?.content !== 'string') {
      return c.json({ error: 'content must be a string' }, 400);
    }
    const { indexed } = await ctx.memory.replaceDay(scope, id, day, body.content);
    return c.json({ ok: true, indexed });
  });

  app.get('/summary', async (c) => {
    const scope = requestScope(c.req.query('scope'));
    const id = scopeId(scope, c.req.query('id') ?? '');
    const content = await ctx.memory.readSummary(scope, id);
    return c.json({ content });
  });

  app.get('/lessons', async (c) => {
    const gezelId = c.req.query('gezelId') ?? '';
    if (!gezelId) return c.json({ error: 'missing ?gezelId=' }, 400);
    const content = await ctx.store.readMemoryLessons(gezelId);
    return c.json({ content });
  });

  // The person's own edit. Lines under a `## Pinned` heading survive every
  // later distillation word for word; the rest is refreshed from new notes.
  app.put('/lessons', async (c) => {
    const gezelId = c.req.query('gezelId') ?? '';
    if (!MEMORY_ID_PATTERN.test(gezelId)) return c.json({ error: 'missing ?gezelId=' }, 400);
    if (!(await ctx.store.getGezel(gezelId))) return c.json({ error: 'gezel not found' }, 404);
    const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
    if (typeof body?.content !== 'string') {
      return c.json({ error: 'content must be a string' }, 400);
    }
    await ctx.store.writeMemoryLessons(gezelId, body.content);
    return c.json({ ok: true });
  });

  // What a conversation leaves in memory, on request rather than on the
  // automatic pass's schedule. With `sessionId`, that session's unread
  // messages are extracted and saved and its cursor moves. With `dryRun` and
  // a transcript, the same prompt, model and parser run and nothing is saved.
  // The person's to start: it spends model time and decides what the crew is
  // told from then on. The scope guard also denies it to session tokens.
  app.post('/extract', async (c) => {
    if (!isOwnerCaller(c)) return c.json({ error: OWNER_ONLY }, 403);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    if (!isEngagementAllowed(await ctx.store.readConfig())) {
      return c.json({ error: 'AI is turned off in Settings.' }, 409);
    }
    if (body.dryRun === true) {
      const messages = previewMessages(body.messages);
      if (!messages) {
        return c.json({ error: 'messages must be a list of { role, content } turns' }, 400);
      }
      const gezelId = typeof body.gezelId === 'string' ? body.gezelId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      if (!(await ctx.store.getGezel(gezelId).catch(() => null))) {
        return c.json({ error: 'gezel not found' }, 404);
      }
      if (!(await ctx.store.getProject(projectId).catch(() => null))) {
        return c.json({ error: 'project not found' }, 404);
      }
      return c.json(
        await ctx.chat.previewMemoryExtraction({
          gezelId,
          projectId,
          messages,
          ...(body.personMemory === true ? { personMemory: true } : {}),
        }),
      );
    }
    if (typeof body.sessionId !== 'string' || !body.sessionId) {
      return c.json({ error: 'missing sessionId' }, 400);
    }
    const result = await ctx.chat.extractSessionMemoriesNow(body.sessionId);
    if (!result) return c.json({ error: 'session not found' }, 404);
    return c.json(result);
  });

  // How far memory has read one gezel's conversations, and how far its
  // lessons have been distilled. For the Memories tab.
  app.get('/status', async (c) => {
    const gezelId = c.req.query('gezelId') ?? '';
    if (!MEMORY_ID_PATTERN.test(gezelId)) return c.json({ error: 'missing ?gezelId=' }, 400);
    if (!(await ctx.store.getGezel(gezelId).catch(() => null))) {
      return c.json({ error: 'gezel not found' }, 404);
    }
    const [status, state] = await Promise.all([
      ctx.chat.memoryStatus(gezelId),
      readMemoryMaintenanceState(ctx.store, 'gezel', gezelId),
    ]);
    return c.json({
      ...status,
      ...(state.lessonsDistilledThrough
        ? { lessonsDistilledThrough: state.lessonsDistilledThrough }
        : {}),
    });
  });

  // Distill a gezel's lessons now instead of on the daily sweep. With
  // `dryRun` and `notes`, the document those notes distill to comes back and
  // nothing is written.
  app.post('/lessons/distill', async (c) => {
    if (!isOwnerCaller(c)) return c.json({ error: OWNER_ONLY }, 403);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const gezelId = typeof body.gezelId === 'string' ? body.gezelId : '';
    if (!MEMORY_ID_PATTERN.test(gezelId)) return c.json({ error: 'missing gezelId' }, 400);
    if (!(await ctx.store.getGezel(gezelId).catch(() => null))) {
      return c.json({ error: 'gezel not found' }, 404);
    }
    const config = await ctx.store.readConfig();
    if (!isEngagementAllowed(config)) {
      return c.json({ error: 'AI is turned off in Settings.' }, 409);
    }
    const oneShot: Parameters<typeof draftLessons>[0]['oneShot'] = (prompt, timeoutMs, opts) =>
      ctx.chat.oneShotCompletion(prompt, timeoutMs, opts);
    if (body.dryRun === true) {
      if (typeof body.notes !== 'string') return c.json({ error: 'notes must be a string' }, 400);
      const draft = await draftLessons({
        oneShot,
        notes: body.notes,
        ...(typeof body.current === 'string' ? { current: body.current } : {}),
        ...(config.memory?.lessons?.maxChars !== undefined
          ? { maxChars: config.memory.lessons.maxChars }
          : {}),
        label: gezelId,
      });
      return c.json({
        updated: false,
        content: draft.content ?? '',
        ...(draft.reason ? { reason: draft.reason } : {}),
      });
    }
    const result = await runLessonsDistillation({
      store: ctx.store,
      memory: ctx.memory,
      oneShot,
      history: ctx.history,
      config,
      gezelId,
    });
    return c.json({ ...result, content: await ctx.store.readMemoryLessons(gezelId) });
  });

  return app;
}
