import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareSemver, plainRoleTitle } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { projectScriptFile } from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatEventBus } from '../chat/events.js';
import { ChatManager } from '../chat/manager.js';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { ScriptRunner } from '../scripts/runner.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { applyProjectType } from './apply.js';
import { resolvePageTools, resolveProjectScriptTools } from './script-tools.js';

const noopMemory = {
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

/**
 * Table-driven exercise of every SHIPPED Wave-1 bundled project type against
 * the real default CatalogService — one row per type, the same resolve+apply
 * contract for all of them. A break in any committed manifest, template,
 * script, or seed fails here with the type's name on it.
 */

interface Wave1Row {
  typeId: string;
  category: string;
  gezel: string;
  role: string;
  script: string;
  seeds: string[];
  craftbooks: string[];
  newerCraftbooks?: { since: string; books: string[] };
  gateScripts?: { since: string; names: string[] };
  /** Tools that are page-only (excluded from the model surface). */
  pageTools: string[];
  /** Seed keys that must render as JSON numbers (unquoted `{{param}}`). */
  numericSeedKeys?: Array<{ file: string; key: string }>;
}

const WAVE1: Wave1Row[] = [
  {
    typeId: 'household-budget',
    category: 'money',
    gezel: 'penningmeester',
    role: 'Penningmeester',
    script: 'budget-store',
    seeds: ['ledger.json'],
    craftbooks: ['subscription-audit', 'month-close'],
    pageTools: ['record_expense', 'page_add_income'],
  },
  {
    typeId: 'freelance-office',
    category: 'money',
    gezel: 'kantoormeester',
    role: 'Kantoormeester',
    script: 'office-store',
    seeds: ['invoices.json'],
    craftbooks: ['proposal-sow', 'weekly-review'],
    pageTools: ['page_record_invoice', 'page_invoice_sent', 'page_invoice_paid'],
  },
  {
    typeId: 'life-binder',
    category: 'money',
    gezel: 'archivaris',
    role: 'Archivaris',
    script: 'binder-store',
    seeds: ['documents.json'],
    craftbooks: ['annual-document-review'],
    pageTools: ['page_record_document', 'page_mark_reviewed', 'page_mark_missing'],
  },
  {
    typeId: 'household-manual',
    category: 'home',
    gezel: 'huismeester',
    role: 'Huismeester',
    script: 'house-store',
    seeds: ['systems.json'],
    craftbooks: ['seasonal-maintenance-sweep'],
    pageTools: ['page_record_system', 'page_log_maintenance', 'page_flag_attention'],
  },
  {
    typeId: 'meal-planner',
    category: 'home',
    gezel: 'maaltijdplanner',
    role: 'Maaltijdplanner',
    script: 'kitchen-store',
    gateScripts: { since: '1.2.0', names: ['check-shopping-list', 'check-weekly-menu'] },
    seeds: ['menu.json', 'pantry.json'],
    craftbooks: ['weekly-menu-plan'],
    pageTools: ['page_set_menu', 'page_pantry_add', 'page_pantry_level'],
  },
  {
    typeId: 'caregiving-binder',
    category: 'home',
    gezel: 'zorgcoordinator',
    role: 'Zorgcoördinator',
    script: 'care-store',
    gateScripts: { since: '1.2.1', names: ['check-visit-date'] },
    seeds: ['meds.json', 'care.json'],
    craftbooks: ['visit-prep'],
    pageTools: ['page_log_entry', 'page_log_appointment'],
  },
  {
    typeId: 'event-planner',
    category: 'events',
    gezel: 'ceremoniemeester',
    role: 'Ceremoniemeester',
    script: 'event-store',
    seeds: ['guests.json', 'budget.json'],
    craftbooks: ['runbook'],
    newerCraftbooks: { since: '1.2.0', books: ['celebration-day-plan'] },
    pageTools: ['page_add_guest', 'page_guest_status', 'page_record_spend'],
  },
  {
    typeId: 'trip-planner',
    category: 'events',
    gezel: 'reisleider',
    role: 'Reisleider',
    script: 'trip-store',
    gateScripts: { since: '1.1.1', names: ['check-trip-dates'] },
    seeds: ['trip.json', 'packing.json', 'journal.json'],
    craftbooks: ['pre-departure-countdown'],
    pageTools: ['mark_packed', 'page_plan_day', 'page_pack_add', 'page_journal_entry'],
  },
  {
    typeId: 'fundraiser-hq',
    category: 'events',
    gezel: 'aanjager',
    role: 'Aanjager',
    script: 'drive-store',
    seeds: ['donations.json'],
    craftbooks: ['social-thread', 'drive-wrap-up'],
    pageTools: ['page_record_donation', 'page_mark_thanked'],
    numericSeedKeys: [{ file: 'donations.json', key: 'goalCents' }],
  },
  {
    typeId: 'fitness-coach',
    category: 'growth',
    gezel: 'coach',
    role: 'Coach',
    script: 'training-store',
    seeds: ['training.json'],
    craftbooks: ['training-recap'],
    pageTools: ['page_log_workout', 'request_recap', 'page_set_target'],
    numericSeedKeys: [{ file: 'training.json', key: 'weeklyTarget' }],
  },
  {
    typeId: 'novel-writing-room',
    category: 'writing',
    gezel: 'schrijfmaat',
    role: 'Schrijfmaat',
    script: 'manuscript-store',
    seeds: ['sessions.json', 'chapters.json'],
    craftbooks: ['copy-review', 'ebook-compile'],
    pageTools: ['page_log_session', 'page_add_chapter', 'page_chapter_stage'],
    numericSeedKeys: [{ file: 'sessions.json', key: 'weeklyWordGoal' }],
  },
];

let home: string;
let store: Store;
let catalog: CatalogService;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'wave1-'));
  store = new Store({ home });
  await store.ensureLayout();
  // This suite injects a mock under the 'copilot' key. Pin it as the default
  // too — otherwise routing falls through to the platform default (an
  // on-device engine) and the injected mock is never reached.
  await store.writeConfig({ provider: 'copilot' });
  catalog = new CatalogService();
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe.each(WAVE1)('Wave-1 bundled project type: $typeId', (row) => {
  const expectedCraftbooks = (version: string) =>
    row.newerCraftbooks && compareSemver(version, row.newerCraftbooks.since) >= 0
      ? row.newerCraftbooks.books
      : row.craftbooks;
  it('resolves with the declared category, gezel, tool binds, and page', async () => {
    const detail = await catalog.get('project-type', row.typeId);
    expect(detail).not.toBeNull();
    if (!detail || detail.manifest.kind !== 'project-type') throw new Error('did not resolve');

    expect(detail.manifest.category).toBe(row.category);
    expect(detail.manifest.gezels).toEqual([{ templateId: row.gezel, voorman: true }]);
    expect(detail.manifest.craftbooks).toEqual(expectedCraftbooks(detail.manifest.version));
    expect(detail.manifest.pages?.entry).toBe('dashboard/index.html');
    expect(detail.manifest.pages?.reads?.length ?? 0).toBeGreaterThan(0);

    // Every tool multiplexes the type's single store script on a bound action.
    expect(detail.manifest.tools.length).toBeGreaterThan(0);
    for (const tool of detail.manifest.tools) {
      expect(tool.script).toBe(row.script);
      expect(typeof tool.bind?.action).toBe('string');
    }
    // Reactions only fire via page invokes — any reaction-bearing tool must be
    // page-listed, including the fitness coach recap reaction.
    for (const tool of detail.manifest.tools) {
      if (tool.reaction) expect(detail.manifest.pages?.tools).toContain(tool.name);
    }
    expect(detail.manifest.pages?.tools ?? []).toEqual(row.pageTools);
  });

  it('applies: voorman role, provenance-marked script, rendered seeds, craftbooks', async () => {
    const project = await store.createProject({ name: `Wave1 ${row.typeId}` });
    const applied = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: row.typeId },
    );

    expect(applied.gezelsCreated).toHaveLength(1);
    expect(applied.gezelsCreated[0]?.voorman).toBe(true);
    const gezel = await store.getGezel(applied.gezelsCreated[0]!.id);
    expect(gezel?.role).toBe(plainRoleTitle(row.role));

    const scripts = [row.script];
    if (row.gateScripts && compareSemver(applied.version, row.gateScripts.since) >= 0) {
      scripts.push(...row.gateScripts.names);
    }
    expect([...applied.scriptsInstalled].sort()).toEqual(scripts.sort());
    const scriptBody = await readFile(projectScriptFile(home, project.id, row.script), 'utf8');
    expect(
      scriptBody.startsWith(`// @gezel-project-type: ${row.typeId}@${applied.version}\n`),
    ).toBe(true);

    expect(applied.craftbooksInstalled).toEqual(expectedCraftbooks(applied.version));

    const workspaceDir = await store.projectWorkspaceDir(project.id);
    for (const seed of row.seeds) {
      const raw = await readFile(join(workspaceDir, seed), 'utf8');
      expect(raw, `${seed} left an unrendered placeholder`).not.toContain('{{');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const check of row.numericSeedKeys ?? []) {
        if (check.file === seed) {
          expect(typeof parsed[check.key], `${seed}#${check.key} must render unquoted`).toBe(
            'number',
          );
        }
      }
    }

    const about = (await store.getProject(project.id))?.about ?? '';
    expect(about.length).toBeGreaterThan(0);
    expect(about).not.toContain('{{');
  });

  it('executes the shipped store script end-to-end in the sandbox', async () => {
    const project = await store.createProject({ name: `Run ${row.typeId}` });
    const applied = await applyProjectType(
      { store, catalog, home },
      { projectId: project.id, typeId: row.typeId },
    );
    // The installed script byte-matches the catalog, so the provenance-
    // trusted lane executes it on every platform — including Windows and
    // Linux, where denyNet has no OS boundary.
    const chat = new ChatManager({
      store,
      events: new ChatEventBus(),
      memory: noopMemory,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      providers: [['copilot', new MockProvider({ name: 'copilot' })]],
      catalog,
      secrets: new FileSecretStore(home),
    });
    const runner = new ScriptRunner({ store, chat, catalog });
    try {
      const run = await runner.run({
        projectId: project.id,
        scriptName: row.script,
        inputs: { action: 'status' },
        trigger: { kind: 'manual', userInitiated: true },
      });
      expect(run.error).toBeUndefined();
      expect(run.status).toBe('ok');
      expect(String((run.output as { summary?: unknown } | undefined)?.summary ?? '')).not.toBe('');
      if (row.typeId === 'trip-planner' && compareSemver(applied.version, '1.1.1') >= 0) {
        const file = 'tasks/1/report.md';
        const grade = async (report: string) => {
          await store.writeProjectArtifact(project.id, file, report);
          const result = await runner.run({
            projectId: project.id,
            scriptName: 'check-trip-dates',
            inputs: { file },
            trigger: { kind: 'manual', userInitiated: true },
          });
          expect(result.error).toBeUndefined();
          return result.output;
        };
        await store.writeProjectWorkspaceFile(
          project.id,
          'trip.json',
          '{"startDate":"2027-01-02"}',
        );
        const heading = 'Departure date: 2027-01-02\n';
        expect(await grade(`${heading}Thursday, December 31 – Saturday, January 2`)).toMatchObject({
          decision: 'approve',
        });
        expect(await grade(`${heading}January 2 (Tuesday)`)).toMatchObject({
          decision: 'reject',
          message: expect.stringContaining('Saturday'),
        });
        expect(await grade('Departure date: Saturday, January 2, 2027')).toMatchObject({
          decision: 'approve',
        });
        expect(await grade('Departure date: 2026-01-02')).toMatchObject({ decision: 'reject' });
        await store.writeProjectWorkspaceFile(
          project.id,
          'trip.json',
          '{"startDate":"next spring"}',
        );
        expect(await grade('Departure date: To confirm')).toMatchObject({ decision: 'approve' });
        expect(await grade(heading)).toMatchObject({ decision: 'reject' });
      }
      if (row.typeId === 'caregiving-binder' && compareSemver(applied.version, '1.2.1') >= 0) {
        const file = 'tasks/1/report.md';
        const scopeFile = 'tasks/1/scope.md';
        await store.writeProjectWorkspaceFile(
          project.id,
          'care.json',
          JSON.stringify({
            events: [
              {
                id: 'winter',
                kind: 'appointment',
                at: '2027-01-05',
                data: { whenAt: '2027-01-16' },
              },
              {
                id: 'summer',
                kind: 'appointment',
                at: '2027-01-04',
                data: { whenAt: '2027-07-11T00:30:00+14:00' },
              },
            ],
          }),
        );
        const grade = async (scope: string, report: string) => {
          await store.writeProjectArtifact(project.id, scopeFile, scope);
          await store.writeProjectArtifact(project.id, file, report);
          const result = await runner.run({
            projectId: project.id,
            scriptName: 'check-visit-date',
            inputs: { file, scopeFile },
            trigger: { kind: 'manual', userInitiated: true },
          });
          expect(result.error).toBeUndefined();
          return result.output;
        };
        const selected = '**Appointment Record ID:** summer';
        expect(await grade(selected, 'Appointment date: 2027-07-11')).toMatchObject({
          decision: 'approve',
        });
        expect(await grade(selected, 'Date: July 11, 2027')).toMatchObject({ decision: 'approve' });
        for (const date of ['2027-01-16', '2027-01-04', '2027-07-10', 'July 11, [Year TBD]']) {
          expect(await grade(selected, `Appointment date: ${date}`)).toMatchObject({
            decision: 'reject',
            message: expect.stringContaining('2027-07-11'),
          });
        }
        expect(
          await grade('Appointment record: unrecorded', 'Appointment date: To confirm'),
        ).toMatchObject({ decision: 'approve' });
        expect(
          await grade(
            'Appointment record: unrecorded\nDate supplied by household: 2028-02-29',
            'Appointment date: 2028-02-29',
          ),
        ).toMatchObject({ decision: 'approve' });
      }
      if (row.typeId === 'meal-planner' && compareSemver(applied.version, '1.2.0') >= 0) {
        const trigger = { kind: 'manual', userInitiated: true } as const;
        const kitchen = (inputs: Record<string, unknown>) =>
          runner.run({
            projectId: project.id,
            scriptName: row.script,
            inputs,
            trigger,
          });
        await kitchen({
          action: 'set_menu',
          day: 'monday',
          meal: 'Pasta',
          ingredients: 'Mushrooms',
        });
        await kitchen({
          action: 'set_menu',
          day: 'monday',
          meal: 'Tacos',
          ingredientNames: ['Tortillas', 'Mac and cheese'],
        });
        const list = await kitchen({ action: 'grocery_list' });
        expect(list.output).toMatchObject({ checklist: '- [ ] Tortillas\n- [ ] Mac and cheese' });
        const checkWeek = () =>
          runner.run({
            projectId: project.id,
            scriptName: 'check-weekly-menu',
            inputs: {},
            trigger,
          });
        expect((await checkWeek()).output).toMatchObject({
          decision: 'reject',
          message: expect.stringContaining('sunday'),
        });
        for (const day of ['tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']) {
          await kitchen({ action: 'set_menu', day, meal: 'Leftovers', ingredients: '' });
        }
        expect((await checkWeek()).output).toMatchObject({ decision: 'approve' });
        const file = 'tasks/1/report.md';
        const grade = async (text: string) => {
          await store.writeProjectArtifact(project.id, file, text);
          const result = await runner.run({
            projectId: project.id,
            scriptName: 'check-shopping-list',
            inputs: { file },
            trigger,
          });
          expect(result.error).toBeUndefined();
          return result.output;
        };
        expect(await grade('- [ ] Tortillas\n- [ ] Mushrooms')).toMatchObject({
          decision: 'reject',
        });
        expect(await grade('- [ ] Tortillas\n- [ ] Mac and cheese')).toMatchObject({
          decision: 'approve',
        });
      }
    } finally {
      await chat.drainBackground();
      await chat.shutdown();
    }
  }, 60_000);

  it('keeps page-only tools off the model surface', async () => {
    const project = await store.createProject({ name: `Surface ${row.typeId}` });
    await applyProjectType({ store, catalog, home }, { projectId: project.id, typeId: row.typeId });
    const detail = await store.getProject(project.id);

    const modelTools = (await resolveProjectScriptTools(catalog, detail)).map((t) => t.name);
    const pageTools = await resolvePageTools(catalog, detail);
    expect(modelTools.length).toBeGreaterThan(0);
    expect(pageTools?.tools.map((t) => t.name) ?? []).toEqual(row.pageTools);
    for (const name of row.pageTools) {
      expect(modelTools).not.toContain(name);
    }
  });
});
