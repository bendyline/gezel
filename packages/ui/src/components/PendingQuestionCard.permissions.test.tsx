import type { Question } from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

/**
 * The two cards a gezel's send waits on (ADR 0037, connectors/action-cards.ts):
 * a request a page sent while a gezel acted on a signed-in site, and a post or
 * email held in a connection's outbox. Each says where it goes and what it
 * carries, and its first key is the one that lets it go.
 */

vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

vi.mock('../api.js', () => ({
  api: createMockApi({
    answerQuestion: vi.fn().mockImplementation(async (id: string) => ({
      id,
      projectId: 'p1',
      gezelId: 'g1',
      sessionId: 's1',
      prompt: 'answered',
      createdAt: '2026-01-01T00:00:00.000Z',
      answer: { at: '2026-01-01T00:00:01.000Z', selectedChoices: [0] },
    })),
  }),
}));

const { PendingQuestionCard } = await import('./PendingQuestionCard.js');
const { api } = await import('../api.js');

function card(id: string, intent: Question['intent']): Question {
  return {
    id,
    projectId: 'p1',
    gezelId: 'g1',
    sessionId: 's1',
    prompt: 'A gezel wants to send something.',
    choices: ['Allow', 'Don’t allow'],
    allowWriteIn: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...(intent ? { intent } : {}),
  };
}

describe('permission cards for a gezel’s sends', () => {
  it('shows a held web request with its body, and Allow and send answers the first choice', async () => {
    render(
      <PendingQuestionCard
        question={card('q-web', {
          kind: 'web-request-approval',
          bindingId: 'website:1',
          host: 'forum.test',
          method: 'POST',
          url: 'https://forum.test/reply',
          action: 'clicked e3',
          bodyPreview: 'text: Thanks\npassword: •••',
          holdId: 'h1',
        })}
      />,
    );
    expect(screen.getByText('Permission request')).toBeInTheDocument();
    expect(screen.getByText('POST https://forum.test/reply')).toBeInTheDocument();
    expect(screen.getByText(/password: •••/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Allow and send/ }));
    await waitFor(() =>
      expect(api.answerQuestion).toHaveBeenCalledWith('q-web', { selectedChoices: [0] }),
    );
  });

  it('shows a held post with its connection and text, and Not now answers the second choice', async () => {
    render(
      <PendingQuestionCard
        question={card('q-post', {
          kind: 'connector-action-approval',
          bindingId: 'bluesky-posts:1',
          connectorType: 'bluesky-posts',
          connection: 'Studio Bluesky',
          action: 'publish',
          draftId: 'd1',
          preview: 'We shipped the new release today.',
        })}
      />,
    );
    expect(screen.getAllByText('Studio Bluesky').length).toBeGreaterThan(0);
    expect(screen.getByText('We shipped the new release today.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() =>
      expect(api.answerQuestion).toHaveBeenCalledWith('q-post', { selectedChoices: [1] }),
    );
  });
});
