import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type GezelConfig, type Question, SECURITY_PRESETS } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActingSessionOptions } from '../../page-act/session.js';
import type { ActHold, ActResult } from '../../page-act/types.js';
import { memorySecrets } from '../testing/harness.js';
import { ActingRefusedError, WebsiteActing } from './website-acting.js';
import { writeSession } from './website-session.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-acting-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PAGE: ActResult = {
  ok: true,
  url: 'https://forum.test/thread',
  title: 'Thread',
  snapshot: '- button "Reply" [ref=e3]',
  held: [],
  blocked: 0,
  passwordField: false,
};

interface World {
  acting: WebsiteActing;
  project: unknown;
  questions: Question[];
  history: { kind: string }[];
  opened: (Omit<ActingSessionOptions, 'executable' | 'home' | 'isAllowed'> & {
    leaseKey: string;
  })[];
  passesStopped: string[];
  saved: string[];
  closed: number;
  setLevel(level: 'lockdown' | 'free'): void;
  personsTurn: { value: boolean };
  windowOpen: { value: boolean };
  hold(hold: Partial<ActHold>): Promise<boolean>;
}

async function world(
  opts: { allowActing?: boolean; visitor?: boolean; holdTimeoutMs?: number } = {},
): Promise<World> {
  const stateDir = join(dir, 'state');
  await mkdir(stateDir, { recursive: true });
  const { secrets } = memorySecrets();
  await writeSession(stateDir, secrets, 'website:1', {
    version: 1,
    state: { cookies: [], origins: [] },
    savedAt: new Date().toISOString(),
    hosts: ['forum.test'],
  });
  const project = {
    id: 'p1',
    connectors: [
      {
        id: 'website:1',
        type: 'website',
        config: {
          sites: ['https://forum.test/'],
          ...(opts.allowActing === false ? {} : { allowActing: true }),
        },
      },
    ],
  };
  let level: 'lockdown' | 'free' = 'lockdown';
  const questions: Question[] = [];
  const history: { kind: string }[] = [];
  const opened: World['opened'] = [];
  const passesStopped: string[] = [];
  const saved: string[] = [];
  const personsTurn = { value: true };
  const windowOpen = { value: false };
  let closed = 0;
  let onHold: ((hold: ActHold) => Promise<boolean>) | null = null;
  const acting = new WebsiteActing({
    store: {
      readConfig: async () =>
        ({ securityPolicy: { level, ...SECURITY_PRESETS[level] } }) as unknown as GezelConfig,
      getProject: async () => project,
      writeQuestion: async (q: Question) => {
        questions.push(q);
      },
      updateProjectQuestions: async (_id: string, fn: (qs: Question[]) => boolean) => {
        fn(questions);
      },
    } as never,
    secrets,
    connectors: {
      bindingStateDir: () => stateDir,
      cancelPasses: (filter: { bindingId?: string }) => passesStopped.push(filter.bindingId ?? ''),
    } as never,
    websites: {
      saveActingSignIn: async (_p: string, bindingId: string) => {
        saved.push(bindingId);
        return { ok: true, message: 'saved' };
      },
    } as never,
    capturer: {
      leaseHolder: () => (windowOpen.value ? 'window' : null),
      openActing: async (o) => {
        opened.push(o);
        onHold = o.onHold;
        let open = true;
        return {
          get isOpen() {
            return open;
          },
          onClosed: null,
          run: async () => PAGE,
          storageState: async () => ({ cookies: [{ name: 'sid' }], origins: [] }),
          close: async () => {
            open = false;
            closed++;
          },
        } as never;
      },
    },
    chat: {
      getSessionRecord: async (sessionId: string) =>
        ({
          id: sessionId,
          projectId: 'p1',
          gezelId: 'g1',
          ...(opts.visitor ? { visitorAccess: true } : {}),
        }) as never,
      isUserDirectedTurn: () => personsTurn.value,
      recordSessionIntent: () => {},
    },
    chatEvents: { publish: () => {}, publishProjectEvent: () => {} },
    history: {
      log: async (e: { kind: string }) => {
        history.push(e);
      },
    },
    ...(opts.holdTimeoutMs ? { holdTimeoutMs: opts.holdTimeoutMs } : {}),
  });
  return {
    acting,
    project,
    questions,
    history,
    opened,
    passesStopped,
    saved,
    get closed() {
      return closed;
    },
    setLevel: (l) => {
      level = l;
    },
    personsTurn,
    windowOpen,
    hold: (h) =>
      onHold!({
        holdId: 'h1',
        method: 'POST',
        url: 'https://forum.test/reply?csrf_token=zzz',
        body: 'text=Thanks&password=hunter2',
        contentType: 'application/x-www-form-urlencoded',
        action: 'clicked e3',
        ...h,
      }),
  };
}

const project = { id: 'p1', connectors: [] } as never;
function projectWith(w: World) {
  return w.project as never;
}

describe('WebsiteActing', () => {
  it('opens a page only on a connection the person switched acting on', async () => {
    const off = await world({ allowActing: false });
    await expect(
      off.acting.open(await projectWith(off), 's1', 'https://forum.test/thread'),
    ).rejects.toThrow(/has not let gezels act on forum.test/);
    await expect(
      off.acting.open(await projectWith(off), 's1', 'https://elsewhere.test/'),
    ).rejects.toThrow(/No website connection/);

    const on = await world();
    const page = await on.acting.open(await projectWith(on), 's1', 'https://forum.test/thread');
    expect(page).toMatchObject({ ok: true, site: 'forum.test', title: 'Thread' });
    expect(on.opened[0]).toMatchObject({
      leaseKey: 'website:1',
      marked: true,
      hosts: ['forum.test'],
    });
    expect(on.passesStopped).toEqual(['website:1']);
    expect(on.history.map((h) => h.kind)).toEqual(['project.connector.acting.opened']);
  });

  it('acts at Lockdown only in the person’s turn, and never for a visitor', async () => {
    const w = await world();
    w.personsTurn.value = false;
    await expect(
      w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread'),
    ).rejects.toBeInstanceOf(ActingRefusedError);
    w.setLevel('free');
    await expect(
      w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread'),
    ).resolves.toMatchObject({ ok: true });

    const visitor = await world({ visitor: true });
    await expect(
      visitor.acting.open(await projectWith(visitor), 's1', 'https://forum.test/thread'),
    ).rejects.toThrow(/visitor/);
  });

  it('leaves the person’s open window alone', async () => {
    const w = await world();
    w.windowOpen.value = true;
    await expect(
      w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread'),
    ).rejects.toThrow(/open in the person's browser window/);
    expect(w.passesStopped).toEqual([]);
    expect(w.opened).toEqual([]);
  });

  it('asks the person about a held request, showing it with secrets hidden', async () => {
    const w = await world();
    await w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread');
    const decided = w.hold({});
    await vi.waitFor(() => expect(w.questions).toHaveLength(1));
    const q = w.questions[0]!;
    expect(q.intent).toMatchObject({
      kind: 'web-request-approval',
      host: 'forum.test',
      method: 'POST',
      url: 'https://forum.test/reply?csrf_token=•••',
      bodyPreview: 'text: Thanks\npassword: •••',
      action: 'clicked e3',
    });
    expect(q.choices).toEqual(['Allow', 'Don’t allow']);
    expect(w.acting.settleHold(q.id, true)).toBe(true);
    await expect(decided).resolves.toBe(true);
    // Answered once; a second answer finds nothing waiting.
    expect(w.acting.settleHold(q.id, false)).toBe(false);
    expect(w.history.map((h) => h.kind)).toContain('project.connector.acting.allowed');
  });

  it('refuses a held request at once when no one is attending', async () => {
    const w = await world();
    await w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread');
    w.personsTurn.value = false;
    await expect(w.hold({})).resolves.toBe(false);
    expect(w.questions).toEqual([]);
  });

  it('withdraws an unanswered question at its deadline, and a late answer is refused', async () => {
    const w = await world({ holdTimeoutMs: 150 });
    await w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread');
    await expect(w.hold({})).resolves.toBe(false);
    const q = w.questions[0]!;
    await vi.waitFor(() => expect(w.questions[0]?.answer).toMatchObject({ withdrawn: true }));
    expect(w.acting.isWaiting(q.id)).toBe(false);
    expect(w.acting.settleHold(q.id, true)).toBe(false);
  });

  it('closes on a stop, refusing what was held and keeping the sign-in', async () => {
    const w = await world();
    await w.acting.open(await projectWith(w), 's1', 'https://forum.test/thread');
    const decided = w.hold({});
    await vi.waitFor(() => expect(w.questions).toHaveLength(1));
    await w.acting.closeFor({ bindingId: 'website:1' });
    await expect(decided).resolves.toBe(false);
    expect(w.closed).toBe(1);
    await vi.waitFor(() => expect(w.saved).toEqual(['website:1']));
    await expect(w.acting.command(project, 's1', { type: 'read' })).rejects.toThrow(
      /No page is open/,
    );
  });
});
