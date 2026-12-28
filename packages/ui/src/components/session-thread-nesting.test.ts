import { describe, expect, it } from 'vitest';
import { pinActiveThreadLast } from './active-thread-pin.js';
import { nestChildSessionThreads } from './session-thread-nesting.js';
import {
  type ThreadInputRow,
  type ThreadMessageLike,
  buildTimelineThreads,
} from './timeline-threads.js';

interface Msg extends ThreadMessageLike {
  parentSession?: { sessionId: string };
}

type Row = ThreadInputRow<Msg, never, { id: string }, never>;

function row(
  sessionId: string,
  at: string,
  parentSessionId?: string,
): Extract<Row, { kind: 'message' }> {
  return {
    kind: 'message',
    at,
    msg: {
      sessionId,
      role: 'user',
      content: sessionId,
      at,
      ...(parentSessionId ? { parentSession: { sessionId: parentSessionId } } : {}),
    },
  };
}

function sessionOrder(
  items: ReturnType<typeof buildTimelineThreads<Msg, never, { id: string }, never>>,
) {
  return items.flatMap((item) => (item.kind === 'thread' ? [item.sessionId] : []));
}

describe('nestChildSessionThreads', () => {
  it('reattaches a child after its parent when another ordering pass moved the parent last', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('child', '2026-08-01T10:01:00Z', 'parent'),
      row('parent', '2026-08-01T10:00:00Z'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual(['parent', 'child']);
    expect(nested.depthBySession.get('parent')).toBe(0);
    expect(nested.depthBySession.get('child')).toBe(1);
    expect(nested.branchBySession.get('parent')).toMatchObject({ hasChildren: true });
    expect(nested.branchBySession.get('child')).toMatchObject({
      hasFollowingSibling: false,
      ancestorContinuationLevels: [],
    });
  });

  it('supports nested delegations and preserves sibling order', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('parent', '2026-08-01T10:00:00Z'),
      row('first-child', '2026-08-01T10:01:00Z', 'parent'),
      row('grandchild', '2026-08-01T10:02:00Z', 'first-child'),
      row('second-child', '2026-08-01T10:03:00Z', 'parent'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual([
      'parent',
      'first-child',
      'grandchild',
      'second-child',
    ]);
    expect(nested.depthBySession.get('grandchild')).toBe(2);
    expect(nested.branchBySession.get('first-child')).toMatchObject({
      hasChildren: true,
      hasFollowingSibling: true,
    });
    expect(nested.branchBySession.get('grandchild')?.ancestorContinuationLevels).toEqual([2]);
    expect(nested.branchBySession.get('second-child')?.hasFollowingSibling).toBe(false);
  });

  it('anchors a child to the parent turn that spawned it, so a newer parent turn stays last', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('parent', '2026-08-01T10:00:00Z'),
      row('child', '2026-08-01T10:01:00Z', 'parent'),
      row('parent', '2026-08-01T13:00:00Z'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual(['parent', 'child', 'parent']);
    expect(nested.items.at(-1)).toMatchObject({ sessionId: 'parent', at: '2026-08-01T13:00:00Z' });
  });

  it('places a child older than every loaded parent turn after the earliest one', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('child', '2026-08-01T09:00:00Z', 'parent'),
      row('parent', '2026-08-01T10:00:00Z'),
      row('parent', '2026-08-01T13:00:00Z'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual(['parent', 'child', 'parent']);
  });

  it('ends each sibling guide at the parent turn its siblings hang from', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('parent', '2026-08-01T10:00:00Z'),
      row('early-a', '2026-08-01T10:01:00Z', 'parent'),
      row('early-b', '2026-08-01T10:02:00Z', 'parent'),
      row('parent', '2026-08-01T12:00:00Z'),
      row('late', '2026-08-01T12:01:00Z', 'parent'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual(['parent', 'early-a', 'early-b', 'parent', 'late']);
    expect(nested.branchBySession.get('early-a')?.hasFollowingSibling).toBe(true);
    expect(nested.branchBySession.get('early-b')?.hasFollowingSibling).toBe(false);
    expect(nested.branchBySession.get('late')?.hasFollowingSibling).toBe(false);
  });

  it('anchors a grandchild to the child turn that spawned it', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('parent', '2026-08-01T10:00:00Z'),
      row('child', '2026-08-01T10:01:00Z', 'parent'),
      row('grandchild', '2026-08-01T10:02:00Z', 'child'),
      row('child', '2026-08-01T11:00:00Z', 'parent'),
      row('parent', '2026-08-01T13:00:00Z'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual([
      'parent',
      'child',
      'grandchild',
      'child',
      'parent',
    ]);
  });

  it.each([
    ['two', ['ada', 'boz']],
    ['three', ['ada', 'boz', 'cleo']],
  ])('shows %s chats that are each other’s parent once, oldest on top', (_name, ids) => {
    // Each chat names the next one as its parent, and the last names the first.
    const rows = ids.map((id, index) =>
      row(id, `2026-08-01T10:0${index}:00Z`, ids[(index + 1) % ids.length]),
    );
    const nested = nestChildSessionThreads(
      buildTimelineThreads<Msg, never, { id: string }, never>(rows),
    );
    expect(sessionOrder(nested.items)[0]).toBe('ada');
    expect(sessionOrder(nested.items).sort()).toEqual([...ids].sort());
    expect(nested.depthBySession.get('ada')).toBe(0);
  });

  it('keeps a child of a chat that is caught in a parent cycle', () => {
    const nested = nestChildSessionThreads(
      buildTimelineThreads<Msg, never, { id: string }, never>([
        row('ada', '2026-08-01T10:00:00Z', 'boz'),
        row('boz', '2026-08-01T10:01:00Z', 'ada'),
        row('worker', '2026-08-01T10:02:00Z', 'boz'),
      ]),
    );
    expect(sessionOrder(nested.items)).toEqual(['ada', 'boz', 'worker']);
    expect(nested.depthBySession.get('worker')).toBe(2);
  });

  it('leaves a child at top level when its parent is outside the loaded timeline', () => {
    const threads = buildTimelineThreads<Msg, never, { id: string }, never>([
      row('visible-child', '2026-08-01T10:01:00Z', 'not-loaded'),
    ]);
    const nested = nestChildSessionThreads(threads);

    expect(sessionOrder(nested.items)).toEqual(['visible-child']);
    expect(nested.depthBySession.get('visible-child')).toBe(0);
  });
});

describe('nestChildSessionThreads with a live-only child', () => {
  interface Slot {
    parentSession?: { sessionId: string };
  }
  type LiveRow = ThreadInputRow<Msg, Slot, { id: string }, never>;

  function said(sessionId: string, at: string, role: 'user' | 'assistant'): LiveRow {
    return { kind: 'message', at, msg: { sessionId, role, content: `${sessionId}@${at}`, at } };
  }

  function live(sessionId: string, startedAt: string, parentSessionId?: string): LiveRow {
    return {
      kind: 'streaming',
      sessionId,
      at: startedAt,
      threadAt: startedAt,
      slot: parentSessionId ? { parentSession: { sessionId: parentSessionId } } : {},
    };
  }

  // A worker the Meester just launched has no saved message the timeline
  // shows, only its live row. It rendered above the turn that launched it.
  const rows = (): LiveRow[] => [
    said('meester', '2026-08-01T09:00:00Z', 'user'),
    said('meester', '2026-08-01T09:00:30Z', 'assistant'),
    said('meester', '2026-08-01T10:00:00Z', 'user'),
    said('meester', '2026-08-01T10:00:40Z', 'assistant'),
    live('worker', '2026-08-01T10:00:20Z', 'meester'),
  ];

  it('places the worker after the turn that launched it, below the pinned active thread', () => {
    const pinned = pinActiveThreadLast(
      buildTimelineThreads<Msg, Slot, { id: string }, never>(rows()),
      'meester',
      Date.parse('2026-08-01T10:01:00Z'),
    );
    expect(pinned.flatMap((item) => (item.kind === 'thread' ? [item.at] : []))).toEqual([
      '2026-08-01T09:00:00Z',
      '2026-08-01T10:00:20Z',
      '2026-08-01T10:00:00Z',
    ]);

    const nested = nestChildSessionThreads(pinned);
    expect(nested.items.flatMap((item) => (item.kind === 'thread' ? [item.at] : []))).toEqual([
      '2026-08-01T09:00:00Z',
      '2026-08-01T10:00:00Z',
      '2026-08-01T10:00:20Z',
    ]);
    expect(nested.depthBySession.get('worker')).toBe(1);
    expect(nested.branchBySession.get('meester')).toMatchObject({ hasChildren: true });
  });

  it('leaves a live thread with no parent link where it was', () => {
    const threads = buildTimelineThreads<Msg, Slot, { id: string }, never>([
      said('meester', '2026-08-01T10:00:00Z', 'user'),
      live('worker', '2026-08-01T10:00:20Z'),
    ]);
    const nested = nestChildSessionThreads(threads);
    expect(
      nested.items.flatMap((item) => (item.kind === 'thread' ? [item.sessionId] : [])),
    ).toEqual(['meester', 'worker']);
    expect(nested.depthBySession.get('worker')).toBe(0);
  });
});

describe('nestChildSessionThreads with splitAfterChildren', () => {
  function reply(
    sessionId: string,
    at: string,
    content: string,
  ): Extract<Row, { kind: 'message' }> {
    return { kind: 'message', at, msg: { sessionId, role: 'assistant', content, at } };
  }

  // A task's wrap-up is a reply in the turn that launched it, posted when the
  // worker finished; it rendered above the work that made it.
  const threads = () =>
    buildTimelineThreads<Msg, never, { id: string }, never>([
      row('meester', '2026-08-01T10:00:00Z'),
      reply('meester', '2026-08-01T10:00:30Z', 'Mira is on it'),
      row('worker', '2026-08-01T10:01:00Z', 'meester'),
      reply('worker', '2026-08-01T10:05:00Z', 'drafted the itinerary'),
      reply('meester', '2026-08-01T10:10:00Z', 'Mira finished your plan'),
    ]);

  it('puts what the turn said after its children finished below them', () => {
    const nested = nestChildSessionThreads(threads(), { splitAfterChildren: true });
    const order = nested.items.flatMap((item) =>
      item.kind === 'thread'
        ? [
            `${item.sessionId}:${item.replies.map((r) => (r.kind === 'message' ? r.msg.content : '')).join('|')}`,
          ]
        : [],
    );
    expect(order).toEqual([
      'meester:Mira is on it',
      'worker:drafted the itinerary',
      'meester:Mira finished your plan',
    ]);
  });

  it('leaves the order alone without the option', () => {
    expect(sessionOrder(nestChildSessionThreads(threads()).items)).toEqual(['meester', 'worker']);
  });
});
