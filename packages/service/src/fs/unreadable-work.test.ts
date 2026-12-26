import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  type Lookout,
  PROMPT_DRAFT_FILES_DIR_NAME,
  PROMPT_DRAFT_MESSAGE_FILE,
  type Task,
} from '@bendyline/gezel';
import { PageLibraryLineSchema } from '@bendyline/gezel/pages';
import {
  projectLocalImportsFile,
  projectLocalPendingImportsFile,
  projectLookoutStateFile,
  projectLookoutsFile,
  projectPageLibrariesFile,
  projectTaskAboutFile,
  projectTaskFile,
  toolsetConfigFile,
} from '@bendyline/gezel/paths';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOSTS_FILE,
  addConnectionHosts,
  readConnectionHosts,
  removeConnectionHost,
} from '../connectors/natives/website-hosts.js';
import type { NormalizedRecord } from '../connectors/types.js';
import { pruneRecords, writeRecord } from '../connectors/writer.js';
import { DiffpackDraftStore } from '../diffpack/draft-store.js';
import { DiffpackManager } from '../diffpack/manager.js';
import { HistoryManager } from '../history/manager.js';
import type { ServiceContext } from '../http/context.js';
import { projectLookoutRoutes } from '../http/routes/lookouts.js';
import { LookoutManager } from '../lookouts/manager.js';
import { ensureNightShiftOversightTask } from '../meester/night-shift-oversight.js';
import { ensurePageLibrariesForPage } from '../page-libraries/service.js';
import { PromptDraftManager } from '../prompt-drafts/manager.js';
import { TaskManager } from '../tasks/manager.js';
import { fixtureCraftbook } from '../test-support/task-runner-fakes.js';
import { syncProjectImports } from '../workspace/import-sync.js';
import { UnreadableFileError } from './state-file.js';
import { Store } from './store.js';

// The rest of the places that took "could not read it" for "it is not there"
// (see unreadable-state.test.ts): work in progress, folders as well as files.

const { busy } = vi.hoisted(() => ({ busy: new Set<string>() }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const guard =
    <A extends unknown[], R>(fn: (path: never, ...rest: A) => Promise<R>) =>
    async (path: unknown, ...rest: A): Promise<R> => {
      if (typeof path === 'string' && busy.has(resolve(path))) {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), {
          code: 'EBUSY',
        });
      }
      return fn(path as never, ...rest);
    };
  const mocked = {
    ...actual,
    readFile: guard(actual.readFile as never),
    readdir: guard(actual.readdir as never),
  };
  return { ...mocked, default: mocked };
});

const CANNOT_OPEN = /could not open/;
const PROJECT = 'default';
const at = '2026-12-25T10:00:00.000Z';
let home: string;
let store: Store;

/** Run `work` while `path`, a file or a folder, cannot be opened. */
async function whileBusy<T>(path: string, work: () => Promise<T>): Promise<T> {
  await access(path);
  busy.add(resolve(path));
  try {
    return await work();
  } finally {
    busy.clear();
  }
}

async function save(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-unreadable-work-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createProject({ name: 'Default' });
});

afterEach(async () => {
  busy.clear();
  await rm(home, { recursive: true, force: true });
});

describe('unsent drafts', () => {
  const manager = () =>
    new PromptDraftManager({
      store,
      events: { publishProjectEvent: () => {} },
      now: () => new Date(2026, 11, 25, 12),
    });

  it('does not delete one whose attachments it could not list', async () => {
    const drafts = manager();
    const draft = await drafts.create(PROJECT, { gezelId: 'tomas', content: 'See the photo' });
    const attached = join(drafts.rootDir(PROJECT), draft.id, PROMPT_DRAFT_FILES_DIR_NAME);
    await save(join(attached, 'oma.jpg'), 'a photo');

    // Emptying the text deletes a draft that has nothing else in it.
    await whileBusy(attached, async () => {
      await expect(drafts.writeContent(PROJECT, draft.id, '')).rejects.toThrow(CANNOT_OPEN);
    });

    expect(await readFile(join(attached, 'oma.jpg'), 'utf8')).toBe('a photo');
    expect((await drafts.get(PROJECT, draft.id))?.content).toBe('See the photo');
  });

  it('does not number a new one over those in a folder it could not list', async () => {
    const drafts = manager();
    const first = await drafts.create(PROJECT, { gezelId: 'tomas', content: 'A letter to Oma' });

    await whileBusy(drafts.rootDir(PROJECT), async () => {
      await expect(drafts.create(PROJECT, { gezelId: 'tomas', content: 'New' })).rejects.toThrow(
        CANNOT_OPEN,
      );
    });

    expect((await drafts.get(PROJECT, first.id))?.content).toBe('A letter to Oma');
  });

  it('still lists the others when one would not open', async () => {
    const drafts = manager();
    const first = await drafts.create(PROJECT, { gezelId: 'tomas', content: 'A letter to Oma' });
    await drafts.create(PROJECT, { gezelId: 'tomas', content: 'The other one' });
    const text = join(drafts.rootDir(PROJECT), first.id, PROMPT_DRAFT_MESSAGE_FILE);

    const listed = await whileBusy(text, () => drafts.list(PROJECT));

    expect(listed.map((draft) => draft.title)).toEqual(['The other one']);
  });
});

describe('a change proposal', () => {
  const packId = '7';
  const after = (path: string) =>
    join(store.projectArtifactsDir(PROJECT), 'diffpacks', packId, 'after', path);

  async function workspaceFile(path: string, contents: string): Promise<string> {
    const full = join(await store.projectWorkspaceDir(PROJECT), path);
    await save(full, contents);
    return full;
  }

  it('does not start again from the workspace when its own copy would not open', async () => {
    const drafts = new DiffpackDraftStore(store);
    await workspaceFile('a.ts', 'one\ntwo\nthree\n');
    await drafts.replaceIn(PROJECT, packId, { path: 'a.ts', find: 'one', replace: 'ONE' });

    await whileBusy(after('a.ts'), async () => {
      await expect(
        drafts.replaceIn(PROJECT, packId, { path: 'a.ts', find: 'three', replace: 'THREE' }),
      ).rejects.toThrow(CANNOT_OPEN);
      await expect(drafts.readBinary(PROJECT, packId, 'a.ts')).rejects.toThrow(CANNOT_OPEN);
    });

    expect(await drafts.read(PROJECT, packId, 'a.ts')).toBe('ONE\ntwo\nthree\n');
  });

  it('keeps the files it already marked for removal', async () => {
    const drafts = new DiffpackDraftStore(store);
    await workspaceFile('a.ts', 'a\n');
    await workspaceFile('b.ts', 'b\n');
    await drafts.delete(PROJECT, packId, 'a.ts');
    const pack = join(store.projectArtifactsDir(PROJECT), 'diffpacks', packId);
    const list = (await readdir(pack)).find((name) => name.endsWith('.json'))!;

    await whileBusy(join(pack, list), async () => {
      await expect(drafts.delete(PROJECT, packId, 'b.ts')).rejects.toThrow(CANNOT_OPEN);
    });

    expect(await drafts.listDeletions(PROJECT, packId)).toEqual(['a.ts']);
  });

  it('is sealed later when a file would not open as its task finished', async () => {
    const task = { ref: `${PROJECT}/${packId}`, status: 'complete' } as Task;
    const manager = new DiffpackManager({
      home,
      store,
      tasks: { getByRef: async () => task } as unknown as TaskManager,
    });
    const original = await workspaceFile('a.ts', 'before\n');
    await manager.ensure(PROJECT, packId, {
      title: 'Fix the thing',
      origin: { kind: 'manual' },
      taskRef: task.ref,
    });
    await manager.drafts.write(PROJECT, packId, 'a.ts', 'after\n');

    // Sealed without the original, a one-line change would read as a new file.
    await whileBusy(original, async () => {
      await manager.settleForTask(PROJECT, task.ref, 'complete').catch(() => {});
      expect((await manager.get(PROJECT, packId)).status).toBe('drafting');
    });

    const pack = await manager.get(PROJECT, packId);
    expect(pack.status).toBe('ready');
    expect(pack.files).toMatchObject([{ path: 'a.ts', change: 'modify' }]);
  });
});

describe('a task', () => {
  async function plan(num: number, over: Partial<Task> = {}): Promise<Task> {
    await store.writeTask({
      projectId: PROJECT,
      num,
      ref: `${PROJECT}/${num}`,
      title: `Task ${num}`,
      description: 'Everything the crew needs to know.',
      status: 'active',
      assignee: { kind: 'user' },
      craftbook: fixtureCraftbook([{ id: 'plan', name: 'Plan', createdAt: at }]),
      activeStepId: 'plan',
      createdAt: at,
      updatedAt: at,
      createdBy: { kind: 'user' },
      ...over,
    } as Task);
    return (await store.readTask(PROJECT, num))!;
  }

  it('keeps a description it was read without', async () => {
    await plan(1);
    const about = projectTaskAboutFile(home, PROJECT, 1);

    const restarted = new Store({ home });
    const read = await whileBusy(about, () => restarted.readTask(PROJECT, 1));
    expect(read?.description).toBeUndefined();
    await restarted.writeTask({ ...read!, title: 'Renamed' });

    expect(await new Store({ home }).readTask(PROJECT, 1)).toMatchObject({
      title: 'Renamed',
      description: 'Everything the crew needs to know.',
    });
  });

  it('still loses its description when the person clears it', async () => {
    await plan(1);
    const tasks = new TaskManager(store, new HistoryManager(home));
    await tasks.update(PROJECT, 1, { description: '' });
    expect((await store.readTask(PROJECT, 1))?.description).toBeUndefined();
    await expect(access(projectTaskAboutFile(home, PROJECT, 1))).rejects.toThrow();
  });

  it('is told apart from a deleted one by whoever asks', async () => {
    await plan(1);
    await whileBusy(projectTaskFile(home, PROJECT, 1), async () => {
      const fresh = new Store({ home });
      await expect(fresh.readTask(PROJECT, 1, { throwIfUnreadable: true })).rejects.toThrow(
        UnreadableFileError,
      );
      await expect(fresh.listProjectTasks(PROJECT, { throwIfUnreadable: true })).rejects.toThrow(
        UnreadableFileError,
      );
      expect(await fresh.readTask(PROJECT, 1)).toBeNull();
    });
    expect(await store.readTask(PROJECT, 2, { throwIfUnreadable: true })).toBeNull();
  });
});

describe('the nightly review', () => {
  it('is not installed a second time when the first would not open', async () => {
    const meester = await store.createGezel({ name: 'Wren', role: 'Meester' });
    await store.writeConfig({ meesterGezelId: meester.id });
    const reviews = async () =>
      (await store.listProjectTasks(PROJECT)).filter((t) => t.title.startsWith('Night-shift'));
    await ensureNightShiftOversightTask(store, new TaskManager(store, new HistoryManager(home)));
    const [installed] = await reviews();
    expect(installed).toBeDefined();

    // As at the next start, when nothing about the task is in memory yet.
    const restarted = new Store({ home });
    await whileBusy(projectTaskFile(home, PROJECT, installed!.num), () =>
      ensureNightShiftOversightTask(
        restarted,
        new TaskManager(restarted, new HistoryManager(home)),
      ),
    );

    expect((await reviews()).map((task) => task.num)).toEqual([installed!.num]);
  });
});

describe('lookouts', () => {
  const lookout = (id: string): Lookout =>
    ({
      id,
      name: `Lookout ${id}`,
      enabled: true,
      state: 'armed',
      source: { kind: 'camera', bindingId: 'cam1' },
      condition: { kind: 'motion' },
      actions: [{ kind: 'notify' }],
      createdBy: { kind: 'person' },
      createdAt: at,
      updatedAt: at,
    }) as Lookout;

  it('refuses a change it would have to make to an empty list', async () => {
    await store.writeLookouts(PROJECT, [lookout('a'), lookout('b')]);
    expect(await store.listLookouts(PROJECT)).toHaveLength(2);

    await whileBusy(projectLookoutsFile(home, PROJECT), async () => {
      await expect(store.writeLookouts(PROJECT, [lookout('c')])).rejects.toThrow(CANNOT_OPEN);
      await expect(store.listLookouts(PROJECT)).rejects.toThrow(CANNOT_OPEN);
    });

    expect((await store.listLookouts(PROJECT)).map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('saves back one written by a newer version', async () => {
    const newer = { id: 'z', condition: { kind: 'smells-like-smoke' } };
    await store.writeLookouts(PROJECT, [lookout('a')]);
    const file = projectLookoutsFile(home, PROJECT);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    await save(file, JSON.stringify({ ...stored, lookouts: [...stored.lookouts, newer] }));

    await store.writeLookouts(PROJECT, [lookout('b')]);

    expect(JSON.parse(await readFile(file, 'utf8')).lookouts).toMatchObject([{ id: 'b' }, newer]);
  });

  it('keeps today’s counts, and says why, when its record would not open', async () => {
    const state = {
      version: 1 as const,
      counters: { a: { day: '2026-12-25', fired: 3 } },
      firings: [],
    };
    await store.writeLookouts(PROJECT, [lookout('a')]);
    await store.writeLookoutState(PROJECT, state as never);
    const saved = await readFile(projectLookoutStateFile(home, PROJECT), 'utf8');
    const manager = new LookoutManager({
      home,
      store,
      history: new HistoryManager(home),
      publishProject: () => {},
      publishGlobal: () => {},
    } as never);
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('auth' as never, { scopes: ['ui'] } as never);
      await next();
    });
    app.route(
      '/api/projects',
      projectLookoutRoutes({ store, lookouts: manager } as unknown as ServiceContext),
    );

    await whileBusy(projectLookoutStateFile(home, PROJECT), async () => {
      const res = await app.request(`/api/projects/${PROJECT}/lookouts/a`, { method: 'DELETE' });
      expect(res.status).toBe(423);
      expect(((await res.json()) as { error: string }).error).toMatch(CANNOT_OPEN);
    });
    expect(await readFile(projectLookoutStateFile(home, PROJECT), 'utf8')).toBe(saved);
    expect((await store.listLookouts(PROJECT)).map((l) => l.id)).toContain('a');

    // Once read, the last copy stands in, so an alert waits for no other program.
    const listed = await manager.list(PROJECT);
    const again = await whileBusy(projectLookoutStateFile(home, PROJECT), () =>
      manager.list(PROJECT),
    );
    expect(again).toEqual(listed);
  });
});

describe('gezels that belong to a project', () => {
  it('get a folder each, though two share a name', async () => {
    const first = await store.createProjectGezel(PROJECT, { name: 'Mila', about: 'The first.' });
    const second = await store.createProjectGezel(PROJECT, { name: 'Mila', about: 'The second.' });
    expect(second.id).not.toBe(first.id);
    expect((await store.getGezel(first.id))?.about).toContain('The first.');
    expect((await store.getGezel(second.id))?.about).toContain('The second.');

    await expect(
      store.createProjectGezel(PROJECT, { name: 'Other', localId: 'mila', about: 'A third.' }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await store.getGezel(first.id))?.about).toContain('The first.');
  });
});

describe('settings kept beside a feature', () => {
  it('keeps the other values of a toolset', async () => {
    await store.writeToolsetConfigValues('mail', { host: 'imap.example', port: '993' });
    await whileBusy(toolsetConfigFile(home, 'mail'), async () => {
      await expect(store.readToolsetConfig('mail')).rejects.toThrow(CANNOT_OPEN);
    });
    expect((await store.readToolsetConfig('mail'))?.values).toEqual({
      host: 'imap.example',
      port: '993',
    });
  });

  it('keeps the hosts a website connection has learned', async () => {
    const dir = join(home, 'connection');
    await addConnectionHosts(dir, ['cdn.example', 'login.example']);

    await whileBusy(join(dir, HOSTS_FILE), async () => {
      await expect(addConnectionHosts(dir, ['new.example'])).rejects.toThrow(CANNOT_OPEN);
      await expect(removeConnectionHost(dir, 'cdn.example')).rejects.toThrow(CANNOT_OPEN);
      expect(await readConnectionHosts(dir)).toEqual([]);
    });

    expect(await readConnectionHosts(dir)).toEqual(['cdn.example', 'login.example']);
  });

  it('opens a page without settling its library versions anew', async () => {
    const pins = { react: { classic: '18.3.1' }, 'chart.js': { classic: '4.4.0' } };
    await store.writePageLibraryPins(PROJECT, pins);
    const page = '<script src="https://unpkg.com/react/umd/react.production.min.js"></script>';
    await save(join(await store.projectWorkspaceDir(PROJECT), 'index.html'), page);
    const line = PageLibraryLineSchema.parse({
      library: 'react',
      name: 'React',
      version: '18.4.0',
      license: 'MIT',
      source: { kind: 'npm', package: 'react', version: '18.4.0', sha256: 'a'.repeat(64) },
      answers: { from: '18.0.0', before: '19.0.0' },
      packages: ['react'],
      include: ['umd/react.production.min.js'],
      classic: {
        default: true,
        global: 'React',
        entries: { '.': 'umd/react.production.min.js' },
      },
    });
    const manager = {
      usableLines: async () => [line],
      ensure: async () => ({ ready: ['react@18.4.0'], installed: [], pending: [], failed: [] }),
    };

    const { collected } = await whileBusy(projectPageLibrariesFile(home, PROJECT), () =>
      ensurePageLibrariesForPage({
        store,
        manager: manager as never,
        projectId: PROJECT,
        entry: 'index.html',
        waitMs: 0,
      }),
    );
    expect(collected.uses).toHaveLength(1);

    expect(await store.readPageLibraryPins(PROJECT)).toEqual(pins);
  });
});

describe('records synced from a connection', () => {
  const record = (id: string, over: Partial<NormalizedRecord> = {}): NormalizedRecord => ({
    recordId: id,
    dirSegments: [],
    fileStem: id,
    frontmatter: { title: id },
    bodyMarkdown: `Body of ${id}`,
    scanOrigin: 'test',
    quarantineNamespace: 'test',
    quarantineLabel: id,
    ...over,
  });

  it('keep their read marks when one of them changes', async () => {
    const write = (rec: NormalizedRecord) =>
      writeRecord({
        storageDir: home,
        quarantineDir: join(home, 'held'),
        corpusDir: 'data/mail',
        record: rec,
      });
    await write(record('one', { seen: true, flags: ['starred'] }));
    await write(record('two'));
    const folder = join(home, 'data', 'mail');
    const flags = join(folder, '_flags.json');
    const saved = await readFile(flags, 'utf8');

    await whileBusy(flags, async () => {
      await expect(write(record('two', { bodyMarkdown: 'Edited' }))).rejects.toThrow(CANNOT_OPEN);
      await expect(
        pruneRecords({ storageDir: home, corpusDir: 'data/mail', keepHashes: new Set() }),
      ).rejects.toThrow(CANNOT_OPEN);
    });

    expect(await readFile(flags, 'utf8')).toBe(saved);
    expect((await readdir(folder)).filter((name) => name.endsWith('.md'))).toHaveLength(2);
  });
});

describe('what was imported from a folder', () => {
  const ledger = {
    version: 1,
    craftbooks: { 'skills/tidy/SKILL.md': { hash: 'h', craftbookId: 'tidy', scriptNames: [] } },
  };

  async function files() {
    const ws = await store.projectWorkspaceDir(PROJECT);
    return { imports: projectLocalImportsFile(ws), pending: projectLocalPendingImportsFile(ws) };
  }

  it('is not forgotten because its record would not open', async () => {
    const { imports } = await files();
    await save(imports, JSON.stringify(ledger));
    const instructions = [{ source: 'AGENTS.md', content: 'Be kind.', hash: 'x' }];

    await whileBusy(imports, async () => {
      await expect(
        syncProjectImports({ store, home } as never, PROJECT, instructions as never, []),
      ).rejects.toThrow(CANNOT_OPEN);
    });

    expect(JSON.parse(await readFile(imports, 'utf8'))).toEqual(ledger);
  });

  it('leaves a record with a merge conflict in it for the person', async () => {
    const { imports, pending } = await files();
    const conflicted = '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> theirs\n';
    await save(imports, conflicted);
    await save(pending, conflicted);

    await expect(store.readImportProvenance(PROJECT)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('".gezel/imports.json" is damaged'),
    });
    await expect(store.readPendingImports(PROJECT)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(imports, 'utf8')).toBe(conflicted);
    expect(await readdir(dirname(imports))).toEqual(
      expect.not.arrayContaining([expect.stringContaining('.corrupt-')]),
    );
  });

  it('starts empty where nothing was imported yet', async () => {
    expect(await store.readImportProvenance(PROJECT)).toEqual({ version: 1, craftbooks: {} });
    expect(await store.readPendingImports(PROJECT)).toEqual({ version: 1, items: [] });
  });
});
