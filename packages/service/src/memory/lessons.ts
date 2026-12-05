/**
 * Gezel-scope lessons distillation. Alongside the memory compactor's sweep
 * the Scribe reads the gezel-scope notes written since it last read them and
 * rewrites `memories/lessons.md` — a small, curated "lessons from past work"
 * document of transferable preferences and practices. ChatManager injects it
 * into the STABLE system-prompt prefix right after the about.md body, so a
 * dev gezel's accumulated generic knowledge actually reaches every new
 * session. Until a note is distilled, the prompt shows the standing ones
 * beside the lessons (core `selectPendingLessonNotes`).
 *
 * Lessons COMPLEMENT similarity recall, they don't replace it: recall
 * surfaces episodic gezel/project hits matched to the message; lessons are
 * the standing distillate that needs no query to apply.
 */

import {
  type GezelConfig,
  type LessonsWatermark,
  createLogger,
  isUndistilledNote,
  watermarkAfter,
} from '@bendyline/gezel';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import type { CompactOneShot } from './compaction.js';
import { parseMemoryDay } from './daily-markdown.js';
import {
  lessonsWatermark,
  readMemoryMaintenanceState,
  updateMemoryMaintenanceState,
} from './maintenance-state.js';
import type { MemoryManager } from './manager.js';
import type { MemoryEntry } from './vector-index.js';

const log = createLogger('memory');

const DEFAULT_LESSONS_MAX_CHARS = 1500;
/**
 * New notes needed before a distillation runs. Counted, not measured: the
 * 400-character floor this replaced was out of reach of a gezel with two good
 * notes, and the 28-day window it read moved past them before a third came.
 */
export const LESSONS_MIN_NEW_NOTES = 3;
/** Most recent notes first, up to this many characters, on one distillation's input. */
const LESSONS_INPUT_BUDGET = 12_000;

const LESSONS_PROMPT = (maxChars: number) =>
  `You are distilling durable working lessons for an AI agent from its memory notes. Produce the agent's "Lessons from past work" document: transferable preferences and practices that have proven out across projects.

Rules:
- REWRITE the document from scratch, merging the current document with the new notes. Do not append. Drop weak or superseded bullets — this document stays curated, not cumulative.
- Include only transferable knowledge: coding practices, writing and style rules, debugging tactics, communication and review preferences, tooling habits, recurring pitfalls and how to avoid them.
- Keep a standing rule the person stated with its specific detail ("named exports only", "no em dashes"). A vague paraphrase is not followed.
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
 * never refreshed, and one batch longer each day.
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
 * too few new notes to distill, the model found no durable lesson in them,
 * or the one-shot failed.
 */
export type LessonsSkipReason = 'disabled' | 'too-few-notes' | 'no-lessons' | 'failed';

export interface LessonsResult {
  updated: boolean;
  reason?: LessonsSkipReason;
}

export interface LessonsDraftArgs {
  oneShot: CompactOneShot;
  /** The notes to distill, as daily memory files hold them. */
  notes: string;
  /** How many notes `notes` holds; counted from its `## HH:MM` headings when absent. */
  noteCount?: number;
  /** The lessons document as it stands, pinned section included. */
  current?: string;
  maxChars?: number;
  /** Names the job in the queue. */
  label: string;
}

/** Notes in a daily-file-shaped string: its entry headings, else its non-empty lines. */
function countNotes(notes: string): number {
  const entries = parseMemoryDay(notes).length;
  if (entries > 0) return entries;
  return notes.split('\n').filter((line) => line.trim().length > 0).length;
}

/**
 * The lessons document `notes` distill to, with the person's pinned section
 * kept as written, and nothing saved. `reason` says why there is none.
 */
export async function draftLessons(
  args: LessonsDraftArgs,
): Promise<{ content: string; reason?: never } | { content: null; reason: LessonsSkipReason }> {
  const maxChars = args.maxChars ?? DEFAULT_LESSONS_MAX_CHARS;
  if ((args.noteCount ?? countNotes(args.notes)) < LESSONS_MIN_NEW_NOTES) {
    return { content: null, reason: 'too-few-notes' };
  }
  const { pinned, rest: current } = splitPinnedLessons(args.current ?? '');

  let raw: string;
  try {
    raw = (
      await args.oneShot(
        `${LESSONS_PROMPT(maxChars)}${current.trim() || '(empty)'}\n\n${pinned ? `Pinned by the person (kept as written; do not repeat it):\n${pinned}\n\n` : ''}New memory notes since the document was last written:\n${args.notes}`,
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
 * A gezel's notes the distiller has not read, oldest first, within the input
 * budget (the newest win when there are too many). Notes kept on this
 * computer stay out: the Scribe may run on a cloud model.
 */
export function undistilledNotes(
  entries: readonly MemoryEntry[],
  distilled: LessonsWatermark | undefined,
): MemoryEntry[] {
  const fresh = entries
    .filter((entry) => !entry.source?.kept)
    .filter((entry) => isUndistilledNote(entry, distilled))
    .sort((a, b) => b.at.localeCompare(a.at));
  const picked: MemoryEntry[] = [];
  let used = 0;
  for (const entry of fresh) {
    const size = entry.text.length + 40;
    if (used + size > LESSONS_INPUT_BUDGET && picked.length > 0) break;
    picked.push(entry);
    used += size;
  }
  return picked.reverse();
}

function renderNotes(entries: readonly MemoryEntry[]): string {
  return entries
    .map(
      (entry) =>
        `## ${entry.at.slice(11, 16)} [${entry.kind ?? 'fact'}]\n\n${entry.day}: ${entry.text}\n`,
    )
    .join('\n');
}

/**
 * Distill the gezel-scope notes written since the last distillation into
 * lessons.md. Failure-safe: NONE / empty / thrown one-shot leaves the previous
 * document untouched (the write is a single atomic swap). The watermark moves
 * when the notes were read, NONE included, and not when the call failed.
 */
export async function runLessonsDistillation(args: LessonsArgs): Promise<LessonsResult> {
  const { store, memory, oneShot, history, config, gezelId } = args;

  const settings = config.memory?.lessons ?? {};
  if (settings.enabled === false) return { updated: false, reason: 'disabled' };

  const state = await readMemoryMaintenanceState(store, 'gezel', gezelId);
  const previous = lessonsWatermark(state);
  const notes = undistilledNotes(await memory.allEntries('gezel', gezelId), previous);
  const draft = await draftLessons({
    oneShot,
    notes: renderNotes(notes),
    noteCount: notes.length,
    current: await store.readMemoryLessons(gezelId),
    ...(settings.maxChars !== undefined ? { maxChars: settings.maxChars } : {}),
    label: gezelId,
  });
  const next = watermarkAfter(notes, previous);
  if (next && notes.length > 0 && (draft.content !== null || draft.reason === 'no-lessons')) {
    await updateMemoryMaintenanceState(store, 'gezel', gezelId, {
      lessonsDistilledThrough: next.through,
      lessonsDistilledEdge: [...(next.edge ?? [])],
    });
  }
  if (draft.content === null) return { updated: false, reason: draft.reason };

  await store.writeMemoryLessons(gezelId, draft.content);
  const chars = splitPinnedLessons(draft.content).rest.length;
  await history?.log({
    kind: 'memory.lessons-updated',
    gezelId,
    summary: `Distilled lessons.md for ${gezelId} from ${notes.length} new notes (${chars} chars)`,
    details: { gezelId, chars, notes: notes.length },
  });
  log.info(`[lessons] ${gezelId}: lessons.md updated from ${notes.length} notes (${chars} chars)`);
  return { updated: true };
}
