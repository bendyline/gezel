import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KeptLocalSource } from '@bendyline/gezel';
import { errorToResponse } from '@bendyline/gezel/runtime';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { TaskManager } from '../tasks/manager.js';
import type { ServiceContext } from './context.js';
import { audioRoutes } from './routes/audio.js';
import { connectorRoutes } from './routes/connectors.js';
import { projectTaskRoutes } from './routes/project-tasks.js';
import { projectRoutes } from './routes/projects.js';
import { referencePreviewRoutes } from './routes/reference-preview.js';
import { reportActionRoutes } from './routes/report-actions.js';
import { toolRoutes } from './routes/tools.js';

// A Google calendar is kept on models on this computer until the person
// allows cloud ones. A route that opens artifacts and forgets to ask hands a
// cloud model the event it was asked not to send, so every one is here.

const EVENT = 'data/work/2026-11/003--dentist.md';
const SECRET = 'Dentist, root canal';
const REPORT = 'reports/plan.md';

let home: string;
let store: Store;
let projectId: string;

const disk = vi.hoisted(() => ({ interruptTarget: '', orphan: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      if (disk.interruptTarget && String(args[0]).startsWith(`${disk.interruptTarget}.tmp-`)) {
        disk.orphan = String(args[0]);
        await fs.writeFile(disk.orphan, 'partial');
        throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
      }
      return fs.writeFile(...args);
    },
    rm: async (...args: Parameters<typeof fs.rm>) => {
      if (args[0] === disk.orphan)
        throw Object.assign(new Error('Disk unavailable'), { code: 'EIO' });
      return fs.rm(...args);
    },
  };
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-kept-routes-'));
  store = new Store({ home });
  await store.ensureLayout();
  projectId = (await store.createProject({ name: 'Week' })).id;
  await bindCalendar({});
  const root = store.projectArtifactsDir(projectId);
  for (const [path, text] of [
    [EVENT, `# ${SECRET}\n`],
    [REPORT, '# Plan\n'],
    ['data/news/item.md', '# News\n'],
  ] as const) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
});

afterEach(async () => {
  disk.interruptTarget = '';
  disk.orphan = '';
  await rm(home, { recursive: true, force: true });
});

async function bindCalendar(extra: { allowCloudModels?: boolean }): Promise<void> {
  await store.updateProject(projectId, {
    connectors: [
      {
        id: 'calendar-google:ab12',
        type: 'calendar-google',
        displayName: 'Work',
        corpusDir: 'data/work',
        account: 'sam@example.com',
        config: {},
        ...extra,
      },
      { id: 'news', type: 'rss-feed', corpusDir: 'data/news', config: {} },
    ],
  });
}

type Caller = 'person' | 'cloud' | 'local' | 'outside-app' | 'app-grant';

const AUTH: Record<Caller, { appId: string; scopes: string[]; gezelId?: string }> = {
  person: { appId: 'desktop', scopes: ['ui'] },
  cloud: { appId: 'session:cloud', scopes: ['session'], gezelId: 'ada' },
  local: { appId: 'session:local', scopes: ['session'], gezelId: 'leo' },
  'outside-app': { appId: 'harness:claude-code', scopes: ['harness'] },
  'app-grant': { appId: 'some-app', scopes: ['openai'] },
};

function as(caller: Caller, opts: { kept?: KeptLocalSource[] } = {}) {
  const marked: KeptLocalSource[][] = [];
  const searchOpts: Array<Record<string, unknown>> = [];
  const ctx = {
    home,
    store,
    chat: {
      sessionRunsOnThisComputer: async (id: string) => id === 'local',
      markKeptLocal: async (_id: string, sources: KeptLocalSource[]) => {
        marked.push(sources);
      },
      markKeptLocalTags: async () => {},
      keptLocalSources: async () => opts.kept ?? [],
      getSessionRecord: async () => null,
    },
    history: { log: async () => {} },
    tasks: new TaskManager(store),
    catalog: { list: async () => [] },
    git: {},
    contentIndex: {
      readDocAsMarkdown: vi.fn(async () => ({ found: true, markdown: SECRET })),
    },
    reportActions: { listForReport: vi.fn(async () => ({ actions: [SECRET] })) },
    connectors: {
      status: async () => ({
        configured: true,
        bindings: [
          {
            id: 'calendar-google:ab12',
            type: 'calendar-google',
            account: 'sam@example.com',
            allowCloudModels: false,
          },
        ],
      }),
    },
    connectorActions: {
      list: async () => ({
        pending: [
          { draftId: 'd1', bindingId: 'calendar-google:ab12', input: SECRET },
          { draftId: 'd2', bindingId: 'news', input: 'fine' },
        ],
      }),
    },
    search: {
      searchProject: async (_q: string, o: Record<string, unknown>) => {
        searchOpts.push(o);
        const omit = o.omitArtifact as ((p: string, path: string) => boolean) | undefined;
        const results = [
          { id: 'a', retrievalSource: 'artifacts', projectId, path: EVENT, snippet: SECRET },
          { id: 'b', retrievalSource: 'artifacts', projectId, path: 'data/news/item.md' },
        ].filter((r) => !omit?.(r.projectId, r.path));
        return { results, truncated: false };
      },
    },
  } as unknown as ServiceContext;
  const app = new Hono();
  app.onError((err, c) => {
    const reply = errorToResponse(err, { exposeUnknown: false });
    return c.json(reply.body, reply.status as 500);
  });
  app.use('*', async (c, next) => {
    c.set('auth', AUTH[caller] as never);
    await next();
  });
  for (const routes of [
    projectRoutes,
    projectTaskRoutes,
    toolRoutes,
    referencePreviewRoutes,
    reportActionRoutes,
    connectorRoutes,
  ]) {
    app.route('/', routes(ctx));
  }
  const request = async (path: string, init?: RequestInit) => {
    const res = await app.request(`/${projectId}${path}`, init);
    return { status: res.status, text: await res.text() };
  };
  return {
    marked,
    searchOpts,
    get: (path: string) => request(path),
    putRaw: (path: string, bytes: string) => request(path, { method: 'PUT', body: bytes }),
    post: (path: string, body: unknown, method = 'POST') =>
      request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

const q = encodeURIComponent;

describe('privacy during storage failures', () => {
  const protectedWriter = () =>
    as('local', { kept: [{ projectId, bindingId: 'calendar-google:ab12', name: 'Work' }] });

  it('withholds every non-owner and prevents publication until the ledger is repaired', async () => {
    const file = join(home, 'projects', projectId, 'kept-local.json');
    const task = await new TaskManager(store).create(projectId, {
      title: 'Synthetic task',
      assignee: { kind: 'gezel', gezelId: 'leo' },
      steps: [{ name: 'Review' }],
    });
    const notes = `/tasks/${task.num}/notes`;
    const original = await as('person').post(notes, { text: 'Original note' });
    const noteId = JSON.parse(original.text).note.id;
    await writeFile(file, '{ damaged');
    for (const caller of ['local', 'cloud', 'outside-app', 'app-grant'] as const) {
      const result = await as(caller).get(`/artifacts/read?path=${REPORT}`);
      expect(result.status).toBe(503);
      expect(result.text).not.toContain('# Plan');
    }
    const writer = protectedWriter();
    expect(
      (await writer.post('/artifacts/write', { path: REPORT, content: 'New text' }, 'PUT')).status,
    ).toBe(503);
    expect((await writer.putRaw(`/artifacts/raw?path=${REPORT}`, 'New bytes')).status).toBe(503);
    expect((await writer.post(notes, { text: 'New note' })).status).toBe(503);
    expect((await writer.post(`${notes}/${noteId}`, { text: 'Edited note' }, 'PATCH')).status).toBe(
      503,
    );
    expect(await readFile(file, 'utf8')).toBe('{ damaged');
    expect((await as('person').get(`/artifacts/read?path=${REPORT}`)).text).toContain('# Plan');
    expect(
      (await new TaskManager(store).listNotes(projectId, task.num)).map((n) => n.text),
    ).toEqual(['Original note']);
    await writeFile(file, JSON.stringify({ version: 1, entries: [] }));
    expect(
      (await writer.putRaw(`/artifacts/raw?path=artifacts/artifacts/${REPORT}`, 'New bytes'))
        .status,
    ).toBe(200);
    expect((await writer.post(`${notes}/${noteId}`, { text: 'Edited note' }, 'PATCH')).status).toBe(
      200,
    );
    expect((await as('cloud').get(notes)).status).toBe(403);
    expect((await as('cloud').get(`/artifacts/read?raw=1&path=${REPORT}`)).status).toBe(403);
  });

  it('retains the classification across interruption and retries after restart', async () => {
    disk.interruptTarget = join(store.projectArtifactsDir(projectId), REPORT);
    const write = () =>
      protectedWriter().post('/artifacts/write', { path: REPORT, content: 'New text' }, 'PUT');
    expect((await write()).status).toBe(500);
    expect(await readFile(disk.orphan, 'utf8')).toBe('partial');
    const temporary = REPORT + disk.orphan.slice(disk.interruptTarget.length);
    disk.interruptTarget = '';
    expect(await store.readProjectArtifact(projectId, REPORT)).toBe('# Plan\n');
    store = new Store({ home });
    const entries = await store.readKeptLocal(projectId);
    expect(entries.map((e) => e.path)).toContain(REPORT);
    expect(entries.map((e) => e.path)).toContain(temporary);
    expect((await as('cloud').get(`/artifacts/read?path=${q(temporary)}`)).status).toBe(403);
    expect((await as('cloud').get(`/artifacts/read?path=${REPORT}`)).status).toBe(403);
    expect((await write()).status).toBe(200);
    expect(await store.readProjectArtifact(projectId, REPORT)).toBe('New text');
    expect(await store.readKeptLocal(projectId)).toEqual(entries);
  });

  it('rechecks an in-flight read when a protected writer replaces the original', async () => {
    const original = store.readProjectArtifact.bind(store);
    vi.spyOn(store, 'readProjectArtifact').mockImplementationOnce(async (id, path) => {
      expect(
        (await protectedWriter().putRaw(`/artifacts/raw?path=${REPORT}`, 'Private replacement'))
          .status,
      ).toBe(200);
      return original(id, path);
    });
    const result = await as('cloud').get(`/artifacts/read?path=${REPORT}`);
    expect(result.status).toBe(403);
    expect(result.text).not.toContain('Private replacement');
    expect((await store.readKeptLocal(projectId)).map((e) => e.path)).toEqual([REPORT]);
  });
});

/** Every read of one event, and what a caller that may see it is answered. */
const READS: Array<
  [string, (c: ReturnType<typeof as>) => Promise<{ status: number; text: string }>]
> = [
  ['read', (c) => c.get(`/artifacts/read?path=${q(EVENT)}`)],
  ['raw read', (c) => c.get(`/artifacts/read?raw=1&path=${q(EVENT)}`)],
  ['read spelled another way', (c) => c.get(`/artifacts/read?path=${q(`reports/../${EVENT}`)}`)],
  ['slice', (c) => c.get(`/artifacts/slice?path=${q(EVENT)}`)],
  ['slice by bare name', (c) => c.get(`/artifacts/slice?path=${q('003--dentist.md')}`)],
  ['resolve', (c) => c.get(`/artifacts/resolve?path=${q(EVENT)}`)],
  ['grep', (c) => c.post('/artifacts/grep', { path: EVENT, pattern: 'Dentist' })],
  ['reference preview', (c) => c.get(`/reference-preview?kind=artifact&path=${q(EVENT)}`)],
  [
    'read as markdown',
    (c) => c.post('/tools/read-doc-as-markdown', { path: EVENT, artifact: true }),
  ],
  ['report actions', (c) => c.get(`/report-actions?path=${q(EVENT)}`)],
  ['search', (c) => c.post('/tools/search', { query: 'dentist' })],
  ['connection drafts', (c) => c.get('/connectors/actions')],
];

describe('reading a kept connection', () => {
  it.each(READS)('%s: the person and a gezel on a local model see it', async (_name, read) => {
    for (const caller of ['person', 'local'] as const) {
      const answer = await read(as(caller));
      expect(answer.status, caller).toBe(200);
      expect(answer.text, caller).toContain('entist');
    }
  });

  it.each(READS)('%s: a cloud gezel and an app Gezel cannot see do not', async (_name, read) => {
    for (const caller of ['cloud', 'outside-app', 'app-grant'] as const) {
      const answer = await read(as(caller));
      expect(answer.text, caller).not.toContain(SECRET);
      expect(answer.text, caller).not.toContain('root canal');
    }
  });

  it.each(READS)('%s: a cloud gezel sees it once the person allows it', async (_name, read) => {
    await bindCalendar({ allowCloudModels: true });
    const answer = await read(as('cloud'));
    expect(answer.status).toBe(200);
    expect(answer.text).toContain('entist');
  });

  it.each(READS.filter(([name]) => name !== 'connection drafts'))(
    '%s: marks the conversation of a gezel on a local model',
    async (_name, read) => {
      const local = as('local');
      await read(local);
      expect(local.marked.flat().map((s) => s.name)).toContain('Work');
      const person = as('person');
      await read(person);
      expect(person.marked).toEqual([]);
    },
  );

  it('tells a cloud gezel why, and what the person can do', async () => {
    const refused = await as('cloud').get(`/artifacts/read?path=${q(EVENT)}`);
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('Work stays on this computer');
    expect(refused.text).toContain('Let cloud AI read this');
  });

  it('does not confirm a name a cloud gezel guessed', async () => {
    const answer = await as('cloud').get(`/artifacts/slice?path=${q('003--dentist.md')}`);
    expect(JSON.parse(answer.text)).toEqual({ kind: 'missing' });
  });
});

describe('listing', () => {
  const names = async (caller: Caller, query: string) =>
    (
      JSON.parse((await as(caller).get(`/artifacts${query}`)).text) as {
        files: { path: string }[];
      }
    ).files.map((f) => f.path);

  it('leaves a kept folder out for a cloud gezel and nothing else', async () => {
    expect(await names('cloud', '?recursive=1')).not.toContain(EVENT);
    expect(await names('cloud', '?recursive=1')).toContain('data/news/item.md');
    expect(await names('cloud', '?path=data')).toEqual(['data/news']);
    expect(await names('cloud', '?path=data/work')).toEqual([]);
    expect(await names('local', '?recursive=1')).toContain(EVENT);
    expect(await names('person', '?recursive=1')).toContain(EVENT);
  });
});

describe('what leaves a kept folder', () => {
  it('cannot be copied to the workspace by a cloud gezel', async () => {
    const copy = await as('cloud').post('/workspace/copy-from-artifact', {
      source: EVENT,
      dest: 'event.md',
    });
    expect(copy.status).toBe(403);
    expect(
      await store.readProjectWorkspaceFile(projectId, 'event.md').catch(() => null),
    ).toBeNull();
  });

  it('is remembered when a conversation that read it writes a file', async () => {
    const kept = [{ projectId, bindingId: 'calendar-google:ab12', name: 'Work' }];
    const local = as('local', { kept });
    await local.post('/artifacts/write', { path: 'reports/week.md', content: SECRET }, 'PUT');
    expect((await as('cloud').get('/artifacts/read?path=reports/week.md')).status).toBe(403);
    expect((await as('local').get('/artifacts/read?path=reports/week.md')).status).toBe(200);

    // Renaming it does not free it, whoever renames it.
    await as('person').post('/artifacts/rename', {
      fromPath: 'reports/week.md',
      toPath: 'reports/renamed.md',
    });
    expect((await as('cloud').get('/artifacts/read?path=reports/renamed.md')).status).toBe(403);
    expect(
      (
        await as('cloud').post('/artifacts/rename', {
          fromPath: 'reports/renamed.md',
          toPath: 'reports/free.md',
        })
      ).status,
    ).toBe(403);
  });

  it('fences the task a conversation that read it writes a note to', async () => {
    const kept = [{ projectId, bindingId: 'calendar-google:ab12', name: 'Work' }];
    const make = async () =>
      (
        await new TaskManager(store).create(projectId, {
          title: 'Plan the week',
          assignee: { kind: 'gezel', gezelId: 'leo' },
          steps: [{ name: 'Look' }],
        })
      ).num;
    const [noted, ordinary] = [await make(), await make()];
    await as('local', { kept }).post(`/tasks/${noted}/notes`, { text: SECRET });
    await as('local').post(`/tasks/${ordinary}/notes`, { text: 'fine' });
    expect((await as('cloud').get(`/tasks/${noted}/notes`)).status).toBe(403);
    expect((await as('local').get(`/tasks/${noted}/notes`)).text).toContain(SECRET);
    expect((await as('cloud').get(`/tasks/${ordinary}/notes`)).status).toBe(200);
  });

  it('moves with a renamed folder, and frees nothing beside it', async () => {
    const kept = [{ projectId, bindingId: 'calendar-google:ab12', name: 'Work' }];
    await as('local', { kept }).post(
      '/artifacts/write',
      { path: 'reports/week.md', content: SECRET },
      'PUT',
    );
    await as('person').post('/artifacts/rename', { fromPath: 'reports', toPath: 'archive' });
    expect((await as('cloud').get('/artifacts/read?path=archive/week.md')).status).toBe(403);
    expect((await as('cloud').get('/artifacts/read?path=archive/plan.md')).status).toBe(200);
  });

  it('is not remembered when an ordinary conversation writes one', async () => {
    await as('local').post('/artifacts/write', { path: REPORT, content: 'x' }, 'PUT');
    expect((await as('cloud').get(`/artifacts/read?path=${REPORT}`)).status).toBe(200);
  });

  it('keeps whose account it is from a cloud gezel', async () => {
    expect((await as('cloud').get('/connectors')).text).not.toContain('sam@example.com');
    expect((await as('person').get('/connectors')).text).toContain('sam@example.com');
  });
});

describe('speech and transcription', () => {
  /** Whether the request was held to the engine on this computer. */
  async function stayedHere(
    caller: Caller,
    path: '/synthesize' | '/transcribe',
    body: Record<string, unknown>,
    kept: KeptLocalSource[] = [],
  ): Promise<boolean> {
    let stayHere: boolean | undefined;
    const providerForRequest = async (_model: unknown, opts: { stayHere: boolean }) => {
      stayHere = opts.stayHere;
      throw new Error('far enough');
    };
    const ctx = {
      home,
      store,
      chat: {
        keptLocalSources: async (id: string) => (id === 'kept' || id === 'local' ? kept : []),
        sessionRunsOnThisComputer: async (id: string) => id === 'local',
        markKeptLocal: async () => {},
      },
      tts: { providerForRequest },
      stt: { providerForRequest },
    } as unknown as ServiceContext;
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('auth', AUTH[caller] as never);
      await next();
    });
    app.route('/', audioRoutes(ctx));
    await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, ...body }),
    });
    if (stayHere === undefined) throw new Error('the request never asked for an engine');
    return stayHere;
  }

  it('may use the engine the person picked for ordinary text', async () => {
    expect(await stayedHere('person', '/synthesize', { text: 'Hi.' })).toBe(false);
    expect(await stayedHere('cloud', '/synthesize', { text: 'Hi.' })).toBe(false);
    expect(await stayedHere('person', '/synthesize', { text: 'Hi.', sourcePath: REPORT })).toBe(
      false,
    );
    expect(
      await stayedHere('person', '/transcribe', { audio: { data: 'AAAA', mimeType: 'audio/wav' } }),
    ).toBe(false);
  });

  it('stays here for a file that is kept here, whoever asks', async () => {
    expect(await stayedHere('person', '/synthesize', { text: SECRET, sourcePath: EVENT })).toBe(
      true,
    );
    expect(
      await stayedHere('person', '/synthesize', { text: SECRET, sourcePath: `artifacts/${EVENT}` }),
    ).toBe(true);
    expect(await stayedHere('person', '/transcribe', { audio: { artifactPath: EVENT } })).toBe(
      true,
    );
  });

  it('stays here for a conversation that read what is kept here', async () => {
    const source = { projectId, bindingId: 'calendar-google:ab12', name: 'Work' };
    // The gezel speaks, and the app reads its reply aloud.
    expect(await stayedHere('local', '/synthesize', { text: SECRET }, [source])).toBe(true);
    expect(
      await stayedHere('person', '/synthesize', { text: SECRET, sessionId: 'kept' }, [source]),
    ).toBe(true);
  });

  it('never spends the person’s credit for another app', async () => {
    for (const caller of ['outside-app', 'app-grant'] as const) {
      expect(await stayedHere(caller, '/synthesize', { text: 'Hi.' })).toBe(true);
    }
  });

  it('stays here when it cannot be checked', async () => {
    await writeFile(join(home, 'projects', projectId, 'kept-local.json'), '{ damaged');
    expect(await stayedHere('person', '/synthesize', { text: 'x', sourcePath: REPORT })).toBe(true);
  });
});

describe('search', () => {
  it('asks for kept memories to be left out only where the model is elsewhere', async () => {
    const cloud = as('cloud');
    await cloud.post('/tools/search', { query: 'dentist' });
    expect(cloud.searchOpts[0]).toMatchObject({ omitKeptLocalMemory: true });
    const local = as('local');
    await local.post('/tools/search', { query: 'dentist' });
    expect(local.searchOpts[0]).not.toHaveProperty('omitKeptLocalMemory');
  });
});
