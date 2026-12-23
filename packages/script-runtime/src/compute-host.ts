/**
 * The host's side of one calculation or query: start a worker, answer what it
 * asks for, and end it with the job. Guest code never runs on the caller's
 * event loop, and stopping it is ending the worker.
 */
import { acquireSuspendMonitor, createAwakeTimeout } from '@bendyline/gezel/base';
import { CALCULATION_LIMITS, type CalculationLimits, type CalculationResult } from './calculate.js';
import type { ComputeHostMessage, ComputeJob, ComputeWorkerMessage } from './compute-protocol.js';
import type { SqlLimits, SqlRequest, SqlResult } from './sql.js';

export type { CalculationLimits, CalculationResult, SqlLimits, SqlRequest, SqlResult };

export interface ComputeWorkerHandle {
  post(message: ComputeHostMessage): void;
  end(): void;
}

export type StartComputeWorker = (events: {
  message(message: ComputeWorkerMessage): void;
  failed(error: Error): void;
}) => ComputeWorkerHandle;

export interface CalculationOptions {
  /** The text of a project file. Reject with the reason the code should see. */
  readFile(path: string): Promise<string>;
  signal?: AbortSignal;
  limits?: CalculationLimits;
}

export interface SqlOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  limits?: SqlLimits;
}

const SQL_TIMEOUT_MS = 30_000;
/** Reading the files a calculation asks for happens outside its own limit. */
const FILE_TIME_MS = 45_000;

export class ComputeHost {
  constructor(
    private readonly start: StartComputeWorker,
    private readonly options: {
      /** Compile a TypeScript module for a worker that cannot. */
      compileModule?(path: string, source: string): Promise<string>;
      /**
       * How long to wait for the worker's first message. A worker the platform
       * kills at spawn, which a phone short of memory does, reports nothing.
       */
      startTimeoutMs?: number;
    } = {},
  ) {}

  calculate(code: string, options: CalculationOptions): Promise<CalculationResult> {
    const limits = { timeoutMs: CALCULATION_LIMITS.timeoutMs, ...options.limits };
    return this.run<CalculationResult>(
      { kind: 'calculate', code, limits },
      {
        timeoutMs: limits.timeoutMs + FILE_TIME_MS,
        ...(options.signal ? { signal: options.signal } : {}),
        readFile: options.readFile,
        stopped: (error) => ({ ok: false, output: '', error, filesRead: [], notes: [] }),
      },
    );
  }

  sql(request: SqlRequest, options: SqlOptions = {}): Promise<SqlResult> {
    return this.run<SqlResult>(
      { kind: 'sql', request, limits: options.limits ?? {} },
      {
        timeoutMs: options.timeoutMs ?? SQL_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
        stopped: (error) => ({ ok: false, output: '', error, notes: [] }),
      },
    );
  }

  private run<T>(
    job: ComputeJob,
    options: {
      timeoutMs: number;
      signal?: AbortSignal;
      readFile?(path: string): Promise<string>;
      stopped(reason: string): T;
    },
  ): Promise<T> {
    if (options.signal?.aborted) return Promise.resolve(options.stopped('It was cancelled.'));
    const { compileModule, startTimeoutMs } = this.options;
    const releaseMonitor = acquireSuspendMonitor();
    const deadline = createAwakeTimeout(options.timeoutMs, { pollMs: 250 });
    const startup =
      startTimeoutMs === undefined
        ? undefined
        : createAwakeTimeout(startTimeoutMs, { pollMs: 250 });
    return new Promise<T>((resolve, reject) => {
      let over = false;
      let worker: ComputeWorkerHandle | undefined;
      const settle = (finish: () => void) => {
        if (over) return;
        over = true;
        deadline.signal.removeEventListener('abort', onTimeout);
        startup?.signal.removeEventListener('abort', onNoStart);
        options.signal?.removeEventListener('abort', onAbort);
        deadline.dispose();
        startup?.dispose();
        releaseMonitor();
        worker?.end();
        finish();
      };
      const stop = (reason: string) => settle(() => resolve(options.stopped(reason)));
      const onTimeout = () =>
        stop(`It was stopped after ${Math.round(options.timeoutMs / 1000)} seconds.`);
      const onNoStart = () =>
        settle(() => reject(new Error('The calculation could not start. Try it again.')));
      const onAbort = () => stop('It was cancelled.');
      const answer = (work: Promise<string> | undefined) => {
        (work ?? Promise.reject(new Error('That is not available here'))).then(
          (text) => {
            if (!over) worker?.post({ type: 'answer', text });
          },
          (error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            if (!over) worker?.post({ type: 'answer', error: reason });
          },
        );
      };
      deadline.signal.addEventListener('abort', onTimeout, { once: true });
      startup?.signal.addEventListener('abort', onNoStart, { once: true });
      options.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        worker = this.start({
          message(message) {
            if (over) return;
            startup?.dispose();
            if (message.type === 'read') answer(options.readFile?.(message.path));
            else if (message.type === 'compile')
              answer(compileModule?.(message.path, message.source));
            else if (message.type === 'done') settle(() => resolve(message.result as T));
            else if (message.type === 'failed') settle(() => reject(new Error(message.message)));
          },
          failed: (error) => settle(() => reject(error)),
        });
        worker.post({ type: 'job', job });
      } catch (error) {
        settle(() => reject(error));
      }
    });
  }
}
