import { QUERY_STOP_WORDS } from '@bendyline/gezk';

const NOTICE_OPENING = '[Earlier tool response shortened for context after being presented.';
const SEPARATOR = '\n…[context excerpt omitted]…\n';
const KEPT_LABEL = '[kept because the request mentions them:]\n';
const PASSAGE_GAP = '\n…\n';

/** Room a shortened response may spend on passages that mention the request. */
const REQUEST_PASSAGE_CHARS = 400;
const MAX_PASSAGE_CHARS = 240;
/** A request is read this far for its words; a step prompt can run to pages. */
const MAX_REQUEST_CHARS = 20_000;
/** A word in more than this share of a response's passages singles none out. */
const COMMON_TERM_SHARE = 0.2;

export interface CondenseOptions {
  /**
   * The words of the request this turn is answering ({@link requestTermsOf}).
   * Passages of the response that use them are kept beside the head and tail.
   */
  requestTerms?: ReadonlySet<string>;
}

/**
 * Shorten a response already presented to the model without implying that
 * delivery failed. This is transcript maintenance, never a read receipt.
 *
 * The head and tail alone kept 250 characters of a 12,000-character file, so
 * a turn that read eight files and was asked what four of them decided
 * answered with the one decision still in an unshortened result (1 of 4,
 * gemma4-e4b, 2026-12-02). A model that reads without writing notes has no
 * other copy. The passages that use the request's own words are what it was
 * reading for, so they stay.
 */
export function condensePresentedToolOutput(
  text: string,
  maxChars = 500,
  opts?: CondenseOptions,
): string {
  const limit = Math.max(500, Number.isFinite(maxChars) ? Math.floor(maxChars) : 500);
  // Shortening a shortened response would excerpt its own notice.
  if (text.length <= limit || text.startsWith(NOTICE_OPENING)) return text;
  // A conservative warning: the original response may itself have omitted
  // data. Do not relabel a delivery cutoff as a complete source read.
  const originalCutoff = /…\[(?:tool output|middle) truncated:/.test(text);
  const notice = `${NOTICE_OPENING} This is not a new read failure. Do not restart completed reads; reopen only specific details needed now.${
    originalCutoff ? ' The original response was also truncated; unread content may remain.' : ''
  }]\n`;
  const available = Math.max(0, limit - notice.length - SEPARATOR.length);
  const head = Math.ceil(available / 2);
  const tail = available - head;
  const kept = opts?.requestTerms?.size
    ? requestPassages(text.slice(head, text.length - tail), opts.requestTerms)
    : '';
  // Preserve error headers and tails as well as ordinary source excerpts.
  return (
    notice +
    text.slice(0, head) +
    SEPARATOR +
    (kept ? `${KEPT_LABEL}${kept}${SEPARATOR}` : '') +
    (tail ? text.slice(-tail) : '')
  );
}

/** The newest results of a turn stay whole: the model is working from them. */
export const IN_TURN_KEEP_INTACT = 2;
/** Results shorter than this are not worth shortening. */
const IN_TURN_MIN_SHRINKABLE = 400;
const IN_TURN_FLOOR_CHARS = 200;

export interface CondensableMessage {
  role: string;
  content: string | null;
}

/**
 * Shorten the turn's long tool results the model has already been shown, oldest
 * first, until `enough(reclaimed)` says the room is back. The newest
 * {@link IN_TURN_KEEP_INTACT} results stay whole whatever their size, and a
 * result the model has not yet read is never touched (`presented`), so this
 * never becomes a delivery cutoff. Mutates `messages`; returns what it freed.
 */
export function condenseTurnToolResults<M extends CondensableMessage>(args: {
  messages: M[];
  turnStart: number;
  presented: (message: M) => boolean;
  /** The request's own text, before any step-fold note was added to it. */
  requestText?: string;
  enough: (reclaimedChars: number) => boolean;
}): { reclaimed: number; shortened: number } {
  const { messages, enough } = args;
  if (enough(0)) return { reclaimed: 0, shortened: 0 };
  const shrinkable: M[] = [];
  for (let index = args.turnStart; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'tool' || typeof message.content !== 'string') continue;
    if (message.content.length >= IN_TURN_MIN_SHRINKABLE) shrinkable.push(message);
  }
  const candidates = shrinkable
    .slice(0, Math.max(0, shrinkable.length - IN_TURN_KEEP_INTACT))
    .filter(args.presented);
  const requestTerms =
    candidates.length > 0 && args.requestText ? requestTermsOf(args.requestText) : undefined;
  let reclaimed = 0;
  let shortened = 0;
  for (const message of candidates) {
    if (enough(reclaimed)) break;
    const before = (message.content as string).length;
    // This response was already presented. A delivery-cutoff footer would
    // tell the model to reread it, creating a read/condense/reread loop.
    const condensed = condensePresentedToolOutput(message.content as string, IN_TURN_FLOOR_CHARS, {
      requestTerms,
    });
    if (condensed.length >= before) continue;
    message.content = condensed;
    reclaimed += before - condensed.length;
    shortened += 1;
  }
  return { reclaimed, shortened };
}

/**
 * The words of a request worth looking for in what a tool returned: no
 * filler, nothing under three letters, plurals folded onto their singular.
 */
export function requestTermsOf(request: string): Set<string> {
  const terms = new Set<string>();
  for (const word of wordsOf(request.slice(0, MAX_REQUEST_CHARS))) {
    if (word.length < 3 || QUERY_STOP_WORDS.has(word)) continue;
    terms.add(foldPlural(word));
  }
  return terms;
}

function wordsOf(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}_]+/gu) ?? []
  );
}

function foldPlural(word: string): string {
  return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

/**
 * The passages of `middle` that use the request's words, in their original
 * order, within {@link REQUEST_PASSAGE_CHARS}. A passage scores by how rare
 * its matched words are in this response: a word on every line (the name of
 * the file being read, say) picks out no line, while one that appears once is
 * very likely what the request was after.
 */
function requestPassages(middle: string, requestTerms: ReadonlySet<string>): string {
  const passages = passagesOf(middle);
  if (passages.length === 0) return '';
  const matched = passages.map((passage) => {
    const found = new Set<string>();
    for (const word of wordsOf(passage)) {
      const term = foldPlural(word);
      if (requestTerms.has(term)) found.add(term);
    }
    return found;
  });
  const passagesWith = new Map<string, number>();
  for (const found of matched) {
    for (const term of found) passagesWith.set(term, (passagesWith.get(term) ?? 0) + 1);
  }
  const common = Math.max(2, Math.ceil(passages.length * COMMON_TERM_SHARE));
  const scored = matched
    .map((found, index) => {
      let score = 0;
      for (const term of found) {
        const count = passagesWith.get(term) ?? 0;
        if (count <= common) score += 1 / count;
      }
      return { index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const chosen: number[] = [];
  let used = 0;
  for (const { index } of scored) {
    const cost = Math.min(passages[index]!.length, MAX_PASSAGE_CHARS) + PASSAGE_GAP.length;
    if (used + cost > REQUEST_PASSAGE_CHARS && chosen.length > 0) continue;
    chosen.push(index);
    used += cost;
    if (used >= REQUEST_PASSAGE_CHARS) break;
  }
  return chosen
    .sort((a, b) => a - b)
    .map((index) => passages[index]!.slice(0, MAX_PASSAGE_CHARS))
    .join(PASSAGE_GAP);
}

/** Lines, with a long line cut at its sentence ends so prose has passages too. */
function passagesOf(text: string): string[] {
  const passages: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.length <= MAX_PASSAGE_CHARS) {
      passages.push(trimmed);
      continue;
    }
    for (const sentence of sentencesOf(trimmed)) {
      for (let at = 0; at < sentence.length; at += MAX_PASSAGE_CHARS) {
        passages.push(sentence.slice(at, at + MAX_PASSAGE_CHARS));
      }
    }
  }
  return passages;
}

/**
 * Split at sentence punctuation that is followed by a space, so "part-1.md"
 * and "3.14" stay whole. Written without lookbehind: core also runs in
 * WebViews that predate it.
 */
function sentencesOf(line: string): string[] {
  const sentences: string[] = [];
  const end = /[.!?;]\s+/g;
  let start = 0;
  for (let match = end.exec(line); match; match = end.exec(line)) {
    sentences.push(line.slice(start, match.index + 1));
    start = match.index + match[0].length;
  }
  if (start < line.length) sentences.push(line.slice(start));
  return sentences;
}
