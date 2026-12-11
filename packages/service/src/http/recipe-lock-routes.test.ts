import {
  type Task,
  type TaskCraftbookStep,
  craftbookFromDoc,
  parseCraftbookDoc,
} from '@bendyline/gezel';
import { errorToResponse } from '@bendyline/gezel/runtime';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from './context.js';
import { projectTaskRoutes } from './routes/project-tasks.js';

/**
 * A started task's checks and routing are the bar its work is judged by, so
 * a gezel's session may add to the recipe but not weaken it.
 * `session-recipe-guard.test.ts` pins the rule as a function; this pins that
 * each of the five routes that edit a recipe actually applies it before
 * writing, and that the person's own app is not limited.
 */

const GATE = { checks: [{ kind: 'fileExists', path: 'out/report.md' }] };

function startedTask(): Task {
  return {
    projectId: 'p1',
    num: 1,
    ref: 'p1/1',
    status: 'active',
    craftbook: {
      id: 'cb',
      name: 'Recipe',
      entryStepId: 'draft',
      steps: [
        { id: 'draft', name: 'Draft', gate: GATE, next: 'review' },
        { id: 'review', name: 'Review', terminal: true },
      ] as unknown as TaskCraftbookStep[],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  } as unknown as Task;
}

const SESSION = {
  appId: 'session:s1',
  scopes: ['session'],
  projectId: 'p1',
  gezelId: 'gz-1',
  team: true,
};
const OWNER = { appId: 'root', scopes: ['root'] };

function harness(auth: Record<string, unknown>, makeTask: () => Task = startedTask) {
  const writes = {
    updateStep: vi.fn(async () => makeTask()),
    removeStep: vi.fn(async () => makeTask()),
    reorderSteps: vi.fn(async () => makeTask()),
    updateCraftbookMeta: vi.fn(async () => makeTask()),
    replaceCraftbook: vi.fn(async () => makeTask()),
  };
  const ctx = {
    tasks: { get: vi.fn(async () => makeTask()), ...writes },
  } as unknown as ServiceContext;
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('auth', auth as never);
    await next();
  });
  app.route('/api/projects', projectTaskRoutes(ctx));
  app.onError((err, c) => {
    const reply = errorToResponse(err, { exposeUnknown: true });
    return c.json(reply.body, reply.status as 400);
  });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api/projects/p1/tasks/1${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  return { send, writes };
}

/** A document that drops the gate the task started with. */
const WEAKENED_DOC = JSON.stringify({
  name: 'Recipe',
  entryStepId: 'draft',
  steps: [
    { id: 'draft', name: 'Draft', prompt: 'Draft it.', next: 'review' },
    { id: 'review', name: 'Review', prompt: 'Review it.', terminal: true },
  ],
});

const EDITS: Array<{
  name: string;
  method: string;
  path: string;
  body?: unknown;
  write: keyof ReturnType<typeof harness>['writes'];
}> = [
  {
    name: 'drop a step’s gate',
    method: 'PATCH',
    path: '/steps/draft',
    body: { gate: null },
    write: 'updateStep',
  },
  { name: 'remove a step', method: 'DELETE', path: '/steps/review', write: 'removeStep' },
  {
    name: 'reorder the steps',
    method: 'PATCH',
    path: '/craftbook/steps/order',
    body: { order: ['review', 'draft'] },
    write: 'reorderSteps',
  },
  {
    name: 'move the first step',
    method: 'PATCH',
    path: '/craftbook',
    body: { entryStepId: 'review' },
    write: 'updateCraftbookMeta',
  },
  {
    name: 'replace the recipe with a weaker document',
    method: 'PUT',
    path: '/craftbook/document',
    body: { content: WEAKENED_DOC, format: 'json' },
    write: 'replaceCraftbook',
  },
];

describe('recipe lock on the task routes', () => {
  it.each(EDITS)('refuses a session that tries to $name, and writes nothing', async (edit) => {
    const { send, writes } = harness(SESSION);
    const res = await send(edit.method, edit.path, edit.body);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe('recipe_locked');
    expect(writes[edit.write]).not.toHaveBeenCalled();
  });

  it.each(EDITS)('lets the person’s own app $name', async (edit) => {
    const { send, writes } = harness(OWNER);
    const res = await send(edit.method, edit.path, edit.body);
    expect(res.status).toBe(200);
    expect(writes[edit.write]).toHaveBeenCalledTimes(1);
  });

  it('still lets a session refine a step without weakening it', async () => {
    const { send, writes } = harness(SESSION);
    const res = await send('PATCH', '/steps/review', { prompt: 'Read it twice.' });
    expect(res.status).toBe(200);
    expect(writes.updateStep).toHaveBeenCalledTimes(1);
  });
});

/** A gate script as a book carries it; `verdict` is the only part that varies. */
const gateScript = (verdict: string) => `import { gezel, defineScript } from '@bendyline/gezel-sdk';
export const meta = defineScript({
  name: 'checkReport',
  description: 'approves when the report exists in the workspace.',
  kind: 'gate',
  outputs: {
    decision: { type: 'string', description: 'the decision' },
    message: { type: 'string', description: 'guidance' },
  },
  requires: ['workspace.read'],
});
gezel.output(${verdict});`;
const STRICT = gateScript(
  "{ decision: 'reject', message: 'write out/report.md before completing this step' }",
);
const ALWAYS_PASSES = gateScript("{ decision: 'approve', message: 'fine' }");

const scriptedDoc = (source: string) =>
  JSON.stringify({
    name: 'Recipe',
    entryStepId: 'draft',
    steps: [
      {
        id: 'draft',
        name: 'Draft',
        prompt: 'Draft it.',
        next: 'review',
        gate: { at: 'completion', scripts: [{ name: 'checkReport', scope: 'craftbook' }] },
      },
      { id: 'review', name: 'Review', prompt: 'Review it.', terminal: true },
    ],
    scripts: { checkReport: source },
  });

/** A started task whose gate runs the book's own script, as the document route builds it. */
function scriptedTask(): Task {
  const parsed = parseCraftbookDoc(scriptedDoc(STRICT), 'json');
  if (!parsed.ok) throw new Error('fixture document does not parse');
  const built = craftbookFromDoc(parsed.doc, {
    now: '2026-01-01T00:00:00.000Z',
    id: 'cb',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  if (!built.ok) throw new Error('fixture document does not build');
  return {
    ...startedTask(),
    craftbook: { ...built.craftbook, steps: built.craftbook.steps as TaskCraftbookStep[] },
  } as unknown as Task;
}

describe('recipe lock on the scripts a started gate runs', () => {
  it('refuses a session that rewrites the gate script, and writes nothing', async () => {
    const { send, writes } = harness(SESSION, scriptedTask);
    const res = await send('PUT', '/craftbook/document', {
      content: scriptedDoc(ALWAYS_PASSES),
      format: 'json',
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code?: string; error?: string };
    expect(body.code).toBe('recipe_locked');
    expect(body.error).toContain('the script "checkReport" its gate runs');
    expect(writes.replaceCraftbook).not.toHaveBeenCalled();
  });

  it('lets a session save the same document back', async () => {
    const { send, writes } = harness(SESSION, scriptedTask);
    const res = await send('PUT', '/craftbook/document', {
      content: scriptedDoc(STRICT),
      format: 'json',
    });
    expect(res.status).toBe(200);
    expect(writes.replaceCraftbook).toHaveBeenCalledTimes(1);
  });

  it('lets the person’s own app fix the script', async () => {
    const { send, writes } = harness(OWNER, scriptedTask);
    const res = await send('PUT', '/craftbook/document', {
      content: scriptedDoc(ALWAYS_PASSES),
      format: 'json',
    });
    expect(res.status).toBe(200);
    expect(writes.replaceCraftbook).toHaveBeenCalledTimes(1);
  });
});
