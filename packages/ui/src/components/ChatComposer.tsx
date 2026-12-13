import {
  EditorShell,
  type MentionCandidate,
  useEditorContext,
} from '@bendyline/squisq-editor-react';
import { useProcessing } from './ProcessingNotice.js';
import '@bendyline/squisq-editor-react/styles';
import {
  type GezelSummary,
  type ImageSettings,
  type Project,
  type SessionSubject,
  type Task,
  type TurnIntentPlan,
  displayName,
  hasPendingReview,
  isTaskOrCraftbookSession,
  missingReviewMessage,
  parseTaskRef,
  plainRoleTitle,
  planDisplayName,
  rewritePromptDraftFileRefs,
} from '@bendyline/gezel';
import { streamChatEvents } from '@bendyline/gezel-client';
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { isBackDismiss } from '../back-dismiss.js';
import { callRead } from '../data/api-reads.js';
import { useConfig } from '../data/use-api-read.js';
import { CompactAppLayout } from '../hooks/useResponsiveLayout.js';
import { SubmitArrow } from '../primitives/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { requestSettingsSection } from '../settings-nav.js';
import { useEffectiveTheme } from '../theme.js';
import { setVisibleInterval } from '../visible-interval.js';
import { AreaIcon } from './AreaIcon.js';
import { AutosaveStatus } from './AutosaveStatus.js';
import { ChatAttachmentButtons } from './ChatAttachmentButtons.js';
import { ChatNarrateButton } from './ChatNarrateButton.js';
import { ChatRecipientPicker } from './ChatRecipientPicker.js';
import { type ComposerConnectorHandle, ComposerConnectorStrip } from './ComposerConnectorStrip.js';
import { ComposerExpandButton } from './ComposerExpandButton.js';
import { ComposerImageClipboard } from './ComposerImageClipboard.js';
import { ComposerImageSettingsBar } from './ComposerImageSettingsBar.js';
import { ComposerReviewStrip, ComposerSparkleMenu } from './ComposerSparkleMenu.js';
import { ComposerTaskBar } from './ComposerTaskBar.js';
import { GezelIcon } from './GezelIcon.js';
import { createGezelMediaProvider } from './GezelMediaProvider.js';
import { PersonLabel } from './PersonLabel.js';
import { createPromptDraftMediaProvider } from './PromptDraftMediaProvider.js';
import { gezelEditorHost } from './SquisqIntegration/editor-host.js';
import { GEZEL_WRITE_CANVAS } from './SquisqIntegration/write-canvas.js';
import type { ToolActivity } from './chat-bubbles.js';
import { humanizeChatError } from './chat-error-copy.js';
import {
  type OpenChatReference,
  type OpenChatTarget,
  openChatSuggestions,
  parseOpenChatQuery,
  resolveOpenChatTarget,
} from './chat-open-command.js';
import { publishOptimisticUserMessage } from './chat-optimistic-events.js';
import { taskLaunchPlaceholder } from './chat-placeholder.js';
import { promptDraftSlotKey, readActiveDraftId, readDraftText } from './composer-drafts.js';
import {
  COMPOSER_PREFILL_EVENT,
  mergeComposerPrefill,
  takeComposerPrefill,
  takeComposerTaskLaunch,
} from './composer-prefill.js';
import { launchRequestBody } from './composer-task-launch.js';
import { ComposerToolbarContext } from './composer-toolbar-context.js';
import { type MentionToken, extractMentionTokens, extractMentions } from './mention-parse.js';
import { modelSetupAction } from './model-setup-action.js';
import { COMPACT_LAYOUT_THRESHOLD_PX, useCompactLayout } from './useCompactLayout.js';
import { useComposerImageSettings } from './useComposerImageSettings.js';
import { useComposerPromptAssist } from './useComposerPromptAssist.js';
import { useComposerTaskLaunch } from './useComposerTaskLaunch.js';
import { useModelDownloadStatus } from './useModelDownloadStatus.js';
import { usePromptDraft } from './usePromptDraft.js';
import { useRoleBasedNameOnlyMode } from './useRoleBasedNameOnlyMode.js';
import { useWaitingForModel } from './useWaitingForModel.js';

export type ComposerTurnState = 'idle' | 'streaming' | 'queued' | 'error';
const NewTaskDialog = lazy(() =>
  import('../views/tasks/NewTaskDialog.js').then((module) => ({ default: module.NewTaskDialog })),
);

interface LocalTurnStream {
  id: number;
  sessionId: string;
  controller: AbortController;
  accepted: boolean;
}

interface ComposerDraftSnapshot {
  /** Exact editor source, including attachment markup and surrounding whitespace. */
  source: string;
  /** User/programmatic edit generation when the submission started. */
  editVersion: number;
}

/**
 * What a surface hands the composer so it can attach a craftbook task to
 * the message: the roster and project list the New Task dialog needs, and a
 * hook for when a launch went out (the pill row re-reads its tasks).
 */
export interface ComposerTaskLaunchProps {
  gezels: GezelSummary[];
  projects: Project[];
  onLaunched?: (task: Task) => void;
}

export interface ChatComposerProps {
  showAddress?: boolean;
  /** Surface controls. Existing callers retain the full composer by default. */
  features?: {
    attachments?: boolean;
    dictation?: boolean;
    promptAssist?: boolean;
    expand?: boolean;
    mentions?: boolean;
  };
  gezelId: string;
  /** The primary recipient's friendly name. */
  gezelName: string;
  /** The primary recipient's boring-mode identifier (for example, `reviewer`). */
  gezelRoleBasedName?: string;
  /**
   * The primary recipient's role, rendered under the name on the "To:" line.
   * Suppressed in boring mode, where the rendered name is already the role.
   */
  gezelRole?: string;
  /** The primary recipient's sanitized SVG icon. */
  gezelIcon?: string | null;
  /** The primary recipient's persisted poppetje. */
  gezelPoppetje?: import('@bendyline/gezel').Poppetje | null;
  /** When true and a custom icon.svg exists, render that instead of the poppetje. */
  gezelIconOverride?: boolean;
  /** Increment to move keyboard focus into the live Squisq editor. */
  focusRequestKey?: number;
  /**
   * When provided with `onPrimaryRecipientChange`, renders the address-book
   * `+` on the To line. Name/face clicks replace the primary recipient; each
   * row's smaller `+` adds that gezel to this composer's fan-out list.
   */
  recipientGezels?: GezelSummary[];
  onPrimaryRecipientChange?: (gezelId: string) => void;
  projectId: string;
  /**
   * Active session id. When undefined, the composer lazy-creates a session
   * on first send and emits the new id via `onSessionCreated` so the
   * parent (and any session switcher) can update.
   */
  sessionId: string | undefined;
  /**
   * The person chose a new thread (or the view opened on one on purpose).
   * The first send then always creates a session, never adopting the newest
   * existing one: that reuse is only for typing before the picker's auto-pick
   * lands.
   */
  freshThread?: boolean;
  onSessionCreated?: (sessionId: string) => void;
  /**
   * Tool activities observed during the composer's own send turn. The
   * timeline gets its own copy via the project SSE stream — this callback
   * is for any caller that wants a session-scoped subset (e.g. the
   * References pane scoped to the active turn).
   */
  onToolActivity?: (tool: ToolActivity) => void;
  /** Most-recent-first files surfaced by the surrounding References rail. */
  recentReferences?: readonly OpenChatReference[];
  /** Opens an MRU file in the surrounding References viewer. */
  onOpenReference?: (reference: OpenChatReference) => void;
  /**
   * Called when a turn starts/ends. The parent uses this to render
   * inline status (e.g. an error banner) outside the composer.
   */
  onTurnStateChange?: (state: ComposerTurnState, error?: string) => void;
  /**
   * Editor placeholder shown while the draft is empty. Callers pass a
   * pre-picked prompt (see `chat-placeholder.ts`) so the phrasing can
   * reflect the recipient's role (meester vs. voorman vs. other). Omit
   * to fall back to Squisq's generic rotating prompts.
   */
  placeholder?: string;
  /**
   * When set, any session created lazily on first send is scoped to this
   * task (and phase). Also narrows the "reuse an existing session" probe
   * so we don't pick up a non-task session for the same (gezel, project).
   */
  taskRef?: string;
  stepId?: string;
  /** Craftbook template this composer's session edits (the editor's AI assist). */
  craftbookRef?: string;
  /**
   * The app item this composer's threads are about (the Office pane's
   * document). A thread created here is stamped with it, and the "reuse an
   * existing thread" probe looks only among `subjectKeys` threads.
   */
  subject?: SessionSubject;
  /** Every key this item's threads may carry: its path, and its pane's surface. */
  subjectKeys?: readonly string[];
  /**
   * The conversation picker (SessionSwitcher). It rides the To line, so who
   * and which conversation read as one line of context; a narrow composer
   * moves it into the editor toolbar instead, inside
   * `ComposerToolbarContext`.
   */
  belowAddressLine?: ReactNode;
  /**
   * Keep the picker on a row of its own under the To line. The project
   * compose frame sets it: chat there shares its bands with the terminal,
   * whose folder picker is a row of its own, and flipping modes must not
   * move the frame.
   */
  threadBarOwnRow?: boolean;
  /**
   * Optional trailing content for the "To:" line, rendered after the
   * recipient picker and expand control. Project chat puts the chat/terminal
   * mode tabs here so the compose-surface switch sits on the address line it
   * fronts and stays anchored to the same right edge in both modes.
   */
  addressLineTrailing?: ReactNode;
  /**
   * Whether the draft has taken the chat window. Uncontrolled by default;
   * project chat owns it so the size survives a flip to terminal mode, whose
   * composer carries the same key.
   */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /**
   * Project-chat pivot hook. Fires the first time a draft picks up
   * an `@<otherGezel>` mention (other than the current primary) so
   * the parent can switch the active gezel chip + the SessionSwitcher
   * over to the @-mentioned recipient. After the pivot the composer's
   * `gezelId` becomes the @-mentioned id, the TO line shows just that
   * gezel (the old primary chip auto-filters out via the existing
   * primary-dedup check), and the SessionSwitcher refreshes to the
   * mentioned gezel's session list.
   *
   * When the project has a voorman that the user is pivoting away
   * from, that voorman's id gets passed alongside so the parent /
   * server can wire a passive `notifyUserMessage` CC — keeping the
   * voorman's transcript aware of the conversation without engaging
   * them. Optional — surfaces only need to wire this when they have
   * the (project, voorman) context to pivot inside; the meester chat
   * leaves it undefined and falls back to fan-out semantics.
   */
  onPivotToMention?: (mentionedGezelId: string) => void;
  /**
   * Gezel ids to passively CC on the next send — appended to the
   * server request as `passiveCcGezelIds`. Each cc'd gezel's session
   * in this project gets `notifyUserMessage` appended (transcript-
   * only, no provider call). Used by ProjectChat after a pivot fires
   * so the previous primary (typically the voorman) still sees the
   * message land in their queue. The composer reads this on every
   * send and clears via `onPassiveCcConsumed` afterward — passive CC
   * doesn't persist across sends.
   */
  passiveCcGezelIds?: string[];
  /**
   * Fired once `passiveCcGezelIds` has been folded into a send so the
   * parent can clear it. Subsequent messages that don't pivot
   * shouldn't carry forward a stale CC list.
   */
  onPassiveCcConsumed?: () => void;
  /**
   * Fired when the user starts a fresh draft with `> ` (markdown
   * blockquote, also the terminal prompt sigil). The parent can use
   * this as a signal to flip the compose surface into terminal mode
   * and seed the terminal input with whatever the user has already
   * typed after the `> ` marker — so typing `> ls<enter>` in chat
   * lands as `ls` in the terminal without losing the keystrokes
   * during the handoff.
   *
   * Only fires on the FIRST transition out of an essentially-empty
   * draft (prev length ≤ 2). Pasting a long chat message that
   * happens to start with `> ` will not trigger this. Surfaces
   * without terminal mode (Meester, per-gezel chat) leave this
   * undefined and the chat composer never escapes.
   */
  onTerminalEscape?: (initialInput: string) => void;
  /**
   * Disambiguates this composer's remembered draft from another surface
   * addressing the same (project, gezel) pair — Home's meester conversation
   * versus that same gezel's own chat tab. Surfaces already separated by
   * `taskRef` or `craftbookRef` don't need it. See `composer-drafts.ts`.
   */
  draftScope?: string;
  /**
   * The prompt draft to open, when the surface tracks one (the thread picker
   * can select a draft that has no thread yet). Uncontrolled surfaces leave
   * it undefined and the composer resolves its own.
   */
  draftId?: string;
  /** The composer created, switched, or finished with a draft. */
  onDraftIdChange?: (draftId: string | undefined) => void;
  /** The selected draft has reached the editor; used by the startup handoff. */
  onDraftRestored?: () => void;
  /**
   * Enables the attached task: the Task key beside Send on a fresh thread,
   * the strip above the To line, and the daemon's route suggestions landing
   * there. Surfaces that cannot create project tasks leave it undefined.
   */
  taskLaunch?: ComposerTaskLaunchProps;
  /**
   * Set when the message goes to a direct image gezel: shows the image strip
   * (shape, size, model) above the To line and sends its settings with the
   * message. `defaults` are the gezel's stored `fixedFunction.defaults`;
   * `edits` is set for an image editor, whose strip offers editing models.
   */
  imageGenerator?: { defaults?: Record<string, unknown> | undefined; edits?: boolean | undefined };
  /**
   * Where setup stands while Send waits for a model, in the words of the
   * surface that runs it (the meester's welcome: "downloading the AI model ·
   * 42%"). The toolbar's warning shows it after "Can't send yet:" and drops
   * its Get started key, since setup is already on screen.
   */
  waitingStatus?: string;
  /**
   * The surface holds a first request until the model can answer (the
   * meester's welcome while the tools download). While true, Send and Enter
   * queue the draft rather than refusing it, and it goes out the moment the
   * wait ends. `false` still marks the surface as the queue's owner, so its
   * ordinary send retires a flag an earlier window left behind; surfaces
   * that never queue leave it undefined.
   */
  sendWhenReady?: boolean;
}

/**
 * Home's "send when the AI model is ready" flag. In localStorage so a window
 * reloaded during the download still sends the first request when the model
 * lands; the draft itself is already on disk.
 */
const SEND_WHEN_READY_KEY = 'gezel:home:send-when-ready';
/** How long typing pauses before the route preview reads the draft. */
const TYPING_SETTLE_MS = 120;

function readSendWhenReady(): boolean {
  try {
    return window.localStorage.getItem(SEND_WHEN_READY_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSendWhenReady(queued: boolean): void {
  try {
    if (queued) window.localStorage.setItem(SEND_WHEN_READY_KEY, '1');
    else window.localStorage.removeItem(SEND_WHEN_READY_KEY);
  } catch {
    // Storage is unavailable; the queue still holds for this window.
  }
}

interface ComposerNarrateButtonProps {
  projectId: string;
  disabled: boolean;
  onAppendTranscript: (text: string) => string | null;
  onError: (message: string | null) => void;
}

// Squisq's sibling source owns these cross-repo options; the currently published
// editor type predates them. A spread keeps Gezel buildable against that pin while
// the local/new Squisq runtime consumes them normally. The toolbar sits under the
// draft: write first, then attach and send from the row below it.
const CHAT_EDITOR_SHELL_PROPS = {
  showFilesWhenNotEmpty: true,
  toolbarPosition: 'bottom',
} as const;

/**
 * Bridge prompt narration into Squisq's live editor state.
 *
 * This component deliberately lives inside EditorShell so it can use the
 * editor context. Updating through `replaceAll` keeps the toolbar mounted;
 * remounting EditorShell for every progressive STT fragment would also
 * unmount ChatNarrateButton and cancel its still-active microphone session.
 */
function ComposerNarrateButton({
  projectId,
  disabled,
  onAppendTranscript,
  onError,
}: ComposerNarrateButtonProps) {
  const { replaceAll } = useEditorContext();
  const handleTranscript = useCallback(
    (text: string) => {
      const nextDraft = onAppendTranscript(text);
      if (nextDraft !== null) replaceAll(nextDraft);
    },
    [onAppendTranscript, replaceAll],
  );

  return (
    <ChatNarrateButton
      projectId={projectId}
      disabled={disabled}
      onTranscript={handleTranscript}
      onError={onError}
    />
  );
}

/**
 * Bottom-of-chat message composer. Owns:
 *
 *   - The Squisq rich-markdown editor + Send/Stop buttons
 *   - Lazy session creation on first send
 *   - POSTing the message to the session
 *   - A session-scoped SSE subscription used purely to detect `done` /
 *     `error` so the Stop button can flip back to Send. The actual message
 *     content lands in the parent timeline via its own (project- or
 *     global-scoped) SSE stream — no duplicate state here.
 */
export function ChatComposer({
  showAddress = true,
  features,
  gezelId,
  gezelName,
  gezelRoleBasedName,
  gezelRole,
  gezelIcon,
  gezelPoppetje,
  gezelIconOverride,
  focusRequestKey,
  recipientGezels,
  onPrimaryRecipientChange,
  projectId,
  sessionId,
  freshThread = false,
  onSessionCreated,
  onToolActivity,
  recentReferences = [],
  onOpenReference,
  craftbookRef,
  subject,
  subjectKeys,
  onTurnStateChange,
  placeholder,
  taskRef,
  stepId,
  belowAddressLine,
  threadBarOwnRow = false,
  addressLineTrailing,
  expanded: expandedProp,
  onExpandedChange,
  onPivotToMention,
  passiveCcGezelIds,
  onPassiveCcConsumed,
  onTerminalEscape,
  draftScope,
  draftId: selectedDraftId,
  onDraftIdChange,
  onDraftRestored,
  taskLaunch: taskLaunchProps,
  imageGenerator,
  waitingStatus,
  sendWhenReady,
}: ChatComposerProps) {
  const attachmentsEnabled =
    runtimeCapabilities().chatAttachments && features?.attachments !== false;
  const mentionsEnabled = features?.mentions !== false;
  const composerRef = useRef<HTMLDivElement>(null);
  // Hysteresis because a split grip can drag the width across the line, and
  // each crossing remounts the thread bar in its other home.
  const compact = useContext(CompactAppLayout);
  const narrow = useCompactLayout(composerRef, COMPACT_LAYOUT_THRESHOLD_PX, 24);
  const [setupDraftOpen, setSetupDraftOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const threadBarInToolbar = narrow && Boolean(belowAddressLine);
  useEffect(() => {
    if (!focusRequestKey) return;
    setSetupDraftOpen(true);
    const frame = window.requestAnimationFrame(() => {
      composerRef.current
        ?.querySelector<HTMLElement>('.squisq-wysiwyg-editor')
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequestKey]);
  const editorTheme = useEffectiveTheme();
  const roleBasedNameOnlyMode = useRoleBasedNameOnlyMode();
  const primaryRecipientName = displayName(
    { name: gezelName, roleBasedName: gezelRoleBasedName },
    roleBasedNameOnlyMode,
  );
  const [streaming, setStreaming] = useState(false);
  /**
   * Whether the draft surface has taken the top of the chat window. A
   * prompt long enough to want the room — a brief, a PRD, a spec being
   * pasted in — is unreadable through a three-line slot, and scrolling
   * it inside the slot loses the shape of the thing being written.
   */
  const [ownExpanded, setOwnExpanded] = useState(false);
  const expanded = expandedProp ?? ownExpanded;
  const setExpanded = onExpandedChange ?? setOwnExpanded;
  const expansionAllowed = showAddress && features?.expand !== false;
  useEffect(() => {
    if (!expansionAllowed && expanded) setExpanded(false);
  }, [expansionAllowed, expanded, setExpanded]);
  // The local SSE is only one view of a turn. Navigation, remounts, and a
  // renderer reconnect can drop it while the service keeps generating.
  // Track the service's authoritative in-flight state separately so the
  // composer never regresses to a misleading Send button.
  const [serverInflight, setServerInflight] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setupAction = error ? modelSetupAction(error) : null;
  // Session resolution and the send/interrupt POST happen before the daemon
  // accepts ownership of the draft. Keep a synchronous ref as the actual
  // double-submit lock (React state does not update until the event returns)
  // and state only for button feedback.
  const draftSubmissionPendingRef = useRef(false);
  const [draftSubmissionPending, setDraftSubmissionPending] = useState(false);
  // A request written while the model is still arriving: Send holds it and it
  // goes out when the wait ends (see `sendWhenReady`). The ref is what the
  // effects decide on; the state only repaints the toolbar.
  const queuedForReadyRef = useRef(false);
  const [queuedForReady, setQueuedForReadyState] = useState(false);
  const setQueuedForReady = useCallback((queued: boolean) => {
    queuedForReadyRef.current = queued;
    setQueuedForReadyState(queued);
    writeSendWhenReady(queued);
  }, []);
  // Whatever takes the words away, or swaps them for others, takes the queue
  // with it: only the request the person pressed Send on may go out unasked.
  // The surface that owns the queue also drops a flag it has not read back
  // yet, so one left by an earlier window cannot attach to different words.
  const ownsReadyQueue = sendWhenReady !== undefined;
  const cancelQueuedForReady = useCallback(() => {
    if (queuedForReadyRef.current || ownsReadyQueue) setQueuedForReady(false);
  }, [ownsReadyQueue, setQueuedForReady]);
  /**
   * How many turns are ahead of this one on the provider queue, when
   * we're in the `queued` state. The service only emits the `queued`
   * event if the wait exceeds 200ms, so under the common empty-queue
   * happy path this stays null and the composer shows "thinking."
   */
  const [queuedAhead, setQueuedAhead] = useState<number | null>(null);
  /**
   * Details of a previous turn that's still running on this session.
   * Populated when the service returns the "already in flight" 400 —
   * surfaces as a banner with a cancel button so the user can break
   * out of a wedged turn instead of being silently blocked.
   */
  const [wedged, setWedged] = useState<{
    userText: string;
    elapsedMs: number;
    sessionId: string;
  } | null>(null);
  // Where this composer's draft is filed. Unlike the old in-memory store,
  // the thread is part of the address: a draft belongs to the conversation it
  // is going into, and picking another thread brings up that thread's own.
  const draftAddress = useMemo(
    () => ({
      ...(draftScope ? { scope: draftScope } : {}),
      projectId,
      gezelId,
      ...(taskRef ? { taskRef } : {}),
      ...(craftbookRef ? { craftbookRef } : {}),
    }),
    [craftbookRef, draftScope, gezelId, projectId, taskRef],
  );
  // The strip of connections the draft calls for; every send path asks it to
  // take the open ones first (docs/prompt-connectors.md).
  const connectorStripRef = useRef<ComposerConnectorHandle>(null);
  // Seed the editor from the last text we knew for this slot's draft so a
  // remount paints immediately; the hook reconciles with disk right after.
  const draftRef = useRef<string>(
    (() => {
      const slot = promptDraftSlotKey({ ...draftAddress, sessionId: sessionId ?? null });
      const id = selectedDraftId ?? readActiveDraftId(slot);
      return (id ? readDraftText(id) : undefined) ?? '';
    })(),
  );
  const draftEditVersionRef = useRef(0);
  // The draft hook is declared further down (it needs the state setters this
  // component defines below), so the write paths above it reach the one
  // persistence path through refs rather than through a second one.
  const draftUpdateRef = useRef<(markdown: string) => void>(() => {});
  const draftDiscardRef = useRef<() => Promise<void>>(async () => {});
  const draftEnsureRef = useRef<() => Promise<string>>(async () => '');
  const draftNoteFileRef = useRef<() => void>(() => {});
  const draftFreshThreadRef = useRef(false);
  const freshThreadRef = useRef(freshThread);
  freshThreadRef.current = freshThread;
  // Tracks the length of the previous draft so we can detect "the
  // user just started typing a new draft" — the signal for the
  // terminal escape. Only the first transition out of an essentially-
  // empty draft (≤ 2 chars: empty, or a lone `>`) is a candidate.
  // After that, the user is mid-composition and a `> ` later in the
  // text is just a blockquote.
  const prevDraftLenRef = useRef(draftRef.current.length);
  // Render-triggering shadow of `draftRef.current.trim().length > 0`.
  // The ref alone never re-renders, and the mid-turn button row (Nudge /
  // Interrupt appear only when there's text) needs to react to typing.
  const [draftNonEmpty, setDraftNonEmpty] = useState(() => draftRef.current.trim().length > 0);
  // Render-triggering draft shadow for the debounced route preview. Unlike
  // draftNonEmpty it retains the text, but remains local-only and is never an
  // alternate persistence path.
  const [intentPreviewText, setIntentPreviewText] = useState(draftRef.current);
  // Typing settles the preview text after a pause instead of on every key: a
  // state change per keystroke re-rendered the whole composer. Sending checks
  // the plan against the live draft (see the send path), so the lag never
  // decides a launch.
  const previewTextTimer = useRef<number | null>(null);
  const setPreviewTextNow = useCallback((text: string) => {
    if (previewTextTimer.current !== null) window.clearTimeout(previewTextTimer.current);
    previewTextTimer.current = null;
    setIntentPreviewText(text);
  }, []);
  const setPreviewTextSoon = useCallback((text: string) => {
    if (previewTextTimer.current !== null) window.clearTimeout(previewTextTimer.current);
    previewTextTimer.current = window.setTimeout(() => {
      previewTextTimer.current = null;
      setIntentPreviewText(text);
    }, TYPING_SETTLE_MS);
  }, []);
  useEffect(
    () => () => {
      if (previewTextTimer.current !== null) window.clearTimeout(previewTextTimer.current);
    },
    [],
  );
  const [intentPreview, setIntentPreview] = useState<{
    message: string;
    plan: TurnIntentPlan;
  } | null>(null);
  const intentPreviewRef = useRef(intentPreview);
  intentPreviewRef.current = intentPreview;
  const turnIntentPlan =
    intentPreview?.message === intentPreviewText.trim() ? intentPreview.plan : null;
  // A non-null value means the entire single-line draft is a local `/open`
  // command. Keeping the query in state lets the suggestion tray react to
  // every keystroke; draftNonEmpty alone only changes on empty/non-empty edges.
  const [openCommandQuery, setOpenCommandQuery] = useState<string | null>(() =>
    parseOpenChatQuery(draftRef.current),
  );
  // EditorShell reads initialMarkdown and configures its placeholder only
  // when it mounts. Bump this revision whenever the host needs to seed or
  // clear the editor; draftRef supplies the content for the fresh mount.
  const [editorRevision, setEditorRevision] = useState(0);
  // React Activity disconnects the editor when a destination is hidden but
  // preserves the draft ref. Recreate the editor with the live markdown on
  // return, including edits made since the original initialMarkdown prop.
  const editorWasMounted = useRef(false);
  useLayoutEffect(() => {
    if (editorWasMounted.current && draftRef.current) setEditorRevision((revision) => revision + 1);
    editorWasMounted.current = true;
  }, []);
  // A prefill the person is meant to finish ("Plan a trip to") leaves the
  // caret after its words, so typing carries on the sentence.
  const [caretAtEndRequest, setCaretAtEndRequest] = useState(0);
  useEffect(() => {
    if (!caretAtEndRequest) return;
    let frame = 0;
    let tries = 0;
    const place = () => {
      const editor = composerRef.current?.querySelector<HTMLElement>('.squisq-wysiwyg-editor');
      // The remounted editor fills in a frame or two after it appears.
      if (!editor?.textContent?.trim()) {
        if (tries++ < 30) frame = window.requestAnimationFrame(place);
        return;
      }
      editor.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      // Markdown drops a paragraph's trailing space, so "Plan a trip to "
      // arrived as "Plan a trip to" and the next word ran into it. Type the
      // space as the person would, so the editor keeps it.
      if (/\s$/.test(draftRef.current) && !/\s$/.test(editor.textContent ?? '')) {
        document.execCommand('insertText', false, ' ');
      }
    };
    frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [caretAtEndRequest]);
  // Drain a queued prefill into the editor. Runs on mount (covers the
  // navigate-to-chat-then-mount case) AND on `COMPOSER_PREFILL_EVENT` (covers an
  // already-mounted composer — the Output pane camera button while the
  // Chat tab is already active beside it). The key bump forces an
  // EditorShell remount so the new initial content shows.
  const consumePrefill = useCallback(() => {
    const queued = takeComposerPrefill(projectId);
    if (!queued) return;
    // Don't clobber an in-progress draft. The editor is a published
    // black-box (`@bendyline/squisq-editor-react`) with no host-facing
    // "insert at caret" handle, so we can't drop the payload at the
    // user's actual insertion point. The next-best, non-destructive
    // behavior: when the composer already has text, append the payload
    // below it (blank-line separated); when it's empty, the payload
    // becomes the whole draft.
    const merged = queued.replace
      ? queued.markdown
      : mergeComposerPrefill(draftRef.current, queued.markdown);
    if (merged === null) return;
    // A starter fills in a sentence for the person to make theirs. It must
    // not ride out on a Send pressed for what was here before.
    cancelQueuedForReady();
    draftRef.current = merged;
    draftUpdateRef.current(merged);
    draftEditVersionRef.current += 1;
    prevDraftLenRef.current = merged.length;
    setDraftNonEmpty(merged.trim().length > 0);
    setPreviewTextNow(merged);
    setOpenCommandQuery(parseOpenChatQuery(merged));
    setEditorRevision((revision) => revision + 1);
    if (queued.focus) setCaretAtEndRequest((request) => request + 1);
  }, [projectId, cancelQueuedForReady, setPreviewTextNow]);
  useEffect(() => {
    consumePrefill();
    const onPrefill = (e: Event) => {
      const detail = (e as CustomEvent).detail as { projectId?: string } | undefined;
      if (detail?.projectId === projectId) consumePrefill();
    };
    window.addEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
  }, [consumePrefill, projectId]);
  // Gezels @-mentioned in the current draft. Rendered as extra chips in
  // the "To:" row so the user sees who the fan-out will reach before they
  // hit Send — previously the row was static on the primary and users had
  // no feedback that mentions were even being parsed.
  const [mentioned, setMentioned] = useState<MentionToken[]>(() =>
    extractMentionTokens(draftRef.current),
  );
  // Prompt draft: what the user is writing, kept on disk so it survives a
  // restart, a thread switch, and a week of coming back to it. The hook owns
  // persistence; `draftRef` above stays the live text, because the editor
  // reports changes rather than being driven.
  const draft = usePromptDraft({
    address: draftAddress,
    sessionId,
    draftId: selectedDraftId,
    onDraftIdChange,
    getText: () => draftRef.current,
    onLoaded: (markdown) => {
      draftRef.current = markdown;
      prevDraftLenRef.current = markdown.length;
      // A load is a new edit generation: a send still in flight from the
      // previous draft must not clear the text that just arrived.
      draftEditVersionRef.current += 1;
      setDraftNonEmpty(markdown.trim().length > 0);
      setPreviewTextNow(markdown);
      setOpenCommandQuery(parseOpenChatQuery(markdown));
      setMentioned(extractMentionTokens(markdown));
      setEditorRevision((revision) => revision + 1);
    },
  });
  const draftIdRef = useRef<string | null>(draft.draftId);
  draftIdRef.current = draft.draftId;
  draftUpdateRef.current = draft.update;
  draftDiscardRef.current = draft.discard;
  draftEnsureRef.current = draft.ensureDraft;
  draftNoteFileRef.current = draft.noteFileAdded;
  draftFreshThreadRef.current = draft.isFreshThread;
  useEffect(() => {
    if (selectedDraftId && draft.meta?.id === selectedDraftId) onDraftRestored?.();
  }, [selectedDraftId, draft.meta?.id, onDraftRestored]);
  // The attached task: what Send starts instead of a chat turn. Off inside a
  // task thread or a craftbook-editing thread, where a launch makes no sense.
  const capabilities = runtimeCapabilities();
  const taskLaunchEnabled =
    Boolean(taskLaunchProps) &&
    capabilities.tasks &&
    capabilities.chatTaskLaunch !== false &&
    !taskRef &&
    !craftbookRef;
  const taskLaunch = useComposerTaskLaunch({
    enabled: taskLaunchEnabled,
    projectId,
    draft,
    getText: () => draftRef.current,
    plan: turnIntentPlan,
    planText: intentPreviewText,
  });
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  // A task the person picked turns the box into its brief, so the hint says
  // so. A suggestion exists only while there is text, which hides any hint.
  // Named as the strip names it, but without waiting for the catalog art.
  const pickedTask =
    taskLaunch.attached && taskLaunch.attached.origin !== 'suggested' ? taskLaunch.attached : null;
  const editorPlaceholder = pickedTask
    ? taskLaunchPlaceholder(
        planDisplayName({
          id: pickedTask.craftbookId,
          name: pickedTask.craftbookName ?? pickedTask.craftbookId,
        }),
      )
    : placeholder;
  // The image strip, for a direct image gezel's own thread. A task thread's
  // prompt is its brief, so the strip has nothing to set there.
  const imageSettings = useComposerImageSettings({
    enabled: Boolean(imageGenerator) && !taskRef && !craftbookRef,
    draft,
    defaults: imageGenerator?.defaults,
    text: intentPreviewText,
    edits: imageGenerator?.edits === true,
  });
  const promptAssistEnabled =
    runtimeCapabilities().promptAssist === true && features?.promptAssist !== false;
  // A prefill can arrive with its task attached (a welcome first project that
  // runs a craftbook); attach it beside the sentence it came with.
  const attachTaskRef = useRef(taskLaunch.attach);
  attachTaskRef.current = taskLaunch.attach;
  const dismissTaskRef = useRef(taskLaunch.dismiss);
  dismissTaskRef.current = taskLaunch.dismiss;
  useEffect(() => {
    if (!taskLaunchEnabled) return;
    const drain = () => {
      const launch = takeComposerTaskLaunch(projectId);
      if (launch) void attachTaskRef.current(launch);
      else if (launch === null) void dismissTaskRef.current();
    };
    drain();
    const onPrefill = (e: Event) => {
      const detail = (e as CustomEvent).detail as { projectId?: string } | undefined;
      if (detail?.projectId === projectId) drain();
    };
    window.addEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
  }, [projectId, taskLaunchEnabled]);
  // Recipients chosen from the To-line picker are independent of inline
  // @-mentions. They use the same server fan-out field at send time, but stay
  // visible across turns until the user removes one or replaces the primary.
  const [additionalRecipientIds, setAdditionalRecipientIds] = useState<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the active (gezel, project) address is the deliberate reset trigger.
  useEffect(() => {
    setAdditionalRecipientIds([]);
  }, [gezelId, projectId]);
  const additionalRecipients = useMemo(() => {
    const byId = new Map((recipientGezels ?? []).map((gezel) => [gezel.id, gezel]));
    return additionalRecipientIds.flatMap((id) => {
      const gezel = byId.get(id);
      return gezel ? [gezel] : [];
    });
  }, [additionalRecipientIds, recipientGezels]);
  const engagementMode =
    useConfig((config) => config.aiEngagementMode ?? 'proactive') ?? 'proactive';
  // A task queued for tonight never runs while the Night Shift is off, so
  // Tonight is offered only once the config says the shift is on.
  const nightShiftOn = useConfig((config) => config.nightShift?.enabled !== false) ?? false;
  const engagementOff = engagementMode === 'off';
  // The draft can still be written; it just can't go anywhere yet.
  const waitingForModel = useWaitingForModel(gezelId, recipientGezels);
  // Away from Home, a running first download still names itself, in Home's words.
  const downloadStatus = useModelDownloadStatus(waitingForModel && waitingStatus === undefined);
  const waitingDetail = waitingStatus ?? downloadStatus ?? 'no AI model is downloaded';
  const queuedDetail = `sends when the AI model is ready · ${waitingDetail}`;
  const localTurnRef = useRef<LocalTurnStream | null>(null);
  const localTurnSequenceRef = useRef(0);
  // Live session id — initialized from the prop and updated the first time
  // we lazy-create a session (from either a paste or a Send click). Shared
  // between the media provider and the send path so they can't disagree.
  const liveSessionIdRef = useRef<string | null>(sessionId ?? null);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(sessionId ?? null);
  const [pinned, setPinned] = useState<{
    id: string;
    provider: import('@bendyline/gezel').ProviderName;
    model?: string | undefined;
  }>();
  useEffect(() => {
    if (!liveSessionId) return;
    let disposed = false;
    void api
      .getChatSession(liveSessionId)
      .then((s) => {
        if (!disposed && s?.providerName)
          setPinned({ id: liveSessionId, provider: s.providerName, model: s.model });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [liveSessionId]);
  const processing = useProcessing(
    pinned?.id === liveSessionId ? pinned : recipientGezels?.find((g) => g.id === gezelId),
    false,
  );
  useEffect(() => {
    const nextSessionId = sessionId ?? null;
    const previousSessionId = liveSessionIdRef.current;
    liveSessionIdRef.current = nextSessionId;
    setLiveSessionId(nextSessionId);

    if (previousSessionId === nextSessionId) return;

    // The service turn belongs to its session, not to this mounted composer.
    // Leave it running when the user picks another (or a fresh) thread, but
    // detach the session-local event reader and controls from the new address.
    // The project timeline keeps receiving the old turn through its shared
    // event stream, and selecting that thread again rehydrates its live state
    // through the authoritative in-flight poll below.
    const localTurn = localTurnRef.current;
    if (localTurn && localTurn.sessionId !== nextSessionId) {
      localTurnRef.current = null;
      localTurn.controller.abort();
    }
    setStreaming(false);
    setServerInflight(false);
    setQueuedAhead(null);
    setWedged(null);
  }, [sessionId]);

  // The route preview is advisory until Send; the daemon recomputes the same
  // deterministic plan authoritatively for the turn. Debounce keeps typing
  // quiet, and a sequence guard prevents an older response repainting a newer
  // draft after network reordering.
  const intentPreviewSequence = useRef(0);
  const intentPreviewAddressRef = useRef(
    `${gezelId}\u0000${projectId}\u0000${liveSessionId ?? ''}`,
  );
  useEffect(() => {
    const message = intentPreviewText.trim();
    const sequence = ++intentPreviewSequence.current;
    const address = `${gezelId}\u0000${projectId}\u0000${liveSessionId ?? ''}`;
    const addressChanged = intentPreviewAddressRef.current !== address;
    intentPreviewAddressRef.current = address;

    // A suggestion belongs to the exact text it was computed for. While the
    // next preview is pending, the old plan must not turn Send into a launch.
    // Suggestions attach only on a fresh thread, where the Task key is. In
    // an ongoing one, "turn this into a slide deck" is a reply to the gezel,
    // and a suggestion would make Enter launch a task from those words.
    if (
      message.length < 8 ||
      parseOpenChatQuery(intentPreviewText) !== null ||
      !taskLaunchEnabled ||
      liveSessionId !== null
    ) {
      setIntentPreview(null);
      return;
    }
    if (addressChanged) setIntentPreview(null);
    if (!runtimeCapabilities().tasks) return;
    const timer = window.setTimeout(() => {
      void api
        .previewTurnIntent({
          message: intentPreviewText,
          gezelId,
          projectId,
          ...(liveSessionId ? { sessionId: liveSessionId } : {}),
        })
        .then((plan) => {
          if (intentPreviewSequence.current !== sequence) return;
          setIntentPreview(plan.visible ? { message, plan } : null);
        })
        // A failed preview leaves ordinary chat available; the daemon will
        // compute the route for the text that actually gets sent.
        .catch(() => {});
    }, 350 - TYPING_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [gezelId, intentPreviewText, liveSessionId, projectId, taskLaunchEnabled]);

  const createFreshSession = useCallback(async (): Promise<string> => {
    const created = await api.createChatSession({
      gezelId,
      projectId,
      ...(taskRef ? { taskRef } : {}),
      ...(stepId ? { stepId } : {}),
      ...(craftbookRef ? { craftbookRef } : {}),
      ...(subject ? { subject } : {}),
    });
    liveSessionIdRef.current = created.id;
    setLiveSessionId(created.id);
    onSessionCreated?.(created.id);
    return created.id;
  }, [gezelId, projectId, taskRef, stepId, craftbookRef, subject, onSessionCreated]);

  const ensureSessionId = useCallback(
    async (startedFresh: boolean): Promise<string> => {
      if (liveSessionIdRef.current) return liveSessionIdRef.current;
      // A draft the user opened as "new thread" means it: skip the reuse probe
      // below, which exists for the opposite case (typing before the picker's
      // auto-pick landed) and would otherwise silently drop the message into
      // whatever thread happened to be newest.
      // The draft only learns it is a fresh thread once the server has filed
      // it, so the parent's explicit choice has to count on its own: a short
      // message sent right after New thread on a phone went into the newest
      // old thread, pinned to the model that thread started with (2026-09-30).
      if (startedFresh) return createFreshSession();
      // Look for an existing unarchived session before creating a fresh
      // one. The user-facing bug this protects: if the user navigates
      // (Home → back to Chat) and types fast enough that the
      // SessionSwitcher's auto-pick effect hasn't populated `sessionId`
      // yet, this path used to unconditionally create a NEW session —
      // splitting one user-perceived conversation across two records.
      //
      // When task-scoped, scope the reuse probe to this task's sessions
      // so we don't grab an unrelated (gezel, project) session.
      try {
        if (taskRef) {
          const parsed = parseTaskRef(taskRef);
          if (parsed) {
            const res = await api.listTaskSessions(parsed.projectId, parsed.num);
            const existing = res.sessions.find((s) => !s.archived && s.gezelId === gezelId);
            if (existing) {
              liveSessionIdRef.current = existing.id;
              setLiveSessionId(existing.id);
              onSessionCreated?.(existing.id);
              return existing.id;
            }
          }
        } else {
          // A document's composer reuses only a thread about that document,
          // and a craftbook's only a thread about that craftbook.
          const res = await api.listChatSessions({
            gezelId,
            projectId,
            ...(subjectKeys?.length ? { subjectKeys } : {}),
            ...(craftbookRef ? { craftbookRef } : {}),
          });
          // Ordinary chat must never reuse a task/craftbook handoff session.
          // The SessionSwitcher applies the same boundary, but this fallback
          // also has to enforce it for the fast-type race before auto-pick.
          const existing = res.sessions.find(
            (s) =>
              !s.archived &&
              (craftbookRef ? s.craftbookRef === craftbookRef : !isTaskOrCraftbookSession(s)),
          );
          if (existing) {
            liveSessionIdRef.current = existing.id;
            setLiveSessionId(existing.id);
            onSessionCreated?.(existing.id);
            return existing.id;
          }
        }
      } catch {
        /* fall through to create */
      }
      return createFreshSession();
    },
    [gezelId, projectId, taskRef, subjectKeys, craftbookRef, createFreshSession, onSessionCreated],
  );

  // Media belongs to the draft, in the `message_files/` companion beside its
  // `message.md` — the same shape every other squisq document here uses. A
  // paste into an empty composer is what brings the draft into being, so the
  // provider creates one on demand rather than assuming an id. Stable across
  // draft switches: rebuilding it would revoke blob URLs the editor is still
  // showing.
  const mediaProvider = useMemo(
    () =>
      createPromptDraftMediaProvider({
        projectId,
        getDraftId: () => draftIdRef.current,
        ensureDraftId: async () => {
          const id = await draftEnsureRef.current();
          draftNoteFileRef.current();
          return id;
        },
      }),
    [projectId],
  );

  // Abort any in-flight SSE stream when this composer unmounts. Without
  // this, the held connection counts against Chromium's 6-per-origin
  // limit and a few stuck streams will lock up other requests. Also
  // revoke any cached blob URLs the media provider handed out.
  useEffect(() => {
    return () => {
      localTurnRef.current?.controller.abort();
      localTurnRef.current = null;
      mediaProvider.dispose();
    };
  }, [mediaProvider]);

  const settleLocalTurn = useCallback(
    (turnId: number, opts: { abort?: boolean; serverIdle?: boolean } = {}) => {
      const localTurn = localTurnRef.current;
      if (!localTurn || localTurn.id !== turnId) return;
      localTurnRef.current = null;
      if (opts.abort) localTurn.controller.abort();
      setStreaming(false);
      setQueuedAhead(null);
      if (opts.serverIdle) setServerInflight(false);
    },
    [],
  );

  const syncInflight = useCallback(
    async (targetSessionId: string, shouldApply?: () => boolean): Promise<void> => {
      // Only an authoritative read that STARTED after this local send was
      // accepted may reconcile a missed terminal SSE event. An older idle
      // request can otherwise return late and clear a newer turn.
      const localAtStart = localTurnRef.current;
      const acceptedTurnId =
        localAtStart?.sessionId === targetSessionId && localAtStart.accepted
          ? localAtStart.id
          : null;
      const result = await api.getChatSessionInflight(targetSessionId);
      if (shouldApply && !shouldApply()) return;
      if (liveSessionIdRef.current !== targetSessionId) return;

      // Ignore a result tied to a local turn that completed or was replaced
      // while the request was in flight. Its state is already stale.
      if (acceptedTurnId !== null && localTurnRef.current?.id !== acceptedTurnId) {
        return;
      }

      const inflight = result.inflight !== null;
      setServerInflight(inflight);
      if (!inflight && acceptedTurnId !== null) {
        // The service has finished, but the finite session SSE missed `done`.
        // Abort that reader so it releases its Chromium connection slot too.
        settleLocalTurn(acceptedTurnId, { abort: true, serverIdle: true });
      }
    },
    [settleLocalTurn],
  );

  // Reconcile with the service even when this component did not initiate
  // the turn. A short poll is intentionally scoped to the active session;
  // it also heals missed SSE `done` events after a renderer reconnect.
  useEffect(() => {
    if (!liveSessionId) {
      setServerInflight(false);
      return;
    }
    let disposed = false;
    const sync = async () => {
      try {
        if (!disposed) await syncInflight(liveSessionId, () => !disposed);
      } catch {
        // A transient status-read failure must not clear a known running
        // turn and expose Send while the server may still be busy.
      }
    };
    void sync();
    // Paused while the window is hidden; it reconciles at once when shown.
    const stop = setVisibleInterval(() => void sync(), 2_000);
    return () => {
      disposed = true;
      stop();
    };
  }, [liveSessionId, syncInflight]);

  const turnActive = streaming || serverInflight;
  // Keep Escape handling live for the composer's whole lifetime. Installing
  // the listener only after `turnActive` flips true leaves a commit-to-effect
  // gap where the Stop button is already visible but Escape does nothing.
  const turnActiveRef = useRef(turnActive);
  turnActiveRef.current = turnActive;
  const openCommandQueryRef = useRef(openCommandQuery);
  openCommandQueryRef.current = openCommandQuery;

  /**
   * Mention provider — backs both the WYSIWYG `@` popover and the Raw
   * Monaco completion. Project chats pass their projectId so the roster
   * gets grouped (voorman → assignees → team); the Meester chat passes
   * `"default"` and effectively gets the full team roster.
   */
  const mentionProvider = useCallback(
    async (query: string): Promise<MentionCandidate[]> => {
      if (!mentionsEnabled) return [];
      try {
        const res = await api.listMentionCandidates({ projectId, query });
        return res.candidates.map((c) => ({
          id: c.id,
          // In boring mode the chip + inserted mention label use the
          // role-based name; the underlying id (gezel:<id>) is
          // unchanged so existing fan-out / parsing keeps working.
          label: roleBasedNameOnlyMode && c.roleBasedName ? c.roleBasedName : c.label,
          // Every gezel mention namespaces as `gezel` — the only kind of
          // mention we surface today. When we add issue/task mentions,
          // have the server tag each candidate and pass `c.scheme`
          // through instead of hard-coding.
          scheme: 'gezel',
          ...(c.description ? { description: c.description } : {}),
          ...(c.group ? { group: c.group } : {}),
        }));
      } catch {
        return [];
      }
    },
    [projectId, roleBasedNameOnlyMode, mentionsEnabled],
  );

  useEffect(() => {
    const state: ComposerTurnState = error
      ? 'error'
      : queuedAhead !== null
        ? 'queued'
        : turnActive
          ? 'streaming'
          : 'idle';
    onTurnStateChange?.(state, error ?? undefined);
  }, [turnActive, queuedAhead, error, onTurnStateChange]);

  // Stable identity so Squisq's [markdownSource, onChange] effect doesn't
  // re-fire every render. Refs aren't sufficient on their own (the parent
  // still re-renders) — the useState bail-out via the functional updater
  // prevents a cascade when the mention list hasn't changed.
  const promptAssistNoteEditRef = useRef<(text: string) => void>(() => {});
  const handleDraftChange = useCallback(
    (source: string) => {
      const prevLen = prevDraftLenRef.current;
      prevDraftLenRef.current = source.length;
      const sourceChanged = draftRef.current !== source;
      const wasEmpty = !draftRef.current.trim();
      draftRef.current = source;
      draftUpdateRef.current(source);
      if (sourceChanged) draftEditVersionRef.current += 1;
      if (sourceChanged) promptAssistNoteEditRef.current(source);
      // A queued request can be edited; one the person erased is withdrawn.
      if (sourceChanged && !source.trim()) cancelQueuedForReady();
      setDraftNonEmpty(source.trim().length > 0);
      // Starting or emptying the draft shows at once, and so does the first
      // edit under a shown suggestion (it belongs to the text it was computed
      // for, so it goes now). Other edits settle.
      const shown = intentPreviewRef.current;
      const suggestionOutdated = shown !== null && shown.message !== source.trim();
      if (suggestionOutdated) setIntentPreview(null);
      if (wasEmpty !== !source.trim() || suggestionOutdated) setPreviewTextNow(source);
      else setPreviewTextSoon(source);
      setOpenCommandQuery(parseOpenChatQuery(source));
      // Terminal escape: user typed `> ` (markdown blockquote / shell
      // sigil) as the very start of a fresh draft. Hand the rest off
      // to the parent which will flip the compose surface into
      // terminal mode and seed the input with `seed`. We don't update
      // `mentioned` here — the ChatComposer is about to unmount.
      if (onTerminalEscape && prevLen <= 2) {
        const trimmed = source.trimStart();
        const m = trimmed.match(/^>\s+([^\n]*)/);
        if (m) {
          // The keystrokes move to the terminal composer. Drop the stored
          // draft too, or flipping back to chat later restores the `> ` sigil
          // the user already spent on the handoff.
          void draftDiscardRef.current();
          onTerminalEscape((m[1] ?? '').trim());
          return;
        }
      }
      const next = extractMentionTokens(source);
      setMentioned((prev) => (sameMentionTokens(prev, next) ? prev : next));
    },
    [onTerminalEscape, cancelQueuedForReady, setPreviewTextNow, setPreviewTextSoon],
  );

  // The task dialog's brief is this draft under another name. Its edits land
  // here as text and persistence only, never through `handleDraftChange`:
  // a brief that starts with `> ` must not fire the terminal escape. The
  // editor behind the modal is reseeded once, when the dialog closes, rather
  // than remounted on every keystroke.
  const briefEditedRef = useRef(false);
  const applyBriefEdit = useCallback(
    (text: string) => {
      if (draftRef.current === text) return;
      draftRef.current = text;
      draftUpdateRef.current(text);
      draftEditVersionRef.current += 1;
      prevDraftLenRef.current = text.length;
      setDraftNonEmpty(text.trim().length > 0);
      setPreviewTextNow(text);
      setOpenCommandQuery(parseOpenChatQuery(text));
      const next = extractMentionTokens(text);
      setMentioned((previous) => (sameMentionTokens(previous, next) ? previous : next));
      briefEditedRef.current = true;
    },
    [setPreviewTextNow],
  );
  // A rewrite from the sparkle menu, or its undo: the text the person will
  // send, as if typed, with the editor reseeded to show it.
  const replaceDraftText = useCallback(
    (text: string) => {
      draftRef.current = text;
      draftUpdateRef.current(text);
      draftEditVersionRef.current += 1;
      prevDraftLenRef.current = text.length;
      setDraftNonEmpty(text.trim().length > 0);
      setPreviewTextNow(text);
      setOpenCommandQuery(parseOpenChatQuery(text));
      const next = extractMentionTokens(text);
      setMentioned((previous) => (sameMentionTokens(previous, next) ? previous : next));
      setEditorRevision((revision) => revision + 1);
    },
    [setPreviewTextNow],
  );
  const promptAssist = useComposerPromptAssist({
    projectId,
    gezelId,
    imageModelId: imageSettings.enabled ? imageSettings.model?.id : undefined,
    getText: () => draftRef.current,
    replaceText: replaceDraftText,
    onError: setError,
  });
  promptAssistNoteEditRef.current = promptAssist.noteEdit;
  const closeTaskDialog = useCallback(() => {
    setTaskDialogOpen(false);
    if (!briefEditedRef.current) return;
    briefEditedRef.current = false;
    setEditorRevision((revision) => revision + 1);
  }, []);

  // Progressive STT returns one finalized fragment per self-contained audio
  // segment. Append each fragment to whatever is currently in the editor so
  // narration extends an existing prompt and never replaces typing that
  // happened while the microphone was live. Return the merged source so the
  // toolbar bridge can update Squisq without remounting the editor (and the
  // still-recording microphone button along with it).
  const appendNarratedText = useCallback(
    (text: string): string | null => {
      const spoken = text.trim();
      if (!spoken) return null;
      const current = draftRef.current;
      const merged = `${current}${current && !/\s$/.test(current) ? ' ' : ''}${spoken}`;
      draftRef.current = merged;
      draftUpdateRef.current(merged);
      draftEditVersionRef.current += 1;
      prevDraftLenRef.current = merged.length;
      setDraftNonEmpty(true);
      setPreviewTextNow(merged);
      setOpenCommandQuery(parseOpenChatQuery(merged));
      const next = extractMentionTokens(merged);
      setMentioned((previous) => (sameMentionTokens(previous, next) ? previous : next));
      return merged;
    },
    [setPreviewTextNow],
  );

  const beginDraftSubmission = useCallback(
    (opts: { allowEmpty?: boolean } = {}): ComposerDraftSnapshot | null => {
      if (draftSubmissionPendingRef.current) return null;
      const source = draftRef.current;
      // An attached task is a complete request on its own; the words are
      // optional then.
      if (!source.trim() && !opts.allowEmpty) return null;
      draftSubmissionPendingRef.current = true;
      setDraftSubmissionPending(true);
      return { source, editVersion: draftEditVersionRef.current };
    },
    [],
  );

  const finishDraftSubmission = useCallback(() => {
    draftSubmissionPendingRef.current = false;
    setDraftSubmissionPending(false);
  }, []);

  /**
   * Clear only the exact draft the daemon accepted. The editor stays mounted
   * throughout session creation and POST, so failures preserve its source,
   * attachment nodes, selection, and undo history without a lossy rebuild.
   * If the user edits while the request is pending, that newer draft wins.
   */
  const clearAcceptedDraft = useCallback(
    (snapshot: ComposerDraftSnapshot) => {
      if (
        draftEditVersionRef.current !== snapshot.editVersion ||
        draftRef.current !== snapshot.source
      ) {
        return;
      }
      draftRef.current = '';
      prevDraftLenRef.current = 0;
      setDraftNonEmpty(false);
      setPreviewTextNow('');
      // Cleared in the same batch as the text, not by the debounced preview
      // effect a render later: an attached task was just cleared too, and a
      // render that still held the old plan would re-attach it — and create a
      // ghost draft for the message that just went out.
      setIntentPreview(null);
      setOpenCommandQuery(null);
      setEditorRevision((revision) => revision + 1);
      setMentioned([]);
    },
    [setPreviewTextNow],
  );

  const openSuggestions = useMemo(
    () =>
      openCommandQuery === null
        ? []
        : openChatSuggestions(openCommandQuery, recentReferences).filter(
            (suggestion) =>
              runtimeCapabilities().externalFolders || suggestion.target.type !== 'folder',
          ),
    [openCommandQuery, recentReferences],
  );

  const executeOpenTarget = useCallback(
    async (selectedTarget?: OpenChatTarget) => {
      const draftSnapshot = beginDraftSubmission();
      if (!draftSnapshot) return;
      const query = parseOpenChatQuery(draftSnapshot.source);
      const target =
        selectedTarget ?? (query === null ? null : resolveOpenChatTarget(query, recentReferences));
      if (!target) {
        setError(
          query
            ? `No recent file matches “${query}”. Choose a suggestion or use workspace or artifacts.`
            : 'Choose workspace, artifacts, or a recent file.',
        );
        finishDraftSubmission();
        return;
      }

      setError(null);
      try {
        if (target.type === 'folder') {
          if (!runtimeCapabilities().externalFolders) {
            throw new Error('Open folders from the project’s Workspace or Artifacts tab.');
          }
          await api.revealProject(projectId, target.folder);
        } else if (onOpenReference) {
          onOpenReference(target.reference);
        } else {
          throw new Error('Recent file opening is unavailable in this chat.');
        }
        void draftDiscardRef.current();
        clearAcceptedDraft(draftSnapshot);
      } catch (err) {
        setError(`Open failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        finishDraftSubmission();
      }
    },
    [
      beginDraftSubmission,
      clearAcceptedDraft,
      finishDraftSubmission,
      onOpenReference,
      projectId,
      recentReferences,
    ],
  );

  // Project-chat pivot. When the draft picks up an @-mention for a gezel
  // OTHER than the current primary, fire `onPivotToMention(firstOther.id)`
  // so the parent can switch the active chip + session switcher to the
  // mentioned gezel. After the parent reacts, `gezelId` (this primary)
  // becomes the mentioned id; on the next render the mention dedup filter
  // in the TO line hides the chip automatically, so we don't fire the
  // pivot a second time. Strict equality on the (gezelId, mentioned)
  // pair so a stable draft with a single @-mention doesn't keep firing.
  // Surfaces without `onPivotToMention` wired (the meester chat) keep
  // the existing fan-out semantics.
  const lastPivotedToRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onPivotToMention || !mentionsEnabled) {
      lastPivotedToRef.current = null;
      return;
    }
    const firstOther = mentioned.find(
      (m) => m.id !== gezelId && (!m.projectId || m.projectId === projectId),
    );
    if (!firstOther) {
      lastPivotedToRef.current = null;
      return;
    }
    if (lastPivotedToRef.current === firstOther.id) return;
    lastPivotedToRef.current = firstOther.id;
    onPivotToMention(firstOther.id);
  }, [mentioned, gezelId, projectId, onPivotToMention, mentionsEnabled]);

  const send = useCallback(async () => {
    // `/open` is renderer-local: never create a session or send the command to
    // the model. It also remains useful while AI engagement is turned off.
    if (parseOpenChatQuery(draftRef.current) !== null) {
      await executeOpenTarget();
      return;
    }
    if (!gezelId || turnActive) return;
    if (engagementOff) return;
    if (waitingForModel) {
      // Nothing can answer yet. Where the surface promised to hold a first
      // request, hold it: it goes out when the wait ends.
      const launch = taskLaunch.attached;
      const sendable = launch ? taskLaunch.readiness.ready : draftRef.current.trim().length > 0;
      if (sendWhenReady && sendable) setQueuedForReady(true);
      return;
    }
    // An ordinary send also retires a flag left by a window that closed
    // before the model arrived.
    cancelQueuedForReady();
    // The attachment effect may not yet have cleared an obsolete suggestion.
    // User-picked tasks survive edits; inferred tasks need a matching preview.
    const attachedLaunch =
      taskLaunch.attached?.origin === 'suggested' &&
      (!turnIntentPlan || intentPreview?.message !== draftRef.current.trim())
        ? null
        : taskLaunch.attached;
    if (attachedLaunch && !taskLaunch.readiness.ready) return;
    const draftSnapshot = beginDraftSubmission({ allowEmpty: attachedLaunch !== null });
    if (!draftSnapshot) return;
    const userText = draftSnapshot.source.trim();
    setError(null);
    setQueuedAhead(null);

    // Whether the person asked for a new thread, read before this send files
    // its draft. A draft filed with no session yet also reads as a fresh
    // thread, so reading it after `ensureDraft` sent a message meant for the
    // open conversation into a new one whenever a render landed in between.
    const startedFresh = draftFreshThreadRef.current || freshThreadRef.current;

    // Settle the draft before it becomes a message: the service reads its
    // files to resolve the refs, and it stamps the sent record from what is
    // on disk, not from what the editor happens to hold.
    let sentDraftId: string | undefined;
    try {
      await draft.flush();
      sentDraftId = (await draft.ensureDraft()) ?? undefined;
    } catch {
      // A draft that could not be saved must not block the message. The text
      // is right here and sending it is what the user asked for.
      sentDraftId = undefined;
    }

    let activeSessionId: string;
    try {
      activeSessionId = await ensureSessionId(startedFresh);
      const session = await api.getChatSession(activeSessionId);
      if (!session?.providerName)
        throw new Error('Check the AI connection and try again. Your message is still here.');
      if (attachedLaunch?.craftbookId === 'review-reply-batch') {
        const project = await callRead(api, 'getProject', [projectId]);
        const log =
          project.projectType?.id === 'customer-voice'
            ? await api.readProjectWorkspaceFile(projectId, 'feedback.json').catch(() => null)
            : null;
        if (!hasPendingReview(log?.content)) throw new Error(missingReviewMessage);
      }
      const recipients =
        attachedLaunch || !mentionsEnabled || !runtimeCapabilities().multiRecipientChat
          ? []
          : [
              ...new Set([
                ...extractMentions(userText),
                ...additionalRecipientIds,
                ...(passiveCcGezelIds ?? []),
              ]),
            ].filter((id) => id !== gezelId);
      const others = await Promise.all(recipients.map((id) => api.getGezel(id)));
      const routes = attachedLaunch
        ? [
            attachedLaunch.assignee?.kind === 'gezel'
              ? await api.getGezel(attachedLaunch.assignee.gezelId)
              : {},
          ]
        : [{ provider: session?.providerName, model: session?.model }, ...others];
      if (
        !(await processing.authorize(
          attachedLaunch ? 'run this plan' : 'answer your message',
          [
            'Your message, attachments, conversation context and relevant project information, including files accessed by tools.',
            `Project · ${projectId}`,
            ...Array.from(
              userText.matchAll(/!?\[([^\]]*)\]\(([^)]+)\)/g),
              (m) => `Linked item · ${m[1] || m[2]?.split(/[?#]/)[0]?.split('/').pop()}`,
            ),
            ...others.map((g) => `Also shared with ${g.name}`),
            attachedLaunch?.craftbookName,
          ]
            .filter(Boolean)
            .join(' '),
          routes,
          imageSettings.enabled &&
            processing.config?.imageProvider &&
            ['openai', 'copilot', 'codex-cli', 'gemini'].includes(processing.config.imageProvider)
            ? [processing.config.imageProvider]
            : [],
        ))
      ) {
        finishDraftSubmission();
        return;
      }
      if (
        !attachedLaunch &&
        (!processing.target?.local ||
          others.length ||
          session.providerName !== processing.target.provider)
      ) {
        const current = await api.getChatSession(activeSessionId);
        if (current.providerName !== session.providerName || current.model !== session.model)
          throw new Error('The AI destination changed. Please review it and try again.');
      }
      await connectorStripRef.current?.beforeSend(userText);
    } catch (err) {
      setError(humanizeTransportError(apiErrorMessage(err)));
      finishDraftSubmission();
      return;
    }

    // An attached task: the daemon creates it from this message and answers
    // with a receipt. No model turn, so no event stream to follow — and no
    // mention fan-out either, since a launch is not a message to a crowd.
    // A failure keeps the draft, the attachment, and the editor intact.
    if (attachedLaunch) {
      try {
        const { task, userMessage } = await api.launchTaskFromChatSession(activeSessionId, {
          message: userText,
          ...(sentDraftId ? { draftId: sentDraftId } : {}),
          launch: launchRequestBody(attachedLaunch),
        });
        if (sentDraftId) draft.markSent();
        clearAcceptedDraft(draftSnapshot);
        taskLaunch.clearAfterSend();
        if (userText) {
          publishOptimisticUserMessage({
            sessionId: activeSessionId,
            gezelId,
            projectId,
            content: sentDraftId ? rewritePromptDraftFileRefs(userText, sentDraftId) : userText,
            at: userMessage.at,
            expectsTurn: false,
          });
        }
        taskLaunchProps?.onLaunched?.(task);
      } catch (err) {
        setError(humanizeTransportError(apiErrorMessage(err)));
      } finally {
        finishDraftSubmission();
      }
      return;
    }

    const localTurnId = ++localTurnSequenceRef.current;
    const ctrl = new AbortController();
    localTurnRef.current = {
      id: localTurnId,
      sessionId: activeSessionId,
      controller: ctrl,
      accepted: false,
    };
    const streamPromise = (async () => {
      // Reconnect-with-backoff. A transient socket break mid-turn (daemon
      // restart, dropped h2 connection — every SSE stream in the renderer
      // multiplexes over one connection, so one GOAWAY kills them all)
      // used to surface Chromium's raw `TypeError: network error` in the
      // composer with no retry, even though the turn usually completes
      // fine server-side. The event bus replays the in-flight turn's
      // history on resubscribe, so reconnecting is lossless; `toolsSeen`
      // dedupes the replayed prefix so onToolActivity doesn't re-fire.
      // The 10s keepalive (server pings at 1Hz) catches silently-dead
      // sockets the same way the timeline envelope streams do. If the
      // turn finished while we were disconnected the replay history is
      // already cleared and no `done` will arrive — the 2s syncInflight
      // poll settles the turn and aborts this reader.
      const maxReconnects = 5;
      let reconnects = 0;
      let toolsSeen = 0;
      while (true) {
        let toolsThisConnection = 0;
        try {
          for await (const event of streamChatEvents({
            url: api.sessionEventsUrl(activeSessionId),
            headers: api.authHeader(),
            signal: ctrl.signal,
            fetch: api.getFetch(),
            keepaliveTimeoutMs: 10_000,
          })) {
            if (localTurnRef.current?.id !== localTurnId) return;
            if (event.type === 'tool') {
              toolsThisConnection += 1;
              if (toolsThisConnection <= toolsSeen) continue;
              toolsSeen = toolsThisConnection;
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
                ...(event.diff !== undefined ? { diff: event.diff } : {}),
                ...(event.addedLines !== undefined ? { addedLines: event.addedLines } : {}),
                ...(event.removedLines !== undefined ? { removedLines: event.removedLines } : {}),
                ...(event.card ? { card: event.card } : {}),
                projectId,
              };
              onToolActivity?.(tool);
            } else if (event.type === 'error') {
              // A failed turn is the timeline's to show: the live bubble and
              // the "Last turn failed" card carry it with Retry and setup
              // actions. Repeating it here put the same sentence on screen
              // three times. The composer keeps only what the timeline never
              // sees — a send or event stream that could not reach the daemon.
              setQueuedAhead(null);
            } else if (event.type === 'done') {
              settleLocalTurn(localTurnId, { serverIdle: true });
              return;
            } else if (event.type === 'queued') {
              // Service only fires this after a >200ms wait, so no
              // debouncing needed here — flip to queued immediately.
              setQueuedAhead(event.aheadOf);
            } else if (event.type === 'delta') {
              // First delta means the provider actually started this
              // turn — clear the queued indicator. setState with null
              // when already null is a no-op, so we can fire
              // unconditionally and keep the closure simple.
              setQueuedAhead(null);
            }
            // complete is rendered by the parent timeline via its
            // project/global SSE stream — we don't need to handle it here.
          }
          return;
        } catch (err) {
          if ((err as Error).name === 'AbortError') {
            settleLocalTurn(localTurnId);
            return;
          }
          if (localTurnRef.current?.id !== localTurnId) return;
          reconnects += 1;
          if (reconnects > maxReconnects) {
            console.warn('[ChatComposer] chat event stream lost, giving up:', err);
            setError(humanizeTransportError((err as Error).message));
            settleLocalTurn(localTurnId);
            return;
          }
          const backoffMs = Math.min(500 * 2 ** (reconnects - 1), 5_000);
          console.warn(
            `[ChatComposer] chat event stream lost (reconnect ${reconnects}/${maxReconnects} in ${backoffMs}ms):`,
            err,
          );
          await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
          if (ctrl.signal.aborted || localTurnRef.current?.id !== localTurnId) return;
        }
      }
    })();

    try {
      // Pull any `@[Name](gezel:id)` mentions out of the draft so the
      // service can fan out to each mentioned gezel's own session. The
      // primary recipient (`gezelId`) is excluded server-side — no
      // double-delivery if the user @-mentioned the current chat target.
      const mentionIds = [
        ...new Set([...extractMentions(userText), ...additionalRecipientIds]),
      ].filter((id) => id !== gezelId);
      // Passive CC bundle (project-chat voorman-CC after a pivot).
      // Filter out the primary just in case the parent passed it
      // through stale state — sending a CC to yourself is a no-op
      // server-side but a confusing transcript ghost client-side.
      const ccIds = (passiveCcGezelIds ?? []).filter((id) => id && id !== gezelId);
      const body: {
        message: string;
        mentions?: string[];
        passiveCcGezelIds?: string[];
        draftId?: string;
        turnIntent?: 'auto' | 'off';
        imageSettings?: ImageSettings;
        imageCues?: 'auto' | 'off';
      } = { message: userText };
      if (mentionsEnabled && runtimeCapabilities().multiRecipientChat && mentionIds.length > 0)
        body.mentions = mentionIds;
      if (mentionsEnabled && runtimeCapabilities().multiRecipientChat && ccIds.length > 0)
        body.passiveCcGezelIds = ccIds;
      if (sentDraftId) body.draftId = sentDraftId;
      // The person turned down the task the daemon suggested for this
      // message; a plain send must not have the daemon re-derive it.
      if (taskLaunchEnabled && taskLaunch.suggestionDismissed()) body.turnIntent = 'off';
      if (imageSettings.enabled) Object.assign(body, imageSettings.sendFields(userText));
      await api.sendToChatSession(activeSessionId, body);
      const acceptedTurn = localTurnRef.current;
      if (acceptedTurn?.id === localTurnId) {
        acceptedTurn.accepted = true;
        setStreaming(true);
        // Fast mock/local turns can finish before their `done` frame reaches
        // this renderer. Reconcile immediately instead of waiting 2s for the
        // periodic poll.
        void syncInflight(activeSessionId).catch(() => {
          /* the periodic poll remains the recovery path */
        });
      }
      // Forget the draft BEFORE clearing the editor: the clear remounts the
      // editor, which reports its now-empty content, and a draft still being
      // tracked at that moment would be saved over with nothing.
      if (sentDraftId) draft.markSent();
      clearAcceptedDraft(draftSnapshot);
      publishOptimisticUserMessage({
        sessionId: activeSessionId,
        gezelId,
        projectId,
        // The bubble paints before the persisted message arrives, so it needs
        // the same rewrite the service performs — otherwise a just-sent image
        // shows broken for a beat.
        content: sentDraftId ? rewritePromptDraftFileRefs(userText, sentDraftId) : userText,
        at: new Date().toISOString(),
      });
      // CC fires once per pivot; tell the parent to drop the list so
      // the next non-pivoting message doesn't carry it forward.
      if (ccIds.length > 0) onPassiveCcConsumed?.();
    } catch (err) {
      ctrl.abort();
      settleLocalTurn(localTurnId);
      const raw = apiErrorMessage(err);
      if (/already in flight/i.test(raw)) {
        // A previous turn is stuck. Pull the details so we can show the
        // user what they're actually waiting on + offer a cancel button.
        try {
          const { inflight } = await api.getChatSessionInflight(activeSessionId);
          if (inflight) {
            setWedged({
              userText: inflight.userText,
              elapsedMs: inflight.elapsedMs,
              sessionId: activeSessionId,
            });
            setError(null);
          } else {
            setError(humanizeChatError(raw));
          }
        } catch {
          setError(humanizeChatError(raw));
        }
      } else {
        // The send POST failing is a renderer↔service transport problem
        // (or an HTTP error the client already labeled) — same treatment
        // as a broken event stream.
        setError(humanizeTransportError(raw));
      }
    } finally {
      finishDraftSubmission();
    }
    await streamPromise;
  }, [
    gezelId,
    projectId,
    turnActive,
    engagementOff,
    waitingForModel,
    sendWhenReady,
    setQueuedForReady,
    cancelQueuedForReady,
    beginDraftSubmission,
    clearAcceptedDraft,
    ensureSessionId,
    processing,
    finishDraftSubmission,
    settleLocalTurn,
    syncInflight,
    onToolActivity,
    additionalRecipientIds,
    mentionsEnabled,
    // Both are read at send-time on every invocation — without them
    // a pivot that updates `passiveCcGezelIds` after the composer
    // first mounted would still send with the stale (empty) list,
    // and `onPassiveCcConsumed` would call a frozen reference if
    // the parent ever swapped it out. The cb is fired only when
    // ccIds is non-empty, so adding it here can't trigger an extra
    // run on idle pivots.
    passiveCcGezelIds,
    onPassiveCcConsumed,
    executeOpenTarget,
    draft,
    intentPreview,
    turnIntentPlan,
    taskLaunch,
    taskLaunchEnabled,
    taskLaunchProps,
    imageSettings.enabled,
    imageSettings.sendFields,
  ]);

  // A window reloaded while the model downloads comes back with the request
  // it was holding. Read once the surface can queue again, which is also
  // when the download is known to still be running.
  useEffect(() => {
    if (!sendWhenReady || !readSendWhenReady()) return;
    queuedForReadyRef.current = true;
    setQueuedForReadyState(true);
  }, [sendWhenReady]);

  // The queue belongs to one request in one thread. Another recipient,
  // another thread or another draft is a different request, and nobody
  // pressed Send on that one. A draft arriving where there was none is the
  // composer filing (or reopening) the same words, so it keeps the queue.
  const queuedAddressRef = useRef({ gezelId, sessionId, selectedDraftId });
  useEffect(() => {
    const previous = queuedAddressRef.current;
    queuedAddressRef.current = { gezelId, sessionId, selectedDraftId };
    const moved =
      previous.gezelId !== gezelId ||
      previous.sessionId !== sessionId ||
      (previous.selectedDraftId !== undefined && previous.selectedDraftId !== selectedDraftId);
    if (moved) cancelQueuedForReady();
  }, [gezelId, sessionId, selectedDraftId, cancelQueuedForReady]);

  // The wait ended. Send what was queued, once: only a wait this composer
  // itself saw end counts, because "not waiting" is also what a mount reads
  // before the first-run answer is in.
  const sendRef = useRef(send);
  sendRef.current = send;
  const heldForModelRef = useRef(false);
  useEffect(() => {
    if (waitingForModel) {
      heldForModelRef.current = true;
      return;
    }
    if (!heldForModelRef.current) return;
    heldForModelRef.current = false;
    if (!queuedForReadyRef.current) return;
    setQueuedForReady(false);
    void sendRef.current();
  }, [waitingForModel, setQueuedForReady]);

  const cancelWedged = useCallback(async () => {
    if (!wedged) return;
    try {
      await api.cancelChatSessionTurn(wedged.sessionId);
    } catch (err) {
      setError(`Cancel failed: ${(err as Error).message}`);
      return;
    }
    setWedged(null);
    setError(null);
  }, [wedged]);

  const stopActiveTurn = useCallback(async () => {
    const sid = liveSessionIdRef.current;
    const localTurn = localTurnRef.current;
    if (localTurn) {
      localTurn.controller.abort();
      settleLocalTurn(localTurn.id);
    } else {
      setStreaming(false);
      setQueuedAhead(null);
    }
    if (!sid) {
      setServerInflight(false);
      return;
    }
    try {
      // The person's Stop: if this thread is working a task step, the task
      // pauses too, so nothing picks the step back up behind their back.
      await api.cancelChatSessionTurn(sid, { stopTask: true });
      setServerInflight(false);
      setError(null);
    } catch (err) {
      // Keep the authoritative busy state visible when cancellation did not
      // reach the service; the poll will clear it if the turn already ended.
      setError(`Cancel failed: ${(err as Error).message}`);
    }
  }, [settleLocalTurn]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // The `/open` menu is not a Radix layer, so nothing else dismisses it.
      // Close it first and mark the event handled: Escape closes what is on
      // top, and must not fall through to abandoning the reply underneath.
      if (openCommandQueryRef.current !== null) {
        event.preventDefault();
        setOpenCommandQuery(null);
        return;
      }
      if (
        !turnActiveRef.current ||
        draftSubmissionPendingRef.current ||
        // Back dismisses the overlay on top; it never abandons the reply
        // running underneath it.
        isBackDismiss(event)
      ) {
        return;
      }
      event.preventDefault();
      void stopActiveTurn();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stopActiveTurn]);

  /**
   * Mid-turn Nudge: queue the draft behind the running turn. The
   * service holds it as a pending-queue entry (ghost bubble in the
   * timeline, editable + discardable there) and merges contiguous
   * nudges into ONE follow-up turn when the current turn ends. No
   * local SSE or optimistic publish — the server's `queue_enqueued`
   * event reaches the timeline immediately, and this composer stays
   * "busy" through the merged turn via the inflight poll.
   */
  const queueNudge = useCallback(async () => {
    const sid = liveSessionIdRef.current;
    if (!runtimeCapabilities().queuedChat || !gezelId || !sid || engagementOff) return;
    const draftSnapshot = beginDraftSubmission();
    if (!draftSnapshot) return;
    const userText = draftSnapshot.source.trim();
    setError(null);
    await connectorStripRef.current?.beforeSend(userText);
    let sentDraftId: string | undefined;
    try {
      await draft.flush();
      sentDraftId = (await draft.ensureDraft()) ?? undefined;
    } catch {
      sentDraftId = undefined;
    }
    try {
      await api.sendToChatSession(sid, {
        message: userText,
        nudge: true,
        ...(sentDraftId ? { draftId: sentDraftId } : {}),
      });
      if (sentDraftId) draft.markSent();
      clearAcceptedDraft(draftSnapshot);
    } catch (err) {
      setError(humanizeChatError(apiErrorMessage(err)));
    } finally {
      finishDraftSubmission();
    }
  }, [
    gezelId,
    engagementOff,
    beginDraftSubmission,
    clearAcceptedDraft,
    finishDraftSubmission,
    draft,
  ]);

  /**
   * Interrupt: stop the running turn (partial reply is salvaged, same
   * as Stop) and send the draft immediately, ahead of any queued
   * nudges. Optimistically keep the composer busy — the old turn's
   * `cancelled`/`done` settles the local stream, and without the flag
   * the Send button could flash for up to 2s until the poll sees the
   * replacement turn.
   */
  const interruptWithDraft = useCallback(async () => {
    const sid = liveSessionIdRef.current;
    if (!runtimeCapabilities().queuedChat || !gezelId || !sid || engagementOff) return;
    const draftSnapshot = beginDraftSubmission();
    if (!draftSnapshot) return;
    const userText = draftSnapshot.source.trim();
    setError(null);
    await connectorStripRef.current?.beforeSend(userText);
    setServerInflight(true);
    let sentDraftId: string | undefined;
    try {
      await draft.flush();
      sentDraftId = (await draft.ensureDraft()) ?? undefined;
    } catch {
      sentDraftId = undefined;
    }
    try {
      await api.interruptChatSession(sid, {
        message: userText,
        ...(sentDraftId ? { draftId: sentDraftId } : {}),
      });
      if (sentDraftId) draft.markSent();
      clearAcceptedDraft(draftSnapshot);
      void syncInflight(sid).catch(() => {
        /* the periodic poll remains the recovery path */
      });
    } catch (err) {
      setError(humanizeChatError(apiErrorMessage(err)));
    } finally {
      finishDraftSubmission();
    }
  }, [
    gezelId,
    engagementOff,
    beginDraftSubmission,
    clearAcceptedDraft,
    finishDraftSubmission,
    syncInflight,
    draft,
  ]);

  // Submit routing. The mid-turn/idle decision must be made at keypress
  // time, not at handler-install time, so the stable handler below
  // dereferences this ref. Mid-turn the shortcut queues a nudge —
  // previously it silently did nothing.
  const submitRef = useRef<() => void>(() => {});
  submitRef.current = draftSubmissionPending
    ? () => {}
    : openCommandQuery !== null
      ? () => void executeOpenTarget()
      : turnActive
        ? () => void queueNudge()
        : () => void send();

  const setupDraftCollapsed =
    compact &&
    waitingStatus !== undefined &&
    !sessionId &&
    !setupDraftOpen &&
    !draftNonEmpty &&
    !draft.meta?.hasFiles &&
    !taskLaunch.attached &&
    !turnActive &&
    !queuedForReady &&
    !error &&
    !expanded;
  const setupActionKey = waitingForModel &&
    !engagementOff &&
    !queuedForReady &&
    waitingStatus === undefined && (
      <button
        type="button"
        className={
          compact
            ? 'gz-key gz-key--primary'
            : 'squisq-toolbar-button chat-composer-tool-btn chat-composer-tool-btn-word'
        }
        onClick={() =>
          window.dispatchEvent(new CustomEvent('gezel:navigate', { detail: { view: 'home' } }))
        }
      >
        {compact ? 'Set up AI' : 'Get started'}
      </button>
    );
  const submitActions =
    openCommandQuery !== null ? (
      <button
        type="button"
        className="chat-send-btn"
        data-testid="chat-open"
        onClick={() => void executeOpenTarget()}
        disabled={draftSubmissionPending}
        title="Open this folder or recent file (Enter)"
      >
        {draftSubmissionPending ? 'Opening…' : 'Open'}
      </button>
    ) : turnActive ? (
      <>
        {runtimeCapabilities().queuedChat && draftNonEmpty && !engagementOff && (
          <>
            <button
              type="button"
              className="chat-send-btn chat-nudge-btn"
              data-testid="chat-nudge"
              onClick={() => void queueNudge()}
              disabled={draftSubmissionPending}
              title="Queue for after this turn (Enter)"
            >
              Nudge
            </button>
            <button
              type="button"
              className="chat-interrupt-btn"
              data-testid="chat-interrupt"
              onClick={() => void interruptWithDraft()}
              disabled={draftSubmissionPending}
              title="Stop this turn and send now"
            >
              Interrupt
            </button>
          </>
        )}
        <button
          type="button"
          className="chat-stop-btn"
          onClick={() => void stopActiveTurn()}
          disabled={draftSubmissionPending}
          title="Stop generating (Escape)"
        >
          ■ Stop
        </button>
      </>
    ) : (
      <button
        type="button"
        className={
          compact ? 'chat-send-btn chat-send-btn-word' : 'chat-send-btn chat-send-btn-icon'
        }
        data-testid="chat-send"
        onClick={send}
        disabled={
          !gezelId ||
          engagementOff ||
          (waitingForModel && !sendWhenReady) ||
          draftSubmissionPending ||
          (taskLaunch.attached !== null && !taskLaunch.readiness.ready)
        }
        // The glyph replaced the label, so the button's whole
        // accessible name lives here — including the pending state,
        // which used to be readable on its face as "Sending…".
        aria-label={
          draftSubmissionPending
            ? taskLaunch.attached
              ? 'Starting…'
              : 'Sending…'
            : taskLaunch.attached
              ? 'Start the task'
              : 'Send'
        }
        aria-busy={draftSubmissionPending}
        title={
          engagementOff
            ? 'AI is disabled in Settings → General'
            : waitingForModel
              ? queuedForReady
                ? 'Queued: sends when the AI model is ready'
                : sendWhenReady
                  ? 'Enter to send as soon as the AI model is ready'
                  : `Can't send yet: ${waitingDetail}`
              : taskLaunch.attached && !taskLaunch.readiness.ready
                ? taskLaunch.readiness.reason
                : taskLaunch.attached
                  ? 'Enter to start the task with this message as its brief'
                  : 'Enter to send, Shift+Enter for newline'
        }
      >
        {compact ? (
          <span>
            {draftSubmissionPending
              ? taskLaunch.attached
                ? 'Starting…'
                : 'Sending…'
              : taskLaunch.attached
                ? 'Start task'
                : 'Send'}
          </span>
        ) : (
          <SubmitArrow />
        )}
      </button>
    );
  const modelStatus = waitingForModel && !engagementOff && (
    <div className="chat-composer-model-status">
      <output
        className={
          queuedForReady || sendWhenReady
            ? 'chat-composer-held chat-composer-held--queued'
            : 'chat-composer-held'
        }
        aria-live="polite"
        data-testid="chat-waiting-for-model"
        title={
          queuedForReady
            ? `Queued: ${queuedDetail}`
            : sendWhenReady
              ? `Sends when ready: ${waitingDetail}`
              : `Can't send yet: ${waitingDetail}`
        }
      >
        <span className="chat-composer-held-dot" aria-hidden="true" />
        <span className="chat-composer-held-text">
          {queuedForReady ? (
            <>
              <strong>Queued:</strong> {queuedDetail}
            </>
          ) : sendWhenReady ? (
            // Send is live here and holds the request, so "can't
            // send" would argue with the key beside it.
            <>
              <strong>Sends when ready:</strong> {waitingDetail}
            </>
          ) : (
            <>
              <strong>Can't send yet:</strong> {waitingDetail}
            </>
          )}
        </span>
      </output>
      {queuedForReady && (
        <button
          type="button"
          className="gz-link-button chat-composer-held-link"
          data-testid="chat-send-when-ready-cancel"
          onClick={cancelQueuedForReady}
        >
          Don't send
        </button>
      )}
      {!compact && setupActionKey}
    </div>
  );

  return (
    <div
      ref={composerRef}
      className="chat-composer"
      data-testid="chat-composer"
      data-compact-controls={compact ? (toolsOpen ? 'open' : 'closed') : undefined}
      data-setup-collapsed={setupDraftCollapsed || undefined}
      data-composer-expanded={expanded ? 'true' : undefined}
    >
      {processing.dialog}
      {!setupDraftCollapsed && !waitingForModel && processing.notice}
      {setupDraftCollapsed && (
        <button
          type="button"
          className="gz-key chat-composer-write-draft"
          onClick={() => {
            flushSync(() => setSetupDraftOpen(true));
            composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
          }}
        >
          Write a draft
        </button>
      )}
      <div className="chat-composer-body">
        {compact && !setupDraftCollapsed && modelStatus}
        {!runtimeCapabilities().background && turnActive && (
          <output className="chat-foreground-note">
            Keep Gezel open while it replies. Switching apps can stop the reply.
          </output>
        )}
        {engagementOff && (
          <div className="chat-composer-disabled-banner" role="alert">
            <span>AI disabled in Settings → General. Chat is paused.</span>
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('gezel:navigate', { detail: { view: 'settings' } }),
                )
              }
            >
              Open Settings
            </button>
          </div>
        )}
        {wedged && (
          <div className="chat-composer-wedged">
            <div className="chat-composer-wedged-head">
              <strong>Previous turn still running</strong>
              <span className="muted"> · {formatElapsed(wedged.elapsedMs)}</span>
            </div>
            <div className="chat-composer-wedged-preview">
              {wedged.userText.length > 180 ? `${wedged.userText.slice(0, 177)}…` : wedged.userText}
            </div>
            <div className="chat-composer-wedged-actions">
              <button type="button" onClick={() => void cancelWedged()}>
                Cancel stuck turn
              </button>
              <button type="button" className="subtle" onClick={() => setWedged(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="chat-composer-error" role="alert">
            <span className="chat-composer-error-mark" aria-hidden="true">
              ✗
            </span>
            <div className="chat-composer-error-text">
              {error}
              {setupAction && (
                <div>
                  <button
                    type="button"
                    className="gz-key"
                    onClick={() => {
                      const { target } = setupAction;
                      if (target.kind === 'home') {
                        window.dispatchEvent(
                          new CustomEvent('gezel:navigate', { detail: { view: 'home' } }),
                        );
                        return;
                      }
                      requestSettingsSection(target.section);
                      window.dispatchEvent(
                        new CustomEvent('gezel:navigate', {
                          detail: { view: 'settings', section: target.section },
                        }),
                      );
                    }}
                  >
                    {setupAction.label}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        {taskLaunch.attached && (
          <ComposerTaskBar
            launch={taskLaunch.attached}
            art={taskLaunch.art}
            readiness={taskLaunch.readiness}
            stale={taskLaunch.stale}
            pickable={taskLaunch.pickable}
            picking={taskLaunch.picking}
            onPickInput={(key, pick) => void taskLaunch.pickInput(key, pick)}
            onOpen={() => setTaskDialogOpen(true)}
            onDismiss={() => void taskLaunch.dismiss()}
            {...(runtimeCapabilities().background &&
            (nightShiftOn || taskLaunch.attached.tonight === true)
              ? {
                  onToggleTonight: () => {
                    const current = taskLaunch.attached;
                    if (!current) return;
                    void taskLaunch.attach({
                      ...current,
                      origin: 'user',
                      tonight: !current.tonight,
                    });
                  },
                }
              : {})}
          />
        )}
        {runtimeCapabilities().connections && (
          <ComposerConnectorStrip
            ref={connectorStripRef}
            projectId={projectId}
            text={intentPreviewText}
          />
        )}
        {imageSettings.enabled && <ComposerImageSettingsBar settings={imageSettings} />}
        {promptAssistEnabled && <ComposerReviewStrip assist={promptAssist} />}
        {showAddress && (
          <div className="chat-composer-to">
            <span className="chat-composer-to-label muted">To</span>
            <PersonLabel
              className="chat-composer-to-person"
              name={primaryRecipientName}
              roleTitle={!roleBasedNameOnlyMode && gezelRole ? plainRoleTitle(gezelRole) : null}
              face={
                <GezelIcon
                  svg={gezelIcon ?? null}
                  poppetje={gezelPoppetje}
                  iconOverride={gezelIconOverride}
                  name={primaryRecipientName}
                  size={18}
                />
              }
            />
            {additionalRecipients.map((recipient) => {
              const rendered = displayName(
                { name: recipient.name, roleBasedName: recipient.roleBasedName },
                roleBasedNameOnlyMode,
              );
              return (
                <span key={recipient.id} className="chat-composer-to-recipient">
                  <GezelIcon
                    svg={recipient.icon ?? null}
                    poppetje={recipient.poppetje}
                    iconOverride={recipient.iconOverride}
                    name={rendered}
                    size={18}
                  />
                  <span className="chat-composer-to-text">
                    <span className="chat-composer-to-name">{rendered}</span>
                    {!roleBasedNameOnlyMode && recipient.role && (
                      <span className="chat-composer-to-role">{recipient.role}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="chat-composer-recipient-remove"
                    aria-label={`Remove ${rendered} from recipients`}
                    title={`Remove ${rendered}`}
                    onClick={() =>
                      setAdditionalRecipientIds((current) =>
                        current.filter((recipientId) => recipientId !== recipient.id),
                      )
                    }
                  >
                    ×
                  </button>
                </span>
              );
            })}
            {(mentionsEnabled ? mentioned : [])
              .filter(
                (m) =>
                  (m.id !== gezelId || m.projectId !== undefined) &&
                  !additionalRecipientIds.includes(m.id),
              )
              .map((m) => (
                <span
                  key={m.rawId}
                  className="chat-composer-to-mention"
                  title={m.projectId ? `@${m.label} re: ${m.projectId}` : `@${m.label}`}
                >
                  @{m.label}
                </span>
              ))}
            {/* Who and which conversation are one line of context: as a second
              row, the thread picker made four layers of chrome before the
              text box. It wraps to its own line only when the row is full. */}
            {!threadBarInToolbar && !threadBarOwnRow && belowAddressLine && (
              <details className="chat-composer-to-thread chat-thread-history">
                <summary>Conversation history</summary>
                {belowAddressLine}
              </details>
            )}
            {recipientGezels && onPrimaryRecipientChange && recipientGezels.length > 0 && (
              <ChatRecipientPicker
                gezels={recipientGezels}
                primaryGezelId={gezelId}
                allowAdditionalRecipients={
                  mentionsEnabled && runtimeCapabilities().multiRecipientChat
                }
                additionalRecipientIds={additionalRecipientIds}
                roleBasedNameOnlyMode={roleBasedNameOnlyMode}
                onSelectPrimary={(nextGezelId) => {
                  setAdditionalRecipientIds([]);
                  onPrimaryRecipientChange(nextGezelId);
                }}
                onAddRecipient={(nextGezelId) =>
                  setAdditionalRecipientIds((current) =>
                    nextGezelId === gezelId || current.includes(nextGezelId)
                      ? current
                      : [...current, nextGezelId],
                  )
                }
              />
            )}
            {features?.expand !== false && (
              <ComposerExpandButton
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
                what="draft"
                testId="chat-composer-expand"
              />
            )}
            {addressLineTrailing}
          </div>
        )}
        {!threadBarInToolbar && (threadBarOwnRow || !showAddress) && belowAddressLine && (
          <details className="chat-thread-history">
            <summary>Conversation history</summary>
            {belowAddressLine}
          </details>
        )}
        <div className="chat-editor-wrap">
          {openCommandQuery !== null && (
            <div className="chat-open-command-menu" role="menu" aria-label="Open targets">
              <div className="chat-open-command-heading">
                <code>/open</code>
                <span>Project folders and recent chat files</span>
              </div>
              {openSuggestions.length > 0 ? (
                <div className="chat-open-command-items">
                  {openSuggestions.map((suggestion) => (
                    <button
                      key={suggestion.key}
                      type="button"
                      role="menuitem"
                      className="chat-open-command-item"
                      aria-label={
                        suggestion.target.type === 'folder'
                          ? `Open ${suggestion.target.folder} folder`
                          : `Open ${suggestion.label}`
                      }
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void executeOpenTarget(suggestion.target)}
                    >
                      <code>{suggestion.label}</code>
                      <span>{suggestion.description}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="chat-open-command-empty">No matching recent files.</p>
              )}
            </div>
          )}
          <EditorShell
            {...GEZEL_WRITE_CANVAS}
            {...gezelEditorHost()}
            ariaLabel="Message"
            // Squisq installs its placeholder on mount. Refresh it when the
            // recipient changes or the draft is reset, but never remount just
            // for new hint text: late crew metadata can change that hint during
            // input, before Squisq has reported the edit to draftRef. Picking or
            // removing a task happens in the dialog or the strip, not mid-typing.
            key={`${editorRevision}:${gezelId}:${pickedTask?.craftbookId ?? ''}`}
            initialMarkdown={draftRef.current}
            // Chat is a single-surface compose flow. Squisq's host mode keeps
            // it in Write and removes the document-oriented view button while
            // leaving one semantic hook for future chat-toolbar trimming.
            hostMode="chat"
            mediaProvider={attachmentsEnabled ? mediaProvider : null}
            mentionProvider={mentionProvider}
            {...(editorPlaceholder ? { placeholder: editorPlaceholder } : {})}
            imageDisplayMode="thumbnail"
            onChange={handleDraftChange}
            // Chat follows the conventional split: Enter submits, while
            // Shift+Enter falls through to Squisq's paragraph-break behavior.
            submitOnEnter={() => submitRef.current()}
            // Expanded, the shell fills the frame the CSS handed it rather
            // than growing with the text: a tall empty box that only fills
            // as you type would put the caret somewhere different on every
            // keystroke. Collapsed, it rests at about two lines and grows with
            // the draft: at three (120px) a 1280x720 window kept ten lines of
            // conversation above a mostly empty box.
            minHeight={expanded ? '100%' : '104px'}
            maxHeight={expanded ? '100%' : '50vh'}
            colorScheme={editorTheme}
            uxFont="var(--font-ui)"
            showPlayTab={false}
            showStatusBar={false}
            // The direct shortcuts upload into Squisq's accessory bin. Keep its
            // toggle available once populated and open the bin when the first
            // attachment arrives so non-image files have a visible home.
            showFilesToggle={attachmentsEnabled}
            {...CHAT_EDITOR_SHELL_PROPS}
            fullWidth
            thinMargins
            toolbarSlotAfterActions={
              attachmentsEnabled || threadBarInToolbar ? (
                <>
                  {attachmentsEnabled && (
                    <ChatAttachmentButtons mediaProvider={mediaProvider} onError={setError} />
                  )}
                  {threadBarInToolbar && (
                    <ComposerToolbarContext.Provider value>
                      <div className="chat-composer-toolbar-thread">{belowAddressLine}</div>
                    </ComposerToolbarContext.Provider>
                  )}
                  <span className="chat-composer-toolbar-spacer" aria-hidden="true" />
                </>
              ) : null
            }
            toolbarSlotRight={
              <>
                {/* Beside Send, so a held key always says why. A dimmed arrow
                  alone read as broken. AI switched off has its own banner.
                  A queued request is not a warning: it reads in the muted
                  tone, with the way to take it back beside it. */}
                {!compact && modelStatus}
                {attachmentsEnabled && <ComposerImageClipboard onError={setError} />}
                {!compact && <AutosaveStatus autosave={draft.autosave} failuresOnly />}
                {runtimeCapabilities().audio && features?.dictation !== false && (
                  <ComposerNarrateButton
                    projectId={projectId}
                    disabled={!gezelId || engagementOff || draftSubmissionPending}
                    onAppendTranscript={appendNarratedText}
                    onError={setError}
                  />
                )}
                {promptAssistEnabled && openCommandQuery === null && (
                  <ComposerSparkleMenu
                    assist={promptAssist}
                    disabled={!draftNonEmpty || engagementOff || draftSubmissionPending}
                    // Only for models that read sentences. Rewriting into booru
                    // tags lost the count of a "red apple" (many apples) and
                    // lowered alignment on Animagine (image bench, 2026-10-19).
                    imageModelName={
                      imageSettings.enabled && imageSettings.model?.promptStyle !== 'tags'
                        ? imageSettings.model?.name
                        : undefined
                    }
                  />
                )}
                {taskLaunchEnabled &&
                  liveSessionId === null &&
                  !turnActive &&
                  openCommandQuery === null && (
                    <button
                      type="button"
                      className="squisq-toolbar-button chat-composer-tool-btn chat-task-btn"
                      data-testid="chat-task"
                      onClick={() => setTaskDialogOpen(true)}
                      disabled={engagementOff || waitingForModel || draftSubmissionPending}
                      aria-label={
                        taskLaunch.attached ? 'Change the attached task' : 'Attach a task'
                      }
                      title={
                        taskLaunch.attached
                          ? 'Change the attached task'
                          : 'Attach a task to this message'
                      }
                    >
                      <AreaIcon area="tasks" size={16} />
                    </button>
                  )}
                {!compact && submitActions}
              </>
            }
          />
        </div>
      </div>
      {compact && !setupDraftCollapsed && (
        <div className="chat-composer-footer">
          <AutosaveStatus autosave={draft.autosave} failuresOnly />
          <button
            type="button"
            className="gz-key chat-composer-tools-toggle"
            aria-expanded={toolsOpen}
            onClick={() => {
              setToolsOpen(!toolsOpen);
              if (!toolsOpen)
                window.requestAnimationFrame(() =>
                  composerRef.current
                    ?.querySelector('.squisq-editor-header')
                    ?.scrollIntoView({ block: 'nearest' }),
                );
            }}
          >
            Tools
          </button>
          {setupActionKey && !sendWhenReady && !turnActive && openCommandQuery === null
            ? setupActionKey
            : submitActions}
        </div>
      )}
      {/* Portals, so its position in the tree is cosmetic. `projects` is only
          read when the project picker shows, which `projectLocked` suppresses. */}
      {taskDialogOpen && taskLaunchEnabled && taskLaunchProps && (
        <Suspense fallback={null}>
          <NewTaskDialog
            open={taskDialogOpen}
            launchMode="compose"
            initialLaunch={taskLaunch.attached}
            composerText={draftRef.current}
            onComposerTextChange={applyBriefEdit}
            defaultProjectId={projectId}
            projects={taskLaunchProps.projects}
            gezels={taskLaunchProps.gezels}
            projectLocked
            onClose={closeTaskDialog}
            onUseInChat={(launch) => {
              void taskLaunch.attach(launch);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

function sameMentionTokens(a: MentionToken[], b: MentionToken[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    // Compare on `rawId` — the full id including any `?project=…`
    // suffix — so swapping a "@Mira re: A" mention for "@Mira re: B"
    // counts as a change rather than collapsing through the
    // gezel-only id.
    if (left.rawId !== right.rawId || left.label !== right.label) return false;
  }
  return true;
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s elapsed`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}m ${r}s elapsed`;
}

/**
 * Translate renderer-side transport failures (the per-turn SSE reader
 * threw, as opposed to the service reporting a turn error) into one
 * actionable sentence. The raw shapes are browser- and layer-specific:
 * Chromium's mid-body break is the bare `network error`, its
 * request-time failure is `Failed to fetch` (Firefox/Safari have their
 * own spellings), and the SSE helper contributes stale-stream /
 * premature-EOF messages. None of them mean anything to a user, and by
 * the time this fires we already retried the connection several times.
 * Only used for errors thrown by the local stream reader — a server-sent
 * `error` event is a failed turn, which the timeline shows, and a
 * provider-side "fetch failed" there points at the model host, not at us.
 */
function humanizeTransportError(raw: string): string {
  const transportShaped =
    /network\s?error/i.test(raw) ||
    /failed to fetch/i.test(raw) ||
    /load failed/i.test(raw) ||
    /transport unavailable/i.test(raw) ||
    /SSE stream (stale|failed)/i.test(raw) ||
    /ended before a terminal event/i.test(raw);
  if (transportShaped) {
    return (
      'Lost the connection to the gezel service and could not reconnect. ' +
      'Your message is saved — if no reply appears, check that the ' +
      'service is running and try Send again.'
    );
  }
  return humanizeChatError(raw);
}
