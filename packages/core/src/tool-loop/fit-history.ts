/**
 * Fits a conversation the caller keeps into the window the model runs with.
 *
 * A turn's caller owns its transcript and sends all of it back each time, so
 * a long conversation eventually outgrows the window. Refusing it would make
 * every app write its own trimming; silently dropping the oldest messages
 * each turn would move the start of the prompt every turn and throw away the
 * engine's cached prefix every turn.
 *
 * So the history is left exactly as sent while it fits, and when it does not
 * it is cut well below the limit in one step: old tool results are shortened
 * first (they are the bulk, and the model already used them), then whole
 * exchanges are dropped from the start. The margin means the next several
 * turns reuse one prefix before another cut is needed.
 */

import { condensePresentedToolOutput } from '../local-loop/condense-presented-output.js';
import type { WireTranscriptEntry } from '../local-loop/provider-contract.js';
import { CONTEXT_WORKING_RATIO } from '../local-loop/tool-budget.js';

/** Dense transcript text runs nearer three characters a token than four. */
const CHARS_PER_TOKEN = 3.2;
/** Share of the working window, after the fixed prompt, that history may fill. */
const HISTORY_SHARE = 0.5;
/** How far under its budget a cut history lands. */
const CUT_TARGET = 0.7;
const ENTRY_OVERHEAD_CHARS = 16;
const CONDENSED_RESULT_CHARS = 500;

export interface HistoryRoom {
  /** The model's window on this machine, in tokens. */
  contextWindow: number;
  /** Characters the turn sends whatever the history: instructions, tools, the message. */
  fixedChars: number;
}

export interface HistoryFit {
  entries: WireTranscriptEntry[];
  /** Entries sent on unchanged or shortened. */
  kept: number;
  /** Entries dropped from the start of the conversation. */
  trimmed: number;
  /** Tool results shortened in place. */
  condensed: number;
}

function entryChars(entry: WireTranscriptEntry): number {
  let chars = entry.content.length + ENTRY_OVERHEAD_CHARS;
  if ('toolCalls' in entry) {
    for (const call of entry.toolCalls) chars += call.name.length + call.arguments.length + 24;
  }
  return chars;
}

function totalChars(entries: readonly WireTranscriptEntry[]): number {
  let chars = 0;
  for (const entry of entries) chars += entryChars(entry);
  return chars;
}

/** Characters of history a turn has room for. */
export function historyBudgetChars(room: HistoryRoom): number {
  const working = Math.floor(room.contextWindow * CONTEXT_WORKING_RATIO) * CHARS_PER_TOKEN;
  return Math.max(0, Math.floor((working - room.fixedChars) * HISTORY_SHARE));
}

/**
 * Where each exchange starts: a user entry and everything up to the next
 * one. Dropping whole exchanges keeps every tool result beside the call that
 * asked for it, which chat templates require.
 */
function exchangeStarts(entries: readonly WireTranscriptEntry[]): number[] {
  const starts: number[] = [];
  entries.forEach((entry, index) => {
    if (entry.role === 'user' || index === 0) starts.push(index);
  });
  return starts;
}

export function fitWireHistory(
  history: readonly WireTranscriptEntry[],
  room: HistoryRoom,
): HistoryFit {
  const budget = historyBudgetChars(room);
  let chars = totalChars(history);
  if (chars <= budget) {
    return { entries: [...history], kept: history.length, trimmed: 0, condensed: 0 };
  }
  const target = Math.floor(budget * CUT_TARGET);
  const entries = history.map((entry) => ({ ...entry }));
  const starts = exchangeStarts(entries);
  const latestStart = starts[starts.length - 1] ?? entries.length;

  for (let index = 0; index < latestStart && chars > target; index++) {
    const entry = entries[index]!;
    if (entry.role !== 'tool' || entry.content.length <= CONDENSED_RESULT_CHARS) continue;
    const shorter = condensePresentedToolOutput(entry.content, CONDENSED_RESULT_CHARS);
    chars -= entry.content.length - shorter.length;
    entry.content = shorter;
  }

  let from = 0;
  for (let next = 1; next < starts.length && chars > target; next++) {
    const end = starts[next]!;
    chars -= totalChars(entries.slice(from, end));
    from = end;
  }
  // Even the latest exchange alone is too large. It still goes: the session
  // shortens results during the turn and reports an overflow it cannot fix,
  // which says more than an empty history would.
  const kept = entries.slice(from);
  return {
    entries: kept,
    kept: kept.length,
    trimmed: from,
    condensed: kept.filter((entry, index) => entry.content !== history[from + index]!.content)
      .length,
  };
}
