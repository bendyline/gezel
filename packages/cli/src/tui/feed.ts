import type {
  ChatEventEnvelope,
  ChatSession,
  GezelSummary,
  TerminalMessage,
} from '@bendyline/gezel';
import {
  compactionMarkerNotice,
  contextLoopHaltNotice,
  isContextMaintenanceNotice,
} from '@bendyline/gezel';
import {
  type WriteStreamState,
  appendWriteArgumentChunk,
  createWriteStreamState,
  isStreamedWriteTool,
} from './write-stream.js';

/**
 * A single rendered line in the live chat feed. `assistant` rows stay
 * `open` while their turn streams, so successive `delta` events append to
 * the same row instead of spawning new ones.
 */
export interface FeedRow {
  key: string;
  sessionId: string;
  gezelId: string;
  kind:
    | 'user'
    | 'pending'
    | 'assistant'
    | 'thinking'
    | 'write'
    | 'tool'
    | 'note'
    | 'error'
    | 'shell';
  text: string;
  open: boolean;
  /** Incremental decoder state retained only while a write payload streams. */
  writeStream?: WriteStreamState;
  /** Structured actor metadata for client-side task-summary name rendering. */
  taskEvent?: {
    kind: string;
    gezelId?: string;
  };
}

const MAX_ROWS = 200;
export const MAX_FEED_ROW_CHARS = 8_000;

/** Keep one extra character so the renderer can distinguish capped state. */
function capFeedText(text: string): string {
  return text.length > MAX_FEED_ROW_CHARS ? text.slice(0, MAX_FEED_ROW_CHARS + 1) : text;
}

function appendFeedText(current: string, chunk: string): string {
  if (current.length > MAX_FEED_ROW_CHARS || chunk.length === 0) return current;
  const remaining = MAX_FEED_ROW_CHARS + 1 - current.length;
  return current + chunk.slice(0, remaining);
}

/** A runtime notice as a feed line: plain for context maintenance, flagged otherwise. */
function warningRowText(message: string): string {
  return `${isContextMaintenanceNotice(message) ? '·' : '⚠'} ${message}`;
}

let counter = 0;
function nextKey(): string {
  counter += 1;
  return `r${counter}`;
}

/**
 * Fold one chat-event envelope into the feed. Pure: returns a new array.
 * Deltas coalesce into the session's open assistant row; `complete` closes
 * it with the final text; `done`/`error` close any stragglers.
 */
export function reduceFeed(
  rows: FeedRow[],
  env: ChatEventEnvelope,
  opts: { showThinking?: boolean; showWrites?: boolean } = {},
): FeedRow[] {
  const { sessionId, gezelId, event } = env;
  const cap = (next: FeedRow[]): FeedRow[] =>
    next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;

  switch (event.type) {
    case 'user_message_pending': {
      const key = `startup-${sessionId}`;
      const pending: FeedRow = {
        key,
        sessionId,
        gezelId,
        kind: 'pending',
        text: capFeedText(event.preview),
        open: false,
      };
      const idx = rows.findIndex((row) => row.key === key);
      if (idx === -1) return cap([...rows, pending]);
      const next = rows.slice();
      next[idx] = pending;
      return next;
    }

    case 'user_message':
      return cap([
        ...withoutStartupPending(rows, sessionId),
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'user',
          text: capFeedText(event.message.content),
          open: false,
        },
      ]);

    case 'queue_enqueued': {
      const key = `queue-${event.queueId}`;
      const pending: FeedRow = {
        key,
        sessionId,
        gezelId,
        kind: 'pending',
        text: capFeedText(event.preview),
        open: false,
      };
      const idx = rows.findIndex((row) => row.key === key);
      if (idx === -1) return cap([...rows, pending]);
      const next = rows.slice();
      next[idx] = pending;
      return next;
    }

    case 'queue_removed':
      return rows.filter((row) => row.key !== `queue-${event.queueId}`);

    case 'reasoning_delta': {
      const settled = closeWriteRows(rows, sessionId);
      if (opts.showThinking === false) return settled;
      const idx = findOpenRow(settled, sessionId, 'thinking');
      const open = idx === -1 ? undefined : settled[idx];
      if (!open) {
        return cap([
          ...settled,
          {
            key: nextKey(),
            sessionId,
            gezelId,
            kind: 'thinking',
            text: capFeedText(event.content),
            open: true,
          },
        ]);
      }
      const next = settled.slice();
      const text = appendFeedText(open.text, event.content);
      if (text === open.text) return settled;
      next[idx] = { ...open, text };
      return next;
    }

    case 'delta': {
      const settled = closeWriteRows(closeOpenRows(rows, sessionId, 'thinking'), sessionId);
      const idx = findOpenAssistant(settled, sessionId);
      const open = idx === -1 ? undefined : settled[idx];
      if (!open) {
        return cap([
          ...settled,
          {
            key: nextKey(),
            sessionId,
            gezelId,
            kind: 'assistant',
            text: capFeedText(event.content),
            open: true,
          },
        ]);
      }
      const next = settled.slice();
      const text = appendFeedText(open.text, event.content);
      if (text === open.text) return settled;
      next[idx] = { ...open, text };
      return next;
    }

    case 'warning':
      // Runtime notices about this turn: what the model was shown after a
      // compaction, or something that went wrong. The terminal dropped them
      // all, so a thread could be compacted with nothing on screen to say so.
      return cap([
        ...rows,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'note',
          text: capFeedText(warningRowText(event.message)),
          open: false,
        },
      ]);

    case 'context_compacted':
      // A mid-turn fold announces itself through its own notice above.
      if (event.mode === 'mid-turn') return rows;
      return cap([
        ...rows,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'note',
          text: `· ${compactionMarkerNotice({
            removedCount: event.removedCount,
            ...(event.compactionCount !== undefined
              ? { compactionCount: event.compactionCount }
              : {}),
          })}`,
          open: false,
        },
      ]);

    case 'context_warning':
      return cap([
        ...rows,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'note',
          text: '⚠ Automatic compaction could not reduce this thread. A fresh thread will think more clearly.',
          open: false,
        },
      ]);

    case 'complete': {
      const settled = closeWriteRows(closeOpenRows(rows, sessionId, 'thinking'), sessionId);
      const idx = findOpenAssistant(settled, sessionId);
      const open = idx === -1 ? undefined : settled[idx];
      if (event.message.synthetic === 'context-loop-halt') {
        // The runtime stopped the turn; the gezel did not say this.
        const halted = open ? settled.filter((_, at) => at !== idx) : settled;
        return cap([
          ...halted,
          {
            key: nextKey(),
            sessionId,
            gezelId,
            kind: 'note',
            text: `⚠ Turn stopped. ${contextLoopHaltNotice(event.message.content)}`,
            open: false,
          },
        ]);
      }
      const text = capFeedText(event.message.content);
      if (!open) {
        return cap([
          ...settled,
          { key: nextKey(), sessionId, gezelId, kind: 'assistant', text, open: false },
        ]);
      }
      const next = settled.slice();
      next[idx] = { ...open, text: text || open.text, open: false };
      return next;
    }

    case 'tool': {
      const settled = closeWriteRows(closeOpenRows(rows, sessionId, 'thinking'), sessionId);
      return cap([
        ...settled,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'tool',
          text: toolLabel(event),
          open: false,
        },
      ]);
    }

    case 'tool_args_delta': {
      const settled = closeOpenRows(rows, sessionId, 'thinking');
      if (opts.showWrites !== true) {
        return closeWriteRows(settled, sessionId);
      }
      return appendWriteStream(settled, sessionId, gezelId, event.name, event.content);
    }

    case 'awaiting_gezel':
      return cap([
        ...rows,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'note',
          text: `⏳ waiting for ${event.targetGezelName || 'someone on the crew'}…`,
          open: false,
        },
      ]);

    case 'task_event':
      return cap([
        ...rows,
        {
          key: nextKey(),
          sessionId: 'local',
          gezelId: '',
          kind: 'note',
          text: capFeedText(`task · ${event.summary}`),
          open: false,
          taskEvent: {
            kind: event.kind,
            ...(event.gezelId ? { gezelId: event.gezelId } : {}),
          },
        },
      ]);

    case 'error': {
      const settled = withoutStartupPending(
        closeWriteRows(closeOpenRows(rows, sessionId, 'thinking'), sessionId),
        sessionId,
      );
      return cap([
        ...settled,
        {
          key: nextKey(),
          sessionId,
          gezelId,
          kind: 'error',
          text: capFeedText(event.error),
          open: false,
        },
      ]);
    }

    case 'done': {
      const settled = withoutStartupPending(closeWriteRows(rows, sessionId), sessionId);
      return settled.map((r) => (r.sessionId === sessionId && r.open ? { ...r, open: false } : r));
    }

    default:
      return rows;
  }
}

/**
 * Turn a persisted session into the same compact rows used by the live feed.
 * This is what makes `/thread` a real context switch rather than merely
 * redirecting the next send to an invisible transcript.
 */
export function sessionToFeedRows(
  session: Pick<ChatSession, 'id' | 'gezelId' | 'messages' | 'lastTurnError'>,
  opts: { showThinking?: boolean } = {},
): FeedRow[] {
  const rows: FeedRow[] = [];
  for (const message of session.messages) {
    if (message.hidden) continue;
    if (message.role === 'assistant') {
      if (opts.showThinking !== false && message.reasoning?.trim()) {
        rows.push({
          key: nextKey(),
          sessionId: session.id,
          gezelId: message.from?.gezelId ?? session.gezelId,
          kind: 'thinking',
          text: capFeedText(message.reasoning),
          open: false,
        });
      }
      for (const tool of message.toolCalls ?? []) {
        rows.push({
          key: nextKey(),
          sessionId: session.id,
          gezelId: session.gezelId,
          kind: 'tool',
          text: toolRowText(tool),
          open: false,
        });
      }
    }
    // Runtime markers are not something the gezel said: one line each, with
    // a compaction's summary left behind its marker as it is in the app.
    const marker =
      message.synthetic === 'compaction-summary'
        ? `· ${compactionMarkerNotice(message.contextCompaction)}`
        : message.synthetic === 'context-loop-halt'
          ? `⚠ Turn stopped. ${contextLoopHaltNotice(message.content)}`
          : null;
    if (marker) {
      rows.push({
        key: nextKey(),
        sessionId: session.id,
        gezelId: session.gezelId,
        kind: 'note',
        text: marker,
        open: false,
      });
      continue;
    }
    if (message.content.trim()) {
      rows.push({
        key: nextKey(),
        sessionId: session.id,
        gezelId: message.from?.gezelId ?? session.gezelId,
        kind:
          message.role === 'user' && !message.from
            ? 'user'
            : message.from
              ? 'assistant'
              : message.role,
        text: capFeedText(message.content),
        open: false,
      });
    }
    for (const warning of message.warnings ?? []) {
      rows.push({
        key: nextKey(),
        sessionId: session.id,
        gezelId: session.gezelId,
        kind: 'note',
        text: capFeedText(warningRowText(warning)),
        open: false,
      });
    }
  }
  if (session.lastTurnError) {
    rows.push({
      key: nextKey(),
      sessionId: session.id,
      gezelId: session.gezelId,
      kind: 'error',
      text: capFeedText(session.lastTurnError),
      open: false,
    });
  }
  return rows.length > MAX_ROWS ? rows.slice(rows.length - MAX_ROWS) : rows;
}

/**
 * Per-session "turn in progress" status, keyed by sessionId. Besides the
 * display label, retain the streamed output volume so the CLI can show the
 * same best-effort live token count as the desktop engine pill. Visible
 * text, private reasoning, and structured tool arguments all count toward
 * the model's eventual completion-token total.
 */
export interface TurnStatus {
  label: string;
  outputChars: number;
  activeToolName: string | null;
}

export type TurnMap = Map<string, TurnStatus>;

export function reduceTurns(turns: TurnMap, env: ChatEventEnvelope): TurnMap {
  const { sessionId, event } = env;
  const prior = turns.get(sessionId);
  const set = (
    label: string,
    outputChars = prior?.outputChars ?? 0,
    activeToolName: string | null = prior?.activeToolName ?? null,
  ): TurnMap => new Map(turns).set(sessionId, { label, outputChars, activeToolName });
  const clear = (): TurnMap => {
    if (!turns.has(sessionId)) return turns;
    const m = new Map(turns);
    m.delete(sessionId);
    return m;
  };
  switch (event.type) {
    case 'user_message_pending':
      return set('preparing chat', 0, null);
    case 'user_message':
      return set('thinking…', 0, null);
    case 'queued':
      return set(event.aheadOf > 0 ? `queued · ${event.aheadOf} ahead` : 'queued');
    case 'intent':
      return set(event.label, undefined, null);
    case 'engine_phase':
      return set(phaseLabel(event, prior?.outputChars ?? 0), undefined, null);
    case 'delta':
    case 'reasoning_delta': {
      const outputChars = (prior?.outputChars ?? 0) + event.content.length;
      return set(generationLabel(outputChars), outputChars, null);
    }
    case 'tool_args_delta': {
      const outputChars = (prior?.outputChars ?? 0) + event.content.length;
      const name = event.name.trim() || prior?.activeToolName || null;
      return set(runningToolLabel(name, outputChars), outputChars, name);
    }
    case 'tool': {
      const name = event.name.trim() || prior?.activeToolName || null;
      return set(runningToolLabel(name, prior?.outputChars ?? 0), undefined, name);
    }
    case 'heartbeat':
      return event.label ? set(heartbeatLabel(event.label), undefined, null) : turns;
    case 'awaiting_gezel':
      return set(`waiting for ${event.targetGezelName || 'a reply'}`, undefined, null);
    case 'error':
    case 'done':
      return clear();
    default:
      return turns;
  }
}

function withoutStartupPending(rows: FeedRow[], sessionId: string): FeedRow[] {
  const key = `startup-${sessionId}`;
  return rows.some((row) => row.key === key) ? rows.filter((row) => row.key !== key) : rows;
}

function phaseLabel(
  event: Extract<ChatEventEnvelope['event'], { type: 'engine_phase' }>,
  outputChars: number,
): string {
  const pct = event.progress !== undefined ? ` ${Math.round(event.progress * 100)}%` : '';
  switch (event.phase) {
    case 'starting':
      return 'starting engine';
    case 'loading_model':
      return `loading model${pct}`;
    case 'prefill':
      return `reading prompt${pct}`;
    case 'generating':
      return generationLabel(outputChars);
    default:
      return 'ready';
  }
}

/**
 * Mid-stream providers do not expose tokenizer boundaries consistently, so
 * use the same 4 chars/token estimate as the desktop engine pill and mark it
 * explicitly as approximate. Exact usage still lands in `turn_stats` at the
 * end of the turn; this label is intentionally about live progress.
 */
function generationLabel(outputChars: number): string {
  if (!Number.isFinite(outputChars) || outputChars <= 0) return 'generating';
  const tokens = Math.max(1, Math.round(outputChars / 4));
  return `generating · ~${tokens.toLocaleString('en-US')} ${tokens === 1 ? 'token' : 'tokens'}`;
}

function runningToolLabel(name: string | null, outputChars = 0): string {
  const base = name ? `running tool · ${name}` : 'running tool';
  if (!isStreamedWriteTool(name) || outputChars <= 0) return base;
  const tokens = Math.max(1, Math.round(outputChars / 4));
  return `${base} · ~${tokens.toLocaleString('en-US')} ${tokens === 1 ? 'token' : 'tokens'}`;
}

/**
 * CLI-backed providers publish tool starts as a heartbeat whose label is the
 * humanized tool name. Preserve ordinary lifecycle labels, but make a bare
 * tool name read as activity instead of an unexplained noun in the pill.
 */
function heartbeatLabel(label: string): string {
  const trimmed = label.trim();
  if (
    /^(thinking|reasoning|streaming|preparing|working)(?:\b|$)/i.test(trimmed) ||
    /^(running|updating|searching|awaiting|using)(?:\b|$)/i.test(trimmed)
  ) {
    return trimmed;
  }
  return runningToolLabel(trimmed || null);
}

/** Append a local system/tool/error note (not tied to a chat session). */
export function appendNote(
  rows: FeedRow[],
  text: string,
  kind: FeedRow['kind'] = 'note',
): FeedRow[] {
  const next = [
    ...rows,
    {
      key: nextKey(),
      sessionId: 'local',
      gezelId: '',
      kind,
      text: capFeedText(text),
      open: false,
    },
  ];
  return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
}

/**
 * Close out a terminal run when its final `message` arrives. Marks the
 * streamed row done and appends an exit/duration footer. If no chunks ever
 * streamed (an instant command), renders the canonical output now.
 */
export function finalizeShellRun(
  rows: FeedRow[],
  runId: string,
  message: TerminalMessage,
): FeedRow[] {
  const key = `term-${runId}`;
  const footer = shellFooter(message);
  const idx = rows.findIndex((r) => r.key === key);
  if (idx === -1) {
    const text = (message.content ?? '').replace(/\s+$/, '');
    const next = [
      ...rows,
      {
        key,
        sessionId: `term-${runId}`,
        gezelId: '',
        kind: 'shell' as const,
        text: capFeedText(text ? `${text}${footer}` : footer.trimStart()),
        open: false,
      },
    ];
    return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
  }
  const row = rows[idx];
  if (!row) return rows;
  const next = rows.slice();
  next[idx] = {
    ...row,
    open: false,
    text: capFeedText(`${row.text.replace(/\s+$/, '')}${footer}`),
  };
  return next;
}

function shellFooter(message: TerminalMessage): string {
  if (message.errorMessage) return `\n[error: ${message.errorMessage}]`;
  const dur = message.durationMs != null ? ` · ${(message.durationMs / 1000).toFixed(1)}s` : '';
  if (message.exitCode == null) return `\n[done${dur}]`;
  return `\n[exit ${message.exitCode}${dur}]`;
}

/** Accumulate a terminal run's output chunks into a single growing row. */
export function appendShellChunk(rows: FeedRow[], runId: string, chunk: string): FeedRow[] {
  const key = `term-${runId}`;
  const idx = rows.findIndex((r) => r.key === key);
  if (idx === -1) {
    const next = [
      ...rows,
      {
        key,
        sessionId: `term-${runId}`,
        gezelId: '',
        kind: 'shell' as const,
        text: capFeedText(chunk),
        open: true,
      },
    ];
    return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
  }
  const row = rows[idx];
  if (!row) return rows;
  const text = appendFeedText(row.text, chunk);
  if (text === row.text) return rows;
  const next = rows.slice();
  next[idx] = { ...row, text };
  return next;
}

function findOpenAssistant(rows: FeedRow[], sessionId: string): number {
  return findOpenRow(rows, sessionId, 'assistant');
}

function findOpenRow(rows: FeedRow[], sessionId: string, kind: FeedRow['kind']): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r && r.sessionId === sessionId && r.kind === kind && r.open) return i;
  }
  return -1;
}

function closeOpenRows(rows: FeedRow[], sessionId: string, kind: FeedRow['kind']): FeedRow[] {
  let changed = false;
  const next = rows.map((row) => {
    if (row.sessionId !== sessionId || row.kind !== kind || !row.open) return row;
    changed = true;
    return { ...row, open: false };
  });
  return changed ? next : rows;
}

function appendWriteStream(
  rows: FeedRow[],
  sessionId: string,
  gezelId: string,
  eventToolName: string,
  chunk: string,
): FeedRow[] {
  let idx = findOpenRow(rows, sessionId, 'write');
  let open = idx === -1 ? undefined : rows[idx];
  const toolName = eventToolName.trim() || open?.writeStream?.toolName || '';
  if (!isStreamedWriteTool(toolName)) return closeWriteRows(rows, sessionId);

  let currentRows = rows;
  if (open?.writeStream?.toolName !== toolName) {
    currentRows = closeWriteRows(rows, sessionId);
    idx = -1;
    open = undefined;
  }

  const decoded = appendWriteArgumentChunk(
    open?.writeStream ?? createWriteStreamState(toolName),
    chunk,
  );
  if (!open) {
    const next = [
      ...currentRows,
      {
        key: nextKey(),
        sessionId,
        gezelId,
        kind: 'write' as const,
        text: capFeedText(decoded.text),
        open: true,
        writeStream: decoded.state,
      },
    ];
    return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
  }

  const next = currentRows.slice();
  next[idx] = {
    ...open,
    text: appendFeedText(open.text, decoded.text),
    writeStream: decoded.state,
  };
  return next;
}

/** Close a live write preview and discard its decoder state. */
function closeWriteRows(rows: FeedRow[], sessionId: string): FeedRow[] {
  let changed = false;
  const next: FeedRow[] = [];
  for (const row of rows) {
    if (row.sessionId !== sessionId || row.kind !== 'write' || !row.writeStream) {
      next.push(row);
      continue;
    }
    changed = true;
    // If the tool ended before the selected payload field appeared, there
    // is no content to show and no useful empty "writing:" row to keep.
    if (!row.text) continue;
    const { writeStream: _writeStream, ...settled } = row;
    next.push({ ...settled, open: false });
  }
  return changed ? next : rows;
}

function toolLabel(event: Extract<ChatEventEnvelope['event'], { type: 'tool' }>): string {
  return toolRowText(event);
}

const MAX_TOOL_DETAIL_CHARS = 160;

/**
 * One feed line per tool call: `🔧 name · detail`. Detail prefers the
 * server-built `argsSummary` (a compact human one-liner — "Read
 * docs/plan.md", `url: "https://…"`) and falls back to the touched
 * `path`; failures append the error so a red-flag run is visible without
 * expanding anything.
 */
function toolRowText(call: {
  name?: string;
  argsSummary?: string;
  path?: string;
  success?: boolean;
  errorMessage?: string;
}): string {
  const name = typeof call.name === 'string' && call.name.length > 0 ? call.name : 'tool';
  const detail = call.argsSummary ?? call.path;
  const flat = detail?.replace(/\s+/g, ' ').trim();
  const clipped =
    flat && flat.length > MAX_TOOL_DETAIL_CHARS
      ? `${flat.slice(0, MAX_TOOL_DETAIL_CHARS - 1)}…`
      : flat;
  const failed =
    call.success === false ? ` · failed${call.errorMessage ? `: ${call.errorMessage}` : ''}` : '';
  return capFeedText(`🔧 ${name}${clipped ? ` · ${clipped}` : ''}${failed}`);
}

/**
 * Display label for a gezel. In boring mode this uses the role-based name
 * only, never the friendly name. While a newly recruited gezel is not yet
 * in the roster snapshot, boring mode uses a neutral placeholder rather
 * than exposing the name-derived raw id.
 */
export function gezelLabel(
  gezelId: string,
  gezels: ReadonlyArray<GezelSummary>,
  boring: boolean,
): string {
  const g = gezels.find((x) => x.id === gezelId);
  if (!g) return boring ? 'Gezel' : gezelId;
  if (boring) return g.roleBasedName ?? g.role ?? g.id;
  return g.role ? `${g.name} · ${g.role}` : g.name;
}
