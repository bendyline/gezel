/**
 * Reading a finished pull request review back: its findings table and its
 * optional suggested changes, so the runtime can place each finding on the
 * line it cites when the review is posted. The report's skeleton is the
 * Pull Request Review book's; its gates have already judged the file, so
 * this reader is tolerant and drops whatever it cannot read rather than
 * failing the post.
 *
 * Findings table, as the book writes it:
 *
 *   | # | Severity | Source | File | Line | Finding | Recommendation |
 *   |---|----------|--------|------|------|---------|----------------|
 *   | 1 | major | B3-1 | `src/cache.ts` | 42 | When … | Check … |
 *
 * Suggested changes (optional, after the verdict): one entry per finding
 * whose fix is replacing specific lines the pull request shows.
 *
 *   ## Suggested changes
 *
 *   ### Finding 1 — `src/cache.ts:41-42`
 *
 *   ```suggestion
 *   the lines as they should read
 *   ```
 */

export type PrReviewSeverity = 'critical' | 'major' | 'minor' | 'nit';

export interface PrReviewFinding {
  /** The row's `#`. */
  number: number;
  severity?: PrReviewSeverity;
  /** The batch or verification id it came from (`B3-1`, `V2-1`). */
  source?: string;
  path: string;
  /** New-file line number the finding cites. */
  line?: number;
  finding: string;
  recommendation?: string;
}

export interface PrReviewSuggestion {
  /** The finding it fixes (`#`). */
  number: number;
  path: string;
  startLine: number;
  /** Last line replaced, inclusive; equal to `startLine` for one line. */
  line: number;
  /** The replacement text, exactly as the lines should read. */
  code: string;
}

const SEVERITIES = new Set<PrReviewSeverity>(['critical', 'major', 'minor', 'nit']);

/** Cells of one table row, split on pipes a backslash does not escape. */
function tableCells(row: string): string[] | null {
  const trimmed = row.trim();
  if (!trimmed.startsWith('|')) return null;
  const cells: string[] = [];
  let cell = '';
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.trim() !== '') cells.push(cell.trim());
  return cells;
}

/** A cell without the backticks or bold a model wraps a path or number in. */
function bare(cell: string | undefined): string {
  return (cell ?? '')
    .trim()
    .replace(/^\*\*(.*)\*\*$/s, '$1')
    .replace(/^`(.*)`$/s, '$1')
    .trim();
}

/** `42`, `L42`, `42-45`, `src/a.ts:42`: the first new-file line it names. */
function firstLine(cell: string): number | undefined {
  const m = /(?:^|[^\d])L?(\d{1,7})(?:\s*[-–]\s*\d{1,7})?\s*$/.exec(bare(cell));
  const n = m ? Number(m[1]) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** The `## Findings` table's rows, read by its header's column names. */
export function parsePrReviewFindings(report: string): PrReviewFinding[] {
  const lines = report.split(/\r?\n/);
  const findings: PrReviewFinding[] = [];
  let columns: Map<string, number> | null = null;
  for (const raw of lines) {
    const cells = tableCells(raw);
    if (!cells) {
      if (columns && raw.trim() !== '') columns = null;
      continue;
    }
    const names = cells.map((c) => bare(c).toLowerCase());
    if (names.includes('severity') && names.includes('file') && names.includes('finding')) {
      columns = new Map(names.map((name, index) => [name, index]));
      continue;
    }
    if (!columns || cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const at = (name: string) => {
      const index = columns!.get(name);
      return index === undefined ? undefined : cells[index];
    };
    const number = Number(bare(at('#')));
    const path = bare(at('file')).replace(/:\d+(?:-\d+)?$/, '');
    const finding = bare(at('finding'));
    if (!Number.isSafeInteger(number) || number <= 0 || !path || !finding) continue;
    const severity = bare(at('severity')).toLowerCase() as PrReviewSeverity;
    // A file cell names a line only as `path:42`; a path ending in a digit is not one.
    const cited = /:(\d{1,7})(?:\s*[-–]\s*\d{1,7})?$/.exec(bare(at('file')));
    const line = firstLine(at('line') ?? '') ?? (cited ? Number(cited[1]) : undefined);
    const source = bare(at('source'));
    const recommendation = bare(at('recommendation'));
    findings.push({
      number,
      ...(SEVERITIES.has(severity) ? { severity } : {}),
      ...(source ? { source } : {}),
      path,
      ...(line !== undefined ? { line } : {}),
      finding,
      ...(recommendation ? { recommendation } : {}),
    });
  }
  return findings;
}

const SUGGESTIONS_HEADING_RE = /^##\s+Suggested changes\s*$/i;
/** `### Finding 1 — `src/a.ts:41-42``, backticks or not. */
const SUGGESTION_ENTRY_RE =
  /^#{3,4}\s+(?:Finding\s+)?#?(\d+)\b.*?`?([^`\s]+?):(\d{1,7})(?:\s*[-–]\s*(\d{1,7}))?`?\s*$/i;
/** More than this and the change is a rewrite, not a suggestion. */
export const PR_SUGGESTION_MAX_LINES = 20;

/** Where the `## Suggested changes` section starts and ends, as line indexes. */
function suggestionsSection(lines: readonly string[]): { start: number; end: number } | null {
  const start = lines.findIndex((l) => SUGGESTIONS_HEADING_RE.test(l.trim()));
  if (start < 0) return null;
  let end = lines.length;
  let fenced = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i]!)) fenced = !fenced;
    if (!fenced && /^##\s+/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return { start, end };
}

interface SuggestionEntry extends PrReviewSuggestion {
  /** The entry's lines in the report, heading through closing fence. */
  from: number;
  to: number;
}

function suggestionEntries(report: string): SuggestionEntry[] {
  const lines = report.split(/\r?\n/);
  const section = suggestionsSection(lines);
  if (!section) return [];
  const entries: SuggestionEntry[] = [];
  for (let i = section.start + 1; i < section.end; i++) {
    const head = SUGGESTION_ENTRY_RE.exec(lines[i]!.trim());
    if (!head) continue;
    let open = -1;
    for (let j = i + 1; j < section.end && !/^#{2,4}\s+/.test(lines[j]!); j++) {
      if (/^\s*```suggestion\s*$/.test(lines[j]!)) {
        open = j;
        break;
      }
    }
    if (open < 0) continue;
    let close = -1;
    for (let j = open + 1; j < section.end; j++) {
      if (/^\s*```\s*$/.test(lines[j]!)) {
        close = j;
        break;
      }
    }
    if (close < 0) continue;
    const startLine = Number(head[3]);
    const line = head[4] ? Number(head[4]) : startLine;
    const code = lines.slice(open + 1, close);
    if (line >= startLine && line - startLine < PR_SUGGESTION_MAX_LINES) {
      entries.push({
        number: Number(head[1]),
        path: head[2]!.trim(),
        startLine,
        line,
        code: code.join('\n'),
        from: i,
        to: close,
      });
    }
    i = close;
  }
  return entries;
}

/** The suggested changes, each tied to the finding it fixes by number. */
export function parsePrReviewSuggestions(report: string): PrReviewSuggestion[] {
  return suggestionEntries(report).map(({ from: _from, to: _to, ...suggestion }) => suggestion);
}

/**
 * The report with the suggestions for `placed` findings taken out, since they
 * are posted on their lines instead; the section heading goes with the last.
 */
export function withoutPlacedSuggestions(report: string, placed: ReadonlySet<number>): string {
  if (placed.size === 0) return report;
  const lines = report.split(/\r?\n/);
  const section = suggestionsSection(lines);
  if (!section) return report;
  const entries = suggestionEntries(report);
  const drop = new Set<number>();
  for (const entry of entries) {
    if (!placed.has(entry.number)) continue;
    for (let i = entry.from; i <= entry.to; i++) drop.add(i);
  }
  const kept = entries.filter((e) => !placed.has(e.number));
  if (kept.length === 0) {
    for (let i = section.start; i < section.end; i++) drop.add(i);
  }
  return lines
    .filter((_, index) => !drop.has(index))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}
