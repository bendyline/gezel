import type { ProjectDetail, Question } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  type ActionCardDeps,
  describeHeldAction,
  fileHeldActionCard,
  fileMorningActionCards,
  withdrawHeldActionCards,
} from './action-cards.js';
import type { PendingAction } from './actions.js';

const PROJECT = {
  id: 'p1',
  connectors: [{ id: 'bluesky-posts:1', type: 'bluesky-posts', displayName: 'Studio Bluesky' }],
} as unknown as ProjectDetail;

function deps(pending: PendingAction[]) {
  const questions: Question[] = [];
  const published: string[] = [];
  const d: ActionCardDeps = {
    store: {
      writeQuestion: async (q: Question) => {
        questions.push(q);
      },
      listProjectQuestions: async () => questions,
      updateProjectQuestions: async (_id: string, fn: (qs: Question[]) => boolean) => {
        fn(questions);
      },
    } as never,
    chatEvents: {
      publish: (_scope: unknown, event: { type: string }) => {
        published.push(event.type);
      },
      publishProjectEvent: (_id: string, event: { type: string }) => {
        published.push(event.type);
      },
    } as never,
    connectorActions: { list: async () => ({ pending }) },
  };
  return { d, questions, published };
}

const POST: PendingAction = {
  draftId: 'd1',
  bindingId: 'bluesky-posts:1',
  connectorType: 'bluesky-posts',
  action: 'publish',
  status: 'queued',
  input: { text: 'We shipped the new release today.' },
};

describe('cards for held connector actions', () => {
  it('shows who it goes to and what it says', () => {
    expect(describeHeldAction(POST)).toEqual({ preview: 'We shipped the new release today.' });
    expect(
      describeHeldAction({
        input: {
          to: 'ann@example.com',
          cc: ['bo@example.com'],
          subject: 'Invoice',
          body: 'Attached.',
        },
      }),
    ).toEqual({
      recipients: ['ann@example.com', 'bo@example.com'],
      preview: 'Subject: Invoice\n\nAttached.',
    });
  });

  it('files one card per held draft, and none for a draft that is not held', async () => {
    const { d, questions, published } = deps([POST, { ...POST, draftId: 'd2', status: 'draft' }]);
    const asker = { sessionId: 's1', gezelId: 'g1' };
    const card = await fileHeldActionCard(d, PROJECT, 'd1', asker);
    expect(card?.intent).toMatchObject({
      kind: 'connector-action-approval',
      connection: 'Studio Bluesky',
      action: 'publish',
      draftId: 'd1',
      preview: 'We shipped the new release today.',
    });
    expect(card?.choices).toEqual(['Send it', 'Not now']);
    expect(await fileHeldActionCard(d, PROJECT, 'd1', asker)).toBeNull();
    expect(await fileHeldActionCard(d, PROJECT, 'd2', asker)).toBeNull();
    expect(questions).toHaveLength(1);
    expect(published).toEqual(['question_asked']);
  });

  it('withdraws the card when the action is sent or discarded elsewhere', async () => {
    const { d, questions, published } = deps([POST]);
    await fileHeldActionCard(d, PROJECT, 'd1', { sessionId: 's1', gezelId: 'g1' });
    await withdrawHeldActionCards(d, 'p1', 'd1');
    expect(questions[0]?.answer).toMatchObject({ withdrawn: true, silentSkip: true });
    expect(published).toEqual(['question_asked', 'question_answered']);
    // A later card for the same draft may be filed again once the first is closed.
    expect(
      await fileHeldActionCard(d, PROJECT, 'd1', { sessionId: 's1', gezelId: 'g1' }),
    ).not.toBeNull();
  });

  it('files a card in the morning for every send the night held, as a service card', async () => {
    const { d, questions, published } = deps([
      POST,
      { ...POST, draftId: 'd2' },
      { ...POST, draftId: 'd3', status: 'draft' },
    ]);
    expect(await fileMorningActionCards(d, [PROJECT, { id: 'p2' } as ProjectDetail])).toBe(2);
    expect(questions.map((q) => (q.intent as { draftId: string }).draftId)).toEqual(['d1', 'd2']);
    expect(questions.every((q) => q.sessionId === '')).toBe(true);
    expect(published).toEqual(['question_asked', 'question_asked']);
    // A second morning files nothing new for the same drafts.
    expect(await fileMorningActionCards(d, [PROJECT])).toBe(0);
  });
});
