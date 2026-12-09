import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskCheckout } from '@bendyline/gezel';
import { errorToResponse } from '@bendyline/gezel/runtime';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { taskCheckoutDir } from '../git/pull-checkouts.js';
import type { ServiceContext } from './context.js';
import { projectRoutes } from './routes/projects.js';
import { toolRoutes } from './routes/tools.js';

// A review that verifies its findings in the project's own folder reads the
// person's branch, not the pull request. Every workspace reader a session
// reaches has to land in the task's checkout, and nothing may write.

const REPO = 'https://github.com/acme/widgets';
const CHECKOUT: TaskCheckout = {
  kind: 'pull-request',
  number: 12,
  headSha: 'a'.repeat(40),
  ownerNum: 7,
};

let home: string;
let store: Store;
let projectId: string;
let checkoutDir: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-read-root-'));
  store = new Store({ home });
  await store.ensureLayout();
  projectId = (await store.createProject({ name: 'Widgets', github: { url: REPO } })).id;
  const workspace = await store.projectWorkspaceDir(projectId);
  await mkdir(join(workspace, 'src'), { recursive: true });
  await writeFile(join(workspace, 'src', 'app.ts'), 'export const where = "workspace";\n');
  const project = await store.getProject(projectId);
  checkoutDir = taskCheckoutDir(home, project!, CHECKOUT.ownerNum)!;
  await mkdir(join(checkoutDir, 'src'), { recursive: true });
  await writeFile(join(checkoutDir, 'src', 'app.ts'), 'export const where = "pull request";\n');
  await writeFile(join(checkoutDir, 'src', 'added.ts'), 'export const added = true;\n');
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

type Caller = 'reviewer' | 'shard' | 'other-session' | 'person';

function as(caller: Caller) {
  const sessions: Record<string, { taskRef?: string }> = {
    reviewer: { taskRef: `${projectId}/7` },
    shard: { taskRef: `${projectId}/8` },
    other: {},
  };
  const tasks: Record<string, { projectId: string; num: number; checkout?: TaskCheckout }> = {
    [`${projectId}/7`]: { projectId, num: 7, checkout: CHECKOUT },
    // A fanout shard inherits its host's checkout verbatim.
    [`${projectId}/8`]: { projectId, num: 8, checkout: CHECKOUT },
  };
  const auth =
    caller === 'person'
      ? { appId: 'desktop', scopes: ['ui'] }
      : {
          appId: `session:${caller === 'other-session' ? 'other' : caller}`,
          scopes: ['session'],
          gezelId: 'rhea',
        };
  const ctx = {
    home,
    store,
    chat: {
      getSessionRecord: async (id: string) => sessions[id] ?? null,
      sessionRunsOnThisComputer: async () => true,
      keptLocalSources: async () => [],
      markKeptLocal: async () => {},
      markKeptLocalTags: async () => {},
    },
    tasks: { getByRef: async (ref: string) => tasks[ref] ?? null },
    git: {
      pullRequestCheckoutDir: (project: { id: string; github?: { url: string } }, n: number) =>
        taskCheckoutDir(home, project, n),
    },
    history: { log: async () => {} },
  } as unknown as ServiceContext;
  const app = new Hono();
  app.onError((err, c) => {
    const reply = errorToResponse(err, { exposeUnknown: false });
    return c.json(reply.body, reply.status as 500);
  });
  app.use('*', async (c, next) => {
    c.set('auth', auth as never);
    await next();
  });
  app.route('/', projectRoutes(ctx));
  app.route('/', toolRoutes(ctx));
  const request = async (path: string, init?: RequestInit) => {
    const res = await app.request(`/${projectId}${path}`, init);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return {
    get: (path: string) => request(path),
    post: (path: string, body: unknown, method = 'POST') =>
      request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

const q = encodeURIComponent;

describe('workspace reads for a task with a pull request checkout', () => {
  it('land in the checkout for every reader a session reaches', async () => {
    for (const caller of ['reviewer', 'shard'] as const) {
      const s = as(caller);
      const read = await s.get(`/workspace/read?path=${q('src/app.ts')}`);
      expect(read.body.content).toContain('pull request');
      const stat = await s.get(`/workspace/stat?path=${q('src/added.ts')}`);
      expect(stat.body.kind).toBe('file');
      const list = await s.get('/workspace?path=src');
      expect((list.body.files as Array<{ name: string }>).map((f) => f.name).sort()).toEqual([
        'added.ts',
        'app.ts',
      ]);
      const many = await s.post('/tools/read-files', { files: [{ path: 'src/app.ts' }] });
      expect(JSON.stringify(many.body)).toContain('pull request');
      const grep = await s.post('/tools/search-files', { pattern: 'added', literal: true });
      expect(JSON.stringify(grep.body)).toContain('added.ts');
      const found = await s.post('/tools/find-files', { glob: '**/*.ts' });
      expect(found.body.files).toEqual(expect.arrayContaining(['src/added.ts']));
    }
  });

  it('leave everyone else on the project’s own workspace', async () => {
    for (const caller of ['other-session', 'person'] as const) {
      const s = as(caller);
      const read = await s.get(`/workspace/read?path=${q('src/app.ts')}`);
      expect(read.body.content).toContain('workspace');
      const stat = await s.get(`/workspace/stat?path=${q('src/added.ts')}`);
      expect(stat.body.kind).toBe('missing');
    }
  });

  it('refuse workspace writes from the task, and write nothing', async () => {
    const s = as('reviewer');
    const res = await s.post(
      '/workspace/file',
      { path: 'src/app.ts', content: 'export const where = "changed";\n' },
      'PUT',
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('checkout_read_only');
    expect(String(res.body.error)).toContain('pull request #12');
    const workspace = await store.projectWorkspaceDir(projectId);
    expect(await readFile(join(workspace, 'src', 'app.ts'), 'utf8')).toContain('workspace');
    expect(await readFile(join(checkoutDir, 'src', 'app.ts'), 'utf8')).toContain('pull request');
  });

  it('refuse to read rather than fall back when the checkout is gone', async () => {
    await rm(checkoutDir, { recursive: true, force: true });
    const s = as('reviewer');
    const read = await s.get(`/workspace/read?path=${q('src/app.ts')}`);
    expect(read.status).toBe(409);
    expect(read.body.code).toBe('checkout_gone');
    const grep = await s.post('/tools/search-files', { pattern: 'workspace', literal: true });
    expect(grep.status).toBe(409);
    expect(JSON.stringify(grep.body)).not.toContain('app.ts');
  });
});
