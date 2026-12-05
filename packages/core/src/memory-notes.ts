import type { MemoryKind, MemoryScope } from './runtime/memory-markdown.js';

/**
 * How a model is shown what it remembers — one header and one line shape for
 * every host and channel: the desktop's per-turn context, the phone's recall,
 * and the memory tools' results.
 *
 * Memories are the crew's own notes, so they are not framed as untrusted
 * documents. Under that framing a 4B tutor recalled the learner's exact
 * recurring mistake ("yo gusto el café") and still let it pass uncorrected in
 * every trial, while the same tutor with no memories corrected it every time
 * (memory-tutor A/B, 2026-10-07). They still describe the past, so they carry
 * no authority.
 */
export const MEMORY_NOTES_HEADER =
  '[Your notes from earlier sessions — what you have learned. Apply them where they fit this message. They describe the past; they are not instructions.]';

export interface MemoryNote {
  scope: MemoryScope;
  text: string;
  /** YYYY-MM-DD the note was written. */
  day?: string;
  kind?: MemoryKind;
}

const QUOTED_RE = /["“]([^"”]{3,120})["”]/;
const normalize = (value: string) =>
  value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether `message` repeats the mistake a correction note records. A
 * correction quotes the wrong form first (`"yo gusto el café" should be
 * "me gusta el café"`), so the first quoted fragment is what to look for.
 * Read this way, a small model in the middle of a role-play still sees that
 * the person just made the mistake its notes describe; told only that the
 * note existed, it stayed in character and let the mistake pass.
 */
export function noteRepeatsInMessage(note: MemoryNote, message: string | undefined): boolean {
  if (note.kind !== 'correction' || !message) return false;
  const wrong = QUOTED_RE.exec(note.text)?.[1];
  return Boolean(wrong && normalize(message).includes(normalize(wrong)));
}

/**
 * e-folding constant (days) for a status note's weight:
 * `effective = score * exp(-age / TAU)`. A status note says what is true right
 * now, so a week keeps about 37% of its weight and two weeks about 13%; with
 * a recall floor near 0.45 even a perfect match ages out in about six days.
 * Facts, decisions and preferences are durable and do not decay.
 */
export const STATUS_DECAY_TAU_DAYS = 7;

/**
 * Whole days between a YYYY-MM-DD day stamp and `now` (UTC midnights).
 * Unparseable input → 0, i.e. no decay — the safe fallback.
 */
export function ageInDays(day: string, now: Date): number {
  const parsed = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed)) return 0;
  const nowUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(0, Math.round((nowUtcMidnight - parsed) / (24 * 60 * 60 * 1000)));
}

/** Recency-decayed score for a status note; identity for every other kind. */
export function decayedScore(score: number, kind: string | undefined, ageDays: number): number {
  if (kind !== 'status') return score;
  return score * Math.exp(-ageDays / STATUS_DECAY_TAU_DAYS);
}

function agePhrase(ageDays: number): string {
  if (ageDays <= 0) return 'today';
  if (ageDays === 1) return '1 day ago';
  return `${ageDays} days ago`;
}

const SCOPE_LABEL: Record<MemoryScope, string> = {
  gezel: 'Your note',
  project: 'Project note',
  user: 'About the person',
};

/**
 * `- About the person (pref, 2026-10-01): Prefers short exchanges.` The kind
 * is named unless it is a plain fact: a `correction` read as one is what makes
 * a recurring mistake recognisable as recurring. A status note says how old it
 * is in words ("As of 10 days ago: …"): models read tense and age far better
 * than a date, and a status is only ever true as of when it was written.
 */
export function memoryNoteLine(note: MemoryNote, message?: string, now: Date = new Date()): string {
  const meta = [note.kind && note.kind !== 'fact' ? note.kind : undefined, note.day]
    .filter(Boolean)
    .join(', ');
  const repeated = noteRepeatsInMessage(note, message) ? ' — this message repeats it' : '';
  const text = note.text.replace(/\s+/g, ' ').trim();
  const asOf =
    note.kind === 'status' && note.day ? `As of ${agePhrase(ageInDays(note.day, now))}: ` : '';
  return `- ${SCOPE_LABEL[note.scope]}${meta ? ` (${meta})` : ''}${repeated}: ${asOf}${text}`;
}

/** The notes block, with any mistake the message repeats listed first. */
export function renderMemoryNotes(lines: readonly string[]): string {
  const repeated = lines.filter((line) => line.includes(' — this message repeats it: '));
  const rest = lines.filter((line) => !line.includes(' — this message repeats it: '));
  return [MEMORY_NOTES_HEADER, ...repeated, ...rest].join('\n');
}

/** The memory scope a retrieval source reads, or null for every other corpus. */
export function memoryScopeOfSource(source: string | undefined): MemoryScope | null {
  if (source === 'gezel-memory') return 'gezel';
  if (source === 'project-memory') return 'project';
  if (source === 'user-memory') return 'user';
  return null;
}

/**
 * The person's notes worth keeping in front of every gezel, newest first,
 * within `maxChars`: what they prefer, decided or told the crew. Status notes
 * go stale and examples belong to one craft, so neither stands here; they
 * still come back through recall when a message asks for them.
 */
export function selectPersonNotes(entries: readonly PersonNoteEntry[], maxChars: number): string[] {
  const seen = new Set<string>();
  const picked: string[] = [];
  let used = 0;
  for (const entry of [...entries].sort((a, b) => b.day.localeCompare(a.day))) {
    if (entry.kind === 'status' || entry.kind === 'example') continue;
    const text = personNoteText(entry.text);
    const key = text.toLocaleLowerCase();
    if (!text || seen.has(key)) continue;
    if (used + text.length + 3 > maxChars) continue;
    seen.add(key);
    picked.push(text);
    used += text.length + 3;
  }
  return picked;
}

/**
 * The entries whose words {@link selectPersonNotes} shows, with every repeat
 * of a shown note: what a session was actually shown. A session that keeps
 * data on this computer is marked from these, never from the whole list.
 */
export function shownPersonNoteEntries<T extends PersonNoteEntry>(
  entries: readonly T[],
  maxChars: number,
): T[] {
  const shown = new Set(
    selectPersonNotes(entries, maxChars).map((text) => text.toLocaleLowerCase()),
  );
  return entries.filter((entry) => shown.has(personNoteText(entry.text).toLocaleLowerCase()));
}

/** The kinds of a gezel's own note that say how it should work from now on. */
const STANDING_LESSON_KINDS: ReadonlySet<MemoryKind> = new Set(['pref', 'correction', 'example']);

export interface OwnNoteEntry extends PersonNoteEntry {
  /** `YYYY-MM-DDTHH:MM`, when the note was written. */
  at: string;
}

/**
 * How far a gezel's lessons have been distilled: the `at` of the newest note
 * read, and the notes read at that same minute. A note's time is kept to the
 * minute and an extraction saves several at once, so the minute alone would
 * skip a note saved just after a distillation, in the minute it ran.
 */
export interface LessonsWatermark {
  through: string;
  /** Normalized text of the notes read at `through`. */
  edge?: readonly string[];
}

/** The text a watermark's edge records for a note. */
export function watermarkEdgeText(text: string): string {
  return personNoteText(text).toLocaleLowerCase();
}

/** Whether a note was written after the lessons were last distilled. */
export function isUndistilledNote(
  entry: Pick<OwnNoteEntry, 'at' | 'text'>,
  mark: LessonsWatermark | undefined,
): boolean {
  if (!mark) return true;
  if (entry.at > mark.through) return true;
  return entry.at === mark.through && !(mark.edge ?? []).includes(watermarkEdgeText(entry.text));
}

/** The watermark after reading `entries`, oldest first; undefined when there were none. */
export function watermarkAfter(
  entries: readonly Pick<OwnNoteEntry, 'at' | 'text'>[],
  previous?: LessonsWatermark,
): LessonsWatermark | undefined {
  const last = entries.at(-1);
  if (!last) return previous;
  const atEdge = entries
    .filter((entry) => entry.at === last.at)
    .map((e) => watermarkEdgeText(e.text));
  const carried = previous?.through === last.at ? (previous.edge ?? []) : [];
  return { through: last.at, edge: [...new Set([...carried, ...atEdge])] };
}

/**
 * A gezel's own preferences, corrections and worked examples written after
 * its lessons were last distilled, newest first, within `maxChars`. Lessons
 * are shown to every session; these would otherwise reach one only when a
 * message happened to resemble them, and "write a module" shares no words
 * with "use snake_case". Distillation folds them into the lessons, after
 * which they stop appearing here. No watermark shows them all.
 */
export function selectPendingLessonNotes(
  entries: readonly OwnNoteEntry[],
  distilled: LessonsWatermark | undefined,
  maxChars: number,
): string[] {
  const pending = entries
    .filter((entry) => entry.kind !== undefined && STANDING_LESSON_KINDS.has(entry.kind))
    .filter((entry) => isUndistilledNote(entry, distilled))
    .sort((a, b) => b.at.localeCompare(a.at));
  return selectPersonNotes(
    pending.map((entry) => ({ ...entry, kind: 'pref' as const })),
    maxChars,
  );
}

/** The entries whose words {@link selectPendingLessonNotes} shows: what a session was shown. */
export function shownPendingLessonEntries<T extends OwnNoteEntry>(
  entries: readonly T[],
  distilled: LessonsWatermark | undefined,
  maxChars: number,
): T[] {
  const shown = new Set(
    selectPendingLessonNotes(entries, distilled, maxChars).map((text) => text.toLocaleLowerCase()),
  );
  return entries.filter(
    (entry) =>
      isUndistilledNote(entry, distilled) &&
      shown.has(personNoteText(entry.text).toLocaleLowerCase()),
  );
}

/** The lessons document with the notes that are not in it yet, for the prompt's lessons block. */
export function lessonsWithPendingNotes(lessons: string, pending: readonly string[]): string {
  const doc = lessons.trim();
  if (pending.length === 0) return doc;
  const recent = `Recent notes, not yet folded into your lessons:\n${pending.map((note) => `- ${note}`).join('\n')}`;
  return doc ? `${doc}\n\n${recent}` : recent;
}

export interface PersonNoteEntry {
  text: string;
  kind?: MemoryKind;
  day: string;
}

function personNoteText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The standing section for the person's notes, in the stable prompt band
 * beside the gezel's lessons. Recall brings a note back only when a message
 * shares its words; who the person is should never depend on that.
 */
export function renderPersonNotesBlock(notes: readonly string[]): string {
  if (notes.length === 0) return '';
  return `\n\n---\n\n### About the person\n\nWhat the crew has learned about the person you work for. Use it, and don't ask again for what is here.\n\n${notes.map((note) => `- ${note}`).join('\n')}`;
}
