/** The worker's side of one calculation or query, the same on every host. */
import { acquireSuspendMonitor, awakeNow } from '@bendyline/gezel/base';
import { calculate } from './calculate.js';
import type { ComputeHostMessage, ComputeJob, ComputeWorkerMessage } from './compute-protocol.js';
import { type SqlEngine, runSql } from './sql.js';

export interface ComputeWorkerPlatform {
  send(message: ComputeWorkerMessage): void;
  /** The job is over: let the worker end. */
  close(): void;
  loadSql(): Promise<SqlEngine>;
  /** Compile a TypeScript module here. Without it the host is asked to. */
  compileModule?(path: string, source: string): string;
}

/** Hand every message from the host to the function this returns. */
export function computeWorker(
  platform: ComputeWorkerPlatform,
): (message: ComputeHostMessage) => void {
  let waiting: ((message: Extract<ComputeHostMessage, { type: 'answer' }>) => void) | undefined;
  const ask = (request: ComputeWorkerMessage) =>
    new Promise<string>((resolve, reject) => {
      waiting = (answer) => {
        waiting = undefined;
        if ('error' in answer) reject(new Error(answer.error));
        else resolve(answer.text);
      };
      platform.send(request);
    });

  async function run(job: ComputeJob) {
    if (job.kind === 'sql') return runSql(await platform.loadSql(), job.request, job.limits);
    const releaseMonitor = acquireSuspendMonitor();
    try {
      return await calculate(
        job.code,
        {
          now: awakeNow,
          readFile: (path) => ask({ type: 'read', path }),
          compileModule:
            platform.compileModule ?? ((path, source) => ask({ type: 'compile', path, source })),
        },
        job.limits,
      );
    } finally {
      releaseMonitor();
    }
  }

  return (message) => {
    if (message.type === 'answer') return waiting?.(message);
    platform.send({ type: 'started' });
    void run(message.job)
      .then(
        (result) => platform.send({ type: 'done', result }),
        (error: unknown) =>
          platform.send({
            type: 'failed',
            message: error instanceof Error ? error.message : String(error),
          }),
      )
      .finally(() => platform.close());
  };
}
