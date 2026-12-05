import type { ChatMessage } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  buildExtractionPrompt,
  extractMemories,
  mayWritePersonMemory,
  parseExtractedLine,
  parseExtractionReply,
} from './extractor.js';
import type { MemoryManager } from './manager.js';

describe('parseExtractedLine', () => {
  it('parses full SCOPE/KIND tags', () => {
    expect(parseExtractedLine('PROJECT/FACT: Sessions are stored as JSON.')).toEqual({
      scope: 'project',
      kind: 'fact',
      text: 'Sessions are stored as JSON.',
    });
    expect(parseExtractedLine('GEZEL/PREF: User prefers terse replies.')).toEqual({
      scope: 'gezel',
      kind: 'pref',
      text: 'User prefers terse replies.',
    });
    expect(parseExtractedLine('PROJECT/STATUS: API key currently missing.')).toEqual({
      scope: 'project',
      kind: 'status',
      text: 'API key currently missing.',
    });
  });

  it('is case-insensitive and tolerant of spacing around the tag', () => {
    expect(parseExtractedLine('project / decision : Chose sqlite-vec.')).toEqual({
      scope: 'project',
      kind: 'decision',
      text: 'Chose sqlite-vec.',
    });
    expect(parseExtractedLine('Gezel/Pref:User likes tabs.')).toEqual({
      scope: 'gezel',
      kind: 'pref',
      text: 'User likes tabs.',
    });
  });

  it('strips leading bullets and numbering from tagged lines', () => {
    expect(parseExtractedLine('- PROJECT/FACT: Bulleted anyway.')).toEqual({
      scope: 'project',
      kind: 'fact',
      text: 'Bulleted anyway.',
    });
    expect(parseExtractedLine('2. GEZEL/PREF: Numbered anyway.')).toEqual({
      scope: 'gezel',
      kind: 'pref',
      text: 'Numbered anyway.',
    });
  });

  it('routes kind-only tags: PREF → user, CORRECTION/EXAMPLE → gezel, others → project', () => {
    expect(parseExtractedLine('PREF: Short commit messages.')).toEqual({
      scope: 'user',
      kind: 'pref',
      text: 'Short commit messages.',
    });
    expect(parseExtractedLine('CORRECTION: "Estoy cansado", not "soy cansado".')).toEqual({
      scope: 'gezel',
      kind: 'correction',
      text: '"Estoy cansado", not "soy cansado".',
    });
    expect(parseExtractedLine('USER/EXAMPLE: A two-line summary first worked well.')).toEqual({
      scope: 'user',
      kind: 'example',
      text: 'A two-line summary first worked well.',
    });
    expect(parseExtractedLine('DECISION: Use Hono for routing.')).toEqual({
      scope: 'project',
      kind: 'decision',
      text: 'Use Hono for routing.',
    });
    expect(parseExtractedLine('STATUS: Build currently failing on CI.')).toEqual({
      scope: 'project',
      kind: 'status',
      text: 'Build currently failing on CI.',
    });
  });

  it('falls back to project/fact for untagged lines', () => {
    expect(parseExtractedLine('The deploy script lives in scripts/deploy.sh.')).toEqual({
      scope: 'project',
      kind: 'fact',
      text: 'The deploy script lives in scripts/deploy.sh.',
    });
  });

  it('drops untagged scraps a prose reply leaves between its sentences', () => {
    // Every one of these sat in a project's memory as a "fact".
    for (const scrap of ['Agent:', 'Scope/kind', 'goodbye.', 'Coin words', '## Memories']) {
      expect(parseExtractedLine(scrap)).toBeNull();
    }
    expect(parseExtractedLine('Here are the memories I found:')).toBeNull();
  });

  it('keeps a tagged line however short it is', () => {
    expect(parseExtractedLine('USER/PREF: No emojis.')).toEqual({
      scope: 'user',
      kind: 'pref',
      text: 'No emojis.',
    });
    expect(parseExtractedLine('CORRECTION: "recieve" → "receive".')?.scope).toBe('gezel');
  });

  it('drops empty lines and the NONE sentinel', () => {
    expect(parseExtractedLine('')).toBeNull();
    expect(parseExtractedLine('   ')).toBeNull();
    expect(parseExtractedLine('NONE')).toBeNull();
    expect(parseExtractedLine('- NONE')).toBeNull();
  });
});

function recordingMemory(): {
  memory: MemoryManager;
  saves: Array<{ scope: string; id: string; text: string; kind: string | undefined }>;
  sources: unknown[];
} {
  const saves: Array<{ scope: string; id: string; text: string; kind: string | undefined }> = [];
  const sources: unknown[] = [];
  const memory = {
    save: async (scope: string, id: string, text: string, kind?: string, source?: unknown) => {
      saves.push({ scope, id, text, kind });
      sources.push(source);
      return { status: 'saved' as const };
    },
  } as unknown as MemoryManager;
  return { memory, saves, sources };
}

const msg = (role: 'user' | 'assistant', content: string): ChatMessage => ({
  role,
  content,
  at: 'now',
});

const messages: ChatMessage[] = [
  msg('user', 'Please set up the deploy pipeline.'),
  msg('assistant', 'Done — I added scripts/deploy.sh.'),
];

describe('extractMemories routing', () => {
  it('routes each scope to its own owner and records where every line came from', async () => {
    const { memory, saves, sources } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () =>
        'PROJECT/FACT: Deploy pipeline lives in scripts/deploy.sh.\nGEZEL/PREF: User prefers concise status updates.\nUSER/FACT: The user lives in Utrecht.\n',
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
      personMemory: true,
    });
    expect(sources).toEqual([
      { project: 'proj-1', gezel: 'ada' },
      { project: 'proj-1', gezel: 'ada' },
      { project: 'proj-1', gezel: 'ada' },
    ]);
    expect(saves).toEqual([
      {
        scope: 'project',
        id: 'proj-1',
        text: 'Deploy pipeline lives in scripts/deploy.sh.',
        kind: 'fact',
      },
      {
        scope: 'gezel',
        id: 'ada',
        text: 'User prefers concise status updates.',
        kind: 'pref',
      },
      { scope: 'user', id: 'user', text: 'The user lives in Utrecht.', kind: 'fact' },
    ]);
  });

  it('does not read a compaction summary as a new message', async () => {
    // The summary sits in the thread after the turns it stands for, and those
    // turns were already read: the same memories would be drawn twice.
    const { memory } = recordingMemory();
    const summary: ChatMessage = {
      ...msg('assistant', '[Earlier in this conversation, summarized: SUMMARY-TEXT]'),
      synthetic: 'compaction-summary',
    };
    const prompts: string[] = [];
    const oneShot = async (prompt: string) => {
      prompts.push(prompt);
      return 'NONE';
    };

    await extractMemories({
      messages: [...messages, summary, msg('user', 'And add a rollback step.')],
      extractedUpTo: 2,
      oneShot,
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    await extractMemories({
      messages: [...messages, summary],
      extractedUpTo: 2,
      oneShot,
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    // One that opens the thread replaced its turns, and is all there is of them.
    await extractMemories({
      messages: [summary, msg('user', 'Carry on from there.')],
      extractedUpTo: 0,
      oneShot,
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('And add a rollback step.');
    expect(prompts[0]).not.toContain('SUMMARY-TEXT');
    expect(prompts[1]).toContain('SUMMARY-TEXT');
  });

  it('keeps lines about the person with the gezel unless person memory is allowed', async () => {
    // Person memory reaches every gezel's prompt in every project, so a
    // transcript that is not the person's own conversation (a task step, a
    // third-party app's chat) writes what it learned to the gezel instead —
    // where it went before person memory existed. Off is the default.
    const reply = 'USER/FACT: The user lives in Utrecht.\nPREF: Short commit messages.\n';
    for (const personMemory of [undefined, false]) {
      const { memory, saves } = recordingMemory();
      await extractMemories({
        messages,
        extractedUpTo: 0,
        oneShot: async () => reply,
        memory,
        gezelId: 'ada',
        projectId: 'proj-1',
        ...(personMemory === undefined ? {} : { personMemory }),
      });
      expect(saves).toEqual([
        { scope: 'gezel', id: 'ada', text: 'The user lives in Utrecht.', kind: 'fact' },
        { scope: 'gezel', id: 'ada', text: 'Short commit messages.', kind: 'pref' },
      ]);
    }

    const { memory, saves } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () => reply,
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
      personMemory: true,
    });
    expect(saves.map((s) => [s.scope, s.id])).toEqual([
      ['user', 'user'],
      ['user', 'user'],
    ]);
  });

  /**
   * A model that repeats its instructions instead of answering hands back the
   * prompt's own few-shot examples — correctly tagged, so they parse and save
   * as if the crew had remembered them, and then ride into later prompts as
   * recalled context. Wild-caught in unified search, where "Sessions are
   * stored as JSON files under the data directory." came back four times for
   * an unrelated query.
   */
  it('stores nothing when the reply is the prompt echoed back', async () => {
    const { memory, saves } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async (prompt) => `Mock reply: ${prompt}`,
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(saves).toEqual([]);
  });

  it('rejects the prompt’s own examples when only they come back', async () => {
    const { memory, saves } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () =>
        [
          'PROJECT/FACT: Sessions are stored as JSON files under the data directory.',
          'PROJECT/DECISION: Chose sqlite-vec over Vectra for the memory index.',
          'GEZEL/PREF: The user prefers terse replies without emojis.',
          'PROJECT/STATUS: The OpenAI API key is currently missing from config.',
          // The one genuine line in the reply must still survive.
          'PROJECT/FACT: Deploy pipeline lives in scripts/deploy.sh.',
        ].join('\n'),
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(saves).toEqual([
      {
        scope: 'project',
        id: 'proj-1',
        text: 'Deploy pipeline lives in scripts/deploy.sh.',
        kind: 'fact',
      },
    ]);
  });

  it('saves nothing on NONE', async () => {
    const { memory, saves } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () => 'NONE',
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(saves).toEqual([]);
  });

  it('prompt identifies itself and excludes completion status', async () => {
    let prompt = '';
    const { memory } = recordingMemory();
    await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async (p) => {
        prompt = p;
        return 'NONE';
      },
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(prompt).toContain('memory extraction system');
    expect(prompt).toContain('Do NOT record task or project completion');
  });
});

describe('extractMemories cursor windows', () => {
  const six: ChatMessage[] = [
    msg('user', 'turn-one question'),
    msg('assistant', 'turn-one answer'),
    msg('user', 'turn-two question'),
    msg('assistant', 'turn-two answer'),
    msg('user', 'turn-three question'),
    msg('assistant', 'turn-three answer'),
  ];

  it('puts only post-cursor messages under New messages, with 2 prior as context', async () => {
    let prompt = '';
    const { memory } = recordingMemory();
    await extractMemories({
      messages: six,
      extractedUpTo: 4,
      oneShot: async (p) => {
        prompt = p;
        return 'NONE';
      },
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    const [before, after] = prompt.split('New messages:');
    expect(after).toContain('turn-three question');
    expect(after).toContain('turn-three answer');
    expect(after).not.toContain('turn-two');
    expect(before).toContain('Earlier context');
    expect(before).toContain('turn-two question');
    expect(before).toContain('turn-two answer');
    expect(before).not.toContain('turn-one');
  });

  it('omits the context block when the cursor is 0', async () => {
    let prompt = '';
    const { memory } = recordingMemory();
    await extractMemories({
      messages: six,
      extractedUpTo: 0,
      oneShot: async (p) => {
        prompt = p;
        return 'NONE';
      },
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(prompt).not.toContain('Earlier context');
    expect(prompt).toContain('turn-one question');
    expect(prompt).toContain('turn-three answer');
  });

  it('no-ops when nothing is past the cursor', async () => {
    let called = false;
    const { memory } = recordingMemory();
    await extractMemories({
      messages: six,
      extractedUpTo: 6,
      oneShot: async () => {
        called = true;
        return 'NONE';
      },
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(called).toBe(false);
  });

  it('no-ops when the cursor is beyond the transcript length', async () => {
    let called = false;
    const { memory } = recordingMemory();
    await extractMemories({
      messages: six,
      extractedUpTo: 99,
      oneShot: async () => {
        called = true;
        return 'NONE';
      },
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(called).toBe(false);
  });
});

describe('extractMemories when the one-shot does not answer', () => {
  it('rethrows a cancellation so the caller keeps its cursor', async () => {
    const { memory, saves } = recordingMemory();
    const cancelled = Object.assign(new Error('service shutting down'), { name: 'AbortError' });
    await expect(
      extractMemories({
        messages,
        extractedUpTo: 0,
        oneShot: async () => {
          throw cancelled;
        },
        memory,
        gezelId: 'ada',
        projectId: 'proj-1',
      }),
    ).rejects.toBe(cancelled);
    expect(saves).toEqual([]);
  });

  it('reports an ordinary failure as failed instead of throwing', async () => {
    const { memory, saves } = recordingMemory();
    await expect(
      extractMemories({
        messages,
        extractedUpTo: 0,
        oneShot: async () => {
          throw new Error('one-shot timed out after 30s');
        },
        memory,
        gezelId: 'ada',
        projectId: 'proj-1',
      }),
    ).resolves.toEqual({
      outcome: 'failed',
      memories: [],
      saved: 0,
      duplicates: 0,
      error: 'one-shot timed out after 30s',
    });
    expect(saves).toEqual([]);
  });

  it('reports a failed save as failed, so the lines are read again', async () => {
    const memory = {
      save: async () => {
        throw new Error('disk full');
      },
    } as unknown as MemoryManager;
    const result = await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () => 'PROJECT/FACT: The deploy script lives in scripts/deploy.sh.',
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(result).toMatchObject({ outcome: 'failed', error: 'disk full' });
  });
});

describe('extractMemories outcome', () => {
  const run = (reply: string, extra: Partial<Parameters<typeof extractMemories>[0]> = {}) => {
    const recorded = recordingMemory();
    const budgets: number[] = [];
    return extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async (_prompt, timeoutMs) => {
        budgets.push(timeoutMs);
        return reply;
      },
      memory: recorded.memory,
      gezelId: 'ada',
      projectId: 'proj-1',
      ...extra,
    }).then((result) => ({ result, saves: recorded.saves, budgets }));
  };

  it('counts what was saved and what was already known', async () => {
    const recorded = recordingMemory();
    let call = 0;
    const memory = {
      save: async (...args: Parameters<MemoryManager['save']>) => {
        await recorded.memory.save(...args);
        return { status: call++ === 0 ? ('saved' as const) : ('duplicate' as const) };
      },
    } as unknown as MemoryManager;
    const result = await extractMemories({
      messages,
      extractedUpTo: 0,
      oneShot: async () =>
        'PROJECT/FACT: The deploy script lives in scripts/deploy.sh.\nGEZEL/PREF: Keep deploy steps in one script.',
      memory,
      gezelId: 'ada',
      projectId: 'proj-1',
    });
    expect(result).toMatchObject({ outcome: 'extracted', saved: 1, duplicates: 1 });
    expect(result.memories.map((m) => m.scope)).toEqual(['project', 'gezel']);
  });

  it('reads NONE and an empty reply as nothing', async () => {
    for (const reply of ['NONE', '   ', '']) {
      expect((await run(reply)).result.outcome).toBe('nothing');
    }
  });

  it('saves nothing on a dry run but still says what it would keep', async () => {
    const { result, saves } = await run('GEZEL/PREF: Keep deploy steps in one script.', {
      dryRun: true,
    });
    expect(saves).toEqual([]);
    expect(result).toMatchObject({ outcome: 'extracted', saved: 0, duplicates: 0 });
    expect(result.memories).toEqual([
      { scope: 'gezel', kind: 'pref', text: 'Keep deploy steps in one script.' },
    ]);
  });

  it('gives the one-shot 30 s unless the caller names a budget', async () => {
    expect((await run('NONE')).budgets).toEqual([30_000]);
    expect((await run('NONE', { timeoutMs: 300_000 })).budgets).toEqual([300_000]);
  });
});

/**
 * Replies in the shapes real models gave to coding and writing feedback, and
 * where each line has to land for the feedback to be used again: the
 * person's standing preferences in their own memory (every gezel is shown
 * it), craft lessons with the gezel, the rest with the project.
 */
describe('parseExtractionReply on coding and writing feedback', () => {
  const routed = (reply: string, personMemory = true) =>
    parseExtractionReply(reply, { personMemory }).memories.map(
      (m) => `${m.scope}/${m.kind}: ${m.text}`,
    );

  it('routes a well-formed reply', () => {
    expect(
      routed(
        [
          'USER/PREF: The user wants named exports only, never default exports.',
          'GEZEL/CORRECTION: "export default function" was wrong here; use a named export.',
          'GEZEL/EXAMPLE: Writing the failing test first got the fix accepted in one pass.',
          'PROJECT/DECISION: The parser stays dependency-free so it can ship in the CLI.',
          'PROJECT/STATUS: The CSV fixtures are missing a header row right now.',
        ].join('\n'),
      ),
    ).toEqual([
      'user/pref: The user wants named exports only, never default exports.',
      'gezel/correction: "export default function" was wrong here; use a named export.',
      'gezel/example: Writing the failing test first got the fix accepted in one pass.',
      'project/decision: The parser stays dependency-free so it can ship in the CLI.',
      'project/status: The CSV fixtures are missing a header row right now.',
    ]);
  });

  it('routes a small model’s bulleted, kind-only reply the same way', () => {
    expect(
      routed(
        [
          '1. PREF: No em dashes in anything written for the newsletter.',
          '- CORRECTION: "utilize" should be "use".',
          '* DECISION: Dates are written day first, as in 4 December 2026.',
        ].join('\n'),
      ),
    ).toEqual([
      'user/pref: No em dashes in anything written for the newsletter.',
      'gezel/correction: "utilize" should be "use".',
      'project/decision: Dates are written day first, as in 4 December 2026.',
    ]);
  });

  it('keeps what a task step learned about the person with the gezel', () => {
    expect(routed('USER/PREF: The user wants named exports only.', false)).toEqual([
      'gezel/pref: The user wants named exports only.',
    ]);
  });

  it('keeps the sentences of a prose reply and drops its headings', () => {
    expect(
      routed(
        [
          'Here is what is worth remembering:',
          '',
          'Memories',
          'The reviewer asked for sentence-case headings throughout the guide.',
        ].join('\n'),
      ),
    ).toEqual([
      'project/fact: The reviewer asked for sentence-case headings throughout the guide.',
    ]);
  });

  it('says when the reply is the prompt handed back', () => {
    const echo = buildExtractionPrompt(messages, 0) ?? '';
    expect(parseExtractionReply(echo)).toEqual({ memories: [], echoed: true });
  });
});

describe('buildExtractionPrompt', () => {
  it('is null when there is nothing past the cursor', () => {
    expect(buildExtractionPrompt(messages, messages.length)).toBeNull();
    expect(buildExtractionPrompt([msg('user', 'hi')], 0)).toBeNull();
  });

  it('asks for standing preferences, corrections and worked examples by name', () => {
    const prompt = buildExtractionPrompt(messages, 0) ?? '';
    for (const tag of ['USER', 'GEZEL', 'PROJECT', 'PREF', 'CORRECTION', 'EXAMPLE']) {
      expect(prompt).toContain(tag);
    }
    expect(prompt).toContain('User: Please set up the deploy pipeline.');
  });
});

describe('mayWritePersonMemory', () => {
  const chat = (overrides: Partial<Parameters<typeof mayWritePersonMemory>[0]> = {}) => ({
    messages: [msg('user', 'I just moved to Utrecht.'), msg('assistant', 'Welcome to Utrecht!')],
    ...overrides,
  });

  it('allows the person’s own conversation', () => {
    expect(mayWritePersonMemory(chat())).toBe(true);
  });

  it('refuses task steps, visitors, consultations, and mirrored app conversations', () => {
    expect(mayWritePersonMemory(chat({ taskRef: 'default/4' }))).toBe(false);
    expect(mayWritePersonMemory(chat({ visitorAccess: true }))).toBe(false);
    expect(mayWritePersonMemory(chat({ consultationMode: true }))).toBe(false);
    expect(
      mayWritePersonMemory(
        chat({
          source: {
            kind: 'external',
            appId: 'pi',
            appName: 'Pi',
            externalConversationId: 'pi-1',
            readOnly: true,
          },
        }),
      ),
    ).toBe(false);
  });

  it('refuses a window holding any turn the person did not start', () => {
    const answered = (user: ChatMessage): ChatMessage[] => [
      msg('user', 'I just moved to Utrecht.'),
      msg('assistant', 'Welcome!'),
      user,
      msg('assistant', 'Noted.'),
    ];
    const machine: ChatMessage[] = [
      { ...msg('user', 'Summarize the inbox.'), from: { gezelId: 'meester', gezelName: 'Bram' } },
      { ...msg('user', 'Seed the reaction.'), origin: 'system' },
      { ...msg('user', 'Resume the turn.'), hidden: true },
    ];
    for (const user of machine) {
      expect(mayWritePersonMemory({ messages: answered(user) })).toBe(false);
    }
  });

  it('counts a message the person typed while the last turn ran as their own', () => {
    // `nudge` marks a message queued mid-turn from the composer, not a
    // runtime nudge: someone typing ahead of a slow local model is still
    // the person talking.
    const messages: ChatMessage[] = [
      msg('user', 'I just moved to Utrecht.'),
      { ...msg('user', 'Also, keep commit messages short.'), nudge: true },
      msg('assistant', 'Noted, both.'),
    ];
    expect(mayWritePersonMemory({ messages })).toBe(true);
  });

  it('judges only the unextracted window, starting at the turn its first reply answers', () => {
    const messages: ChatMessage[] = [
      { ...msg('user', 'Summarize the inbox.'), from: { gezelId: 'meester', gezelName: 'Bram' } },
      msg('assistant', 'The inbox says the owner lives in Utrecht.'),
      msg('user', 'Thanks. I prefer short replies.'),
      msg('assistant', 'Understood.'),
    ];
    // Past the other gezel's turn: the window is the person's alone.
    expect(mayWritePersonMemory({ messages, extractedUpTo: 2 })).toBe(true);
    // A cursor between that turn and its reply still counts the turn it answers.
    expect(mayWritePersonMemory({ messages, extractedUpTo: 1 })).toBe(false);
    expect(mayWritePersonMemory({ messages, extractedUpTo: 0 })).toBe(false);
  });
});
