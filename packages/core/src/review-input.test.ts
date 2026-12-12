import { expect, it } from 'vitest';
import { hasPendingReview } from './review-input.js';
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
