import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RunningService, startService } from '../service.js';

// Deterministic, dependency-free embeddings so the memory manager doesn't
// pull a real model (mirrors fanout.integration.test.ts).
vi.mock('@bendyline/gezel-inference/internal/memory/embeddings', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@bendyline/gezel-inference/internal/memory/embeddings')>();
  const vectorFor = (text: string): number[] => {
    const vector = new Array<number>(16).fill(0);
    for (let i = 0; i < text.length; i++) vector[i % vector.length]! += text.charCodeAt(i) / 255;
    const magnitude = Math.hypot(...vector) || 1;
    return vector.map((v) => v / magnitude);
  };
  class EmbeddingsDisabledError extends Error {
    readonly code = 'EMBEDDINGS_DISABLED';
  }
  return {
    ...original,
    EmbeddingsDisabledError,
    embeddingsDisabledReason: () => null,
    embed: async (t: string) => vectorFor(t),
    embedQuery: async (t: string) => vectorFor(t),
    embedBatch: async (ts: string[]) => ts.map(vectorFor),
    warmEmbeddings: async () => {},
  };
});

let svc: RunningService;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  const home = await mkdtemp(join(tmpdir(), 'gezel-stepwise-fanout-'));
  svc = await startService({ home });
  await svc.context.store.writeConfig({ generalistMode: 'off' });
}, 30_000);

afterAll(async () => {
  await svc.context.chat.drainBackground().catch(() => {});
  await svc.stop();
  await rm(svc.context.home, { recursive: true, force: true }).catch(() => {});
  delete process.env.GEZEL_MOCK_PROVIDER;
}, 30_000);

/**
 * A create-time fanout host the way the eval harness and an ad-hoc
 * `create_task` build one: a task-level assignee, plain steps with no
 * binding of their own. In stepwise mode nothing pins the steps, so the
 * barrier release used to resolve no owner and drop the host's turn on the
 * floor; the host then sat idle until the stall sweep messaged it eight
 * minutes later (every stepwise fanout cell of the 2026-09 campaign).
 */
describe('create-time fanout under stepwise mode', () => {
  it('re-dispatches the host to its task-level assignee when the last child settles', async () => {
    const { store, tasks, chat, taskRunner } = svc.context;
    const project = await store.createProject({ name: 'Tally Office' });
    const worker = await store.createGezel({ name: 'Tally Clerk', role: 'Researcher' });

    const task = await tasks.create(project.id, {
      title: 'Sum the shards',
      description: 'Fan out one child per shard, then merge the results.',
      assignee: { kind: 'gezel', gezelId: worker.id },
      createdBy: { kind: 'user' },
      steps: [
        {
          id: 'merge',
          name: 'Merge the tally',
          prompt: 'Read every results file and write tally.json, then call advance_task_step.',
          terminal: true,
        },
      ],
      entryStepId: 'merge',
      spawnsSteps: [
        {
          id: 'sum',
          name: 'Sum shard {{shard}}',
          prompt: 'Compute the shard total and write results/{{shard}}.json.',
          terminal: true,
        },
      ],
      fanout: {
        count: 2,
        variations: [
          { title: 'Sum shard 1', context: { shard: '1' } },
          { title: 'Sum shard 2', context: { shard: '2' } },
        ],
      },
    } as never);
    expect(task.executionMode).toBe('stepwise');
    const merge = task.craftbook.steps.find((s) => s.id === 'merge')!;
    // The condition under test: the step itself names nobody.
    expect(merge.assignee).toBeUndefined();
    expect(merge.suggestedGezelId).toBeUndefined();

    const children = await tasks.listChildren(task.ref);
    expect(children).toHaveLength(2);
    const redispatch = vi.spyOn(tasks, 'redispatchActiveStep');
    for (const child of children) {
      const settled = await tasks.setStatus(project.id, child.num, 'complete');
      expect(settled.status, `child ${child.ref}`).toBe('complete');
    }
    // A spawn host's setup runs again once its parts are back: the release
    // once passed `spawnsCraftbook === true`, never true for the template
    // object it holds, and a review's merge never re-ran (2026-11-29).
    expect(redispatch).toHaveBeenCalledWith(
      project.id,
      task.num,
      expect.stringContaining('last fanout child'),
      { rerunOnEnter: true },
    );
    redispatch.mockRestore();
    // The last settle released the barrier: the host's own step is queued
    // for its assignee instead of waiting for the stall sweep.
    expect(taskRunner.hasHandoffFor(task.ref, 'merge')).toBe(true);

    await taskRunner.tick();
    await chat.drainBackground();
    await vi.waitFor(
      async () => {
        const hostSessions = (await store.listSessions({ projectId: project.id })).filter(
          (s) => s.taskRef === task.ref,
        );
        expect(hostSessions.length).toBeGreaterThan(0);
        expect(hostSessions[0]!.gezelId).toBe(worker.id);
        const record = await store.getSession(worker.id, hostSessions[0]!.id);
        expect(record?.messages.some((m) => m.role === 'user')).toBe(true);
      },
      { timeout: 20_000, interval: 250 },
    );
  }, 60_000);
});

it('ordinary batch children settle without scanning siblings or redispatching their owner', async () => {
  const { store, tasks } = svc.context;
  const project = await store.createProject({ name: 'Media batch throughput' });
  const parent = await tasks.create(project.id, {
    title: 'CLI-owned media batch',
    description: 'The CLI dispatches and reconciles children itself.',
    assignee: { kind: 'user' },
    createdBy: { kind: 'user' },
    steps: [{ id: 'batch', name: 'Batch', prompt: 'Await the CLI.', terminal: true }],
    entryStepId: 'batch',
  });
  const child = await tasks.create(project.id, {
    title: 'Inspect one image',
    description: 'One media stage in an ordinary task hierarchy.',
    assignee: { kind: 'user' },
    createdBy: { kind: 'user' },
    parentTaskRef: parent.ref,
    steps: [{ id: 'review', name: 'Review', prompt: 'Inspect the image.', terminal: true }],
    entryStepId: 'review',
  });
  const children = vi.spyOn(tasks, 'listChildren');
  const redispatch = vi.spyOn(tasks, 'redispatchActiveStep');
  try {
    const completed = await tasks.completeStep(project.id, child.num, 'review');
    expect(completed.status).toBe('complete');
    expect(children).not.toHaveBeenCalled();
    expect(redispatch).not.toHaveBeenCalled();
    expect((await tasks.getByRef(parent.ref))?.status).toBe('active');
  } finally {
    children.mockRestore();
    redispatch.mockRestore();
  }
}, 30_000);

// 1.26299.99 woke only spawn hosts, so a step that made subtasks with
// create_task waited for the stuck-step sweep, eight minutes and a "stuck"
// nudge later.
it('wakes the step that made subtasks once the last of them settles', async () => {
  const { store, tasks } = svc.context;
  const project = await store.createProject({ name: 'Subtask wake' });
  const lead = await store.createGezel({ name: 'Wake Lead', role: 'Developer' });
  const parent = await tasks.create(project.id, {
    title: 'Plan and split the work',
    description: 'The lead splits the work into subtasks and merges their results.',
    assignee: { kind: 'gezel', gezelId: lead.id },
    createdBy: { kind: 'user' },
    steps: [{ id: 'merge', name: 'Merge', prompt: 'Merge the subtask results.', terminal: true }],
    entryStepId: 'merge',
  });
  const subtask = (title: string) =>
    tasks.create(project.id, {
      title,
      description: 'One part of the lead plan, made with create_task.',
      assignee: { kind: 'user' },
      createdBy: { kind: 'gezel', gezelId: lead.id },
      parentTaskRef: parent.ref,
      steps: [{ id: 'do', name: 'Do', prompt: 'Do the part.', terminal: true }],
      entryStepId: 'do',
    });
  const first = await subtask('First part');
  const second = await subtask('Second part');
  const redispatch = vi.spyOn(tasks, 'redispatchActiveStep');
  try {
    await tasks.completeStep(project.id, first.num, 'do');
    expect(redispatch).not.toHaveBeenCalled();
    await tasks.completeStep(project.id, second.num, 'do');
    expect(redispatch).toHaveBeenCalledWith(
      project.id,
      parent.num,
      expect.stringContaining(`last subtask ${second.ref} settled`),
      { rerunOnEnter: false },
    );
  } finally {
    redispatch.mockRestore();
  }
}, 30_000);
