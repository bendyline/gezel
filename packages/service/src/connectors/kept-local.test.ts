import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { artifactReadRoots } from '../workspace/artifact-read-roots.js';
import { KeptLocalData, keptLocalSource } from './kept-local.js';

let home: string;
let store: Store;
let data: KeptLocalData;
let projectId: string;

const fault = vi.hoisted(() => ({ denied: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === fault.denied)
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      return fs.readFile(...args);
    },
  };
});

const CALENDAR = { id: 'calendar-google:ab12', type: 'calendar-google', displayName: 'Work' };

async function bind(
  ...connectors: Array<{
    id: string;
    type: string;
    displayName?: string;
    corpusDir?: string;
    allowCloudModels?: boolean;
  }>
): Promise<void> {
  await store.updateProject(projectId, {
    connectors: connectors.map((c) => ({ config: {}, ...c })),
  });
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-kept-local-'));
  store = new Store({ home });
  await store.ensureLayout();
  projectId = (await store.createProject({ name: 'Week' })).id;
  data = new KeptLocalData(store);
});

afterEach(async () => {
  fault.denied = '';
  await rm(home, { recursive: true, force: true });
});

describe('what stays on this computer', () => {
  it('is a Google connection until the person allows cloud models', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    expect((await data.areas(projectId)).map((a) => a.path)).toEqual(['data/work']);

    await bind({ ...CALENDAR, corpusDir: 'data/work', allowCloudModels: true });
    expect(await data.areas(projectId)).toEqual([]);
  });

  it('covers a binding whose folder was never recorded', async () => {
    await bind({ id: 'calendar-google:ab12', type: 'calendar-google' });
    expect((await data.areas(projectId)).map((a) => a.path)).toEqual(['data/calendar-google']);
  });

  it('leaves every other connection alone', async () => {
    await bind(
      { id: 'rss', type: 'rss-feed', corpusDir: 'data/news' },
      { id: 'ms', type: 'calendar-microsoft', corpusDir: 'data/outlook' },
    );
    expect(await data.areas(projectId)).toEqual([]);
  });

  it('finds a kept file however its path is spelled', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    const areas = await data.areas(projectId);
    for (const path of [
      'data/work/2026/standup.md',
      'artifacts/data/work/x.md',
      'DATA/Work/x.md',
      'data/./work//x.md',
      'reports/../data/work/x.md',
      'data\\work\\x.md',
    ]) {
      expect(
        data.sourcesForPath(areas, path).map((s) => s.name),
        path,
      ).toEqual(['Work']);
    }
    for (const path of ['data/workshop/x.md', 'data', 'reports/work.md']) {
      expect(data.sourcesForPath(areas, path), path).toEqual([]);
    }
  });

  it('finds a kept file behind a link', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    const artifacts = store.projectArtifactsDir(projectId);
    await mkdir(join(artifacts, 'data/work'), { recursive: true });
    await writeFile(join(artifacts, 'data/work/standup.md'), 'standup');
    await symlink(join(artifacts, 'data/work'), join(artifacts, 'shortcut'));
    const areas = await data.areas(projectId);
    const file = join(artifacts, 'shortcut/standup.md');
    const found = await data.sourcesFor(projectId, areas, 'shortcut/standup.md', file);
    expect(found.map((s) => s.name)).toEqual(['Work']);
  });
});

describe('an input that names a folder', () => {
  it('touches what it is in and what is in it', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    const areas = await data.areas(projectId);
    for (const path of ['data', 'data/work', 'data/work/2026', 'artifacts/data/']) {
      expect(data.areasTouching(areas, path), path).toHaveLength(1);
    }
    for (const path of ['reports', 'data/news', 'data/workshop']) {
      expect(data.areasTouching(areas, path), path).toEqual([]);
    }
  });
});

describe('the ledger', () => {
  const source = () => keptLocalSource(projectId, CALENDAR);

  it('withholds an atomic sibling in a read that finishes after publication', async () => {
    const path = 'reports/week.md';
    const temporary = `${path}.tmp-42-cc51a4d3-4dac-4022-8c3a-e342ef307121`;
    const published = await data.protectWrite(projectId, [path], [temporary], [source()]);
    await published?.();
    expect((await store.readKeptLocal(projectId)).map((e) => e.path)).toEqual([path]);
    expect(data.sourcesForPath(await data.areas(projectId), temporary)).toEqual([source()]);
  });

  it('keeps what a conversation wrote, until the person allows cloud models', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    await data.remember(projectId, ['reports/week.md', 'tasks/4'], [source()]);
    await data.remember(projectId, ['tasks/4/outline.md', 'reports/week.md'], [source()]);
    expect((await data.areas(projectId)).map((a) => a.path)).toEqual([
      'data/work',
      'reports/week.md',
      'tasks/4',
    ]);

    await bind({ ...CALENDAR, corpusDir: 'data/work', allowCloudModels: true });
    expect(await data.areas(projectId)).toEqual([]);
  });

  it('keeps what a removed connection left, until a new one takes its folder', async () => {
    await store.updateKeptLocal(projectId, () => [{ path: 'data/work', source: source() }]);
    expect((await data.areas(projectId)).map((a) => a.path)).toEqual(['data/work']);

    await bind({ ...CALENDAR, id: 'calendar-google:new', corpusDir: 'data/work' });
    expect((await data.areas(projectId)).map((a) => a.source.bindingId)).toEqual([
      'calendar-google:new',
    ]);
    await bind({
      ...CALENDAR,
      id: 'calendar-google:new',
      corpusDir: 'data/work',
      allowCloudModels: true,
    });
    expect(await data.areas(projectId)).toEqual([]);
  });

  it.each([
    '{ not json',
    '{"version":2,"entries":[]}',
    '{"version":1}',
    ...['', '.', '../outside'].map((path) =>
      JSON.stringify({
        version: 1,
        entries: [{ path, source: { projectId: 'p', bindingId: 'b', name: 'B' } }],
      }),
    ),
    '{"version":1,"entries":[{"path":"ok.md","source":{"projectId":"p","bindingId":"b","name":"B"}},{"path":1}]}',
  ])('withholds reads and preserves invalid metadata on update', async (raw) => {
    const file = join(home, 'projects', projectId, 'kept-local.json');
    await writeFile(file, raw);
    await expect(data.areas(projectId)).rejects.toMatchObject({ status: 503 });
    await expect(data.remember(projectId, ['another.md'], [source()])).rejects.toMatchObject({
      status: 503,
    });
    expect(await readFile(file, 'utf8')).toBe(raw);
  });

  it('distinguishes first use, access denied, and a lost v1 ledger after restart', async () => {
    const file = join(home, 'projects', projectId, 'kept-local.json');
    expect(await store.readKeptLocal(projectId)).toEqual([]);
    const entries = [{ path: 'reports/week.md', source: source() }];
    const raw = JSON.stringify({ version: 1, entries });
    await writeFile(file, raw); // Existing installation without a marker.
    expect(await store.readKeptLocal(projectId)).toEqual(entries);
    fault.denied = file;
    await expect(data.areas(projectId)).rejects.toMatchObject({ status: 503 });
    await expect(data.everywhere()).rejects.toMatchObject({ status: 503 });
    fault.denied = '';
    await rm(file);
    const restarted = new Store({ home });
    await expect(restarted.readKeptLocal(projectId)).rejects.toMatchObject({ status: 503 });
    await writeFile(file, raw);
    expect(await restarted.readKeptLocal(projectId)).toEqual(entries);
  });

  it('never narrows when it folds an overgrown list', async () => {
    const paths = Array.from({ length: 2100 }, (_, i) => `reports/day-${i}.md`);
    await data.remember(projectId, paths, [source()]);
    const areas = await data.areas(projectId);
    expect(areas.length).toBeLessThan(2100);
    for (const path of [paths[0]!, paths[1500]!, paths[2099]!]) {
      expect(data.sourcesForPath(areas, path), path).toEqual([source()]);
    }
  });
});

describe('two connections in one place', () => {
  const MAIL = { id: 'mail-gmail:cd34', type: 'mail-gmail', displayName: 'Mail' };
  const calendar = () => keptLocalSource(projectId, CALENDAR);
  const mail = () => keptLocalSource(projectId, MAIL);
  const bindBoth = (cloud: { calendar?: boolean } = {}) =>
    bind(
      {
        ...CALENDAR,
        corpusDir: 'data/work',
        ...(cloud.calendar ? { allowCloudModels: true } : {}),
      },
      { ...MAIL, corpusDir: 'data/mail' },
    );

  beforeEach(() => bindBoth());

  it('keeps a folder for each, so allowing one frees only its own', async () => {
    await data.remember(projectId, ['tasks/4'], [calendar()]);
    await data.remember(projectId, ['tasks/4'], [mail()]);
    await data.remember(projectId, ['reports/week.md'], [calendar(), mail()]);
    let areas = await data.areas(projectId);
    for (const path of ['tasks/4/notes.md', 'reports/week.md']) {
      expect(data.sourcesForPath(areas, path), path).toEqual([calendar(), mail()]);
    }

    await bindBoth({ calendar: true });
    areas = await data.areas(projectId);
    for (const path of ['tasks/4/notes.md', 'reports/week.md']) {
      expect(data.sourcesForPath(areas, path), path).toEqual([mail()]);
    }
  });

  it("records a file inside another connection's folder, once", async () => {
    await data.remember(projectId, ['tasks/4'], [calendar()]);
    await data.remember(projectId, ['tasks/4/draft.md'], [mail()]);
    await data.remember(projectId, ['tasks/4/draft.md'], [calendar(), mail()]);
    expect(await store.readKeptLocal(projectId)).toEqual([
      { path: 'tasks/4', source: calendar() },
      { path: 'tasks/4/draft.md', source: mail() },
    ]);
  });

  it('folds each connection on its own', async () => {
    const seeded = Array.from({ length: 2000 }, (_, i) => ({
      path: `reports/day-${i}.md`,
      source: i % 2 === 0 ? calendar() : mail(),
    }));
    await store.updateKeptLocal(projectId, () => seeded);
    await data.remember(projectId, ['notes.md'], [calendar()]);
    const areas = await data.areas(projectId);
    expect(areas.length).toBeLessThan(2001);
    expect(data.sourcesForPath(areas, 'reports/day-0.md')).toContainEqual(calendar());
    expect(data.sourcesForPath(areas, 'reports/day-1.md')).toContainEqual(mail());
  });

  it('carries what a renamed folder held, inside it and above it', async () => {
    await data.remember(projectId, ['tasks/4'], [calendar()]);
    await data.remember(projectId, ['tasks/4/draft.md'], [mail()]);
    const areas = await data.areas(projectId);
    expect(data.carried(areas, 'tasks/4', 'archive/4')).toEqual([
      { path: 'archive/4', source: calendar() },
      { path: 'archive/4/draft.md', source: mail() },
    ]);
    expect(data.carried(areas, 'tasks/4/draft.md', 'out.md')).toEqual([
      { path: 'out.md', source: calendar() },
      { path: 'out.md', source: mail() },
    ]);
    expect(data.carried(areas, 'reports/plan.md', 'out.md')).toEqual([]);
  });
});

describe('where a kept source reaches', () => {
  it('finds the connections a memory names, and holds for one that is gone', async () => {
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    expect(await data.sourcesForTags(['calendar-google.ab12'])).toEqual([
      { projectId, bindingId: CALENDAR.id, name: 'Work' },
    ]);
    const gone = await data.sourcesForTags(['mail-gmail.zz99']);
    expect(gone).toHaveLength(1);
    expect(await data.active(gone)).toHaveLength(1);
  });

  it('names every kept folder in the home for an agent that reads absolute paths', async () => {
    expect(await data.everywhere()).toEqual([]);
    await bind({ ...CALENDAR, corpusDir: 'data/work' });
    expect(await data.everywhere()).toEqual([
      join(store.projectArtifactsDir(projectId), 'data/work'),
      store.projectQuarantineDir(projectId),
    ]);
  });
});

describe('artifactReadRoots', () => {
  it('grants everything beside what is kept', async () => {
    const root = store.projectArtifactsDir(projectId);
    for (const dir of ['data/work', 'data/news', 'reports', 'tasks/4']) {
      await mkdir(join(root, dir), { recursive: true });
    }
    await writeFile(join(root, 'notes.md'), 'x');
    await writeFile(join(root, 'reports/week.md'), 'x');
    await writeFile(join(root, 'reports/month.md'), 'x');
    await symlink(join(root, 'data/work'), join(root, 'shortcut'));

    expect(await artifactReadRoots(root, [])).toEqual([root]);
    const roots = await artifactReadRoots(root, ['data/work', 'reports/week.md']);
    // Grants are host paths, so Windows answers with backslashes.
    expect(roots.map((r) => r.slice(root.length + 1).replaceAll('\\', '/')).sort()).toEqual([
      'data/news',
      'notes.md',
      'reports/month.md',
      'tasks',
    ]);
  });
});
