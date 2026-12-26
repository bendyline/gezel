import { contextLimitTokens } from '../context-policy.js';
import type { FileTurnIntent } from '../schemas/file-turn-intent.js';
import { turnCancelledMessage } from '../turn-cancel.js';
import {
  FILE_REPAIR_MUTATION_TOOLS,
  FILE_REPAIR_TOOLS,
  type LocalChatCompletionTool,
  chatCompletionToolName,
  isFileRepairTurn,
  isImmediateFileWriteTurn,
} from './constrained-turn.js';
import type { ToolFailureResult } from './tool-failure-tracker.js';

export const LOCAL_TURN_LIMITS = {
  iterations: 96,
  noProgress: 2,
  malformed: 2,
  writeContinuations: 6,
  /** Extra rounds a file-writing turn gets to resend files that were refused. */
  refusedWrites: 2,
  capTruncation: 2,
  overflowShrink: 2,
  /** Folds of the turn's own older steps; each needs new steps to fold, this is a backstop. */
  inTurnFold: 32,
  compactMinPrior: 2,
} as const;

/**
 * Tool-call rounds an unattended turn may take (`ChatSession.unattended`).
 * Nobody is there to say "keep going" when an ordinary turn stops at
 * {@link LOCAL_TURN_LIMITS.iterations}, and coding agents on terminal
 * benchmarks take 60 to 130 calls a task. The repeat and failure trackers
 * still stop a loop long before this.
 */
export const UNATTENDED_TOOL_ROUNDS = 1000;

/** The rounds a turn may take: the caller's limit, or the ordinary cap. */
export function toolRoundLimit(requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return LOCAL_TURN_LIMITS.iterations;
  return Math.max(1, Math.min(UNATTENDED_TOOL_ROUNDS, Math.floor(requested)));
}

type RecoveryKind =
  | 'noProgress'
  | 'malformed'
  | 'writeContinuations'
  | 'refusedWrites'
  | 'capTruncation'
  | 'overflowShrink'
  | 'inTurnFold';

/**
 * True for the error a local file turn ends with when the model made no
 * workspace change through every corrective nudge
 * ({@link LocalTurnPolicy.requireProgressRetry}). The engine was serving; the
 * model did not act. Older wordings name the turn kind ("direct file-work
 * turn ended …"), so match the shared clause.
 */
export function isNoProgressTurnMessage(text: string): boolean {
  return /turn ended without a successful workspace mutation/i.test(text);
}

/**
 * One instance per send. Backends report outcomes after decoding their wire
 * format; this owner decides whether another attempt is allowed. Engine
 * deadlines remain awake-time budgets supplied by the adapter.
 */
export class LocalTurnPolicy {
  private attempts = new Map<RecoveryKind, number>();
  private lastMalformed: string | undefined;
  private compactionAttempted = false;

  constructor(private readonly checkActive: () => void = () => {}) {}

  checkpoint(): void {
    this.checkActive();
  }

  count(kind: RecoveryKind): number {
    return this.attempts.get(kind) ?? 0;
  }

  retry(kind: RecoveryKind, signature?: string): boolean {
    this.checkpoint();
    if (this.count(kind) >= LOCAL_TURN_LIMITS[kind]) return false;
    if (kind === 'malformed' && signature !== undefined && signature === this.lastMalformed)
      return false;
    this.attempts.set(kind, this.count(kind) + 1);
    if (kind === 'malformed') this.lastMalformed = signature;
    return true;
  }

  requireProgressRetry(): number {
    if (!this.retry('noProgress')) {
      throw new Error(
        `File turn ended without a successful workspace mutation after ${LOCAL_TURN_LIMITS.noProgress} corrective nudge(s).`,
      );
    }
    return this.count('noProgress');
  }

  /** Reserve before awaiting so failure/null/concurrent calls spend one attempt. */
  reserveCompaction(): boolean {
    this.checkpoint();
    if (this.compactionAttempted) return false;
    this.compactionAttempted = true;
    return true;
  }
}

/** A rejected premature or fragmentary write must reopen recovery tools for this send. */
export class ConstrainedWriteRecovery {
  active = false;
  lookupPending: string | null = null;

  recordResult(
    toolName: string,
    output: string,
    result: ToolFailureResult,
    tools: LocalChatCompletionTool[] | undefined,
  ): void {
    if (result.sourceFailureKind === 'fragment') {
      this.active = true;
      this.lookupPending = null;
    } else if (result.sourceFailureKind === 'grounding-required') {
      this.active = true;
      const requested = output.match(/next tool call must be\s+`([^`]+)`/i)?.[1];
      // A tool result can select from the authorized roster, never expand it.
      this.lookupPending =
        requested && tools?.some((tool) => chatCompletionToolName(tool) === requested)
          ? requested
          : null;
    } else if (toolName === this.lookupPending && result.count === 0) {
      this.lookupPending = null;
    }
  }
}

/**
 * What became of each file a file-writing turn tried to write. Such a turn
 * ends as soon as a write lands, so when one reply writes several files and
 * some are refused, the refused ones have to hold the turn open: the model
 * otherwise never sees why they failed (Mistral 5 Nano, 2026-12-23: six
 * writes, two refused, "I wrote" the other four).
 */
export class FileWriteOutcomes {
  private readonly landed = new Set<string>();
  private readonly refused = new Set<string>();

  record(path: string, landed: boolean): void {
    if (landed) {
      this.landed.add(path);
      this.refused.delete(path);
    } else if (!this.landed.has(path)) {
      this.refused.add(path);
    }
  }

  get anyLanded(): boolean {
    return this.landed.size > 0;
  }

  /** Files that were refused and have not landed since. */
  get missing(): readonly string[] {
    return [...this.refused].filter((path) => path.trim().length > 0);
  }

  /** The reply the runtime gives for a turn it ends once the files are written. */
  closing(): string {
    const quote = (paths: readonly string[]) => paths.map((path) => `\`${path}\``).join(', ');
    const written = [...this.landed].filter((path) => path.trim().length > 0);
    const done =
      written.length > 0
        ? `I wrote ${quote(written)} to the workspace.`
        : 'I wrote the requested file to the workspace.';
    if (this.missing.length === 0) return done;
    return `${done} I could not write ${quote(this.missing)}.`;
  }
}

export function turnCheckpoint(
  signal: AbortSignal | undefined,
  expired: () => boolean,
  timeoutError: () => Error,
): () => void {
  return () => {
    if (signal?.aborted) throw new Error(turnCancelledMessage());
    if (expired()) throw timeoutError();
  };
}

export interface FileTurnPlan {
  kind: 'create-file' | 'repair-file' | 'ordinary';
  intent?: FileTurnIntent;
}

export function planFileTurn(
  prompt: string,
  tools: LocalChatCompletionTool[] | undefined,
  intent?: FileTurnIntent,
): FileTurnPlan {
  return {
    kind: isFileRepairTurn(prompt, tools, intent)
      ? 'repair-file'
      : isImmediateFileWriteTurn(prompt, tools, intent)
        ? 'create-file'
        : 'ordinary',
    intent,
  };
}

/** Backend-independent repair surface: inspect first, then mutate; never invent tools. */
export function repairTools(
  tools: LocalChatCompletionTool[] | undefined,
  state: {
    readSucceeded: boolean;
    rewrite: boolean;
    prerequisiteReadsPending?: boolean;
    source?: boolean;
  },
): LocalChatCompletionTool[] {
  const available = (tools ?? []).filter((tool) => FILE_REPAIR_TOOLS.has(tool.function.name));
  if (state.prerequisiteReadsPending)
    return available.filter((tool) => tool.function.name === 'read_file');
  if (state.rewrite) return available.filter((tool) => tool.function.name === 'write_file');
  if (state.readSucceeded) return patchOnlyRepairTools(available) ?? available;
  return state.source ? (sourceRepairTools(available) ?? available) : available;
}

interface CompactMessage {
  role: string;
  content: string | null;
}
export interface CompactionAdapter {
  messages: readonly CompactMessage[];
  turnStart: number;
  estimatedTokens: number;
  /** The prompt `estimatedTokens` counts, in characters, when the session has it. */
  promptChars?: number;
  numCtx: number;
  request?: (args: {
    priorMessages: Array<{ role: string; content: string }>;
    estimatedTokens: number;
    promptChars?: number;
    numCtx: number;
    replacedChars?: number;
  }) => Promise<{ syntheticContent: string } | null>;
  replace(start: number, count: number, content: string): void;
  warn(error: unknown): void;
  completed(removed: number): void;
}

/** Preserve all system bands and the active tool exchange on every backend. */
export async function compactLocalTurn(
  policy: LocalTurnPolicy,
  adapter: CompactionAdapter,
  force = false,
): Promise<boolean> {
  policy.checkpoint();
  if (!adapter.request || (!force && adapter.estimatedTokens < contextLimitTokens(adapter.numCtx)))
    return false;
  let start = 0;
  while (start < adapter.turnStart && adapter.messages[start]?.role === 'system') start++;
  const prior = adapter.messages
    .slice(start, adapter.turnStart)
    .flatMap((message) =>
      (message.role === 'user' || message.role === 'assistant') && message.content
        ? [{ role: message.role, content: message.content }]
        : [],
    );
  if (prior.length < LOCAL_TURN_LIMITS.compactMinPrior || !policy.reserveCompaction()) return false;
  const replacedChars = adapter.messages
    .slice(start, adapter.turnStart)
    .reduce((total, message) => total + (message.content?.length ?? 0), 0);
  let result: { syntheticContent: string } | null;
  try {
    result = await adapter.request({
      priorMessages: prior,
      estimatedTokens: adapter.estimatedTokens,
      ...(adapter.promptChars !== undefined ? { promptChars: adapter.promptChars } : {}),
      numCtx: adapter.numCtx,
      replacedChars,
    });
  } catch (error) {
    policy.checkpoint();
    adapter.warn(error);
    return false;
  }
  policy.checkpoint();
  if (!result?.syntheticContent) return false;
  const removed = adapter.turnStart - start;
  adapter.replace(start, removed, result.syntheticContent);
  adapter.completed(removed);
  return true;
}

const SOURCE_REPAIR_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'validate',
  'replace_in_file',
  'replace_lines',
]);

/**
 * Does a repair-mode tool result say the file we were sent to repair is not
 * on disk at all?
 *
 * This surface deliberately withholds every creating tool so a model patches
 * instead of re-emitting a whole file. That discipline is only coherent when
 * the target exists: when it does not, `read_file` and both patch tools can
 * only fail, and the turn burns its allowance discovering that. Wild-caught
 * on schema-migration (2026-09-18 and again on HEAD), where the scored
 * deliverable `tests/migrate.test.ts` was never created — the model resolved
 * every signal that was an EDIT and no signal that was a CREATION, then
 * aborted being told it "couldn't find a working call shape". There was no
 * working call shape to find. `readFileForEditOrThrow` even answers "Use
 * `write_file` to create it first", naming a tool the surface removed.
 *
 * Split by tool for a reason. A read reports absence in whatever wording its
 * transport produced — `read_file "<p>": <base>` wraps an unwrapped API error
 * that may read "not found", "404", or "no such file", which is why
 * `cross-drawer-read-tools` sniffs all three — so matching one exact phrase
 * misses most of them (it did: a first cut keyed on "file not found in
 * workspace" left 1 of 3 trials still deadlocked). A MUTATION cannot be that
 * loose: `replace_in_file` answers "`find` string was not found" when the file
 * is present and only the anchor is missing, and treating that as absence
 * would send a whole-file rewrite at a file that just needed a better anchor.
 *
 * Only a failed read counts. A read that worked returns the file itself, and a
 * file may well say "404" or "User not found".
 */
const MISSING_TARGET_READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'read_files', 'stat']);
const MISSING_TARGET_READ = /\bnot found\b|\bno such file\b|\b404\b/i;
const MISSING_TARGET_EDIT = /\bfile does not exist\b|\bfile not found in workspace\b/i;
export function isMissingRepairTargetOutput(toolName: string, output: string): boolean {
  if (!MISSING_TARGET_READ_TOOLS.has(toolName)) return MISSING_TARGET_EDIT.test(output);
  if (output.startsWith('ERROR:')) return MISSING_TARGET_READ.test(output);
  // `read_files` reports each file on a line of its own: `ERROR <path> [code] …`.
  return (
    toolName === 'read_files' &&
    (output.match(/^ERROR .*/gm) ?? []).some((line) => MISSING_TARGET_READ.test(line))
  );
}
export function mutationOnlyRepairTools(
  tools: LocalChatCompletionTool[] | undefined,
): LocalChatCompletionTool[] | undefined {
  if (!tools) return undefined;
  const mutationTools = tools.filter((tool) => {
    const name = tool.function.name;
    return !!name && FILE_REPAIR_MUTATION_TOOLS.has(name);
  });
  return mutationTools.length > 0 ? mutationTools : tools;
}

export function sourceRepairTools(
  tools: LocalChatCompletionTool[] | undefined,
): LocalChatCompletionTool[] | undefined {
  if (!tools) return undefined;
  const sourceRepairTools = tools.filter((tool) => {
    const name = tool.function.name;
    return !!name && SOURCE_REPAIR_TOOLS.has(name);
  });
  const canPatch = sourceRepairTools.some((tool) => {
    const name = tool.function.name;
    return name === 'replace_lines' || name === 'replace_in_file';
  });
  return canPatch ? sourceRepairTools : tools;
}

export function patchOnlyRepairTools(
  tools: LocalChatCompletionTool[] | undefined,
): LocalChatCompletionTool[] | undefined {
  if (!tools) return undefined;
  const replaceInFile = tools.find((tool) => tool.function.name === 'replace_in_file');
  const replaceLines = tools.find((tool) => tool.function.name === 'replace_lines');
  const preferredPatchTools = [replaceInFile, replaceLines].filter(
    (tool): tool is LocalChatCompletionTool => !!tool,
  );
  if (preferredPatchTools.length > 0) return preferredPatchTools;
  return mutationOnlyRepairTools(tools);
}
