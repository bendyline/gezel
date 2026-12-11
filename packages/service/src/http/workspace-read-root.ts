/**
 * Where a caller's workspace reads land.
 *
 * Normally the project's workspace. A task that reads a checked-out pull
 * request (`Task.checkout`) reads that tree instead, from every one of its
 * sessions, and may not write the workspace at all: it would be reading one
 * tree and changing another. Decided here, in the daemon, so every client of
 * a session token (gezel-mcp, the agent CLIs' own MCP children) sees the same
 * files without being told to ask for them.
 *
 * A checkout that has gone missing refuses rather than falling back. Falling
 * back to the workspace is the exact mistake the checkout exists to prevent:
 * a review citing lines that are not in the pull request.
 */

import { stat } from 'node:fs/promises';
import type { Task, TaskCheckout } from '@bendyline/gezel';
import type { Context } from 'hono';
import type { ServiceContext } from './context.js';
import { callerSessionId } from './kept-local-gate.js';

/** The checked-out tree a task reads is not on this computer any more. */
export class CheckoutGoneError extends Error {
  readonly status = 409;
  constructor(checkout: TaskCheckout) {
    super(
      `Pull request #${checkout.number}'s checkout is no longer on this computer, so its files cannot be read. Say so in a task note; do not read the project's own files in its place.`,
    );
    this.name = 'CheckoutGoneError';
  }
}

/** The session's task, when the caller is a task session (or a teammate consulting for one). */
async function callerTask(
  c: Context,
  ctx: Pick<ServiceContext, 'chat' | 'tasks'>,
): Promise<Task | null> {
  const sessionId = callerSessionId(c);
  if (!sessionId) return null;
  const record = await ctx.chat.getSessionRecord(sessionId).catch(() => null);
  const ref = record?.taskRef ?? record?.subagentFor?.taskRef;
  return ref ? ctx.tasks.getByRef(ref).catch(() => null) : null;
}

/** The checkout the caller's task reads in `projectId`, if any. */
export async function callerCheckout(
  c: Context,
  ctx: Pick<ServiceContext, 'chat' | 'tasks'>,
  projectId: string,
): Promise<TaskCheckout | null> {
  const task = await callerTask(c, ctx);
  // A linked project's files are that project's own.
  return task?.checkout && task.projectId === projectId ? task.checkout : null;
}

/**
 * The tree the caller's workspace reads land in: a checkout's folder, or
 * undefined for the project's own workspace. Throws `CheckoutGoneError`.
 */
export async function workspaceReadRoot(
  c: Context,
  ctx: Pick<ServiceContext, 'chat' | 'tasks' | 'store' | 'git'>,
  projectId: string,
): Promise<string | undefined> {
  const checkout = await callerCheckout(c, ctx, projectId);
  if (!checkout) return undefined;
  const project = await ctx.store.getProject(projectId);
  const dir = project ? ctx.git.pullRequestCheckoutDir(project, checkout.ownerNum) : null;
  const present = dir
    ? await stat(dir).then(
        (s) => s.isDirectory(),
        () => false,
      )
    : false;
  if (!dir || !present) throw new CheckoutGoneError(checkout);
  return dir;
}

/** Why the caller may not write this project's workspace, or null. */
export async function checkoutWriteRefusal(
  c: Context,
  ctx: Pick<ServiceContext, 'chat' | 'tasks'>,
  projectId: string,
): Promise<string | null> {
  const checkout = await callerCheckout(c, ctx, projectId);
  return checkout
    ? `This task reads pull request #${checkout.number} as checked out for the run, so it cannot change files. Write what you found with write_artifact or write_task_note.`
    : null;
}
