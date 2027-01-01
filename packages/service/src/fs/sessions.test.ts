import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatSession } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from './store.js';

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-session-test-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createGezel({ name: 'Ada', role: 'Developer' });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function sessionFixture(overrides: Partial<ChatSession> = {}): ChatSession {
  const now = '2026-04-14T10:00:00Z';
  return {
    version: 1,
    id: 'sess-a',
    gezelId: 'ada',
    projectId: 'default',
    providerName: 'copilot',
    model: 'mock-fast',
    title: 'Untitled',
    createdAt: now,
    lastActivityAt: now,
    messages: [],
    providerState: {},
    ...overrides,
  };
}

describe('finding a session by id alone', () => {
  it('finds a session whose remembered owner no longer holds it, and forgets a deleted one', async () => {
    await store.createGezel({ name: 'Boz', role: 'Researcher' });
    await store.writeSession(sessionFixture({ id: 'sess-moving', title: 'First home' }));
    expect((await store.findSessionById('sess-moving'))?.gezelId).toBe('ada');

    // Written under another gezel by a second store: this store's hint is stale.
    const other = new Store({ home });
    await other.writeSession(sessionFixture({ id: 'sess-moving', gezelId: 'boz', title: 'Moved' }));
    await other.deleteSession('ada', 'sess-moving');
    expect((await store.findSessionById('sess-moving'))?.gezelId).toBe('boz');

    await store.deleteSession('boz', 'sess-moving');
    expect(await store.findSessionById('sess-moving')).toBeNull();
    expect(await store.readSessionSnapshot('sess-moving')).toBeNull();
  });

  it('serves an unchanged session from its snapshot, and a changed one fresh', async () => {
    await store.writeSession(sessionFixture({ id: 'sess-snap', title: 'Before' }));
    const first = await store.readSessionSnapshot('sess-snap');
    expect(first?.title).toBe('Before');
    expect(await store.readSessionSnapshot('sess-snap')).toBe(first);
    await store.writeSession(sessionFixture({ id: 'sess-snap', title: 'After' }));
    expect((await store.readSessionSnapshot('sess-snap'))?.title).toBe('After');
  });
});

describe('Store session CRUD', () => {
  it('writeSession then getSession round-trips', async () => {
    const session = sessionFixture({
      id: 'sess-1',
      title: 'Hello',
      messages: [{ role: 'user', content: 'hi', at: '2026-04-14T10:00:00Z' }],
    });
    await store.writeSession(session);
    const got = await store.getSession('ada', 'sess-1');
    expect(got?.title).toBe('Hello');
    expect(got?.messages).toHaveLength(1);
  });

  it('projects explicit parent-session lineage into summaries and timeline rows', async () => {
    await store.createGezel({ name: 'Boz', role: 'Researcher' });
    await store.writeSession(
      sessionFixture({
        id: 'sess-parent',
        messages: [{ role: 'user', content: 'research the brief', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-child',
        gezelId: 'boz',
        createdAt: '2026-04-14T10:01:00Z',
        lastActivityAt: '2026-04-14T10:01:00Z',
        parentSession: {
          sessionId: 'sess-parent',
          gezelId: 'ada',
          kind: 'delegation',
        },
        messages: [{ role: 'user', content: 'delegated research', at: '2026-04-14T10:01:00Z' }],
      }),
    );

    const summaries = await store.listSessions({ projectId: 'default' });
    expect(summaries.find((session) => session.id === 'sess-child')?.parentSession).toEqual({
      sessionId: 'sess-parent',
      gezelId: 'ada',
      kind: 'delegation',
    });

    const timeline = await store.listTimeline({ projectId: 'default', limit: 50 });
    expect(
      timeline.messages.find((message) => message.sessionId === 'sess-child')?.parentSession,
    ).toEqual({
      sessionId: 'sess-parent',
      gezelId: 'ada',
      kind: 'delegation',
    });
  });

  it('recovers a legacy craftbook entry parent from its persisted start card', async () => {
    await store.createGezel({ name: 'Boz', role: 'Researcher' });
    await store.createGezel({ name: 'Cai', role: 'Planner' });
    await store.writeSession(
      sessionFixture({
        id: 'sess-meester',
        messages: [
          {
            role: 'user',
            content: 'Create a PowerPoint about the American Revolution.',
            at: '2026-04-14T10:00:00Z',
          },
          {
            role: 'assistant',
            content: 'The presentation task is underway.',
            at: '2026-04-14T10:00:05Z',
            toolCalls: [
              {
                name: 'invoke_craftbook',
                durationMs: 42,
                success: true,
                card: {
                  kind: 'craftbook-start',
                  craftbookId: 'powerpoint-deck',
                  craftbookName: 'PowerPoint from Content',
                  taskRef: 'default/10',
                  projectId: 'default',
                  status: 'active',
                  activeStepId: 'research',
                  steps: [
                    { id: 'research', name: 'Acquire and verify sources', status: 'active' },
                    { id: 'outline', name: 'Lock the slide outline', status: 'pending' },
                  ],
                },
              },
            ],
          },
        ],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-research',
        gezelId: 'boz',
        taskRef: 'default/10',
        stepId: 'research',
        createdAt: '2026-04-14T10:00:01Z',
        lastActivityAt: '2026-04-14T10:01:00Z',
        messages: [{ role: 'user', content: 'Acquire the sources.', at: '2026-04-14T10:00:01Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-outline',
        gezelId: 'cai',
        taskRef: 'default/10',
        stepId: 'outline',
        createdAt: '2026-04-14T10:02:00Z',
        lastActivityAt: '2026-04-14T10:02:00Z',
        messages: [{ role: 'user', content: 'Lock the outline.', at: '2026-04-14T10:02:00Z' }],
      }),
    );

    const timeline = await store.listTimeline({ projectId: 'default', limit: 50 });
    expect(
      timeline.messages.find((message) => message.sessionId === 'sess-research')?.parentSession,
    ).toEqual({
      sessionId: 'sess-meester',
      gezelId: 'ada',
      kind: 'task-entry',
    });
    expect(
      timeline.messages.find((message) => message.sessionId === 'sess-outline')?.parentSession,
    ).toEqual({
      sessionId: 'sess-meester',
      gezelId: 'ada',
      kind: 'task-handoff',
    });
    expect(
      timeline.messages.find((message) => message.sessionId === 'sess-outline')?.handoffFrom,
    ).toEqual({
      sessionId: 'sess-research',
      gezelId: 'boz',
    });
  });

  it('getSession returns null for a missing id', async () => {
    expect(await store.getSession('ada', 'missing')).toBeNull();
  });

  it('listTimeline omits hidden messages but keeps them on disk', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'sess-hidden',
        messages: [
          { role: 'user', content: 'real question', at: '2026-04-14T10:00:00Z' },
          {
            role: 'user',
            content: '[Checkers page]: Your opponent played c3-d4.',
            at: '2026-04-14T10:00:01Z',
            hidden: true,
          },
          { role: 'assistant', content: 'I play d6-c5.', at: '2026-04-14T10:00:02Z' },
        ],
      }),
    );

    const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
    const contents = timeline.messages.map((m) => m.content);
    expect(contents).toEqual(['real question', 'I play d6-c5.']);

    const onDisk = await store.getSession('ada', 'sess-hidden');
    expect(onDisk?.messages).toHaveLength(3);
    expect(onDisk?.messages.find((m) => m.hidden)?.content).toContain('[Checkers page]');
  });

  /**
   * Threads written before `ChatMessage.origin` existed still open with a
   * dispatch seed, and would keep rendering it as the user's own words. A
   * task-scoped session is always created by the dispatcher *before* its
   * seed is sent, so its first user message is machine-authored by
   * construction — inferred structurally rather than by matching seed
   * wording, which drifts with every copy edit.
   */
  it('listTimeline infers system origin for a legacy task seed', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'sess-legacy-task',
        taskRef: 'default/1',
        stepId: 'oversight',
        messages: [
          {
            role: 'user',
            content: 'The previous step has been completed and handed step `oversight` to you.',
            at: '2026-04-14T10:00:00Z',
          },
          { role: 'assistant', content: 'On it.', at: '2026-04-14T10:00:02Z' },
          // A real reply from the user, later in the same task thread.
          { role: 'user', content: 'looks good, carry on', at: '2026-04-14T10:05:00Z' },
        ],
      }),
    );

    const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
    const rows = timeline.messages.filter((m) => m.sessionId === 'sess-legacy-task');
    expect(rows[0]?.origin).toBe('system');
    expect(rows[1]?.origin).toBeUndefined();
    // Only the opening seed is machinery — the user's own later turn stays theirs.
    expect(rows[2]?.origin).toBeUndefined();
  });

  it('listTimeline leaves an ordinary session untouched by the legacy inference', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'sess-plain',
        messages: [
          { role: 'user', content: 'hello there', at: '2026-04-14T11:00:00Z' },
          { role: 'assistant', content: 'hi', at: '2026-04-14T11:00:01Z' },
        ],
      }),
    );

    const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
    const rows = timeline.messages.filter((m) => m.sessionId === 'sess-plain');
    expect(rows.every((m) => m.origin === undefined)).toBe(true);
  });

  it('listTimeline scoped to a taskRef drops unrelated sessions in the project', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'sess-task',
        taskRef: 'molen-internal/1',
        projectId: 'molen-internal',
        messages: [
          { role: 'user', content: 'about the contract review', at: '2026-04-14T10:00:00Z' },
        ],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-other-task',
        taskRef: 'molen-internal/2',
        projectId: 'molen-internal',
        messages: [{ role: 'user', content: 'about a different task', at: '2026-04-14T10:00:01Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-unscoped',
        projectId: 'molen-internal',
        messages: [
          { role: 'user', content: 'general project check-in', at: '2026-04-14T10:00:02Z' },
        ],
      }),
    );

    const scoped = await store.listTimeline({
      projectId: 'molen-internal',
      taskRef: 'molen-internal/1',
      limit: 50,
    });
    expect(scoped.messages.map((m) => m.content)).toEqual(['about the contract review']);

    const unscoped = await store.listTimeline({ projectId: 'molen-internal', limit: 50 });
    expect(unscoped.messages).toHaveLength(3);
  });

  // On a new install a failed overnight review filled Home's conversation,
  // and the Meester's welcome never showed.
  it('listTimeline can leave out scheduled runs and the sessions opened beneath them', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'sess-front-door',
        messages: [{ role: 'user', content: 'plan a trip', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-night',
        taskRef: 'default/1',
        nightShift: true,
        messages: [{ role: 'user', content: 'review active projects', at: '2026-04-14T10:00:01Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-cron',
        taskRef: 'default/2',
        scheduledRun: true,
        messages: [{ role: 'user', content: 'weekly digest', at: '2026-04-14T10:00:02Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-night-consult',
        parentSession: { sessionId: 'sess-night', gezelId: 'ada', kind: 'consultation' },
        messages: [
          { role: 'user', content: 'a question from the night', at: '2026-04-14T10:00:03Z' },
        ],
      }),
    );

    const home = await store.listTimeline({ limit: 50, excludeScheduledRuns: true });
    expect(home.messages.map((m) => m.content)).toEqual(['plan a trip']);

    const everything = await store.listTimeline({ limit: 50 });
    expect(everything.messages).toHaveLength(4);
  });

  it('listTimeline scoped to a taskRef keeps handoff sessions from other gezels', async () => {
    await store.createGezel({ name: 'Boz', role: 'Writer' });
    await store.writeSession(
      sessionFixture({
        id: 'sess-ada',
        gezelId: 'ada',
        taskRef: 'molen-internal/1',
        projectId: 'molen-internal',
        createdAt: '2026-04-14T10:00:00Z',
        messages: [{ role: 'user', content: 'scope the review', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 'sess-boz',
        gezelId: 'boz',
        taskRef: 'molen-internal/1',
        projectId: 'molen-internal',
        createdAt: '2026-04-14T11:00:00Z',
        messages: [{ role: 'user', content: 'write the report', at: '2026-04-14T11:00:00Z' }],
      }),
    );

    const scoped = await store.listTimeline({
      projectId: 'molen-internal',
      taskRef: 'molen-internal/1',
      limit: 50,
    });
    expect(scoped.messages.map((m) => m.gezelId)).toEqual(['ada', 'boz']);
    // Handoff lineage still resolves inside the narrowed scope.
    expect(scoped.messages.find((m) => m.gezelId === 'boz')?.handoffFrom).toEqual({
      gezelId: 'ada',
      sessionId: 'sess-ada',
    });
    expect(scoped.messages.find((m) => m.gezelId === 'boz')?.parentSession).toEqual({
      gezelId: 'ada',
      sessionId: 'sess-ada',
      kind: 'task-handoff',
    });
  });

  describe('listTimeline reference backfill', () => {
    const reviewReply = [
      'Full review in `pr-review.md`.',
      'The CLI `--title` default is in `packages/cli/src/commands/image.ts:84,230`,',
      'and `useFrameCapture.ts:1633` drops the style. Minors are two `docs/API.md` omissions.',
    ].join('\n');

    const writeReply = () =>
      store.writeSession(
        sessionFixture({
          id: 'sess-review',
          messages: [{ role: 'assistant', content: reviewReply, at: '2026-04-14T10:00:00Z' }],
        }),
      );

    it('resolves artifacts, and locator-suffixed workspace paths, from the reply body', async () => {
      await store.writeProjectArtifact('default', 'pr-review.md', '# review');
      await writeReply();

      const timeline = await store.listTimeline({
        gezelId: 'ada',
        limit: 50,
        workspaceFiles: async () => [
          'packages/cli/src/commands/image.ts',
          'src/hooks/useFrameCapture.ts',
          'docs/API.md',
          'src/unmentioned.ts',
        ],
      });

      expect(timeline.messages[0]?.referencedFiles).toEqual([
        { kind: 'artifact', path: 'pr-review.md' },
        { kind: 'workspace', path: 'docs/API.md' },
        { kind: 'workspace', path: 'packages/cli/src/commands/image.ts' },
        { kind: 'workspace', path: 'src/hooks/useFrameCapture.ts' },
      ]);
    });

    it('still emits the artifact-only projection for older clients', async () => {
      await store.writeProjectArtifact('default', 'pr-review.md', '# review');
      await writeReply();

      const timeline = await store.listTimeline({
        gezelId: 'ada',
        limit: 50,
        workspaceFiles: async () => ['docs/API.md'],
      });
      expect(timeline.messages[0]?.referencedArtifacts).toEqual(['pr-review.md']);
    });

    it('finds artifacts only when no workspace listing is supplied', async () => {
      await store.writeProjectArtifact('default', 'pr-review.md', '# review');
      await writeReply();

      const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
      expect(timeline.messages[0]?.referencedFiles).toEqual([
        { kind: 'artifact', path: 'pr-review.md' },
      ]);
    });

    it('widens a legacy artifact-only message when nothing re-resolves', async () => {
      await store.writeSession(
        sessionFixture({
          id: 'sess-legacy',
          messages: [
            {
              role: 'assistant',
              content: 'wrote the report',
              at: '2026-04-14T10:00:00Z',
              referencedArtifacts: ['since-deleted.md'],
            },
          ],
        }),
      );

      const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
      expect(timeline.messages[0]?.referencedFiles).toEqual([
        { kind: 'artifact', path: 'since-deleted.md' },
      ]);
    });

    it('repairs a persisted qualified path that was misresolved to the project root', async () => {
      await store.writeProjectArtifact('default', 'deck.pptx', 'old root deck');
      await store.writeSession(
        sessionFixture({
          id: 'sess-misresolved-reference',
          messages: [
            {
              role: 'assistant',
              content: 'Requested output: `powerpoint/task-11/deck.pptx`.',
              at: '2026-04-14T10:00:00Z',
              referencedFiles: [{ kind: 'artifact', path: 'deck.pptx' }],
              referencedArtifacts: ['deck.pptx'],
            },
          ],
        }),
      );

      const beforeWrite = await store.listTimeline({ gezelId: 'ada', limit: 50 });
      expect(beforeWrite.messages[0]?.referencedFiles).toBeUndefined();

      await store.writeProjectArtifact(
        'default',
        'powerpoint/task-11/deck.pptx',
        'actual nested deck',
      );
      const afterWrite = await store.listTimeline({ gezelId: 'ada', limit: 50 });
      expect(afterWrite.messages[0]?.referencedFiles).toEqual([
        { kind: 'artifact', path: 'powerpoint/task-11/deck.pptx' },
      ]);
    });
  });

  it('findSessionById locates across gezels', async () => {
    await store.createGezel({ name: 'Boz', role: 'Writer' });
    await store.writeSession(sessionFixture({ id: 'A', gezelId: 'ada' }));
    await store.writeSession(sessionFixture({ id: 'B', gezelId: 'boz' }));
    const found = await store.findSessionById('B');
    expect(found?.gezelId).toBe('boz');
  });

  it('listSessions filters by gezelId', async () => {
    await store.createGezel({ name: 'Boz', role: 'Writer' });
    await store.writeSession(sessionFixture({ id: 'A1', gezelId: 'ada' }));
    await store.writeSession(sessionFixture({ id: 'A2', gezelId: 'ada' }));
    await store.writeSession(sessionFixture({ id: 'B1', gezelId: 'boz' }));
    const ada = await store.listSessions({ gezelId: 'ada' });
    expect(ada.map((s) => s.id).sort()).toEqual(['A1', 'A2']);
  });

  it('listSessions filters by projectId', async () => {
    await store.writeSession(sessionFixture({ id: 'A', projectId: 'default' }));
    await store.writeSession(sessionFixture({ id: 'B', projectId: 'other' }));
    const def = await store.listSessions({ gezelId: 'ada', projectId: 'default' });
    expect(def).toHaveLength(1);
    expect(def[0]?.id).toBe('A');
  });

  it('listSessions returns newest-first by lastActivityAt', async () => {
    await store.writeSession(sessionFixture({ id: 'old', lastActivityAt: '2026-04-01T00:00:00Z' }));
    await store.writeSession(sessionFixture({ id: 'mid', lastActivityAt: '2026-04-10T00:00:00Z' }));
    await store.writeSession(sessionFixture({ id: 'new', lastActivityAt: '2026-04-14T00:00:00Z' }));
    const sessions = await store.listSessions({ gezelId: 'ada' });
    expect(sessions.map((s) => s.id)).toEqual(['new', 'mid', 'old']);
  });

  it('listSessions derives a useful label for a completed legacy reaction thread', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'legacy-reaction',
        title: 'New session',
        messages: [
          {
            role: 'user',
            content: '[Checkers page]: Your opponent played c3-d4.',
            at: '2026-04-14T10:00:00Z',
            hidden: true,
          },
          { role: 'assistant', content: 'I play d6-c5.', at: '2026-04-14T10:00:02Z' },
        ],
      }),
    );

    const sessions = await store.listSessions({ gezelId: 'ada' });
    expect(sessions[0]?.title).toBe('Checkers: Your opponent played c3-d4');
    expect((await store.getSession('ada', 'legacy-reaction'))?.title).toBe('New session');
  });

  it('listSessions leaves a passive-CC-only legacy thread unnamed', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'passive-cc',
        title: 'New session',
        messages: [
          {
            role: 'user',
            content: '@Ada can you finish the release?',
            at: '2026-04-14T10:00:00Z',
          },
        ],
      }),
    );

    const sessions = await store.listSessions({ gezelId: 'ada' });
    expect(sessions[0]?.title).toBe('New session');
  });

  it('deleteSession removes the file', async () => {
    await store.writeSession(sessionFixture({ id: 'gone' }));
    expect(await store.getSession('ada', 'gone')).not.toBeNull();
    await store.deleteSession('ada', 'gone');
    expect(await store.getSession('ada', 'gone')).toBeNull();
  });

  it('deleteSession outlasts an edit that was already under way', async () => {
    await store.writeSession(sessionFixture({ id: 'gone' }));
    let finishEdit = () => {};
    const editing = new Promise<void>((started) => {
      void store.mutateSession('ada', 'gone', async (session) => {
        session.title = 'Edited';
        started();
        await new Promise<void>((resolve) => {
          finishEdit = resolve;
        });
      });
    });
    await editing;
    const deleted = store.deleteSession('ada', 'gone');
    await new Promise((resolve) => setTimeout(resolve, 50));
    finishEdit();
    await deleted;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await store.getSession('ada', 'gone')).toBeNull();
  });

  it('writeSession is idempotent (overwrites the same id)', async () => {
    await store.writeSession(sessionFixture({ id: 'same', title: 'v1' }));
    await store.writeSession(sessionFixture({ id: 'same', title: 'v2' }));
    const hit = await store.getSession('ada', 'same');
    expect(hit?.title).toBe('v2');
  });

  describe('legacy-intent migration on getSession', () => {
    it('extracts inline italic intents into structured entries and rewrites content', async () => {
      const before =
        'Looking at the script now.\n_Building cart checkout flow_\n\nHere is the plan…';
      await store.writeSession(
        sessionFixture({
          id: 'legacy',
          messages: [
            { role: 'user', content: 'go', at: '2026-04-14T10:00:00Z' },
            { role: 'assistant', content: before, at: '2026-04-14T10:00:05Z' },
          ],
        }),
      );
      const hit = await store.getSession('ada', 'legacy');
      const msg = hit?.messages[1];
      expect(msg?.content).toBe('Looking at the script now.Here is the plan…');
      expect(msg?.intents).toEqual([
        { label: 'Building cart checkout flow', afterChars: 'Looking at the script now.'.length },
      ]);
    });

    it('is idempotent — a second read does not re-mutate an already-migrated message', async () => {
      await store.writeSession(
        sessionFixture({
          id: 'already',
          messages: [
            {
              role: 'assistant',
              content: 'Hello',
              at: '2026-04-14T10:00:05Z',
              intents: [{ label: 'Phase', afterChars: 5 }],
            },
          ],
        }),
      );
      const first = await store.getSession('ada', 'already');
      const second = await store.getSession('ada', 'already');
      expect(second?.messages[0]?.content).toBe('Hello');
      expect(second?.messages[0]?.intents).toEqual(first?.messages[0]?.intents);
    });

    it('leaves messages without the legacy marker untouched (no false positives on inline italics)', async () => {
      const before = 'Use `_foo_` here and _bar_ is emphasized.';
      await store.writeSession(
        sessionFixture({
          id: 'plain',
          messages: [{ role: 'assistant', content: before, at: '2026-04-14T10:00:05Z' }],
        }),
      );
      const hit = await store.getSession('ada', 'plain');
      expect(hit?.messages[0]?.content).toBe(before);
      expect(hit?.messages[0]?.intents).toBeUndefined();
    });

    it('keeps a caption in italics in every message the old format cannot be in', async () => {
      const content =
        'Here is the caption:\n_Evening in the harbor_\n\nI placed it under the photo.';
      await store.writeSession(
        sessionFixture({
          id: 'recent',
          messages: [{ role: 'assistant', content, at: '2026-12-01T10:00:05Z' }],
        }),
      );
      await store.writeSession(
        sessionFixture({
          id: 'local',
          providerName: 'llama-cpp',
          messages: [{ role: 'assistant', content, at: '2026-04-14T10:00:05Z' }],
        }),
      );
      for (const id of ['recent', 'local']) {
        const [message] = (await store.getSession('ada', id))!.messages;
        expect(message).toMatchObject({ content });
        expect(message?.intents).toBeUndefined();
      }
    });

    it('extracts multiple adjacent intents preserving their offsets', async () => {
      const before = 'Start.\n_First phase_\n\nMid text.\n_Second phase_\n\nEnd.';
      await store.writeSession(
        sessionFixture({
          id: 'multi',
          messages: [{ role: 'assistant', content: before, at: '2026-04-14T10:00:05Z' }],
        }),
      );
      const hit = await store.getSession('ada', 'multi');
      expect(hit?.messages[0]?.content).toBe('Start.Mid text.End.');
      expect(hit?.messages[0]?.intents).toEqual([
        { label: 'First phase', afterChars: 'Start.'.length },
        { label: 'Second phase', afterChars: 'Start.Mid text.'.length },
      ]);
    });
  });

  it('round-trips a structured last-turn-error detail', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'crashed',
        lastTurnError: '[llama-cpp] on-device engine crashed (SIGILL)',
        lastTurnErrorDetail: {
          code: 'native-engine-crash',
          engine: 'llama-cpp',
          incidentId: 'native-51832-1785547847453',
          exitCode: null,
          signal: 'SIGILL',
          diagnostics: { model: 'gemma4-26b-q4', contextTotal: 32768, flashAttention: true },
        },
        messages: [{ role: 'user', content: 'go', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    const hit = await store.getSession('ada', 'crashed');
    expect(hit?.lastTurnErrorDetail).toEqual({
      code: 'native-engine-crash',
      engine: 'llama-cpp',
      incidentId: 'native-51832-1785547847453',
      exitCode: null,
      signal: 'SIGILL',
      diagnostics: { model: 'gemma4-26b-q4', contextTotal: 32768, flashAttention: true },
    });

    const timeline = await store.listTimeline({ gezelId: 'ada', limit: 50 });
    expect(timeline.messages[0]?.sessionLastTurnErrorDetail).toEqual(hit?.lastTurnErrorDetail);
  });

  it('reads a session written before the structured detail existed', async () => {
    // Old installs have no `lastTurnErrorDetail` key at all. Absent is a
    // valid value, not a parse failure — no migration, no version bump.
    await store.writeSession(
      sessionFixture({ id: 'legacy', lastTurnError: 'something went wrong' }),
    );
    const hit = await store.getSession('ada', 'legacy');
    expect(hit?.lastTurnError).toBe('something went wrong');
    expect(hit?.lastTurnErrorDetail).toBeUndefined();
  });

  it('summary fields strip messages', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'has-msgs',
        messages: [
          { role: 'user', content: 'x', at: '2026-04-14T10:00:00Z' },
          {
            role: 'user',
            content: 'Can you review this?',
            at: '2026-04-14T10:01:00Z',
            from: { gezelId: 'reviewer', gezelName: 'Reviewer' },
          },
          {
            role: 'assistant',
            content: 'The latest\nreply is ready.',
            at: '2026-04-14T10:02:00Z',
          },
        ],
      }),
    );
    const list = await store.listSessions({ gezelId: 'ada' });
    const summary = list.find((s) => s.id === 'has-msgs');
    expect(summary).toBeDefined();
    expect(summary?.lastMessagePreview).toBe('The latest reply is ready.');
    expect(summary?.involvedGezelIds).toEqual(['ada', 'reviewer']);
    expect((summary as Record<string, unknown>).messages).toBeUndefined();
  });
});

describe('Store session listings reuse unchanged summaries', () => {
  it('enriches only the selected page and preserves cold/warm pagination results', async () => {
    await store.writeSession(
      sessionFixture({
        messages: [
          {
            role: 'assistant',
            content: 'An older reply mentioning old.txt',
            at: '2026-04-14T10:00:00Z',
          },
          { role: 'user', content: 'Newest prompt', at: '2026-04-14T10:01:00Z' },
        ],
      }),
    );
    const inventory = vi.spyOn(store, 'listProjectArtifactsRecursive');
    const latest = await store.listTimeline({ projectId: 'default', limit: 1 });
    expect(latest.messages.map((m) => m.content)).toEqual(['Newest prompt']);
    expect(latest.hasMore).toBe(true);
    expect(inventory).not.toHaveBeenCalled();
    expect(await store.listTimeline({ projectId: 'default', limit: 1 })).toEqual(latest);
    const previous = await store.listTimeline({
      projectId: 'default',
      limit: 1,
      before: latest.messages[0]!.at,
    });
    expect(previous.messages[0]?.role).toBe('assistant');
    expect(previous.hasMore).toBe(false);
    expect(inventory).toHaveBeenCalledTimes(1);
  });

  it('does not expose cached transcript objects to timeline consumers', async () => {
    await store.writeSession(
      sessionFixture({
        messages: [
          {
            role: 'assistant',
            content: 'A reply',
            at: '2026-04-14T10:00:00Z',
            warnings: ['original'],
            referencedFiles: [],
            referencedTasks: [],
          },
        ],
      }),
    );
    const first = await store.listTimeline({ projectId: 'default', limit: 1 });
    first.messages[0]!.warnings!.push('caller annotation');
    const second = await store.listTimeline({ projectId: 'default', limit: 1 });
    expect(second.messages[0]?.warnings).toEqual(['original']);
  });

  it('sees a rewrite through writeSession and an edit made outside gezel', async () => {
    await store.writeSession(sessionFixture({ id: 'cached', title: 'First' }));
    expect((await store.listSessions()).map((s) => s.title)).toEqual(['First']);

    await store.writeSession(sessionFixture({ id: 'cached', title: 'Second', archived: true }));
    const [rewritten] = await store.listSessions();
    expect(rewritten?.title).toBe('Second');
    expect(rewritten?.archived).toBe(true);

    const file = join(home, 'gezels', 'ada', 'sessions', 'cached.json');
    await writeFile(
      file,
      `${JSON.stringify(sessionFixture({ id: 'cached', title: 'Edited by hand, longer' }))}\n`,
    );
    expect((await store.listSessions()).map((s) => s.title)).toEqual(['Edited by hand, longer']);

    await rm(file);
    expect(await store.listSessions()).toEqual([]);
  });

  it('scopes a timeline without losing sessions that moved project', async () => {
    await store.writeSession(
      sessionFixture({
        id: 'mover',
        projectId: 'default',
        messages: [{ role: 'user', content: 'in default', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    expect((await store.listTimeline({ projectId: 'default', limit: 50 })).messages).toHaveLength(
      1,
    );

    await store.writeSession(
      sessionFixture({
        id: 'mover',
        projectId: 'elsewhere',
        messages: [{ role: 'user', content: 'moved', at: '2026-04-14T10:00:00Z' }],
      }),
    );
    expect((await store.listTimeline({ projectId: 'default', limit: 50 })).messages).toEqual([]);
    const moved = await store.listTimeline({ projectId: 'elsewhere', limit: 50 });
    expect(moved.messages.map((m) => m.content)).toEqual(['moved']);
  });
});

describe('Store.listTaskSessions', () => {
  it("answers a task's sessions from its index, matching a filtered full listing", async () => {
    await store.createGezel({ name: 'Boz', role: 'Researcher' });
    await store.writeSession(
      sessionFixture({
        id: 's1',
        taskRef: 'default/7',
        stepId: 'a',
        lastActivityAt: '2026-04-14T10:01:00Z',
      }),
    );
    await store.writeSession(
      sessionFixture({
        id: 's2',
        taskRef: 'default/7',
        stepId: 'b',
        lastActivityAt: '2026-04-14T10:02:00Z',
      }),
    );
    await store.writeSession(sessionFixture({ id: 's3', gezelId: 'boz', taskRef: 'default/7' }));
    await store.writeSession(sessionFixture({ id: 's4', taskRef: 'default/8' }));
    await store.writeSession(sessionFixture({ id: 's5' }));

    expect((await store.listTaskSessions('default/7')).map((s) => s.id)).toEqual([
      's2',
      's1',
      's3',
    ]);
    expect(
      (await store.listTaskSessions('default/7', { gezelId: 'ada' })).map((s) => s.id),
    ).toEqual(['s2', 's1']);
    expect(await store.listTaskSessions('default/7', { projectId: 'elsewhere' })).toEqual([]);
    const full = (await store.listSessions()).filter((s) => s.taskRef === 'default/7');
    expect(await store.listTaskSessions('default/7')).toEqual(full);

    // Rebinding and deleting are seen without another full listing.
    await store.writeSession(sessionFixture({ id: 's1', taskRef: 'default/8', stepId: 'a' }));
    await store.deleteSession('boz', 's3');
    const scans = vi.spyOn(store, 'listSessions');
    expect((await store.listTaskSessions('default/7')).map((s) => s.id)).toEqual(['s2']);
    expect((await store.listTaskSessions('default/8')).map((s) => s.id).sort()).toEqual([
      's1',
      's4',
    ]);
    expect(scans).not.toHaveBeenCalled();
  });

  it('lists a gezel once to find sessions written before this process started', async () => {
    await store.writeSession(sessionFixture({ id: 'old', taskRef: 'default/3' }));
    // A fresh store over the same home has noted nothing yet.
    const restarted = new Store({ home });
    const scans = vi.spyOn(restarted, 'listSessions');
    expect((await restarted.listTaskSessions('default/3')).map((s) => s.id)).toEqual(['old']);
    expect((await restarted.listTaskSessions('default/3')).map((s) => s.id)).toEqual(['old']);
    // One listing per gezel the first time; none after.
    expect(scans.mock.calls.length).toBeGreaterThan(0);
    const first = scans.mock.calls.length;
    await restarted.listTaskSessions('default/3', { gezelId: 'ada' });
    expect(scans.mock.calls.length).toBe(first);
  });

  it('drops an indexed session whose file disappeared behind the store', async () => {
    await store.writeSession(sessionFixture({ id: 'gone', taskRef: 'default/4' }));
    await store.listSessions();
    await rm(store.sessionRecordPath('ada', 'gone'));
    expect(await store.listTaskSessions('default/4')).toEqual([]);
  });
});
