import { type Transferable, Worker } from 'node:worker_threads';
import { createLogger } from '@bendyline/gezel/base';
import { registerWorkerProbe } from '../perf/footprint.js';
import { createIdleRelease } from './idle-release.js';

const log = createLogger('worker-pool');

/** How long an idle pool keeps its threads. */
const POOL_IDLE_MS = 60_000;

/** What a pool worker posts back for one job. */
export interface PoolReply<Result> {
  id: number;
  result?: Result;
  error?: string;
}

export interface WorkerPoolOptions<Job, Result> {
  /** For logs and the footprint report. */
  name: string;
  /** The worker entry, or null to run every job inline. */
  entry: () => string | null;
  /** The same work on the calling thread: tests, and a missing worker entry. */
  runInline: (job: Job) => Promise<Result>;
  /** Buffers to move to the worker rather than copy. */
  transfer?: (job: Job) => Transferable[];
  maxWorkers?: number;
  idleMs?: number;
}

interface Slot {
  worker: Worker;
  busy: number;
}

/**
 * A few threads for short synchronous work that would otherwise stall the
 * daemon's event loop: decoding and encoding images, hashing files, walking
 * folders with synchronous calls (docs/footprint.md). Started on the first
 * job, ended a minute after the last, and run inline under Vitest, where the
 * source tree has no built worker entry.
 *
 * Not for long or stateful work: a job holds its thread until it finishes,
 * so anything that can run for minutes belongs in a worker of its own.
 */
export class WorkerPool<Job, Result> {
  private readonly slots: Slot[] = [];
  private readonly pending = new Map<
    number,
    { resolve: (r: Result) => void; reject: (e: Error) => void; slot: Slot }
  >();
  private nextId = 1;
  private readonly idle;
  private inlineOnly = false;

  constructor(private readonly opts: WorkerPoolOptions<Job, Result>) {
    this.idle = createIdleRelease({
      idleMs: opts.idleMs ?? POOL_IDLE_MS,
      isBusy: () => this.pending.size > 0,
      release: () => this.endThreads(),
    });
    registerWorkerProbe(opts.name, () => this.slots.length > 0);
  }

  async run(job: Job): Promise<Result> {
    if (process.env.VITEST || this.inlineOnly) return this.opts.runInline(job);
    const slot = this.slotFor();
    if (!slot) return this.opts.runInline(job);
    const id = this.nextId++;
    this.idle.touch();
    return new Promise<Result>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, slot });
      slot.busy++;
      try {
        slot.worker.postMessage({ id, job }, this.opts.transfer?.(job) ?? []);
      } catch (error) {
        this.pending.delete(id);
        slot.busy--;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** End every thread, failing what they were doing. */
  async shutdown(): Promise<void> {
    this.idle.cancel();
    this.endThreads();
  }

  private slotFor(): Slot | null {
    const free = this.slots.find((slot) => slot.busy === 0);
    if (free) return free;
    if (this.slots.length < (this.opts.maxWorkers ?? 2)) {
      const started = this.startWorker();
      if (started) return started;
    }
    if (this.slots.length === 0) return null;
    return this.slots.reduce((least, slot) => (slot.busy < least.busy ? slot : least));
  }

  private startWorker(): Slot | null {
    const entry = this.opts.entry();
    if (!entry) {
      log.warn(`${this.opts.name}: worker entry missing; running its jobs on this thread`);
      this.inlineOnly = true;
      return null;
    }
    let worker: Worker;
    try {
      worker = new Worker(entry);
    } catch (error) {
      log.warn(`${this.opts.name}: worker did not start (${String(error)}); running inline`);
      this.inlineOnly = true;
      return null;
    }
    const slot: Slot = { worker, busy: 0 };
    worker.unref();
    worker.on('message', (reply: PoolReply<Result>) => this.settle(reply));
    worker.on('error', (error) => this.drop(slot, error.message));
    worker.on('exit', (code) => this.drop(slot, `worker exited with code ${code}`));
    this.slots.push(slot);
    return slot;
  }

  private settle(reply: PoolReply<Result>): void {
    const request = this.pending.get(reply.id);
    if (!request) return;
    this.pending.delete(reply.id);
    request.slot.busy--;
    this.idle.touch();
    if (reply.error !== undefined) request.reject(new Error(reply.error));
    else request.resolve(reply.result as Result);
  }

  private drop(slot: Slot, reason: string): void {
    const index = this.slots.indexOf(slot);
    if (index < 0) return;
    this.slots.splice(index, 1);
    for (const [id, request] of this.pending) {
      if (request.slot !== slot) continue;
      this.pending.delete(id);
      request.reject(new Error(`${this.opts.name}: ${reason}`));
    }
  }

  private endThreads(): void {
    for (const slot of [...this.slots]) {
      this.drop(slot, 'pool ended');
      void slot.worker.terminate().catch(() => undefined);
    }
  }
}

/**
 * The worker side: answer each `{ id, job }` with `handle(job)`, moving the
 * buffers `transfer` names back instead of copying them.
 */
export function servePoolJobs<Job, Result>(
  port: import('node:worker_threads').MessagePort,
  handle: (job: Job) => Promise<Result> | Result,
  transfer?: (result: Result) => Transferable[],
): void {
  port.on('message', async (message: { id: number; job: Job }) => {
    try {
      const result = await handle(message.job);
      port.postMessage(
        { id: message.id, result } satisfies PoolReply<Result>,
        transfer?.(result) ?? [],
      );
    } catch (error) {
      port.postMessage({
        id: message.id,
        error: error instanceof Error ? error.message : String(error),
      } satisfies PoolReply<Result>);
    }
  });
}
