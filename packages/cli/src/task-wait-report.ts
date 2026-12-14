import { resolve } from 'node:path';
import type { GezelClient } from '@bendyline/gezel-client';
import { CliError } from './connection.js';
import { type TaskWaitResult, blockedTaskDetails, waitForTask } from './craftbook-command.js';
import {
  type TaskOutput,
  copyTaskOutput,
  describeTaskOutput,
  formatTaskOutput,
  withCopiedOutput,
} from './task-output.js';

/**
 * Follow a task to its end and report it. A completed task says where its
 * result is: absolute paths when this computer can open them, and otherwise
 * how to copy them here. `out` copies the task's folder there first.
 */
export async function printTaskWait(
  client: GezelClient,
  ref: string,
  opts: { json?: boolean; timeoutMs: number; out?: string },
): Promise<TaskWaitResult> {
  const result = await waitForTask(client, ref, {
    timeoutMs: opts.timeoutMs,
    onProgress: (task) => {
      // The outcome line below says these, followed by where the result is.
      if (task.status === 'complete' || task.status === 'canceled') return;
      console.error(
        `${task.ref}: ${task.status}${task.activeStepId ? ` (${task.activeStepId})` : ''}`,
      );
    },
  });
  const { reason, hint } = await blockedTaskDetails(client, result);
  let copied: { folder: string; files: string[] } | undefined;
  let output: TaskOutput | undefined;
  if (result.outcome === 'complete') {
    if (opts.out) {
      const dir = result.task.artifactDir;
      if (!dir) throw new CliError(`${result.task.ref} finished without a task folder to copy.`);
      const files = await copyTaskOutput(client, result.task.projectId, dir, opts.out);
      copied = { folder: resolve(opts.out), files };
      if (!opts.json)
        console.error(
          `copied ${files.length} file${files.length === 1 ? '' : 's'} to ${copied.folder}`,
        );
    }
    // The task is done whatever this lookup finds; never fail the command on it.
    output = await describeTaskOutput(client, result.task).catch(() => undefined);
  }
  if (opts.json) {
    console.log(
      JSON.stringify({
        ...result,
        ...(reason ? { reason } : {}),
        ...(hint ? { hint } : {}),
        ...(output ? { output } : {}),
        ...(copied ? { copied } : {}),
      }),
    );
  } else {
    console.log(`${result.task.ref}: ${result.outcome}`);
    if (output) {
      const shown = formatTaskOutput(
        copied ? withCopiedOutput(output, copied.folder) : output,
        result.task.ref,
        { copied: copied !== undefined },
      );
      for (const line of shown.lines) console.log(line);
      if (shown.hint) console.error(shown.hint);
    }
  }
  if (!opts.json && result.outcome === 'blocked') {
    if (reason) console.error(reason);
    if (hint) console.error(hint);
    console.error(`See its notes with \`gezel task notes ${result.task.ref}\`.`);
  }
  process.exitCode = result.exitCode;
  return result;
}
