import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import type { LlamaCppModelManager } from '@bendyline/gezel-inference/internal/providers/llama-cpp/index';
import type { EngineRouter as InferenceEngineRouter } from '@bendyline/gezel-inference/internal/providers/native/engine-router';
import type { LLMProvider } from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { HistoryManager } from '../history/manager.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

const noopMemory = {
  save: async () => {},
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

/**
 * Fleet fixture. Model ids carry their size so `classifyModelTier`'s
 * id-parsing fallback works without a populated catalog: worker-8b →
 * small, brain-27b → medium.
 */
function fakeLlamaModels(): LlamaCppModelManager {
  const models = [
    { id: 'worker-8b', name: 'Worker 8B', approxSizeBytes: 5e9 },
    { id: 'brain-27b', name: 'Brain 27B', approxSizeBytes: 17e9 },
  ];
  return {
    listInstalled: async () => models,
    resolveModel: async (id: string) => models.find((m) => m.id === id) ?? null,
  } as unknown as LlamaCppModelManager;
}

/** Models the fake pool reports loaded; reset before each test. */
let residentModels: string[] = [];

/**
 * Structural EngineRouter fake: replica picks and binds resolve to the
 * seeded MockProvider so no real llama-server is ever spawned. The pool
 * snapshot lists `residentModels`, and the broker has no room for another
 * model, so only a loaded model can take light work.
 */
function fakeRouter(provider: LLMProvider, boundModels: string[]) {
  const snapshot = () => ({
    entries: residentModels.map((modelId) => ({
      key: `llama-cpp:${modelId}:0`,
      provider: 'llama-cpp',
      modelId,
      replicaIdx: 0,
      draining: false,
    })),
    committedBytes: 0,
    budgetBytes: 0,
    enforced: false,
  });
  return {
    pool: { pickReplicaForBind: () => 0, snapshot },
    snapshot,
    broker: { canReserve: () => false },
    resolveBytes: () => 1,
    bindForSession: async (name: string, modelId: string) => {
      boundModels.push(modelId);
      return {
        engineKey: `${name}:${modelId}:0`,
        provider,
      };
    },
  } as unknown as InferenceEngineRouter;
}

let home: string;
let store: Store;
let history: HistoryManager;
let mock: MockProvider;
let manager: ChatManager;
let events: ChatEventBus;
let boundModels: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-routing-'));
  history = new HistoryManager(home);
  store = new Store({ home, history });
  await store.ensureLayout();
  await store.createProject({ name: 'p1' });
  await store.createGezel({ name: 'Worker' });
  await store.writeConfig({
    provider: 'llama-cpp',
    defaultModel: { 'llama-cpp': 'brain-27b' },
  });
  mock = new MockProvider({ name: 'llama-cpp' });
  events = new ChatEventBus();
  boundModels = [];
  residentModels = [];
  manager = new ChatManager({
    store,
    events,
    memory: noopMemory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [['llama-cpp', mock]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
    history,
    llamaCppModels: fakeLlamaModels(),
    engineRouter: fakeRouter(mock, boundModels),
  });
  delete process.env.GEZEL_MODEL_ROUTING;
});

afterEach(async () => {
  delete process.env.GEZEL_MODEL_ROUTING;
  await manager.drainBackground();
  await manager.shutdown().catch(() => {});
  await rm(home, { recursive: true, force: true });
});

async function routedEvents() {
  return history.listEvents({ kinds: ['task.step.routed'] });
}

describe('createSession routedModel precedence', () => {
  const routed = {
    provider: 'llama-cpp' as const,
    model: 'worker-8b',
    capabilityFloor: 'small' as const,
    reason: 'test',
  };

  it('routedModel replaces the config default', async () => {
    const session = await manager.createSession({ gezelId: 'worker', routedModel: routed });
    expect(session.model).toBe('worker-8b');
    expect(session.modelSource).toBe('capability-routing');
  });

  it('a frontmatter model pin wins over routedModel', async () => {
    await store.updateGezelSettings('worker', { model: 'pinned-13b' });
    const session = await manager.createSession({ gezelId: 'worker', routedModel: routed });
    expect(session.model).toBe('pinned-13b');
    expect(session.modelSource).toBeUndefined();
  });

  it('a cross-provider routedModel is inert', async () => {
    const session = await manager.createSession({
      gezelId: 'worker',
      routedModel: { ...routed, provider: 'mlx' },
    });
    expect(session.model).toBe('brain-27b');
    expect(session.modelSource).toBeUndefined();
  });

  it('binds and reports the capability-routed model for the live turn', async () => {
    const session = await manager.createSession({ gezelId: 'worker', routedModel: routed });
    mock.script('ok');
    let inflightModel: string | undefined;
    events.subscribe(session.id, (event) => {
      if (event.type !== 'delta' || inflightModel) return;
      inflightModel = manager.listInflight().find((turn) => turn.sessionId === session.id)?.model;
    });

    await manager.send(session.id, 'build it');

    expect(boundModels).toContain('worker-8b');
    expect(inflightModel).toBe('worker-8b');
  });

  it('prewarms the pinned worker model instead of loading the install default', async () => {
    await store.updateGezelSettings('worker', { model: 'worker-8b' });
    const session = await manager.createSession({ gezelId: 'worker' });

    await manager.prewarmSession(session.id);

    expect(boundModels).toEqual(['worker-8b']);
  });

  it('prewarming follows a changed model pin just like the next real turn', async () => {
    const session = await manager.createSession({ gezelId: 'worker' });
    expect(session.model).toBe('brain-27b');
    await store.updateGezelSettings('worker', { model: 'worker-8b' });

    await manager.prewarmSession(session.id);
    mock.script('ok');
    await manager.send(session.id, 'continue');

    expect(boundModels.length).toBeGreaterThanOrEqual(2);
    expect(new Set(boundModels)).toEqual(new Set(['worker-8b']));
  });

  it('reports the actual live default for a legacy record with a stale model stamp', async () => {
    const session = await manager.createSession({ gezelId: 'worker' });
    session.model = 'worker-8b';
    delete session.modelSource;
    await store.writeSession(session);
    mock.script('ok');
    let inflightModel: string | undefined;
    events.subscribe(session.id, (event) => {
      if (event.type !== 'delta' || inflightModel) return;
      inflightModel = manager.listInflight().find((turn) => turn.sessionId === session.id)?.model;
    });

    await manager.send(session.id, 'continue');

    expect(boundModels).toContain('brain-27b');
    expect(inflightModel).toBe('brain-27b');
  });
});

/** An 8B install default: nothing installed is lighter, so nothing moves. */
async function useSmallDefault() {
  await store.writeConfig({ defaultModel: { 'llama-cpp': 'worker-8b' } });
}

async function useEfficiency(extra: Record<string, unknown> = {}) {
  await store.writeConfig({ modelRouting: 'efficiency', ...extra });
}

async function startStep(stepId: string, extra: Record<string, unknown> = {}) {
  mock.script('ok');
  const { sessionId } = await manager.startHandoffSession({
    gezelId: 'worker',
    projectId: 'p1',
    taskRef: 'p1/1',
    stepId,
    bookCatalogId: 'cb-test',
    ...extra,
  });
  return store.getSession('worker', sessionId);
}

describe('startHandoffSession under Full power (the default)', () => {
  // choplifter, 2026-11-28: cheapest-clearing routing ran a solo Builder's
  // game and its repair pass on a 4B beside the person's idle 26B default.
  it('a light step runs on the Default model', async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    const session = await startStep('build', { lightWork: true, capabilityFloor: 'small' });
    expect(session?.model).toBe('brain-27b');
    expect(session?.modelSource).toBeUndefined();
    expect(await routedEvents()).toHaveLength(0);
  });

  it('GEZEL_MODEL_ROUTING=off overrides an Efficiency setting', async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    await useEfficiency();
    process.env.GEZEL_MODEL_ROUTING = 'off';
    const session = await startStep('build', { lightWork: true });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });
});

describe('startHandoffSession under Efficiency mode', () => {
  beforeEach(async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    await useEfficiency();
  });

  it('a light step runs on a lighter model that is already loaded', async () => {
    const stamped: Array<{ stepId: string; model: string }> = [];
    manager.setStepModelRouteRecorder(async (_projectId, _num, stepId, route) => {
      stamped.push({ stepId, model: route.model });
    });
    const session = await startStep('build', { lightWork: true, capabilityFloor: 'small' });
    expect(session?.model).toBe('worker-8b');
    expect(session?.modelSource).toBe('capability-routing');
    expect(stamped).toEqual([{ stepId: 'build', model: 'worker-8b' }]);

    const events = await routedEvents();
    expect(events).toHaveLength(1);
    const details = events[0]?.details as Record<string, unknown>;
    expect(details.model).toBe('worker-8b');
    expect(details.stepId).toBe('build');
    expect(details.capabilityFloor).toBe('small');
    expect(details.defaultModel).toBe('brain-27b');
  });

  it('a step that is not marked light stays on the Default model', async () => {
    const session = await startStep('build', { capabilityFloor: 'small' });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('never unloads the Default model: a lighter model that does not fit stays unused', async () => {
    residentModels = ['brain-27b'];
    const session = await startStep('build', { lightWork: true });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('a floor the lighter model misses keeps the Default model', async () => {
    const session = await startStep('review', { lightWork: true, capabilityFloor: 'medium' });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('never moves up: with an 8B Default nothing installed is lighter', async () => {
    await useSmallDefault();
    await useEfficiency({ defaultModel: { 'llama-cpp': 'worker-8b' } });
    const session = await startStep('build', { lightWork: true });
    expect(session?.model).toBe('worker-8b');
    expect(session?.modelSource).toBeUndefined();
    expect(await routedEvents()).toHaveLength(0);
  });

  it('a Night Shift model override wins over the route', async () => {
    await useEfficiency({
      nightShift: {
        modelOverride: { enabled: true, provider: 'llama-cpp', model: 'brain-27b' },
      },
    });
    const session = await startStep('build', { lightWork: true, nightShift: true });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('a gezel with its own model is never moved', async () => {
    await store.updateGezelSettings('worker', { model: 'pinned-13b' });
    const session = await startStep('build', { lightWork: true });
    expect(session?.model).toBe('pinned-13b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('uses the lighter model chosen in Settings', async () => {
    await useEfficiency({ efficientModel: { 'llama-cpp': 'worker-8b' } });
    const session = await startStep('build', { lightWork: true });
    expect(session?.model).toBe('worker-8b');
    const details = (await routedEvents())[0]?.details as Record<string, unknown>;
    expect(details.reason).toBe('the lighter model chosen in Settings');
  });

  it('a task moved at create runs every step on its lighter model, until it is released', async () => {
    const { TaskManager } = await import('../tasks/manager.js');
    const tasks = new TaskManager(store, history);
    const task = await tasks.create('p1', {
      title: 'Light task',
      description: 'A light task the whole of which runs on a lighter model under Efficiency.',
      assignee: { kind: 'gezel', gezelId: 'worker' },
      steps: [{ name: 'Collect', prompt: 'Collect.' }],
      createdBy: { kind: 'user' },
    });
    const stored = await store.readTask('p1', task.num);
    if (!stored) throw new Error('task missing');
    await store.writeTask({
      ...stored,
      modelRoute: { provider: 'llama-cpp', model: 'worker-8b', at: 'T', reason: 'light task' },
    });
    mock.script('ok');
    const { sessionId } = await manager.startHandoffSession({
      gezelId: 'worker',
      projectId: 'p1',
      taskRef: task.ref,
      stepId: task.activeStepId ?? 'collect',
      kind: 'entry',
    });
    const session = await store.getSession('worker', sessionId);
    expect(session?.model).toBe('worker-8b');
    expect(session?.modelSource).toBe('capability-routing');
    // A task route is recorded at create, not per step.
    expect(await routedEvents()).toHaveLength(0);

    expect(await tasks.releaseModelRoute('p1', task.num, { reason: 'check failed' })).toBe(true);
    expect(await tasks.releaseModelRoute('p1', task.num, { reason: 'again' })).toBe(false);
    mock.script('ok');
    const { sessionId: next } = await manager.startHandoffSession({
      gezelId: 'worker',
      projectId: 'p1',
      taskRef: task.ref,
      stepId: task.activeStepId ?? 'collect',
      kind: 'retry',
    });
    expect((await store.getSession('worker', next))?.model).toBe('brain-27b');
    const released = await history.listEvents({ kinds: ['task.route.released'] });
    expect(released).toHaveLength(1);
    expect(released[0]?.details).toMatchObject({ model: 'worker-8b', reason: 'check failed' });
  });
});

describe('light chores under Efficiency mode', () => {
  const lastCreatedModel = () =>
    mock.calls.filter((call) => call.kind === 'create').at(-1)?.opts?.model;

  it('a light chore runs on a lighter model already loaded; an unmarked one does not', async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    await useEfficiency();
    mock.script('done');
    await manager.oneShotCompletion('Summarize this.', 30_000, {
      modelNeed: 'light',
      jobLabel: 'test chore',
    });
    expect(lastCreatedModel()).toBe('worker-8b');

    mock.script('done');
    await manager.oneShotCompletion('Summarize this.', 30_000, { jobLabel: 'test chore' });
    expect(lastCreatedModel()).toBe('brain-27b');
  });

  it('under Full power a light chore stays on the Default model', async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    mock.script('done');
    await manager.oneShotCompletion('Summarize this.', 30_000, {
      modelNeed: 'light',
      jobLabel: 'test chore',
    });
    expect(lastCreatedModel()).toBe('brain-27b');
  });

  it('never moves a chore for a gezel with its own model', async () => {
    residentModels = ['brain-27b', 'worker-8b'];
    await useEfficiency();
    await store.updateGezelSettings('worker', { model: 'brain-27b' });
    mock.script('done');
    await manager.oneShotCompletion('Summarize this.', 30_000, {
      gezelId: 'worker',
      modelNeed: 'light',
      jobLabel: 'test chore',
    });
    expect(lastCreatedModel()).toBe('brain-27b');
  });
});

describe('startHandoffSession tier-collapse at dispatch (D3)', () => {
  const gatedSixStepTask = () => ({
    title: 'Long gallery build',
    description:
      'A six-step linear book fixture proving the tiny-tier collapse fires at handoff dispatch.',
    assignee: { kind: 'gezel' as const, gezelId: 'worker' },
    steps: [
      { name: 'Research', prompt: 'Gather inputs.' },
      {
        name: 'Draft',
        prompt: 'Write brief.md.',
        deliverable: { path: 'brief.md' },
      },
      { name: 'Illustrate', prompt: 'Add a diagram.' },
      {
        name: 'Build',
        prompt: 'Build index.html.',
        deliverable: { path: 'index.html' },
      },
      {
        name: 'Verify',
        prompt: 'Verify the page.',
        deliverable: { path: 'report.md' },
      },
      { name: 'Finish', prompt: 'Summarize.' },
    ],
    createdBy: { kind: 'user' as const },
  });

  async function wireTasks() {
    const { TaskManager } = await import('../tasks/manager.js');
    const tasks = new TaskManager(store, history);
    manager.setTierCollapser((projectId, num, opts) =>
      tasks.collapseCraftbookForTier(projectId, num, opts),
    );
    return tasks;
  }

  it('a tiny default model collapses the book before the worker session exists', async () => {
    // pocket-2b classifies tiny by id; no floor → no routing → the
    // config default is the effective executor.
    await store.writeConfig({
      provider: 'llama-cpp',
      defaultModel: { 'llama-cpp': 'pocket-2b' },
    });
    const tasks = await wireTasks();
    const task = await tasks.create('p1', gatedSixStepTask());
    expect(task.craftbook.steps).toHaveLength(6);

    mock.script('ok');
    const { sessionId } = await manager.startHandoffSession({
      gezelId: 'worker',
      projectId: 'p1',
      taskRef: task.ref,
      stepId: task.activeStepId ?? 'research',
    });
    await manager.drainBackground();

    const collapsed = await store.readTask('p1', task.num);
    expect(collapsed?.craftbook.steps.length).toBeLessThanOrEqual(3);
    expect(collapsed?.craftbook.renderedForTier).toBe('tiny');
    // The dispatched entry step (gateless 'research') mapped to its
    // merge anchor ('draft') on the session record.
    const session = await store.getSession('worker', sessionId);
    expect(session?.stepId).toBe('draft');
    const events = await history.listEvents({ kinds: ['task.craftbook.tier-collapsed'] });
    expect(events).toHaveLength(1);
    expect(events[0]?.details).toMatchObject({ ref: task.ref, fromSteps: 6 });
  });

  it('a medium default leaves the book as-authored', async () => {
    const tasks = await wireTasks();
    const task = await tasks.create('p1', gatedSixStepTask());
    mock.script('ok');
    await manager.startHandoffSession({
      gezelId: 'worker',
      projectId: 'p1',
      taskRef: task.ref,
      stepId: task.activeStepId ?? 'research',
    });
    await manager.drainBackground();
    const after = await store.readTask('p1', task.num);
    expect(after?.craftbook.steps).toHaveLength(6);
    expect(after?.craftbook.renderedForTier).toBeUndefined();
  });

  it('GEZEL_DISABLE_TIER_COLLAPSE=1 leaves a tiny dispatch untouched', async () => {
    process.env.GEZEL_DISABLE_TIER_COLLAPSE = '1';
    try {
      await store.writeConfig({
        provider: 'llama-cpp',
        defaultModel: { 'llama-cpp': 'pocket-2b' },
      });
      const tasks = await wireTasks();
      const task = await tasks.create('p1', gatedSixStepTask());
      mock.script('ok');
      await manager.startHandoffSession({
        gezelId: 'worker',
        projectId: 'p1',
        taskRef: task.ref,
        stepId: task.activeStepId ?? 'research',
      });
      await manager.drainBackground();
      const after = await store.readTask('p1', task.num);
      expect(after?.craftbook.steps).toHaveLength(6);
    } finally {
      delete process.env.GEZEL_DISABLE_TIER_COLLAPSE;
    }
  });

  it('a crew book (steps owned by another gezel) skips the collapse', async () => {
    await store.writeConfig({
      provider: 'llama-cpp',
      defaultModel: { 'llama-cpp': 'pocket-2b' },
    });
    await store.createGezel({ name: 'Other' });
    const tasks = await wireTasks();
    const fixture = gatedSixStepTask();
    (fixture.steps[3] as { assignee?: unknown }).assignee = {
      kind: 'gezel',
      gezelId: 'other',
    };
    const task = await tasks.create('p1', fixture);
    mock.script('ok');
    await manager.startHandoffSession({
      gezelId: 'worker',
      projectId: 'p1',
      taskRef: task.ref,
      stepId: task.activeStepId ?? 'research',
    });
    await manager.drainBackground();
    const after = await store.readTask('p1', task.num);
    expect(after?.craftbook.steps).toHaveLength(6);
    expect(after?.craftbook.renderedForTier).toBeUndefined();
  });
});
