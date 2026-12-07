import type { ChatEvent } from '@bendyline/gezel';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { streamSharedProjectChatEvents } from '../shared-chat-events.js';

/** One listing for a burst of writes, such as a page and its script saved together. */
const RELIST_DEBOUNCE_MS = 750;

const NO_PAGES: string[] = [];

/**
 * Whether a project event may have added a previewable page: a successful
 * tool call that touched an HTML file, or the end of a turn. A turn end
 * covers the providers whose own tools write files without a `tool` event
 * (Copilot, the agent CLIs).
 */
export function mayChangeHtmlPages(event: ChatEvent): boolean {
  if (event.type === 'done') return true;
  if (event.type !== 'tool' || !event.success) return false;
  const touched = [...(event.path ? [event.path] : []), ...(event.paths ?? [])];
  return touched.some((path) => /\.html?$/i.test(path));
}

/**
 * The open project's previewable workspace pages, for the Output pane. Listed
 * when the project opens, and again when work in it writes an HTML file or
 * ends a turn. It used to be listed only on open and when a file tab opened,
 * so a game a gezel wrote during the conversation stayed invisible: Output
 * said there was nothing to preview until the project was reopened.
 */
export function useWorkspaceHtmlPages(projectId: string | null): {
  pages: string[];
  refresh: () => void;
} {
  const [listed, setListed] = useState<{ projectId: string; pages: string[] } | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const enabled = projectId !== null && runtimeCapabilities().htmlPreview;

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is a bump counter — incrementing it is the re-list trigger.
  useEffect(() => {
    if (!enabled || projectId === null) return;
    let cancelled = false;
    api.listProjectWorkspaceHtmlPages(projectId).then(
      (res) => {
        if (!cancelled) setListed({ projectId, pages: res.files.map((file) => file.path) });
      },
      () => {
        // Keep the last listing; the next write or turn end lists again.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, projectId, revision]);

  useEffect(() => {
    if (!enabled || projectId === null) return;
    const ctrl = new AbortController();
    let timer: number | null = null;
    void (async () => {
      try {
        for await (const envelope of streamSharedProjectChatEvents({
          url: api.projectEventsUrl(projectId),
          headers: api.authHeader(),
          signal: ctrl.signal,
          fetch: api.getFetch(),
        })) {
          if (!mayChangeHtmlPages(envelope.event)) continue;
          if (timer !== null) window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            timer = null;
            refresh();
          }, RELIST_DEBOUNCE_MS);
        }
      } catch {
        /* stream ended or aborted */
      }
    })();
    return () => {
      ctrl.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [enabled, projectId, refresh]);

  return { pages: listed?.projectId === projectId ? listed.pages : NO_PAGES, refresh };
}
