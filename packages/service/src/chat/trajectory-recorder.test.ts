import type { TrajectoryEvent } from '@bendyline/gezel';
import type { TurnTraceEvent } from '@bendyline/gezel/local-loop';
import { describe, expect, it } from 'vitest';
import { TrajectoryRecorder } from './trajectory-recorder.js';

const record = { id: 'session-1', gezelId: 'ada' };

function sink(fail = false) {
  const appended: Array<{ gezelId: string; sessionId: string; events: TrajectoryEvent[] }> = [];
  let calls = 0;
  return {
    appended,
    calls: () => calls,
    appendSessionTrajectory: async (
      gezelId: string,
      sessionId: string,
      events: readonly TrajectoryEvent[],
    ) => {
      calls += 1;
      if (fail && calls === 1) throw new Error('disk full');
      appended.push({ gezelId, sessionId, events: [...events] });
    },
  };
}

const message = (content: string): TurnTraceEvent => ({
  kind: 'message',
  at: 1,
  message: { role: 'user', content },
});

describe('TrajectoryRecorder', () => {
  it('appends a turn in order, in one batch, by the time its end is flushed', async () => {
    const out = sink();
    const recorder = new TrajectoryRecorder(out);
    const trace = recorder.traceFor(record);
    trace({ kind: 'message', at: 1, message: { role: 'user', content: 'go' } });
    trace({ kind: 'model_call', at: 2, durationMs: 5 });
    recorder.endTurn(record, 'done');
    await recorder.flush(record.id);
    expect(out.calls()).toBe(1);
    expect(out.appended[0]?.gezelId).toBe('ada');
    expect(out.appended[0]?.events.map((e) => e.kind)).toEqual([
      'message',
      'model_call',
      'turn_end',
    ]);
  });

  it('has everything on disk after flush, even before the turn ends', async () => {
    const out = sink();
    const recorder = new TrajectoryRecorder(out);
    recorder.traceFor(record)(message('one'));
    await recorder.flush(record.id);
    expect(out.appended.flatMap((a) => a.events)).toHaveLength(1);
    await recorder.flush('never-recorded');
  });

  it('keeps an error only on a turn that failed', async () => {
    const out = sink();
    const recorder = new TrajectoryRecorder(out);
    recorder.endTurn(record, 'error', 'engine dropped the connection');
    await recorder.flush(record.id);
    expect(out.appended[0]?.events[0]).toMatchObject({
      kind: 'turn_end',
      outcome: 'error',
      error: 'engine dropped the connection',
    });
  });

  it('drops a batch it could not write and keeps recording', async () => {
    const out = sink(true);
    const recorder = new TrajectoryRecorder(out);
    recorder.traceFor(record)(message('lost'));
    await recorder.flush(record.id);
    recorder.traceFor(record)(message('kept'));
    await recorder.flush(record.id);
    expect(out.appended.flatMap((a) => a.events)).toEqual([message('kept')]);
  });
});
