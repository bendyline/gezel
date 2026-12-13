import type { Task } from './schemas/task.js';

// Customer Voice stores changes as events. A stale review which has already
// been answered must not qualify a new batch for dispatch.
export function hasPendingReview(text: string | null | undefined): boolean {
  if (!text) return false;
  try {
    const { events } = JSON.parse(text);
    if (!Array.isArray(events)) return false;
    const entries = new Map<string, { needed: boolean; posted: boolean }>();
    for (const event of events) {
      const data = event?.data;
      if (!data) continue;
      if (
        ['review', 'survey', 'comment'].includes(event.kind) &&
        typeof data.id === 'string' &&
        data.id &&
        typeof event.note === 'string' &&
        event.note.trim() &&
        !entries.has(data.id)
      ) {
        entries.set(data.id, { needed: data.replyNeeded === true, posted: false });
      }
      const entry = entries.get(data.feedbackId);
      if (!entry) continue;
      if (event.kind === 'edited' && typeof data.replyNeeded === 'boolean')
        entry.needed = data.replyNeeded;
      if (event.kind === 'replied' || (event.kind === 'reply' && data.posted === true))
        entry.posted = true;
    }
    return [...entries.values()].some((entry) => entry.needed && !entry.posted);
  } catch {
    return false;
  }
}
export const missingReviewMessage =
  'Add a review that needs a reply in Customer Voice first, or choose Draft a reply.';

/** The book that drafts replies to Customer Voice reviews. */
export const REVIEW_REPLY_BATCH_ID = 'review-reply-batch';

/** Whether starting this book needs a review waiting for a reply. */
export function launchNeedsWaitingReview(craftbookId: string | null | undefined): boolean {
  return craftbookId === REVIEW_REPLY_BATCH_ID;
}

/** The same question for a task, which may carry the book under its catalog id. */
export function taskNeedsWaitingReview(
  task: Pick<Task, 'craftbook' | 'sourceCraftbookIds'>,
): boolean {
  return (
    launchNeedsWaitingReview(task.craftbook.id) ||
    Boolean(
      task.sourceCraftbookIds?.some(
        (source) => source.role === 'main' && launchNeedsWaitingReview(source.catalogId),
      ),
    )
  );
}

/**
 * Whether a project has a review waiting for a reply. Only a Customer Voice
 * project keeps them. Each host reads its `feedback.json` its own way, and a
 * file it cannot read counts as none.
 */
export async function hasReviewWaiting(
  projectTypeId: string | undefined,
  readFeedback: () => Promise<string | null | undefined>,
): Promise<boolean> {
  if (projectTypeId !== 'customer-voice') return false;
  return hasPendingReview(await readFeedback().catch(() => null));
}
