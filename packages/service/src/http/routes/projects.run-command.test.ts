import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { securityPolicyForLevel } from '@bendyline/gezel';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeptLocalData } from '../../connectors/kept-local.js';
import { Store } from '../../fs/store.js';
import { bearerAuth, requireInternalApiAccess } from '../auth.js';
import type { ServiceContext } from '../context.js';
import { sessionRouteGuard } from '../scope-guard.js';
import { createTokenStore } from '../token-store.js';
import { projectRoutes } from './projects.js';

const posixIt = process.platform === 'win32' ? it.skip : it;

describe('POST /api/projects/:id/run-command', () => {
  let home: string;
  let store: Store;
  let app: Hono;
  let projectId: string;
  const markKeptLocal = vi.fn(async () => {});
  const history = { log: vi.fn(async () => {}) };

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    home = await mkdtemp(join(tmpdir(), 'gezel-run-command-route-'));
    store = new Store({ home });
    await store.ensureLayout();
    await store.writeConfig({ securityPolicy: securityPolicyForLevel('free') });
    projectId = (await store.createProject({ name: 'Build' })).id;
    await mkdir(await store.projectWorkspaceDir(projectId), { recursive: true });
    const at = new Date().toISOString();
    for (const [id, providerName] of [
      ['local', 'llama-cpp'],
      ['cloud', 'anthropic'],
    ] as const) {
      await store.writeSession({
        version: 1,
        id,
        projectId,
        gezelId: 'ada',
        providerName,
        providerState: {},
        title: '',
        messages: [],
        createdAt: at,
        lastActivityAt: at,
      });
    }
    const tokens = await createTokenStore({ home, rootToken: 'user' });
    for (const id of ['local', 'cloud']) {
      tokens.issueSession({
        appId: `session:${id}`,
        projectId,
        gezelId: 'ada',
        team: false,
        token: id,
      });
    }
    app = new Hono();
    app.use('/api/*', bearerAuth(tokens));
    app.use('/api/*', requireInternalApiAccess());
    app.use('/api/*', sessionRouteGuard());
    app.route(
      '/api/projects',
      projectRoutes({
        home,
        store,
        history,
        chat: {
          getSessionRecord: (id: string) => store.findSessionById(id),
          sessionRunsOnThisComputer: async (id: string) => id === 'local',
          markKeptLocal,
        },
      } as unknown as ServiceContext),
    );
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function run(token: string, body: Record<string, unknown>) {
    return app.request(`/api/projects/${projectId}/run-command`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const own = (sessionId: string) => ({ gezelId: 'ada', sessionId });

  posixIt("runs a gezel session's command in its workspace", async () => {
    const res = await run('local', { command: 'echo hello', ...own('local') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; stdout: string; cwd: string };
    expect(body).toMatchObject({ ok: true, stdout: 'hello\n', cwd: '.' });
    expect(history.log).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'workspace.command.run' }),
    );
  });

  it('is for gezel sessions only', async () => {
    const res = await run('user', { command: 'echo hello' });
    expect(res.status).toBe(403);
    expect(history.log).not.toHaveBeenCalled();
  });

  it('refuses a session on a review', async () => {
    const record = await store.findSessionById('local');
    await store.writeSession({ ...record!, reviewFocus: true });
    const res = await run('local', { command: 'echo hello', ...own('local') });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/review/);
  });

  it('keeps a cloud model away from a project that keeps data here', async () => {
    vi.spyOn(KeptLocalData.prototype, 'areas').mockResolvedValue([
      { path: 'data/mail', source: { projectId, bindingId: 'b1', name: 'Mail' } },
    ]);
    const res = await run('cloud', { command: 'echo hello', ...own('cloud') });
    expect(res.status).toBe(403);
    expect(history.log).not.toHaveBeenCalled();
  });

  posixIt('marks a local session that ran one there as having seen the kept data', async () => {
    vi.spyOn(KeptLocalData.prototype, 'areas').mockResolvedValue([
      { path: 'data/mail', source: { projectId, bindingId: 'b1', name: 'Mail' } },
    ]);
    const res = await run('local', { command: 'echo hello', ...own('local') });
    expect(res.status).toBe(200);
    expect(markKeptLocal).toHaveBeenCalledWith('local', [
      { projectId, bindingId: 'b1', name: 'Mail' },
    ]);
  });

  it('refuses below Unrestricted', async () => {
    await store.writeConfig({ securityPolicy: securityPolicyForLevel('lockdown') });
    const res = await run('local', { command: 'echo hello', ...own('local') });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/Unrestricted/);
  });
});
