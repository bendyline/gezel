import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_RESTART_RESUMES, type Task, type TaskCraftbookStep } from '@bendyline/gezel';
import { ProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import type { ProviderName } from '@bendyline/gezel-inference/internal/providers/types';
import { MACHINE_SHARED_MARKER, projectTaskFile } from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { whileFileWontOpen } from '../test-support/file-wont-open.js';
import { FakeDispatcher, fixtureCraftbook } from '../test-support/task-runner-fakes.js';
import { TaskManager } from './manager.js';
import type { QuotaReserveHold } from './night-quota-gate.js';
import { retryPausedTask } from './retry.js';
import { TaskRunner } from './runner.js';

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-runner-test-'));
  store = new Store({ home });
  await store.ensureLayout();
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('TaskRunner — dispatch + FIFO', () => {
  it('pauses the task for help when a dispatch fails permanently', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't1',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          createdAt: now,
        },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // The dispatcher rejecting stands for `startHandoffSession` having spent
    // its own bounded retries (three sends, each a repeat-loop abort).
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]), async () => {
      throw new Error('[Mac AI] aborting — `write_task_note` was called 5 times this turn');
    });
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const pauseAfterFailedDispatch = vi.fn(async () => {});
    const runner = new TaskRunner({ store, dispatcher, pauseAfterFailedDispatch });

    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.wake();

    expect(pauseAfterFailedDispatch).toHaveBeenCalledTimes(1);
    expect(pauseAfterFailedDispatch).toHaveBeenCalledWith({
      projectId: 'p1',
      num: 1,
      stepId: 'plan',
      taskRef: 'p1/1',
      detail: expect.stringContaining('write_task_note'),
    });
  });

  it('preserves a handoff enqueued while a serialized tick is in flight', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    for (const num of [1, 2]) {
      await store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `t${num}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          {
            id: 'plan',
            name: 'plan',
            assignee: { kind: 'gezel', gezelId: 'bea' },
            createdAt: now,
          },
        ]),
        activeStepId: 'plan',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }

    let markDispatchStarted!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      markDispatchStarted = resolve;
    });
    let releaseDispatch!: () => void;
    const dispatchGate = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]), async () => {
      markDispatchStarted();
      await dispatchGate;
    });
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });

    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    const tick = runner.wake();
    await dispatchStarted;

    // This mirrors an entry handoff arriving just after the interval tick's
    // snapshot. It must survive that pass and retain FIFO position.
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    releaseDispatch();
    await tick;

    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1']);
    expect(runner.workSnapshot().queuedTaskRefs).toEqual(['p1/2']);

    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1', 'p1/2']);
  });

  it('deduplicates the same task activation before and after dispatch', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const activatedAt = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          lastActivatedAt: activatedAt,
          createdAt: activatedAt,
        },
      ]),
      activeStepId: 'plan',
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' },
    });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    const handoff = {
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: activatedAt,
    };

    runner.enqueueHandoff(handoff);
    runner.enqueueHandoff(handoff);
    expect(runner.snapshot().pendingCount).toBe(1);
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    runner.enqueueHandoff(handoff);
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('keeps a retry that arrives behind a queued restart-resume of the same activation', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const activatedAt = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          lastActivatedAt: activatedAt,
          createdAt: activatedAt,
        },
      ]),
      activeStepId: 'plan',
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' },
    });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    const activation = {
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: activatedAt,
    };

    runner.enqueueHandoff({ ...activation, resumeExisting: true });
    runner.enqueueHandoff({ ...activation, kind: 'retry' });
    // A later reconciliation must not demote it back.
    runner.enqueueHandoff({ ...activation, resumeExisting: true });
    expect(runner.snapshot().pendingCount).toBe(1);
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.dispatches[0]).toMatchObject({ kind: 'retry' });
    // This retry released its model route, so it starts a fresh session.
    expect(dispatcher.dispatches[0]).not.toHaveProperty('resumeExisting');
  });

  it('dispatches each enqueued handoff on tick', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      roleBasedNameOnlyMode: true,
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher, tickIntervalMs: 1000 });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.dispatches[0]?.taskRef).toBe('p1/1');
    expect(dispatcher.dispatches[0]?.lane).toBe('background');
    expect(dispatcher.dispatches[0]?.roleBasedNameOnlyMode).toBe(true);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('prepares an unmarked onEnter step before dispatch', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          onEnter: { name: 'prepare', scope: 'standard' },
          lastActivatedAt: now,
          createdAt: now,
        },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const events: string[] = [];
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]), async () => {
      events.push('dispatch');
    });
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const prepareActiveStep = vi.fn(async () => {
      events.push('setup');
      const current = (await store.readTask('p1', 1))!;
      const prepared = {
        ...current,
        craftbook: {
          ...current.craftbook,
          steps: current.craftbook.steps.map((step) =>
            step.id === 'plan' ? { ...step, onEnterCompletedAt: now } : step,
          ),
        },
      };
      await store.writeTask(prepared);
      return { status: 'ready' as const, task: prepared };
    });
    const runner = new TaskRunner({ store, dispatcher, prepareActiveStep });

    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(events).toEqual(['setup', 'dispatch']);
    expect(prepareActiveStep).toHaveBeenCalledWith('p1', 1);
    expect(dispatcher.dispatches).toHaveLength(1);
  });

  it('holds off when the provider queue is saturated', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'ollama']]));
    const queue = new ProviderQueue({ concurrency: 1 });
    dispatcher.setProvider('ollama', queue);

    // Simulate the provider being busy: acquire a slot and hold it.
    const release = await queue.acquire({ lane: 'interactive' });

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);

    // Free the slot; next tick dispatches.
    release();
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
  });

  it('dispatches up to the provider cap per tick; holds the rest', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    for (let i = 1; i <= 5; i++) {
      await store.writeTask({
        projectId: 'p1',
        num: i,
        ref: `p1/${i}`,
        title: `t${i}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
        ]),
        activeStepId: 'plan',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    const queue = new ProviderQueue({ concurrency: 3 });
    dispatcher.setProvider('copilot', queue);

    const runner = new TaskRunner({ store, dispatcher });
    for (let i = 1; i <= 5; i++) {
      runner.enqueueHandoff({
        taskRef: `p1/${i}`,
        stepId: 'plan',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }
    // First tick: the runner's in-tick counter lets it dispatch up
    // to `concurrency` handoffs, then holds. `running` stays 0 in
    // this fake because we don't acquire slots on dispatch — just
    // the in-tick count gates.
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(3);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  it('keeps a provider-sized fanout cohort through every child step before opening siblings', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const steps: TaskCraftbookStep[] = [
      {
        id: 'open-batch',
        name: 'open batch',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        createdAt: now,
      },
      {
        id: 'review-batch',
        name: 'review batch',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        createdAt: now,
      },
    ];
    for (let num = 1; num <= 5; num++) {
      await store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        parentTaskRef: 'p1/99',
        title: `batch ${num}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook(steps.map((step) => ({ ...step }))),
        activeStepId: 'open-batch',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider(
      'copilot',
      new ProviderQueue({ concurrency: 3, backgroundConcurrency: 3 }),
    );
    const runner = new TaskRunner({ store, dispatcher });
    for (let num = 1; num <= 5; num++) {
      runner.enqueueHandoff({
        taskRef: `p1/${num}`,
        stepId: 'open-batch',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }

    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual([
      'p1/1',
      'p1/2',
      'p1/3',
    ]);

    dispatcher.activeSessionIds.clear();
    for (let num = 1; num <= 3; num++) {
      const task = (await store.readTask('p1', num))!;
      await store.writeTask({ ...task, activeStepId: 'review-batch', updatedAt: now });
      runner.enqueueHandoff({
        taskRef: task.ref,
        stepId: 'review-batch',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }

    await runner.tick();
    expect(
      dispatcher.dispatches.slice(3).map((dispatch) => `${dispatch.taskRef}:${dispatch.stepId}`),
    ).toEqual(['p1/1:review-batch', 'p1/2:review-batch', 'p1/3:review-batch']);

    dispatcher.activeSessionIds.clear();
    for (let num = 1; num <= 3; num++) {
      const task = (await store.readTask('p1', num))!;
      await store.writeTask({ ...task, status: 'complete', updatedAt: now });
    }
    await runner.tick();
    expect(dispatcher.dispatches.slice(6).map((dispatch) => dispatch.taskRef)).toEqual([
      'p1/4',
      'p1/5',
    ]);
  });

  it.each(['copilot', 'llama-cpp', 'mlx', 'ds4'] as const)(
    'paces a cold %s fanout without loading an unrelated native model',
    async (providerName) => {
      await store.createProject({ name: 'p1' });
      await store.createGezel({ name: 'Bea' });
      const now = new Date().toISOString();
      for (let num = 1; num <= 21; num++) {
        await store.writeTask({
          projectId: 'p1',
          num,
          ref: `p1/${num}`,
          title: `PR batch ${num}`,
          status: 'active',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          craftbook: fixtureCraftbook([
            {
              id: 'review',
              name: 'review',
              assignee: { kind: 'gezel', gezelId: 'bea' },
              createdAt: now,
            },
          ]),
          activeStepId: 'review',
          createdAt: now,
          updatedAt: now,
          createdBy: { kind: 'user' },
        });
      }

      const dispatcher = new FakeDispatcher(new Map([['bea', providerName]]));
      const initialize = vi.fn(async (name: ProviderName) => {
        dispatcher.setProvider(name, new ProviderQueue({ concurrency: 1 }));
        return dispatcher.getProvider(name)!;
      });
      dispatcher.ensureProvider = initialize;
      const runner = new TaskRunner({ store, dispatcher });
      await runner.rehydrateFromStore({ projectId: 'p1' });
      await runner.tick();

      expect(initialize).toHaveBeenCalledTimes(providerName === 'copilot' ? 1 : 0);
      expect(dispatcher.dispatches).toHaveLength(1);
      expect(dispatcher.dispatches[0]?.resumeExisting).toBe(true);
      expect(runner.snapshot().pendingCount).toBe(20);
      if (providerName !== 'copilot') {
        await runner.tick();
        expect(dispatcher.dispatches).toHaveLength(1);
        dispatcher.activeSessionIds.clear();
        await runner.tick();
        expect(dispatcher.dispatches).toHaveLength(2);
        expect(initialize).not.toHaveBeenCalled();
      }
    },
  );

  it('admits pooled local handoffs up to the live background engine capacity', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    for (let num = 1; num <= 5; num++) {
      await store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `PR batch ${num}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          {
            id: 'review',
            name: 'review',
            assignee: { kind: 'gezel', gezelId: 'bea' },
            createdAt: now,
          },
        ]),
        activeStepId: 'review',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }

    const dispatcher = new FakeDispatcher(new Map([['bea', 'mlx']]));
    dispatcher.ensureProvider = async () => {
      throw new Error('pooled local admission must not initialize a singleton provider');
    };
    dispatcher.getPooledProviderQueueSummary = () => ({
      running: 0,
      runningBackground: 0,
      queuedInteractive: 0,
      queuedBackground: 0,
      backgroundConcurrency: 3,
      maxConcurrency: 4,
      active: [],
      pending: [],
    });
    const runner = new TaskRunner({ store, dispatcher });
    await runner.rehydrateFromStore({ projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(3);
    expect(runner.snapshot().pendingCount).toBe(2);

    // The provider queue has not reflected these fire-and-forget sends yet.
    // activeDispatches must reserve their slots across ticks so the runner
    // cannot overshoot the declared cap during that race window.
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(3);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  async function seedReviewBatches(count: number, parentRef?: string): Promise<void> {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    for (let num = 1; num <= count; num++) {
      await store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `PR batch ${num}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        ...(parentRef ? { parentTaskRef: parentRef } : {}),
        craftbook: fixtureCraftbook([
          {
            id: 'review',
            name: 'review',
            assignee: { kind: 'gezel', gezelId: 'bea' },
            createdAt: now,
          },
        ]),
        activeStepId: 'review',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }
  }

  // Pool-routed engines have no singleton provider; production supplies
  // `ensureProvider`, and the runner reads capacity from the pool summary.
  function pooledMlxDispatcher(): FakeDispatcher {
    const dispatcher = new FakeDispatcher(new Map([['bea', 'mlx']]));
    dispatcher.ensureProvider = async () => {
      throw new Error('pooled local admission must not initialize a singleton provider');
    };
    return dispatcher;
  }

  const pooledMlx = (taskConcurrency?: number) => () => ({
    running: 0,
    runningBackground: 0,
    queuedInteractive: 0,
    queuedBackground: 0,
    backgroundConcurrency: 2,
    maxConcurrency: 3,
    ...(taskConcurrency !== undefined ? { taskConcurrency } : {}),
    active: [],
    pending: [],
  });

  it('holds one task session open on an engine that serves them one at a time', async () => {
    await seedReviewBatches(4);
    const dispatcher = pooledMlxDispatcher();
    dispatcher.getPooledProviderQueueSummary = pooledMlx(1);
    const runner = new TaskRunner({ store, dispatcher });
    await runner.rehydrateFromStore({ projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(3);

    // Still mid-turn: the second shard waits, however many ticks pass.
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    // The first session finished its turn, so the next one is admitted.
    dispatcher.activeSessionIds.clear();
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(2);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  it("does not hold a task's next step behind its own closing session", async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const step = (id: string): TaskCraftbookStep => ({
      id,
      name: id,
      assignee: { kind: 'gezel', gezelId: 'bea' },
      createdAt: now,
    });
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 'two steps',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([step('open-batch'), step('review-batch')]),
      activeStepId: 'open-batch',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    const dispatcher = pooledMlxDispatcher();
    dispatcher.getPooledProviderQueueSummary = pooledMlx(1);
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'open-batch',
      gezelId: 'bea',
      projectId: 'p1',
    });
    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.stepId)).toEqual(['open-batch']);

    // The step advanced while its turn is still streaming its closing words.
    const task = (await store.readTask('p1', 1))!;
    await store.writeTask({ ...task, activeStepId: 'review-batch', updatedAt: now });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'review-batch',
      gezelId: 'bea',
      projectId: 'p1',
    });
    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      'open-batch',
      'review-batch',
    ]);
  });

  it('keeps the background width when the engine declares no task width', async () => {
    await seedReviewBatches(4);
    const dispatcher = pooledMlxDispatcher();
    dispatcher.getPooledProviderQueueSummary = pooledMlx();
    const runner = new TaskRunner({ store, dispatcher });
    await runner.rehydrateFromStore({ projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(2);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  // Read as deleted, a task whose file another program had open lost its
  // queued step for good, or had the turn it was in the middle of canceled.
  it('keeps the queued step and the running turn of a task whose file would not open', async () => {
    await seedReviewBatches(1);
    const file = projectTaskFile(home, 'p1', 1);
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'review', gezelId: 'bea', projectId: 'p1' });

    await whileFileWontOpen(file, () => runner.tick());
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    await whileFileWontOpen(file, () => runner.tick());
    expect(dispatcher.cancelledSessionIds).toEqual([]);
  });

  it('still counts a fanout sibling whose task file would not open', async () => {
    await seedReviewBatches(2, 'p1/99');
    const dispatcher = pooledMlxDispatcher();
    dispatcher.getPooledProviderQueueSummary = pooledMlx(1);
    const runner = new TaskRunner({ store, dispatcher });
    for (const num of [1, 2]) {
      runner.enqueueHandoff({
        taskRef: `p1/${num}`,
        stepId: 'review',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }
    await runner.tick();
    dispatcher.activeSessionIds.clear();
    await whileFileWontOpen(projectTaskFile(home, 'p1', 1), () => runner.tick());
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1']);
  });

  it('admits one fanout child at a time across its steps on a one-at-a-time engine', async () => {
    await seedReviewBatches(3, 'p1/99');
    const dispatcher = pooledMlxDispatcher();
    dispatcher.getPooledProviderQueueSummary = pooledMlx(1);
    const runner = new TaskRunner({ store, dispatcher });
    for (let num = 1; num <= 3; num++) {
      runner.enqueueHandoff({
        taskRef: `p1/${num}`,
        stepId: 'review',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }
    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1']);

    // Between two of its turns the admitted child holds no session, yet its
    // siblings stay out: the cohort window, not the session count, holds them.
    dispatcher.activeSessionIds.clear();
    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1']);

    const child = (await store.readTask('p1', 1))!;
    await store.writeTask({ ...child, status: 'complete' });
    await runner.tick();
    expect(dispatcher.dispatches.map((dispatch) => dispatch.taskRef)).toEqual(['p1/1', 'p1/2']);
  });

  it('applies a singleton provider task width from its batch capability', async () => {
    await seedReviewBatches(3);
    const dispatcher = new FakeDispatcher(new Map([['bea', 'mlx']]));
    dispatcher.setProvider('mlx', new ProviderQueue({ concurrency: 4, backgroundConcurrency: 2 }));
    const provider = dispatcher.providers.get('mlx')!;
    dispatcher.providers.set('mlx', {
      ...provider,
      batch: { maxConcurrency: 3, taskConcurrency: 1 },
    });
    const runner = new TaskRunner({ store, dispatcher });
    await runner.rehydrateFromStore({ projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  it('holds restored work at the background cap and preserves foreground headroom', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    for (let i = 1; i <= 5; i++) {
      await store.writeTask({
        projectId: 'p1',
        num: i,
        ref: `p1/${i}`,
        title: `t${i}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
        ]),
        activeStepId: 'plan',
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    }

    const dispatcher = new FakeDispatcher(new Map([['bea', 'mlx']]));
    dispatcher.setProvider('mlx', new ProviderQueue({ concurrency: 4, backgroundConcurrency: 3 }));
    const runner = new TaskRunner({ store, dispatcher });
    for (let i = 1; i <= 5; i++) {
      runner.enqueueHandoff({
        taskRef: `p1/${i}`,
        stepId: 'plan',
        gezelId: 'bea',
        projectId: 'p1',
      });
    }

    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(3);
    expect(dispatcher.dispatches.every((dispatch) => dispatch.lane === 'background')).toBe(true);
    expect(runner.snapshot().pendingCount).toBe(2);
  });

  it('eventually drains when the queue reports slots opening up', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'ollama']]));
    const queue = new ProviderQueue({ concurrency: 1 });
    dispatcher.setProvider('ollama', queue);
    // External acquire simulates another gezel mid-turn.
    const release = await queue.acquire({ lane: 'interactive' });

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);

    release();
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(0);
  });
});

describe('TaskRunner — cancellation via task status', () => {
  it('drops and cancels child work from the parent effective state, then rehydrates on resume', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const activatedAt = new Date().toISOString();
    const parent = {
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 'parent',
      status: 'paused' as const,
      assignee: { kind: 'user' as const },
      craftbook: fixtureCraftbook([{ id: 'wait', name: 'wait', createdAt: activatedAt }]),
      activeStepId: 'wait',
      cron: { expression: '* * * * *', nextTickAt: '2099-01-01T00:00:00Z' },
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' as const },
    };
    const child = {
      projectId: 'p1',
      num: 2,
      ref: 'p1/2',
      title: 'child',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'work',
          name: 'work',
          assignee: { kind: 'gezel' as const, gezelId: 'bea' },
          lastActivatedAt: activatedAt,
          createdAt: activatedAt,
        },
      ]),
      activeStepId: 'work',
      parentTaskRef: parent.ref,
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask(parent);
    await store.writeTask(child);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: child.ref,
      stepId: 'work',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: activatedAt,
    });

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(0);

    await store.writeTask({ ...parent, status: 'active' });
    const resumed = await runner.rehydrateFromStore({ projectId: 'p1' });
    expect(resumed.taskRefs).toEqual([child.ref]);
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    await store.writeTask({ ...(await store.readTask('p1', 1))!, status: 'paused' });
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual(['session-1']);
  });

  it('cancels an already-dispatched handoff when the task pauses', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const activatedAt = new Date().toISOString();
    const task = {
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel' as const, gezelId: 'bea' },
          lastActivatedAt: activatedAt,
          createdAt: activatedAt,
        },
      ]),
      activeStepId: 'plan',
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask(task);
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: activatedAt,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    await store.writeTask({ ...task, status: 'paused' });
    await runner.tick();

    expect(dispatcher.cancelledSessionIds).toEqual(['session-1']);
  });

  it('does not cancel a still-in-flight session that completed its own step', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const activatedAt = new Date().toISOString();
    const task = {
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'finish',
          name: 'finish',
          assignee: { kind: 'gezel' as const, gezelId: 'bea' },
          lastActivatedAt: activatedAt,
          createdAt: activatedAt,
        },
      ]),
      activeStepId: 'finish',
      createdAt: activatedAt,
      updatedAt: activatedAt,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask(task);
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'finish',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: activatedAt,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    // The worker's own `advance_task_step` drove the task terminal while
    // its turn is still streaming the closing words. The prune must NOT
    // cancel it — that would self-abort a healthy turn.
    await store.writeTask({ ...task, status: 'complete' });
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);

    // Once the turn finishes on its own, a later tick just retires the
    // tracking entry — still no cancel.
    dispatcher.activeSessionIds.delete('session-1');
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
  });

  it('keeps the successor handoff alive when the prior step completion is replayed', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    const tasks = new TaskManager(store);
    const task = await tasks.create('p1', {
      title: 'Duplicate advance race',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      steps: [
        { id: 'design', name: 'Design', assignee: { kind: 'gezel', gezelId: 'bea' } },
        { id: 'build', name: 'Build', assignee: { kind: 'gezel', gezelId: 'bea' } },
      ] as never,
    });

    const advanced = await tasks.completeStep('p1', task.num, 'design');
    const originalActivation = advanced.craftbook.steps.find(
      (step) => step.id === 'build',
    )?.lastActivatedAt;
    expect(originalActivation).toBeTruthy();

    runner.enqueueHandoff({
      taskRef: task.ref,
      stepId: 'build',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: originalActivation!,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    // This is the exact debug-bundle race: the previous worker emits its
    // successful advance call again after the successor has already started.
    const replayed = await tasks.completeStep('p1', task.num, 'design');
    expect(replayed.craftbook.steps.find((step) => step.id === 'build')?.lastActivatedAt).toBe(
      originalActivation,
    );

    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);
  });

  it('does not cancel a model-owned same-step gate recovery after reactivation', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    const tasks = new TaskManager(store);
    let adopted = false;
    tasks.setCurrentTurnStepReactivatedHook(({ task, newStep }) => {
      const gezelId =
        newStep.assignee?.kind === 'gezel' ? newStep.assignee.gezelId : newStep.suggestedGezelId;
      if (!gezelId || !newStep.lastActivatedAt) return;
      adopted =
        runner.adoptActiveDispatchActivation({
          taskRef: task.ref,
          stepId: newStep.id,
          gezelId,
          activationAt: newStep.lastActivatedAt,
        }) || adopted;
    });
    const task = await tasks.create('p1', {
      title: 'Gate recovery',
      description: 'The current model turn repairs a rejected same-step deliverable gate.',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      steps: [
        {
          id: 'scope',
          name: 'Scope',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          gate: {
            at: 'completion',
            checks: [{ kind: 'minBytes', file: 'notes/scope.md', bytes: 120 }],
            onReject: 'scope',
          },
        },
      ] as never,
    });
    const originalActivation = task.craftbook.steps[0]?.lastActivatedAt;
    expect(originalActivation).toBeTruthy();
    if (!originalActivation) return;

    runner.enqueueHandoff({
      taskRef: task.ref,
      stepId: 'scope',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: originalActivation,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    const outcome = await tasks.completeStepChecked('p1', task.num, 'scope', undefined, {
      cause: 'model',
    });
    expect(outcome.status).toBe('held');
    expect(adopted).toBe(true);
    const reactivated = await tasks.get('p1', task.num);
    const currentActivation = reactivated?.craftbook.steps[0]?.lastActivatedAt;
    expect(currentActivation).toBeTruthy();
    expect(currentActivation).not.toBe(originalActivation);

    // This is the race from the debug bundle: the pruning tick lands after
    // the gate bumped lastActivatedAt but while the same turn is consuming
    // the rejection. It must leave the live provider call alone.
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    // Re-keying also suppresses a duplicate enqueue for the adopted
    // activation while its original session is still running.
    runner.enqueueHandoff({
      taskRef: task.ref,
      stepId: 'scope',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: currentActivation!,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);

    dispatcher.activeSessionIds.delete('session-1');
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
  });

  it('does not cancel the turn that completed a self-routing step and re-armed it', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    const tasks = new TaskManager(store);
    tasks.setCurrentTurnStepReactivatedHook(({ task, newStep }) => {
      const gezelId =
        newStep.assignee?.kind === 'gezel' ? newStep.assignee.gezelId : newStep.suggestedGezelId;
      if (!gezelId || !newStep.lastActivatedAt) return;
      runner.adoptActiveDispatchActivation({
        taskRef: task.ref,
        stepId: newStep.id,
        gezelId,
        activationAt: newStep.lastActivatedAt,
      });
    });
    // The night-shift oversight shape: one step whose `next` is its own id.
    const task = await tasks.create('p1', {
      title: 'Oversight',
      description: 'Re-arms itself after every run.',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      steps: [
        {
          id: 'oversight',
          name: 'Oversight',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          next: 'oversight',
        },
      ] as never,
    });
    const originalActivation = task.craftbook.steps[0]?.lastActivatedAt;
    expect(originalActivation).toBeTruthy();
    if (!originalActivation) return;

    runner.enqueueHandoff({
      taskRef: task.ref,
      stepId: 'oversight',
      gezelId: 'bea',
      projectId: 'p1',
      activationAt: originalActivation,
    });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    const outcome = await tasks.completeStepChecked('p1', task.num, 'oversight', undefined, {
      cause: 'model',
    });
    expect(outcome.status).toBe('advanced');
    const rearmed = await tasks.get('p1', task.num);
    expect(rearmed?.status).toBe('active');
    expect(rearmed?.activeStepId).toBe('oversight');
    expect(rearmed?.craftbook.steps[0]?.lastActivatedAt).not.toBe(originalActivation);

    // The prune sweep used to read the new activation as a superseding
    // dispatch and cancel the turn while it was still streaming its close.
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
    expect(dispatcher.isHandoffSessionActive('session-1')).toBe(true);

    dispatcher.activeSessionIds.delete('session-1');
    await runner.tick();
    expect(dispatcher.cancelledSessionIds).toEqual([]);
  });

  it('drops handoff when task is paused before dispatch', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const task = {
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          id: 'plan',
          name: 'plan',
          assignee: { kind: 'gezel' as const, gezelId: 'bea' },
          createdAt: now,
        },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask(task);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    // Flip to paused before the tick runs.
    await store.writeTask({ ...task, status: 'paused' });

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('drops handoff when the active phase has moved on', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const task = {
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', createdAt: now },
        { id: 'write', name: 'write', createdAt: now },
      ]),
      activeStepId: 'write', // already advanced
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask(task);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    // Enqueue a handoff for the OLD 'plan' phase.
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
  });
});

describe('TaskRunner — startup rehydration', () => {
  it('enqueues handoffs for active tasks with no open session', async () => {
    await store.createProject({ name: 'p1' });
    await store.createProject({ name: 'p2' });
    await store.createGezel({ name: 'Bea' });
    await store.createGezel({ name: 'Cid' });
    const now = new Date().toISOString();

    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 'bea work',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    await store.writeTask({
      projectId: 'p2',
      num: 1,
      ref: 'p2/1',
      title: 'cid work',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'cid' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', suggestedGezelId: 'cid', createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // Task-level ownership is the fallback for inline system tasks whose
    // single step does not repeat the assignee (the bundled oversight task).
    await store.writeTask({
      projectId: 'p1',
      num: 3,
      ref: 'p1/3',
      title: 'system work',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([{ id: 'plan', name: 'plan', createdAt: now }]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // A schedule host is active but inert; the scheduler spawns its children.
    await store.writeTask({
      projectId: 'p1',
      num: 4,
      ref: 'p1/4',
      title: 'scheduled host',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([{ id: 'wait', name: 'wait', createdAt: now }]),
      activeStepId: 'wait',
      cron: { expression: '* * * * *', nextTickAt: '2099-01-01T00:00:00Z' },
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // A system job whose step an older build pinned to a gezel (generalist
    // mode ran over it). Its work runs inside the service; a boot must not
    // turn the control surface into a model turn.
    await store.writeTask({
      projectId: 'p1',
      num: 5,
      ref: 'p1/5',
      title: 'system job',
      status: 'active',
      assignee: { kind: 'user' },
      origin: { kind: 'system-job', jobId: 'boekwachter-indexing' },
      craftbook: fixtureCraftbook([
        { id: 'index', name: 'index', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'index',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // A completed task — should NOT be rehydrated.
    await store.writeTask({
      projectId: 'p1',
      num: 2,
      ref: 'p1/2',
      title: 'done',
      status: 'complete',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([{ id: 'plan', name: 'plan', createdAt: now }]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(
      new Map([
        ['bea', 'copilot'],
        ['cid', 'openai'],
      ]),
    );
    const runner = new TaskRunner({ store, dispatcher });
    const bulkListing = vi.spyOn(store, 'listProjectTasks');
    const p1 = await runner.rehydrateFromStore({ projectId: 'p1' });

    expect(p1.taskRefs.sort()).toEqual(['p1/1', 'p1/3']);
    expect(p1.nightShiftTaskRefs).toEqual([]);
    expect(runner.snapshot().pendingCount).toBe(2);

    const p2 = await runner.rehydrateFromStore({ projectId: 'p2' });
    expect(p2.taskRefs).toEqual(['p2/1']);
    expect(bulkListing).not.toHaveBeenCalled();

    expect(runner.snapshot().pendingCount).toBe(3);
    expect(runner.snapshot().pendingByGezel).toEqual({ bea: 2, cid: 1 });
  });

  it("rehydrates a resumed task's own subtree without reading the rest of the project", async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const write = (num: number, parentTaskRef?: string) =>
      store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `task ${num}`,
        status: 'active',
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
        ]),
        activeStepId: 'plan',
        ...(parentTaskRef ? { parentTaskRef } : {}),
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    await write(1);
    await write(2, 'p1/1');
    await write(3, 'p1/2');
    await write(4);

    const runner = new TaskRunner({ store, dispatcher: new FakeDispatcher(new Map()) });
    // Boot lists the project once, which completes the lineage index.
    expect((await runner.rehydrateFromStore({ projectId: 'p1' })).taskRefs.sort()).toEqual([
      'p1/1',
      'p1/2',
      'p1/3',
      'p1/4',
    ]);

    const reads = vi.spyOn(store, 'readTask');
    const tree = await runner.rehydrateFromStore({ projectId: 'p1', rootTaskRef: 'p1/2' });
    expect(tree.taskRefs.sort()).toEqual(['p1/2', 'p1/3']);
    expect(reads.mock.calls.map(([, num]) => num)).not.toContain(4);

    // A child created after boot is found; one moved to another parent is not.
    await write(5, 'p1/2');
    const moved = await store.readTask('p1', 3);
    if (!moved) throw new Error('task p1/3 missing');
    await store.writeTask({ ...moved, parentTaskRef: 'p1/4' });
    const after = await runner.rehydrateFromStore({ projectId: 'p1', rootTaskRef: 'p1/2' });
    expect(after.taskRefs.sort()).toEqual(['p1/2', 'p1/5']);
  });

  it('resumes a collection root without reading its finished descendants', async () => {
    // A collection root's subtree is the whole project. Walking it read 704k
    // finished tasks, and the resume request took 14 minutes (2026-12-17).
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const write = (num: number, status: Task['status'], parentTaskRef?: string) =>
      store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `task ${num}`,
        status,
        assignee: { kind: 'gezel', gezelId: 'bea' },
        craftbook: fixtureCraftbook([
          { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
        ]),
        activeStepId: 'plan',
        ...(parentTaskRef ? { parentTaskRef } : {}),
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' },
      });
    await write(1, 'active');
    await write(2, 'complete', 'p1/1');
    await write(3, 'active', 'p1/1');
    await write(4, 'active', 'p1/3');
    await write(5, 'paused', 'p1/1');
    for (let num = 6; num <= 30; num++) await write(num, 'complete', 'p1/3');
    const runner = new TaskRunner({ store, dispatcher: new FakeDispatcher(new Map()) });
    await runner.rehydrateFromStore({ projectId: 'p1' });

    const reads = vi.spyOn(
      (store as unknown as { taskFiles: { readTask: Store['readTask'] } }).taskFiles,
      'readTask',
    );
    const tree = await runner.rehydrateFromStore({ projectId: 'p1', rootTaskRef: 'p1/1' });
    expect(tree.taskRefs).toEqual(['p1/1', 'p1/3', 'p1/4']);
    expect([...new Set(reads.mock.calls.map(([, num]) => num))].sort()).toEqual([1, 3, 4, 5]);
  });

  it('stops resuming a step that has never survived a restart, and holds it', async () => {
    // Wild-caught: one review step was resumed four times across ~50
    // minutes of restarts. Each resume re-read 48k tokens before doing any
    // new work and died again, and nothing on the path remembered the last
    // three attempts. The budget makes the loop end in a paused task with a
    // note instead of a fresh engine burn on every boot.
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: fixtureCraftbook([
        {
          id: 'review',
          name: 'review',
          assignee: { kind: 'gezel', gezelId: bea.id },
          createdAt: now,
        },
      ]),
      activeStepId: 'review',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const tasks = new TaskManager(store);
    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({
      store,
      dispatcher,
      noteRestartResume: (projectId, num, stepId) =>
        tasks.noteRestartResume(projectId, num, stepId),
    });

    for (let boot = 1; boot <= MAX_RESTART_RESUMES; boot++) {
      const res = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
      expect(res.taskRefs).toEqual(['p1/1']);
      expect(res.heldTaskRefs).toEqual([]);
    }

    const spent = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
    expect(spent.taskRefs).toEqual([]);
    expect(spent.heldTaskRefs).toEqual(['p1/1']);
    expect((await store.readTask('p1', 1))!.status).toBe('paused');
  });

  it('does not charge the restart budget for an in-process rehydration', async () => {
    // The night-shift and per-project callers re-read a RUNNING process's
    // queue. Counting those would pause a healthy task for being looked at.
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: fixtureCraftbook([
        {
          id: 'review',
          name: 'review',
          assignee: { kind: 'gezel', gezelId: bea.id },
          createdAt: now,
        },
      ]),
      activeStepId: 'review',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const tasks = new TaskManager(store);
    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({
      store,
      dispatcher,
      noteRestartResume: (projectId, num, stepId) =>
        tasks.noteRestartResume(projectId, num, stepId),
    });

    for (let pass = 0; pass < MAX_RESTART_RESUMES + 3; pass++) {
      const res = await runner.rehydrateFromStore({ projectId: 'p1' });
      expect(res.taskRefs).toEqual(['p1/1']);
    }
    const step = (await store.readTask('p1', 1))!.craftbook.steps[0]!;
    expect(step.restartResumeCount).toBeUndefined();
    expect((await store.readTask('p1', 1))!.status).toBe('active');
  });

  async function writeNightShiftTask(gezelId: string): Promise<void> {
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 'Night-shift oversight: project review',
      status: 'active',
      assignee: { kind: 'gezel', gezelId },
      craftbook: fixtureCraftbook([{ id: 'oversight', name: 'oversight', createdAt: now }]),
      activeStepId: 'oversight',
      nightShift: { enabled: true, onceADay: true },
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  it.each([
    ['the shift is off', { active: false, pending: true }],
    ['tonight’s run already happened', { active: true, pending: false }],
  ])('does not charge a night-shift step the gate will hold when %s', async (_label, gate) => {
    // The Meester's oversight task stays active all day waiting for the
    // shift. Charging every daytime launch paused it on the fourth one and
    // asked the user for help with a task that had never run.
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    await writeNightShiftTask(bea.id);

    const tasks = new TaskManager(store);
    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => gate.active,
      isNightShiftPending: () => gate.pending,
      noteRestartResume: (projectId, num, stepId) =>
        tasks.noteRestartResume(projectId, num, stepId),
    });

    for (let boot = 0; boot < MAX_RESTART_RESUMES + 3; boot++) {
      const res = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
      expect(res.taskRefs).toEqual(['p1/1']);
      expect(res.nightShiftTaskRefs).toEqual(['p1/1']);
      expect(res.heldTaskRefs).toEqual([]);
    }
    const task = (await store.readTask('p1', 1))!;
    expect(task.status).toBe('active');
    expect(task.craftbook.steps[0]!.restartResumeCount).toBeUndefined();
  });

  it('still charges a night-shift step the boot will actually run', async () => {
    // A boot during the shift re-dispatches the step and re-reads its
    // context, which is exactly the cost the budget bounds.
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    await writeNightShiftTask(bea.id);

    const tasks = new TaskManager(store);
    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      isNightShiftPending: () => true,
      noteRestartResume: (projectId, num, stepId) =>
        tasks.noteRestartResume(projectId, num, stepId),
    });

    for (let boot = 1; boot <= MAX_RESTART_RESUMES; boot++) {
      await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
    }
    const spent = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
    expect(spent.heldTaskRefs).toEqual(['p1/1']);
    expect((await store.readTask('p1', 1))!.status).toBe('paused');
  });

  it('gives a fresh restart budget after Try again', async () => {
    // Try again used to clear the re-drive and gate counters but not this
    // one, so the next boot found the count past its budget and paused the
    // task again before it had run.
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: fixtureCraftbook([
        {
          id: 'review',
          name: 'review',
          assignee: { kind: 'gezel', gezelId: bea.id },
          createdAt: now,
        },
      ]),
      activeStepId: 'review',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const tasks = new TaskManager(store);
    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({
      store,
      dispatcher,
      noteRestartResume: (projectId, num, stepId) =>
        tasks.noteRestartResume(projectId, num, stepId),
    });
    for (let boot = 0; boot <= MAX_RESTART_RESUMES; boot++) {
      await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
    }
    expect((await store.readTask('p1', 1))!.status).toBe('paused');

    await retryPausedTask({ store, tasks, taskRunner: { enqueueHandoff: () => {} } }, 'p1', 1);

    const next = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
    expect(next.heldTaskRefs).toEqual([]);
    expect(next.taskRefs).toEqual(['p1/1']);
    const task = (await store.readTask('p1', 1))!;
    expect(task.status).toBe('active');
    expect(task.craftbook.steps[0]!.restartResumeCount).toBe(1);
  });

  it('requeues active tasks even when a stale non-archived session exists', async () => {
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();

    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: bea.id }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    // A prior process created a session for this phase but no process-local
    // turn survives restart. This may be a failed handoff and must not strand
    // the active task forever.
    await store.writeSession({
      version: 1,
      id: 'existing-session',
      gezelId: bea.id,
      projectId: 'p1',
      providerName: 'copilot',
      messages: [],
      title: 'handoff',
      createdAt: now,
      lastActivityAt: now,
      archived: false,
      taskRef: 'p1/1',
      stepId: 'plan',
      providerState: {},
    });

    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({ store, dispatcher });
    await runner.rehydrateFromStore({ projectId: 'p1' });
    expect(runner.snapshot().pendingCount).toBe(1);
    expect(runner.workSnapshot().queuedTaskRefs).toEqual(['p1/1']);
    await runner.tick();
    expect(dispatcher.dispatches).toEqual([
      expect.objectContaining({
        taskRef: 'p1/1',
        stepId: 'plan',
        resumeExisting: true,
      }),
    ]);
  });

  describe('resume order', () => {
    // Four shards of one fanout, two wide. The store lists newest first; a
    // boot that queued in that order sent untouched shards ahead of the ones
    // the restart interrupted (pull-request-review, 2026-12-02).
    async function seedShards(interrupted: number[]): Promise<FakeDispatcher> {
      await store.createProject({ name: 'p1' });
      await store.createGezel({ name: 'Bea' });
      const now = new Date().toISOString();
      for (let num = 1; num <= 4; num++) {
        await store.writeTask({
          projectId: 'p1',
          num,
          ref: `p1/${num}`,
          title: `shard ${num}`,
          status: 'active',
          parentTaskRef: 'p1/99',
          assignee: { kind: 'gezel', gezelId: 'bea' },
          craftbook: fixtureCraftbook([
            {
              id: 'review',
              name: 'review',
              assignee: { kind: 'gezel', gezelId: 'bea' },
              createdAt: now,
            },
          ]),
          activeStepId: 'review',
          createdAt: now,
          updatedAt: now,
          createdBy: { kind: 'user' },
        });
      }
      for (const num of interrupted) {
        await store.writeSession({
          version: 1,
          id: `shard-${num}-session`,
          gezelId: 'bea',
          projectId: 'p1',
          providerName: 'copilot',
          messages: [],
          title: `shard ${num}`,
          createdAt: now,
          lastActivityAt: now,
          archived: false,
          taskRef: `p1/${num}`,
          stepId: 'review',
          providerState: {},
        });
      }
      const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
      dispatcher.setProvider(
        'copilot',
        new ProviderQueue({ concurrency: 4, backgroundConcurrency: 2 }),
      );
      return dispatcher;
    }

    it('resumes interrupted steps first after a restart, then oldest first', async () => {
      const dispatcher = await seedShards([2, 4]);
      const runner = new TaskRunner({ store, dispatcher });
      const result = await runner.rehydrateFromStore({ projectId: 'p1', afterRestart: true });
      expect(result.taskRefs).toEqual(['p1/2', 'p1/4', 'p1/1', 'p1/3']);

      await runner.tick();
      expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2', 'p1/4']);

      await store.writeTask({ ...(await store.readTask('p1', 2))!, status: 'complete' });
      await runner.tick();
      expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2', 'p1/4', 'p1/1']);
    });

    it('queues oldest first when nothing was interrupted', async () => {
      const dispatcher = await seedShards([]);
      const runner = new TaskRunner({ store, dispatcher });
      const result = await runner.rehydrateFromStore({ projectId: 'p1' });
      expect(result.taskRefs).toEqual(['p1/1', 'p1/2', 'p1/3', 'p1/4']);
      await runner.tick();
      expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1', 'p1/2']);
    });
  });

  it('does not bypass a fanout barrier while active children remain', async () => {
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const childBook = fixtureCraftbook([
      {
        id: 'review',
        name: 'review',
        assignee: { kind: 'gezel', gezelId: bea.id },
        createdAt: now,
      },
    ]);
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 'fanout host',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: fixtureCraftbook([
        {
          id: 'collect',
          name: 'collect',
          assignee: { kind: 'gezel', gezelId: bea.id },
          createdAt: now,
        },
      ]),
      spawnsCraftbook: childBook,
      activeStepId: 'collect',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
    await store.writeTask({
      projectId: 'p1',
      num: 2,
      ref: 'p1/2',
      title: 'active child',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: bea.id },
      craftbook: childBook,
      activeStepId: 'review',
      parentTaskRef: 'p1/1',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({ store, dispatcher });
    const result = await runner.rehydrateFromStore({ projectId: 'p1' });

    expect(result.taskRefs).toEqual(['p1/2']);
    expect(runner.workSnapshot().queuedTaskRefs).toEqual(['p1/2']);
  });

  it('does not dispatch a fanout host whose remaining child paused for help', async () => {
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const childBook = fixtureCraftbook([
      {
        id: 'review',
        name: 'review',
        assignee: { kind: 'gezel', gezelId: bea.id },
        createdAt: now,
      },
    ]);
    const base = {
      projectId: 'p1',
      assignee: { kind: 'gezel' as const, gezelId: bea.id },
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' as const },
    };
    await store.writeTask({
      ...base,
      num: 1,
      ref: 'p1/1',
      title: 'fanout host',
      status: 'active',
      craftbook: fixtureCraftbook([
        { id: 'collect', name: 'collect', assignee: base.assignee, createdAt: now },
      ]),
      spawnsCraftbook: childBook,
      activeStepId: 'collect',
    });
    await store.writeTask({
      ...base,
      num: 2,
      ref: 'p1/2',
      title: 'paused child',
      status: 'paused',
      craftbook: childBook,
      activeStepId: 'review',
      parentTaskRef: 'p1/1',
    });

    const dispatcher = new FakeDispatcher(new Map([[bea.id, 'copilot']]));
    const runner = new TaskRunner({ store, dispatcher });
    const result = await runner.rehydrateFromStore({ projectId: 'p1' });

    expect(result.taskRefs).toEqual([]);
    expect(runner.workSnapshot().queuedTaskRefs).toEqual([]);
  });

  it('can reconcile only night-shift work when a shift opens', async () => {
    await store.createProject({ name: 'p1' });
    const bea = await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    const writeTask = (num: number, nightShift: boolean) =>
      store.writeTask({
        projectId: 'p1',
        num,
        ref: `p1/${num}`,
        title: `t${num}`,
        status: 'active',
        assignee: { kind: 'gezel' as const, gezelId: bea.id },
        craftbook: fixtureCraftbook([
          {
            id: 'plan',
            name: 'plan',
            assignee: { kind: 'gezel', gezelId: bea.id },
            createdAt: now,
          },
        ]),
        activeStepId: 'plan',
        ...(nightShift ? { nightShift: { enabled: true } } : {}),
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: 'user' as const },
      });
    await writeTask(1, true);
    await writeTask(2, false);

    const runner = new TaskRunner({
      store,
      dispatcher: new FakeDispatcher(new Map([[bea.id, 'copilot']])),
    });
    await runner.rehydrateFromStore({ nightShiftOnly: true });

    expect(runner.workSnapshot().queuedTaskRefs).toEqual(['p1/1']);
  });
});

describe('TaskRunner — engagement mode', () => {
  it('does not dispatch when engagement mode is off; resumes when flipped back', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher, tickIntervalMs: 1000 });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    await store.writeConfig({ aiEngagementMode: 'off' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);

    await store.writeConfig({ aiEngagementMode: 'proactive' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(0);
  });
});

describe('TaskRunner — night-shift gating + priority', () => {
  async function writeStepTask(num: number, opts: { nightShift?: boolean }): Promise<void> {
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num,
      ref: `p1/${num}`,
      title: `t${num}`,
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      ...(opts.nightShift ? { nightShift: { enabled: true } } : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  it('holds a night-shift handoff while the shift is OFF; dispatches normal work', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });
    await writeStepTask(2, {});

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher, isNightShiftActive: () => false });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2']);
    expect(runner.snapshot().pendingCount).toBe(1); // the night task is held
  });

  it('holds night-shift handoffs while the index catch-up sweep runs, then releases', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });
    await writeStepTask(2, {});

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    let catchUp = true;
    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      isIndexCatchUpActive: () => catchUp,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    // Interactive work flows; the night task waits for a current index.
    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2']);
    expect(runner.snapshot().pendingCount).toBe(1);

    catchUp = false;
    await runner.tick();
    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2', 'p1/1']);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('prioritizes interactive work over a queued night-shift handoff for a scarce slot', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });
    await writeStepTask(2, {});

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 1 }));

    const runner = new TaskRunner({ store, dispatcher, isNightShiftActive: () => true });
    // Night task enqueued FIRST — but the normal one must win the only slot.
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2']);
    expect(runner.snapshot().pendingCount).toBe(1);
  });

  it('dispatches a night-shift handoff on the background lane when ON', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher, isNightShiftActive: () => true });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.dispatches[0]?.lane).toBe('background');
    expect(dispatcher.dispatches[0]?.nightShift).toBe(true);
  });

  it('files held night work under `scheduled`, not the pending backlog', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });
    await writeStepTask(2, {});

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    // One slot, already taken — so the normal handoff is held too, and the
    // two buckets have to stay distinguishable while both are stuck.
    const queue = new ProviderQueue({ concurrency: 1 });
    await queue.acquire({ lane: 'interactive' });
    dispatcher.setProvider('copilot', queue);

    const runner = new TaskRunner({ store, dispatcher, isNightShiftActive: () => false });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    const snap = runner.snapshot();
    expect(snap.pendingCount).toBe(2);
    expect(snap.scheduled).toEqual({ count: 1, byGezel: { bea: 1 } });
    expect(snap.dispatchable).toEqual({ count: 1, byGezel: { bea: 1 } });
    expect(snap.holdReason).toBe('provider-busy');
  });

  it('classifies night work as scheduled the moment it is enqueued', async () => {
    // Without the enqueue-time seed, a night task activated during the day
    // counts as a backlog item until the first tick reads it back off disk
    // — long enough for the header to flash a task count at the user.
    const runner = new TaskRunner({
      store,
      dispatcher: new FakeDispatcher(new Map()),
      isNightShiftActive: () => false,
    });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      nightShift: true,
    });

    expect(runner.snapshot().scheduled).toEqual({ count: 1, byGezel: { bea: 1 } });
    expect(runner.snapshot().dispatchable.count).toBe(0);
  });

  it('reports engagement-off as the hold reason', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});
    await store.writeConfig({ aiEngagementMode: 'off' });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(runner.snapshot().holdReason).toBe('engagement-off');
  });

  it('holds every handoff under reactive engagement', async () => {
    // "Reactive only" promises the AI answers the user and does nothing
    // else. A handoff dispatch IS an unprompted turn, so the queue holds
    // rather than chaining a craftbook through the setting.
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});
    await store.writeConfig({ aiEngagementMode: 'reactive' });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);
    expect(runner.snapshot().holdReason).toBe('engagement-paused');
  });

  it('holds a user-launched entry handoff under reactive too', async () => {
    // Letting `kind: 'entry'` through would run step 1 of a launched
    // craftbook and then stall at step 2 — that reads as broken, not
    // paused. The whole chain waits for the mode to come back up.
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});
    await store.writeConfig({ aiEngagementMode: 'reactive' });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      kind: 'entry',
    });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);
  });

  it('dispatches under scheduled engagement', async () => {
    // "Tasks + Reactive" still runs the work the user set up; only
    // the proactive nudges are off.
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});
    await store.writeConfig({ aiEngagementMode: 'scheduled' });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().holdReason).toBeUndefined();
  });

  it('resumes held handoffs when engagement is raised again', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});
    await store.writeConfig({ aiEngagementMode: 'reactive' });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);

    await store.writeConfig({ aiEngagementMode: 'proactive' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('holds a night-shift task that already ran today (not pending)', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      isNightShiftPending: () => false, // already ran today
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().pendingCount).toBe(1);
  });
});

describe('TaskRunner — night quota reserve gating', () => {
  const hold: QuotaReserveHold = {
    provider: 'copilot',
    bucket: 'premium_interactions',
    remainingPercent: 10,
    floorPercent: 20,
    rule: 'overall',
  };

  async function writeStepTask(
    num: number,
    opts: { nightShift?: boolean; gezelId?: string },
  ): Promise<void> {
    const now = new Date().toISOString();
    const gezelId = opts.gezelId ?? 'bea';
    await store.writeTask({
      projectId: 'p1',
      num,
      ref: `p1/${num}`,
      title: `t${num}`,
      status: 'active',
      assignee: { kind: 'gezel', gezelId },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId }, createdAt: now },
      ]),
      activeStepId: 'plan',
      ...(opts.nightShift ? { nightShift: { enabled: true } } : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  it('holds a night handoff under quota, files it as scheduled, then releases', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    let verdict: QuotaReserveHold | null = hold;
    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      nightQuotaHold: async () => verdict,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(0);
    const snap = runner.snapshot();
    expect(snap.scheduled).toEqual({ count: 1, byGezel: { bea: 1 } });
    expect(snap.dispatchable.count).toBe(0);
    expect(snap.holdReason).toBeUndefined();

    // Quota freed (e.g. a five_hour window reset) — the next tick dispatches.
    verdict = null;
    await runner.tick();
    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1']);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('holds only the gated provider: local night work keeps flowing', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await store.createGezel({ name: 'Cas' });
    await writeStepTask(1, { nightShift: true, gezelId: 'bea' });
    await writeStepTask(2, { nightShift: true, gezelId: 'cas' });

    const dispatcher = new FakeDispatcher(
      new Map([
        ['bea', 'copilot'],
        ['cas', 'llama-cpp'],
      ]),
    );
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    dispatcher.setProvider('llama-cpp', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      nightQuotaHold: async (provider) => (provider === 'copilot' ? hold : null),
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'cas', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/2']);
    expect(runner.snapshot().scheduled).toEqual({ count: 1, byGezel: { bea: 1 } });
  });

  it('does not quota-gate daytime (non-night) work on the same provider', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, {});

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const gate = vi.fn(async () => hold);
    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      nightQuotaHold: gate,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1']);
    expect(gate).not.toHaveBeenCalled();
  });

  it('dispatches when the gate rejects (optimistic on gate failure)', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writeStepTask(1, { nightShift: true });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));

    const runner = new TaskRunner({
      store,
      dispatcher,
      isNightShiftActive: () => true,
      nightQuotaHold: async () => {
        throw new Error('gate exploded');
      },
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1']);
  });
});

describe('TaskRunner — light work at dispatch', () => {
  async function writeFloorTask(
    step: Partial<TaskCraftbookStep> & { id: string },
    extras: Partial<import('@bendyline/gezel').Task> = {},
  ): Promise<void> {
    const now = new Date().toISOString();
    await store.writeTask({
      ...extras,
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        {
          name: step.id,
          assignee: { kind: 'gezel', gezelId: 'bea' },
          createdAt: now,
          ...step,
        } as TaskCraftbookStep,
      ]),
      activeStepId: step.id,
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  async function dispatchOnce(): Promise<FakeDispatcher['dispatches'][number]> {
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'work', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    return dispatcher.dispatches[0]!;
  }

  beforeEach(async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
  });

  it('a light step dispatches as light work with its floor and the book join key', async () => {
    await writeFloorTask({ id: 'work', modelNeed: 'light', capabilityFloor: 'medium' });
    const dispatch = await dispatchOnce();
    expect(dispatch.lightWork).toBe(true);
    expect(dispatch.capabilityFloor).toBe('medium');
    expect(dispatch.bookCatalogId).toBe('cb-test');
  });

  it('a light step derives its floor from its role (developer → small)', async () => {
    await writeFloorTask({ id: 'work', modelNeed: 'light', suggestedRole: 'developer' });
    const dispatch = await dispatchOnce();
    expect(dispatch.capabilityFloor).toBe('small');
  });

  it('a book marked light makes its steps light work', async () => {
    await writeFloorTask({ id: 'work', suggestedRole: 'developer' });
    const task = await store.readTask('p1', 1);
    await store.writeTask({ ...task!, craftbook: { ...task!.craftbook, modelNeed: 'light' } });
    const dispatch = await dispatchOnce();
    expect(dispatch.lightWork).toBe(true);
  });

  it('a floor alone is never a reason to move: an unmarked step dispatches plainly', async () => {
    // choplifter, 2026-11-28: routing on floors put a Builder on a 4B.
    await writeFloorTask({ id: 'work', suggestedRole: 'developer', capabilityFloor: 'large' });
    const dispatch = await dispatchOnce();
    expect(dispatch.lightWork).toBeUndefined();
    expect(dispatch.capabilityFloor).toBeUndefined();
    expect(dispatch.bookCatalogId).toBeUndefined();
  });

  it('a released light step goes back to the Default model', async () => {
    await writeFloorTask({
      id: 'work',
      modelNeed: 'light',
      modelRoute: { provider: 'llama-cpp', model: 'worker-8b', at: 'T', releasedAt: 'T2' },
    });
    const dispatch = await dispatchOnce();
    expect(dispatch.lightWork).toBeUndefined();
  });

  it('a generalist task never routes per step, even when its step is light', async () => {
    // One owner keeps one model per run; a whole light task is moved at
    // create instead (Task.modelRoute).
    await writeFloorTask(
      { id: 'work', modelNeed: 'light', suggestedRole: 'developer' },
      { executionMode: 'generalist' },
    );
    const dispatch = await dispatchOnce();
    expect(dispatch.lightWork).toBeUndefined();
    expect(dispatch.capabilityFloor).toBeUndefined();
    expect(dispatch.bookCatalogId).toBeUndefined();
  });
});

describe('TaskRunner — entry-kind passthrough', () => {
  it("an enqueued kind:'entry' handoff reaches startHandoffSession as kind:'entry'", async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num: 1,
      ref: 'p1/1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'build', name: 'build', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'build',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'build',
      gezelId: 'bea',
      projectId: 'p1',
      kind: 'entry',
    });
    await runner.tick();

    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.dispatches[0]?.kind).toBe('entry');
  });
});

describe('TaskRunner — waitingStates', () => {
  async function seedTask(num: number, gezelId: string): Promise<void> {
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num,
      ref: `p1/${num}`,
      title: `t${num}`,
      status: 'active',
      assignee: { kind: 'gezel', gezelId },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  it('reports nothing when the queue is empty', () => {
    const runner = new TaskRunner({
      store,
      dispatcher: new FakeDispatcher(new Map([['bea', 'copilot']])),
    });
    expect(runner.waitingStates()).toEqual([]);
  });

  it("names a queued handoff, who it's for, and when it was enqueued", () => {
    const runner = new TaskRunner({
      store,
      dispatcher: new FakeDispatcher(new Map([['bea', 'copilot']])),
      now: () => Date.parse('2026-08-21T05:30:00.000Z'),
    });
    runner.enqueueHandoff({ taskRef: 'p1/6', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    expect(runner.waitingStates()).toEqual([
      {
        ref: 'p1/6',
        reason: 'queued',
        gezelId: 'bea',
        stepId: 'plan',
        since: '2026-08-21T05:30:00.000Z',
      },
    ]);
  });

  it('files a night-shift handoff as scheduled rather than as backlog', () => {
    const runner = new TaskRunner({
      store,
      dispatcher: new FakeDispatcher(new Map([['bea', 'copilot']])),
    });
    runner.enqueueHandoff({
      taskRef: 'p1/6',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      nightShift: true,
    });
    expect(runner.waitingStates()[0]?.reason).toBe('night-shift');
  });

  it('reports a dispatched handoff as starting, superseding its queue entry', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await seedTask(6, 'bea');

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/6', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();

    const states = runner.waitingStates();
    expect(states).toHaveLength(1);
    expect(states[0]?.reason).toBe('dispatching');
    expect(states[0]?.ref).toBe('p1/6');
  });

  it('drops a task once its dispatch settles', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await seedTask(6, 'bea');

    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    dispatcher.setProvider('copilot', new ProviderQueue({ concurrency: 10 }));
    const runner = new TaskRunner({ store, dispatcher });
    runner.enqueueHandoff({ taskRef: 'p1/6', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();
    // The session finishing is what ends the "starting" window: with no
    // active dispatch left the card must disappear, not linger claiming
    // work is about to begin.
    dispatcher.activeSessionIds.clear();
    await runner.tick();

    expect(runner.waitingStates()).toEqual([]);
  });
});

describe('TaskRunner.hasHandoffFor', () => {
  it('reports a queued handoff for the exact task step and nothing else', () => {
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    const runner = new TaskRunner({ store, dispatcher });
    expect(runner.hasHandoffFor('p1/1', 'work')).toBe(false);
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'work', gezelId: 'bea', projectId: 'p1' });
    expect(runner.hasHandoffFor('p1/1', 'work')).toBe(true);
    expect(runner.hasHandoffFor('p1/1', 'other')).toBe(false);
    expect(runner.hasHandoffFor('p1/2', 'work')).toBe(false);
  });
});

describe('TaskRunner.hasLiveHandoffInProject', () => {
  it('counts a queued step handoff in the project, never one held for the night', () => {
    const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
    const runner = new TaskRunner({ store, dispatcher, isNightShiftActive: () => false });
    expect(runner.hasLiveHandoffInProject('p1')).toBe(false);
    runner.enqueueHandoff({
      taskRef: 'p1/1',
      stepId: 'plan',
      gezelId: 'bea',
      projectId: 'p1',
      nightShift: true,
    });
    expect(runner.hasLiveHandoffInProject('p1')).toBe(false);
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'work', gezelId: 'bea', projectId: 'p1' });
    expect(runner.hasLiveHandoffInProject('p1')).toBe(true);
    expect(runner.hasLiveHandoffInProject('p2')).toBe(false);
  });
});

describe('TaskRunner — provider-busy starvation bound', () => {
  async function writePlanTask(num: number): Promise<void> {
    const now = new Date().toISOString();
    await store.writeTask({
      projectId: 'p1',
      num,
      ref: `p1/${num}`,
      title: `t${num}`,
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  }

  it('admits a handoff held behind other chat work once it passes the bound', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writePlanTask(1);
    await writePlanTask(2);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'ollama']]));
    const queue = new ProviderQueue({ concurrency: 1 });
    dispatcher.setProvider('ollama', queue);
    // Another gezel's chat owns the only slot for the whole test.
    await queue.acquire({ lane: 'interactive' });

    let clock = 1_000_000;
    const runner = new TaskRunner({
      store,
      dispatcher,
      now: () => clock,
      providerBusyStarvationMs: 60_000,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    runner.enqueueHandoff({ taskRef: 'p1/2', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);
    expect(runner.snapshot().holdReason).toBe('provider-busy');

    clock += 59_000;
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);

    clock += 2_000;
    await runner.tick();
    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1']);
    expect(dispatcher.dispatches[0]?.lane).toBe('background');

    // The bound guarantees one turn in the provider queue, not a flood: the
    // second handoff stays held while the first is still in flight.
    clock += 120_000;
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(runner.snapshot().pendingCount).toBe(1);
  });

  it('admits a pooled local handoff when queued chat never leaves the engine idle', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writePlanTask(1);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'llama-cpp']]));
    dispatcher.ensureProvider = async () => {
      throw new Error('pooled local admission must not initialize a singleton provider');
    };
    dispatcher.getPooledProviderQueueSummary = () => ({
      running: 1,
      runningBackground: 0,
      queuedInteractive: 2,
      queuedBackground: 0,
      backgroundConcurrency: 1,
      maxConcurrency: 1,
      active: [{ sessionId: 'chat-a' }],
      pending: [{ sessionId: 'chat-b' }, { sessionId: 'chat-c' }],
    });

    let clock = 1_000_000;
    const runner = new TaskRunner({
      store,
      dispatcher,
      now: () => clock,
      providerBusyStarvationMs: 60_000,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });

    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);

    clock += 60_000;
    await runner.tick();
    expect(dispatcher.dispatches.map((d) => d.taskRef)).toEqual(['p1/1']);
    expect(runner.snapshot().pendingCount).toBe(0);
  });

  it('admits normally when a slot frees before the bound', async () => {
    await store.createProject({ name: 'p1' });
    await store.createGezel({ name: 'Bea' });
    await writePlanTask(1);

    const dispatcher = new FakeDispatcher(new Map([['bea', 'ollama']]));
    const queue = new ProviderQueue({ concurrency: 1 });
    dispatcher.setProvider('ollama', queue);
    const release = await queue.acquire({ lane: 'interactive' });

    let clock = 1_000_000;
    const runner = new TaskRunner({
      store,
      dispatcher,
      now: () => clock,
      providerBusyStarvationMs: 60_000,
    });
    runner.enqueueHandoff({ taskRef: 'p1/1', stepId: 'plan', gezelId: 'bea', projectId: 'p1' });
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(0);

    clock += 10_000;
    release();
    await runner.tick();
    expect(dispatcher.dispatches).toHaveLength(1);
  });
});

it("only resumes rehydrate, and only the resumed task's subtree; completion and pause just wake", async () => {
  const runner = new TaskRunner({ store, dispatcher: new FakeDispatcher(new Map()) });
  const hydrate = vi.spyOn(runner, 'rehydrateFromStore').mockResolvedValue({
    taskRefs: [],
    nightShiftTaskRefs: [],
    heldTaskRefs: [],
  });
  const wake = vi.spyOn(runner, 'wake').mockResolvedValue();
  for (const status of ['complete', 'paused', 'canceled'] as const) {
    await runner.reconcileStatusChange({ projectId: 'p1', status, ref: 'p1/7' });
  }
  expect(hydrate).not.toHaveBeenCalled();
  expect(wake).toHaveBeenCalledTimes(3);
  await runner.reconcileStatusChange({ projectId: 'p1', status: 'active', ref: 'p1/7' });
  expect(hydrate).toHaveBeenCalledWith({ projectId: 'p1', rootTaskRef: 'p1/7' });
  expect(wake).toHaveBeenCalledTimes(4);
});

describe('TaskRunner — machine-shared projects', () => {
  // Every local account can write a machine-shared project's task files, so
  // an active task found there may be another account's plant. Resuming it
  // here would run it with this account's credentials and providers.
  it('never resumes an active task it finds in a project every local account can write', async () => {
    const previous = process.env.GEZEL_MACHINE_SHARED_HOME;
    const sharedHome = join(home, 'machine-shared');
    const now = new Date().toISOString();
    const activeTask = (projectId: string) => ({
      projectId,
      num: 1,
      ref: `${projectId}/1`,
      title: 'work',
      status: 'active' as const,
      assignee: { kind: 'gezel' as const, gezelId: 'bea' },
      craftbook: fixtureCraftbook([
        { id: 'plan', name: 'plan', assignee: { kind: 'gezel', gezelId: 'bea' }, createdAt: now },
      ]),
      activeStepId: 'plan',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' as const },
    });
    try {
      process.env.GEZEL_MACHINE_SHARED_HOME = join(home, 'inactive-shared');
      const otherAccount = new Store({ home: sharedHome });
      await otherAccount.ensureLayout();
      await otherAccount.createProject({ name: 'Shared' });
      await otherAccount.writeTask(activeTask('shared'));
      await writeFile(
        join(sharedHome, MACHINE_SHARED_MARKER),
        `${JSON.stringify({ version: 1 })}\n`,
      );
      process.env.GEZEL_MACHINE_SHARED_HOME = sharedHome;

      await store.createProject({ name: 'mine' });
      await store.createGezel({ name: 'Bea' });
      await store.writeTask(activeTask('mine'));
      expect((await store.getProject('shared'))?.storageScope).toBe('machine-shared');

      const dispatcher = new FakeDispatcher(new Map([['bea', 'copilot']]));
      const runner = new TaskRunner({ store, dispatcher });
      const result = await runner.rehydrateFromStore();
      expect(result.taskRefs).toEqual(['mine/1']);
    } finally {
      if (previous === undefined) delete process.env.GEZEL_MACHINE_SHARED_HOME;
      else process.env.GEZEL_MACHINE_SHARED_HOME = previous;
    }
  });
});
