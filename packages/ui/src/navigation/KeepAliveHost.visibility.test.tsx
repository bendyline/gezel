import type { RecentTab } from '@bendyline/gezel';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
const { KeepAliveHost } = await import('./KeepAliveHost.js');

const project = (id: string) => ({ at: 0, order: 0, kind: 'project', id }) as RecentTab;

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  Object.defineProperty(document, 'hidden', { configurable: true, value: state === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('KeepAliveHost while the window is hidden', () => {
  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
  });

  it('drops hidden views ten minutes after the window was hidden', () => {
    vi.useFakeTimers();
    const view = (tab: RecentTab | null) => (
      <div data-testid={`view-${tab && 'id' in tab ? tab.id : 'home'}`} />
    );
    const { rerender } = render(
      <KeepAliveHost selection={project('a')} hiddenLimit={3} render={view} />,
    );
    rerender(<KeepAliveHost selection={project('b')} hiddenLimit={3} render={view} />);
    expect(screen.queryByTestId('view-a')).not.toBeNull();

    act(() => setVisibility('hidden'));
    act(() => vi.advanceTimersByTime(9 * 60_000));
    expect(screen.queryByTestId('view-a')).not.toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.queryByTestId('view-a')).toBeNull();
    expect(screen.queryByTestId('view-b')).not.toBeNull();
  });

  it('keeps hidden views when the window comes back first', () => {
    vi.useFakeTimers();
    const view = (tab: RecentTab | null) => (
      <div data-testid={`view-${tab && 'id' in tab ? tab.id : 'home'}`} />
    );
    const { rerender } = render(
      <KeepAliveHost selection={project('a')} hiddenLimit={3} render={view} />,
    );
    rerender(<KeepAliveHost selection={project('b')} hiddenLimit={3} render={view} />);
    act(() => setVisibility('hidden'));
    act(() => vi.advanceTimersByTime(60_000));
    act(() => setVisibility('visible'));
    // Nine minutes after A was hidden: the timeout armed while the window was
    // hidden must not fire early once the window is back.
    act(() => vi.advanceTimersByTime(8 * 60_000));
    expect(screen.queryByTestId('view-a')).not.toBeNull();
  });
});
