import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Craftbook } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { HistoryManager } from '../history/manager.js';
import { TaskManager } from './manager.js';

let home: string;
let store: Store;
let tasks: TaskManager;

// The shape Nemotron Cascade authored on craftbook-author-params (2026-12-25):
// `region` declared, `workPath` used in a gate but never declared.
const rollup = (paramSchema: Craftbook['paramSchema']): Craftbook => ({
  id: 'regional-rollup',
  name: 'Regional rollup',
  paramSchema,
  steps: [
    {
      id: 'compute',
      name: 'Compute',
      prompt: 'Sum data/{{region}}.csv into `{{workPath}}/numbers.md`.',
      gate: {
        at: 'completion',
        checks: [{ kind: 'minBytes', file: '{{workPath}}/numbers.md', bytes: 120, artifact: true }],
      },
    },
  ],
  entryStepId: 'compute',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
});

const regionOnly: Craftbook['paramSchema'] = {
  type: 'object',
  properties: { region: { type: 'string', default: 'north' } },
};

function useBook(book: Craftbook): void {
  tasks.setCraftbookResolver({
    resolve: async () => ({ craftbook: book, sourceId: 'local', version: '1.0.0' }),
  });
}

function gateFile(task: { craftbook: { steps: unknown[] } }): unknown {
  const step = task.craftbook.steps[0] as { gate?: { checks?: Array<{ file?: string }> } };
  return step.gate?.checks?.[0]?.file;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-task-workpath-'));
  const history = new HistoryManager(home);
  store = new Store({ home, history });
  await store.ensureLayout();
  await store.createProject({ name: 'Website' });
  tasks = new TaskManager(store, history);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('TaskManager.create — an undeclared workPath', () => {
  it('resolves to the task folder in prompts and gates, without becoming a launch param', async () => {
    useBook(rollup(regionOnly));
    const task = await tasks.create('website', {
      title: 'South rollup',
      assignee: { kind: 'user' },
      craftbookId: 'regional-rollup',
      craftbookParams: { region: 'south' },
    });

    expect(gateFile(task)).toBe(`tasks/${task.num}/numbers.md`);
    expect(task.craftbook.steps[0]?.prompt).toBe(
      `Sum data/south.csv into \`tasks/${task.num}/numbers.md\`.`,
    );
    expect(task.craftbookParams?.workPath).toBeUndefined();
  });

  it('keeps a workPath the launch supplies', async () => {
    useBook(
      rollup({
        type: 'object',
        properties: { region: { type: 'string' }, workPath: { type: 'string' } },
      }),
    );
    const task = await tasks.create('website', {
      title: 'South rollup',
      assignee: { kind: 'user' },
      craftbookId: 'regional-rollup',
      craftbookParams: { region: 'south', workPath: 'reports/south' },
    });

    expect(gateFile(task)).toBe('reports/south/numbers.md');
  });
});
