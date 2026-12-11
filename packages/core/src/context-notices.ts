/**
 * Chat notices for context-window maintenance that succeeded. They ride the
 * `warning` channel (and persist as plain strings in `ChatMessage.warnings`)
 * so the person knows what the model was shown, but nothing went wrong, so
 * the UI renders them without the warning glyph. The emitters and the UI both
 * go through this module so the two can never disagree about which text is a
 * maintenance note.
 */

const AUTO_COMPACTED_PREFIX = 'Auto-compacted ';
const SHORTENED_PREFIX = 'Shortened ';
const THREAD_UNCHANGED = 'Your thread is unchanged.';

export const CONDENSED_TOOL_OUTPUT_NOTICE =
  'Condensed this turn’s older tool output to stay inside the context window. The most recent results are untouched.';

/** A long turn's older steps were replaced by a short record of them. */
export const FOLDED_TURN_STEPS_NOTICE =
  'This request ran long, so the model now sees a short record of its earlier steps in place of their full output. The most recent steps are untouched.';

/** A tool result too large for the window was cut before the model read it. */
export const TRIMMED_TOOL_RESULT_NOTICE =
  'A tool result was too large for the context window, so the model was given the start of it.';

/** A reply written without the earliest turns of a thread that did not fit the model. */
export const HISTORY_TRIMMED_NOTICE =
  'Left the earliest turns of this thread out of what the model read, so the conversation fits it. Your thread is unchanged.';

export function autoCompactedNotice(removed: number, contextWindow: number): string {
  return `${AUTO_COMPACTED_PREFIX}${removed} earlier message${removed === 1 ? '' : 's'} in this ${contextWindow.toLocaleString('en-US')}-token context window so the current turn could continue.`;
}

/** Long earlier messages were cut in what the model was sent, to fit the window. */
export function shortenedForFitNotice(count: number): string {
  return `${SHORTENED_PREFIX}${count} long earlier message${count === 1 ? '' : 's'} in what the model read, so this turn fits its context window. ${THREAD_UNCHANGED}`;
}

export function isContextMaintenanceNotice(message: string): boolean {
  return (
    message.startsWith(AUTO_COMPACTED_PREFIX) ||
    message === CONDENSED_TOOL_OUTPUT_NOTICE ||
    message === FOLDED_TURN_STEPS_NOTICE ||
    message === TRIMMED_TOOL_RESULT_NOTICE ||
    message === HISTORY_TRIMMED_NOTICE ||
    (message.startsWith(SHORTENED_PREFIX) && message.endsWith(THREAD_UNCHANGED))
  );
}

/**
 * What a compaction marker says in one line, for surfaces that show the
 * thread as text. The summary itself stays behind the marker.
 */
export function compactionMarkerNotice(facts?: {
  removedCount?: number;
  compactionCount?: number;
}): string {
  const count = facts?.removedCount;
  const which = facts?.compactionCount ? ` (compaction #${facts.compactionCount})` : '';
  return count !== undefined
    ? `Context compacted${which}: ${count} earlier message${count === 1 ? '' : 's'} summarized for the model. Your thread keeps them.`
    : `Context compacted${which}: earlier messages were summarized for the model.`;
}

/**
 * What a stopped turn's marker says. The runtime stores the halt as
 * `[Stopped: …]` for the model to read on its next turn; the person gets a
 * plain sentence, without the bracket or the model's first person.
 */
export function contextLoopHaltNotice(content: string): string {
  const body = content
    .trim()
    .replace(/^\[Stopped:\s*/i, '')
    .replace(/\]$/, '')
    .trim();
  const compactions = body.match(/context compaction (\d+) times/i)?.[1];
  if (!compactions) return body;
  return `The context was compacted ${compactions} times in one turn without the work moving forward. Give a more specific next step, or start a new thread if this direction was a dead end.`;
}
