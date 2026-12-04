import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageBubble } from './chat-bubbles.js';

vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'light' }));

describe('MessageBubble automatic context compaction', () => {
  it('renders a durable maintenance marker with exact window facts', () => {
    render(
      // biome-ignore lint/a11y/useValidAriaRole: MessageBubble's domain role selects the message author; it is not forwarded as an ARIA role.
      <MessageBubble
        role="assistant"
        content="[Earlier in this conversation, summarized to fit the model context:\n\n- Keep the exact citations.]"
        authorLabel="Dina"
        authorIcon={null}
        synthetic="compaction-summary"
        contextCompaction={{
          removedCount: 14,
          contextWindow: 40_960,
          estimatedTokensBefore: 29_100,
          compactionCount: 2,
          autoCompactRatio: 0.7,
        }}
      />,
    );

    expect(
      screen.getByRole('complementary', { name: 'Automatic context compaction' }),
    ).toHaveTextContent('Context auto-compacted');
    // The thread keeps those messages; the marker says who the summary is for.
    expect(screen.getByText(/14 earlier messages summarized for the model/)).toHaveTextContent(
      '40K-token window · compaction #2',
    );
    expect(screen.getByText(/View continuity summary/)).toHaveTextContent('triggered around 70%');
    expect(screen.queryByText('Dina')).not.toBeInTheDocument();
  });

  it('keeps legacy summaries visible without invented measurements', () => {
    render(
      // biome-ignore lint/a11y/useValidAriaRole: MessageBubble's domain role selects the message author; it is not forwarded as an ARIA role.
      <MessageBubble
        role="assistant"
        content="[Earlier in this conversation: concise summary]"
        authorLabel="Dina"
        authorIcon={null}
        synthetic="compaction-summary"
      />,
    );

    expect(
      screen.getByText('Earlier messages were summarized so the conversation could continue.'),
    ).toBeInTheDocument();
  });

  it('draws a turn the runtime stopped as a marker, not as something the gezel said', () => {
    render(
      // biome-ignore lint/a11y/useValidAriaRole: MessageBubble's domain role selects the message author; it is not forwarded as an ARIA role.
      <MessageBubble
        role="assistant"
        content="[Stopped: this turn triggered context compaction 2 times without making progress, which usually means I'm stuck repeating the same approach. Try giving me a more specific next step, or start a new session if the previous direction was a dead end.]"
        authorLabel="Dina"
        authorIcon={null}
        synthetic="context-loop-halt"
      />,
    );

    const marker = screen.getByRole('complementary', { name: 'Turn stopped' });
    expect(marker).toHaveTextContent('Turn stopped');
    expect(marker).toHaveTextContent(
      'The context was compacted 2 times in one turn without the work moving forward.',
    );
    expect(marker).not.toHaveTextContent('[Stopped');
    expect(screen.queryByText('Dina')).not.toBeInTheDocument();
  });
});
