/**
 * A factual-mode session's numbered evidence.
 *
 * Everything the model reads that can back a fact — indexed context
 * injected with a turn, and the result of every evidence tool — gets a
 * session-wide number the model cites as `[n]`. Numbers never restart, so
 * a `[3]` in turn five still means what it meant in turn two.
 *
 * The ledger then holds the model to it twice. Text bound for a person's
 * document, or saved as a prose file, is checked before it lands: a
 * sentence stating a name, date, number or quote that no evidence shows is
 * refused with the sentence and the missing detail, so the model can look it
 * up or drop it. And every reply gets a grounding record the chat shows
 * beside it.
 *
 * Only the text is checked, never the truth: a model that copies a wrong
 * date out of a wrong source passes. That is the right trade for a check
 * that runs on every write in microseconds; see core grounding/citations.ts.
 */
import {
  CALCULATION_TOOLS,
  type ChatMessage,
  DOCUMENT_WRITE_TOOLS,
  type EvidenceItem,
  type FactualLookupPreference,
  type GroundingEvidence,
  type MessageGrounding,
  PROSE_FILE_EDIT_TOOLS,
  PROSE_FILE_WRITE_TOOLS,
  type SentenceGrounding,
  type TextGrounding,
  WORKSPACE_SOURCE_READERS,
  computedFrom,
  createLogger,
  describeGroundingProblems,
  evidenceLabel,
  factualLookupTools,
  groundText,
  groundingProblems,
  isBlockingGroundingProblem,
  isEvidenceTool,
  isProseFile,
  parseCitationNumbers,
} from '@bendyline/gezel';
import { sourceListReferences } from '@bendyline/gezel/checks';
import type { ToolGroundingHooks } from '../providers/mcp-bridge.js';
import { calculationEvidence, calculationSource } from './calculation-evidence.js';

const log = createLogger('grounding');

/**
 * Refusals per write target per turn before a write goes through with a
 * warning. Each refusal costs a whole rewrite, minutes on a local model; after
 * one the writer has seen every problem, and a second mostly cost time.
 */
export const MAX_WRITE_REFUSALS = 1;

/**
 * Name-only problems refuse a write only when there are this many of them.
 * Capitalized-word heuristics are the noisiest part of the check ("Report",
 * "Status", a dashboard called Grafana), so a few become a warning instead.
 */
const NAME_ONLY_REFUSAL_THRESHOLD = 3;

/** Whether a problem sentence refuses a write on its own; see `isBlockingGroundingProblem`. */
export function blocksWrite(sentence: SentenceGrounding): boolean {
  return isBlockingGroundingProblem(sentence);
}

const EXCERPT_CHARS = 600;

function writeRefusalKey(tool: string, place: string): string {
  return `${tool}\u0000${place}`;
}

function isGroundingWriteRefusal(error: string | undefined): boolean {
  return /no source evidence has been collected|facts that no evidence in this conversation shows/i.test(
    error ?? '',
  );
}

interface Entry extends EvidenceItem {
  kind: 'retrieval' | 'tool';
  tool?: string;
  ref?: string;
  /** The SQL or code behind a calculated result. */
  query?: string;
  /** The files a calculated result was worked out from. */
  files?: readonly string[];
  /** The result as the person sees it, when `text` is only the part that counts. */
  shown?: string;
}

/** `[3]`, `[1, 4]`, `[2-5]` with the space before them; the line structure is kept. */
const MARKER_WITH_SPACE = /[ \t]*\[\d{1,3}(?:\s*(?:[-–]|,)\s*\d{1,3})*\](?!\()/g;

/** Every number the markers in `text` carry. */
function markerNumbers(text: string): number[] {
  return [...text.matchAll(MARKER_WITH_SPACE)].flatMap((marker) =>
    parseCitationNumbers(/\[([^\]]+)\]/.exec(marker[0])?.[1] ?? ''),
  );
}

/** A file's own Sources heading: its list, not this session's, says what its numbers mean. */
const OWN_SOURCE_LIST =
  /^#{1,6}\s*(?:sources|references|citations|bibliography|works cited|bronnen)\b/im;

/** Remove `[n]` markers from text bound for a document, keeping indentation and lines. */
export function removeCitationMarkers(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const stripped = line.replace(MARKER_WITH_SPACE, '');
      const indent = /^[ \t]*/.exec(line)?.[0] ?? '';
      return stripped.startsWith(indent) ? stripped : `${indent}${stripped.trimStart()}`;
    })
    .join('\n');
}

/**
 * What counts as the person's own words for a factual turn: restating them
 * needs no citation. Today's date counts, because the turn's own clock line
 * tells the model ("past the current date (2026-10-07)" was refused as an
 * invented number). So do the writer's own name and the project's (a report
 * signed "Rafiq" was refused, 2026-10-10), and the project's about and
 * mission, which every session reads as its standing brief (a postmortem
 * restating the about's "500-rate spike" was refused, 2026-10-20). So do the
 * task's title and the names of its book and steps, which the runtime's own
 * step-finished reply quotes ("A story about ponies and unicorns" is
 * complete. was flagged as an unsourced quote, 2026-11-06).
 */
export function personGivenText(parts: {
  messages: readonly string[];
  clockLines: readonly string[];
  gezelName?: string | undefined;
  project?: { name?: string; about?: string; missionObjectives?: string } | null | undefined;
  /** The person's own selected text: rewriting it is not inventing it. */
  subjectStateLine?: string | null | undefined;
  task?:
    | { title?: string; craftbook?: { name?: string; steps?: ReadonlyArray<{ name?: string }> } }
    | null
    | undefined;
}): string {
  return [
    ...parts.messages,
    ...parts.clockLines,
    parts.gezelName ?? '',
    parts.project?.name ?? '',
    parts.project?.about ?? '',
    parts.project?.missionObjectives ?? '',
    parts.subjectStateLine ?? '',
    parts.task?.title ?? '',
    parts.task?.craftbook?.name ?? '',
    ...(parts.task?.craftbook?.steps ?? []).map((step) => step.name ?? ''),
  ].join('\n');
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

const SOURCE_FILE_MENTION =
  /(?:^|[\s`'"(\[])((?:[\w-]+\/)*[\w-]+\.(?:md|markdown|txt|csv|tsv|json|ya?ml|html?|docx?|pdf|xlsx?|pptx?))(?=$|[\s`'"),.;:\]])/gi;

/** Up to four source files the conversation names, in order. */
export function mentionedSourceFiles(text: string): string[] {
  const files: string[] = [];
  for (const m of text.matchAll(SOURCE_FILE_MENTION)) {
    const file = m[1];
    if (file && !files.includes(file)) files.push(file);
    if (files.length === 4) break;
  }
  return files;
}

/** What a person would call this result, and what opens it. */
function describeToolEvidence(
  tool: string,
  args: Record<string, unknown>,
  text = '',
): { title?: string; ref?: string; query?: string; files?: readonly string[] } {
  switch (tool) {
    case 'calculate':
    case 'run_sql': {
      const files = computedFrom(text);
      const source = calculationSource(args) || str(args.file);
      return {
        title: files.length > 0 ? `Worked out from ${files.join(', ')}` : 'A calculation',
        ...(files.length === 1 ? { ref: files[0] } : {}),
        ...(files.length > 0 ? { files } : {}),
        ...(source ? { query: source.slice(0, 2000) } : {}),
      };
    }
    case 'query_table': {
      const sql = str(args.sql);
      const tables = queriedTables(sql ?? '');
      return {
        title:
          tables.length > 0 ? `Calculated from ${tables.join(', ')}` : 'Calculated with a query',
        ...(sql ? { query: sql.slice(0, 2000) } : {}),
      };
    }
    case 'describe_table': {
      const table = str(args.table) ?? str(args.name);
      return table ? { title: `The table ${table}` } : {};
    }
    case 'wikipedia_read': {
      const title = str(args.title) ?? str(args.page);
      return {
        ...(title ? { title: `Wikipedia: ${title}` } : {}),
        ...(str(args.url) ? { ref: str(args.url) } : {}),
      };
    }
    case 'fetch_url':
      return str(args.url) ? { title: str(args.url), ref: str(args.url) } : {};
    case 'read_document':
    case 'read_file':
    case 'read_artifact':
    case 'read_doc_as_markdown': {
      const ref = str(args.uri) ?? str(args.path) ?? str(args.name) ?? str(args.id);
      return ref ? { title: ref, ref } : {};
    }
    case 'read_files':
    case 'read_artifacts': {
      const paths = [
        ...(Array.isArray(args.paths) ? args.paths : []),
        ...(Array.isArray(args.files)
          ? args.files.map((f) => (f && typeof f === 'object' ? (f as { path?: unknown }).path : f))
          : []),
      ].filter((p): p is string => typeof p === 'string' && p.trim() !== '');
      return paths.length > 0 ? { title: paths.join(', ') } : {};
    }
    case 'office_read_selection':
    case 'doc_read_selection':
    case 'sheet_read_selection':
      return { title: 'the selection in the open document' };
    case 'doc_read':
    case 'doc_search':
    case 'slide_read':
    case 'sheet_read_range':
    case 'sheet_describe_table':
      return { title: 'the open document' };
    default: {
      const query = str(args.query) ?? str(args.q);
      return query ? { title: `${tool} "${query}"` } : {};
    }
  }
}

/** The tables a query reads, by the names it used: `FROM sales JOIN days d` → sales, days. */
export function queriedTables(sql: string): string[] {
  const names = new Set<string>();
  for (const match of sql.matchAll(/\b(?:from|join)\s+(?:"([^"]+)"|([A-Za-z_][\w.]*))/gi)) {
    const name = match[1] ?? match[2];
    if (name && !/^(?:select|lateral|unnest|read_\w+)$/i.test(name)) names.add(name);
  }
  return [...names];
}

interface StructuredToolEvidence {
  text: string;
  title: string;
  ref?: string;
}

/**
 * Split multi-result retrieval tools into citation-ready source cards. The
 * old single label made ten Wikipedia pages or five knowledge chunks all
 * share one evidence number, which small models then reused as though it
 * identified one source.
 */
function structuredToolEvidence(tool: string, text: string): StructuredToolEvidence[] {
  if (tool === 'read_files' || tool === 'read_artifacts') {
    // One `--- <path> (lines=…) ---` section per file: number each file on
    // its own so a citation names the memo it came from.
    const headers = [...text.matchAll(/^--- (.+?) \(lines=[^)\n]*\) ---$/gm)];
    return headers.flatMap((match, index) => {
      const path = match[1]?.trim();
      const start = (match.index ?? 0) + match[0].length;
      const end = headers[index + 1]?.index ?? text.length;
      const body = text.slice(start, end).trim();
      return path && body ? [{ text: body, title: path, ref: path }] : [];
    });
  }
  if (tool === 'search') {
    const rows: StructuredToolEvidence[] = [];
    const knowledgeRow = /^\[[^\]]*\bknowledge\b[^\]]*\]\s+(knowledge:\/\/\S+)\s+(.+)$/gim;
    for (const match of text.matchAll(knowledgeRow)) {
      const ref = match[1];
      const [rawTitle, ...snippetParts] = (match[2] ?? '').split(/\s+—\s+/);
      const title = rawTitle?.trim();
      if (!ref || !title) continue;
      rows.push({
        text: snippetParts.join(' — ').trim() || title,
        title,
        ref,
      });
    }
    return rows;
  }
  if (tool !== 'wikipedia_search' && tool !== 'web_search') return [];
  const starts = [...text.matchAll(/^\d+\.\s+\*\*(.+?)\*\*[^\n]*$/gm)];
  return starts.flatMap((match, index) => {
    const start = match.index ?? 0;
    const end = starts[index + 1]?.index ?? text.length;
    const block = text.slice(start, end).trim();
    const urls = block.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
    const ref = urls[urls.length - 1];
    const rawTitle = match[1]?.trim();
    if (!rawTitle) return [];
    return [
      {
        text: block,
        title: tool === 'wikipedia_search' ? `Wikipedia: ${rawTitle}` : rawTitle,
        ...(ref ? { ref } : {}),
      },
    ];
  });
}

/** One read's account of how much of a file it returned. */
interface ReadDelivery {
  path: string;
  whole: boolean;
  range?: [number, number];
  totalLines?: number;
}

/** What a result the bridge cut to its output budget ends with (`capToolOutput`). */
const OUTPUT_CUT = /…\[(?:tool output|middle) truncated:/;

/**
 * How much of each file a reader's result returned, read from the tool's own
 * account of it: a batch reader's `1 OK <path> lines=1-283 totalLines=283
 * complete` status line, `read_file`'s `[read_file path=… complete]` header,
 * and `read_artifact`'s `[lines 401-800 of 900. …]` footer (it writes none
 * when it returned the whole file). A result the bridge cut counts for
 * nothing, and neither does a rerouted read or a reader that gives no
 * account.
 */
function readDeliveries(tool: string, args: Record<string, unknown>, text: string): ReadDelivery[] {
  if (OUTPUT_CUT.test(text)) return [];
  const delivery = (
    path: string,
    whole: boolean,
    start: string | undefined,
    end: string | undefined,
    total: string | undefined,
  ): ReadDelivery => ({
    path,
    whole,
    ...(start && end ? { range: [Number(start), Number(end)] as [number, number] } : {}),
    ...(total && total !== '?' ? { totalLines: Number(total) } : {}),
  });
  if (tool === 'read_files' || tool === 'read_artifacts') {
    // The status lines sit above the first file section. A file's own text
    // can hold a line shaped like one.
    const summary = text.split('\n\n', 1)[0] ?? '';
    const status = /^\d+ OK (.+?) lines=(?:none|(\d+)-(\d+))(?: totalLines=(\d+|\?))?( .*)?$/gm;
    return [...summary.matchAll(status)].map((m) =>
      delivery(m[1]!.trim(), /(?:^| )complete(?: |$)/.test(m[5] ?? ''), m[2], m[3], m[4]),
    );
  }
  const path = describeToolEvidence(tool, args).ref;
  if (!path) return [];
  if (tool === 'read_file') {
    const header =
      /^\[read_file path=.* lines=(?:none|(\d+)-(\d+)) totalLines=(\d+|\?)( complete)?\]\n/.exec(
        text,
      );
    return header ? [delivery(path, header[4] !== undefined, header[1], header[2], header[3])] : [];
  }
  if (tool === 'read_artifact') {
    const slice = /\n\n\[lines (\d+)-(\d+) of (\d+)\.[^\n]*\]\s*$/.exec(text);
    if (slice) return [delivery(path, false, slice[1], slice[2], slice[3])];
    const sliced = ['startLine', 'endLine', 'lines', 'head', 'tail'].some(
      (key) => args[key] !== undefined,
    );
    return sliced || text.startsWith('[Rerouted ') ? [] : [{ path, whole: true }];
  }
  return [];
}

/** Up to four files to open, as the parenthetical a refusal names them in. */
function fileList(files: readonly string[]): string {
  const named = files.slice(0, 4).map((f) => `\`${f}\``);
  return named.length > 0 ? ` (${named.join(', ')})` : '';
}

/** `a`, `b` and `c`, each in backticks. */
function namedFiles(files: readonly string[]): string {
  const shown = files.slice(0, 4).map((f) => `\`${f}\``);
  if (files.length > shown.length) shown.push(`${files.length - shown.length} more`);
  return shown.length > 1
    ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
    : (shown[0] ?? '');
}

/** The text a document write carries, as prose sentences. */
function documentWriteText(tool: string, args: Record<string, unknown>): string | null {
  if (tool === 'slide_insert') {
    const bullets = Array.isArray(args.bullets)
      ? args.bullets.filter((b): b is string => typeof b === 'string')
      : [];
    return [str(args.title) ?? '', ...bullets].filter(Boolean).join('\n');
  }
  return typeof args.text === 'string' ? args.text : null;
}

function withoutMarkers(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'slide_insert') {
    return {
      ...args,
      ...(typeof args.title === 'string'
        ? { title: removeCitationMarkers(args.title).trim() }
        : {}),
      ...(Array.isArray(args.bullets)
        ? {
            bullets: args.bullets.map((b) =>
              typeof b === 'string' ? removeCitationMarkers(b).trim() : b,
            ),
          }
        : {}),
    };
  }
  return typeof args.text === 'string' ? { ...args, text: removeCitationMarkers(args.text) } : args;
}

export class EvidenceLedger {
  private readonly entries = new Map<number, Entry>();
  private readonly byKey = new Map<string, number>();
  private next: number;
  /** Numbers at or below this were issued before this process: real, but their text is gone. */
  private readonly floor: number;
  private given = '';
  /** Given text that holds for the whole session; see `setSessionGiven`. */
  private sessionGiven = '';
  /** Whether the project holds code; see `setCodeProject`. */
  private codeProject = false;
  /** Whether a write is refused for facts it does not cite; see `setStrict`. */
  private strict = false;
  /** How much of each source file the session has been shown; see `shownInFull`. */
  private readonly delivered = new Map<
    string,
    { whole: boolean; ranges: Array<[number, number]>; totalLines?: number }
  >();
  /** The numbers each prose file's own source list defines, from its last save here. */
  private readonly ownNumbers = new Map<string, ReadonlySet<number>>();
  private turnStart: number;
  /** Consecutive refusals by write target, spanning task continuation turns. */
  private readonly refusals = new Map<string, number>();
  private readonly unverifiedWrites: SentenceGrounding[] = [];
  private readonly unverifiedPlaces = new Set<string>();
  private lookupTools: string[] = [];
  private readerTools: string[] = [];
  private workspacePaths: string[] = [];
  private lookupPreference: FactualLookupPreference = 'default';

  constructor(opts: { floor?: number } = {}) {
    this.floor = opts.floor ?? 0;
    this.next = this.floor + 1;
    this.turnStart = this.next;
  }

  /** Continue a session's numbering after a restart. */
  static fromMessages(messages: readonly ChatMessage[]): EvidenceLedger {
    let floor = 0;
    for (const message of messages) {
      for (const item of message.grounding?.evidence ?? []) floor = Math.max(floor, item.n);
    }
    const ledger = new EvidenceLedger({ floor });
    // Task continuations rebuild this object from the durable transcript.
    // Recover each target's consecutive grounding refusals or the bounded
    // guard silently restarts at zero on every continuation—the exact loop
    // it is meant to stop. Successful writes reset only their own target.
    for (const message of messages) {
      for (const call of message.toolCalls ?? []) {
        const place =
          PROSE_FILE_WRITE_TOOLS.has(call.name) || PROSE_FILE_EDIT_TOOLS.has(call.name)
            ? call.path
            : DOCUMENT_WRITE_TOOLS.has(call.name)
              ? 'the document'
              : undefined;
        if (!place) continue;
        const key = writeRefusalKey(call.name, place);
        if (call.success) {
          ledger.refusals.delete(key);
        } else if (isGroundingWriteRefusal(call.errorMessage)) {
          const refused = ledger.refusals.get(key) ?? 0;
          ledger.refusals.set(key, Math.min(MAX_WRITE_REFUSALS, refused + 1));
        }
      }
    }
    return ledger;
  }

  /**
   * Start a turn. `given` is everything the person has said in the
   * session: their own facts need no citation.
   */
  beginTurn(given: string): void {
    this.given = given;
    this.turnStart = this.next;
    this.unverifiedWrites.length = 0;
    this.unverifiedPlaces.clear();
  }

  /**
   * What counts as given for every turn of the session. A task step session
   * is started by the runtime, not the person, so `beginTurn` may never run
   * for it, and without this its own task title read as an unsourced quote.
   */
  setSessionGiven(given: string): void {
    this.sessionGiven = given;
  }

  /**
   * A project that holds code checks no names, quotation-mark spans or line
   * locators. Names there are identifiers, which the check already skips,
   * and Title Case is a label; a quoted span is the reviewer's own wording;
   * a line number is worked out from a diff, not read in one. Every other
   * number and date is still checked. See `GroundOptions`.
   */
  setCodeProject(holdsCode: boolean): void {
    this.codeProject = holdsCode;
  }

  /**
   * Strict is the gezel's own "Always cite" setting: a write stating facts no
   * evidence shows is refused, and the first one is sent to research when
   * nothing was looked up yet. Otherwise (factual mode by role, task or
   * document surface) a write is refused only when it misuses evidence: a
   * citation number that does not exist, or a cited source that does not show
   * the detail. Uncited facts go through and the reply lists them. Refusing
   * them sent a topic-only deck on an install with no web research back to
   * the person for source files twice (1.26339.116 release audit).
   */
  setStrict(strict: boolean): void {
    this.strict = strict;
  }

  /** Number one piece of evidence; the same text from the same place keeps its number. */
  add(
    kind: Entry['kind'],
    text: string,
    meta: Partial<Pick<Entry, 'title' | 'ref' | 'tool' | 'query' | 'files' | 'shown'>> = {},
  ): number {
    const key = `${kind}\u0000${meta.tool ?? ''}\u0000${meta.ref ?? meta.title ?? ''}\u0000${text.length}\u0000${text.slice(0, 400)}`;
    const existing = this.byKey.get(key);
    if (existing !== undefined) return existing;
    const n = this.next++;
    this.entries.set(n, { n, text, kind, ...meta });
    this.byKey.set(key, n);
    return n;
  }

  get size(): number {
    return this.entries.size;
  }

  check(text: string, alsoGiven = ''): TextGrounding {
    return groundText(text, [...this.entries.values()], {
      given: [this.sessionGiven, this.given, alsoGiven].filter(Boolean).join('\n'),
      opaque: (n) => n <= this.floor,
      names: !this.codeProject,
      quotes: !this.codeProject,
      lineLocators: !this.codeProject,
    });
  }

  private noteDeliveries(tool: string, args: Record<string, unknown>, text: string): void {
    for (const read of readDeliveries(tool, args, text)) {
      const seen = this.delivered.get(read.path) ?? { whole: false, ranges: [] };
      seen.whole ||= read.whole;
      if (read.range) seen.ranges.push(read.range);
      if (read.totalLines !== undefined) seen.totalLines = read.totalLines;
      this.delivered.set(read.path, seen);
    }
  }

  /**
   * Whether the session has been shown every line of a source file: one read
   * returned it whole, or the ranges it has read cover it end to end. A file
   * whose reader gave no account of itself is not counted.
   */
  private shownInFull(file: string): boolean {
    const seen = this.delivered.get(file);
    if (!seen) return false;
    if (seen.whole) return true;
    if (seen.totalLines === undefined) return false;
    let next = 1;
    for (const [start, end] of [...seen.ranges].sort((a, b) => a[0] - b[0])) {
      if (start > next) return false;
      next = Math.max(next, end + 1);
    }
    return next > seen.totalLines;
  }

  /** The `[n]` header for an evidence tool's result, or null for any other tool. */
  labelToolResult(
    tool: string,
    args: Record<string, unknown>,
    text: string,
    source?: { thirdParty: boolean },
  ): string | null {
    if (!isEvidenceTool(tool, source) || !text.trim()) return null;
    this.noteDeliveries(tool, args, text);
    const structured = structuredToolEvidence(tool, text);
    if (structured.length > 0) {
      return structured
        .map((item) => {
          const n = this.add('tool', item.text, {
            tool,
            title: item.title,
            ...(item.ref ? { ref: item.ref } : {}),
          });
          return evidenceLabel(n, tool, item.title);
        })
        .join('\n');
    }
    const meta = describeToolEvidence(tool, args, text);
    if (CALCULATION_TOOLS.has(tool)) {
      const counts = calculationEvidence(args, text, [
        this.sessionGiven,
        this.given,
        ...[...this.entries.values()].map((entry) => entry.text),
      ]);
      if (counts === null) return null;
      const n = this.add('tool', counts, {
        tool,
        ...meta,
        ...(counts === text ? {} : { shown: text }),
      });
      return evidenceLabel(n, tool, meta.title);
    }
    // A page read opens with its address (`wikipedia_read`: "# Title\nhttps://…").
    if (!meta.ref && (tool === 'wikipedia_read' || tool === 'fetch_url')) {
      const url = /^https?:\/\/\S+$/m.exec(text.slice(0, 600))?.[0];
      if (url) meta.ref = url;
    }
    const n = this.add('tool', text, { tool, ...meta });
    return evidenceLabel(n, tool, meta.title);
  }

  /**
   * Check text bound for the person's document. Refuses it while a
   * sentence states a detail no evidence shows, up to
   * {@link MAX_WRITE_REFUSALS} times per tool per turn; after that the
   * write goes through and the reply carries a warning, because a turn
   * that can never write anything is worse than one the person is told
   * to check. Markers are removed before the text reaches the document.
   */
  checkDocumentWrite(
    tool: string,
    args: Record<string, unknown>,
  ): { kind: 'reject'; error: string } | { kind: 'allow'; args: Record<string, unknown> } | null {
    if (!DOCUMENT_WRITE_TOOLS.has(tool)) return null;
    const text = documentWriteText(tool, args);
    if (!text?.trim()) return null;
    const refusal = this.refuseUngrounded(tool, this.check(text), {
      verb: 'inserted',
      again: 'insert again, citing each fact as [n]',
      place: 'the document',
    });
    return refusal ?? { kind: 'allow', args: withoutMarkers(tool, args) };
  }

  /**
   * Check a prose file before it is saved. `[n]` numbers mean nothing in a
   * file, so each fact is checked against all the evidence rather than what a
   * marker names, and the content is saved as written.
   */
  checkProseFileWrite(
    tool: string,
    args: Record<string, unknown>,
  ): { kind: 'reject'; error: string } | { kind: 'allow'; args: Record<string, unknown> } | null {
    if (!PROSE_FILE_WRITE_TOOLS.has(tool)) return null;
    const path = typeof args.path === 'string' ? args.path : undefined;
    if (!isProseFile(path) || typeof args.content !== 'string' || !args.content.trim()) return null;
    const refusal = this.refuseUngrounded(tool, this.check(removeCitationMarkers(args.content)), {
      verb: 'saved',
      again: 'save again',
      place: path!,
    });
    if (refusal) return refusal;
    const content = this.withSourceList(args.content);
    this.ownNumbers.set(path!, new Set(sourceListReferences(content).keys()));
    return content === args.content ? null : { kind: 'allow', args: { ...args, content } };
  }

  /**
   * Check the new text of an edit to a prose file. What the edit replaces is
   * already in the file, so restating it needs no source. The check never sees
   * the rest of the file, so a source goes beside the sentence that cites it
   * rather than into a list.
   */
  checkProseFileEdit(
    tool: string,
    args: Record<string, unknown>,
  ): { kind: 'reject'; error: string } | { kind: 'allow'; args: Record<string, unknown> } | null {
    if (!PROSE_FILE_EDIT_TOOLS.has(tool)) return null;
    const path = typeof args.path === 'string' ? args.path : undefined;
    if (!isProseFile(path) || typeof args.replace !== 'string' || !args.replace.trim()) return null;
    const before = typeof args.find === 'string' ? args.find : '';
    const refusal = this.refuseUngrounded(
      tool,
      this.check(removeCitationMarkers(args.replace), removeCitationMarkers(before)),
      { verb: 'saved', again: 'make the edit again', place: path! },
    );
    if (refusal) return refusal;
    const own = this.numbersDefinedIn(path!);
    if (!own) return null;
    const kept = new Set([...own, ...markerNumbers(before)]);
    const replace = this.markersWrittenOut(args.replace, (n) => kept.has(n));
    return replace === args.replace ? null : { kind: 'allow', args: { ...args, replace } };
  }

  /**
   * The numbers a file's own source list defines, from when this session last
   * saved it or read it. Null when it has done neither: then a number in an
   * edit may be the file's or this session's, and it is left alone.
   */
  private numbersDefinedIn(path: string): ReadonlySet<number> | null {
    const saved = this.ownNumbers.get(path);
    if (saved) return saved;
    const read = [...this.entries.values()].filter(
      (entry) => entry.ref === path && WORKSPACE_SOURCE_READERS.includes(entry.tool ?? ''),
    );
    if (read.length === 0) return null;
    return new Set(read.flatMap((entry) => [...sourceListReferences(entry.text).keys()]));
  }

  /**
   * A model told to name sources in files still writes `[3]`, and a reader
   * of the file has no conversation to look 3 up in. Give the numbers their
   * sources at the foot of the file, unless it already lists its own.
   */
  private withSourceList(original: string): string {
    const ownList = OWN_SOURCE_LIST.exec(original);
    if (ownList) return this.withLedgerMarkersWrittenOut(original, ownList.index);
    // A marker for a number this session never issued points at nothing in
    // the file either; drop it rather than list a source that does not exist.
    const known = (n: number) => this.entries.has(n) || n <= this.floor;
    const content = original
      .split('\n')
      .map((line) =>
        line.replace(MARKER_WITH_SPACE, (marker) => {
          const inner = /\[([^\]]+)\]/.exec(marker)?.[1] ?? '';
          return parseCitationNumbers(inner).some(known) ? marker : '';
        }),
      )
      .join('\n');
    const cited = new Set<number>();
    for (const sentence of this.check(content).sentences) {
      for (const n of sentence.cites) if (this.entries.has(n)) cited.add(n);
    }
    if (cited.size === 0) return content;
    const lines = [...cited]
      .sort((a, b) => a - b)
      .map((n) => {
        const entry = this.entries.get(n)!;
        const name = entry.title ?? entry.ref ?? `Result of ${entry.tool ?? 'a search'}`;
        const link = entry.ref && entry.ref !== name ? ` — ${entry.ref}` : '';
        return `[${n}] ${name}${link}`;
      });
    return `${content.trimEnd()}\n\n## Sources\n\n${lines.join('\n')}\n`;
  }

  /**
   * A file with its own Sources list can still carry this session's numbers:
   * `[5]` beside a list that stops at 2, or `[13]` beside a list with no
   * numbers. Nothing in the file says what they mean, so its reader, and a
   * task's `claimsGrounded` gate, sees a citation to nothing (5 of 48 Gemma
   * deliverables, 2026-11-01). Each number this session issued that the
   * file's own list does not define is written out as the source it stands
   * for, `(source: path)`; one without a source is dropped.
   */
  private withLedgerMarkersWrittenOut(original: string, listStart: number): string {
    const own = sourceListReferences(original);
    const body = this.markersWrittenOut(original.slice(0, listStart), (n) => own.has(n));
    return body + original.slice(listStart);
  }

  /** Text with each number this session issued, and the file does not define, written out. */
  private markersWrittenOut(text: string, definedInFile: (n: number) => boolean): string {
    return text.replace(MARKER_WITH_SPACE, (marker) => {
      const numbers = markerNumbers(marker);
      const ours = (n: number) => !definedInFile(n) && this.entries.has(n);
      if (!numbers.some(ours)) return marker;
      const kept = numbers.filter((n) => !ours(n));
      const refs = [
        ...new Set(
          numbers.flatMap((n) => {
            const entry = ours(n) ? this.entries.get(n) : undefined;
            return entry?.files ?? (entry?.ref ? [entry.ref] : []);
          }),
        ),
      ];
      const space = /^[ \t]*/.exec(marker)?.[0] ?? '';
      const parts = [
        ...(kept.length > 0 ? [`[${kept.join(', ')}]`] : []),
        ...(refs.length > 0 ? [`(source: ${refs.join('; ')})`] : []),
      ];
      return parts.length > 0 ? `${space || ' '}${parts.join(' ')}` : '';
    });
  }

  /**
   * What to do about a refused write. Gemma 4 31B, told only to "look it
   * up", told the person it had no sources and asked for some, with
   * `wikipedia_search` on its roster; naming the tools, and the next call,
   * is what turns a refusal into research.
   *
   * A source file is named for a re-read only while the session has not been
   * shown all of it. A reviewer that had every patch record in full was sent
   * back to read four of them for line numbers no diff states, six times in
   * one run, while its gate told it to write next and read nothing
   * (docblocks PR #58, 2026-11-17).
   */
  private remedy(again: string, target?: string): string {
    const reread = this.workspaceReread(target);
    if (reread) {
      const lookups = this.lookupTools.map((t) => `\`${t}\``).join(', ');
      const shown = reread.files.filter((f) => this.shownInFull(f));
      const unread = reread.files.filter((f) => !this.shownInFull(f));
      const one = shown.length === 1;
      if (shown.length > 0 && unread.length === 0) {
        const elsewhere = lookups
          ? ` If another source could state one, look it up with ${lookups} first.`
          : '';
        return `You have already read ${namedFiles(shown)} in full, and ${one ? 'it does' : 'they do'} not state these details, so reading ${one ? 'it' : 'them'} again will not help. Remove each of these, or say in the text that it could not be verified, then ${again}.${elsewhere}`;
      }
      const others = lookups ? ` (for anything the project files do not hold: ${lookups})` : '';
      const already =
        shown.length > 0
          ? ` You have already read ${namedFiles(shown)} in full, and ${one ? 'it does' : 'they do'} not state these details.`
          : '';
      return `Do not ${again} yet. Your next tool call must be \`${reread.reader}\` on the source file that states the missing detail${fileList(unread)}${others}. Use what it returns before writing again.${already} Remove anything the files do not support, or say in the text that it could not be verified.`;
    }
    const [first, ...rest] = this.lookupTools;
    if (!first) {
      return `Remove each of these, or say in the text that it could not be verified, then ${again}. If the person can give you a source, ask for it.`;
    }
    const others = rest.length > 0 ? ` (also: ${rest.map((t) => `\`${t}\``).join(', ')})` : '';
    const call =
      this.lookupPreference === 'knowledge' && first === 'search'
        ? '`search({ query: "<subject>", sources: ["knowledge"] })`'
        : `\`${first}\``;
    return `Do not ${again} yet. Your next tool call must be ${call} for the missing subject${others}. Use its returned evidence before writing again. Remove anything the results do not support, or say in the text that it could not be verified. Do not ask the person for sources you can look up yourself.`;
  }

  /**
   * A writer that has collected no evidence cannot repair a rejected factual
   * write by trying the same write again. Keep this deliberately shorter than
   * the first refusal: tiny models attend better to one forced next action.
   */
  private researchFirstRemedy(tool: string, target?: string): string {
    const reread = this.workspaceReread(target);
    if (reread) {
      return `Not saved: no source evidence has been collected. Do not call \`${tool}\` again yet. Your next tool call must be \`${reread.reader}\`${fileList(reread.files)}. Use what it returns before writing.`;
    }
    const first = this.lookupTools[0];
    if (!first) return this.remedy('write again', target);
    const call =
      this.lookupPreference === 'knowledge' && first === 'search'
        ? '`search({ query: "<subject>", sources: ["knowledge"] })`'
        : `\`${first}\``;
    return `Not saved: no source evidence has been collected. Do not call \`${tool}\` again yet. Your next tool call must be ${call}. Use its returned evidence before writing.`;
  }

  /**
   * The reader to name when this writer's sources are project files: its
   * evidence so far came from a workspace reader, or the conversation names
   * the files. Sending such a writer to `search` re-acquires text it already
   * had, or finds nothing: 92 recoveries narrowed to `search` across 28
   * workspace-sourced trials before this existed (2026-10-06 review).
   */
  private workspaceReread(target?: string): { reader: string; files: string[] } | null {
    const reader = this.readerTools[0];
    if (!reader) return null;
    const read = [...this.entries.values()]
      .filter((e) => e.tool !== undefined && WORKSPACE_SOURCE_READERS.includes(e.tool))
      .map((e) => e.ref ?? e.title)
      .filter((p): p is string => typeof p === 'string' && p !== '');
    const isTarget = (f: string) =>
      target !== undefined && f.split('/').pop() === target.split('/').pop();
    const named = mentionedSourceFiles(this.given)
      .map((f) => this.workspacePathFor(f))
      .filter((f) => !isTarget(f));
    if (read.length === 0 && named.length === 0) return null;
    return { reader, files: [...new Set([...read, ...named])].filter((f) => !isTarget(f)) };
  }

  /**
   * The session's workspace files, so a refusal names a source where it is.
   * "The evidence files are in evidence/ — timeline.md, metrics.csv, …" left
   * the refusal asking for `read_file` on `timeline.md`; LFM2.5 read all five
   * bare names, got five "not found", and the turn was stopped (incident
   * postmortem, 2026-10-14).
   */
  setWorkspaceFiles(paths: Iterable<string>): void {
    this.workspacePaths = [...paths];
  }

  /** The one workspace path a bare file name refers to, else the name as given. */
  private workspacePathFor(file: string): string {
    if (this.workspacePaths.includes(file)) return file;
    const matches = this.workspacePaths.filter((p) => p.split('/').pop() === file);
    return matches.length === 1 ? matches[0]! : file;
  }

  /** The lookup tools this session has, in the order to try them. */
  setLookupTools(
    toolNames: Iterable<string>,
    preference: FactualLookupPreference = 'default',
  ): void {
    const available = new Set(toolNames);
    this.lookupPreference = preference;
    this.lookupTools = factualLookupTools(available, preference);
    this.readerTools = WORKSPACE_SOURCE_READERS.filter((t) => available.has(t));
  }

  /**
   * Refuse a write whose sentences state facts no evidence shows, up to
   * {@link MAX_WRITE_REFUSALS} times per tool per turn; after that it goes
   * through and the reply says so.
   */
  private refuseUngrounded(
    tool: string,
    grounding: TextGrounding,
    words: { verb: string; again: string; place: string },
  ): { kind: 'reject'; error: string } | null {
    const refusalKey = writeRefusalKey(tool, words.place);
    const problems = groundingProblems(grounding);
    if (problems.length === 0) {
      this.refusals.delete(refusalKey);
      return null;
    }
    const refused = this.refusals.get(refusalKey) ?? 0;
    if (!this.strict) return this.refuseMisusedEvidence(tool, problems, refusalKey, refused, words);
    const blocking = problems.filter(blocksWrite);
    // At zero evidence, a detailed sentence-by-sentence critique invites a
    // model to redraft from memory. Give the only productive next action on
    // the first rejection. Keep counting these attempts so that once evidence
    // arrives the ordinary bounded guard can still fail open instead of
    // trapping a long-running task.
    if (
      this.entries.size === 0 &&
      (this.lookupTools.length > 0 || this.workspaceReread(words.place) !== null)
    ) {
      this.refusals.set(refusalKey, Math.min(MAX_WRITE_REFUSALS, refused + 1));
      log.warn(`${tool} blocked: no evidence collected`);
      return { kind: 'reject', error: this.researchFirstRemedy(tool, words.place) };
    }
    if (blocking.length === 0 && problems.length < NAME_ONLY_REFUSAL_THRESHOLD) {
      log.info(
        `${tool} wrote ${problems.length} sentence(s) with unsourced names; noted, not refused`,
      );
      this.refusals.delete(refusalKey);
      this.unverifiedWrites.push(...problems);
      this.unverifiedPlaces.add(words.place);
      return null;
    }
    if (refused < MAX_WRITE_REFUSALS) {
      this.refusals.set(refusalKey, refused + 1);
      log.info(
        `refused ${tool}: ${problems.length} ungrounded sentence(s) (refusal ${refused + 1}/${MAX_WRITE_REFUSALS})`,
      );
      return {
        kind: 'reject',
        error: [
          `Not ${words.verb}: ${problems.length === 1 ? 'one sentence states' : `${problems.length} sentences state`} facts that no evidence in this conversation shows.`,
          describeGroundingProblems(problems),
          this.remedy(words.again, words.place),
        ].join('\n'),
      };
    }
    log.warn(`${tool} wrote ${problems.length} ungrounded sentence(s) after ${refused} refusals`);
    // A later rewrite must earn its own bounded set of checks. This also
    // keeps an unrelated request in a later turn from inheriting a permanently
    // fail-open tool merely because it writes to the same path.
    this.refusals.delete(refusalKey);
    this.unverifiedWrites.push(...problems);
    this.unverifiedPlaces.add(words.place);
    return null;
  }

  /**
   * The default write check: refuse once for evidence that was misused, and
   * let everything else through as an unverified note on the reply.
   */
  private refuseMisusedEvidence(
    tool: string,
    problems: SentenceGrounding[],
    refusalKey: string,
    refused: number,
    words: { verb: string; again: string; place: string },
  ): { kind: 'reject'; error: string } | null {
    const misused = problems.filter(
      (s) => (s.status === 'bad-citation' || s.status === 'unsupported') && blocksWrite(s),
    );
    if (misused.length === 0 || refused >= MAX_WRITE_REFUSALS) {
      if (misused.length > 0) {
        log.warn(`${tool} wrote ${misused.length} miscited sentence(s) after ${refused} refusals`);
      }
      this.refusals.delete(refusalKey);
      this.unverifiedWrites.push(...problems);
      this.unverifiedPlaces.add(words.place);
      return null;
    }
    this.refusals.set(refusalKey, refused + 1);
    log.info(
      `refused ${tool}: ${misused.length} miscited sentence(s) (refusal ${refused + 1}/${MAX_WRITE_REFUSALS})`,
    );
    return {
      kind: 'reject',
      error: [
        `Not ${words.verb}: ${misused.length === 1 ? 'one sentence cites' : `${misused.length} sentences cite`} evidence that does not show what it says.`,
        describeGroundingProblems(misused),
        `Fix or remove those citations: cite only an [n] whose evidence shows the detail, or drop the citation and keep the sentence if you are sure of it. Then ${words.again.split(',')[0]}.`,
      ].join('\n'),
    };
  }

  /** Bridge hooks for every bridge in the session. */
  hooks(): ToolGroundingHooks {
    return {
      checkWrite: (tool, args) =>
        this.checkDocumentWrite(tool, args) ??
        this.checkProseFileWrite(tool, args) ??
        this.checkProseFileEdit(tool, args),
      labelEvidence: (tool, args, text, source) => this.labelToolResult(tool, args, text, source),
    };
  }

  /**
   * Sentences written into the document unverified since the last call.
   * A turn can commit several assistant messages; each write is reported
   * on exactly one of them.
   */
  takeUnverifiedWrites(): { sentences: SentenceGrounding[]; places: string[] } {
    const places = [...this.unverifiedPlaces];
    this.unverifiedPlaces.clear();
    return { sentences: this.unverifiedWrites.splice(0), places };
  }

  /**
   * The grounding record for a reply: the evidence it cites plus whatever
   * the turn added, what the check found in it, and any `unverifiedWrites`
   * the reply is reporting.
   */
  grounding(
    reply: string,
    unverifiedWrites: readonly SentenceGrounding[] = [],
  ): MessageGrounding | undefined {
    const result = this.check(reply);
    const cited = new Set(result.sentences.flatMap((s) => s.cites));
    const shown = [...this.entries.values()].filter((e) => cited.has(e.n) || e.n >= this.turnStart);
    if (shown.length === 0 && cited.size === 0 && unverifiedWrites.length === 0) return undefined;
    const evidence: GroundingEvidence[] = shown
      .sort((a, b) => a.n - b.n)
      .map((e) => ({
        n: e.n,
        kind: e.kind,
        ...(e.title ? { title: e.title.slice(0, 300) } : {}),
        ...(e.ref ? { ref: e.ref.slice(0, 1000) } : {}),
        ...(e.tool ? { tool: e.tool } : {}),
        ...(e.query ? { query: e.query } : {}),
        excerpt: (e.shown ?? e.text).slice(0, EXCERPT_CHARS),
      }));
    const problems = [...unverifiedWrites, ...groundingProblems(result)].slice(0, 20);
    return {
      evidence,
      counts: {
        supported: result.counts.supported,
        cited: result.counts.cited,
        unattributed: result.counts.unattributed,
        uncited: result.counts.uncited,
        unsupported: result.counts.unsupported,
        badCitation: result.counts['bad-citation'],
      },
      problems: problems.map((p) => ({
        text: p.text.slice(0, 500),
        status: p.status as 'uncited' | 'unsupported' | 'bad-citation',
        missing: p.missing.slice(0, 12),
      })),
    };
  }
}
