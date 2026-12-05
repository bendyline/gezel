import {
  type Task,
  type TaskPathSurface,
  deniedTaskScopedWrite,
  taskActiveAssignee,
  taskOwnedPrefixes,
  taskStatusLead,
} from '@bendyline/gezel';
import type { Store } from '../fs/store.js';
import { taskOpenQuestions } from './open-questions.js';

const SURFACES: readonly TaskPathSurface[] = ['artifacts', 'workspace'];

/** Thrown by `ChatManager.messageGezel`; the message route answers it with its code. */
export class TaskFolderHandoffError extends Error {
  readonly code = 'task_folder_handoff_denied';
}

/**
 * Why a file handoff into a live task's folder must be refused, or null.
 *
 * A message opens a chat with the recipient that is bound to no task, and a
 * session bound to no task is refused every write into a running task's
 * folder (core `task-owned-paths.ts`). So the handoff could only end with the
 * recipient blocked. The handoff names no surface, so a folder on either one
 * counts. Wild-caught 2026-12-04: a Meester handed `tasks/22/outline.md` to a
 * second gezel while the task's own step still held it; the gezel wrote the
 * outline, was refused, and reported back a blocker the handoff had made.
 */
export async function taskFolderHandoffRefusal(
  store: Pick<Store, 'iterateProjectTasksWithStatus' | 'listProjectQuestions' | 'getGezel'>,
  args: { projectId: string; filePath: string; recipientName: string },
): Promise<string | null> {
  const live: Task[] = [];
  for (const status of ['active', 'paused'] as const) {
    for await (const task of store.iterateProjectTasksWithStatus(args.projectId, status)) {
      live.push(task);
    }
  }
  if (live.length === 0) return null;
  const owned = taskOwnedPrefixes(live);
  for (const surface of SURFACES) {
    const denial = deniedTaskScopedWrite({ path: args.filePath, surface, owned });
    if (!denial) continue;
    const task = live.find((t) => t.ref === denial.taskRef);
    const lead = task ? await statusLead(store, task) : [];
    return [
      `"${args.filePath}" is inside task ${denial.taskRef}'s ${denial.surface} folder "${denial.prefix}/".`,
      `A message opens a separate chat for ${args.recipientName}, and only the task's own step can write there, so this handoff was not sent.`,
      ...lead,
      `To give the step material, leave it a task note or tell the person. To have ${args.recipientName} write something else, choose a path outside that folder.`,
    ].join(' ');
  }
  return null;
}

async function statusLead(
  store: Pick<Store, 'listProjectQuestions' | 'getGezel'>,
  task: Task,
): Promise<string[]> {
  const open = await taskOpenQuestions(store, task).catch(() => []);
  const names = new Map<string, string>();
  for (const q of open) if (q.gezelName) names.set(q.gezelId, q.gezelName);
  for (const who of [taskActiveAssignee(task), task.assignee]) {
    if (who.kind !== 'gezel' || names.has(who.gezelId)) continue;
    const name = (await store.getGezel(who.gezelId).catch(() => null))?.name;
    if (name) names.set(who.gezelId, name);
  }
  return taskStatusLead(task, { openQuestions: open, names });
}
