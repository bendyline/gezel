import { createAwakeTimeout } from '@bendyline/gezel';
import type { OutputSlice } from './command-output.js';

/**
 * Commands a gezel's shell left running (ADR 0039): started in the
 * background, or still going when its call stopped waiting. Builds, training
 * runs and test suites routinely outlast one call, and a server is meant to
 * keep running. Before this, a command that outlived its wait was killed with
 * all it had done (a 6-minute build stopped at 5, then run again), and the
 * only way to keep one was `cmd > log &`, which nothing could read back or
 * stop. A run belongs to the conversation that started it; only that
 * conversation reads or stops it.
 */

/** The most output one read returns; the newest part when there is more. */
export const COMMAND_READ_MAX_CHARS = 16_000;
/** The longest one read waits for a command to finish. */
export const COMMAND_WAIT_MAX_MS = 10 * 60_000;
/** Commands one conversation may have running at once. */
export const COMMAND_RUNS_PER_SESSION = 8;
/** A finished run can still be read for this long. */
const FINISHED_RUN_KEEP_MS = 60 * 60_000;

export interface CommandRun {
  id: string;
  sessionId: string;
  projectId: string;
  command: string;
  /** Where it runs, relative to the workspace ('.' for the root). */
  cwd: string;
  startedAt: number;
  /** Started with `background: true`; otherwise its call stopped waiting. */
  background: boolean;
  /** The file a background run writes its output to. */
  logPath?: string;
  read(offset: number, maxChars: number): OutputSlice;
  /** How far the conversation has read. */
  cursor: number;
  exit: { code: number; endedAt: number } | null;
  /** Settles when the process ends. */
  ended: Promise<void>;
  stop(): void;
}

export interface CommandRunStatus {
  ok: boolean;
  runId: string;
  command: string;
  running: boolean;
  exitCode?: number;
  durationMs: number;
  /** What it printed since the last read. */
  output: string;
  /** Earlier output was left out. */
  outputSkipped: boolean;
  logPath?: string;
  error?: string;
}

const runs = new Map<string, CommandRun>();

export function registerCommandRun(run: CommandRun): void {
  runs.set(run.id, run);
  void run.ended.then(() => {
    const forget = setTimeout(() => runs.delete(run.id), FINISHED_RUN_KEEP_MS);
    forget.unref?.();
  });
}

/** Runs of this conversation still going. */
export function liveCommandRuns(sessionId: string): number {
  let count = 0;
  for (const run of runs.values()) if (run.sessionId === sessionId && !run.exit) count += 1;
  return count;
}

function runOf(runId: string, sessionId: string): CommandRun | { error: string } {
  const run = runs.get(runId);
  if (!run || run.sessionId !== sessionId) {
    return {
      error: `There is no command "${runId}" in this conversation. A finished command is kept for an hour after it ends.`,
    };
  }
  return run;
}

function statusOf(run: CommandRun, slice: OutputSlice): CommandRunStatus {
  const endedAt = run.exit?.endedAt ?? Date.now();
  return {
    ok: run.exit ? run.exit.code === 0 : true,
    runId: run.id,
    command: run.command,
    running: run.exit === null,
    ...(run.exit ? { exitCode: run.exit.code } : {}),
    durationMs: endedAt - run.startedAt,
    output: slice.text,
    outputSkipped: slice.skipped,
    ...(run.logPath ? { logPath: run.logPath } : {}),
  };
}

function aborted(signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return new Promise(() => {});
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

/**
 * What a run printed since the conversation last read it, after waiting up
 * to `waitMs` (awake time) for it to finish.
 */
export async function readCommandRun(input: {
  runId: string;
  sessionId: string;
  waitMs?: number;
  signal?: AbortSignal;
}): Promise<CommandRunStatus | { error: string }> {
  const run = runOf(input.runId, input.sessionId);
  if ('error' in run) return run;
  const waitMs = Math.max(0, Math.min(COMMAND_WAIT_MAX_MS, Math.floor(input.waitMs ?? 0)));
  if (!run.exit && waitMs > 0) {
    const timeout = createAwakeTimeout(waitMs, { pollMs: Math.min(1_000, waitMs) });
    try {
      await Promise.race([run.ended, aborted(timeout.signal), aborted(input.signal)]);
    } finally {
      timeout.dispose();
    }
  }
  const slice = run.read(run.cursor, COMMAND_READ_MAX_CHARS);
  run.cursor = slice.next;
  return statusOf(run, slice);
}

/** Stop a run and everything it started, then report what it printed last. */
export async function stopCommandRun(input: {
  runId: string;
  sessionId: string;
}): Promise<CommandRunStatus | { error: string }> {
  const run = runOf(input.runId, input.sessionId);
  if ('error' in run) return run;
  if (!run.exit) {
    run.stop();
    const grace = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 5_000);
      t.unref?.();
    });
    await Promise.race([run.ended, grace]);
  }
  const slice = run.read(run.cursor, COMMAND_READ_MAX_CHARS);
  run.cursor = slice.next;
  return statusOf(run, slice);
}

/** For tests: forget every run. */
export function clearCommandRuns(): void {
  runs.clear();
}
