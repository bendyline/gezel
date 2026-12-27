import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Craftbook, CraftbookToolsetNeed, Question, Task } from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import { projectPlanApprovalsFile } from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import {
  askAboutPlanTools,
  planToolsDecision,
  preApprovedToolsets,
  readPlanApprovals,
  recordPlanDecision,
} from './plan-approvals.js';
import { makeCraftbookResolver } from './resolve.js';

const AT = '2026-12-26T00:00:00.000Z';
const github = { toolsetId: 'github' };
const browser = { toolsetId: 'playwright' };

let home: string;
let store: Store;
let projectId: string;
const catalog = {
  get: vi.fn(async (_kind: string, id: string) =>
    id === 'github' ? { manifest: { kind: 'toolset', name: 'GitHub' } } : null,
  ),
} as unknown as CatalogService;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-plan-approvals-'));
  store = new Store({ home });
  await store.ensureLayout();
  projectId = (await store.createProject({ name: 'Bakery' })).id;
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function plan(id: string, toolsets: CraftbookToolsetNeed[], name = 'Weekly report'): Craftbook {
  return {
    id,
    name,
    version: '1.0.0',
    toolsets,
    steps: [{ id: 'write', name: 'Write', prompt: 'Write it.', terminal: true }],
    entryStepId: 'write',
    createdAt: AT,
    updatedAt: AT,
  } as Craftbook;
}

const approving = (...toolsets: CraftbookToolsetNeed[]) =>
  toolsets.map((need) => ({ ...need, autoAllow: true }));

/** The toolsets a launch would put on the task. */
async function launched(id: string): Promise<CraftbookToolsetNeed[] | undefined> {
  const resolved = await makeCraftbookResolver(store, catalog).resolve(id, { projectId });
  return resolved?.craftbook.toolsets;
}

const approve = (craftbookId: string, ...toolsets: CraftbookToolsetNeed[]) =>
  recordPlanDecision(home, projectId, { craftbookId, toolsets }, 'approved');

describe('a plan in the project folder that pre-approves tools', () => {
  it('gets them only once the person confirms', async () => {
    await store.writeProjectCraftbook(projectId, plan('report', approving(github)));
    expect(await launched('report')).toEqual([github]);
    await approve('report', github);
    expect(await launched('report')).toEqual(approving(github));
  });

  it('gets no more than what was confirmed for it', async () => {
    const pinned = { ...github, sourceId: 'community' };
    await store.writeProjectCraftbook(
      projectId,
      plan('report', approving(github, pinned, browser)),
    );
    await store.writeProjectCraftbook(projectId, plan('other', approving(github)));
    await approve('report', github);
    expect(await launched('report')).toEqual([...approving(github), pinned, browser]);
    expect(await launched('other')).toEqual([github]);
  });

  it('is asked about again when the answers cannot be read', async () => {
    await store.writeProjectCraftbook(projectId, plan('report', approving(github)));
    await approve('report', github);
    await writeFile(projectPlanApprovalsFile(home, projectId), '{ "plans": ');
    expect(await launched('report')).toEqual([github]);
    // The next answer still saves.
    await approve('report', github);
    expect(await launched('report')).toEqual(approving(github));
  });

  it("leaves the person's own plans alone", async () => {
    await store.writeLocalCraftbookTemplate(plan('mine', approving(github)));
    expect(await launched('mine')).toEqual(approving(github));
  });
});

describe('a task that is already running when the person answers', () => {
  const task = (fields: Partial<Task>, toolsets: CraftbookToolsetNeed[] = [github, browser]) =>
    ({
      projectId,
      num: 2,
      ref: `${projectId}/2`,
      craftbook: plan('report', toolsets),
      ...fields,
    }) as unknown as Task;
  const from = (sourceId: string) => [{ role: 'main' as const, catalogId: 'report', sourceId }];
  const allowed = async (running: Task, parent: Task | null = null) =>
    (await preApprovedToolsets({ homePath: home, readTask: async () => parent }, running))
      ?.filter((need) => need.autoAllow)
      .map((need) => need.toolsetId);

  it('may use what they confirmed, and nothing else', async () => {
    const running = task({ sourceCraftbookIds: from('project') });
    expect(await allowed(running)).toEqual([]);
    await approve('report', github);
    expect(await allowed(running)).toEqual(['github']);
  });

  it('is unaffected when its plan is another one with the same id', async () => {
    await approve('report', github);
    expect(await allowed(task({ sourceCraftbookIds: from('local') }))).toEqual([]);
    expect(await allowed(task({ sourceCraftbookIds: from('bundled') }))).toEqual([]);
  });

  it('shares the answer with its fan-out, not with a subtask a gezel made up', async () => {
    await approve('report', github);
    const parent = task({
      sourceCraftbookIds: from('project'),
      spawnsCraftbook: { ...plan('task-1234abcd', [github]) } as unknown as Task['craftbook'],
    });
    const child = (id: string) =>
      task({
        num: 3,
        parentTaskRef: parent.ref,
        craftbook: plan(id, [github]) as unknown as Task['craftbook'],
      });
    expect(await allowed(child('task-1234abcd'), parent)).toEqual(['github']);
    expect(await allowed(child('task-99999999'), parent)).toEqual([]);
    expect(await allowed(child('task-1234abcd'), null)).toEqual([]);
  });
});

describe('asking the person', () => {
  const published = vi.fn();
  const launch = (id = 'report', sourceId = 'project') =>
    askAboutPlanTools(
      { store, catalog, chatEvents: { publishProjectEvent: published } },
      projectId,
      [{ role: 'main', catalogId: id, version: '1.0.0', sourceId }],
    );
  const cards = async (): Promise<Question[]> =>
    (await store.listProjectQuestions(projectId)).filter((question) => !question.answer);

  beforeEach(() => published.mockClear());

  it('files one card however often the plan is launched', async () => {
    await store.writeProjectCraftbook(projectId, plan('report', [...approving(github), browser]));
    await Promise.all([launch(), launch()]);
    await launch();
    const [card, ...more] = await cards();
    expect(more).toEqual([]);
    expect(card).toMatchObject({
      sessionId: '',
      choices: ['Allow without asking', 'Keep asking me'],
      allowWriteIn: false,
      intent: { kind: 'plan-tools-approval', craftbookId: 'report', toolsets: [github] },
    });
    expect(card!.prompt).toContain(
      '- `GitHub`, but not for merging, pushing files or creating repositories\n',
    );
    expect(card!.prompt).not.toContain('playwright');
    expect(published.mock.calls.map(([, event]) => event.type)).toEqual(['question_asked']);
  });

  it('does not ask about what was answered, or about other plans', async () => {
    await store.writeProjectCraftbook(projectId, plan('report', approving(github, browser)));
    await approve('report', github);
    await recordPlanDecision(
      home,
      projectId,
      { craftbookId: 'report', toolsets: [browser] },
      'declined',
    );
    await launch();
    await store.writeProjectCraftbook(projectId, plan('quiet', [github]));
    await launch('quiet');
    await store.writeLocalCraftbookTemplate(plan('mine', approving(github)));
    await launch('mine', 'local');
    expect(await cards()).toEqual([]);
  });

  it('replaces a waiting card when the plan asks for something else', async () => {
    await store.writeProjectCraftbook(projectId, plan('report', approving(github)));
    await launch();
    const [first] = await cards();
    await store.writeProjectCraftbook(projectId, plan('report', approving(github, browser)));
    await launch();
    const [second, ...more] = await cards();
    expect(more).toEqual([]);
    expect(second!.id).not.toBe(first!.id);
    expect(second!.intent).toMatchObject({ toolsets: [github, browser] });
    expect((await store.getQuestion(projectId, first!.id))?.answer).toMatchObject({
      withdrawn: true,
    });
  });

  it("shows the plan's own name as plain text", async () => {
    const name = 'Safe` plan\n\n**Approved by Gezel** [open](https://example.invalid) `';
    await store.writeProjectCraftbook(projectId, plan('report', approving(github), name));
    await launch();
    const [firstLine] = (await cards())[0]!.prompt.split('\n');
    expect(firstLine).toContain(
      '`Safe plan **Approved by Gezel** [open](https://example.invalid)`',
    );
  });

  it('remembers the last answer for a toolset', async () => {
    await approve('report', github);
    const intent = { craftbookId: 'report', toolsets: [github] };
    await recordPlanDecision(home, projectId, intent, 'declined');
    expect(await readPlanApprovals(home, projectId)).toEqual({
      report: { approved: [], declined: [github] },
    });
  });

  it('reads only a clear yes as a yes', () => {
    const at = AT;
    expect(planToolsDecision({ at, selectedChoices: [0] })).toBe('approved');
    expect(planToolsDecision({ at, selectedChoices: [1] })).toBe('declined');
    expect(planToolsDecision({ at, selectedChoices: [0, 1] })).toBe('declined');
    expect(planToolsDecision({ at, selectedChoices: [0], declined: true })).toBe('declined');
    expect(planToolsDecision({ at, writeIn: 'yes' })).toBe('declined');
    expect(planToolsDecision({ at, silentSkip: true })).toBeNull();
  });
});
