import {
  projectManagedWorkspaceWritable,
  projectManagedWorkspaceWritePolicy,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';

export type RunEditsClient = Pick<GezelClient, 'getProject' | 'updateProject'>;

/**
 * `gezel run --allow-edits`: let Gezel change files in the project's folder
 * for this run. A folder Gezel was pointed at starts read-only, and a run
 * that should build or fix something there could otherwise only describe
 * the change. Returns how to put the folder back, or null when it already
 * allowed edits: the person allowed them for this run, not for good.
 */
export async function allowRunEdits(
  client: RunEditsClient,
  projectId: string,
  write: (text: string) => void,
): Promise<(() => Promise<void>) | null> {
  const project = await client.getProject(projectId);
  if (projectManagedWorkspaceWritable(project)) return null;
  const before = projectManagedWorkspaceWritePolicy(project);
  await client.updateProject(projectId, { managedWorkspaceWritePolicy: 'allow' });
  write(`Gezel may change files in ${project.workingDir ?? 'this project'} for this run.\n`);
  return async () => {
    await client.updateProject(projectId, { managedWorkspaceWritePolicy: before });
  };
}

/**
 * `GEZEL_UNATTENDED=1` in the environment: the same as `gezel run
 * --unattended`, for a harness that sets the environment once.
 */
export function unattendedRequested(env: NodeJS.ProcessEnv): boolean {
  const raw = env.GEZEL_UNATTENDED?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}
