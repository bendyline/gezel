import type { FileTurnIntent } from '../schemas/file-turn-intent.js';
import { canonicalToolName } from '../tools/tool-names.js';
import { FILE_REPAIR_MUTATION_TOOLS, isImmediateFileWritePrompt } from './constrained-turn.js';
import type { ActiveCraftbookStep } from './provider-contract.js';
import { TurnAbortError } from './turn-abort-error.js';

const DEFAULT_SOFT_READ_WARNING_AT = 5;
const DEFAULT_HARD_READ_ABORT_AT = 6;
const HARD_ABORT_OUTPUT_CHAR_LIMIT = 8_000;

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'list_dir',
  'read_file',
  'read_files',
  'stat',
  'validate',
  'list_artifacts',
  'read_artifact',
  'read_artifacts',
  'grep_artifact',
  'grep_files',
  'find_files',
  'diff_files',
]);

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...FILE_REPAIR_MUTATION_TOOLS,
  'apply_patch',
  'insert_at_marker',
  'write_artifact',
  'replace_in_artifact',
  'copy_artifact_to_workspace',
]);

export interface DeliverableReadPaceResult {
  output: string;
  shouldAbort: boolean;
  readCount: number;
}

export interface DeliverableReadPaceTrackerOpts {
  targetPath?: string;
  /**
   * The tool the corrective tells the model to call. `null` names none, for
   * a turn that offers no writer for the deliverable's drawer. Defaults to
   * `write_file`.
   */
  writer?: string | null;
  softWarningAt?: number;
  hardAbortAt?: number;
}

/** What {@link DeliverableReadPaceTracker.forTurn} reads about the turn. */
export interface DeliverableReadPaceTurn {
  /**
   * The turn's own text: the person's or the runtime's words and trusted
   * preludes, never retrieved excerpts or saved pages
   * (`SendAndWaitOpts.classifierText`).
   */
  text: string | undefined;
  intent?: FileTurnIntent;
  /** Every tool the turn offers. The corrective names a writer only from these. */
  knownTools: ReadonlySet<string>;
  step?: Pick<ActiveCraftbookStep, 'deliverableFile' | 'deliverableIsArtifact'>;
}

export class DeliverableReadPaceTracker {
  private readonly targetPath: string | undefined;
  private readonly writer: string | null;
  private readonly softWarningAt: number;
  private readonly hardAbortAt: number;
  private readCount = 0;
  private wrote = false;

  static fromUserText(
    userText: string | undefined,
    intent?: FileTurnIntent,
  ): DeliverableReadPaceTracker | null {
    if (intent?.kind === 'repair-file') return null;
    const text = userText ?? '';
    if (!intent && !isFileDeliverableTurn(text)) return null;
    return new DeliverableReadPaceTracker({ targetPath: intent?.path ?? extractTargetPath(text) });
  }

  /**
   * The tracker for a local provider's turn. The corrective names a writer
   * the turn has, for the deliverable's drawer: it used to say `write_file`
   * on an artifact step that had only `write_artifact` (pull-request-review,
   * 2026-12-05), sending the model after a tool it could not call.
   */
  static forTurn(turn: DeliverableReadPaceTurn): DeliverableReadPaceTracker | null {
    if (turn.intent?.kind === 'repair-file') return null;
    const text = turn.text ?? '';
    if (!turn.intent && !isFileDeliverableTurn(text)) return null;
    return new DeliverableReadPaceTracker({
      targetPath:
        turn.intent?.path ?? extractTargetPath(text) ?? realPath(turn.step?.deliverableFile),
      writer: paceWriter(turn.knownTools, turn.step),
    });
  }

  constructor(opts: DeliverableReadPaceTrackerOpts = {}) {
    this.targetPath = opts.targetPath?.trim() || undefined;
    this.writer = opts.writer === undefined ? 'write_file' : opts.writer;
    this.softWarningAt = opts.softWarningAt ?? DEFAULT_SOFT_READ_WARNING_AT;
    this.hardAbortAt = opts.hardAbortAt ?? DEFAULT_HARD_READ_ABORT_AT;
  }

  /**
   * `requiredInput` marks a read that opened only the step's declared
   * inputs. Those reads are the procedure, not context-gathering, so they do
   * not count toward the budget.
   */
  recordCall(
    toolName: string,
    output: string,
    opts: { requiredInput?: boolean } = {},
  ): DeliverableReadPaceResult {
    const canonicalName = canonicalToolName(toolName);
    if (WRITE_TOOL_NAMES.has(canonicalName)) {
      this.wrote = true;
      return { output, shouldAbort: false, readCount: this.readCount };
    }
    if (this.wrote || !READ_ONLY_TOOL_NAMES.has(canonicalName) || opts.requiredInput) {
      return { output, shouldAbort: false, readCount: this.readCount };
    }

    this.readCount += 1;
    if (this.readCount >= this.hardAbortAt) {
      return {
        output: `${truncateHardAbortOutput(output)}\n\n${this.warningText('hard')}`,
        shouldAbort: true,
        readCount: this.readCount,
      };
    }
    if (this.readCount >= this.softWarningAt) {
      return {
        output: `${output}\n\n${this.warningText('soft')}`,
        shouldAbort: false,
        readCount: this.readCount,
      };
    }
    return { output, shouldAbort: false, readCount: this.readCount };
  }

  buildAbortMessage(providerLabel: string): string {
    const pathClause = this.targetPath ? ` \`${this.targetPath}\`` : '';
    const lead = `[${providerLabel}] aborting — this file-deliverable turn made ${this.readCount} read-only tool calls without writing the expected file${pathClause}. You have enough context to produce a first draft.`;
    const call = this.writerCall('<draft from the files you already read>');
    return call
      ? `${lead} Your next message MUST start with \`${call}\`; do not call another read-only tool until the file exists.`
      : `${lead} Write it next; do not call another read-only tool until the file exists.`;
  }

  /**
   * Plain-language summary for the user-facing failure banner — the
   * counterpart to {@link buildAbortMessage}'s model-facing corrective.
   */
  buildUserMessage(): string {
    const pathClause = this.targetPath ? ` (\`${this.targetPath}\`)` : '';
    return `The model kept gathering context without producing the expected file${pathClause}, so the turn was stopped. Try sending your message again.`;
  }

  /**
   * Build the {@link TurnAbortError} to throw — model-facing corrective on
   * `message`, user-facing summary on `userMessage`. See
   * {@link ToolFailureTracker.buildAbort} for the rationale.
   */
  buildAbort(providerLabel: string): TurnAbortError {
    return new TurnAbortError(this.buildAbortMessage(providerLabel), this.buildUserMessage());
  }

  private warningText(kind: 'soft' | 'hard'): string {
    const pathClause = this.targetPath ? ` at \`${this.targetPath}\`` : '';
    const call = this.writerCall('<draft from the files already read>');
    const lead =
      kind === 'hard'
        ? '[runtime] Read budget exhausted for this file deliverable.'
        : '[runtime] You are near the read budget for this file deliverable.';
    const next = call ? ` Your next tool call must be \`${call}\`.` : '';
    return `${lead} Stop reading and write the expected file${pathClause}.${next} You can refine it after the file exists.`;
  }

  private writerCall(contentHint: string): string | null {
    if (!this.writer) return null;
    return this.targetPath
      ? `${this.writer}({ path: "${this.targetPath}", content: ${contentHint} })`
      : `${this.writer}({ path, content })`;
  }
}

/**
 * The writer for the deliverable's drawer, when the turn has it. A step
 * names its drawer; a turn without a step is a workspace file.
 */
function paceWriter(
  known: ReadonlySet<string>,
  step: DeliverableReadPaceTurn['step'],
): string | null {
  const writer = step?.deliverableIsArtifact ? 'write_artifact' : 'write_file';
  return known.has(writer) ? writer : null;
}

function truncateHardAbortOutput(output: string): string {
  if (output.length <= HARD_ABORT_OUTPUT_CHAR_LIMIT) return output;
  return `${output.slice(
    0,
    HARD_ABORT_OUTPUT_CHAR_LIMIT,
  )}\n\n[runtime] Tool output truncated at ${HARD_ABORT_OUTPUT_CHAR_LIMIT} characters because this file-deliverable turn already exceeded its read budget.`;
}

function isFileDeliverableTurn(text: string): boolean {
  return (
    /\bdeliverable expected as a file\b/i.test(text) ||
    isImmediateFileWritePrompt(text, { toolSurfaceIsWriteFileOnly: false })
  );
}

function extractTargetPath(text: string): string | undefined {
  const deliverable = text.match(/\[Deliverable expected as a FILE at `([^`]+)`/i)?.[1];
  if (deliverable) return realPath(deliverable);
  const writeFile = text.match(/write_file\s*\(\s*\{\s*path\s*:\s*["'`]([^"'`]+)["'`]/i)?.[1];
  if (writeFile) return realPath(writeFile);
  const filePath = text.match(/filePath\s*:\s*["'`]([^"'`]+)["'`]/i)?.[1];
  return realPath(filePath);
}

/**
 * A nudge that does not know the file spells the slot as a placeholder,
 * `<workspace-relative-file>` or `{{task.dir}}/review.md`. Naming that as
 * the expected file turns the pacing corrective into an instruction the
 * model cannot satisfy; an unknown target paces reads without naming one.
 * No real workspace path carries angle brackets or template braces.
 */
function realPath(candidate: string | undefined): string | undefined {
  if (!candidate) return undefined;
  const trimmed = candidate.trim();
  if (!trimmed) return undefined;
  if (/[<>]/.test(trimmed) || /\{\{|\}\}/.test(trimmed)) return undefined;
  return trimmed;
}
