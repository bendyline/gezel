import { extractDirectFileWorkTargetPath } from './direct-file-work-prompt.js';
/**
 * Text-form immediate-write salvage, shared by the local engines.
 *
 * llama-cpp watches its stream and aborts the turn the moment a usable
 * `write_file` call has arrived — `ABORT-FIRED reason=immediate-write-text`.
 * MLX had no equivalent, so every turn generated to completion: measured
 * 2026-08-17 across 10 tictactoe/tankcombat trials, 41 turns ended with
 * toolCalls=0 at a median 136s each, 203 minutes of generation in total,
 * against llama-cpp cutting the same turn at 95s with the write in hand.
 *
 * The detector matters more than the byte threshold. Aborting on raw length
 * alone truncates a file mid-body; `hasSalvageableImmediateFileWriteContent`
 * only says yes once the salvaged content looks like a COMPLETE document
 * (or the hard ceiling is reached), which is what makes an early abort safe.
 *
 * Moved verbatim out of the llama-cpp provider — behaviour must stay
 * identical, so change it here rather than in either engine.
 */
import { isWriteShapedToolName } from './local-tool-call-salvage.js';

/** Hard ceiling: abort a text-form write turn once the raw content passes this. */
export const IMMEDIATE_FILE_WRITE_TEXT_ABORT_CHARS = 4_096;

/** The ways a call closes its content string. Only one is removed: a quote before it is content. */
const CONTENT_CLOSERS = [
  /\s*["']{3,}\s*[,)]?\s*;?\s*$/s,
  /\s*["']\s*\}\s*\)?\s*;?\s*$/s,
  /\s*["']\s*[,)]?\s*;?\s*$/s,
];

function cleanLooseWriteContentTail(raw: string): string | null {
  const closer = CONTENT_CLOSERS.find((pattern) => pattern.test(raw));
  const out = (closer ? raw.replace(closer, '') : raw).trim();
  return out.length > 0 ? out : null;
}

export function isTrustworthyLooseHtmlPath(path: string): boolean {
  if (path.length === 0 || /^[,.:;'"`]+$/.test(path)) return false;
  return /\.html?$/i.test(path);
}

export function findLoosePathArg(text: string): { value: string; index: number } | null {
  const patterns = [
    /(?:^|[,{(\s])["']?path["']?\s*:\s*["']([^"'\r\n]{1,260})["']/i,
    /(?:^|[,{(\s])["']?name["']?\s*:\s*["']([^"'\r\n]{1,260})["']/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1] && m.index >= 0) return { value: m[1], index: m.index };
  }
  return null;
}

const CONTENT_KEY_RE = /(?:^|[,{(\s])["']?content["']?\s*:\s*["']/i;

/**
 * The `path` or `name` argument that follows the content string and ends the
 * call. The content's own `path:` keys look the same, so this one must come
 * right after a closing quote and have nothing but the end of the call behind it.
 */
function findTrailingPathArg(text: string): { value: string; index: number } | null {
  const pattern =
    /["']\s*,\s*["']?(?:path|name)["']?\s*:\s*(?:["']([^"'\r\n]{0,260})["']?)?(?=\s*(?:$|\}\s*(?:$|\))|\)))/gi;
  const last = [...text.matchAll(pattern)].at(-1);
  return last ? { value: last[1] ?? '', index: last.index + 1 } : null;
}

/** Where the file starts. A `content:` that comes after the page's first tag is part of the page. */
function locateLooseFile(text: string): { contentKey: RegExpExecArray | null; htmlStart: number } {
  const htmlStart = firstExistingIndex(text, ['<!doctype', '<html']);
  const beforeHtml = htmlStart >= 0 ? text.slice(0, htmlStart) : text;
  return { contentKey: CONTENT_KEY_RE.exec(beforeHtml), htmlStart };
}

/** Tell the call's own arguments from the same words inside the file it writes. */
function findLooseWriteArguments(
  text: string,
): { path: string | undefined; content: string } | null {
  const { contentKey, htmlStart } = locateLooseFile(text);
  const contentStart = contentKey
    ? contentKey.index + contentKey[0].length
    : Math.max(htmlStart, 0);

  const leading = findLoosePathArg(text.slice(0, contentKey?.index ?? contentStart));
  if (leading && !contentKey) return null;
  const trailing = leading ? null : findTrailingPathArg(text.slice(contentStart));
  let raw = text.slice(contentStart, trailing ? contentStart + trailing.index : undefined);
  if (!contentKey && htmlStart < 0) {
    raw = raw.trimStart();
    if (!raw.startsWith('"') && !raw.startsWith("'")) return null;
    raw = raw.slice(1);
  }

  const content = cleanLooseWriteContentTail(raw);
  return content ? { path: (leading ?? trailing)?.value, content } : null;
}

export function normalizeLooseWritePath(value: string | undefined, content: string): string | null {
  const trimmed = value?.trim() ?? '';
  if (looksLikeLooseSingleFileHtml(content)) {
    if (isTrustworthyLooseHtmlPath(trimmed)) return trimmed;
    return null;
  }
  if (trimmed.length > 0 && !/^[,.:;'"`]+$/.test(trimmed)) return trimmed;
  return null;
}

export function looksLikeLooseSingleFileHtml(content: string): boolean {
  return /<!doctype\s+html|<html[\s>]/i.test(content) && /<script[\s>]/i.test(content);
}

export function firstExistingIndex(text: string, needles: string[]): number {
  let best = -1;
  const lower = text.toLowerCase();
  for (const needle of needles) {
    const idx = lower.indexOf(needle.toLowerCase());
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  return best;
}

export function cutAtFirstToolLeak(text: string): string {
  const markers = ['<|channel', '<channel|>', '<|tool_call', '<tool_call|>', '<|end|>'];
  const idx = firstExistingIndex(text, markers);
  return idx >= 0 ? text.slice(0, idx) : text;
}

const LOOSE_ESCAPES: Readonly<Record<string, string>> = {
  r: '\r',
  n: '\n',
  t: '\t',
  '"': '"',
  "'": "'",
  '\\': '\\',
};

/** One pass, so the second half of an escaped backslash never starts another escape. */
export function looseUnescapeToolArgumentText(raw: string): string {
  return raw.replace(/\\([rnt"'\\])/g, (_match, code: string) => LOOSE_ESCAPES[code]!);
}

/**
 * Whether a call typed as chat text carries its file as an escaped string. A
 * file typed as itself has its own `\n` escapes, which must stay as they are.
 */
function chatTextIsEscaped(raw: string): boolean {
  const { contentKey, htmlStart } = locateLooseFile(raw);
  const file = raw
    .slice(contentKey ? contentKey.index + contentKey[0].length : Math.max(htmlStart, 0))
    .trim();
  const escapedQuotes = file.match(/\\"/g)?.length ?? 0;
  const plainQuotes = file.match(/(?<!\\)"/g)?.length ?? 0;
  if (escapedQuotes > plainQuotes) return true;
  if (/[\r\n]/.test(file)) return false;
  return contentKey !== null || /^["']/.test(raw.trim()) || /^<!doctype html>\\n/i.test(file);
}

function decodeChatText(raw: string): string {
  return chatTextIsEscaped(raw) ? looseUnescapeToolArgumentText(raw) : raw;
}

export function tryRepairMalformedWriteToolArguments(
  toolName: string,
  rawArguments: string,
  knownToolNames: ReadonlySet<string>,
): { path: string; content: string } | null {
  if (!toolName || !knownToolNames.has(toolName)) return null;
  if (!isWriteShapedToolName(toolName)) return null;
  if (!rawArguments.trim()) return null;

  return looseWriteFromText(looseUnescapeToolArgumentText(rawArguments));
}

function looseWriteFromText(decoded: string): { path: string; content: string } | null {
  const found = findLooseWriteArguments(cutAtFirstToolLeak(decoded));
  if (!found || found.content.length < 20) return null;
  const path = normalizeLooseWritePath(found.path, found.content);
  return path ? { path, content: found.content } : null;
}

export function immediateFileWritePathFromPrompt(prompt: string): string | null {
  const explicit = /write_file\s*\(\s*\{\s*path\s*:\s*["']([^"']+)["']/i.exec(prompt)?.[1];
  return explicit ?? extractDirectFileWorkTargetPath(prompt);
}

export function salvageImmediateFileWriteArgs(
  rawContent: string,
  prompt: string,
  targetPath?: string,
): { path: string; content: string } | null {
  const decoded = decodeChatText(rawContent);
  const loose = looseWriteFromText(decoded);
  if (loose) return loose;

  const cleaned = cutAtFirstToolLeak(decoded);
  const htmlStart = firstExistingIndex(cleaned, ['<!doctype html', '<!DOCTYPE html', '<html']);
  if (htmlStart < 0) return null;
  let content = cleaned.slice(htmlStart).trim();
  const htmlEnd = content.toLowerCase().lastIndexOf('</html>');
  if (htmlEnd >= 0) content = content.slice(0, htmlEnd + '</html>'.length).trim();
  if (!looksLikeLooseSingleFileHtml(content)) return null;
  const path = targetPath ?? immediateFileWritePathFromPrompt(prompt);
  return path ? { path, content } : null;
}

export function hasSalvageableImmediateFileWriteContent(
  rawContent: string,
  prompt: string,
): boolean {
  const salvaged = salvageImmediateFileWriteArgs(rawContent, prompt);
  if (!salvaged) return false;
  return (
    /<\/html>\s*$/i.test(salvaged.content) ||
    rawContent.length >= IMMEDIATE_FILE_WRITE_TEXT_ABORT_CHARS
  );
}
