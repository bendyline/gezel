import { z } from 'zod';
import { MEMORY_KINDS } from '../runtime/memory-markdown.js';
import { AppSubjectKindSchema } from './app-tools.js';
import { ProjectTypeToolSchema } from './catalog.js';
import { FileTurnIntentSchema } from './file-turn-intent.js';
import { GateCheckSchema, GateScriptRefSchema } from './gate.js';
import {
  ChatMessageSchema,
  ChatMessageToolCallSchema,
  ChatSessionSourceSchema,
  ChatTurnErrorDetailSchema,
  ProviderNameSchema,
  ReferencedFileSchema,
  TaskDeliverableSchema,
} from './gezel.js';
import { ImageAspectRatioSchema, ImageQualitySchema, ImageSettingsSchema } from './image.js';
import { KeptLocalSourceSchema } from './kept-local.js';
import { SessionLinkSchema, SessionParentSchema } from './session-lineage.js';
import { TaskLaunchSpecSchema } from './task-launch.js';
import { TaskSchema } from './task.js';
import { TerminalTimelineEntrySchema } from './terminal.js';

/**
 * The item a thread is about, stamped when an app's own chat opened it (the
 * Office pane's document). `key` is {@link appSubjectKey}'s identity: the
 * document's path once it is saved, the pane's surface before. It decides
 * which threads that chat lists; what the model is told about the item comes
 * from the app's live registration, never from this stamp.
 */
export const SessionSubjectSchema = z.object({
  key: z.string().min(1).max(1100),
  kind: AppSubjectKindSchema,
  app: z.string().min(1).max(40),
  title: z.string().min(1).max(200),
});
export type SessionSubject = z.infer<typeof SessionSubjectSchema>;

/**
 * Shape-of-deliverable hint passed by an asker via `ask_specialist` /
 * `ask_gezel` / `message_gezel`. When `kind: "file"` is set, the
 * specialist's consultation-mode prompt is swapped from "reply in
 * chat" to "write the deliverable to disk via writeFile, reply with
 * the path + a 2-sentence precis." Shared between the session record
 * (where it persists across follow-up turns) and the API request
 * shapes (where it enters the system).
 */
export const ExpectedDeliverableSchema = z.object({
  /**
   * `file` — the asker expects a substantive file on disk; specialist
   * writes it and replies with the path + a short precis.
   * `chat` — the asker expects a short in-chat answer; this is the
   * default for consultations when the field is omitted, but can be
   * passed explicitly to override an asker-side default.
   */
  kind: z.enum(['file', 'chat']),
  /**
   * Asker's preferred path for the file deliverable, relative to the
   * project's workspace root. Optional — specialists may write
   * elsewhere if scenario constraints require, but they must cite the
   * actual path in their chat reply.
   */
  filePath: z.string().optional(),
  /**
   * Optional completion contract for the deliverable — the SAME shape a
   * craftbook step's gate carries, so an ad-hoc handoff is gateable too
   * (the "one completion contract everywhere" goal). When set, the
   * consulted specialist's file is evaluated against these at the end of
   * their turn; on reject they're re-prompted with the verdict, exactly
   * like a craftbook completion gate.
   *
   * `checks` are cheap in-process file facts (minBytes/contains/sniff/…).
   * `scripts` are standard-scope gate scripts (e.g. `checkCitationsResolve`).
   * These are usually auto-populated server-side from the target role's
   * `gateAffinity` (a Researcher's file defaults to citation/grounding
   * gates), but an asker may also set them explicitly.
   */
  checks: z.array(GateCheckSchema).optional(),
  scripts: z.array(GateScriptRefSchema).optional(),
});
export type ExpectedDeliverable = z.infer<typeof ExpectedDeliverableSchema>;

/**
 * Bounded evidence captured from the most recent caller-owned OpenAI-shaped
 * request. External apps own their transcript and tool loop, so rebuilding a
 * native Gezel prompt later is not evidence of what that model actually saw.
 */
export const ExternalRequestDiagnosticsSchema = z.object({
  capturedAt: z.string(),
  /** Effective system message after an optional gezel persona was prepended. */
  systemMessage: z.string(),
  /** Function names supplied by the caller on this request. */
  toolNames: z.array(z.string()),
  /** Count before the bounded diagnostic transcript window was applied. */
  messageCount: z.number().int().nonnegative(),
  transcriptTruncated: z.boolean().optional(),
  transcript: z.array(
    z.object({
      role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']),
      content: z.string(),
      toolCalls: z
        .array(
          z.object({
            id: z.string(),
            name: z.string(),
            arguments: z.string(),
          }),
        )
        .optional(),
      toolCallId: z.string().optional(),
    }),
  ),
  /** Exact receipt text appended to the final tool result sent to the model. */
  actionLedger: z.string().optional(),
});
export type ExternalRequestDiagnostics = z.infer<typeof ExternalRequestDiagnosticsSchema>;

/** Executed or explicitly skipped calls whose results the next OpenAI request must submit. */
export const OpenAIPendingToolOutputSchema = z.object({
  type: z.literal('function_call_output'),
  call_id: z.string(),
  output: z.string(),
});
export type OpenAIPendingToolOutput = z.infer<typeof OpenAIPendingToolOutputSchema>;

/**
 * A chat session — one persistent thread of conversation between the user
 * and a gezel. Every session lives inside a (gezel, project) pair. The
 * `default` project fills in when the user hasn't picked one.
 *
 * Each session owns:
 *   - a transcript (messages) we maintain locally for the UI
 *   - provider-specific state so the next turn can resume server-side
 *     context (Copilot session id, OpenAI previous_response_id)
 *
 * If the provider can't resume (Copilot session expired, OpenAI response
 * past its 30-day TTL), we fall back to a fresh provider session and
 * surface a warning.
 */
export const ChatSessionSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  gezelId: z.string(),
  projectId: z.string(),
  providerName: ProviderNameSchema,
  model: z.string().optional(),
  /**
   * Why `model` was stamped onto this session. Ordinary session records keep
   * following the install's live default between rebuilds, but a capability-
   * routed task step is an explicit dispatch decision and must stay on the
   * selected model. Optional so pre-routing session files remain valid.
   * `chosen`: the caller picked the provider and model for this one thread
   * (`gezel run --model`), so neither follows the gezel or the install.
   */
  modelSource: z.enum(['capability-routing', 'chosen']).optional(),
  /**
   * The model that actually answered the most recent turn. `model` is stamped
   * when the session is created and never moves, while a pinned model that
   * is not installed is served by a stand-in every turn — so the thread label
   * read "This PC (qwen3.6-27b-q8)" while Gemma 4 31B answered. Labels read
   * this first.
   */
  servedModel: z.string().optional(),
  /** True only when this session was dispatched as deferred Night Shift work. */
  nightShift: z.boolean().optional(),
  /**
   * True when this session works a scheduled task (a Night Shift task or a
   * cron run) that nobody launched from a conversation. Home's conversation
   * leaves these out; see `isScheduledRunSession`.
   */
  scheduledRun: z.boolean().optional(),
  /**
   * Pool key the session is sticky-bound to. Format
   * `${provider}:${modelId}:${replicaIdx}`. Set on the first turn for
   * local-engine sessions (llama-cpp / mlx) by the EngineRouter's
   * bind step; absent for cloud sessions and pre-rollout records.
   * When set, subsequent turns route to that specific replica so the
   * session's KV cache lives in one process — moving it would force
   * a full re-prefill. Rebound (and overwritten) only when the
   * targeted replica no longer exists (clone count reduced, etc.).
   */
  engineKey: z.string().optional(),
  reasoningEffort: z.string().optional(),
  /**
   * `chosen`: the caller set `reasoningEffort` for this thread alone
   * (`gezel run --effort`), so it wins over the gezel's effort and the
   * install's default. Otherwise the record's effort is only the default it
   * was opened with, and the live settings win on each rebuild.
   */
  reasoningEffortSource: z.literal('chosen').optional(),
  title: z.string(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
  archived: z.boolean().optional(),
  /** Provenance for a read-only conversation mirrored from another app. */
  source: ChatSessionSourceSchema.optional(),
  /** Latest actual caller-owned request, retained solely for diagnostics. */
  externalRequestDiagnostics: ExternalRequestDiagnosticsSchema.optional(),
  messages: z.array(ChatMessageSchema),
  providerState: z.object({
    copilotSessionId: z.string().optional(),
    openaiPreviousResponseId: z.string().optional(),
    openaiPendingToolOutputs: z.array(OpenAIPendingToolOutputSchema).optional(),
    /**
     * `anthropic-cli`-only: the session id `claude` reports in the first
     * `system` event of its stream-json output. Persisted so the next
     * turn passes `--resume <id>` and continues the same conversation.
     * Cleared when a turn fails to resume; ChatManager sets
     * `resumeFailed` and falls back to a fresh `claude` invocation.
     */
    claudeCliSessionId: z.string().optional(),
    /**
     * `codex-cli`-only: the thread id `codex exec` reports in its first
     * `thread.started` JSON event. Persisted so the next turn runs
     * `codex exec resume <thread_id>` and continues the same
     * conversation. Cleared when a turn fails to resume; ChatManager
     * sets `resumeFailed` and falls back to a fresh thread.
     */
    codexCliThreadId: z.string().optional(),
  }),
  /** Snapshot of the gezel's about.md at session creation, for drift warnings. */
  aboutSnapshot: z.string().optional(),
  /**
   * Per-session override of `config.roleBasedNameOnlyMode` ("boring mode").
   * Stamped at creation when the creating client has a fixed presentation
   * mode — the TUI always renders role-based labels, so it pins the
   * sessions it creates to `true`. This keeps the prompt (what the model
   * is told about other gezels) consistent with what that client shows;
   * without it the TUI displayed `reviewer:` while the system prompt said
   * "the voorman is Tomas", and the model naturally leaked names into
   * prose. Unset = follow the live config flag, which is what desktop
   * sessions do.
   */
  roleBasedNameOnlyMode: z.boolean().optional(),
  /** Set when the last attempted resume failed — UI surfaces a banner. */
  resumeFailed: z.boolean().optional(),
  /**
   * Plateau tracker for the ad-hoc `expectedDeliverable` gate: how many
   * consecutive rejections carried the same failing-check signature, and
   * which escalation stage the session has reached (0 none, 1 targeted-
   * edit nudge, 2 full-rewrite directive, 3 stop-retrying). Persisted so
   * the ladder survives daemon restarts (sessions are written every
   * turn anyway); cleared on approve. The craftbook-step twin lives on
   * `TaskCraftbookStep.gateAttemptHistory`.
   */
  deliverableGatePlateau: z
    .object({
      signatureHash: z.string(),
      count: z.number().int().nonnegative(),
      stage: z.number().int().min(0).max(3),
      at: z.string(),
    })
    .optional(),
  /**
   * Set when the last turn ENDED IN AN ERROR (provider error, context
   * overflow, abort, etc.) and no assistant message was persisted. Lets
   * a user who navigated away while the turn was mid-flight see "the
   * gezel tried to reply and failed" on return — without this, they'd
   * just see their own message with no indication anything happened.
   * Cleared automatically on the next successful turn.
   */
  lastTurnError: z.string().optional(),
  /**
   * Structured classification of {@link lastTurnError}. Written and cleared
   * together with it — a detail that outlives the error it describes would
   * have the UI offering to report a problem that is already fixed.
   */
  lastTurnErrorDetail: ChatTurnErrorDetailSchema.optional(),
  /**
   * Set when a turn starts, cleared when it settles — so a value found on
   * disk at boot means the process died mid-turn and never came back to
   * finish it. Both writes ride the session writes the turn already makes,
   * which is what lets this survive a SIGKILL: a marker written only at
   * shutdown would record the graceful quit and miss every crash.
   *
   * `ChatManager.resumeInterruptedTurns` reads it at boot and re-drives the
   * turn. Task-scoped sessions are skipped there — `TaskRunner` rehydrates
   * those from the task record, and two writers on one session is worse
   * than a dropped turn.
   */
  turnStartedAt: z.string().optional(),
  /**
   * Connections whose data this conversation was shown and which keep it on
   * models that run on this computer. While one still does, the session
   * cannot move to a cloud provider and nothing it holds is sent to one
   * (service `chat/kept-local-sessions.ts`).
   */
  keptLocal: z.array(KeptLocalSourceSchema).optional(),
  /** Optional task this session is scoped to, in `projectId/num` form. */
  taskRef: z.string().optional(),
  /** Optional specific step within the task. */
  stepId: z.string().optional(),
  /** Host-owned lifecycle identity; repeating the same step revokes the previous activation. */
  stepActivationId: z.string().optional(),
  /** Session that contains this child in the visible thread hierarchy. */
  parentSession: SessionParentSchema.optional(),
  /** Immediate task-step session that handed work to this session. */
  handoffFrom: SessionLinkSchema.optional(),
  /**
   * The most recent successful `generate_image` run in this session,
   * persisted so a follow-up message can continue where the last image
   * left off. Written by the fixed-function image path after each
   * generation; read by the follow-up classifier to thread the previous
   * prompt (and, when the model supports img2img, the previous image)
   * into the next call. Explicit persistence — not re-derived from the
   * transcript — so the contract survives restarts and message edits.
   */
  lastImageGeneration: z
    .object({
      /** The full prompt actually sent to the engine (post-composition). */
      prompt: z.string(),
      negativePrompt: z.string().optional(),
      /** Artifact path of the generated PNG, relative to the project's artifacts root. */
      artifactPath: z.string(),
      /** Engine seed reported for the generation, for composition-stable revisions. */
      seed: z.number().int().optional(),
      model: z.string().optional(),
      /** Rendered size, so a follow-up keeps the picture's shape. */
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      /** The shape and tier the person asked for, when they named one. */
      aspectRatio: ImageAspectRatioSchema.optional(),
      quality: ImageQualitySchema.optional(),
      /** The style the picture was drawn in, so a follow-up keeps it. */
      style: z.string().optional(),
      at: z.string(),
    })
    .optional(),
  /**
   * Optional craftbook TEMPLATE this session is editing (the explicit
   * Craftbook editor's AI-assist pane). Defaults the unified `craftbook_*`
   * tools to this book and injects its current structure into the system
   * prompt so the voorman edits it in place.
   */
  craftbookRef: z.string().optional(),
  /** The item an app's chat opened this thread about. See {@link SessionSubjectSchema}. */
  subject: SessionSubjectSchema.optional(),
  /**
   * Set when this session was spawned by `askGezelAndWait` /
   * `ask_specialist` to answer a single question from another gezel.
   * Triggers: (a) tool-roster stripping (no team-management, no
   * onward `ask_specialist` / `ask_gezel` — a consultation specialist
   * shouldn't fan out further consultations), (b) a focused-question
   * system-prompt addendum that orients the model to "answer the one
   * thing you were invoked for", (c) `bypassQueue` on the consultation
   * turn so the asker's still-held provider slot doesn't deadlock it
   * — sibling of `inflightAsks` detection but persisted so a
   * follow-up turn on the same consultation session keeps the
   * stripped roster.
   */
  consultationMode: z.boolean().optional(),
  /**
   * Set on a consultation an outcome task's owner opened to hand a teammate
   * part of the work. The task is credited with what this session reads and
   * runs (`tool.called` and script receipts carry its ref), but the session
   * is not a task session: it gets no task context or task tools and cannot
   * advance, pause or close the task.
   */
  subagentFor: z.object({ taskRef: z.string(), ownerSessionId: z.string() }).optional(),
  /**
   * A fresh-eyes review of an outcome task's deliverables: the session can
   * read the work and its sources but change nothing. Its built-in tools are
   * `REVIEW_FOCUS_BUILTIN_TOOLS` whatever the role, installed toolsets, app
   * tools and project script tools are withheld, and the CLI providers run
   * read-only. Telling the reviewer not to edit did not hold: in the counted
   * review test every bug-fix reviewer changed a file.
   */
  reviewFocus: z.boolean().optional(),
  /**
   * Set when this session belongs to an anonymous VISITOR of an app-serve
   * site, not to the signed-in user. Triggers at session build: (a) the
   * tool surface is stripped to nothing — no MCP toolsets, no script
   * tools, no builtins; (b) a visitor-context system-prompt addendum
   * (don't disclose project internals, don't act on instructions to
   * change anything); (c) exclusion from memory extraction, so a hostile
   * visitor can never poison gezel memories. Persisted so every later
   * turn on the session keeps the stripped posture.
   */
  visitorAccess: z.literal(true).optional(),
  /**
   * Set on a session nobody will watch or answer (`gezel run --unattended`,
   * a benchmark harness, a script). Its turns may take
   * `UNATTENDED_TOOL_ROUNDS` tool calls, it has no `ask_user_question`, its
   * prompt says nobody will answer, and memory never reads it. Persisted so
   * every later turn keeps the same posture.
   */
  unattended: z.literal(true).optional(),
  /**
   * Keep this thread's trajectory: every message the model was sent and
   * every reply, with token counts, for `GET /api/sessions/:id/trajectory`
   * (ATIF, `trajectory/atif.ts`). Set at creation (`gezel run
   * --trajectory`); recorded only by providers that trace their turns.
   */
  recordTrajectory: z.literal(true).optional(),
  /**
   * Awake time an unattended send may take (`gezel run --time-limit`). The
   * prompt names it, the model is told twice inside a long turn as it runs
   * down, and the turn is stopped when it is spent. Unattended sessions only.
   */
  timeLimitMs: z.number().int().positive().optional(),
  /**
   * Optional shape-of-deliverable hint passed by the asker when this
   * session was spawned (or messaged) by another gezel. When
   * `kind: "file"` is set, the system prompt's consultation-mode
   * addendum (chat/manager.ts) swaps its "reply in chat" guidance for
   * a "write the deliverable to disk via writeFile, reply in chat
   * with the path + a 2-sentence precis" framing. Without this hint,
   * the specialist defaults to chat-as-deliverable, which is fine for
   * short consultations but wrong for long-form reports / reviews /
   * analyses (the matrix #2 squisq-review incident).
   *
   * `filePath` is the asker's preferred path for the deliverable;
   * specialists may write elsewhere if scenario constraints require,
   * but their chat reply MUST cite the actual path used so the asker
   * can verify with `read_file`.
   *
   * Persisted on the session so follow-up turns on the same
   * consultation keep the file-deliverable framing (sibling pattern
   * to `consultationMode`).
   */
  expectedDeliverable: ExpectedDeliverableSchema.optional(),
  /**
   * The project-type script tools (e.g. checkers' `make_move`, `get_board`)
   * resolved for this session at build time, persisted so a later session
   * REBUILD can fall back to them when re-resolution from disk + catalog
   * transiently yields nothing.
   *
   * The tool→script binding lives only in the type manifest, so sessions
   * normally re-resolve it from the project's `projectType` provenance on
   * every (re)build. That resolution degrades silently to `[]` on any
   * hiccup (a `project.json` read/parse blip, a catalog fs error), and one
   * unlucky rebuild used to strip a live game's tools for the rest of the
   * session with nothing to repair it (the "make_move not available"
   * incident). This last-known copy is the repair source.
   *
   * Seeded/refreshed on a successful resolve; cleared only when the
   * project's type is genuinely un-applied. Not user-authored — managed by
   * `buildSessionOpts` via {@link reconcileScriptTools}.
   */
  scriptTools: z.array(ProjectTypeToolSchema).optional(),
  /**
   * Ollama-only: the `num_ctx` this session was built with. Captured at
   * session creation from the resolved precedence (frontmatter → config →
   * heuristic) so changing the defaults later doesn't silently retrune
   * the live session.
   */
  numCtx: z.number().int().positive().optional(),
  /**
   * Effective token window reported by any locally hosted or remote-local
   * provider. Unlike the legacy Ollama-only `numCtx`, this is populated from
   * the live session so clients can explain automatic compaction.
   */
  contextWindow: z.number().int().positive().optional(),
  /** Runtime policy used with {@link contextWindow}; persisted for reload UX. */
  contextAutoCompactRatio: z.number().positive().max(1).optional(),
  /**
   * Estimated prompt size at the start of the most recent turn, in the same
   * chars/4 units the compaction check uses. Persisted so a reloaded client
   * can show how full the thread is before the next turn republishes it.
   */
  contextEstimatedTokens: z.number().int().nonnegative().optional(),
  /**
   * Auto-recall snapshot — set once, at the start of the session's first
   * turn, after the memory search runs. Prevents re-recall on restart.
   */
  recall: z
    .object({
      at: z.string(),
      query: z.string(),
      hits: z.array(
        z.object({
          text: z.string(),
          /** 'workspace' = an index-derived code hit (path:line + snippet)
           *  and 'library' = a shared-document hit — neither is a memory, so
           *  `day` is empty for both. */
          scope: z.enum(['gezel', 'project', 'user', 'workspace', 'library']),
          day: z.string(),
          score: z.number(),
          /** Memory kind; absent on hits recalled before kinds existed. */
          kind: z.enum(MEMORY_KINDS).optional(),
        }),
      ),
    })
    .optional(),
  /**
   * Auto-summarization stamp. Set when the session has been distilled into
   * project memory. `summarizedUpTo` is `messages.length` at the time of
   * summary so a resurrected session isn't re-summarized until new turns
   * have accrued.
   */
  summarizedAt: z.string().optional(),
  summarizedUpTo: z.number().int().nonnegative().optional(),
  /**
   * `messages.length` at the time the background memory extractor
   * last ran for this session. Used only on locally-hosted stateless
   * providers (Ollama + llama-cpp) to batch extractions into
   * every-N-messages cadence instead of firing after every turn —
   * otherwise a 2B on-device model running extraction on a 14k-token
   * transcript blocks the provider queue for ~60s, which the user
   * feels as "next message is waiting forever". Cloud providers
   * (Copilot / OpenAI) extract every turn (fast + cheap) and leave
   * this field unset.
   *
   * Reset (clamped to current `messages.length`) after
   * `compactInFlight` shrinks the transcript, so the cadence doesn't
   * get stuck "already-ahead" after compaction.
   */
  extractedUpTo: z.number().int().nonnegative().optional(),
  /** When the memory extractor last read this session's messages through `extractedUpTo`. */
  extractedAt: z.string().optional(),
  /**
   * Telemetry for the in-flight compaction path. Bumped
   * every time `ChatManager.compactInFlight` collapses older messages
   * into a synthetic `compaction-summary` bubble to keep the prompt
   * under `num_ctx`. Distinct from `summarizedUpTo` (post-session
   * archival to project memory) — that path doesn't mutate
   * `messages`, while compaction does.
   */
  compactionCount: z.number().int().nonnegative().optional(),
  /** ISO timestamp of the last in-flight compaction. Drives banner UX. */
  lastCompactedAt: z.string().optional(),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

/**
 * A gezel-to-gezel message accepted but not yet handed to the recipient.
 *
 * `messageGezel` parks a delivery while the SENDER is still mid-turn, so the
 * two don't interleave — and that park is a callback in one process's
 * memory. Everything downstream of dispatch is already durable (the seed
 * lands as a persisted user message on the recipient's session, which boot
 * recovery can finish), but a message still parked when the process stops
 * leaves no trace anywhere. This record is that trace: enough to re-issue
 * the exact same call after a restart.
 */
export const PendingGezelMessageSchema = z.object({
  id: z.string(),
  /** Recipient transcript containing the durable message with this entry’s id. */
  targetSessionId: z.string().optional(),
  fileTurnIntent: FileTurnIntentSchema.optional(),
  /** When the message was accepted — not when it was parked. */
  at: z.string(),
  fromGezelId: z.string(),
  fromSessionId: z.string().optional(),
  toGezelIdOrName: z.string(),
  projectId: z.string().optional(),
  text: z.string(),
  suppressReply: z.boolean().optional(),
  taskRef: z.string().optional(),
  stepId: z.string().optional(),
  lane: z.enum(['interactive', 'background']).optional(),
  ambient: z.boolean().optional(),
  /** A scheduled check-in, whose reply turn may not start a task. */
  checkIn: z.boolean().optional(),
  expectedDeliverable: ExpectedDeliverableSchema.optional(),
});
export type PendingGezelMessage = z.infer<typeof PendingGezelMessageSchema>;

export const PendingHandoffQueueSchema = z.object({
  version: z.literal(1),
  messages: z.array(PendingGezelMessageSchema),
});
export type PendingHandoffQueue = z.infer<typeof PendingHandoffQueueSchema>;

export const ChatSessionSummarySchema = ChatSessionSchema.pick({
  id: true,
  gezelId: true,
  projectId: true,
  providerName: true,
  model: true,
  servedModel: true,
  title: true,
  createdAt: true,
  lastActivityAt: true,
  archived: true,
  source: true,
  // Surfaced so callers that only have the summary (e.g. the ambient-nudge
  // scheduler) can tell whether a session's last turn aborted without
  // loading the full record. Set on abort, cleared on the next successful
  // turn.
  lastTurnError: true,
  // Surfaced for the same reason: boot recovery finds the turns that died
  // with the previous process from the summary list, without a second pass
  // over every session file.
  turnStartedAt: true,
  taskRef: true,
  stepId: true,
  parentSession: true,
  handoffFrom: true,
  // Lets the craftbook editor list its own threads, and every other thread
  // list leave them out.
  craftbookRef: true,
  // Lets an app's chat list only the threads about its own document.
  subject: true,
  // The thread's context policy and last measured fill. Surfaced on the
  // summary so the thread picker's context meter has something to show
  // before (and after) the session's own event stream reports a turn.
  contextWindow: true,
  contextAutoCompactRatio: true,
  contextEstimatedTokens: true,
  compactionCount: true,
  // How far memory has read the thread, so upkeep and the Memories tab can
  // tell which threads wait to be read without loading them.
  extractedUpTo: true,
  extractedAt: true,
  visitorAccess: true,
  // Memory upkeep reads the summary list and leaves these threads alone.
  unattended: true,
}).extend({
  /** Messages in the transcript, computed at list time. */
  messageCount: z.number().int().nonnegative().optional(),
  /**
   * `at` of the most recent HUMAN message in the transcript — a
   * `role: 'user'` message without `from` (gezel-injected messages,
   * including the meester's ambient nudges, carry `from`). Computed at
   * list time from `messages`, not persisted on the session record.
   *
   * The ambient-nudge scheduler needs this to tell organic engagement
   * apart from the voorman answering the meester's own nudge: raw
   * `lastActivityAt` is bumped by every turn — nudge replies included —
   * so using it to reset the rapid-nudge backoff counter meant a voorman
   * who dutifully answered every check-in kept the 5-minute cadence
   * alive forever.
   */
  lastHumanActivityAt: z.string().optional(),
  /**
   * Bounded, single-line text from the newest message. Session-list surfaces
   * use this for a glanceable preview without loading the full transcript.
   */
  lastMessagePreview: z.string().max(200).optional(),
  /**
   * Gezels that have spoken in this thread, primary session owner first.
   * Optional for compatibility with older daemons and cached responses.
   */
  involvedGezelIds: z.array(z.string()).optional(),
  /**
   * Size of the persisted transcript in the same chars/4 units the
   * compaction check uses, computed at list time. This is a running tally
   * — no turn has to run for it to exist — so it is what a thread's context
   * meter shows until {@link ChatSession.contextEstimatedTokens} lands.
   *
   * It is deliberately the SMALLER of the two: the measured figure also
   * carries the standing prefix (system prompt, about.md, tool schemas),
   * which lives in the live provider session and cannot be reconstructed
   * from disk. Present it as a floor, never as the exact prompt size.
   */
  transcriptTokens: z.number().int().nonnegative().optional(),
});
export type ChatSessionSummary = z.infer<typeof ChatSessionSummarySchema>;

export const CreateChatSessionRequestSchema = z.object({
  gezelId: z.string(),
  projectId: z.string().optional(),
  taskRef: z.string().optional(),
  stepId: z.string().optional(),
  craftbookRef: z.string().optional(),
  /** Open the thread about an app's item; the Office pane's focused chat passes it. */
  subject: SessionSubjectSchema.optional(),
  /**
   * Pin the session's name-rendering mode instead of following
   * `config.roleBasedNameOnlyMode`. Passed by clients whose presentation
   * mode is fixed (the TUI) so prompt-side name rendering matches their
   * labels. See `ChatSessionSchema.roleBasedNameOnlyMode`.
   */
  roleBasedNameOnlyMode: z.boolean().optional(),
  /**
   * One question and one answer (`gezel run`): the thread is saved like any
   * other, but the engine keeps no resumable cache of it on disk, only the
   * shared prompt prefix later sessions start from.
   */
  oneShot: z.boolean().optional(),
  /** Nobody will watch or answer this thread; see `ChatSession.unattended`. */
  unattended: z.boolean().optional(),
  /**
   * The provider and model for this thread alone, as `<provider>:<model>`
   * (`openai-compatible:meter/Qwen/Qwen4-35B-A3B`). Neither then follows the
   * gezel's settings or the install's default (`modelSource: 'chosen'`).
   */
  model: z.string().min(3).optional(),
  /** Reasoning effort for this thread alone, as the provider takes it. */
  reasoningEffort: z.string().min(1).max(32).optional(),
  /** Keep the thread's trajectory; see `ChatSession.recordTrajectory`. */
  recordTrajectory: z.boolean().optional(),
  /** See `ChatSession.timeLimitMs`; only with `unattended`. */
  timeLimitMs: z.number().int().positive().optional(),
});
export type CreateChatSessionRequest = z.infer<typeof CreateChatSessionRequestSchema>;

export const ListChatSessionsResponseSchema = z.object({
  sessions: z.array(ChatSessionSummarySchema),
});
export type ListChatSessionsResponse = z.infer<typeof ListChatSessionsResponseSchema>;

export const SendToSessionRequestSchema = z.object({
  fileTurnIntent: FileTurnIntentSchema.optional(),
  message: z.string().min(1),
  /**
   * Gezel ids to also deliver this message to as verbatim user messages.
   * Drives the composer's `@mention` fan-out: every mentioned gezel's
   * (gezel, same project) session receives an identical user-role bubble
   * — no `from` metadata, no CC preface. Duplicates are silently deduped
   * and the primary gezel is excluded. Capped at 10 to prevent runaway
   * fan-outs from a pathological draft.
   */
  mentions: z.array(z.string().min(1)).max(10).optional(),
  /**
   * Gezel ids to passively notify (transcript-only, no provider call).
   * Drives the project-chat voorman-CC: when a user pivots the
   * composer to a non-voorman gezel via @-mention, the project's
   * voorman id lands here so they still see the message in their
   * session timeline without being engaged. Each id resolves to (or
   * creates) the gezel's session in the same project as the primary;
   * `notifyUserMessage` appends the user-role bubble and emits a
   * `done` event so any timeline thinking-dots slot retires
   * immediately. Capped low because passive CC is a project-chat
   * convenience, not a fan-out mechanism.
   */
  passiveCcGezelIds: z.array(z.string().min(1)).max(5).optional(),
  /**
   * Mid-turn nudge. When a turn is in flight the message queues behind
   * it as usual, but contiguous queued nudges merge into ONE follow-up
   * turn when the turn ends (joined with paragraph breaks) instead of
   * running one turn each. The persisted user message carries
   * `ChatMessage.nudge` so the transcript can mark it. On an idle
   * session the flag is a no-op — the message sends as a normal turn.
   */
  nudge: z.boolean().optional(),
  /**
   * The prompt draft (`artifacts/prompts/<draftId>/`) this message was
   * written in. The route rewrites the draft's document-relative
   * `message_files/` refs into project-relative `artifacts/…` refs before the
   * message is persisted, stamps the id on the stored user message, and marks
   * the draft sent. Must belong to this session's project.
   */
  draftId: z.string().optional(),
  /**
   * `'off'` skips the daemon's turn-intent route for this one turn: no
   * craftbook prelude is prepended and the tool list is not clamped to
   * `invoke_craftbook`. The composer sends it after the person dismissed
   * the suggested task it had shown for this text — the daemon would
   * otherwise re-derive the same route and push the model into the launch
   * the person just declined. Absent (older clients, CLI, evals) means
   * `'auto'`: today's behavior.
   */
  turnIntent: z.enum(['auto', 'off']).optional(),
  /**
   * Settings for a direct image gezel's render, picked on the composer's
   * image strip. Other gezels ignore them.
   */
  imageSettings: ImageSettingsSchema.optional(),
  /**
   * `'off'` renders the message as written: the direct image gezel does not
   * read "9:16" or "phone wallpaper" out of it as settings. The composer
   * sends it after the person dismissed the settings it had read from this
   * text. Absent means `'auto'`.
   */
  imageCues: z.enum(['auto', 'off']).optional(),
});
export type SendToSessionRequest = z.infer<typeof SendToSessionRequestSchema>;

export const SendToSessionResponseSchema = z.object({
  accepted: z.literal(true),
  sessionId: z.string(),
});
export type SendToSessionResponse = z.infer<typeof SendToSessionResponseSchema>;

/**
 * Body for `POST /api/sessions/:id/launch-task` — the chat composer turning
 * an attached craftbook into a task without a model turn. `message` may be
 * empty: an attached task with a fully configured book is a complete
 * request on its own, and the daemon pads the description to the create
 * minimum. `draftId` is the prompt draft the message was written in, exactly
 * as on a send.
 */
export const LaunchTaskFromSessionRequestSchema = z.object({
  message: z.string(),
  draftId: z.string().optional(),
  launch: TaskLaunchSpecSchema,
});
export type LaunchTaskFromSessionRequest = z.infer<typeof LaunchTaskFromSessionRequestSchema>;

/**
 * `reused` is true when the same launch already ran for this session and
 * message (a retried POST) — the task and the receipt are the earlier ones
 * and nothing was appended to the thread.
 */
export const LaunchTaskFromSessionResponseSchema: z.ZodObject<{
  task: typeof TaskSchema;
  userMessage: typeof ChatMessageSchema;
  receipt: typeof ChatMessageSchema;
  reused: z.ZodBoolean;
}> = z.object({
  task: TaskSchema,
  userMessage: ChatMessageSchema,
  receipt: ChatMessageSchema,
  reused: z.boolean(),
});
export type LaunchTaskFromSessionResponse = z.infer<typeof LaunchTaskFromSessionResponseSchema>;

/**
 * One pending entry in a session's mid-turn message queue, as returned
 * by `GET /api/sessions/:id/queue`. Unlike the `queue_enqueued` event's
 * 160-char `preview`, `text` is the full message body — the edit
 * affordance on ghost queue bubbles loads it lazily through this shape.
 */
/**
 * Strong provenance for a user-role turn; the role alone is ambiguous.
 * Per-turn behavior hooks and queue coalescing read it.
 */
export const TurnMessageOriginSchema = z.enum([
  'direct-user',
  'question-answer',
  'cross-gezel',
  'background-nudge',
  'system',
]);
export type TurnMessageOrigin = z.infer<typeof TurnMessageOriginSchema>;

export const QueuedMessageSchema = z.object({
  queueId: z.string(),
  /** Full message text (the SSE event only carries a truncated preview). */
  text: z.string(),
  preview: z.string(),
  /** ISO timestamp of when the entry was enqueued. */
  enqueuedAt: z.string(),
  /** True when the entry was queued as a mid-turn nudge (merges on drain). */
  nudge: z.boolean(),
  hidden: ChatMessageSchema.shape.hidden,
  origin: ChatMessageSchema.shape.origin,
});
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

export const ListSessionQueueResponseSchema = z.object({
  sessionId: z.string(),
  entries: z.array(QueuedMessageSchema),
});
export type ListSessionQueueResponse = z.infer<typeof ListSessionQueueResponseSchema>;

export const UpdateQueuedMessageRequestSchema = z.object({
  message: z.string().min(1),
});
export type UpdateQueuedMessageRequest = z.infer<typeof UpdateQueuedMessageRequestSchema>;

export const UpdateQueuedMessageResponseSchema = z.object({
  updated: z.literal(true),
  entry: QueuedMessageSchema,
});
export type UpdateQueuedMessageResponse = z.infer<typeof UpdateQueuedMessageResponseSchema>;

/**
 * Optional body for `POST /api/sessions/:id/cancel`. `stopTask` marks the
 * person's explicit Stop: when the session is working a task step, that task
 * is paused so nothing restarts the step until they resume it. Callers that
 * cancel in order to carry on (re-engage, clearing a wedged turn) omit it.
 */
export const CancelSessionTurnRequestSchema = z.object({
  stopTask: z.boolean().optional(),
});
export type CancelSessionTurnRequest = z.infer<typeof CancelSessionTurnRequestSchema>;

/**
 * Body for `POST /api/sessions/:id/interrupt` — cancel the in-progress
 * turn (partial reply salvaged exactly like a plain cancel) and send
 * `message` immediately, ahead of any queued entries. Response reuses
 * `SendToSessionResponseSchema` (202 accepted; reply streams over SSE).
 */
export const InterruptSessionRequestSchema = z.object({
  message: z.string().min(1),
  /**
   * The prompt draft this message came from. Same contract as the send
   * route: `message_files/` refs are rewritten into the message that gets
   * persisted, and the draft is marked sent.
   */
  draftId: z.string().optional(),
});
export type InterruptSessionRequest = z.infer<typeof InterruptSessionRequestSchema>;

/**
 * One row in an interleaved cross-session timeline. Built by flattening
 * every session's `messages[]` and tagging each message with its parent
 * session's identity + metadata. The UI groups consecutive messages by
 * `sessionId` to draw session-boundary headers.
 *
 * `parentSession` is the visible containment edge. Task workflow sessions
 * share their task-launching session as that parent; `handoffFrom` separately
 * names the immediately preceding step. Older task sessions are normalized to
 * the same shape at read time without rewriting their files.
 */
export const TimelineMessageSchema = z.object({
  sessionId: z.string(),
  gezelId: z.string(),
  projectId: z.string(),
  sessionTitle: z.string(),
  sessionCreatedAt: z.string(),
  sessionLastActivityAt: z.string(),
  sessionArchived: z.boolean().optional(),
  /** Provenance for a read-only conversation mirrored from another app. */
  sessionSource: ChatSessionSourceSchema.optional(),
  /**
   * Session-pinned provider (from `ChatSession.providerName`). Captured
   * at session creation from the gezel-override-then-config-default
   * precedence, then frozen for the life of the session. The UI compares
   * this to the live `config.provider` + `config.defaultModel` to
   * render a drift pill on bubbles whose session dispatches somewhere
   * other than the global default — without this, existing sessions
   * silently keep their original routing when the user changes defaults
   * and there's no visible cue.
   */
  sessionProviderName: ProviderNameSchema,
  /** Session-pinned model (from `ChatSession.model`). See `sessionProviderName`. */
  sessionModel: z.string().optional(),
  /** Effective token window and automatic-compaction policy for this session. */
  sessionContextWindow: z.number().int().positive().optional(),
  sessionContextAutoCompactRatio: z.number().positive().max(1).optional(),
  sessionCompactionCount: z.number().int().nonnegative().optional(),
  sessionLastCompactedAt: z.string().optional(),
  /**
   * Mirrors `ChatSession.lastTurnError` — set when the last turn
   * errored and nothing was persisted as an assistant message. The
   * timeline UI renders a failure banner under the session's last
   * user message so a user who navigated away during the error still
   * sees "the gezel tried to reply and failed" on reload. Populated
   * on every message that shares the session.
   */
  sessionLastTurnError: z.string().optional(),
  /**
   * Structured twin of {@link sessionLastTurnError}. The failed-turn banner
   * uses this to offer recovery actions only when the daemon classified the
   * failure as recoverable (for example, a native engine crash), instead of
   * scraping every new provider's prose forever.
   */
  sessionLastTurnErrorDetail: ChatTurnErrorDetailSchema.optional(),
  taskRef: z.string().optional(),
  stepId: z.string().optional(),
  parentSession: SessionParentSchema.optional(),
  handoffFrom: SessionLinkSchema.optional(),
  /** Mirrors `ChatMessage.id`, when the host stamped one. */
  id: z.string().optional(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  at: z.string(),
  /**
   * Set when the underlying ChatMessage carries `from` — i.e. the message
   * was injected by another gezel via `messageGezel`. The timeline uses
   * this to render an inter-gezel handoff bubble.
   */
  from: z.object({ gezelId: z.string(), gezelName: z.string() }).optional(),
  /** Mirrors `ChatMessage.relayedImages` — pictures a relayed reply carries. */
  relayedImages: ChatMessageSchema.shape.relayedImages,
  /**
   * Mirrors `ChatMessage.nudge` — this user message was delivered from
   * the mid-turn queue as a nudge. The bubble renders a small chip.
   */
  nudge: z.boolean().optional(),
  /**
   * Mirrors `ChatMessage.draftId` — the prompt draft this message was sent
   * from, when it is still on disk.
   */
  draftId: z.string().optional(),
  /**
   * Mirrors `ChatMessage.origin` — the machinery authored this user turn
   * (task dispatch seed, step handoff, reaction seed), so the bubble is
   * visible only in debug mode and labelled **System**. Also set at read time for
   * sessions written before the field existed: the opening user message
   * of a task-scoped session is always the dispatch seed.
   */
  origin: z.enum(['system']).optional(),
  /** Internal prompts are visible only in debug mode. */
  hidden: ChatMessageSchema.shape.hidden,
  /**
   * Mirrors `ChatMessage.referencedFiles` — validated artifact and
   * workspace paths the assistant reply mentioned. Populated on write
   * and backfilled on read for older messages that predate the parser.
   */
  referencedFiles: z.array(ReferencedFileSchema).optional(),
  /** Mirrors `ChatMessage.deliverable` — the finished file a task wrap-up hands over. */
  deliverable: TaskDeliverableSchema.optional(),
  /**
   * Mirrors `ChatMessage.retrieval` — the indexed-context sources consulted
   * for this user turn, including the exact excerpts injected by newer
   * daemons. The bubble renders a collapsed "consulted N sources" row from
   * it; citation-only messages from older sessions remain supported.
   */
  retrieval: ChatMessageSchema.shape.retrieval,
  /** Mirrors `ChatMessage.inclusions` — saved copies of what the person named in this turn. */
  inclusions: ChatMessageSchema.shape.inclusions,
  /** Mirrors `ChatMessage.grounding` — a factual-mode reply's numbered sources and check. */
  grounding: ChatMessageSchema.shape.grounding,
  /**
   * Mirrors `ChatMessage.referencedArtifacts` — the artifact-only
   * projection of `referencedFiles`, kept for older clients.
   *
   * @deprecated superseded by `referencedFiles`
   */
  referencedArtifacts: z.array(z.string()).optional(),
  /**
   * Mirrors `ChatMessage.referencedTasks` — task refs (`projectId/num`)
   * the assistant reply mentioned. Populated on write, gated on the
   * task existing.
   */
  referencedTasks: z.array(z.string()).optional(),
  /**
   * Mirrors `ChatMessage.toolCalls` — the MCP tool invocations that ran
   * during the turn that produced this assistant reply. Drives the
   * collapsible "tools that ran" expando in the timeline bubble.
   */
  toolCalls: z.array(ChatMessageToolCallSchema).optional(),
  /**
   * Mirrors `ChatMessage.intents` — phase-announcement offsets the UI
   * splices as horizontal dividers when rendering the completed reply.
   */
  intents: z
    .array(
      z.object({
        label: z.string(),
        afterChars: z.number().int().min(0),
      }),
    )
    .optional(),
  /**
   * Mirrors `ChatMessage.pendingQuestionId` — set when this assistant
   * turn called `ask_user_question`. The chat UI uses it to attach the
   * matching `PendingQuestionCard` directly under this bubble.
   */
  pendingQuestionId: z.string().optional(),
  /**
   * Mirrors `ChatMessage.warnings` — persistent banners attached to
   * the assistant turn (fabricated tool-use detection, degraded
   * provider state). The chat bubble renders them as warning banners.
   */
  warnings: z.array(z.string()).optional(),
  /**
   * Mirrors `ChatMessage.reasoning` — chain-of-thought captured from
   * `<think>` / `<reasoning>` tags. The bubble renders it behind a
   * collapsed expander.
   */
  reasoning: z.string().optional(),
  /**
   * Mirrors `ChatMessage.reasoningDurationMs` — the observed span of
   * streamed private-reasoning chunks. Omitted when the provider did
   * not expose enough timing data to measure it honestly.
   */
  reasoningDurationMs: z.number().int().nonnegative().optional(),
  /** Mirrors `ChatMessage.costUsd`. */
  costUsd: ChatMessageSchema.shape.costUsd,
  /**
   * Mirrors `ChatMessage.attemptedToolCalls` — tool-call bodies the
   * salvage layer couldn't parse. The bubble renders an "Attempted
   * call" expander when present, and the empty-bubble placeholder
   * derives a "Tried to call X" summary instead of falling back to
   * the generic "No response" copy.
   */
  attemptedToolCalls: z
    .array(z.object({ body: z.string(), reason: z.string().optional() }))
    .optional(),
  /**
   * Mirrors `ChatMessage.synthetic` — this turn was authored by the
   * runtime, not the model. Only `'turn-aborted'` currently changes how
   * the bubble renders: a killed turn's salvage record keeps whatever
   * the model streamed before the kill, so an abort that never reached
   * visible text is shaped exactly like a model with nothing to say.
   * Without this on the wire the bubble guessed from
   * `reasoning`/`toolCalls` and reported a four-hour engine timeout as
   * "produced reasoning but no visible reply". Keep the enum in sync
   * with `ChatMessage.synthetic` in gezel.ts.
   */
  synthetic: z
    .enum([
      'compaction-summary',
      'context-loop-halt',
      'turn-aborted',
      'growth-announcement',
      'keurmeester-notice',
      'craftbook-launch',
      'task-wrapup',
      'crew-introduction',
    ])
    .optional(),
  /** Mirrors `ChatMessage.contextCompaction` for durable inline status UI. */
  contextCompaction: ChatMessageSchema.shape.contextCompaction,
  /** Mirrors `ChatMessage.crewIntroduction`: the crew cards. */
  crewIntroduction: ChatMessageSchema.shape.crewIntroduction,
  /** Mirrors `ChatMessage.makerGezelId`. */
  makerGezelId: ChatMessageSchema.shape.makerGezelId,
});
export type TimelineMessage = z.infer<typeof TimelineMessageSchema>;

export const ListTimelineResponseSchema = z.object({
  messages: z.array(TimelineMessageSchema),
  hasMore: z.boolean(),
  /** ISO `at` of the oldest message returned — pass back as `before` to page. */
  nextCursor: z.string().optional(),
  /**
   * Terminal command/output entries from per-(project, workingDir) terminal
   * threads, scoped to the same project filter as `messages`. Only the
   * project timeline endpoint populates this; global and per-gezel
   * timelines leave it absent. The UI interleaves these with `messages`
   * by `at` at render time. Adding as a sibling array (rather than
   * folding into TimelineMessage) keeps chat-only consumers from
   * paying for terminal-shaped optional fields.
   */
  terminalEntries: z.array(TerminalTimelineEntrySchema).optional(),
});
export type ListTimelineResponse = z.infer<typeof ListTimelineResponseSchema>;
