/**
 * Gezel-scope lessons distillation. Periodically (alongside the memory
 * compactor's sweep) the Klerk reads a gezel's recent gezel-scope
 * memories and rewrites `memories/lessons.md` — a small, curated
 * "lessons from past work" document of transferable preferences and
 * practices. ChatManager injects it into the STABLE system-prompt
 * prefix right after the about.md body, so a dev gezel's accumulated
 * generic knowledge actually reaches every new session.
 *
 * Lessons COMPLEMENT similarity recall, they don't replace it: recall
 * surfaces episodic gezel/project hits matched to the first message;
 * lessons are the standing distillate that needs no query to apply.
 */

import { type GezelConfig, createLogger } from '@bendyline/gezel';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import type { CompactOneShot } from './compaction.js';
import { withoutKeptMemories } from './daily-markdown.js';
import type { MemoryManager } from './manager.js';

const log = createLogger('memory');

const DEFAULT_LESSONS_MAX_CHARS = 1500;
const DEFAULT_LESSONS_LOOKBACK_DAYS = 28;
/** Don't distill from a near-empty corpus — the output would be noise. */
const LESSONS_MIN_INPUT_CHARS = 400;

const LESSONS_PROMPT = (maxChars: number, lookbackDays: number) =>
  `You are distilling durable working lessons for an AI agent from its recent memory notes. Produce the agent's "Lessons from past work" document: transferable preferences and practices that have proven out across projects.

Rules:
- REWRITE the document from scratch, merging the current document with the new notes. Do not append. Drop weak or superseded bullets — this document stays curated, not cumulative.
- Include only transferable knowledge: coding practices, debugging tactics, communication and review preferences, tooling habits, recurring pitfalls and how to avoid them.
- FORBIDDEN: project-specific facts (file paths, repository or project names, task or ticket references), completion status ("X is finished", "Y is deployed"), one-off events, anything meaningful only inside a single project.
- Format: markdown bullets, optionally grouped under at most 3 short headings. No preamble, no closing remarks.
- HARD LIMIT: ${maxChars} characters. Fewer, stronger bullets beat many weak ones.
- If there are no durable lessons yet, respond with exactly: NONE.

Current document:
`;

/**
 * The heading distilled lessons are written under when the document also has
 * a pinned section. The pinned section runs to the next `## ` heading, so
 * without one every distillation's bullets were read as pinned by the next:
 * never refreshed, and one more batch longer each day.
 */
const LEARNED_HEADING = '## Learned';

/** `## Pinned` — the heading of the lessons the person wrote and wants kept as written. */
const PINNED_HEADING_RE = /^##\s+pinned\s*$/i;

/**
 * Split a lessons document into the person's pinned section (its `## Pinned`
 * heading through the next `## ` heading) and everything else. Distillation
 * rewrites only the rest, so a pinned line survives every refresh word for
 * word, whatever the model does.
 */
export function splitPinnedLessons(doc: string): { pinned: string; rest: string } {
  const lines = doc.split('\n');
  const start = lines.findIndex((line) => PINNED_HEADING_RE.test(line.trim()));
  if (start < 0) return { pinned: '', rest: doc };
  let end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  if (end < 0) end = lines.length;
  return {
    pinned: lines.slice(start, end).join('\n').trim(),
    rest: [...lines.slice(0, start), ...lines.slice(end)].join('\n').trim(),
  };
}

export interface LessonsArgs {
  store: Store;
  memory: MemoryManager;
  oneShot: CompactOneShot;
  history?: HistoryManager;
  config: GezelConfig;
  gezelId: string;
}

/**
 * Why a distillation wrote nothing: lessons are switched off, the gezel has
 * too few recent notes to distill, the model found no durable lesson in
 * them, or the one-shot failed.
 */
export type LessonsSkipReason = 'disabled' | 'too-few-notes' | 'no-lessons' | 'failed';

export interface LessonsResult {
  updated: boolean;
  reason?: LessonsSkipReason;
}

export interface LessonsDraftArgs {
  oneShot: CompactOneShot;
  /** The gezel's memory notes, as its daily files hold them. */
  notes: string;
  /** The lessons document as it stands, pinned section included. */
  current?: string;
  maxChars?: number;
  lookbackDays?: number;
  /** Names the job in the queue. */
  label: string;
}

/**
 * The lessons document `notes` distill to, with the person's pinned section
 * kept as written, and nothing saved. `reason` says why there is none.
 */
export async function draftLessons(
  args: LessonsDraftArgs,
): Promise<{ content: string; reason?: never } | { content: null; reason: LessonsSkipReason }> {
  const maxChars = args.maxChars ?? DEFAULT_LESSONS_MAX_CHARS;
  const lookbackDays = args.lookbackDays ?? DEFAULT_LESSONS_LOOKBACK_DAYS;
  if (args.notes.trim().length < LESSONS_MIN_INPUT_CHARS) {
    return { content: null, reason: 'too-few-notes' };
  }
  const { pinned, rest: current } = splitPinnedLessons(args.current ?? '');

  let raw: string;
  try {
    raw = (
      await args.oneShot(
        `${LESSONS_PROMPT(maxChars, lookbackDays)}${current.trim() || '(empty)'}\n\n${pinned ? `Pinned by the person (kept as written; do not repeat it):\n${pinned}\n\n` : ''}Memory notes from the last ${lookbackDays} days:\n${args.notes}`,
        120_000,
        { useKlerk: true, modelNeed: 'light', jobLabel: `lessons · ${args.label}` },
      )
    ).trim();
  } catch (err) {
    log.warn(
      `[lessons] ${args.label} distillation failed:`,
      err instanceof Error ? err.message : err,
    );
    return { content: null, reason: 'failed' };
  }

  if (!raw || raw === 'NONE') return { content: null, reason: 'no-lessons' };

  // Belt-and-braces over the prompt's stated cap: hard-truncate at 1.2×
  // on a line boundary so a runaway reply can't bloat the stable prompt.
  let content = raw;
  const hardCap = Math.floor(maxChars * 1.2);
  if (content.length > hardCap) {
    const cut = content.slice(0, hardCap);
    const lastNewline = cut.lastIndexOf('\n');
    content = lastNewline > 0 ? cut.slice(0, lastNewline) : cut;
  }
  if (!pinned) return { content: `${content}\n` };
  const learned = /^##\s/.test(content) ? content : `${LEARNED_HEADING}\n\n${content}`;
  return { content: `${pinned}\n\n${learned}\n` };
}

/**
 * Distill one gezel's recent gezel-scope memories into lessons.md.
 * Failure-safe: NONE / empty / thrown one-shot leaves the previous
 * document untouched (the write is a single atomic swap).
 */
export async function runLessonsDistillation(args: LessonsArgs): Promise<LessonsResult> {
  const { store, memory, oneShot, history, config, gezelId } = args;

  const settings = config.memory?.lessons ?? {};
  if (settings.enabled === false) return { updated: false, reason: 'disabled' };
  const lookbackDays = settings.lookbackDays ?? DEFAULT_LESSONS_LOOKBACK_DAYS;

  // The Scribe who distills these may run on a cloud model.
  const notes = withoutKeptMemories(await memory.getRecent('gezel', gezelId, lookbackDays));
  const draft = await draftLessons({
    oneShot,
    notes,
    current: await store.readMemoryLessons(gezelId),
    ...(settings.maxChars !== undefined ? { maxChars: settings.maxChars } : {}),
    lookbackDays,
    label: gezelId,
  });
  if (draft.content === null) return { updated: false, reason: draft.reason };

  await store.writeMemoryLessons(gezelId, draft.content);
  const chars = splitPinnedLessons(draft.content).rest.length;
  await history?.log({
    kind: 'memory.lessons-updated',
    gezelId,
    summary: `Distilled lessons.md for ${gezelId} (${chars} chars)`,
    details: { gezelId, chars },
  });
  log.info(`[lessons] ${gezelId}: lessons.md updated (${chars} chars)`);
  return { updated: true };
}
