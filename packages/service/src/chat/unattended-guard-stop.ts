/**
 * An unattended run has no person to send the next message after a loop
 * guard stops a turn, so the guard's stop ended the whole run.
 * custom-memory-heap-crash was ended this way mid-task, on its fifth rewrite
 * of user.cpp (Qwen4, Terminal-Bench, 2026-12-08). An unattended send instead
 * hands the guard's corrective back to the model as its next prompt, a few
 * times per send, the way a person would answer "keep going".
 */

/** Guard stops one unattended send recovers from before it ends. */
export const UNATTENDED_GUARD_STOP_RECOVERIES = 3;

/**
 * The prompt after a guard stopped an unattended turn. One sentence per line,
 * because the live-roster filter drops a whole line that names a tool the
 * session lacks: a stop message names hand-off tools a lone gezel never has,
 * and as one line it would vanish entire.
 */
export function buildUnattendedGuardStopNudge(guardMessage: string): string {
  const reason = guardMessage.replace(/^\[[^\]]+\]\s*(?:aborting\s*[—-]\s*)?/i, '').trim();
  const sentences = reason
    .split(/(?<=[.!?])\s+(?=[A-Z`])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  return [
    'Continue working on the request. The runtime stopped your last step:',
    ...sentences,
  ].join('\n');
}

/**
 * The warning a person reads when an unattended run goes on past a guard
 * stop. The guard's own summary ends by asking them to send the message
 * again, which no one does in an unattended run: keep its first sentence,
 * what happened, and say that the run goes on.
 */
export function buildUnattendedGuardStopWarning(
  personMessage: string,
  recovery: number,
  recoveries: number = UNATTENDED_GUARD_STOP_RECOVERIES,
): string {
  const happened = personMessage.trim().split(/(?<=[.!?])\s+(?=[A-Z])/)[0] ?? personMessage;
  return `${happened} Gezel told the model why and let the run continue (${recovery} of ${recoveries}).`;
}

/**
 * A loop guard's stop (`TurnAbortError`, code `turn-aborted`): its corrective
 * for the model and its summary for a person. Read by code, as
 * `describeTurnError` does, so any guard's error class qualifies.
 */
export function guardStopOf(err: unknown): { forModel: string; forPerson: string } | null {
  if (!(err instanceof Error) || (err as { code?: unknown }).code !== 'turn-aborted') return null;
  const forPerson = (err as { userMessage?: unknown }).userMessage;
  return {
    forModel: err.message,
    forPerson: typeof forPerson === 'string' && forPerson ? forPerson : err.message,
  };
}
