import type { PromptConnectorOffer, Question } from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

/**
 * A web address in a question's note is saved on Submit and given to the
 * gezel's turn, as the composer does on Send. See docs/prompt-connectors.md.
 */

vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const PAGE: PromptConnectorOffer = {
  rule: 'web-page',
  connectorType: 'website',
  effect: 'include',
  subject: 'https://gezel.com/platform',
  label: 'gezel.com/platform',
  typeName: 'Websites',
  typeTags: ['web', 'pages'],
};

vi.mock('../api.js', () => ({
  api: createMockApi({
    promptConnectorOffers: vi.fn().mockResolvedValue({ offers: [PAGE] }),
    acceptPromptConnectorOffer: vi.fn().mockResolvedValue({
      inclusion: {
        connectorType: 'website',
        subject: PAGE.subject,
        label: PAGE.label,
        title: 'The Gezel platform',
        path: 'data/saved-pages/gezel-com/001--platform--1a2b3c4d.md',
      },
    }),
    answerQuestion: vi.fn().mockImplementation(async (id: string) => ({
      id,
      projectId: 'default',
      gezelId: 'daouda',
      sessionId: 'sess-1',
      prompt: 'How should I proceed?',
      createdAt: '2026-01-01T00:00:00.000Z',
      answer: { at: '2026-01-01T00:00:01.000Z' },
    })),
    listConnectorTypes: vi.fn().mockResolvedValue({ items: [] }),
  }),
}));

const { PendingQuestionCard } = await import('./PendingQuestionCard.js');
const { api } = await import('../api.js');

function question(id: string): Question {
  return {
    id,
    projectId: 'default',
    gezelId: 'daouda',
    sessionId: 'sess-1',
    prompt: 'How should I proceed?',
    choices: ['Use general knowledge'],
    allowWriteIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('a web address in a question’s note', () => {
  it('says it will be saved, and Submit saves it before answering', async () => {
    render(<PendingQuestionCard question={question('q-note-page')} />);
    const note = 'Use this: https://gezel.com/platform';
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a note (optional)' }), {
      target: { value: note },
    });
    expect(await screen.findByText(/will be saved here and included in the chat/)).toBeVisible();
    expect(api.acceptPromptConnectorOffer).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => expect(api.answerQuestion).toHaveBeenCalled());
    expect(api.acceptPromptConnectorOffer).toHaveBeenCalledWith('default', {
      rule: 'web-page',
      subject: PAGE.subject,
    });
    expect(vi.mocked(api.acceptPromptConnectorOffer).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api.answerQuestion).mock.invocationCallOrder[0] ?? 0,
    );
    expect(api.answerQuestion).toHaveBeenCalledWith('q-note-page', { writeIn: note });
  });
});
