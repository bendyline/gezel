import type { GezelSummary, ReferencedFile, Task, TaskNote, TaskStatus } from '@bendyline/gezel';
import { hasReportActionFence, taskEffectiveStatus } from '@bendyline/gezel';
import { GezelApiError } from '@bendyline/gezel-client';
import { EditorShell } from '@bendyline/squisq-editor-react';
import '@bendyline/squisq-editor-react/styles';
import { DocPlayer, LinearDocView } from '@bendyline/squisq-react';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '../api.js';
import { taskNoteAuthorLabel } from '../labels.js';
import { DropdownChevron, DropdownMenu, Tabs } from '../primitives/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { useEffectiveTheme } from '../theme.js';
import { CommandsPanel } from './CommandsPanel.js';
import { DeliverableCard } from './DeliverableCard.js';
import { FileTypeIcon } from './FileTypeIcon.js';
import { FittedTabsList } from './FittedTabsList.js';
import { GezelIcon } from './GezelIcon.js';
import { HtmlPreviewFrame } from './HtmlPreviewFrame.js';
import { PhotoThumb } from './PhotoThumb.js';
import { useDocumentViewProps } from './SquisqIntegration/document-view.js';
import { gezelEditorHost } from './SquisqIntegration/editor-host.js';
import { GEZEL_WRITE_CANVAS } from './SquisqIntegration/write-canvas.js';
import { StepTracker } from './StepTracker.js';
import { taskStepStatus } from './TaskStepTracker.js';
import type { ToolActivity } from './chat-bubbles.js';
import type { OpenChatReference, OpenChatReferenceKind } from './chat-open-command.js';
import { gezelReportThemeForMode } from './chat-theme.js';
import type { TaskReferenceOptions } from './chat-timeline-props.js';
import { fileRefFromHref, linkifyFileRefs } from './file-linkify.js';
import { LiveRenderGate } from './live-render-gate.js';
import { isPlainTextFile } from './plain-text-file.js';
import { makeReportActionFenceRenderers } from './report-actions/ReportActionFence.js';
import { type ResultStage, ResultStageContext } from './result-stage.js';
import {
  type TaskMenuSummary,
  keepOpenMenuOrder,
  orderTasksByRecentUse,
  taskDisplayTitle,
  taskMenuLabel,
} from './task-menu.js';
import { GEZEL_DARK_SURFACE, GEZEL_LIGHT_SURFACE } from './transform/surfaces.js';
import { useCompactLayout } from './useCompactLayout.js';
import { useDebugMode } from './useDebugMode.js';
import { useTaskMenuSummaries } from './useTaskMenuSummaries.js';
import { useTaskEvents, useTaskResult } from './useTaskResult.js';

/**
 * `ChatReferences` wraps any chat-like surface with a right-hand rail
 * that collects the files a gezel touches via MCP tools during the
 * conversation and lets the user preview them inline. The reference
 * list + viewer logic lives here so both the project chat and the Home
 * Meester chat share one implementation.
 *
 * Usage:
 *
 *     <ChatReferences projectId={project.id} chatKey={`${project.id}:timeline`}>
 *       {(onToolActivity) => (
 *         <>
 *           <ProjectTimeline projectId={project.id} onToolActivity={onToolActivity} ... />
 *           <ChatComposer onToolActivity={onToolActivity} ... />
 *         </>
 *       )}
 *     </ChatReferences>
 *
 * The render prop receives callbacks that the caller threads into the
 * timeline + composer. Switching `chatKey` clears the reference list — callers
 * should key it to a stable scope (project id for project chat, "global" for
 * the Meester) so the list persists across gezel + session switches within
 * that scope.
 */

type RefKind = OpenChatReferenceKind;

// Reference-panel split — persisted as a fraction of the container
// width (0 → no side pane, 1 → no chat) so the ratio is stable across
// window resizes. Clamped at reasonable bounds so one side can never
// be squeezed to nothing.
const SIDE_FRACTION_STORAGE_KEY = 'gezel:chat-rail-side-fraction';
const MIN_SIDE_FRACTION = 0.18;
const MAX_SIDE_FRACTION = 0.65;
const DEFAULT_SIDE_FRACTION = 0.34;

/**
 * A result opened from its finished-work card gets most of the rail, so a
 * document reads at page width, not in a 400px column; the conversation
 * keeps enough room to read and answer. It lasts for the visit and is never
 * stored: the stored fraction is the width the person chose for everything
 * else, and dragging the grip hands control back to it.
 */
export const WIDE_SIDE_FRACTION = 0.62;
export const WIDE_MIN_CHAT_PX = 360;

/**
 * Minimum widths for the split chat/reference layout. Below
 * `CHAT_RAIL_MIN_SPLIT_PX` the rail becomes a single-pane tab surface
 * instead: Chat keeps the whole canvas, while Task, Skills, and
 * References remain one click away. This is measured on the rail itself
 * because an output pane can squeeze chat even while the surrounding project
 * view is still wide.
 *
 * The split's mechanical floor is 480 + 14 + 192 = 686 px. 840 sits a
 * comfortable step above it — a ~630 px chat column beside the 12 rem side
 * pane at its narrowest, ~555/285 at the default 0.34 fraction — without
 * demanding a width the project view can rarely hand over. The previous
 * 1100 was calibrated against a rail with nothing to its left; with the
 * output pane open, a 1512 px window leaves the rail only ~1035 px, so the
 * split could never appear on a laptop no matter how wide the window got.
 *
 * The hysteresis band is what makes dragging the output-pane grip bearable:
 * the layout collapses at 840 but doesn't rebuild until 900, so a grip
 * parked near the boundary can't tear the rail down and back up per pixel.
 */
export const CHAT_RAIL_MIN_CHAT_PX = 480;
const CHAT_RAIL_MIN_SIDE_PX = 192;
const CHAT_RAIL_GRIP_TRACK_PX = 14;
export const CHAT_RAIL_MIN_SPLIT_PX = 840;
export const CHAT_RAIL_SPLIT_HYSTERESIS_PX = 60;

// `'tasks'` here means task REFS — the TaskRailCard surface. It is
// unrelated to `CommandsPanelSection['tasks']`, which means craftbooks.
type RailSection = 'tasks' | 'references' | 'skills';
type CompactPane = 'chat' | RailSection;

function clampFraction(f: number): number {
  if (!Number.isFinite(f)) return DEFAULT_SIDE_FRACTION;
  return Math.max(MIN_SIDE_FRACTION, Math.min(MAX_SIDE_FRACTION, f));
}

function readStoredSideFraction(): number {
  if (typeof window === 'undefined') return DEFAULT_SIDE_FRACTION;
  try {
    const raw = window.localStorage.getItem(SIDE_FRACTION_STORAGE_KEY);
    if (!raw) return DEFAULT_SIDE_FRACTION;
    const parsed = Number.parseFloat(raw);
    return clampFraction(parsed);
  } catch {
    return DEFAULT_SIDE_FRACTION;
  }
}

// Key format used by both the tool-call path and the parser-driven
// chip/link path so the two never double-add the same file. Scope is
// the tool/message's originating project — empty string means "no
// project context, fall back to the ChatReferences `projectId` prop".
function referenceKey(kind: RefKind, scope: string | undefined, path: string): string {
  return `${kind}:${scope ?? ''}:${path}`;
}

/**
 * Artifact paths reach the rail exactly as the model typed them, and models
 * routinely include the drawer prefix (`artifacts/data/…`) because that is
 * how craftbook corpus scopes are authored. The tool call still succeeds —
 * the artifact store strips the prefix — so the two spellings would split
 * one file into two chips, and the daemon resolves them against different
 * roots. Canonicalize on the way in. Workspace and document paths are left
 * alone: a workspace may own an `artifacts/` folder of its own.
 */
function canonicalReferencePath(kind: RefKind, path: string): string {
  if (kind !== 'artifact') return path;
  let out = path.trim().replace(/^\.?\/+/, '');
  while (/^artifacts\/+/i.test(out)) out = out.replace(/^artifacts\/+/i, '');
  return out;
}

function classifyTool(name: string): RefKind | null {
  switch (name) {
    case 'read_artifact':
    case 'write_artifact':
    case 'replace_in_artifact':
      return 'artifact';
    case 'read_document':
    case 'write_document':
      return 'document';
    case 'read_file':
    case 'read_files':
    case 'write_file':
      return 'workspace';
    default:
      return null;
  }
}

interface Reference {
  key: string;
  kind: RefKind;
  path: string;
  firstSeenAt: number;
  /** Monotonic per-rail counter used to expose a true most-recent-first list. */
  lastSeenOrder: number;
  /**
   * Optional project override used when this reference comes from a
   * cross-project timeline (the Meester's global view). Falls back to
   * the ChatReferences' own `projectId` prop when not set. Both the
   * tool-activity path (via `ToolActivity.projectId` tagged at the SSE
   * envelope boundary) and the parser-driven chip/link path (via an
   * explicit message `projectId`) populate this.
   */
  projectId?: string;
}

function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

function isHtml(path: string): boolean {
  return /\.html?$/i.test(path);
}

function isPresentation(path: string): boolean {
  return /\.pptx$/i.test(path);
}

export interface ChatReferencesApi {
  /** Fed by tool-call events from the timeline / composer. */
  onToolActivity: (tool: ToolActivity) => void;
  /**
   * Fed by the server-side reference parser (via MessageBubble chips
   * and in-body `#artifact:` link clicks). Adds the artifact to the
   * reference list if missing, and promotes it to the active viewer
   * so the click feels immediate. `projectId` is the project the
   * message originated from — required on cross-project surfaces
   * like the Meester's global timeline, optional elsewhere (falls
   * back to this ChatReferences' own `projectId` prop).
   */
  onArtifactReference: (path: string, projectId?: string) => void;
  /** Remember a parsed artifact mention without pulling focus away from chat. */
  onArtifactSeen: (path: string, projectId?: string) => void;
  /** Promote a workspace file into the References viewer. */
  onWorkspaceReference: (path: string, projectId?: string) => void;
  /** Remember a verified workspace path without opening the viewer. */
  onWorkspaceSeen: (path: string, projectId?: string) => void;
  /** Most-recent-first file list used by the composer's `/open` command. */
  recentReferences: readonly OpenChatReference[];
  /** Open an MRU item in this rail's existing References viewer. */
  onOpenReference: (reference: OpenChatReference) => void;
  /**
   * Fed by the timeline as it loads/streams messages. Surfaces a task in
   * the right rail's "Task" tab so the gezel's current work context is
   * always one glance away — no need for the model to re-echo the ref.
   * Two sources flow through here: the session's OWN scoped task
   * (`scoped: true`, pinned to the top) which rides on every message's
   * `taskRef`, and any other task ref the parser recognized in a reply
   * body (`scoped: false`). Both dedupe on the ref.
   *
   * `focus: true` additionally pulls the rail onto this task — select it
   * and switch to the Task tab. Reserve it for a direct user action (the
   * pill row's task click); the passive timeline feeds must not yank the
   * rail off whatever the user is reading.
   *
   * `at` is when the message showing the task was written; the task menu
   * lists the most recently used task first from it.
   */
  onTaskReference: (ref: string, opts?: TaskReferenceOptions) => void;
}

interface TaskRef {
  ref: string;
  /** The session's own task (vs. a ref merely mentioned in a reply). */
  scoped: boolean;
  firstSeenAt: number;
  /** Epoch ms of the newest message showing it, or the person's last pick of it; 0 when unknown. */
  lastUsedAt: number;
  /** The thread carries this task's wrap-up, finished card and all. */
  wrappedUp?: boolean;
}

export function ChatReferences({
  projectId,
  chatKey,
  skillsProjectId,
  compact = false,
  onTaskChanged,
  banner,
  children,
}: {
  /** Project context used to resolve reference paths. Defaults to 'default'. */
  projectId?: string;
  /** Stable key for the current chat — changing it resets the reference list. */
  chatKey: string;
  /**
   * When set, the side rail gains a "Skills" tab listing this project's
   * workspace skills and any pending bash→JS import approvals. The tab is
   * omitted while both sources are empty. Omit for chats that aren't scoped
   * to a single project workspace (the global Meester timeline).
   *
   * Runnable commands and craftbooks deliberately do NOT appear here:
   * commands live in the terminal composer's toolbar galleries, and
   * craftbooks are launched from the chat pill row's "+", which creates a
   * real task instead of staging a terminal line.
   */
  skillsProjectId?: string;
  /**
   * Narrow-form-factor mode (VS Code chat panel, mobile, or an explicitly
   * compact host). The side-by-side rail and resize grip are suppressed;
   * Chat, Task, Skills, and Files become full-width tabs instead.
   */
  compact?: boolean;
  /**
   * Reports task mutations made from the compact rail card. Project chat
   * uses this to refresh its active-task chips immediately.
   */
  onTaskChanged?: (task: Task) => void;
  /**
   * Optional full-width band above both panes (the project chat's pill
   * row). It gets the same reference API as `children` because focusing a
   * task pill also scopes the side rail. In compact mode it stays above the
   * pane tabs so thread and task context remains visible in every pane.
   */
  banner?: (api: ChatReferencesApi) => ReactNode;
  /**
   * Render prop: receives two callbacks the chat child threads into
   * the timeline and composer. `onToolActivity` is fed by MCP tool
   * events; `onArtifactReference` is fed by the new parser-driven
   * chip row + inline `#artifact:` links.
   */
  children: (api: ChatReferencesApi) => ReactNode;
}) {
  const resolvedProjectId = projectId ?? 'default';
  const [references, setReferences] = useState<Reference[]>([]);
  const seenOrderRef = useRef(0);
  const [activeRef, setActiveRef] = useState<Reference | null>(null);
  // The person picked a file from the menu or a link in this visit: a result
  // that finishes later is listed, and does not take the pane from them.
  const handPickedRef = useRef(false);
  // Set while a finished-work card's Open runs, so the open that reaches this
  // rail is known to come from the card and not from a link in a message.
  const openingFromCardRef = useRef(false);
  const presentedResultsRef = useRef(new Set<string>());
  const latestPresentedAtRef = useRef('');
  const [wide, setWide] = useState(false);
  const [taskRefs, setTaskRefs] = useState<TaskRef[]>([]);
  const [activeTaskRef, setActiveTaskRef] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<RailSection>('references');
  const [compactPane, setCompactPane] = useState<CompactPane>('chat');
  // Store the id, rather than a bare boolean, so switching projects cannot
  // briefly expose the previous project's Skills rail while the new probe is
  // still settling.
  const [skillsAvailableProjectId, setSkillsAvailableProjectId] = useState<string | null>(null);

  const previousChatKeyRef = useRef(chatKey);
  useEffect(() => {
    // State already starts empty on mount. Skipping that first reset is
    // important because child timeline effects rebuild the persisted MRU at
    // the same time; a parent mount effect must not erase their registrations.
    if (previousChatKeyRef.current === chatKey) return;
    previousChatKeyRef.current = chatKey;
    setReferences([]);
    seenOrderRef.current = 0;
    setActiveRef(null);
    handPickedRef.current = false;
    presentedResultsRef.current.clear();
    latestPresentedAtRef.current = '';
    setWide(false);
    setTaskRefs([]);
    setActiveTaskRef(null);
    setCompactPane('chat');
  }, [chatKey]);

  const rememberReference = useCallback(
    (kind: RefKind, rawPath: string, messageProjectId?: string): Reference => {
      const path = canonicalReferencePath(kind, rawPath);
      const key = referenceKey(kind, messageProjectId, path);
      const firstSeenAt = Date.now();
      const lastSeenOrder = ++seenOrderRef.current;
      let remembered: Reference = {
        key,
        kind,
        path,
        firstSeenAt,
        lastSeenOrder,
        ...(messageProjectId ? { projectId: messageProjectId } : {}),
      };
      setReferences((prev) => {
        const hit = prev.find((reference) => reference.key === key);
        if (!hit) return [...prev, remembered];
        remembered = { ...hit, lastSeenOrder };
        return prev.map((reference) => (reference.key === key ? remembered : reference));
      });
      return remembered;
    },
    [],
  );

  // A click on a file is a request to read it: bring the viewer forward even
  // when the Tasks tab is showing (a deliverable card lives there). Opened
  // from a finished-work card the file also gets the stage. Any other click
  // is the person's own choice, which a later result leaves alone.
  const showReference = useCallback((reference: Reference) => {
    if (openingFromCardRef.current) setWide(true);
    else handPickedRef.current = true;
    setActiveRef(reference);
    setActiveTab('references');
    setCompactPane('references');
  }, []);

  const pickReference = useCallback((reference: Reference) => {
    handPickedRef.current = true;
    setActiveRef(reference);
  }, []);

  const resultStage = useMemo<ResultStage>(
    () => ({
      present(file, fileProjectId, modifiedAt) {
        // Another project's file opens in that project's own view, and
        // workspace HTML already has the Output pane.
        if (fileProjectId !== resolvedProjectId) return;
        if (file.kind === 'workspace' && isHtml(file.path)) return;
        const key = referenceKey(
          file.kind,
          fileProjectId,
          canonicalReferencePath(file.kind, file.path),
        );
        // Once per visit: a card that remounts must not take the pane back.
        if (presentedResultsRef.current.has(key)) return;
        presentedResultsRef.current.add(key);
        const reference = rememberReference(file.kind, file.path, fileProjectId);
        if (handPickedRef.current) return;
        // Cards mount in thread order, but one can load late: the newest wins.
        if (modifiedAt && modifiedAt < latestPresentedAtRef.current) return;
        if (modifiedAt) latestPresentedAtRef.current = modifiedAt;
        setActiveRef(reference);
      },
      openFromCard(open) {
        openingFromCardRef.current = true;
        try {
          open();
        } finally {
          openingFromCardRef.current = false;
        }
      },
    }),
    [rememberReference, resolvedProjectId],
  );

  // The Skills panel owns richer polling while it is visible, but it cannot
  // discover that it should mount in the first place. This lightweight probe
  // keeps empty project chats full-width and notices newly-added skills or
  // pending imports without requiring a reload.
  useEffect(() => {
    if (!runtimeCapabilities().index || !skillsProjectId) {
      setSkillsAvailableProjectId(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      const [skillsResult, importsResult] = await Promise.allSettled([
        api.getProjectSkills(skillsProjectId),
        api.getProjectImportsPending(skillsProjectId),
      ]);
      if (
        cancelled ||
        skillsResult.status !== 'fulfilled' ||
        importsResult.status !== 'fulfilled'
      ) {
        return;
      }
      const available =
        skillsResult.value.skills.length > 0 || importsResult.value.items.length > 0;
      setSkillsAvailableProjectId(available ? skillsProjectId : null);
    };
    void refresh();
    const intervalId = window.setInterval(refresh, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [skillsProjectId]);

  const handleTaskReference = useCallback((ref: string, opts?: TaskReferenceOptions) => {
    const scoped = opts?.scoped ?? false;
    const wrappedUp = opts?.wrappedUp === true;
    // A click on the task is a use of it, as is a message showing it.
    const seenAt = opts?.at ? Date.parse(opts.at) : Number.NaN;
    const usedAt = Math.max(opts?.focus ? Date.now() : 0, Number.isFinite(seenAt) ? seenAt : 0);
    setTaskRefs((prev) => {
      const hit = prev.find((t) => t.ref === ref);
      if (hit) {
        // A ref first seen as a mention can later be confirmed as the
        // session's scoped task — promote it so it pins to the top.
        if ((scoped && !hit.scoped) || (wrappedUp && !hit.wrappedUp) || usedAt > hit.lastUsedAt) {
          return prev.map((t) =>
            t.ref === ref
              ? {
                  ...t,
                  scoped: t.scoped || scoped,
                  wrappedUp: t.wrappedUp || wrappedUp,
                  lastUsedAt: Math.max(t.lastUsedAt, usedAt),
                }
              : t,
          );
        }
        return prev;
      }
      return [
        ...prev,
        {
          ref,
          scoped,
          firstSeenAt: Date.now(),
          lastUsedAt: usedAt,
          ...(wrappedUp ? { wrappedUp } : {}),
        },
      ];
    });
    // A deliberate click wins over the rising-edge effects below, which
    // deliberately hold back when a reference is already open.
    if (opts?.focus) {
      setActiveTaskRef(ref);
      setActiveTab('tasks');
      setCompactPane('tasks');
    }
  }, []);

  // Picking a task from the menu selects it and counts as using it.
  const pickTask = useCallback((ref: string) => {
    const now = Date.now();
    setActiveTaskRef(ref);
    setTaskRefs((prev) =>
      prev.map((t) => (t.ref === ref ? { ...t, lastUsedAt: Math.max(t.lastUsedAt, now) } : t)),
    );
  }, []);

  const handleToolActivity = useCallback(
    (tool: ToolActivity) => {
      if (!tool.success) return;
      // Generated media (generate_video mp4, generate_image png) rides on
      // the tool call as artifact paths in `videos`/`images`, not `tool.path`.
      // Surface each in the rail so it's previewable to the right — videos
      // are auto-promoted to the viewer so a new clip shows immediately.
      const mediaPaths = [
        ...(tool.videos?.map((v) => ({ path: v.path, promote: true })) ?? []),
        ...(tool.images?.map((im) => ({ path: im.path, promote: false })) ?? []),
      ];
      if (mediaPaths.length > 0) {
        for (const m of mediaPaths) {
          const ref = rememberReference('artifact', m.path, tool.projectId);
          if (m.promote) setActiveRef(ref);
        }
      }
      const kind = classifyTool(tool.name);
      if (!kind) return;
      const paths = tool.paths && tool.paths.length > 0 ? tool.paths : tool.path ? [tool.path] : [];
      if (paths.length === 0) return;
      for (const path of paths) {
        // Workspace HTML already gets a dedicated, larger live preview in the
        // left-hand Output pane (ProjectOutputPane). Surfacing it here too just
        // duplicates the running app, so skip it. Non-HTML workspace files
        // still belong in this rail.
        if (kind === 'workspace' && isHtml(path)) continue;
        rememberReference(kind, path, tool.projectId);
      }
    },
    [rememberReference],
  );

  const handleArtifactReference = useCallback(
    (path: string, messageProjectId?: string) => {
      showReference(rememberReference('artifact', path, messageProjectId));
    },
    [rememberReference, showReference],
  );

  const handleArtifactSeen = useCallback(
    (path: string, messageProjectId?: string) => {
      rememberReference('artifact', path, messageProjectId);
    },
    [rememberReference],
  );

  const handleWorkspaceReference = useCallback(
    (path: string, messageProjectId?: string) => {
      showReference(rememberReference('workspace', path, messageProjectId));
    },
    [rememberReference, showReference],
  );

  const handleWorkspaceSeen = useCallback(
    (path: string, messageProjectId?: string) => {
      rememberReference('workspace', path, messageProjectId);
    },
    [rememberReference],
  );

  const recentReferences = useMemo<readonly OpenChatReference[]>(
    () =>
      [...references]
        .sort((left, right) => right.lastSeenOrder - left.lastSeenOrder)
        .slice(0, 12)
        .map(({ key, kind, path, projectId: referenceProjectId }) => ({
          key,
          kind,
          path,
          ...(referenceProjectId ? { projectId: referenceProjectId } : {}),
        })),
    [references],
  );

  const handleOpenReference = useCallback(
    (reference: OpenChatReference) => {
      showReference(rememberReference(reference.kind, reference.path, reference.projectId));
    },
    [rememberReference, showReference],
  );

  const openTaskFile = useCallback(
    (file: ReferencedFile, taskProjectId: string) =>
      handleOpenReference({ key: '', kind: file.kind, path: file.path, projectId: taskProjectId }),
    [handleOpenReference],
  );

  const referenceApi = useMemo<ChatReferencesApi>(
    () => ({
      onToolActivity: handleToolActivity,
      onArtifactReference: handleArtifactReference,
      onArtifactSeen: handleArtifactSeen,
      onWorkspaceReference: handleWorkspaceReference,
      onWorkspaceSeen: handleWorkspaceSeen,
      recentReferences,
      onOpenReference: handleOpenReference,
      onTaskReference: handleTaskReference,
    }),
    [
      handleToolActivity,
      handleArtifactReference,
      handleArtifactSeen,
      handleWorkspaceReference,
      handleWorkspaceSeen,
      recentReferences,
      handleOpenReference,
      handleTaskReference,
    ],
  );

  const handleResolved = useCallback((refKey: string, resolvedKind: RefKind) => {
    setReferences((prev) => prev.map((r) => (r.key === refKey ? { ...r, kind: resolvedKind } : r)));
    setActiveRef((prev) => (prev && prev.key === refKey ? { ...prev, kind: resolvedKind } : prev));
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  // Drop the side rail once the chat rail itself gets too narrow to host a
  // 480 px chat column beside the 12 rem side pane. The `compact` prop is
  // driven by the project-view width, which can stay wide while only the
  // chat panel is squeezed (e.g. a wide game-output column on its left), so
  // we also measure this rail's own width here. The hysteresis band keeps
  // an output-pane grip drag from flipping the layout on every pixel.
  const narrow = useCompactLayout(
    containerRef,
    CHAT_RAIL_MIN_SPLIT_PX,
    CHAT_RAIL_SPLIT_HYSTERESIS_PX,
  );
  const isCompact = compact || narrow;

  // With nothing chosen the pane follows the work: the file seen last. It
  // used to hold the first file of the visit, so a new result arrived behind
  // an old working paper and only a click could bring it forward.
  const latestReference = useMemo(
    () =>
      references.reduce<Reference | null>(
        (latest, reference) =>
          latest && latest.lastSeenOrder > reference.lastSeenOrder ? latest : reference,
        null,
      ),
    [references],
  );
  const effectiveActive = activeRef ?? latestReference;
  const hasReferences = effectiveActive !== null;
  const hasSkills = Boolean(skillsProjectId && skillsAvailableProjectId === skillsProjectId);
  // Pinned-first ordering: the session's own task sits at the top, then
  // mentioned tasks in first-seen order. This picks the task shown when the
  // person has chosen none, and stays put while the conversation streams.
  const orderedTasks = useMemo(
    () =>
      [...taskRefs].sort((a, b) => {
        if (a.scoped !== b.scoped) return a.scoped ? -1 : 1;
        return a.firstSeenAt - b.firstSeenAt;
      }),
    [taskRefs],
  );
  const hasTasks = orderedTasks.length > 0;
  const hasTaskMenu = orderedTasks.length > 1;
  const taskRefList = useMemo(() => taskRefs.map((t) => t.ref), [taskRefs]);
  const taskSummaries = useTaskMenuSummaries(taskRefList, hasTaskMenu);
  // The menu lists them most recently used first.
  const menuTasks = useMemo(
    () => orderTasksByRecentUse(taskRefs, taskSummaries),
    [taskRefs, taskSummaries],
  );
  // The thread already shows these tasks' finished cards.
  const wrappedUpRefs = useMemo(
    () => new Set(taskRefs.filter((t) => t.wrappedUp).map((t) => t.ref)),
    [taskRefs],
  );
  const effectiveTaskRef =
    (activeTaskRef && orderedTasks.find((t) => t.ref === activeTaskRef)?.ref) ||
    orderedTasks[0]?.ref ||
    null;
  const hasSide = !isCompact && (hasTasks || hasReferences || hasSkills);

  // Auto-switch to References whenever a new ref arrives, but only on
  // the rising edge — don't fight the user if they've manually
  // selected Skills and then dismiss a viewer.
  useEffect(() => {
    if (hasReferences) setActiveTab('references');
  }, [hasReferences]);

  // A task-scoped session opens with its task front-and-centre: surface
  // the Task tab as soon as one appears, but only when the user hasn't
  // already pulled a file reference into view (don't yank them off a
  // file they're reading). Rising-edge only.
  useEffect(() => {
    if (hasTasks && !hasReferences) setActiveTab('tasks');
  }, [hasTasks, hasReferences]);

  // Skills arrive asynchronously from the availability probe. Select them
  // only when they are the sole side context; task/reference arrivals retain
  // their existing precedence and never get yanked away.
  useEffect(() => {
    if (hasSkills && !hasTasks && !hasReferences) setActiveTab('skills');
  }, [hasSkills, hasTasks, hasReferences]);

  // Approving the final pending import can empty the Skills panel while it is
  // open. Move to another meaningful pane (or back to Chat in compact mode)
  // instead of leaving a selected tab with no content.
  useEffect(() => {
    if (hasSkills) return;
    if (activeTab === 'skills') {
      setActiveTab(hasReferences ? 'references' : hasTasks ? 'tasks' : 'references');
    }
    if (compactPane === 'skills') {
      setCompactPane(hasReferences ? 'references' : hasTasks ? 'tasks' : 'chat');
    }
  }, [hasSkills, hasReferences, hasTasks, activeTab, compactPane]);

  const handleSkillsAvailabilityChange = useCallback(
    (available: boolean) => {
      if (!skillsProjectId) return;
      setSkillsAvailableProjectId(available ? skillsProjectId : null);
    },
    [skillsProjectId],
  );

  // Side width is stored as a fraction of the container width so the
  // split reflows sensibly when the window resizes. Persisted across
  // reloads via localStorage.
  const [sideFraction, setSideFraction] = useState<number>(() => readStoredSideFraction());
  const dragState = useRef<{
    startX: number;
    startFraction: number;
    containerWidth: number;
  } | null>(null);

  const commitSideFraction = useCallback((next: number) => {
    const clamped = clampFraction(next);
    setSideFraction(clamped);
    try {
      window.localStorage.setItem(SIDE_FRACTION_STORAGE_KEY, clamped.toFixed(4));
    } catch {
      /* quota / private mode — fall through, state still in memory */
    }
  }, []);

  // The fraction the side pane is drawn at: the wide one, as the grid clamps
  // it, while a result has the stage; the person's stored one otherwise.
  const shownSideFraction = useCallback(
    (containerWidth: number) => {
      if (!wide) return sideFraction;
      if (containerWidth <= 0) return clampFraction(WIDE_SIDE_FRACTION);
      const room = (containerWidth - WIDE_MIN_CHAT_PX - CHAT_RAIL_GRIP_TRACK_PX) / containerWidth;
      return clampFraction(Math.min(WIDE_SIDE_FRACTION, room));
    },
    [wide, sideFraction],
  );

  const onGripMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      const width = containerRef.current?.clientWidth ?? 1;
      dragState.current = {
        startX: e.clientX,
        startFraction: shownSideFraction(width),
        containerWidth: width,
      };
      // During a drag, the cursor may cross the reference iframe. An
      // iframe captures pointer events into its own browsing context,
      // so our `mousemove` / `mouseup` handlers stop firing and the
      // grip gets "stuck to" the cursor. The `chat-rail-resizing`
      // class on <body> disables pointer events on iframes for the
      // duration of the drag (CSS in styles/chat.css), and blocks text
      // selection + sets the global cursor as a bonus.
      document.body.classList.add('chat-rail-resizing');
      document.body.style.cursor = 'col-resize';
      const onMove = (ev: MouseEvent) => {
        if (!dragState.current) return;
        const { startX, startFraction, containerWidth } = dragState.current;
        if (containerWidth <= 0) return;
        // Moving left grows the side pane, moving right shrinks it.
        const deltaPx = startX - ev.clientX;
        // A drag is the person's own width: it starts from what is on screen
        // and the stored fraction takes over from the wide one.
        setWide(false);
        commitSideFraction(startFraction + deltaPx / containerWidth);
      };
      const onUp = () => {
        dragState.current = null;
        document.body.style.cursor = '';
        document.body.classList.remove('chat-rail-resizing');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [shownSideFraction, commitSideFraction],
  );

  const onGripKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      // Keyboard a11y — arrow keys nudge by 2% (8% with Shift),
      // Home/End snap to the bounds. Like a drag, a nudge starts from the
      // width on screen and ends the wide state.
      const step = e.shiftKey ? 0.08 : 0.02;
      const shown = shownSideFraction(containerRef.current?.clientWidth ?? 0);
      const next =
        e.key === 'ArrowLeft'
          ? shown + step
          : e.key === 'ArrowRight'
            ? shown - step
            : e.key === 'Home'
              ? MAX_SIDE_FRACTION
              : e.key === 'End'
                ? MIN_SIDE_FRACTION
                : null;
      if (next === null) return;
      e.preventDefault();
      setWide(false);
      commitSideFraction(next);
    },
    [shownSideFraction, commitSideFraction],
  );

  const toggleWide = useCallback(() => setWide((current) => !current), []);

  // Every finished-work card in this conversation, and the rail's own task
  // card, reaches the pane through the stage.
  const provideStage = (body: ReactNode) => (
    <ResultStageContext.Provider value={resultStage}>{body}</ResultStageContext.Provider>
  );

  // Compact short-circuit: replace the split rail with one full-width pane.
  // Keep Chat mounted while another tab is selected so streaming state,
  // session focus, and an in-progress draft survive the round trip.
  if (isCompact) {
    const compactPanes = [
      { value: 'chat', label: 'Chat', icon: 'chat' as const },
      ...(hasTasks ? [{ value: 'tasks', label: 'Task', icon: 'tasks' as const }] : []),
      ...(hasSkills ? [{ value: 'skills', label: 'Skills', icon: 'skills' as const }] : []),
      ...(hasReferences
        ? [{ value: 'references', label: 'Files', icon: 'references' as const }]
        : []),
    ];
    const onlyChat = compactPanes.length === 1;
    return provideStage(
      <div
        ref={containerRef}
        className={`chat-rail-body chat-rail-body-compact${banner ? ' chat-rail-body-banner' : ''}`}
      >
        {banner && <div className="chat-rail-banner">{banner(referenceApi)}</div>}

        <Tabs.Root
          className="chat-rail-compact-root"
          value={onlyChat ? 'chat' : compactPane}
          onValueChange={(value) => setCompactPane(value as CompactPane)}
        >
          {/* A lone Chat tab is a row of chrome with nothing to switch to. */}
          {!onlyChat && (
            <FittedTabsList
              ariaLabel="Conversation panels"
              className="chat-rail-compact-tabs"
              triggerClassName="chat-rail-compact-tab"
              value={compactPane}
              items={compactPanes}
            />
          )}

          <Tabs.Content
            forceMount
            className="chat-rail-compact-panel chat-rail-compact-chat"
            value="chat"
          >
            {/* Kept mounted so the draft and scroll survive a tab change; a
                reply streaming behind another tab waits to redraw until shown. */}
            <LiveRenderGate shown={onlyChat || compactPane === 'chat'}>
              <div className="chat-rail-main">{children(referenceApi)}</div>
            </LiveRenderGate>
          </Tabs.Content>

          {hasTasks && effectiveTaskRef && (
            <Tabs.Content className="chat-rail-compact-panel" value="tasks">
              {hasTaskMenu && (
                <div className="chat-rail-compact-picker-row">
                  <span className="muted small">Showing</span>
                  <TaskTabMenu
                    variant="picker"
                    tasks={menuTasks}
                    summaries={taskSummaries}
                    activeRef={effectiveTaskRef}
                    selected
                    onSelect={pickTask}
                  />
                </div>
              )}
              <TaskRailCard
                key={effectiveTaskRef}
                taskRef={effectiveTaskRef}
                hideDeliverable={wrappedUpRefs.has(effectiveTaskRef)}
                onTaskChanged={onTaskChanged}
                onOpenFile={openTaskFile}
                onOpenTask={(ref) =>
                  window.dispatchEvent(
                    new CustomEvent('gezel:open-tab', { detail: { kind: 'task', ref } }),
                  )
                }
              />
            </Tabs.Content>
          )}

          {hasSkills && skillsProjectId && (
            <Tabs.Content className="chat-rail-compact-panel" value="skills">
              <CommandsPanel
                key={skillsProjectId}
                projectId={skillsProjectId}
                section="skills"
                onAvailabilityChange={handleSkillsAvailabilityChange}
              />
            </Tabs.Content>
          )}

          {hasReferences && effectiveActive && (
            <Tabs.Content className="chat-rail-compact-panel" value="references">
              {references.length > 1 && (
                <div className="chat-rail-compact-picker-row">
                  <span className="muted small">Showing</span>
                  <ReferenceTabMenu
                    variant="picker"
                    projectId={resolvedProjectId}
                    refs={references}
                    activeKey={effectiveActive.key}
                    selected
                    onSelect={pickReference}
                  />
                </div>
              )}
              <div className="chat-rail-viewer-wrap">
                <ReferenceViewer
                  key={effectiveActive.key}
                  projectId={effectiveActive.projectId ?? resolvedProjectId}
                  reference={effectiveActive}
                  onResolved={handleResolved}
                />
              </div>
            </Tabs.Content>
          )}
        </Tabs.Root>
      </div>,
    );
  }

  // Wide, the grid takes the larger fraction and a lower floor for the
  // conversation; its own min() keeps the side from crowding that floor.
  const splitWide = hasSide && wide;
  return provideStage(
    <div
      ref={containerRef}
      className={`chat-rail-body${hasSide ? ' chat-rail-body-split' : ''}${
        splitWide ? ' chat-rail-body-wide' : ''
      }${banner ? ' chat-rail-body-banner' : ''}`}
      style={{
        ['--chat-rail-side-fraction' as string]: (splitWide
          ? WIDE_SIDE_FRACTION
          : sideFraction
        ).toFixed(4),
        ['--chat-rail-min-main-width' as string]: `${
          splitWide ? WIDE_MIN_CHAT_PX : CHAT_RAIL_MIN_CHAT_PX
        }px`,
        ['--chat-rail-min-side-width' as string]: `${CHAT_RAIL_MIN_SIDE_PX}px`,
        ['--chat-rail-grip-track-width' as string]: `${CHAT_RAIL_GRIP_TRACK_PX}px`,
      }}
    >
      {banner && <div className="chat-rail-banner">{banner(referenceApi)}</div>}

      <div className="chat-rail-main">{children(referenceApi)}</div>

      {hasSide && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize reference panel"
          tabIndex={0}
          className="chat-rail-grip"
          onMouseDown={onGripMouseDown}
          onKeyDown={onGripKeyDown}
        />
      )}

      {hasSide && (
        <aside className="chat-rail-side">
          <div className="chat-rail-side-inner">
            {([hasTasks, hasReferences, hasSkills].filter(Boolean).length > 1 ||
              hasTaskMenu ||
              references.length > 1) && (
              <div className="chat-rail-section-tabs" role="tablist" aria-label="Chat panels">
                {hasTasks &&
                  (hasTaskMenu ? (
                    <TaskTabMenu
                      tasks={menuTasks}
                      summaries={taskSummaries}
                      activeRef={effectiveTaskRef}
                      selected={activeTab === 'tasks'}
                      onOpen={() => setActiveTab('tasks')}
                      onSelect={(ref) => {
                        pickTask(ref);
                        setActiveTab('tasks');
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      className={`chat-rail-section-tab${activeTab === 'tasks' ? ' is-active' : ''}`}
                      aria-selected={activeTab === 'tasks'}
                      onClick={() => setActiveTab('tasks')}
                    >
                      Task
                    </button>
                  ))}
                {hasSkills && (
                  <button
                    type="button"
                    role="tab"
                    className={`chat-rail-section-tab${activeTab === 'skills' ? ' is-active' : ''}`}
                    aria-selected={activeTab === 'skills'}
                    onClick={() => setActiveTab('skills')}
                  >
                    Skills
                  </button>
                )}
                {hasReferences &&
                  (references.length > 1 ? (
                    <ReferenceTabMenu
                      projectId={resolvedProjectId}
                      refs={references}
                      activeKey={effectiveActive.key}
                      selected={activeTab === 'references'}
                      onOpen={() => setActiveTab('references')}
                      onSelect={(reference) => {
                        pickReference(reference);
                        setActiveTab('references');
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      className={`chat-rail-section-tab${
                        activeTab === 'references' ? ' is-active' : ''
                      }`}
                      aria-selected={activeTab === 'references'}
                      onClick={() => setActiveTab('references')}
                    >
                      Files
                    </button>
                  ))}
              </div>
            )}
            {activeTab === 'tasks' && hasTasks && effectiveTaskRef && (
              <div className="chat-rail-section-body">
                <div className="chat-rail-viewer-wrap">
                  <TaskRailCard
                    key={effectiveTaskRef}
                    taskRef={effectiveTaskRef}
                    hideDeliverable={wrappedUpRefs.has(effectiveTaskRef)}
                    onTaskChanged={onTaskChanged}
                    onOpenFile={openTaskFile}
                    onOpenTask={(ref) =>
                      window.dispatchEvent(
                        new CustomEvent('gezel:open-tab', { detail: { kind: 'task', ref } }),
                      )
                    }
                  />
                </div>
              </div>
            )}
            {activeTab === 'references' && effectiveActive && (
              <div className="chat-rail-section-body">
                <div className="chat-rail-viewer-wrap">
                  <ReferenceViewer
                    key={effectiveActive.key}
                    projectId={effectiveActive.projectId ?? resolvedProjectId}
                    reference={effectiveActive}
                    onResolved={handleResolved}
                    wide={wide}
                    onToggleWide={toggleWide}
                  />
                </div>
              </div>
            )}
            {activeTab === 'skills' && skillsProjectId && (
              <div className="chat-rail-section-body">
                <CommandsPanel
                  key={skillsProjectId}
                  projectId={skillsProjectId}
                  section="skills"
                  onAvailabilityChange={handleSkillsAvailabilityChange}
                />
              </div>
            )}
          </div>
        </aside>
      )}
    </div>,
  );
}

/**
 * Right-rail task summary. Fetches the task by ref and shows a compact
 * "what is this and where am I in it" card — ref, status, title, the
 * craftbook it came from, and the step arc with the active step marked.
 * The full editable task view stays one click away via "Open full task".
 */
function TaskRailCard({
  taskRef,
  onOpenTask,
  onTaskChanged,
  onOpenFile,
  hideDeliverable = false,
}: {
  taskRef: string;
  /** The thread beside the rail shows this deliverable already. */
  hideDeliverable?: boolean;
  onOpenTask?: (ref: string) => void;
  onTaskChanged?: (task: Task) => void;
  /** Open a file the task made (its deliverable, a path in a note) in the viewer. */
  onOpenFile?: (file: ReferencedFile, projectId: string) => void;
}) {
  const [task, setTask] = useState<Task | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notes, setNotes] = useState<TaskNote[]>([]);
  const debugMode = useDebugMode();
  const [notesState, setNotesState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [gezels, setGezels] = useState<GezelSummary[]>([]);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listGezels()
      .then((res) => {
        if (!cancelled) setGezels(res.gezels);
      })
      .catch(() => {
        if (!cancelled) setGezels([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setTask(null);
    setStatusError(null);
    api
      .getTaskByRef(taskRef)
      .then((t) => {
        if (!cancelled) {
          setTask(t);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [taskRef]);

  // The card is a live view: a step advancing, a note landing, or the task
  // settling re-reads it, so the tracker and the deliverable follow the run
  // instead of freezing at whatever the task looked like when it mounted.
  useTaskEvents(task?.projectId, task?.ref, () => {
    api
      .getTaskByRef(taskRef)
      .then((t) => setTask(t))
      .catch(() => {});
  });
  const result = useTaskResult(task, task?.updatedAt);

  useEffect(() => {
    if (!task) {
      setNotes([]);
      setNotesState('idle');
      return;
    }

    let cancelled = false;
    setNotesState((prev) => (prev === 'ready' ? prev : 'loading'));
    api
      .listTaskNotes(task.projectId, task.num, undefined, { withFileReferences: true })
      .then((res) => {
        if (cancelled) return;
        // Keep the compact history deterministic even if a future API source
        // stops returning task notes in its current newest-first order.
        setNotes([...res.notes].sort((a, b) => b.at.localeCompare(a.at)));
        setNotesState('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setNotes([]);
        setNotesState('error');
      });

    return () => {
      cancelled = true;
    };
  }, [task]);

  if (!loaded) return null;
  if (!task)
    return (
      <p className="muted small chat-rail-task-empty">
        Task <code>{taskRef}</code> not found.
      </p>
    );

  const cb = task.craftbook;
  const effectiveStatus = taskEffectiveStatus(task);
  const displayTitle = taskDisplayTitle(task);
  const statusOptions: Array<Exclude<TaskStatus, 'draft'>> =
    task.origin?.kind === 'system-job'
      ? ['active', 'paused']
      : ['active', 'paused', 'complete', 'canceled'];
  const changeStatus = async (status: Exclude<TaskStatus, 'draft'>) => {
    if (status === task.status || statusBusy) return;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const updated = await api.setTaskStatus(task.projectId, task.num, status);
      setTask(updated);
      onTaskChanged?.(updated);
    } catch (err) {
      setStatusError((err as Error).message);
    } finally {
      setStatusBusy(false);
    }
  };
  const terminal = effectiveStatus === 'complete' || effectiveStatus === 'canceled';
  const steps = cb?.steps ?? [];
  const openFile = onOpenFile
    ? (file: ReferencedFile) => onOpenFile(file, task.projectId)
    : undefined;
  // Notes name files as inline code; the daemon resolved which are real.
  const handleNoteClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!openFile) return;
    const anchor = (e.target as HTMLElement | null)?.closest('a');
    const file = anchor ? fileRefFromHref(anchor.getAttribute('href') ?? '') : null;
    if (!file) return;
    e.preventDefault();
    openFile(file);
  };
  // Where the work stands: the live step, or — once the task has ended —
  // the last one it reached, so a finished task still centres on its end.
  const currentStepId =
    (terminal ? undefined : task.activeStepId) ??
    [...steps].reverse().find((s) => s.completedAt)?.id ??
    steps[steps.length - 1]?.id ??
    null;

  return (
    <div className="chat-rail-task">
      {steps.length > 0 && (
        <div className="chat-rail-task-track">
          <StepTracker
            steps={steps}
            statusOf={(s) => taskStepStatus(s, task.activeStepId, terminal)}
            selectedStepId={currentStepId}
            centerStepId={currentStepId}
            scroll
            stepRole="button"
            onSelect={() => onOpenTask?.(task.ref)}
            ariaLabel="Task progress"
          />
        </div>
      )}
      <div className="chat-rail-task-topbar">
        <header className="chat-rail-task-header">
          {debugMode && <code className="chat-rail-task-ref">{task.ref}</code>}
          {task.parentTaskRef ? (
            <span
              className={`chat-rail-task-status chat-rail-task-status-${effectiveStatus}`}
              title={`Lifecycle follows parent task ${task.parentTaskRef}`}
              aria-label={`Task status: ${taskStatusLabel(effectiveStatus)}. Follows parent task ${task.parentTaskRef}`}
            >
              {taskStatusLabel(effectiveStatus)} · follows parent
            </span>
          ) : task.status === 'draft' ? (
            <span className="chat-rail-task-status chat-rail-task-status-draft">Draft</span>
          ) : (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className={`chat-rail-task-status chat-rail-task-status-trigger chat-rail-task-status-${task.status}`}
                  disabled={statusBusy}
                  aria-label={`Task status: ${taskStatusLabel(task.status)}. Change status`}
                  aria-busy={statusBusy}
                >
                  <span>{taskStatusLabel(task.status)}</span>
                  <DropdownChevron />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="app-nav-menu chat-rail-task-status-menu"
                  align="start"
                  sideOffset={4}
                >
                  {statusOptions.map((status) => {
                    const current = status === task.status;
                    return (
                      <DropdownMenu.Item
                        key={status}
                        className={`app-nav-menu-item chat-rail-task-status-option${current ? ' is-current' : ''}`}
                        disabled={current || statusBusy}
                        aria-current={current ? 'true' : undefined}
                        onSelect={() => void changeStatus(status)}
                      >
                        <span
                          className={`task-status-dot task-status-${status}`}
                          aria-hidden="true"
                        />
                        <span>{taskStatusLabel(status)}</span>
                        {current && <span className="sr-only"> (current)</span>}
                      </DropdownMenu.Item>
                    );
                  })}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </header>
        <button
          type="button"
          className="chat-rail-task-open"
          onClick={() => onOpenTask?.(task.ref)}
        >
          Open full task
        </button>
      </div>
      {statusError && (
        <p className="error small chat-rail-task-status-error" role="alert">
          Couldn't change task status: {statusError}
        </p>
      )}
      <h4 className="chat-rail-task-title">{displayTitle}</h4>
      {task.description && <p className="chat-rail-task-desc">{task.description}</p>}
      {cb && (
        <div className="chat-rail-task-craftbook">
          <span className="muted small">From plan</span> {cb.name}
        </div>
      )}
      {result?.deliverable && !hideDeliverable && (
        <div className="chat-rail-task-deliverable">
          <DeliverableCard
            deliverable={result.deliverable}
            projectId={task.projectId}
            state={effectiveStatus === 'complete' ? 'final' : 'draft'}
            {...(openFile ? { onOpen: openFile } : {})}
          />
        </div>
      )}
      <section className="chat-rail-task-history" aria-label="History and notes">
        <h5>History &amp; notes</h5>
        {notesState === 'error' && <p className="muted small">Notes unavailable.</p>}
        {notesState === 'ready' && notes.length === 0 && (
          <p className="muted small">No notes yet.</p>
        )}
        {notes.length > 0 && (
          <ol className="chat-rail-task-notes">
            {notes.map((note) => {
              const step = note.stepId
                ? task.craftbook.steps.find((candidate) => candidate.id === note.stepId)
                : undefined;
              const authorGezelId = note.author.kind === 'gezel' ? note.author.gezelId : undefined;
              const authorGezel = authorGezelId
                ? gezels.find((gezel) => gezel.id === authorGezelId)
                : undefined;
              return (
                <li key={note.id} className="chat-rail-task-note">
                  <header className="chat-rail-task-note-header">
                    <span className="task-note-author-identity">
                      {authorGezel && (
                        <GezelIcon
                          svg={authorGezel.icon ?? null}
                          poppetje={authorGezel.poppetje}
                          iconOverride={authorGezel.iconOverride}
                          name={authorGezel.name}
                          size={22}
                        />
                      )}
                      <span>{taskNoteAuthorLabel(note.author)}</span>
                    </span>
                    <time dateTime={note.at} title={note.at}>
                      {formatTaskNoteTime(note.at)}
                    </time>
                    {step && <span className="chat-rail-task-note-step">{step.name}</span>}
                  </header>
                  {/* biome-ignore lint/a11y/useKeyWithClickEvents: event delegation to child <a> */}
                  <div className="chat-rail-task-note-body" onClick={handleNoteClick}>
                    <RenderedMarkdownPreview
                      markdown={
                        note.referencedFiles?.length
                          ? linkifyFileRefs(note.text, note.referencedFiles)
                          : note.text
                      }
                      projectId={task.projectId}
                      articleId={`task-note-${note.id}`}
                      compact
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}

function taskStatusLabel(status: TaskStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatTaskNoteTime(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : date.toLocaleString();
}

function TaskTabMenu({
  tasks,
  summaries,
  activeRef,
  selected,
  onOpen,
  onSelect,
  variant = 'tab',
}: {
  /** Most recently used first. */
  tasks: TaskRef[];
  summaries: ReadonlyMap<string, TaskMenuSummary>;
  activeRef: string | null;
  selected: boolean;
  onOpen?: () => void;
  onSelect: (ref: string) => void;
  variant?: 'tab' | 'picker';
}) {
  const debugMode = useDebugMode();
  const [openOrder, setOpenOrder] = useState<readonly string[] | null>(null);
  const shown = keepOpenMenuOrder(tasks, openOrder);
  const pickerLabel = (() => {
    if (!activeRef) return 'Choose task';
    const { number, title } = taskMenuLabel(activeRef, summaries.get(activeRef));
    return title ? `${number} ${title}` : number;
  })();
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        setOpenOrder(open ? tasks.map((task) => task.ref) : null);
        if (open) onOpen?.();
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          role={variant === 'tab' ? 'tab' : undefined}
          className={
            variant === 'tab'
              ? `chat-rail-section-tab chat-rail-section-tab-menu${selected ? ' is-active' : ''}`
              : 'chat-rail-compact-picker chat-rail-section-tab-menu'
          }
          aria-selected={variant === 'tab' ? selected : undefined}
        >
          <span>{variant === 'tab' ? 'Task' : pickerLabel}</span>
          <DropdownChevron className="chat-rail-section-tab-chevron" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="app-nav-menu chat-rail-task-menu"
          sideOffset={4}
          align="start"
          aria-label="Choose task"
        >
          {shown.map((task) => {
            const active = task.ref === activeRef;
            const { number, title } = taskMenuLabel(task.ref, summaries.get(task.ref));
            const name = title ? `${number} ${title}` : number;
            const tooltip = debugMode ? [task.ref, title].filter(Boolean).join(' · ') : name;
            return (
              <DropdownMenu.Item
                key={task.ref}
                className={`app-nav-menu-item chat-rail-task-menu-item${active ? ' active' : ''}`}
                aria-current={active ? 'true' : undefined}
                onSelect={() => onSelect(task.ref)}
                title={task.scoped ? `${tooltip} (this thread's task)` : tooltip}
              >
                <span className="chat-rail-menu-check" aria-hidden="true">
                  {active && (
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path
                        d="m2.25 6.25 2.25 2.25 5.25-5.25"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </span>
                {/* The spaces keep the row's accessible name readable; a flex
                    row drops whitespace-only text from layout. */}
                <span className="chat-rail-task-menu-num">{number}</span>
                {title && (
                  <>
                    {' '}
                    <span className="chat-rail-task-menu-title">{title}</span>
                  </>
                )}
                {task.scoped && (
                  <>
                    {' '}
                    <span className="chat-rail-task-menu-scope">This thread</span>
                  </>
                )}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Raster formats the daemon's thumbnail cache may be able to shrink. */
function hasPhotoThumbnail(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(path);
}

function ReferenceTabMenu({
  projectId,
  refs,
  activeKey,
  selected,
  onOpen,
  onSelect,
  variant = 'tab',
}: {
  projectId: string;
  refs: Reference[];
  activeKey: string | null;
  selected: boolean;
  onOpen?: () => void;
  onSelect: (r: Reference) => void;
  variant?: 'tab' | 'picker';
}) {
  const activeName = refs
    .find((reference) => reference.key === activeKey)
    ?.path.split('/')
    .pop();
  const showThumbs = refs.some((reference) => hasPhotoThumbnail(reference.path));
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open) onOpen?.();
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          role={variant === 'tab' ? 'tab' : undefined}
          className={
            variant === 'tab'
              ? `chat-rail-section-tab chat-rail-section-tab-menu${selected ? ' is-active' : ''}`
              : 'chat-rail-compact-picker chat-rail-section-tab-menu'
          }
          aria-selected={variant === 'tab' ? selected : undefined}
        >
          <span>{variant === 'tab' ? 'Files' : (activeName ?? 'Choose file')}</span>
          <DropdownChevron className="chat-rail-section-tab-chevron" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={`app-nav-menu chat-rail-reference-menu${showThumbs ? ' has-thumbs' : ''}`}
          sideOffset={4}
          align="start"
          aria-label="Choose file"
        >
          {refs.map((reference) => {
            const active = reference.key === activeKey;
            const name = reference.path.split('/').pop() || reference.path;
            const icon = <FileTypeIcon name={name} className="chat-rail-reference-menu-icon" />;
            return (
              <DropdownMenu.Item
                key={reference.key}
                className={`app-nav-menu-item chat-rail-reference-menu-item${
                  active ? ' active' : ''
                }`}
                aria-current={active ? 'true' : undefined}
                onSelect={() => onSelect(reference)}
                title={reference.path}
              >
                <span className="chat-rail-menu-check" aria-hidden="true">
                  {active && (
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path
                        d="m2.25 6.25 2.25 2.25 5.25-5.25"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </span>
                {hasPhotoThumbnail(name) ? (
                  <PhotoThumb
                    projectId={reference.projectId ?? projectId}
                    path={reference.path}
                    kind={reference.kind}
                    width={160}
                    alt=""
                    className="chat-rail-reference-menu-thumb"
                    fallback={icon}
                  />
                ) : (
                  icon
                )}
                <span className="chat-rail-reference-menu-name">{name}</span>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Ordered resolution for a reference: try the primary kind's store first
 * (the tool that produced it was almost always right), then fall back to
 * the other two stores if the file isn't where we expected. Returns the
 * kind that actually resolved so the UI can update the pill. Only fall
 * back on 404 — other errors (401, 500, network) propagate.
 */
type ResolvedReference =
  | { kind: RefKind; mode: 'text'; content: string }
  | { kind: RefKind; mode: 'markdown'; content: string; sidecarPath: string }
  | { kind: RefKind; mode: 'media'; mediaKind: 'image' | 'video' | 'audio'; blob: Blob }
  | { kind: RefKind; mode: 'binary' };

async function resolveReference(
  projectId: string,
  reference: Pick<Reference, 'kind' | 'path'>,
): Promise<ResolvedReference> {
  const order: RefKind[] = [
    reference.kind,
    ...(['artifact', 'workspace', 'document'] as const).filter((k) => k !== reference.kind),
  ];
  let lastErr: unknown = null;
  for (const kind of order) {
    try {
      const preview = await api.previewReference(projectId, { kind, path: reference.path });
      if (preview.mode === 'media') {
        const blob = await readBlobByKind(projectId, kind, reference.path);
        return { kind, mode: 'media', mediaKind: preview.mediaKind, blob };
      }
      return { kind, ...preview };
    } catch (err) {
      lastErr = err;
      if (err instanceof GezelApiError && err.status === 404) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? new Error(`not found: ${reference.path}`);
}

async function readBlobByKind(projectId: string, kind: RefKind, path: string): Promise<Blob> {
  if (kind === 'artifact') {
    return api.fetchProjectArtifactBlob(projectId, path);
  }
  if (kind === 'workspace') {
    return api.fetchProjectWorkspaceBlob(projectId, path);
  }
  return api.fetchDocumentBlob(path);
}

function ReferenceViewer({
  projectId,
  reference,
  onClose,
  onResolved,
  wide = false,
  onToggleWide,
}: {
  projectId: string;
  reference: Reference;
  onClose?: () => void;
  onResolved?: (refKey: string, resolvedKind: RefKind) => void;
  /** The pane holds most of the rail (a result has the stage). */
  wide?: boolean;
  /** Present beside the conversation only: there the pane has a width to change. */
  onToggleWide?: () => void;
}) {
  const [content, setContent] = useState<string | null>(null);
  const [contentMode, setContentMode] = useState<'text' | 'markdown' | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [mediaKind, setMediaKind] = useState<'image' | 'video' | 'audio' | null>(null);
  const [machineFile, setMachineFile] = useState(false);
  const [resolvedKind, setResolvedKind] = useState<RefKind>(reference.kind);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const referenceKey = reference.key;
  const referenceKind = reference.kind;
  const referencePath = reference.path;

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setContent(null);
    setContentMode(null);
    setBlobUrl(null);
    setMediaKind(null);
    setMachineFile(false);
    setError(null);
    setActionError(null);
    setResolvedKind(referenceKind);
    void (async () => {
      try {
        const res = await resolveReference(projectId, {
          kind: referenceKind,
          path: referencePath,
        });
        if (cancelled) return;
        if (res.mode === 'media') {
          createdUrl = URL.createObjectURL(res.blob);
          setBlobUrl(createdUrl);
          setMediaKind(res.mediaKind);
        } else if (res.mode === 'binary') {
          setMachineFile(true);
        } else {
          setContent(res.content);
          setContentMode(res.mode);
        }
        setResolvedKind(res.kind);
        if (res.kind !== referenceKind) {
          onResolved?.(referenceKey, res.kind);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof GezelApiError && err.status === 404
              ? `"${referencePath}" was not found in artifacts, workspace, or documents.`
              : (err as Error).message,
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [projectId, referenceKey, referenceKind, referencePath, onResolved]);

  const resolvedDiffers = resolvedKind !== reference.kind;
  const actionRequest = { projectId, kind: resolvedKind, path: reference.path } as const;

  const saveCopy = async () => {
    setActionError(null);
    const action = window.__GEZEL__?.saveReferenceCopy;
    if (!action) {
      setActionError('Saving a copy is available in the desktop app.');
      return;
    }
    try {
      const result = await action(actionRequest);
      if (!result.ok) setActionError(result.error);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const showContainingFolder = async () => {
    setActionError(null);
    const action = window.__GEZEL__?.showReferenceInFolder;
    if (!action) {
      setActionError('Showing the containing folder is available in the desktop app.');
      return;
    }
    try {
      const result = await action(actionRequest);
      if (!result.ok) setActionError(result.error);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="chat-rail-viewer">
      <header className="chat-rail-viewer-header">
        <div>
          <span className={`chat-rail-ref-kind chat-rail-ref-kind-${resolvedKind}`}>
            {resolvedKind.charAt(0).toUpperCase() + resolvedKind.slice(1)}
          </span>
          {resolvedDiffers && (
            <span className="muted small" style={{ marginLeft: '0.35rem' }}>
              (resolved from {reference.kind})
            </span>
          )}
          <ViewerPath path={reference.path} />
        </div>
        <div className="chat-rail-viewer-actions">
          {onToggleWide && (
            <button
              type="button"
              className="tree-actions-trigger chat-rail-viewer-actions-trigger"
              aria-label={wide ? 'Narrower' : 'Wider'}
              title={wide ? 'Narrower' : 'Wider'}
              onClick={onToggleWide}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path
                  d={
                    wide
                      ? 'M1 7h4.5M3.5 4.5 6 7 3.5 9.5M13 7H8.5M10.5 4.5 8 7l2.5 2.5'
                      : 'M1 7h12M3.5 4.5 1 7l2.5 2.5M10.5 4.5 13 7l-2.5 2.5'
                  }
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="tree-actions-trigger chat-rail-viewer-actions-trigger"
                aria-label={`Actions for ${reference.path.split('/').pop() || reference.path}`}
                title="File actions"
              >
                <span aria-hidden="true">⋯</span>
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="app-nav-menu tree-actions-menu chat-rail-viewer-actions-menu"
                sideOffset={4}
                align="end"
              >
                <DropdownMenu.Item className="app-nav-menu-item" onSelect={() => void saveCopy()}>
                  Save copy as…
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="app-nav-menu-item"
                  onSelect={() => void showContainingFolder()}
                >
                  Open containing folder
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {onClose && (
            <button type="button" className="chat-rail-viewer-close" onClick={onClose}>
              ×
            </button>
          )}
        </div>
      </header>
      {actionError && <p className="error small chat-rail-viewer-action-error">{actionError}</p>}
      <div className="chat-rail-viewer-body">
        {error && (
          <p className="chat-rail-viewer-error" role="alert">
            {error}
          </p>
        )}
        {blobUrl !== null && !loading && !error && mediaKind === 'video' && (
          <ReferenceVideoPreview path={reference.path} src={blobUrl} />
        )}
        {blobUrl !== null && !loading && !error && mediaKind === 'audio' && (
          <ReferenceAudioPreview path={reference.path} src={blobUrl} />
        )}
        {blobUrl !== null && !loading && !error && mediaKind === 'image' && (
          <ReferenceImagePreview path={reference.path} src={blobUrl} />
        )}
        {machineFile && !loading && !error && (
          <ReferenceMachineFile
            path={reference.path}
            onSaveCopy={() => void saveCopy()}
            onOpenContainingFolder={() => void showContainingFolder()}
          />
        )}
        {content !== null &&
          !loading &&
          !error &&
          (contentMode === 'markdown' || isMarkdown(reference.path) ? (
            <RenderedMarkdownPreview
              markdown={content}
              projectId={projectId}
              reportPath={resolvedKind === 'artifact' ? reference.path : undefined}
              displayMode={isPresentation(reference.path) ? 'slideshow' : 'linear'}
            />
          ) : runtimeCapabilities().htmlPreview &&
            isHtml(reference.path) &&
            (resolvedKind === 'artifact' || resolvedKind === 'workspace') ? (
            // Artifact or workspace HTML both go through the shared
            // `HtmlPreviewFrame` primitive, which first mints a scoped
            // capability and then loads `/preview/:capability/:source/*`.
            // Relative `<link>` / `<script>` / `<img>` references
            // resolve against sibling files on the same origin.
            <HtmlPreviewFrame
              projectId={projectId}
              path={reference.path}
              source={resolvedKind === 'workspace' ? 'workspace' : 'artifacts'}
              title={reference.path}
              className="chat-rail-viewer-iframe"
            />
          ) : (
            // Global-library HTML has no scoped preview capability. Render it
            // as inert source instead of srcDoc: CSP cannot reliably prevent
            // every document-navigation channel (for example meta refresh)
            // in a normal browser shell.
            <ReferenceCodePreview path={reference.path} content={content} />
          ))}
      </div>
    </div>
  );
}

/**
 * One line, never split inside a word: the folder gives way to an ellipsis
 * first, then the file name, and the whole path is on hover.
 */
function ViewerPath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return (
    <code className="chat-rail-viewer-path" title={path}>
      {folder && <span className="chat-rail-viewer-path-folder">{folder}</span>}
      <span className="chat-rail-viewer-path-name">{name}</span>
    </code>
  );
}

function ReferenceCodePreview({ path, content }: { path: string; content: string }) {
  const editorTheme = useEffectiveTheme();
  const documentView = useDocumentViewProps();
  // The pane only reads, so it shows no formatting keys.
  if (isPlainTextFile(path)) return <pre className="plain-text-file">{content}</pre>;
  return (
    <div className="chat-rail-viewer-code">
      <EditorShell
        {...GEZEL_WRITE_CANVAS}
        {...gezelEditorHost()}
        {...documentView}
        key={path}
        initialMarkdown={content}
        fileName={path}
        height="100%"
        colorScheme={editorTheme}
        showPlayTab={false}
        showFormattingControls={false}
        showInsertControls={false}
        fullWidth
        readOnly
      />
    </div>
  );
}

function ReferenceImagePreview({ path, src }: { path: string; src: string }) {
  return (
    <div className="chat-rail-viewer-code">
      <img
        key={path}
        src={src}
        alt={path}
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          objectFit: 'contain',
          display: 'block',
          margin: '0 auto',
        }}
      />
    </div>
  );
}

function ReferenceVideoPreview({ path, src }: { path: string; src: string }) {
  return (
    <div className="chat-rail-viewer-code">
      {/* biome-ignore lint/a11y/useMediaCaption: generated clips have no caption track. */}
      <video
        key={path}
        src={src}
        controls
        preload="metadata"
        playsInline
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          display: 'block',
          margin: '0 auto',
          background: '#000',
        }}
      />
    </div>
  );
}

function ReferenceAudioPreview({ path, src }: { path: string; src: string }) {
  return (
    <div className="chat-rail-viewer-code chat-rail-audio-preview">
      {/* biome-ignore lint/a11y/useMediaCaption: user-created audio has no caption track. */}
      <audio key={path} src={src} controls preload="metadata" />
    </div>
  );
}

/** What a file is, in a person's words, when the pane cannot show it. */
function unshownFileKind(path: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  switch (ext) {
    case 'pptx':
    case 'ppt':
    case 'odp':
    case 'key':
      return 'presentation';
    case 'docx':
    case 'doc':
    case 'odt':
    case 'rtf':
    case 'pages':
      return 'document';
    case 'xlsx':
    case 'xls':
    case 'ods':
    case 'numbers':
      return 'spreadsheet';
    case 'pdf':
      return 'PDF';
    default:
      return null;
  }
}

function ReferenceMachineFile({
  path,
  onSaveCopy,
  onOpenContainingFolder,
}: {
  path: string;
  onSaveCopy: () => void;
  onOpenContainingFolder: () => void;
}) {
  const kind = unshownFileKind(path);
  const title = kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'File';
  return (
    <div className="chat-rail-machine-file">
      <svg
        className="chat-rail-machine-file-icon"
        width="40"
        height="40"
        viewBox="0 0 40 40"
        fill="none"
        aria-hidden="true"
      >
        <path d="M10 4h13l7 7v25H10z" stroke="currentColor" strokeWidth="1.5" />
        <path d="M23 4v8h7M15 21h10M15 26h10" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <p className="chat-rail-machine-file-label">{title}</p>
      <p className="chat-rail-machine-file-note">
        {kind
          ? `Gezel can't show a preview of this ${kind} here.`
          : "Gezel can't show this kind of file here."}
      </p>
      <code className="chat-rail-machine-file-path">{path}</code>
      <div className="chat-rail-machine-file-actions">
        <button type="button" onClick={onSaveCopy}>
          Save copy as…
        </button>
        <button type="button" onClick={onOpenContainingFolder}>
          Open containing folder
        </button>
      </div>
    </div>
  );
}

function RenderedMarkdownPreview({
  markdown,
  projectId,
  reportPath,
  articleId = 'ref-preview',
  displayMode = 'linear',
  compact = false,
}: {
  markdown: string;
  projectId: string;
  /** Artifacts-relative path when this preview shows an artifact — enables gezel-action cards. */
  reportPath?: string;
  /** Keeps multiple compact Markdown documents from sharing generated ids. */
  articleId?: string;
  /** Imported presentations navigate one slide at a time; other documents scroll. */
  displayMode?: 'linear' | 'slideshow';
  /** Hug the host (a task note's list item) instead of carrying page insets. */
  compact?: boolean;
}) {
  const doc = useMemo(() => {
    try {
      const mdDoc = parseMarkdown(markdown);
      return markdownToDoc(mdDoc, { articleId });
    } catch {
      return null;
    }
  }, [articleId, markdown]);
  const effective = useEffectiveTheme();
  // Report artifacts may embed gezel-action blocks — register the fence
  // renderer so recommendations render as fireable cards in the rail.
  const fenceRenderers = useMemo(
    () =>
      reportPath && hasReportActionFence(markdown)
        ? makeReportActionFenceRenderers({ projectId, reportPath })
        : undefined,
    [markdown, projectId, reportPath],
  );
  // The report theme from [chat-theme.ts](./chat-theme.ts): chat's palette in
  // the app's sans. Gezel-tinted surface (warm/sage, not Squisq's stock cool
  // slate-blue) so the previewer reads as part of the app chrome.
  const surface = effective === 'dark' ? GEZEL_DARK_SURFACE : GEZEL_LIGHT_SURFACE;
  if (!doc) return <pre className="chat-rail-viewer-raw">{markdown}</pre>;
  if (displayMode === 'slideshow') {
    return (
      <div className="chat-rail-viewer-slideshow">
        <DocPlayer
          doc={doc}
          displayMode="slideshow"
          showControls
          enableSwipe
          globalKeyboardShortcuts={false}
        />
      </div>
    );
  }
  // Files in the rail are working documents — reports, plans, notes — rendered
  // in the report theme on the rail's own reading surface, in Squisq's
  // document register: a masthead and em-based headings. The page register
  // set a 44px cover title in a pane under 400px wide.
  return (
    <div className="chat-rail-viewer-markdown">
      <LinearDocView
        doc={doc}
        theme={gezelReportThemeForMode(effective)}
        surface={surface}
        fenceRenderers={fenceRenderers}
        thinMargins={compact}
        variant="document"
      />
    </div>
  );
}
