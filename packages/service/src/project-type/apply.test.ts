import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BundledSource, CatalogService } from '@bendyline/gezel-catalog';
import {
  aiAppsRegistryFile,
  aiAppsRoot,
  projectLocalCraftbookDir,
  projectScriptFile,
  projectTypeOverlayFile,
} from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { TaskManager } from '../tasks/manager.js';
import { whileFileWontOpen } from '../test-support/file-wont-open.js';
import {
  applyProjectType,
  planProjectTypeApply,
  preflightProjectType,
  projectTypeStatus,
  renderProjectTypeTemplate,
} from './apply.js';
import { planProjectTypeCraftbooks } from './craftbooks.js';

let home: string;
let dataDir: string;
let store: Store;
let catalog: CatalogService;

/** Write a catalog item's identity + one version folder under the temp data dir. */
async function writeItem(
  kindDir: string,
  id: string,
  identity: object,
  version: string,
  versionBody: object,
  files: Record<string, string> = {},
): Promise<void> {
  const itemDir = join(dataDir, kindDir, id.slice(0, 2), id);
  const vdir = join(itemDir, 'versions', version);
  await mkdir(vdir, { recursive: true });
  await writeFile(join(itemDir, 'manifest.json'), JSON.stringify(identity, null, 2));
  await writeFile(join(vdir, 'manifest.json'), JSON.stringify(versionBody, null, 2));
  for (const [name, content] of Object.entries(files)) {
    const dest = join(vdir, name);
    await mkdir(join(dest, '..'), { recursive: true });
    await writeFile(dest, content);
  }
}

/** Language Trainer 1.1.0: a copy of 1.0.0 whose schedule runs at `cron`. */
async function publishLanguageTrainer110(cron: string): Promise<void> {
  const versions = join(dataDir, 'project-types', 'la', 'language-trainer', 'versions');
  await cp(join(versions, '1.0.0'), join(versions, '1.1.0'), { recursive: true });
  const manifestPath = join(versions, '1.1.0', 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.version = '1.1.0';
  manifest.schedules = [{ cron, craftbook: 'daily-lesson', consent: 'ask' }];
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

/** A minimal, graph-valid embedded craftbook document (JSON encoding). */
const DAILY_LESSON_DOC = JSON.stringify({
  name: 'Daily Lesson',
  description: 'A short daily practice session with the trainer.',
  entryStepId: 'practice',
  steps: [
    {
      id: 'practice',
      name: 'Practice',
      prompt: 'Run a short practice session and record it with the progress store.',
      terminal: true,
    },
  ],
});

async function seedCatalog(): Promise<void> {
  // An http-mcp toolset the project type registers (just a URL — installs on
  // adoption).
  await writeItem(
    'toolsets',
    'web-search',
    {
      schemaVersion: 1,
      kind: 'toolset',
      id: 'web-search',
      name: 'Web Search',
      description: 'Search the web.',
      tags: [],
      maintainer: { name: 'Test' },
      yankedVersions: [],
    },
    '1.0.0',
    {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      runtime: { kind: 'http-mcp', url: 'https://example.com/mcp' },
      tools: [],
      config: [],
    },
  );

  // Gilde gezel-templates the project type creates (two — the first
  // voorman:true entry wins the voorman slot).
  await writeItem(
    'gezel-templates',
    'trainer',
    {
      schemaVersion: 1,
      kind: 'gezel-template',
      id: 'trainer',
      name: 'Language Trainer',
      description: 'A patient language tutor.',
      tags: [],
      maintainer: { name: 'Test' },
      yankedVersions: [],
      role: 'Language Trainer',
    },
    '1.0.0',
    {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      about: 'about.md',
      suggestedTools: [],
    },
    { 'about.md': 'You are a warm, patient language tutor.' },
  );
  await writeItem(
    'gezel-templates',
    'coach',
    {
      schemaVersion: 1,
      kind: 'gezel-template',
      id: 'coach',
      name: 'Practice Coach',
      description: 'Keeps the practice cadence honest.',
      tags: [],
      maintainer: { name: 'Test' },
      yankedVersions: [],
      role: 'Practice Coach',
    },
    '1.0.0',
    {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      about: 'about.md',
      suggestedTools: [],
    },
    { 'about.md': 'You keep the student accountable, kindly.' },
  );

  // The project type itself.
  await writeItem(
    'project-types',
    'language-trainer',
    {
      schemaVersion: 1,
      kind: 'project-type',
      id: 'language-trainer',
      name: 'Language Trainer',
      description: 'Practice a language with a patient tutor who tracks your progress.',
      category: 'growth',
      tags: [],
      maintainer: { name: 'Test' },
      yankedVersions: [],
    },
    '1.0.0',
    {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      extends: 'content-writing',
      indexingEnabled: false,
      tabVisibility: { overview: false, approvals: false },
      params: { type: 'object', properties: { language: { type: 'string' } } },
      aboutTemplate: 'about.md',
      missionTemplate: 'mission.md',
      gezels: [{ templateId: 'trainer', voorman: true }, { templateId: 'coach' }],
      scripts: { 'progress-store': 'export const meta = { name: "progress-store" };\n' },
      tools: [{ name: 'advance_level', description: 'Advance.', script: 'progress-store' }],
      pages: { entry: 'dashboard/index.html' },
      toolsets: [{ id: 'web-search', need: 'suggested' }],
      schedules: [{ cron: '0 18 * * *', craftbook: 'daily-lesson', consent: 'ask' }],
      craftbooks: ['daily-lesson'],
      workspaceSeed: ['progress.json'],
    },
    {
      'about.md': 'A project to learn {{language}} with a patient tutor.',
      'mission.md': 'Reach conversational fluency in {{language}}.',
      'progress.json': '{"language":"{{language}}","level":1}\n',
      'craftbooks/daily-lesson.json': DAILY_LESSON_DOC,
    },
  );

  // A solo (Builder) project type with a custom lead label — the shape
  // checkers/games use: a single roster gezel, no separate voorman, and a
  // domain word ("Opponent") in place of "Builder".
  await writeItem(
    'project-types',
    'solo-game',
    {
      schemaVersion: 1,
      kind: 'project-type',
      id: 'solo-game',
      name: 'Solo Game',
      description: 'A single-gezel game you play against one opponent.',
      tags: [],
      maintainer: { name: 'Test' },
      yankedVersions: [],
    },
    '1.0.0',
    {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      mode: 'solo',
      leadLabel: 'Opponent',
      leanProfile: true,
      indexingEnabled: false,
      gezels: [{ templateId: 'trainer', voorman: true }],
    },
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'pt-apply-home-'));
  dataDir = await mkdtemp(join(tmpdir(), 'pt-apply-data-'));
  store = new Store({ home });
  await store.ensureLayout();
  catalog = new CatalogService([new BundledSource({ dataDir, noIndex: true })]);
  await seedCatalog();
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
});

describe('renderProjectTypeTemplate', () => {
  it('substitutes known params and leaves unknown placeholders intact', () => {
    expect(renderProjectTypeTemplate('Learn {{language}} now', { language: 'Spanish' })).toBe(
      'Learn Spanish now',
    );
    expect(renderProjectTypeTemplate('Hi {{missing}}', { language: 'Spanish' })).toBe(
      'Hi {{missing}}',
    );
    expect(renderProjectTypeTemplate('n={{ n }}', { n: 3 })).toBe('n=3');
  });
});

// A real Store and catalog: the file's first apply pays every cold import, and
// took 6.3 s in a CI stability pass (2026-11-12).
describe('applyProjectType', { timeout: 30_000 }, () => {
  it('applies a solo type: maps manifest mode + leadLabel onto the project', async () => {
    const project = await store.createProject({ name: 'Game' });
    const applied = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'solo-game' },
    );
    // Single-gezel roster: the one gezel is the lead (the Builder).
    expect(applied.gezelsCreated).toHaveLength(1);
    expect(applied.gezelsCreated[0]?.voorman).toBe(true);

    // The manifest's solo shape + custom label land on the project — this
    // also exercises the catalog resolution carrying `mode`/`leadLabel`
    // through `mergeIdentityAndVersion` (noIndex fixture walks per-file).
    const detail = await store.getProject(project.id);
    expect(detail?.mode).toBe('solo');
    expect(detail?.leadLabel).toBe('Opponent');
    expect(detail?.leanProfile).toBe(true);
    expect(detail?.indexingEnabled).toBe(false);
  });

  it('reuses one gezel across lean-profile projects instead of minting a new one each time', async () => {
    const p1 = await store.createProject({ name: 'Game 1' });
    const a1 = await applyProjectType(
      { store, catalog, home },
      { projectId: p1.id, typeId: 'solo-game' },
    );
    const p2 = await store.createProject({ name: 'Game 2' });
    const a2 = await applyProjectType(
      { store, catalog, home },
      { projectId: p2.id, typeId: 'solo-game' },
    );

    // The SAME recurring opponent, not a fresh one per game — and only one
    // global gezel from that template ever exists.
    expect(a2.gezelsCreated[0]?.id).toBe(a1.gezelsCreated[0]?.id);
    const fromTemplate = (await store.listGezels()).filter((g) => g.templateId === 'trainer');
    expect(fromTemplate).toHaveLength(1);
    // Both projects point their lead at that same reused gezel — no
    // "which one is the opponent?" ambiguity.
    expect((await store.getProject(p1.id))?.voormanGezelId).toBe(a1.gezelsCreated[0]?.id);
    expect((await store.getProject(p2.id))?.voormanGezelId).toBe(a1.gezelsCreated[0]?.id);
  });

  it('materializes gezel + voorman + scripts + seed + provenance', async () => {
    const project = await store.createProject({ name: 'Learn Spanish' });
    const applied = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Spanish' } },
    );

    // Report reflects what happened + what was deferred.
    expect(applied.version).toBe('1.0.0');
    expect(applied.aboutRendered).toBe(true);
    expect(applied.missionRendered).toBe(true);
    expect(applied.scriptsInstalled).toEqual(['progress-store']);
    expect(applied.workspaceSeeded).toEqual(['progress.json']);
    // Two-gezel crew: the first voorman:true entry wins the voorman slot.
    expect(applied.gezelsCreated).toHaveLength(2);
    expect(applied.gezelsCreated[0]?.templateId).toBe('trainer');
    expect(applied.gezelsCreated[0]?.voorman).toBe(true);
    expect(applied.gezelsCreated[1]?.templateId).toBe('coach');
    expect(applied.gezelsCreated[1]?.voorman).toBe(false);
    // The http-mcp toolset installs on adoption into the project scope.
    expect(applied.toolsetsInstalled).toEqual(['web-search']);
    // Script-backed tools are type-owned references: bound live per-session,
    // nothing to install or defer.
    expect(applied.toolsBound).toEqual(['advance_level']);
    // The embedded craftbook copy-installs into the project workspace with a
    // provenance sidecar; deferred.craftbooks now carries failures only.
    expect(applied.craftbooksInstalled).toEqual(['daily-lesson']);
    expect(applied.deferred).toEqual({
      toolsets: [],
      craftbooks: [],
      pages: true,
      schedules: 0,
    });
    const installedBook = await store.getProjectCraftbook(project.id, 'daily-lesson');
    expect(installedBook?.name).toBe('Daily Lesson');
    expect(installedBook?.steps).toHaveLength(1);
    const sidecar = await store.readProjectCraftbookProvenance(project.id, 'daily-lesson');
    expect(sidecar?.installedBy).toBe('project-type');
    expect(sidecar?.typeId).toBe('language-trainer');
    expect(sidecar?.typeVersion).toBe('1.0.0');
    expect(sidecar?.contentHash?.startsWith('sha256:')).toBe(true);

    // consent:'ask' → a PAUSED schedule host with origin provenance, a
    // snapshotted spawn craftbook from the project-installed copy, and a
    // pending schedule-approval question attached to it. Never silently armed.
    expect(applied.schedulesCreated).toEqual([
      {
        ref: `${project.id}/1`,
        craftbook: 'daily-lesson',
        cron: '0 18 * * *',
        consent: 'ask',
        status: 'paused',
        created: true,
      },
    ]);
    const hosts = await store.listProjectTasks(project.id);
    expect(hosts).toHaveLength(1);
    const host = hosts[0]!;
    expect(host.status).toBe('paused');
    expect(host.origin).toEqual({
      kind: 'project-type-schedule',
      typeId: 'language-trainer',
      scheduleKey: 'daily-lesson',
    });
    expect(host.cron?.expression).toBe('0 18 * * *');
    expect(host.cron?.nextTickAt).toBeTruthy();
    expect(host.spawnsCraftbook?.entryStepId).toBe('practice');
    expect(host.assignee).toEqual({ kind: 'gezel', gezelId: applied.gezelsCreated[0]?.id });
    const questions = await store.listProjectQuestions(project.id);
    const approval = questions.find((q) => q.intent?.kind === 'schedule-approval');
    expect(approval?.taskRef).toBe(host.ref);
    expect(approval?.answer).toBeUndefined();
    expect(approval?.sessionId).toBe('');
    const projectToolsets = await store.listInstalledToolsets({
      kind: 'project',
      projectId: project.id,
    });
    expect(projectToolsets.map((t) => t.toolsetId)).toEqual(['web-search']);

    // Provenance + inherited taxonomy id + voorman are stamped on the project.
    const detail = await store.getProject(project.id);
    expect(detail?.projectType?.id).toBe('language-trainer');
    expect(detail?.projectType?.version).toBe('1.0.0');
    expect(detail?.projectType?.source).toBe('bundled');
    expect(detail?.projectType?.params).toEqual({ language: 'Spanish' });
    expect(detail?.projectType?.appliedAt).toBeTruthy();
    expect(detail?.projectType?.icon).toBe('book');
    // Recorded so a project can be told apart without the catalog (projectHoldsCode).
    expect(detail?.projectType?.category).toBe('growth');
    expect(detail?.projectTypeId).toBe('content-writing');
    expect(detail?.voormanGezelId).toBe(applied.gezelsCreated[0]?.id);
    expect(detail?.indexingEnabled).toBe(false);
    expect(detail?.tabVisibility).toEqual({ overview: false, approvals: false });

    // Seed file rendered with the param (no leftover placeholder).
    const workspaceDir = await store.projectWorkspaceDir(project.id);
    const seed = await readFile(join(workspaceDir, 'progress.json'), 'utf8');
    expect(seed).toContain('"language":"Spanish"');
    expect(seed).not.toContain('{{');

    // Script installed with the project-type provenance marker.
    const scriptBody = await readFile(
      projectScriptFile(home, project.id, 'progress-store'),
      'utf8',
    );
    expect(scriptBody.startsWith('// @gezel-project-type: language-trainer@1.0.0\n')).toBe(true);
    expect(scriptBody).toContain('export const meta');
  });

  it('re-applying is idempotent for scripts (unchanged body no-ops)', async () => {
    const project = await store.createProject({ name: 'Learn French' });
    const first = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'French' } },
    );
    expect(first.scriptsInstalled).toEqual(['progress-store']);
    const second = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'French' } },
    );
    // Same body already on disk → the installer reports no re-install.
    expect(second.scriptsInstalled).toEqual([]);
    // Same craftbook content + provenance → skip, nothing newly installed.
    expect(second.craftbooksInstalled).toEqual([]);
    expect(second.deferred.craftbooks).toEqual([]);
    expect(await store.getProjectCraftbook(project.id, 'daily-lesson')).not.toBeNull();
    // The schedule host is matched by origin, not duplicated; the pending
    // question is not re-posted.
    expect(second.schedulesCreated).toEqual([
      expect.objectContaining({ craftbook: 'daily-lesson', created: false, status: 'paused' }),
    ]);
    expect(await store.listProjectTasks(project.id)).toHaveLength(1);
    const questions = await store.listProjectQuestions(project.id);
    expect(questions.filter((q) => q.intent?.kind === 'schedule-approval')).toHaveLength(1);
  });

  it('re-apply respects a user arm/disarm decision and refreshes a changed cron', async () => {
    const project = await store.createProject({ name: 'Cadence' });
    const first = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Italian' } },
    );
    const hostRef = first.schedulesCreated[0]!.ref;
    const num = Number(hostRef.split('/').at(-1));

    // User arms the host from the Tasks view.
    const tasks = new TaskManager(store);
    await tasks.setStatus(project.id, num, 'active');

    // A new version changes the cron.
    await publishLanguageTrainer110('30 7 * * 1');

    const second = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Italian' } },
    );
    expect(second.schedulesCreated[0]).toMatchObject({
      ref: hostRef,
      cron: '30 7 * * 1',
      created: false,
      // The user's arm decision stands — re-apply never re-pauses.
      status: 'active',
    });
    const host = (await store.listProjectTasks(project.id)).find((t) => t.ref === hostRef);
    expect(host?.status).toBe('active');
    expect(host?.cron?.expression).toBe('30 7 * * 1');
  });

  it('an update keeps a schedule time the person changed', async () => {
    const project = await store.createProject({ name: 'Own time' });
    const first = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Italian' } },
    );
    const hostRef = first.schedulesCreated[0]!.ref;
    const num = Number(hostRef.split('/').at(-1));
    // The person moves the lesson to 9:15.
    await new TaskManager(store).update(project.id, num, { cron: { expression: '15 9 * * *' } });

    await publishLanguageTrainer110('30 7 * * 1');
    const second = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Italian' } },
    );
    expect(second.version).toBe('1.1.0');
    const host = (await store.listProjectTasks(project.id)).find((t) => t.ref === hostRef);
    expect(host?.cron?.expression).toBe('15 9 * * *');
  });

  it("consent 'auto' arms on adoption; 'disabled' stays paused with no question", async () => {
    for (const [consent, expectedStatus, expectQuestion] of [
      ['auto', 'active', false],
      ['disabled', 'paused', false],
    ] as const) {
      const typeId = `sched-${consent}`;
      await writeItem(
        'project-types',
        typeId,
        {
          schemaVersion: 1,
          kind: 'project-type',
          id: typeId,
          name: `Sched ${consent}`,
          description: `Schedule with consent ${consent}.`,
          tags: [],
          maintainer: { name: 'Test' },
          yankedVersions: [],
        },
        '1.0.0',
        {
          schemaVersion: 1,
          version: '1.0.0',
          releasedAt: '2026-07-06T00:00:00Z',
          craftbooks: ['daily-lesson'],
          schedules: [{ cron: '0 9 * * *', craftbook: 'daily-lesson', consent }],
        },
        { 'craftbooks/daily-lesson.json': DAILY_LESSON_DOC },
      );
      const project = await store.createProject({ name: `Sched ${consent}` });
      const applied = await applyProjectType(
        { store, catalog, home },
        { projectId: project.id, typeId },
      );
      expect(applied.schedulesCreated[0]?.status).toBe(expectedStatus);
      const host = (await store.listProjectTasks(project.id))[0];
      expect(host?.status).toBe(expectedStatus);
      const questions = await store.listProjectQuestions(project.id);
      expect(questions.some((q) => q.intent?.kind === 'schedule-approval')).toBe(expectQuestion);
    }
  });

  it('re-applying leaves a user-modified installed craftbook alone', async () => {
    const project = await store.createProject({ name: 'Learn Dutch' });
    await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Dutch' } },
    );
    const book = await store.getProjectCraftbook(project.id, 'daily-lesson');
    await store.writeProjectCraftbook(project.id, {
      ...book!,
      steps: [{ ...book!.steps[0]!, prompt: 'My own custom practice routine.' }],
    });

    const second = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'language-trainer', params: { language: 'Dutch' } },
    );
    expect(second.craftbooksInstalled).toEqual([]);
    const kept = await store.getProjectCraftbook(project.id, 'daily-lesson');
    expect(kept?.steps[0]?.prompt).toBe('My own custom practice routine.');
  });

  it('never replaces a craftbook that is there and does not open or load', async () => {
    const project = await store.createProject({ name: 'Learn Dutch' });
    const deps = { store, catalog, home };
    const input = { projectId: project.id, typeId: 'language-trainer', params: {} };
    await applyProjectType(deps, input);
    const dir = projectLocalCraftbookDir(
      await store.projectWorkspaceDir(project.id),
      'daily-lesson',
    );
    const { version } = (await store.getProjectCraftbook(project.id, 'daily-lesson'))!;
    const file = join(dir, 'versions', version!, 'manifest.json');
    const planned = async () =>
      planProjectTypeCraftbooks(
        { store, catalog },
        {
          projectId: project.id,
          typeId: 'language-trainer',
          typeVersion: '1.0.0',
          source: (await catalog.get('project-type', 'language-trainer'))!.sourceId,
          craftbookIds: ['daily-lesson'],
          previousIds: ['daily-lesson'],
        },
      );

    const kept = async () => {
      const applied = await applyProjectType(deps, input);
      expect(applied.craftbooksInstalled).toEqual([]);
      expect(applied.deferred.craftbooks).toEqual([]);
      expect(await planned()).toEqual([{ id: 'daily-lesson', change: 'keep-edited' }]);
    };

    await whileFileWontOpen(file, kept);
    const mine = '{ "steps": [ half an edit';
    await writeFile(file, mine);
    await kept();
    expect(await readFile(file, 'utf8')).toBe(mine);

    // Without its install record, a book the app installed looks like the person's own.
    await whileFileWontOpen(join(dir, 'provenance.json'), async () => {
      await expect(planned()).rejects.toMatchObject({ status: 423 });
    });
  });

  it('tolerates an unresolvable craftbook id on existing-project apply', async () => {
    await writeItem(
      'project-types',
      'ghost-books',
      {
        schemaVersion: 1,
        kind: 'project-type',
        id: 'ghost-books',
        name: 'Ghost Books',
        description: 'Declares a craftbook that resolves nowhere.',
        tags: [],
        maintainer: { name: 'Test' },
        yankedVersions: [],
      },
      '1.0.0',
      {
        schemaVersion: 1,
        version: '1.0.0',
        releasedAt: '2026-07-06T00:00:00Z',
        craftbooks: ['ghost'],
        schedules: [{ cron: '0 9 * * *', craftbook: 'ghost', consent: 'auto' }],
      },
    );
    const project = await store.createProject({ name: 'Ghostly' });
    const applied = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: 'ghost-books' },
    );
    expect(applied.craftbooksInstalled).toEqual([]);
    expect(applied.deferred.craftbooks).toEqual(['ghost']);
    // The schedule can't snapshot a spawn book that resolves nowhere — it
    // lands in the failed count instead of throwing the whole apply.
    expect(applied.schedulesCreated).toEqual([]);
    expect(applied.deferred.schedules).toBe(1);
    expect(await store.listProjectTasks(project.id)).toHaveLength(0);
  });

  it('preflight rejects a type whose craftbook resolves nowhere', async () => {
    await writeItem(
      'project-types',
      'ghost-books',
      {
        schemaVersion: 1,
        kind: 'project-type',
        id: 'ghost-books',
        name: 'Ghost Books',
        description: 'Declares a craftbook that resolves nowhere.',
        tags: [],
        maintainer: { name: 'Test' },
        yankedVersions: [],
      },
      '1.0.0',
      {
        schemaVersion: 1,
        version: '1.0.0',
        releasedAt: '2026-07-06T00:00:00Z',
        craftbooks: ['ghost'],
      },
    );
    await expect(preflightProjectType({ catalog }, { typeId: 'ghost-books' })).rejects.toThrow(
      /craftbook ghost resolves nowhere/,
    );
  });

  it('preflight rejects a tool bound to an undeclared script or a builtin name', async () => {
    const base = {
      schemaVersion: 1,
      version: '1.0.0',
      releasedAt: '2026-07-06T00:00:00Z',
      scripts: { store: 'export const meta = { name: "store" };\n' },
    };
    await writeItem(
      'project-types',
      'bad-tool-script',
      {
        schemaVersion: 1,
        kind: 'project-type',
        id: 'bad-tool-script',
        name: 'Bad Tool Script',
        description: 'Tool references a script the manifest does not declare.',
        tags: [],
        maintainer: { name: 'Test' },
        yankedVersions: [],
      },
      '1.0.0',
      { ...base, tools: [{ name: 'do_thing', description: 'x', script: 'missing' }] },
    );
    await expect(preflightProjectType({ catalog }, { typeId: 'bad-tool-script' })).rejects.toThrow(
      /references undeclared script/,
    );

    await writeItem(
      'project-types',
      'bad-tool-name',
      {
        schemaVersion: 1,
        kind: 'project-type',
        id: 'bad-tool-name',
        name: 'Bad Tool Name',
        description: 'Tool name collides with a builtin.',
        tags: [],
        maintainer: { name: 'Test' },
        yankedVersions: [],
      },
      '1.0.0',
      { ...base, tools: [{ name: 'run_installed_script', description: 'x', script: 'store' }] },
    );
    await expect(preflightProjectType({ catalog }, { typeId: 'bad-tool-name' })).rejects.toThrow(
      /collides with a builtin tool/,
    );
  });

  it('throws when the project type is unknown', async () => {
    const project = await store.createProject({ name: 'Nope' });
    await expect(
      applyProjectType({ store, catalog, home }, { projectId: project.id, typeId: 'ghost' }),
    ).rejects.toThrow(/not found/);
  });
});

describe('seed policy, overlay, and roster reuse', () => {
  const deps = () => ({ store, catalog, home });

  it('preserve keeps user edits, refreshes stale seeds, and tracks the overlay', async () => {
    const project = await store.createProject({ name: 'Spanish' });
    const wsDir = await store.projectWorkspaceDir(project.id);
    const seedPath = join(wsDir, 'progress.json');

    await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
    });
    expect(JSON.parse(await readFile(seedPath, 'utf8')).language).toBe('Spanish');
    const overlayFirst = await store.readProjectTypeOverlay(project.id);
    expect(overlayFirst?.seeds.map((seed) => seed.path)).toEqual(['progress.json']);

    // Stale-but-unmodified: the re-render differs (new param), the file
    // still holds the app's last-written bytes — preserve refreshes it.
    const second = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'French' },
      seedPolicy: 'preserve',
      reuseRosterGezels: true,
    });
    expect(second.seedsSkipped).toEqual([]);
    expect(second.workspaceSeeded).toContain('progress.json');
    expect(JSON.parse(await readFile(seedPath, 'utf8')).language).toBe('French');
    const overlaySecond = await store.readProjectTypeOverlay(project.id);

    // User modification: preserve keeps the file and reports it, and the
    // overlay keeps recording the app's last-written content (French).
    await writeFile(seedPath, '{"language":"Frisian","level":9}\n');
    const third = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'German' },
      seedPolicy: 'preserve',
      reuseRosterGezels: true,
    });
    expect(third.seedsSkipped).toEqual(['progress.json']);
    expect(third.workspaceSeeded).not.toContain('progress.json');
    expect(JSON.parse(await readFile(seedPath, 'utf8')).language).toBe('Frisian');
    const overlayThird = await store.readProjectTypeOverlay(project.id);
    expect(overlayThird?.seeds[0]?.sha256).toBe(overlaySecond?.seeds[0]?.sha256);

    // An explicit `overwrite` still replaces the user's file. (Re-applying the
    // type a project runs preserves by default; see upgrade.test.ts.)
    const fourth = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'German' },
      seedPolicy: 'overwrite',
      reuseRosterGezels: true,
    });
    expect(fourth.seedsSkipped).toEqual([]);
    expect(JSON.parse(await readFile(seedPath, 'utf8')).language).toBe('German');
  });

  it('keeps a file of the same name as a starter file when it would not open', async () => {
    const project = await store.createProject({ name: 'Spanish' });
    const input = {
      projectId: project.id,
      typeId: 'language-trainer',
      seedPolicy: 'preserve' as const,
    };
    const seed = join(await store.projectWorkspaceDir(project.id), 'progress.json');
    await writeFile(seed, '{"language":"Frisian","level":9}\n');
    await whileFileWontOpen(seed, async () => {
      expect((await planProjectTypeApply(deps(), input)).seeds).toEqual([
        { path: 'progress.json', state: 'keep-modified' },
      ]);
      expect((await applyProjectType(deps(), input)).seedsSkipped).toEqual(['progress.json']);
    });
    expect(JSON.parse(await readFile(seed, 'utf8')).language).toBe('Frisian');
  });

  it('changes nothing while its record of what the app wrote would not open', async () => {
    const project = await store.createProject({ name: 'Spanish' });
    const input = { projectId: project.id, typeId: 'language-trainer' };
    await applyProjectType(deps(), input);
    const script = projectScriptFile(home, project.id, 'progress-store');
    await rm(script);
    await whileFileWontOpen(projectTypeOverlayFile(home, project.id), async () => {
      await expect(applyProjectType(deps(), input)).rejects.toMatchObject({ status: 423 });
    });
    await expect(readFile(script)).rejects.toThrow('ENOENT');
  });

  it('reuseRosterGezels makes re-apply idempotent for the whole crew', async () => {
    const project = await store.createProject({ name: 'Crew' });
    const first = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
    });
    expect(first.gezelsCreated).toHaveLength(2);
    const roster = (await store.getProject(project.id))?.gezelIds ?? [];
    for (const created of first.gezelsCreated) expect(roster).toContain(created.id);

    const beforeCount = (await store.listGezels()).length;
    const second = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
      reuseRosterGezels: true,
    });
    expect((await store.listGezels()).length).toBe(beforeCount);
    expect(second.gezelsCreated.map((g) => g.id).sort()).toEqual(
      first.gezelsCreated.map((g) => g.id).sort(),
    );
  });

  // Creating a Social Feed project hired a second Omroeper and a second
  // Copywriter beside the ones the user already had.
  it('fills the crew with gezels the user already has, by template then role title', async () => {
    const trainer = await store.createGezel({
      name: 'Triono',
      role: 'Language Trainer',
      templateId: 'trainer',
    });
    const coach = await store.createGezel({ name: 'Kylian', role: 'practice coach' });
    // A title the role aliases map to the same canonical role is not a match.
    await store.createGezel({ name: 'Dina', role: 'Team Coach' });
    const before = (await store.listGezels()).length;

    const project = await store.createProject({ name: 'Crew reuse' });
    const applied = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Dutch' },
    });

    expect(applied.gezelsCreated.map((g) => [g.id, g.reused])).toEqual([
      [trainer.id, true],
      [coach.id, true],
    ]);
    expect((await store.listGezels()).length).toBe(before);
    const saved = await store.getProject(project.id);
    expect(saved?.voormanGezelId).toBe(trainer.id);
    expect(saved?.gezelIds).toEqual(expect.arrayContaining([trainer.id, coach.id]));
  });

  it('hires a fresh crew when the caller opts out of reuse', async () => {
    const trainer = await store.createGezel({
      name: 'Triono',
      role: 'Language Trainer',
      templateId: 'trainer',
    });
    const project = await store.createProject({ name: 'Fresh crew' });
    const applied = await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Dutch' },
      reuseRosterGezels: false,
    });
    expect(applied.gezelsCreated).toHaveLength(2);
    expect(applied.gezelsCreated.some((g) => g.reused || g.id === trainer.id)).toBe(false);
  });

  it('planProjectTypeApply reports the plan without writing anything', async () => {
    const project = await store.createProject({ name: 'Plan' });
    const plan = await planProjectTypeApply(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
      seedPolicy: 'preserve',
    });
    expect(plan.version).toBe('1.0.0');
    expect(plan.seeds).toEqual([{ path: 'progress.json', state: 'new' }]);
    expect(plan.gezels.map((g) => g.reuse)).toEqual([false, false]);
    expect(plan.scripts).toEqual(['progress-store']);
    expect(plan.toolsets).toEqual({ installNow: ['web-search'], deferred: [] });
    expect(plan.schedules).toEqual([
      { craftbook: 'daily-lesson', cron: '0 18 * * *', consent: 'ask' },
    ]);
    expect(plan.pages).toBe(true);
    const wsDir = await store.projectWorkspaceDir(project.id);
    await expect(readFile(join(wsDir, 'progress.json'), 'utf8')).rejects.toThrow();
    expect(await store.readProjectTypeOverlay(project.id)).toBeNull();

    // After an apply + a user edit, the same plan flags the kept file and
    // the roster reuse.
    await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
    });
    await writeFile(join(wsDir, 'progress.json'), 'user content\n');
    const replan = await planProjectTypeApply(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
      seedPolicy: 'preserve',
      reuseRosterGezels: true,
    });
    expect(replan.seeds).toEqual([{ path: 'progress.json', state: 'keep-modified' }]);
    expect(replan.gezels.map((g) => g.reuse)).toEqual([true, true]);
  });

  it('projectTypeStatus reports drift, installs, and update availability', async () => {
    const project = await store.createProject({ name: 'Status' });
    await applyProjectType(deps(), {
      projectId: project.id,
      typeId: 'language-trainer',
      params: { language: 'Spanish' },
    });

    const before = await projectTypeStatus(deps(), project.id);
    expect(before.provenance?.id).toBe('language-trainer');
    expect(before.installedApp).toBeNull();
    expect(before.updateAvailable).toBe(false);
    expect(before.seeds).toEqual([{ path: 'progress.json', state: 'ok' }]);

    // A user edit reports as modified; a delete as missing.
    const wsDir = await store.projectWorkspaceDir(project.id);
    await writeFile(join(wsDir, 'progress.json'), 'user content\n');
    expect((await projectTypeStatus(deps(), project.id)).seeds).toEqual([
      { path: 'progress.json', state: 'modified' },
    ]);
    await rm(join(wsDir, 'progress.json'));
    expect((await projectTypeStatus(deps(), project.id)).seeds).toEqual([
      { path: 'progress.json', state: 'missing' },
    ]);

    // A newer installed registry entry flips updateAvailable.
    await mkdir(aiAppsRoot(home), { recursive: true });
    await writeFile(
      aiAppsRegistryFile(home),
      JSON.stringify({
        schemaVersion: 1,
        apps: [
          {
            appId: 'language-trainer',
            version: '9.9.9',
            packageSha256: 'a'.repeat(64),
            installedAt: new Date().toISOString(),
            enabled: true,
          },
        ],
      }),
    );
    const after = await projectTypeStatus(deps(), project.id);
    expect(after.installedApp).toEqual({
      appId: 'language-trainer',
      version: '9.9.9',
      enabled: true,
    });
    expect(after.updateAvailable).toBe(true);

    // A lost overlay (folder moved machines) degrades to `untracked`.
    await rm(projectTypeOverlayFile(home, project.id));
    const untracked = await projectTypeStatus(deps(), project.id);
    expect(untracked.seeds).toEqual([{ path: 'progress.json', state: 'untracked' }]);
  });
});
