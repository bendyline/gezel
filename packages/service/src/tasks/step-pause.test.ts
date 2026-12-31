import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { TaskManager } from './manager.js';
import { pauseTaskAfterFailedHandoff, pauseTaskStoppedByUser } from './step-pause.js';

let home: string;
let store: Store;
let tasks: TaskManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-step-pause-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createProject({ name: 'p1' });
  tasks = new TaskManager(store);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function reviewTask() {
  const task = await tasks.create('p1', {
    title: 'Review the patch',
    assignee: { kind: 'gezel', gezelId: 'worker' },
    steps: [
      { id: 'review', name: 'Review', prompt: 'Review the patch.' },
      { id: 'report', name: 'Report', prompt: 'Report back.' },
    ],
    createdBy: { kind: 'user' },
  });
  return { projectId: 'p1', num: task.num, taskRef: task.ref };
}

describe('pauseTaskAfterFailedHandoff', () => {
  it('says what the person has to do, and nothing about retries, when only they can fix it', async () => {
    const ref = await reviewTask();
    await pauseTaskAfterFailedHandoff(
      tasks,
      {
        ...ref,
        stepId: 'review',
        detail: 'Your OpenRouter credit has run out. Buy more on OpenRouter.',
        needsPerson: true,
      },
      () => false,
    );
    expect((await store.readTask('p1', ref.num))?.status).toBe('paused');
    const note = (await tasks.listNotes('p1', ref.num)).at(-1)?.text ?? '';
    expect(note).toContain('Paused: this needs you');
    expect(note).toContain('Your OpenRouter credit has run out');
    expect(note).not.toMatch(/retries|Handoff failed/);
  });
});

describe('pauseTaskStoppedByUser', () => {
  it('pauses the task whose running step the person stopped, and says so in its notes', async () => {
    const ref = await reviewTask();
    expect(await pauseTaskStoppedByUser(tasks, { ...ref, stepId: 'review' })).toBe(true);
    const after = await store.readTask('p1', ref.num);
    expect(after?.status).toBe('paused');
    const notes = await tasks.listNotes('p1', ref.num);
    expect(notes.at(-1)?.text).toContain('You stopped step `review`');
    expect(notes.at(-1)?.author).toEqual({ kind: 'workflow' });
  });

  it('leaves the task alone when the stopped session was on another step', async () => {
    const ref = await reviewTask();
    expect(await pauseTaskStoppedByUser(tasks, { ...ref, stepId: 'report' })).toBe(false);
    expect((await store.readTask('p1', ref.num))?.status).toBe('active');
  });

  it('does not touch a task that is no longer active', async () => {
    const ref = await reviewTask();
    await tasks.setStatus('p1', ref.num, 'canceled');
    expect(await pauseTaskStoppedByUser(tasks, { ...ref, stepId: 'review' })).toBe(false);
    expect((await store.readTask('p1', ref.num))?.status).toBe('canceled');
  });
});

describe('pauseTaskAfterFailedHandoff', () => {
  it('pauses for help when a handoff really failed', async () => {
    const ref = await reviewTask();
    await pauseTaskAfterFailedHandoff(
      tasks,
      { ...ref, stepId: 'review', detail: 'third abort' },
      () => false,
    );
    expect((await store.readTask('p1', ref.num))?.status).toBe('paused');
    const notes = await tasks.listNotes('p1', ref.num);
    expect(notes.at(-1)?.text).toContain('Handoff failed');
  });

  // default/2, 2026-11-09: the note the pause card points to quoted the pool.
  it('says in plain words that the step never started when the engine refused it', async () => {
    const ref = await reviewTask();
    await pauseTaskAfterFailedHandoff(
      tasks,
      {
        ...ref,
        stepId: 'review',
        detail:
          'Not enough graphics memory to load qwen3.5-9b-q4 (about 6.3 GB on the card). The graphics card has 2.2 GB free of 31.9 GB.',
      },
      () => false,
    );
    expect((await store.readTask('p1', ref.num))?.status).toBe('paused');
    const text = (await tasks.listNotes('p1', ref.num)).at(-1)?.text ?? '';
    expect(text).toContain('never started');
    expect(text).not.toMatch(/qwen|GB|graphics|handoff/i);
  });

  it('never pauses while the service is stopping, so the task rehydrates on the next boot', async () => {
    const ref = await reviewTask();
    await pauseTaskAfterFailedHandoff(
      tasks,
      { ...ref, stepId: 'review', detail: 'service shutting down' },
      () => true,
    );
    expect((await store.readTask('p1', ref.num))?.status).toBe('active');
    expect(await tasks.listNotes('p1', ref.num)).toHaveLength(0);
  });
});
