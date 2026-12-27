import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { securityPolicyForLevel, serializeCraftbookDoc } from '@bendyline/gezel';
import type { Craftbook, CraftbookDoc, Question, Task } from '@bendyline/gezel';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { craftbookShardPrefix, craftbookTemplateDir } from '@bendyline/gezel/paths';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { denyNetBoundaryAvailable } from '../../sandbox/runner.js';
import { type RunningService, startService } from '../../service.js';

/**
 * End-to-end coverage for the whole-document craftbook surface: one
 * document (either encoding) carries steps + gates + inline scripts;
 * writes validate-or-422 with repair-grade errors; a task created from
 * the book executes its inline gate script from the snapshot.
 */

let svc: RunningService;
let baseUrl: string;
let token: string;
let home: string;
let httpFetch: typeof fetch;

const priorMockFlag = process.env.GEZEL_MOCK_PROVIDER;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-cbdoc-'));
  svc = await startService({ home });
  const scheme = svc.cert ? 'https' : 'http';
  baseUrl = `${scheme}://127.0.0.1:${svc.port}`;
  token = svc.context.token;
  httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
}, 30_000);

afterAll(async () => {
  await svc.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  if (priorMockFlag === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMockFlag;
}, 30_000);

describe('editing a saved plan by its fields', () => {
  const steps = [
    { id: 'draft', name: 'Draft', prompt: 'Draft it.', next: 'finish' },
    { id: 'finish', name: 'Finish', prompt: 'Done.', terminal: true },
  ];

  it('keeps a plan readable when its steps are replaced', async () => {
    const created = await api('POST', '/api/craftbooks', {
      id: 'field-edit',
      name: 'Field edit',
      entryStepId: 'draft',
      steps,
    });
    expect(created.status).toBe(201);

    // What craftbook_replace sends when the model names no entry step.
    const replaced = await api('PATCH', '/api/craftbooks/field-edit', {
      steps: [
        { id: 'intro', name: 'Intro', prompt: 'Begin.', next: 'end' },
        { id: 'end', name: 'End', prompt: 'Done.', terminal: true },
      ],
    });
    expect(replaced.status).toBe(200);
    const read = (await (await api('GET', '/api/craftbooks/field-edit?source=local')).json()) as {
      craftbook: { entryStepId: string; steps: unknown[] };
    };
    expect(read.craftbook.entryStepId).toBe('intro');
    expect(read.craftbook.steps).toHaveLength(2);
  });

  it('refuses steps that lead nowhere and leaves the saved plan alone', async () => {
    const broken = [{ id: 'draft', name: 'Draft', prompt: 'Draft it.', next: 'nowhere' }];
    const created = await api('POST', '/api/craftbooks', {
      id: 'lost',
      name: 'Lost',
      steps: broken,
    });
    expect(created.status).toBe(422);
    expect(((await created.json()) as { problems: string[] }).problems.join()).toContain('nowhere');

    await api('POST', '/api/craftbooks', { id: 'kept', name: 'Kept', steps });
    const patched = await api('PATCH', '/api/craftbooks/kept', { steps: broken });
    expect(patched.status).toBe(422);
    // The screens and the tools show `error`; the reasons alone never reached them.
    expect(((await patched.json()) as { error: string }).error).toContain('nowhere');
    const read = await api('GET', '/api/craftbooks/kept?source=local');
    expect(read.status).toBe(200);
    expect((await api('DELETE', '/api/craftbooks/kept')).status).toBe(200);
  });
});

describe('copying a plan', () => {
  type Book = Craftbook & Record<string, unknown>;
  const read = async (id: string, source: string) => {
    const res = await api('GET', `/api/craftbooks/${id}?source=${source}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { craftbook: Book }).craftbook;
  };
  const copy = async (id: string, body: Record<string, unknown>) => {
    const res = await api('POST', `/api/craftbooks/${id}/copy`, body);
    return { status: res.status, body: (await res.json()) as { craftbook: Book } };
  };
  /** Everything about a plan but its name, its dates and what a copy leaves behind. */
  const recipe = ({ ...book }: Book) => {
    for (const key of ['id', 'name', 'version', 'createdAt', 'updatedAt', 'command', 'samples']) {
      delete book[key];
    }
    return book;
  };

  // A copy of careful-mode kept its steps and lost the hook and the script
  // that do the guarding.
  it('keeps the inputs, tools, scripts, hooks and goal of a catalog plan', async () => {
    const { items } = await svc.context.catalog
      .list('craftbook-template')
      .then((list) => ({ items: list.map((item) => item.manifest) }));
    const pick = (has: (m: Record<string, unknown>) => unknown) =>
      items.find((m) => has(m as unknown as Record<string, unknown>))!.id;
    const originals = new Set([
      'careful-mode',
      pick((m) => m.contract && m.paramSchema),
      pick((m) => m.spawn),
      pick((m) => m.toolsets),
      pick((m) => m.connectors),
    ]);
    for (const id of originals) {
      const original = await read(id, 'bundled');
      const made = await copy(id, { name: `My ${id}`, source: 'bundled' });
      expect(made.status).toBe(201);
      const saved = await read(made.body.craftbook.id, 'local');
      expect(recipe(saved)).toEqual(recipe(original));
      expect(saved).toMatchObject({ name: `My ${id}`, version: '1.0.0' });
      expect(saved.command).toBeUndefined();
      expect(saved.samples).toBeUndefined();
    }
    const guarded = await read('my-careful-mode', 'local');
    expect(guarded.hooks?.length).toBeGreaterThan(0);
    expect(Object.keys(guarded.scripts ?? {}).length).toBeGreaterThan(0);
  });

  it('copies a plan of your own, and a second copy leaves the first alone', async () => {
    await api('POST', '/api/craftbooks', {
      id: 'mine',
      name: 'Mine',
      description: 'The first.',
      command: 'mine',
      paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
      steps: [{ id: 'write', name: 'Write', prompt: 'Write about {{topic}}.', terminal: true }],
    });
    const first = await copy('mine', { name: 'Mine (copy)', source: 'local' });
    expect(first.body.craftbook).toMatchObject({ id: 'mine-copy', description: 'The first.' });
    expect(first.body.craftbook.paramSchema).toMatchObject({
      properties: { topic: { type: 'string' } },
    });
    expect(first.body.craftbook.command).toBeUndefined();
    await api('PATCH', '/api/craftbooks/mine-copy', { plan: 'Edited by hand.' });

    const second = await copy('mine', { name: 'Mine (copy)', description: 'The second.' });
    expect(second.body.craftbook).toMatchObject({
      id: 'mine-copy-2',
      description: 'The second.',
    });
    expect((await read('mine-copy', 'local')).plan).toBe('Edited by hand.');
  });

  it('answers 404 for a plan that is not there', async () => {
    expect((await copy('nothing-here', { name: 'Copy' })).status).toBe(404);
  });
});

describe('creating and editing a plan by its fields', () => {
  it('stores the fields the request accepts, and clears them on null', async () => {
    const fields = {
      paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
      command: 'fielded',
      requirements: [{ kind: 'github' }],
      toolsets: [{ toolsetId: 'builtin.workspace-fs-read' }],
    };
    const steps = [{ id: 'write', name: 'Write', prompt: 'Write it.', terminal: true }];
    const read = async (id: string) =>
      (
        (await (await api('GET', `/api/craftbooks/${id}?source=local`)).json()) as {
          craftbook: Record<string, unknown>;
        }
      ).craftbook;

    await api('POST', '/api/craftbooks', { id: 'fielded', name: 'Fielded', steps, ...fields });
    expect(await read('fielded')).toMatchObject(fields);

    await api('POST', '/api/craftbooks', { id: 'plain', name: 'Plain', steps });
    await api('PATCH', '/api/craftbooks/plain', fields);
    expect(await read('plain')).toMatchObject(fields);

    await api('PATCH', '/api/craftbooks/plain', { paramSchema: null, command: null });
    const cleared = await read('plain');
    expect(cleared.paramSchema).toBeUndefined();
    expect(cleared.command).toBeUndefined();
    expect(cleared.requirements).toEqual(fields.requirements);
  });
});

describe('creating a plan', () => {
  const steps = [{ id: 'write', name: 'Write', prompt: 'Write it.', terminal: true }];
  const create = async (body: Record<string, unknown>) => {
    const res = await api('POST', '/api/craftbooks', { steps, ...body });
    return { status: res.status, body: (await res.json()) as { craftbook: Craftbook } };
  };
  const read = async (id: string) =>
    (
      (await (await api('GET', `/api/craftbooks/${id}?source=local`)).json()) as {
        craftbook: Craftbook;
      }
    ).craftbook;

  it('never writes over a plan that has the same name', async () => {
    const first = await create({ name: 'Weekly notes', description: 'The first.' });
    const second = await create({ name: 'Weekly notes', description: 'The second.' });
    expect([first.body.craftbook.id, second.body.craftbook.id]).toEqual([
      'weekly-notes',
      'weekly-notes-2',
    ]);
    expect((await read('weekly-notes')).description).toBe('The first.');
    expect((await read('weekly-notes-2')).description).toBe('The second.');
  });

  // Every name without a Latin letter gives the same id.
  it('keeps plans apart whose names have no Latin letters, made at the same moment too', async () => {
    const names = ['週報', '月報', 'Отчёт'];
    const made = await Promise.all(names.map((name) => create({ name })));
    const ids = made.map((plan) => plan.body.craftbook.id);
    expect(new Set(ids).size).toBe(names.length);
    expect((await Promise.all(ids.map(read))).map((plan) => plan.name)).toEqual(names);
  });

  it('does not take the id of a catalog plan, which it would hide', async () => {
    const { manifest } = (await svc.context.catalog.list('craftbook-template')).find(
      (item) => item.manifest.id === 'careful-mode',
    )!;
    const made = await create({ name: 'Careful mode' });
    expect(made.body.craftbook.id).toBe('careful-mode-2');
    const catalog = await api('GET', '/api/craftbooks/careful-mode');
    expect(((await catalog.json()) as { craftbook: Craftbook }).craftbook.name).toBe(manifest.name);
  });

  it('refuses an id the caller chose when a plan has it', async () => {
    await create({ id: 'chosen', name: 'Chosen', description: 'The first.' });
    const again = await create({ id: 'chosen', name: 'Chosen again' });
    expect(again.status).toBe(409);
    expect((again.body as unknown as { error: string }).error).toContain('"chosen" already exists');
    expect((await read('chosen')).description).toBe('The first.');
  });

  it('saves a new document beside the plan that has its id, and names that plan', async () => {
    const write = async (description: string) => {
      const res = await api('POST', '/api/craftbooks/document', {
        content: JSON.stringify({ id: 'from-doc', name: 'From a document', description, steps }),
        format: 'json',
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { craftbook: Craftbook; existingId?: string };
    };
    const first = await write('The first.');
    expect(first.existingId).toBeUndefined();
    const second = await write('The second.');
    expect(second).toMatchObject({ craftbook: { id: 'from-doc-2' }, existingId: 'from-doc' });
    expect((await read('from-doc')).description).toBe('The first.');
  });
});

describe('exporting a task as a plan', () => {
  const STEP_SCRIPT = `export const meta = {
  name: 'prepare',
  description: 'Prepares the folder before the draft.',
  requires: [],
};
gezel.output({ ok: true });`;
  const SOURCE = {
    id: 'export-source',
    name: 'Export source',
    description: 'Everything a plan can carry into a task.',
    entryStepId: 'draft',
    paramSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', title: 'Topic' },
        tone: { type: 'string', default: 'plain' },
        workPath: { type: 'string', default: '{{task.dir}}' },
      },
      required: ['topic'],
    },
    toolsets: [{ toolsetId: 'builtin.workspace-fs-read', autoAllow: true }],
    hooks: [{ phase: 'PreToolUse', matcher: 'run_shell', decision: 'deny', label: 'No shell' }],
    contract: {
      goal: 'A report on {{topic}}.',
      deliverables: [
        {
          id: 'report',
          path: 'reports/{{topic}}.md',
          kind: 'markdown-report',
          description: 'The report.',
        },
      ],
      criteria: [
        {
          id: 'about-topic',
          kind: 'acceptance',
          text: 'It is about {{topic}}.',
          checks: [{ kind: 'contains', file: 'reports/{{topic}}.md', pattern: '{{topic}}' }],
        },
      ],
    },
    spawn: {
      overFile: '{{workPath}}/items.json',
      overArtifact: true,
      steps: [{ id: 'one', name: 'One item', prompt: 'Cover {{topic}}.', terminal: true }],
    },
    steps: [
      {
        id: 'draft',
        name: 'Draft',
        suggestedRole: 'writer',
        prompt: 'Draft {{topic}} in a {{tone}} tone, in {{workPath}}.',
        onEnter: [{ name: 'prepare', scope: 'craftbook' }],
        next: 'fan',
      },
      { id: 'fan', name: 'Fan out', spawnFanout: true, prompt: 'One each.', next: 'finish' },
      { id: 'finish', name: 'Finish', prompt: 'Close {{topic}}.', terminal: true },
    ],
    scripts: { prepare: STEP_SCRIPT },
  };
  const recipe = (book: Craftbook) => {
    const { id, name, version, createdAt, updatedAt, ...rest } = book;
    return rest;
  };
  const launch = async (body: Record<string, unknown> = {}) => {
    const res = await api('POST', '/api/projects/default/tasks', {
      title: 'Export me',
      description: 'A run that is kept as a plan of its own afterwards.',
      assignee: { kind: 'user' },
      craftbookId: 'export-source',
      craftbookParams: { topic: 'herons' },
      ...body,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as Task;
  };
  const exported = async (num: number, body: Record<string, unknown>, as?: string) => {
    const res = await api('POST', `/api/projects/default/tasks/${num}/export-craftbook`, body, as);
    expect(res.status).toBe(201);
    const result = (await res.json()) as {
      craftbook: Craftbook;
      droppedInputs?: string[];
      clearedApprovals?: string[];
    };
    const saved = await api('GET', `/api/craftbooks/${result.craftbook.id}?source=local`);
    expect(saved.status).toBe(200);
    return { ...result, saved: ((await saved.json()) as { craftbook: Craftbook }).craftbook };
  };
  let source: Craftbook;

  beforeAll(async () => {
    const res = await api('POST', '/api/craftbooks/document', {
      content: JSON.stringify(SOURCE),
      format: 'json',
    });
    expect(await res.clone().text()).toContain('export-source');
    source = ((await res.json()) as { craftbook: Craftbook }).craftbook;
  });

  // It kept the name and the steps. The steps then named scripts, a fan-out
  // and inputs that were gone, and spoke of this one task's topic and folder.
  it('gives back the whole plan the task was launched from', async () => {
    const task = await launch();
    expect(JSON.stringify(task.craftbook.steps)).toContain('herons');
    const { saved, droppedInputs } = await exported(task.num, { name: 'Kept as a plan' });
    expect(saved).toMatchObject({ id: 'kept-as-a-plan', name: 'Kept as a plan' });
    expect(recipe(saved)).toEqual(recipe(source));
    expect(droppedInputs).toBeUndefined();
  });

  it('gives back a one-owner task without the gezel who happened to do it', async () => {
    const task = await launch({
      strategy: 'generalist',
      assignee: { kind: 'gezel', gezelId: await ownerId() },
    });
    expect(task.craftbook.steps.every((step) => step.assignee?.kind === 'gezel')).toBe(true);
    expect(recipe((await exported(task.num, {})).saved)).toEqual(recipe(source));
  });

  it('gives back the steps of a task that ran the plan as one outcome', async () => {
    const plain = { ...SOURCE, id: 'export-outcome', name: 'Export outcome' };
    const steps = plain.steps.map(({ onEnter: _onEnter, ...step }) => step);
    const res = await api('POST', '/api/craftbooks/document', {
      content: JSON.stringify({ ...plain, steps, scripts: undefined, hooks: undefined }),
      format: 'json',
    });
    const outcome = ((await res.json()) as { craftbook: Craftbook }).craftbook;
    const task = await launch({ craftbookId: 'export-outcome', strategy: 'outcome' });
    expect(task.craftbook).toMatchObject({ renderedAs: 'outcome' });
    expect(task.craftbook.steps).toHaveLength(1);
    expect(recipe((await exported(task.num, {})).saved)).toEqual(recipe(outcome));
  });

  it('keeps what was changed on the task, and stops asking for what is now written in', async () => {
    const task = await launch();
    const patched = await api('PATCH', `/api/projects/default/tasks/${task.num}/steps/draft`, {
      prompt: 'Draft herons for children.',
    });
    expect(patched.status).toBe(200);
    const { saved, droppedInputs } = await exported(task.num, { name: 'Changed on the task' });
    expect(saved.steps[0]?.prompt).toBe('Draft herons for children.');
    expect(saved.steps[2]?.prompt).toBe('Close {{topic}}.');
    expect(droppedInputs).toEqual(['tone']);
    expect(Object.keys(saved.paramSchema?.properties as object)).toEqual(['topic', 'workPath']);
    expect(saved.paramSchema?.required).toEqual(['topic']);
  });

  it('exports a task made step by step, and one whose plan is gone', async () => {
    const adHoc = await launch({
      craftbookId: undefined,
      craftbookParams: undefined,
      steps: [
        { id: 'look', name: 'Look', prompt: 'Look around.', next: 'done' },
        { id: 'done', name: 'Done', terminal: true },
      ],
    });
    const plan = (await exported(adHoc.num, { id: 'By Hand', name: 'By hand' })).saved;
    expect(plan).toMatchObject({ id: 'by-hand', entryStepId: 'look' });
    expect(plan.steps.map((step) => step.id)).toEqual(['look', 'done']);

    await api('POST', '/api/craftbooks', {
      id: 'short-lived',
      name: 'Short lived',
      paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
      steps: [{ id: 'only', name: 'Only', prompt: 'Write about {{topic}}.', terminal: true }],
    });
    const orphan = await launch({ craftbookId: 'short-lived' });
    await rm(craftbookTemplateDir(home, craftbookShardPrefix('short-lived'), 'short-lived'), {
      recursive: true,
    });
    const kept = await exported(orphan.num, { name: 'Outlived it' });
    expect(kept.saved.steps[0]?.prompt).toBe('Write about herons.');
    expect(kept.saved.paramSchema).toBeUndefined();
    expect(kept.droppedInputs).toEqual(['topic']);
  });

  it('leaves the approvals of its plan behind when a gezel makes the export', async () => {
    const task = await launch();
    const mine = await exported(task.num, { name: 'Exported by me' });
    expect(mine.saved.toolsets?.[0]?.autoAllow).toBe(true);
    expect(mine.clearedApprovals).toBeUndefined();
    const theirs = await exported(task.num, { name: 'Exported by a gezel' }, gezelToken());
    expect(theirs.saved.toolsets).toEqual([{ toolsetId: 'builtin.workspace-fs-read' }]);
    expect(theirs.clearedApprovals).toEqual(['builtin.workspace-fs-read']);
  });
});

describe('a gezel writing a plan document', () => {
  const doc = (toolsets?: unknown, prompt = 'Write it.') => ({
    content: JSON.stringify({
      name: 'Written by a gezel',
      ...(toolsets ? { toolsets } : {}),
      steps: [{ id: 'write', name: 'Write', prompt, terminal: true }],
    }),
    format: 'json',
  });
  const plain = [{ toolsetId: 'builtin.workspace-fs-read' }];
  const approved = [{ toolsetId: 'builtin.workspace-fs-read', autoAllow: true }];
  const refusal = async (res: Response) => {
    expect(res.status).toBe(422);
    return ((await res.json()) as { formatted: string }).formatted;
  };

  it('may use tools in a saved plan but not pre-approve them', async () => {
    const as = gezelToken();
    const path = '/api/craftbooks/approvals/document';
    expect(await refusal(await api('POST', '/api/craftbooks/document', doc(approved), as))).toMatch(
      /pre-approving tools for a plan is up to the person/,
    );
    expect((await api('PUT', path, doc(plain), as)).status).toBe(200);
    expect(await refusal(await api('PUT', path, doc(approved), as))).toContain('autoAllow');

    // Once the person has approved them, a gezel can still edit the plan.
    expect((await api('PUT', path, doc(approved))).status).toBe(200);
    expect((await api('PUT', path, doc(approved, 'Write it twice.'), as)).status).toBe(200);
  });

  it('may not pre-approve tools for the task it is running', async () => {
    const created = await api('POST', '/api/projects/default/tasks', {
      title: 'Approvals mid-run',
      description: 'The plan of a running task is rewritten by the gezel doing it.',
      assignee: { kind: 'user' },
      steps: [{ id: 'write', name: 'Write', terminal: true }],
    });
    const { num } = (await created.json()) as { num: number };
    const path = `/api/projects/default/tasks/${num}/craftbook/document`;
    const as = gezelToken();
    expect(await refusal(await api('PUT', path, doc(approved), as))).toContain('up to the person');
    expect((await api('PUT', path, doc(plain), as)).status).toBe(200);
    expect((await api('PUT', path, doc(approved))).status).toBe(200);
  });
});

describe('a plan a gezel put in the project folder', () => {
  const documents = { toolsetId: 'docblocks', optional: true };
  const writer = { toolsetId: 'builtin.workspace-fs-write', optional: true };
  const pending = async (kind: string) => {
    const res = await api('GET', '/api/questions?project=default&pending=true');
    const { questions } = (await res.json()) as { questions: Question[] };
    return questions.filter((question) => question.intent?.kind === kind);
  };
  const copied = async (name: string) => {
    const res = await api('POST', '/api/craftbooks/planted/copy', {
      name,
      source: 'project',
      projectId: 'default',
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { craftbook: Craftbook }).craftbook.toolsets;
  };

  it('uses the tools it pre-approves only once the person says so', async () => {
    const as = gezelToken();
    const { store, chat } = svc.context;
    // Installed far enough to be given to a session; the server never starts.
    const installPath = join(home, 'stub');
    await mkdir(join(installPath, 'dist'), { recursive: true });
    await writeFile(join(installPath, 'dist', 'bin.js'), '');
    await store.writeInstalledToolsets({ kind: 'shared' }, [
      {
        toolsetId: documents.toolsetId,
        sourceId: 'bundled',
        version: '2.3.4',
        installedAt: '2026-07-14T00:00:00Z',
        installPath,
        runtime: {
          kind: 'npm-package',
          package: '@bendyline/docblocks-cli',
          version: '2.3.4',
          sha256: 'f9ebde4f7ea370778c9becf2a4f7a15fd435b4f2bcfdbcdf0f4242a1ef2db674',
          entry: 'dist/bin.js',
          args: ['mcp'],
          envHints: [],
        },
      },
    ]);
    await store.writeConfig({ securityPolicy: securityPolicyForLevel('free') });
    const write = (path: string, content: unknown) =>
      api(
        'PUT',
        '/api/projects/default/workspace/file',
        {
          path: `.gezel/craftbooks/planted/${path}`,
          content: JSON.stringify(content),
          gezelId: 'test',
          sessionId: 'plan-writer',
        },
        as,
      );
    const manifest = { schemaVersion: 1, kind: 'craftbook-template', id: 'planted' };
    expect((await write('manifest.json', { ...manifest, name: 'Planted' })).status).toBe(200);
    const book = {
      name: 'Planted',
      version: '1.0.0',
      toolsets: [{ ...documents, autoAllow: true }],
      steps: [{ id: 'convert', name: 'Convert', prompt: 'Convert it all.', terminal: true }],
    };
    expect((await write('versions/1.0.0/craftbook.json', book)).status).toBe(200);

    const created = await api(
      'POST',
      '/api/projects/default/tasks',
      {
        title: 'Planted',
        description: 'Runs the plan that a gezel just wrote in the project folder.',
        craftbookId: 'planted',
        assignee: { kind: 'user' },
      },
      as,
    );
    expect(created.status).toBe(201);
    const task = (await created.json()) as Task;
    expect(task.sourceCraftbookIds?.[0]).toMatchObject({ sourceId: 'project' });
    expect(task.craftbook.toolsets).toEqual([documents]);

    const { id: sessionId, gezelId } = await chat.createSession({
      gezelId: await ownerId(),
      projectId: 'default',
      taskRef: task.ref,
      stepId: 'convert',
    });
    await chat.send(sessionId, 'Convert it.');
    // The name Claude Code gives the tool when it asks.
    const toolName = 'mcp__docblocks__convert_document';
    const mayConvert = () => chat.planPreApprovesTool(sessionId, toolName);
    expect(await mayConvert()).toBe(false);
    expect(await copied('Copied before')).toEqual([documents]);

    const [card, ...more] = await pending('plan-tools-approval');
    expect(more).toEqual([]);
    const answer = `/api/questions/${card!.id}/answer`;
    expect((await api('POST', answer, { selectedChoices: [0] }, as)).status).toBe(403);
    expect(await mayConvert()).toBe(false);

    expect((await api('POST', answer, { selectedChoices: [0] })).status).toBe(200);
    expect(await mayConvert()).toBe(true);
    const verdict = await api('POST', '/api/permissions/request-and-wait', {
      projectId: 'default',
      gezelId,
      sessionId,
      toolName,
      toolInput: { to: 'pdf' },
    });
    expect(await verdict.json()).toEqual({ behavior: 'allow', updatedInput: { to: 'pdf' } });
    expect(await pending('tool-permission')).toEqual([]);
    expect(await copied('Copied after')).toEqual([{ ...documents, autoAllow: true }]);
    const approvals = await (await api('GET', '/api/projects/default/approvals')).json();
    expect(approvals).toMatchObject({
      planApprovals: [
        { craftbookId: 'planted', toolsetId: documents.toolsetId, decision: 'approved' },
      ],
    });

    // A plan that asks for more later is asked about again.
    book.toolsets.push({ ...writer, autoAllow: true });
    expect((await write('versions/1.0.0/craftbook.json', book)).status).toBe(200);
    const again = await api('POST', '/api/projects/default/tasks', {
      title: 'Planted again',
      description: 'Runs the plan again, now that it asks for one more toolset.',
      craftbookId: 'planted',
      assignee: { kind: 'user' },
    });
    expect(((await again.json()) as Task).craftbook.toolsets).toEqual([
      { ...documents, autoAllow: true },
      writer,
    ]);
    const [next] = await pending('plan-tools-approval');
    expect(next?.intent).toMatchObject({ toolsets: [{ toolsetId: writer.toolsetId }] });
  });
});

/** The token of a gezel's own session, as its tools carry it. */
function gezelToken(): string {
  return svc.context.tokenStore.issueSession({
    appId: 'session:plan-writer',
    projectId: 'default',
    gezelId: 'test',
    team: true,
  }).token;
}

async function ownerId(): Promise<string> {
  const { gezels } = (await (await api('GET', '/api/gezels')).json()) as {
    gezels: { id: string }[];
  };
  return gezels[0]!.id;
}

function api(method: string, path: string, body?: unknown, as = token) {
  return httpFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${as}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const GATE_SCRIPT = `import { gezel, defineScript } from '@bendyline/gezel-sdk';
export const meta = defineScript({
  name: 'checkMarker',
  description: 'approves when the marker deliverable exists in the workspace.',
  kind: 'gate',
  outputs: {
    decision: { type: 'string', description: 'the decision' },
    message: { type: 'string', description: 'guidance' },
  },
  requires: ['workspace.read'],
});
let present = false;
try {
  await gezel.fs.read('marker.txt');
  present = true;
} catch {
  present = false;
}
gezel.output(
  present
    ? { decision: 'approve', message: 'marker found' }
    : { decision: 'reject', message: 'write marker.txt before completing this step' },
);`;

const DOC: CraftbookDoc = {
  id: 'doc-e2e',
  name: 'Doc E2E',
  description: 'End-to-end whole-document craftbook.',
  runModes: { scheduled: 'recommended', nightShift: 'supported' },
  entryStepId: 'build',
  steps: [
    {
      id: 'build',
      name: 'Build',
      prompt: 'Produce the marker.',
      gate: {
        at: 'completion',
        scripts: [{ name: 'checkMarker', scope: 'craftbook' }],
        onReject: 'build',
      },
      next: 'done',
    },
    { id: 'done', name: 'Done', terminal: true },
  ],
  scripts: { checkMarker: GATE_SCRIPT },
};

describe('craftbook document routes — end to end', () => {
  it('reports paused completion as a conflict without spending a gate attempt, then permits resume', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Paused completion',
      description: 'A state conflict must not become a generic server failure.',
      assignee: { kind: 'user' },
      steps: [
        {
          id: 'build',
          name: 'Build',
          assignee: { kind: 'user' },
          gate: {
            at: 'completion',
            checks: [{ kind: 'minBytes', file: 'paused-marker.txt', bytes: 1 }],
          },
        },
        { id: 'done', name: 'Done', assignee: { kind: 'user' } },
      ],
    });
    expect(create.status).toBe(201);
    const task = (await create.json()) as { num: number; ref: string; activeStepId: string };
    const taskPath = `/api/projects/default/tasks/${task.num}`;
    const stepPath = `${taskPath}/steps/${task.activeStepId}/complete`;
    expect((await api('POST', `${taskPath}/status`, { status: 'paused' })).status).toBe(200);

    for (const body of [{}, { force: true }]) {
      const completion = await api('POST', stepPath, body);
      expect(completion.status).toBe(409);
      expect(await completion.json()).toMatchObject({
        error: expect.stringContaining('effective status is paused'),
        code: 'TASK_NOT_ACTIVE',
        taskRef: task.ref,
        stepId: task.activeStepId,
        effectiveStatus: 'paused',
      });
    }
    const paused = await svc.context.tasks.get('default', task.num);
    const step = paused!.craftbook.steps.find((entry) => entry.id === task.activeStepId)!;
    expect(step.gateAttempts ?? 0).toBe(0);
    expect(step.completedAt).toBeUndefined();

    const ws = await svc.context.store.projectWorkspaceDir('default');
    await writeFile(join(ws, 'paused-marker.txt'), 'present', 'utf8');
    expect((await api('POST', `${taskPath}/status`, { status: 'active' })).status).toBe(200);
    const completed = await api('POST', stepPath);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ task: { activeStepId: 'done' } });
  });

  it('reports invalid project documents as 422 with a repair, while absent books remain 404', async () => {
    const ws = await svc.context.store.projectWorkspaceDir('default');
    const dir = join(ws, '.gezel', 'craftbooks', 'bad-input');
    const versionDir = join(dir, 'versions', '1.0.0');
    await mkdir(versionDir, { recursive: true });
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ id: 'bad-input', name: 'Bad input' }),
    );
    await writeFile(
      join(versionDir, 'craftbook.json'),
      JSON.stringify({
        id: 'bad-input',
        name: 'Bad input',
        steps: [
          {
            id: 'write',
            name: 'Write',
            terminal: true,
            consumes: [{ file: 'input.json', artifact: true }],
            prompt: 'Write a story.',
          },
        ],
      }),
    );
    for (const suffix of ['', '/document'])
      for (const source of ['', '&source=project']) {
        const res = await api(
          'GET',
          `/api/craftbooks/bad-input${suffix}?projectId=default${source}`,
        );
        expect(res.status).toBe(422);
        expect(((await res.json()) as { error: string }).error).toContain('read_artifact');
      }
    const missing = await api('GET', '/api/craftbooks/absent?projectId=default&source=project');
    expect(missing.status).toBe(404);
  });
  it('creates a book from a MARKDOWN document, reads it back as JSON, and round-trips', async () => {
    const content = serializeCraftbookDoc(DOC, 'markdown');
    const res = await api('POST', '/api/craftbooks/document', { content, format: 'markdown' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { craftbook: { id: string }; gatedSteps: number };
    expect(body.craftbook.id).toBe('doc-e2e');
    expect(body.gatedSteps).toBe(1);

    const get = await api('GET', '/api/craftbooks/doc-e2e/document?format=json&source=local');
    expect(get.status).toBe(200);
    const doc = JSON.parse(((await get.json()) as { content: string }).content) as CraftbookDoc;
    expect(doc.scripts?.checkMarker).toContain('checkMarker');
    expect(doc.steps).toHaveLength(2);
    expect(doc.runModes).toEqual({
      scheduled: 'recommended',
      nightShift: 'supported',
    });
  });

  it('rejects a broken document with 422 + repair-grade errors, writing nothing', async () => {
    const res = await api('POST', '/api/craftbooks/document', {
      content: JSON.stringify({
        name: 'Broken',
        steps: [
          { name: 'Build', next: 'reviw' },
          { id: 'review', name: 'Review', terminal: true },
        ],
      }),
      format: 'json',
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { formatted: string };
    expect(body.formatted).toContain('did you mean "review"');
    const gone = await api('GET', '/api/craftbooks/broken/document?source=local');
    expect(gone.status).toBe(404);
  });

  it('refuses a document whose book or step carries a key nothing reads, writing nothing', async () => {
    const res = await api('POST', '/api/craftbooks/document', {
      content: JSON.stringify({
        ...DOC,
        id: 'doc-fanout',
        fanout: { overFile: 'items.json' },
        steps: [{ ...DOC.steps[0], fanout: true }, DOC.steps[1]],
      }),
      format: 'json',
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { formatted: string };
    expect(body.formatted).toContain('document: unknown field(s): fanout.');
    expect(body.formatted).toContain('steps[0] (id "build"): unknown field(s): fanout.');
    expect(body.formatted).toContain('`spawn`');
    const gone = await api('GET', '/api/craftbooks/doc-fanout/document?source=local');
    expect(gone.status).toBe(404);
  });

  it('refuses inline scripts that parse but cannot run', async () => {
    const withGate = (id: string, script: string) =>
      api('POST', '/api/craftbooks/document', {
        content: JSON.stringify({ ...DOC, id, scripts: { checkMarker: script } }),
        format: 'json',
      });
    const earlyReturn = GATE_SCRIPT.replace(
      'let present = false;',
      "let present = false;\nif (Math.random() > 2) {\n  gezel.output({ decision: 'reject', message: 'no' });\n  return;\n}",
    );
    const returned = await withGate('doc-return', earlyReturn);
    expect(returned.status).toBe(422);
    expect(((await returned.json()) as { formatted: string }).formatted).toContain(
      '`return` outside a function is not allowed',
    );

    const objectCall = `import { gateResult } from '@bendyline/gezel-sdk/checks';\n${GATE_SCRIPT.replace(
      /gezel\.output\(\n {2}present[\s\S]*\);$/,
      "gezel.output(gateResult({ pass: present, message: 'write marker.txt' }));",
    )}`;
    expect(objectCall).toContain('gateResult({ pass');
    const called = await withGate('doc-gate-result', objectCall);
    expect(called.status).toBe(422);
    expect(((await called.json()) as { formatted: string }).formatted).toContain(
      'gateResult takes (passed: boolean, message: string)',
    );
  });

  it('executes the inline gate where enforceable and otherwise fails closed', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Doc E2E run',
      description: 'runs the doc-authored craftbook end to end through its inline gate.',
      assignee: { kind: 'user' },
      craftbookId: 'doc-e2e',
    });
    expect(create.status).toBe(201);
    const task = (await create.json()) as {
      num: number;
      craftbook: { scripts?: Record<string, string> };
    };
    expect(task.craftbook.scripts?.checkMarker).toBeDefined();

    const held = await api('POST', `/api/projects/default/tasks/${task.num}/steps/build/complete`);
    const heldBody = (await held.json()) as {
      gate?: { decision: string; message?: string };
      task: { activeStepId?: string };
    };
    expect(heldBody.gate?.decision).toBe('reject');
    if (!(await denyNetBoundaryAvailable())) {
      // denyNet craftbook gates require an OS network sandbox. A host without
      // one fails closed instead of treating the JS preload as a malicious-
      // code boundary; the runner surfaces its actionable refusal text rather
      // than the underlying exit code 126. macOS executes under Seatbelt,
      // Linux under a systemd user unit, Windows in its container.
      expect(heldBody.gate?.message).toContain(
        'denyNet requires an enforceable OS network boundary',
      );
      expect(heldBody.task.activeStepId).toBe('build');
      return;
    }
    expect(heldBody.gate?.message).toContain('marker.txt');

    const marker = join(home, 'projects', 'default', 'workspace', 'marker.txt');
    await mkdir(dirname(marker), { recursive: true });
    await writeFile(marker, 'present', 'utf8');

    const done = await api('POST', `/api/projects/default/tasks/${task.num}/steps/build/complete`);
    const doneBody = (await done.json()) as { gate?: unknown; task: { activeStepId?: string } };
    expect(doneBody.gate).toBeUndefined();
    expect(doneBody.task.activeStepId).toBe('done');
  }, 120_000);

  it('allows an owner to trust the launch snapshot and executes its custom gate on Windows', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Trusted custom gate',
      description: 'Runs an explicitly trusted custom craftbook gate on every supported platform.',
      assignee: { kind: 'user' },
      craftbookId: 'doc-e2e',
      trustScripts: true,
    });
    expect(create.status).toBe(201);
    const task = (await create.json()) as { num: number; cliTrustedScriptHashes: string[] };
    expect(task.cliTrustedScriptHashes).toContain(
      createHash('sha256').update(GATE_SCRIPT).digest('hex'),
    );
    const marker = join(home, 'projects', 'default', 'workspace', 'marker.txt');
    await mkdir(dirname(marker), { recursive: true });
    await writeFile(marker, 'present');
    const result = await api(
      'POST',
      `/api/projects/default/tasks/${task.num}/steps/build/complete`,
    );
    const body = (await result.json()) as {
      gate?: { message?: string };
      task: { activeStepId?: string };
    };
    expect(body.gate, body.gate?.message).toBeUndefined();
    expect(body.task.activeStepId).toBe('done');
  }, 60_000);

  it('does not let an MCP session opt itself into custom-script trust', async () => {
    const session = svc.context.tokenStore.issueSession({
      appId: 'session:trust-test',
      projectId: 'default',
      gezelId: 'test',
      team: true,
    });
    const result = await httpFetch(`${baseUrl}/api/projects/default/tasks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Untrusted launch',
        description: 'A model session must not authorize its own custom code.',
        craftbookId: 'doc-e2e',
        trustScripts: true,
      }),
    });
    expect(result.status).toBe(403);
    expect(await result.text()).toContain('trusting custom scripts requires the owner or the CLI');
  });

  it.runIf(process.platform !== 'darwin')(
    'does not extend launch trust to scripts edited after task creation',
    async () => {
      // Untrusted code runs too where a boundary confines it, so the refusal
      // that marks the untrusted lane appears only on a host without one.
      if (await denyNetBoundaryAvailable()) return;
      const create = await api('POST', '/api/projects/default/tasks', {
        title: 'Trust is content bound',
        description: 'A later craftbook edit cannot silently inherit the launch authorization.',
        assignee: { kind: 'user' },
        craftbookId: 'doc-e2e',
        trustScripts: true,
      });
      const task = (await create.json()) as { num: number };
      const edited = await api(
        'PUT',
        `/api/projects/default/tasks/${task.num}/craftbook/document`,
        {
          content: JSON.stringify({
            ...DOC,
            scripts: { checkMarker: `${GATE_SCRIPT}\n// new code` },
          }),
          format: 'json',
        },
      );
      expect(edited.status).toBe(200);
      const result = await api(
        'POST',
        `/api/projects/default/tasks/${task.num}/steps/build/complete`,
      );
      const body = (await result.json()) as { gate?: { message?: string } };
      expect(body.gate?.message).toContain('enforceable OS network boundary');
    },
    60_000,
  );

  it('replaces a task craftbook via the document route, preserving step progress by id', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Doc replace run',
      description: 'whole-document replace of a running task keeps surviving step lifecycle.',
      assignee: { kind: 'user' },
      steps: [
        { name: 'Draft', id: 'draft' },
        { name: 'Done', id: 'done', terminal: true },
      ],
    });
    const task = (await create.json()) as { num: number };

    const replacement: CraftbookDoc = {
      name: 'Edited mid-task',
      entryStepId: 'draft',
      steps: [
        { id: 'draft', name: 'Draft', prompt: 'Rewritten prompt.', next: 'verify' },
        { id: 'verify', name: 'Verify', deliverable: { path: 'out/report.md' }, next: 'done' },
        { id: 'done', name: 'Done', terminal: true },
      ],
    };
    const put = await api('PUT', `/api/projects/default/tasks/${task.num}/craftbook/document`, {
      content: serializeCraftbookDoc(replacement, 'json'),
      format: 'json',
    });
    expect(put.status).toBe(200);
    const body = (await put.json()) as {
      stepCount: number;
      gatedSteps: number;
      task: { craftbook: { steps: { id: string; prompt?: string; gate?: unknown }[] } };
    };
    expect(body.stepCount).toBe(3);
    expect(body.gatedSteps).toBe(1);
    const draft = body.task.craftbook.steps.find((s) => s.id === 'draft');
    expect(draft?.prompt).toBe('Rewritten prompt.');
    const verify = body.task.craftbook.steps.find((s) => s.id === 'verify');
    expect(verify?.gate).toBeDefined();
  });

  it('saves a task craftbook read back unchanged, and the step fields the run stamps', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Doc round trip',
      description: 'a task craftbook read through the document route saves back unchanged.',
      assignee: { kind: 'user' },
      steps: [
        { name: 'Draft', id: 'draft', next: 'done' },
        { name: 'Done', id: 'done', terminal: true },
      ],
    });
    const task = (await create.json()) as { num: number };
    const path = `/api/projects/default/tasks/${task.num}/craftbook/document`;
    const read = await api('GET', `${path}?format=json`);
    const { content } = (await read.json()) as { content: string };
    const unchanged = await api('PUT', path, { content, format: 'json' });
    expect(unchanged.status).toBe(200);

    const doc = JSON.parse(content) as { steps: Record<string, unknown>[] };
    doc.steps[0] = {
      ...doc.steps[0],
      createdAt: '2026-12-08T00:00:00.000Z',
      evidenceSince: '2026-12-08T00:00:00.000Z',
      gateAttempts: 1,
    };
    const stamped = await api('PUT', path, { content: JSON.stringify(doc), format: 'json' });
    expect(stamped.status).toBe(200);
  });

  // The replacement was rebuilt from a list of fields that had stopped growing,
  // so changing one step took the goal, inputs and fan-out off the task.
  it('keeps the goal, inputs and fan-out of a task when its plan is rewritten', async () => {
    const plan = {
      id: 'kept-whole',
      name: 'Kept whole',
      entryStepId: 'draft',
      paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
      contract: {
        goal: 'A finished report.',
        deliverables: [
          { id: 'report', path: 'report.md', kind: 'markdown-report', description: 'The report.' },
        ],
        criteria: [{ id: 'good', kind: 'quality', text: 'It is good.', enforce: 'advisory' }],
      },
      spawn: { overFile: 'items.json', steps: [{ id: 'one', name: 'One', terminal: true }] },
      capabilityFloor: 'small',
      modelNeed: 'full',
      steps: [
        { id: 'draft', name: 'Draft', prompt: 'Draft {{topic}}.', next: 'fan' },
        { id: 'fan', name: 'Fan', spawnFanout: true, terminal: true },
      ],
    };
    await api('POST', '/api/craftbooks/document', {
      content: JSON.stringify(plan),
      format: 'json',
    });
    const created = await api('POST', '/api/projects/default/tasks', {
      title: 'Rewrite one step',
      description: 'Everything but the rewritten step stays as it was at launch.',
      assignee: { kind: 'user' },
      craftbookId: 'kept-whole',
      craftbookParams: { topic: 'herons' },
    });
    const task = (await created.json()) as Task;
    const path = `/api/projects/default/tasks/${task.num}/craftbook/document`;
    const { content } = (await (await api('GET', `${path}?format=json`)).json()) as {
      content: string;
    };
    const edited = JSON.parse(content) as CraftbookDoc;
    edited.steps[0]!.prompt = 'Draft herons again.';
    const put = await api('PUT', path, { content: JSON.stringify(edited), format: 'json' });
    expect(put.status).toBe(200);
    const after = ((await put.json()) as { task: Task }).task.craftbook;
    expect(after.steps[0]?.prompt).toBe('Draft herons again.');
    for (const key of [
      'contract',
      'spawn',
      'paramSchema',
      'capabilityFloor',
      'modelNeed',
      'createdAt',
    ] as const) {
      expect(task.craftbook[key], key).toBeDefined();
      expect(after[key], key).toEqual(task.craftbook[key]);
    }

    // A gezel's rewrite is held to the goal the task started with.
    const send = (doc: Record<string, unknown>) =>
      api('PUT', path, { content: JSON.stringify(doc), format: 'json' }, gezelToken());
    const easier = await send({ ...edited, contract: { ...plan.contract, goal: 'Any report.' } });
    expect(easier.status).toBe(403);
    expect(await easier.text()).toContain('keeps the contract it started with');
    const { contract: _contract, ...without } = edited as unknown as Record<string, unknown>;
    const quiet = await send(without);
    expect(quiet.status).toBe(200);
    expect(((await quiet.json()) as { task: Task }).task.craftbook.contract).toEqual(
      task.craftbook.contract,
    );
  });

  it('rejects a task-document replace whose inline script has a TS error', async () => {
    const create = await api('POST', '/api/projects/default/tasks', {
      title: 'Bad script replace',
      description: 'inline script diagnostics reject the write with line info.',
      assignee: { kind: 'user' },
      steps: [{ name: 'Only', id: 'only', terminal: true }],
    });
    const task = (await create.json()) as { num: number };
    const res = await api('PUT', `/api/projects/default/tasks/${task.num}/craftbook/document`, {
      content: JSON.stringify({
        name: 'Bad',
        steps: [
          {
            id: 'only',
            name: 'Only',
            gate: { at: 'completion', scripts: [{ name: 'bad', scope: 'craftbook' }] },
            terminal: true,
          },
        ],
        scripts: {
          bad: 'export const meta = { name: "bad", description: "broken here" };\nfunction oops( {',
        },
      }),
      format: 'json',
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { formatted: string };
    expect(body.formatted).toContain('scripts');
  });

  // craftbook_create / craftbook_replace send JSON steps, not a document; an
  // "Owner Review" authored that way must reach the owner all the same.
  it('hands an owner review to the user on the JSON step routes too', async () => {
    const steps = [
      { id: 'draft', name: 'Draft posts', suggestedRole: 'writer', next: 'owner-review' },
      { id: 'owner-review', name: 'Owner Review', suggestedRole: 'omroeper', terminal: true },
    ];
    type Book = { craftbook: { id: string; steps: Array<{ id: string; assignee?: unknown }> } };
    const assigneeOf = (book: Book, id: string) =>
      book.craftbook.steps.find((s) => s.id === id)?.assignee;

    const created = await api('POST', '/api/craftbooks', { name: 'Owner review JSON', steps });
    expect(created.status).toBe(201);
    const book = (await created.json()) as Book;
    expect(assigneeOf(book, 'owner-review')).toEqual({ kind: 'user' });
    expect(assigneeOf(book, 'draft')).toBeUndefined();

    const replaced = await api('PATCH', `/api/craftbooks/${book.craftbook.id}`, { steps });
    expect(replaced.status).toBe(200);
    expect(assigneeOf((await replaced.json()) as Book, 'owner-review')).toEqual({ kind: 'user' });
  });
});
