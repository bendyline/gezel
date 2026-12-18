import {
  type ChatMessage,
  type ChatMessageToolCall,
  type ChatSession,
  UNMEASURED_CHARS_PER_TOKEN,
  contextLimitTokens,
  createLogger,
  isLocalProvider,
  modelContextMessages,
  modelContextStart,
  nowIso,
  turnStartCompactRatio,
  usesLocalTurnLoop,
} from '@bendyline/gezel';
import type { LLMSession, ProviderName } from '@bendyline/gezel-inference/internal/providers/types';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import type { ChatEventBus } from './events.js';

const log = createLogger('context-compaction');

/** The most recent messages a summary leaves verbatim, at most. */
const COMPACTION_KEEP_TAIL = 6;
/**
 * The fewest: the latest exchange and the message that follows it. Before a
 * turn that last message is the one about to be answered, so two would keep
 * a reply without the question it answered.
 */
const COMPACTION_MIN_TAIL = 3;
/**
 * How much of the window the verbatim tail may take, in the chars/4 units
 * the pressure check counts in. Six messages was a count with no size: on a
 * 32K window, three pasted notes and their replies were a third of the
 * window on their own, so the summary freed too little and the thread
 * compacted again on almost every turn. `GEZEL_COMPACTION_TAIL_SHARE=0` keeps
 * the plain count, for comparing the two.
 */
const DEFAULT_COMPACTION_TAIL_SHARE = 0.2;

function compactionTailShare(): number {
  const raw = process.env.GEZEL_COMPACTION_TAIL_SHARE;
  if (raw === undefined || raw.trim() === '') return DEFAULT_COMPACTION_TAIL_SHARE;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
    ? parsed
    : DEFAULT_COMPACTION_TAIL_SHARE;
}

/**
 * How many of the newest messages a summary leaves verbatim: up to
 * {@link COMPACTION_KEEP_TAIL}, fewer when they are large, never fewer than
 * the latest exchange.
 */
export function compactionTailCount(
  messages: readonly Pick<ChatMessage, 'content' | 'toolCalls'>[],
  contextWindow: number,
): number {
  const share = compactionTailShare();
  if (!(contextWindow > 0) || share <= 0) return COMPACTION_KEEP_TAIL;
  const budgetChars = contextWindow * share * 4;
  let kept = 0;
  let chars = 0;
  for (let index = messages.length - 1; index >= 0 && kept < COMPACTION_KEEP_TAIL; index--) {
    const message = messages[index]!;
    chars += message.content.length;
    for (const call of message.toolCalls ?? []) chars += (call.resultText ?? '').length;
    if (kept >= COMPACTION_MIN_TAIL && chars > budgetChars) break;
    kept++;
  }
  return Math.max(COMPACTION_MIN_TAIL, kept);
}

/** What the summarizer is given when no context window is known. */
const DEFAULT_SUMMARY_INPUT_CHARS = 20_000;
const MIN_SUMMARY_INPUT_CHARS = 8_000;
/**
 * The summary runs on the session's own model with nothing cached, so its
 * whole input is prefilled from zero while the person waits. A quarter of the
 * window covers the conversation text of a thread at the compaction threshold
 * (the rest of that fill is the standing prefix and tool output, which are
 * not summarized); the ceiling bounds the wait on a very large window.
 */
const SUMMARY_INPUT_WINDOW_SHARE = 0.25;
const MAX_SUMMARY_INPUT_CHARS = 80_000;
/** Dense-leaning chars per token, as in the tool budget. */
const SUMMARY_CHARS_PER_TOKEN = 3.2;

/**
 * A 60 s deadline was enough to read 20,000 characters only on a fast engine:
 * at 80 tokens per second of prefill, the input alone takes longer. Budget
 * the read at a slow engine's pace on top of a minute for the writing.
 */
const SUMMARY_BASE_TIMEOUT_MS = 60_000;
const SUMMARY_TIMEOUT_MS_PER_INPUT_TOKEN = 30;
const MAX_SUMMARY_TIMEOUT_MS = 5 * 60_000;

const MID_TURN_KEEP_SHARE = 0.25;
const MIN_MID_TURN_KEEP_CHARS = 4_000;
/**
 * Where a mid-turn condensation aims to leave the prompt, as a share of the
 * context limit: far enough under it that the turn does not come straight back.
 */
const MID_TURN_TARGET_SHARE_OF_LIMIT = 0.6;
/** The least a mid-turn condensation must free to be worth one re-prefill. */
const MID_TURN_MIN_FREED_SHARE = 0.05;
const MID_TURN_MIN_FREED_CHARS = 2_000;

/** The most of the summarizer's input the opening request may take. */
const BLOCK_SHARE_OF_BUDGET = 0.3;
const SUMMARY_BLOCK_SHARE_OF_BUDGET = 0.4;
const MIN_BLOCK_CHARS = 1_500;
/** A turn cut below this says too little: older turns are left out before any is. */
const MIN_TURN_SHARE_CHARS = 600;
/** Room the "characters left out" line takes inside a cut turn. */
const CUT_MARKER_CHARS = 50;
const MAX_TOOLS_IN_DIGEST = 12;

const SUMMARY_OPENINGS = [
  '[Earlier in this conversation, summarized to fit the model context:',
  '[Earlier in this conversation, condensed to fit the model context:',
] as const;

const COMPACTION_PROMPT = `You are summarizing the earlier portion of an in-progress conversation between a user and an AI agent. Your output will REPLACE that earlier portion in the agent's context window — the agent must be able to continue correctly using ONLY your summary plus the most recent few turns.

CRITICAL: this conversation is being compacted because the agent ran out of context. Your single most important job is to prevent the agent from re-attempting things that already happened. The agent will read your output and decide what to do next; if the summary doesn't make it crystal clear which directions are exhausted, the agent will loop and re-trigger compaction.

The conversation may open with an "Earlier summary". It stands for everything that happened before the turns shown here, and nothing else records it: carry every decision, constraint, name, and open item from it into your sections unless a later turn changed it.

Use these section headings, in this order, omitting any section that has nothing to put in it:

## Decisions made
- Concrete decisions and the reasoning behind them.

## User intent and constraints
- What the user is trying to accomplish, and any specific constraints / requirements / preferences they've stated. Keep exact names, numbers, and wording the user gave.

## Approaches already tried (do NOT repeat without new information)
- Each thing the agent attempted, with the outcome. Be explicit about *what was tried* and *why it didn't finish the job* — was the result wrong, did a tool fail, did the user redirect, was the answer rejected? If an approach was already tried and abandoned, list it here so the agent doesn't re-launch it.

## Open work
- Outstanding tasks the agent committed to but hasn't completed, with enough detail to resume.
- Open questions awaiting the user.

## Key references
- Names of files, artifacts, tools, gezels, and tasks that were touched. One bullet each.

## Errors and recoveries
- Errors encountered, what triggered them, how they were handled.

Drop conversational filler, pleasantries, and verbatim tool outputs (just note "read X, found Y"). Be concrete and specific — vague summaries cause loops. No preamble; start with the first heading.

Earlier conversation:

`;

export interface CompactSessionNowResult {
  compacted: boolean;
  reason?: 'not-found' | 'busy' | 'too-short' | 'failed' | 'unsupported';
  removedCount?: number;
  compactionCount?: number;
  transcriptTokens?: number;
}

interface CompactionContext {
  contextWindow: number;
  estimatedTokensBefore: number;
  autoCompactRatio: number;
  /**
   * Drop the stored token estimate in the same write as the summary. A
   * second write after it put back a copy read before any message that
   * arrived in between.
   */
  clearEstimate?: boolean;
}

interface OneShotOptions {
  gezelId?: string;
  providerName?: ProviderName;
  model?: string;
  jobLabel?: string;
}

interface ContextCompactorHost {
  store: Pick<Store, 'readConfig' | 'writeSession'>;
  events: Pick<ChatEventBus, 'publish'>;
  getSessionRecord(sessionId: string): Promise<ChatSession | null>;
  getLiveSession(sessionId: string): LLMSession | null | undefined;
  isSessionTurnPending(sessionId: string): boolean;
  resetSession(sessionId: string): Promise<void>;
  oneShotCompletion(prompt: string, timeoutMs: number, opts: OneShotOptions): Promise<string>;
  invalidateSessionCache(sessionId: string): void;
  history?: Pick<HistoryManager, 'log'>;
}

/** A message as either compaction path sees it: saved history, or a live wire transcript. */
export interface CompactionTranscriptMessage {
  role: string;
  content: string;
  synthetic?: ChatMessage['synthetic'];
  toolCalls?: readonly ChatMessageToolCall[];
}

/**
 * True for the text an earlier compaction left behind. A live session's
 * transcript carries no `synthetic` flag, so the wrapper text is the mark.
 */
export function isEarlierCompactionSummary(message: CompactionTranscriptMessage): boolean {
  return (
    message.synthetic === 'compaction-summary' ||
    SUMMARY_OPENINGS.some((opening) => message.content.startsWith(opening))
  );
}

/** Characters of conversation a summary of a thread in this window may read. */
export function compactionSummaryInputChars(contextWindow: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return DEFAULT_SUMMARY_INPUT_CHARS;
  const scaled = Math.floor(contextWindow * SUMMARY_INPUT_WINDOW_SHARE * SUMMARY_CHARS_PER_TOKEN);
  return Math.min(MAX_SUMMARY_INPUT_CHARS, Math.max(MIN_SUMMARY_INPUT_CHARS, scaled));
}

/**
 * Characters of earlier conversation a mid-turn condensation keeps, in the
 * chars/4 units the pressure check counts in: a quarter of the window, so the
 * turn that needed the room actually gets it.
 */
export function midTurnHistoryKeepChars(contextWindow: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return DEFAULT_SUMMARY_INPUT_CHARS;
  return Math.max(MIN_MID_TURN_KEEP_CHARS, Math.floor(contextWindow * MID_TURN_KEEP_SHARE) * 4);
}

/**
 * The earlier turns of a live session, condensed for a turn that needs the
 * room now, or null when condensing would not make any.
 *
 * What is kept is sized from what the turn needs: enough comes out to leave
 * the prompt at about half the window, and never more is kept than
 * {@link midTurnHistoryKeepChars}. A fold that frees almost nothing is
 * declined. It would still cost the engine its cached prefix, and nothing
 * stops it running again on the next turn: a thread at 57% of a 32K window,
 * whose earlier turns fit under the old cap, was "auto-compacted" into a
 * single message of the same size, then compacted again one turn later.
 */
export function condenseEarlierTurns(args: {
  priorMessages: readonly CompactionTranscriptMessage[];
  estimatedTokens: number;
  /** The prompt `estimatedTokens` counts, in characters. */
  promptChars?: number;
  numCtx: number;
  replacedChars?: number;
}): string | null {
  const { priorMessages, estimatedTokens, numCtx, replacedChars } = args;
  let keepChars = midTurnHistoryKeepChars(numCtx);
  if (replacedChars !== undefined && numCtx > 0) {
    // A session that counts in the engine's tokens is not at four characters
    // a token: converting its count back at four misjudged what stays by up
    // to half the prompt and kept the floor when there was room for more.
    const promptChars = args.promptChars ?? estimatedTokens * UNMEASURED_CHARS_PER_TOKEN;
    const charsPerToken = estimatedTokens > 0 ? promptChars / estimatedTokens : 4;
    const staysChars = Math.max(0, promptChars - replacedChars);
    const targetTokens = Math.floor(contextLimitTokens(numCtx) * MID_TURN_TARGET_SHARE_OF_LIMIT);
    const roomChars = targetTokens * charsPerToken - staysChars;
    keepChars = Math.min(keepChars, Math.max(MIN_MID_TURN_KEEP_CHARS, Math.floor(roomChars)));
  }
  const condensed = renderCompactionTranscript(priorMessages, keepChars);
  if (!condensed.trim()) return null;
  if (replacedChars !== undefined) {
    const worthwhileChars = Math.max(
      MID_TURN_MIN_FREED_CHARS,
      Math.floor(numCtx * MID_TURN_MIN_FREED_SHARE) * 4,
    );
    if (replacedChars - condensed.length < worthwhileChars) return null;
  }
  return condensed;
}

/** Deadline for a summary of this many characters. */
export function compactionSummaryTimeoutMs(inputChars: number): number {
  const inputTokens = Math.ceil(Math.max(0, inputChars) / SUMMARY_CHARS_PER_TOKEN);
  return Math.min(
    MAX_SUMMARY_TIMEOUT_MS,
    SUMMARY_BASE_TIMEOUT_MS + inputTokens * SUMMARY_TIMEOUT_MS_PER_INPUT_TOKEN,
  );
}

/**
 * Render the turns a compaction is about to remove, within `budgetChars`.
 *
 * Everything this leaves out is gone for good: the caller replaces the whole
 * range with what is made from this text. So when the range does not fit, what
 * is dropped is the middle, never the two ends that cannot be recovered from
 * anywhere else. An earlier summary is the only record of everything before
 * it, and the opening request is what the rest of the conversation serves.
 * The first cut of this walked newest-first and stopped at the budget, which
 * dropped exactly those two on every second compaction, and handed the
 * summarizer nothing at all when the newest message alone was over budget.
 *
 * Between the ends the budget is shared evenly, not handed out newest-first.
 * Newest-first gave three pasted documents the whole of it, and the one-line
 * decision the person had typed between them never reached the summarizer:
 * a thinking 9B model lost two of four decisions that way at a 95% limit,
 * where more accumulates between summaries (2026-12-02). Long turns are the
 * ones that can spare the room.
 */
export function renderCompactionTranscript(
  messages: readonly CompactionTranscriptMessage[],
  budgetChars: number,
): string {
  const separator = '\n\n';
  const budget = Math.max(MIN_BLOCK_CHARS, Math.floor(budgetChars));
  const whole = messages
    .map((message) => {
      if (isEarlierCompactionSummary(message)) {
        return `Earlier summary: ${summaryBody(message.content)}`;
      }
      const body = message.content.trim();
      const digest = toolDigest(message.toolCalls);
      if (!body && !digest) return '';
      return `${message.role === 'user' ? 'User: ' : 'Gezel: '}${body}${body && digest ? '\n' : ''}${digest}`;
    })
    .filter((text) => text.length > 0)
    .join(separator);
  if (whole.length <= budget) return whole;

  const openingCap = Math.max(MIN_BLOCK_CHARS, Math.floor(budget * BLOCK_SHARE_OF_BUDGET));
  const summaryCap = Math.max(MIN_BLOCK_CHARS, Math.floor(budget * SUMMARY_BLOCK_SHARE_OF_BUDGET));

  const turns: TranscriptTurn[] = [];
  // With an earlier summary in range, the opening request is inside it.
  let openingPinned = messages.some(isEarlierCompactionSummary);
  for (const message of messages) {
    if (isEarlierCompactionSummary(message)) {
      turns.push({
        label: 'Earlier summary: ',
        body: cutMiddle(summaryBody(message.content), summaryCap),
        digest: '',
        pinned: true,
      });
      continue;
    }
    const body = message.content.trim();
    const digest = toolDigest(message.toolCalls);
    if (!body && !digest) continue;
    const opening = !openingPinned && message.role === 'user';
    if (opening) openingPinned = true;
    turns.push({
      label: message.role === 'user' ? 'User: ' : 'Gezel: ',
      body: opening ? cutMiddle(body, openingCap) : body,
      digest,
      pinned: opening,
    });
  }

  // Every turn gets the same share, and one shorter than its share gives the
  // rest back. So the short turns (a decision, an instruction, an answer) are
  // whole and only the long ones (a paste, a dump) are cut. When even that
  // share says too little, the oldest unpinned turns are left out instead.
  const framing = (turn: TranscriptTurn) =>
    turn.label.length + turn.digest.length + (turn.digest ? 1 : 0) + separator.length;
  const dropped = new Set<number>();
  let share = 0;
  for (;;) {
    const kept = turns.filter((_, index) => !dropped.has(index));
    const capacity =
      budget -
      kept.reduce((total, turn) => total + framing(turn) + (turn.pinned ? turn.body.length : 0), 0);
    share = evenShare(
      kept.filter((turn) => !turn.pinned).map((turn) => turn.body.length),
      capacity,
    );
    if (share >= MIN_TURN_SHARE_CHARS) break;
    const oldest = turns.findIndex((turn, index) => !turn.pinned && !dropped.has(index));
    if (oldest < 0) break;
    dropped.add(oldest);
  }

  const parts: string[] = [];
  let skipped = 0;
  const flushSkipped = () => {
    if (skipped === 0) return;
    parts.push(`(… ${skipped} turn${skipped === 1 ? '' : 's'} left out here for length …)`);
    skipped = 0;
  };
  turns.forEach((turn, index) => {
    if (dropped.has(index)) {
      skipped += 1;
      return;
    }
    flushSkipped();
    const body =
      turn.pinned || turn.body.length <= share
        ? turn.body
        : cutMiddle(turn.body, Math.max(0, share - CUT_MARKER_CHARS));
    parts.push(`${turn.label}${body}${body && turn.digest ? '\n' : ''}${turn.digest}`);
  });
  flushSkipped();
  return parts.join(separator);
}

interface TranscriptTurn {
  label: string;
  body: string;
  digest: string;
  /** Kept whatever the budget: an earlier summary, or the opening request. */
  pinned: boolean;
}

/**
 * The most characters any one of `lengths` may take so that all of them fit
 * `capacity` once the longer ones are cut to it; infinite when they fit whole.
 */
function evenShare(lengths: readonly number[], capacity: number): number {
  const ascending = [...lengths].sort((a, b) => a - b);
  let remaining = capacity;
  for (let index = 0; index < ascending.length; index++) {
    const share = remaining / (ascending.length - index);
    if (ascending[index]! > share) return Math.floor(share);
    remaining -= ascending[index]!;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * What a turn did, in one line. The summary is asked for the files and tools
 * that were touched and for what failed; a turn's own text rarely says, and
 * the results themselves are too large to pass along.
 */
function toolDigest(calls: readonly ChatMessageToolCall[] | undefined): string {
  if (!calls || calls.length === 0) return '';
  const shown = calls.slice(0, MAX_TOOLS_IN_DIGEST).map((call) => {
    const target = call.path ?? call.paths?.join(', ') ?? call.argsSummary ?? '';
    const failure = call.success
      ? ''
      : ` (failed${call.errorMessage ? `: ${oneLine(call.errorMessage, 100)}` : ''})`;
    return `${call.name}${target ? ` ${oneLine(target, 80)}` : ''}${failure}`;
  });
  const more =
    calls.length > MAX_TOOLS_IN_DIGEST ? `; and ${calls.length - MAX_TOOLS_IN_DIGEST} more` : '';
  return `[Tools used: ${shown.join('; ')}${more}]`;
}

function oneLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars - 1)}…`;
}

function summaryBody(content: string): string {
  for (const opening of SUMMARY_OPENINGS) {
    if (content.startsWith(opening)) {
      return content
        .slice(opening.length)
        .replace(/\]\s*$/, '')
        .trim();
    }
  }
  return content.trim();
}

function cutMiddle(text: string, capChars: number): string {
  if (text.length <= capChars) return text;
  const omitted = text.length - capChars;
  const head = Math.ceil(capChars * 0.6);
  const tail = capChars - head;
  return `${text.slice(0, head)}\n[… ${omitted.toLocaleString('en-US')} characters left out for length …]\n${tail > 0 ? text.slice(-tail) : ''}`;
}

/**
 * A provider whose prompt is rebuilt from the saved transcript. Only there
 * does rewriting the transcript change what the model reads; elsewhere the
 * provider holds the history, and a rewrite would only delete the person's
 * copy of it.
 */
function promptIsRebuiltFromTranscript(providerName: ProviderName): boolean {
  return (
    usesLocalTurnLoop(providerName) || providerName === 'remote' || providerName === 'anthropic'
  );
}

/**
 * Owns transcript compaction for both the pre-turn pressure path and the
 * context meter's off-turn action. ChatManager supplies session lifecycle
 * callbacks; this module owns the rewrite and its audit/event bookkeeping.
 */
export class ContextCompactor {
  constructor(private readonly host: ContextCompactorHost) {}

  async compactInFlight(
    record: ChatSession,
    context: CompactionContext,
  ): Promise<{ removedCount: number; compactionCount: number; record: ChatSession } | null> {
    // Only what the model is still shown is folded: an earlier summary and
    // the turns since. Everything before it is already behind a boundary.
    const contextStart = modelContextStart(record.messages);
    const inContext = record.messages.slice(contextStart);
    const tailCount = compactionTailCount(inContext, context.contextWindow);
    if (inContext.length <= tailCount + 2) return null;
    const toCompact = inContext.slice(0, inContext.length - tailCount);
    const transcript = renderCompactionTranscript(
      toCompact,
      compactionSummaryInputChars(context.contextWindow),
    );
    if (!transcript.trim()) return null;

    const compactionConfig = await this.host.store.readConfig().catch(() => null);
    const compactionGezelId = compactionConfig?.klerkGezelId ?? record.gezelId;
    let synthesis: string;
    try {
      synthesis = await this.host.oneShotCompletion(
        `${COMPACTION_PROMPT}${transcript}`,
        compactionSummaryTimeoutMs(transcript.length),
        {
          providerName: record.providerName,
          ...(record.model ? { model: record.model } : {}),
          ...(compactionGezelId ? { gezelId: compactionGezelId } : {}),
          jobLabel: `compaction · ${record.id.slice(0, 8)}`,
        },
      );
    } catch (err) {
      log.warn(
        `in-flight compaction failed for session ${record.id.slice(0, 8)}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }

    const trimmed = synthesis.trim();
    if (!trimmed) return null;

    // The summary took up to five minutes, and this thread did not stand
    // still for it: a task wrap-up or a crew introduction is appended to a
    // thread at any time, and one that was closed may have been opened. So
    // the summary goes into the thread as it is NOW, wherever that copy
    // lives. Writing back the list read before the wait deleted whatever had
    // arrived during it. A thread whose summarized turns are no longer where
    // they were (one removed or replaced) keeps its messages and gets no
    // summary.
    const current = (await this.host.getSessionRecord(record.id).catch(() => null)) ?? record;
    const boundaryIndex = contextStart + toCompact.length;
    const lastSummarized = toCompact[toCompact.length - 1]!;
    const atBoundary = current.messages[boundaryIndex - 1];
    if (
      !atBoundary ||
      atBoundary.role !== lastSummarized.role ||
      atBoundary.at !== lastSummarized.at ||
      atBoundary.content !== lastSummarized.content ||
      modelContextStart(current.messages) !== contextStart
    ) {
      log.warn(
        `in-flight compaction dropped for session ${record.id.slice(0, 8)}: the thread changed while it was summarized`,
      );
      return null;
    }
    const compactedAt = nowIso();
    const compactionCount = (current.compactionCount ?? 0) + 1;
    const synthetic: ChatMessage = {
      role: 'assistant',
      content: `[Earlier in this conversation, summarized to fit the model context:\n\n${trimmed}]`,
      at: compactedAt,
      synthetic: 'compaction-summary',
      // The window is a positive integer in the session schema. A marker
      // written without one made the whole session unreadable on the next
      // start, so a thread with no measured window gets the plain marker.
      ...(Number.isInteger(context.contextWindow) && context.contextWindow > 0
        ? {
            contextCompaction: {
              removedCount: toCompact.length,
              contextWindow: context.contextWindow,
              estimatedTokensBefore: context.estimatedTokensBefore,
              compactionCount,
              autoCompactRatio: context.autoCompactRatio,
            },
          }
        : {}),
    };

    // The thread keeps every message. The summary goes in after the turns it
    // stands for, and `modelContextStart` reads it as where the model's view
    // begins, so the person's log and the model's context are one list.
    current.messages = [
      ...current.messages.slice(0, boundaryIndex),
      synthetic,
      ...current.messages.slice(boundaryIndex),
    ];
    current.compactionCount = compactionCount;
    current.lastCompactedAt = compactedAt;
    this.host.invalidateSessionCache(current.id);
    // Both marks count messages already handled; one more now sits below them.
    if (typeof current.summarizedUpTo === 'number' && current.summarizedUpTo > boundaryIndex) {
      current.summarizedUpTo += 1;
    }
    if (typeof current.extractedUpTo === 'number' && current.extractedUpTo > boundaryIndex) {
      current.extractedUpTo += 1;
    }
    if (context.clearEstimate) current.contextEstimatedTokens = undefined;
    await this.host.store.writeSession(current);

    void this.host.history
      ?.log({
        kind: 'chat.compacted',
        projectId: current.projectId,
        gezelId: current.gezelId,
        summary: `Compacted ${toCompact.length} message${toCompact.length === 1 ? '' : 's'} → ${trimmed.length} char synthesis (compaction #${current.compactionCount})`,
        details: {
          sessionId: current.id,
          removedCount: toCompact.length,
          synthesisLength: trimmed.length,
          compactionCount: current.compactionCount,
        },
      })
      .catch((err) => {
        log.warn(
          `history.log for chat.compacted failed: ${err instanceof Error ? err.message : err}`,
        );
      });

    log.info(
      `compacted session ${current.id.slice(0, 8)}: ${toCompact.length} messages → 1 synthesis (${trimmed.length} chars, from ${transcript.length} chars of conversation)`,
    );
    return { removedCount: toCompact.length, compactionCount, record: current };
  }

  async compactSessionNow(sessionId: string): Promise<CompactSessionNowResult> {
    if (this.host.isSessionTurnPending(sessionId)) {
      return { compacted: false, reason: 'busy' };
    }
    const record = await this.host.getSessionRecord(sessionId);
    if (!record) return { compacted: false, reason: 'not-found' };
    const liveSession = this.host.getLiveSession(sessionId);
    const numCtx = liveSession?.numCtx ?? record.contextWindow ?? 0;
    const inContext = modelContextMessages(record.messages);
    if (inContext.length <= compactionTailCount(inContext, numCtx) + 2) {
      return { compacted: false, reason: 'too-short' };
    }
    if (!promptIsRebuiltFromTranscript(record.providerName)) {
      return { compacted: false, reason: 'unsupported' };
    }
    const measuredChars = liveSession?.estimatePromptChars?.call(liveSession);
    const estimatedTokensBefore =
      measuredChars === undefined ? transcriptTokens(record) : Math.ceil(measuredChars / 4);
    const autoCompactRatio = record.contextAutoCompactRatio ?? turnStartCompactRatio(numCtx);
    const compacted = await this.compactInFlight(record, {
      contextWindow: numCtx,
      estimatedTokensBefore,
      autoCompactRatio,
      clearEstimate: true,
    });
    if (!compacted) return { compacted: false, reason: 'failed' };

    // A message sent while the summary was being written has a turn running
    // on the live session: leave it. The thread already holds the summary,
    // and the next rebuild reads from it.
    if (!this.host.isSessionTurnPending(sessionId)) await this.host.resetSession(sessionId);
    // The copy the summary went into, already written: the thread may have
    // been opened, or written to, while it was being summarized. Writing it
    // again here would overwrite anything that arrived since.
    const current = compacted.record;
    this.host.events.publish(
      { sessionId, gezelId: record.gezelId, projectId: record.projectId },
      {
        type: 'context_compacted',
        removedCount: compacted.removedCount,
        model: record.model ?? record.providerName,
        ...(numCtx > 0 ? { numCtx } : {}),
        estimatedTokensBefore,
        autoCompactRatio,
        compactionCount: compacted.compactionCount,
        mode: 'between-turn',
      },
    );
    return {
      compacted: true,
      removedCount: compacted.removedCount,
      compactionCount: compacted.compactionCount,
      transcriptTokens: transcriptTokens(current),
    };
  }
}

/** Transcript-only context floor; the live provider owns the standing prefix. */
function transcriptTokens(record: ChatSession): number {
  let chars = 0;
  for (const message of modelContextMessages(record.messages)) {
    chars += message.content.length;
    for (const call of message.toolCalls ?? []) {
      chars +=
        call.name.length +
        (call.argsFull ?? call.argsSummary ?? '').length +
        (call.resultText ?? '').length;
    }
  }
  return Math.ceil(chars / 4);
}
