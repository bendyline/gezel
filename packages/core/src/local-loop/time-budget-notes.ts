/**
 * What a run with a time limit (`gezel run --time-limit`) is told as its time
 * goes, inside the one long turn it usually is. The system prompt says the
 * limit once; these ride on tool results, the only channel a turn of hundreds
 * of steps reads, each said once. A Terminal-Bench pilot (2026-12-08) lost
 * three tasks that ran out of time without having written the file they were
 * asked for.
 */

export interface TimeBudgetClock {
  /** The whole budget, in ms. */
  readonly budgetMs: number;
  remainingMs(): number;
}

/** Share of the budget spent when each note is said. */
const DELIVER_AT = 0.6;
const WRAP_UP_AT = 0.9;

function minutesLeft(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes === 1 ? 'about a minute' : `about ${minutes} minutes`;
}

/**
 * A function that returns the note due now, once each, or undefined. Give it
 * to `SendAndWaitOpts.runtimeNote`.
 */
export function timeBudgetNotes(clock: TimeBudgetClock): () => string | undefined {
  let said = 0;
  return () => {
    const remaining = clock.remainingMs();
    const spent = 1 - remaining / clock.budgetMs;
    if (said < 2 && spent >= WRAP_UP_AT) {
      said = 2;
      return `[runtime] Your time is almost up (${minutesLeft(remaining)} left). Start nothing new: make sure what you made is saved where the request asks, then reply with what is done and what is not.`;
    }
    if (said < 1 && spent >= DELIVER_AT) {
      said = 1;
      return `[runtime] You have ${minutesLeft(remaining)} left. If a complete version of what the request asks for is not in place yet, put one there now, then improve it.`;
    }
    return undefined;
  };
}

/** A tool result with the runtime's note, when one is due, after it. */
export function withRuntimeNote(
  output: string,
  note: (() => string | undefined) | undefined,
): string {
  const due = note?.();
  return due ? `${output}\n\n${due}` : output;
}
