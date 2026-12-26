import type { ChatManager } from '../chat/manager.js';

/**
 * One-shot AI helpers for the GitHub tab: a save-description suggestion
 * from the current diff, and a proposed three-way merge for one
 * conflicted file. Both are previews — nothing here writes to the repo;
 * the route returns text and the UI applies it through the normal
 * commit / resolve endpoints.
 */

/** Diff text beyond this is head-truncated before prompting. */
const MAX_SUGGEST_DIFF_CHARS = 30_000;

/** Combined base+ours+theirs payload cap for merge proposals. */
const MAX_MERGE_PAYLOAD_CHARS = 48_000;

export class FileTooLargeForAiError extends Error {
  constructor(path: string) {
    super(`${path} is too large for AI to combine — pick one version or edit it by hand.`);
    this.name = 'FileTooLargeForAiError';
  }
}

/** Plain-language one-liner describing the working-tree changes. */
export async function suggestCommitMessage(
  chat: ChatManager,
  args: { diff: string; changedPaths: string[] },
): Promise<string> {
  const diff =
    args.diff.length > MAX_SUGGEST_DIFF_CHARS
      ? `${args.diff.slice(0, MAX_SUGGEST_DIFF_CHARS)}\n[…diff truncated]`
      : args.diff;
  const prompt = [
    'Write a one-line description of the file changes below, as a save note a',
    'non-technical user would write for themselves.',
    '',
    'Rules:',
    '- ONE plain-English sentence, at most ~12 words.',
    '- Describe WHAT changed in the content, not which files were touched.',
    '- No commit-message conventions: no "feat:"/"fix:" prefixes, no imperative-mood jargon.',
    '- Return ONLY the sentence — no quotes, no code fences, no preamble.',
    '',
    `Changed files: ${args.changedPaths.join(', ')}`,
    '',
    'Diff:',
    diff,
  ].join('\n');
  const raw = await chat.oneShotCompletion(prompt, 60_000, {
    jobLabel: 'github · suggest save note',
  });
  return stripDecorations(raw);
}

/**
 * Propose merged content for one conflicted file from its three
 * versions. Returns the full merged file text; throws when the model
 * doesn't produce a parseable result so the UI falls back to manual.
 */
export async function proposeMergeResolution(
  chat: ChatManager,
  args: { path: string; base?: string; ours: string; theirs: string },
): Promise<string> {
  const payload = (args.base ?? '').length + args.ours.length + args.theirs.length;
  if (payload > MAX_MERGE_PAYLOAD_CHARS) throw new FileTooLargeForAiError(args.path);
  const fence = fenceLongerThan([args.base ?? '', args.ours, args.theirs]);
  const prompt = [
    `Two people edited the same file (${args.path}) and their changes overlap.`,
    'Combine both sets of changes into one coherent file. Keep BOTH intents',
    'wherever they do not contradict; when they truly conflict, prefer the',
    'change that keeps the file consistent with itself.',
    '',
    'Output contract: return ONLY the complete merged file inside a single',
    `${fence}merged code fence, closed with ${fence}. No explanation before or after.`,
    '',
    ...(args.base !== undefined
      ? ['<base — the version both started from>', args.base, '</base>', '']
      : []),
    '<yours — the local version>',
    args.ours,
    '</yours>',
    '',
    '<from-github — the remote version>',
    args.theirs,
    '</from-github>',
  ].join('\n');
  const raw = await chat.oneShotCompletion(prompt, 120_000, {
    jobLabel: `github · combine ${args.path}`,
  });
  const merged = readFencedFile(raw);
  if (merged === null) {
    throw new Error('AI did not return a combined file — pick one version or edit it by hand.');
  }
  return merged;
}

/** A code fence that no line of these files can close. */
function fenceLongerThan(files: string[]): string {
  const runs = files.join('\n').match(/^\s*`{3,}/gm) ?? [];
  return '`'.repeat(Math.max(3, ...runs.map((run) => run.trim().length + 1)));
}

/**
 * The file inside the reply's outer code fence, which may hold fences of its
 * own. Null when there is no fence, or when the reply stops before the outer
 * one closes: a file saved without its end would look merged.
 */
function readFencedFile(reply: string): string | null {
  const lines = reply.split('\n');
  const open = lines.findIndex((line) => /^\s*`{3,}[a-z]*\s*$/.test(line));
  if (open < 0) return null;
  const ticks = lines[open]!.trim().match(/^`+/)![0].length;
  const isFence = (line: string) => (/^\s*(`{3,})/.exec(line)?.[1]?.length ?? 0) >= ticks;
  const close = lines.map((line) => isFence(line) && /^\s*`+\s*$/.test(line)).lastIndexOf(true);
  if (close <= open) return null;
  const body = lines.slice(open + 1, close);
  // Fences inside the file come in pairs, so an odd one was taken for the end.
  return body.filter(isFence).length % 2 === 0 ? body.join('\n') : null;
}

/** Strip wrapping quotes/fences a model sometimes adds despite the rules. */
function stripDecorations(text: string): string {
  let out = text.trim();
  const fenced = out.match(/^```[a-z]*\s*\n([\s\S]*?)\n```$/);
  if (fenced && fenced[1] !== undefined) out = fenced[1].trim();
  // One line only — take the first non-empty line if the model rambled —
  // BEFORE quote-stripping, so a quoted first line still loses its quotes.
  out = (out.split('\n').find((l) => l.trim().length > 0) ?? '').trim();
  if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
    out = out.slice(1, -1).trim();
  }
  return out;
}
