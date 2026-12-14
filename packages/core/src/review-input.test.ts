import { expect, it } from 'vitest';
import { hasPendingReview, hasReviewWaiting, taskNeedsWaitingReview } from './review-input.js';
it('checks the current state of a review and ignores malformed logs', () => {
  const review = { kind: 'review', note: 'I had to wait', data: { id: 'fb-1', replyNeeded: true } };
  const log = (...more: object[]) => JSON.stringify({ events: [review, ...more] });
  expect(hasPendingReview('{')).toBe(false);
  expect(hasPendingReview(JSON.stringify(review))).toBe(false);
  expect(hasPendingReview(log())).toBe(true);
  expect(
    hasPendingReview(log({ kind: 'edited', data: { feedbackId: 'fb-1', replyNeeded: false } })),
  ).toBe(false);
  expect(hasPendingReview(log({ kind: 'replied', data: { feedbackId: 'fb-1' } }))).toBe(false);
});
it('asks only Customer Voice projects for a waiting review, under either book id', async () => {
  const waiting = JSON.stringify({
    events: [{ kind: 'review', note: 'Late', data: { id: 'fb-1', replyNeeded: true } }],
  });
  expect(await hasReviewWaiting('customer-voice', async () => waiting)).toBe(true);
  expect(await hasReviewWaiting('web-app', async () => waiting)).toBe(false);
  expect(
    await hasReviewWaiting('customer-voice', async () => {
      throw new Error('missing');
    }),
  ).toBe(false);
  const book = { id: 'cb-7' } as never;
  expect(taskNeedsWaitingReview({ craftbook: { id: 'review-reply-batch' } as never })).toBe(true);
  expect(
    taskNeedsWaitingReview({
      craftbook: book,
      sourceCraftbookIds: [{ role: 'main', catalogId: 'review-reply-batch' }],
    }),
  ).toBe(true);
  expect(
    taskNeedsWaitingReview({
      craftbook: book,
      sourceCraftbookIds: [{ role: 'spawn', catalogId: 'review-reply-batch' }],
    }),
  ).toBe(false);
});
