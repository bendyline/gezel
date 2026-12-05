import type { Task } from '@bendyline/gezel';
import { parseTaskRef } from '@bendyline/gezel';

/** What the chat rail's task menu knows about one task once it has read it. */
export interface TaskMenuSummary {
  num: number;
  title: string;
  updatedAt: string;
}

/** A task the conversation has shown, as the rail's task menu orders it. */
export interface TaskMenuSource {
  ref: string;
  /** The thread's own task, which stays first. */
  scoped: boolean;
  firstSeenAt: number;
  /** Epoch ms of the newest message showing this task, or the person's last pick of it; 0 when unknown. */
  lastUsedAt: number;
}

/**
 * The name a task goes by. Tasks made before craftbook runs were named
 * stamped their title `<craftbook-id> — <ISO minute>`; those show the
 * craftbook's own name instead.
 */
export function taskDisplayTitle(task: Pick<Task, 'title' | 'craftbook'>): string {
  const cb = task.craftbook;
  const legacy = /^(.*) — \d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.exec(task.title);
  return cb && legacy?.[1] === cb.id ? cb.name : task.title;
}

export function taskMenuSummary(task: Task): TaskMenuSummary {
  return { num: task.num, title: taskDisplayTitle(task), updatedAt: task.updatedAt };
}

/** When the task was last used: whichever is newer of the conversation's view and the task's own update. */
export function taskLastUsedAt(source: TaskMenuSource, summary?: TaskMenuSummary): number {
  const updated = summary ? Date.parse(summary.updatedAt) : Number.NaN;
  return Math.max(source.lastUsedAt, Number.isFinite(updated) ? updated : 0);
}

/**
 * Most recently used first, with the thread's own task kept at the top.
 * Tasks with no known use fall back to the newest mention first.
 */
export function orderTasksByRecentUse<T extends TaskMenuSource>(
  tasks: readonly T[],
  summaries: ReadonlyMap<string, TaskMenuSummary>,
): T[] {
  return [...tasks].sort((a, b) => {
    if (a.scoped !== b.scoped) return a.scoped ? -1 : 1;
    const used = taskLastUsedAt(b, summaries.get(b.ref)) - taskLastUsedAt(a, summaries.get(a.ref));
    if (used !== 0) return used;
    return b.firstSeenAt - a.firstSeenAt;
  });
}

/** `#45` and the task's title; the title is null until the task has been read. */
export function taskMenuLabel(
  ref: string,
  summary?: TaskMenuSummary,
): { number: string; title: string | null } {
  const num = summary?.num ?? parseTaskRef(ref)?.num;
  return { number: num === undefined ? ref : `#${num}`, title: summary?.title || null };
}

/**
 * `tasks` in the order they had when the menu opened, so rows do not move
 * under the pointer while the conversation streams. Tasks that arrived since
 * go to the end.
 */
export function keepOpenMenuOrder<T extends { ref: string }>(
  tasks: readonly T[],
  openOrder: readonly string[] | null,
): readonly T[] {
  if (!openOrder) return tasks;
  const rank = new Map(openOrder.map((ref, index) => [ref, index]));
  return [...tasks].sort(
    (a, b) =>
      (rank.get(a.ref) ?? Number.POSITIVE_INFINITY) - (rank.get(b.ref) ?? Number.POSITIVE_INFINITY),
  );
}
