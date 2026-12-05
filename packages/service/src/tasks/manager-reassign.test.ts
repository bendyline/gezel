import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Question, Task, TaskCraftbookStep } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { HistoryManager } from '../history/manager.js';
import { questionPassIsOver } from './finished-pass-questions.js';
import { TaskManager, stepOwnerGezelId } from './manager.js';

/**
 * Reassigning a task moves the work it holds. On 2026-12-04 a Meester
 * reassigned a deck from Daouda to Agathe; the outline step kept Daouda (its
 * role had resolved to him), nobody started Agathe on it, and Daouda's
 * question to the person still held the task.
 */

let home: string;
let store: Store;
let tasks: TaskManager;
let handed: Array<{ task: Task; newStep: TaskCraftbookStep; from?: string; kind?: string }>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-reassign-'));
  const history = new HistoryManager(home);
  store = new Store({ home, history });
  await store.ensureLayout();
  await store.createProject({ name: 'Website' });
  for (const [name, role] of [
    ['Daouda', 'Planner'],
    ['Agathe', 'Researcher'],
    ['Jessica', 'Designer'],
  ] as const) {
    await store.createGezel({ name, role });
  }
  tasks = new TaskManager(store, history);
  handed = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function deck(): Promise<Task> {
  const task = await tasks.create('website', {
    title: 'Research deck',
    description: 'Outline, design and build a research deck about early jet fighters.',
    assignee: { kind: 'gezel', gezelId: 'daouda' },
    steps: [
      { name: 'Outline the deck', suggestedGezelId: 'daouda' },
      { name: 'Design the slides', suggestedGezelId: 'jessica' },
    ],
  });
  tasks.setStepActivatedHook(async ({ task: t, newStep, completedStep, kind }) => {
    handed.push({
      task: t,
      newStep,
      ...(stepOwnerGezelId(t, completedStep) ? { from: stepOwnerGezelId(t, completedStep) } : {}),
      ...(kind ? { kind } : {}),
    });
  });
  return task;
}

const agathe = { kind: 'gezel', gezelId: 'agathe' } as const;

describe('reassigning a running task', () => {
  it('moves the active step to the new owner and starts it again with them', async () => {
    const before = await deck();
    const outlineBefore = before.craftbook.steps[0]!;
    // Asked during the current pass.
    const question = {
      stepId: outlineBefore.id,
      createdAt: outlineBefore.lastActivatedAt!,
    } as Pick<Question, 'stepId' | 'createdAt'>;
    expect(questionPassIsOver(question, before, null)).toBe(false);
    // The new activation must be a later instant than the old one.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const after = await tasks.update('website', before.num, { assignee: agathe });

    const [outline, design] = after.craftbook.steps;
    expect(outline?.assignee).toEqual(agathe);
    expect(outline?.suggestedGezelId).toBeUndefined();
    expect(outline!.lastActivatedAt! > outlineBefore.lastActivatedAt!).toBe(true);
    // A stepwise task's later steps keep their own roles.
    expect(design?.suggestedGezelId).toBe('jessica');
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({
      newStep: { id: outline!.id },
      from: 'daouda',
      kind: 'redispatch',
    });
    expect(stepOwnerGezelId(handed[0]!.task, handed[0]!.newStep)).toBe('agathe');
    // Daouda's open question belongs to a pass that is over, so the
    // activation hook withdraws it.
    expect(questionPassIsOver(question, after, null)).toBe(true);
  });

  it('moves a paused task’s step and leaves the start to its resume', async () => {
    const before = await deck();
    await tasks.setStatus('website', before.num, 'paused');
    const after = await tasks.update('website', before.num, { assignee: agathe });
    expect(after.craftbook.steps[0]?.assignee).toEqual(agathe);
    expect(handed).toHaveLength(0);
  });

  it('starts nothing when the step already belongs to the new owner', async () => {
    const before = await deck();
    const after = await tasks.update('website', before.num, {
      assignee: { kind: 'gezel', gezelId: 'daouda' },
    });
    expect(after.craftbook.steps[0]?.lastActivatedAt).toBe(
      before.craftbook.steps[0]?.lastActivatedAt,
    );
    expect(handed).toHaveLength(0);
  });
});
