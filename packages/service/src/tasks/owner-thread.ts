import type { ChatSession, Task } from '@bendyline/gezel';
import { parseTaskRef } from '@bendyline/gezel';
import type { Store } from '../fs/store.js';

/**
 * The thread the owner reads for a task: the session that launched it, or,
 * for a launch from inside another task's session, the first ancestor that
 * is not task-scoped. Null when there is none or it was archived.
 */
export async function findOwnerThread(
  store: Pick<Store, 'findSessionById'>,
  task: Task,
): Promise<ChatSession | null> {
  if (!task.launchSessionId) return null;
  let thread = await store.findSessionById(task.launchSessionId).catch(() => null);
  const seen = new Set<string>();
  while (thread?.taskRef && thread.parentSession && !seen.has(thread.id)) {
    seen.add(thread.id);
    thread = await store.findSessionById(thread.parentSession.sessionId).catch(() => null);
  }
  if (!thread || thread.taskRef || thread.archived) return null;
  return thread;
}

/** Most parent tasks walked: lineage is shallow, and a cycle must end. */
const MAX_TASK_HOPS = 8;

type LaunchLineage = Pick<Task, 'launchSessionId' | 'parentTaskRef' | 'cron'>;

/**
 * The session whose turn started the work a task belongs to: the task's own
 * `launchSessionId`, else its nearest parent task's. A fanout shard records
 * only `parentTaskRef`, so without the walk its sessions had no parent and
 * the timeline showed them as unrelated threads above the turn that launched
 * the request (squisq/44, 2026-12-04).
 *
 * The walk stops at a schedule host: a run it fired is not part of the
 * conversation that set the schedule up.
 */
export async function findTaskLaunchSessionId(
  store: Pick<Store, 'readTask'>,
  task: LaunchLineage,
): Promise<string | undefined> {
  let current: LaunchLineage = task;
  const seen = new Set<string>();
  for (let hop = 0; hop <= MAX_TASK_HOPS; hop++) {
    if (current.launchSessionId) return current.launchSessionId;
    const ref = current.parentTaskRef;
    const parsed = ref ? parseTaskRef(ref) : null;
    if (!ref || !parsed || seen.has(ref)) return undefined;
    seen.add(ref);
    const parent = await store.readTask(parsed.projectId, parsed.num).catch(() => null);
    if (!parent || parent.cron) return undefined;
    current = parent;
  }
  return undefined;
}
