import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { FORCEFIT_MARKER } from './context-forcefit.js';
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

// Every session build starts a real gezel-mcp child (about 1 s, more on a
// busy CI runner), and a forced fit rebuilds the session, so one test can
// start three. This file runs in the parallel unit lane, whose 5 s default
// left the two-turn test at 4 s on an ordinary CI run and over it on a slow one.
const TURNS = { timeout: 30_000 };

async function setupOllamaManager(
  context: { numCtx: number; promptChars: () => number },
  providerName: 'ollama' | 'anthropic' = 'ollama',
) {
  const home = await mkdtemp(join(tmpdir(), 'gezel-ctx-recovery-test-'));
  const store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: 'copilot' });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  await store.writeConfig({ provider: providerName });
  const events = new ChatEventBus();
  const mock = new MockProvider({ name: providerName });
  mock.ollamaContextConfig = context;
  const manager = new ChatManager({
    store,
    events,
    memory: noopMemory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [[providerName, mock]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
  return { home, store, events, manager, mock };
}

describe('ChatManager — when a summary cannot make room', TURNS, () => {
  it('cuts the largest message in what the model is sent, and leaves the saved thread whole', async () => {
    // Three messages are too few to summarize, so the deterministic fit is
    // the only thing between this thread and an overflow. It used to rewrite
    // the saved transcript: the person's own long message was cut on disk.
    let promptChars = 0;
    const { home, manager, events, mock, store } = await setupOllamaManager({
      numCtx: 1_000,
      promptChars: () => promptChars,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      const at = new Date().toISOString();
      const pasted = `PASTE-START ${'lorem ipsum '.repeat(830)} PASTE-END`;
      seeded!.messages.push(
        { role: 'user', content: pasted, at },
        { role: 'assistant', content: 'Read it.', at },
      );
      await store.writeSession(seeded!);
      await manager.reset(session.id);
      // The prompt the session reports: the paste, a reply, and a little more.
      promptChars = 10_400;
      const eventTypes: string[] = [];
      events.subscribe(session.id, (event) => eventTypes.push(event.type));
      mock.script('main reply', 'NONE');

      const reply = await manager.send(session.id, 'continue please');

      expect(reply.content).toBe('main reply');
      expect(eventTypes).toContain('context_warning');
      expect(eventTypes).not.toContain('context_compacted');
      const record = await store.getSession('ada', session.id);
      const saved = record?.messages.find((m) => m.content.startsWith('PASTE-START'));
      expect(saved?.content).toBe(pasted);
      expect(record?.compactionCount).toBeUndefined();
      const rebuilt = mock.calls.filter((call) => call.kind === 'create').at(-1);
      const replayed = rebuilt?.opts?.priorMessages?.find((m) =>
        m.content.startsWith('PASTE-START'),
      );
      expect(replayed?.content).toContain(FORCEFIT_MARKER.trim());
      expect(replayed?.content.endsWith('PASTE-END')).toBe(true);
      expect(replayed!.content.length).toBeLessThan(3_300);
      // The person is told what the model read, in the reply's own notices.
      expect(reply.warnings).toEqual([
        'Shortened 1 long earlier message in what the model read, so this turn fits its context window. Your thread is unchanged.',
      ]);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('ChatManager — how much a forced fit takes', TURNS, () => {
  const at = new Date().toISOString();
  const creates = (mock: MockProvider) => mock.calls.filter((call) => call.kind === 'create');

  it('cuts nothing more when the summary already made the room', async () => {
    // The budget used to be the threshold less an "overhead" read off the
    // live session before the summary ran. That overhead held everything the
    // summary was about to remove, so the new summary was cut straight away.
    let promptChars = 0;
    const { home, manager, events, mock, store } = await setupOllamaManager({
      numCtx: 8_000,
      promptChars: () => promptChars,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      for (let i = 0; i < 10; i++) {
        seeded!.messages.push({ role: 'user', content: `q${i} ${'x'.repeat(300)}`, at });
        seeded!.messages.push({ role: 'assistant', content: `a${i} ${'y'.repeat(300)}`, at });
      }
      await store.writeSession(seeded!);
      await manager.reset(session.id);
      // 40,000 characters of prompt, most of it tool output the thread's own
      // messages do not account for. The rebuilt session is small.
      const built = creates(mock).length;
      promptChars = 40_000;
      const original = mock.ollamaContextConfig!;
      mock.ollamaContextConfig = {
        numCtx: original.numCtx,
        promptChars: () => (creates(mock).length > built + 1 ? 6_000 : promptChars),
      };
      const summary = `- ${'what happened so far. '.repeat(120)}`;
      const warnings: string[] = [];
      events.subscribe(session.id, (event) => {
        if (event.type === 'warning') warnings.push(event.message);
      });
      mock.script(summary, 'reply', 'NONE');

      const reply = await manager.send(session.id, 'continue please');

      expect(reply.content).toBe('reply');
      expect(warnings.filter((w) => w.startsWith('Shortened'))).toEqual([]);
      const replayedWhole = creates(mock).some((call) =>
        call.opts?.priorMessages?.some((m) => m.content.includes(summary.trim())),
      );
      expect(replayedWhole).toBe(true);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('does not count the message being sent, which no fit can shorten', async () => {
    // A first message larger than the window was "cut" in the fitted copy,
    // dropped from the replay as the pending message, and sent whole: the
    // session was rebuilt and the person told a message had been shortened.
    const { home, manager, mock } = await setupOllamaManager({
      numCtx: 8_000,
      promptChars: () => 200,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const built = creates(mock).length;
      mock.script('reply', 'NONE');

      const reply = await manager.send(session.id, `PASTE ${'lorem ipsum '.repeat(6_000)}`);

      expect(reply.content).toBe('reply');
      expect(reply.warnings ?? []).toEqual([]);
      expect(creates(mock).length).toBeLessThanOrEqual(built + 1);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('takes more on the next turn than it already took, from the same uncut thread', async () => {
    // The saved thread is never cut, so a second fit starts from the whole
    // paste again. Read against a session that already held the cut copy, the
    // old budget took almost nothing the second time.
    let promptChars = 0;
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 8_000,
      promptChars: () => promptChars,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      const pasted = `PASTE-START ${'lorem ipsum '.repeat(2_500)} PASTE-END`;
      seeded!.messages.push(
        { role: 'user', content: pasted, at },
        { role: 'assistant', content: 'Read it.', at },
      );
      await store.writeSession(seeded!);
      await manager.reset(session.id);
      const replayedPaste = () =>
        creates(mock)
          .at(-1)
          ?.opts?.priorMessages?.find((m) => m.content.startsWith('PASTE-START'))?.content ?? '';

      promptChars = 31_000;
      mock.script('first reply', 'NONE');
      await manager.send(session.id, 'continue please');
      const afterFirst = replayedPaste().length;
      expect(afterFirst).toBeLessThan(pasted.length);
      expect(afterFirst).toBeGreaterThan(10_000);

      // The fitted session grew a little past the threshold again.
      promptChars = 23_500;
      mock.script('second reply', 'NONE');
      await manager.send(session.id, 'and again');
      const afterSecond = replayedPaste().length;
      expect(afterSecond).toBeLessThan(afterFirst - 3_000);
      const record = await store.getSession('ada', session.id);
      expect(record?.messages.find((m) => m.content.startsWith('PASTE-START'))?.content).toBe(
        pasted,
      );
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('ChatManager — an Anthropic thread, which is replayed whole every turn', TURNS, () => {
  async function seededThread(context: { numCtx: number; promptChars: () => number }) {
    const setup = await setupOllamaManager(context, 'anthropic');
    const session = await setup.manager.createSession({ gezelId: 'ada' });
    const seeded = await setup.store.getSession('ada', session.id);
    const at = new Date().toISOString();
    for (let i = 0; i < 10; i++) {
      seeded!.messages.push({ role: 'user', content: `q${i}`, at });
      seeded!.messages.push({ role: 'assistant', content: `a${i}`, at });
    }
    await setup.store.writeSession(seeded!);
    await setup.manager.reset(session.id);
    return { ...setup, sessionId: session.id };
  }

  it('is compacted before a turn that would start over the limit', async () => {
    let promptChars = 0;
    const { home, manager, events, mock, store, sessionId } = await seededThread({
      numCtx: 200_000,
      promptChars: () => promptChars,
    });
    try {
      promptChars = 760_000;
      const eventTypes: string[] = [];
      events.subscribe(sessionId, (event) => eventTypes.push(event.type));
      mock.script('- what happened so far', 'reply', 'NONE');

      const reply = await manager.send(sessionId, 'continue please');

      expect(reply.content).toBe('reply');
      expect(eventTypes).toContain('context_window');
      expect(eventTypes).toContain('context_compacted');
      const record = await store.getSession('ada', sessionId);
      expect(record?.contextWindow).toBe(200_000);
      expect(record?.compactionCount).toBe(1);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('recovers from "prompt is too long" instead of failing every turn from then on', async () => {
    const { home, manager, events, mock, store, sessionId } = await seededThread({
      numCtx: 200_000,
      promptChars: () => 400,
    });
    try {
      const eventTypes: string[] = [];
      events.subscribe(sessionId, (event) => eventTypes.push(event.type));
      mock.scriptSendFailure(
        "This conversation no longer fits the model's context window (prompt is too long: 215000 tokens > 200000 maximum).",
        { code: 'context-overflow' },
      );
      mock.script('- what happened so far', 'recovered reply', 'NONE');

      const reply = await manager.send(sessionId, 'continue please');

      expect(reply.content).toBe('recovered reply');
      expect(eventTypes).toContain('context_compacted');
      const record = await store.getSession('ada', sessionId);
      expect(record?.compactionCount).toBe(1);
      // Every message is still in the thread, with the summary among them.
      expect(record?.messages.filter((m) => /^[qa]\d$/.test(m.content))).toHaveLength(20);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('ChatManager — when the engine refuses a prompt as too large', TURNS, () => {
  it('compacts, rebuilds and retries the turn once', async () => {
    // The estimate said the thread fit; the engine's own count said it did
    // not. The refusal is the only signal that case ever produces.
    const { home, manager, events, mock, store } = await setupOllamaManager({
      numCtx: 100_000,
      promptChars: () => 400,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      const at = new Date().toISOString();
      for (let i = 0; i < 10; i++) {
        seeded!.messages.push({ role: 'user', content: `q${i}`, at });
        seeded!.messages.push({ role: 'assistant', content: `a${i}`, at });
      }
      await store.writeSession(seeded!);
      await manager.reset(session.id);
      const eventTypes: string[] = [];
      events.subscribe(session.id, (event) => eventTypes.push(event.type));
      mock.scriptSendFailure(
        'request (120000 tokens) exceeds the available context size (100000 tokens), try increasing it',
      );
      mock.script('- what happened so far', 'recovered reply', 'NONE');

      const reply = await manager.send(session.id, 'continue please');

      expect(reply.content).toBe('recovered reply');
      expect(eventTypes).toContain('context_compacted');
      const record = await store.getSession('ada', session.id);
      expect(record?.compactionCount).toBe(1);
      expect(record?.messages.some((m) => m.synthetic === 'compaction-summary')).toBe(true);
    } finally {
      await manager.drainBackground();
      await manager.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});
