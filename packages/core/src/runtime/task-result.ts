import type { ReferencedFile, TaskDeliverable } from '../schemas/referenced-file.js';
import type { TaskOutputsResponse } from '../schemas/task.js';
import type { Task } from '../schemas/task.js';
import {
  collectTaskOutputs,
  outputsWithDeliverableFirst,
  taskDeliverableCandidates,
} from '../task-deliverable.js';
import type { PortableStore } from './store.js';

/** Resolve published files in the phone's own store, including script-written artifacts. */
export async function portableTaskResult(
  store: PortableStore,
  task: Task,
  outputPageReads?: (projectId: string, path: string) => Promise<boolean>,
): Promise<TaskOutputsResponse> {
  const dir = task.artifactDir ?? `tasks/${task.num}`;
  const inputsPrefix = `${dir}/inputs/`;
  const sessions = [];
  for (const summary of await store.listSessions({ projectId: task.projectId })) {
    if (summary.taskRef !== task.ref) continue;
    const session = await store.getSession(summary.gezelId, summary.id);
    if (session) sessions.push(session);
  }
  const folder = await store.listFiles('artifacts', task.projectId, dir, true);
  const writes = collectTaskOutputs(sessions, { inputsPrefix });
  const candidates = new Map<string, ReferencedFile>();
  for (const file of writes) candidates.set(`${file.kind}:${file.path}`, file);
  for (const entry of folder.entries) {
    if (!entry.isDirectory && !entry.path.startsWith(inputsPrefix)) {
      candidates.set(`artifact:${entry.path}`, { kind: 'artifact', path: entry.path });
    }
  }
  const saved = new Map<string, TaskDeliverable>();
  for (const file of [...taskDeliverableCandidates(task), ...candidates.values()]) {
    const key = `${file.kind}:${file.path}`;
    if (saved.has(key)) continue;
    const stat = await store
      .statFile(file.kind === 'artifact' ? 'artifacts' : 'workspace', task.projectId, file.path)
      .catch(() => null);
    if (stat && !stat.isDirectory)
      saved.set(key, {
        ...file,
        projectId: task.projectId,
        bytes: stat.size,
        modifiedAt: new Date(stat.mtime).toISOString(),
      });
  }
  const outputs = [...candidates.values()].filter((file) => saved.has(`${file.kind}:${file.path}`));
  let deliverable: TaskDeliverable | null = null;
  for (const file of taskDeliverableCandidates(task, outputs)) {
    deliverable = saved.get(`${file.kind}:${file.path}`) ?? null;
    if (deliverable) break;
  }
  if (
    deliverable?.kind === 'workspace' &&
    (await outputPageReads?.(task.projectId, deliverable.path).catch(() => false))
  )
    deliverable.view = 'output-page';
  return { outputs: outputsWithDeliverableFirst(outputs, deliverable), deliverable };
}
