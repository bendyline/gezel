import type { ChatMessage } from './schemas/gezel.js';

/**
 * Where a model's view of a saved thread begins.
 *
 * A compaction deletes nothing. It inserts a summary after the turns it
 * folded, and from then on the model is shown that summary and what follows
 * it, while the person keeps the whole thread. The last summary in the list
 * is the boundary; a thread that was never compacted starts at 0.
 *
 * Earlier builds replaced the folded turns with the summary, so their threads
 * have the summary first and the same rule reads them unchanged.
 */
export function modelContextStart(messages: readonly Pick<ChatMessage, 'synthetic'>[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.synthetic === 'compaction-summary') return index;
  }
  return 0;
}

/** The messages a model is shown: the last compaction summary and everything after it. */
export function modelContextMessages<T extends Pick<ChatMessage, 'synthetic'>>(
  messages: readonly T[],
): T[] {
  return messages.slice(modelContextStart(messages));
}
