import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import {
  type CompactionTranscriptMessage,
  compactionSummaryInputChars,
  compactionSummaryTimeoutMs,
  compactionTailCount,
  condenseEarlierTurns,
  midTurnHistoryKeepChars,
  renderCompactionTranscript,
} from './context-compaction.js';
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

type MockName = 'ollama' | 'copilot';

async function setupManager(
  providerName: MockName,
  context?: { numCtx: number; promptChars: () => number },
) {
  const home = await mkdtemp(join(tmpdir(), 'gezel-compact-now-test-'));
  const store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: 'copilot' });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  await store.writeConfig({ provider: providerName });
  const events = new ChatEventBus();
  const mock = new MockProvider({ name: providerName });
  if (context) mock.ollamaContextConfig = context;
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

const setupOllamaManager = (opts: { numCtx: number; promptChars: () => number }) =>
  setupManager('ollama', opts);

async function teardown(manager: ChatManager, home: string): Promise<void> {
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
}

/** Replace a fresh session's transcript, then make the manager read it from disk. */
async function seedMessages(
  manager: ChatManager,
  store: Store,
  messages: ChatMessage[],
  fields: { contextWindow?: number } = {},
): Promise<string> {
  const session = await manager.createSession({ gezelId: 'ada' });
  const seeded = await store.getSession('ada', session.id);
  seeded!.messages.push(...messages);
  if (fields.contextWindow) seeded!.contextWindow = fields.contextWindow;
  await store.writeSession(seeded!);
  await manager.reset(session.id);
  return session.id;
}

function turns(count: number, charsEach: number, at = new Date().toISOString()): ChatMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `turn-${i} ${'x'.repeat(charsEach)} end-${i}`,
    at,
  }));
}

/** The prompt the most recent summary one-shot was given. */
function summaryPrompt(mock: MockProvider): string {
  const call = mock.calls
    .filter(
      (c) => c.kind === 'send' && (c.rawPrompt ?? c.prompt ?? '').includes('You are summarizing'),
    )
    .at(-1);
  return call?.rawPrompt ?? call?.prompt ?? '';
}

const EARLIER_SUMMARY =
  '[Earlier in this conversation, summarized to fit the model context:\n\n## Decisions made\n- The launch codeword is HERON-42.]';

describe('ChatManager — manual context compaction', () => {
  it('compacts on demand from the context meter, off-turn', async () => {
    const { home, manager, events, mock, store } = await setupOllamaManager({
      numCtx: 1000,
      promptChars: () => 400,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      for (let i = 0; i < 20; i++) {
        seeded!.messages.push({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `message ${i} with enough text to be worth summarizing`,
          at: new Date().toISOString(),
        });
      }
      seeded!.contextWindow = 1000;
      seeded!.contextAutoCompactRatio = 0.7;
      seeded!.contextEstimatedTokens = 640;
      await store.writeSession(seeded!);
      await manager.reset(session.id);

      const eventTypes: string[] = [];
      events.subscribe(session.id, (event) => eventTypes.push(event.type));
      mock.script('- compacted bullet 1\n- compacted bullet 2');

      const result = await manager.compactSessionNow(session.id);

      expect(result.compacted).toBe(true);
      expect(result.removedCount).toBe(14);
      expect(eventTypes).toContain('context_compacted');
      const record = await store.getSession('ada', session.id);
      expect(record?.compactionCount).toBe(1);
      expect(
        record?.messages.filter((message) => message.synthetic === 'compaction-summary'),
      ).toHaveLength(1);
      // Nothing left the thread: the 20 messages are all there, in order,
      // with the summary sitting after the 14 it stands for.
      expect(record?.messages.map((m) => m.synthetic ?? m.content.split(' ', 2).join(' '))).toEqual(
        [
          ...Array.from({ length: 14 }, (_, i) => `message ${i}`),
          'compaction-summary',
          ...Array.from({ length: 6 }, (_, i) => `message ${14 + i}`),
        ],
      );
      expect(record?.contextEstimatedTokens).toBeUndefined();
      const [summary] = await store.listSessions({ gezelId: 'ada' });
      expect(summary?.transcriptTokens).toBeGreaterThan(0);
      expect(summary?.transcriptTokens).toBeLessThan(640);
    } finally {
      await teardown(manager, home);
    }
  });

  it('keeps a message that arrives while the summary is being written', async () => {
    // A task wrap-up is appended to a thread whenever its task finishes. The
    // summary was written back over the list read before the wait, so one
    // that landed during it was gone for good.
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 1000,
      promptChars: () => 400,
    });
    try {
      const sessionId = await seedMessages(manager, store, turns(20, 40), { contextWindow: 1000 });
      // Hold the summary until the wrap-up is on disk. A fixed sleep inside a
      // send delay raced the compaction on a loaded CI runner.
      const summary = mock.scriptStreamThenStall('- what happened so far');

      const compacting = manager.compactSessionNow(sessionId);
      await vi.waitFor(() => expect(summaryPrompt(mock)).not.toBe(''));
      const during = await store.getSession('ada', sessionId);
      during!.messages.push({
        role: 'assistant',
        content: 'WRAP-UP: the report is ready.',
        at: new Date().toISOString(),
      });
      await store.writeSession(during!);
      summary.release();
      const result = await compacting;

      expect(result.compacted).toBe(true);
      const record = await store.getSession('ada', sessionId);
      expect(record?.messages.at(-1)?.content).toBe('WRAP-UP: the report is ready.');
      expect(record?.messages.filter((m) => m.synthetic === 'compaction-summary')).toHaveLength(1);
      expect(record?.messages.filter((m) => m.content.startsWith('turn-'))).toHaveLength(20);
    } finally {
      await teardown(manager, home);
    }
  });

  it('refuses a thread with nothing older to fold', async () => {
    const { home, manager, store } = await setupOllamaManager({
      numCtx: 1000,
      promptChars: () => 100,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      const seeded = await store.getSession('ada', session.id);
      seeded!.contextWindow = 1000;
      await store.writeSession(seeded!);
      await manager.reset(session.id);

      await expect(manager.compactSessionNow(session.id)).resolves.toEqual({
        compacted: false,
        reason: 'too-short',
      });
    } finally {
      await teardown(manager, home);
    }
  });

  it('leaves a session the store can still read when no context window was ever measured', async () => {
    // The marker's window is a positive integer in the session schema. With
    // none measured the compactor wrote 0, and the next start skipped the
    // whole session as invalid: the thread vanished from the app.
    const { home, manager, mock, store } = await setupManager('ollama');
    try {
      const sessionId = await seedMessages(manager, store, turns(20, 40));
      mock.script('- kept');

      const result = await manager.compactSessionNow(sessionId);

      expect(result.compacted).toBe(true);
      const reread = await new Store({ home }).getSession('ada', sessionId);
      expect(reread).not.toBeNull();
      const marker = reread?.messages.find((m) => m.synthetic === 'compaction-summary');
      expect(marker?.content).toContain('- kept');
      expect(marker?.contextCompaction).toBeUndefined();
    } finally {
      await teardown(manager, home);
    }
  });

  it('refuses a provider that keeps the history itself, and deletes nothing', async () => {
    const { home, manager, mock, store } = await setupManager('copilot');
    try {
      const sessionId = await seedMessages(manager, store, turns(20, 40));

      await expect(manager.compactSessionNow(sessionId)).resolves.toEqual({
        compacted: false,
        reason: 'unsupported',
      });

      const record = await store.getSession('ada', sessionId);
      expect(record?.messages.filter((m) => m.content.startsWith('turn-'))).toHaveLength(20);
      expect(summaryPrompt(mock)).toBe('');
    } finally {
      await teardown(manager, home);
    }
  });
});

describe('ChatManager — the thread after a compaction', () => {
  it('shows the model the summary and the last six, not the turns before it', async () => {
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const sessionId = await seedMessages(manager, store, turns(20, 40), {
        contextWindow: 32_768,
      });
      mock.script('- kept', 'next reply', 'NONE');
      await manager.compactSessionNow(sessionId);

      await manager.send(sessionId, 'carry on');

      const rebuilt = mock.calls.filter((call) => call.kind === 'create').at(-1);
      const replayed = rebuilt?.opts?.priorMessages?.map((m) => m.content) ?? [];
      expect(replayed[0]).toContain('- kept');
      expect(replayed.some((content) => content.startsWith('turn-13 '))).toBe(false);
      expect(replayed.filter((content) => content.startsWith('turn-'))).toHaveLength(6);
      const record = await store.getSession('ada', sessionId);
      expect(record?.messages.filter((m) => m.content.startsWith('turn-'))).toHaveLength(20);
    } finally {
      await teardown(manager, home);
    }
  });

  it('keeps earlier summaries in the thread and folds only from the latest one', async () => {
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const sessionId = await seedMessages(manager, store, turns(20, 40), {
        contextWindow: 32_768,
      });
      mock.script('- first summary');
      await manager.compactSessionNow(sessionId);
      const again = await store.getSession('ada', sessionId);
      again!.messages.push(...turns(10, 40).map((m) => ({ ...m, content: `later-${m.content}` })));
      await store.writeSession(again!);
      await manager.reset(sessionId);
      mock.script('- second summary');

      const second = await manager.compactSessionNow(sessionId);

      // In view were the first summary, its six kept turns and ten new ones.
      expect(second).toMatchObject({ compacted: true, removedCount: 11, compactionCount: 2 });
      const record = await store.getSession('ada', sessionId);
      const summaries = record?.messages.filter((m) => m.synthetic === 'compaction-summary');
      expect(summaries?.map((m) => m.content.includes('second'))).toEqual([false, true]);
      expect(record?.messages).toHaveLength(32);
      expect(summaryPrompt(mock)).toContain('- first summary');
      const tail = record?.messages.slice(-6).map((m) => m.content.split(' ')[0]);
      expect(tail).toEqual([
        'later-turn-4',
        'later-turn-5',
        'later-turn-6',
        'later-turn-7',
        'later-turn-8',
        'later-turn-9',
      ]);
    } finally {
      await teardown(manager, home);
    }
  });
});

describe('ChatManager — what a compaction summary is made from', () => {
  it('carries an earlier summary into the next one when the folded range is far over budget', async () => {
    // 60 turns of 1,500 characters is ~90K against a 26K input budget. The
    // earlier summary is the oldest message, so a newest-first cut dropped
    // it first: the second compaction forgot everything the first one kept.
    // An even share of 26K across 54 turns is under 600 characters, too
    // little to be worth a line, so the oldest of them are left out.
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const at = new Date().toISOString();
      const sessionId = await seedMessages(
        manager,
        store,
        [
          { role: 'assistant', content: EARLIER_SUMMARY, at, synthetic: 'compaction-summary' },
          ...turns(60, 1_500, at),
        ],
        { contextWindow: 32_768 },
      );
      mock.script('## Decisions made\n- The launch codeword is HERON-42.');

      const result = await manager.compactSessionNow(sessionId);

      expect(result.compacted).toBe(true);
      const prompt = summaryPrompt(mock);
      expect(prompt).toContain('Earlier summary: ## Decisions made');
      expect(prompt).toContain('HERON-42');
      // The newest folded turn is #53: the last six stay verbatim.
      expect(prompt).toContain('end-53');
      expect(prompt).toContain('left out here for length');
      expect(prompt.length).toBeLessThan(compactionSummaryInputChars(32_768) + 4_000);
    } finally {
      await teardown(manager, home);
    }
  });

  it('keeps the opening request on a first compaction', async () => {
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const at = new Date().toISOString();
      const sessionId = await seedMessages(
        manager,
        store,
        [
          {
            role: 'user',
            content: 'Build the tide table for Port Ellen, in feet, never metres.',
            at,
          },
          { role: 'assistant', content: 'Understood.', at },
          ...turns(60, 1_500, at),
        ],
        { contextWindow: 32_768 },
      );
      mock.script('- summary');

      await manager.compactSessionNow(sessionId);

      expect(summaryPrompt(mock)).toContain('User: Build the tide table for Port Ellen');
    } finally {
      await teardown(manager, home);
    }
  });

  it('summarizes a pasted document that is larger than the whole budget', async () => {
    // One message over the budget used to leave only the "earlier turns
    // truncated" marker, so the summary was written from nothing.
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 8_192,
      promptChars: () => 400,
    });
    try {
      const at = new Date().toISOString();
      const pasted = `SPEC-START ${'lorem ipsum '.repeat(4_000)} SPEC-END`;
      const sessionId = await seedMessages(
        manager,
        store,
        [
          { role: 'user', content: 'First, a question about tides.', at },
          { role: 'assistant', content: 'Here is the answer.', at },
          { role: 'user', content: pasted, at },
          ...turns(6, 40, at),
        ],
        { contextWindow: 8_192 },
      );
      mock.script('- summary');

      await manager.compactSessionNow(sessionId);

      const prompt = summaryPrompt(mock);
      expect(prompt).toContain('SPEC-START');
      expect(prompt).toContain('SPEC-END');
      expect(prompt).toContain('characters left out for length');
      expect(prompt).toContain('User: First, a question about tides.');
    } finally {
      await teardown(manager, home);
    }
  });

  it('tells the summarizer which tools ran and which failed', async () => {
    const { home, manager, mock, store } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const at = new Date().toISOString();
      const sessionId = await seedMessages(
        manager,
        store,
        [
          { role: 'user', content: 'Fix the parser and run the tests.', at },
          {
            role: 'assistant',
            content: 'Done.',
            at,
            toolCalls: [
              { name: 'write_file', durationMs: 1, success: true, path: 'src/parser.ts' },
              {
                name: 'run_package_script',
                durationMs: 1,
                success: false,
                argsSummary: 'script: "test"',
                errorMessage: 'exit 1:\n3 tests failed',
              },
            ],
          },
          ...turns(8, 40, at),
        ],
        { contextWindow: 32_768 },
      );
      mock.script('- summary');

      await manager.compactSessionNow(sessionId);

      expect(summaryPrompt(mock)).toContain(
        '[Tools used: write_file src/parser.ts; run_package_script script: "test" (failed: exit 1: 3 tests failed)]',
      );
    } finally {
      await teardown(manager, home);
    }
  });
});

describe('ChatManager — mid-turn condensation of earlier turns', () => {
  /** The callback the manager hands a local session, called as the session would. */
  async function condense(
    numCtx: number,
    priorMessages: Array<{ role: string; content: string }>,
    replacedChars?: number,
  ) {
    const { home, manager, events, mock } = await setupOllamaManager({
      numCtx,
      promptChars: () => 400,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      mock.script('hello', 'NONE');
      await manager.send(session.id, 'hi');
      const requestCompaction = mock.calls.filter((c) => c.kind === 'create').at(-1)
        ?.opts?.requestCompaction;
      expect(requestCompaction).toBeTypeOf('function');
      const modes: Array<string | undefined> = [];
      events.subscribe(session.id, (event) => {
        if (event.type === 'context_compacted') modes.push(event.mode);
      });
      const result = await requestCompaction!({
        priorMessages,
        estimatedTokens: Math.floor(numCtx * 0.7),
        numCtx,
        ...(replacedChars !== undefined ? { replacedChars } : {}),
      });
      return { text: result?.syntheticContent ?? '', modes, declined: result === null };
    } finally {
      await teardown(manager, home);
    }
  }

  const prior = [
    { role: 'assistant', content: EARLIER_SUMMARY },
    ...turns(40, 2_000).map(({ role, content }) => ({ role, content })),
  ];

  it('keeps as much earlier conversation as a quarter of the window holds', async () => {
    // 82K characters of earlier turns fit a 131K window's share whole. The
    // flat 20,000-character cap kept the newest quarter of it.
    const large = await condense(131_072, prior);

    expect(large.modes).toEqual(['mid-turn']);
    expect(large.text).toContain('turn-0 ');
    expect(large.text).toContain('end-39');
    expect(large.text).not.toContain('left out here for length');
  });

  it('keeps less on a small window, but always the earlier summary', async () => {
    const small = await condense(8_192, prior);

    expect(small.text).toContain('HERON-42');
    expect(small.text).toContain('end-39');
    expect(small.text).not.toContain('turn-0 ');
    expect(small.text.length).toBeLessThan(midTurnHistoryKeepChars(8_192) + 400);
  });
});

describe('ChatManager — a mid-turn condensation that would free nothing', () => {
  it('is declined, and announces no compaction', async () => {
    const { home, manager, events, mock } = await setupOllamaManager({
      numCtx: 32_768,
      promptChars: () => 400,
    });
    try {
      const session = await manager.createSession({ gezelId: 'ada' });
      mock.script('hello', 'NONE');
      await manager.send(session.id, 'hi');
      const requestCompaction = mock.calls.filter((c) => c.kind === 'create').at(-1)
        ?.opts?.requestCompaction;
      const announced: string[] = [];
      events.subscribe(session.id, (event) => {
        if (event.type === 'context_compacted') announced.push(event.type);
      });
      const priorMessages = [
        { role: 'user', content: 'Codename HERON-42.' },
        { role: 'assistant', content: 'Understood.' },
      ];

      const result = await requestCompaction!({
        priorMessages,
        estimatedTokens: 18_566,
        numCtx: 32_768,
        replacedChars: 29,
      });

      expect(result).toBeNull();
      expect(announced).toEqual([]);
    } finally {
      await teardown(manager, home);
    }
  });
});

describe('condenseEarlierTurns', () => {
  const opening = { role: 'user', content: 'Codename HERON-42. Nautical miles only.' };
  const ack = { role: 'assistant', content: 'Understood.' };
  const charsOf = (messages: Array<{ content: string }>) =>
    messages.reduce((total, message) => total + message.content.length, 0);

  it('keeps what the turn has room for, the opening request first', () => {
    // The live case: a 32K window at 57% whose earlier turns are a short
    // request and a long paste. The fold's target leaves 8,550 characters,
    // and the paste, the one long turn, is cut to what the short ones leave.
    const prior = [
      opening,
      ack,
      { role: 'user', content: `notes ${'y'.repeat(15_900)}` },
      { role: 'assistant', content: 'noted' },
    ];

    const condensed = condenseEarlierTurns({
      priorMessages: prior,
      estimatedTokens: 18_566,
      numCtx: 32_768,
      replacedChars: charsOf(prior),
    });

    expect(condensed).toContain('User: Codename HERON-42. Nautical miles only.');
    expect(condensed).toContain('characters left out for length');
    expect(condensed?.endsWith('Gezel: noted')).toBe(true);
    expect(condensed!.length).toBeLessThanOrEqual(8_550);
    expect(condensed!.length).toBeGreaterThan(7_500);
  });

  it('sizes what it keeps at the session’s measured rate, not at four characters a token', () => {
    // 60,000 characters the engine counted as 24,000 tokens: 2.5 to the
    // token. Converted back at four, what stays looked 36,000 characters
    // larger than it is, no room was left, and the floor was all that was kept.
    const prior = [
      opening,
      ack,
      { role: 'user', content: `notes ${'y'.repeat(29_900)}` },
      { role: 'assistant', content: 'noted' },
    ];
    const args = {
      priorMessages: prior,
      estimatedTokens: 24_000,
      numCtx: 32_768,
      replacedChars: charsOf(prior),
    };

    const atFour = condenseEarlierTurns(args);
    const measured = condenseEarlierTurns({ ...args, promptChars: 60_000 });

    expect(atFour!.length).toBeLessThan(4_400);
    expect(measured!.length).toBeGreaterThan(8_000);
    expect(measured).toContain('User: Codename HERON-42. Nautical miles only.');
  });

  it('declines when the earlier turns are too small to matter', () => {
    expect(
      condenseEarlierTurns({
        priorMessages: [opening, ack],
        estimatedTokens: 18_566,
        numCtx: 32_768,
        replacedChars: charsOf([opening, ack]),
      }),
    ).toBeNull();
  });

  it('folds short text when the tool results going with it are large', () => {
    expect(
      condenseEarlierTurns({
        priorMessages: [opening, ack],
        estimatedTokens: 22_000,
        numCtx: 32_768,
        replacedChars: charsOf([opening, ack]) + 40_000,
      }),
    ).toBe('User: Codename HERON-42. Nautical miles only.\n\nGezel: Understood.');
  });

  it('keeps up to a quarter of the window when the session does not say what it replaces', () => {
    const prior = turns(40, 2_000).map(({ role, content }) => ({ role, content }));

    const condensed = condenseEarlierTurns({
      priorMessages: prior,
      estimatedTokens: 5_000,
      numCtx: 8_192,
    });

    expect(condensed).toContain('end-39');
    expect(condensed!.length).toBeLessThan(midTurnHistoryKeepChars(8_192) + 200);
  });
});

describe('renderCompactionTranscript', () => {
  const user = (content: string): CompactionTranscriptMessage => ({ role: 'user', content });
  const gezel = (content: string): CompactionTranscriptMessage => ({ role: 'assistant', content });

  it('renders everything in order when it fits', () => {
    expect(renderCompactionTranscript([user('one'), gezel('two'), user('three')], 10_000)).toBe(
      'User: one\n\nGezel: two\n\nUser: three',
    );
  });

  it('drops the middle, not the ends, and says how much', () => {
    const messages = [
      user('opening request'),
      ...Array.from({ length: 30 }, (_, i) => gezel(`filler-${i} ${'y'.repeat(900)}`)),
      user('newest question'),
    ];

    const text = renderCompactionTranscript(messages, 4_000);

    expect(text.startsWith('User: opening request\n\n(… ')).toBe(true);
    expect(text).toMatch(/\(… \d+ turns left out here for length …\)/);
    expect(text.endsWith('User: newest question')).toBe(true);
    expect(text).not.toContain('filler-0 ');
    expect(text.length).toBeLessThan(4_200);
  });

  it('keeps a short turn whole when long ones around it would take the budget', () => {
    // Newest-first gave three pasted documents the whole budget, and the
    // decision typed between them never reached the summarizer.
    const paste = (n: number) => user(`notes-${n} ${'filler '.repeat(2_300)} notes-end-${n}`);
    const messages = [
      gezel(EARLIER_SUMMARY),
      gezel('Noted.'),
      user('Decision: distances are always in nautical miles.'),
      gezel('Got it.'),
      paste(6),
      gezel('Read part 6.'),
      paste(7),
      gezel('Read part 7.'),
      paste(8),
    ];

    const text = renderCompactionTranscript(messages, 26_000);

    expect(text).toContain('User: Decision: distances are always in nautical miles.');
    expect(text).toContain('Gezel: Got it.');
    expect(text).toContain('HERON-42');
    for (const n of [6, 7, 8]) {
      expect(text).toContain(`notes-${n} `);
      expect(text).toContain(`notes-end-${n}`);
    }
    expect(text).toMatch(/characters left out for length/);
    expect(text).not.toContain('left out here for length');
    expect(text.length).toBeLessThanOrEqual(26_000);
    expect(text.length).toBeGreaterThan(24_000);
  });

  it('recognizes an earlier summary by its text when nothing flags it', () => {
    const messages = [
      gezel(EARLIER_SUMMARY),
      ...Array.from({ length: 30 }, (_, i) => user(`filler-${i} ${'y'.repeat(900)}`)),
    ];

    const text = renderCompactionTranscript(messages, 4_000);

    expect(text.startsWith('Earlier summary: ## Decisions made')).toBe(true);
    expect(text).toContain('HERON-42');
  });

  it('gives a turn with only tool calls a line of its own', () => {
    const text = renderCompactionTranscript(
      [
        user('read the config'),
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ name: 'read_file', durationMs: 1, success: true, path: 'gezel.md' }],
        },
      ],
      10_000,
    );

    expect(text).toBe('User: read the config\n\nGezel: [Tools used: read_file gezel.md]');
  });

  it('returns nothing for nothing', () => {
    expect(renderCompactionTranscript([], 10_000)).toBe('');
    expect(renderCompactionTranscript([gezel('   ')], 10_000)).toBe('');
  });
});

describe('compaction sizing', () => {
  it('scales what the summary reads with the window, within bounds', () => {
    expect(compactionSummaryInputChars(0)).toBe(20_000);
    expect(compactionSummaryInputChars(8_192)).toBe(8_000);
    expect(compactionSummaryInputChars(65_536)).toBe(52_428);
    expect(compactionSummaryInputChars(262_144)).toBe(80_000);
  });

  it('gives a longer read a longer deadline, up to five minutes', () => {
    expect(compactionSummaryTimeoutMs(0)).toBe(60_000);
    expect(compactionSummaryTimeoutMs(20_000)).toBe(60_000 + 6_250 * 30);
    expect(compactionSummaryTimeoutMs(80_000)).toBe(300_000);
  });

  it('leaves fewer messages verbatim when they are large, never fewer than the last exchange and what follows it', () => {
    const sized = (chars: number) => turns(10, chars).map(({ content }) => ({ content }));
    // A fifth of a 32K window is ~26,000 characters of tail.
    expect(compactionTailCount(sized(40), 32_768)).toBe(6);
    expect(compactionTailCount(sized(5_000), 32_768)).toBe(5);
    expect(compactionTailCount(sized(12_000), 32_768)).toBe(3);
    expect(compactionTailCount(sized(60_000), 32_768)).toBe(3);
    // No window measured: the plain count.
    expect(compactionTailCount(sized(12_000), 0)).toBe(6);
    // Tool results a rebuilt session replays count toward the tail's size.
    const withResults = Array.from({ length: 10 }, () => ({
      content: 'Done.',
      toolCalls: [
        { name: 'read_file', durationMs: 1, success: true, resultText: 'r'.repeat(9_000) },
      ],
    }));
    expect(compactionTailCount(withResults, 32_768)).toBe(3);
  });

  it('can be held to the plain count for comparison', () => {
    process.env.GEZEL_COMPACTION_TAIL_SHARE = '0';
    try {
      const large = turns(10, 12_000).map(({ content }) => ({ content }));
      expect(compactionTailCount(large, 32_768)).toBe(6);
    } finally {
      Reflect.deleteProperty(process.env, 'GEZEL_COMPACTION_TAIL_SHARE');
    }
  });

  it('keeps a quarter of the window mid-turn, in the units the check counts in', () => {
    expect(midTurnHistoryKeepChars(0)).toBe(20_000);
    expect(midTurnHistoryKeepChars(2_048)).toBe(4_000);
    expect(midTurnHistoryKeepChars(8_192)).toBe(8_192);
    expect(midTurnHistoryKeepChars(142_336)).toBe(142_336);
  });
});
