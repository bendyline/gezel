import {
  projectManagedWorkspaceWritable,
  projectManagedWorkspaceWritePolicy,
  turnCancelledMessage,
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

/** The longest `--time-limit` a run takes: the unattended turn's own ceiling. */
const RUN_TIME_LIMIT_MAX_MS = 4 * 60 * 60_000;

/**
 * `gezel run --time-limit`: `90s`, `15m`, `1.5h`, or bare seconds. Throws a
 * message for the person on anything else, or past four hours.
 */
export function parseRunTimeLimit(raw: string): number {
  const match =
    /^\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hours?)?\s*$/i.exec(raw);
  if (!match) {
    throw new Error(
      `--time-limit takes a duration such as 90s, 15m or 1h, not ${JSON.stringify(raw)}`,
    );
  }
  const value = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const ms = Math.round(
    value * (unit.startsWith('h') ? 3_600_000 : unit.startsWith('m') ? 60_000 : 1_000),
  );
  if (ms < 10_000) throw new Error('--time-limit must be at least 10 seconds');
  if (ms > RUN_TIME_LIMIT_MAX_MS) throw new Error('--time-limit can be at most 4 hours');
  return ms;
}

/** `--time-limit` for this run, if given; it applies to unattended runs only. */
export function runTimeLimitMs(raw: string | undefined, unattended: boolean): number | undefined {
  if (raw === undefined) return undefined;
  if (!unattended) throw new Error('--time-limit applies to --unattended runs');
  return parseRunTimeLimit(raw);
}

/**
 * The exit code of a run that ended in an error: 124, as timeout(1) exits,
 * when Gezel stopped it at its time limit; 1 otherwise.
 */
export function runErrorExitCode(errors: readonly string[]): number {
  const stopped = turnCancelledMessage('time-limit');
  return errors.some((error) => error.includes(stopped)) ? 124 : 1;
}
