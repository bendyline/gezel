import { awakeNow } from '@bendyline/gezel';

const POLL_MS = 1_000;

/**
 * The time limit of one turn on a model that runs elsewhere. It holds while a
 * forward pass is in flight, not only between passes: `signal` aborts the
 * request, and closing it is what stops the server generating. Time spent
 * queued on the server is given back, like a wait in this machine's own queue.
 */
export class TurnClock {
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setInterval>;
  private deadline: number;
  private queuedAt: number | null = null;

  constructor(private readonly limitMs: number) {
    this.deadline = awakeNow() + limitMs;
    this.timer = setInterval(
      () => {
        if (this.expired()) this.controller.abort(this.timeoutError());
      },
      Math.max(10, Math.min(POLL_MS, limitMs)),
    );
    this.timer.unref?.();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** The server holds the turn in its queue until {@link running}. */
  queued(): void {
    this.queuedAt ??= awakeNow();
  }

  running(): void {
    if (this.queuedAt === null) return;
    this.deadline += awakeNow() - this.queuedAt;
    this.queuedAt = null;
  }

  throwIfExpired(): void {
    this.signal.throwIfAborted();
    if (this.expired()) throw this.timeoutError();
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  private expired(): boolean {
    return this.queuedAt === null && awakeNow() > this.deadline;
  }

  private timeoutError(): Error {
    return new Error(`[remote] turn timed out after ${Math.round(this.limitMs / 1000)}s`);
  }
}
