import type { Task } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  type TaskMenuSource,
  type TaskMenuSummary,
  keepOpenMenuOrder,
  orderTasksByRecentUse,
  taskDisplayTitle,
  taskMenuLabel,
} from './task-menu.js';

function source(ref: string, over: Partial<TaskMenuSource> = {}): TaskMenuSource {
  return { ref, scoped: false, firstSeenAt: 0, lastUsedAt: 0, ...over };
}

function summary(num: number, title: string, updatedAt: string): TaskMenuSummary {
  return { num, title, updatedAt };
}

const ms = (iso: string) => Date.parse(iso);

describe('orderTasksByRecentUse', () => {
  it('lists the most recently used task first', () => {
    const tasks = [
      source('p/34', { lastUsedAt: ms('2026-12-04T10:00:00Z') }),
      source('p/45', { lastUsedAt: ms('2026-12-04T10:05:00Z') }),
      source('p/40', { lastUsedAt: ms('2026-12-04T10:02:00Z') }),
    ];
    expect(orderTasksByRecentUse(tasks, new Map()).map((t) => t.ref)).toEqual([
      'p/45',
      'p/40',
      'p/34',
    ]);
  });

  it("counts the task's own last update when it is newer than the conversation's view", () => {
    const tasks = [
      source('p/1', { lastUsedAt: ms('2026-12-04T10:05:00Z') }),
      source('p/2', { lastUsedAt: ms('2026-12-04T10:00:00Z') }),
    ];
    const summaries = new Map([['p/2', summary(2, 'Two', '2026-12-04T10:09:00Z')]]);
    expect(orderTasksByRecentUse(tasks, summaries).map((t) => t.ref)).toEqual(['p/2', 'p/1']);
  });

  it("keeps the thread's own task first", () => {
    const tasks = [
      source('p/2', { lastUsedAt: ms('2026-12-04T10:05:00Z') }),
      source('p/1', { scoped: true, lastUsedAt: ms('2026-12-04T09:00:00Z') }),
    ];
    expect(orderTasksByRecentUse(tasks, new Map()).map((t) => t.ref)).toEqual(['p/1', 'p/2']);
  });

  it('puts the newest mention first when no use is known', () => {
    const tasks = [source('p/1', { firstSeenAt: 1 }), source('p/2', { firstSeenAt: 2 })];
    expect(orderTasksByRecentUse(tasks, new Map()).map((t) => t.ref)).toEqual(['p/2', 'p/1']);
  });

  it('ignores an unreadable update time', () => {
    const tasks = [
      source('p/1', { lastUsedAt: ms('2026-12-04T10:00:00Z') }),
      source('p/2', { lastUsedAt: ms('2026-12-04T09:00:00Z') }),
    ];
    const summaries = new Map([['p/2', summary(2, 'Two', 'not a date')]]);
    expect(orderTasksByRecentUse(tasks, summaries).map((t) => t.ref)).toEqual(['p/1', 'p/2']);
  });
});

describe('taskMenuLabel', () => {
  it('names a task by its number and title', () => {
    expect(
      taskMenuLabel('squisq/45', summary(45, 'Review batch 3', '2026-12-04T10:00:00Z')),
    ).toEqual({ number: '#45', title: 'Review batch 3' });
  });

  it('shows the number alone before the task has been read', () => {
    expect(taskMenuLabel('squisq/45')).toEqual({ number: '#45', title: null });
  });

  it('falls back to the ref when it carries no number', () => {
    expect(taskMenuLabel('not-a-ref')).toEqual({ number: 'not-a-ref', title: null });
  });
});

describe('taskDisplayTitle', () => {
  const craftbook = { id: 'pr-review', name: 'Pull Request Review' } as Task['craftbook'];

  it('replaces a legacy generated title with the craftbook name', () => {
    expect(taskDisplayTitle({ title: 'pr-review — 2026-07-28T13:19', craftbook })).toBe(
      'Pull Request Review',
    );
  });

  it('keeps a real title', () => {
    expect(taskDisplayTitle({ title: 'Review batch 3', craftbook })).toBe('Review batch 3');
  });
});

describe('keepOpenMenuOrder', () => {
  it('holds the order the menu opened with and appends newcomers', () => {
    const now = [{ ref: 'b' }, { ref: 'new' }, { ref: 'a' }];
    expect(keepOpenMenuOrder(now, ['a', 'b']).map((t) => t.ref)).toEqual(['a', 'b', 'new']);
  });

  it('passes the list through while the menu is closed', () => {
    const now = [{ ref: 'b' }, { ref: 'a' }];
    expect(keepOpenMenuOrder(now, null)).toBe(now);
  });
});
