import type { Task, TaskOpenQuestion } from '@bendyline/gezel';
import type { Store } from '../fs/store.js';

/**
 * The questions `task` is still waiting on the person to answer, newest last,
 * with the asker's display name. Prompt and asker only: a gezel reading a task
 * learns what it waits on, never what anyone answered.
 */
export async function taskOpenQuestions(
  store: Pick<Store, 'listProjectQuestions' | 'getGezel'>,
  task: Pick<Task, 'projectId' | 'ref'>,
): Promise<TaskOpenQuestion[]> {
  const pending = (await store.listProjectQuestions(task.projectId))
    .filter((q) => !q.answer && q.taskRef === task.ref)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const names = new Map<string, string | undefined>();
  for (const q of pending) {
    if (!names.has(q.gezelId)) {
      names.set(q.gezelId, (await store.getGezel(q.gezelId).catch(() => null))?.name);
    }
  }
  return pending.map((q) => {
    const gezelName = names.get(q.gezelId);
    return {
      id: q.id,
      prompt: q.prompt,
      gezelId: q.gezelId,
      ...(gezelName ? { gezelName } : {}),
      ...(q.stepId ? { stepId: q.stepId } : {}),
      createdAt: q.createdAt,
    };
  });
}
