import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  type Craftbook,
  type InstalledToolset,
  type Question,
  securityPolicyForLevel,
} from '@bendyline/gezel';
import {
  craftbookTemplateVersionDir,
  gezelGrowthPath,
  gezelPoppetjePath,
  projectBoekwachterIssuesFile,
  projectFindingLifecycleFile,
  projectPrivateDir,
  projectQuestionsFile,
  projectReportActionsFile,
  sharedToolsetsFile,
} from '@bendyline/gezel/paths';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VillageFileStore } from '../filemap/village-file.js';
import { GrowthEngine } from '../growth/engine.js';
import type { ServiceContext } from '../http/context.js';
import { catalogRoutes } from '../http/routes/catalog.js';
import { craftbookRoutes } from '../http/routes/craftbooks.js';
import { growthRoutes } from '../http/routes/growth.js';
import { syncFindingLifecycle } from '../index-store/finding-lifecycle-sync.js';
import type { IndexStore } from '../index-store/index-store.js';
import { OFFICE_IDENTITY_FILES, loadOrCreateOfficeIdentity } from '../office-host/tls-identity.js';
import { PoppetjeManager } from '../poppetje/manager.js';
import { ReportActionManager } from '../report-actions/report-action-manager.js';
import { applyCommandApprovalAnswer } from '../workspace/command-approval-answer.js';
import { readCommandApprovals, recordApproval } from '../workspace/command-approvals.js';
import { syncProjectImports } from '../workspace/import-sync.js';
import { sha256 } from '../workspace/instruction-scanner.js';
import { Store } from './store.js';

// The 2026-12-25 audit found eighteen places that took "could not read the
// file" for "there is no file", started from nothing, and saved that over
// everything the file held. On Windows a virus scanner or a synced folder makes
// a file unreadable for a moment, and the save waits such a moment out.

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
  // Only opening the file is refused, as with a real lock: it can still be
  // stat'ed, and the rename that ends a save succeeds once the lock is gone.
  const mocked = { ...actual, readFile: guard(actual.readFile as never) };
  return { ...mocked, default: mocked };
});

const CANNOT_OPEN = /could not open/;
const at = '2026-12-25T10:00:00.000Z';
let home: string;
let store: Store;

/** Run `save` while `file` cannot be opened, and prove the file is byte for byte the same after. */
async function whileBusy<T>(file: string, save: () => Promise<T>): Promise<T> {
  const before = await readFile(file, 'utf8');
  busy.add(resolve(file));
  try {
    return await save();
  } finally {
    busy.clear();
    expect(await readFile(file, 'utf8')).toBe(before);
  }
}

/** The copies kept beside `file` when it was found damaged. */
async function setAside(file: string): Promise<string[]> {
  const names = await readdir(dirname(file));
  const kept = names.filter((name) => name.startsWith(`${basename(file)}.corrupt-`));
  return Promise.all(kept.map((name) => readFile(join(dirname(file), name), 'utf8')));
}

async function damage(file: string, contents: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-unreadable-state-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createProject({ name: 'Default' });
});

afterEach(async () => {
  busy.clear();
  await rm(home, { recursive: true, force: true });
});

describe('questions', () => {
  const question = (id: string): Question =>
    ({
      id,
      projectId: 'default',
      gezelId: 'maya',
      sessionId: 's',
      prompt: `Q ${id}`,
      createdAt: at,
      status: 'pending',
    }) as unknown as Question;
  const file = () => projectQuestionsFile(home, 'default');

  it('refuses a new card rather than dropping the ones it could not read', async () => {
    await store.writeQuestion(question('q1'));
    await store.writeQuestion(question('q2'));
    const restarted = new Store({ home });

    await whileBusy(file(), async () => {
      await expect(restarted.writeQuestion(question('q3'))).rejects.toThrow(CANNOT_OPEN);
      expect(await restarted.listProjectQuestions('default')).toEqual([]);
    });

    await restarted.writeQuestion(question('q3'));
    const ids = (await restarted.listProjectQuestions('default')).map((q) => q.id);
    expect(ids.sort()).toEqual(['q1', 'q2', 'q3']);
  });

  it('keeps a damaged file beside the new one', async () => {
    await damage(file(), '[{"id":"q1"');
    await store.writeQuestion(question('q2'));
    expect((await store.listProjectQuestions('default')).map((q) => q.id)).toEqual(['q2']);
    expect(await setAside(file())).toEqual(['[{"id":"q1"']);
  });
});

describe('installed toolsets', () => {
  const scope = { kind: 'shared' } as const;
  const toolset = (id: string): InstalledToolset => ({
    toolsetId: id,
    sourceId: 'bundled',
    version: '1.0.0',
    installedAt: at,
    runtime: {
      kind: 'http-mcp',
      url: 'https://example.com/mcp',
      transport: 'streamable-http',
      authHint: 'none',
      envHints: [],
    },
  });
  const fromNewerGezel = { toolsetId: 'later', runtime: { kind: 'a-kind-added-later' } };

  // The default level refuses custom servers before it reads the list.
  beforeEach(() => store.writeConfig({ securityPolicy: securityPolicyForLevel('free') }));

  function importServer(): Promise<Response> {
    const app = new Hono();
    app.route(
      '/',
      catalogRoutes({
        store,
        secrets: { set: async () => {}, delete: async () => {}, listForToolset: async () => [] },
        chat: { resetClient: async () => {} },
      } as unknown as ServiceContext),
    );
    return Promise.resolve(
      app.request('/custom-toolsets/import', {
        method: 'POST',
        body: JSON.stringify({
          scope,
          text: JSON.stringify({ mcpServers: { notes: { url: 'https://example.com/notes' } } }),
        }),
        headers: { 'content-type': 'application/json' },
      }),
    );
  }

  it('does not import a server over a list it could not read', async () => {
    await store.writeInstalledToolsets(scope, [toolset('search'), toolset('maps')]);
    await whileBusy(sharedToolsetsFile(home), async () => {
      expect((await importServer()).ok).toBe(false);
      // A chat goes on without them.
      expect(await store.listInstalledToolsets(scope)).toEqual([]);
    });
    expect((await importServer()).ok).toBe(true);
    expect(await store.listInstalledToolsets(scope)).toHaveLength(3);
  });

  it('lists the entries it understands and saves the others back', async () => {
    await damage(sharedToolsetsFile(home), JSON.stringify([toolset('search'), fromNewerGezel]));
    expect((await store.listInstalledToolsets(scope)).map((t) => t.toolsetId)).toEqual(['search']);

    expect((await importServer()).ok).toBe(true);
    const saved = JSON.parse(await readFile(sharedToolsetsFile(home), 'utf8')) as unknown[];
    expect(saved).toHaveLength(3);
    expect(saved).toContainEqual(fromNewerGezel);
  });

  it('replaces an entry it could not read when that toolset is installed again', async () => {
    await damage(sharedToolsetsFile(home), JSON.stringify([fromNewerGezel]));
    await store.writeInstalledToolsets(scope, [toolset('later')]);
    expect(JSON.parse(await readFile(sharedToolsetsFile(home), 'utf8'))).toEqual([
      toolset('later'),
    ]);
  });
});

describe('growth', () => {
  const engine = () =>
    new GrowthEngine({
      store,
      memory: { authoredEntries: async () => [] } as never,
      history: { listEvents: async () => [], subscribe: () => () => {} } as never,
      oneShot: (async () => '') as never,
    });

  it('does not save level 1 over a level it could not read', async () => {
    const gezel = await store.createGezel({ name: 'Ilse' });
    const state = await store.readGezelGrowth(gezel.id);
    await store.writeGezelGrowth(gezel.id, { ...state, level: 6, xp: 4000 });

    await whileBusy(gezelGrowthPath(home, gezel.id), async () => {
      await expect(
        engine().refresh(gezel.id, { allowKlerk: false, createPending: false }),
      ).rejects.toThrow(CANNOT_OPEN);
    });
    expect((await store.readGezelGrowth(gezel.id)).level).toBe(6);
  });

  it('keeps the trait when the state it must also update cannot be read', async () => {
    const gezel = await store.createGezel({ name: 'Ilse' });
    await store.addGezelTrait(gezel.id, { id: 'brief', text: 'Be brief.', adoptedAt: at });
    await store.writeGezelGrowth(gezel.id, await store.readGezelGrowth(gezel.id));
    const app = new Hono();
    app.route('/', growthRoutes({ store, growth: engine() } as unknown as ServiceContext));

    await whileBusy(gezelGrowthPath(home, gezel.id), async () => {
      const res = await app.request(`/${gezel.id}/growth/traits/brief`, { method: 'DELETE' });
      expect(res.ok).toBe(false);
    });
    expect((await store.getGezel(gezel.id))?.parsed.frontmatter.traits).toHaveLength(1);
  });
});

describe('finding status', () => {
  const file = () => projectFindingLifecycleFile(home, 'default');

  it('refuses a change rather than forgetting the other findings', async () => {
    await store.setProjectFindingStatus('default', 'a', 'in_progress', 'default/1');
    await whileBusy(file(), async () => {
      await expect(store.setProjectFindingStatus('default', 'b', 'resolved')).rejects.toThrow(
        CANNOT_OPEN,
      );
    });
    await store.setProjectFindingStatus('default', 'b', 'resolved');
    expect(Object.keys(await store.readProjectFindingLifecycle('default'))).toEqual(['a', 'b']);
  });

  it('leaves the index as it is when the file could not be read', async () => {
    await store.setProjectFindingStatus('default', 'a', 'resolved');
    const mirrored: unknown[] = [];
    const index = {
      securityFindingFingerprints: () => new Set(['a']),
      syncSecurityFindingLifecycle: (rows: unknown) => mirrored.push(rows),
    } as unknown as IndexStore;

    await whileBusy(file(), async () => {
      expect(await syncFindingLifecycle(store, 'default', index, true)).toBe(false);
    });
    expect(mirrored).toEqual([]);
    expect(await syncFindingLifecycle(store, 'default', index, true)).toBe(true);
    expect(mirrored).toEqual([{ a: expect.objectContaining({ status: 'resolved' }) }]);
  });

  it('keeps a damaged file, and saves back rows it does not understand', async () => {
    await damage(file(), '{"findings": {');
    await store.setProjectFindingStatus('default', 'a', 'open');
    expect(await setAside(file())).toEqual(['{"findings": {']);

    const later = { status: 'snoozed', until: at };
    await damage(file(), JSON.stringify({ version: 1, findings: { later } }));
    await store.setProjectFindingStatus('default', 'a', 'open');
    expect(JSON.parse(await readFile(file(), 'utf8')).findings).toEqual({
      later,
      a: { status: 'open' },
    });
  });
});

describe('review issues', () => {
  const lead = (path: string) => ({
    path,
    contentHash: `hash-${path}`,
    issues: [{ severity: 'minor' as const, category: 'clarity', message: `See ${path}.` }],
  });
  const file = () => projectBoekwachterIssuesFile(home, 'default');

  it('does not start numbering again when the file could not be read', async () => {
    await store.observeProjectBoekwachterReviews('default', [lead('a.md')]);
    await whileBusy(file(), async () => {
      await expect(
        store.observeProjectBoekwachterReviews('default', [lead('b.md')]),
      ).rejects.toThrow(CANNOT_OPEN);
    });
    await store.observeProjectBoekwachterReviews('default', [lead('b.md')]);
    const issues = await store.listProjectBoekwachterIssues('default');
    expect(issues.map((i) => `${i.ref} ${i.path}`)).toEqual(['BW-1 a.md', 'BW-2 b.md']);
  });

  it('keeps a damaged file, and saves back rows it does not understand', async () => {
    await damage(file(), 'not json');
    await store.observeProjectBoekwachterReviews('default', [lead('a.md')]);
    expect(await setAside(file())).toEqual(['not json']);

    const later = { ref: 'BW-7', status: 'snoozed' };
    await damage(file(), JSON.stringify({ version: 1, nextNumber: 8, issues: { later } }));
    await store.observeProjectBoekwachterReviews('default', [lead('a.md')]);
    const saved = JSON.parse(await readFile(file(), 'utf8'));
    expect(saved.issues.later).toEqual(later);
    expect(saved).not.toHaveProperty('unread');
    expect((await store.listProjectBoekwachterIssues('default')).map((i) => i.ref)).toEqual([
      'BW-8',
    ]);
  });
});

describe('gezels', () => {
  it('gives a new gezel its own folder when one of that name cannot be read', async () => {
    const first = await store.createGezel({ name: 'Ilse', about: 'I bake bread.' });
    const file = join(home, 'gezels', first.id, 'gezel.md');
    await writeFile(file, '---\nname: [Ilse\n---\n');

    const second = await store.createGezel({ name: 'Ilse', about: 'I mend shoes.' });

    expect(second.id).toBe('ilse-2');
    expect(await readFile(file, 'utf8')).toBe('---\nname: [Ilse\n---\n');
    expect(await readFile(join(dirname(file), 'about.md'), 'utf8')).toBe('I bake bread.');
  });

  it('does not draw a new figure over one it could not read', async () => {
    const gezel = await store.createGezel({ name: 'Ilse' });
    const manager = new PoppetjeManager({ home });
    await manager.set(gezel.id, 'Ilse', { ...gezel.poppetje!, hairShape: 'extra-long' });

    await whileBusy(gezelPoppetjePath(home, gezel.id), async () => {
      await expect(manager.get(gezel.id, 'Ilse')).rejects.toThrow(CANNOT_OPEN);
      // The gezel is still in the crew, without a figure for now.
      expect(await store.getGezel(gezel.id)).toMatchObject({ name: 'Ilse' });
    });
    expect((await store.getGezel(gezel.id))?.poppetje?.hairShape).toBe('extra-long');
  });

  it('keeps a figure drawn by a newer version when it has to draw another', async () => {
    const gezel = await store.createGezel({ name: 'Ilse' });
    const file = gezelPoppetjePath(home, gezel.id);
    const newer = JSON.stringify({ ...gezel.poppetje, hairShape: 'a-shape-added-later' });
    await writeFile(file, newer);

    expect((await store.getGezel(gezel.id))?.poppetje?.key).toBe(gezel.id);
    expect(await setAside(file)).toEqual([newer]);
  });
});

describe('report actions', () => {
  const REPORT = 'reports/night.md';
  const file = () => projectReportActionsFile(home, 'default');
  const manager = () =>
    new ReportActionManager({
      home,
      store,
      tasks: { getByRef: async () => null },
      catalog: null,
      chat: null,
      taskRunner: null,
    } as never);
  const block = (id: string) =>
    ['```gezel-action', 'kind: create-task', `id: ${id}`, `title: ${id}`, 'prompt: Do it.', '```']
      .concat('')
      .join('\n');

  beforeEach(async () => {
    await store.writeProjectArtifact(
      'default',
      REPORT,
      `# Night\n\n${block('one')}\n${block('two')}`,
    );
  });

  it('refuses a dismissal rather than bringing back the earlier ones', async () => {
    await manager().dismiss('default', REPORT, 'one');
    await whileBusy(file(), async () => {
      await expect(manager().dismiss('default', REPORT, 'two')).rejects.toThrow(CANNOT_OPEN);
    });
    await manager().dismiss('default', REPORT, 'two');
    const { actions } = await manager().listForReport('default', REPORT);
    expect(actions.map((a) => a.state)).toEqual(['dismissed', 'dismissed']);
  });

  it('settles the other projects when one cannot be read', async () => {
    const other = await store.createProject({ name: 'Aardvark' });
    const fired = {
      actionId: 'one',
      reportPath: REPORT,
      kind: 'create-task',
      contentHash: 'h',
      firstSeenAt: at,
      state: 'fired',
      taskRef: 'default/1',
    };
    const rows = JSON.stringify({ version: 1, actions: [fired] });
    await damage(file(), rows);
    await damage(projectReportActionsFile(home, other.id), rows);

    for (const [unreadable, settled] of [
      [projectReportActionsFile(home, other.id), file()],
      [file(), projectReportActionsFile(home, other.id)],
    ] as const) {
      await writeFile(settled, rows);
      await whileBusy(unreadable, async () => {
        expect(await manager().settleForTask('default/1', 'complete')).toBe(1);
      });
      expect(await readFile(settled, 'utf8')).toContain('"outcome": "complete"');
      await writeFile(unreadable, rows);
    }
  });

  it('keeps a damaged file, and saves back rows it does not understand', async () => {
    await damage(file(), '{"actions": [');
    await manager().dismiss('default', REPORT, 'one');
    expect(await setAside(file())).toEqual(['{"actions": [']);

    const later = { actionId: 'later', state: 'snoozed' };
    await damage(file(), JSON.stringify({ version: 1, actions: [later] }));
    await manager().dismiss('default', REPORT, 'one');
    expect(JSON.parse(await readFile(file(), 'utf8')).actions).toContainEqual(later);
  });
});

describe('the village file', () => {
  it('is not replaced by a map drawn without it', async () => {
    const primary = join(home, 'work', '.gezel', 'village.json');
    const village = () =>
      new VillageFileStore({
        workspaceDir: join(home, 'work'),
        primaryPath: primary,
        fallbackPath: join(home, 'village.json'),
      });
    const override = { path: 'src', note: 'kept by hand' };
    await village().update({ userFacing: true }, (v) => ({
      ...v,
      overrides: [override as never],
    }));

    const redrawn = await whileBusy(primary, () =>
      village().update({ userFacing: true }, (v) => ({ ...v, domains: {} })),
    );
    expect(redrawn.overrides).toEqual([]);
    expect(await readdir(home)).not.toContain('village.json');
  });
});

describe('the Office certificate', () => {
  it('stays the trusted one when its key could not be read', async () => {
    const dir = join(home, 'office');
    const first = await loadOrCreateOfficeIdentity({ dir, label: 'test' });
    for (const name of [OFFICE_IDENTITY_FILES.caKey, OFFICE_IDENTITY_FILES.caCert]) {
      await whileBusy(join(dir, name), async () => {
        await expect(loadOrCreateOfficeIdentity({ dir, label: 'test' })).rejects.toThrow(
          CANNOT_OPEN,
        );
      });
    }
    const again = await loadOrCreateOfficeIdentity({ dir, label: 'test' });
    expect(again.ca.sha256Hex).toBe(first.ca.sha256Hex);
    expect(again.caRotated).toBe(false);
  });
});

describe('craftbook scripts', () => {
  const book = (scripts: Record<string, string>): Craftbook => ({
    id: 'sweep',
    name: 'Sweep',
    version: '1.0.0',
    entryStepId: 'only',
    steps: [{ id: 'only', name: 'Only', prompt: 'Go.', terminal: true }],
    scripts,
    createdAt: at,
    updatedAt: at,
  });

  const request = (path: string, method = 'GET', body?: unknown) => {
    const app = new Hono();
    app.route('/', craftbookRoutes({ store, home } as unknown as ServiceContext));
    return Promise.resolve(
      app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  };

  it('does not edit a book without a script it could not read', async () => {
    await store.writeLocalCraftbookTemplate(
      book({ a: 'export {};\n', b: 'export const b = 1;\n' }),
    );
    const dir = join(craftbookTemplateVersionDir(home, 'sw', 'sweep', '1.0.0'), 'scripts');

    await whileBusy(join(dir, 'b.ts'), async () => {
      // The document comes back whole, so one short a script would delete it.
      expect((await request('/sweep/document')).ok).toBe(false);
      expect((await request('/sweep/document?source=local')).ok).toBe(false);
      expect((await request('/sweep', 'PATCH', { name: 'Sweep up' })).ok).toBe(false);
      // A run goes on with the scripts that open.
      const loaded = await store.getLocalCraftbookTemplate('sweep');
      expect(Object.keys(loaded?.scripts ?? {})).toEqual(['a']);
    });
    expect(await (await request('/sweep/document')).text()).toContain('export const b = 1;');

    expect((await request('/sweep', 'PATCH', { name: 'Sweep up' })).ok).toBe(true);
    expect(await readdir(dir)).toEqual(['a.ts', 'b.ts']);
  });
});

describe('command approvals', () => {
  const file = () => join(projectPrivateDir(home, 'default'), 'command-approvals.json');
  const intent = {
    kind: 'command-approval',
    scope: 'script',
    name: 'test',
    body: 'vitest',
  } as const;

  it('keeps earlier decisions and still answers the gezel when the file is busy', async () => {
    await recordApproval(home, 'default', 'script', 'build', 'declined');
    await whileBusy(file(), async () => {
      const seed = await applyCommandApprovalAnswer({
        home,
        projectId: 'default',
        intent,
        answer: { selectedChoices: [0], declined: false, at },
      });
      expect(seed).toContain('could not be saved');
      const declined = await applyCommandApprovalAnswer({ home, projectId: 'default', intent });
      expect(declined).toContain('user declined');
    });
    expect((await readCommandApprovals(home, 'default')).scripts).toEqual({ build: 'declined' });
  });

  it('keeps a file with a hand-edit mistake beside the new one', async () => {
    const edited = '{ "scripts": { "build": "declined", } }';
    await damage(file(), edited);
    await recordApproval(home, 'default', 'script', 'test', 'declined');
    expect(await setAside(file())).toEqual([edited]);
    expect((await readCommandApprovals(home, 'default')).scripts).toEqual({ test: 'declined' });
  });
});

describe('imported instructions', () => {
  it('leaves an About it could not read, and merges on the next scan', async () => {
    const project = await store.createProject({ name: 'Bakery', about: 'We bake rye.' });
    const content = 'Always weigh the flour.';
    const found = [
      { source: 'AGENTS.md', origin: 'agents', content, hash: sha256(content), mtimeMs: 0 },
    ] as never;
    const scan = () =>
      syncProjectImports(
        { store, home, chat: null, catalog: null } as never,
        project.id,
        found,
        [],
      );

    await whileBusy(join(store.projectDocsDir(project.id), 'about.md'), scan);
    expect((await store.getProject(project.id))?.about).toBe('We bake rye.');

    await scan();
    const about = (await store.getProject(project.id))?.about;
    expect(about).toContain('We bake rye.');
    expect(about).toContain(content);
  });
});
