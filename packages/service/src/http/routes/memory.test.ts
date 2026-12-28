import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context.js';
import { memoryRoutes } from './memory.js';

function context(
  memory: Record<string, unknown>,
  rest: Record<string, unknown> = {},
): ServiceContext {
  return { memory, ...rest } as unknown as ServiceContext;
}

/** The routes as a caller holding `scopes` reaches them; the person's own app by default. */
function routesFor(ctx: ServiceContext, scopes: string[] = ['root']): Hono {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('auth' as never, { appId: scopes[0], scopes } as never);
    await next();
  });
  app.route('/', memoryRoutes(ctx));
  return app;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'gezel-memory-routes-'));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** A store that knows one gezel and one project, with AI switched on. */
function storeWith(overrides: Record<string, unknown> = {}) {
  let lessons = '';
  const dir = join(scratch, `store-${Math.random().toString(36).slice(2)}`);
  return {
    memorySummaryPath: () => join(dir, 'memories', 'summary.md'),
    readConfig: async () => ({}),
    getGezel: async (id: string) => (id === 'ada' ? { id } : null),
    getProject: async (id: string) => (id === 'default' ? { id } : null),
    readMemoryLessons: async () => lessons,
    writeMemoryLessons: async (_id: string, content: string) => {
      lessons = content;
    },
    ...overrides,
  };
}

describe('memory routes', () => {
  it('returns a successful lexical fallback when semantic search is degraded', async () => {
    const searchAllDetailed = vi.fn(async () => ({
      results: [
        {
          text: 'The launch checklist requires a rollback plan.',
          score: 1,
          day: '2026-08-14',
          scope: 'project',
          id: 'test',
          kind: 'fact',
        },
      ],
      mode: 'lexical' as const,
      degraded: {
        code: 'semantic_search_unavailable' as const,
        message:
          'Semantic memory search is temporarily unavailable; searched saved memory text directly instead.',
      },
    }));
    const app = memoryRoutes(context({ searchAllDetailed }));

    const response = await app.request('/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        gezelId: 'gunnar',
        projectId: 'test',
        query: 'rollback plan',
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      mode: 'lexical',
      degraded: { code: 'semantic_search_unavailable' },
      results: [{ text: 'The launch checklist requires a rollback plan.' }],
    });
    expect(searchAllDetailed).toHaveBeenCalledWith('gunnar', 'test', 'rollback plan', 10);
  });

  it('reports a durable save when semantic indexing is deferred', async () => {
    const save = vi.fn(async () => ({
      status: 'saved' as const,
      indexed: false,
      degraded: {
        code: 'semantic_index_unavailable' as const,
        message: 'Memory was saved, but semantic indexing is temporarily unavailable.',
      },
    }));
    const app = memoryRoutes(context({ save }));

    const response = await app.request('/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        id: 'test',
        text: 'Remember the rollback plan.',
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      status: 'saved',
      indexed: false,
      degraded: { code: 'semantic_index_unavailable' },
    });
  });

  describe('GET /day', () => {
    it('reads a day, and refuses a day that is really a path', async () => {
      const readDay = vi.fn(async () => 'Prefers tea.');
      const app = routesFor(context({ readDay }));
      const good = await app.request('/day?scope=gezel&id=ada&day=2026-12-25');
      expect(await good.json()).toEqual({ content: 'Prefers tea.' });

      const climbing = encodeURIComponent('../../../../projects/other/notes');
      const bad = await app.request(`/day?scope=gezel&id=ada&day=${climbing}`);
      expect(bad.status).toBe(400);
      expect(readDay).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /extract', () => {
    const extracted = {
      outcome: 'extracted' as const,
      memories: [{ scope: 'gezel', kind: 'pref', text: 'Run the tests first.' }],
      saved: 1,
      duplicates: 0,
    };

    it('extracts a session on request and returns what it kept', async () => {
      const extractSessionMemoriesNow = vi.fn(async () => extracted);
      const app = routesFor(
        context({}, { store: storeWith(), chat: { extractSessionMemoriesNow } }),
      );
      const response = await app.request('/extract', post({ sessionId: 'sess-1' }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(extracted);
      expect(extractSessionMemoriesNow).toHaveBeenCalledWith('sess-1');
    });

    it('answers 404 for a session that does not exist and 400 without one', async () => {
      const app = routesFor(
        context({}, { store: storeWith(), chat: { extractSessionMemoriesNow: async () => null } }),
      );
      expect((await app.request('/extract', post({ sessionId: 'gone' }))).status).toBe(404);
      expect((await app.request('/extract', post({}))).status).toBe(400);
    });

    it('previews a transcript through the dry-run path', async () => {
      const previewMemoryExtraction = vi.fn(async () => ({ ...extracted, saved: 0 }));
      const app = routesFor(context({}, { store: storeWith(), chat: { previewMemoryExtraction } }));
      const response = await app.request(
        '/extract',
        post({
          dryRun: true,
          gezelId: 'ada',
          projectId: 'default',
          personMemory: true,
          messages: [
            { role: 'user', content: 'Always run the tests first.' },
            { role: 'assistant', content: 'Will do.' },
          ],
        }),
      );
      expect(response.status).toBe(200);
      expect(previewMemoryExtraction).toHaveBeenCalledWith({
        gezelId: 'ada',
        projectId: 'default',
        personMemory: true,
        messages: [
          expect.objectContaining({ role: 'user', content: 'Always run the tests first.' }),
          expect.objectContaining({ role: 'assistant', content: 'Will do.' }),
        ],
      });
    });

    it('refuses a preview that is not a transcript or names no real gezel', async () => {
      const app = routesFor(
        context({}, { store: storeWith(), chat: { previewMemoryExtraction: vi.fn() } }),
      );
      const preview = (body: Record<string, unknown>) =>
        app.request('/extract', post({ dryRun: true, projectId: 'default', ...body }));
      const turns = [{ role: 'user', content: 'hi' }];
      expect((await preview({ gezelId: 'ada', messages: [] })).status).toBe(400);
      expect(
        (await preview({ gezelId: 'ada', messages: [{ role: 'system', content: 'x' }] })).status,
      ).toBe(400);
      expect((await preview({ gezelId: 'nobody', messages: turns })).status).toBe(404);
      expect(
        (await preview({ gezelId: 'ada', projectId: 'nowhere', messages: turns })).status,
      ).toBe(404);
    });

    it('is the person’s to start: any narrower caller is refused', async () => {
      const extractSessionMemoriesNow = vi.fn();
      const app = routesFor(
        context({}, { store: storeWith(), chat: { extractSessionMemoriesNow } }),
        ['inference'],
      );
      expect((await app.request('/extract', post({ sessionId: 'sess-1' }))).status).toBe(403);
      expect((await app.request('/lessons/distill', post({ gezelId: 'ada' }))).status).toBe(403);
      expect(extractSessionMemoriesNow).not.toHaveBeenCalled();
    });

    it('does nothing while AI is switched off', async () => {
      const extractSessionMemoriesNow = vi.fn();
      const app = routesFor(
        context(
          {},
          {
            store: storeWith({ readConfig: async () => ({ aiEngagementMode: 'off' }) }),
            chat: { extractSessionMemoriesNow },
          },
        ),
      );
      expect((await app.request('/extract', post({ sessionId: 'sess-1' }))).status).toBe(409);
      expect(extractSessionMemoriesNow).not.toHaveBeenCalled();
    });
  });

  describe('GET /status', () => {
    it('says how far memory has read the gezel and its lessons', async () => {
      const memoryStatus = vi.fn(async () => ({
        lastReadAt: '2026-12-04T10:00:00.000Z',
        waitingSessions: 2,
        waitingMessages: 6,
      }));
      const app = routesFor(context({}, { store: storeWith(), chat: { memoryStatus } }));
      const response = await app.request('/status?gezelId=ada');
      expect(await response.json()).toEqual({
        lastReadAt: '2026-12-04T10:00:00.000Z',
        waitingSessions: 2,
        waitingMessages: 6,
      });
      expect((await app.request('/status?gezelId=nobody')).status).toBe(404);
    });
  });

  describe('POST /lessons/distill', () => {
    const NOTES = Array.from(
      { length: 8 },
      (_, i) => `## 10:0${i} [pref]\n\nLesson number ${i}: run the whole suite before a claim.\n`,
    ).join('\n');
    const entries = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        text: `Lesson number ${i}: run the whole suite before a claim.`,
        scope: 'gezel',
        id: 'ada',
        day: '2026-12-04',
        at: `2026-12-04T10:0${i}`,
        kind: 'pref',
      }));

    it('distills now and returns the saved document', async () => {
      const store = storeWith();
      const oneShotCompletion = vi.fn(async () => '- Run the whole suite before a claim.');
      const app = routesFor(
        context(
          { allEntries: async () => entries(8) },
          { store, chat: { oneShotCompletion }, history: { log: async () => {} } },
        ),
      );
      const response = await app.request('/lessons/distill', post({ gezelId: 'ada' }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        updated: true,
        content: '- Run the whole suite before a claim.\n',
      });
      expect(await store.readMemoryLessons()).toBe('- Run the whole suite before a claim.\n');
    });

    it('says why nothing was written when the gezel has too few notes', async () => {
      const oneShotCompletion = vi.fn();
      const app = routesFor(
        context(
          { allEntries: async () => entries(1) },
          { store: storeWith(), chat: { oneShotCompletion }, history: { log: async () => {} } },
        ),
      );
      const response = await app.request('/lessons/distill', post({ gezelId: 'ada' }));
      expect(await response.json()).toEqual({
        updated: false,
        reason: 'too-few-notes',
        content: '',
      });
      expect(oneShotCompletion).not.toHaveBeenCalled();
    });

    it('drafts from supplied notes on a dry run and writes nothing', async () => {
      const store = storeWith();
      const app = routesFor(
        context({}, { store, chat: { oneShotCompletion: async () => '- Draft lesson.' } }),
      );
      const response = await app.request(
        '/lessons/distill',
        post({ gezelId: 'ada', dryRun: true, notes: NOTES }),
      );
      expect(await response.json()).toEqual({ updated: false, content: '- Draft lesson.\n' });
      expect(await store.readMemoryLessons()).toBe('');
    });

    it('answers 404 for a gezel that does not exist', async () => {
      const app = routesFor(context({}, { store: storeWith(), chat: {} }));
      expect((await app.request('/lessons/distill', post({ gezelId: 'nobody' }))).status).toBe(404);
    });
  });
});
