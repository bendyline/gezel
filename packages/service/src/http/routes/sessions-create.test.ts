import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context.js';
import { parseChosenModel, sessionRoutes } from './sessions.js';

function context() {
  const getGezel = vi.fn(async (id: string) => (id === 'ship-tester' ? { id } : null));
  const createSession = vi.fn(async (body: { gezelId: string }) => ({
    id: 'session-1',
    gezelId: body.gezelId,
  }));
  return {
    getGezel,
    createSession,
    ctx: {
      chat: { createSession },
      store: { getGezel },
    } as unknown as ServiceContext,
  };
}

function post(app: ReturnType<typeof sessionRoutes>, gezelId: string) {
  return app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gezelId }),
  });
}

describe('POST /api/sessions', () => {
  it('answers 400, not 500, for a display name sent as a gezel id', async () => {
    const fixture = context();
    const response = await post(sessionRoutes(fixture.ctx), 'Ship Tester');

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_entity_id' });
    expect(fixture.createSession).not.toHaveBeenCalled();
  });

  it('answers 404 for a gezel that does not exist', async () => {
    const fixture = context();
    const response = await post(sessionRoutes(fixture.ctx), 'nobody');

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'gezel_not_found' });
    expect(fixture.createSession).not.toHaveBeenCalled();
  });

  it('creates the session for an existing gezel', async () => {
    const fixture = context();
    const response = await post(sessionRoutes(fixture.ctx), 'ship-tester');

    expect(response.status).toBe(201);
    expect(fixture.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ gezelId: 'ship-tester' }),
    );
  });
});

function asCaller(ctx: ServiceContext, scopes: string[]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('auth', { appId: 'caller', scopes } as never);
    await next();
  });
  app.route('/', sessionRoutes(ctx));
  return app;
}

function postBody(app: Hono, body: Record<string, unknown>) {
  return app.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('parseChosenModel', () => {
  it('splits on the first colon only', () => {
    expect(parseChosenModel('openai-compatible:meter/Qwen/Qwen4-35B-A3B')).toEqual({
      provider: 'openai-compatible',
      model: 'meter/Qwen/Qwen4-35B-A3B',
    });
    expect(parseChosenModel('ollama:llama3.1:8b')).toEqual({
      provider: 'ollama',
      model: 'llama3.1:8b',
    });
  });

  it('refuses a provider this build does not know, or no model', () => {
    expect(parseChosenModel('Qwen/Qwen4:latest')).toBeNull();
    expect(parseChosenModel('openai:')).toBeNull();
    expect(parseChosenModel(':gpt')).toBeNull();
  });
});

describe('POST /api/sessions with a chosen model', () => {
  it('passes the person their model, effort and trajectory', async () => {
    const fixture = context();
    const response = await postBody(asCaller(fixture.ctx, ['cli']), {
      gezelId: 'ship-tester',
      model: 'openai-compatible:meter/Qwen/Qwen4-35B-A3B',
      reasoningEffort: 'high',
      recordTrajectory: true,
    });
    expect(response.status).toBe(201);
    const args = fixture.createSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args).toMatchObject({
      chosenModel: { provider: 'openai-compatible', model: 'meter/Qwen/Qwen4-35B-A3B' },
      reasoningEffort: 'high',
      recordTrajectory: true,
    });
    expect(args.model).toBeUndefined();
  });

  it('answers 400 for a model it cannot read', async () => {
    const fixture = context();
    const response = await postBody(asCaller(fixture.ctx, ['root']), {
      gezelId: 'ship-tester',
      model: 'Qwen/Qwen4-35B-A3B',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_model' });
    expect(fixture.createSession).not.toHaveBeenCalled();
  });

  it("refuses an approved app the person's choices", async () => {
    for (const body of [
      { model: 'openai:gpt-test' },
      { reasoningEffort: 'high' },
      { recordTrajectory: true },
    ]) {
      const fixture = context();
      const response = await postBody(asCaller(fixture.ctx, ['openai']), {
        gezelId: 'ship-tester',
        ...body,
      });
      expect(response.status).toBe(403);
      expect(fixture.createSession).not.toHaveBeenCalled();
    }
  });
});

describe('GET /api/sessions/:id/trajectory', () => {
  function trajectoryContext(record: Record<string, unknown> | null) {
    const sessionTrajectory = vi.fn(async () =>
      record
        ? {
            record,
            events: [
              { kind: 'message', at: 1, message: { role: 'user', content: 'go' } },
              { kind: 'model_call', at: 2, durationMs: 3 },
              { kind: 'message', at: 5, message: { role: 'assistant', content: 'done' } },
              { kind: 'turn_end', at: 6, outcome: 'done' },
            ],
          }
        : null,
    );
    return {
      sessionTrajectory,
      ctx: { chat: { sessionTrajectory }, store: {} } as unknown as ServiceContext,
    };
  }

  const recorded = {
    id: 'session-1',
    providerName: 'openai-compatible',
    model: 'meter/Qwen/Qwen4-35B-A3B',
    reasoningEffort: 'high',
    recordTrajectory: true,
  };

  it('answers the recorded turns as ATIF, settling first when asked', async () => {
    const fixture = trajectoryContext(recorded);
    const response = await asCaller(fixture.ctx, ['cli']).request('/session-1/trajectory?settle=1');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      schema_version: 'ATIF-v1.8',
      session_id: 'session-1',
      agent: { name: 'gezel', model_name: 'openai-compatible:meter/Qwen/Qwen4-35B-A3B' },
      extra: { partial: false, outcome: 'done' },
    });
    expect(fixture.sessionTrajectory).toHaveBeenCalledWith('session-1', { settle: true });
  });

  it('answers 409 for a session that records nothing, 404 for none, 403 for an app', async () => {
    const unrecorded = trajectoryContext({ ...recorded, recordTrajectory: undefined });
    expect((await asCaller(unrecorded.ctx, ['ui']).request('/session-1/trajectory')).status).toBe(
      409,
    );
    const missing = trajectoryContext(null);
    expect((await asCaller(missing.ctx, ['ui']).request('/session-1/trajectory')).status).toBe(404);
    const app = trajectoryContext(recorded);
    expect((await asCaller(app.ctx, ['openai']).request('/session-1/trajectory')).status).toBe(403);
    expect(app.sessionTrajectory).not.toHaveBeenCalled();
  });
});
