import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  CHECK_IN_TURN_CODE,
  CHECK_IN_TURN_HINT,
  PERSON_MEMORY_NEEDS_USER_TURN_CODE,
  PERSON_MEMORY_NEEDS_USER_TURN_HINT,
  type TaskStatusLookup,
  type TokenScopeMode,
  gezelScopeGuard,
  isTeamRoute,
  projectIdFromPath,
  projectScopeGuard,
  resolveIdentityScopeMode,
  resolveTeamScopeMode,
  resolveTokenScopeMode,
  sessionRouteGuard,
  teamRouteGuard,
} from './scope-guard.js';

type Auth = {
  appId: string;
  scopes: readonly string[];
  projectId?: string;
  gezelId?: string;
  team?: boolean;
};

function appWith(
  auth: Auth | null,
  mode: TokenScopeMode = 'enforce',
  log?: (m: string) => void,
  isProjectLinked?: (source: string, target: string) => Promise<boolean>,
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (auth) c.set('auth', auth);
    await next();
  });
  app.use(
    '/api/projects/*',
    projectScopeGuard({
      mode,
      ...(log ? { log } : {}),
      ...(isProjectLinked ? { isProjectLinked } : {}),
    }),
  );
  app.all('*', (c) => c.json({ ok: true }));
  return app;
}

const session = (projectId: string, team = false): Auth => ({
  appId: `session:${projectId}`,
  scopes: ['session'],
  projectId,
  gezelId: 'gz-1',
  team,
});

describe('projectIdFromPath', () => {
  it('extracts the id from a project-item path', () => {
    expect(projectIdFromPath('/api/projects/abc/tools/fetch-url')).toBe('abc');
    expect(projectIdFromPath('/api/projects/abc')).toBe('abc');
    expect(projectIdFromPath('/api/projects/abc/')).toBe('abc');
  });
  it('returns null for the collection route', () => {
    expect(projectIdFromPath('/api/projects')).toBeNull();
    expect(projectIdFromPath('/api/projects/')).toBeNull();
    expect(projectIdFromPath('/api/gezels/abc')).toBeNull();
  });
});

describe('resolveTokenScopeMode', () => {
  it('defaults to enforce', () => {
    expect(resolveTokenScopeMode(undefined)).toBe('enforce');
    expect(resolveTokenScopeMode('')).toBe('enforce');
    expect(resolveTokenScopeMode('enforce')).toBe('enforce');
  });
  it('honors audit and off', () => {
    expect(resolveTokenScopeMode('audit')).toBe('audit');
    expect(resolveTokenScopeMode('off')).toBe('off');
  });
});

describe('projectScopeGuard', () => {
  it('lets an unscoped (root/ui/app) token reach any project', async () => {
    const app = appWith({ appId: 'root', scopes: ['root'] });
    expect((await app.request('/api/projects/anything/tools/x')).status).toBe(200);
  });

  it('lets a session token reach its OWN project', async () => {
    const app = appWith(session('proj-a'));
    expect((await app.request('/api/projects/proj-a/tools/fetch-url')).status).toBe(200);
  });

  it('denies a session token reaching a DIFFERENT project (403)', async () => {
    const app = appWith(session('proj-a'));
    const res = await app.request('/api/projects/proj-b/tools/fetch-url');
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain('proj-a');
    expect(json.error).toContain('proj-b');
  });

  it('admits only file routes on an explicitly linked project', async () => {
    const linked = vi.fn(
      async (source: string, target: string) => source === 'proj-a' && target === 'proj-b',
    );
    const app = appWith(session('proj-a'), 'enforce', undefined, linked);
    const headers = { 'x-gezel-linked-from': 'proj-a' };
    expect(
      (await app.request('/api/projects/proj-b/workspace/read?path=x', { headers })).status,
    ).toBe(200);
    expect((await app.request('/api/projects/proj-b/tasks/1', { headers })).status).toBe(403);
    expect((await app.request('/api/projects/proj-b/workspace/read?path=x')).status).toBe(403);
    expect(linked).toHaveBeenCalledWith('proj-a', 'proj-b');
  });

  it('lets a TEAM (coordinator) session reach any project', async () => {
    const app = appWith(session('proj-a', true));
    expect((await app.request('/api/projects/proj-b/tools/x')).status).toBe(200);
  });

  it('audit mode logs WOULD-DENY but allows the call through', async () => {
    const log = vi.fn();
    const app = appWith(session('proj-a'), 'audit', log);
    expect((await app.request('/api/projects/proj-b/tools/x')).status).toBe(200);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('WOULD-DENY');
  });

  it('off mode skips the guard entirely', async () => {
    const log = vi.fn();
    const app = appWith(session('proj-a'), 'off', log);
    expect((await app.request('/api/projects/proj-b/tools/x')).status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });

  it('does not guard the project collection route', async () => {
    // `/api/projects` (no id segment) isn't a project-item route.
    const app = appWith(session('proj-a'));
    expect((await app.request('/api/projects')).status).toBe(200);
  });
});

function teamApp(auth: Auth | null, mode: TokenScopeMode = 'enforce', log?: (m: string) => void) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (auth) c.set('auth', auth);
    await next();
  });
  app.use('/api/*', teamRouteGuard({ mode, ...(log ? { log } : {}) }));
  app.all('*', (c) => c.json({ ok: true }));
  return app;
}

describe('resolveTeamScopeMode', () => {
  it('defaults to enforce', () => {
    expect(resolveTeamScopeMode(undefined)).toBe('enforce');
    expect(resolveTeamScopeMode('')).toBe('enforce');
    expect(resolveTeamScopeMode('enforce')).toBe('enforce');
  });
  it('honors audit and off', () => {
    expect(resolveTeamScopeMode('audit')).toBe('audit');
    expect(resolveTeamScopeMode('off')).toBe('off');
  });
});

describe('isTeamRoute', () => {
  it('matches orchestration routes (method-specific)', () => {
    expect(isTeamRoute('POST', '/api/gezels')).toBe(true);
    expect(isTeamRoute('DELETE', '/api/gezels/gz-9')).toBe(true);
    expect(isTeamRoute('POST', '/api/gezels/ensure')).toBe(true);
    expect(isTeamRoute('POST', '/api/gezels/gz-9/message')).toBe(true);
    expect(isTeamRoute('PUT', '/api/gezels/gz-9/about')).toBe(true);
    expect(isTeamRoute('POST', '/api/asks/request-and-wait')).toBe(true);
    expect(isTeamRoute('POST', '/api/projects')).toBe(true);
    expect(isTeamRoute('PUT', '/api/projects/proj-a')).toBe(true);
    expect(isTeamRoute('DELETE', '/api/projects/proj-a')).toBe(true);
    expect(isTeamRoute('POST', '/api/projects/proj-a/gezels')).toBe(true);
    expect(isTeamRoute('DELETE', '/api/projects/proj-a/gezels/gz-9')).toBe(true);
    expect(isTeamRoute('POST', '/api/projects/proj-a/tasks')).toBe(true);
    expect(isTeamRoute('POST', '/api/projects/proj-a/tasks/3/spawn')).toBe(true);
    expect(isTeamRoute('GET', '/api/tasks')).toBe(true);
  });

  it('does NOT match worker-self / read routes', () => {
    // Reads of own gezel/project.
    expect(isTeamRoute('GET', '/api/gezels/gz-9')).toBe(false);
    expect(isTeamRoute('GET', '/api/gezels/gz-9/growth')).toBe(false);
    expect(isTeamRoute('GET', '/api/projects/proj-a')).toBe(false);
    expect(isTeamRoute('GET', '/api/projects/proj-a/gezels')).toBe(false);
    // Task READS + worker progress writes (notes / status / steps).
    expect(isTeamRoute('GET', '/api/projects/proj-a/tasks')).toBe(false);
    expect(isTeamRoute('GET', '/api/projects/proj-a/tasks/3')).toBe(false);
    expect(isTeamRoute('POST', '/api/projects/proj-a/tasks/3/notes')).toBe(false);
    expect(isTeamRoute('POST', '/api/projects/proj-a/tasks/3/status')).toBe(false);
    expect(isTeamRoute('POST', '/api/projects/proj-a/tasks/3/steps/s1/complete')).toBe(false);
    // Misc worker-safe surfaces.
    expect(isTeamRoute('GET', '/api/config')).toBe(false);
    expect(isTeamRoute('POST', '/api/memory/save')).toBe(false);
    // The project-item file/tool routes (guarded by the project guard, not here).
    expect(isTeamRoute('POST', '/api/projects/proj-a/tools/fetch-url')).toBe(false);
    expect(isTeamRoute('PUT', '/api/projects/proj-a/workspace/file')).toBe(false);
    expect(isTeamRoute('PUT', '/api/projects/proj-a/workspace/raw')).toBe(false);
  });
});

describe('teamRouteGuard', () => {
  it('denies a worker session a team route (enforce → 403)', async () => {
    const app = teamApp(session('proj-a'));
    expect((await app.request('/api/gezels', { method: 'POST' })).status).toBe(403);
  });

  it('lets a worker session reach its own non-team routes', async () => {
    const app = teamApp(session('proj-a'));
    expect((await app.request('/api/gezels/gz-1')).status).toBe(200); // GET own gezel
    expect((await app.request('/api/projects/proj-a/tasks')).status).toBe(200); // list tasks
  });

  it('lets a TEAM (coordinator) session reach team routes', async () => {
    const app = teamApp(session('proj-a', true));
    expect((await app.request('/api/gezels', { method: 'POST' })).status).toBe(200);
    expect((await app.request('/api/asks/request-and-wait', { method: 'POST' })).status).toBe(200);
  });

  it('lets an unscoped (root/ui/app) token reach team routes', async () => {
    const app = teamApp({ appId: 'root', scopes: ['root'] });
    expect((await app.request('/api/gezels', { method: 'POST' })).status).toBe(200);
  });

  it('audit mode logs WOULD-DENY but allows the call through', async () => {
    const log = vi.fn();
    const app = teamApp(session('proj-a'), 'audit', log);
    expect((await app.request('/api/gezels', { method: 'POST' })).status).toBe(200);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('WOULD-DENY');
  });

  it('off mode skips the guard entirely', async () => {
    const log = vi.fn();
    const app = teamApp(session('proj-a'), 'off', log);
    expect((await app.request('/api/gezels', { method: 'POST' })).status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });
});

function gezelApp(auth: Auth | null, mode: TokenScopeMode = 'enforce', log?: (m: string) => void) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (auth) c.set('auth', auth);
    await next();
  });
  app.use('/api/*', gezelScopeGuard({ mode, ...(log ? { log } : {}) }));
  app.all('*', (c) => c.json({ ok: true }));
  return app;
}

function jsonPost(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

describe('resolveIdentityScopeMode', () => {
  it('defaults to enforce and honors audit/off', () => {
    expect(resolveIdentityScopeMode(undefined)).toBe('enforce');
    expect(resolveIdentityScopeMode('enforce')).toBe('enforce');
    expect(resolveIdentityScopeMode('audit')).toBe('audit');
    expect(resolveIdentityScopeMode('off')).toBe('off');
  });
});

describe('gezelScopeGuard', () => {
  // session('x') sets gezelId='gz-1'.
  it('lets a worker reach its OWN gezel routes (path)', async () => {
    const app = gezelApp(session('proj-a'));
    expect((await app.request('/api/gezels/gz-1')).status).toBe(200);
    expect((await app.request('/api/gezels/gz-1/growth')).status).toBe(200);
  });

  it('denies a worker another gezel via the path (403)', async () => {
    const app = gezelApp(session('proj-a'));
    const res = await app.request('/api/gezels/gz-other/growth');
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain('gz-1');
    expect(json.error).toContain('gz-other');
  });

  it('leaves /api/gezels/:id/message to the team guard (not gezel-checked)', async () => {
    // `:id` there is a recipient, not the caller's identity.
    const app = gezelApp(session('proj-a'));
    expect((await app.request('/api/gezels/gz-other/message', { method: 'POST' })).status).toBe(
      200,
    );
  });

  it('denies a worker another gezel via a query param', async () => {
    const app = gezelApp(session('proj-a'));
    expect((await app.request('/api/sessions?gezel=gz-other')).status).toBe(403);
    expect((await app.request('/api/sessions?gezel=gz-1')).status).toBe(200);
    expect((await app.request('/api/sessions')).status).toBe(200); // no gezel filter
    expect((await app.request('/api/timeline?gezel=gz-other')).status).toBe(403);
  });

  it('denies a worker another gezel via the JSON body (memory)', async () => {
    const app = gezelApp(session('proj-a'));
    expect(
      (await app.request('/api/memory/search', jsonPost({ gezelId: 'gz-other' }))).status,
    ).toBe(403);
    expect((await app.request('/api/memory/search', jsonPost({ gezelId: 'gz-1' }))).status).toBe(
      200,
    );
    // save: scope='gezel' → id is a gezelId; scope='project' → not gezel-checked.
    expect(
      (await app.request('/api/memory/save', jsonPost({ scope: 'gezel', id: 'gz-other' }))).status,
    ).toBe(403);
    expect(
      (await app.request('/api/memory/save', jsonPost({ scope: 'project', id: 'proj-a' }))).status,
    ).toBe(200);
  });

  it('lets a TEAM (coordinator) session reach any gezel', async () => {
    const app = gezelApp(session('proj-a', true));
    expect((await app.request('/api/gezels/gz-other/growth')).status).toBe(200);
    expect(
      (await app.request('/api/memory/search', jsonPost({ gezelId: 'gz-other' }))).status,
    ).toBe(200);
  });

  it('lets an unscoped (root/ui) token reach any gezel', async () => {
    const app = gezelApp({ appId: 'root', scopes: ['root'] });
    expect((await app.request('/api/gezels/gz-other/growth')).status).toBe(200);
  });

  it('audit mode logs WOULD-DENY but allows the call through', async () => {
    const log = vi.fn();
    const app = gezelApp(session('proj-a'), 'audit', log);
    expect((await app.request('/api/gezels/gz-other')).status).toBe(200);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('WOULD-DENY');
  });

  it('off mode skips the guard entirely', async () => {
    const log = vi.fn();
    const app = gezelApp(session('proj-a'), 'off', log);
    expect((await app.request('/api/gezels/gz-other')).status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });
});

function sessionPolicyApp(
  auth: Auth | null,
  isProjectLinked?: (source: string, target: string) => Promise<boolean>,
  isUserDirectedTurn?: (sessionId: string) => boolean,
  taskStatus?: TaskStatusLookup,
  isCheckInTurn?: (sessionId: string) => boolean,
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (auth) c.set('auth', auth);
    await next();
  });
  const guard = sessionRouteGuard({
    ...(isProjectLinked ? { isProjectLinked } : {}),
    ...(isUserDirectedTurn ? { isUserDirectedTurn } : {}),
    ...(taskStatus ? { taskStatus } : {}),
    ...(isCheckInTurn ? { isCheckInTurn } : {}),
  });
  app.use('/api/*', guard);
  app.use('/events/*', guard);
  app.all('*', (c) => c.json({ ok: true }));
  return app;
}

describe('sessionRouteGuard', () => {
  it('preserves root/ui behavior', async () => {
    const root = sessionPolicyApp({ appId: 'root', scopes: ['root'] });
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await root.request('/api/config')).status).toBe(200);
    expect((await ui.request('/api/sessions/other/debug')).status).toBe(200);
    expect((await ui.request('/events/chat/all')).status).toBe(200);
  });

  it('refuses a coordinator granting its project a stored credential or its origins', async () => {
    const app = sessionPolicyApp(session('proj-a', true));
    const put = (body: unknown) =>
      app.request('/api/projects/proj-a', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await put({ grantedCredentials: ['connector-mail-gmail.mail-gmail:1'] })).status).toBe(
      403,
    );
    expect((await put({ credentialAllowedOrigins: { x: ['https://evil.example'] } })).status).toBe(
      403,
    );
    expect((await put({ about: 'A new about text' })).status).toBe(200);
  });

  it('keeps the person’s own project buttons away from every session', async () => {
    for (const team of [false, true]) {
      const app = sessionPolicyApp(session('proj-a', team));
      const post = (path: string) => app.request(`/api/projects/proj-a${path}`, { method: 'POST' });
      for (const path of [
        '/reveal-reference',
        '/continue',
        '/index/refresh',
        '/index/enrich',
        '/index/enrich/stop',
        '/reports/generate',
        '/suggested-work/dismiss',
        '/albums/prepare',
        '/skills/invoke',
        '/people/face-1/rename',
      ]) {
        expect((await post(path)).status, `${team ? 'coordinator' : 'worker'} ${path}`).toBe(403);
      }
      const forget = await app.request('/api/projects/proj-a/people/face-1', { method: 'DELETE' });
      expect(forget.status).toBe(403);
      // Reading stays open, and the neighbouring tool routes are untouched.
      expect((await app.request('/api/projects/proj-a/people')).status).toBe(200);
      expect((await post('/suggested-work/disable')).status).toBe(200);
      expect((await post('/tools/search')).status).toBe(200);
    }
  });

  it('keeps connector setup, sync and sign-in first-party only', async () => {
    const app = sessionPolicyApp(session('proj-a', true));
    const post = (path: string) => app.request(path, { method: 'POST' });
    expect((await post('/api/projects/proj-a/connectors/bind')).status).toBe(403);
    expect((await post('/api/projects/proj-a/connectors/website:1/sync')).status).toBe(403);
    expect((await post('/api/projects/proj-a/connectors/website:1/sign-in')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/connectors/website:1/sign-in')).status).toBe(
      403,
    );
    expect((await post('/api/projects/proj-a/connectors/website:1/browser')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/connectors/website:1/hosts')).status).toBe(403);
    expect(
      (
        await app.request('/api/projects/proj-a/connectors/website:1/hosts/cdn.example.com', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(403);
    expect((await post('/api/projects/proj-a/connectors/mail-imap:1/reconnect')).status).toBe(403);
    expect((await post('/api/projects/proj-a/connectors/mail-imap:1/check')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/connectors/website:1/session')).status).toBe(
      403,
    );
    expect((await app.request('/api/projects/proj-a/connectors/mail-imap:1/stored')).status).toBe(
      403,
    );
    expect(
      (
        await app.request('/api/projects/proj-a/connectors/mail-imap:1?deleteData=1', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(403);
    expect((await post('/api/projects/proj-a/web-pages/save')).status).toBe(403);
    expect((await post('/api/projects/proj-a/prompt-connectors/offers')).status).toBe(403);
    expect((await post('/api/projects/proj-a/prompt-connectors/accept')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/web-pages')).status).toBe(200);
  });

  describe('things only the person decides', () => {
    const json = (method: string, body: unknown) => ({
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const coordinator = (userTurn = false) =>
      sessionPolicyApp(session('proj-a', true), undefined, () => userTurn);

    it('refuses project permissions, links and gezel.* properties from a coordinator', async () => {
      const app = coordinator(true);
      const put = (body: unknown) => app.request('/api/projects/proj-a', json('PUT', body));
      expect((await put({ linkedProjectIds: ['proj-b'] })).status).toBe(403);
      expect((await put({ claudePermissionMode: 'bypassPermissions' })).status).toBe(403);
      expect((await put({ codexPermissionMode: 'full' })).status).toBe(403);
      expect((await put({ properties: { 'gezel.sharedLibrary': '' } })).status).toBe(403);
      expect((await put({ properties: { 'Gezel.FolderKind': 'code' } })).status).toBe(403);
      expect((await put({ properties: { 'content.language': 'Nederlands' } })).status).toBe(200);
    });

    it('moves a project folder only in a turn the person started', async () => {
      const idle = coordinator(false);
      expect(
        (await idle.request('/api/projects/proj-a', json('PUT', { workingDir: 'D:\\notes' })))
          .status,
      ).toBe(403);
      expect(
        (
          await idle.request(
            '/api/projects/proj-a/working-dir',
            json('PUT', { workingDir: 'D:\\notes' }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await idle.request(
            '/api/projects',
            json('POST', { name: 'Notes', workingDir: 'D:\\notes' }),
          )
        ).status,
      ).toBe(403);
      expect((await idle.request('/api/projects', json('POST', { name: 'Notes' }))).status).toBe(
        200,
      );
      const asked = coordinator(true);
      expect(
        (await asked.request('/api/projects/proj-a', json('PUT', { workingDir: 'D:\\notes' })))
          .status,
      ).toBe(200);
    });

    it('arms schedules and night work only in a turn the person started', async () => {
      const idle = coordinator(false);
      const cron = { cron: { expression: '0 9 * * *' } };
      expect((await idle.request('/api/projects/proj-a/tasks/3', json('PATCH', cron))).status).toBe(
        403,
      );
      expect(
        (await idle.request('/api/projects/proj-a/tasks', json('POST', { title: 'x', ...cron })))
          .status,
      ).toBe(403);
      expect(
        (
          await idle.request(
            '/api/projects/proj-a/tasks/3',
            json('PATCH', { nightShift: { enabled: true } }),
          )
        ).status,
      ).toBe(403);
      expect(
        (await idle.request('/api/projects/proj-a/night-work', json('POST', { enabled: true })))
          .status,
      ).toBe(403);
      expect(
        (await idle.request('/api/projects/proj-a/suggested-work/enable', json('POST', {}))).status,
      ).toBe(403);
      // Switching off, clearing a schedule and plain edits stay open.
      expect(
        (await idle.request('/api/projects/proj-a/night-work', json('POST', { enabled: false })))
          .status,
      ).toBe(200);
      expect(
        (await idle.request('/api/projects/proj-a/tasks/3', json('PATCH', { cron: null }))).status,
      ).toBe(200);
      expect(
        (await idle.request('/api/projects/proj-a/tasks/3', json('PATCH', { title: 'Renamed' })))
          .status,
      ).toBe(200);
      const asked = coordinator(true);
      expect(
        (await asked.request('/api/projects/proj-a/tasks/3', json('PATCH', cron))).status,
      ).toBe(200);
    });

    it('keeps AI App installs, direct package installs, icons, drafts and step jumps first-party', async () => {
      const app = sessionPolicyApp(session('proj-a'));
      const post = (path: string, body: unknown = {}) => app.request(path, json('POST', body));
      for (const confirm of [true, 1, 'yes', 'false']) {
        expect(
          (await post('/api/projects/proj-a/ai-apps/import', { path: 'a.gezapp', confirm })).status,
        ).toBe(403);
      }
      expect((await post('/api/projects/proj-a/ai-apps/import', { path: 'a.gezapp' })).status).toBe(
        200,
      );
      expect(
        (await post('/api/projects/proj-a/ai-apps/import', { path: 'a.gezapp', confirm: false }))
          .status,
      ).toBe(200);
      expect((await post('/api/projects/proj-a/ai-apps/export')).status).toBe(200);
      expect((await post('/api/projects/proj-a/install', { name: 'left-pad' })).status).toBe(403);
      expect((await post('/api/projects/proj-a/icon/draw')).status).toBe(403);
      expect((await app.request('/api/projects/proj-a/icon', { method: 'DELETE' })).status).toBe(
        403,
      );
      expect((await post('/api/projects/proj-a/prompt-drafts')).status).toBe(403);
      expect((await post('/api/projects/proj-a/tasks/3/steps/review/activate')).status).toBe(403);
      expect((await app.request('/api/projects/proj-a/prompt-drafts')).status).toBe(200);
    });

    it('never lets a coordinator post as the person or loosen a gezel', async () => {
      const app = coordinator(false);
      const post = (path: string, body: unknown = {}) => app.request(path, json('POST', body));
      expect(
        (await post('/api/gezels/gz-2/chat/send', { message: 'resume the deck' })).status,
      ).toBe(403);
      expect((await post('/api/gezels/gz-2/chat/reset')).status).toBe(403);
      expect(
        (await app.request('/api/gezels/gz-2/md', json('PUT', { source: '---\n---' }))).status,
      ).toBe(403);
      for (const field of [
        { sandboxCopilot: false },
        { claudePermissionMode: 'bypassPermissions' },
        { codexPermissionMode: 'full' },
        { factualWriting: false },
      ]) {
        expect((await post('/api/gezels/gz-2/settings', field)).status).toBe(403);
      }
      expect((await post('/api/gezels/gz-2/settings', { provider: 'anthropic-cli' })).status).toBe(
        200,
      );
      expect((await post('/api/gezels/gz-2/growth/accept', { proposalId: 'p1' })).status).toBe(403);
      expect((await app.request('/api/gezels/gz-2/chat')).status).toBe(200);
      const asked = coordinator(true);
      expect(
        (await asked.request('/api/gezels/gz-2/growth/accept', json('POST', { proposalId: 'p1' })))
          .status,
      ).toBe(200);
    });
  });

  it('allows the own-project MCP surface and denies foreign projects', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/projects/proj-a/workspace')).status).toBe(200);
    expect((await app.request('/api/projects/proj-a/tasks/1')).status).toBe(200);
    expect((await app.request('/api/projects/proj-b/workspace')).status).toBe(403);
  });

  it("asks what its project's page needs, but never installs or removes a page library", async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect(
      (await app.request('/api/projects/proj-a/page-libraries/needs', { method: 'POST' })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/projects/proj-b/page-libraries/needs', { method: 'POST' })).status,
    ).toBe(403);
    expect((await app.request('/api/page-libraries')).status).toBe(403);
    expect((await app.request('/api/page-libraries/install', { method: 'POST' })).status).toBe(403);
    expect(
      (await app.request('/api/page-libraries/three/0.187.0', { method: 'DELETE' })).status,
    ).toBe(403);
  });

  it('lets a session open a knowledge-catalog article but not administer catalogs', async () => {
    // read_document on a knowledge:// URI 403'd for every worker, so a
    // powerpoint-deck researcher could cite search snippets only (2026-09-23).
    const app = sessionPolicyApp(session('proj-a'));
    expect(
      (await app.request('/api/knowledge/catalogs/wikipedia-food-drink/document?id=11797861'))
        .status,
    ).toBe(200);
    // A passage citation opens the passage it names.
    expect(
      (
        await app.request(
          `/api/knowledge/catalogs/wikipedia-food-drink/passage?id=11797861&chunk=${'a'.repeat(32)}`,
        )
      ).status,
    ).toBe(200);
    expect((await app.request('/api/knowledge/catalogs')).status).toBe(403);
    expect((await app.request('/api/knowledge/install', { method: 'POST' })).status).toBe(403);
    expect(
      (
        await app.request('/api/knowledge/catalogs/wikipedia-food-drink/document?id=1', {
          method: 'DELETE',
        })
      ).status,
    ).toBe(403);
  });

  it('allows linked workspace CRUD without opening other target-project capabilities', async () => {
    const app = sessionPolicyApp(
      session('proj-a'),
      async (source, target) => source === 'proj-a' && target === 'proj-b',
    );
    const headers = { 'x-gezel-linked-from': 'proj-a' };
    expect((await app.request('/api/projects/proj-b/workspace', { headers })).status).toBe(200);
    expect(
      (
        await app.request('/api/projects/proj-b/workspace/file', {
          method: 'PUT',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            path: 'x.txt',
            content: 'x',
            gezelId: 'gz-1',
            sessionId: 'proj-a',
          }),
        })
      ).status,
    ).toBe(200);
    expect((await app.request('/api/projects/proj-b/artifacts', { headers })).status).toBe(403);
    expect((await app.request('/api/projects/proj-b/tasks/1', { headers })).status).toBe(403);
    expect((await app.request('/api/projects/proj-b', { headers })).status).toBe(403);
  });

  it('keeps craftbook-input uploads to first-party clients', async () => {
    // A staged upload is labelled "from your computer" in every prompt that
    // names it; a session staging one would forge that provenance.
    const app = sessionPolicyApp(session('proj-a', true));
    expect((await app.request('/api/projects/proj-a/input-staging', jsonPost({}))).status).toBe(
      403,
    );
    expect(
      (
        await app.request('/api/projects/proj-a/input-staging/stg-0123456789ab/file?path=a.md', {
          method: 'PUT',
        })
      ).status,
    ).toBe(403);
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request('/api/projects/proj-a/input-staging', jsonPost({}))).status).toBe(200);
  });

  it('keeps workflow completions first-party: they reach any model outside the tool kit', async () => {
    const app = sessionPolicyApp(session('proj-a', true));
    expect((await app.request('/api/projects/proj-a/completions', jsonPost({}))).status).toBe(403);
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request('/api/projects/proj-a/completions', jsonPost({}))).status).toBe(200);
  });

  it('keeps retrieval previews first-party: they can read any gezel’s memory', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/projects/proj-a/retrieval/preview', jsonPost({}))).status).toBe(
      403,
    );
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request('/api/projects/proj-a/retrieval/preview', jsonPost({}))).status).toBe(
      200,
    );
  });

  it('lets coordinator sessions cross projects but still blocks UI/admin capabilities', async () => {
    const app = sessionPolicyApp(session('proj-a', true));
    expect((await app.request('/api/projects/proj-b/workspace')).status).toBe(200);
    expect((await app.request('/api/projects/proj-b', { method: 'DELETE' })).status).toBe(403);
    expect((await app.request('/api/config')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/terminals')).status).toBe(403);
    expect(
      (await app.request('/api/projects/proj-a/preview-capability', jsonPost({}))).status,
    ).toBe(403);
    expect((await app.request('/api/sessions/anything')).status).toBe(403);
    expect((await app.request('/events/chat/all')).status).toBe(403);
  });

  it('does not misclassify project collection UI routes as team-accessible project ids', async () => {
    const app = sessionPolicyApp(session('proj-a', true));
    expect(
      (await app.request('/api/projects/preview-folder', jsonPost({ path: 'C:\\' }))).status,
    ).toBe(403);
    expect((await app.request('/api/projects/preview-about', jsonPost({}))).status).toBe(403);
    expect((await app.request('/api/projects/poisoned')).status).toBe(403);
    // Folder inference creates projects for host paths: first-party only,
    // even for a coordinator whose own project id would otherwise match.
    expect(
      (await app.request('/api/projects/infer-for-path', jsonPost({ path: '/Users/me/x.docx' })))
        .status,
    ).toBe(403);
    expect((await app.request('/api/projects/well-known-folders')).status).toBe(403);
    const own = sessionPolicyApp(session('infer-for-path', true));
    expect((await own.request('/api/projects/infer-for-path', jsonPost({}))).status).toBe(403);
  });

  it('lets a session GET only its own record under /api/sessions', async () => {
    // Load-bearing for invoke_craftbook duplicate suppression, which finds the
    // root turn from the latest persisted user message. A 403 here made the
    // caller fail open silently and one Meester turn produced four competing
    // powerpoint-deck crews.
    const own = 'sess-abc-123';
    const app = sessionPolicyApp({
      appId: `session:${own}`,
      scopes: ['session'],
      projectId: 'proj-a',
      gezelId: 'gz-1',
    });
    expect((await app.request(`/api/sessions/${own}`)).status).toBe(200);
    // Its own record only, and reading only.
    expect((await app.request('/api/sessions/sess-other')).status).toBe(403);
    expect((await app.request(`/api/sessions/${own}`, { method: 'DELETE' })).status).toBe(403);
    expect((await app.request(`/api/sessions/${own}/debug`)).status).toBe(403);
    expect((await app.request(`/api/sessions/${own}/tools`)).status).toBe(403);
    // A prefix that merely starts with the id is a different session.
    expect((await app.request(`/api/sessions/${own}-2`)).status).toBe(403);
  });

  it('lets a coordinator have its hires introduced in its own thread only', async () => {
    const hired = jsonPost({ gezelIds: ['tessa'] });
    const coordinator = sessionPolicyApp(session('proj-a', true));
    expect(
      (await coordinator.request('/api/sessions/proj-a/crew-introduction', hired)).status,
    ).toBe(200);
    expect((await coordinator.request('/api/sessions/other/crew-introduction', hired)).status).toBe(
      403,
    );
    // Only a coordinator can hire, so only a coordinator introduces.
    const worker = sessionPolicyApp(session('proj-a'));
    expect((await worker.request('/api/sessions/proj-a/crew-introduction', hired)).status).toBe(
      403,
    );
  });

  it('protects raw sessions, event streams, terminals, and unclassified admin routes', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/sessions')).status).toBe(403);
    expect((await app.request('/api/sessions/other/debug')).status).toBe(403);
    expect((await app.request('/api/sessions/other/tools')).status).toBe(403);
    expect((await app.request('/events/chat/project?project=proj-a')).status).toBe(403);
    expect((await app.request('/api/projects/proj-a/terminals/run', jsonPost({}))).status).toBe(
      403,
    );
    expect((await app.request('/api/engines/status')).status).toBe(403);
  });

  // A pause-for-help exists to stop a task that cannot converge. Resetting
  // its budgets is the user's move; a worker that could retry itself would
  // loop right past the circuit breaker.
  it('keeps a paused task retry off the worker surface', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/projects/proj-a/tasks/3/retry', jsonPost({}))).status).toBe(
      403,
    );
    // The worker's own progress writes on the same task stay open.
    expect((await app.request('/api/projects/proj-a/tasks/3/status', jsonPost({}))).status).toBe(
      200,
    );
  });

  // The Meester manages Default's craftbooks, so "retry the deck" typed to it
  // must work — but the same call on its own initiative would be the loop the
  // pause exists to stop. Only the service knows who started the turn.
  it('lets a coordinator retry a paused task only inside a user-started turn', async () => {
    const retry = '/api/projects/default/tasks/11/retry';
    const userTurn = sessionPolicyApp(session('default', true), undefined, () => true);
    expect((await userTurn.request(retry, jsonPost({}))).status).toBe(200);

    const ownInitiative = sessionPolicyApp(session('default', true), undefined, () => false);
    expect((await ownInitiative.request(retry, jsonPost({}))).status).toBe(403);

    const worker = sessionPolicyApp(session('default'), undefined, () => true);
    expect((await worker.request(retry, jsonPost({}))).status).toBe(403);
  });

  // Canceling cannot be undone, so the Meester's manage_task may do it only
  // when the user asked this turn. Pausing, the honest exit, stays open.
  it('lets a coordinator cancel a task only inside a user-started turn', async () => {
    const status = '/api/projects/default/tasks/11/status';
    const userTurn = sessionPolicyApp(session('default', true), undefined, () => true);
    expect((await userTurn.request(status, jsonPost({ status: 'canceled' }))).status).toBe(200);

    const ownInitiative = sessionPolicyApp(session('default', true), undefined, () => false);
    expect((await ownInitiative.request(status, jsonPost({ status: 'canceled' }))).status).toBe(
      403,
    );
    expect((await ownInitiative.request(status, jsonPost({ status: 'paused' }))).status).toBe(200);

    // A worker's own status writes are unchanged.
    const worker = sessionPolicyApp(session('default'), undefined, () => false);
    expect((await worker.request(status, jsonPost({ status: 'canceled' }))).status).toBe(200);
  });

  // set_task_status active on a paused task is a retry without the budget
  // reset. The prompt tells a session to do it when the user asks to resume,
  // and that is the only turn in which it may.
  it('lets a session resume a paused task only inside a user-started turn', async () => {
    const statuses: Record<number, string> = { 3: 'paused', 4: 'active', 5: 'complete' };
    const lookup: TaskStatusLookup = async (_projectId, num) => statuses[num] ?? null;
    const resume = (num: number | string) =>
      [`/api/projects/proj-a/tasks/${num}/status`, jsonPost({ status: 'active' })] as const;
    for (const team of [false, true]) {
      const ownInitiative = sessionPolicyApp(
        session('proj-a', team),
        undefined,
        () => false,
        lookup,
      );
      expect((await ownInitiative.request(...resume(3))).status).toBe(403);
      // Not a resume: already active, a reopen, a missing task, or a num the
      // route rejects itself.
      expect((await ownInitiative.request(...resume(4))).status).toBe(200);
      expect((await ownInitiative.request(...resume(5))).status).toBe(200);
      expect((await ownInitiative.request(...resume(99))).status).toBe(200);
      expect((await ownInitiative.request(...resume('03'))).status).toBe(200);
      expect(
        (
          await ownInitiative.request(
            '/api/projects/proj-a/tasks/3/status',
            jsonPost({ status: 'paused' }),
          )
        ).status,
      ).toBe(200);

      const userTurn = sessionPolicyApp(session('proj-a', team), undefined, () => true, lookup);
      expect((await userTurn.request(...resume(3))).status).toBe(200);
    }

    // No lookup, or a failed one, fails closed.
    const unwired = sessionPolicyApp(session('proj-a'), undefined, () => false);
    expect((await unwired.request(...resume(4))).status).toBe(403);
    const failing = sessionPolicyApp(
      session('proj-a'),
      undefined,
      () => false,
      async () => {
        throw new Error('disk');
      },
    );
    expect((await failing.request(...resume(4))).status).toBe(403);

    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request(...resume(3))).status).toBe(200);
  });

  // `force` is the user's "Complete anyway": it skips the gate and records
  // the completion as the user's. advance_task_step never sends it.
  it('keeps forced step completion first-party', async () => {
    const complete = '/api/projects/proj-a/tasks/3/steps/build/complete';
    for (const team of [false, true]) {
      const app = sessionPolicyApp(session('proj-a', team), undefined, () => true);
      expect((await app.request(complete, jsonPost({ force: true }))).status).toBe(403);
      expect((await app.request(complete, jsonPost({ force: true, next: 'x' }))).status).toBe(403);
      expect((await app.request(complete, jsonPost({}))).status).toBe(200);
      expect((await app.request(complete, jsonPost({ next: 'review' }))).status).toBe(200);
      expect((await app.request(complete, jsonPost({ force: false }))).status).toBe(200);
    }
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request(complete, jsonPost({ force: true }))).status).toBe(200);
  });

  it('never lets a session create a task that trusts custom scripts', async () => {
    const create = '/api/projects/proj-a/tasks';
    const coordinator = sessionPolicyApp(session('proj-a', true), undefined, () => true);
    expect(
      (await coordinator.request(create, jsonPost({ title: 't', trustScripts: true }))).status,
    ).toBe(403);
    expect((await coordinator.request(create, jsonPost({ title: 't' }))).status).toBe(200);
    const worker = sessionPolicyApp(session('proj-a'));
    expect(
      (await worker.request(create, jsonPost({ title: 't', trustScripts: true }))).status,
    ).toBe(403);
    const cli = sessionPolicyApp({ appId: 'gezel-cli', scopes: ['cli'] });
    expect((await cli.request(create, jsonPost({ title: 't', trustScripts: true }))).status).toBe(
      200,
    );
  });

  it('lets a check-in turn report but not start a task', async () => {
    const create = '/api/projects/proj-a/tasks';
    const checkIn = sessionPolicyApp(
      session('proj-a', true),
      undefined,
      undefined,
      undefined,
      () => true,
    );
    const refused = await checkIn.request(create, jsonPost({ title: 'Status report' }));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: CHECK_IN_TURN_CODE, hint: CHECK_IN_TURN_HINT });
    expect((await checkIn.request('/api/projects/proj-a/tasks/1')).status).toBe(200);
    expect(
      (await checkIn.request('/api/projects/proj-a/tasks/1/steps/draft/complete', jsonPost({})))
        .status,
    ).toBe(200);
    const ordinary = sessionPolicyApp(
      session('proj-a', true),
      undefined,
      undefined,
      undefined,
      () => false,
    );
    expect((await ordinary.request(create, jsonPost({ title: 't' }))).status).toBe(200);
  });

  // Apply is the one route that passes `userInitiated` to the workspace
  // write gate: the click is the write. Dismiss is the user's verdict, and
  // report-action cards are model-authored text the user fires.
  it('keeps change-proposal review and report actions first-party', async () => {
    const denied = [
      '/api/projects/proj-a/diffpacks/12/apply',
      '/api/projects/proj-a/diffpacks/12/apply/',
      '/api/projects/proj-a/diffpacks/12/dismiss',
      '/api/projects/proj-a/report-actions/fire',
      '/api/projects/proj-a/report-actions/dismiss',
      '/api/projects/proj-a/albums/copy',
    ];
    for (const team of [false, true]) {
      const app = sessionPolicyApp(session('proj-a', team), undefined, () => true);
      for (const path of denied) {
        expect((await app.request(path, jsonPost({ path: 'r.md', actionId: 'a' }))).status).toBe(
          403,
        );
      }
      // Reading proposals and drafting into one stay on the MCP surface.
      expect((await app.request('/api/projects/proj-a/diffpacks')).status).toBe(200);
      expect((await app.request('/api/projects/proj-a/diffpacks/12')).status).toBe(200);
      expect(
        (await app.request('/api/projects/proj-a/diffpacks/12/draft/read?path=a.ts')).status,
      ).toBe(200);
      expect(
        (await app.request('/api/projects/proj-a/diffpacks/12/draft/replace', jsonPost({}))).status,
      ).toBe(200);
      expect((await app.request('/api/projects/proj-a/report-actions?path=r.md')).status).toBe(200);
    }
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    for (const path of denied) {
      expect((await ui.request(path, jsonPost({}))).status).toBe(200);
    }
  });

  // Approving an app update can replace a script the person edited and write
  // into a folder gezels hold no grant for; reading the offer stays open.
  it('keeps approving an app update first-party', async () => {
    for (const team of [false, true]) {
      const app = sessionPolicyApp(session('proj-a', team), undefined, () => true);
      expect(
        (await app.request('/api/projects/proj-a/project-type/upgrade', jsonPost({}))).status,
      ).toBe(403);
      expect((await app.request('/api/projects/proj-a/project-type/upgrade')).status).toBe(200);
    }
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect(
      (await ui.request('/api/projects/proj-a/project-type/upgrade', jsonPost({}))).status,
    ).toBe(200);
  });

  it('keeps shared documents available without the foreign-project fallback', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/documents/read?path=guidelines%2Fcoding.md')).status).toBe(200);
    expect(
      (await app.request('/api/documents/read?path=projects%2Fproj-b%2Fartifacts%2Fsecret.md'))
        .status,
    ).toBe(403);
    expect(
      (await app.request('/api/documents/read?path=artifacts%2Fsecret.md&project=proj-b')).status,
    ).toBe(403);
    expect(
      (await app.request('/api/documents/read?path=artifacts%2Fsecret.md&project=proj-a')).status,
    ).toBe(403);
    expect((await app.request('/api/documents/reveal', jsonPost({}))).status).toBe(403);
    expect((await app.request('/api/documents/location?path=a.md')).status).toBe(403);
    const ui = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect((await ui.request('/api/documents/reveal', jsonPost({}))).status).toBe(200);
    expect((await ui.request('/api/documents/location?path=a.md')).status).toBe(200);
  });

  it('binds project-local craftbook selectors while preserving shared templates', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect((await app.request('/api/craftbooks?source=local')).status).toBe(200);
    expect((await app.request('/api/craftbooks?source=project&projectId=proj-a')).status).toBe(200);
    expect((await app.request('/api/craftbooks?source=project&projectId=proj-b')).status).toBe(403);
    expect((await app.request('/api/craftbooks/book/document?projectId=proj-b')).status).toBe(403);
    expect(
      (
        await app.request(
          '/api/craftbooks/suggest',
          jsonPost({ query: 'review', projectId: 'proj-b' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/api/craftbooks/document',
          jsonPost({ content: '{}', format: 'json', projectId: 'proj-b' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/craftbooks/book/document', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '{}', format: 'json', projectId: 'proj-a' }),
        })
      ).status,
    ).toBe(200);

    const coordinator = sessionPolicyApp(session('proj-a', true));
    expect(
      (await coordinator.request('/api/craftbooks?source=project&projectId=proj-b')).status,
    ).toBe(200);
  });

  // A copy keeps the tools its original pre-approves, and its steps can be
  // rewritten afterwards.
  it('lets no gezel copy a plan or pre-approve tools through its fields', async () => {
    const patch = (body: unknown) => ({ ...jsonPost(body), method: 'PATCH' });
    const approved = { toolsets: [{ toolsetId: 'playwright', autoAllow: true }] };
    const plain = { toolsets: [{ toolsetId: 'playwright' }] };
    for (const team of [false, true]) {
      const app = sessionPolicyApp(session('proj-a', team));
      const status = async (path: string, init: RequestInit) =>
        (await app.request(path, init)).status;
      expect(await status('/api/craftbooks/book/copy', jsonPost({ name: 'Mine' }))).toBe(403);
      expect(await status('/api/craftbooks', jsonPost(approved))).toBe(403);
      expect(await status('/api/craftbooks/book', patch(approved))).toBe(403);
      expect(await status('/api/craftbooks', jsonPost(plain))).toBe(200);
      expect(await status('/api/craftbooks/book', patch({ steps: [] }))).toBe(200);
    }
    const person = sessionPolicyApp({ appId: 'desktop-client', scopes: ['ui'] });
    expect(
      (await person.request('/api/craftbooks/book/copy', jsonPost({ name: 'Mine' }))).status,
    ).toBe(200);
  });

  it('keeps composer-only roster selectors and non-canonical paths off session tokens', async () => {
    const worker = sessionPolicyApp(session('proj-a'));
    const coordinator = sessionPolicyApp(session('proj-a', true));
    expect((await worker.request('/api/gezels/mention-candidates?project=proj-b')).status).toBe(
      403,
    );
    expect(
      (await coordinator.request('/api/gezels/mention-candidates?project=proj-b')).status,
    ).toBe(403);
    expect((await coordinator.request('/api/projects/proj-a//terminals/run')).status).toBe(403);
    expect((await worker.request('/api/projects/proj-a/%74erminals/run')).status).toBe(403);
    expect((await worker.request('/api/projects/proj-a/workspace/../terminals/run')).status).toBe(
      403,
    );
  });

  it('keeps on-request memory extraction and lessons distillation off session tokens', async () => {
    // Both spend model time and decide what the crew remembers; a gezel that
    // could start them could distill its own prompt on demand.
    for (const auth of [session('proj-a'), session('proj-a', true)]) {
      const app = sessionPolicyApp(auth);
      expect(
        (await app.request('/api/memory/extract', jsonPost({ sessionId: 'sess-1' }))).status,
      ).toBe(403);
      expect(
        (await app.request('/api/memory/lessons/distill', jsonPost({ gezelId: 'gz-1' }))).status,
      ).toBe(403);
    }
  });

  describe('notes about the person', () => {
    // What lands in the person's memory is put in front of every gezel in
    // every project, so a worker that read something in a page, an email,
    // or an Office selection must not be able to write it there on its own.
    const saveTo = (scope: 'user' | 'gezel' | 'project', id: string) =>
      jsonPost({
        scope,
        id,
        text: 'Lives in Utrecht.',
        source: { project: 'proj-a', gezel: 'gz-1' },
      });

    it('refuses a session outside the person’s own turn, coordinators included', async () => {
      const turns: string[] = [];
      const notUserTurn = (sessionId: string) => {
        turns.push(sessionId);
        return false;
      };
      for (const auth of [session('proj-a'), session('proj-a', true)]) {
        const app = sessionPolicyApp(auth, undefined, notUserTurn);
        const refused = await app.request('/api/memory/save', saveTo('user', 'user'));
        expect(refused.status).toBe(403);
        expect(await refused.json()).toEqual({
          error: PERSON_MEMORY_NEEDS_USER_TURN_CODE,
          hint: PERSON_MEMORY_NEEDS_USER_TURN_HINT,
        });
        // Its own memory and the project's stay open on any turn.
        expect((await app.request('/api/memory/save', saveTo('gezel', 'gz-1'))).status).toBe(200);
        expect((await app.request('/api/memory/save', saveTo('project', 'proj-a'))).status).toBe(
          200,
        );
      }
      expect(turns).toEqual(['proj-a', 'proj-a']);
      expect(PERSON_MEMORY_NEEDS_USER_TURN_HINT).toContain('scope "gezel"');
    });

    it('fails closed when the turn check is not wired', async () => {
      const app = sessionPolicyApp(session('proj-a'));
      expect((await app.request('/api/memory/save', saveTo('user', 'user'))).status).toBe(403);
    });

    it('admits the same session while the person is talking with it', async () => {
      const userTurn = (sessionId: string) => sessionId === 'proj-a';
      for (const auth of [session('proj-a'), session('proj-a', true)]) {
        const app = sessionPolicyApp(auth, undefined, userTurn);
        expect((await app.request('/api/memory/save', saveTo('user', 'user'))).status).toBe(200);
      }
    });

    it('keeps reads open to sessions: the notes are already in their prompt', async () => {
      const app = sessionPolicyApp(session('proj-a'), undefined, () => false);
      expect((await app.request('/api/memory/recent?scope=user&id=user')).status).toBe(200);
    });

    it('leaves the person’s own “About you” editor to first-party clients', async () => {
      for (const auth of [
        { appId: 'desktop-client', scopes: ['ui'] },
        { appId: 'root', scopes: ['root'] },
      ]) {
        const app = sessionPolicyApp(auth, undefined, () => false);
        expect((await app.request('/api/memory/save', saveTo('user', 'user'))).status).toBe(200);
      }
    });
  });

  it('binds memory, history, and transcript search to the session identity', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect(
      (
        await app.request(
          '/api/memory/search',
          jsonPost({ projectId: 'proj-a', gezelId: 'gz-1', query: 'x' }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/api/memory/search',
          jsonPost({ projectId: 'proj-b', gezelId: 'gz-1', query: 'x' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/memory/day?scope=project&id=proj-a&day=2026-08-04', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'edited' }),
        })
      ).status,
    ).toBe(403);
    expect((await app.request('/api/history?project=proj-a&gezel=gz-1')).status).toBe(200);
    expect((await app.request('/api/history?project=proj-a')).status).toBe(403);
    expect((await app.request('/api/sessions/search?q=x&project=proj-a&gezel=gz-1')).status).toBe(
      200,
    );
    expect((await app.request('/api/sessions/search?q=x&project=proj-b&gezel=gz-1')).status).toBe(
      403,
    );
  });

  it('binds question, permission, ask, and message origins to the live session', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    const own = { projectId: 'proj-a', gezelId: 'gz-1', sessionId: 'proj-a' };
    expect((await app.request('/api/questions', jsonPost(own))).status).toBe(200);
    expect((await app.request('/api/permissions/request-and-wait', jsonPost(own))).status).toBe(
      200,
    );
    // Asking and messaging another gezel are coordinator moves (see
    // scope-guard-worker-routes.test.ts); the origin binding applies there.
    const coordinator = sessionPolicyApp(session('proj-a', true));
    const origin = { projectId: 'proj-a', fromGezelId: 'gz-1', fromSessionId: 'proj-a' };
    for (const route of ['/api/asks/request-and-wait', '/api/gezels/gz-2/message']) {
      expect((await coordinator.request(route, jsonPost(origin))).status).toBe(200);
      expect(
        (await coordinator.request(route, jsonPost({ ...origin, fromGezelId: 'gz-9' }))).status,
      ).toBe(403);
      expect((await app.request(route, jsonPost(origin))).status).toBe(403);
    }
    expect(
      (
        await app.request(
          '/api/questions',
          jsonPost({ ...own, projectId: 'proj-b', sessionId: 'other' }),
        )
      ).status,
    ).toBe(403);
  });

  it('binds generic project search private memory to the current gezel', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    expect(
      (
        await app.request(
          '/api/projects/proj-a/tools/search',
          jsonPost({ query: 'vehicle physics', gezelId: 'gz-1' }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/api/projects/proj-a/tools/search',
          jsonPost({ query: 'vehicle physics', gezelId: 'gz-2' }),
        )
      ).status,
    ).toBe(403);
    // Omitting the gezel id intentionally disables private-memory search and
    // remains safe for non-MCP callers.
    expect(
      (
        await app.request(
          '/api/projects/proj-a/tools/search',
          jsonPost({ query: 'vehicle physics' }),
        )
      ).status,
    ).toBe(200);
  });

  it('admits only coordinator, project-scoped craftbook toolset installs and requests', async () => {
    const worker = sessionPolicyApp(session('proj-a'));
    const coordinator = sessionPolicyApp(session('proj-a', true));
    const install = { scope: { kind: 'project', projectId: 'proj-b' } };
    expect(
      (await coordinator.request('/api/catalog/toolset/docblocks/install', jsonPost(install)))
        .status,
    ).toBe(200);
    expect(
      (await worker.request('/api/catalog/toolset/docblocks/install', jsonPost(install))).status,
    ).toBe(403);
    expect(
      (
        await coordinator.request(
          '/api/catalog/toolset/docblocks/install',
          jsonPost({ scope: { kind: 'shared' } }),
        )
      ).status,
    ).toBe(403);

    const request = {
      ...install,
      gezelId: 'gz-1',
      sessionId: 'proj-a',
      sourceId: 'bundled',
      version: '1.0.0',
      craftbookId: 'powerpoint-deck',
    };
    expect(
      (
        await coordinator.request(
          '/api/catalog/toolset/example/request-install-and-wait',
          jsonPost(request),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await coordinator.request(
          '/api/catalog/toolset/example/request-install-and-wait',
          jsonPost({ ...request, sessionId: 'other' }),
        )
      ).status,
    ).toBe(403);
  });

  it('binds project action attribution and task-note authorship to the bearer identity', async () => {
    const app = sessionPolicyApp(session('proj-a'));
    const ownWrite = {
      path: 'out.txt',
      content: 'ok',
      gezelId: 'gz-1',
      sessionId: 'proj-a',
    };
    expect(
      (
        await app.request('/api/projects/proj-a/workspace/file', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(ownWrite),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/api/projects/proj-a/workspace/file', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...ownWrite, gezelId: 'gz-other' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/projects/proj-a/workspace/file', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: 'out.txt', content: 'missing attribution' }),
        })
      ).status,
    ).toBe(403);
    // A shell command's receipt names who ran it (ADR 0039).
    const ownCommand = { command: 'ls', gezelId: 'gz-1', sessionId: 'proj-a' };
    expect(
      (await app.request('/api/projects/proj-a/run-command', jsonPost(ownCommand))).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/api/projects/proj-a/run-command',
          jsonPost({ ...ownCommand, sessionId: 'other' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/api/projects/proj-a/workspace/path?path=out.txt&gezelId=gz-1&sessionId=proj-a',
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/api/projects/proj-a/workspace/path?path=out.txt&gezelId=gz-other&sessionId=proj-a',
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request('/api/projects/proj-a/tasks/1/notes', {
          ...jsonPost({ text: 'note' }),
          headers: { 'content-type': 'application/json', 'x-gezel-actor': 'gz-1' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/api/projects/proj-a/tasks/1/notes', {
          ...jsonPost({ text: 'forged note' }),
          headers: { 'content-type': 'application/json', 'x-gezel-actor': 'gz-other' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await app.request('/api/projects/proj-a/tasks/1/notes/2', { method: 'DELETE' })).status,
    ).toBe(403);
  });
});
