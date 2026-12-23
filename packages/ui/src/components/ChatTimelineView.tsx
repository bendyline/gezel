import { parseTaskRef } from '@bendyline/gezel';
import type {
  ChatEventEnvelope,
  ChatSessionSource,
  ChatTurnErrorDetail,
  GezelSummary,
  Project,
  ProviderName,
  Question,
  ReferencedFile,
  SessionGpuTask,
  TerminalTimelineEntry,
  TimelineMessage,
} from '@bendyline/gezel';
import {
  deriveThreadTitle,
  displayName,
  isReadyQuestion,
  resolveGezelFontFamily,
  resolveGezelFontScale,
  stripMcpPrefix,
} from '@bendyline/gezel';
import type { SseStreamOptions } from '@bendyline/gezel-client';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { api } from '../api.js';
import { useStableCallback } from '../hooks/useStableCallback.js';
import { speaksAsMainCrewMember } from '../labels.js';
import { markContentPainted } from '../nav-timing.js';
import { formatAbsoluteTime, formatRelativeTime } from '../relative-time.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { streamSharedProjectChatEvents } from '../shared-chat-events.js';
import { ChatStickyHeader } from './ChatStickyHeader.js';
import { getReadonlyGezelMediaProvider } from './GezelMediaProvider.js';
import {
  type IndexingReceipt,
  IndexingReceiptRow,
  indexedPathFromActivity,
  readIndexingReceipts,
  recordIndexedFile,
  writeIndexingReceipts,
} from './IndexingReceipt.js';
import { QueuedTaskBubble } from './QueuedTaskBubble.js';
import { RequestTracker } from './RequestTracker.js';
import { TerminalBubble } from './TerminalBubble.js';
import { TerminalStreamingBubble } from './TerminalStreamingBubble.js';
import { WorkingNotes } from './WorkingNotes.js';
import { newestActivityMs, pinActiveThreadLast } from './active-thread-pin.js';
import {
  GhostQueuedBubble,
  type InlineWarning,
  MessageBubble,
  StreamingBubble,
  type ToolActivity,
} from './chat-bubbles.js';
import { humanizeChatError } from './chat-error-copy.js';
import { type FailedTurnActionState, renderFailedTurnActions } from './chat-failed-turn-actions.js';
import type { LiveSegment, LiveSlot, TerminalLiveSlot } from './chat-live-slot.js';
import {
  erroredSlotsWithPersistedTwin,
  liveStatusLabel,
  queueNoticeIsFresh,
  staleLiveSessionIds,
} from './chat-live-slot.js';
import { ChatNarrationTracker, chatNarrationQueue } from './chat-narration.js';
import {
  type OptimisticUserMessage,
  subscribeOptimisticUserMessages,
} from './chat-optimistic-events.js';
import { SessionTreeGuides } from './chat-session-tree-guides.js';
import { renderDivider, renderTerminalSessionDivider } from './chat-timeline-dividers.js';
import {
  type OptimisticTimelineMessage,
  cssAttrValue,
  findLastForSession,
  formatProviderLabel,
  hadWrapUpAtLoad,
  latestWrapUpKey,
  mergeTerminalEntries,
  mergeTimelineMessages,
  newestMessageAt,
  projectFileOpener,
  referencedFilesOf,
  turnFailureShownElsewhere,
} from './chat-timeline-helpers.js';
import type { ChatTimelineViewProps } from './chat-timeline-props.js';
import { liveCardsToHide } from './craftbook-card-dedupe.js';
import { FrameCoalescedItem, FrameCoalescedLiveStickyHeader } from './frame-coalesced-item.js';
import { FrameCoalescedStore } from './frame-coalesced-store.js';
import { INDEXING_SWEEP_SILENCE_MS, IndexingLiveSweeps } from './indexing-live-sweep.js';
import { consumeFocusSessionError } from './pending-focus-session-error.js';
import type { QueuedTaskEntry } from './queued-task-entries.js';
import {
  isAbsorbedCrewIntro,
  isTrackedWork,
  isTrackedWrapUp,
  requestKeyOfRoot,
  timelineCardHiding,
} from './request-track-placement.js';
import { nestChildSessionThreads } from './session-thread-nesting.js';
import { compareTimelineRows, nextTerminalBottomGraceExpiry } from './timeline-row-order.js';
import { buildTimelineThreads } from './timeline-threads.js';
import { useChatNarrationMode } from './useChatNarrationMode.js';
import { useDebugMode } from './useDebugMode.js';
import { useTrackedRequests } from './useRequestTracks.js';
import { useRoleBasedNameOnlyMode } from './useRoleBasedNameOnlyMode.js';

const PAGE_SIZE = 100;

/** Open a task in its own tab. Module-level, so every bubble shares one handler. */
function openTaskTab(ref: string): void {
  window.dispatchEvent(new CustomEvent('gezel:open-tab', { detail: { kind: 'task', ref } }));
}
// On-device providers. Their model ids (e.g. `qwen3.6-35b-a3b-q4`) are
// long, opaque, and uninteresting at a glance, so we never surface them
// as a drift pill in the bubble header — the model is available on hover
// via the author-name tooltip instead. Cloud providers still show drift.
const LOCAL_PROVIDERS: ReadonlySet<ProviderName> = new Set([
  'ollama',
  'llama-cpp',
  'mlx',
  'ds4',
  'apple-foundation-models',
]);
/**
 * Gap past which a reply inside a thread is "late": it keeps its
 * author header and gains a relative timestamp instead of merging into
 * the previous author run. The continuation loop's trailing status
 * iterations (fired minutes after the turn's visible reply) are the
 * canonical case — without the time cue they read as instant replies.
 */
const LATE_REPLY_GAP_MS = 3 * 60 * 1000;
const SCROLL_NEAR_BOTTOM_PX = 80;
const SCROLL_NEAR_TOP_PX = 80;
const SCROLLBAR_IDLE_MS = 700;
/** Stable tail budget consumed by live work before the timeline is allowed to grow. */
const TIMELINE_WORKING_RESERVE_PX = 300;
const TIMELINE_MIN_CONVERSATION_HEIGHT_PX = 192;
/** How long the flash ring stays on a row a navigation jumped to. */
const FOCUS_FLASH_MS = 2000;
// A terminal "session" is a run of commands inside one
// `(project, workingDir)` thread with no gap longer than this. The
// gap is measured terminal-to-terminal within the same thread —
// chat messages or other-folder commands landing in between don't
// reset it. Picked at 2h to roughly match a working session: short
// enough that "after lunch" reads as a new thread, long enough that
// stepping away to read docs doesn't fragment one task.
const TERMINAL_SESSION_GAP_MS = 2 * 60 * 60 * 1000;

/**
 * Queue cards shown before the rest collapse into one counted line. Four
 * is enough to read a batch as a batch without the receipts outgrowing
 * the conversation they annotate.
 */
const MAX_QUEUED_TASK_CARDS = 4;

function messageAskedUserQuestion(message: TimelineMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.toolCalls?.some(
      (call) =>
        call.success && stripMcpPrefix(call.name).replace(/^gezel-/, '') === 'ask_user_question',
    ) === true
  );
}

/**
 * Human labels for the llama-cpp `engine_phase` event. Used by the
 * streaming bubble's status line — the detail string from the
 * stdout classifier gets used verbatim when available (e.g.
 * "Loading model weights (2.3 GB)"), otherwise we fall back
 * to the base label.
 *
 * `prefill` is technically "engine is reading the prompt and
 * filling the KV cache before any tokens stream", but the
 * conversational "Thinking it through" reads warmer than the
 * literal phrasing and matches the ambient THINKING tone — and is
 * accurate enough (the model is absorbing the conversation before
 * speaking). The `generating` label takes over the moment the first
 * token arrives.
 */
const PHASE_LABELS: Record<
  'starting' | 'loading_model' | 'prefill' | 'generating' | 'ready',
  string
> = {
  starting: 'Starting engine',
  loading_model: 'Loading model',
  prefill: 'Thinking it through',
  generating: 'Generating',
  ready: 'Ready',
};

/**
 * Shared interleaved chat-timeline rendering. Used by both `ProjectTimeline`
 * (project-scoped) and `GlobalTimeline` (Meester / global-scoped). The
 * differences are entirely in the data source: see props.
 *
 * Older threads render at full contrast like the active one; their session
 * divider carries the age. A 0.55-opacity fade on threads idle for a day
 * once left most of a timeline washed out until hovered.
 *
 * Live messages are kept in a mutable frame-coalesced store. Each live
 * session subscribes independently, so token deltas redraw only that
 * session's streaming bubble while the persisted thread tree stays stable.
 */
export function ChatTimelineView({
  scopeKey,
  activeSessionId,
  onFocusSession,
  onToolActivity,
  onArtifactReference,
  onArtifactSeen,
  onWorkspaceReference,
  onWorkspaceSeen,
  onOpenReference,
  onTaskReference,
  queuedTasks,
  emptyPlaceholder,
  emptyContent,
  trailingContent,
  trailingContentAfterWrapUp = false,
  foldWorkingNotes = true,
  hideScheduledRuns = false,
  onAttentionChange,
  loadTimeline,
  streamUrl,
  terminalStreamUrl,
  terminalRefreshKey,
  terminalSubmission,
  terminalFocusRequest,
  sessionFocusRequest,
  onTerminalWorkingDirChanged,
  showProjectName,
  inflightScope,
  scopedSessionIds,
  onUnknownSession,
}: ChatTimelineViewProps) {
  const roleBasedNameOnlyMode = useRoleBasedNameOnlyMode();
  // Live refs — the envelope stream effect captures `handleEnvelope`
  // once per scope and does not re-subscribe when the allowlist grows
  // (a handoff session joining it must not tear down the SSE
  // connection mid-turn). Reading through refs keeps the guard current
  // inside that long-lived closure.
  const scopedSessionIdsRef = useRef(scopedSessionIds);
  scopedSessionIdsRef.current = scopedSessionIds;
  const onUnknownSessionRef = useRef(onUnknownSession);
  onUnknownSessionRef.current = onUnknownSession;
  const hideScheduledRunsRef = useRef(hideScheduledRuns);
  hideScheduledRunsRef.current = hideScheduledRuns;
  const narrationMode = useChatNarrationMode();
  // Live ref so the envelope handler reads the current mode without the
  // streaming `useEffect` re-subscribing whenever the setting flips.
  // Mirrors the long-lived ref pattern below.
  const narrationModeRef = useRef(narrationMode);
  narrationModeRef.current = narrationMode;
  /**
   * Spoken narration (Settings → Audio). The tracker cuts this timeline's
   * event stream into progress updates and end-of-turn replies; the shared
   * queue speaks them in order, once each, across every mounted timeline.
   */
  const narrationRef = useRef<ChatNarrationTracker | null>(null);
  narrationRef.current ??= new ChatNarrationTracker({
    mode: () => narrationModeRef.current,
    speak: (request) => chatNarrationQueue.enqueue(request),
  });
  // Unmount cleanup — the last timeline to go stops the voice, so
  // navigating away mid-narration doesn't leave a disembodied gezel
  // talking off-screen.
  useEffect(() => chatNarrationQueue.retain(), []);
  // Turning narration off silences what is already queued. Only on the
  // transition: every timeline mounts `off` until its config read lands,
  // and that must not cut off a voice another timeline started.
  const previousNarrationModeRef = useRef(narrationMode);
  useEffect(() => {
    const previous = previousNarrationModeRef.current;
    previousNarrationModeRef.current = narrationMode;
    if (previous !== 'off' && narrationMode === 'off') chatNarrationQueue.stop();
  }, [narrationMode]);
  const [messages, setMessages] = useState<TimelineMessage[]>([]);
  // Live, so flipping debug mode in Settings re-renders open conversations.
  const debugMode = useDebugMode();
  // One tracker per request in the threads shown here (RequestTracker).
  // Outside debug mode the work it tracks keeps out of the thread.
  const { requestTracks, requestsLoaded, trackedRefs, quietSessions } = useTrackedRequests(
    messages,
    debugMode,
  );
  const onAttentionChangeRef = useRef(onAttentionChange);
  onAttentionChangeRef.current = onAttentionChange;
  const failedTurn = messages.some((m) => Boolean(m.sessionLastTurnError));
  const latestReplyAt = [...messages].reverse().find((m) => m.role === 'assistant')?.at ?? null;
  useEffect(() => {
    onAttentionChangeRef.current?.({ failedTurn, latestReplyAt });
  }, [failedTurn, latestReplyAt]);
  const messagesRef = useRef<TimelineMessage[]>([]);
  // Timeline snapshots are reconciled often while any thread starts, streams,
  // or completes. Remember which persisted file sightings have already been
  // handed to ChatReferences so those unrelated reconciliations do not replay
  // the entire history and churn the open reference viewer.
  const registeredFileSightingsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  // Feed the right rail's "Task" tab. Every message carries its parent
  // session's `taskRef`, so a task surfaces from its very first (seed)
  // message without the model ever re-echoing the ref. The ACTIVE
  // session's own task is pinned (`scoped: true`); a task being worked in
  // another session that's interleaved into this project timeline — e.g.
  // the security-review craftbook the voorman just launched to the CSO —
  // surfaces as a plain mention so it's one glance away too. Without this
  // a just-created task the user can watch being worked never appeared in
  // the rail until some reply body happened to echo its ref. Any ref the
  // server-side parser recognized in a reply body (`referencedTasks`) is
  // also added as a mention. The rail dedupes (and promotes a mention to
  // scoped if it later matches the active session), so re-registering on
  // every change is fine.
  //
  // A layout effect, like the file registration below: what it registers can
  // open the rail's side pane, and that must happen in the frame the messages
  // first draw in, not one frame later with the conversation already shown
  // at full width.
  useLayoutEffect(() => {
    if (!onTaskReference) return;
    // The rail cannot take a task back, so wait to learn which are tracked.
    if (!debugMode && !requestsLoaded) return;
    for (const m of messages) {
      // A tracked request's tracker is its card; the rail stays for the rest.
      if (m.taskRef && !trackedRefs.has(m.taskRef)) {
        const scoped = !!activeSessionId && m.sessionId === activeSessionId;
        onTaskReference(m.taskRef, { scoped, at: m.at });
      }
      if (m.referencedTasks) {
        // A wrap-up shows the finished thing in the thread itself.
        const wrappedUp = m.synthetic === 'task-wrapup';
        for (const ref of m.referencedTasks) {
          if (trackedRefs.has(ref)) continue;
          onTaskReference(ref, { at: m.at, ...(wrappedUp ? { wrappedUp } : {}) });
        }
      }
    }
  }, [messages, activeSessionId, onTaskReference, trackedRefs, debugMode, requestsLoaded]);
  // Rebuild the file-reference MRU from persisted chat rows as history loads.
  // This complements the live tool-event path: parsed artifact mentions and
  // tool calls from before a remount remain available to `/open`, but passive
  // registration never steals focus from the conversation. A layout effect:
  // a first reference opens the side pane, and doing that after the messages
  // painted narrowed the whole conversation a frame later (layout shift ~0.2).
  useLayoutEffect(() => {
    if (!onArtifactSeen && !onWorkspaceSeen) return;
    for (const message of messages) {
      const messageKey = `${message.sessionId}\u0000${message.at}\u0000${message.role}`;
      const register = (kind: 'artifact' | 'workspace', path: string) => {
        const callback = kind === 'workspace' ? onWorkspaceSeen : onArtifactSeen;
        if (!callback) return;
        const sightingKey = `${messageKey}\u0000${kind}\u0000${path}`;
        if (registeredFileSightingsRef.current.has(sightingKey)) return;
        registeredFileSightingsRef.current.add(sightingKey);
        callback(path, message.projectId);
      };
      for (const file of referencedFilesOf(message)) {
        register(file.kind, file.path);
      }
      for (const tool of message.toolCalls ?? []) {
        if (!tool.success) continue;
        for (const media of [
          ...(tool.images ?? []),
          ...(tool.audios ?? []),
          ...(tool.videos ?? []),
        ]) {
          register('artifact', media.path);
        }
        const paths = tool.paths?.length ? tool.paths : tool.path ? [tool.path] : [];
        for (const path of paths) {
          if (
            tool.name === 'read_artifact' ||
            tool.name === 'write_artifact' ||
            tool.name === 'replace_in_artifact'
          ) {
            register('artifact', path);
          } else if (
            tool.name === 'read_file' ||
            tool.name === 'read_files' ||
            tool.name === 'write_file'
          ) {
            register('workspace', path);
          }
        }
      }
    }
  }, [messages, onArtifactSeen, onWorkspaceSeen]);
  /**
   * Terminal entries delivered alongside chat messages on project-scoped
   * surfaces. Empty on global / per-gezel timelines. Mutated on initial
   * load (from `loadTimeline` response) and on every SSE envelope from
   * the project's terminal channel (deduped by messageId).
   */
  const [terminalEntries, setTerminalEntries] = useState<TerminalTimelineEntry[]>([]);
  /**
   * Observed per-file indexing one-shots. The sweep's live bubble goes away
   * when the sweep ends; these receipts advance when work appears and
   * coalesce a sweep into one expandable ledger row.
   */
  const [indexingReceipts, setIndexingReceipts] = useState<IndexingReceipt[]>([]);
  // Bumped when a fresh terminal row's five-minute bottom-placement
  // grace period ends. The timer lets ordering return to normal even
  // when no new chat or terminal event arrives to trigger a render.
  const [terminalOrderTick, setTerminalOrderTick] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [oldestAt, setOldestAt] = useState<string | undefined>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: terminalOrderTick re-arms the timer for the next recent terminal row after each expiry.
  useEffect(() => {
    const now = Date.now();
    const nextExpiry = nextTerminalBottomGraceExpiry(terminalEntries, now);
    if (nextExpiry === undefined) return;
    const timer = window.setTimeout(
      () => setTerminalOrderTick((tick) => tick + 1),
      Math.max(0, nextExpiry - Date.now() + 1),
    );
    return () => window.clearTimeout(timer);
  }, [terminalEntries, terminalOrderTick]);

  // Phase 4 — warm-on-open. When the user focuses a session, ask the
  // daemon to pre-warm its prompt cache so the first message returns
  // near-instantly. Fire-and-forget; the daemon's `prewarmSession`
  // is no-op for cloud providers and best-effort for local ones,
  // so opening any chat is safe regardless of provider. Only fires
  // for the *actively-viewed* session — we don't pre-warm every
  // open chat (that's an opt-in operator setting for later).
  useEffect(() => {
    if (!runtimeCapabilities().daemonSettings || !activeSessionId) return;
    void api.warmSessionCache(activeSessionId).catch(() => {
      // Best-effort. Engine may not be ready, may not support warming,
      // or session may have no prior history. None of those are
      // worth surfacing to the user.
    });
  }, [activeSessionId]);

  const [loading, setLoading] = useState(true);
  const showsContent = !loading || messages.length > 0;
  useEffect(() => {
    if (showsContent) markContentPainted();
  }, [showsContent]);
  const [error, setError] = useState<string | null>(null);
  const [sessionErrorActions, setSessionErrorActions] = useState<
    Map<string, FailedTurnActionState>
  >(new Map());
  // A timeline fetch already in flight when Acknowledge completes can still
  // return the pre-clear row. Suppress that stale snapshot until a genuinely
  // new error event arrives (or this scope remounts).
  const [acknowledgedErrorProjects, setAcknowledgedErrorProjects] = useState<Set<string>>(
    new Set(),
  );
  const [gezels, setGezels] = useState<Map<string, GezelSummary>>(new Map());
  const gezelsRef = useRef(gezels);
  gezelsRef.current = gezels;
  const [projects, setProjects] = useState<Map<string, Project>>(new Map());
  /**
   * Pending-question lookup keyed by question id. Built by fetching every
   * project's questions once on mount; refreshed when a `question_asked`
   * or `question_answered` SSE envelope arrives. The lookup is shared
   * across all messages so a single fetch covers cross-project surfaces.
   */
  const [questionsById, setQuestionsById] = useState<Map<string, Question>>(new Map());
  // Handlers handed to every bubble keep one identity, so a memoized bubble
  // is not redrawn just because the timeline rendered.
  const questionAnswered = useCallback((q: Question) => {
    setQuestionsById((prev) => {
      const next = new Map(prev);
      next.set(q.id, q);
      return next;
    });
  }, []);
  const artifactOpener = useStableCallback((path: string, projectId?: string) =>
    onArtifactReference?.(path, projectId),
  );
  const workspaceOpener = useStableCallback((path: string, projectId?: string) =>
    onWorkspaceReference?.(path, projectId),
  );
  const openReference = useStableCallback(
    (reference: Parameters<NonNullable<typeof onOpenReference>>[0]) => onOpenReference?.(reference),
  );
  /**
   * The inline craftbook cards' "open this task" verb: the chat rail's
   * Task pane where this surface has one (ChatReferences forwards
   * `onTaskReference`, whose `focus: true` switches the rail there), the
   * full task tab otherwise.
   */
  const focusTask = useStableCallback((ref: string): void => {
    if (onTaskReference) onTaskReference(ref, { focus: true });
    else openTaskTab(ref);
  });
  const fileOpeners = useRef(new Map<string, (file: ReferencedFile) => void>());
  const canOpenFiles = Boolean(onArtifactReference || onWorkspaceReference);
  const fileOpenerFor = (projectId: string) => {
    let opener = fileOpeners.current.get(projectId);
    if (!opener) {
      opener = projectFileOpener(projectId, artifactOpener, workspaceOpener)!;
      fileOpeners.current.set(projectId, opener);
    }
    return opener;
  };
  const fullyLoadedQuestionProjectsRef = useRef<Set<string>>(new Set());
  const questionLookupScopeRef = useRef(scopeKey);
  questionLookupScopeRef.current = scopeKey;
  const liveStoreRef = useRef<FrameCoalescedStore<LiveSlot> | null>(null);
  if (!liveStoreRef.current) liveStoreRef.current = new FrameCoalescedStore<LiveSlot>();
  const liveStore = liveStoreRef.current;
  const liveRef = useRef(liveStore.items);
  const indexingSweepsRef = useRef<IndexingLiveSweeps | null>(null);
  if (!indexingSweepsRef.current) {
    indexingSweepsRef.current = new IndexingLiveSweeps((key) => {
      if (liveRef.current.delete(key)) liveStore.markStructureChanged();
    });
  }
  const indexingSweeps = indexingSweepsRef.current;
  useEffect(() => () => indexingSweeps.reset(), [indexingSweeps]);
  const liveStructureVersion = useSyncExternalStore(
    liveStore.subscribeStructure,
    liveStore.getStructureSnapshot,
    liveStore.getStructureSnapshot,
  );
  /**
   * In-flight terminal runs. Same shape rationale as `liveRef`:
   * mutated in place by SSE event handlers. Its store is separate from
   * chat so terminal output and model tokens notify different subscribers.
   */
  const terminalLiveStoreRef = useRef<FrameCoalescedStore<TerminalLiveSlot> | null>(null);
  if (!terminalLiveStoreRef.current) {
    terminalLiveStoreRef.current = new FrameCoalescedStore<TerminalLiveSlot>();
  }
  const terminalLiveStore = terminalLiveStoreRef.current;

  // The project menu can clear these flags without going through this
  // component. Retire both persisted and live error shells in every mounted
  // timeline when that project-wide reset is acknowledged, otherwise an old
  // in-memory row can keep advertising an error that no longer exists on disk.
  useEffect(() => {
    const onSessionErrorCleared = (event: Event) => {
      const projectId = (event as CustomEvent<{ projectId?: unknown }>).detail?.projectId;
      if (typeof projectId !== 'string' || projectId.length === 0) return;

      setAcknowledgedErrorProjects((prev) => {
        const next = new Set(prev);
        next.add(projectId);
        return next;
      });

      setMessages((prev) =>
        prev.map((message) =>
          message.projectId === projectId
            ? {
                ...message,
                sessionLastTurnError: undefined,
                sessionLastTurnErrorDetail: undefined,
              }
            : message,
        ),
      );

      let retiredLiveError = false;
      for (const [sessionId, slot] of liveRef.current) {
        if (slot.projectId !== projectId || !slot.error) continue;
        liveRef.current.delete(sessionId);
        retiredLiveError = true;
      }
      if (retiredLiveError) liveStore.markStructureChanged();

      setSessionErrorActions((prev) => {
        const next = new Map(prev);
        for (const message of messagesRef.current) {
          if (message.projectId === projectId) next.delete(message.sessionId);
        }
        return next;
      });
    };

    window.addEventListener('gezel:session-error-cleared', onSessionErrorCleared);
    return () => window.removeEventListener('gezel:session-error-cleared', onSessionErrorCleared);
  }, [liveStore]);
  const terminalLiveRef = useRef(terminalLiveStore.items);
  const terminalLiveStructureVersion = useSyncExternalStore(
    terminalLiveStore.subscribeStructure,
    terminalLiveStore.getStructureSnapshot,
    terminalLiveStore.getStructureSnapshot,
  );
  /**
   * Per-session ordered list of queued messages — the ghost bubbles
   * we render under each session's streaming bubble. Keyed by
   * sessionId; entries are the queue entries (with id, preview,
   * enqueuedAt) in FIFO order. Mutated by `queue_enqueued` /
   * `queue_removed` SSE events; seeded from `/api/queues` on mount
   * and on scope change.
   */
  const queuedRef = useRef<
    Map<
      string,
      Array<{
        id: string;
        preview: string;
        enqueuedAt: string;
        nudge?: boolean;
        hidden?: boolean;
        origin?: 'system';
      }>
    >
  >(new Map());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const responseRunwayRef = useRef<HTMLDivElement | null>(null);
  // The conversation's own height, without the empty working runway below it.
  // "At the bottom" means the last message is in view; measured against the
  // runway's end instead, a short conversation opened scrolled past its first
  // message, which sat sliced under the thread strip.
  const conversationHeight = useCallback(
    (el: HTMLElement) => el.scrollHeight - (responseRunwayRef.current?.offsetHeight ?? 0),
    [],
  );
  const scrollbarIdleTimerRef = useRef<number | null>(null);
  /**
   * "Pinned to bottom" mode: when true, any new row auto-scrolls the
   * viewport to the bottom, so the timeline acts like a terminal that
   * follows output. Toggled three ways:
   *   - Implicit: scrolling away from the bottom unpins; scrolling back
   *     within `SCROLL_NEAR_BOTTOM_PX` re-pins.
   *   - Explicit: the floating pin button in the lower-right flips it
   *     directly and (when pinning) snaps to the bottom immediately.
   *   - On scope change: reset to `true` so a fresh timeline lands at
   *     the newest messages instead of scrollTop=0.
   * Kept in state (not a ref) so the button can render the live state.
   */
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const pinnedToBottomRef = useRef(true);
  pinnedToBottomRef.current = pinnedToBottom;
  // Where the reader last stood, for a kept timeline shown again.
  const lastScrollTopRef = useRef(0);
  /**
   * A prompt submitted from the composer attached to this timeline. It is
   * deliberately separate from ordinary row growth: background messages
   * preserve the reader's scroll position, while the user's own send always
   * lands in view with the stable working runway beneath it.
   */
  const [submissionAnchor, setSubmissionAnchor] = useState<
    | {
        kind: 'chat';
        key: string;
        sessionId: string;
        content: string;
        at: string;
      }
    | {
        kind: 'terminal';
        key: string;
        runId: string;
        threadId: string;
        input: string;
      }
    | null
  >(null);
  const [alignedSubmissionKey, setAlignedSubmissionKey] = useState<string | null>(null);
  const consumedTerminalFocusKeyRef = useRef<number | null>(null);
  const consumedSessionFocusKeyRef = useRef<number | null>(null);
  const paginatingRef = useRef(false);
  /**
   * Sticky context header — surfaces the user message + assistant
   * bubble header for whatever's currently scrolled past the top of
   * the viewport. Recomputed on scroll (rAF-throttled) and after
   * the row list changes. `null` when nothing's scrolled past
   * (top of timeline) or no data attrs found.
   */
  const [stickyHeader, setStickyHeader] = useState<{
    userMessageId: string;
    assistantMessageId: string;
  } | null>(null);
  // rAF token for the scroll handler — coalesces bursty scroll
  // events into one recompute per frame.
  const stickyRecomputeRafRef = useRef<number | null>(null);
  // Last measured height of the rendered sticky header. Cached so
  // `recomputeStickyHeader` can use the same threshold on every
  // frame — using "0 when not visible / H when visible" causes a
  // flip-flop right at the edge of the trigger band. ~60px is a
  // reasonable starting point when nothing's been measured yet.
  const stickyHeightRef = useRef<number>(60);
  /**
   * Last rendered `rows.length`. The auto-scroll effect only anchors
   * to the bottom when the list actually grew — so that unrelated
   * re-renders (SSE events that mutate an existing row in place,
   * prompt reloads, etc.) don't re-scroll a user who was reading. The
   * scope-reset effect also writes this to 0 so a freshly-loaded
   * timeline counts as "grew" on its first render and lands at the
   * newest messages instead of scrollTop=0.
   */
  const lastRowCountRef = useRef(0);
  /**
   * Last observed `scrollHeight` of the timeline scroll container. Used
   * alongside `lastRowCountRef` to drive auto-scroll: a streaming bubble
   * doesn't change the row count but it does grow the scrollHeight as
   * tokens append, so we re-anchor whenever EITHER metric grew. Without
   * this, "pinned to bottom" silently breaks the moment a long streaming
   * response gets taller than the viewport.
   */
  const lastScrollHeightRef = useRef(0);
  /**
   * The newest task wrap-up already on screen; undefined until the first
   * load, so only one that arrives afterwards is scrolled to.
   */
  const wrapUpSeenRef = useRef<string | null | undefined>(undefined);
  /**
   * The newest message this scope's first load returned ('' when it was
   * empty, null until it answers). Content held for a finished task shows
   * only for a wrap-up at or before it: one that lands during the visit must
   * leave the finished card alone on screen (see `hadWrapUpAtLoad`).
   */
  const [loadedThroughAt, setLoadedThroughAt] = useState<string | null>(null);
  /** Coalesces growth from multiple independently streaming bubbles. */
  const liveFollowRafRef = useRef<number | null>(null);

  // Reload from scratch whenever the scope changes (project switch, Meester
  // chat, etc.). Clears live state too — no point carrying over a streaming
  // session from a project the user navigated away from.
  //
  // Depend on the primitive fields of `inflightScope`, not the object
  // reference — otherwise a caller that constructs the prop inline
  // (`<ChatTimelineView inflightScope={{ projectId }} />`) trips this
  // reload on every parent re-render. The App-level 10s usage poll
  // re-renders the whole tree, so an unstable reference here would
  // make the chat surface flicker every 10s.
  const inflightProjectId = inflightScope?.projectId;
  const inflightGezelId = inflightScope?.gezelId;
  // Which scope's rows are in state; see the scope effect below.
  const loadedScopeRef = useRef<string | null>(null);
  /** Thinking bubbles for turns already running when the timeline attached. */
  const seedInflightTurns = (
    inflight: Awaited<ReturnType<typeof api.listInflightTurns>> | null,
    loaded: TimelineMessage[],
  ) => {
    const res = { messages: loaded };
    if (inflight) {
      for (const entry of inflight.inflight) {
        if (liveRef.current.has(entry.sessionId)) continue;
        // Same allowlist as the envelope guard — otherwise a turn
        // running in an unrelated session would seed a thinking-dots
        // bubble into a task-scoped timeline on every mount.
        if (scopedSessionIdsRef.current && !scopedSessionIdsRef.current.has(entry.sessionId)) {
          continue;
        }
        const lastForSession = findLastForSession(res.messages, entry.sessionId);
        liveRef.current.set(entry.sessionId, {
          gezelId: entry.gezelId,
          projectId: entry.projectId,
          segments: [],
          startedAt: entry.startedAt,
          // Seed from the service's real last-progress signal when
          // it has one (telemetry counters), so a turn that was
          // already silent for minutes before we attached reads as
          // stalled immediately instead of "freshly started". Falls
          // back to startedAt for daemons without telemetry.
          lastActivityAt:
            entry.lastProgressAgoMs != null
              ? Date.now() - entry.lastProgressAgoMs
              : entry.startedAt,
          hasProgress: entry.lastProgressAgoMs != null,
          ...(lastForSession
            ? {
                sessionTitle: lastForSession.sessionTitle,
                sessionCreatedAt: lastForSession.sessionCreatedAt,
                sessionProviderName: lastForSession.sessionProviderName,
                ...(lastForSession.sessionModel
                  ? { sessionModel: lastForSession.sessionModel }
                  : {}),
                ...(lastForSession.taskRef ? { taskRef: lastForSession.taskRef } : {}),
              }
            : {}),
        });
      }
      if (inflight.inflight.length > 0) liveStore.markStructureChanged();
    }
  };
  /** Ghost bubbles for messages already queued when the timeline attached. */
  const seedQueuedEntries = (q: Awaited<ReturnType<typeof api.getQueueStatus>> | null) => {
    if (q) {
      for (const sess of q.sessions) {
        if (scopedSessionIdsRef.current && !scopedSessionIdsRef.current.has(sess.sessionId)) {
          continue;
        }
        queuedRef.current.set(
          sess.sessionId,
          sess.entries.map((e) => ({
            id: e.queueId,
            preview: e.preview,
            enqueuedAt: e.enqueuedAt,
            ...(e.nudge ? { nudge: true } : {}),
            ...(e.hidden ? { hidden: true } : {}),
            ...(e.origin ? { origin: e.origin } : {}),
          })),
        );
      }
      if (q.sessions.length > 0) liveStore.markStructureChanged();
    }
  };
  /** A kept timeline shown again: reconcile its rows and live turns in the background. */
  const reconcileShownTimeline = async (isCancelled: () => boolean) => {
    try {
      const [latest, inflight, q] = await Promise.all([
        loadTimeline({ limit: PAGE_SIZE }),
        api
          .listInflightTurns({
            ...(inflightProjectId !== undefined ? { projectId: inflightProjectId } : {}),
            ...(inflightGezelId !== undefined ? { gezelId: inflightGezelId } : {}),
          })
          .catch(() => null),
        runtimeCapabilities().queuedChat ? api.getQueueStatus().catch(() => null) : null,
      ]);
      if (isCancelled()) return;
      setMessages((current) => mergeTimelineMessages(current, latest.messages));
      setTerminalEntries((liveEntries) =>
        mergeTerminalEntries(latest.terminalEntries, liveEntries),
      );
      seedInflightTurns(inflight, latest.messages);
      seedQueuedEntries(q);
    } catch {
      /* the stream stays connected; the rows on screen are the last good ones */
    } finally {
      // Hiding the view cancels a first load that has already kept its first
      // page, and that load clears `loading` only when it finishes. Nothing
      // else would, so an empty timeline (Home on first run, whose empty
      // state holds model setup) stayed a blank busy box until a reload.
      if (!isCancelled()) setLoading(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: scopeKey is the reset/reload trigger — body reads derived pieces but scope swap must re-fire.
  useEffect(() => {
    let cancelled = false;
    // A timeline kept alive while hidden runs this again when it is shown,
    // for the scope it already holds. Its rows stay and are reconciled in
    // the background; only live turns are rebuilt, from the stream's replay
    // (kept, they would take the replayed deltas twice).
    const sameScope = loadedScopeRef.current === scopeKey;
    liveRef.current.clear();
    liveStore.markStructureChanged();
    terminalLiveRef.current.clear();
    terminalLiveStore.markStructureChanged();
    queuedRef.current.clear();
    if (sameScope) {
      void reconcileShownTimeline(() => cancelled);
      return () => {
        cancelled = true;
      };
    }
    setLoading(true);
    setError(null);
    setSessionErrorActions(new Map());
    setMessages([]);
    setTerminalEntries([]);
    setIndexingReceipts(readIndexingReceipts(scopeKey));
    setHasMore(false);
    setOldestAt(undefined);
    setAcknowledgedErrorProjects(new Set());
    registeredFileSightingsRef.current.clear();
    fullyLoadedQuestionProjectsRef.current.clear();
    indexingSweeps.reset();
    // Reset the stick-to-bottom state too. Otherwise, if the user
    // was scrolled up reading older history in the previous scope,
    // `pinnedToBottom === false` would carry that forward — and the
    // fresh timeline load would land at scrollTop=0 (top of file)
    // instead of the newest messages. Same reset for the row-count
    // ref so the first post-reload render counts as "grew" and
    // triggers the anchor-to-bottom.
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    setSubmissionAnchor(null);
    setAlignedSubmissionKey(null);
    lastRowCountRef.current = 0;
    lastScrollHeightRef.current = 0;
    wrapUpSeenRef.current = undefined;
    setLoadedThroughAt(null);
    void (async () => {
      // The page, the turns in flight and the queue are asked for together.
      // They were read one after another, so thinking dots and queued
      // messages appeared a round trip or two after the page, and the
      // trailing read below started later still. The page draws when it
      // lands; `loading` (aria-busy, pagination) holds until that trailing
      // read has closed the snapshot-to-stream gap.
      const inflightRead = api
        .listInflightTurns({
          ...(inflightProjectId !== undefined ? { projectId: inflightProjectId } : {}),
          ...(inflightGezelId !== undefined ? { gezelId: inflightGezelId } : {}),
        })
        .catch(() => null);
      const queueRead = runtimeCapabilities().queuedChat
        ? api.getQueueStatus().catch(() => null)
        : Promise.resolve(null);
      try {
        const res = await loadTimeline({ limit: PAGE_SIZE });
        if (cancelled) return;
        loadedScopeRef.current = scopeKey;
        setMessages(res.messages);
        setLoadedThroughAt(newestMessageAt(res.messages));
        setHasMore(res.hasMore);
        setOldestAt(res.nextCursor);
        // Project-scoped responses populate `terminalEntries`; other
        // surfaces leave it undefined. Merge instead of replacing: the
        // terminal SSE can append a command while this initial disk read is
        // still in flight, and an older snapshot must not erase that live row
        // when it finally resolves.
        setTerminalEntries((liveEntries) => mergeTerminalEntries(res.terminalEntries, liveEntries));
        // Re-seed thinking-dots for sessions already mid-turn. The
        // accumulated partial text usually comes back on its own — the
        // service bus replays in-flight history to fresh SSE
        // connections, and the shared fan-out replays its cached
        // envelopes to late subscribers — but a turn that has produced
        // no replayable events yet (silent thinking, cold start) would
        // otherwise leave the user staring at their own message with no
        // indication the model's still working.
        const inflight = await inflightRead;
        if (cancelled) return;
        seedInflightTurns(inflight, res.messages);
        // A failed in-flight read is non-fatal: the thinking bubble just
        // won't reappear, and stream events still arrive. Seed ghost bubbles
        // for any sessions that currently have queued messages. Without this,
        // a user reloading a page while their own message is queued would see
        // nothing until the queue drained — then the bubble would pop in, read
        // as a delay rather than a pending state.
        const q = await queueRead;
        if (cancelled) return;
        seedQueuedEntries(q);
        // Close the initial snapshot → SSE subscription race. A turn can
        // finish after the first disk read but before this component's stream
        // is attached; in that window it is absent from both `inflight` and
        // the stream replay. A trailing canonical read makes the handoff
        // lossless without requiring the user to switch tabs to remount us.
        try {
          const latest = await loadTimeline({ limit: PAGE_SIZE });
          if (cancelled) return;
          setMessages((current) => mergeTimelineMessages(current, latest.messages));
          setTerminalEntries((liveEntries) =>
            mergeTerminalEntries(latest.terminalEntries, liveEntries),
          );
        } catch {
          /* non-fatal — live SSE remains connected */
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scopeKey, loadTimeline, inflightProjectId, inflightGezelId]);

  // Default provider — used to resolve each gezel's effective provider
  // (gezel frontmatter override wins; config default is the fallback).
  // Drives provider-specific banner copy on the StreamingBubble; the
  // "slow local models" text and the "Check Ollama" probe only belong
  // on Ollama sessions. Refetched after a config change since that's
  // also when `resetClient()` fires and existing sessions rebuild.
  const [defaultProvider, setDefaultProvider] = useState<ProviderName>('copilot');
  const [defaultModelByProvider, setDefaultModelByProvider] = useState<
    Partial<Record<ProviderName, string>>
  >({});
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await api.getConfig();
        if (cancelled) return;
        setDefaultProvider(cfg.provider);
        setDefaultModelByProvider(cfg.defaultModel ?? {});
      } catch {
        /* non-fatal — keep the copilot fallback */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const synthesizeUserTimelineMessage = useCallback(
    (
      baseMessages: TimelineMessage[],
      input: OptimisticUserMessage & { from?: { gezelId: string; gezelName: string } },
      optimistic = false,
    ): OptimisticTimelineMessage => {
      const lastForSession = findLastForSession(baseMessages, input.sessionId);
      return {
        sessionId: input.sessionId,
        gezelId: input.gezelId,
        projectId: input.projectId,
        sessionTitle: lastForSession?.sessionTitle ?? deriveThreadTitle(input.content),
        sessionCreatedAt: lastForSession?.sessionCreatedAt ?? input.at,
        sessionLastActivityAt: input.at,
        sessionProviderName: lastForSession?.sessionProviderName ?? defaultProvider,
        ...(lastForSession?.sessionModel ? { sessionModel: lastForSession.sessionModel } : {}),
        ...(lastForSession?.taskRef ? { taskRef: lastForSession.taskRef } : {}),
        ...(lastForSession?.stepId ? { stepId: lastForSession.stepId } : {}),
        role: 'user',
        content: input.content,
        at: input.at,
        ...(input.from ? { from: input.from } : {}),
        ...(optimistic ? { optimistic: true as const } : {}),
      };
    },
    [defaultProvider],
  );
  const providerForGezel = useCallback(
    (gezelId: string): ProviderName => gezels.get(gezelId)?.provider ?? defaultProvider,
    [gezels, defaultProvider],
  );
  // Native-title tooltip for assistant bubbles — hover the author name
  // to see which provider + model this session actually dispatches to.
  // Picks up drift between the user's default and a session that got
  // pinned before they changed it (sessions record their provider at
  // creation time; existing sessions keep theirs even if the default
  // flips).
  const tooltipForGezel = useCallback(
    (gezelId: string): string => {
      const gezel = gezels.get(gezelId);
      const provider = providerForGezel(gezelId);
      const model = gezel?.model;
      return model
        ? `Provider: ${formatProviderLabel(provider)} (${model})`
        : `Provider: ${formatProviderLabel(provider)}`;
    },
    [gezels, providerForGezel],
  );
  // Drift label — only set when this bubble's session is pinned to a
  // provider (or, within the same provider, a different model) than
  // the user's current global default. Returns undefined when the
  // session matches the default; the caller omits the pill in that
  // case. The goal is "presence-of-pill = something surprising" —
  // showing it everywhere would be noise.
  const driftLabelFor = useCallback(
    (sessionProvider: ProviderName, sessionModel: string | undefined): string | undefined => {
      const defaultModel = defaultModelByProvider[defaultProvider];
      const isLocal = LOCAL_PROVIDERS.has(sessionProvider);
      if (sessionProvider !== defaultProvider) {
        // Surface provider drift, but for on-device providers omit the
        // (long, opaque) model id — the model is shown on name-hover.
        return sessionModel && !isLocal
          ? `${formatProviderLabel(sessionProvider)} · ${sessionModel}`
          : formatProviderLabel(sessionProvider);
      }
      // Same provider — only drift when both sides have explicit
      // models and they disagree. No-model-vs-default-model isn't
      // drift in a user-visible sense: the session would dispatch
      // to the same model at turn time. On-device models never show a
      // model pill here (hover the author name to see the model).
      if (!isLocal && sessionModel && defaultModel && sessionModel !== defaultModel) {
        return sessionModel;
      }
      return undefined;
    },
    [defaultProvider, defaultModelByProvider],
  );

  // Gezel roster — used for icons + names per message + per session header.
  const refetchGezelsRef = useRef<Promise<void> | null>(null);
  const refetchGezels = useCallback(() => {
    if (refetchGezelsRef.current) return refetchGezelsRef.current;
    const p = (async () => {
      try {
        const res = await api.listGezels();
        const m = new Map<string, GezelSummary>();
        for (const g of res.gezels) m.set(g.id, g);
        setGezels(m);
      } catch {
        /* non-fatal */
      } finally {
        refetchGezelsRef.current = null;
      }
    })();
    refetchGezelsRef.current = p;
    return p;
  }, []);
  useEffect(() => {
    void refetchGezels();
  }, [refetchGezels]);

  // A crew introduction or a request's tracker names gezels hired moments
  // ago, after the roster was read. Look again once per unknown id, so a
  // portrait fills in rather than a letter, and a gezel deleted since never
  // sets off a refetch loop.
  const crewLookedUpRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const named = [
      ...messages.flatMap((m) => m.crewIntroduction?.members.map((member) => member.gezelId) ?? []),
      ...[...requestTracks.values()].flatMap((t) => [t.leadGezelId, t.line?.gezelId, ...t.crew]),
    ];
    const unknown = named.filter(
      (id): id is string => !!id && !gezels.has(id) && !crewLookedUpRef.current.has(id),
    );
    if (unknown.length === 0) return;
    for (const id of unknown) crewLookedUpRef.current.add(id);
    void refetchGezels();
  }, [messages, requestTracks, gezels, refetchGezels]);

  // Keep cached gezels live so identity changes made elsewhere (font,
  // name, model, icon) reflect in already-rendered bubbles without a
  // remount. GezelDetail / GezellenView broadcast the full updated gezel,
  // so merge it straight in — no extra round-trip needed.
  useEffect(() => {
    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<GezelSummary>).detail;
      if (!detail?.id) return;
      setGezels((prev) => {
        const next = new Map(prev);
        next.set(detail.id, { ...next.get(detail.id), ...detail });
        return next;
      });
    };
    window.addEventListener('gezel:gezel-updated', onUpdated);
    return () => window.removeEventListener('gezel:gezel-updated', onUpdated);
  }, []);

  // Project list: labels cross-project rows (the global Meester surface) and
  // says who each project's main crew member is, for the star beside their
  // name. Cheap, and read again once when a message or a finished task names
  // a project created after it was read (a kickoff's own).
  const [projectsReadFor, setProjectsReadFor] = useState(0);
  const projectLookedUpRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    // Nothing is known until the first read lands; asking again before then
    // would only repeat it.
    if (projects.size === 0) return;
    const unknown = messages
      .flatMap((m) => [m.projectId, m.deliverable?.projectId])
      .filter(
        (id): id is string => !!id && !projects.has(id) && !projectLookedUpRef.current.has(id),
      );
    if (unknown.length === 0) return;
    for (const id of unknown) projectLookedUpRef.current.add(id);
    setProjectsReadFor((n) => n + 1);
  }, [messages, projects]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: projectsReadFor is the "read again" signal.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.listProjects();
        if (cancelled) return;
        const m = new Map<string, Project>();
        for (const p of res.projects) m.set(p.id, p);
        setProjects(m);
      } catch {
        /* non-fatal */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectsReadFor]);

  // Build the question lookup. We always pull *all* questions (pending +
  // answered) so message-attached cards can collapse to their answered
  // form when the user re-loads the timeline. SSE refreshes the same
  // map below.
  const refreshQuestions = useCallback(async () => {
    if (!runtimeCapabilities().structuredQuestions) return;
    try {
      // Pull pending across every project AND a per-project full list
      // for the few projects that actually have any. The pending-only
      // global call is cheap; the per-project full lists fold answered
      // entries in only when there's a corresponding pendingQuestionId
      // referenced from the timeline messages.
      const pendingRes = await api.listQuestions({ pending: true });
      setQuestionsById((prev) => {
        const next = new Map(prev);
        // First, drop pending entries that are no longer pending —
        // they'll be re-added below if still present.
        for (const [id, q] of next) {
          if (!q.answer) next.delete(id);
        }
        for (const q of pendingRes.questions) next.set(q.id, q);
        return next;
      });
    } catch {
      /* non-fatal — bubble cards just won't render */
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scopeKey is the reset/reload trigger.
  useEffect(() => {
    void refreshQuestions();
  }, [scopeKey, refreshQuestions]);

  // Pending questions arrive from the cheap global lookup above. Once a
  // transcript references a question (or contains a legacy ask tool call
  // that predates the durable id stamp), load that project's full question
  // file as well. This keeps answered cards collapsed in place after submit
  // and after reload instead of reverting to a raw tool-only summary.
  useEffect(() => {
    if (!runtimeCapabilities().structuredQuestions) return;
    const projectIds = new Set<string>();
    for (const message of messages) {
      if (!message.pendingQuestionId && !messageAskedUserQuestion(message)) continue;
      if (fullyLoadedQuestionProjectsRef.current.has(message.projectId)) continue;
      projectIds.add(message.projectId);
    }
    if (projectIds.size === 0) return;

    const requested = [...projectIds];
    const requestedScope = scopeKey;
    for (const projectId of requested) fullyLoadedQuestionProjectsRef.current.add(projectId);
    void Promise.allSettled(requested.map((projectId) => api.listQuestions({ projectId }))).then(
      (results) => {
        if (questionLookupScopeRef.current !== requestedScope) return;
        const loaded: Question[] = [];
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') loaded.push(...result.value.questions);
          else fullyLoadedQuestionProjectsRef.current.delete(requested[index]!);
        });
        if (loaded.length === 0) return;
        setQuestionsById((prev) => {
          const next = new Map(prev);
          for (const question of loaded) next.set(question.id, question);
          return next;
        });
      },
    );
  }, [messages, scopeKey]);

  // Live SSE — open one connection per scope, abort on scope change /
  // unmount. Updates the mutable live store; each affected session publishes
  // at most one narrow subscriber notification per animation frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scopeKey is the reset/reload trigger; handleEnvelope is deliberately excluded (captured via refs).
  useEffect(() => {
    const ctrl = new AbortController();
    let stopped = false;
    // Reconnect-with-backoff loop. Two separate failure modes the
    // SSE consumer has to survive:
    //   1. The fetch/network errors out (server restart, transient
    //      blip). The promise rejects with something non-Abort.
    //   2. The socket dies silently — `reader.read()` blocks forever
    //      while events queue up server-side. The new
    //      `SseStreamStaleError` (thrown after `keepaliveTimeoutMs`
    //      with no bytes from the server) catches this case.
    // Either way we tear down + reconnect. The bus's
    // replay-on-subscribe means events that fired during the gap are
    // re-delivered, so the streaming bubble's partial text + tools
    // catch up automatically.
    let backoffMs = 250;
    void (async () => {
      while (!stopped) {
        try {
          // streamProjectChatEvents and streamAllChatEvents share the
          // same envelope shape; the parent's `streamUrl()` decides
          // which scope we connect to.
          const opts: SseStreamOptions = {
            url: streamUrl(),
            headers: api.authHeader(),
            signal: ctrl.signal,
            fetch: api.getFetch(),
          };
          // The bus replays every in-flight turn from its start on
          // (re)connect; narration rebuilds its text windows from that.
          narrationRef.current!.resetWindows();
          for await (const env of streamSharedProjectChatEvents(opts)) {
            if (stopped) return;
            handleEnvelope(env);
            backoffMs = 250; // Reset backoff on any successful frame.
          }
          // Stream ended cleanly (rare for project-scoped — these are
          // forever-streams). Loop and reconnect.
        } catch (err) {
          if (stopped) return;
          if ((err as Error).name === 'AbortError') return;
          console.warn(
            `[ChatTimelineView] envelope stream error (reconnecting in ${backoffMs}ms):`,
            err,
          );
        }
        if (stopped) return;
        await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 5_000);
      }
    })();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [scopeKey, streamUrl]);

  // Per-project terminal SSE — separate channel from the chat envelope
  // stream because the terminal envelope shape ({ threadId, workingDir,
  // message }) doesn't carry sessionId/gezelId. Only opens when the
  // caller supplied `terminalStreamUrl`; global / per-gezel timelines
  // skip this effect entirely.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scopeKey is the reset/reload trigger.
  useEffect(() => {
    if (!terminalStreamUrl) return;
    const ctrl = new AbortController();
    let stopped = false;
    let backoffMs = 250;
    void (async () => {
      // Lazily import so non-project surfaces don't pay the SSE-helper
      // bundle cost.
      const { streamTerminalEvents } = await import('@bendyline/gezel-client');
      while (!stopped) {
        try {
          for await (const env of streamTerminalEvents({
            url: terminalStreamUrl(),
            headers: api.authHeader(),
            signal: ctrl.signal,
            fetch: api.getFetch(),
          })) {
            if (stopped) return;
            // Envelope is a discriminated union:
            //   - `message`      → persisted row appended to the timeline
            //   - `runStarted`   → mounts a live "growing" output slot
            //   - `outputChunk`  → grows the slot's content
            //   - `workingDirChanged` → updates the parent's folder picker
            if (env.kind === 'workingDirChanged') {
              onTerminalWorkingDirChanged?.(env.threadId, env.newWorkingDir);
              backoffMs = 250;
              continue;
            }
            if (env.kind === 'openFile') {
              onWorkspaceReference?.(env.path, env.projectId);
              backoffMs = 250;
              continue;
            }
            if (env.kind === 'runStarted') {
              terminalLiveRef.current.set(env.runId, {
                projectId: env.projectId,
                threadId: env.threadId,
                commandMessageId: env.commandMessageId,
                startedAt: env.at,
                cwd: env.cwd,
                content: '',
              });
              terminalLiveStore.markStructureChanged();
              backoffMs = 250;
              continue;
            }
            if (env.kind === 'outputChunk') {
              const slot = terminalLiveRef.current.get(env.runId);
              if (slot) {
                slot.content += env.chunk;
                // Any output implies the prompt (if any) has been
                // answered — drop the reply UI so it doesn't sit
                // stale.
                if (slot.awaitingInput) delete slot.awaitingInput;
                terminalLiveStore.markItemChanged(env.runId);
              }
              backoffMs = 250;
              continue;
            }
            if (env.kind === 'inputRequested') {
              const slot = terminalLiveRef.current.get(env.runId);
              if (slot) {
                slot.awaitingInput = { promptLine: env.promptLine, mode: env.mode };
                terminalLiveStore.markItemChanged(env.runId);
              }
              backoffMs = 250;
              continue;
            }
            // env.kind === 'message': also release the matching
            // live slot if this message terminates a run.
            if (env.runId) {
              terminalLiveRef.current.delete(env.runId);
              terminalLiveStore.markStructureChanged();
            }
            setTerminalEntries((prev) => {
              // Dedupe by messageId so SSE replay after a reconnect
              // doesn't double up rows.
              if (prev.some((e) => e.messageId === env.message.id)) return prev;
              const entry: TerminalTimelineEntry = {
                threadId: env.threadId,
                projectId: env.projectId,
                workingDir: env.workingDir,
                threadCreatedAt: env.message.at,
                threadLastActivityAt: env.message.at,
                messageId: env.message.id,
                msgKind: env.message.kind,
                content: env.message.content,
                at: env.message.at,
                ...(env.message.resolvedFrom ? { resolvedFrom: env.message.resolvedFrom } : {}),
                ...(env.message.stdout !== undefined ? { stdout: env.message.stdout } : {}),
                ...(env.message.stderr !== undefined ? { stderr: env.message.stderr } : {}),
                ...(env.message.exitCode !== undefined ? { exitCode: env.message.exitCode } : {}),
                ...(env.message.durationMs !== undefined
                  ? { durationMs: env.message.durationMs }
                  : {}),
                ...(env.message.truncated ? { truncated: true } : {}),
                ...(env.message.errorMessage ? { errorMessage: env.message.errorMessage } : {}),
                ...(env.message.fileReferences
                  ? { fileReferences: env.message.fileReferences }
                  : {}),
                ...(env.message.cwd !== undefined ? { cwd: env.message.cwd } : {}),
              };
              const next = [...prev, entry];
              next.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
              return next;
            });
            backoffMs = 250;
          }
        } catch (err) {
          if (stopped) return;
          if ((err as Error).name === 'AbortError') return;
          console.warn(
            `[ChatTimelineView] terminal stream error (reconnecting in ${backoffMs}ms):`,
            err,
          );
        }
        if (stopped) return;
        await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 5_000);
      }
    })();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [scopeKey, terminalStreamUrl, onWorkspaceReference]);

  // Reconcile after an acknowledged terminal submission. The service
  // persists the command before returning 202, so this snapshot is the
  // canonical fallback when an otherwise-healthy SSE connection drops a
  // frame under load. Merge by message id to keep the live path flicker-free.
  useEffect(() => {
    if (!terminalRefreshKey) return;
    let cancelled = false;
    void loadTimeline({ limit: PAGE_SIZE })
      .then((res) => {
        if (cancelled) return;
        setTerminalEntries((liveEntries) => mergeTerminalEntries(res.terminalEntries, liveEntries));
      })
      .catch(() => {
        // Non-fatal: the SSE stream remains the primary delivery path.
      });
    return () => {
      cancelled = true;
    };
  }, [terminalRefreshKey, loadTimeline]);

  // A terminal submission can arrive after its SSE command row (the service
  // persists and broadcasts before the POST resolves) or before the fallback
  // snapshot above. Recording the intent independently lets the alignment
  // effect below handle both orderings and retry when rows change.
  useEffect(() => {
    if (!terminalSubmission) return;
    setSubmissionAnchor({
      kind: 'terminal',
      key: `terminal:${terminalSubmission.runId}`,
      runId: terminalSubmission.runId,
      threadId: terminalSubmission.threadId,
      input: terminalSubmission.input,
    });
    setAlignedSubmissionKey(null);
  }, [terminalSubmission]);

  // One read at a time, per scope: a tool loop sends `complete` once per
  // iteration, and each used to start its own 100-row read. Calls during a
  // read run it once more afterwards, so the newest rows still arrive.
  const refreshLatest = useMemo(() => {
    let inFlight: Promise<void> | null = null;
    let again = false;
    const once = async () => {
      try {
        const res = await loadTimeline({ limit: PAGE_SIZE });
        // The server returned the most-recent slice. Keep older pages already
        // loaded while merging in the new durable rows.
        setMessages((prev) => mergeTimelineMessages(prev, res.messages));
        // One of those durable rows may be the persisted twin of a failed
        // turn we are still showing as a live shell. Retire the shell now
        // that the record has landed — same move `acknowledgeFailedTurn`
        // makes, minus the click.
        const retired = erroredSlotsWithPersistedTwin(liveRef.current, res.messages);
        for (const sessionId of retired) liveRef.current.delete(sessionId);
        if (retired.length > 0) liveStore.markStructureChanged();
      } catch {
        /* non-fatal — the SSE complete event already updated the live state */
      }
    };
    return (): Promise<void> => {
      if (inFlight) {
        again = true;
        return inFlight;
      }
      inFlight = (async () => {
        do {
          again = false;
          await once();
        } while (again);
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    };
  }, [loadTimeline, liveStore.markStructureChanged]);

  useEffect(() => {
    if (debugMode) void refreshLatest();
  }, [debugMode, refreshLatest]);

  // SSE remains the low-latency path, but a dropped `done` envelope must
  // not leave a permanent thinking/stalled bubble. Reconcile the local
  // slots against the service's authoritative in-flight set.
  useEffect(() => {
    let stopped = false;
    let checking = false;
    const reconcile = async () => {
      if (checking || liveRef.current.size === 0) return;
      checking = true;
      const observed = new Map(liveRef.current);
      try {
        const response = await api.listInflightTurns({
          ...(inflightProjectId !== undefined ? { projectId: inflightProjectId } : {}),
          ...(inflightGezelId !== undefined ? { gezelId: inflightGezelId } : {}),
        });
        if (stopped) return;
        const active = new Set(response.inflight.map((entry) => entry.sessionId));
        // One-shots are never listed as in flight. An index sweep's bubble
        // retires on its own once the sweep ends, so only a silent one is stale.
        const now = Date.now();
        const stale = staleLiveSessionIds(liveRef.current, observed, active).filter(
          (sessionId) =>
            !indexingSweeps.isSweep(sessionId) ||
            now - (liveRef.current.get(sessionId)?.lastActivityAt ?? 0) > INDEXING_SWEEP_SILENCE_MS,
        );
        if (stale.length === 0) return;
        for (const sessionId of stale) {
          liveRef.current.delete(sessionId);
          indexingSweeps.forget(sessionId);
          narrationRef.current!.forget(sessionId);
        }
        liveStore.markStructureChanged();
        void refreshLatest();
      } catch {
        // Non-fatal. A later poll or the normal `done` event will converge.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => {
      void reconcile();
    }, 5_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [
    inflightProjectId,
    inflightGezelId,
    refreshLatest,
    liveStore.markStructureChanged,
    indexingSweeps,
  ]);

  useEffect(() => {
    return subscribeOptimisticUserMessages((message) => {
      if (inflightProjectId !== undefined && message.projectId !== inflightProjectId) return;
      if (inflightGezelId !== undefined && message.gezelId !== inflightGezelId) return;
      // The composer publishes this only after `sendToChatSession`
      // resolves, so a session it just created has long since reached
      // the allowlist via `onSessionCreated`.
      if (scopedSessionIdsRef.current && !scopedSessionIdsRef.current.has(message.sessionId))
        return;
      const sentAtMs = Date.parse(message.at);
      setMessages((prev) => {
        const alreadyPresent = prev.some((m) => {
          if (m.sessionId !== message.sessionId || m.role !== 'user') return false;
          if (m.content !== message.content) return false;
          const atMs = Date.parse(m.at);
          return Number.isFinite(sentAtMs) && Number.isFinite(atMs)
            ? Math.abs(atMs - sentAtMs) < 2 * 60_000
            : true;
        });
        if (alreadyPresent) return prev;
        const next = [...prev, synthesizeUserTimelineMessage(prev, message, true)];
        next.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        return next;
      });
      if (message.expectsTurn !== false && !liveRef.current.has(message.sessionId)) {
        const lastForSession = findLastForSession(messagesRef.current, message.sessionId);
        const slotStart = Number.isFinite(sentAtMs) ? sentAtMs : Date.now();
        liveRef.current.set(message.sessionId, {
          gezelId: message.gezelId,
          projectId: message.projectId,
          segments: [],
          startedAt: slotStart,
          lastActivityAt: slotStart,
          hasProgress: false,
          ...(lastForSession
            ? { sessionTitle: lastForSession.sessionTitle }
            : { sessionTitle: deriveThreadTitle(message.content) }),
          ...(lastForSession
            ? { sessionCreatedAt: lastForSession.sessionCreatedAt }
            : { sessionCreatedAt: message.at }),
          ...(lastForSession
            ? {
                sessionProviderName: lastForSession.sessionProviderName,
                ...(lastForSession.sessionModel
                  ? { sessionModel: lastForSession.sessionModel }
                  : {}),
              }
            : {}),
          ...(lastForSession?.taskRef ? { taskRef: lastForSession.taskRef } : {}),
          ...(lastForSession?.stepId ? { stepId: lastForSession.stepId } : {}),
        });
        liveStore.markStructureChanged();
      }
      // This event is published only by the local composer after the send
      // was accepted. Bring that prompt into view even if the reader had
      // intentionally unpinned the timeline while inspecting older rows.
      setSubmissionAnchor({
        kind: 'chat',
        key: `chat:${message.sessionId}:${message.at}`,
        sessionId: message.sessionId,
        content: message.content,
        at: message.at,
      });
      setAlignedSubmissionKey(null);
    });
  }, [
    inflightProjectId,
    inflightGezelId,
    synthesizeUserTimelineMessage,
    liveStore.markStructureChanged,
  ]);

  const handleEnvelope = useCallback(
    (env: ChatEventEnvelope) => {
      const { sessionId: wireSessionId, gezelId, projectId, event } = env;
      // Drop envelopes outside the configured scope. The SSE stream the
      // parent picks is the *coarser* of the two filters (project, gezel,
      // or global) — when both filters apply (e.g. per-gezel tab pinned
      // to a project), we still need to discard the cross-project events
      // the per-gezel stream would deliver. handleEnvelope is the one
      // place every event flows through, so guarding here covers replay,
      // live, and any future delivery path.
      if (inflightProjectId !== undefined && projectId !== inflightProjectId) return;
      if (inflightGezelId !== undefined && gezelId !== inflightGezelId) return;
      if (hideScheduledRunsRef.current && env.scheduledRun) return;
      // Session allowlist (task-scoped surfaces). An unknown session is
      // reported up so the owner can refetch — a handoff session created
      // mid-turn is legitimately in scope and just isn't in the set yet.
      // We still drop *this* event: letting it through would leak the
      // unrelated-session case the allowlist exists to prevent. The
      // refetch lands within a round-trip and `refreshLatest` reconciles
      // anything the gap swallowed.
      const allowlist = scopedSessionIdsRef.current;
      if (allowlist && !allowlist.has(wireSessionId)) {
        onUnknownSessionRef.current?.(wireSessionId);
        return;
      }
      // Each file an index sweep reads is its own one-shot session. They
      // share one live slot so the sweep shows one steady bubble.
      const sessionId = indexingSweeps.liveKey(
        wireSessionId,
        gezelId,
        projectId,
        event.type === 'engine_phase' ? event.activity : undefined,
      );
      // If a live event mentions a gezel we haven't seen (newly created
      // mid-session by the Meester, etc.), refetch the roster so the
      // bubble author label and session divider resolve to a real name
      // instead of the generic "Gezel" fallback.
      if (!gezelsRef.current.has(gezelId)) void refetchGezels();
      if (event.type === 'user_message') {
        // Stop in-flight narration only when this is a real human send
        // (no `from` field). Inter-gezel handoffs (Meester delegating
        // to a voorman via `message_gezel`) also surface as user_message
        // events with `from` set — those are the natural flow continuing,
        // not the user moving on, so we let the previous gezel finish
        // reading their reply before the next one takes over.
        // A `hidden` seed (a project-type page reaction with `hideSeed`,
        // e.g. checkers' "[Checkers page]: …") is machine facilitation: it
        // must not interrupt the user's narration, nor render outside debug mode. We
        // still fall through to the eager-slot logic below so the gezel's
        // reply (its move + table talk) streams immediately. A system
        // dispatch seed is the runtime starting work, not the user either.
        // Only the first sighting of a message counts: the bus replays it
        // to every reconnecting subscriber, and a second mounted timeline
        // sees it too.
        if (event.message.role === 'user') {
          const turnKey = event.message.at;
          const freshTurn = chatNarrationQueue.noteTurn(sessionId, turnKey);
          // A fresh send means whatever this session had buffered from the
          // prior chain is stale.
          narrationRef.current!.beginTurn(sessionId, turnKey, { gezelId, projectId });
          if (
            freshTurn &&
            !event.message.hidden &&
            !event.message.from &&
            event.message.origin !== 'system'
          ) {
            chatNarrationQueue.stop();
          }
        }
        // Insert the user's message immediately so the bubble appears
        // before the assistant starts streaming. Brand-new sessions
        // don't have full metadata loaded yet — synthesize best-effort
        // fields; the post-`complete` refreshLatest() overwrites them
        // with the canonical row from disk.
        const lastForSession = findLastForSession(messages, sessionId);
        const synthesized: TimelineMessage = {
          sessionId,
          gezelId,
          projectId,
          sessionTitle: lastForSession?.sessionTitle ?? deriveThreadTitle(event.message.content),
          sessionCreatedAt: lastForSession?.sessionCreatedAt ?? event.message.at,
          sessionLastActivityAt: event.message.at,
          // For a brand-new session with no loaded messages, we don't
          // yet know the pinned provider; fall back to the current
          // default, which is what the session would have been created
          // with at this moment. The canonical row from the post-
          // `complete` refresh overwrites this.
          sessionProviderName: lastForSession?.sessionProviderName ?? defaultProvider,
          ...(lastForSession?.sessionSource
            ? { sessionSource: lastForSession.sessionSource }
            : env.sessionSource
              ? { sessionSource: env.sessionSource }
              : {}),
          ...(lastForSession?.sessionModel ? { sessionModel: lastForSession.sessionModel } : {}),
          ...(lastForSession?.taskRef ? { taskRef: lastForSession.taskRef } : {}),
          ...(lastForSession?.stepId ? { stepId: lastForSession.stepId } : {}),
          ...(lastForSession?.parentSession
            ? { parentSession: lastForSession.parentSession }
            : env.parentSession
              ? { parentSession: env.parentSession }
              : {}),
          ...(lastForSession?.handoffFrom
            ? { handoffFrom: lastForSession.handoffFrom }
            : env.handoffFrom
              ? { handoffFrom: env.handoffFrom }
              : {}),
          role: event.message.role,
          content: event.message.content,
          at: event.message.at,
          // Preserve the cross-gezel `from` sentinel so the live bubble
          // renders as a "Yusuf → Leo" handoff instead of "You".
          ...(event.message.from ? { from: event.message.from } : {}),
          ...(event.message.relayedImages ? { relayedImages: event.message.relayedImages } : {}),
          ...(event.message.nudge ? { nudge: true } : {}),
          ...(event.message.hidden ? { hidden: true } : {}),
          // Preserve provenance so the live seed stays out of ordinary chat.
          ...(event.message.origin === 'system' ? { origin: 'system' as const } : {}),
        };
        const dedupKey = `${sessionId}:${event.message.at}:${event.message.role}`;
        setMessages((prev) => {
          const withoutOptimistic = prev.filter((m) => {
            if (!(m as OptimisticTimelineMessage).optimistic) return true;
            return !(
              m.sessionId === sessionId &&
              m.role === event.message.role &&
              m.content === event.message.content
            );
          });
          if (withoutOptimistic.some((m) => `${m.sessionId}:${m.at}:${m.role}` === dedupKey)) {
            return withoutOptimistic;
          }
          const next = [...withoutOptimistic, synthesized];
          next.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
          return next;
        });
        // Eagerly open a live slot on user_message so the StreamingBubble
        // renders its "thinking" state immediately. Otherwise slow first
        // tokens (Ollama cold-starts, big-model warm-ups) leave the user
        // staring at their own message for 10+ seconds with no signal
        // that anything is happening. Anchored right after the user's
        // message so the bubble sorts below it — we can't rely on
        // `createSlot` here because `setMessages` is still pending and
        // `findLastForSession(messages, …)` would miss the just-added row.
        if (event.message.role === 'user') {
          // A stale errored slot (preserved so the user could read why
          // the previous turn failed) is implicitly acknowledged by
          // sending a new message — clear it before seeding the
          // thinking-dots slot for this turn.
          const existing = liveRef.current.get(sessionId);
          if (existing?.error) liveRef.current.delete(sessionId);
        }
        if (event.message.role === 'user' && !liveRef.current.has(sessionId)) {
          // Use the user message's wall-clock `at` instead of `Date.now()`
          // so a replayed user_message event (e.g. after a tab-away
          // scope reset that cleared liveRef and triggered SSE
          // re-subscribe) seeds the slot with the *original* turn
          // start, not the moment we re-attached. Otherwise the
          // "thinking · :NN" timer resets every time the user
          // navigates away and back during a long turn.
          const parsedAt = Date.parse(event.message.at);
          const slotStart = Number.isFinite(parsedAt) ? parsedAt : Date.now();
          liveRef.current.set(sessionId, {
            gezelId,
            projectId,
            segments: [],
            startedAt: slotStart,
            lastActivityAt: slotStart,
            hasProgress: false,
            ...(lastForSession
              ? { sessionTitle: lastForSession.sessionTitle }
              : { sessionTitle: synthesized.sessionTitle }),
            ...(lastForSession
              ? { sessionCreatedAt: lastForSession.sessionCreatedAt }
              : { sessionCreatedAt: synthesized.sessionCreatedAt }),
            ...(lastForSession
              ? {
                  sessionProviderName: lastForSession.sessionProviderName,
                  ...(lastForSession.sessionModel
                    ? { sessionModel: lastForSession.sessionModel }
                    : {}),
                }
              : {}),
            ...(lastForSession?.sessionSource
              ? { sessionSource: lastForSession.sessionSource }
              : env.sessionSource
                ? { sessionSource: env.sessionSource }
                : {}),
            ...(lastForSession?.taskRef ? { taskRef: lastForSession.taskRef } : {}),
            ...(lastForSession?.parentSession
              ? { parentSession: lastForSession.parentSession }
              : env.parentSession
                ? { parentSession: env.parentSession }
                : {}),
            ...(lastForSession?.handoffFrom
              ? { handoffFrom: lastForSession.handoffFrom }
              : env.handoffFrom
                ? { handoffFrom: env.handoffFrom }
                : {}),
          });
          liveStore.markStructureChanged();
        }
      } else if (event.type === 'delta') {
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        // Append-or-extend the trailing text segment so the model's
        // token stream collapses into one contiguous markdown block
        // between any two tool boundaries — UNLESS more than
        // `TEXT_BREAK_GAP_MS` has elapsed since the last activity,
        // in which case start a fresh text segment. Long thinking
        // pauses (reasoning models, looping models that produce
        // bursts of repetitive output) get visible paragraph
        // breaks instead of one wall-of-text.
        const TEXT_BREAK_GAP_MS = 5000;
        const tail = slot.segments[slot.segments.length - 1];
        const now = Date.now();
        const recentEnough = now - slot.lastActivityAt < TEXT_BREAK_GAP_MS;
        if (tail?.kind === 'text' && recentEnough) {
          tail.content += event.content;
        } else {
          slot.segments.push({ kind: 'text', content: event.content });
        }
        narrationRef.current!.text(sessionId, event.content, { gezelId, projectId });
        slot.lastActivityAt = now;
        slot.hasProgress = true;
        // First delta means the provider actually started this turn —
        // drop the "queued" indicator if we had one. Also resets
        // the wire-pulse dot accumulator since we just got real
        // visible activity. Clear the heartbeat label too: once tokens
        // are flowing, the "thinking" phase is over; keeping a stale
        // label would make the status line read "thinking…" while the
        // model is actively producing output.
        delete slot.queueAhead;
        delete slot.queuedAt;
        slot.wirePulseCount = 0;
        slot.thinkingLabel = undefined;
        delete slot.thinkingProgress;
        delete slot.thinkingDetail;
        // Visible text resumed — whatever structured call was streaming
        // is over (or was abandoned); drop the live tool-args block.
        delete slot.liveToolArgs;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'reasoning_delta') {
        // Live think-phase tokens (ds4's `reasoning_content` channel).
        // Appended as a segment so the think phase sits in wire order
        // between the tool rows it reasoned about, rather than in one
        // box above them: on a long turn the trace has to stay near the
        // caret the user is actually watching. It collapses into the
        // committed message's reasoning expander once the turn ends and
        // this slot is replaced. Counts as real activity — resets the
        // silence timer and clears the wire-pulse dots, so a streaming
        // think never reads as a stall. `thinkingProgress` (the prefill
        // bar) is definitively done once reasoning tokens flow; drop it.
        // `thinkingLabel` stays — the status line still honestly reads
        // "thinking…".
        //
        // Unlike text deltas there is no idle-gap break: a think phase
        // is one continuous act of deliberation, and splitting it on a
        // slow-token pause would scatter it into boxes that each carry
        // their own "Thinking" label.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        // Back to thinking: whatever the gezel just said is finished.
        narrationRef.current!.boundary(sessionId, { gezelId, projectId });
        const reasoningTail = slot.segments[slot.segments.length - 1];
        if (reasoningTail?.kind === 'reasoning') {
          reasoningTail.content += event.content;
        } else {
          slot.segments.push({ kind: 'reasoning', content: event.content });
        }
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        delete slot.queueAhead;
        delete slot.queuedAt;
        slot.wirePulseCount = 0;
        delete slot.thinkingProgress;
        delete slot.thinkingDetail;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'tool_args_delta') {
        // Live tool-argument fragments — the model is generating a
        // structured tool call (typically write_file content). Counts as
        // real activity: resets the silence timer so a multi-minute
        // write never trips the "looks stalled" banner. The wire-pulse
        // counter deliberately KEEPS ticking (the provider pulses on the
        // same chunks) — it stays the "things are happening" numerator
        // shown next to the caret. Tail is capped so a 100k-char write
        // doesn't grow the slot unbounded; the running char total keeps
        // the full magnitude visible.
        const TOOL_ARGS_TAIL_CAP = 2000;
        // Head keeps the opening of the args JSON so the bubble can pull
        // out a `"path": …` even after the tail has scrolled past it.
        const TOOL_ARGS_HEAD_CAP = 400;
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        // The first argument fragment is the earliest sign a tool call has
        // begun — minutes before its `tool` event for a long write — so the
        // text before it is a finished progress update.
        narrationRef.current!.boundary(sessionId, { gezelId, projectId });
        const prev = slot.liveToolArgs;
        const name = event.name.length > 0 ? event.name : (prev?.name ?? '');
        const head = ((prev?.head ?? '') + event.content).slice(0, TOOL_ARGS_HEAD_CAP);
        const tail = ((prev?.tail ?? '') + event.content).slice(-TOOL_ARGS_TAIL_CAP);
        slot.liveToolArgs = {
          name,
          chars: (prev?.chars ?? 0) + event.content.length,
          head,
          tail,
        };
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        delete slot.queueAhead;
        delete slot.queuedAt;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'wire_pulse') {
        // Bare framing chunk arrived from the provider — Ollama is
        // alive on the wire but the model isn't producing visible
        // output. Surface as accumulating dots in the streaming
        // bubble so the user can distinguish "Ollama is hung" from
        // "the model is silently thinking." Reset to 0 on real
        // delta / tool / complete (above + below). Wire pulses only
        // come from a provider that's actually processing the turn,
        // so the queue-wait is over — but we no longer CLEAR the queue
        // state here. It expires on its own (`queueNoticeIsFresh`), which
        // is the only read that survives a wait longer than one event.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.wirePulseCount = (slot.wirePulseCount ?? 0) + 1;
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'intent') {
        // Copilot announced a phase transition via `report_intent`.
        // Push it as its own segment so the streaming bubble renders
        // an HR divider right here; completed-message rendering pulls
        // the same label out of `ChatMessage.intents` and re-splices
        // at its saved offset. Same activity-reset semantics as deltas
        // — counts as progress, so it clears wire-pulse dots and
        // bumps the activity clock.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.segments.push({ kind: 'intent', label: event.label });
        narrationRef.current!.boundary(sessionId, { gezelId, projectId });
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        slot.wirePulseCount = 0;
        delete slot.queueAhead;
        delete slot.queuedAt;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'heartbeat') {
        // Provider told us it's still working — bump the activity
        // clock so the "silent for Xs" banner doesn't climb during
        // legitimate server-side reasoning phases. Also clears the
        // wire-pulse dots (wire pulses and heartbeats express the
        // same "still alive" signal; showing both at once would be
        // noise). Optional `label` surfaces through `thinkingLabel`
        // so the status line can read "thinking…" during Copilot
        // reasoning stretches.
        // Liveness, NOT output: a heartbeat says the daemon is still
        // holding the turn, which is equally true while it waits for a
        // provider slot. Clearing the queue state on it is what dropped
        // the badge mid-wait; expiry handles the acquired case instead.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        slot.wirePulseCount = 0;
        slot.thinkingLabel = event.label;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'warning') {
        // Provider-side warning (rate-limit, degraded mode, etc.) —
        // append to the slot's warnings list so the streaming bubble
        // renders it inline. Not an activity signal on its own (the
        // model isn't making progress just because the SDK raised a
        // warning), so we don't touch lastActivityAt.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.warnings = [...(slot.warnings ?? []), event];
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'queued') {
        // The service only fires `queued` after a >200ms wait, so we
        // can flip the bubble to the queued state immediately without
        // debouncing. Cleared on first delta or on done.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.queueAhead = event.aheadOf;
        slot.queuedAt = Date.now();
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'queue_enqueued') {
        // Upsert by queueId: a fresh enqueue appends, but a
        // coalesced send re-publishes with the SAME queueId and an
        // updated (longer) preview — update-in-place rather than
        // rendering a duplicate ghost bubble.
        const list = queuedRef.current.get(sessionId) ?? [];
        const entry = {
          id: event.queueId,
          preview: event.preview,
          enqueuedAt: event.enqueuedAt,
          ...(event.nudge ? { nudge: true } : {}),
          ...(event.hidden ? { hidden: true } : {}),
          ...(event.origin ? { origin: event.origin } : {}),
        };
        const existing = list.findIndex((e) => e.id === event.queueId);
        if (existing >= 0) {
          list[existing] = entry;
        } else {
          list.push(entry);
        }
        queuedRef.current.set(sessionId, list);
        liveStore.markStructureChanged();
      } else if (event.type === 'queue_removed') {
        const list = queuedRef.current.get(sessionId);
        if (list) {
          const next = list.filter((e) => e.id !== event.queueId);
          if (next.length === 0) queuedRef.current.delete(sessionId);
          else queuedRef.current.set(sessionId, next);
          liveStore.markStructureChanged();
        }
      } else if (event.type === 'tool') {
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        const tool: ToolActivity = {
          name: event.name,
          durationMs: event.durationMs,
          success: event.success,
          ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
          ...(event.path ? { path: event.path } : {}),
          ...(event.paths && event.paths.length > 0 ? { paths: event.paths } : {}),
          ...(event.argsSummary ? { argsSummary: event.argsSummary } : {}),
          ...(event.argsFull ? { argsFull: event.argsFull } : {}),
          ...(event.resultText ? { resultText: event.resultText } : {}),
          ...(event.resultTruncated ? { resultTruncated: true } : {}),
          ...(event.images && event.images.length > 0 ? { images: event.images } : {}),
          ...(event.diff !== undefined ? { diff: event.diff } : {}),
          ...(event.addedLines !== undefined ? { addedLines: event.addedLines } : {}),
          ...(event.removedLines !== undefined ? { removedLines: event.removedLines } : {}),
          ...(event.card ? { card: event.card } : {}),
          // Tag with the envelope's project so the References pane can
          // resolve the path against the right project on cross-project
          // surfaces (Meester global timeline).
          projectId,
        };
        // Push the tool as its own segment — interleaves it with the
        // surrounding prose in the bubble, and preserves arrival
        // order so the user reads "wrote X · then read Y · then
        // continues writing" instead of all tools stacked at the top.
        slot.segments.push({ kind: 'tool', tool });
        narrationRef.current!.boundary(sessionId, { gezelId, projectId });
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        slot.wirePulseCount = 0;
        // The finished tool row supersedes the live tool-args block.
        delete slot.liveToolArgs;
        // A tool call means the provider picked the turn up off the
        // queue and is actively working — drop any stale `queueAhead`
        // so the bubble stops reading "QUEUED — N AHEAD" after a
        // de-queue without a preceding `delta`. (Tool-first turns are
        // normal for agentic models.)
        delete slot.queueAhead;
        delete slot.queuedAt;
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
        onToolActivity?.(tool);
      } else if (event.type === 'complete') {
        // A committed assistant message means the retry (or an ordinary
        // follow-up) recovered this session. Clear the durable banner copy
        // immediately rather than waiting for a snapshot merge whose older
        // in-memory row may win deduplication.
        // Only rows that carry the banner change; the rest keep their
        // identity, so a tool loop's iterations do not re-render every bubble.
        setMessages((prev) => {
          let changed = false;
          const next = prev.map((message) => {
            if (
              message.sessionId !== sessionId ||
              (message.sessionLastTurnError === undefined &&
                message.sessionLastTurnErrorDetail === undefined)
            ) {
              return message;
            }
            changed = true;
            const {
              sessionLastTurnError: _error,
              sessionLastTurnErrorDetail: _detail,
              ...cleared
            } = message;
            return cleared;
          });
          return changed ? next : prev;
        });
        setSessionErrorActions((prev) => {
          if (!prev.has(sessionId)) return prev;
          const next = new Map(prev);
          next.delete(sessionId);
          return next;
        });
        // `complete` fires per iteration of the manager's
        // continuation loop, not per user-facing turn. The actual
        // end-of-work signal is `done`. Deleting the slot here
        // (the old behavior) makes the bubble vanish during the
        // gap between iterations — prompt prefill on the next
        // sendAndWait can be 30-90s on a long Ollama context, plus
        // any in-flight compaction one-shot. The user sees Leo
        // "running" in the QueueMeter with no thinking indicator
        // in chat.
        //
        // Instead, KEEP the slot but reset its accumulator so the
        // bubble drops back to thinking-dots while we wait for the
        // next iteration's first delta/tool. The completed message
        // lands as a regular timeline row via `refreshLatest`; the
        // re-cleared slot stays in the live-work lane after it. `done` is
        // the only event that actually retires the slot.
        //
        // PRESERVE `startedAt` — it's the wall-clock since the
        // user's send started, not since the most recent iteration.
        // Resetting it per-complete made the elapsed counter
        // restart each iteration (and got clobbered to ~0 every
        // time the bus replayed a historical `complete` after the
        // user tabbed back into the chat). `lastActivityAt` still
        // resets — that one tracks "time since the last delta /
        // tool" and the slow-banner depends on it ticking from the
        // start of the silent stretch, not from the user's send.
        const existing = liveRef.current.get(sessionId);
        if (existing) {
          // Clearing segments also drops the live think-phase blocks:
          // the just-committed message carries this iteration's
          // reasoning on its `reasoning` field (collapsed expander), so
          // keeping them would double-render the trace until the next
          // delta.
          existing.segments = [];
          existing.lastActivityAt = Date.now();
          existing.hasProgress = true;
          existing.wirePulseCount = 0;
          delete existing.liveToolArgs;
          delete existing.queueAhead;
          delete existing.error;
          liveRef.current.set(sessionId, existing);
        }
        liveStore.markItemChanged(sessionId);
        // Refetch the most-recent slice so the completed message
        // lands as a real timeline row. Synthesizing here would
        // miss session metadata (title / createdAt) for brand-new
        // sessions; one round-trip per iteration is the same cost
        // as before this change.
        void refreshLatest();
        // What is left of the reply waits for `done`: `complete` fires per
        // continuation iteration, and a later one (a stall recovery, more
        // tool work) can still turn it into an update.
        narrationRef.current!.complete(sessionId, event.message.content, {
          gezelId,
          projectId,
        });
      } else if (event.type === 'error') {
        setAcknowledgedErrorProjects((prev) => {
          if (!prev.has(projectId)) return prev;
          const next = new Set(prev);
          next.delete(projectId);
          return next;
        });
        setMessages((prev) =>
          prev.map((message) =>
            message.sessionId === sessionId
              ? {
                  ...message,
                  sessionLastTurnError: event.error,
                  sessionLastTurnErrorDetail: event.errorDetail,
                }
              : message,
          ),
        );
        setSessionErrorActions((prev) => {
          if (!prev.has(sessionId)) return prev;
          const next = new Map(prev);
          next.delete(sessionId);
          return next;
        });
        // Preserve the streaming slot — the user was watching tokens
        // come in, and wiping the bubble on error leaves them staring at
        // a blank space wondering whether their question was heard. Tag
        // the slot as failed so the bubble can render a "stopped at
        // <n>s: <reason>" banner with the partial content intact.
        const slot = liveRef.current.get(sessionId);
        if (slot) {
          slot.error = event.error;
          slot.errorDetail = event.errorDetail;
          liveRef.current.set(sessionId, slot);
          liveStore.markItemChanged(sessionId);
        }
      } else if (event.type === 'cancelled') {
        // A requested stop is ordinary control flow, not a failed turn.
        // Retire the live bubble without attaching an error; the manager
        // emits this event again after it persists any salvaged partial
        // response, so the refresh below converges on the durable row.
        // A stopped turn has no reply to read, and whatever of it was
        // already being spoken stops with it.
        narrationRef.current!.forget(sessionId);
        chatNarrationQueue.silence(sessionId);
        if (liveRef.current.delete(sessionId)) {
          liveStore.markStructureChanged();
        }
        void refreshLatest();
      } else if (event.type === 'done') {
        // Only retire the slot if it completed cleanly. An errored slot
        // stays visible until the next user_message replaces it.
        const slot = liveRef.current.get(sessionId);
        const indexedPath = indexedPathFromActivity(slot?.activity);
        if (slot && !slot.error && indexedPath) {
          const completedAt = new Date().toISOString();
          setIndexingReceipts((current) => {
            const next = recordIndexedFile(current, {
              sessionId: wireSessionId,
              gezelId: slot.gezelId,
              projectId: slot.projectId,
              path: indexedPath,
              startedAt: new Date(slot.startedAt).toISOString(),
              completedAt,
            });
            if (next === current) return current;
            writeIndexingReceipts(scopeKey, next);
            return next;
          });
        }
        if (sessionId !== wireSessionId) {
          // The sweep's slot waits briefly for the next file.
          indexingSweeps.finish(wireSessionId);
        } else if (slot && !slot.error) {
          liveRef.current.delete(sessionId);
          liveStore.markStructureChanged();
        }
        // Every continuation iteration has settled, so the held reply is
        // the one the gezel ended on.
        narrationRef.current!.finish(sessionId);
        // `complete` normally performs this refresh, but it is a separate SSE
        // envelope and can be the one frame lost during reconnect/backpressure.
        // `done` is the authoritative end-of-turn fallback: reconcile the
        // durable assistant row even when no live slot remains to retire.
        void refreshLatest();
      } else if (event.type === 'engine_phase') {
        // llama-cpp fires these for supervised-process lifecycle
        // (starting / loading_model — parsed from stdout) and per-
        // turn milestones (prefill / generating). Also mid-turn
        // prompt-processing progress from the stdout classifier.
        // Feed through `thinkingLabel` so the status line reads
        // "Processing prompt (15% · 2,048 tokens)" instead of a
        // bare spinner during the long silent prefill window.
        // Clearing on `ready` lets the default "thinking" come
        // back between turns once the engine is warm.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.lastActivityAt = Date.now();
        slot.hasProgress = true;
        if (event.activity?.trim()) slot.activity = event.activity.trim();
        if (event.phase === 'ready') {
          delete slot.thinkingLabel;
          delete slot.thinkingProgress;
          delete slot.thinkingDetail;
          delete slot.thinkingPhase;
        } else {
          // When the phase event carries a `progress` value (chunked
          // prefill batches), surface the friendly base label and
          // tuck the verbose "X / Y tokens · Z tok/s" detail into a
          // tooltip on the progress bar. Without progress, fall back
          // to the original "detail verbatim" rendering used during
          // the long silent windows where progress isn't computable.
          const base = PHASE_LABELS[event.phase];
          if (event.progress !== undefined) {
            slot.thinkingLabel = base;
            slot.thinkingProgress = event.progress;
            if (event.detail) slot.thinkingDetail = event.detail;
            else delete slot.thinkingDetail;
          } else {
            // A progress-less event for the phase already showing a bar is a
            // liveness heartbeat, not the end of the bar — engines interleave
            // both (MLX ticks every 4s between `Prefill:` lines), and dropping
            // progress here blinked the bar and its token count for the whole
            // prefill. A real phase change still clears it, as do deltas,
            // reasoning tokens, and `ready`.
            slot.thinkingLabel = event.detail ?? base;
            if (slot.thinkingPhase !== event.phase) {
              delete slot.thinkingProgress;
              delete slot.thinkingDetail;
            }
          }
          slot.thinkingPhase = event.phase;
        }
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
        // Count the file when its visible indexing work starts instead of
        // waiting for a later `done` envelope. Besides making the receipt
        // advance in lockstep with the card, this survives a reconnect that
        // loses the terminal envelope. The `done` branch above remains a
        // fallback, and recordIndexedFile de-duplicates the two observations.
        const indexedPath = indexedPathFromActivity(event.activity);
        if (indexedPath) {
          const observedAt = new Date().toISOString();
          setIndexingReceipts((current) => {
            const next = recordIndexedFile(current, {
              sessionId: wireSessionId,
              gezelId: slot.gezelId,
              projectId: slot.projectId,
              path: indexedPath,
              startedAt: new Date(slot.startedAt).toISOString(),
              completedAt: observedAt,
            });
            if (next === current) return current;
            writeIndexingReceipts(scopeKey, next);
            return next;
          });
        }
      } else if (event.type === 'gpu_swap') {
        // VRAM-tenancy change: a non-LLM workload (today: local
        // image generation) has taken or released the GPU. While
        // active, the chat model is paused — surface a distinct
        // status label so the bubble stops claiming the model is
        // "thinking", and reset the silence timer so the
        // reassurance banner doesn't fire mid-render.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.lastActivityAt = Date.now();
        if (event.state === 'ended') {
          delete slot.gpuSwapTask;
          delete slot.gpuSwapDetail;
          delete slot.gpuSwapPrompt;
          delete slot.gpuSwapProgress;
          delete slot.gpuSwapStep;
          delete slot.gpuSwapTotalSteps;
          delete slot.gpuSwapSecondsPerStep;
        } else {
          // 'started' AND 'progress' both populate the slot — progress
          // events arrive once per sampling step (sd-server emits ~one
          // every 18s on a busy GPU) and refresh the prompt + bar.
          slot.gpuSwapTask = event.task;
          if (event.detail) slot.gpuSwapDetail = event.detail;
          else if (event.state === 'started') delete slot.gpuSwapDetail;
          if (event.prompt) slot.gpuSwapPrompt = event.prompt;
          if (typeof event.progress === 'number') slot.gpuSwapProgress = event.progress;
          if (typeof event.step === 'number') slot.gpuSwapStep = event.step;
          if (typeof event.totalSteps === 'number') slot.gpuSwapTotalSteps = event.totalSteps;
          if (typeof event.secondsPerStep === 'number')
            slot.gpuSwapSecondsPerStep = event.secondsPerStep;
        }
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'awaiting_gezel') {
        // This turn is parked inside a synchronous ask_gezel /
        // ask_specialist consultation — the asker's model is idle,
        // blocked on a reply from another gezel. Mirror the gpu_swap
        // pairing: 'started' marks the slot so the bubble dims and
        // shows "Waiting on <name>"; 'ended' clears it so the asker's
        // continuation turn resumes its normal thinking labels. Reset
        // the silence timer either way — the wait is expected activity,
        // not a stall, so the "still working" banner shouldn't fire.
        const slot = liveRef.current.get(sessionId) ?? createSlot(gezelId, projectId, sessionId);
        slot.lastActivityAt = Date.now();
        if (event.state === 'ended') {
          delete slot.awaitingGezelName;
        } else {
          slot.awaitingGezelName = event.targetGezelName;
        }
        liveRef.current.set(sessionId, slot);
        liveStore.markItemChanged(sessionId);
      } else if (event.type === 'context_compacted') {
        // The window/fill readings these events carry drive the context meter
        // beside the thread picker (SessionSwitcher); the timeline's own
        // stake is the transcript. Refetch it — older messages were dropped
        // from disk by the compaction, so the rendered list needs to match.
        // Older daemons emitted no mode and only had the between-turn path.
        if (event.mode !== 'mid-turn') void refreshLatest();
        liveStore.markStructureChanged();
      } else if (event.type === 'question_asked' || event.type === 'question_answered') {
        // Update the lookup directly (cheaper than re-fetching) and
        // refresh the timeline so the new `pendingQuestionId` stamp on
        // the asking bubble lands.
        setQuestionsById((prev) => {
          const next = new Map(prev);
          if (event.type === 'question_answered' && !event.question.answer) {
            next.delete(event.question.id);
          } else {
            next.set(event.question.id, event.question);
          }
          return next;
        });
        // The event carries the question as filed; the list read adds the
        // files its prompt names, so the inline card's paths become links.
        if (event.type === 'question_asked') {
          void refreshLatest();
          void refreshQuestions();
        }
      }

      function createSlot(gid: string, pid: string, sid: string): LiveSlot {
        // The live row sorts in the activity-ordered work lane and the
        // thread builder attaches it after this session's persisted replies.
        // Keep the latest message only to inherit divider/session metadata.
        const lastForSession = findLastForSession(messages, sid);
        liveStore.markStructureChanged();
        const now = Date.now();
        return {
          gezelId: gid,
          projectId: pid,
          segments: [],
          startedAt: now,
          lastActivityAt: now,
          hasProgress: false,
          ...(lastForSession ? { sessionTitle: lastForSession.sessionTitle } : {}),
          ...(lastForSession ? { sessionCreatedAt: lastForSession.sessionCreatedAt } : {}),
          ...(lastForSession?.taskRef ? { taskRef: lastForSession.taskRef } : {}),
          ...(lastForSession?.parentSession
            ? { parentSession: lastForSession.parentSession }
            : env.parentSession
              ? { parentSession: env.parentSession }
              : {}),
          ...(lastForSession?.handoffFrom
            ? { handoffFrom: lastForSession.handoffFrom }
            : env.handoffFrom
              ? { handoffFrom: env.handoffFrom }
              : {}),
          ...(lastForSession?.sessionSource
            ? { sessionSource: lastForSession.sessionSource }
            : env.sessionSource
              ? { sessionSource: env.sessionSource }
              : {}),
        };
      }
    },
    [
      messages,
      onToolActivity,
      refreshLatest,
      refreshQuestions,
      refetchGezels,
      defaultProvider,
      inflightProjectId,
      inflightGezelId,
      scopeKey,
      liveStore.markItemChanged,
      liveStore.markStructureChanged,
      indexingSweeps,
    ],
  );

  // Build the rendered row sequence by interleaving streaming positions with
  // completed messages. Token/terminal chunks do not invalidate this tree;
  // only item insertion/removal and persisted row changes do. The live child
  // at each position owns its high-frequency item subscription.
  // biome-ignore lint/correctness/useExhaustiveDependencies: structure versions and terminalOrderTick deliberately invalidate reads from mutable stores and Date.now ordering.
  const rows = useMemo(() => {
    const liveRows: Array<{ kind: 'streaming'; sessionId: string; slot: LiveSlot }> = [];
    for (const [sid, slot] of liveRef.current.entries()) {
      liveRows.push({ kind: 'streaming', sessionId: sid, slot });
    }
    const messageRows = messages
      .filter((m) => debugMode || (!m.hidden && !(m.role === 'user' && m.origin === 'system')))
      .map((m) => ({ kind: 'message' as const, msg: m, at: m.at }));
    const streamingAsRows = liveRows.map((r) => ({
      kind: 'streaming' as const,
      sessionId: r.sessionId,
      slot: r.slot,
      // Capture observable progress when the slot enters or leaves the
      // structural graph. Token fragments deliberately do not keep re-sorting
      // every thread; stable placement is what lets persisted rows stay cold.
      at: new Date(r.slot.lastActivityAt).toISOString(),
      // Rootless live work (notably one-shot background activity) needs a
      // stable React key even as the activity timestamp changes per event.
      threadAt: new Date(r.slot.startedAt).toISOString(),
    }));
    const terminalRows = terminalEntries.map((e) => ({
      kind: 'terminal' as const,
      entry: e,
      at: e.at,
    }));
    const terminalStreamingRows: Array<{
      kind: 'terminal-streaming';
      runId: string;
      slot: TerminalLiveSlot;
      at: string;
    }> = [];
    for (const [runId, slot] of terminalLiveRef.current.entries()) {
      terminalStreamingRows.push({
        kind: 'terminal-streaming',
        runId,
        slot,
        at: slot.startedAt,
      });
    }
    const indexingRows = indexingReceipts.map((entry) => ({
      kind: 'indexing' as const,
      entry,
      at: entry.completedAt,
    }));
    const all: Array<
      | { kind: 'message'; msg: TimelineMessage; at: string }
      | { kind: 'streaming'; sessionId: string; slot: LiveSlot; at: string }
      | { kind: 'indexing'; entry: IndexingReceipt; at: string }
      | { kind: 'terminal'; entry: TerminalTimelineEntry; at: string }
      | { kind: 'terminal-streaming'; runId: string; slot: TerminalLiveSlot; at: string }
    > = [
      ...messageRows,
      ...streamingAsRows,
      ...indexingRows,
      ...terminalRows,
      ...terminalStreamingRows,
    ];
    // Active chat rows stay below persisted history. Fresh terminal
    // commands and their output get the final lane for five minutes,
    // so launching a command cannot push it above the pending chat
    // task the user was already watching.
    const now = Date.now();
    all.sort((a, b) => compareTimelineRows(a, b, now));
    return all;
  }, [
    messages,
    indexingReceipts,
    terminalEntries,
    liveStructureVersion,
    terminalLiveStructureVersion,
    terminalOrderTick,
    debugMode,
  ]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Slack-style threading: fold the flat rows into turn-rooted thread
  // groups. Every user message (a human turn or a gezel→gezel handoff)
  // roots a thread; assistant replies and streaming rows attach to
  // their session's most recent root even when other sessions' rows
  // landed in between chronologically — so the continuation loop's
  // trailing status bubbles render under their real trigger instead of
  // floating above whatever message arrived next. Each group moves as one
  // unit to its newest reply's position. Live rows enter the active lane when
  // their slot is created and stay structurally stable while bytes stream.
  // Fan-out duplicate user rows
  // (@-mention fan-out persists the same prompt into several sessions)
  // don't render their own root; their sessions' replies merge into the
  // kept root's thread. See `timeline-threads.ts`.
  // The thread the composer points at settles at the bottom, so the last
  // thing above the draft is what the next message answers. See
  // `active-thread-pin.ts` for why the move is deliberately narrow.
  const foldNested = foldWorkingNotes && !debugMode;
  // biome-ignore lint/correctness/useExhaustiveDependencies: terminalOrderTick deliberately re-runs the Date.now()-dependent lane checks.
  const nestedThreadItems = useMemo(
    () =>
      nestChildSessionThreads(
        pinActiveThreadLast(
          buildTimelineThreads<
            TimelineMessage,
            LiveSlot,
            TerminalTimelineEntry,
            TerminalLiveSlot,
            IndexingReceipt
          >(rows),
          activeSessionId,
          Date.now(),
        ),
        { splitAfterChildren: foldNested },
      ),
    [rows, activeSessionId, terminalOrderTick, foldNested],
  );
  const threadItems = nestedThreadItems.items;
  const sessionDepthById = nestedThreadItems.depthBySession;
  const sessionBranchById = nestedThreadItems.branchBySession;

  /**
   * Queue receipts for held tasks, minus any task that is already
   * visible here. A live bubble IS that task's representation, and a
   * card beside it claiming the work is "picking it up now" would
   * contradict what the reader can see happening.
   *
   * Two correlations, because neither covers the case alone. By
   * `taskRef` catches a task speaking in a session the timeline already
   * knows. By the dispatch's own `sessionId` catches the case the ref
   * cannot: a handoff opens a BRAND-NEW session, and both the live slot
   * and the synthesized user row copy their `taskRef` from that
   * session's previous message — of which there is none. So the ref
   * stays undefined until the post-`complete` refresh replaces the row
   * with the canonical one from disk, and until then the card sat
   * beside a visibly streaming bubble for the whole turn.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: liveStructureVersion deliberately invalidates reads from the mutable live store.
  const queuedTaskCards = useMemo(() => {
    if (!queuedTasks?.length) return [];
    const streaming = new Set<string>();
    for (const [sessionId, slot] of liveRef.current.entries()) {
      // `slot.taskRef` is copied in at slot-creation time from whatever
      // history the envelope handler's closure had, which is empty for
      // any turn that starts before the first page loads. Resolve
      // against current messages too, or a task whose turn is visibly
      // streaming keeps its "waiting" card right beside the bubble.
      const ref = slot.taskRef ?? findLastForSession(messages, sessionId)?.taskRef;
      if (ref) streaming.add(ref);
    }
    return queuedTasks.filter((entry) => {
      if (streaming.has(entry.task.ref)) return false;
      // Its tracker already says it is waiting, and why.
      if (trackedRefs.has(entry.task.ref)) return false;
      const sid = entry.wait.sessionId;
      if (!sid) return true;
      if (liveRef.current.has(sid)) return false;
      return !messages.some((m) => m.sessionId === sid);
    });
  }, [queuedTasks, messages, liveStructureVersion, trackedRefs]);

  // Auto-scroll: snapshot whether the user is near the bottom *before*
  // every render, then if so, snap to the bottom *after*. If they were
  // scrolled up reading older history, leave them where they are.
  //
  // Re-anchor when EITHER the row count grew OR the scrollHeight grew.
  // The row-count check catches new messages; the scrollHeight check
  // catches streaming deltas — a long reply makes the live bubble
  // taller without changing the row count, and without this branch the
  // user gets unmoored from the bottom mid-stream and has to scroll
  // manually to follow along. Re-renders that don't grow either
  // dimension (config updates, mention chip refreshes, etc.) leave the
  // scroll position alone so we don't fight the user.
  //
  // Use `behavior: 'instant'` to override `.chat-timeline`'s CSS
  // `scroll-behavior: smooth`, which would otherwise animate every
  // delta-driven snap and feel sluggish on long replies.
  //
  // `lastRowCountRef` / `lastScrollHeightRef` are hoisted to the ref
  // block near the top of the component so the scope-change effect can
  // reset them too.
  //
  // A layout effect, so the snap lands before the frame is painted. As a
  // passive effect it ran after the first paint: opening a chat showed the
  // oldest loaded messages for a frame, then jumped to the newest. The
  // local-send alignment below is a passive effect, so it still runs after
  // this one and still wins.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const rowsGrew = rows.length > lastRowCountRef.current;
    const heightGrew = el.scrollHeight > lastScrollHeightRef.current;
    lastRowCountRef.current = rows.length;
    lastScrollHeightRef.current = el.scrollHeight;
    if (!rowsGrew && !heightGrew) return;
    // An empty conversation has nothing to follow, and its introduction reads
    // from the top: pinned, a phone opened on the meester's openers with the
    // greeting that explains them scrolled away.
    if (rows.length === 0) return;
    // A task that just finished lands its wrap-up. Pinned to the bottom, the
    // thread scrolled past the finished card to what followed it, then Home's
    // folder invitation (2026-10-11), so the card comes to the top. The
    // invitation itself now waits for a later visit (`hadWrapUpAtLoad`).
    const wrapUp = latestWrapUpKey(messages);
    const freshWrapUp =
      wrapUpSeenRef.current !== undefined && wrapUp !== null && wrapUp !== wrapUpSeenRef.current;
    wrapUpSeenRef.current = wrapUp;
    if (!pinnedToBottom) return;
    if (freshWrapUp && wrapUp) {
      const card = el.querySelector<HTMLElement>(`[data-msg-id="${cssAttrValue(wrapUp)}"]`);
      if (card) {
        const top =
          el.scrollTop + card.getBoundingClientRect().top - el.getBoundingClientRect().top;
        pinnedToBottomRef.current = false;
        setPinnedToBottom(false);
        el.scrollTo({ top: Math.max(0, top - 12), behavior: 'instant' as ScrollBehavior });
        return;
      }
    }
    // A conversation that fits reads from its top; the runway stays below it.
    const fits = conversationHeight(el) <= el.clientHeight;
    el.scrollTo({ top: fits ? 0 : el.scrollHeight, behavior: 'instant' as ScrollBehavior });
  }, [rows, pinnedToBottom, messages, conversationHeight]);

  // A timeline kept alive while hidden mounts its effects again when shown,
  // but `display: none` dropped its scroll offset and its rows did not grow,
  // so the snap above stays put. Pinned, it opens on its newest message again;
  // otherwise where the reader left it. Before paint: the first frame after a
  // reveal showed the oldest loaded messages, then jumped (a 0.3 layout shift
  // on the perf suite's 2,000-message project). On a first mount there are no
  // rows yet and nothing to restore.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on mount, which a reveal is.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || rowsRef.current.length === 0) return;
    // Pinned, always back to the newest message: hidden rows skip layout
    // (`content-visibility`), so the offset a reveal keeps no longer points at
    // the bottom (the perf suite found the transcript 7,700px short of it).
    if (pinnedToBottomRef.current) {
      const fits = conversationHeight(el) <= el.clientHeight;
      el.scrollTo({ top: fits ? 0 : el.scrollHeight, behavior: 'instant' as ScrollBehavior });
      lastScrollHeightRef.current = el.scrollHeight;
    } else if (el.scrollTop === 0 && lastScrollTopRef.current > 0) {
      el.scrollTo({ top: lastScrollTopRef.current, behavior: 'instant' as ScrollBehavior });
    }
  }, []);

  /**
   * Live item subscribers render independently of this component. Follow
   * their DOM growth without turning it into parent state, and combine
   * multiple session/terminal commits into one layout read per frame.
   */
  const scheduleLiveGrowthFollow = useCallback(() => {
    if (liveFollowRafRef.current !== null) return;
    liveFollowRafRef.current = requestAnimationFrame(() => {
      liveFollowRafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const nextHeight = el.scrollHeight;
      const heightGrew = nextHeight > lastScrollHeightRef.current;
      lastScrollHeightRef.current = nextHeight;
      if (!heightGrew || !pinnedToBottomRef.current) return;
      el.scrollTo({ top: nextHeight, behavior: 'instant' as ScrollBehavior });
    });
  }, []);

  /**
   * Keep up to a 300px tail below the timeline, but let live chat/indexing cards
   * consume that tail before they increase scrollHeight. The cards remain in
   * their normal chronological/thread positions; only the otherwise-empty
   * runway changes size. ResizeObserver follows streaming bubbles as their
   * text grows without routing token-frequency updates through this parent.
   * Reserve conversation space first, including the last completed reply and
   * its sticky context. A short viewport must not scroll that reply out of view
   * just to make room for artificial blank space after it.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: loading and the store structure versions are deliberate DOM re-measure triggers; their values are not read inside the effect.
  useLayoutEffect(() => {
    const timeline = scrollRef.current;
    const runway = responseRunwayRef.current;
    if (!timeline || !runway) return;

    const measure = () => {
      const timelineGap = Number.parseFloat(getComputedStyle(timeline).rowGap) || 0;
      let consumed = 0;
      const observed = new Set<HTMLElement>();
      const liveNodes = timeline.querySelectorAll<HTMLElement>(
        '[data-msg-id^="live:"], .terminal-group-streaming',
      );
      for (const node of liveNodes) {
        if (observed.has(node)) continue;
        observed.add(node);
        consumed += node.getBoundingClientRect().height;

        const rootlessThread = node.closest<HTMLElement>('.timeline-thread-rootless');
        const activityDivider = rootlessThread?.previousElementSibling;
        if (activityDivider?.classList.contains('timeline-session-divider-activity')) {
          consumed += activityDivider.getBoundingClientRect().height + timelineGap;
        }

        const replyColumn = node.closest<HTMLElement>('.timeline-thread-replies');
        const localGap = replyColumn
          ? Number.parseFloat(getComputedStyle(replyColumn).rowGap) || timelineGap
          : timelineGap;
        consumed += localGap;
      }
      const reserve = Math.min(
        TIMELINE_WORKING_RESERVE_PX,
        Math.max(
          0,
          timeline.clientHeight -
            Math.max(
              TIMELINE_MIN_CONVERSATION_HEIGHT_PX,
              (lastReply?.getBoundingClientRect().height ?? 0) + stickyHeightRef.current + 24,
            ),
        ),
      );
      const blockSize = `${Math.max(0, reserve - consumed)}px`;
      if (runway.style.blockSize !== blockSize) runway.style.blockSize = blockSize;
    };

    const lastReply = [
      ...timeline.querySelectorAll<HTMLElement>('[data-msg-id^="msg:"][data-msg-id$=":assistant"]'),
    ].at(-1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(timeline);
    if (lastReply) observer.observe(lastReply);
    for (const node of timeline.querySelectorAll<HTMLElement>(
      '[data-msg-id^="live:"], .terminal-group-streaming',
    )) {
      observer.observe(node);
    }
    return () => observer.disconnect();
  }, [loading, liveStructureVersion, terminalLiveStructureVersion, rows.length]);

  /**
   * Align a locally-submitted prompt after its row has rendered. The target
   * may be nested inside a threaded group, so derive its scroll position from
   * viewport rectangles rather than `offsetTop` (whose offset parent would be
   * the thread, not the timeline). The working runway rendered below makes
   * room for the first part of the response instead of pinning the prompt
   * against the composer's top edge.
   *
   * This effect follows the ordinary bottom-anchor effect so a local send wins
   * when both react to the same row insertion. It runs only once per accepted
   * submission; streaming deltas can then use normal pinned-follow behavior.
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !submissionAnchor || alignedSubmissionKey === submissionAnchor.key) return;

    let target: HTMLElement | null = null;
    if (submissionAnchor.kind === 'chat') {
      const submittedAt = Date.parse(submissionAnchor.at);
      const candidate = messages
        .filter(
          (message) =>
            message.sessionId === submissionAnchor.sessionId &&
            message.role === 'user' &&
            message.content === submissionAnchor.content,
        )
        .sort((a, b) => {
          const aDistance = Math.abs(Date.parse(a.at) - submittedAt);
          const bDistance = Math.abs(Date.parse(b.at) - submittedAt);
          return aDistance - bDistance;
        })[0];
      if (candidate) {
        const id = cssAttrValue(`msg:${candidate.sessionId}:${candidate.at}:${candidate.role}`);
        target = el.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
      }
    } else {
      const candidate = [...terminalEntries]
        .reverse()
        .find(
          (entry) =>
            entry.threadId === submissionAnchor.threadId &&
            entry.msgKind === 'command' &&
            (entry.content === submissionAnchor.input ||
              entry.resolvedFrom === submissionAnchor.input),
        );
      if (candidate) {
        const id = cssAttrValue(candidate.messageId);
        target = el.querySelector<HTMLElement>(`[data-terminal-message-id="${id}"]`);
      }
    }
    if (!target) return;

    const timelineRect = el.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const top = Math.max(0, el.scrollTop + targetRect.top - timelineRect.top - 12);
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    el.scrollTo({ top });
    setAlignedSubmissionKey(submissionAnchor.key);
  }, [messages, terminalEntries, submissionAnchor, alignedSubmissionKey]);

  /**
   * A recent-terminal chip restores both halves of the terminal window: the
   * parent switches the composer back to that persistent shell, while this
   * effect lands the timeline on the thread's newest visible row. Keep the
   * request pending until history has rendered so a click during the initial
   * snapshot load is not lost.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: terminalEntries retries a still-pending focus request after durable terminal rows render.
  useEffect(() => {
    if (!terminalFocusRequest) return;
    if (consumedTerminalFocusKeyRef.current === terminalFocusRequest.requestKey) return;
    const el = scrollRef.current;
    if (!el) return;
    const escaped = cssAttrValue(terminalFocusRequest.threadId);
    const rows = el.querySelectorAll<HTMLElement>(`[data-terminal-thread-id="${escaped}"]`);
    const target = rows[rows.length - 1];
    if (!target) return;
    consumedTerminalFocusKeyRef.current = terminalFocusRequest.requestKey;
    pinnedToBottomRef.current = false;
    setPinnedToBottom(false);
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' });
    target.classList.add('timeline-focus-flash');
    window.setTimeout(() => target.classList.remove('timeline-focus-flash'), FOCUS_FLASH_MS);
  }, [terminalFocusRequest, terminalEntries]);

  /**
   * Scroll to a session's failed-turn banner (falling back to that
   * session's last rendered bubble when the banner isn't in the DOM —
   * a cleared error, or a session whose rows haven't loaded yet) and
   * flash it. Returns false when there's nothing to land on, so the
   * caller can retry after the next batch of rows renders.
   *
   * Unpins the timeline first: without that, the very next streaming
   * delta or SSE row would yank the viewport back to the bottom and
   * undo the jump the user just asked for.
   *
   * `notifyParent` is off for callers that already moved the composer
   * themselves (the task-bar chips): re-notifying would hand the parent a
   * null task scope one tick after a task chip set it.
   */
  const focusSession = useCallback(
    (sessionId: string, opts?: { notifyParent?: boolean; messageIndex?: number }): boolean => {
      const el = scrollRef.current;
      if (!el) return false;
      const escaped = cssAttrValue(sessionId);
      const banner = el.querySelector<HTMLElement>(`[data-session-error="${escaped}"]`);
      const bubbles = el.querySelectorAll<HTMLElement>(`[data-session-id="${escaped}"]`);
      // A transcript-search hit carries the matched message's 1-based index:
      // land there instead of the session's last bubble. Resolved against the
      // loaded rows for this session (clamped), addressed by the same
      // data-msg-id the renderer stamps.
      let messageTarget: HTMLElement | null = null;
      if (opts?.messageIndex !== undefined) {
        const rows = messagesRef.current.filter((m) => m.sessionId === sessionId);
        const row = rows[Math.max(0, Math.min(opts.messageIndex - 1, rows.length - 1))];
        if (row) {
          messageTarget = el.querySelector<HTMLElement>(
            `[data-msg-id="${cssAttrValue(`msg:${row.sessionId}:${row.at}:${row.role}`)}"]`,
          );
        }
      }
      const target = messageTarget ?? banner ?? bubbles[bubbles.length - 1] ?? null;
      if (!target) return false;
      pinnedToBottomRef.current = false;
      setPinnedToBottom(false);
      // jsdom (and some webviews) don't implement scrollIntoView — the
      // flash + composer focus below still carry the interaction there.
      if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' });
      target.classList.add('timeline-focus-flash');
      window.setTimeout(() => target.classList.remove('timeline-focus-flash'), FOCUS_FLASH_MS);
      // Point the composer at the failed session too, so the user's next
      // message (or the banner's Retry action) resumes THAT conversation
      // rather than whichever one the roster happened to select.
      if (opts?.notifyParent !== false) {
        const owner = messagesRef.current.find((m) => m.sessionId === sessionId);
        if (owner) onFocusSession?.(sessionId, owner.gezelId, owner.projectId);
      }
      return true;
    },
    [onFocusSession],
  );

  /**
   * Pending focus request. The timeline loads asynchronously, so the target
   * row usually isn't in the DOM when the request arrives. If it isn't in the
   * first page, the focus effect below pages backward until the row appears.
   */
  const focusRequestRef = useRef<{
    sessionId: string;
    notifyParent: boolean;
    messageIndex?: number;
  } | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const requestFocusSession = useCallback(
    (sessionId: string, opts?: { notifyParent?: boolean; messageIndex?: number }) => {
      focusRequestRef.current = {
        sessionId,
        notifyParent: opts?.notifyParent !== false,
        ...(opts?.messageIndex !== undefined ? { messageIndex: opts.messageIndex } : {}),
      };
      setFocusNonce((n) => n + 1);
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: rows/focusNonce are retry triggers — a fresh render is when the target may finally exist.
  useEffect(() => {
    const req = focusRequestRef.current;
    if (!req) return;
    if (
      focusSession(req.sessionId, {
        notifyParent: req.notifyParent,
        ...(req.messageIndex !== undefined ? { messageIndex: req.messageIndex } : {}),
      })
    ) {
      focusRequestRef.current = null;
      return;
    }

    // A busy project can put hundreds of task/chat rows after the failed
    // turn. The sidebar indicator names the exact session, so do the same
    // work a user scrolling upward would do until that session's page is in
    // the DOM. Previously the request only retried the newest 100 rows and
    // silently expired, which made the indicator appear inert precisely in
    // projects with the most ambient task traffic.
    if (loading || paginatingRef.current) return;
    if (!hasMore || !oldestAt) {
      focusRequestRef.current = null;
      return;
    }

    paginatingRef.current = true;
    void (async () => {
      try {
        const res = await loadTimeline({ limit: PAGE_SIZE, before: oldestAt });
        // A newer click or a scope change supersedes this fetch. Don't prepend
        // its page into the newly-selected timeline.
        if (focusRequestRef.current !== req) return;
        setMessages((prev) => [...res.messages, ...prev]);
        setHasMore(res.hasMore);
        setOldestAt(res.nextCursor);
      } catch {
        if (focusRequestRef.current === req) focusRequestRef.current = null;
      } finally {
        paginatingRef.current = false;
        // State updates and the pagination ref can settle in either order;
        // this guarantees one more pass to focus the row or fetch the next
        // older page.
        setFocusNonce((n) => n + 1);
      }
    })();
  }, [rows, focusNonce, focusSession, loading, hasMore, oldestAt, loadTimeline]);

  // Live "jump to the failed turn" event — the already-open-project case.
  // Also drains the mailbox so the queued intent can't re-fire later.
  useEffect(() => {
    const onFocusError = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string; sessionId?: string }>).detail;
      if (!detail?.sessionId) return;
      // Only the timeline scoped to that project responds — the global
      // (Meester) timeline shouldn't jump around because a project row
      // was clicked in the sidebar.
      if (detail.projectId !== inflightProjectId) return;
      if (inflightProjectId) consumeFocusSessionError(inflightProjectId);
      requestFocusSession(detail.sessionId);
    };
    window.addEventListener('gezel:focus-session-error', onFocusError);
    return () => window.removeEventListener('gezel:focus-session-error', onFocusError);
  }, [inflightProjectId, requestFocusSession]);

  // Queued intent — the remount case (the sidebar indicator opened a
  // project whose timeline wasn't mounted yet to hear the live event).
  //
  // Only drop a pending request when the project genuinely changed: this
  // effect runs twice per mount under StrictMode, and clearing
  // unconditionally would throw away the request the first invocation
  // just took out of the (now-empty) mailbox.
  const focusScopeRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focusScopeRef.current !== inflightProjectId) {
      focusScopeRef.current = inflightProjectId;
      focusRequestRef.current = null;
    }
    if (!inflightProjectId) return;
    const intent = consumeFocusSessionError(inflightProjectId);
    if (intent) requestFocusSession(intent.sessionId);
  }, [inflightProjectId, requestFocusSession]);

  /**
   * A task-bar chip click: the parent points the composer at the thread,
   * and this lands the viewport on it. Routed through the retry-capable
   * request rather than scrolling inline, because a chip for a session
   * whose rows are still loading would otherwise silently do nothing.
   *
   * Must stay below the scope effect above — that one drops any pending
   * request when the project changes, and on the first pass its scope ref
   * is always "changed", so a request registered before it would be wiped
   * on mount.
   */
  useEffect(() => {
    if (!sessionFocusRequest) return;
    if (consumedSessionFocusKeyRef.current === sessionFocusRequest.requestKey) return;
    consumedSessionFocusKeyRef.current = sessionFocusRequest.requestKey;
    requestFocusSession(sessionFocusRequest.sessionId, {
      notifyParent: false,
      ...(sessionFocusRequest.messageIndex !== undefined
        ? { messageIndex: sessionFocusRequest.messageIndex }
        : {}),
    });
  }, [sessionFocusRequest, requestFocusSession]);

  /**
   * Find which message bubble is currently scrolled past the top of
   * the viewport and which user message in the same session is the
   * most recent one above the band — drives the sticky context
   * header. Measures top-level rows down to the one crossing the top
   * line and the bubbles inside it; rAF-throttled by the caller.
   * Returns `null` when nothing is occluding.
   */
  const recomputeStickyHeader = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setStickyHeader((prev) => (prev === null ? prev : null));
      return;
    }
    const containerRect = el.getBoundingClientRect();
    // Publish the timeline's scrollbar gutter for the sticky header's
    // CSS fallback. Once an occluding bubble is found below, its actual
    // rendered bounds replace that fallback so threaded and top-level
    // replies each align to their own column.
    const viewportEl = el.parentElement;
    const sbWidth = el.offsetWidth - el.clientWidth;
    // Measure the rendered sticky header (when visible) so the
    // bubble's "still in view" check can account for the band the
    // sticky is about to cover. Falls back to the cached value when
    // the sticky isn't currently mounted.
    const stickyEl = el.parentElement?.querySelector<HTMLElement>('.chat-sticky-header');
    if (stickyEl) {
      const h = stickyEl.getBoundingClientRect().height;
      if (h > 0) stickyHeightRef.current = h;
    }
    const stickyHeight = stickyHeightRef.current;
    // The sticky should appear once the bubble's TOP scrolls off
    // the top of the visible chat area, AND keep showing only while
    // there's still bubble content visible BELOW where the sticky
    // sits. Without the bottom band, the sticky lingered on screen
    // long after the underlying bubble had been fully covered by
    // the sticky itself — burying the last few visible lines under
    // a duplicate header.
    const topLine = containerRect.top;
    const bottomLine = containerRect.top + stickyHeight;

    let occludingAssistantId: string | null = null;
    let occludingNode: HTMLElement | null = null;
    let occludingSessionId: string | null = null;
    let occludingAssistantRect: DOMRect | null = null;
    let lastUserIdInSession: string | null = null;

    // Only a bubble crossing the top line can be occluded, and it lives in
    // the top-level row that crosses it. Rows sit in a single column, so
    // measure rows until the first one reaching below the line, then look
    // only inside it. Off-screen rows skip layout (content-visibility), and
    // reading a bubble inside one would force that row back into layout.
    let crossingRow: Element | null = null;
    for (const row of el.children) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= topLine) continue;
      if (rect.top < topLine) crossingRow = row;
      break;
    }
    const candidates: HTMLElement[] = [];
    if (crossingRow instanceof HTMLElement && crossingRow.dataset.msgId) {
      candidates.push(crossingRow);
    }
    if (crossingRow) {
      candidates.push(...crossingRow.querySelectorAll<HTMLElement>('[data-msg-id]'));
    }
    for (const node of candidates) {
      const msgId = node.dataset.msgId;
      const sessionId = node.dataset.sessionId;
      if (!msgId) continue;
      const rect = node.getBoundingClientRect();
      // Hide the sticky once the bubble's bottom has scrolled past
      // the band the sticky itself occupies — anything closer to
      // `topLine` would already be hidden under the sticky, so
      // continuing to show it just buries the last visible content.
      const occluding = rect.top < topLine && rect.bottom > bottomLine;
      const isAssistantLike =
        node.classList.contains('msg-assistant') || node.classList.contains('msg-from-gezel');
      if (occluding && isAssistantLike) {
        occludingAssistantId = msgId;
        occludingNode = node;
        occludingSessionId = sessionId ?? null;
        occludingAssistantRect = rect;
      }
    }

    // The sticky lives outside the scrolling timeline, so CSS alone
    // cannot tell whether the active bubble is in the indented reply
    // column (with a thread rail) or at the timeline root. Mirror the
    // detected bubble's exact border-box instead of guessing from a
    // global indent. This also avoids fractional-pixel drift at the
    // right edge when the 92% max-width resolves differently.
    const viewportRect = occludingAssistantRect ? viewportEl?.getBoundingClientRect() : null;

    // Second pass: the most recent user message in the same session above
    // the OCCLUDING ASSISTANT. Anchoring against the assistant (rather than
    // a fixed band) picks the user turn that directly precedes this reply,
    // even if a later user message is also above the old band line (e.g. an
    // `[Answer to: …]` synthetic reply from the question panel). In a single
    // column, "above" is "earlier in document order", so this pass reads no
    // geometry and never lays out a skipped row.
    if (occludingNode && occludingSessionId) {
      for (const node of el.querySelectorAll<HTMLElement>('[data-msg-id]')) {
        if (node === occludingNode) break;
        const msgId = node.dataset.msgId;
        if (!msgId || node.dataset.sessionId !== occludingSessionId) continue;
        if (node.classList.contains('msg-user')) lastUserIdInSession = msgId;
      }
    }

    // Finish geometry reads before changing inherited CSS variables. Writing
    // between the two passes forces a second layout of the whole transcript.
    if (viewportEl) {
      const set = (name: string, value: string) => {
        if (viewportEl.style.getPropertyValue(name) !== value)
          viewportEl.style.setProperty(name, value);
      };
      set('--chat-timeline-sb-width', `${sbWidth}px`);
      if (occludingAssistantRect && viewportRect) {
        set('--chat-sticky-left', `${occludingAssistantRect.left - viewportRect.left}px`);
        set('--chat-sticky-width', `${occludingAssistantRect.width}px`);
      }
    }
    const next =
      occludingAssistantId && lastUserIdInSession
        ? { userMessageId: lastUserIdInSession, assistantMessageId: occludingAssistantId }
        : null;
    setStickyHeader((prev) => {
      if (prev === next) return prev;
      if (
        prev &&
        next &&
        prev.userMessageId === next.userMessageId &&
        prev.assistantMessageId === next.assistantMessageId
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const scheduleStickyRecompute = useCallback(() => {
    if (stickyRecomputeRafRef.current !== null) return;
    stickyRecomputeRafRef.current = requestAnimationFrame(() => {
      stickyRecomputeRafRef.current = null;
      recomputeStickyHeader();
    });
  }, [recomputeStickyHeader]);

  // Recompute the sticky header whenever the rendered rows change
  // (new bubbles, scope swap, etc.). The post-render layout might
  // have shifted what's at the top of the viewport even without
  // a scroll event.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rows change is the trigger — body doesn't read rows but their presence marks "layout may have shifted".
  useEffect(() => {
    scheduleStickyRecompute();
  }, [rows, scheduleStickyRecompute]);

  // Keep the measured sticky bounds current when the chat column
  // changes width (window resize, sidebar drag, or rail toggle) even
  // if the user has not generated a scroll event.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(scheduleStickyRecompute);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scheduleStickyRecompute]);

  // Drop the rAF on unmount so we don't leave a callback running
  // after the component is gone.
  useEffect(() => {
    return () => {
      if (stickyRecomputeRafRef.current !== null) {
        cancelAnimationFrame(stickyRecomputeRafRef.current);
        stickyRecomputeRafRef.current = null;
      }
      if (liveFollowRafRef.current !== null) {
        cancelAnimationFrame(liveFollowRafRef.current);
        liveFollowRafRef.current = null;
      }
      if (scrollbarIdleTimerRef.current !== null) {
        window.clearTimeout(scrollbarIdleTimerRef.current);
        scrollbarIdleTimerRef.current = null;
      }
    };
  }, []);

  const onScroll = useCallback(() => {
    scheduleStickyRecompute();
    const el = scrollRef.current;
    if (!el) return;
    const scrollHeight = el.scrollHeight;
    const scrollTop = el.scrollTop;
    const clientHeight = el.clientHeight;
    // A hidden timeline reports zero height and offset; keep where it was.
    if (clientHeight > 0) lastScrollTopRef.current = scrollTop;
    el.classList.add('chat-timeline-scrolling');
    if (scrollbarIdleTimerRef.current !== null) {
      window.clearTimeout(scrollbarIdleTimerRef.current);
    }
    scrollbarIdleTimerRef.current = window.setTimeout(() => {
      scrollRef.current?.classList.remove('chat-timeline-scrolling');
      scrollbarIdleTimerRef.current = null;
    }, SCROLLBAR_IDLE_MS);
    const distFromBottom =
      Math.min(scrollHeight, conversationHeight(el)) - (scrollTop + clientHeight);
    const nearBottom = distFromBottom <= SCROLL_NEAR_BOTTOM_PX;
    pinnedToBottomRef.current = nearBottom;
    // Only flip state when it actually changes — otherwise every
    // scroll event while sitting at the bottom would schedule a
    // no-op re-render, adding noise to the React profiler and
    // defeating the point of memoized children.
    setPinnedToBottom((prev) => (prev === nearBottom ? prev : nearBottom));

    // Pagination upward: when the user nears the top, fetch an older
    // slice and prepend it. Preserve scroll position by snapshotting
    // scrollHeight before the insert.
    if (
      scrollTop <= SCROLL_NEAR_TOP_PX &&
      hasMore &&
      !loading &&
      !paginatingRef.current &&
      oldestAt
    ) {
      paginatingRef.current = true;
      const prevHeight = scrollHeight;
      const prevTop = scrollTop;
      void (async () => {
        try {
          const res = await loadTimeline({ limit: PAGE_SIZE, before: oldestAt });
          setMessages((prev) => [...res.messages, ...prev]);
          setHasMore(res.hasMore);
          setOldestAt(res.nextCursor);
          // After the next paint, restore scroll position. Use an
          // instant scroll — the CSS `scroll-behavior: smooth` on
          // `.chat-timeline` would otherwise animate the correction,
          // which reads as a reverse scroll glitch right after
          // appending older messages at the top.
          requestAnimationFrame(() => {
            const el2 = scrollRef.current;
            if (el2)
              el2.scrollTo({
                top: el2.scrollHeight - prevHeight + prevTop,
                behavior: 'instant' as ScrollBehavior,
              });
            paginatingRef.current = false;
            if (focusRequestRef.current) setFocusNonce((n) => n + 1);
          });
        } catch {
          paginatingRef.current = false;
          if (focusRequestRef.current) setFocusNonce((n) => n + 1);
        }
      })();
    }
  }, [hasMore, loading, oldestAt, loadTimeline, scheduleStickyRecompute, conversationHeight]);

  // Explicit toggle from the floating pin button. When the user turns
  // pinning back on, snap to the bottom right away — otherwise they'd
  // have to scroll there themselves and the next auto-scroll would
  // feel random. Turning pinning off is a no-op; we just stop
  // following.
  const togglePinned = useCallback(() => {
    setPinnedToBottom((prev) => {
      const next = !prev;
      pinnedToBottomRef.current = next;
      if (next) {
        const el = scrollRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' as ScrollBehavior });
      }
      return next;
    });
  }, []);

  // Resolve the sticky-header payload BEFORE the early returns
  // below — React requires hook calls to fire in the same order on
  // every render. `stickyHeader` carries just the ids; we look up
  // the actual user message + assistant identity here. A live sticky header
  // subscribes to its own session below, so token fragments never invalidate
  // this parent or trigger another all-node sticky measurement.
  // biome-ignore lint/correctness/useExhaustiveDependencies: liveStructureVersion deliberately retires sticky identities when a live slot is removed.
  const stickyPayload = useMemo(() => {
    if (!stickyHeader) return null;
    const userMsg = messages.find(
      (m) => `msg:${m.sessionId}:${m.at}:${m.role}` === stickyHeader.userMessageId,
    );
    if (!userMsg || (!debugMode && (userMsg.hidden || userMsg.origin === 'system'))) return null;
    let assistantInfo:
      | { kind: 'live'; sessionId: string }
      | { kind: 'message'; msg: TimelineMessage }
      | null = null;
    if (stickyHeader.assistantMessageId.startsWith('live:')) {
      const sid = stickyHeader.assistantMessageId.slice('live:'.length);
      if (liveRef.current.has(sid)) assistantInfo = { kind: 'live', sessionId: sid };
    } else {
      const msg = messages.find(
        (m) => `msg:${m.sessionId}:${m.at}:${m.role}` === stickyHeader.assistantMessageId,
      );
      if (msg) assistantInfo = { kind: 'message', msg };
    }
    if (!assistantInfo) return null;
    return { userMsg, assistantInfo };
  }, [stickyHeader, messages, liveStructureVersion, debugMode]);

  // Built once and rendered from both the empty branch and the main
  // one: a project whose only activity is a queued task has no rows at
  // all, and that is exactly the case the card exists for.
  const shownQueuedTasks = queuedTaskCards.slice(0, MAX_QUEUED_TASK_CARDS);
  const hiddenQueuedTasks = queuedTaskCards.length - shownQueuedTasks.length;
  const renderQueuedTasks = (entries: QueuedTaskEntry[], withOverflow: boolean) => [
    ...entries.map((entry) => (
      <QueuedTaskBubble
        key={`queued-task:${entry.task.ref}`}
        task={entry.task}
        wait={entry.wait}
        gezel={gezels.get(entry.wait.gezelId)}
        debugMode={debugMode}
        onTaskReference={(ref) =>
          window.dispatchEvent(new CustomEvent('gezel:open-tab', { detail: { kind: 'task', ref } }))
        }
      />
    )),
    // A fanout host can enqueue a shard per batch. Naming the remainder
    // keeps the cap from reading as "that's all of it".
    ...(withOverflow && hiddenQueuedTasks > 0
      ? [
          <p key="queued-task-overflow" className="msg-queued-task-overflow muted small">
            + {hiddenQueuedTasks} more task{hiddenQueuedTasks === 1 ? '' : 's'} waiting in the
            queue.
          </p>,
        ]
      : []),
  ];

  const setSessionAction = (sessionId: string, state: FailedTurnActionState | null) => {
    setSessionErrorActions((prev) => {
      const next = new Map(prev);
      if (state) next.set(sessionId, state);
      else next.delete(sessionId);
      return next;
    });
  };

  const failedTurnActions = (
    sessionId: string,
    errorMessage: string,
    errorDetail: ChatTurnErrorDetail | undefined,
    projectId: string | null,
    reportSurface: 'session-error' | 'chat-turn',
  ) =>
    renderFailedTurnActions({
      sessionId,
      errorMessage,
      errorDetail,
      projectId,
      reportSurface,
      action: sessionErrorActions.get(sessionId),
      setSessionAction,
    });

  if (loading && messages.length === 0) {
    return <div className="chat-timeline chat-timeline-loading" aria-busy="true" />;
  }

  if (error) {
    return (
      <div className="chat-timeline chat-timeline-error">
        <p className="error">{error}</p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="chat-timeline" ref={scrollRef} data-testid="chat-timeline">
        {emptyContent ??
          (emptyPlaceholder ? <p className="placeholder">{emptyPlaceholder}</p> : null)}
        {renderQueuedTasks(shownQueuedTasks, true)}
      </div>
    );
  }

  // Render: walk the threaded item list. Each chat item is a
  // turn-rooted thread — trigger message on top, replies railed
  // underneath — and a session divider fires whenever the thread's
  // sessionId differs from the previous chat thread's.
  //
  // At each session boundary, if the PREVIOUS session's last turn
  // errored (persisted on the session record) AND there's no live
  // streaming slot for it now, emit a "last turn failed" banner.
  // Same check after the last item in the list. This gives a user who
  // navigated away during a failing turn a visible breadcrumb on
  // return, instead of just their own message with nothing below.
  let prevSessionId: string | null = null;
  let prevSessionError: string | null = null;
  let prevSessionErrorDetail: ChatTurnErrorDetail | undefined;
  let prevSessionProjectId: string | null = null;
  // Sessions we've already rendered a divider for in this view. When
  // another session's threads land between two turns of the same
  // session (common on GlobalTimeline: user A asks Florian a question,
  // gezel B does background work in parallel, the answer-followup turn
  // appears below B's thread), the re-entrance to session A used to
  // render as "new conversation with Florian · started 2m ago" — same
  // wording as a fresh session, suggesting to the user that their
  // answer landed in a separate conversation when it actually didn't.
  // The dedicated "continuing" marker tells the user this is the same
  // session they were in.
  const seenSessionIds = new Set<string>();
  // Last terminal entry seen per thread, used to split terminal
  // sessions on >TERMINAL_SESSION_GAP_MS gaps. Tracked per-thread
  // (not globally) so commands in folder A don't reset the gap
  // clock for folder B and vice versa.
  const prevTerminalByThread = new Map<string, TerminalTimelineEntry>();
  // Mid-turn questions (npm-install, command, tool-permission,
  // image-generation approvals) are created BEFORE the assistant
  // message commits — there's nothing in the persisted timeline to
  // stamp `pendingQuestionId` on yet. While the turn is still in
  // flight, surface the question on the live `StreamingBubble` so
  // the user can answer in chat instead of reaching for the dropdown.
  // After the turn commits, end-of-turn stamping (in ChatManager)
  // attaches the question id to the now-persisted assistant message
  // and the regular `MessageBubble` slot takes over rendering.
  //
  // Build a per-session lookup once. Skip ids already claimed by a
  // persisted message; the remainder either belongs to a legacy unlinked
  // ask turn or, when still unanswered, to the live streaming bubble.
  const claimedQuestionIds = new Set<string>();
  for (const m of messages) {
    if (m.pendingQuestionId) claimedQuestionIds.add(m.pendingQuestionId);
  }
  const unclaimedQuestionsBySession = new Map<string, Question>();
  for (const q of questionsById.values()) {
    if (claimedQuestionIds.has(q.id)) continue;
    // A "your work is ready" card names the wrap-up's thread only so Updates
    // can open it; the wrap-up message already says it in the thread.
    if (q.intent?.kind === 'task-finished') continue;
    const existing = unclaimedQuestionsBySession.get(q.sessionId);
    if (!existing || q.createdAt > existing.createdAt) {
      unclaimedQuestionsBySession.set(q.sessionId, q);
    }
  }
  // Backward-compatible correlation for turns written before the service
  // could stamp a first-turn question at commit time. The tool call itself
  // is durable evidence of which assistant message asked; attach the newest
  // unclaimed question for that session to its newest successful ask call.
  // Questions with no persisted asking turn still belong on the live bubble.
  const fallbackAskMessageBySession = new Map<string, { key: string; at: string }>();
  for (const m of messages) {
    if (m.role !== 'assistant' || m.pendingQuestionId || !messageAskedUserQuestion(m)) {
      continue;
    }
    const key = `${m.sessionId}\u0000${m.at}\u0000${m.role}`;
    const existing = fallbackAskMessageBySession.get(m.sessionId);
    if (!existing || m.at > existing.at)
      fallbackAskMessageBySession.set(m.sessionId, { key, at: m.at });
  }
  const fallbackQuestionsByMessage = new Map<string, Question>();
  const liveQuestionsBySession = new Map<string, Question>();
  for (const [sessionId, question] of unclaimedQuestionsBySession) {
    const askingMessage = fallbackAskMessageBySession.get(sessionId);
    if (askingMessage) fallbackQuestionsByMessage.set(askingMessage.key, question);
    else if (!question.answer) liveQuestionsBySession.set(sessionId, question);
  }
  // A folded worker waiting on the person must not wait behind a closed
  // "working notes" line: the fold opens on its question.
  const openQuestionSessions = new Set<string>();
  for (const q of questionsById.values()) {
    if (!q.answer && !isReadyQuestion(q)) openQuestionSessions.add(q.sessionId);
  }
  // One craftbook card per task, and none for tracked work; debug mode shows every card.
  const inFoldedSession = (sid: string) => foldNested && (sessionDepthById.get(sid) ?? 0) > 0;
  const cardHiding = debugMode
    ? null
    : timelineCardHiding(
        messages.filter((m) => !inFoldedSession(m.sessionId)),
        trackedRefs,
      );
  const hiddenCards = cardHiding?.hiddenCards ?? null;
  const liveOwnedRefs = cardHiding?.liveOwnedRefs ?? null;
  const els: React.ReactNode[] = [];
  // The open Working notes fold, collecting the nested sessions under the
  // turn that launched them (see foldWorkingNotes).
  let fold: {
    key: string;
    nodes: React.ReactNode[];
    sessions: string[];
    names: string[];
    /** The tracked request's lead, who speaks for the crew in the fold's title. */
    lead?: string;
    error?: string;
    /** Its request finished, or is still going: a failed turn inside was retried. */
    workWentOn?: boolean;
  } | null = null;
  let foldLead: string | undefined;
  // A worker's failed turn that the runtime retried left "stopped before
  // finishing" under a Ready card. The tracker says how the request stands;
  // the fold says stopped only when the request did.
  let foldWorkWentOn = false;
  const flushFold = () => {
    if (!fold) return;
    const done = fold;
    fold = null;
    els.push(
      <WorkingNotes
        key={done.key}
        names={done.lead ? [done.lead] : done.names}
        live={done.sessions.some((sid) => liveRef.current.has(sid))}
        needsYou={done.sessions.some((sid) => openQuestionSessions.has(sid))}
        {...(done.error && !done.workWentOn ? { error: done.error } : {})}
      >
        {done.nodes}
      </WorkingNotes>,
    );
  };
  // Receipts sit at the moment their hold began, like any other event in
  // the log, and only between top-level items so they never split a thread
  // or a subthread tree. Rendered after every thread instead, a card from
  // this morning sat between a live reply and the composer all day.
  const pendingQueued = [...shownQueuedTasks];
  const emitQueuedBefore = (atMs: number) => {
    let n = 0;
    while (n < pendingQueued.length && Date.parse(pendingQueued[n]!.wait.since) < atMs) n++;
    if (n === 0) return;
    const placed = pendingQueued.splice(0, n);
    els.push(...renderQueuedTasks(placed, pendingQueued.length === 0));
  };
  const emitSessionErrorBanner = (
    sid: string,
    error: string,
    errorDetail: ChatTurnErrorDetail | undefined,
    projectId: string | null,
  ) => {
    const inFold = fold?.sessions.includes(sid) === true;
    if (inFold && fold) fold.error = humanizeChatError(error);
    (inFold && fold ? fold.nodes : els).push(
      <div
        key={`session-error:${sid}`}
        className="timeline-session-error-banner"
        // Scroll target for the sidebar's failed-turn indicator — see
        // `focusSession` above.
        data-session-error={sid}
        role="alert"
      >
        <div className="timeline-session-error-body">
          <span aria-hidden="true">{errorDetail?.code === 'app-interrupted' ? 'Ⅱ' : '✗'}</span>
          <span>
            <strong>
              {errorDetail?.code === 'app-interrupted' ? 'Reply paused.' : 'Last turn failed.'}
            </strong>{' '}
            {humanizeChatError(error)}
          </span>
        </div>
        {failedTurnActions(sid, error, errorDetail, projectId, 'session-error')}
      </div>,
    );
  };
  /**
   * Render one persisted chat message as a bubble. Shared by thread
   * roots and replies — `opts` carries the thread-position concerns
   * (suppressed repeat-author header, late-reply timestamp, recovered
   * empty-intermediate) so the prop plumbing below stays in one place.
   */
  const renderMessageBubble = (
    m: TimelineMessage,
    opts?: {
      suppressHeader?: boolean;
      timestampLabel?: string;
      recoveredInNextTurn?: boolean;
    },
  ): React.ReactNode => {
    const gezel = gezels.get(m.gezelId);
    // Only surface the project context when (a) we're on a
    // cross-project surface (Meester / global timeline) AND (b) the
    // project isn't the implicit `default` bucket — calling out
    // "in Default" everywhere would just be noise.
    const project =
      showProjectName && m.projectId !== 'default' ? projects.get(m.projectId) : undefined;
    // Inter-gezel handoff bubbles take their font from the *sender* so the
    // "Yusuf → Leo" bubble still reads in Yusuf's voice when it lands in
    // Leo's session. Plain assistant bubbles use the session owner's font.
    const fontSourceId = m.from ? m.from.gezelId : m.gezelId;
    const fontSourceFont = gezels.get(fontSourceId)?.font;
    const fontFamily = resolveGezelFontFamily(fontSourceFont);
    const fontScale = resolveGezelFontScale(fontSourceFont);
    // Resolved once: the legacy widening allocates, and a fresh array per
    // render would defeat the bubble's linkify memo.
    const files = referencedFilesOf(m);
    const explicitQuestion = m.pendingQuestionId
      ? questionsById.get(m.pendingQuestionId)
      : undefined;
    const attachedQuestion =
      explicitQuestion ??
      fallbackQuestionsByMessage.get(`${m.sessionId}\u0000${m.at}\u0000${m.role}`);
    // A turn that failed before it began is told on its session's "Last turn
    // failed" card, and its salvage bubble carried the same sentence word for
    // word. While that card shows, the bubble keeps only its placeholder line;
    // once acknowledged, the bubble is where the reason stays readable.
    const live = liveRef.current.get(m.sessionId);
    const shownElsewhere = live
      ? live.error !== undefined
        ? turnFailureShownElsewhere(m, { liveError: live.error, cardAcknowledged: false })
        : null
      : turnFailureShownElsewhere(m, {
          cardAcknowledged: acknowledgedErrorProjects.has(m.projectId),
        });
    if (shownElsewhere === 'live') return null;
    // A crew member joining tracked work is under the tracker's "Who's helping?".
    if (isAbsorbedCrewIntro(m, trackedRefs)) return null;
    const bubbleWarnings = shownElsewhere === 'card' ? undefined : m.warnings;
    const openFile = canOpenFiles ? fileOpenerFor(m.projectId) : undefined;
    return (
      <MessageBubble
        key={`msg:${m.sessionId}:${m.at}:${m.role}`}
        dataMsgId={`msg:${m.sessionId}:${m.at}:${m.role}`}
        dataSessionId={m.sessionId}
        debugMode={debugMode}
        {...(hiddenCards && hiddenCards.size > 0 ? { hiddenCards } : {})}
        sessionId={m.sessionId}
        messageAt={m.at}
        role={m.role}
        content={m.content}
        authorLabel={
          gezel
            ? displayName(
                { name: gezel.name, roleBasedName: gezel.roleBasedName },
                roleBasedNameOnlyMode,
              )
            : 'Gezel'
        }
        authorIcon={gezel?.icon ?? null}
        {...(gezel?.poppetje ? { authorPoppetje: gezel.poppetje } : {})}
        {...(gezel?.iconOverride ? { authorIconOverride: true } : {})}
        authorTooltip={tooltipForGezel(m.gezelId)}
        {...(() => {
          const drift = driftLabelFor(m.sessionProviderName, m.sessionModel);
          return drift ? { driftLabel: drift } : {};
        })()}
        {...(!roleBasedNameOnlyMode && gezel?.role ? { authorRole: gezel.role } : {})}
        {...(speaksAsMainCrewMember(projects.get(m.projectId), m.gezelId, gezel?.role)
          ? { authorMainCrewMember: true }
          : {})}
        {...(m.from ? { from: m.from } : {})}
        {...(m.from && m.relayedImages ? { relayedImages: m.relayedImages } : {})}
        {...(m.nudge ? { nudge: true } : {})}
        {...(m.origin === 'system' ? { origin: 'system' as const } : {})}
        receiverLabel={
          gezel
            ? displayName(
                { name: gezel.name, roleBasedName: gezel.roleBasedName },
                roleBasedNameOnlyMode,
              )
            : 'Gezel'
        }
        {...(fontFamily ? { fontFamily } : {})}
        {...(fontScale !== 1 ? { fontScale } : {})}
        {...(project ? { projectLabel: project.name } : {})}
        projectId={m.projectId}
        mediaProvider={getReadonlyGezelMediaProvider(m.projectId, m.sessionId)}
        {...(files.length > 0 ? { referencedFiles: files } : {})}
        {...(m.deliverable && !isTrackedWrapUp(m, trackedRefs)
          ? { deliverable: m.deliverable }
          : {})}
        {...(m.retrieval && m.retrieval.hits.length > 0 ? { retrieval: m.retrieval } : {})}
        {...(m.inclusions && m.inclusions.length > 0 ? { inclusions: m.inclusions } : {})}
        {...(m.grounding ? { grounding: m.grounding } : {})}
        {...(m.referencedTasks ? { referencedTasks: m.referencedTasks } : {})}
        {...(m.toolCalls && m.toolCalls.length > 0 ? { toolCalls: m.toolCalls } : {})}
        {...(onOpenReference ? { onOpenReference: openReference } : {})}
        {...(m.reasoning ? { reasoning: m.reasoning } : {})}
        {...(m.reasoningDurationMs !== undefined
          ? { reasoningDurationMs: m.reasoningDurationMs }
          : {})}
        {...(m.attemptedToolCalls && m.attemptedToolCalls.length > 0
          ? { attemptedToolCalls: m.attemptedToolCalls }
          : {})}
        {...(opts?.recoveredInNextTurn ? { recoveredInNextTurn: true } : {})}
        {...(opts?.suppressHeader ? { suppressHeader: true } : {})}
        {...(opts?.timestampLabel ? { timestampLabel: opts.timestampLabel } : {})}
        {...(m.intents && m.intents.length > 0 ? { intents: m.intents } : {})}
        {...(bubbleWarnings && bubbleWarnings.length > 0 ? { warnings: bubbleWarnings } : {})}
        {...(m.synthetic ? { synthetic: m.synthetic } : {})}
        {...(m.contextCompaction ? { contextCompaction: m.contextCompaction } : {})}
        {...(m.crewIntroduction
          ? { crewIntroduction: m.crewIntroduction, crewGezels: gezels }
          : {})}
        {...(() => {
          const maker = m.makerGezelId ? gezels.get(m.makerGezelId) : undefined;
          return maker
            ? {
                makerGezel: {
                  id: maker.id,
                  name: displayName(
                    { name: maker.name, roleBasedName: maker.roleBasedName },
                    roleBasedNameOnlyMode,
                  ),
                  icon: maker.icon ?? null,
                  poppetje: maker.poppetje ?? null,
                  iconOverride: maker.iconOverride === true,
                },
              }
            : {};
        })()}
        deliverableProject={
          m.deliverable ? projects.get(m.deliverable.projectId ?? m.projectId) : undefined
        }
        {...(attachedQuestion
          ? {
              question: attachedQuestion,
              onQuestionAnswered: questionAnswered,
            }
          : {})}
        {...(openFile ? { onFileReference: openFile } : {})}
        onTaskReference={openTaskTab}
        onFocusTask={focusTask}
      />
    );
  };
  /**
   * Render a session's in-flight turn: the streaming bubble plus any
   * ghost bubbles for messages queued behind it. Returned as a list so
   * the thread loop can splice them into the reply column in place.
   */
  const renderStreamingRows = (sessionId: string, slot: LiveSlot): React.ReactNode[] => {
    const nodes: React.ReactNode[] = [];
    const gezel = gezels.get(slot.gezelId);
    const fontFamily = resolveGezelFontFamily(gezel?.font);
    const fontScale = resolveGezelFontScale(gezel?.font);
    nodes.push(
      <StreamingBubble
        key={`live:${sessionId}`}
        dataMsgId={`live:${sessionId}`}
        dataSessionId={sessionId}
        authorLabel={
          gezel
            ? displayName(
                { name: gezel.name, roleBasedName: gezel.roleBasedName },
                roleBasedNameOnlyMode,
              )
            : 'Gezel'
        }
        authorIcon={gezel?.icon ?? null}
        {...(gezel?.poppetje ? { authorPoppetje: gezel.poppetje } : {})}
        {...(gezel?.iconOverride ? { authorIconOverride: true } : {})}
        authorTooltip={tooltipForGezel(slot.gezelId)}
        {...(() => {
          if (!slot.sessionProviderName) return {};
          const drift = driftLabelFor(slot.sessionProviderName, slot.sessionModel);
          return drift ? { driftLabel: drift } : {};
        })()}
        {...(!roleBasedNameOnlyMode && gezel?.role ? { authorRole: gezel.role } : {})}
        {...(speaksAsMainCrewMember(projects.get(slot.projectId), slot.gezelId, gezel?.role)
          ? { authorMainCrewMember: true }
          : {})}
        segments={slot.segments}
        {...(onOpenReference ? { onOpenReference: openReference } : {})}
        onFocusTask={focusTask}
        startedAt={slot.startedAt}
        lastActivityAt={slot.lastActivityAt}
        hasProgress={slot.hasProgress}
        {...(providerForGezel(slot.gezelId) === 'ollama'
          ? { onProbeOllama: () => api.ollamaProbe() }
          : {})}
        {...(providerForGezel(slot.gezelId) === 'ollama'
          ? { localEngine: 'ollama' as const }
          : providerForGezel(slot.gezelId) === 'llama-cpp'
            ? { localEngine: 'llama-cpp' as const }
            : providerForGezel(slot.gezelId) === 'ds4'
              ? { localEngine: 'ds4' as const }
              : {})}
        {...(slot.sessionSource || sessionId.startsWith('one-shot:')
          ? {}
          : {
              onCancel: async () => {
                try {
                  await api.cancelChatSessionTurn(sessionId);
                } catch (err) {
                  console.warn('[timeline] failed to cancel turn:', err);
                }
              },
              onReEngage: async () => {
                // Cancel first: a wedged turn holds the session lock, so a
                // nudge sent while it runs would queue behind it forever.
                try {
                  await api.cancelChatSessionTurn(sessionId);
                } catch (err) {
                  console.warn('[timeline] re-engage: cancel failed:', err);
                }
                try {
                  await api.sendToChatSession(sessionId, {
                    message: 'Please continue where you left off and finish the work you started.',
                  });
                } catch (err) {
                  console.warn('[timeline] re-engage: send failed:', err);
                }
              },
            })}
        {...(fontFamily ? { fontFamily } : {})}
        {...(fontScale !== 1 ? { fontScale } : {})}
        {...(slot.error ? { error: slot.error } : {})}
        {...(slot.errorDetail ? { errorDetail: slot.errorDetail } : {})}
        {...(slot.error
          ? {
              errorActions: failedTurnActions(
                sessionId,
                slot.error,
                slot.errorDetail,
                slot.projectId,
                'chat-turn',
              ),
            }
          : {})}
        {...(slot.queueAhead !== undefined ? { queueAhead: slot.queueAhead } : {})}
        {...(slot.queuedAt !== undefined ? { queuedAt: slot.queuedAt } : {})}
        {...(slot.wirePulseCount && slot.wirePulseCount > 0
          ? { wirePulseCount: slot.wirePulseCount }
          : {})}
        {...(liveStatusLabel(slot) ? { thinkingLabel: liveStatusLabel(slot) } : {})}
        {...(slot.thinkingProgress !== undefined
          ? { thinkingProgress: slot.thinkingProgress }
          : {})}
        {...(slot.thinkingDetail ? { thinkingDetail: slot.thinkingDetail } : {})}
        {...(slot.liveToolArgs ? { liveToolArgs: slot.liveToolArgs } : {})}
        {...(slot.gpuSwapTask ? { gpuSwapTask: slot.gpuSwapTask } : {})}
        {...(slot.gpuSwapDetail ? { gpuSwapDetail: slot.gpuSwapDetail } : {})}
        {...(slot.gpuSwapPrompt ? { gpuSwapPrompt: slot.gpuSwapPrompt } : {})}
        {...(slot.gpuSwapProgress !== undefined ? { gpuSwapProgress: slot.gpuSwapProgress } : {})}
        {...(slot.gpuSwapStep !== undefined ? { gpuSwapStep: slot.gpuSwapStep } : {})}
        {...(slot.gpuSwapTotalSteps !== undefined
          ? { gpuSwapTotalSteps: slot.gpuSwapTotalSteps }
          : {})}
        {...(slot.gpuSwapSecondsPerStep !== undefined
          ? { gpuSwapSecondsPerStep: slot.gpuSwapSecondsPerStep }
          : {})}
        {...(slot.awaitingGezelName ? { awaitingGezelName: slot.awaitingGezelName } : {})}
        {...(slot.warnings && slot.warnings.length > 0 ? { warnings: slot.warnings } : {})}
        {...(liveQuestionsBySession.get(sessionId)
          ? {
              question: liveQuestionsBySession.get(sessionId)!,
              onQuestionAnswered: (q: Question) =>
                setQuestionsById((prev) => {
                  const next = new Map(prev);
                  next.set(q.id, q);
                  return next;
                }),
            }
          : {})}
        debugMode={debugMode}
        {...(() => {
          if (!liveOwnedRefs || inFoldedSession(sessionId)) return {};
          const tools = slot.segments.flatMap((seg) => (seg.kind === 'tool' ? [seg.tool] : []));
          const liveHidden = liveCardsToHide(tools, liveOwnedRefs);
          return liveHidden.size > 0 ? { hiddenCards: liveHidden } : {};
        })()}
        {...(quietSessions.has(sessionId) ? { suppressSilenceBanner: true } : {})}
        sessionId={sessionId}
      />,
    );
    // Render any per-session queued messages as ghost bubbles
    // directly under this session's streaming bubble. They
    // dissolve into real user_message bubbles when the drain
    // fires (see the `queue_removed` handler in handleEnvelope).
    const queued = queuedRef.current.get(sessionId);
    if (queued && queued.length > 0) {
      for (const entry of queued) {
        if (!debugMode && (entry.hidden || entry.origin === 'system')) continue;
        nodes.push(
          <GhostQueuedBubble
            key={`ghost:${entry.id}`}
            sessionId={sessionId}
            queueId={entry.id}
            preview={entry.preview}
            enqueuedAt={entry.enqueuedAt}
            mediaProvider={getReadonlyGezelMediaProvider(slot.projectId, sessionId)}
            {...(entry.nudge ? { nudge: true } : {})}
            onDiscard={async () => {
              try {
                await api.cancelQueuedMessage(sessionId, entry.id);
              } catch (err) {
                console.warn('[timeline] failed to discard queued message:', err);
              }
            }}
            onCancelCurrent={async () => {
              try {
                await api.cancelChatSessionTurn(sessionId);
              } catch (err) {
                console.warn('[timeline] failed to cancel current turn:', err);
              }
            }}
            onLoadText={async () => {
              // Full-text fetch for attachment rendering and editing — the
              // SSE event only carries a truncated preview. `null` when the
              // entry is gone.
              try {
                const res = await api.listSessionQueue(sessionId);
                return res.entries.find((e) => e.queueId === entry.id)?.text ?? null;
              } catch {
                return null;
              }
            }}
            onSaveEdit={async (text) => {
              try {
                await api.updateQueuedMessage(sessionId, entry.id, { message: text });
                return true;
              } catch (err) {
                // 404 → the entry started or was discarded mid-edit;
                // the ghost is about to vanish via queue_removed.
                if (/not found/i.test((err as Error).message ?? '')) return false;
                throw err;
              }
            }}
          />,
        );
      }
    }
    return nodes;
  };
  for (const item of threadItems) {
    if (item.kind !== 'thread') {
      flushFold();
      emitQueuedBefore(Date.parse(item.at));
    }
    if (item.kind === 'indexing') {
      els.push(
        <IndexingReceiptRow
          key={item.entry.id}
          receipt={item.entry}
          gezels={gezels}
          projects={projects}
          showProjectName={showProjectName}
          roleBasedNameOnlyMode={roleBasedNameOnlyMode}
          {...(onWorkspaceReference ? { onOpenWorkspaceFile: onWorkspaceReference } : {})}
        />,
      );
      continue;
    }
    // Terminal rows live outside session-divider logic — they belong
    // to a `(project, workingDir)` thread, not a (gezel, session)
    // pair, and rendering them through the divider code would emit
    // a stale "session header" with the prior session's metadata.
    if (item.kind === 'terminal') {
      const entry = item.entry;
      const prevTerminal = prevTerminalByThread.get(entry.threadId);
      const isFirstInThread = !prevTerminal;
      const gapMs = prevTerminal
        ? Math.max(0, new Date(entry.at).getTime() - new Date(prevTerminal.at).getTime())
        : 0;
      const isNewSession = isFirstInThread || gapMs > TERMINAL_SESSION_GAP_MS;
      if (isNewSession) {
        els.push(
          renderTerminalSessionDivider({
            entry,
            key: `terminal-divider:${entry.threadId}:${entry.messageId}`,
          }),
        );
      }
      els.push(
        <TerminalBubble
          key={`terminal:${entry.threadId}:${entry.messageId}`}
          entry={entry}
          {...(onWorkspaceReference
            ? {
                onOpenWorkspaceFile: (path: string) => onWorkspaceReference(path, entry.projectId),
              }
            : {})}
        />,
      );
      prevTerminalByThread.set(entry.threadId, entry);
      continue;
    }
    if (item.kind === 'terminal-streaming') {
      // Live "growing" output bubble; takes over the row until the
      // final `message` event arrives with the matching runId and
      // the SSE handler deletes the slot.
      const projectId = item.slot.projectId;
      const runId = item.runId;
      els.push(
        <FrameCoalescedItem
          key={`terminal-streaming:${runId}`}
          store={terminalLiveStore}
          itemKey={runId}
          onRendered={scheduleLiveGrowthFollow}
          render={(slot) => (
            <TerminalStreamingBubble
              content={slot.content}
              cwd={slot.cwd}
              startedAt={slot.startedAt}
              {...(slot.awaitingInput ? { awaitingInput: slot.awaitingInput } : {})}
              onCancel={() => {
                // Best-effort cancel: server idempotently returns 404
                // if the run already finished, which the client
                // swallows. We don't optimistically drop the live
                // slot — that happens when the final message arrives
                // via SSE carrying the matching runId.
                void api.cancelTerminalRun(projectId, runId).catch(() => {
                  /* surfaced via the final message's exit code */
                });
              }}
              onSendInput={(text) => {
                // Optimistically drop the awaitingInput flag — the
                // server's next chunk would do it anyway, but this
                // hides the reply UI immediately so the user knows
                // the click registered. If the shell asks AGAIN
                // (wrong password), a fresh inputRequested event
                // re-sets the flag.
                const current = terminalLiveRef.current.get(runId);
                if (current) {
                  delete current.awaitingInput;
                  terminalLiveStore.markItemChanged(runId);
                }
                void api.sendTerminalInput(projectId, runId, text).catch((err) => {
                  console.warn('[ChatTimelineView] sendTerminalInput failed', err);
                });
              }}
            />
          )}
        />,
      );
      continue;
    }
    // Chat thread group. Session dividers + failed-turn banners fire at
    // group boundaries — a thread never straddles two sessions (merged
    // fan-out threads carry the kept root's session for this purpose).
    const sid = item.sessionId;
    const sessionDepth = sessionDepthById.get(sid) ?? 0;
    const sessionBranch = sessionBranchById.get(sid);
    const anchorRow = item.root ?? item.replies[0];
    if (!anchorRow) continue;
    const nestedHere = foldNested && sessionDepth > 0;
    if (sid !== prevSessionId) {
      if (prevSessionId && prevSessionError && !liveRef.current.has(prevSessionId)) {
        emitSessionErrorBanner(
          prevSessionId,
          prevSessionError,
          prevSessionErrorDetail,
          prevSessionProjectId,
        );
      }
    }
    if (!nestedHere) flushFold();
    if (sessionDepth === 0) emitQueuedBefore(newestActivityMs(item));
    if (sessionDepth === 0) {
      foldLead = undefined;
      foldWorkWentOn = false;
    }
    if (nestedHere && !fold) {
      fold = {
        key: `working-notes:${sid}:${item.at}`,
        nodes: [],
        sessions: [],
        names: [],
        ...(foldLead ? { lead: foldLead } : {}),
        ...(foldWorkWentOn ? { workWentOn: true } : {}),
      };
    }
    const out = nestedHere && fold ? fold.nodes : els;
    if (nestedHere && fold && !fold.sessions.includes(sid)) {
      fold.sessions.push(sid);
      const author = gezels.get(
        anchorRow.kind === 'message' ? anchorRow.msg.gezelId : anchorRow.slot.gezelId,
      );
      const name = author
        ? displayName(
            { name: author.name, roleBasedName: author.roleBasedName },
            roleBasedNameOnlyMode,
          )
        : undefined;
      if (name && !fold.names.includes(name)) fold.names.push(name);
    }
    if (sid !== prevSessionId) {
      const isContinuing = seenSessionIds.has(sid);
      out.push(
        renderDivider({
          row: anchorRow,
          gezels,
          projects,
          showProjectName,
          activeSessionId,
          onFocusSession,
          continuing: isContinuing,
          depth: sessionDepth,
          ...(sessionBranch ? { treeBranch: sessionBranch } : {}),
          key: `divider:${sid}:${item.at}`,
          roleBasedNameOnlyMode,
          debugMode,
        }),
      );
      seenSessionIds.add(sid);
      prevSessionId = sid;
      prevSessionError = null;
      prevSessionErrorDetail = undefined;
      prevSessionProjectId = null;
    }
    // Session-level error metadata rides on every message row of the
    // session, so the first message row in the group is as good as any.
    const errorSource = item.root ?? item.replies.find((r) => r.kind === 'message');
    if (
      errorSource &&
      errorSource.kind === 'message' &&
      errorSource.msg.sessionLastTurnError &&
      !acknowledgedErrorProjects.has(errorSource.msg.projectId)
    ) {
      prevSessionError = errorSource.msg.sessionLastTurnError;
      prevSessionErrorDetail = errorSource.msg.sessionLastTurnErrorDetail;
      prevSessionProjectId = errorSource.msg.projectId;
    }

    const children: React.ReactNode[] = [];
    if (item.root) {
      // Thread roots always show when they happened — with replies
      // pulled up under their trigger, wall-clock adjacency no longer
      // implies recency, so the root carries the time cue.
      children.push(
        renderMessageBubble(item.root.msg, {
          timestampLabel: formatRelativeTime(item.root.at),
        }),
      );
    }
    if (item.replies.length > 0) {
      const replyEls: React.ReactNode[] = [];
      for (let j = 0; j < item.replies.length; j++) {
        const reply = item.replies[j]!;
        if (reply.kind === 'streaming') {
          replyEls.push(
            <FrameCoalescedItem
              key={`live-slot:${reply.sessionId}`}
              store={liveStore}
              itemKey={reply.sessionId}
              onRendered={scheduleLiveGrowthFollow}
              render={(slot) => renderStreamingRows(reply.sessionId, slot)}
            />,
          );
          continue;
        }
        const m = reply.msg;
        const prev = j > 0 ? item.replies[j - 1] : undefined;
        const prevAtIso = prev ? prev.at : item.root?.at;
        const gapMs = prevAtIso ? Math.max(0, Date.parse(m.at) - Date.parse(prevAtIso)) : 0;
        // A reply that lands minutes after the previous one (the
        // continuation loop's trailing status iterations are the
        // canonical case) keeps its header and gains a timestamp, so
        // the gap is visible instead of reading as an instant reply.
        const late = gapMs > LATE_REPLY_GAP_MS;
        // Consecutive replies by the same gezel merge into one
        // author run — the header renders once at the top of the run.
        const sameAuthorRun = prev?.kind === 'message' && prev.msg.gezelId === m.gezelId;
        // Detect "this empty bubble was recovered by the next turn" so
        // the bubble can swap its loud "Ask again" placeholder for a
        // quiet "(continued in the next turn)" stub. The continuation
        // loop in the service produces a fresh assistant message per
        // iteration; an intermediate that ended with tools-but-no-text
        // is a recovery candidate when the next reply in this thread
        // is another assistant message with real content.
        const next = item.replies[j + 1];
        const recovered =
          m.role === 'assistant' &&
          m.content.trim().length === 0 &&
          !!m.toolCalls &&
          m.toolCalls.length > 0 &&
          next !== undefined &&
          next.kind === 'message' &&
          next.msg.sessionId === m.sessionId &&
          next.msg.role === 'assistant' &&
          next.msg.content.trim().length > 0;
        replyEls.push(
          renderMessageBubble(m, {
            ...(sameAuthorRun && !late ? { suppressHeader: true } : {}),
            ...(late ? { timestampLabel: formatRelativeTime(m.at) } : {}),
            ...(recovered ? { recoveredInNextTurn: true } : {}),
          }),
        );
      }
      children.push(
        <div key="replies" className="timeline-thread-replies">
          {replyEls}
        </div>,
      );
    }
    // The person's request closes its own thread with its tracker.
    const requestKey = item.root ? requestKeyOfRoot(item.root.msg) : undefined;
    const track = requestKey ? requestTracks.get(requestKey) : undefined;
    if (isTrackedWork(track)) {
      const openTrackedFile = projectFileOpener(
        track.projectId,
        onArtifactReference,
        onWorkspaceReference,
      );
      const leadGezel = track.leadGezelId ? gezels.get(track.leadGezelId) : undefined;
      if (sessionDepth === 0 && leadGezel) {
        foldLead = displayName(
          { name: leadGezel.name, roleBasedName: leadGezel.roleBasedName },
          roleBasedNameOnlyMode,
        );
      }
      if (sessionDepth === 0) {
        foldWorkWentOn =
          track.state === 'ready' || track.state === 'working' || track.state === 'waiting';
      }
      children.push(
        <RequestTracker
          key={`request:${track.key}`}
          track={track}
          gezels={gezels}
          debugMode={debugMode}
          roleBasedNameOnlyMode={roleBasedNameOnlyMode}
          {...(openTrackedFile ? { onOpenFile: openTrackedFile } : {})}
          project={projects.get(
            track.deliverable?.projectId ??
              (track.actual?.taskRef ? parseTaskRef(track.actual.taskRef)?.projectId : undefined) ??
              track.projectId,
          )}
        />,
      );
    }
    // An ordinary conversation draws its trigger→reply rail on the right,
    // from the reply column (CSS). A session whose child sessions are drawn
    // as a tree owns a full-height left trunk instead, even without
    // replies, so the child elbows have a stable line to attach to. A
    // top-level session whose children are folded into Working notes has
    // no elbows out here, so it keeps the right rail like any other.
    // Nested leaf sessions suppress their turn rail in CSS: the tree edge
    // already communicates containment, and drawing both was the source of
    // the doubled line.
    const railed = sessionBranch?.hasChildren === true && !(foldNested && sessionDepth === 0);
    out.push(
      <div
        key={`thread:${sid}:${item.at}`}
        className={`timeline-thread${
          sessionDepth > 0
            ? ` timeline-session-subthread timeline-session-depth-${Math.min(sessionDepth, 4)}`
            : ''
        }${
          sessionBranch?.hasChildren ? ' timeline-session-parent' : ''
        }${item.root ? '' : ' timeline-thread-rootless'}${railed ? ' timeline-thread-railed' : ''}`}
      >
        {sessionDepth > 0 && sessionBranch && (
          <SessionTreeGuides branch={sessionBranch} phase="thread" />
        )}
        {children}
      </div>,
    );
  }
  // Trailing banner for the final session in the stream.
  if (prevSessionId && prevSessionError && !liveRef.current.has(prevSessionId)) {
    emitSessionErrorBanner(
      prevSessionId,
      prevSessionError,
      prevSessionErrorDetail,
      prevSessionProjectId,
    );
  }
  flushFold();

  return (
    <div className="chat-timeline-viewport">
      {stickyPayload &&
        (stickyPayload.assistantInfo.kind === 'live' ? (
          <FrameCoalescedLiveStickyHeader
            store={liveStore}
            sessionId={stickyPayload.assistantInfo.sessionId}
            userMsg={stickyPayload.userMsg}
            gezels={gezels}
            projects={projects}
            debugMode={debugMode}
          />
        ) : (
          <ChatStickyHeader
            payload={{
              userMsg: stickyPayload.userMsg,
              assistantInfo: { kind: 'message', msg: stickyPayload.assistantInfo.msg },
            }}
            gezels={gezels}
            projects={projects}
            debugMode={debugMode}
          />
        ))}
      <div
        className="chat-timeline"
        ref={scrollRef}
        onScroll={onScroll}
        aria-busy={loading}
        data-testid="chat-timeline"
      >
        {hasMore && (
          <div className="timeline-loading-pill muted small">
            {!paginatingRef.current && 'Scroll up for older messages'}
          </div>
        )}
        {/* `rows` can be non-empty while nothing visible comes out of it — a
            session with no renderable turns still produces a row. The reader
            sees a blank panel either way, so the empty state keys off what
            actually rendered rather than off the row count. */}
        {els.length === 0
          ? (emptyContent ??
            (emptyPlaceholder ? <p className="placeholder">{emptyPlaceholder}</p> : null))
          : els}
        {pendingQueued.length > 0 && renderQueuedTasks(pendingQueued, true)}
        {els.length > 0 &&
          (!trailingContentAfterWrapUp || hadWrapUpAtLoad(messages, loadedThroughAt)) &&
          trailingContent}
        <div ref={responseRunwayRef} className="timeline-response-runway" aria-hidden="true" />
      </div>
      {!pinnedToBottom && (
        <button
          type="button"
          className="chat-timeline-pin-toggle"
          onClick={togglePinned}
          title="Jump to newest and follow"
          aria-label="Jump to newest and follow"
        >
          <svg
            className="chat-timeline-pin-glyph"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            role="img"
            aria-hidden
          >
            <title>Jump to newest</title>
            {/* Arrow shaft + head — pointing down to the underline. */}
            <line x1="12" y1="4" x2="12" y2="15" />
            <polyline points="6 10 12 16 18 10" />
            {/* Underline — the "land here" bar. */}
            <line x1="5" y1="20" x2="19" y2="20" />
          </svg>
        </button>
      )}
    </div>
  );
}
