import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatEventBus } from '../chat/events.js';
import { ChatManager } from '../chat/manager.js';
import { Store } from '../fs/store.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { USER_MEMORY_ID } from './daily-markdown.js';
import { runLessonsDistillation } from './lessons.js';
import { MemoryManager } from './manager.js';

/**
 * The whole path a piece of feedback travels, on real files with a scripted
 * model: said in one conversation, read into memory, distilled into lessons,
 * and present in the system prompt of a new conversation in another project.
 * Each stage has its own tests; this one fails when two stages stop meeting.
 */

const SIX_LESSONS = [
  'GEZEL/PREF: Write the failing test before changing the code it covers.',
  'GEZEL/CORRECTION: "export default" was wrong for this codebase; modules use named exports.',
  'GEZEL/PREF: Keep a function under forty lines; split it when it grows past that.',
  'GEZEL/EXAMPLE: Naming the file and line in a review comment got the fix made without a second round.',
  'GEZEL/PREF: Say what was not verified instead of implying it was.',
  'GEZEL/PREF: Read the existing helper before writing a second one that does the same thing.',
];

let home: string;
let store: Store;
let memory: MemoryManager;
let manager: ChatManager;
let mock: MockProvider;
let previousEmbeddings: string | undefined;
let previousExtraction: string | undefined;

beforeAll(async () => {
  // Markdown is the source of truth; the vector cache is not under test here.
  previousEmbeddings = process.env.GEZEL_DISABLE_EMBEDDINGS;
  process.env.GEZEL_DISABLE_EMBEDDINGS = '1';
  // Extraction runs when this test asks, not after each scripted turn.
  previousExtraction = process.env.GEZEL_DISABLE_MEMORY_EXTRACTION;
  process.env.GEZEL_DISABLE_MEMORY_EXTRACTION = '1';

  home = await mkdtemp(join(tmpdir(), 'gezel-memory-loop-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: 'copilot' });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Alpha' });
  await store.createProject({ name: 'Beta' });
  memory = new MemoryManager(store);
  mock = new MockProvider({ name: 'copilot' });
  manager = new ChatManager({
    store,
    events: new ChatEventBus(),
    memory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [['copilot', mock]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
});

afterAll(async () => {
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore('GEZEL_DISABLE_EMBEDDINGS', previousEmbeddings);
  restore('GEZEL_DISABLE_MEMORY_EXTRACTION', previousExtraction);
});

const entryTexts = async (scope: 'gezel' | 'project' | 'user', id: string) =>
  (await memory.allEntries(scope, id)).map((entry) => `${entry.kind}: ${entry.text}`);

/** The system prompt the provider was given for the newest chat session. */
function latestSystemPrompt(): string {
  const creates = mock.calls.filter((call) => call.kind === 'create');
  const chat = creates.filter((call) =>
    (call.opts?.systemMessage ?? '').includes('your "about" document'),
  );
  return chat.at(-1)?.opts?.systemMessage ?? '';
}

describe('feedback from one conversation reaches the next', () => {
  it('reads a taught session into the three memories it belongs in', async () => {
    const session = await manager.createSession({ gezelId: 'ada', projectId: 'alpha' });
    mock.script('Understood. I will keep to that.');
    await manager.send(
      session.id,
      'Two things. Tests first, always. And I want named exports, never a default export.',
    );
    await manager.drainBackground();

    mock.script(
      [
        'USER/PREF: The user wants named exports, never a default export.',
        ...SIX_LESSONS,
        'PROJECT/DECISION: Alpha keeps its parser free of dependencies.',
      ].join('\n'),
    );
    const result = await manager.extractSessionMemoriesNow(session.id);
    expect(result).toMatchObject({ outcome: 'extracted', saved: 8, duplicates: 0 });

    expect(await entryTexts('user', USER_MEMORY_ID)).toEqual([
      'pref: The user wants named exports, never a default export.',
    ]);
    expect(await entryTexts('project', 'alpha')).toEqual([
      'decision: Alpha keeps its parser free of dependencies.',
    ]);
    const own = await entryTexts('gezel', 'ada');
    expect(own).toHaveLength(SIX_LESSONS.length);
    expect(own).toContain('pref: Write the failing test before changing the code it covers.');
    const stored = await store.findSessionById(session.id);
    expect(stored?.extractedUpTo).toBe(stored?.messages.length);
  });

  it('does not save the same lesson twice when it is taught again', async () => {
    const session = await manager.createSession({ gezelId: 'ada', projectId: 'alpha' });
    mock.script('Yes, as before.');
    await manager.send(session.id, 'Remember: tests first.');
    await manager.drainBackground();
    mock.script(SIX_LESSONS[0]!);
    expect(await manager.extractSessionMemoriesNow(session.id)).toMatchObject({
      outcome: 'extracted',
      saved: 0,
      duplicates: 1,
    });
    expect(await entryTexts('gezel', 'ada')).toHaveLength(SIX_LESSONS.length);
  });

  it('shows the gezel its new standing notes before any distillation has run', async () => {
    const session = await manager.createSession({ gezelId: 'ada', projectId: 'beta' });
    mock.script('Sure.');
    await manager.send(session.id, 'Write a function that adds two numbers.');
    await manager.drainBackground();
    const prompt = latestSystemPrompt();
    expect(prompt).toContain('### Lessons from past work');
    expect(prompt).toContain('Recent notes, not yet folded into your lessons:');
    expect(prompt).toContain('- Write the failing test before changing the code it covers.');
  });

  it('distills the gezel’s notes into lessons, leaving the project’s facts out of the input', async () => {
    let prompt = '';
    const result = await runLessonsDistillation({
      store,
      memory,
      oneShot: async (text) => {
        prompt = text;
        return [
          '- Write the failing test before changing the code it covers.',
          '- Modules use named exports, never a default export.',
          '- Say what was not verified instead of implying it was.',
        ].join('\n');
      },
      config: await store.readConfig(),
      gezelId: 'ada',
    });
    expect(result).toEqual({ updated: true });
    // Lessons are distilled from what the gezel learned, not from Alpha's memory.
    expect(prompt).toContain('Write the failing test before changing the code it covers.');
    expect(prompt).not.toContain('Alpha keeps its parser free of dependencies.');
    expect(await store.readMemoryLessons('ada')).toContain('named exports');
  });

  it('opens a conversation in another project with the lessons and the person’s notes in its prompt', async () => {
    const session = await manager.createSession({ gezelId: 'ada', projectId: 'beta' });
    mock.script('Here is the module.');
    await manager.send(session.id, 'Write a small module that parses a CSV line.');
    await manager.drainBackground();

    const prompt = latestSystemPrompt();
    expect(prompt).toContain('### Lessons from past work');
    expect(prompt).toContain('- Modules use named exports, never a default export.');
    expect(prompt).toContain('### About the person');
    expect(prompt).toContain('The user wants named exports, never a default export.');
    // Distilled: the notes are in the lessons now, not listed beside them.
    expect(prompt).not.toContain('Recent notes, not yet folded into your lessons:');
    // One project's decision is not another's.
    expect(prompt).not.toContain('Alpha keeps its parser free of dependencies.');
  });

  it('keeps the person’s pinned lessons through the next distillation', async () => {
    const current = await store.readMemoryLessons('ada');
    await store.writeMemoryLessons(
      'ada',
      `## Pinned\n\n- Tabs, not spaces.\n\n## Learned\n\n${current}`,
    );
    // The next distillation needs notes it has not read.
    for (const text of ['Keep diffs small.', 'Name the file in a review.', 'Run the linter.']) {
      await memory.save('gezel', 'ada', text, 'pref');
    }
    await runLessonsDistillation({
      store,
      memory,
      oneShot: async () => '- Write the failing test first.',
      config: await store.readConfig(),
      gezelId: 'ada',
    });
    expect(await store.readMemoryLessons('ada')).toBe(
      '## Pinned\n\n- Tabs, not spaces.\n\n## Learned\n\n- Write the failing test first.\n',
    );
  });
});
