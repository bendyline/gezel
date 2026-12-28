/** Pure text-edit semantics shared by desktop and portable hosts. */
import { WorkspaceEditError } from './workspace-edit-error.js';

/**
 * Find every occurrence of `needle` in `haystack`, returning a list
 * of start indices. Overlapping matches are skipped by advancing by
 * `needle.length` so `findAllOccurrences("aaaa", "aa") === [0, 2]`.
 */
export function findAllOccurrences(haystack: string, needle: string): number[] {
  if (needle.length === 0) return [];
  const out: number[] = [];
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    out.push(idx);
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return out;
}

/**
 * Whitespace-flexible, line-based fallback for `replace_in_file` when an
 * exact substring match finds nothing. Small models routinely botch the
 * indentation or internal spacing of a `find` snippet they copied from a
 * read — and they sometimes paste a line-number gutter (`  12→…`) from a
 * numbered `read_file`. Rather than bounce them into a full-file rewrite
 * (where they stomp their own work), we match on *normalized whole
 * lines*: strip a leading `N→` gutter, collapse internal whitespace, and
 * trim. The needle's leading/trailing blank lines are ignored so the
 * model can be sloppy about surrounding context.
 *
 * Returns the char range of the matched region (whole lines, excluding
 * the trailing newline of the last line) so the caller can splice in the
 * replacement. Ambiguous (>1 normalized match) is reported rather than
 * guessed — editing the wrong block is the failure mode we avoid.
 */
export type FlexibleMatch =
  | { kind: 'range'; start: number; end: number }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'none' };

function normalizeEditLine(line: string): string {
  return line
    .replace(/^\s*\d+→/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface LineSpan {
  text: string;
  start: number;
  end: number;
}

function lineSpans(text: string): LineSpan[] {
  const out: LineSpan[] = [];
  const re = /\r?\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex-exec loop
  while ((m = re.exec(text)) !== null) {
    out.push({ text: text.slice(start, m.index), start, end: m.index });
    start = re.lastIndex;
  }
  out.push({ text: text.slice(start), start, end: text.length });
  return out;
}

export function findFlexibleMatch(haystack: string, needle: string): FlexibleMatch {
  const rawNeedle = needle.split(/\r?\n/).map(normalizeEditLine);
  let lo = 0;
  let hi = rawNeedle.length;
  while (lo < hi && rawNeedle[lo] === '') lo++;
  while (hi > lo && rawNeedle[hi - 1] === '') hi--;
  const needleLines = rawNeedle.slice(lo, hi);
  if (needleLines.length === 0) return { kind: 'none' };

  const spans = lineSpans(haystack);
  const norm = spans.map((s) => normalizeEditLine(s.text));

  // Linear sequence matching keeps repetitive, model-supplied snippets from
  // monopolizing a foreground host. Retain overlapping whole-line matches.
  const prefix = new Array<number>(needleLines.length).fill(0);
  for (let i = 1, matched = 0; i < needleLines.length; i++) {
    while (matched > 0 && needleLines[i] !== needleLines[matched]) matched = prefix[matched - 1]!;
    if (needleLines[i] === needleLines[matched]) matched++;
    prefix[i] = matched;
  }
  let count = 0;
  let first = 0;
  for (let i = 0, matched = 0; i < norm.length; i++) {
    while (matched > 0 && norm[i] !== needleLines[matched]) matched = prefix[matched - 1]!;
    if (norm[i] === needleLines[matched]) matched++;
    if (matched === needleLines.length) {
      if (count++ === 0) first = i + 1 - matched;
      matched = prefix[matched - 1]!;
    }
  }
  if (count === 0) return { kind: 'none' };
  if (count > 1) return { kind: 'ambiguous', count };
  return {
    kind: 'range',
    start: spans[first]!.start,
    end: spans[first + needleLines.length - 1]!.end,
  };
}

/**
 * The `replace_in_file` transform, as a pure function of the old content.
 *
 * Lives here rather than inline in the Store method because the diffpack
 * draft store needs the identical semantics — including the whitespace-
 * flexible fallback and every error string, which models are trained on by
 * repetition. Two copies would drift, and the copy the model hit would be
 * the one nobody tested.
 *
 * `occurrence` defaults to "exactly one match required"; multi-match paths
 * require an explicit 1-based index or `'all'`. Deliberately strict —
 * silently editing a different match than the model intended is the failure
 * mode this avoids.
 *
 * `replace_in_artifact` is the same edit in the artifacts drawer, which has
 * no line editor, so `tool` keeps an error from naming one.
 */
export function computeReplaceInFile(
  oldContent: string,
  args: {
    path: string;
    find: string;
    replace: string;
    occurrence?: number | 'all';
    tool?: 'replace_in_file' | 'replace_in_artifact';
  },
): string {
  const tool = args.tool ?? 'replace_in_file';
  const matches = findAllOccurrences(oldContent, args.find);
  const notFound = () =>
    new WorkspaceEditError(
      `pattern not found in ${args.path}. The file's content may have changed since you last read it — re-read and try again.`,
      'pattern-not-found',
    );

  let newContent: string;
  if (args.occurrence === 'all') {
    if (matches.length === 0) throw notFound();
    newContent = oldContent.split(args.find).join(args.replace);
  } else if (typeof args.occurrence === 'number') {
    const pos = matches[args.occurrence - 1];
    if (pos === undefined) {
      if (matches.length === 0) throw notFound();
      throw new WorkspaceEditError(
        `occurrence ${args.occurrence} out of range — found ${matches.length} match(es) in ${args.path}`,
        'occurrence-out-of-range',
      );
    }
    newContent = oldContent.slice(0, pos) + args.replace + oldContent.slice(pos + args.find.length);
  } else if (matches.length === 1) {
    const pos = matches[0]!;
    newContent = oldContent.slice(0, pos) + args.replace + oldContent.slice(pos + args.find.length);
  } else if (matches.length > 1) {
    throw new WorkspaceEditError(
      `pattern matches ${matches.length} places in ${args.path}; specify occurrence=<1-based index> or 'all'.`,
      'ambiguous-match',
    );
  } else {
    // No exact match. Fall back to a whitespace-flexible, line-based
    // match so a botched-indentation or gutter-pasted `find` still
    // lands instead of bouncing the model into a full-file rewrite.
    const flexible = findFlexibleMatch(oldContent, args.find);
    if (flexible.kind === 'ambiguous') {
      throw new WorkspaceEditError(
        `pattern matches ${flexible.count} places in ${args.path} (ignoring whitespace); add more surrounding lines to \`find\` so it is unique${tool === 'replace_in_file' ? ', or use `replace_lines`' : ''}.`,
        'ambiguous-match',
      );
    }
    if (flexible.kind === 'none') throw notFound();
    newContent =
      oldContent.slice(0, flexible.start) + args.replace + oldContent.slice(flexible.end);
  }

  if (newContent === oldContent) {
    throw new WorkspaceEditError(
      `${tool} is a no-op on ${args.path} — \`find\` and \`replace\` produced identical content.`,
      'identity-edit',
    );
  }
  return newContent;
}

/**
 * A unified diff with one hunk, from the first line that changed to the last.
 * A find-and-replace changes one place, so that is the diff; replacing every
 * match gives one hunk that covers them all.
 */
export function singleHunkPatch(path: string, before: string, after: string, context = 3): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return '';
  const from = Math.max(0, start - context);
  const lead = a.slice(from, start);
  const tail = a.slice(endA, endA + context);
  const count = (changed: number) => lead.length + changed + tail.length;
  return [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -${from + 1},${count(endA - start)} +${from + 1},${count(endB - start)} @@`,
    ...lead.map((line) => ` ${line}`),
    ...a.slice(start, endA).map((line) => `-${line}`),
    ...b.slice(start, endB).map((line) => `+${line}`),
    ...tail.map((line) => ` ${line}`),
    '',
  ].join('\n');
}

/** The line break a line ends with, or '' for an unterminated last line. */
function lineEnding(line: string): string {
  if (line.endsWith('\r\n')) return '\r\n';
  return line.endsWith('\n') ? '\n' : '';
}

/**
 * The `replace_lines` transform. Lines outside the range keep their own line
 * endings, because one file can hold both kinds (text appended to a CRLF
 * file); new lines take the ending of the lines they replace. Whether the
 * file ends in a line break is kept too. `endLine` is clamped to the file
 * length and `content` may be empty (deletes the range).
 */
export function computeReplaceLines(
  oldContent: string,
  args: { path: string; startLine: number; endLine: number; content: string },
): string {
  if (args.endLine < args.startLine) {
    throw new WorkspaceEditError(
      `endLine (${args.endLine}) is before startLine (${args.startLine}) in ${args.path}.`,
      'invalid-range',
    );
  }

  const lines = oldContent.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const total = lines.length;

  if (args.startLine > total) {
    throw new WorkspaceEditError(
      `startLine ${args.startLine} is past the end of ${args.path} (${total} line(s)). Re-read the file for current line numbers, or use \`append_to_file\` to add to the end.`,
      'line-out-of-range',
    );
  }
  const endLine = Math.min(args.endLine, total);

  const before = lines.slice(0, args.startLine - 1).join('');
  const after = lines.slice(endLine).join('');
  const lastEnding = lineEnding(lines[endLine - 1]!);
  let newContent: string;
  if (args.content === '') {
    newContent = lastEnding ? before + after : before.replace(/\r?\n$/, '');
  } else {
    const newline =
      lineEnding(lines[args.startLine - 1]!) || (oldContent.includes('\r\n') ? '\r\n' : '\n');
    const inserted = args.content.replace(/\r?\n$/, '').split(/\r?\n/);
    newContent = before + inserted.join(newline) + lastEnding + after;
  }

  if (newContent === oldContent) {
    throw new WorkspaceEditError(
      `replace_lines is a no-op on ${args.path} — the new content matches lines ${args.startLine}-${endLine}.`,
      'identity-edit',
    );
  }
  return newContent;
}

/** The `insert_at_marker` transform. The marker must appear exactly once. */
export function computeInsertAtMarker(
  oldContent: string,
  args: { path: string; marker: string; content: string; where?: 'before' | 'after' },
): string {
  const where = args.where ?? 'after';
  const matches = findAllOccurrences(oldContent, args.marker);
  if (matches.length === 0) {
    throw new WorkspaceEditError(
      `marker not found in ${args.path}. Re-read the file and pass a literal substring that appears exactly once.`,
      'marker-not-found',
    );
  }
  if (matches.length > 1) {
    throw new WorkspaceEditError(
      `marker matches ${matches.length} places in ${args.path}; pick a longer literal substring that's unique.`,
      'marker-ambiguous',
    );
  }
  const pos = matches[0]!;
  return where === 'after'
    ? oldContent.slice(0, pos + args.marker.length) +
        args.content +
        oldContent.slice(pos + args.marker.length)
    : oldContent.slice(0, pos) + args.content + oldContent.slice(pos);
}
