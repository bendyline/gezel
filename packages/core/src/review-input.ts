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
