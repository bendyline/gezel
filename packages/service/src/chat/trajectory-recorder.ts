import { createLogger } from '@bendyline/gezel';
import type { TrajectoryEvent } from '@bendyline/gezel';
import type { TurnTraceEvent } from '@bendyline/gezel/local-loop';

const log = createLogger('chat');

/** How long events wait before they are appended, so a busy turn writes in batches. */
const FLUSH_DELAY_MS = 250;

export interface TrajectorySink {
  appendSessionTrajectory(
    gezelId: string,
    sessionId: string,
    events: readonly TrajectoryEvent[],
  ): Promise<void>;
}

interface SessionLog {
  gezelId: string;
  buffer: TrajectoryEvent[];
  /** Every append so far, in order: the file is only ever written by this chain. */
  writing: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Keeps the turn trace of sessions that record a trajectory
 * (`ChatSession.recordTrajectory`), appended to the session's
 * `sessions/.trajectory/<id>.jsonl` in order and in batches. A failed append
 * is logged and dropped: a trajectory is evidence about a run, never a reason
 * to fail the run.
 */
export class TrajectoryRecorder {
  private readonly logs = new Map<string, SessionLog>();

  constructor(private readonly sink: TrajectorySink) {}

  /** The `trace` callback for one send of this session. */
  traceFor(record: { id: string; gezelId: string }): (event: TurnTraceEvent) => void {
    return (event) => this.record(record, event);
  }

  /** Where the turn ended. Recorded synchronously, before anyone can read the file. */
  endTurn(
    record: { id: string; gezelId: string },
    outcome: Extract<TrajectoryEvent, { kind: 'turn_end' }>['outcome'],
    error?: string,
  ): void {
    this.record(record, {
      kind: 'turn_end',
      at: Date.now(),
      outcome,
      ...(error ? { error } : {}),
    });
  }

  /** Everything recorded so far is on disk once this resolves. */
  async flush(sessionId: string): Promise<void> {
    const entry = this.logs.get(sessionId);
    if (!entry) return;
    this.writeNow(sessionId, entry);
    await entry.writing;
  }

  private record(record: { id: string; gezelId: string }, event: TrajectoryEvent): void {
    let entry = this.logs.get(record.id);
    if (!entry) {
      entry = { gezelId: record.gezelId, buffer: [], writing: Promise.resolve(), timer: null };
      this.logs.set(record.id, entry);
    }
    entry.buffer.push(event);
    if (event.kind === 'turn_end') {
      this.writeNow(record.id, entry);
      return;
    }
    if (entry.timer) return;
    entry.timer = setTimeout(() => this.writeNow(record.id, entry!), FLUSH_DELAY_MS);
    entry.timer.unref?.();
  }

  private writeNow(sessionId: string, entry: SessionLog): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.buffer.length === 0) return;
    const events = entry.buffer;
    entry.buffer = [];
    entry.writing = entry.writing.then(() =>
      this.sink.appendSessionTrajectory(entry.gezelId, sessionId, events).catch((err) => {
        log.warn(
          `[trajectory] ${sessionId.slice(0, 8)}: could not record ${events.length} event(s): ${err instanceof Error ? err.message : String(err)}`,
        );
      }),
    );
  }
}
