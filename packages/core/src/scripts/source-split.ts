/**
 * Split a gezel script's source into three editable lenses — the
 * imports/comments **preamble**, the `export const meta = defineScript({...})`
 * **statement**, and the script **body** — and put them back together. This
 * powers the three-tab script editor (Raw / Properties / Script) in the UI.
 *
 * The UI cannot reuse the service's TypeScript-AST parser
 * (`packages/service/src/scripts/meta.ts`): that pulls in the `typescript`
 * compiler, which is far too heavy for the browser bundle. Instead this module
 * locates the meta statement with a small string/comment/template-literal-aware
 * scanner and parses the meta object literal with a tiny recursive-descent
 * parser. Both deliberately mirror the semantics of `meta.ts`:
 *   - the FIRST exported `meta` const wins;
 *   - `defineScript(...)` and a trailing `as const` / `satisfies` are unwrapped;
 *   - only literal shapes are accepted (no spreads, computed keys, or calls).
 *
 * The canonical schema (`ScriptMetaSchema`) is the final arbiter — every parse
 * path validates through it, so the form never sees a shape the runtime would
 * reject.
 */

import {
  type ScriptInputField,
  type ScriptMeta,
  ScriptMetaSchema,
  type ScriptOutputField,
} from '../schemas/script.js';

/* ────────────────────────────── Split / stitch ──────────────────────────── */

export interface SplitScriptSource {
  /** Everything before the meta statement: imports + any standalone comments. */
  preamble: string;
  /** Comment block (JSDoc or `//` lines) attached directly above the meta statement, or ''. */
  metaLeadingComment: string;
  /** The `export const meta = ...` statement text, WITHOUT its leading comment. */
  metaText: string;
  /** Everything after the meta statement — the `const input = ...` body onward. */
  body: string;
  /** False when there is no meta statement that can be edited on its own (Properties disables). */
  found: boolean;
}

/**
 * Locate the `export const meta = ...` statement and split the source around
 * it. Never throws — returns `{ found: false }` with the whole source in
 * `preamble` when no meta statement is present, or when it is unfinished or
 * shares its statement with other code.
 */
export function splitScriptSource(source: string): SplitScriptSource {
  const span = findMetaStatement(source);
  if (!span) {
    return { preamble: source, metaLeadingComment: '', metaText: '', body: '', found: false };
  }
  const before = source.slice(0, span.start);
  const { preamble, comment } = splitLeadingComment(before);
  const metaText = source.slice(span.start, span.end);
  const body = source.slice(span.end);
  return { preamble, metaLeadingComment: comment, metaText, body, found: true };
}

/**
 * Reassemble a full source from its three regions, normalizing the spacing
 * between them to a single blank line. The result always ends in one newline,
 * matching the scaffold output.
 */
export function stitchScriptSource(parts: {
  preamble: string;
  /** The full meta region (leading comment + statement), or just the statement. */
  metaText: string;
  body: string;
}): string {
  const regions = [parts.preamble.trim(), parts.metaText.trim(), parts.body.trim()].filter(
    (s) => s.length > 0,
  );
  return `${regions.join('\n\n')}\n`;
}

/** Join a split's leading comment and statement back into one meta region. */
export function joinMetaRegion(
  split: Pick<SplitScriptSource, 'metaLeadingComment' | 'metaText'>,
): string {
  return split.metaLeadingComment
    ? `${split.metaLeadingComment.trimEnd()}\n${split.metaText}`
    : split.metaText;
}

/**
 * Count the leading lines a full source devotes to "setup" — the preamble
 * (imports + standalone comments) plus the `export const meta = ...;`
 * statement, i.e. everything before the body begins.
 *
 * The Script tab feeds Monaco the WHOLE file (so `gezel`, `meta`, and
 * `InferredInput<typeof meta>` all resolve and type-check) but hides these
 * lines from view, so the user edits only the body. Returns 0 when there's no
 * meta statement — nothing to hide, and the Script tab is disabled anyway.
 */
export function setupLineSpan(source: string): number {
  const split = splitScriptSource(source);
  if (!split.found) return 0;
  // `body` is a suffix of `source`; everything before it is preamble + meta.
  const headLen = source.length - split.body.length;
  let newlines = 0;
  for (let i = 0; i < headLen; i++) {
    if (source.charCodeAt(i) === 10) newlines++;
  }
  // The meta's terminating `;` sits on line `newlines + 1`. When the body
  // starts on its own line (the scaffold/stitch always inserts a blank line
  // between meta and body), hide through that line so the visible region opens
  // at the body. When a hand-written one-liner puts body text after the `;` on
  // the same line, stop one line short so no body text is hidden.
  return split.body.startsWith('\n') ? newlines + 1 : newlines;
}

/* ─────────────────────── Statement-locating scanner ─────────────────────── */

interface MetaSpan {
  start: number;
  end: number;
}

const META_TOKEN = /export[ \t\r\n]+const[ \t\r\n]+meta\b/y;

/**
 * Scan `source` for the first `export const meta` at brace depth 0 outside any
 * string/comment, then find where that statement ends. Returns its
 * `[start, end)` span, or null when there is none or when it cannot be
 * replaced on its own (see {@link metaStatementEnd}).
 */
function findMetaStatement(source: string): MetaSpan | null {
  let i = 0;
  let depth = 0;

  while (i < source.length) {
    const pastLiteral = skipLiteral(source, i);
    if (pastLiteral > i) {
      i = pastLiteral;
      continue;
    }
    const ch = source[i]!;
    if (isOpener(ch)) depth++;
    else if (isCloser(ch)) depth--;
    else if (depth === 0 && ch === 'e' && !isIdentChar(source[i - 1] ?? '')) {
      META_TOKEN.lastIndex = i;
      if (META_TOKEN.test(source)) {
        const end = metaStatementEnd(source, META_TOKEN.lastIndex);
        return end === null ? null : { start: i, end };
      }
    }
    i++;
  }
  return null;
}

/**
 * Where the statement that began `export const meta` ends, given the position
 * after `meta`. Without a `;` it ends after its value, as JavaScript reads it.
 * It must never reach further: the Properties form replaces the whole
 * statement, so whatever is counted in here is deleted by the next form edit.
 *
 * Null when the value is unfinished, or when the statement carries on past the
 * meta (`, other = 1`, or a next line that opens with `(`), because replacing
 * it would delete that code too.
 */
function metaStatementEnd(source: string, afterName: number): number | null {
  let i = skipTrivia(source, afterName);
  if (source[i] === ':') {
    const type = skipType(source, i + 1);
    if (type === null) return null;
    i = skipTrivia(source, type);
  }
  if (source[i] !== '=') return null;

  const value = skipTrivia(source, i + 1);
  let end = skipName(source, value);
  const isCall = end > value;
  let open = skipTrivia(source, end);
  if (isCall && source[open] === '<') {
    const generics = skipAngles(source, open);
    if (generics === null) return null;
    open = skipTrivia(source, generics);
  }
  if (isCall ? source[open] === '(' : isOpener(source[open])) {
    const close = skipBrackets(source, open);
    if (close === null) return null;
    end = close;
  } else if (!isCall) {
    return null;
  }

  while (true) {
    const next = skipTrivia(source, end);
    if (next >= source.length) return end;
    const sameLine = !source.slice(end, next).includes('\n');
    if (source[next] === ';') return sameLine ? next + 1 : end;
    const word = source.slice(next, skipName(source, next));
    if (sameLine && (word === 'as' || word === 'satisfies')) {
      const type = skipType(source, next + word.length);
      if (type === null) return null;
      end = type;
      continue;
    }
    return sameLine || continuesExpression(source, next, word) ? null : end;
  }
}

/** Whether a line starting at `i` with `word` (or a symbol) carries on the expression above it. */
function continuesExpression(s: string, i: number, word: string): boolean {
  if (word) return word === 'in' || word === 'instanceof';
  if (s.startsWith('++', i) || s.startsWith('--', i)) return false;
  if (s[i] === '!') return s[i + 1] === '=';
  return '([`.,?:+-*/%&|^=<>'.includes(s[i]!);
}

function isOpener(c: string | undefined): boolean {
  return c === '{' || c === '(' || c === '[';
}

function isCloser(c: string | undefined): boolean {
  return c === '}' || c === ')' || c === ']';
}

function isIdentChar(c: string): boolean {
  return /[A-Za-z0-9_$]/.test(c);
}

function skipLineComment(s: string, from: number): number {
  let j = from + 2;
  while (j < s.length && s[j] !== '\n') j++;
  return j;
}

function skipBlockComment(s: string, from: number): number {
  let j = from + 2;
  while (j < s.length && !(s[j] === '*' && s[j + 1] === '/')) j++;
  return Math.min(j + 2, s.length);
}

function skipQuoted(s: string, from: number, quote: string): number {
  let j = from + 1; // past opening quote
  while (j < s.length) {
    const c = s[j]!;
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === quote) return j + 1;
    j++;
  }
  return j;
}

function skipTemplate(s: string, from: number): number {
  let j = from + 1; // past opening backtick
  while (j < s.length) {
    const c = s[j]!;
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '`') return j + 1;
    if (c === '$' && s[j + 1] === '{') {
      j = skipBrackets(s, j + 1) ?? s.length;
      continue;
    }
    j++;
  }
  return j;
}

/** The position after the comment, string or template that starts at `i`, else `i`. */
function skipLiteral(s: string, i: number): number {
  const c = s[i];
  if (c === '/' && s[i + 1] === '/') return skipLineComment(s, i);
  if (c === '/' && s[i + 1] === '*') return skipBlockComment(s, i);
  if (c === "'" || c === '"') return skipQuoted(s, i, c);
  return c === '`' ? skipTemplate(s, i) : i;
}

/** Skip whitespace and comments. */
function skipTrivia(s: string, from: number): number {
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
    else if (c === '/' && s[i + 1] === '/') i = skipLineComment(s, i);
    else if (c === '/' && s[i + 1] === '*') i = skipBlockComment(s, i);
    else break;
  }
  return i;
}

const NAME_TOKEN = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/y;

/** Skip an identifier, dotted or not; returns `from` when there is none. */
function skipName(s: string, from: number): number {
  NAME_TOKEN.lastIndex = from;
  return NAME_TOKEN.test(s) ? NAME_TOKEN.lastIndex : from;
}

/** The position after the bracket that closes the one at `open`, or null when nothing does. */
function skipBrackets(s: string, open: number): number | null {
  let depth = 0;
  let i = open;
  while (i < s.length) {
    const pastLiteral = skipLiteral(s, i);
    if (pastLiteral > i) {
      i = pastLiteral;
      continue;
    }
    if (isOpener(s[i])) depth++;
    else if (isCloser(s[i]) && --depth === 0) return i + 1;
    i++;
  }
  return null;
}

/** The same for the `<…>` of a type. */
function skipAngles(s: string, open: number): number | null {
  let depth = 0;
  let i = open;
  while (i < s.length) {
    const past = isOpener(s[i]) ? skipBrackets(s, i) : skipLiteral(s, i);
    if (past === null) return null;
    if (past > i) {
      i = past;
      continue;
    }
    if (s[i] === '<') depth++;
    else if (s[i] === '>' && s[i - 1] !== '=' && --depth === 0) return i + 1;
    i++;
  }
  return null;
}

/** The position after the type that starts at `from`, or null when it is not one we can read. */
function skipType(s: string, from: number): number | null {
  let i = from;
  while (true) {
    i = skipTrivia(s, i);
    let end: number | null = skipName(s, i);
    if (['typeof', 'keyof', 'readonly'].includes(s.slice(i, end))) {
      i = end;
      continue;
    }
    if (end > i) end = s[end] === '<' ? skipAngles(s, end) : end;
    else if (isOpener(s[i])) end = skipBrackets(s, i);
    else end = skipLiteral(s, i);
    while (end !== null && s[end] === '[') end = skipBrackets(s, end);
    if (end === null || end === i) return null;
    const next = skipTrivia(s, end);
    if (s[next] !== '|' && s[next] !== '&') return end;
    i = next + 1;
  }
}

/**
 * Peel a comment block attached directly above the meta statement (no blank
 * line between it and the statement). Mirrors TS `getLeadingCommentRanges`:
 * a comment separated from the statement by a blank line is NOT leading.
 */
function splitLeadingComment(before: string): { preamble: string; comment: string } {
  // A run of `//` lines, then only the meta-line indentation before the end.
  const lineBlock = /\n([ \t]*\/\/[^\n]*(?:\n[ \t]*\/\/[^\n]*)*)\n[ \t]*$/;
  // A single `/* ... */` block, then only the meta-line indentation.
  const blockBlock = /\n([ \t]*\/\*[\s\S]*?\*\/)\n[ \t]*$/;
  const m = lineBlock.exec(before) ?? blockBlock.exec(before);
  if (!m) return { preamble: before, comment: '' };
  return { preamble: before.slice(0, m.index), comment: m[1]! };
}

/* ─────────────────────────── Meta object parsing ────────────────────────── */

/**
 * Parse a meta statement's object literal into a validated `ScriptMeta`. This
 * is the one place the UI reads meta back out of text (after a Raw-tab edit);
 * `initialMeta` from the server covers the initial load.
 */
export function parseMetaObject(
  metaText: string,
): { ok: true; meta: ScriptMeta } | { ok: false; error: string } {
  const braceIdx = metaText.indexOf('{');
  if (braceIdx < 0) return { ok: false, error: 'meta has no object literal' };
  let raw: unknown;
  try {
    raw = new LiteralParser(metaText, braceIdx).parseTopLevel();
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const parsed = ScriptMetaSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`);
    return { ok: false, error: issues.join('; ') };
  }
  return { ok: true, meta: parsed.data };
}

/**
 * Minimal recursive-descent parser for the JS object-literal subset the meta
 * block uses: objects (identifier or string keys, trailing commas), arrays,
 * single/double/template (no-substitution) strings, numbers, booleans, null,
 * unary minus, and `//` / block comments as whitespace. Rejects anything richer
 * (spreads, computed keys, calls) — matching the service-side extractor.
 */
class LiteralParser {
  private i: number;
  constructor(
    private readonly s: string,
    start: number,
  ) {
    this.i = start;
  }

  parseTopLevel(): unknown {
    const v = this.parseValue();
    return v;
  }

  private parseValue(): unknown {
    this.skipWs();
    const c = this.s[this.i];
    if (c === '{') return this.parseObject();
    if (c === '[') return this.parseArray();
    if (c === "'" || c === '"' || c === '`') return this.parseString();
    if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) return this.parseNumber();
    if (this.match('true')) return true;
    if (this.match('false')) return false;
    if (this.match('null')) return null;
    throw new Error(`unexpected token at ${this.i}`);
  }

  private parseObject(): Record<string, unknown> {
    this.expect('{');
    const out: Record<string, unknown> = {};
    this.skipWs();
    if (this.s[this.i] === '}') {
      this.i++;
      return out;
    }
    while (true) {
      this.skipWs();
      if (this.s[this.i] === '}') {
        this.i++;
        return out;
      }
      const key = this.parseKey();
      this.skipWs();
      this.expect(':');
      out[key] = this.parseValue();
      this.skipWs();
      const sep = this.s[this.i];
      if (sep === ',') {
        this.i++;
        continue;
      }
      if (sep === '}') {
        this.i++;
        return out;
      }
      throw new Error(`expected ',' or '}' at ${this.i}`);
    }
  }

  private parseArray(): unknown[] {
    this.expect('[');
    const out: unknown[] = [];
    this.skipWs();
    if (this.s[this.i] === ']') {
      this.i++;
      return out;
    }
    while (true) {
      this.skipWs();
      if (this.s[this.i] === ']') {
        this.i++;
        return out;
      }
      out.push(this.parseValue());
      this.skipWs();
      const sep = this.s[this.i];
      if (sep === ',') {
        this.i++;
        continue;
      }
      if (sep === ']') {
        this.i++;
        return out;
      }
      throw new Error(`expected ',' or ']' at ${this.i}`);
    }
  }

  private parseKey(): string {
    const c = this.s[this.i];
    if (c === "'" || c === '"' || c === '`') return this.parseString();
    if (c === '[') throw new Error('computed property keys are not allowed in meta');
    // Bare identifier key.
    const start = this.i;
    while (this.i < this.s.length && isIdentChar(this.s[this.i]!)) this.i++;
    if (this.i === start) throw new Error(`expected a key at ${this.i}`);
    return this.s.slice(start, this.i);
  }

  private parseString(): string {
    const quote = this.s[this.i]!;
    this.i++;
    let out = '';
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === '\\') {
        out += this.parseEscape();
        continue;
      }
      if (c === quote) {
        this.i++;
        return out;
      }
      if (c === '$' && quote === '`' && this.s[this.i + 1] === '{') {
        throw new Error('template interpolation is not allowed in meta');
      }
      // JavaScript reads every line break in a template string as \n.
      if (c === '\r' && quote === '`') {
        out += '\n';
        this.i += this.s[this.i + 1] === '\n' ? 2 : 1;
        continue;
      }
      out += c;
      this.i++;
    }
    throw new Error('unterminated string in meta');
  }

  /** The escape at the cursor, which moves past it. */
  private parseEscape(): string {
    const coded = CODED_ESCAPE.exec(this.s.slice(this.i, this.i + 12));
    if (coded) {
      this.i += coded[0].length;
      const code = Number.parseInt(coded[1] ?? coded[2] ?? coded[3]!, 16);
      if (code > 0x10ffff) throw new Error('invalid character code in meta');
      return String.fromCodePoint(code);
    }
    const c = this.s[this.i + 1];
    if (c === undefined || c === 'x' || c === 'u') throw new Error('invalid escape in meta');
    // A backslash before a line break continues the string on the next line.
    if (c === '\r' && this.s[this.i + 2] === '\n') {
      this.i += 3;
      return '';
    }
    this.i += 2;
    return c === '\n' || c === '\r' ? '' : unescapeChar(c);
  }

  private parseNumber(): number {
    const start = this.i;
    if (this.s[this.i] === '-') this.i++;
    while (this.i < this.s.length && /[0-9.eE+-]/.test(this.s[this.i]!)) this.i++;
    const n = Number(this.s.slice(start, this.i));
    if (!Number.isFinite(n)) throw new Error(`invalid number at ${start}`);
    return n;
  }

  private match(word: string): boolean {
    if (this.s.startsWith(word, this.i) && !isIdentChar(this.s[this.i + word.length] ?? '')) {
      this.i += word.length;
      return true;
    }
    return false;
  }

  private expect(ch: string): void {
    this.skipWs();
    if (this.s[this.i] !== ch) throw new Error(`expected '${ch}' at ${this.i}`);
    this.i++;
  }

  private skipWs(): void {
    this.i = skipTrivia(this.s, this.i);
  }
}

/** A backslash, then `xHH`, `uHHHH` or `u{H…}`. */
const CODED_ESCAPE = /^\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\})/i;

function unescapeChar(c: string): string {
  switch (c) {
    case 'n':
      return '\n';
    case 't':
      return '\t';
    case 'r':
      return '\r';
    case 'b':
      return '\b';
    case 'f':
      return '\f';
    case 'v':
      return '\v';
    case '0':
      return '\0';
    default:
      return c; // \\, \', \", \`, etc.
  }
}

/* ────────────────────────────── Serialization ───────────────────────────── */

/** `value` as a single-quoted TS string, on one line, that reads back the same. */
export function quoteSingle(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `'${escaped}'`;
}

const INPUT_KEY_ORDER: Record<ScriptInputField['type'], string[]> = {
  string: ['required', 'default', 'pattern', 'multiline'],
  number: ['required', 'default', 'min', 'max', 'integer'],
  boolean: ['required', 'default'],
  choice: ['required', 'default', 'options'],
  ref: ['required', 'kind'],
  json: ['required', 'default', 'schema'],
};

const OUTPUT_KEY_ORDER: Record<ScriptOutputField['type'], string[]> = {
  string: ['nullable'],
  number: ['nullable'],
  boolean: ['nullable'],
  array: ['itemType'],
  object: ['schema'],
  json: ['schema'],
};

/**
 * Serialize a `ScriptMeta` into a canonical `export const meta =
 * defineScript({...});` block matching the scaffold's formatting (2-space
 * indent, single quotes, trailing commas, descriptors inline).
 *
 * Note: this regenerates the block from data — any hand-written comments or
 * formatting INSIDE `defineScript({...})` are dropped. Callers re-serialize
 * only when the Properties form was actually edited.
 */
export function serializeScriptMeta(meta: ScriptMeta): string {
  const lines: string[] = ['export const meta = defineScript({'];
  lines.push(`  name: ${quoteSingle(meta.name)},`);
  lines.push(`  description: ${quoteSingle(meta.description)},`);
  if (meta.kind !== undefined) lines.push(`  kind: ${quoteSingle(meta.kind)},`);

  if (meta.inputs && Object.keys(meta.inputs).length > 0) {
    lines.push('  inputs: {');
    for (const [name, field] of Object.entries(meta.inputs)) {
      lines.push(`    ${propKey(name)}: ${renderInputDescriptor(field)},`);
    }
    lines.push('  },');
  }

  if (meta.outputs && Object.keys(meta.outputs).length > 0) {
    lines.push('  outputs: {');
    for (const [name, field] of Object.entries(meta.outputs)) {
      lines.push(`    ${propKey(name)}: ${renderOutputDescriptor(field)},`);
    }
    lines.push('  },');
  }

  lines.push(`  requires: ${renderRequires(meta.requires ?? [])},`);
  lines.push('});');
  return lines.join('\n');
}

function renderInputDescriptor(field: ScriptInputField): string {
  const parts: string[] = [
    `type: ${quoteSingle(field.type)}`,
    `description: ${quoteSingle(field.description)}`,
  ];
  const rec = field as unknown as Record<string, unknown>;
  for (const key of INPUT_KEY_ORDER[field.type]) {
    const v = rec[key];
    if (v === undefined) continue;
    parts.push(`${key}: ${renderValue(key, v)}`);
  }
  return `{ ${parts.join(', ')} }`;
}

function renderOutputDescriptor(field: ScriptOutputField): string {
  const parts: string[] = [
    `type: ${quoteSingle(field.type)}`,
    `description: ${quoteSingle(field.description)}`,
  ];
  const rec = field as unknown as Record<string, unknown>;
  for (const key of OUTPUT_KEY_ORDER[field.type]) {
    const v = rec[key];
    if (v === undefined) continue;
    parts.push(`${key}: ${renderValue(key, v)}`);
  }
  return `{ ${parts.join(', ')} }`;
}

function renderValue(key: string, value: unknown): string {
  if (key === 'options' && Array.isArray(value)) {
    const opts = value.map((o) => {
      const opt = o as { value: string; label?: string };
      return opt.label !== undefined
        ? `{ value: ${quoteSingle(opt.value)}, label: ${quoteSingle(opt.label)} }`
        : `{ value: ${quoteSingle(opt.value)} }`;
    });
    return `[${opts.join(', ')}]`;
  }
  if (typeof value === 'string') return quoteSingle(value);
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  // json `default` / `schema` (unknown) — emit as compact JSON.
  return JSON.stringify(value);
}

function renderRequires(requires: string[]): string {
  if (requires.length === 0) return '[]';
  return `[${requires.map((r) => quoteSingle(r)).join(', ')}]`;
}

/** Emit a bare identifier key when valid, else a quoted string key. */
function propKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : quoteSingle(name);
}

/* ─────────────────────── Meta ⇄ form-value converters ───────────────────── */

/**
 * The Properties form models `inputs`/`outputs` as ARRAYS of descriptors with a
 * synthetic `name` field — because squisq's `JsonEditor` edits one value object,
 * not a name-keyed record. `metaToFormValue` / `formValueToMeta` bridge the two.
 * JSON-valued fields (`default`/`schema` on json/object types) are carried as
 * pretty-printed JSON strings so they survive a round-trip through the form.
 */
export interface MetaInputFormItem {
  name: string;
  type: ScriptInputField['type'];
  description: string;
  required?: boolean;
  default?: string | number | boolean;
  pattern?: string;
  multiline?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  options?: Array<{ value: string; label?: string }>;
  kind?: 'gezel' | 'task' | 'artifact' | 'document';
  defaultJson?: string;
  schemaJson?: string;
}

export interface MetaOutputFormItem {
  name: string;
  type: ScriptOutputField['type'];
  description: string;
  nullable?: boolean;
  itemType?: 'string' | 'number' | 'boolean' | 'object';
  schemaJson?: string;
}

export interface MetaFormValue {
  name: string;
  description: string;
  kind?: 'action' | 'gate';
  inputs: MetaInputFormItem[];
  outputs: MetaOutputFormItem[];
  requires: string[];
}

export function metaToFormValue(meta: ScriptMeta): MetaFormValue {
  return {
    name: meta.name,
    description: meta.description,
    kind: meta.kind,
    requires: [...(meta.requires ?? [])],
    inputs: Object.entries(meta.inputs ?? {}).map(([name, field]) => inputToFormItem(name, field)),
    outputs: Object.entries(meta.outputs ?? {}).map(([name, field]) =>
      outputToFormItem(name, field),
    ),
  };
}

function inputToFormItem(name: string, field: ScriptInputField): MetaInputFormItem {
  const base: MetaInputFormItem = { name, type: field.type, description: field.description };
  if ('required' in field && field.required !== undefined) base.required = field.required;
  switch (field.type) {
    case 'string':
      if (field.default !== undefined) base.default = field.default;
      if (field.pattern !== undefined) base.pattern = field.pattern;
      if (field.multiline !== undefined) base.multiline = field.multiline;
      break;
    case 'number':
      if (field.default !== undefined) base.default = field.default;
      if (field.min !== undefined) base.min = field.min;
      if (field.max !== undefined) base.max = field.max;
      if (field.integer !== undefined) base.integer = field.integer;
      break;
    case 'boolean':
      if (field.default !== undefined) base.default = field.default;
      break;
    case 'choice':
      if (field.default !== undefined) base.default = field.default;
      base.options = field.options.map((o) => ({ ...o }));
      break;
    case 'ref':
      base.kind = field.kind;
      break;
    case 'json':
      if (field.default !== undefined) base.defaultJson = JSON.stringify(field.default, null, 2);
      if (field.schema !== undefined) base.schemaJson = JSON.stringify(field.schema, null, 2);
      break;
  }
  return base;
}

function outputToFormItem(name: string, field: ScriptOutputField): MetaOutputFormItem {
  const base: MetaOutputFormItem = { name, type: field.type, description: field.description };
  switch (field.type) {
    case 'string':
    case 'number':
    case 'boolean':
      if (field.nullable !== undefined) base.nullable = field.nullable;
      break;
    case 'array':
      base.itemType = field.itemType;
      break;
    case 'object':
    case 'json':
      if (field.schema !== undefined) base.schemaJson = JSON.stringify(field.schema, null, 2);
      break;
  }
  return base;
}

/**
 * Rebuild a validated `ScriptMeta` from the form value. Rejects empty/duplicate
 * input or output names, strips keys irrelevant to the chosen `type` (left over
 * after a type switch), then validates through `ScriptMetaSchema`.
 */
export function formValueToMeta(
  v: MetaFormValue,
): { ok: true; meta: ScriptMeta } | { ok: false; issues: string[] } {
  const issues: string[] = [];

  const inputs = collectByName(v.inputs, (item) => formItemToInput(item, issues), 'input', issues);
  const outputs = collectByName(
    v.outputs,
    (item) => formItemToOutput(item, issues),
    'output',
    issues,
  );

  if (issues.length > 0) return { ok: false, issues };

  const candidate: Record<string, unknown> = {
    name: v.name,
    description: v.description,
  };
  if (v.kind) candidate.kind = v.kind;
  if (Object.keys(inputs).length > 0) candidate.inputs = inputs;
  if (Object.keys(outputs).length > 0) candidate.outputs = outputs;
  candidate.requires = v.requires ?? [];

  const parsed = ScriptMetaSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`),
    };
  }
  return { ok: true, meta: parsed.data };
}

function collectByName<T, R>(
  items: T[],
  convert: (item: T) => R | null,
  kind: string,
  issues: string[],
): Record<string, R> {
  const out: Record<string, R> = {};
  for (const item of items) {
    const name = (item as { name?: string }).name?.trim() ?? '';
    if (!name) {
      issues.push(`Every ${kind} needs a name.`);
      continue;
    }
    if (name in out) {
      issues.push(`Duplicate ${kind} name "${name}".`);
      continue;
    }
    const converted = convert(item);
    if (converted !== null) out[name] = converted;
  }
  return out;
}

function formItemToInput(item: MetaInputFormItem, issues: string[]): ScriptInputField | null {
  const base = { type: item.type, description: item.description ?? '' };
  switch (item.type) {
    case 'string':
      return clean({
        ...base,
        required: item.required,
        default: typeof item.default === 'string' ? item.default : undefined,
        pattern: item.pattern,
        multiline: item.multiline,
      }) as ScriptInputField;
    case 'number':
      return clean({
        ...base,
        required: item.required,
        default: typeof item.default === 'number' ? item.default : undefined,
        min: item.min,
        max: item.max,
        integer: item.integer,
      }) as ScriptInputField;
    case 'boolean':
      return clean({
        ...base,
        required: item.required,
        default: typeof item.default === 'boolean' ? item.default : undefined,
      }) as ScriptInputField;
    case 'choice':
      return clean({
        ...base,
        required: item.required,
        default: typeof item.default === 'string' ? item.default : undefined,
        options: (item.options ?? []).filter((o) => o.value).map((o) => clean({ ...o })),
      }) as ScriptInputField;
    case 'ref':
      return clean({ ...base, required: item.required, kind: item.kind }) as ScriptInputField;
    case 'json':
      return clean({
        ...base,
        required: item.required,
        default: parseJsonField(item.defaultJson, `input "${item.name}" default`, issues),
        schema: parseJsonField(item.schemaJson, `input "${item.name}" schema`, issues),
      }) as ScriptInputField;
  }
}

function formItemToOutput(item: MetaOutputFormItem, issues: string[]): ScriptOutputField | null {
  const base = { type: item.type, description: item.description ?? '' };
  switch (item.type) {
    case 'string':
    case 'number':
    case 'boolean':
      return clean({ ...base, nullable: item.nullable }) as ScriptOutputField;
    case 'array':
      return clean({ ...base, itemType: item.itemType }) as ScriptOutputField;
    case 'object':
    case 'json':
      return clean({
        ...base,
        schema: parseJsonField(item.schemaJson, `output "${item.name}" schema`, issues),
      }) as ScriptOutputField;
  }
}

function parseJsonField(text: string | undefined, label: string, issues: string[]): unknown {
  if (text === undefined || text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    issues.push(`${label} is not valid JSON.`);
    return undefined;
  }
}

/** Drop keys whose value is `undefined` so optional fields stay absent. */
function clean<T extends Record<string, unknown>>(obj: T): T {
  for (const k of Object.keys(obj)) {
    if (obj[k] === undefined) delete obj[k];
  }
  return obj;
}
