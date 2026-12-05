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

async function boot(providerName: 'ollama' | 'copilot'): Promise<void> {
  home = await mkdtemp(join(tmpdir(), 'gezel-mem-cursor-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: providerName });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  saves = [];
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
