import type { GezelSummary, HistoryEntry, Project } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

// Replace the singleton api with a fresh mock so each test starts clean.
// `createMockApi()` returns a Proxy that lazily attaches a vi.fn() the
// first time a method is accessed; `vi.mocked(api.X).mockResolvedValue`
// in each test then customizes responses.
vi.mock('../api.js', () => ({ api: createMockApi() }));

const layout = vi.hoisted(() => ({ compact: false }));
vi.mock('../components/useCompactLayout.js', () => ({ useCompactLayout: () => layout.compact }));

// Stub the Radix Select primitive so filter dropdowns behave as plain
// <select> in tests — we're testing HistoryView, not Radix portals.
vi.mock('../primitives/index.js', () => primitivesMock);

const { HistoryView } = await import('./HistoryView.js');
const { api } = await import('../api.js');

function makeEvent(overrides: Partial<HistoryEntry & { entryType: 'event' }> = {}): HistoryEntry {
  return {
    entryType: 'event',
    id: 'e-1',
    kind: 'gezel.created',
    summary: 'Created gezel Maya',
    at: new Date().toISOString(),
    gezelId: 'gz-maya',
    projectId: 'pj-default',
    ...overrides,
  } as HistoryEntry;
}

function makeSession(
  overrides: Partial<HistoryEntry & { entryType: 'session' }> = {},
): HistoryEntry {
  return {
    entryType: 'session',
    id: 'sess-1',
    title: 'how do I bake bread',
    gezelId: 'gz-maya',
    projectId: 'pj-default',
    messageCount: 5,
    durationMs: 120_000,
    lastActivityAt: new Date().toISOString(),
    ...overrides,
  } as HistoryEntry;
}

const FAKE_GEZELS: GezelSummary[] = [
  { id: 'gz-maya', name: 'Maya', role: 'Researcher' } as GezelSummary,
  { id: 'gz-bob', name: 'Bob' } as GezelSummary,
];

const FAKE_PROJECTS: Project[] = [
  { id: 'pj-default', name: 'default' } as Project,
  { id: 'pj-alpha', name: 'Alpha' } as Project,
];

describe('HistoryView', () => {
  beforeEach(() => {
    vi.mocked(api.listGezels).mockResolvedValue({ gezels: FAKE_GEZELS });
    vi.mocked(api.listProjects).mockResolvedValue({ projects: FAKE_PROJECTS });
    vi.mocked(api.listHistory).mockResolvedValue({ entries: [] });
    vi.mocked(api.searchSessions).mockResolvedValue({ engine: 'fts', results: [] });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the empty-state hint when no entries come back', async () => {
    render(<HistoryView />);
    await waitFor(() => {
      expect(screen.getByText(/No entries yet/i)).toBeInTheDocument();
    });
    expect(api.listHistory).toHaveBeenCalledWith(expect.objectContaining({ limit: 200 }));
  });

  it('on a phone, opens an entry in place of the list and goes back', async () => {
    layout.compact = true;
    try {
      vi.mocked(api.listHistory).mockResolvedValue({
        entries: [
          makeEvent({ id: 'e-1', kind: 'gezel.created', summary: 'Created gezel Maya' }),
          makeEvent({ id: 'e-2', kind: 'gezel.created', summary: 'Created gezel Joss' }),
        ],
      });
      const user = userEvent.setup();
      const { container } = render(<HistoryView />);
      const list = await waitFor(() => {
        const el = container.querySelector('.history-list');
        expect(el).not.toBeNull();
        return el!;
      });
      const detail = container.querySelector('.history-detail')!;
      await screen.findAllByText(/Created gezel Joss/);
      expect(list).not.toHaveAttribute('hidden');
      expect(detail).toHaveAttribute('hidden');

      await user.click(within(list as HTMLElement).getByText(/Created gezel Joss/));
      expect(list).toHaveAttribute('hidden');
      expect(detail).not.toHaveAttribute('hidden');

      await user.click(screen.getByRole('button', { name: 'Back to history' }));
      expect(list).not.toHaveAttribute('hidden');
      expect(detail).toHaveAttribute('hidden');
    } finally {
      layout.compact = false;
    }
  });

  it('lists event and session entries with their gezel + project chips', async () => {
    vi.mocked(api.listHistory).mockResolvedValue({
      entries: [
        makeEvent({ id: 'e-1', kind: 'gezel.created', summary: 'Created gezel Maya' }),
        makeSession({ id: 'sess-1', title: 'how do I bake bread', messageCount: 5 }),
      ],
    });
    render(<HistoryView />);

    await waitFor(() => {
      // getAllByText: the newest entry auto-selects, so its summary also
      // appears in the detail pane.
      expect(screen.getAllByText(/Created gezel Maya/).length).toBeGreaterThan(0);
    });

    // Event row shows the kind, summary, and chips for project + gezel.
    const kindEls = screen.getAllByText('Crew member created');
    expect(kindEls.some((el) => el.className.includes('history-kind'))).toBe(true);
    expect(screen.getAllByText('Maya').length).toBeGreaterThanOrEqual(1);

    // Session row uses its own renderer with msg count and activity.
    expect(screen.getByText(/how do I bake bread/)).toBeInTheDocument();
    expect(screen.getByText(/5 msgs/)).toBeInTheDocument();
  });

  it('shows the API error when listHistory rejects', async () => {
    vi.mocked(api.listHistory).mockRejectedValue(new Error('boom — 503'));
    render(<HistoryView />);
    await waitFor(() => {
      expect(screen.getByText(/boom — 503/)).toBeInTheDocument();
    });
  });

  it('renders event details as labeled, readable fields instead of JSON', async () => {
    const evt = makeEvent({
      id: 'e-99',
      kind: 'gezel.renamed',
      summary: 'Renamed Maya to Mai',
      details: {
        oldName: 'Maya',
        newName: 'Mai',
        changed: ['name', 'description'],
        patch: { reasoningEffort: 'high', sandboxCopilot: true },
      },
    });
    vi.mocked(api.listHistory).mockResolvedValue({ entries: [evt] });
    render(<HistoryView />);

    const row = await screen.findByRole('button', { name: /Renamed Maya to Mai/ });
    fireEvent.click(row);

    const detail = screen.getByRole('article');
    expect(within(detail).getByRole('heading', { name: 'Renamed Maya to Mai' })).toBeVisible();
    expect(within(detail).getByText('Previous name')).toBeVisible();
    expect(within(detail).getAllByText('Maya').length).toBeGreaterThan(0);
    expect(within(detail).getByText('Reasoning effort')).toBeVisible();
    expect(within(detail).getByText('Yes')).toBeVisible();
    expect(within(detail).getByText('Record reference')).not.toBeVisible();
    fireEvent.click(within(detail).getByText('Record ID'));
    expect(within(detail).getByText('Record reference')).toBeVisible();
    expect(within(detail).getByText('e-99')).toBeVisible();
    expect(within(detail).queryByText('"entryType"')).not.toBeInTheDocument();
    expect(detail.querySelector('pre')).toBeNull();
  });

  it('renders chat thread timing and model information in conversation sections', async () => {
    vi.mocked(api.listHistory).mockResolvedValue({
      entries: [
        makeSession({
          id: 'sess-readable',
          title: 'Plan the autumn catalog',
          createdAt: '2026-08-17T19:00:00.000Z',
          lastActivityAt: '2026-08-17T19:05:32.000Z',
          durationMs: 332_000,
          messageCount: 4,
          providerName: 'mlx',
          model: 'qwen3.6-27b-q8',
        }),
      ],
    });
    render(<HistoryView />);

    const detail = await screen.findByRole('article');
    expect(within(detail).getByRole('heading', { name: 'Plan the autumn catalog' })).toBeVisible();
    expect(within(detail).getByText('5 minutes 32 seconds')).toBeVisible();
    expect(within(detail).getByText('MLX')).toBeVisible();
    expect(within(detail).getByText('qwen3.6-27b-q8')).toBeVisible();
    expect(detail.querySelector('pre')).toBeNull();
  });

  it('keeps recorded diffs in a dedicated changes section', async () => {
    vi.mocked(api.listHistory).mockResolvedValue({
      entries: [
        makeEvent({
          kind: 'tool.called',
          summary: 'Tool apply_patch ran',
          details: {
            tool: 'apply_patch',
            diff: '@@ -1 +1 @@\n-old\n+new',
            addedLines: 1,
            removedLines: 1,
          },
        }),
      ],
    });
    render(<HistoryView />);

    const detail = await screen.findByRole('article');
    expect(within(detail).getByRole('heading', { name: 'Changes' })).toBeVisible();
    expect(within(detail).getByRole('button', { name: /Show diff \(\+1 −1\)/ })).toBeVisible();
    expect(within(detail).queryByText('Diff')).not.toBeInTheDocument();
  });

  it('lists what happened to the work outside debug mode, and everything in it', async () => {
    render(<HistoryView />);
    await waitFor(() =>
      expect(api.listHistory).toHaveBeenCalledWith(expect.objectContaining({ audience: 'person' })),
    );
    expect(screen.getByRole('option', { name: 'Task created' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Tool called' })).not.toBeInTheDocument();

    vi.mocked(api.listHistory).mockClear();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:config-updated', { detail: { debugMode: true } }),
      );
    });
    await waitFor(() => expect(api.listHistory).toHaveBeenCalled());
    expect(vi.mocked(api.listHistory).mock.calls.at(-1)?.[0]).not.toHaveProperty('audience');
  });

  it('typing in the search box and clicking Refresh re-queries with q', async () => {
    render(<HistoryView />);
    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalled();
    });
    vi.mocked(api.listHistory).mockClear();

    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText('Search…'), 'maya');
    await user.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalledWith(expect.objectContaining({ q: 'maya' }));
    });
  });

  it('coalesces rapid typing into one history and transcript search', async () => {
    render(<HistoryView />);
    await screen.findByText(/No entries yet/i);
    vi.mocked(api.listHistory).mockClear();
    const input = screen.getByRole('textbox', { name: 'Search history' });
    fireEvent.change(input, { target: { value: 'm' } });
    fireEvent.change(input, { target: { value: 'ma' } });
    fireEvent.change(input, { target: { value: 'maya' } });
    await waitFor(() =>
      expect(api.listHistory).toHaveBeenCalledWith({ limit: 200, q: 'maya', audience: 'person' }),
    );
    expect(api.listHistory).toHaveBeenCalledTimes(1);
    expect(api.searchSessions).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/No entries yet/i)).not.toBeInTheDocument();
    expect(await screen.findByText(/No matching entries/i)).toBeVisible();
  });

  it('ignores a superseded search even when its response arrives last', async () => {
    let resolveOlder!: (value: { entries: HistoryEntry[] }) => void;
    vi.mocked(api.listHistory).mockImplementation((filter) => {
      if (filter?.q === 'old')
        return new Promise((resolve) => {
          resolveOlder = resolve;
        });
      return Promise.resolve({
        entries: filter?.q ? [makeEvent({ summary: 'Newest match' })] : [],
      });
    });
    render(<HistoryView />);
    await screen.findByText(/No entries yet/i);
    const input = screen.getByRole('textbox', { name: 'Search history' });
    fireEvent.change(input, { target: { value: 'old' } });
    await waitFor(() => expect(resolveOlder).toBeTypeOf('function'));
    fireEvent.change(input, { target: { value: 'new' } });
    await screen.findAllByText('Newest match');
    await act(async () => resolveOlder({ entries: [makeEvent({ summary: 'Stale match' })] }));
    expect(screen.queryByText('Stale match')).not.toBeInTheDocument();
    expect(screen.getAllByText('Newest match').length).toBeGreaterThan(0);
  });

  it('does not let a superseded failure replace the current results', async () => {
    let rejectOlder!: (reason: Error) => void;
    vi.mocked(api.listHistory).mockImplementation((filter) => {
      if (filter?.q === 'old')
        return new Promise((_, reject) => {
          rejectOlder = reject;
        });
      return Promise.resolve({
        entries: filter?.q ? [makeEvent({ summary: 'Current match' })] : [],
      });
    });
    render(<HistoryView />);
    await screen.findByText(/No entries yet/i);
    const input = screen.getByRole('textbox', { name: 'Search history' });
    fireEvent.change(input, { target: { value: 'old' } });
    await waitFor(() => expect(rejectOlder).toBeTypeOf('function'));
    fireEvent.change(input, { target: { value: 'new' } });
    await screen.findAllByText('Current match');
    await act(async () => rejectOlder(new Error('Stale failure')));
    expect(screen.queryByText('Stale failure')).not.toBeInTheDocument();
  });

  it('selecting a kind filter triggers a refetch with that kind', async () => {
    render(<HistoryView />);
    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalled();
    });
    vi.mocked(api.listHistory).mockClear();

    // Three Select dropdowns exist: project, gezel, kind. The mock
    // primitive renders each as a real <select>; the kind one is the
    // third. Pick by its option text since "All projects" / "All gezels"
    // / "All kinds" are unique to each.
    const kindSelect = screen.getAllByTestId('mock-select').find((el) => {
      return within(el).queryByText(/All kinds/) !== null;
    });
    expect(kindSelect).toBeDefined();

    fireEvent.change(kindSelect as HTMLSelectElement, { target: { value: 'gezel.created' } });

    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'gezel.created' }),
      );
    });
  });

  it('the "session" kind filter is applied client-side, not via the API kind param', async () => {
    vi.mocked(api.listHistory).mockResolvedValue({
      entries: [
        makeEvent({ id: 'e-1', summary: 'event entry' }),
        makeSession({ id: 'sess-1', title: 'session entry' }),
      ],
    });
    render(<HistoryView />);
    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalled();
    });
    vi.mocked(api.listHistory).mockClear();

    const kindSelect = screen.getAllByTestId('mock-select').find((el) => {
      return within(el).queryByText(/All kinds/) !== null;
    }) as HTMLSelectElement;
    fireEvent.change(kindSelect, { target: { value: 'session' } });

    await waitFor(() => {
      const lastCall = vi.mocked(api.listHistory).mock.calls.at(-1)?.[0] as
        | { kind?: string }
        | undefined;
      expect(lastCall?.kind).toBeUndefined();
    });

    // The event row should disappear, the session row should remain.
    await waitFor(() => {
      expect(screen.queryByText(/event entry/)).not.toBeInTheDocument();
    });
    expect(screen.getAllByText(/session entry/).length).toBeGreaterThan(0);
  });

  it('hides the project filter when a projectId prop is provided (embedded mode)', async () => {
    render(<HistoryView projectId="pj-default" />);

    await waitFor(() => {
      expect(api.listHistory).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 'pj-default' }),
      );
    });

    // The remaining Select dropdowns should NOT include "All projects".
    const allSelects = screen.getAllByTestId('mock-select');
    const hasProjectSelect = allSelects.some(
      (el) => within(el).queryByText(/All projects/) !== null,
    );
    expect(hasProjectSelect).toBe(false);
  });
});
