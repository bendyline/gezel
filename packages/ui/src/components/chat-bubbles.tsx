import type {
  ChatEvent,
  ChatMessageToolCall,
  ChatTurnErrorDetail,
  ContextCompaction,
  MessageGrounding,
  Project,
  Question,
  ReferencedFile,
  SessionGpuTask,
  TaskDeliverable,
  ToolCallAudio,
  ToolCallCard,
  ToolCallImage,
  ToolCallVideo,
} from '@bendyline/gezel';
import type { PromptInclusion, TaskHandoffNote } from '@bendyline/gezel';
import { formatUsd, plainRoleTitle, roleForMatching } from '@bendyline/gezel';
import {
  contextLoopHaltNotice,
  handoffContextLine,
  handoffHeadline,
  handoffKindLabel,
  isContextMaintenanceNotice,
  parseTaskHandoffNote,
  promoteBareChannelNames,
} from '@bendyline/gezel';
import type { MediaProvider } from '@bendyline/squisq';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ReportResultButton } from './ReportResultButton.js';
import { formatDebugBundle } from './chat-debug-bundle.js';
import { humanizeChatError } from './chat-error-copy.js';
import { queueNoticeIsFresh } from './chat-live-slot.js';
import { sameJson } from './chat-timeline-helpers.js';
import { formatContextWindow } from './model-context.js';

export { formatDebugBundle } from './chat-debug-bundle.js';

import { LinearDocView, MediaContext } from '@bendyline/squisq-react';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import type { FontFamily, Theme } from '@bendyline/squisq/schemas';
import {
  type CSSProperties,
  Fragment,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api.js';
import { isUserCancelledTurnError } from '../error-report.js';
import { Tooltip } from '../primitives/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { requestSettingsSection } from '../settings-nav.js';
import { useEffectiveTheme } from '../theme.js';
import { AudioPlayer } from './AudioPlayer.js';
import { CrewIntroCard } from './CrewIntroCard.js';
import { DeliverableCard } from './DeliverableCard.js';
import { DraftPlanCard } from './DraftPlanCard.js';
import { GezelIcon } from './GezelIcon.js';
import { ImagePreview } from './ImagePreview.js';
import { MessageActionIcon } from './MessageActionIcon.js';
import { MessageInclusions } from './MessageInclusions.js';
import { PendingQuestionCard } from './PendingQuestionCard.js';
import { PersonLabel } from './PersonLabel.js';
import { ReportErrorLink } from './ReportErrorLink.js';
import { SectionIcon } from './SectionIcon.js';
import { ToolArgsSummary } from './ToolArgsSummary.js';
import { ToolCraftbookCard } from './ToolCraftbookCard.js';
import { ToolDiffBlock } from './ToolDiffBlock.js';
import { WorkChunksCount } from './WorkChunksCount.js';
import { markdownToChatDoc, prepareChatMarkdown } from './chat-markdown.js';
import type { OpenChatReference } from './chat-open-command.js';
import {
  gezelChatThemeForMode,
  gezelReadingSurfaceForMode,
  gezelReportThemeForMode,
} from './chat-theme.js';
import { ToolAudioRow, ToolImageRow, ToolVideoRow } from './chat-tool-media.js';
import {
  citationFromHref,
  evidenceTitle,
  linkifyCitations,
  replySources,
} from './citation-linkify.js';
import { formatElapsedClock } from './elapsed-time.js';
import { fileRefFromHref, linkifyFileRefs } from './file-linkify.js';
import { useFlaggedSentences } from './grounding-flags.js';
import { shouldDisplayIntent } from './intent-display.js';
import { knowledgeRefFromHref, linkifyKnowledgeRefs } from './knowledge-linkify.js';
import {
  openKnowledgeDocumentActions,
  openProjectFileActions,
  openTabAction,
  runNavActions,
} from './nav-actions.js';
import { requestOutputPaneFullWindow } from './output-pane-maximize.js';
import {
  type PendingToolCall,
  dropExecutedPending,
  formatPendingArgsPreview,
  parsePendingToolCalls,
} from './pending-tool-calls.js';
import { plainStatement } from './plain-markdown.js';
import { type MarkdownWalkNode, isRawHtmlDump, toHtmlCodeFence } from './raw-html-dump.js';
import { stripVisibleToolCallMarkup } from './strip-tool-call-markup.js';
import { liveToolArgsReader, renderToolArgsFragment } from './tool-args-fragment.js';
import {
  type ToolLabelParts,
  formatDurationShort,
  isKnownTool,
  toolActivityLabel,
  toolActivityLine,
  toolArgReader,
  toolArgsDisplaySummary,
  toolDisplayName,
  toolErrorSummary,
  toolLabelText,
  toolTarget,
  toolTargetLabel,
} from './tool-display.js';
import {
  VISIBLE_TOOL_FAILURES,
  isMachinePayload,
  unresolvedToolFailures,
} from './tool-failures.js';

/**
 * A tool-only turn still said something through its final action. Use the
 * existing human label + persisted argument summary as the visible closing
 * line instead of blaming the model for omitting prose. The full sequence
 * remains available in the step disclosure immediately above it.
 */
export function summarizeTerminalToolCall(toolCalls: ChatMessageToolCall[]): string {
  const finalCall = toolCalls[toolCalls.length - 1];
  if (!finalCall) return '';
  const detail = finalCall.argsSummary
    ? toolArgsDisplaySummary(finalCall.argsSummary.trim())
    : finalCall.path?.trim();
  const action = `${toolDisplayName(finalCall.name)}${detail ? ` — ${detail}` : ''}`.replace(
    /[.!?]+$/,
    '',
  );
  return finalCall.success ? `Last action: ${action}.` : `Last action failed: ${action}.`;
}

/**
 * Build the inline style for a rendered bubble body: the gezel's font
 * family plus an optional `--gezel-font-scale` CSS variable (consumed by
 * `.msg-body-rendered .squisq-linear-content` in
 * styles/shared-content.css to size the font proportionally). Returns
 * undefined when neither applies.
 */
function bubbleBodyStyle(fontFamily?: string, fontScale?: number): CSSProperties | undefined {
  const scaled = fontScale !== undefined && fontScale !== 1;
  if (!fontFamily && !scaled) return undefined;
  return {
    // Both channels: `fontFamily` inherits into plain `.msg-body` text,
    // while `--gezel-chat-font` reaches Squisq-rendered content whose
    // inline system-ui stack the stylesheet overrides (see the
    // `.msg-body-rendered .squisq-linear-content` rule).
    ...(fontFamily ? ({ fontFamily, '--gezel-chat-font': fontFamily } as CSSProperties) : {}),
    ...(scaled ? ({ '--gezel-font-scale': String(fontScale) } as CSSProperties) : {}),
  };
}

export interface ToolActivity {
  name: string;
  durationMs: number;
  success: boolean;
  errorMessage?: string;
  /** File path the tool touched, when the tool carries one. */
  path?: string;
  /** Ordered file paths touched by a batched filesystem tool. */
  paths?: string[];
  /** Compact, human one-liner — rendered inline with the name. */
  argsSummary?: string;
  /** Full, readable args (every field, untruncated) for the expand + copy affordance. */
  argsFull?: string;
  /** Short full response, or a bounded beginning/end summary for a long response. */
  resultText?: string;
  /** True when `resultText` is a bounded summary rather than the complete response. */
  resultTruncated?: boolean;
  /**
   * Project the tool fired against. Required on cross-project surfaces
   * like the Meester's global timeline so a `write_artifact` call in
   * project X doesn't silently create a References-pane entry that
   * resolves against the default project. Set by whoever publishes the
   * ToolActivity (the SSE envelope handler in ChatTimelineView, or the
   * ChatComposer using its own `projectId` prop).
   */
  projectId?: string;
  /**
   * Image artifacts the tool returned (Playwright `browser_*` screenshots,
   * etc.). Paths are relative to the project's artifacts/ root. Rendered
   * as clickable thumbnails under the tool row.
   */
  images?: ToolCallImage[];
  /**
   * Audio artifacts the tool returned (synthesize_speech narrations).
   * Same artifact-path resolution as `images`. Rendered as inline
   * playback rows under the tool entry.
   */
  audios?: ToolCallAudio[];
  /**
   * Video artifacts the tool returned (`generate_video`). Rendered as an
   * inline `<video>` player under the tool row.
   */
  videos?: ToolCallVideo[];
  /**
   * Unified diff describing the change a surgical-edit tool made
   * (`replace_in_file`, `apply_patch`, `insert_at_marker`). When set, the
   * tool row gets a collapsible `<ToolDiffBlock>` underneath showing
   * the before/after with `+`/`-` line coloring.
   */
  diff?: string;
  addedLines?: number;
  removedLines?: number;
  /**
   * Rich inline card payload for tools with special renderings
   * (craftbook start, step advance). When set, a `<ToolCraftbookCard>`
   * renders beneath the tool row — and, on completed bubbles, promoted
   * above the collapsed step list like generated media.
   */
  card?: ToolCallCard;
}

export type InlineWarning = Extract<ChatEvent, { type: 'warning' }>;
type WarningValue = string | InlineWarning;

export interface MessageBubbleProps {
  role: 'user' | 'assistant';
  content: string;
  authorLabel: string;
  authorIcon: string | null;
  /** Author's persisted poppetje. Preferred over `authorIcon` for rendering. */
  authorPoppetje?: import('@bendyline/gezel').Poppetje | null;
  /** When true and the gezel has a custom icon.svg, show that instead of the poppetje. */
  authorIconOverride?: boolean;
  /**
   * The gezel's role (Meester, Voorman, Reviewer, etc.) — rendered as
   * a muted suffix to the right of the name. Optional; user bubbles
   * ignore this. Pulled from the gezel's frontmatter at the call site.
   */
  authorRole?: string;
  /** The speaker is the main crew member of the project they speak in: the star. */
  authorMainCrewMember?: boolean;
  /**
   * Native-title tooltip for the author name + icon. Used to surface
   * "which provider + model is actually handling this session"
   * on hover, so drift between the user's Default-provider pick
   * and what a given session actually dispatches to is visible
   * without digging through logs. Format is caller's choice —
   * short phrases render best. Assistant bubbles only.
   */
  authorTooltip?: string;
  /**
   * When set, render a muted pill next to the author role — used to
   * surface that this session's provider/model differs from the user's
   * current global default. The caller decides *when* drift is shown
   * (compare session-pinned routing to `config.provider` +
   * `config.defaultModel`) and *what* the pill text says. Omit to
   * hide the pill entirely — its presence itself is the signal.
   */
  driftLabel?: string;
  /**
   * When the message was injected by another gezel (via `messageGezel`),
   * this names the sender. Drives the distinct "Aldric → Maya" bubble.
   */
  from?: { gezelId: string; gezelName: string };
  /**
   * Pictures the sender made in the turn this handoff relays, shown with its
   * words so the person sees them in the chat they are in. See
   * `ChatMessage.relayedImages`.
   */
  relayedImages?: NonNullable<import('@bendyline/gezel').ChatMessage['relayedImages']>;
  /**
   * This user message was delivered from the mid-turn queue as a nudge
   * (typed while the previous turn was streaming). Renders a small
   * "nudged" chip after the author label. User bubbles only.
   */
  nudge?: boolean;
  /**
   * The machinery authored this user-role message — a task dispatch seed,
   * a step handoff, a page reaction. Labels the bubble **System** instead
   * of "You" and mutes it, so internal instructions ("call
   * `advance_task_step`…") never read as words the person typed. User
   * bubbles only.
   */
  origin?: 'system';
  /**
   * Name of the gezel whose session this bubble lives in — used as the
   * receiver label in the "sender → receiver" header. Required when
   * `from` is set.
   */
  receiverLabel?: string;
  /** Project name to surface as "re: {project}" context. Optional. */
  projectLabel?: string;
  /** Extra classes applied to the wrapper (e.g. timeline fade). */
  extraClass?: string;
  /**
   * Identifies this rendered bubble for the chat-timeline's
   * IntersectionObserver — used by the sticky context header to
   * track which bubble the user has scrolled past. Pass-through
   * to a DOM `data-msg-id` attribute on the wrapper. Same pattern
   * for `dataSessionId`; together they let the observer derive
   * "topmost-occluding assistant + most-recent user message in
   * the same session" without re-deriving from React state.
   */
  dataMsgId?: string;
  dataSessionId?: string;
  /**
   * Resolver for pasted-image references inside the content. User and
   * assistant messages always render through Squisq's markdown pipeline;
   * when this is supplied, relative image references such as
   * `![...](images/…)` can additionally resolve against the session.
   */
  mediaProvider?: MediaProvider | null;
  /**
   * Real project files the assistant reply mentioned — artifacts drawer
   * and workspace tree alike. Drives the chip row rendered under the
   * bubble and — combined with the markdown pipeline — linkification of
   * matching inline code spans. Populated by the server-side parser at
   * message-persist time and backfilled on read for pre-existing
   * messages.
   */
  referencedFiles?: readonly ReferencedFile[];
  /**
   * The finished file a task wrap-up hands over. Rendered as a card that
   * closes the bubble, so the deck the person asked for is the last thing
   * they read rather than one path among the working files.
   */
  deliverable?: TaskDeliverable;
  /**
   * Task refs (`projectId/num`) the assistant reply mentioned. Same
   * shape as `referencedFiles` — populated by the server-side
   * parser, gated on the task existing. Surfaced as click-through
   * chips next to the file chips.
   */
  referencedTasks?: string[];
  /** Saved copies of what this USER turn named (a web page), shown as rows that open the copy. */
  inclusions?: readonly PromptInclusion[];
  /**
   * Indexed-context sources this USER turn consulted (proactive retrieval) —
   * including the exact excerpt injected by newer daemons. Renders as a
   * collapsed "Consulted N sources" row with an approximate token count and nested source
   * disclosures. Rows with a path deep-link through the same nav actions as
   * search results (line-anchored). Older citation-only sessions still render.
   */
  retrieval?: {
    injectedBytes?: number;
    hits: ReadonlyArray<{
      source: string;
      projectId?: string;
      path?: string;
      line?: number;
      lineEnd?: number;
      score: number;
      uri?: string;
      title?: string;
      catalogId?: string;
      catalogVersion?: string;
      injectedText?: string;
      injectedBytes?: number;
    }>;
  };
  /**
   * Called when a chip or an inline code-span link is activated. The
   * timeline wraps this to include the originating message's
   * `projectId`, so cross-project surfaces like the Meester's global
   * timeline can route the lookup to the correct project.
   */
  onFileReference?: (file: ReferencedFile) => void;
  /**
   * Opens a path carried by a successful file-tool row in the same
   * References viewer as `/open`. Unlike `onFileReference`, this also
   * supports shared-library documents, which never appear in the reply
   * parser's `ReferencedFile` union.
   */
  onOpenReference?: (reference: OpenChatReference) => void;
  /**
   * Called when a referenced-task chip is activated. Receives the full
   * `projectId/num` ref. Surfaces like the Meester's timeline can wire
   * this to dispatch a `gezel:open-tab` event with `kind: 'task'`.
   */
  onTaskReference?: (ref: string) => void;
  /**
   * Opens a task BESIDE the chat (the rail's Task pane) — the inline
   * craftbook cards' primary open verb, distinct from `onTaskReference`
   * (which surfaces wire to the full task tab). Absent → the card falls
   * back to the full-tab open itself.
   */
  onFocusTask?: (ref: string) => void;
  /**
   * MCP tool invocations from the turn that produced this reply. When
   * present + non-empty, a collapsible "N steps" expando renders at the
   * top of the bubble. Assistant messages only — user/handoff bubbles
   * ignore this.
   */
  toolCalls?: ChatMessageToolCall[];
  /**
   * Chain-of-thought the local providers captured from `<think>` /
   * `<reasoning>` tags during this turn. When present, renders below
   * the tool history expando as a collapsed "Thinking" disclosure so
   * users can re-read the model's deliberation without it dominating
   * the bubble. Assistant messages only.
   */
  reasoning?: string;
  /**
   * Observed span of the provider's streamed reasoning chunks. Omitted
   * when the provider only exposes reasoning after the turn, since total
   * response latency would incorrectly include queueing and tool work.
   */
  reasoningDurationMs?: number;
  /** What the reply cost in US dollars, where the provider reports it. */
  costUsd?: number;
  /**
   * Tool-call bodies the salvage layer couldn't parse on this turn.
   * When the visible content is empty AND this is non-empty, the
   * bubble derives a "what the model was trying to do" summary from
   * the parsed tool name and renders the bodies in a collapsible
   * expander — far more useful than the generic "No response" copy
   * the empty-bubble placeholder used to fall back to.
   */
  attemptedToolCalls?: Array<{ body: string; reason?: string }>;
  /**
   * Project the message lives under. Used by the tool-history expando
   * to load image artifact thumbnails (the `images[]` on a tool call
   * are project-scoped paths). Optional because not every caller has
   * a project in scope (the live composer passes its own; reload paths
   * pass the session's project).
   */
  projectId?: string;
  /**
   * Phase-announcement offsets captured during the turn
   * (Copilot `report_intent`). When present, the body renders as
   * `[text slice] <IntentDivider> [next slice] …` so the bubble shows
   * the same HR dividers the live streaming bubble showed while the
   * turn was in flight.
   */
  intents?: Array<{ label: string; afterChars: number }>;
  /**
   * The structured question this assistant turn posed via
   * `ask_user_question` (looked up by `pendingQuestionId`). When set,
   * the card renders below the body. Pending questions stay
   * interactive; answered ones collapse to a one-line summary.
   */
  question?: Question;
  /** Called by the card after the user answers / skips. */
  onQuestionAnswered?: (q: Question) => void;
  /**
   * Chat bubble font override (CSS `font-family` value). For normal
   * assistant bubbles this is the session gezel's font; for inter-gezel
   * handoff bubbles (`from` set) it's the *sender* gezel's font. User
   * bubbles ignore this — typography is a gezel identity thing.
   */
  fontFamily?: string;
  /**
   * Per-font size-adjustment factor (default 1) that keeps differently
   * proportioned typefaces reading at roughly the same visual size.
   * Applied as the `--gezel-font-scale` CSS variable on the bubble body.
   */
  fontScale?: number;
  /**
   * When true, the gutter toolbar reveals a second "copy debug bundle"
   * button on assistant bubbles — fetches the freshly-computed system
   * prompt + recent messages + model metadata for this session and
   * copies it as a markdown bundle for prompt-debugging investigations.
   * Driven by `config.debugMode`. Hidden in normal use.
   */
  debugMode?: boolean;
  /**
   * Craftbook cards an earlier card for the same task already stands for
   * (see craftbook-card-dedupe.ts). Their plain rows stay in the steps.
   */
  hiddenCards?: ReadonlySet<ToolCallCard>;
  /**
   * The session id this bubble belongs to — required for the debug
   * bundle fetch. Already passed via `dataSessionId` for the timeline's
   * IntersectionObserver, but the toolbar button needs it as a prop
   * since it's used in a callback rather than read from the DOM.
   */
  sessionId?: string;
  /**
   * The message's `at` ISO timestamp — used by the debug bundle fetch
   * to slice the message window up to this bubble. The recent message
   * window in the bundle reflects what the model would have seen if
   * it were rebuilt at this point in the transcript.
   */
  messageAt?: string;
  /**
   * True when this bubble is an empty intermediate of the continuation
   * loop — the model emitted tools but no closing text on this turn,
   * AND the next assistant message in the same session has real
   * content. The empty bubble still renders so the timeline stays
   * granular, but the "Ask again or prompt for a recap" placeholder
   * is replaced with a quieter "(continued in the next turn)" line —
   * the recap actually happened, the user doesn't need to act.
   * Computed at the timeline level via next-row peek.
   */
  recoveredInNextTurn?: boolean;
  /**
   * Skip the author header row. The threaded timeline sets this on
   * consecutive replies by the same gezel so an author run reads as
   * one voice (Slack-style) instead of restating "SOFIYA · Language
   * Trainer" above every bubble. Assistant bubbles only — user and
   * handoff headers always render.
   */
  suppressHeader?: boolean;
  /**
   * Short relative-time label ("14m ago") appended to the header.
   * The threaded timeline sets it on thread roots and on late replies
   * — with replies grouped under their trigger, vertical adjacency no
   * longer implies wall-clock adjacency, so the header carries the
   * time cue.
   */
  timestampLabel?: string;
  /**
   * The persisted message's `synthetic` marker. Only `'turn-aborted'`
   * changes rendering: a killed turn's salvage record carries whatever
   * the model streamed before the kill, so an abort that never reached
   * visible text is otherwise shaped exactly like a model that had
   * nothing to say. Without this the empty-body placeholder guesses
   * from `reasoning`/`toolCalls` and reports a four-hour timeout as
   * "produced reasoning but no visible reply".
   */
  synthetic?: import('@bendyline/gezel').ChatMessage['synthetic'];
  /** Facts displayed by the dedicated automatic-compaction timeline marker. */
  contextCompaction?: ContextCompaction;
  /** The crew a `crew-introduction` message introduces, drawn as cards. */
  crewIntroduction?: import('@bendyline/gezel').CrewIntroduction;
  /** Portraits for the crew cards. */
  crewGezels?: ReadonlyMap<string, import('@bendyline/gezel').GezelSummary>;
  /** On a task wrap-up: the gezel who made the deliverable, credited on its card. */
  makerGezel?: {
    id: string;
    name: string;
    icon?: string | null;
    poppetje?: import('@bendyline/gezel').Poppetje | null;
    iconOverride?: boolean;
  };
  /** The name of the project the deliverable lives in. */
  deliverableProject?: Project | undefined;
  /**
   * Warnings persisted on the message — on a `turn-aborted` record the
   * first entry is the abort reason itself (`[llama-cpp] timed out
   * after 14400s`), and provider degradation / context-pressure notices
   * arrive here too. `StreamingBubble` renders these live; without the
   * same banner on the persisted bubble they disappear the moment it
   * replaces the streaming one, leaving the reason readable only in a
   * session-debug bundle.
   */
  warnings?: WarningValue[];
  /**
   * A factual-mode reply's numbered evidence and citation check. The body's
   * `[n]` markers link to it, and a collapsed "Sources" row lists it with
   * any statements no source showed.
   */
  grounding?: MessageGrounding;
}

type RetrievalDisplayHit = NonNullable<MessageBubbleProps['retrieval']>['hits'][number];

function formatEstimatedTokens(bytes: number): string {
  const tokens = Math.ceil(bytes / 4);
  return `~${tokens.toLocaleString()} ${tokens === 1 ? 'token' : 'tokens'}`;
}

function openRetrievalSource(
  hit: Pick<RetrievalDisplayHit, 'source' | 'path' | 'projectId' | 'line' | 'lineEnd'>,
  activeProjectId?: string,
): void {
  if (!hit.path) return;
  if (hit.source === 'shared') {
    runNavActions([openTabAction({ kind: 'document', path: hit.path })]);
    return;
  }
  const targetProject = hit.projectId ?? activeProjectId;
  if (!targetProject) return;
  const intent = {
    projectId: targetProject,
    path: hit.path,
    source: (hit.source === 'artifacts' ? 'artifacts' : 'workspace') as 'artifacts' | 'workspace',
    ...(hit.line ? { line: hit.line } : {}),
    ...(hit.lineEnd ? { lineEnd: hit.lineEnd } : {}),
  };
  runNavActions(openProjectFileActions(intent));
}

/**
 * The bubble header's hover text. It leads with the role because a narrow
 * timeline hides the role (`chat-timeline` container query in
 * styles/chat.css), and hovering the name is then the way to read it.
 */
export function authorTitle(role: string | undefined, tooltip: string | undefined) {
  const parts = [role?.trim(), tooltip].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * The mark beside a speaker's name in chat headers. Two speakers get one:
 * the meester (the front-door figure) a top hat, and a project's main crew
 * member the star, matching the project's crew list. The star follows the
 * project, not the role: it marks a Builder working alone as it marks a
 * crew lead (`speaksAsMainCrewMember`). Every other role reads as text
 * alone, so there is no glyph to invent for each "Reviewer" or "Designer".
 * It rides with the name, so it stays when a narrow timeline drops the
 * role. The hat is drawn, not an emoji: the 🎩 broke the no-emoji rule
 * (2026-11-09).
 */
export function roleGlyph(role: string | undefined, mainCrewMember = false): ReactNode {
  const key = role ? roleForMatching(role).toLowerCase().trim() : '';
  if (key === 'meester') {
    return (
      <span className="msg-role-glyph msg-role-glyph-hat" aria-hidden>
        <svg viewBox="0 0 16 16" width="1em" height="1em" focusable="false" aria-hidden="true">
          <path
            fill="currentColor"
            d="M4.5 2.5h7l-.6 7.5H5.1zM1.5 11.2c0-.5.4-.7.9-.7h11.2c.5 0 .9.2.9.7 0 1-2.9 1.8-6.5 1.8s-6.5-.8-6.5-1.8z"
          />
        </svg>
      </span>
    );
  }
  return mainCrewMember ? (
    <span className="msg-role-glyph" aria-hidden>
      ⭐
    </span>
  ) : null;
}

/**
 * A task hand-off, rendered as a short letter rather than the dispatch
 * paragraph the model was actually sent. The seed's four sentences of
 * tool-calling procedure are written for the model and read as noise in a
 * transcript, so they move into the "Full note" expando — one line of
 * provenance rather than the opening of the thread. `msg-user` stays on the
 * wrapper because the timeline's sticky-header pass identifies the turn a
 * reply belongs to by that class.
 */
function HandoffNoteCard({
  note,
  receiver,
  full,
  projectLabel,
  timestampLabel,
  extraClass,
  dataMsgId,
  dataSessionId,
  onTaskReference,
  debugMode = false,
}: {
  note: TaskHandoffNote;
  receiver: string;
  full: string;
  projectLabel?: string;
  timestampLabel?: string;
  extraClass?: string;
  dataMsgId?: string;
  dataSessionId?: string;
  onTaskReference?: (ref: string) => void;
  /** The task's id ("trip/1") is for debugging; everyone else gets "Open task". */
  debugMode?: boolean;
}) {
  const context = handoffContextLine(note);
  return (
    <div
      className={`msg msg-user msg-system msg-handoff-note${extraClass ? ` ${extraClass}` : ''}`}
      data-msg-id={dataMsgId}
      data-session-id={dataSessionId}
    >
      <div className="msg-handoff-note-card">
        <div className="msg-handoff-note-head">
          <span className="msg-handoff-note-kind">{handoffKindLabel(note)}</span>
          {projectLabel && <span className="msg-handoff-note-project">· in {projectLabel}</span>}
          {timestampLabel && <span className="msg-role-time">· {timestampLabel}</span>}
        </div>
        <p className="msg-handoff-note-headline">{handoffHeadline(note, receiver)}</p>
        {context && <p className="msg-handoff-note-context">{context}</p>}
        <div className="msg-handoff-note-actions">
          {onTaskReference ? (
            <button
              type="button"
              className="msg-ref-chip msg-ref-chip-label"
              onClick={() => onTaskReference(note.taskRef)}
              title={`Open task ${note.taskRef}`}
            >
              {debugMode ? `Task ${note.taskRef}` : 'Open task'}
            </button>
          ) : (
            debugMode && <span className="msg-handoff-note-ref">Task {note.taskRef}</span>
          )}
          <details className="msg-handoff-note-details">
            <summary>Full note</summary>
            <p className="msg-handoff-note-full">{full}</p>
          </details>
        </div>
      </div>
    </div>
  );
}

function MessageBubbleView({
  role,
  content,
  authorLabel,
  authorIcon,
  authorPoppetje,
  authorIconOverride,
  authorRole,
  authorMainCrewMember,
  authorTooltip,
  driftLabel,
  from,
  relayedImages,
  nudge,
  origin,
  receiverLabel,
  projectLabel,
  extraClass,
  mediaProvider,
  referencedFiles,
  deliverable,
  referencedTasks,
  retrieval,
  inclusions,
  onFileReference,
  onOpenReference,
  onTaskReference,
  onFocusTask,
  toolCalls,
  reasoning,
  reasoningDurationMs,
  costUsd,
  attemptedToolCalls,
  projectId,
  intents,
  question,
  onQuestionAnswered,
  fontFamily,
  fontScale,
  dataMsgId,
  dataSessionId,
  debugMode,
  hiddenCards,
  sessionId,
  messageAt,
  recoveredInNextTurn,
  suppressHeader,
  timestampLabel,
  synthetic,
  contextCompaction,
  crewIntroduction,
  crewGezels,
  makerGezel,
  deliverableProject,
  warnings,
  grounding,
}: MessageBubbleProps) {
  // When the assistant reply referenced real files, pre-process the
  // markdown so code spans matching those filenames become clickable
  // links. Rewriting happens once per bubble. Also runs the
  // display-only tool-call markup scrub here — when the salvage layer
  // missed a malformed tool-call shape (truncated tags, hybrid formats),
  // the markup persists in the stored message; this hides it from the
  // user without altering the persisted transcript (so the model's
  // next-turn view still contains exactly what it emitted).
  //
  // Also runs `promoteBareChannelNames` so any bare `thought\n` /
  // `analysis\n` leaks that landed in the persisted message (e.g. from
  // a profile that didn't opt into `reasoning.strip-channel-tags`, or
  // a message saved before that behavior shipped) get cleaned up at
  // render time. Idempotent — text that's already been promoted is a
  // no-op.
  // The sources this reply cites, numbered from 1 as its reader counts them;
  // the ledger's numbers run across the whole session.
  const citedSources = useMemo(
    () => replySources(content, grounding?.evidence),
    [content, grounding],
  );
  const displayContent = useMemo(() => {
    const scrubbed = linkifyCitations(
      linkifyKnowledgeRefs(promoteBareChannelNames(stripVisibleToolCallMarkup(content))),
      grounding?.evidence,
      citedSources.shownAs,
    );
    if (!referencedFiles || referencedFiles.length === 0) return scrubbed;
    return linkifyFileRefs(scrubbed, referencedFiles);
  }, [content, referencedFiles, grounding, citedSources]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [focusedCitation, setFocusedCitation] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Walk `displayContent` and splice intent dividers at their offsets.
  // Produces an ordered list of `text` slices + `intent` markers. A
  // trailing intent (offset == content length) renders as a final
  // divider with no following text, which is the desired behavior for
  // "model announced the next phase then the turn ended."
  //
  // Offsets are clamped to content length in the service write path,
  // so mis-ordered or out-of-range entries sort cleanly into "end of
  // message" dividers rather than throwing here.
  const bodySegments = useMemo(() => {
    const segs: Array<{ kind: 'text'; content: string } | { kind: 'intent'; label: string }> = [];
    if (!intents || intents.length === 0) {
      segs.push({ kind: 'text', content: displayContent });
      return segs;
    }
    const sorted = [...intents].sort((a, b) => a.afterChars - b.afterChars);
    let cursor = 0;
    for (const it of sorted) {
      if (!shouldDisplayIntent(it.label)) continue;
      const at = Math.max(cursor, Math.min(it.afterChars, displayContent.length));
      if (at > cursor) {
        segs.push({ kind: 'text', content: displayContent.slice(cursor, at) });
        cursor = at;
      }
      segs.push({ kind: 'intent', label: it.label });
    }
    if (cursor < displayContent.length) {
      segs.push({ kind: 'text', content: displayContent.slice(cursor) });
    }
    return segs;
  }, [displayContent, intents]);

  // Click delegate for the rendered body — intercepts `#artifact:` and
  // `#workspace:` links so they route to the References pane instead of
  // navigating.
  const handleBodyClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a');
      if (!anchor) return;
      // A `[n]` citation opens what it cites when that is a document or a
      // page, and otherwise shows the source in the Sources row.
      const citation = citationFromHref(anchor.getAttribute('href') ?? '');
      if (citation !== null) {
        e.preventDefault();
        const item = grounding?.evidence.find((ev) => ev.n === citation);
        const knowledge = item?.ref ? knowledgeRefFromHref(item.ref) : null;
        if (knowledge) {
          runNavActions(
            openKnowledgeDocumentActions({
              catalogId: knowledge.catalogId,
              documentId: knowledge.documentId,
            }),
          );
        } else if (item?.ref && /^https?:\/\//.test(item.ref)) {
          window.open(item.ref, '_blank', 'noopener,noreferrer');
        } else {
          setSourcesOpen(true);
          setFocusedCitation(citation);
        }
        return;
      }
      // A knowledge citation opens its document in the Knowledge area.
      const cited = knowledgeRefFromHref(anchor.getAttribute('href') ?? '');
      if (cited) {
        e.preventDefault();
        runNavActions(
          openKnowledgeDocumentActions({
            catalogId: cited.catalogId,
            documentId: cited.documentId,
          }),
        );
        return;
      }
      if (!onFileReference) return;
      const file = fileRefFromHref(anchor.getAttribute('href') ?? '');
      if (!file) return;
      e.preventDefault();
      onFileReference(file);
    },
    [onFileReference, grounding],
  );

  const hasFiles = referencedFiles && referencedFiles.length > 0;
  // A wrap-up's finished card opens the work; its task id would be a second,
  // rawer way to say the same thing.
  const hasTasks = referencedTasks && referencedTasks.length > 0 && synthetic !== 'task-wrapup';
  // Outside debug mode a wrap-up never adds a file list: its finished card
  // (here, or in the request's tracker) opens the work, and without one the
  // wrap-up's own words link what was made. "Files: report.docx report.md
  // sources.md" sat under a wrap-up whose card had moved to the tracker
  // (2026-11-09). And a task's id is debug-mode text; the cards and the chat
  // rail open the task by name.
  const showFiles = hasFiles && (debugMode || synthetic !== 'task-wrapup');
  const showTaskChips = hasTasks && debugMode;
  const chips =
    showFiles || showTaskChips ? (
      <div className="msg-refs">
        {showFiles && (
          <>
            <span className="msg-refs-label">Files:</span>
            {referencedFiles!.map((file) => (
              <button
                key={`file-${file.kind}-${file.path}`}
                type="button"
                className="msg-ref-chip"
                onClick={() => onFileReference?.(file)}
                title={file.kind === 'workspace' ? `${file.path} — workspace` : file.path}
              >
                {file.path.split('/').pop() ?? file.path}
              </button>
            ))}
          </>
        )}
        {showTaskChips && (
          <>
            <span className="msg-refs-label">Tasks:</span>
            {referencedTasks!.map((ref) => (
              <button
                key={`task-${ref}`}
                type="button"
                className="msg-ref-chip"
                onClick={() => onTaskReference?.(ref)}
                title={ref}
              >
                {ref}
              </button>
            ))}
          </>
        )}
      </div>
    ) : null;

  // The indexed-context sources this turn consulted — collapsed by default,
  // one row per citation, path rows deep-linking through the same
  // queue-then-dispatch nav actions as titlebar search results (E1-anchored).
  const retrievalHits = retrieval?.hits ?? [];
  // Token counts are prompt plumbing; the owner sees them only in debug mode.
  const retrievalTokenLabel =
    debugMode && retrieval?.injectedBytes !== undefined
      ? ` · ${formatEstimatedTokens(retrieval.injectedBytes)} injected`
      : '';
  const consultedSources =
    retrievalHits.length > 0 ? (
      <details className="msg-retrieval">
        <summary className="msg-retrieval-summary">
          Used {retrievalHits.length} source{retrievalHits.length === 1 ? '' : 's'} from your files
          {retrievalTokenLabel}
        </summary>
        <ul className="msg-retrieval-list">
          {retrievalHits.map((hit, i) => {
            const label = hit.path
              ? `${hit.path}${
                  hit.line
                    ? `:${hit.line}${
                        hit.lineEnd && hit.lineEnd !== hit.line ? `-${hit.lineEnd}` : ''
                      }`
                    : ''
                }`
              : (hit.title ?? hit.uri ?? 'remembered note');
            const key = `${hit.source}:${hit.path ?? 'memory'}:${hit.line ?? i}`;
            const excerptAvailable = hit.injectedText !== undefined;
            const excerptBytes =
              hit.injectedBytes ??
              (hit.injectedText !== undefined
                ? new TextEncoder().encode(hit.injectedText).byteLength
                : undefined);
            const sourceLabel = `[${hit.source}] ${label}`;
            if (!excerptAvailable) {
              return (
                <li key={key} className="msg-retrieval-item">
                  {hit.path ? (
                    <button
                      type="button"
                      className="msg-ref-chip"
                      onClick={() => openRetrievalSource(hit, projectId)}
                      title={hit.path}
                    >
                      {sourceLabel}
                    </button>
                  ) : (
                    sourceLabel
                  )}
                </li>
              );
            }
            return (
              <li key={key} className="msg-retrieval-item">
                <details className="msg-retrieval-source">
                  <summary className="msg-retrieval-source-summary">
                    <span className="msg-retrieval-source-label">{sourceLabel}</span>
                    {excerptBytes !== undefined && (
                      <span className="msg-retrieval-source-tokens">
                        {formatEstimatedTokens(excerptBytes)} from source
                      </span>
                    )}
                  </summary>
                  <div className="msg-retrieval-source-body">
                    {hit.injectedText ? (
                      <pre className="msg-retrieval-excerpt">{hit.injectedText}</pre>
                    ) : (
                      <p className="msg-retrieval-empty">
                        Citation metadata only; no source text was injected.
                      </p>
                    )}
                    {hit.path && (
                      <button
                        type="button"
                        className="msg-retrieval-open"
                        onClick={() => openRetrievalSource(hit, projectId)}
                      >
                        Open source
                      </button>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </details>
    ) : null;

  // A factual-mode reply's sources: the evidence its [n] markers name, and
  // any statement no source showed. Collapsed until a citation is clicked.
  const groundingEvidence = citedSources.sources;
  const groundingIssues = grounding?.problems ?? [];
  // The check's doubts sit on the sentence they are about, not only in the
  // line under the reply.
  const replyBodyRef = useRef<HTMLDivElement>(null);
  useFlaggedSentences(
    replyBodyRef,
    role === 'user' ? [] : groundingIssues.map((issue) => issue.text),
  );
  const groundingSources =
    role !== 'user' && (groundingEvidence.length > 0 || groundingIssues.length > 0) ? (
      <details
        className="msg-retrieval msg-grounding"
        open={sourcesOpen}
        onToggle={(e) => setSourcesOpen(e.currentTarget.open)}
      >
        <summary className="msg-retrieval-summary">
          {groundingEvidence.length} source{groundingEvidence.length === 1 ? '' : 's'}
          {groundingIssues.length > 0 && (
            <span className="msg-grounding-flagged">
              {' · '}
              {groundingIssues.length} statement{groundingIssues.length === 1 ? '' : 's'} to check,
              marked above
            </span>
          )}
        </summary>
        {groundingIssues.length > 0 && (
          <ul className="msg-grounding-issues">
            {groundingIssues.map((issue) => (
              <li key={issue.text} className="msg-grounding-issue">
                {plainStatement(issue.text)}
                <span className="msg-grounding-missing">
                  {issue.status === 'bad-citation'
                    ? ` — cites ${issue.missing.join(', ')}, which is not one of the sources`
                    : issue.missing.length > 0
                      ? ` — not in any source: ${issue.missing.join(', ')}`
                      : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        <ul className="msg-retrieval-list">
          {groundingEvidence.map((source) => (
            <li key={source.n} className="msg-retrieval-item">
              <details
                className="msg-retrieval-source"
                open={source.items.some((item) => item.n === focusedCitation)}
              >
                <summary className="msg-retrieval-source-summary">
                  <span className="msg-retrieval-source-label">
                    [{source.n}] {evidenceTitle(source.items[0]!)}
                  </span>
                </summary>
                <div className="msg-retrieval-source-body">
                  {source.items.map((item) => (
                    <Fragment key={item.n}>
                      {item.query && (
                        <>
                          <p className="msg-grounding-query-label">How it was calculated</p>
                          <pre className="msg-retrieval-excerpt msg-grounding-query">
                            {item.query}
                          </pre>
                          <p className="msg-grounding-query-label">What it returned</p>
                        </>
                      )}
                      {item.excerpt ? (
                        <pre className="msg-retrieval-excerpt">{item.excerpt}</pre>
                      ) : (
                        <p className="msg-retrieval-empty">No excerpt was kept for this source.</p>
                      )}
                    </Fragment>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ul>
      </details>
    ) : null;

  // A referenced task that is a DRAFT renders as an inline plan card (the
  // card self-hides for non-draft refs, which keep their plain chip above).
  const planCards = hasTasks ? (
    <>
      {referencedTasks!.map((ref) => (
        <DraftPlanCard key={`plan-${ref}`} taskRef={ref} onOpenTask={onTaskReference} />
      ))}
    </>
  ) : null;

  const bodyStyle = bubbleBodyStyle(fontFamily, fontScale);

  // A task dispatch seed is machinery addressed to the model, not prose
  // addressed to the reader — it gets the hand-off card instead of the
  // paragraph. Every other system-authored turn falls through to the
  // plain System bubble below.
  const handoffNote = useMemo(
    () => (role === 'user' && origin === 'system' ? parseTaskHandoffNote(content) : null),
    [role, origin, content],
  );
  if (handoffNote) {
    return (
      <HandoffNoteCard
        note={handoffNote}
        receiver={receiverLabel ?? authorLabel}
        full={displayContent}
        dataMsgId={dataMsgId}
        dataSessionId={dataSessionId}
        {...(projectLabel ? { projectLabel } : {})}
        {...(timestampLabel ? { timestampLabel } : {})}
        {...(extraClass ? { extraClass } : {})}
        {...(onTaskReference ? { onTaskReference } : {})}
        debugMode={debugMode}
      />
    );
  }

  if (synthetic === 'crew-introduction' && crewIntroduction) {
    return (
      <CrewIntroCard
        intro={crewIntroduction}
        {...(crewGezels ? { gezels: crewGezels } : {})}
        {...(dataMsgId ? { dataMsgId } : {})}
        {...(dataSessionId ? { dataSessionId } : {})}
        {...(extraClass ? { extraClass } : {})}
      />
    );
  }

  if (synthetic === 'compaction-summary') {
    const contextLabel = formatContextWindow(contextCompaction?.contextWindow);
    const triggerPercent = contextCompaction
      ? Math.round(contextCompaction.autoCompactRatio * 100)
      : undefined;
    return (
      <aside
        className={`msg msg-context-compaction${extraClass ? ` ${extraClass}` : ''}`}
        data-msg-id={dataMsgId}
        data-session-id={dataSessionId}
        aria-label="Automatic context compaction"
      >
        <div className="msg-context-compaction-summary">
          <span className="msg-context-compaction-mark" aria-hidden="true" />
          <span className="msg-context-compaction-copy">
            <strong>Context auto-compacted</strong>
            <span>
              {contextCompaction
                ? `${contextCompaction.removedCount} earlier message${contextCompaction.removedCount === 1 ? '' : 's'} summarized for the model · ${contextLabel}-token window · compaction #${contextCompaction.compactionCount}`
                : 'Earlier messages were summarized so the conversation could continue.'}
            </span>
          </span>
        </div>
        <details className="msg-context-compaction-details">
          <summary>
            View continuity summary
            {triggerPercent !== undefined ? ` · triggered around ${triggerPercent}%` : ''}
          </summary>
          <div className="msg-context-compaction-body" style={bodyStyle}>
            <RenderedMarkdown
              markdown={displayContent}
              mediaProvider={mediaProvider}
              fontFamily={fontFamily}
            />
          </div>
        </details>
      </aside>
    );
  }

  if (synthetic === 'context-loop-halt') {
    // The runtime ended this turn; the gezel did not say this. Drawn as the
    // same kind of marker as a compaction, not as a reply under their name.
    return (
      <aside
        className={`msg msg-context-compaction msg-context-halt${extraClass ? ` ${extraClass}` : ''}`}
        data-msg-id={dataMsgId}
        data-session-id={dataSessionId}
        aria-label="Turn stopped"
      >
        <div className="msg-context-compaction-summary">
          <span className="msg-context-compaction-mark" aria-hidden="true" />
          <span className="msg-context-compaction-copy">
            <strong>Turn stopped</strong>
            <span>{contextLoopHaltNotice(displayContent)}</span>
          </span>
        </div>
      </aside>
    );
  }

  if (from) {
    const body = stripFromPrefix(displayContent, from.gezelName);
    const cls = `msg msg-from-gezel${extraClass ? ` ${extraClass}` : ''}`;
    return (
      <div className={cls} data-msg-id={dataMsgId} data-session-id={dataSessionId}>
        <div className="msg-role msg-role-handoff">
          <span className="msg-handoff-sender">{from.gezelName}</span>
          <span className="msg-handoff-arrow" aria-hidden>
            →
          </span>
          <span className="msg-handoff-receiver">{receiverLabel ?? authorLabel}</span>
          {projectLabel && <span className="msg-handoff-project">re: {projectLabel}</span>}
          {timestampLabel && <span className="msg-role-time">· {timestampLabel}</span>}
        </div>
        {/* Click delegate for rendered anchors — the anchors handle keyboard natively. */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: event delegation to child <a> */}
        <div className="msg-body msg-body-rendered" onClick={handleBodyClick} style={bodyStyle}>
          <RenderedMarkdown markdown={body} mediaProvider={mediaProvider} fontFamily={fontFamily} />
        </div>
        {relayedImages && (
          <div className="msg-tool-media msg-relayed-media">
            <ToolImageRow projectId={relayedImages.projectId} images={relayedImages.images} />
          </div>
        )}
        {chips}
        {planCards}
        <MessageActions
          markdown={body}
          side="right"
          saveProjectId={role === 'assistant' ? projectId : undefined}
          report={role === 'assistant'}
          {...(debugMode && sessionId && role === 'assistant'
            ? { debug: { sessionId, ...(messageAt ? { messageAt } : {}) } }
            : {})}
        />
      </div>
    );
  }
  const isUser = role === 'user';
  // Step timings and the reasoning trace are the machine room. Outside debug
  // mode they wait behind the reply's Details key, so "1 step · 785ms total"
  // and "Thinking · 129 words" no longer head every reply.
  const foldDetails = !isUser && !debugMode;
  const hasDetails =
    (toolCalls?.length ?? 0) > 0 ||
    Boolean(reasoning?.trim()) ||
    (attemptedToolCalls?.length ?? 0) > 0;
  const detailsShown = !foldDetails || detailsOpen;
  // A machine-authored user turn (task dispatch, step handoff) keeps the
  // user role the provider needs but is never presented as the person's
  // own words — see `ChatMessage.origin`.
  const isSystem = isUser && origin === 'system';
  // Header suppression only applies to assistant bubbles — a user
  // bubble's "You" is its alignment anchor and always renders.
  const headerless = suppressHeader && !isUser;
  const cls = `msg msg-${role}${isSystem ? ' msg-system' : ''}${headerless ? ' msg-headerless' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return (
    <div className={cls} data-msg-id={dataMsgId} data-session-id={dataSessionId}>
      {!headerless && (
        <div
          className="msg-role"
          title={!isUser ? authorTitle(authorRole, authorTooltip) : undefined}
        >
          {isUser ? (
            <>
              {isSystem ? 'System' : 'You'}
              {isSystem && (
                <span
                  className="msg-system-chip"
                  title="Sent by gezel itself to move the task along — you didn't write this"
                >
                  Automatic
                </span>
              )}
              {nudge && (
                <span className="msg-nudge-chip" title="Sent while the previous turn was running">
                  Nudged
                </span>
              )}
            </>
          ) : (
            <>
              <PersonLabel
                name={authorLabel}
                roleTitle={authorRole && plainRoleTitle(authorRole)}
                badge={roleGlyph(authorRole, authorMainCrewMember)}
                face={
                  <GezelIcon
                    svg={authorIcon}
                    poppetje={authorPoppetje}
                    iconOverride={authorIconOverride}
                    name={authorLabel}
                    size={20}
                  />
                }
                className="msg-author"
              />
              {driftLabel && <span className="msg-role-drift">{driftLabel}</span>}
            </>
          )}
          {projectLabel && <span className="msg-role-project muted">· in {projectLabel}</span>}
          {timestampLabel && <span className="msg-role-time">· {timestampLabel}</span>}
        </div>
      )}
      {!isUser && toolCalls && toolCalls.length > 0 && (
        <ToolHistoryExpando
          tools={toolCalls}
          projectId={projectId}
          onOpenReference={onOpenReference}
          onFocusTask={onFocusTask}
          showSteps={detailsShown}
          plainFailures={foldDetails}
          debugMode={debugMode}
          {...(hiddenCards ? { hiddenCards } : {})}
        />
      )}
      {!isUser && detailsShown && reasoning && reasoning.trim().length > 0 && (
        <ReasoningExpando
          reasoning={reasoning}
          durationMs={reasoningDurationMs}
          {...(toolCalls ? { toolCalls } : {})}
        />
      )}
      {!isUser && detailsShown && attemptedToolCalls && attemptedToolCalls.length > 0 && (
        <AttemptedToolCallsExpando attempts={attemptedToolCalls} />
      )}
      {!isUser && content.trim().length === 0 ? (
        question ? null : (
          // Assistant turn finished with no visible text. Build the
          // bubble body from whatever signal we DO have so the user
          // never sees a generic "No response" placeholder when the
          // model was actually doing work:
          //   1. `recoveredInNextTurn` — continuation loop produced the
          //      follow-up; quiet stub.
          //   1b. `synthetic: 'turn-aborted'` — the turn was killed (turn
          //      timeout, guard abort, cancelled request) and this is its
          //      salvage record. Ranked above the signal-sniffing branches
          //      below because every one of them describes what the model
          //      was DOING, and none can say that it was stopped; the
          //      reason itself rides in `warnings`, banner-rendered under
          //      the body.
          //   2. `attemptedToolCalls` — model tried to call a tool but
          //      the salvage layer dropped it; surface what they tried
          //      to do so the user sees intent, not "nothing happened."
          //   3. `toolCalls` — the final action is the closing summary;
          //      the full sequence is already in the expando above.
          //   4. `reasoning` — model produced chain-of-thought but no
          //      visible reply; the ReasoningExpando above already
          //      renders the trace, so the body just acknowledges that.
          //   5. Genuine silence — last-resort copy.
          <div className="msg-body msg-body-empty muted">
            <em>
              {recoveredInNextTurn
                ? // A gezel whose turns were all tool calls read as nothing
                  // but this stub; what it last did says more.
                  toolCalls && toolCalls.length > 0
                  ? summarizeTerminalToolCall(toolCalls)
                  : '(continued in the next turn)'
                : synthetic === 'turn-aborted'
                  ? warnings && warnings.length > 0
                    ? '(this turn was stopped before the model wrote a reply — see the notice below)'
                    : '(this turn was stopped before the model wrote a reply)'
                  : attemptedToolCalls && attemptedToolCalls.length > 0
                    ? buildAttemptedCallSummary(attemptedToolCalls)
                    : toolCalls && toolCalls.length > 0
                      ? summarizeTerminalToolCall(toolCalls)
                      : reasoning && reasoning.trim().length > 0
                        ? detailsShown
                          ? '(model produced reasoning but no visible reply — see Thinking above)'
                          : '(model produced reasoning but no visible reply — open Details to read it)'
                        : 'No response — the model finished its turn without producing any text. This is usually a small local model timing out mid-thought; try resending, a larger model, or a shorter prompt.'}
            </em>
          </div>
        )
      ) : (
        // biome-ignore lint/a11y/useKeyWithClickEvents: event delegation to child <a>
        <div
          ref={replyBodyRef}
          className="msg-body msg-body-rendered"
          onClick={handleBodyClick}
          style={isUser ? undefined : bodyStyle}
        >
          {bodySegments.map((seg, i) =>
            seg.kind === 'intent' ? (
              <IntentDivider key={`intent-${i}-${seg.label}`} label={seg.label} />
            ) : (
              <RenderedMarkdown
                // biome-ignore lint/suspicious/noArrayIndexKey: streaming segments are append-only and keyed by position within a single bubble
                key={`text-${i}`}
                markdown={seg.content}
                mediaProvider={mediaProvider}
                fontFamily={fontFamily}
              />
            ),
          )}
        </div>
      )}
      {!isUser && warnings && warnings.length > 0 && (
        // The persisted twin of `StreamingBubble`'s banner. The live
        // bubble showed these while the turn ran; re-rendering them here
        // is what keeps an abort reason readable after the turn settles
        // or the app reloads, instead of only inside a debug bundle.
        <WarningBanner warnings={warnings} />
      )}
      {!isUser && question && (
        <PendingQuestionCard question={question} onAnswered={onQuestionAnswered} />
      )}
      {!isUser && deliverable && (deliverable.projectId ?? projectId) && (
        <DeliverableCard
          deliverable={deliverable}
          projectId={deliverable.projectId ?? projectId!}
          {...(() => {
            // A board opens its project; a file in another project's
            // drawer opens there, not in this thread's project.
            const home = deliverable.projectId ?? projectId!;
            if (deliverable.view === 'output-page') {
              return {
                onOpen: () => {
                  // The board, full window, not a half pane beside the chat.
                  requestOutputPaneFullWindow(home);
                  runNavActions([openTabAction({ kind: 'project', id: home })]);
                },
              };
            }
            if (home !== projectId) {
              return {
                onOpen: (file: ReferencedFile) =>
                  runNavActions(
                    openProjectFileActions({
                      projectId: home,
                      path: file.path,
                      source: file.kind === 'artifact' ? 'artifacts' : 'workspace',
                    }),
                  ),
              };
            }
            return onFileReference ? { onOpen: onFileReference } : {};
          })()}
          {...(synthetic === 'task-wrapup' && makerGezel
            ? {
                maker: makerGezel,
                onMakeChanges: () =>
                  runNavActions([openTabAction({ kind: 'gezel', id: makerGezel.id })]),
              }
            : {})}
          project={deliverableProject}
        />
      )}
      {chips}
      {isUser && inclusions && inclusions.length > 0 && (
        <MessageInclusions inclusions={inclusions} projectId={projectId} />
      )}
      {isUser && consultedSources}
      {groundingSources}
      {planCards}
      {!isUser && costUsd !== undefined && costUsd > 0 && (
        <p className="msg-cost" title="What this reply cost, from your OpenRouter credit">
          {formatUsd(costUsd)}
        </p>
      )}
      <MessageActions
        markdown={content}
        side={isUser ? 'left' : 'right'}
        saveProjectId={isUser ? undefined : projectId}
        report={!isUser}
        {...(debugMode && sessionId && !isUser
          ? { debug: { sessionId, ...(messageAt ? { messageAt } : {}) } }
          : {})}
        {...(foldDetails && hasDetails
          ? { details: { shown: detailsShown, onToggle: () => setDetailsOpen((open) => !open) } }
          : {})}
      />
    </div>
  );
}

/** Props compared by value: built per render, but equal while the gezel is unchanged. */
const BUBBLE_VALUE_PROPS = new Set<string>(['makerGezel']);

function sameSet(a: unknown, b: unknown): boolean {
  if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function sameBubbleProps(prev: MessageBubbleProps, next: MessageBubbleProps): boolean {
  const prevKeys = Object.keys(prev) as (keyof MessageBubbleProps)[];
  if (prevKeys.length !== Object.keys(next).length) return false;
  for (const key of prevKeys) {
    if (Object.is(prev[key], next[key])) continue;
    if (BUBBLE_VALUE_PROPS.has(key) && sameJson(prev[key], next[key])) continue;
    // The timeline derives which cards to hide on every render.
    if (key === 'hiddenCards' && sameSet(prev[key], next[key])) continue;
    return false;
  }
  return true;
}

/**
 * One persisted message. Memoized: a timeline re-render leaves a bubble alone
 * while its message and props keep their identity, which the timeline keeps
 * for unchanged rows (`mergeTimelineMessages`) and stable handlers.
 */
export const MessageBubble = memo(MessageBubbleView, sameBubbleProps);

/**
 * Hover-reveal toolbar that floats in the gutter alongside a chat
 * bubble. Hidden by default; appears when the bubble (or the toolbar
 * itself, for keyboard nav) is hovered/focused. Side mirrors the
 * bubble's alignment — assistant bubbles get the toolbar on the right,
 * user bubbles on the left, both in the empty 8% gutter the bubble's
 * `max-width: 92%` leaves behind.
 *
 * Today the toolbar carries one button: copy the message body as raw
 * markdown to the clipboard. Useful for prompt debugging — what the
 * model actually emitted, sans client-side rewrites. Adding more
 * actions later is just appending more buttons to the same vertical
 * stack.
 */
function MessageActions({
  markdown,
  side,
  debug,
  saveProjectId,
  details,
  report = false,
}: {
  markdown: string;
  side: 'left' | 'right';
  saveProjectId?: string;
  /** An AI reply: offers "Report this result" where reports are offered. */
  report?: boolean;
  /** The reply's steps and thinking, folded away outside debug mode. */
  details?: { shown: boolean; onToggle: () => void };
  /**
   * When set, renders a second debug-only button below the regular
   * copy button. The button fetches the session's freshly-computed
   * system prompt + recent messages + model metadata and copies it
   * as a markdown bundle to the clipboard. Driven by `config.debugMode`
   * — only the engineer running with debug mode on sees it.
   */
  debug?: { sessionId: string; messageAt?: string };
}) {
  const [copied, setCopied] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveResponse = async () => {
    if (!saveProjectId || saving || savedPath || !runtimeCapabilities().artifacts) return;
    setSaving(true);
    setSaveError(null);
    try {
      const path = `responses/response-${crypto.randomUUID()}.md`;
      await api.writeProjectArtifactBinary(
        saveProjectId,
        path,
        new Blob([markdown], { type: 'text/markdown' }),
        'text/markdown',
        { createOnly: true },
      );
      setSavedPath(path);
      window.dispatchEvent(
        new CustomEvent('gezel:artifact-updated', { detail: { projectId: saveProjectId, path } }),
      );
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  const [debugCopied, setDebugCopied] = useState<'idle' | 'copied' | 'error'>('idle');
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard API unavailable / permission denied — fail silently */
    }
  }, [markdown]);
  const handleDebugCopy = useCallback(async () => {
    if (!debug) return;
    try {
      const snapshot = await api.getChatSessionDebug(debug.sessionId, {
        ...(debug.messageAt ? { atTimestamp: debug.messageAt } : {}),
      });
      const bundle = formatDebugBundle({ snapshot, response: markdown });
      await navigator.clipboard.writeText(bundle);
      setDebugCopied('copied');
      window.setTimeout(() => setDebugCopied('idle'), 1500);
    } catch (err) {
      console.error('[debug-copy] failed:', err);
      setDebugCopied('error');
      window.setTimeout(() => setDebugCopied('idle'), 2500);
    }
  }, [debug, markdown]);
  // Two-element structure: an absolutely-positioned anchor that spans
  // the bubble's full height + an inner sticky toolbar. Sticky pins to
  // the chat-timeline scroll viewport so the buttons stay reachable
  // even when the bubble's top has scrolled offscreen, while the
  // anchor's height bounds keep the toolbar from ghosting past the
  // bubble's bottom.
  return (
    <div className={`msg-actions-anchor msg-actions-anchor-${side}`} aria-hidden={false}>
      <div
        className={`msg-actions msg-actions-${side}`}
        role="toolbar"
        aria-label="Message actions"
      >
        <button
          type="button"
          className="msg-action-button"
          onClick={handleCopy}
          title={copied ? 'Copied!' : 'Copy as markdown'}
          aria-label="Copy message as markdown"
        >
          {copied ? '✓' : '⧉'}
        </button>
        {details && (
          <button
            type="button"
            className="msg-action-button"
            onClick={details.onToggle}
            aria-expanded={details.shown}
            aria-label={details.shown ? 'Hide details' : 'Details'}
            title={details.shown ? 'Hide the steps and thinking' : 'Show the steps and thinking'}
          >
            <MessageActionIcon name="details" />
          </button>
        )}
        {debug && (
          <button
            type="button"
            className="msg-action-button msg-action-button-debug"
            onClick={handleDebugCopy}
            title={
              debugCopied === 'copied'
                ? 'Debug bundle copied!'
                : debugCopied === 'error'
                  ? 'Debug copy failed — see console'
                  : 'Copy debug bundle (system prompt + recent messages + model metadata)'
            }
            aria-label="Copy debug bundle"
          >
            {debugCopied === 'copied' ? '✓' : debugCopied === 'error' ? '!' : '🐛'}
          </button>
        )}
        {report && <ReportResultButton kind="answer" variant="flag" />}
        {saveProjectId && runtimeCapabilities().artifacts && (
          <>
            {savedPath ? (
              <button
                type="button"
                className="msg-action-button"
                onClick={() =>
                  openRetrievalSource({ source: 'artifacts', path: savedPath }, saveProjectId)
                }
                title={`Open saved response: ${savedPath}`}
                aria-label="Open saved response in project artifacts"
              >
                <SectionIcon name="artifacts" size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="msg-action-button"
                onClick={() => void saveResponse()}
                disabled={saving}
                title={saving ? 'Saving…' : 'Save response to project artifacts'}
                aria-label="Save response to project artifacts"
                aria-busy={saving}
              >
                <MessageActionIcon name="save" />
              </button>
            )}
            <output className="sr-only" aria-live="polite">
              {savedPath ? `Response saved to project artifacts: ${savedPath}` : ''}
            </output>
          </>
        )}
        {saveError && <span role="alert">{saveError}</span>}
      </div>
    </div>
  );
}

/**
 * Strip the `[Message from {Name}]: ` / `[Question from {Name}]: ` sentinel
 * the service prefixes onto cross-gezel messages for the model's benefit.
 * The header already shows the sender, so the body reads cleaner without it.
 */
function stripFromPrefix(content: string, fromName: string): string {
  for (const kind of ['Message', 'Question']) {
    const prefix = `[${kind} from ${fromName}]:`;
    if (content.startsWith(prefix)) return content.slice(prefix.length).trimStart();
  }
  return content;
}

/**
 * One unit of streaming activity. Re-exported here (mirrors the
 * shape in `ChatTimelineView`) so this module stays standalone.
 */
export type StreamingSegment =
  | { kind: 'text'; content: string }
  | { kind: 'tool'; tool: ToolActivity }
  | { kind: 'intent'; label: string }
  | { kind: 'reasoning'; content: string };

/**
 * Horizontal-rule divider with a centered small-caps label, rendered
 * at phase-announcement boundaries in assistant bubbles. The label
 * comes from Copilot's `report_intent` tool; splicing it into the
 * bubble visually segments long multi-phase turns ("Building cart
 * checkout flow" ──── rest of the turn).
 */
export function IntentDivider({ label }: { label: string }) {
  if (!shouldDisplayIntent(label)) return null;
  return (
    <div className="msg-intent-divider" aria-label={label}>
      <span className="msg-intent-divider-label">{label}</span>
    </div>
  );
}

export interface StreamingBubbleProps {
  authorLabel: string;
  authorIcon: string | null;
  /** Author's persisted poppetje. Preferred over `authorIcon` for rendering. */
  authorPoppetje?: import('@bendyline/gezel').Poppetje | null;
  /** When true and the gezel has a custom icon.svg, show that instead of the poppetje. */
  authorIconOverride?: boolean;
  /** Optional gezel role suffix, rendered to the right of the name. */
  authorRole?: string;
  /** See {@link MessageBubbleProps.authorMainCrewMember}. */
  authorMainCrewMember?: boolean;
  /** See {@link MessageBubbleProps.authorTooltip}. */
  authorTooltip?: string;
  /** See {@link MessageBubbleProps.driftLabel}. */
  driftLabel?: string;
  /**
   * Which locally-hosted engine backs this session, where the slow-banner
   * has words of its own for it: llama-cpp sessions get "first cold-start
   * is slow", ds4 sessions "streams a huge model from disk". Unset falls
   * through to generic copy.
   */
  localEngine?: 'llama-cpp' | 'ds4';
  /**
   * Ordered timeline of text + tool segments — rendered inline so
   * the user reads "wrote A · then read B · then continues" instead
   * of all tools stacked at the top of the bubble. Adjacent text
   * segments coalesce upstream; consecutive tool segments collapse
   * into one `ToolActivityList` here.
   */
  segments: StreamingSegment[];
  /** Opens a successful file-tool path in the conversation's References viewer. */
  onOpenReference?: (reference: OpenChatReference) => void;
  /** See {@link MessageBubbleProps.onFocusTask} — the inline cards' rail-open verb. */
  onFocusTask?: (ref: string) => void;
  startedAt: number | null;
  /** Extra classes applied to the wrapper (e.g. timeline grouping). */
  extraClass?: string;
  /** Matches `MessageBubble.fontFamily` — session gezel's bubble font. */
  fontFamily?: string;
  /** Matches `MessageBubble.fontScale` — per-font size-adjustment factor. */
  fontScale?: number;
  /**
   * When set, the turn ended in error — render the partial content
   * with a failed banner instead of the live "thinking" indicator.
   * Cleared by the parent when the user sends a new message.
   */
  error?: string;
  /**
   * Machine-readable classification of {@link error}, when the daemon knew
   * one — the incident id, engine, and crash class the bug report needs.
   * Absent for older daemons and for failures with nothing structured to
   * say, so every consumer has to tolerate it being undefined.
   */
  errorDetail?: ChatTurnErrorDetail;
  /**
   * Contextual recovery controls supplied by the timeline (for example,
   * Retry + Acknowledge). When absent, the bubble keeps its standalone
   * report-error fallback used by tests and narrower embedding surfaces.
   */
  errorActions?: import('react').ReactNode;
  /**
   * When set, the turn is sitting in the provider queue — waiting for
   * other turns to finish before it can start. The "thinking" label
   * is replaced with its numbered place in the model queue so the user
   * knows the delay isn't a stall but backpressure. Cleared on the first
   * delta.
   */
  queueAhead?: number;
  /**
   * When the queue position above was last reported. The daemon
   * re-asserts an ongoing wait every few seconds, so this is what
   * separates "still waiting" from "waited, then started" — see
   * {@link queueNoticeIsFresh}. Without it the queued state had to be
   * torn down by some other event, and the events available to do it
   * (heartbeats, wire pulses) fire just as happily mid-wait.
   */
  queuedAt?: number;
  /**
   * Wall-clock timestamp of the last observable signal for this turn
   * (a delta token or a completed tool call). Drives the "Still
   * working" reassurance banner: the banner only shows during *silent*
   * phases — a turn that's been actively firing tool calls doesn't
   * need reassurance about being slow, the tool calls ARE the progress
   * signal. Omit or pass equal-to-`startedAt` if no signals have
   * arrived yet.
   */
  lastActivityAt?: number;
  /** Whether this turn has emitted an actual provider/model progress signal. */
  hasProgress?: boolean;
  /**
   * When set, the slow banner gets a "Check Ollama" button that
   * fires this callback and renders the result inline. Lets the
   * user diagnose mid-turn silence on demand — answers "is Ollama
   * up + is the model still loaded?" in one click. Wired from the
   * timeline only when `providerName === 'ollama'` (no point on
   * Copilot / OpenAI sessions).
   */
  onProbeOllama?: () => Promise<OllamaProbeResult>;
  /**
   * When set, the silence banner's stalled tier (no signal for
   * {@link STALLED_AFTER_S}s) offers a "Stop and re-engage" button:
   * cancel the wedged turn, then send a continue nudge. Cancel-first
   * is deliberate — a queued nudge behind a genuinely wedged turn
   * would sit in the session queue forever.
   */
  onReEngage?: () => Promise<void>;
  /**
   * Count of "wire pulses" — bare framing chunks Ollama has sent
   * since the last visible delta / tool. Renders as accumulating
   * dots in the status line so the user can tell "the wire is
   * alive, the model is silently thinking" apart from "the
   * connection died." Capped at a UI-side max so a forever-pulsing
   * model doesn't grow the bubble unbounded.
   */
  wirePulseCount?: number;
  /**
   * Live tool-argument stream — the model is generating a structured
   * tool call (typically a long `write_file`) whose tokens never arrive
   * as visible deltas. Rendered as a dimmed "working" block at the
   * bottom of the bubble, near the streaming caret, showing the tool
   * verb, the target path when one is parseable from the args head,
   * a ticking char counter, and the streaming tail. Cleared by the
   * parent when the real `tool` event lands.
   */
  liveToolArgs?: { name: string; chars: number; head: string; tail: string };
  /**
   * Optional provider-side heartbeat label (e.g. "thinking"). When
   * set, the bubble's status line renders `{label}…` instead of the
   * generic "Thinking". Sourced from Copilot's `thinking_start`
   * events; absent for Ollama/OpenAI/Mock turns.
   */
  thinkingLabel?: string;
  /**
   * 0-1 progress for the current phase (chunked prefill batches).
   * When set, the status line renders a compact progress bar in
   * place of the verbose token count, and `thinkingDetail` carries
   * the original "X / Y tokens · Z tok/s" string into the tooltip.
   */
  thinkingProgress?: number;
  /**
   * Verbose detail to surface as the progress bar's tooltip. Ignored
   * unless `thinkingProgress` is also set.
   */
  thinkingDetail?: string;
  /**
   * Set while a `gpu_swap` event with `state: 'started'` is in
   * flight for this session — i.e. a non-LLM workload (today: local
   * image generation) currently owns the GPU. Drives a distinct
   * status label ("Generating image…") that replaces the misleading
   * "thinking" copy, and suppresses the silence-watchdog banner
   * since the watchdog only applies when the chat model itself is
   * the active tenant.
   */
  gpuSwapTask?: SessionGpuTask;
  /** Free-form detail attached to the active `gpu_swap` event. */
  gpuSwapDetail?: string;
  /**
   * Prompt the model passed to the image generator. When set, renders
   * as an italic caption under the status line so the user can see
   * *what* is being designed instead of staring at a generic
   * "Generating image" label for two minutes.
   */
  gpuSwapPrompt?: string;
  /**
   * 0-1 sampling progress through the current image-generation
   * request, parsed from sd-server's per-step stdout. When set,
   * renders the same progress bar the engine_phase events drive on
   * the chat side.
   */
  gpuSwapProgress?: number;
  /** Latest sampling step / total steps reported by sd-server. */
  gpuSwapStep?: number;
  gpuSwapTotalSteps?: number;
  /** Most recent per-step seconds reading; drives a coarse ETA tooltip. */
  gpuSwapSecondsPerStep?: number;
  /**
   * Set while an `awaiting_gezel` event with `state: 'started'` is in
   * flight — this turn is parked inside a synchronous `ask_gezel` /
   * `ask_specialist` consultation, idle and blocked on a reply from
   * the named gezel. Dims the bubble and replaces the active
   * "thinking" status with a passive "Waiting on <name>", and (like
   * `gpuSwapTask`) suppresses the silence-watchdog banner — the wait
   * is expected, not a stall.
   */
  awaitingGezelName?: string;
  /**
   * Provider-side warnings that arrived mid-turn. Rendered as
   * inline notices above the status line so the user doesn't have
   * to tail server logs to learn that the provider dropped into
   * degraded mode or hit a rate limit.
   */
  warnings?: WarningValue[];
  /**
   * Cancel the in-flight turn. When provided, a small × button
   * renders alongside the thinking-dots so the user can stop a
   * stuck or no-longer-wanted turn without waiting it out. Omit
   * (e.g. on the streaming sticky-header) to hide the button.
   */
  onCancel?: () => void | Promise<void>;
  /** See {@link MessageBubbleProps.dataMsgId}. */
  dataMsgId?: string;
  dataSessionId?: string;
  /**
   * When true, render the same gutter toolbar (copy markdown + copy
   * debug bundle) the persisted MessageBubble shows. Useful while a
   * turn is mid-flight or after it stopped — debugging a failed turn
   * is exactly the moment the bundle is most valuable, but until now
   * the buttons only appeared after the turn finished and the bubble
   * was replaced with a persisted MessageBubble. Driven by
   * `config.debugMode`; the plain copy button shows even without it.
   */
  debugMode?: boolean;
  /** Craftbook cards an earlier card for the same task already stands for. */
  hiddenCards?: ReadonlySet<ToolCallCard>;
  /**
   * A request tracker already says what this turn's work is waiting on, so
   * the "Still working — silent for …" banner would say it twice.
   */
  suppressSilenceBanner?: boolean;
  /**
   * Session id for the debug-bundle fetch. Same value as
   * `dataSessionId` but typed for the toolbar callback (which can't
   * read DOM data attributes). Optional: when omitted, the debug
   * button hides — bundle requires a session id to slice context.
   */
  sessionId?: string;
  /**
   * Pending question raised mid-turn (npm-install / command /
   * tool-permission / image-generation approvals — and any
   * `ask_user_question` whose stamping happens at end-of-turn).
   * When set, the card renders inline below the streaming body so
   * the user can answer in chat instead of reaching for the
   * top-nav dropdown. Once the turn commits, the card transitions
   * to the persisted `MessageBubble` via `pendingQuestionId` and
   * stays visible after reload.
   */
  question?: Question;
  /** Called by the inline card after the user answers / skips. */
  onQuestionAnswered?: (q: Question) => void;
}

/** Mirror of `client.ollamaProbe()` return type — kept local so this
 *  presentational module doesn't reach into the client package. */
export type OllamaProbeResult =
  | {
      ok: true;
      baseUrl: string;
      elapsedMs: number;
      loaded: Array<{ name: string; sizeVram: number; expiresAt?: string }>;
    }
  | { ok: false; baseUrl: string; elapsedMs: number; error: string };

/**
 * In-flight assistant bubble. Shown while the provider is streaming —
 * unified signal so the user sees as much context as possible about
 * what the model is doing. Surfaces:
 *
 *   • An elapsed-time counter ("12s elapsed") so long silent phases
 *     (especially Ollama reasoning models that emit no tokens until
 *     they're done thinking) don't feel broken.
 *   • A running list of completed tool calls, each with name, duration,
 *     and success/fail glyph. Tool calls fire during the turn; this is
 *     the most informative breadcrumb we have for multi-step agents.
 *   • Partial assistant text rendered with Squisq's markdown renderer
 *     (same pipeline the completed response uses). Falls back to plain
 *     text when the partial markdown doesn't parse cleanly mid-stream.
 *   • A pulse of thinking dots shown whenever there's no visible text
 *     yet — tells the user "the model is in silent deliberation."
 *
 * On `complete`, the parent removes this component and pushes the final
 * message into its message list, where it's rendered by `MessageBubble`.
 */

/**
 * Renders the right-hand `THINKING · 12s · 3 tools · ····` status
 * line shown in the streaming-bubble header and re-used by the
 * sticky context header at the top of the chat viewport. Pure
 * presentational — every dynamic value is passed in by the caller
 * (which holds the live state).
 */
export function StreamingStatusLine({
  failed,
  queued,
  queueAhead,
  elapsedSeconds,
  toolCount,
  wirePulseCount,
  awaiting,
  thinkingLabel,
  thinkingProgress,
  thinkingDetail,
  debugMode = false,
}: {
  failed: boolean;
  queued: boolean;
  queueAhead: number | undefined;
  elapsedSeconds: number | null;
  toolCount: number;
  wirePulseCount: number | undefined;
  /**
   * Turn is parked waiting on a peer gezel's reply (sync ask_gezel /
   * ask_specialist). Swaps the pulsing live dot for a static hourglass
   * so the bubble reads as passively waiting, not actively thinking.
   */
  awaiting?: boolean;
  thinkingLabel?: string | undefined;
  thinkingProgress?: number | undefined;
  thinkingDetail?: string | undefined;
  /**
   * The prompt's token count is machinery: outside debug mode it shows only
   * while the pointer is over the header row (`msg-live-tokens-on-hover`).
   * The elapsed clock shows only in debug mode.
   */
  debugMode?: boolean;
}) {
  // Name both the queue and its contents: a bare "queued" can read like
  // the user's message has not been sent yet, while this state specifically
  // means the message reached Gezel and is waiting behind model work.
  const statusLabel = failed
    ? 'stopped'
    : queued
      ? queueAhead !== undefined && queueAhead > 0
        ? `model queue · position ${queueAhead + 1}`
        : 'model queue · next in line'
      : thinkingLabel && thinkingLabel.trim().length > 0
        ? thinkingLabel
        : 'thinking';
  const showProgress = !failed && !queued && typeof thinkingProgress === 'number';
  const showClock = debugMode && elapsedSeconds !== null;
  const progressPct = showProgress
    ? Math.max(0, Math.min(100, Math.round((thinkingProgress as number) * 100)))
    : 0;
  const progressTitle =
    thinkingDetail && thinkingDetail.trim().length > 0 ? thinkingDetail : statusLabel;
  const totalTokens = showProgress ? extractTotalTokenCount(thinkingDetail) : null;
  const statusPathSeparator = Math.max(statusLabel.lastIndexOf('/'), statusLabel.lastIndexOf('\\'));
  const statusPathParts =
    statusPathSeparator > 0 && statusPathSeparator < statusLabel.length - 1
      ? {
          prefix: statusLabel.slice(0, statusPathSeparator + 1),
          suffix: statusLabel.slice(statusPathSeparator + 1),
        }
      : undefined;
  return (
    <span className="msg-live-status">
      {!failed && !queued && awaiting && (
        // Static hourglass — the model is idle, parked on a peer's
        // reply. Distinct from the pulsing `msg-live-dot` so the bubble
        // reads as passively waiting rather than actively thinking.
        <svg
          className="msg-awaiting-icon"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          role="img"
          aria-label="Waiting"
        >
          <title>Waiting</title>
          <path
            d="M3 1.5h6M3 10.5h6M3.5 1.5c0 2 5 2.5 5 4.5s-5 2.5-5 4.5M8.5 1.5c0 2-5 2.5-5 4.5s5 2.5 5 4.5"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      {!failed && !queued && !awaiting && <span className="msg-live-dot" aria-hidden />}
      {queued && (
        <svg
          className="msg-queued-icon"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          role="img"
          aria-label="Model queue"
        >
          <title>Model queue</title>
          <circle cx="2" cy="2.5" r="0.8" fill="currentColor" />
          <circle cx="2" cy="6" r="0.8" fill="currentColor" />
          <circle cx="2" cy="9.5" r="0.8" fill="currentColor" />
          <path d="M4 2.5h6M4 6h6M4 9.5h6" stroke="currentColor" strokeLinecap="round" />
        </svg>
      )}
      {/* Wrapped in a span so the CSS container query can hide just
          the verbose label ("thinking", "Thinking it through",
          "queued — 3 ahead") on narrow chat panels — the live dot,
          progress bar, and token/tool counts on either side stay
          visible as the load-bearing signals. See `msg-live-status-label`
          rule in styles/chat.css. */}
      <span className="msg-live-status-label" title={statusLabel}>
        {statusPathParts ? (
          <>
            <span className="msg-live-status-label-prefix">{statusPathParts.prefix}</span>
            <span className="msg-live-status-label-suffix">{statusPathParts.suffix}</span>
          </>
        ) : (
          statusLabel
        )}
      </span>
      {showProgress && (
        // Radix tooltip surfaces `thinkingDetail` (e.g. "4,096 / 7,880
        // tokens · 298 tok/s") on hover. The native `title` attribute
        // technically works too, but Electron delays it ~1–2s so it
        // reads as broken; the Radix popper fires in ~200ms.
        <Tooltip.Hint text={progressTitle}>
          <span
            className="msg-live-progress"
            aria-label={progressTitle}
            role="progressbar"
            aria-valuenow={progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            tabIndex={-1}
          >
            <span className="msg-live-progress-fill" style={{ width: `${progressPct}%` }} />
          </span>
        </Tooltip.Hint>
      )}
      {showProgress && totalTokens !== null && (
        <span
          className={`msg-live-tokens${debugMode ? '' : ' msg-live-tokens-on-hover'}`}
          aria-label={`${totalTokens} prompt tokens total`}
        >
          {COMPACT_TOKEN_FMT.format(totalTokens)}
        </span>
      )}
      {showClock && (
        // A clock counting up beside every reply reads as a stopwatch on
        // the person's patience; the stall banner below speaks up when
        // silence actually matters, so the clock is debug-only.
        // When the progress bar is rendered immediately above, the "·"
        // dot floats next to the bar with nothing on its left to anchor
        // it — drop it in that case and just lean on the bar's right
        // margin for separation. Other states (no progress bar) keep
        // the dot as the normal label-to-meta separator.
        <>
          {showProgress ? ' ' : ' · '}
          {formatElapsedClock(elapsedSeconds)}
        </>
      )}
      {toolCount > 0 && (
        <>
          {' '}
          · {toolCount} tool{toolCount === 1 ? '' : 's'}
        </>
      )}
      {!failed && !queued && wirePulseCount !== undefined && wirePulseCount > 0 && (
        // The hammer's dot separates it from the clock or tool count; with
        // neither shown it would float beside the label, so the flex gap
        // does the separating instead.
        <span className="msg-wire-pulse">
          {showClock || toolCount > 0 ? ' · ' : ' '}
          <WorkChunksCount count={wirePulseCount} />
        </span>
      )}
    </span>
  );
}

function warningKey(warning: WarningValue): string {
  if (typeof warning === 'string') return warning;
  return `${warning.message}\0${warning.action?.kind ?? ''}\0${warning.action?.section ?? ''}`;
}

export function WarningBanner({ warnings }: { warnings: WarningValue[] }) {
  const unique = Array.from(
    new Map(warnings.map((warning) => [warningKey(warning), warning])).values(),
  );

  return (
    <div className="msg-warning-banner">
      {unique.map((value) => {
        const warning: InlineWarning =
          typeof value === 'string' ? { type: 'warning', message: value } : value;
        const action = warning.action;
        const settingsIndex = action ? warning.message.lastIndexOf('Settings') : -1;
        return (
          <div key={warningKey(warning)}>
            {!isContextMaintenanceNotice(warning.message) && '⚠ '}
            {action && settingsIndex >= 0 ? (
              <>
                {warning.message.slice(0, settingsIndex)}
                <button
                  type="button"
                  className="msg-warning-link"
                  onClick={() => {
                    requestSettingsSection(action.section);
                    window.dispatchEvent(
                      new CustomEvent('gezel:navigate', {
                        detail: {
                          view: 'settings',
                          section: action.section,
                        },
                      }),
                    );
                  }}
                >
                  Settings
                </button>
                {warning.message.slice(settingsIndex + 'Settings'.length)}
              </>
            ) : (
              warning.message
            )}
          </div>
        );
      })}
    </div>
  );
}

export function StreamingBubble({
  authorLabel,
  authorIcon,
  authorPoppetje,
  authorIconOverride,
  authorRole,
  authorMainCrewMember,
  authorTooltip,
  driftLabel,
  localEngine,
  segments,
  onOpenReference,
  onFocusTask,
  startedAt,
  extraClass,
  fontFamily,
  fontScale,
  error,
  errorDetail,
  errorActions,
  queueAhead,
  queuedAt,
  lastActivityAt,
  hasProgress,
  onProbeOllama,
  onReEngage,
  wirePulseCount,
  liveToolArgs,
  thinkingLabel,
  thinkingProgress,
  thinkingDetail,
  gpuSwapTask,
  gpuSwapDetail,
  gpuSwapPrompt,
  gpuSwapProgress,
  gpuSwapStep,
  gpuSwapTotalSteps,
  gpuSwapSecondsPerStep,
  awaitingGezelName,
  warnings,
  onCancel,
  dataMsgId,
  dataSessionId,
  debugMode,
  hiddenCards,
  suppressSilenceBanner = false,
  sessionId,
  question,
  onQuestionAnswered,
}: StreamingBubbleProps) {
  // Disable the cancel button after the user clicks it — the cancel
  // request is in flight and the streaming bubble takes a moment to
  // tear down. Without this, an impatient double-click fires two
  // requests and the second logs an "already cancelled" warning.
  const [cancelling, setCancelling] = useState(false);
  const handleCancel = useCallback(async () => {
    if (!onCancel || cancelling) return;
    setCancelling(true);
    try {
      await onCancel();
    } finally {
      // Leave the disabled state on — the bubble is about to be
      // replaced by the (cancelled) error state. If for some reason
      // it isn't, a fresh user message will tear this component down.
    }
  }, [onCancel, cancelling]);
  // Same busy-guard pattern as cancel: the re-engage cancels the wedged
  // turn and sends a continue nudge; a double-click would cancel the
  // fresh turn it just started.
  const [reEngaging, setReEngaging] = useState(false);
  const handleReEngage = useCallback(async () => {
    if (!onReEngage || reEngaging) return;
    setReEngaging(true);
    try {
      await onReEngage();
    } finally {
      // Leave disabled — the bubble is about to be torn down and
      // replaced by the re-engaged turn's fresh streaming bubble.
    }
  }, [onReEngage, reEngaging]);
  // Outside debug mode a live turn shows what the gezel is doing, not how:
  // the thinking and tool rows wait behind Details, as on a finished reply.
  // They were the progress signal during long local turns, which put the
  // machine room in front of the person for minutes at a time.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showMachinery = debugMode === true || detailsOpen;
  // Derived counts for the status line. Cheap walks; the segments
  // array stays small (each tool / text-block is one entry).
  const toolCount = segments.reduce((n, s) => (s.kind === 'tool' ? n + 1 : n), 0);
  const textTotal = segments.reduce((n, s) => (s.kind === 'text' ? n + s.content.length : n), 0);
  const hasText = textTotal > 0;
  // Mid-stream tool-call detection. Verbose-family models (Qwen 3.6
  // 27B, etc.) emit Hermes-style markup as text deltas — the
  // service-side salvage layer promotes these to real tool calls
  // AFTER the iteration completes, but during the in-flight window
  // the user sees a blinking cursor with no signal that something is
  // queueing. Parse the streaming text and surface each detected
  // `<function=NAME>` block as a "queued" row so the bubble doesn't
  // look stalled. Replaced by the real ToolActivity rows once the
  // iteration ends and the actual tool fires.
  //
  // Concatenate text segments only — tool segments are already
  // shown as their own rows further down. We're scanning ONLY the
  // raw model output for markup we're about to promote.
  const streamedText = segments
    .filter((s): s is { kind: 'text'; content: string } => s.kind === 'text')
    .map((s) => s.content)
    .join('');
  // Fast-reject — only invoke the parser when the stream has at
  // least one shape's anchor character. Saves a few regex scans on
  // every render for plain-prose responses.
  const mayHaveMarkup =
    streamedText.includes('<function=') ||
    streamedText.includes('<invoke ') ||
    /<[a-z][a-z0-9_]*_/.test(streamedText) ||
    streamedText.includes('"tool"') ||
    streamedText.includes('"function"') ||
    (streamedText.includes('"name"') && streamedText.includes('"arguments"'));
  // Salvage promotes complete markup blocks to real `tool` segments in
  // markup-source order. The streamed text still carries the markup
  // afterward (we only `stripVisibleToolCallMarkup` for display), so
  // re-parsing would surface stale "queued" rows on top of the real
  // ones. `dropExecutedPending` slices the leading N completes that
  // have already fired.
  const pendingToolCalls: PendingToolCall[] = mayHaveMarkup
    ? dropExecutedPending(parsePendingToolCalls(streamedText), toolCount)
    : [];
  // Group consecutive tool segments into one `ToolActivityList`
  // render so adjacent tool entries share a single visual frame
  // (matches how the post-completion ToolHistoryExpando renders).
  //
  // NOT memoized: `segments` is the live mutable array from
  // `ChatTimelineView`'s `liveRef` slot — pushes happen in place,
  // so the array reference stays the same across re-renders.
  // `useMemo([segments])` would freeze the first computation and
  // miss every subsequent mutation, which surfaced as
  // "thinking-dots show but text never appears while streaming"
  // until the user tabbed away and back (forcing a remount).
  // The collapse loop is O(segments.length) and segments stay
  // small (one entry per text-burst or tool-group), so
  // recomputing each render is cheap.
  const renderedSegments: Array<
    | { kind: 'text'; content: string }
    | { kind: 'tools'; tools: ToolActivity[] }
    | { kind: 'intent'; label: string }
    | { kind: 'reasoning'; content: string }
  > = [];
  for (const s of segments) {
    const tail = renderedSegments[renderedSegments.length - 1];
    if (s.kind === 'tool') {
      if (tail?.kind === 'tools') tail.tools.push(s.tool);
      else renderedSegments.push({ kind: 'tools', tools: [s.tool] });
    } else if (s.kind === 'reasoning') {
      if (s.content.trim().length > 0) {
        renderedSegments.push({ kind: 'reasoning', content: s.content });
      }
    } else if (s.kind === 'intent') {
      if (shouldDisplayIntent(s.label)) {
        renderedSegments.push({ kind: 'intent', label: s.label });
      }
    } else if (s.content.length > 0) {
      // Skip text segments that render to nothing once tool-call
      // markup and `<think>`/channel reasoning are stripped — e.g.
      // a `<tool_call>{…}</tool_call>\n` blob between two real tool
      // firings collapses to `\n`. Without this guard each empty
      // segment still produces its own `.msg-stream-segment` div,
      // and the `+ .msg-stream-segment` dashed border-top renders
      // as a stack of "ghost" separator lines between consecutive
      // tool rows. Same strip the renderer below applies.
      const visible = promoteBareChannelNames(
        stripVisibleToolCallMarkup(s.content, { hideMidStreamOpener: true }),
      );
      if (visible.trim().length > 0) {
        renderedSegments.push({ kind: 'text', content: s.content });
      }
    }
  }
  const liveTools = segments.flatMap((s) => (s.kind === 'tool' ? [s.tool] : []));
  const hasMachinery =
    toolCount > 0 ||
    renderedSegments.some((s) => s.kind === 'reasoning') ||
    pendingToolCalls.length > 0 ||
    Boolean(liveToolArgs);
  const visibleSegments = showMachinery
    ? renderedSegments
    : renderedSegments.filter((s) => s.kind === 'text' || s.kind === 'intent');
  const lastSegmentKind = renderedSegments[renderedSegments.length - 1]?.kind;
  const lastPending = pendingToolCalls[pendingToolCalls.length - 1];
  const quietActivity = showMachinery
    ? undefined
    : liveToolArgs
      ? toolActivityLine(
          liveToolArgs.name,
          liveToolArgsReader(liveToolArgs.head, liveToolArgs.tail),
        )
      : toolActivityLine(lastPending?.name, toolArgReader(lastPending?.params));
  // Derived before the elapsed hooks so a failed turn's clock freezes at
  // the moment it died instead of counting on past its own death.
  const failed = Boolean(error);
  const elapsed = useElapsedSeconds(startedAt, { stopped: failed });
  // Seconds since the last delta / tool event. Falls back to total
  // elapsed when the parent didn't supply a lastActivityAt — keeps
  // the old "show after 30s" behavior for any caller that hasn't
  // been updated.
  const silentFor = useElapsedSeconds(lastActivityAt ?? startedAt, { stopped: failed });
  // Has the turn produced ANY signal yet (a delta, a tool event)? Before
  // the first token, `silentFor` counts from turn start — so a legitimately
  // slow COLD start (a 284B DeepSeek model streaming experts from disk takes
  // ~3 min to first token) would trip the "stalled/wedged" tier even though
  // the model is prefilling, not wedged.
  // A turn can only be "wedged mid-turn" if it was mid-turn — i.e. it
  // streamed something and THEN went quiet. Until then, the reassuring
  // "still working / first load is slow" copy is the honest signal.
  const stalledSilence = isStalledSilence(silentFor, hasProgress === true);
  // A turn that has produced no visible output cannot have "wedged
  // mid-turn" — there was no mid-turn. It is either still waiting for the
  // engine or still working up to its first token, and both are ordinary.
  // Saying "wedged" here sent users to stop-and-retry a turn that was
  // queued behind another gezel and would have run on its own.
  const stalledBeforeAnyOutput = stalledSilence && !hasText;
  // Inline diagnostic state for the slow-banner's "Check Ollama"
  // button. `null` = idle (haven't probed); object = result of last
  // probe. Re-clicking the button re-probes and overwrites.
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeResult, setProbeResult] = useState<OllamaProbeResult | null>(null);
  const runProbe = useCallback(async () => {
    if (!onProbeOllama) return;
    setProbeBusy(true);
    try {
      setProbeResult(await onProbeOllama());
    } catch (err) {
      setProbeResult({
        ok: false,
        baseUrl: '',
        elapsedMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbeBusy(false);
    }
  }, [onProbeOllama]);
  // Re-derived on every tick of `useElapsedSeconds` above, which is what
  // lets the queued state expire on its own a few seconds after the daemon
  // stops re-asserting it (i.e. the turn got its slot).
  const queueNoticeFresh = queueNoticeIsFresh(queuedAt, Date.now());
  const queued = queueAhead !== undefined && queueNoticeFresh && !hasText && !failed;
  // Parked inside a synchronous ask_gezel/ask_specialist consultation:
  // the model is idle, blocked on a peer's reply. Only honor it while
  // the turn hasn't failed — an errored turn's banner takes precedence.
  const awaiting = !failed && !!awaitingGezelName;
  const showThinkingDots =
    !failed &&
    !queued &&
    !awaiting &&
    (showMachinery
      ? !liveToolArgs &&
        (renderedSegments.length === 0 ||
          lastSegmentKind === 'tools' ||
          // A streaming think phase is still "working with nothing visible
          // to show for it yet" — the same state the dots were built for.
          // Before reasoning joined the segment list this branch was the
          // `length === 0` one, so keeping it preserves the dots that were
          // already there under a growing trace.
          lastSegmentKind === 'reasoning')
      : // Quiet: the dots carry the work the hidden rows used to show, so
        // they stay up for anything but prose that is still arriving.
        lastSegmentKind !== 'text' || Boolean(quietActivity));
  const inlineWirePulse =
    !failed && !queued && !awaiting && wirePulseCount !== undefined && wirePulseCount > 0 ? (
      <span className="msg-live-inline-activity">
        <WorkChunksCount count={wirePulseCount} />
      </span>
    ) : null;
  const stateCls = failed
    ? 'msg-failed'
    : queued
      ? 'msg-queued'
      : hasText
        ? 'msg-streaming'
        : 'msg-thinking';
  // `msg-awaiting` dims the whole bubble so the active specialist
  // visually dominates the column while this gezel just waits.
  const cls = `msg msg-assistant ${stateCls}${awaiting ? ' msg-awaiting' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return (
    <div className={cls} data-msg-id={dataMsgId} data-session-id={dataSessionId}>
      <div className="msg-role" title={authorTitle(authorRole, authorTooltip)}>
        <PersonLabel
          name={authorLabel}
          roleTitle={authorRole && plainRoleTitle(authorRole)}
          badge={roleGlyph(authorRole, authorMainCrewMember)}
          face={
            <GezelIcon
              svg={authorIcon}
              poppetje={authorPoppetje}
              iconOverride={authorIconOverride}
              name={authorLabel}
              size={20}
            />
          }
          className="msg-author"
        />
        {driftLabel && <span className="msg-role-drift">{driftLabel}</span>}
        <StreamingStatusLine
          failed={failed}
          queued={queued}
          queueAhead={queueAhead}
          elapsedSeconds={elapsed}
          toolCount={showMachinery ? toolCount : 0}
          wirePulseCount={awaiting ? 0 : wirePulseCount}
          awaiting={awaiting}
          debugMode={debugMode === true}
          thinkingLabel={
            awaiting
              ? `Waiting on ${awaitingGezelName}`
              : gpuSwapTask
                ? formatImageGenLabel(gpuSwapStep, gpuSwapTotalSteps, gpuSwapTask, gpuSwapDetail)
                : thinkingLabel
          }
          thinkingProgress={awaiting ? undefined : gpuSwapTask ? gpuSwapProgress : thinkingProgress}
          thinkingDetail={
            awaiting
              ? undefined
              : gpuSwapTask
                ? formatImageGenProgressDetail({
                    step: gpuSwapStep,
                    totalSteps: gpuSwapTotalSteps,
                    secondsPerStep: gpuSwapSecondsPerStep,
                    fallback: gpuSwapDetail,
                  })
                : thinkingDetail
          }
        />
        {/* Persistent cancel — visible for the entire live turn (not
            just during thinking-dot phases). Suppressed for failed and
            queued turns: failed has nothing to cancel, queued has its
            own cancel affordance via the GhostQueuedBubble below. */}
        {onCancel && !failed && !queued && (
          <button
            type="button"
            className="msg-role-cancel"
            onClick={handleCancel}
            disabled={cancelling}
            title={cancelling ? 'Cancelling…' : 'Cancel this turn'}
            aria-label="Cancel this turn"
          >
            {/* Geometric SVG cross rather than a "×" glyph — the text glyph
                sits on the font's math axis and reads as slightly high/off
                inside the circle; this is perfectly centered. */}
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M6 6 L18 18 M18 6 L6 18"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
      {!showMachinery && liveTools.length > 0 && (
        // What the person needs from the hidden rows (cards, media, a
        // failure the turn has not recovered from), where the finished
        // reply puts them, so nothing moves when the turn commits.
        <ToolHistoryExpando
          tools={liveTools}
          showSteps={false}
          plainFailures
          onOpenReference={onOpenReference}
          onFocusTask={onFocusTask}
          {...(hiddenCards ? { hiddenCards } : {})}
        />
      )}
      <div className="msg-body msg-body-rendered" style={bubbleBodyStyle(fontFamily, fontScale)}>
        {/* Body branches:
              - `queued` with no segments yet → render the queued
                pill alone. Distinct visual treatment for "the
                model hasn't been given a slot."
              - Otherwise → render the segments in arrival order
                (prose · tool · prose · tool …). Adjacent tool
                segments collapse into one `ToolActivityList`
                frame so consecutive tools group visually.
              - If we're between segments (no text yet OR last
                segment was a tool), append thinking-dots so the
                bubble doesn't look idle while we wait for the
                next chunk. Suppressed for failed turns. */}
        {queued && renderedSegments.length === 0 ? (
          <output
            className="queued-pill"
            aria-live="polite"
            aria-label={
              queueAhead && queueAhead > 0
                ? `Waiting in the model queue, position ${queueAhead + 1} in line, ${queueAhead} prompt${queueAhead === 1 ? '' : 's'} ahead`
                : 'Waiting in the model queue, next in line'
            }
          >
            <QueuePositionVisual ahead={queueAhead ?? 0} />
            <span className="queued-pill-copy">
              <span className="queued-pill-label">
                {queueAhead && queueAhead > 0
                  ? `Position ${queueAhead + 1} in line`
                  : 'Next in line'}
              </span>
              <span className="queued-pill-detail">
                {queueAhead && queueAhead > 0
                  ? `${queueAhead} prompt${queueAhead === 1 ? '' : 's'} ahead`
                  : 'Waiting for a model slot'}
              </span>
            </span>
          </output>
        ) : (
          <>
            {visibleSegments.map((seg, i) => {
              // Stable-ish key using kind + first tool-name (or
              // text-prefix). Index-only would re-mount nodes when
              // the tool/text alternation pattern shifts. Adjacent
              // collisions are extremely unlikely in practice.
              const key =
                seg.kind === 'tools'
                  ? `tools-${i}-${seg.tools[0]?.name ?? ''}`
                  : seg.kind === 'intent'
                    ? `intent-${i}-${seg.label}`
                    : seg.kind === 'reasoning'
                      ? `reasoning-${i}`
                      : `text-${i}-${seg.content.length}`;
              // Wrap each segment so CSS can space subsequent
              // segments apart from the previous one — gives
              // visible paragraph breaks when a long thinking
              // pause splits the model's output into bursts.
              return (
                <div className="msg-stream-segment" key={key}>
                  {seg.kind === 'tools' ? (
                    <ToolActivityList
                      tools={seg.tools}
                      onOpenReference={onOpenReference}
                      onFocusTask={onFocusTask}
                      debugMode={debugMode === true}
                      {...(hiddenCards ? { hiddenCards } : {})}
                    />
                  ) : seg.kind === 'intent' ? (
                    <IntentDivider label={seg.label} />
                  ) : seg.kind === 'reasoning' ? (
                    // Only the trailing block is still growing, so only
                    // it auto-scrolls to its tail. Pinning an earlier,
                    // finished trace to its last line would hide the
                    // reasoning that led into the tool row below it —
                    // which is the whole point of showing it in place.
                    <LiveReasoning text={seg.content} live={i === visibleSegments.length - 1} />
                  ) : (
                    // Same display-only tool-call markup scrub the
                    // persisted MessageBubble runs (see
                    // strip-tool-call-markup.ts), with
                    // `hideMidStreamOpener: true` so an in-progress
                    // `<tool_call>` opener doesn't grow visibly
                    // token-by-token before the close arrives.
                    //
                    // ALSO promote bare channel-name leaks to mode
                    // indicators (`thought\n` → `_Thinking…_`) so the
                    // user never sees the raw lowercase word in the
                    // streaming bubble. Same transform the persisted
                    // bubble runs at commit time via
                    // `reasoning.strip-channel-tags`; doing it here too
                    // keeps the streaming view in sync with the final
                    // committed view, instead of bleeding the leaked
                    // word for the entire turn duration.
                    <RenderedMarkdown
                      markdown={promoteBareChannelNames(
                        stripVisibleToolCallMarkup(seg.content, {
                          hideMidStreamOpener: true,
                        }),
                      )}
                      fontFamily={fontFamily}
                      live
                    />
                  )}
                </div>
              );
            })}
            {showMachinery && !failed && !queued && pendingToolCalls.length > 0 && (
              <PendingToolCallsList tools={pendingToolCalls} />
            )}
            {showMachinery && !failed && !queued && liveToolArgs && (
              // The model is streaming a structured tool call — show
              // what it's generating (tool verb + target + ticking char
              // count + live tail) right where the user is watching the
              // caret. Replaced by the real tool row when the call fires.
              <LiveToolArgs args={liveToolArgs} />
            )}
            {!failed && !queued && gpuSwapTask === 'image_generation' && gpuSwapPrompt && (
              // Show the prompt the model passed to `generate_image`
              // while sd-server is doing the work. Without this the
              // bubble would just show "Generating image" with a
              // ticker for two minutes and no clue *what* is being
              // generated. Multi-line, italic, slightly muted —
              // visually distinct from the model's own prose.
              <div className="msg-image-gen-narrative" aria-live="polite">
                <span className="msg-image-gen-narrative-label">Prompt:</span>
                <span className="msg-image-gen-narrative-prompt">{gpuSwapPrompt}</span>
              </div>
            )}
            {showThinkingDots && (
              <div className="msg-thinking-activity">
                {/* Suppressed while `awaiting`: the model is idle on a
                    peer's reply, so pulsing "thinking" dots would be a
                    lie — the dimmed bubble + "Waiting on <name>" status
                    carry the signal instead. Also suppressed while the
                    live tool-args block is up: that block IS the activity
                    signal, and dots under it would read as a second,
                    contradictory "waiting" state. */}
                <div className="thinking-dots" aria-label="Thinking…">
                  <span />
                  <span />
                  <span />
                </div>
                {quietActivity && <span className="msg-quiet-activity">{quietActivity}</span>}
                {inlineWirePulse}
              </div>
            )}
            {/* When visible text or tool arguments replace the thinking
                dots, keep the activity count at the live edge of the body. */}
            {!showThinkingDots && inlineWirePulse}
          </>
        )}
        {!failed && warnings && warnings.length > 0 && (
          // Provider-side warnings (Copilot rate-limits, degraded
          // mode, context pressure). Rendered unconditionally — unlike
          // the silence banner these signal something the user should
          // see immediately, not a "might be slow" reassurance.
          // Dedup so a chatty provider doesn't pile duplicate lines.
          <WarningBanner warnings={warnings} />
        )}
        {!failed &&
          !queued &&
          !gpuSwapTask &&
          !awaiting &&
          !suppressSilenceBanner &&
          silentFor !== null &&
          silentFor >= SILENCE_BANNER_AFTER_S && (
            // Gate on **silent time**, not total elapsed. A turn that's
            // been actively firing tool calls doesn't need a "slow
            // local models" reassurance — the tool entries ARE the
            // progress signal. We only want this banner when the
            // gezel has gone genuinely quiet for a stretch (no deltas,
            // no tool events in the last 30s). Also suppressed for
            // `queued` — the model isn't running yet, so "silent" and
            // "slow" don't apply; the queued-pill above already tells
            // the user what's happening — and for `gpuSwapTask`, since
            // the silence is from another engine holding the GPU
            // rather than from the chat model itself stalling. The
            // status line's "Generating image…" label is the right
            // signal in that window; the slow-banner copy would be
            // doubly wrong (silent ≠ slow ≠ contended).
            <div className="msg-slow-banner">
              <div>
                {stalledBeforeAnyOutput ? (
                  <>
                    Nothing back yet — {formatElapsedLong(silentFor)}. This turn hasn't started
                    producing output: it may still be waiting its turn on the engine behind another
                    chat, loading the model, or reading a long prompt. You can keep waiting, or stop
                    it and start again.
                  </>
                ) : stalledSilence ? (
                  <>
                    This turn looks stalled — no signal for {formatElapsedLong(silentFor)}. The
                    model may have wedged mid-turn; you can stop it and ask it to pick up where it
                    left off.
                  </>
                ) : (
                  <>
                    Still working — silent for {formatElapsedLong(silentFor)}.
                    {localEngine === 'llama-cpp'
                      ? ' First model load is slow; subsequent turns are much faster. On-device models also take a while on long reasoning or large tool outputs.'
                      : localEngine === 'ds4'
                        ? ' DwarfStar streams a very large model from disk — reading a long conversation can take a few minutes before the reply starts.'
                        : onProbeOllama
                          ? ' Slow local models can take a few minutes, especially for the first message, or when deep thinking is needed.'
                          : ' Long reasoning chains or large tool outputs can take a while; the turn is still running.'}
                  </>
                )}
              </div>
              {stalledSilence && onReEngage && (
                <div className="msg-slow-banner-probe">
                  <button
                    type="button"
                    className="msg-slow-banner-probe-btn"
                    onClick={handleReEngage}
                    disabled={reEngaging}
                  >
                    {reEngaging ? 'Re-engaging…' : 'Stop and re-engage'}
                  </button>
                </div>
              )}
              {onProbeOllama && (
                <div className="msg-slow-banner-probe">
                  <button
                    type="button"
                    className="msg-slow-banner-probe-btn"
                    onClick={runProbe}
                    disabled={probeBusy}
                  >
                    {probeBusy ? 'Checking…' : probeResult ? 'Re-check Ollama' : 'Check Ollama'}
                  </button>
                  {probeResult && (
                    <span className="msg-slow-banner-probe-result">
                      {probeResult.ok ? (
                        probeResult.loaded.length === 0 ? (
                          <>
                            Ollama responsive in {probeResult.elapsedMs}ms — but{' '}
                            <strong>no models loaded</strong>. Likely evicted mid-turn.
                          </>
                        ) : (
                          <>
                            Ollama responsive in {probeResult.elapsedMs}ms — loaded:{' '}
                            {probeResult.loaded
                              .map((m) => `${m.name} (${formatVramSize(m.sizeVram)})`)
                              .join(', ')}
                            . Model is alive; the silence is on the generation side (likely silent
                            reasoning or GPU pressure).
                          </>
                        )
                      ) : (
                        <>
                          <strong>Ollama unhealthy:</strong> {probeResult.error} (probe took{' '}
                          {probeResult.elapsedMs}ms)
                        </>
                      )}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        {failed && (
          <div className="msg-failed-banner">
            <div>✗ Turn stopped before finishing. {error ? humanizeChatError(error) : error}</div>
            {errorActions ??
              (!isUserCancelledTurnError(error) && (
                <ReportErrorLink
                  report={{ surface: 'chat-turn', message: error ?? '', detail: errorDetail }}
                />
              ))}
          </div>
        )}
      </div>
      {question && <PendingQuestionCard question={question} onAnswered={onQuestionAnswered} />}
      {/* Gutter toolbar — copy markdown (always) + copy debug bundle
          (when debugMode + sessionId are set). Same component the
          persisted MessageBubble uses; the body it copies is the
          concatenated text segments emitted so far, which on a
          stopped turn matches what the user is staring at. The
          debug bundle fetch reads the live session state; no
          messageAt because we want "what would the model see right
          now," not a slice into history.

          Apply `stripVisibleToolCallMarkup` so the copied markdown
          AND the debug bundle's "Response under investigation"
          section reflect the cleaned view the user is looking at,
          not the raw model output. Without this scrub the bundle
          shows `<|channel>thought ... <channel|>` shells that the
          server-side salvage already strips at commit time —
          confusing for a debug pass aimed at "why does this look
          weird in my bubble?". */}
      <MessageActions
        markdown={stripVisibleToolCallMarkup(
          renderedSegments
            .filter((s): s is { kind: 'text'; content: string } => s.kind === 'text')
            .map((s) => s.content)
            .join(''),
        )}
        side="right"
        {...(debugMode && sessionId ? { debug: { sessionId } } : {})}
        {...(!debugMode && hasMachinery
          ? { details: { shown: detailsOpen, onToggle: () => setDetailsOpen((open) => !open) } }
          : {})}
      />
    </div>
  );
}

/**
 * Compact line diagram for a queued prompt. The numbered square is this
 * prompt's exact position; the dots between it and the arrow are the work
 * ahead. Cap the drawn dots so a busy queue stays compact while the number
 * and adjacent copy continue to carry the exact position.
 */
function QueuePositionVisual({ ahead }: { ahead: number }) {
  const visibleAhead = Math.min(ahead, 3);
  return (
    <span className="queue-position-visual" aria-hidden="true">
      <span className="queue-position-you">{ahead + 1}</span>
      {ahead > 3 && <span className="queue-position-overflow">…</span>}
      {Array.from({ length: visibleAhead }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed decorative queue slots
        <span className="queue-position-ahead" key={index} />
      ))}
      <svg className="queue-position-arrow" width="9" height="10" viewBox="0 0 9 10" fill="none">
        <title>Queue direction</title>
        <path d="M1 5h6M5 2.5 7.5 5 5 7.5" stroke="currentColor" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export interface GhostQueuedBubbleProps {
  preview: string;
  enqueuedAt: string;
  /** Resolves pasted attachment refs while the message is still waiting. */
  mediaProvider?: MediaProvider | null;
  /** Queued as a mid-turn nudge — the label reads "nudge" instead of "queued". */
  nudge?: boolean;
  /** Drop this queued message from the session's queue without running it. */
  onDiscard: () => void | Promise<void>;
  /** Cancel the session's currently-running turn so this one runs sooner. */
  onCancelCurrent: () => void | Promise<void>;
  /**
   * Fetch the entry's FULL text for inline rendering and editing (the event
   * preview is truncated at 160 chars). Resolve `null` when the entry is
   * gone — already started or discarded — in which case edit mode never
   * opens (the `queue_removed` event clears this bubble moments later).
   */
  onLoadText?: () => Promise<string | null>;
  /**
   * Persist an edit. Resolve `true` on success, `false` when the entry
   * vanished mid-edit (the moment passed — edit mode exits silently).
   * Reject for real failures, surfaced as an inline error.
   */
  onSaveEdit?: (text: string) => Promise<boolean>;
  extraClass?: string;
}

/**
 * Ghost bubble shown for a message that's waiting in the per-session
 * queue. Rendered under the session's streaming bubble in the
 * timeline, dimmed to signal "this hasn't been sent to the model
 * yet." Actions: edit it in place, drop it, or cancel the current
 * turn so the queue drains faster.
 */
export function GhostQueuedBubble({
  preview,
  enqueuedAt,
  nudge,
  mediaProvider,
  onDiscard,
  onCancelCurrent,
  onLoadText,
  onSaveEdit,
  extraClass,
}: GhostQueuedBubbleProps) {
  const waited = useWaitedSeconds(enqueuedAt);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [displayText, setDisplayText] = useState(preview);
  const loadTextRef = useRef(onLoadText);
  const editable = onLoadText !== undefined && onSaveEdit !== undefined;

  useEffect(() => {
    loadTextRef.current = onLoadText;
  }, [onLoadText]);

  // Queue SSE events intentionally carry only a 160-character preview.
  // Load the complete body once so an attachment whose markdown ref falls
  // after that boundary (or is cut by it) still renders as an image. Keep
  // the preview as the immediate fallback while that small request runs.
  useEffect(() => {
    let cancelled = false;
    setDisplayText(preview);
    const loadText = loadTextRef.current;
    if (!loadText) return;
    void loadText().then(
      (text) => {
        if (!cancelled && text !== null) setDisplayText(text);
      },
      () => {
        // The queue entry may have started between the SSE event and this
        // read. Its ghost bubble will disappear on queue_removed; until then
        // the event preview remains the safest display value.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [preview]);

  const beginEdit = async () => {
    if (!onLoadText) return;
    setEditError(null);
    const text = await onLoadText().catch(() => null);
    if (text === null) return;
    setEditDraft(text);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!onSaveEdit) return;
    const text = editDraft.trim();
    if (!text) return;
    setSaving(true);
    setEditError(null);
    try {
      await onSaveEdit(text);
      // `false` means the entry vanished mid-edit — the bubble is about
      // to disappear via `queue_removed`, so exit either way.
      setEditing(false);
    } catch (err) {
      setEditError((err as Error).message ?? String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`msg msg-user msg-ghost-queued${extraClass ? ` ${extraClass}` : ''}`}>
      <div className="msg-role">
        <span className="msg-ghost-queued-label">{nudge ? '⋯ nudge' : '⋯ queued'}</span>
        {waited !== null && <span className="muted small"> · {formatElapsedClock(waited)}</span>}
      </div>
      {editing ? (
        <div className="msg-ghost-queued-edit">
          <textarea
            className="msg-ghost-queued-editor"
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
            disabled={saving}
            // biome-ignore lint/a11y/noAutofocus: the user just clicked Edit — focus follows their intent.
            autoFocus
          />
          {editError && <div className="msg-ghost-queued-edit-error">{editError}</div>}
        </div>
      ) : (
        <div className="msg-body msg-body-rendered">
          <RenderedMarkdown markdown={displayText} mediaProvider={mediaProvider} />
        </div>
      )}
      <div className="msg-ghost-queued-actions">
        {editing ? (
          <>
            <button
              type="button"
              className="msg-ghost-queued-btn"
              onClick={() => void saveEdit()}
              disabled={saving || editDraft.trim().length === 0}
              title="Save the edited message — it stays at its place in the queue."
            >
              Save
            </button>
            <button
              type="button"
              className="msg-ghost-queued-btn"
              onClick={() => setEditing(false)}
              disabled={saving}
              title="Discard the edit and keep the original text."
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {editable && (
              <button
                type="button"
                className="msg-ghost-queued-btn"
                onClick={() => void beginEdit()}
                title="Edit this message before it's sent."
              >
                Edit
              </button>
            )}
            <button
              type="button"
              className="msg-ghost-queued-btn"
              onClick={() => void onDiscard()}
              title="Remove this message from the queue — it won't be sent."
            >
              Discard
            </button>
            <button
              type="button"
              className="msg-ghost-queued-btn"
              onClick={() => void onCancelCurrent()}
              title="Stop the current turn so this queued message runs sooner."
            >
              Cancel current turn
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Live-updating "waiting N seconds" counter. Counterpart to
 * {@link useElapsedSeconds} but takes an ISO timestamp — the service
 * publishes `enqueuedAt` as ISO, so we don't need to track start-
 * wall-clock ourselves.
 */
function useWaitedSeconds(enqueuedAtIso: string): number | null {
  const [, tick] = useState(0);
  useEffect(() => onSecondTick(() => tick((n) => n + 1)), []);
  const parsed = Date.parse(enqueuedAtIso);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, Math.floor((Date.now() - parsed) / 1000));
}

/**
 * Shared renderer for a list of tool invocations. Used both by the live
 * streaming bubble (while tools run) and by the post-stream collapsible
 * "tools that ran" expando on completed messages. Centralizes the
 * humanized name + args preview + duration formatting so the two
 * surfaces don't drift.
 */
/**
 * Mid-stream "queued tool calls" list. Shown in the streaming bubble
 * when the model has emitted Hermes-style `<function=NAME>` markup
 * that the salvage layer hasn't yet promoted (salvage runs at the
 * end of each iteration, not mid-stream — there's a 5-30s gap on
 * verbose-family local models where the user otherwise sees only a
 * blinking cursor). Each row gets a spinner glyph + the tool name
 * + a normalized arg preview, so the user knows what's about to
 * fire instead of staring at a blank cursor. Replaced by real
 * `ToolActivityList` rows once the iteration ends.
 */
function PendingToolCallsList({ tools }: { tools: PendingToolCall[] }) {
  return (
    <ul className="thinking-tools thinking-tools-pending" aria-label="Tool calls queueing up">
      {tools.map((t, i) => {
        // A call that names its target in the label ("Write index.html")
        // needs no `path: index.html` preview beside it.
        const read = toolArgReader(t.params);
        const named = toolTarget(t.name, read) !== undefined;
        const preview = named ? '' : formatPendingArgsPreview(t.params);
        const label = named
          ? toolLabelText(toolTargetLabel(t.name, read))
          : toolDisplayName(t.name);
        return (
          <li
            key={`pending-${i}-${t.name}`}
            className={`thinking-tool thinking-tool-pending${t.complete ? ' thinking-tool-pending-ready' : ''}`}
            title={
              t.complete ? 'Queued — will run when the model finishes this turn' : 'Streaming…'
            }
          >
            <span className="thinking-tool-row">
              <span className="thinking-tool-icon thinking-tool-spinner" aria-hidden>
                <svg viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray="28"
                    strokeDashoffset="9"
                  />
                </svg>
              </span>
              <span className="thinking-tool-name">{label}</span>
              {preview && <span className="thinking-tool-args">{preview}</span>}
              <span className="thinking-tool-duration muted small">
                {t.complete ? 'queued' : 'streaming…'}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Sub-2s tool calls are fast enough that their elapsed time is noise — a
 * "442ms" / "84ms" tag on every row clutters the list without telling the
 * user anything actionable. Only surface a per-row duration once it
 * crosses this threshold (slow enough to be worth noticing).
 */
const TOOL_DURATION_VISIBLE_MS = 2000;

/** Silent seconds before the reassurance ("still working") banner shows. */
const SILENCE_BANNER_AFTER_S = 30;
/**
 * Silent seconds before the banner escalates to the stalled tier (copy
 * shifts to "looks stalled" + the Stop-and-re-engage action). UI-side
 * threshold for now; a server-side stall signal can replace it later.
 */
const STALLED_AFTER_S = 120;

/** The stalled tier is valid only after this turn has made observable progress. */
export function isStalledSilence(silentFor: number | null, hasProgress: boolean): boolean {
  return silentFor !== null && silentFor >= STALLED_AFTER_S && hasProgress;
}

/** Gap between the "details" toggle and its floating hover preview. */
const TOOL_PREVIEW_GAP_PX = 6;

/**
 * The hover peek for a tool call's "details" toggle.
 *
 * Portaled to `document.body` and positioned in VIEWPORT coordinates
 * rather than rendered next to the toggle. An absolutely-positioned
 * preview still counts toward the scroll container's overflow, so
 * showing it grew the chat timeline's `scrollHeight` — which the
 * stick-to-bottom effect in ChatTimelineView reads as "content grew"
 * and answers by scrolling to the bottom. That yanked the toggle out
 * from under the cursor, mouse-out hid the preview, the height shrank
 * back, and the pointer landed on the toggle again: a hover/scroll
 * feedback loop that flickered several times a second. Out of the
 * scrolling subtree, the preview cannot move the content it describes.
 */
function ToolDetailPreview({
  anchorRef,
  text,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  text: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Layout effect: measure and place before paint, so the first frame
  // the user sees is already at the anchor (no top-left flash).
  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      const el = ref.current;
      if (!anchor || !el) return;
      const a = anchor.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const below = window.innerHeight - a.bottom - TOOL_PREVIEW_GAP_PX;
      const above = a.top - TOOL_PREVIEW_GAP_PX;
      // Prefer below the toggle; flip above only when the panel doesn't
      // fit below AND there is more room up there (the common case for
      // a tool call sitting near the bottom of the timeline).
      const top =
        box.height <= below || below >= above
          ? a.bottom + TOOL_PREVIEW_GAP_PX
          : Math.max(4, a.top - TOOL_PREVIEW_GAP_PX - box.height);
      const left = Math.max(4, Math.min(a.left, window.innerWidth - box.width - 4));
      setPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };
    place();
    // Capture phase: the anchor moves when its own scroll container
    // scrolls, which never bubbles to window.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    // Re-place when the panel itself resizes (a streaming tool result
    // can grow the preview under the cursor), which also covers the
    // flip decision changing as the height crosses the space below.
    const ro =
      typeof ResizeObserver === 'undefined' || !ref.current ? null : new ResizeObserver(place);
    ro?.observe(ref.current as Element);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      ro?.disconnect();
    };
  }, [anchorRef]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={ref}
      className="thinking-tool-detail-preview"
      role="tooltip"
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: 'hidden' }}
    >
      <pre>{text}</pre>
    </div>,
    document.body,
  );
}

/**
 * Per-tool-call "details" disclosure: the full, untruncated arguments
 * (what `argsSummary` abbreviates) plus the returned response when the
 * provider exposes it. Long responses arrive as bounded summaries.
 * Click-to-expand rather than a hover tooltip on purpose — you can't put
 * a working copy button inside something that vanishes on mouse-out, and
 * the whole point here is to grab the exact handoff/edit content (e.g.
 * verify a `message_gezel` actually carried the file body).
 */
function ToolDetailsBlock({
  argsFull,
  resultText,
  resultTruncated = false,
}: {
  argsFull?: string;
  resultText?: string;
  resultTruncated?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const copy = async () => {
    try {
      const sections = [
        ...(argsFull ? [`Request\n${argsFull}`] : []),
        ...(resultText
          ? [`${resultTruncated ? 'Response summary' : 'Response'}\n${resultText}`]
          : []),
      ];
      await navigator.clipboard.writeText(sections.join('\n\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked (no focus / permissions) — leave the label as-is
    }
  };
  // Hover preview: a quick peek at the top of the blob without committing
  // to the full expand. Capped so a 100 KB handoff doesn't paint a giant
  // floating panel; click "details" for the whole thing + copy.
  const previewSource = [
    ...(argsFull ? [`Request\n${argsFull}`] : []),
    ...(resultText ? [`${resultTruncated ? 'Response summary' : 'Response'}\n${resultText}`] : []),
  ].join('\n\n');
  const preview = previewSource.length > 700 ? `${previewSource.slice(0, 700)}\n…` : previewSource;
  return (
    <div className="thinking-tool-detail">
      <button
        ref={toggleRef}
        type="button"
        className="thinking-tool-detail-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
      >
        {open ? 'hide details' : 'details'}
      </button>
      {hovered && !open && preview.length > 0 && (
        <ToolDetailPreview anchorRef={toggleRef} text={preview} />
      )}
      {open && (
        <div className="thinking-tool-detail-body">
          <button type="button" className="thinking-tool-detail-copy" onClick={copy}>
            {copied ? 'Copied ✓' : 'Copy'}
          </button>
          {argsFull && (
            <section className="thinking-tool-detail-section">
              <div className="thinking-tool-detail-label">Request</div>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: this overflow viewport must be keyboard-scrollable. */}
              <pre tabIndex={0}>{argsFull}</pre>
            </section>
          )}
          {resultText && (
            <section className="thinking-tool-detail-section">
              <div className="thinking-tool-detail-label">
                {resultTruncated ? 'Response summary' : 'Response'}
              </div>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: this overflow viewport must be keyboard-scrollable. */}
              <pre tabIndex={0}>{resultText}</pre>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function ToolActivityList({
  tools,
  suppressMedia = false,
  suppressCards = false,
  hiddenCards,
  debugMode = false,
  onOpenReference,
  onFocusTask,
}: {
  tools: ToolActivity[];
  /** Skip inline image/video rows — used when a parent renders them in a
   *  visible strip above the (collapsed) step list to avoid duplication. */
  suppressMedia?: boolean;
  /** Same contract for rich inline cards — the expando promotes them above the collapse. */
  suppressCards?: boolean;
  /** Cards an earlier card for the same task already stands for. */
  hiddenCards?: ReadonlySet<ToolCallCard>;
  debugMode?: boolean;
  onOpenReference?: (reference: OpenChatReference) => void;
  /** Opens a task beside the chat (rail Task pane) from an inline card. */
  onFocusTask?: (ref: string) => void;
}) {
  return (
    <ul className="thinking-tools">
      {tools.map((t, i) => (
        <li
          key={`${t.name}-${i}`}
          className={`thinking-tool${t.success ? '' : ' thinking-tool-failed'}`}
          title={t.errorMessage}
        >
          <span className="thinking-tool-row">
            <span className="thinking-tool-icon">{t.success ? '✓' : '✗'}</span>
            <span className="thinking-tool-name">{toolDisplayName(t.name)}</span>
            <ToolArgsSummary tool={t} onOpenReference={onOpenReference} />
            {t.durationMs >= TOOL_DURATION_VISIBLE_MS && (
              <span className="thinking-tool-duration">{formatDurationShort(t.durationMs)}</span>
            )}
          </span>
          {!t.success && t.errorMessage && (
            <div className="thinking-tool-error">{toolErrorSummary(t.errorMessage)}</div>
          )}
          {!suppressCards && t.card && !hiddenCards?.has(t.card) && (
            <ToolCraftbookCard
              card={t.card}
              onFocusTask={onFocusTask}
              debugMode={debugMode}
              {...(onOpenReference ? { onOpenReference } : {})}
            />
          )}
          {!suppressMedia &&
            (t.videos && t.videos.length > 0 && t.projectId ? (
              // A generated video supersedes its poster: render only the
              // player (the poster also rides in `images` for vision models,
              // but a duplicate thumbnail under the player is just noise).
              <ToolVideoRow projectId={t.projectId} videos={t.videos} />
            ) : (
              t.images &&
              t.images.length > 0 &&
              t.projectId && <ToolImageRow projectId={t.projectId} images={t.images} />
            ))}
          {t.audios && t.audios.length > 0 && t.projectId && (
            <ToolAudioRow projectId={t.projectId} audios={t.audios} />
          )}
          {t.diff && (
            <ToolDiffBlock
              diff={t.diff}
              {...(t.addedLines !== undefined ? { addedLines: t.addedLines } : {})}
              {...(t.removedLines !== undefined ? { removedLines: t.removedLines } : {})}
            />
          )}
          {(t.argsFull || t.resultText) && (
            <ToolDetailsBlock
              {...(t.argsFull ? { argsFull: t.argsFull } : {})}
              {...(t.resultText ? { resultText: t.resultText } : {})}
              {...(t.resultTruncated ? { resultTruncated: true } : {})}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Collapsible "tools that ran during this turn" expando, rendered at the
 * top of a completed assistant bubble. Defaults to closed — most readers
 * don't want to see the tool breadcrumbs on every message, but the
 * header line still conveys a useful summary ("3 steps · 1.2s total").
 *
 * Unrecovered failures break that default: "· 1 failed" behind a closed
 * disclosure is how a rejected completion gate became invisible, leaving
 * the user watching a task loop with no idea what the gate wanted. Those
 * reasons render above the summary, in the thread, unprompted.
 */
export function ToolHistoryExpando({
  tools,
  projectId,
  onOpenReference,
  onFocusTask,
  showSteps = true,
  plainFailures = false,
  hiddenCards,
  debugMode = false,
}: {
  tools: ChatMessageToolCall[];
  projectId?: string;
  /** Cards an earlier card for the same task already stands for; their row stays in the steps. */
  hiddenCards?: ReadonlySet<ToolCallCard>;
  debugMode?: boolean;
  /**
   * Whether the "N steps · 1.2s total" list renders. Outside debug mode it
   * waits behind the reply's Details key; media, cards and unresolved
   * failures show either way.
   */
  showSteps?: boolean;
  /**
   * Say a failure in words when its reason is a machine payload (a JSON
   * envelope, a stack trace). The raw reason stays in the step list and its
   * tooltip, behind Details.
   */
  plainFailures?: boolean;
  onOpenReference?: (reference: OpenChatReference) => void;
  /** Opens a task beside the chat (rail Task pane) from a promoted inline card. */
  onFocusTask?: (ref: string) => void;
}) {
  if (tools.length === 0) return null;
  const total = tools.reduce((acc, t) => acc + t.durationMs, 0);
  const failed = tools.filter((t) => !t.success).length;
  // Map persisted ChatMessageToolCall → ToolActivity, stamping the
  // session's projectId on each so the thumbnail loader can build
  // artifact URLs. (Saved records don't carry projectId themselves —
  // the project is implied by the enclosing session.)
  const activities: ToolActivity[] = tools.map((t) => ({
    ...t,
    ...(projectId ? { projectId } : {}),
  }));
  // Generated media (images from generate_image, video from generate_video)
  // shouldn't hide behind the collapsed step list — surface it in a
  // visible strip above the disclosure. The step breakdown stays collapsed.
  // Audio plays inside the step list, so it joins the strip only while that
  // list is hidden; promoting it in both places would play it twice.
  const mediaActivities = activities.filter(
    (t) =>
      t.projectId &&
      ((t.images && t.images.length > 0) ||
        (t.videos && t.videos.length > 0) ||
        (!showSteps && t.audios && t.audios.length > 0)),
  );
  // Rich inline cards (craftbook start / step advance) get the same
  // promotion as generated media: visible above the collapsed step list,
  // suppressed inside it so the plain row still counts in "N steps" and
  // keeps the args/result provenance.
  const cardActivities = activities.filter((t) => t.card && !hiddenCards?.has(t.card));
  const failures = unresolvedToolFailures(tools).slice(-VISIBLE_TOOL_FAILURES);
  return (
    <>
      {cardActivities.map((t, i) =>
        t.card ? (
          <div className="msg-tool-card-promoted" key={`card-${t.name}-${i}`}>
            <ToolCraftbookCard
              card={t.card}
              onFocusTask={onFocusTask}
              debugMode={debugMode}
              {...(onOpenReference ? { onOpenReference } : {})}
            />
          </div>
        ) : null,
      )}
      {mediaActivities.map((t, i) => (
        <div className="msg-tool-media" key={`media-${t.name}-${i}`}>
          {t.videos && t.videos.length > 0 && t.projectId ? (
            <ToolVideoRow projectId={t.projectId} videos={t.videos} />
          ) : t.images && t.images.length > 0 && t.projectId ? (
            <ToolImageRow projectId={t.projectId} images={t.images} />
          ) : null}
          {!showSteps && t.audios && t.audios.length > 0 && t.projectId && (
            <ToolAudioRow projectId={t.projectId} audios={t.audios} />
          )}
        </div>
      ))}
      {failures.map((f, i) => (
        <div className="msg-tool-failure" key={`fail-${f.name}-${i}`}>
          <span className="msg-tool-failure-icon" aria-hidden="true">
            ✗
          </span>
          <span className="msg-tool-failure-body">
            <span className="msg-tool-failure-tool">{toolDisplayName(f.name)}</span>
            {plainFailures && isMachinePayload(f.reason)
              ? "didn't finish. The steps have the full response."
              : f.reason}
          </span>
        </div>
      ))}
      {showSteps && (
        <details className="msg-tool-history">
          <summary>
            <span className="msg-tool-history-count">
              {tools.length} {tools.length === 1 ? 'step' : 'steps'}
            </span>
            <span className="msg-tool-history-total muted">
              · {formatDurationShort(total)} total
            </span>
            {failed > 0 && <span className="msg-tool-history-failed">· {failed} failed</span>}
          </summary>
          <ToolActivityList
            tools={activities}
            suppressMedia
            suppressCards
            onOpenReference={onOpenReference}
          />
        </details>
      )}
    </>
  );
}

/**
 * Collapsible "Thinking" disclosure for the chain-of-thought captured
 * from `<think>` / `<reasoning>` tags by the local providers. Default
 * collapsed — the visible reply is the headline; this is here for
 * users who want to re-read the deliberation that led to the answer
 * (e.g. small-model debugging, "why did Ada decide to do X?"). Plain-
 * text rendering on purpose: the trace often has unbalanced markdown
 * (half-quoted code, dangling lists, partial fences from a turn that
 * got cut short) and we don't want a rendering pass to swallow it.
 */
export function countReasoningWords(reasoning: string): number {
  const trimmed = reasoning.trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
}

/**
 * Splits a persisted reasoning trace at the offsets its tool calls
 * recorded, so the expander can mark where the model stopped
 * deliberating and acted.
 *
 * Offsets index the RAW trace, but the expander renders `trim()`ed
 * text — so every mark shifts left by however much leading whitespace
 * the provider left on the trace. Clamped and sorted because a
 * continuation is a fresh iteration with its own trace: an offset
 * captured against a longer earlier string would otherwise slice
 * backwards.
 */
export function spliceReasoningMarks(
  reasoning: string,
  tools: ReadonlyArray<ChatMessageToolCall> = [],
): Array<{ text: string; mark?: ChatMessageToolCall }> {
  const trimmed = reasoning.trim();
  const lead = reasoning.length - reasoning.trimStart().length;
  const marks = tools
    .filter((t) => t.afterReasoningChars !== undefined)
    .map((t) => ({
      tool: t,
      at: Math.min(Math.max((t.afterReasoningChars as number) - lead, 0), trimmed.length),
    }))
    .sort((a, b) => a.at - b.at);
  if (marks.length === 0) return [{ text: trimmed }];
  const out: Array<{ text: string; mark?: ChatMessageToolCall }> = [];
  let cursor = 0;
  for (const m of marks) {
    out.push({ text: trimmed.slice(cursor, m.at), mark: m.tool });
    cursor = m.at;
  }
  out.push({ text: trimmed.slice(cursor) });
  return out;
}

/** Compact label for an inline reasoning mark — verb plus target. */
function reasoningMarkLabel(tool: ChatMessageToolCall): string {
  const summary = tool.argsSummary ? toolArgsDisplaySummary(tool.argsSummary.trim()) : undefined;
  if (!summary) return tool.name;
  return `${tool.name} · ${summary.length > 60 ? `${summary.slice(0, 59)}…` : summary}`;
}

function ReasoningExpando({
  reasoning,
  durationMs,
  toolCalls,
}: {
  reasoning: string;
  durationMs?: number;
  toolCalls?: ChatMessageToolCall[];
}) {
  const trimmed = reasoning.trim();
  if (!trimmed) return null;
  const wordCount = countReasoningWords(trimmed);
  const duration =
    durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
      ? formatDurationShort(Math.round(durationMs))
      : null;
  // Marks are inline children of the same `<pre>` rather than separate
  // blocks between several `<pre>`s: the trace's whitespace and wrapping
  // context has to survive the splice, and the plain-text rendering is
  // deliberate (see above).
  const parts = spliceReasoningMarks(reasoning, toolCalls);
  return (
    <details className="msg-reasoning">
      <summary>
        <span className="msg-reasoning-label">Thinking</span>
        <span className="msg-reasoning-meta">
          · {wordCount} {wordCount === 1 ? 'word' : 'words'}
          {duration ? ` · ${duration}` : ''}
        </span>
      </summary>
      <pre className="msg-reasoning-body">
        {parts.map((part, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: slices are positional by construction
          <Fragment key={i}>
            {part.text}
            {part.mark ? (
              <span
                className={`msg-reasoning-mark${part.mark.success ? '' : ' failed'}`}
                title={
                  part.mark.success
                    ? `${part.mark.name} ran here`
                    : `${part.mark.name} failed here: ${part.mark.errorMessage ?? 'unknown error'}`
                }
              >
                {reasoningMarkLabel(part.mark)}
              </span>
            ) : null}
          </Fragment>
        ))}
      </pre>
    </details>
  );
}

/**
 * Live counterpart to {@link ReasoningExpando}: renders the think phase
 * as it streams (ds4's `reasoning_content` channel), always-open and
 * dimmed, in wire order among the turn's other segments. Replaced by the
 * collapsed expander once the turn commits and the slot is torn down.
 * Plain-text on purpose — same reasoning-as-raw-trace rationale as the
 * expander (a mid-stream trace has unbalanced markdown we don't want a
 * render pass to swallow).
 *
 * `live` marks the trailing block — the one still receiving tokens. Only
 * it auto-scrolls to the tail so the newest reasoning stays in view
 * inside the capped-height body; an earlier block belongs to a finished
 * tool-loop iteration and stays where the reader left it.
 */
function LiveReasoning({ text, live = true }: { text: string; live?: boolean }) {
  const bodyRef = useRef<HTMLPreElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run to autoscroll as reasoning text streams in
  useEffect(() => {
    if (!live) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, live]);
  return (
    <div className="msg-stream-reasoning" aria-label="Thinking" aria-live="polite">
      <span className="msg-stream-reasoning-label">Thinking</span>
      <pre className="msg-stream-reasoning-body" ref={bodyRef}>
        {text}
      </pre>
    </div>
  );
}

/**
 * The live tool-args block's label: "Writing index.html" for a tool that
 * names its target, "Writing file" until that argument arrives, and the
 * slug only for a tool with no curated label — this block is machinery,
 * and an unknown tool's slug is the most useful thing it can say.
 */
function liveToolArgsLabel(args: { name: string; head: string; tail: string }): ToolLabelParts {
  if (args.name.length === 0) return { lead: 'Working' };
  if (!isKnownTool(args.name)) return { lead: 'Calling', target: args.name };
  return toolActivityLabel(args.name, liveToolArgsReader(args.head, args.tail));
}

/**
 * Live view of a structured tool call being generated — the "what are
 * those tokens?" answer for the long silent stretch of a streamed
 * `write_file`, where argument tokens never appear as visible deltas
 * and the only other signal is the climbing wire-pulse counter.
 * Same dimmed-live-block pattern as {@link LiveReasoning}: always
 * open, auto-scrolled to the tail, torn down when the real tool row
 * replaces it. The tail is decoded out of its JSON encoding first
 * (see renderToolArgsFragment) so the user reads the file being
 * written rather than `PASS\\n- Criterion 2: FAIL`. Still plain text,
 * not markdown — a mid-stream fragment is routinely unbalanced.
 */
function LiveToolArgs({
  args,
}: {
  args: { name: string; chars: number; head: string; tail: string };
}) {
  const bodyRef = useRef<HTMLPreElement>(null);
  const body = renderToolArgsFragment(args.tail);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run to autoscroll as args stream in
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [body]);
  const label = liveToolArgsLabel(args);
  return (
    <div className="msg-stream-toolargs" aria-live="polite">
      <span className="msg-stream-toolargs-label">
        {label.lead}
        {label.target && (
          <>
            {' '}
            <code className="msg-stream-toolargs-target">{label.target}</code>
            {label.trail}
          </>
        )}
        <span className="msg-stream-toolargs-count">
          {' '}
          · {COMPACT_TOKEN_FMT.format(args.chars)} chars
        </span>
      </span>
      <pre className="msg-stream-toolargs-body" ref={bodyRef}>
        {body}
      </pre>
    </div>
  );
}

/**
 * Heuristic: pull the function name out of a salvage-failed tool-call
 * body so the empty-bubble summary can show what the model was *trying*
 * to do instead of a generic "no response." Same shapes as
 * `extractWantedToolName` on the service side — kept in lockstep so
 * the UI doesn't have to round-trip through the service to derive
 * a summary it could compute locally.
 */
function extractAttemptedCallName(body: string): string | null {
  const cleaned = body.replace(/<\|"\|>/g, '"').replace(/\*\//g, '"');
  const envelope = cleaned.match(/^\s*(?:call\s*:\s*)?([a-zA-Z_][a-zA-Z0-9_-]*)\s*[({]/);
  if (envelope) return envelope[1]!;
  const jsonName = cleaned.match(/"(?:tool|name|function)"\s*:\s*"([a-zA-Z_][a-zA-Z0-9_]*)"/);
  if (jsonName) return jsonName[1]!;
  return null;
}

/**
 * Build the "model tried to call X but the call shape didn't parse"
 * summary text for an empty assistant bubble whose only signal is a
 * salvage-failed tool-call body. Surfacing the wanted tool name turns
 * "No response" into "Tried to call `start_project` (call shape didn't
 * parse — see attempts above)" — exactly the diagnostic the user needs
 * to decide whether to retry, switch models, or report a salvage gap.
 */
function buildAttemptedCallSummary(
  attempts: ReadonlyArray<{ body: string; reason?: string }>,
): string {
  const names = new Set<string>();
  for (const a of attempts) {
    const n = extractAttemptedCallName(a.body);
    if (n) names.add(n);
  }
  const namesArr = Array.from(names);
  if (namesArr.length === 1) {
    return `Tried to call \`${namesArr[0]}\` ${attempts.length} time${attempts.length === 1 ? '' : 's'} — the call shape didn't parse. See "Attempted call" above for what was emitted.`;
  }
  if (namesArr.length > 1) {
    return `Tried to call ${namesArr.map((n) => `\`${n}\``).join(', ')} but none of the call shapes parsed. See "Attempted calls" above.`;
  }
  return `Model emitted ${attempts.length} tool-call attempt${attempts.length === 1 ? '' : 's'} that the runtime couldn't parse. See "Attempted call${attempts.length === 1 ? '' : 's'}" above for the literal shapes.`;
}

function AttemptedToolCallsExpando({
  attempts,
}: {
  attempts: ReadonlyArray<{ body: string; reason?: string }>;
}) {
  if (attempts.length === 0) return null;
  return (
    <details className="msg-reasoning">
      <summary>
        <span className="msg-reasoning-label">
          Attempted call{attempts.length === 1 ? '' : 's'} ({attempts.length})
        </span>
      </summary>
      <div className="msg-reasoning-body">
        {attempts.map((a, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: bubble-local fixed list
          <div key={i} style={{ marginBottom: '0.75rem' }}>
            {a.reason && (
              <div style={{ fontSize: '0.85em', opacity: 0.75, marginBottom: '0.25rem' }}>
                {a.reason}
              </div>
            )}
            <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{a.body}</pre>
          </div>
        ))}
      </div>
    </details>
  );
}

/**
 * Re-renders the caller every second as long as `startedAt` is set.
 * Returns the integer number of seconds since `startedAt` (or null when
 * not streaming). Uses a single shared interval so adding the counter to
 * a bubble doesn't spin up multiple timers.
 */
export function useElapsedSeconds(
  startedAt: number | null,
  opts?: { stopped?: boolean },
): number | null {
  const [now, setNow] = useState(() => Date.now());
  const stopped = opts?.stopped === true;
  useEffect(() => {
    // A turn that has already failed is not still running. Left ticking,
    // the bubble reads "11:15" and climbing on a turn that died minutes
    // ago — the reader's first question becomes "is it still going?"
    // rather than "what went wrong?".
    if (startedAt === null || stopped) return;
    return onSecondTick(() => setNow(Date.now()));
  }, [startedAt, stopped]);
  if (startedAt === null) return null;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/**
 * One clock for every running counter (the elapsed and waited counters in
 * this file). Each counter used to own an interval,
 * and a streaming bubble's "silent for" counter is keyed on the last activity,
 * so its interval was torn down and rebuilt on every streamed frame. Now a
 * counter joins a set, and every counter on screen ticks in the same frame.
 */
const secondTickListeners = new Set<() => void>();
let secondTickTimer: ReturnType<typeof setInterval> | null = null;

function onSecondTick(listener: () => void): () => void {
  secondTickListeners.add(listener);
  secondTickTimer ??= setInterval(() => {
    for (const tick of secondTickListeners) tick();
  }, 1000);
  return () => {
    secondTickListeners.delete(listener);
    if (secondTickListeners.size === 0 && secondTickTimer !== null) {
      clearInterval(secondTickTimer);
      secondTickTimer = null;
    }
  };
}

/**
 * Human-readable elapsed string for the "still working" banner. Same
 * math as `formatElapsedClock`, but we spell out the units so a user
 * skimming the bubble gets "2 min 15 sec" instead of parsing "2m 15s".
 */
function formatElapsedLong(s: number): string {
  if (s < 60) return `${s} seconds in`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (r === 0) return `${m} min in`;
  return `${m} min ${r} sec in`;
}

/* `thinkingDetail` from the engine parsers comes pre-formatted as e.g.
   "4,096 / 7,880 tokens · 298 tok/s" (MLX prefill) or
   "Processing prompt (15% · 2,048 tokens)" (llama.cpp). Pull the
   total token count out — when an "X / Y tokens" pair is present the
   second number is the prefill target; when only one number is present
   (llama.cpp's single running figure) we fall back to it. The progress
   bar already conveys "how far along"; the chip's job is to anchor
   the magnitude of the prompt being prefilled. */
function extractTotalTokenCount(detail: string | undefined): number | null {
  if (!detail) return null;
  const m = detail.match(/(\d[\d,]*)\s*(?:\/\s*(\d[\d,]*)\s*)?tokens/i);
  if (!m) return null;
  const raw = (m[2] ?? m[1] ?? '').replace(/,/g, '');
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const COMPACT_TOKEN_FMT = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/**
 * Status-line label for an in-flight `gpu_swap` of `image_generation`.
 * Plain "Generating image" before the first sd-server progress line
 * arrives; "Generating image — step 7 / 20" once the engine starts
 * reporting per-step ticks. The label is the load-bearing signal in
 * the bubble's status row, so we keep it short and let the progress
 * bar itself carry the percentage.
 */
function formatImageGenLabel(
  step: number | undefined,
  totalSteps: number | undefined,
  task: SessionGpuTask = 'image_generation',
  detail?: string,
): string {
  // Recognition is a single decode with no per-step ticks, so it never has
  // counters to show — and a fabricated bar would read worse than a spinner.
  if (task === 'image_recognition') {
    return detail?.trim() ? detail.trim() : 'Reading your image';
  }
  const noun = task === 'video_generation' ? 'video' : 'image';
  if (step === undefined || totalSteps === undefined) {
    // No sampling steps yet. Video has long pre-generation phases
    // (provisioning the Python env, loading model weights) that the
    // engine reports as `detail` — surface them as the label so the
    // bubble isn't a silent spinner. Image cold-start is short, so it
    // keeps the generic label.
    if (task === 'video_generation' && detail?.trim()) return detail.trim();
    return `Generating ${noun}`;
  }
  return `Generating ${noun} — step ${step} / ${totalSteps}`;
}

/**
 * Tooltip detail for the gpu-swap progress bar — verbose by design,
 * since this is the place a curious user can confirm the engine is
 * still making progress and roughly how long is left. Includes
 * `Xs / step` and a coarse remaining-time ETA when the engine has
 * reported a per-step duration. Falls back to the raw `gpu_swap`
 * `detail` when no step counters have arrived yet (cold start window
 * before sd-server emits its first sampling line).
 */
function formatImageGenProgressDetail(opts: {
  step: number | undefined;
  totalSteps: number | undefined;
  secondsPerStep: number | undefined;
  fallback: string | undefined;
}): string | undefined {
  const { step, totalSteps, secondsPerStep, fallback } = opts;
  if (step === undefined || totalSteps === undefined) return fallback;
  const parts = [`step ${step} / ${totalSteps}`];
  if (secondsPerStep !== undefined && Number.isFinite(secondsPerStep)) {
    parts.push(`${secondsPerStep.toFixed(1)}s/step`);
    const remaining = Math.max(0, totalSteps - step);
    if (remaining > 0) {
      const eta = remaining * secondsPerStep;
      parts.push(`~${formatEtaSeconds(eta)} left`);
    }
  }
  return parts.join(' · ');
}

function formatEtaSeconds(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  const min = Math.floor(s / 60);
  const sec = Math.round(s - min * 60);
  return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
}

/** Render an Ollama `size_vram` byte count as a friendly GiB string. */
function formatVramSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB VRAM`;
  const mb = bytes / 1024 ** 2;
  return `${Math.round(mb)} MB VRAM`;
}

function parseChatDoc(markdown: string): ReturnType<typeof markdownToChatDoc> | null {
  try {
    const mdDoc = parseMarkdown(prepareChatMarkdown(markdown));
    // Mostly-raw-HTML messages render as source rather than a hollow
    // sanitized page — see raw-html-dump.ts.
    const source = isRawHtmlDump((mdDoc.children ?? []) as unknown as MarkdownWalkNode[], markdown)
      ? parseMarkdown(toHtmlCodeFence(markdown))
      : mdDoc;
    return markdownToChatDoc(source, { articleId: 'gezel-chat' });
  } catch {
    return null;
  }
}

/**
 * Parsed documents for settled text, least recently used last out. A chat
 * that opens again (a project switch and back, a remount) reuses its parses
 * instead of parsing every message on the way in. Streaming text is never
 * kept: each frame's text is new and would only push settled entries out.
 *
 * Bounded by text as well as count: four hundred long replies or pastes,
 * with their parsed trees, held well over a hundred megabytes for the life
 * of the window (docs/footprint.md). A text past the per-entry cap is parsed
 * each time rather than pushing everything else out.
 */
const PARSED_DOC_LIMIT = 400;
const PARSED_DOC_CHAR_BUDGET = 2_000_000;
const PARSED_DOC_MAX_CHARS = 200_000;
const parsedDocs = new Map<string, ReturnType<typeof parseChatDoc>>();
let parsedDocChars = 0;

function cachedChatDoc(markdown: string): ReturnType<typeof parseChatDoc> {
  const hit = parsedDocs.get(markdown);
  if (hit !== undefined || parsedDocs.has(markdown)) {
    parsedDocs.delete(markdown);
    parsedDocs.set(markdown, hit ?? null);
    return hit ?? null;
  }
  const doc = parseChatDoc(markdown);
  if (markdown.length > PARSED_DOC_MAX_CHARS) return doc;
  parsedDocs.set(markdown, doc);
  parsedDocChars += markdown.length;
  while (parsedDocs.size > PARSED_DOC_LIMIT || parsedDocChars > PARSED_DOC_CHAR_BUDGET) {
    const oldest = parsedDocs.keys().next().value!;
    parsedDocs.delete(oldest);
    parsedDocChars -= oldest.length;
  }
  return doc;
}

/** Rendered chat markdown. Memoized: the same text and options draw once. */
export const RenderedMarkdown = memo(RenderedMarkdownView);

function RenderedMarkdownView({
  markdown,
  mediaProvider,
  fontFamily,
  register = 'chat',
  live = false,
}: {
  markdown: string;
  mediaProvider?: MediaProvider | null;
  /** `report` for a document shown outside a bubble: a report, a plan, step instructions. */
  register?: 'chat' | 'report';
  /** Text still streaming in: parsed fresh each time and never cached. */
  live?: boolean;
  /**
   * Per-gezel chat-bubble font (a CSS `font-family` value). Squisq's
   * LinearDocView sets its own `bodyFont` from the theme's typography and
   * applies it inline — overriding anything inherited from `.msg-body`.
   * So to honour the gezel's font we fold it into the theme we hand the
   * view rather than relying on CSS inheritance.
   */
  fontFamily?: string;
}) {
  const doc = useMemo(
    () => (live ? parseChatDoc(markdown) : cachedChatDoc(markdown)),
    [markdown, live],
  );
  // Override the squisq theme's body + title fonts with the gezel's font
  // when one is set. `resolveFontFamily` passes a string family through
  // verbatim, so the GEZEL_CHAT_FONTS family value drops straight in.
  const effective = useEffectiveTheme();
  const theme = useMemo<Theme>(() => {
    const readingTheme =
      register === 'report' ? gezelReportThemeForMode(effective) : gezelChatThemeForMode(effective);
    if (!fontFamily) return readingTheme;
    // GEZEL_CHAT_FONTS families are ready-to-use CSS strings (e.g.
    // `'JetBrains Mono'`). `resolveFontFamily` passes a raw string family
    // through verbatim, which is exactly the CSS we want — but the
    // `FontFamily` type only models the structured `{stackId}` / `{custom}`
    // variants (the `{custom}` path would re-quote our already-quoted name).
    // Cast to keep the simple, correct string path.
    const font = fontFamily as unknown as FontFamily;
    return {
      ...readingTheme,
      typography: { ...readingTheme.typography, bodyFont: font, titleFont: font },
    };
  }, [fontFamily, effective, register]);
  // Theme + font choices live in [chat-theme.ts](./chat-theme.ts) so
  // bubble bodies and the attachment previewer in
  // [ChatReferences.tsx](./ChatReferences.tsx) stay in lockstep.
  //
  // Both modes overlay gezel's reading surface. Its color matches the
  // `--chat-bubble-bg` token used by the outer bubble, so the result appears
  // seamlessly tinted. Night used to skip the overlay, which left the
  // theme's walnut on code blocks and its tan on muted text.
  const surface = gezelReadingSurfaceForMode(effective);
  if (!doc) return <>{markdown}</>;
  // Chat history uses Squisq's thumbnail image mode so a pasted screenshot
  // doesn't steamroll the bubble — the user can click to open full-size
  // if needed (future follow-up).
  //
  // A reply renders in Squisq's document register, whose sizes are em-based
  // and follow the bubble's own text. The page register sizes in rem: a
  // heading in a reply came out near 32px over 15px prose, and a numbered
  // list as "01 / 02" numerals. The report register keeps the page it had.
  const view = (
    <LinearDocView
      doc={doc}
      theme={theme}
      surface={surface}
      thinMargins
      showCover={false}
      imageDisplayMode="thumbnail"
      {...(register === 'chat' ? { variant: 'document' as const } : {})}
    />
  );
  if (!mediaProvider) return view;
  // The view's image layer reads from `MediaContext` to resolve
  // `<img src="images/abc.png">` into blob URLs via our auth'd client.
  return <MediaContext.Provider value={mediaProvider}>{view}</MediaContext.Provider>;
}
