/**
 * Folding a long turn's own older steps.
 *
 * Every other context layer leaves the turn in progress alone: the earlier-turn
 * fold stops at the request, and in-turn condensation only shortens long tool
 * results the model has already read. A turn of hundreds of short steps grows
 * through neither: a 35B coding agent on Terminal-Bench made 513 shell calls in
 * one unattended request, condensation reclaimed 7,015 characters and then 59,
 * and the turn died at 262,339 of 262,144 tokens (2026-12-08).
 *
 * The fold keeps the request and the newest steps whole, removes the older
 * steps as complete groups (an assistant message and the tool results that
 * answer it), and appends a one-line-per-call record of them to the request, so
 * the role sequence and every `tool_call_id` pairing the chat template checks
 * stay valid. Nothing here calls a model: the turn holds the engine.
 */

import { contextLimitTokens, turnRoomTokens } from '../context-policy.js';
import { type CondensableMessage, condenseTurnToolResults } from './condense-presented-output.js';

/**
 * A chat message in any local loop's own shape. Ollama's native API carries a
 * tool call's arguments as an object and may leave results without a
 * `tool_call_id`; a result then answers its step's calls in order.
 */
export interface FoldableMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ReadonlyArray<{
    id?: string;
    function: { name: string; arguments: string | Readonly<Record<string, unknown>> };
  }>;
  tool_call_id?: string;
}

function argumentsText(args: string | Readonly<Record<string, unknown>>): string {
  return typeof args === 'string' ? args : JSON.stringify(args);
}

/** The newest steps a fold always keeps whole, whatever their size. */
export const FOLD_KEEP_MIN_STEPS = 3;
/** A fold of fewer older steps than this costs a re-prefill for too little. */
export const FOLD_MIN_STEPS = 4;
/** Characters a fold must free, net of its note, to be worth running. */
export const FOLD_MIN_FREED_CHARS = 2_000;

const LINE_PART_CHARS = 140;
const ARG_KEYS = ['command', 'path', 'file_path', 'query', 'url', 'pattern', 'name'] as const;
const CONTENT_KEYS = ['content', 'text', 'patch', 'body'] as const;

export interface TurnStepFoldPlan {
  /** First message removed: the one after the request. */
  from: number;
  /** First message kept: the oldest kept step's assistant message. */
  to: number;
  /** Steps removed. */
  steps: number;
}

/** Characters a message adds to the prompt, as the session estimate counts them. */
export function foldableMessageChars(message: FoldableMessage): number {
  let total = typeof message.content === 'string' ? message.content.length : 0;
  for (const call of message.tool_calls ?? []) {
    total += call.function.name.length + argumentsText(call.function.arguments).length;
  }
  return total;
}

/**
 * Which of the turn's steps to fold, or null when there is nothing worth
 * folding. A step starts at each assistant message after the request; the
 * newest are kept while they fit `keepChars`, and never fewer than
 * {@link FOLD_KEEP_MIN_STEPS}.
 */
export function planTurnStepFold(
  messages: readonly FoldableMessage[],
  turnStart: number,
  keepChars: number,
): TurnStepFoldPlan | null {
  if (messages[turnStart]?.role !== 'user') return null;
  const starts: number[] = [];
  for (let index = turnStart + 1; index < messages.length; index++) {
    if (messages[index]!.role === 'assistant') starts.push(index);
  }
  if (starts.length < FOLD_KEEP_MIN_STEPS + FOLD_MIN_STEPS) return null;

  let kept = 0;
  let keptChars = 0;
  let end = messages.length;
  for (let step = starts.length - 1; step >= 0; step--) {
    const start = starts[step]!;
    let chars = 0;
    for (let index = start; index < end; index++) chars += foldableMessageChars(messages[index]!);
    if (kept >= FOLD_KEEP_MIN_STEPS && keptChars + chars > keepChars) break;
    kept++;
    keptChars += chars;
    end = start;
  }
  const folded = starts.length - kept;
  if (folded < FOLD_MIN_STEPS) return null;
  return { from: turnStart + 1, to: starts[folded]!, steps: folded };
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function clip(text: string, max = LINE_PART_CHARS): string {
  const flat = collapse(text);
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function argSummary(value: string | Readonly<Record<string, unknown>>): string {
  const raw = argumentsText(value);
  let args: unknown = value;
  if (typeof value === 'string') {
    try {
      args = JSON.parse(value);
    } catch {
      return clip(raw);
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return clip(raw);
  const record = args as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ARG_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) parts.push(clip(value));
  }
  for (const key of CONTENT_KEYS) {
    const value = record[key];
    if (typeof value === 'string') parts.push(`(${value.length.toLocaleString('en-US')} chars)`);
  }
  return parts.length > 0 ? parts.join(' ') : clip(JSON.stringify(record));
}

function resultSummary(result: string): string {
  const lines = result
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '(no output)';
  const head = clip(lines[0]!);
  const last = lines.length > 1 ? clip(lines[lines.length - 1]!) : '';
  return last && last !== head ? `${head} … ${last}` : head;
}

/**
 * One line per call in `messages`, oldest first: what was called, and the first
 * and last lines of what came back. The model's own words in a step get a line
 * of their own; reasoning is left out.
 */
export function stepDigestLines(messages: readonly FoldableMessage[]): string[] {
  const results = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'tool' && message.tool_call_id && typeof message.content === 'string') {
      results.set(message.tool_call_id, message.content);
    }
  }
  const lines: string[] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'user' && typeof message.content === 'string' && message.content.trim()) {
      lines.push(`- Note: ${clip(message.content)}`);
      continue;
    }
    if (message.role !== 'assistant') continue;
    if (typeof message.content === 'string' && message.content.trim()) {
      lines.push(`- You said: ${clip(message.content)}`);
    }
    const answers: string[] = [];
    for (let next = index + 1; messages[next]?.role === 'tool'; next++) {
      const content = messages[next]!.content;
      answers.push(typeof content === 'string' ? content : '');
    }
    for (const [position, call] of (message.tool_calls ?? []).entries()) {
      const args = argSummary(call.function.arguments);
      const result = call.id !== undefined ? results.get(call.id) : answers[position];
      if (result === undefined) {
        lines.push(`- ${call.function.name} ${args}`);
        continue;
      }
      const summary = resultSummary(result);
      // A shell result opens by repeating its command; say it once.
      const probe = args.slice(0, 40);
      lines.push(
        probe && summary.includes(probe)
          ? `- ${call.function.name}: ${summary}`
          : `- ${call.function.name} ${args} → ${summary}`,
      );
    }
  }
  return lines;
}

/**
 * The note a fold appends to the request: every folded step's line, or, past
 * `budgetChars`, the first and the most recent with the middle counted.
 */
export function renderStepFoldNote(
  lines: readonly string[],
  foldedSteps: number,
  budgetChars: number,
): string {
  const opening = `[Gezel removed your first ${foldedSteps.toLocaleString('en-US')} steps on this request to fit the model context. What they did, oldest first (the files and folders they changed still hold the results, so check them rather than redo the work):`;
  const closing = ']';
  const room = Math.max(0, budgetChars - opening.length - closing.length);
  const whole = lines.join('\n');
  if (whole.length <= room) return `${opening}\n${whole}\n${closing}`;

  const headRoom = Math.floor(room * 0.3);
  const head: string[] = [];
  let used = 0;
  let index = 0;
  for (; index < lines.length; index++) {
    const length = lines[index]!.length + 1;
    if (used + length > headRoom) break;
    head.push(lines[index]!);
    used += length;
  }
  const tail: string[] = [];
  const marker = 80;
  for (let last = lines.length - 1; last >= index; last--) {
    const length = lines[last]!.length + 1;
    if (used + length + marker > room) break;
    tail.unshift(lines[last]!);
    used += length;
  }
  const omitted = lines.length - head.length - tail.length;
  const gap =
    omitted > 0 ? [`- (${omitted.toLocaleString('en-US')} more lines left out here)`] : [];
  return `${opening}\n${[...head, ...gap, ...tail].join('\n')}\n${closing}`;
}

/**
 * Share of the context limit a turn's newest steps may keep whole, and the
 * share the record of the folded ones may take. Together they leave the prompt
 * well under the limit, so one fold buys many steps before the next.
 */
const FOLD_KEEP_SHARE = 0.25;
const FOLD_NOTE_SHARE = 0.08;
const FOLD_NOTE_MIN_CHARS = 1_500;
const FOLD_NOTE_MAX_CHARS = 24_000;

/** A turn's folds so far: the request, its text before the first, one line per folded call. */
export interface TurnStepFoldState {
  request: FoldableMessage;
  original: string;
  lines: string[];
  steps: number;
}

export interface TurnStepFoldResult {
  state: TurnStepFoldState;
  /** Messages removed by this fold. */
  removed: number;
  /** Steps removed by this fold. */
  steps: number;
  /** Characters this fold took out of the prompt, net of its note. */
  freed: number;
  note: string;
  /** True for the turn's first fold. */
  first: boolean;
}

/**
 * Fold the turn's older steps in `messages`, in place: remove them and write
 * their record into the request, replacing any earlier fold's note. `limitChars`
 * is the context limit in characters at the session's measured rate. Null, with
 * `messages` untouched, when there is nothing worth folding or `allow` says no.
 */
export function foldTurnSteps(args: {
  messages: FoldableMessage[];
  turnStart: number;
  previous: TurnStepFoldState | null;
  limitChars: number;
  allow?: () => boolean;
}): TurnStepFoldResult | null {
  const { messages, turnStart, limitChars } = args;
  const request = messages[turnStart];
  if (request?.role !== 'user' || typeof request.content !== 'string') return null;
  const plan = planTurnStepFold(messages, turnStart, Math.floor(limitChars * FOLD_KEEP_SHARE));
  if (!plan) return null;

  const folded = messages.slice(plan.from, plan.to);
  const earlier = args.previous?.request === request ? args.previous : null;
  const original = earlier?.original ?? request.content;
  const lines = [...(earlier?.lines ?? []), ...stepDigestLines(folded)];
  const steps = (earlier?.steps ?? 0) + plan.steps;
  const note = renderStepFoldNote(
    lines,
    steps,
    Math.min(
      FOLD_NOTE_MAX_CHARS,
      Math.max(FOLD_NOTE_MIN_CHARS, Math.floor(limitChars * FOLD_NOTE_SHARE)),
    ),
  );
  const content = `${original}\n\n${note}`;
  const foldedChars = folded.reduce((total, message) => total + foldableMessageChars(message), 0);
  const freed = foldedChars - (content.length - request.content.length);
  if (freed < FOLD_MIN_FREED_CHARS || (args.allow && !args.allow())) return null;

  request.content = content;
  messages.splice(plan.from, plan.to - plan.from);
  return {
    state: { request, original, lines, steps },
    removed: folded.length,
    steps: plan.steps,
    freed,
    note,
    first: !earlier,
  };
}

/**
 * Make room in a long turn for a loop with no engine count to go by and no
 * refusal to react to (MLX, Ollama, a paired server). Once the prompt, at four
 * characters a token, is within a turn's room of the shared limit, the long
 * results the model has read are shortened, oldest first; when that is not
 * enough, `fold` runs with the limit in characters. Both happen before the next
 * step is sent.
 */
export function makeRoomInLongTurn<M extends CondensableMessage>(args: {
  messages: M[];
  turnStart: number;
  numCtx: number;
  estimatePromptChars: () => number;
  /** True for a tool result already sent to the model. */
  presented: (message: M) => boolean;
  previousFold: TurnStepFoldState | null;
  fold: (limitChars: number) => TurnStepFoldResult | null;
}): { reclaimed: number; shortened: number; fold: TurnStepFoldResult | null } {
  const limitTokens = contextLimitTokens(args.numCtx);
  const roomTokens = limitTokens - turnRoomTokens(args.numCtx);
  const fits = (chars: number) => Math.ceil(chars / 4) < roomTokens;
  const chars = args.estimatePromptChars();
  if (fits(chars)) return { reclaimed: 0, shortened: 0, fold: null };
  const request = args.messages[args.turnStart];
  const previous = args.previousFold;
  // The request's own words pick what a shortened result keeps; a fold note
  // appended to it would only add the tool names.
  const requestText =
    request?.role !== 'user' || typeof request.content !== 'string'
      ? undefined
      : previous && previous.request.content === request.content
        ? previous.original
        : request.content;
  const { reclaimed, shortened } = condenseTurnToolResults({
    messages: args.messages,
    turnStart: args.turnStart,
    presented: args.presented,
    ...(requestText ? { requestText } : {}),
    enough: (freed) => fits(chars - freed),
  });
  const fold = fits(args.estimatePromptChars()) ? null : args.fold(limitTokens * 4);
  return { reclaimed, shortened, fold };
}
