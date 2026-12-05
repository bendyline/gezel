import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../schemas/gezel.js';
import type { ChatSession } from '../schemas/session.js';
import {
  PORTABLE_EXTRACT_EVERY_N_MESSAGES,
  PortableMemoryExtraction,
} from './memory-extraction-host.js';
import { parseMemoryDay } from './memory-markdown.js';
import { portableFixture } from './test-files.js';

const NOW = Date.parse('2026-09-20T12:00:00Z');

function message(role: 'user' | 'assistant', content: string): ChatMessage {
  return { id: crypto.randomUUID(), role, content, at: '2026-09-20T11:00:00Z' };
}

async function setup(reply: () => Promise<string>, opts: { enabled?: boolean } = {}) {
  const { store } = portableFixture();
  await store.ensureLayout();
  const gezel = await store.createGezel({ name: 'Imre', role: 'Developer' });
  const project = await store.createProject({ name: 'House rules' });
  const prompts: string[] = [];
  let busy = false;
  const extraction = new PortableMemoryExtraction({
    store,
    complete: async (prompt) => {
      prompts.push(prompt);
      return reply();
    },
    turnActive: () => busy,
    now: () => NOW,
    ...(opts.enabled === false ? { enabled: false } : {}),
  });
  const session = (await store.createSession({
    gezelId: gezel.id,
    projectId: project.id,
  })) as ChatSession;
  const say = async (...turns: Array<[string, string]>) => {
    await store.mutateSession(gezel.id, session.id, (fresh) => {
      for (const [person, reply] of turns) {
        fresh.messages.push(message('user', person), message('assistant', reply));
      }
      fresh.lastActivityAt = new Date(NOW - 60_000).toISOString();
    });
    return (await store.getSession(gezel.id, session.id))!;
  };
  const notes = async (scope: 'gezel' | 'user' | 'project', id: string) => {
    const days = await store.listMemoryDays(scope, id);
    const texts: string[] = [];
    for (const day of days)
      for (const block of parseMemoryDay(await store.readMemoryDay(scope, id, day)))
        texts.push(`${block.kind}: ${block.text}`);
    return texts;
  };
  return {
    store,
    gezel,
    project,
    session,
    say,
    notes,
    prompts,
    extraction,
    setBusy: (value: boolean) => {
      busy = value;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('reading phone conversations into memory', () => {
  it('reads a conversation once two exchanges have gathered, with the desktop’s rules', async () => {
    const f = await setup(async () =>
      [
        'USER/PREF: The user wants named exports, never a default export.',
        'GEZEL/CORRECTION: "export default" was wrong here; use a named export.',
        'PROJECT/STATUS: The feature has been merged and deployed.',
      ].join('\n'),
    );
    const one = await f.say(['Named exports only, please.', 'Understood.']);
    f.extraction.noteTurn(one);
    await settle();
    expect(f.prompts).toHaveLength(0);

    const two = await f.say(['And never a default export.', 'Will do.']);
    expect(two.messages).toHaveLength(PORTABLE_EXTRACT_EVERY_N_MESSAGES);
    f.extraction.noteTurn(two);
    await settle();
    expect(f.prompts).toHaveLength(1);
    expect(await f.notes('user', 'user')).toEqual([
      'pref: The user wants named exports, never a default export.',
    ]);
    expect(await f.notes('gezel', f.gezel.id)).toEqual([
      'correction: "export default" was wrong here; use a named export.',
    ]);
    // Progress is the task system's, not memory's.
    expect(await f.notes('project', f.project.id)).toEqual([]);
    const stored = await f.store.getSession(f.gezel.id, f.session.id);
    expect(stored?.extractedUpTo).toBe(4);
    expect(stored?.extractedAt).toBeDefined();
  });

  it('leaves the cursor where it was when the call did not run', async () => {
    const f = await setup(async () => {
      throw new Error('the app was suspended');
    });
    const session = await f.say(['One.', 'A.'], ['Two.', 'B.']);
    expect(await f.extraction.read(session)).toBe(false);
    expect((await f.store.getSession(f.gezel.id, f.session.id))?.extractedUpTo).toBeUndefined();
  });

  it('carries a cursor that moved during a turn into the turn’s own save', async () => {
    const f = await setup(async () => 'NONE');
    const session = await f.say(['One.', 'A.'], ['Two.', 'B.']);
    f.setBusy(true);
    expect(await f.extraction.read(session)).toBe(true);
    // The turn saves the copy it loaded before the cursor moved.
    const stale = structuredClone(session);
    delete stale.extractedUpTo;
    f.extraction.applyCursor(stale);
    expect(stale.extractedUpTo).toBe(4);
  });

  it('reads the most recent short conversations when the app returns', async () => {
    const f = await setup(async () => 'GEZEL/PREF: Keep commits small.');
    await f.say(['Keep commits small.', 'Sure.']);
    await f.extraction.catchUp();
    await settle();
    expect(f.prompts).toHaveLength(1);
    expect(await f.notes('gezel', f.gezel.id)).toEqual(['pref: Keep commits small.']);
  });

  it('makes no call at all when the host has not turned it on', async () => {
    const f = await setup(async () => 'GEZEL/PREF: x.', { enabled: false });
    const session = await f.say(['One.', 'A.'], ['Two.', 'B.']);
    f.extraction.noteTurn(session);
    await f.extraction.catchUp();
    await settle();
    expect(f.prompts).toHaveLength(0);
  });

  // The packaged mobile contracts turn memory upkeep off this way so the Scribe
  // never takes one of their scripted completions.
  it('makes no call while memory upkeep is turned off', async () => {
    const f = await setup(async () => 'GEZEL/PREF: x.');
    await f.store.writeConfig({ memory: { maintenance: { enabled: false } } });
    const session = await f.say(['One.', 'A.'], ['Two.', 'B.']);
    f.extraction.noteTurn(session);
    await f.extraction.catchUp();
    await settle();
    expect(await f.extraction.read(session)).toBe(false);
    expect(f.prompts).toHaveLength(0);
  });

  it('makes no call while AI is switched off', async () => {
    const f = await setup(async () => 'GEZEL/PREF: x.');
    await f.store.writeConfig({ aiEngagementMode: 'off' });
    const session = await f.say(['One.', 'A.'], ['Two.', 'B.']);
    expect(await f.extraction.read(session)).toBe(false);
    expect(f.prompts).toHaveLength(0);
  });
});
