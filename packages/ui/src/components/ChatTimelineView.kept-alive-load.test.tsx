import type { ChatEventEnvelope } from '@bendyline/gezel';
import { render, screen } from '@testing-library/react';
import { Activity } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));
vi.mock('../shared-chat-events.js', () => ({
  streamSharedProjectChatEvents: async function* ({ signal }: { signal?: AbortSignal }) {
    await new Promise<void>((resolve) =>
      signal?.addEventListener('abort', () => resolve(), { once: true }),
    );
    return undefined as unknown as ChatEventEnvelope;
  },
}));

const { ChatTimelineView } = await import('./ChatTimelineView.js');

describe('ChatTimelineView kept alive while its first load is cut off', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn() as unknown as Element['scrollTo'];
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('shows the empty state when shown again, instead of loading forever', async () => {
    // The first page has landed and the trailing read is still out when the
    // person leaves: on a phone, opening a project a second after launch.
    // Home's first-run welcome (and its model setup) is the empty state, so
    // a timeline left loading hid it for good.
    let releaseTrailingRead: () => void = () => {};
    const loadTimeline = vi
      .fn()
      .mockResolvedValueOnce({ hasMore: false, messages: [] })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseTrailingRead = () => resolve({ hasMore: false, messages: [] });
          }),
      )
      .mockResolvedValue({ hasMore: false, messages: [] });
    const view = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <ChatTimelineView
          scopeKey="global"
          activeSessionId={undefined}
          loadTimeline={loadTimeline}
          streamUrl={() => 'https://example.invalid/events'}
          emptyContent={<h3>Choose how I will answer</h3>}
        />
      </Activity>
    );

    const { rerender } = render(view('visible'));
    await vi.waitFor(() => expect(loadTimeline).toHaveBeenCalledTimes(2));
    rerender(view('hidden'));
    releaseTrailingRead();
    rerender(view('visible'));

    expect(await screen.findByText('Choose how I will answer')).toBeTruthy();
  });
});
