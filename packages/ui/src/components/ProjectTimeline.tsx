import { isTaskOrCraftbookSession, parseTaskRef } from '@bendyline/gezel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { ChatTimelineView } from './ChatTimelineView.js';
import type { ToolActivity } from './chat-bubbles.js';
import type { OpenChatReference } from './chat-open-command.js';
import type { TaskReferenceOptions } from './chat-timeline-props.js';
import { selectQueuedTaskEntries } from './queued-task-entries.js';
import { useProjectActiveTasks } from './useProjectActiveTasks.js';

/**
 * Project-scoped chat timeline. Loads + tails every session in the
 * project, interleaved chronologically. When `gezelId` is set, the
 * timeline is additionally filtered to that gezel's sessions — used by
 * the per-gezel Chat tab to feel like a DM scoped to one project.
 *
 * When `taskRef` is set, the timeline narrows to the sessions pinned to
 * that task — used by the Task detail's Chat tab, whose header names a
 * single task and must not show the rest of the project's conversation.
 * Handoff sessions (a different gezel picking up the same task via
 * `advance_task_step`) share the ref and stay in view.
 *
 * The composer (rendered by the parent) is what scopes new messages to
 * a single (gezel, session).
 */
export function ProjectTimeline({
  projectId,
  gezelId,
  taskRef,
  subjectKeys,
  craftbookRef,
  ordinaryThreadsOnly = false,
  activeSessionId,
  onFocusSession,
  onToolActivity,
  onArtifactReference,
  onArtifactSeen,
  onWorkspaceReference,
  onWorkspaceSeen,
  onOpenReference,
  onTaskReference,
  emptyPlaceholder,
  onTerminalWorkingDirChanged,
  terminalRefreshKey,
  terminalSubmission,
  terminalFocusRequest,
  sessionFocusRequest,
}: {
  projectId: string;
  gezelId?: string;
  taskRef?: string;
  /**
   * Leave out task and craftbook threads: only the ordinary conversation.
   * A page's companion chat is a talk with that crew member, and the
   * project's kickoff task, worked by the same crew member, opened it on a
   * "Step complete" card and a link to the page's own data file. History is
   * filtered on each message's `taskRef`; the live stream through the same
   * session allowlist the task scope uses.
   */
  ordinaryThreadsOnly?: boolean;
  /**
   * Narrows the timeline to the threads about these app items — the Office
   * pane's document chat. Scoped the same way as `taskRef`: server-side on
   * the fetch, and by a session allowlist on the live stream.
   */
  subjectKeys?: readonly string[];
  /** Narrows the timeline to the threads editing this craftbook (its AI assist), like `subjectKeys`. */
  craftbookRef?: string;
  activeSessionId: string | undefined;
  onFocusSession?: (sessionId: string, gezelId: string, projectId: string) => void;
  onToolActivity?: (tool: ToolActivity) => void;
  onArtifactReference?: (path: string, projectId?: string) => void;
  onArtifactSeen?: (path: string, projectId?: string) => void;
  onWorkspaceReference?: (path: string, projectId?: string) => void;
  onWorkspaceSeen?: (path: string, projectId?: string) => void;
  onOpenReference?: (reference: OpenChatReference) => void;
  onTaskReference?: (ref: string, opts?: TaskReferenceOptions) => void;
  emptyPlaceholder?: string;
  onTerminalWorkingDirChanged?: (threadId: string, newWorkingDir: string) => void;
  terminalRefreshKey?: number;
  terminalSubmission?: {
    runId: string;
    threadId: string;
    input: string;
  };
  terminalFocusRequest?: { threadId: string; requestKey: number };
  sessionFocusRequest?: { sessionId: string; requestKey: number; messageIndex?: number };
}) {
  // A string, so a parent passing a fresh array each render does not reload.
  const subjectScope = subjectKeys?.join('\n') ?? '';
  const loadTimeline = useCallback(
    async (opts: { limit: number; before?: string }) => {
      const res = await api.listProjectTimeline(projectId, {
        ...opts,
        ...(gezelId ? { gezelId } : {}),
        ...(taskRef ? { taskRef } : {}),
        ...(subjectScope ? { subjectKeys: subjectScope.split('\n') } : {}),
        ...(craftbookRef ? { craftbookRef } : {}),
      });
      return ordinaryThreadsOnly
        ? { ...res, messages: res.messages.filter((message) => !message.taskRef) }
        : res;
    },
    [projectId, gezelId, taskRef, subjectScope, craftbookRef, ordinaryThreadsOnly],
  );
  // When `gezelId` is set we subscribe to the per-gezel stream rather
  // than the project stream and rely on the inflight-scope guard to
  // drop the (rare) cross-project event a gezel might emit elsewhere.
  // The per-gezel stream is narrower than the project stream so this
  // is also less wasted work.
  const streamUrl = useCallback(
    () => (gezelId ? api.gezelEventsUrl(gezelId) : api.projectEventsUrl(projectId)),
    [projectId, gezelId],
  );
  // Terminal events ride a sibling SSE channel scoped to the project.
  // Only the project-scoped view (no gezelId) opens it — the per-gezel
  // chat tab inside a project also uses ProjectTimeline, and the
  // toggle / TerminalComposer don't live in that surface. A task-scoped
  // timeline skips it for the same reason: project-wide shell output is
  // exactly the noise the task filter exists to remove.
  const terminalStreamUrl = useCallback(() => api.terminalEventsUrl(projectId), [projectId]);
  // `inflightScope` is in ChatTimelineView's reload effect deps. A
  // fresh inline `{ projectId }` literal here would trip the deep
  // reload (clear messages + live state, refetch from disk) on every
  // parent re-render — and the App-level usage poll re-renders the
  // whole tree every 10s, which is exactly the "chat flickers every
  // ~10s with nothing happening" symptom. useMemo keeps the
  // reference stable across re-renders.
  const inflightScope = useMemo(
    () => (gezelId ? { projectId, gezelId } : { projectId }),
    [projectId, gezelId],
  );

  // ── task-scoped session allowlist ──
  //
  // The SSE channel above is project- or gezel-wide and chat envelopes
  // carry no `taskRef`, so the server-side filter on the initial fetch
  // isn't enough on its own: live turns from unrelated sessions would
  // still stream in. Resolve the task's sessions to ids and hand them
  // to the timeline as an allowlist.
  const [taskSessionIds, setTaskSessionIds] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [sessionsRefreshKey, setSessionsRefreshKey] = useState(0);
  // Task and craftbook threads the ordinary-only scope left out on purpose.
  // Their live turns miss the allowlist like any unknown session, and asking
  // for a refetch on each would re-list sessions twice a second while one
  // streams.
  const leftOutSessionIdsRef = useRef<ReadonlySet<string>>(EMPTY_SET);
  const allowlisted = Boolean(taskRef || subjectScope || craftbookRef || ordinaryThreadsOnly);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionsRefreshKey is the refetch trigger — it appears nowhere in the body by design.
  useEffect(() => {
    if (!allowlisted) {
      setTaskSessionIds(EMPTY_SET);
      return;
    }
    const parsed = taskRef ? parseTaskRef(taskRef) : null;
    if (taskRef && !parsed) {
      setTaskSessionIds(EMPTY_SET);
      return;
    }
    let cancelled = false;
    const inScope: Promise<{
      sessions: ReadonlyArray<{
        id: string;
        archived?: boolean;
        taskRef?: string;
        craftbookRef?: string;
      }>;
    }> = parsed
      ? api.listTaskSessions(parsed.projectId, parsed.num)
      : api.listChatSessions({
          projectId,
          ...(ordinaryThreadsOnly && gezelId ? { gezelId } : {}),
          ...(subjectScope ? { subjectKeys: subjectScope.split('\n') } : {}),
          ...(craftbookRef ? { craftbookRef } : {}),
        });
    void inScope
      .then((res) => {
        if (cancelled) return;
        // Match the server-side timeline, which skips archived sessions —
        // otherwise a live event on an archived thread would render a
        // bubble that the next reload silently drops. An archived session
        // the user deliberately opened still gets through as
        // `activeSessionId` below.
        const live = res.sessions.filter((s) => !s.archived);
        const kept = ordinaryThreadsOnly ? live.filter((s) => !isTaskOrCraftbookSession(s)) : live;
        leftOutSessionIdsRef.current = ordinaryThreadsOnly
          ? new Set(live.filter((s) => isTaskOrCraftbookSession(s)).map((s) => s.id))
          : EMPTY_SET;
        setTaskSessionIds(new Set(kept.map((s) => s.id)));
      })
      .catch(() => {
        // Non-fatal: the fetched history is already task-filtered
        // server-side. Only the live-stream guard degrades, and the
        // unknown-session refetch below gets another chance.
      });
    return () => {
      cancelled = true;
    };
  }, [
    allowlisted,
    taskRef,
    projectId,
    gezelId,
    subjectScope,
    craftbookRef,
    ordinaryThreadsOnly,
    sessionsRefreshKey,
  ]);

  // A session created by this pane's composer, or one the timeline just
  // focused, is in scope by construction — union it in so the user's own
  // first message in a brand-new task thread isn't held back for the
  // round trip the refetch below costs.
  const scopedSessionIds = useMemo(() => {
    if (!allowlisted) return undefined;
    if (!activeSessionId) return taskSessionIds;
    if (taskSessionIds.has(activeSessionId)) return taskSessionIds;
    return new Set([...taskSessionIds, activeSessionId]);
  }, [allowlisted, taskSessionIds, activeSessionId]);

  // Debounce the refetch: a handoff session mid-turn emits a delta per
  // token, and every one of them misses the allowlist until the refetch
  // lands. Without this guard that's a fetch per token.
  const refetchTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (refetchTimerRef.current !== null) {
        window.clearTimeout(refetchTimerRef.current);
        refetchTimerRef.current = null;
      }
    },
    [],
  );
  const onUnknownSession = useCallback((sessionId: string) => {
    if (leftOutSessionIdsRef.current.has(sessionId)) return;
    if (refetchTimerRef.current !== null) return;
    refetchTimerRef.current = window.setTimeout(() => {
      refetchTimerRef.current = null;
      setSessionsRefreshKey((k) => k + 1);
    }, 500);
  }, []);

  // Accepted-but-silent work. The runner can hold a task for minutes on
  // a busy machine, and until it speaks the transcript shows nothing at
  // all — so the user's reasonable reading is that starting the task
  // did nothing. Narrowed to this timeline's scope so a per-gezel tab
  // doesn't advertise another gezel's backlog.
  const { tasks: activeTasks, waiting } = useProjectActiveTasks({ projectId });
  const queuedTasks = useMemo(
    () => selectQueuedTaskEntries({ tasks: activeTasks, waiting, gezelId, taskRef }),
    [activeTasks, waiting, gezelId, taskRef],
  );

  return (
    <ChatTimelineView
      scopeKey={
        taskRef
          ? `project:${projectId}:task:${taskRef}`
          : subjectScope
            ? `project:${projectId}:subject:${subjectScope}`
            : craftbookRef
              ? `project:${projectId}:craftbook:${craftbookRef}`
              : gezelId
                ? `project:${projectId}:gezel:${gezelId}${ordinaryThreadsOnly ? ':ordinary' : ''}`
                : `project:${projectId}${ordinaryThreadsOnly ? ':ordinary' : ''}`
      }
      activeSessionId={activeSessionId}
      onFocusSession={onFocusSession}
      onToolActivity={onToolActivity}
      onArtifactReference={onArtifactReference}
      onArtifactSeen={onArtifactSeen}
      onWorkspaceReference={onWorkspaceReference}
      onWorkspaceSeen={onWorkspaceSeen}
      onOpenReference={onOpenReference}
      {...(onTaskReference ? { onTaskReference } : {})}
      queuedTasks={queuedTasks}
      emptyPlaceholder={emptyPlaceholder}
      loadTimeline={loadTimeline}
      streamUrl={streamUrl}
      {...(gezelId || taskRef || subjectScope || craftbookRef || !runtimeCapabilities().terminal
        ? {}
        : { terminalStreamUrl })}
      {...(terminalRefreshKey !== undefined ? { terminalRefreshKey } : {})}
      {...(terminalSubmission ? { terminalSubmission } : {})}
      {...(terminalFocusRequest ? { terminalFocusRequest } : {})}
      {...(sessionFocusRequest ? { sessionFocusRequest } : {})}
      {...(gezelId || taskRef || subjectScope || craftbookRef || !onTerminalWorkingDirChanged
        ? {}
        : { onTerminalWorkingDirChanged })}
      inflightScope={inflightScope}
      {...(scopedSessionIds ? { scopedSessionIds, onUnknownSession } : {})}
    />
  );
}

const EMPTY_SET: ReadonlySet<string> = new Set();
