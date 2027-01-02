import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { OpenRouterConnection, OpenRouterProvider } from '../providers/openrouter/provider.js';
import { FAKE_KEY, FakeOpenRouter } from '../providers/openrouter/testing/fake-openrouter.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

const MODEL = 'anthropic/claude-sonnet-5.5';
const STOPPED = { deltas: [{ content: 'Once upon' }], neverEnds: true, cost: 0.004 };

let home: string;
let store: Store;
let events: ChatEventBus;
let fake: FakeOpenRouter;
let manager: ChatManager;

const noMemory = {
  save: async () => {},
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-stopped-cost-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: 'openrouter', defaultModel: { openrouter: MODEL } });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  events = new ChatEventBus();
  fake = new FakeOpenRouter();
  const connection = new OpenRouterConnection({
    apiKey: FAKE_KEY,
    readPreferences: async () => ({}),
    baseFetch: fake.fetch,
    version: '0.0.0',
    chargeWaitsMs: [20, 20, 20],
  });
  manager = new ChatManager({
    store,
    events,
    memory: noMemory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [['openrouter', new OpenRouterProvider(connection, MODEL)]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
});

afterEach(async () => {
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
});

async function stopOnceWriting(sessionId: string): Promise<void> {
  const writing = new Promise<void>((resolve) => {
    const off = events.subscribe(sessionId, (event) => {
      if (event.type !== 'delta') return;
      off();
      resolve();
    });
  });
  const turn = manager.send(sessionId, 'Tell me a long story.').catch(() => {});
  await writing;
  await manager.cancelInflight(sessionId);
  await turn;
}

/** The late cost has arrived, and whatever it was going to write has had time to land. */
async function costCounted(): Promise<void> {
  await vi.waitFor(() =>
    expect(manager.usageTracker.summary().providers.openrouter?.todayCost).toBeCloseTo(0.004),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const savedCosts = async (sessionId: string) =>
  (await store.getSession('ada', sessionId))!.messages
    .filter((message) => message.role === 'assistant')
    .map((message) => message.costUsd);

it('adds the cost of a stopped reply to that reply, and tells the open timeline', async () => {
  const session = await manager.createSession({ gezelId: 'ada' });
  fake.reply(STOPPED);
  const timeline: string[] = [];
  const listCharges = fake.holdCharges();
  await stopOnceWriting(session.id);
  expect(await savedCosts(session.id)).toEqual([undefined]);
  events.subscribeProject(session.projectId, ({ event }) => timeline.push(event.type));
  const turnsBefore = manager.usageTracker.summary().providers.openrouter?.totalTurns ?? 0;
  listCharges();
  await vi.waitFor(async () => expect(await savedCosts(session.id)).toEqual([0.004]));
  await vi.waitFor(() => expect(timeline).toEqual(['done']));
  const totals = manager.usageTracker.summary().providers.openrouter!;
  expect(totals.todayCost).toBeCloseTo(0.004);
  expect(totals.totalTurns).toBe(turnsBefore);
}, 20_000);

it('leaves the next reply, already on its way, with its own cost', async () => {
  const session = await manager.createSession({ gezelId: 'ada' });
  fake.reply(STOPPED, { deltas: [{ content: 'Short, then.' }], cost: 0.001 });
  const listCharges = fake.holdCharges();
  await stopOnceWriting(session.id);
  listCharges();
  await manager.send(session.id, 'Just one line, please.');
  await vi.waitFor(async () => expect(await savedCosts(session.id)).toEqual([0.004, 0.001]));
}, 20_000);

it('does not bring back a conversation deleted in the meantime', async () => {
  const session = await manager.createSession({ gezelId: 'ada' });
  fake.reply(STOPPED);
  const listCharges = fake.holdCharges();
  await stopOnceWriting(session.id);
  await manager.deleteSession(session.id);
  listCharges();
  await costCounted();
  expect(await store.getSession('ada', session.id)).toBeNull();
}, 20_000);

it('does not bring back a conversation whose cost arrives while it is being deleted', async () => {
  const session = await manager.createSession({ gezelId: 'ada' });
  fake.reply(STOPPED);
  const listCharges = fake.holdCharges();
  await stopOnceWriting(session.id);
  const deleteTranscript = store.deleteSessionWireTranscript.bind(store);
  vi.spyOn(store, 'deleteSessionWireTranscript').mockImplementation(async (...args) => {
    listCharges();
    await costCounted();
    await deleteTranscript(...args);
  });
  await manager.deleteSession(session.id);
  expect(await store.getSession('ada', session.id)).toBeNull();
}, 20_000);
