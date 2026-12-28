import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

/**
 * The extraction cursor (`ChatSession.extractedUpTo`) says which messages
 * memory has read. It may move only past messages an extraction actually
 * read: an extraction that timed out or was refused read nothing, and moving
 * the cursor over it means those messages are never read at all.
 */

const TEST_TIMEOUT_MS = 30_000;
const LESSON = 'GEZEL/PREF: Run the test suite before saying a fix works.';

let home: string;
let store: Store;
let manager: ChatManager;
let mock: MockProvider;
let saves: Array<{ scope: string; id: string; text: string; kind?: string }>;
let historyEvents: Array<{ kind: string; details?: Record<string, unknown> }>;

async function boot(providerName: 'ollama' | 'copilot'): Promise<void> {
  home = await mkdtemp(join(tmpdir(), 'gezel-mem-cursor-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: providerName });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  saves = [];
  historyEvents = [];
  const memory = {
    save: async (scope: string, id: string, text: string, kind?: string) => {
      saves.push({ scope, id, text, ...(kind ? { kind } : {}) });
      return { status: 'saved' as const };
    },
    search: async () => [],
    searchAll: async () => [],
    reindex: async () => 0,
    getRecent: async () => '',
  } as unknown as MemoryManager;
  mock = new MockProvider({ name: providerName });
  manager = new ChatManager({
    store,
    events: new ChatEventBus(),
    memory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [[providerName, mock]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
    history: {
      log: async (event: { kind: string; details?: Record<string, unknown> }) => {
        historyEvents.push(event);
      },
    } as unknown as import('../history/manager.js').HistoryManager,
  });
}

afterEach(async () => {
  vi.useRealTimers();
  delete process.env.GEZEL_DISABLE_MEMORY_EXTRACTION;
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
});

const backgroundSends = () =>
  mock.calls.filter((c) => c.kind === 'send' && c.sendOpts?.queue?.lane === 'background');

const cursorOf = async (sessionId: string) =>
  (await store.findSessionById(sessionId))?.extractedUpTo ?? 0;

/** One user turn with a scripted reply, and no automatic extraction after it. */
async function quietTurn(sessionId: string, text: string): Promise<void> {
  process.env.GEZEL_DISABLE_MEMORY_EXTRACTION = '1';
  mock.script(`reply to ${text}`);
  await manager.send(sessionId, text);
  await manager.drainBackground();
  delete process.env.GEZEL_DISABLE_MEMORY_EXTRACTION;
}

describe('ChatManager — the extraction cursor after a failed extraction', () => {
  describe('on a heavy (local) provider', () => {
    beforeEach(async () => {
      await boot('ollama');
      vi.useFakeTimers();
    });

    /** Five turns: ten messages, which is when a local provider's extraction is due. */
    async function sendUntilCadenceMet(sessionId: string): Promise<void> {
      for (let i = 0; i < 5; i++) {
        mock.script(`reply-${i}`);
        await manager.send(sessionId, `turn ${i}`);
        await manager.drainBackground();
      }
    }

    it(
      'keeps the cursor when the one-shot fails, and reads the same messages on the next try',
      async () => {
        const session = await manager.createSession({ gezelId: 'ada' });
        await sendUntilCadenceMet(session.id);

        mock.scriptSendFailure('one-shot timed out after 30s');
        await vi.advanceTimersByTimeAsync(15_000);
        await manager.drainBackground();
        expect(backgroundSends()).toHaveLength(1);
        expect(await cursorOf(session.id)).toBe(0);
        expect(saves).toEqual([]);

        // Inside the back-off the next turn does not ask the provider again.
        mock.script('reply-5');
        await manager.send(session.id, 'turn 5');
        await vi.advanceTimersByTimeAsync(15_000);
        await manager.drainBackground();
        expect(backgroundSends()).toHaveLength(1);

        // After it, the retry reads everything since the cursor: all 14 messages.
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        mock.script('reply-6', LESSON);
        await manager.send(session.id, 'turn 6');
        await vi.advanceTimersByTimeAsync(15_000);
        await manager.drainBackground();
        const retry = backgroundSends()[1];
        expect(retry?.prompt).toContain('User: turn 0');
        expect(retry?.prompt).toContain('User: turn 6');
        expect(saves.map((s) => s.text)).toEqual(['Run the test suite before saying a fix works.']);
        expect(await cursorOf(session.id)).toBe(14);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'gives the one-shot long enough to wait out the engine’s quiet window',
      async () => {
        const session = await manager.createSession({ gezelId: 'ada' });
        await sendUntilCadenceMet(session.id);
        mock.script('NONE');
        await vi.advanceTimersByTimeAsync(15_000);
        await manager.drainBackground();
        // The quiet window is three minutes; 30 s ran out before dispatch.
        expect(backgroundSends()[0]?.sendOpts?.timeoutMs).toBeGreaterThan(3 * 60_000);
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe('on a cloud provider', () => {
    beforeEach(async () => {
      await boot('copilot');
    });

    it('moves the cursor when the model finds nothing worth keeping', async () => {
      const session = await manager.createSession({ gezelId: 'ada' });
      mock.script('hello there', 'NONE');
      await manager.send(session.id, 'hello');
      await manager.drainBackground();
      expect(await cursorOf(session.id)).toBe(2);
      expect(saves).toEqual([]);
    });

    it('keeps the short budget a cloud call needs', async () => {
      const session = await manager.createSession({ gezelId: 'ada' });
      mock.script('hello there', 'NONE');
      await manager.send(session.id, 'hello');
      await manager.drainBackground();
      expect(backgroundSends()[0]?.sendOpts?.timeoutMs).toBeLessThanOrEqual(30_000);
    });
  });
});

describe('ChatManager — extraction on request', () => {
  beforeEach(async () => {
    await boot('ollama');
  });

  it('reads a short session the automatic pass would never reach', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests before you say a fix works.');
    expect(backgroundSends()).toHaveLength(0);

    mock.script(LESSON);
    const result = await manager.extractSessionMemoriesNow(session.id);
    expect(result).toMatchObject({ outcome: 'extracted', saved: 1, duplicates: 0 });
    expect(result?.memories).toEqual([
      { scope: 'gezel', kind: 'pref', text: 'Run the test suite before saying a fix works.' },
    ]);
    expect(saves).toEqual([
      {
        scope: 'gezel',
        id: 'ada',
        text: 'Run the test suite before saying a fix works.',
        kind: 'pref',
      },
    ]);
    expect(await cursorOf(session.id)).toBe(2);
    // It is not housekeeping: nothing holds it behind a quiet window.
    expect(backgroundSends()[0]?.sendOpts?.queue?.ambient).toBeUndefined();
  });

  it('leaves the cursor alone when the model call fails, so asking again works', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests before you say a fix works.');

    mock.scriptSendFailure('engine dropped the connection');
    const failed = await manager.extractSessionMemoriesNow(session.id);
    expect(failed).toMatchObject({ outcome: 'failed', error: 'engine dropped the connection' });
    expect(await cursorOf(session.id)).toBe(0);

    mock.script(LESSON);
    expect(await manager.extractSessionMemoriesNow(session.id)).toMatchObject({
      outcome: 'extracted',
      saved: 1,
    });
    expect(await cursorOf(session.id)).toBe(2);
  });

  it('has nothing to read the second time', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests before you say a fix works.');
    mock.script(LESSON);
    await manager.extractSessionMemoriesNow(session.id);
    expect(await manager.extractSessionMemoriesNow(session.id)).toMatchObject({
      outcome: 'nothing',
    });
    expect(backgroundSends()).toHaveLength(1);
  });

  it('answers null for a session that does not exist', async () => {
    expect(await manager.extractSessionMemoriesNow('no-such-session')).toBeNull();
  });

  it('previews a transcript without saving or touching any session', async () => {
    mock.script(
      [
        'USER/PREF: The person wants dates written day first.',
        'PROJECT/DECISION: The newsletter goes out on Thursdays.',
      ].join('\n'),
    );
    const result = await manager.previewMemoryExtraction({
      gezelId: 'ada',
      projectId: 'default',
      messages: [
        { role: 'user', content: 'Write dates day first. We send on Thursdays.', at: 'now' },
        { role: 'assistant', content: 'Understood.', at: 'now' },
      ],
      personMemory: true,
    });
    expect(result.outcome).toBe('extracted');
    expect(result.memories.map((m) => `${m.scope}/${m.kind}`)).toEqual([
      'user/pref',
      'project/decision',
    ]);
    expect(saves).toEqual([]);
  });
});

/** Back-date a session so the catch-up pass sees it as quiet. */
async function quietFor(sessionId: string, ms: number): Promise<void> {
  const record = await store.findSessionById(sessionId);
  if (!record) throw new Error('no session');
  await store.mutateSession(record.gezelId, record.id, (fresh) => {
    fresh.lastActivityAt = new Date(Date.now() - ms).toISOString();
  });
}

describe('ChatManager — reading finished conversations into memory', () => {
  beforeEach(async () => {
    await boot('ollama');
  });

  it('reads a short conversation once it has been quiet a while', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests before you say a fix works.');
    // Too fresh: someone may still be typing.
    expect(await manager.runMemoryCatchUp()).toEqual({ read: 0, failed: 0, waiting: 0 });

    await quietFor(session.id, 30 * 60_000);
    mock.script(LESSON);
    expect(await manager.runMemoryCatchUp()).toEqual({ read: 1, failed: 0, waiting: 0 });
    expect(saves.map((s) => s.text)).toEqual(['Run the test suite before saying a fix works.']);
    const stored = await store.findSessionById(session.id);
    expect(stored?.extractedUpTo).toBe(2);
    expect(stored?.extractedAt).toBeDefined();
    // It is housekeeping: it waits for the engine's quiet window.
    expect(backgroundSends()[0]?.sendOpts?.queue?.ambient).toBe(true);
    // Read once, never again.
    expect(await manager.runMemoryCatchUp()).toEqual({ read: 0, failed: 0, waiting: 0 });
  });

  it('leaves conversations older than a fortnight alone', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests first.');
    await quietFor(session.id, 20 * 24 * 60 * 60_000);
    expect(await manager.runMemoryCatchUp()).toEqual({ read: 0, failed: 0, waiting: 0 });
    expect(backgroundSends()).toHaveLength(0);
  });

  it('drops status lines from a conversation read a day or more later', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Staging is down today. Also, always run the tests first.');
    await quietFor(session.id, 3 * 24 * 60 * 60_000);
    mock.script(['PROJECT/STATUS: Staging is down today.', LESSON].join('\n'));
    await manager.runMemoryCatchUp();
    expect(saves.map((s) => s.kind)).toEqual(['pref']);
  });

  it('runs under Scheduled engagement only while the night shift works', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests first.');
    await quietFor(session.id, 30 * 60_000);
    await store.writeConfig({ aiEngagementMode: 'scheduled' });
    let night = false;
    manager.setNightShiftProbe(() => night);
    expect((await manager.runMemoryCatchUp()).read).toBe(0);
    night = true;
    mock.script(LESSON);
    expect((await manager.runMemoryCatchUp()).read).toBe(1);
  });

  it('summarizes idle sessions under Scheduled engagement only while the night shift works', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'First question about the deploy.');
    await quietTurn(session.id, 'Second question about the deploy.');
    await quietFor(session.id, 2 * 24 * 60 * 60_000);
    await store.writeConfig({ aiEngagementMode: 'scheduled' });
    let night = false;
    manager.setNightShiftProbe(() => night);
    const summaries = () =>
      backgroundSends().filter((c) => String(c.prompt).includes('session-summarization system'));
    await manager.runIdleSummarizationSweep();
    expect(summaries()).toHaveLength(0);
    night = true;
    mock.script('NONE');
    await manager.runIdleSummarizationSweep();
    expect(summaries()).toHaveLength(1);
  });

  it('keeps messages sent while an idle session is being summarized', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'First question about the deploy.');
    await quietTurn(session.id, 'Second question about the deploy.');
    await quietFor(session.id, 2 * 24 * 60 * 60_000);
    vi.spyOn(manager, 'oneShotCompletion').mockImplementationOnce(async () => {
      await quietTurn(session.id, 'A third, sent during the summary.');
      return 'NONE';
    });

    await manager.runIdleSummarizationSweep();
    await quietTurn(session.id, 'A fourth, after it.');

    const stored = await store.findSessionById(session.id);
    expect(stored?.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
      'First question about the deploy.',
      'Second question about the deploy.',
      'A third, sent during the summary.',
      'A fourth, after it.',
    ]);
    // Only the four messages the summary was given count as summarized.
    expect(stored?.summarizedUpTo).toBe(4);
  });

  it('does not archive a session again that was reopened while it was summarized', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'First question about the deploy.');
    await quietTurn(session.id, 'Second question about the deploy.');
    vi.spyOn(manager, 'oneShotCompletion').mockImplementationOnce(async () => {
      await store.mutateSession('ada', session.id, (fresh) => {
        fresh.archived = false;
      });
      return 'NONE';
    });

    await manager.archiveSession(session.id);
    await manager.drainBackground();

    const stored = await store.findSessionById(session.id);
    expect(stored?.archived).toBe(false);
    expect(stored?.summarizedUpTo).toBe(4);
  });

  it('does nothing under Reactive engagement or with memory upkeep switched off', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests first.');
    await quietFor(session.id, 30 * 60_000);
    manager.setNightShiftProbe(() => true);
    await store.writeConfig({ aiEngagementMode: 'reactive' });
    expect((await manager.runMemoryCatchUp()).read).toBe(0);
    await store.writeConfig({
      aiEngagementMode: 'proactive',
      memory: { maintenance: { enabled: false } },
    });
    expect((await manager.runMemoryCatchUp()).read).toBe(0);
    expect(backgroundSends()).toHaveLength(0);
  });

  it('reads a few per pass, newest first', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const session = await manager.createSession({ gezelId: 'ada' });
      await quietTurn(session.id, `Conversation number ${i} about tests.`);
      await quietFor(session.id, (60 - i) * 60_000);
      ids.push(session.id);
    }
    for (let i = 0; i < 8; i++) mock.script('NONE');
    expect(await manager.runMemoryCatchUp()).toEqual({ read: 6, failed: 0, waiting: 2 });
    // The two oldest wait for the next pass.
    expect((await store.findSessionById(ids[0]!))?.extractedUpTo ?? 0).toBe(0);
    expect((await store.findSessionById(ids[7]!))?.extractedUpTo).toBe(2);
  });
});

describe('ChatManager — what memory extraction leaves behind', () => {
  beforeEach(async () => {
    await boot('ollama');
  });

  it('records a history entry when it saves something or fails, not when it finds nothing', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'hello');
    mock.script('NONE');
    await manager.extractSessionMemoriesNow(session.id);
    expect(historyEvents.filter((e) => e.kind === 'memory.extracted')).toEqual([]);

    await quietTurn(session.id, 'Always run the tests first.');
    mock.script(LESSON);
    await manager.extractSessionMemoriesNow(session.id);
    await quietTurn(session.id, 'And keep commits small.');
    mock.scriptSendFailure('engine dropped the connection');
    await manager.extractSessionMemoriesNow(session.id);
    await manager.drainBackground();
    expect(
      historyEvents
        .filter((e) => e.kind === 'memory.extracted')
        .map((e) => [e.details?.outcome, e.details?.saved, e.details?.trigger]),
    ).toEqual([
      ['extracted', 1, 'request'],
      ['failed', 0, 'request'],
    ]);
  });

  it('says when it last read a gezel’s conversations and how many wait', async () => {
    const read = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(read.id, 'Always run the tests first.');
    mock.script(LESSON);
    await manager.extractSessionMemoriesNow(read.id);
    const waiting = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(waiting.id, 'Something else.');
    const status = await manager.memoryStatus('ada');
    expect(status.waitingSessions).toBe(1);
    expect(status.waitingMessages).toBe(2);
    expect(status.lastReadAt).toBe((await store.findSessionById(read.id))?.extractedAt);
  });

  it('asks the extraction one-shot not to think first', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    await quietTurn(session.id, 'Always run the tests first.');
    mock.script('NONE');
    await manager.extractSessionMemoriesNow(session.id);
    const creates = mock.calls.filter((c) => c.kind === 'create');
    const oneShot = creates.find((c) =>
      String(c.opts?.systemMessage ?? '').includes('single self-contained prompt'),
    );
    expect(oneShot?.opts?.tuning?.reasoning?.enableThinking).toBe(false);
  });
});
