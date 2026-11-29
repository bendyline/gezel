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

/**
 * Structural EngineRouter fake: replica picks and binds resolve to the
 * seeded MockProvider so no real llama-server is ever spawned; the
 * pool snapshot is empty (nothing resident).
 */
function fakeRouter(provider: LLMProvider, boundModels: string[]) {
  const snapshot = () => ({ entries: [], committedBytes: 0, budgetBytes: 0, enforced: false });
  return {
    pool: { pickReplicaForBind: () => 0, snapshot },
    snapshot,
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

/** An 8B install default: below a medium floor, so an efficiency route would lift it. */
async function useSmallDefault() {
  await store.writeConfig({ defaultModel: { 'llama-cpp': 'worker-8b' } });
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

describe('startHandoffSession on the Default model', () => {
  // choplifter, 2026-11-28: cheapest-clearing routing ran a solo Builder's
  // game and its repair pass on a 4B beside the person's idle 26B default.
  it('a step whose floor the default clears runs on the default', async () => {
    const session = await startStep('build', { capabilityFloor: 'small' });
    expect(session?.model).toBe('brain-27b');
    expect(session?.modelSource).toBeUndefined();
    expect(await routedEvents()).toHaveLength(0);
  });

  it('a step whose floor the default misses still runs on the default', async () => {
    await useSmallDefault();
    const session = await startStep('review', { capabilityFloor: 'medium' });
    expect(session?.model).toBe('worker-8b');
    expect(session?.modelSource).toBeUndefined();
    expect(await routedEvents()).toHaveLength(0);
  });
});

describe('startHandoffSession with GEZEL_MODEL_ROUTING=efficiency', () => {
  beforeEach(() => {
    process.env.GEZEL_MODEL_ROUTING = 'efficiency';
  });

  it('floor=small routes the worker session down to the cheapest clearing model', async () => {
    const session = await startStep('build', { capabilityFloor: 'small' });
    expect(session?.model).toBe('worker-8b');
    expect(session?.modelSource).toBe('capability-routing');

    const events = await routedEvents();
    expect(events).toHaveLength(1);
    const details = events[0]?.details as Record<string, unknown>;
    expect(details.model).toBe('worker-8b');
    expect(details.stepId).toBe('build');
    expect(details.capabilityFloor).toBe('small');
    expect(details.defaultModel).toBe('brain-27b');
  });

  it('floor=medium lifts an 8b default onto the 27b', async () => {
    await useSmallDefault();
    const session = await startStep('review', { capabilityFloor: 'medium' });
    expect(session?.model).toBe('brain-27b');
    expect(session?.modelSource).toBe('capability-routing');
    expect(await routedEvents()).toHaveLength(1);
  });

  it('floor=medium keeps the default (pick === default → no override, no event)', async () => {
    const session = await startStep('review', { capabilityFloor: 'medium' });
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('an explicit Night Shift model default suppresses capability routing', async () => {
    await store.writeConfig({
      defaultModel: { 'llama-cpp': 'worker-8b' },
      nightShift: {
        modelOverride: { enabled: true, provider: 'llama-cpp', model: 'worker-8b' },
      },
    });
    const session = await startStep('review', { capabilityFloor: 'medium', nightShift: true });
    expect(session?.model).toBe('worker-8b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('no floor → no routing at all', async () => {
    const session = await startStep('build');
    expect(session?.model).toBe('brain-27b');
    expect(await routedEvents()).toHaveLength(0);
  });

  it('a frontmatter pin suppresses routing even with a floor', async () => {
    await useSmallDefault();
    await store.updateGezelSettings('worker', { model: 'pinned-2b' });
    const session = await startStep('review', { capabilityFloor: 'medium' });
    expect(session?.model).toBe('pinned-2b');
    expect(await routedEvents()).toHaveLength(0);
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
