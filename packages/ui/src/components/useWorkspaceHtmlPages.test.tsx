import type { ChatEventEnvelope } from '@bendyline/gezel';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

/** A project stream the test feeds by hand. */
const stream = vi.hoisted(() => {
  let push: ((envelope: ChatEventEnvelope) => void) | null = null;
  return {
    emit(envelope: ChatEventEnvelope) {
      push?.(envelope);
    },
    async *events(opts: { signal?: AbortSignal }): AsyncGenerator<ChatEventEnvelope> {
      const queue: ChatEventEnvelope[] = [];
      let wake: (() => void) | null = null;
      push = (envelope) => {
        queue.push(envelope);
        wake?.();
      };
      while (!opts.signal?.aborted) {
        const next = queue.shift();
        if (next) {
          yield next;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
          opts.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
    },
  };
});

vi.mock('../shared-chat-events.js', () => ({
  streamSharedProjectChatEvents: (opts: { signal?: AbortSignal }) => stream.events(opts),
}));

const { api } = await import('../api.js');
const { mayChangeHtmlPages, useWorkspaceHtmlPages } = await import('./useWorkspaceHtmlPages.js');

function envelope(event: ChatEventEnvelope['event']): ChatEventEnvelope {
  return { sessionId: 's1', gezelId: 'hieu', projectId: 'space-war', event };
}

const writeTool = (path: string, success = true): ChatEventEnvelope['event'] => ({
  type: 'tool',
  name: 'write_file',
  durationMs: 4,
  success,
  path,
});

describe('mayChangeHtmlPages', () => {
  it('reads a successful HTML write or a turn end as a possible new page', () => {
    expect(mayChangeHtmlPages(writeTool('index.html'))).toBe(true);
    expect(mayChangeHtmlPages(writeTool('game/play.HTM'))).toBe(true);
    expect(mayChangeHtmlPages({ type: 'done' })).toBe(true);
    expect(
      mayChangeHtmlPages({
        type: 'tool',
        name: 'write_files',
        durationMs: 4,
        success: true,
        paths: ['script.js', 'index.html'],
      }),
    ).toBe(true);
  });

  it('ignores failed writes, other files, and streaming deltas', () => {
    expect(mayChangeHtmlPages(writeTool('index.html', false))).toBe(false);
    expect(mayChangeHtmlPages(writeTool('script.js'))).toBe(false);
    expect(mayChangeHtmlPages({ type: 'delta', content: 'index.html' } as never)).toBe(false);
  });
});

describe('useWorkspaceHtmlPages', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists again when a gezel writes a page during the conversation', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValueOnce({ files: [] });
    const { result } = renderHook(() => useWorkspaceHtmlPages('space-war'));
    await waitFor(() => expect(api.listProjectWorkspaceHtmlPages).toHaveBeenCalledTimes(1));
    expect(result.current.pages).toEqual([]);

    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValueOnce({
      files: [{ path: 'index.html', type: 'file' }],
    } as never);
    act(() => stream.emit(envelope(writeTool('index.html'))));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    await waitFor(() => expect(result.current.pages).toEqual(['index.html']));
    expect(api.listProjectWorkspaceHtmlPages).toHaveBeenLastCalledWith('space-war');
  });

  it('does not list again for work that cannot add a page', async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValue({ files: [] });
    renderHook(() => useWorkspaceHtmlPages('space-war'));
    await waitFor(() => expect(api.listProjectWorkspaceHtmlPages).toHaveBeenCalledTimes(1));

    act(() => stream.emit(envelope(writeTool('script.js'))));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(api.listProjectWorkspaceHtmlPages).toHaveBeenCalledTimes(1);
  });

  it("never shows another project's pages while the next one lists", async () => {
    vi.mocked(api.listProjectWorkspaceHtmlPages).mockResolvedValueOnce({
      files: [{ path: 'index.html', type: 'file' }],
    } as never);
    const { result, rerender } = renderHook(({ id }) => useWorkspaceHtmlPages(id), {
      initialProps: { id: 'space-war' as string | null },
    });
    await waitFor(() => expect(result.current.pages).toEqual(['index.html']));

    vi.mocked(api.listProjectWorkspaceHtmlPages).mockReturnValueOnce(new Promise(() => {}));
    rerender({ id: 'invoices' });
    expect(result.current.pages).toEqual([]);
  });
});
