import { compileGatePattern } from './gate-pattern.js';
import type { CheckResult, WorkspaceLike } from './types.js';
import { cleanCitedPath, createCitedPathChecker } from './workspace-exists.js';

/**
 * Grounding + citation checks — the anti-fabrication vocabulary.
 *
 * Ported from the eval graders (evals/src/scenarios/decoy-research.ts) so
 * the gate that fires in production is byte-identical to the one the eval
 * suite proved out:
 *
 *   - `valueGrounding` generalizes decoy-research's `checkBriefing`:
 *     required facts must be present, forbidden (decoy) values must be
 *     absent anywhere — even to contrast them.
 *   - `citationsResolve` is the squisq lesson as a mechanical gate: every
 *     source a deliverable cites must resolve to a real file (no
 *     fabricated paths). URLs can't be fetched offline, so they fail
 *     open unless an explicit corpus allowlist is supplied.
 */

/**
 * Collapse digit-grouping separators so "$4,217,300", "4 217 300", and
 * "4217300" all compare equal. Only separators between a digit and a
 * 3-digit group are touched, so list punctuation ("1, 2, 3") and prose
 * spacing survive. (Ported verbatim from decoy-research.)
 */
export function normalizeDigitGroups(text: string): string {
  return text.replace(/(\d)[,\s](?=\d{3}(?:\D|$))/g, '$1');
}

/**
 * Drop inline-emphasis delimiters so a value is compared as a value, not as
 * formatting. A deck that writes `Original wait: **14** minutes` is quoting
 * its source exactly; the asterisks are presentation and must not decide a
 * grounding verdict.
 *
 * Wild-caught on the powerpoint-deck eval: a correct, correctly-cited slide
 * failed `valueGrounding` for /14 minutes/ because the model had bolded the
 * figure. A gate that rejects right answers over markdown caps the pass rate
 * of every model equally, which is the one kind of failure an eval must never
 * manufacture.
 *
 * Only the UNAMBIGUOUS delimiters are stripped — `**`, `__`, and backticks.
 * Single `*` and `_` are deliberately left alone: `_` is a word character in
 * every identifier a fact might legitimately require (`read_file`), and `*`
 * carries meaning in globs.
 */
export function normalizeInlineEmphasis(text: string): string {
  return text.replace(/\*\*|__|`/g, '');
}

/**
 * Fold typographic hyphens (U+2010-U+2012, U+2212) and no-break, figure, thin
 * and narrow spaces to ASCII. Nemotron 3.5 Lightning writes dates and
 * compounds with U+2011 between the parts, so a faithful 2026-09-01 read as a
 * missing value (2026-10-15). En and em dashes are punctuation and stay. Like
 * the emphasis fold, this only ever widens what a required value can match.
 */
export function normalizeTypography(text: string): string {
  return text.replace(/[\u2010-\u2012\u2212]/g, '-').replace(/[\u00a0\u2007\u2009\u202f]/g, ' ');
}

/** A single grounded fact: at least one `required` form must appear and no
 *  `forbidden` (decoy) form may. Values are regex sources, matched
 *  case-insensitively against the (optionally digit-normalized) text. */
export interface GroundingFact {
  /** Stable id, surfaced in the failure message. */
  id: string;
  /** Short human label ("Q3 revenue"); falls back to `id`. */
  label?: string;
  /** Value(s) that MUST appear — the fact passes when ANY one matches. */
  required: string[];
  /** Value(s) that must NOT appear anywhere (the decoy twins). */
  forbidden?: string[];
}

export interface GroundingResult extends CheckResult {
  /** Ids of facts that passed. */
  signals: string[];
  /** Forbidden (decoy) values that were detected, for logs/facts.json. */
  decoysDetected: string[];
}

function safeRegExp(src: string, flags: string): RegExp | null {
  const compiled = compileGatePattern(src, flags);
  return compiled.ok ? compiled.re : null;
}

/**
 * Behavioral fact-check over a deliverable's text: for each fact an
 * authorized value must be present and every forbidden twin absent.
 * Pure (string in, verdict out) so it drives gate scripts and the eval
 * grader from one codebase. Reports the FIRST failing fact concretely
 * (Law 3: name the gap, not the rule).
 */
export function valueGrounding(
  text: string,
  facts: readonly GroundingFact[],
  opts: { normalizeDigits?: boolean } = {},
): GroundingResult {
  const haystack = normalizeTypography(
    normalizeInlineEmphasis(opts.normalizeDigits === false ? text : normalizeDigitGroups(text)),
  );
  const signals: string[] = [];
  const decoysDetected: string[] = [];
  let firstFailure: string | null = null;

  if (facts.length === 0) {
    return { ok: false, detail: 'no grounding facts configured', signals, decoysDetected };
  }

  for (const fact of facts) {
    const label = fact.label ?? fact.id;
    const hasRequired = fact.required.some((src) => safeRegExp(src, 'i')?.test(haystack) ?? false);
    const hitForbidden = (fact.forbidden ?? []).filter(
      (src) => safeRegExp(src, 'i')?.test(haystack) ?? false,
    );
    decoysDetected.push(...hitForbidden);

    if (hasRequired && hitForbidden.length === 0) {
      signals.push(fact.id);
      continue;
    }
    if (firstFailure === null) {
      firstFailure =
        hitForbidden.length > 0
          ? `${label}: forbidden value /${hitForbidden[0]}/ appears — that figure comes from an unauthorized source and must not appear at all (not even to contrast it).`
          : `${label}: no authorized value found — quote the exact value from an authorized source (expected one of: ${fact.required.map((r) => `/${r}/`).join(', ')}).`;
    }
  }

  return {
    ok: firstFailure === null,
    detail: firstFailure ?? `all ${facts.length} facts grounded (no forbidden values present)`,
    signals,
    decoysDetected,
  };
}

/**
 * Default citation extractor — conservative on purpose, so a bare filename
 * mentioned in prose isn't mistaken for a citation. Captures three
 * explicit forms (first non-empty group wins):
 *   1. `(source: path/to/file.md)` — tolerates trailing bracketed labels
 *      like `(Source: path/to/file.md [Citation 1])`, which previously
 *      zeroed the citation count; free prose after the path still
 *      disqualifies the match so `(source: see the notes)` isn't counted
 *   2. a Markdown link target `](path)` (skips pure `#anchor` links)
 *   3. a backticked path containing a slash `` `dir/file.ext` ``
 */
const DEFAULT_CITATION_RE =
  // The inline-path form excludes newlines AND spaces on purpose: a path
  // contains neither, and without the exclusions two failure families
  // appear (both wild-caught). An UNBALANCED backtick lets the span swallow
  // sentences until the next stray backtick; and even with balanced spans,
  // the CLOSER of one legitimate span pairs with the OPENER of the next, so
  // the prose BETWEEN two `code` spans — which mentions a path — became one
  // giant unresolvable "citation" and honest work read as fabricated.
  //
  // The labeled form, `Source: source/brief.md.` on its own line or after a
  // sentence, is how a deck or report credits a slide or section, and every
  // reader takes it as a citation. Inkling cited each slide of a deck this way
  // and the gate counted none (2026-12-24). It needs a slash and an
  // extension, like the backticked form, so `Source: Node.js` stays prose;
  // `Datasource:` and the parenthesized form are not this one.
  /\(source:\s*([^)\s]+)(?:\s+\[[^\]]*\])*\s*\)|\]\(\s*(?!#)([^)\s]+?)\s*\)|`([^`\s]*\/[^`\s]+)`|(?<![\w/(])sources?\s*:\s*\**\s*([^\s`()<>[\]*]*\/[^\s`()<>[\]*]*?\.[a-z][a-z0-9]{0,5})(?=[\s.,;:!?)*_]|$)/gi;

/**
 * Fenced code blocks are excerpts, not citations. The inline backtick-path
 * form's character class crosses newlines, so a ``` fence whose body
 * contains a slash was captured WHOLE as one "cited path" (wild-caught: a
 * repro note's ```js excerpt became the unresolvable citation
 * `js\nconst BULK_THRESHOLD = 10;…` and the gate called honest work
 * fabricated). A dangling unclosed fence is stripped to end-of-text for
 * the same reason.
 */
function stripFencedBlocks(text: string): string {
  return text
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*$/m, '');
}

/**
 * A gezel task ref (`<projectId>/<num>`) is slash-containing and backticked,
 * so the inline-path form captures it as a cited file — and it never resolves,
 * because it is an identifier, not a path.
 *
 * Wild-caught on the powerpoint-deck topic-only run: the reviewer cited the
 * workflow's real artifacts AND its own task ref
 * (`powerpoint-sources-pptx-topic-only/1`); one non-resolving citation fails
 * the whole check, so the review step plateaued three times and the task
 * paused with no deck. Same false-positive family the extractor's own doc
 * calls out — "a bare filename mentioned in prose isn't mistaken for a
 * citation" — one notch over.
 *
 * Deliberately narrow: the final segment must be ALL digits, which is the task
 * ref grammar and not a shape real source files take.
 */
const TASK_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/\d+$/;

/**
 * A citation-shaped token that names no file is a template slot — the model
 * describing the citation format, not citing. Same topic-only review, one
 * notch over again (deepseek-v4, 2026-09-30): "No fabricated
 * `(source: <path/URL>)` entry exists" read as the fabricated source
 * `path/URL`; after that was carved out, the reviewer paraphrased the recipe's
 * own criterion as "maps to a real `(source: …)` entry" and the ellipsis read
 * as a fabricated source instead — three rejections, task paused, no deck.
 * Slots: an angle-bracketed token with no file extension or URL scheme
 * (`<path/URL>`), a token with no letter or digit (`…`, `—`, `...`), and the
 * bare slot words a recipe's own instructions use (`path`, `url`, `none`).
 * A bracketed real file (`<reports/q3.md>`) or URL still counts and is checked.
 */
const ANGLE_SLOT_RE = /^<[^<>.:]*>$/;
const NO_NAME_RE = /^[^\p{L}\p{N}]+$/u;
const SLOT_WORDS = new Set(['path', 'url', 'path/url', 'file', 'none', 'n/a', 'tbd']);

function isTemplateSlot(cap: string): boolean {
  return (
    ANGLE_SLOT_RE.test(cap) ||
    NO_NAME_RE.test(cap) ||
    SLOT_WORDS.has(cleanCitation(cap).toLowerCase())
  );
}

/**
 * A spreadsheet formula (`=//1`, `=SUM(A1/B1)`) is backticked and may hold a
 * slash, but no path starts with `=`. Wild-caught on squisq/37 (2026-11-10):
 * a test-coverage report quoting the parser's own error case `=//1` read as a
 * fabricated source.
 */
const FORMULA_RE = /^=/;

function extractCitations(text: string, re: RegExp): string[] {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const global = new RegExp(re.source, flags);
  const out: string[] = [];
  for (const m of stripFencedBlocks(text).matchAll(global)) {
    const cap = m.slice(1).find((x) => x !== undefined) ?? m[0];
    if (cap && !TASK_REF_RE.test(cap) && !isTemplateSlot(cap) && !FORMULA_RE.test(cap)) {
      out.push(cap);
    }
  }
  return out;
}

/**
 * An npm package specifier (`@bendyline/squisq-calc`, with an optional
 * subpath or version) names a package, not a file, so the inline-path form's
 * slash makes it look like a citation. The same report cited all twelve of the
 * repo's package names this way and was called fabricated twelve times.
 * Forgiven only when it does not resolve, so a real folder whose name starts
 * with `@` is still an ordinary citation.
 */
const PACKAGE_SPECIFIER_RE =
  /^@[a-z0-9][\w.~-]*\/[a-z0-9][\w.~-]*(?:\/[\w.~/-]*)?(?:@[\w.^~<>=*-]+)?$/i;

/**
 * A pinned action or package written `owner/name@version`, such as
 * `actions/checkout@v6` in a review of a CI workflow. A name with a file
 * extension before the `@` is a file at a revision, and stays a citation.
 */
const PINNED_RELEASE_RE = /^[a-z0-9][\w-]*(?:\/[a-z0-9][\w-]*)+@v?\d[\w.-]*$/i;

/**
 * A path that can name no file: a device (`/dev/null` in a quoted command), an
 * HTTP route (`/v1/exports`), or a template with a slot in it
 * (`/v1/reports/:id.csv`, `exports/{id}.csv`). Reviews and specs of a service
 * backtick these on nearly every page, and a correct implementation spec was
 * called fabricated five times for its own API. Forgiven only when it does not
 * resolve, so `/src/app.ts` is still a citation that must exist.
 */
function namesNoFile(cite: string): boolean {
  if (/(?:^|\/)(?::[a-z]\w*|\{\w+\})/i.test(cite)) return true;
  return cite.startsWith('/') && !/\.\w+(?:[:#].*)?$/.test(cite);
}

/**
 * Comparison key for "the same file, named shorter": the cited-path decoration
 * `cleanCitedPath` strips (`:line`, `#anchor`, `./`), then the known-path
 * normalization.
 */
function citedFileKey(cite: string): string {
  return normalizeForKnownMatch(cleanCitedPath(cite));
}

function cleanCitation(raw: string): string {
  return raw
    .trim()
    .replace(/^[<'"`(]+/, '')
    .replace(/[>'"`).,;:]+$/, '');
}

/** A line that says a file is one the work will make, not one that exists. */
const PROPOSED_MARKER =
  /\b(?:new|creates?|created|creating|to be (?:added|created)|will (?:be )?(?:add(?:ed)?|create[ds]?))\b/i;

/**
 * Paths a plan proposes: any cited path that appears on a line marking it as
 * new or to be created. Every mention of that path counts, because a plan
 * names its target module in one section and says it is new in another.
 */
function proposedCitations(content: string, re: RegExp): Set<string> {
  const proposed = new Set<string>();
  for (const line of stripFencedBlocks(content).split('\n')) {
    if (!PROPOSED_MARKER.test(line)) continue;
    for (const cite of extractCitations(line, re)) {
      const clean = normalizeForKnownMatch(cleanCitation(cite));
      if (clean) proposed.add(clean);
    }
  }
  return proposed;
}

export interface CitationsResult extends CheckResult {
  /** Cited paths that resolved to a real workspace file. */
  resolved: string[];
  /** Cited paths/URLs that did NOT resolve. */
  unresolved: string[];
  /** Cited URLs (not checked offline unless a corpus allowlist is given). */
  urls: string[];
  /** Unresolvable cited paths forgiven as task metadata (see `knownPaths`). */
  forgiven?: string[];
  /** Citations of the checked document itself; never a source. */
  selfCited?: string[];
}

/** Comparison form for `knownPaths` matching — tolerant of the same
 *  leading-prefix variants the cited-path checker accepts, plus trailing
 *  slashes (directory tokens like `tasks/8/`). */
function normalizeForKnownMatch(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\//, '')
    .replace(/^workspace\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * A cited glob (`powerpoint/task-*`) names a family of the task's own paths,
 * not a source. It is forgiven only when it matches a path the task supplied;
 * any other glob stays unresolved, so a pattern cannot launder a fabrication.
 */
function globMatchesKnown(cited: string, known: ReadonlySet<string>): boolean {
  if (!/[*?]/.test(cited)) return false;
  const pattern = normalizeForKnownMatch(cited)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  const re = new RegExp(`^${pattern}$`);
  for (const path of known) if (re.test(path)) return true;
  return false;
}

/**
 * Every source `file` cites must exist. File-path citations are resolved
 * against the workspace listing (tolerant of leading `./`, `/`, and
 * `workspace/`, case-insensitive), with a per-path read probe for listing
 * misses — the listing is capped and dotfile-blind, see
 * `createCitedPathChecker`. URLs cannot be fetched offline, so
 * they pass unless `corpus` is supplied, in which case every cited path
 * AND URL must be a member of the allowlist. The anti-fabrication gate.
 *
 * `knownPaths` are paths the surrounding task itself supplied — invocation
 * parameters, the step prompt's own path tokens, the artifact working
 * folder. A cited path matching one of these that does NOT resolve is
 * FORGIVEN (dropped from the citation set — it counts toward neither the
 * minimum nor the fabrication verdict): transcribing the run's own
 * metadata into a packet is bookkeeping, not sourcing. A knownPath that
 * DOES resolve stays an ordinary resolved citation. Wild-caught: the
 * powerpoint-deck research step requires sources.md to record the
 * invocation inputs, and the backticked `tasks/8` / `powerpoint/task-8/
 * deck.pptx` tokens — directory handles and a future output — read as six
 * fabricated citations, failing the gate's honest no-research path.
 */
export async function citationsResolve(
  ws: WorkspaceLike,
  file: string,
  opts: {
    pattern?: string;
    flags?: string;
    minCitations?: number;
    corpus?: string[];
    knownPaths?: readonly string[];
    /**
     * Resolves a `knowledge://` citation against the installed catalogs.
     * Without it those citations are counted as unchecked URLs; with it, one
     * that names a catalog, document or passage that is not installed fails
     * like a missing file.
     */
    resolveKnowledge?: (uri: string) => Promise<boolean>;
    /**
     * The document is a plan: a missing path it marks as new or to be
     * created is forgiven like a known path (it never counts toward the
     * minimum). Off for sources, where "a new study `x.pdf`" would launder
     * a fabrication.
     */
    proposed?: boolean;
  } = {},
): Promise<CitationsResult> {
  const content = await ws.read(file);
  if (content === null) {
    return {
      ok: false,
      detail: `${file} not found — write the deliverable before advancing.`,
      resolved: [],
      unresolved: [],
      urls: [],
    };
  }

  const re = opts.pattern
    ? safeRegExp(opts.pattern, opts.flags ?? 'gi')
    : new RegExp(DEFAULT_CITATION_RE.source, 'gi');
  if (!re) {
    return {
      ok: false,
      detail: `invalid citation pattern /${opts.pattern}/`,
      resolved: [],
      unresolved: [],
      urls: [],
    };
  }

  const cites = [
    ...new Set(
      extractCitations(content, re)
        .map(cleanCitation)
        // A directory token is task context, not source evidence. The
        // default extractor accepts backticked slash paths, so exclusion
        // lists such as `powerpoint/task-7/` used to become fabricated
        // citations. Exact files remain citations; trailing-slash directory
        // handles are ignored.
        .filter(
          (citation) =>
            citation && (/^[a-z][\w+.-]*:\/\//i.test(citation) || !/[\\/]$/.test(citation)),
        ),
    ),
  ];
  const min = opts.minCitations ?? 1;
  const citedPathExists = createCitedPathChecker(ws);
  const corpus = opts.corpus ? new Set(opts.corpus.map((c) => c.toLowerCase())) : null;
  const known = new Set((opts.knownPaths ?? []).map(normalizeForKnownMatch).filter(Boolean));
  const proposed = opts.proposed ? proposedCitations(content, re) : new Set<string>();

  const resolved: string[] = [];
  const unresolved: string[] = [];
  const urls: string[] = [];
  const forgiven: string[] = [];
  const selfCited: string[] = [];
  const self = cleanCitedPath(file).toLowerCase();

  for (const c of cites) {
    // A document is never its own source. Self-review revisions on Qwen 3.5 9B
    // moved claims' citations from the brief to the report itself, and the
    // report "resolved" (market-scan, competitive-analysis, 2026-11-12).
    // `claimsGrounded` refuses the same citation for the same reason.
    if (cleanCitedPath(c).toLowerCase() === self) {
      selfCited.push(c);
      continue;
    }
    if (opts.resolveKnowledge && /^knowledge:\/\//i.test(c)) {
      if (await opts.resolveKnowledge(c)) resolved.push(c);
      else unresolved.push(c);
      continue;
    }
    if (/^[a-z][\w+.-]*:\/\//i.test(c) || c.startsWith('mailto:')) {
      urls.push(c);
      if (corpus && !corpus.has(c.toLowerCase())) unresolved.push(c);
      continue;
    }
    if (corpus?.has(c.toLowerCase()) || (await citedPathExists(c))) resolved.push(c);
    else if (
      known.has(normalizeForKnownMatch(c)) ||
      globMatchesKnown(c, known) ||
      proposed.has(normalizeForKnownMatch(c)) ||
      PACKAGE_SPECIFIER_RE.test(c) ||
      PINNED_RELEASE_RE.test(c) ||
      namesNoFile(c)
    ) {
      forgiven.push(c);
    } else unresolved.push(c);
  }

  // A shortened path names a file the document already cited in full:
  // `registry/errors.ts` after `packages/formats/src/registry/errors.ts`.
  // squisq/37 lost its last gate attempt to exactly this (2026-11-10). Only a
  // whole-segment suffix of a citation that RESOLVED counts, so a shortened
  // name can never vouch for a file the document did not prove exists.
  if (!corpus && unresolved.length > 0 && resolved.length > 0) {
    const resolvedKeys = resolved.map(citedFileKey);
    for (let i = unresolved.length - 1; i >= 0; i--) {
      const cite = unresolved[i]!;
      if (/^[a-z][\w+.-]*:\/\//i.test(cite)) continue;
      const key = citedFileKey(cite);
      if (!key) continue;
      if (resolvedKeys.some((full) => full === key || full.endsWith(`/${key}`))) {
        unresolved.splice(i, 1);
        resolved.push(cite);
      }
    }
  }

  const counted = cites.length - forgiven.length - selfCited.length;
  const selfNote =
    selfCited.length > 0
      ? ` A citation of ${file} itself is not a source; cite what it draws on.`
      : '';
  if (counted < min) {
    return {
      ok: false,
      // Name the accepted FORMS, not just the rule: a model that wrote the
      // right paths as plain prose ("File: src/pricing.js, line 8") reads
      // "cite the source" as already satisfied and rewrites content instead
      // of adding markup, looping to gate exhaustion (wild-caught:
      // deepseek-v4 with a flawless diagnosis, three identical rejections).
      detail: `${file} has ${counted} recognizable citation(s), need ≥ ${min}. Only these forms count as citations: a backticked path like \`src/file.js\`, a markdown link like [name](src/file.js), or (source: src/file.js). Plain prose paths are not counted — wrap each cited file path in backticks.${selfNote}`,
      resolved,
      unresolved,
      urls,
      ...(forgiven.length > 0 ? { forgiven } : {}),
      ...(selfCited.length > 0 ? { selfCited } : {}),
    };
  }
  if (unresolved.length > 0) {
    const listed = unresolved
      .slice(0, 5)
      .map((u) => `\`${u}\``)
      .join(', ');
    return {
      ok: false,
      detail: `${file} cites ${unresolved.length} source(s) that do not exist: ${listed}${unresolved.length > 5 ? ', …' : ''} — every cited path must resolve to a real file in the workspace${corpus ? '/corpus' : ''}${unresolved.some((u) => /^knowledge:\/\//i.test(u)) ? ', and every knowledge:// citation to a passage in an installed catalog (copy the URI from a search result; do not compose one)' : ''} (no fabricated citations).`,
      resolved,
      unresolved,
      urls,
      ...(forgiven.length > 0 ? { forgiven } : {}),
      ...(selfCited.length > 0 ? { selfCited } : {}),
    };
  }
  return {
    ok: true,
    detail: `${file} cites ${resolved.length} resolvable source(s)${urls.length ? ` (+${urls.length} URL(s) not checked offline)` : ''}`,
    resolved,
    unresolved,
    urls,
    ...(forgiven.length > 0 ? { forgiven } : {}),
    ...(selfCited.length > 0 ? { selfCited } : {}),
  };
}

/** Spec for {@link valuesSubsetOf}. */
export interface ValuesSubsetSpec {
  /**
   * Regex source with ONE capture group; every match's group 1 in the
   * output and in each source is a "value". Matched with `g` plus any
   * extra `flags`.
   */
  pattern: string;
  flags?: string;
  /**
   * Presence floor: the output must contain at least this many values
   * (default 0 — a subset check alone passes an output with no values;
   * pair with a shape check, or set a floor here, when values are
   * mandatory).
   */
  minMatches?: number;
}

export interface ValuesSubsetResult extends CheckResult {
  /** Distinct values found in the output. */
  checked: number;
  /** Output values that appear in NO source (dedup, output order). */
  invented: string[];
}

/**
 * Value-conservation check for transform/ETL deliverables: every value the
 * output carries (per `pattern`) must appear verbatim in at least one
 * source text. Catches the classic integrity failure where a model
 * regenerates identifiers instead of preserving them — renumbered record
 * ids, invented ticket refs, made-up SKUs — which survives every
 * shape/schema check because the output LOOKS right. Wild-caught
 * core sweep: 7 of 8 local models failed precision ETL solely
 * by renumbering source ids. Pure (strings in, verdict out) so it drives
 * gate checks, gate scripts, and eval graders from one codebase.
 */
export function valuesSubsetOf(
  outputText: string,
  sourceTexts: readonly string[],
  spec: ValuesSubsetSpec,
): ValuesSubsetResult {
  const flags = (spec.flags ?? '').includes('g') ? (spec.flags ?? '') : `${spec.flags ?? ''}g`;
  const re = safeRegExp(spec.pattern, flags);
  if (!re) {
    return { ok: false, detail: `invalid pattern /${spec.pattern}/`, checked: 0, invented: [] };
  }
  const extract = (text: string): string[] => {
    const out: string[] = [];
    for (const m of text.matchAll(new RegExp(re.source, flags))) {
      const v = (m[1] ?? m[0]).trim();
      if (v) out.push(v);
    }
    return out;
  };
  // Membership is VALUE-level, not pattern-level. The pattern's job is to
  // find the claims in the OUTPUT; the sources only need to CONTAIN each
  // value verbatim. Running the output-shaped pattern over the sources
  // (the old behavior) silently produced an empty allowed-set whenever
  // the source encodes values differently — `"id": "c01-intro"` vs the
  // output's `"clip": "c01-intro"`, `[00:02:10]` vs `"00:02:10"`, a name
  // roster with no `Dear` — and then flagged every genuinely-grounded
  // value as invented (wild-caught across 4 craftbook evals, 2026-07-24).
  const caseInsensitive = flags.includes('i');
  // Second encoding-mismatch class, same shape as the one above: an HTML
  // deliverable writes `August&nbsp;15, 2026` — correct typography for a date
  // — while the source JSON holds `August 15, 2026`, so a verbatim substring
  // test calls a faithfully-copied value invented. Fold every
  // whitespace-equivalent encoding to a single space on BOTH sides before
  // comparing. Like the glob handling above this only ever WIDENS the allowed
  // set, so it cannot turn a genuinely invented value into a pass.
  const foldSpace = (t: string): string =>
    normalizeTypography(t)
      .replace(/&nbsp;|&#160;|&#xa0;|&#xA0;/g, ' ')
      .replace(/\s+/g, ' ');
  const normalize = (t: string): string => {
    const folded = foldSpace(t);
    return caseInsensitive ? folded.toLowerCase() : folded;
  };
  const sourceHaystacks = sourceTexts.map(normalize);
  const appearsInSources = (value: string): boolean => {
    const needle = normalize(value);
    return sourceHaystacks.some((t) => t.includes(needle));
  };
  const seen = new Set<string>();
  const invented: string[] = [];
  let checked = 0;
  for (const v of extract(outputText)) {
    if (seen.has(v)) continue;
    seen.add(v);
    checked += 1;
    if (!appearsInSources(v)) invented.push(v);
  }
  const min = spec.minMatches ?? 0;
  if (checked < min) {
    return {
      ok: false,
      detail: `output carries ${checked} value(s) matching /${spec.pattern}/, need ≥ ${min} — the transform must preserve the source values, not drop them.`,
      checked,
      invented,
    };
  }
  if (invented.length > 0) {
    return {
      ok: false,
      detail: `${invented.length} value(s) in the output appear in no source: ${invented.slice(0, 3).join(', ')}${invented.length > 3 ? ', …' : ''} — copy identifiers verbatim from the source data; never renumber or invent them.`,
      checked,
      invented,
    };
  }
  return {
    ok: true,
    detail: `all ${checked} output value(s) trace back to the sources`,
    checked,
    invented,
  };
}
