/**
 * Session-scoped ledger of tool calls that failed validation and were
 * never subsequently made to work — and the gate that stops a gezel from
 * declaring a phase done while one is outstanding.
 *
 * The failure this exists to catch: a gezel hits the same validation
 * error on the same tool over and over, concludes the *tool* is broken,
 * writes a task note saying so, and calls `advance_task_step` anyway —
 * passing the phase gate on a deliverable produced by some earlier
 * attempt. Wild-caught on task `default/3` step `publish`: nineteen
 * attempts, `convert_document` rejected every time, and the notes chain
 * shows each attempt teaching the next one that the blocker was
 * unfixable ("convert_document tool fails with persistent schema
 * validation errors — same blocker as attempts 15-18… Gate criteria met
 * by existing deliverable from attempt 15. Advancing."). The gate's
 * declarative checks passed because the file from attempt 15 was still
 * on disk, so nothing stopped the advance.
 *
 * The rule enforced here is narrow on purpose: you may not advance a
 * task step while a tool you invoked this session is sitting on a
 * REPEATED, IDENTICAL validation rejection with no later success. That
 * is a state where the work of this attempt demonstrably did not happen,
 * regardless of what is on disk from a previous one.
 *
 * Deliberately NOT blocked: transport faults, timeouts, permission
 * denials, and one-off mistakes the model corrected. Those are either
 * not the model's to fix or already fixed, and blocking on them would
 * wedge legitimate work.
 *
 * Scope is the session (the bridge pool's lifetime), and it spans every
 * bridge in that pool — the failing tool usually lives on a third-party
 * bridge (DocBlocks) while `advance_task_step` lives on gezel-mcp.
 */

import { createLogger } from '../log.js';
import { canonicalToolName } from '../tools/tool-names.js';

const log = createLogger('mcp-bridge');

/**
 * Identical failures needed before a tool is treated as unresolved.
 *
 * Two, not three: the signature match is already strict (same tool, same
 * normalized error text, no success in between), so a second identical
 * rejection means the model's correction attempt changed nothing. In the
 * incident this is drawn from, the deciding session logged exactly two
 * identical `convert_document` rejections before the gezel gave up and
 * advanced — a threshold of three would have let that through.
 */
const DEFAULT_REPEAT_THRESHOLD = 2;

/**
 * Tools whose success would declare work complete. Blocked while an
 * unresolved validation failure stands.
 *
 * `set_task_status` stays ungated: pausing remains the user's and a
 * coordinator's move, and a gate here would only change who is refused.
 * The refusal below never prescribes it, though. A step session cannot
 * resume its own paused task and `advance_task_step` refuses a paused one,
 * so a step that paused itself was locked out for good (the same lesson as
 * the cap-blocker escalation in local-tool-call-salvage.ts). Its honest
 * exit is a blocker note and the end of its turn.
 */
const DEFAULT_GATED_TOOLS: readonly string[] = ['advance_task_step'];

/**
 * Error shapes that mean "the arguments were rejected" — the only class
 * that counts here. Matches both the raw upstream Zod/MCP blob and the
 * plain-English rewrites from `zod-error-translator`.
 */
const VALIDATION_ERROR_PATTERNS: readonly RegExp[] = [
  /rejected by validator/i,
  /invalid arguments for tool/i,
  /\bmcp error -32602\b/i,
  /\bwrong type:/i,
  /\bmissing required fields:/i,
  /instead of a real object\/array/i,
];

/**
 * Tools whose failure means a step's work was not saved. A model that emits
 * a save and `advance_task_step` in one batch has not read the save's result
 * when the advance runs: squisq/38 queued a `write_artifact` the
 * factual-writing check refused and an advance behind it, so each step spent
 * a gate attempt on a file that was never written (2026-11-09).
 */
const SAVE_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'write_artifact',
  'replace_in_artifact',
  'write_document',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'insert_at_marker',
  'apply_patch',
  'copy_artifact_to_workspace',
  'write_task_note',
  'doc_insert_text',
  'doc_replace_selection',
  'slide_insert',
]);

/** What a save wrote to: its path, or the tool itself when it names none. */
function saveTarget(toolName: string, args: Record<string, unknown> | undefined): string {
  const path = args?.path;
  return typeof path === 'string' && path.trim() ? path.trim() : toolName;
}

export function isValidationFailure(text: string): boolean {
  return VALIDATION_ERROR_PATTERNS.some((re) => re.test(text));
}

/**
 * Collapse an error message to a comparison key. Whitespace and case are
 * noise; everything else is kept, because two rejections that differ in
 * WHICH field is wrong are genuinely different failures and the model
 * making progress between them should not be treated as spinning.
 */
function signature(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 600);
}

interface Entry {
  count: number;
  signature: string;
  lastMessage: string;
}

export interface UnresolvedToolFailureLedgerOpts {
  repeatThreshold?: number;
  gatedTools?: readonly string[];
  /**
   * Whether the session can call a tool. The refusal names `write_task_note`
   * only when it is callable; absent, it is assumed wired, as it is on every
   * task session's gezel-mcp roster.
   */
  hasTool?: (name: string) => boolean;
}

export class UnresolvedToolFailureLedger {
  private readonly entries = new Map<string, Entry>();
  /** Saves that failed with no later success on the same target, by target. */
  private readonly unsaved = new Map<string, { toolName: string; message: string }>();
  /** Targets that have already held an advance; each holds one until it saves. */
  private readonly heldTargets = new Set<string>();
  private readonly repeatThreshold: number;
  private readonly gatedTools: ReadonlySet<string>;
  private readonly hasTool: ((name: string) => boolean) | undefined;

  constructor(opts: UnresolvedToolFailureLedgerOpts = {}) {
    this.repeatThreshold = opts.repeatThreshold ?? DEFAULT_REPEAT_THRESHOLD;
    this.gatedTools = new Set(opts.gatedTools ?? DEFAULT_GATED_TOOLS);
    this.hasTool = opts.hasTool;
  }

  /**
   * Fold one completed tool call into the ledger. Call with the FINAL
   * model-facing text, after error translation — that is the text the
   * model actually saw and re-reacted to, so it's the right thing to
   * compare for "identical".
   */
  record(
    advertisedName: string,
    text: string,
    isError: boolean,
    args?: Record<string, unknown>,
  ): void {
    // Key on the canonical name so a legacy spelling and its canonical
    // form are the same tool — otherwise a naming-A/B session could fail
    // under one spelling and clear under the other.
    const toolName = canonicalToolName(advertisedName);
    if (SAVE_TOOLS.has(toolName)) {
      const target = saveTarget(toolName, args);
      if (!isError) {
        this.unsaved.delete(target);
        this.heldTargets.delete(target);
      } else if (!this.heldTargets.has(target)) {
        this.unsaved.set(target, { toolName: advertisedName, message: text });
      }
    }
    if (!isError) {
      // Any success clears the tool: whatever was wrong, the model
      // found a shape that works and is no longer spinning.
      if (this.entries.delete(toolName)) {
        log.debug(`unresolved-failure ledger cleared for ${toolName} after a successful call`);
      }
      return;
    }
    if (!isValidationFailure(text)) return;
    const sig = signature(text);
    const prior = this.entries.get(toolName);
    if (prior && prior.signature === sig) {
      prior.count += 1;
      prior.lastMessage = text;
      if (prior.count === this.repeatThreshold) {
        log.info(
          `unresolved-failure ledger: ${toolName} has failed validation identically ${prior.count}× — step advancement is blocked until it succeeds`,
        );
      }
      return;
    }
    // A DIFFERENT validation error is progress of a kind — the model
    // changed something. Restart the count against the new signature
    // rather than accumulating across distinct problems.
    this.entries.set(toolName, { count: 1, signature: sig, lastMessage: text });
  }

  /** Tools currently sitting on a repeated, unresolved validation failure. */
  unresolved(): Array<{ toolName: string; count: number; lastMessage: string }> {
    const out: Array<{ toolName: string; count: number; lastMessage: string }> = [];
    for (const [toolName, entry] of this.entries) {
      if (entry.count >= this.repeatThreshold) {
        out.push({ toolName, count: entry.count, lastMessage: entry.lastMessage });
      }
    }
    return out;
  }

  /**
   * Reason to refuse `toolName`, or null to allow it. The returned text
   * is what the model sees as the tool result, so it names the blocker
   * and the two legal ways out — fix the call, or record the blocker and
   * end the turn.
   */
  blockReason(advertisedName: string): string | null {
    const toolName = canonicalToolName(advertisedName);
    if (!this.gatedTools.has(toolName)) return null;
    const blockers = this.unresolved();
    if (blockers.length === 0) return this.takeUnsavedHold(advertisedName);
    const list = blockers.map((b) => `\`${b.toolName}\` (${b.count}× identical)`).join(', ');
    const detail = blockers[0]!.lastMessage.trim();
    const stop =
      (this.hasTool?.('write_task_note') ?? true)
        ? 'record the blocker with `write_task_note` (the tool, its rejection, what you tried) and end your turn.'
        : 'state the blocker in your reply (the tool, its rejection, what you tried) and end your turn.';
    return [
      `ERROR: \`${advertisedName}\` refused — you have an unresolved tool failure this session: ${list}.`,
      'A step cannot be completed while a tool you needed is still rejecting your calls.',
      'Work already on disk from an EARLIER attempt does not satisfy this step: this attempt has to do the work.',
      '',
      `Last rejection: ${detail}`,
      '',
      'Fix the failing call and make it succeed — then advancing is allowed again.',
      `If it cannot be made to work, ${stop} Do not claim the step is done.`,
    ].join('\n');
  }

  /**
   * Hold one advance behind a save that failed since its target last saved.
   * Held once per target: the hold puts the failure in front of the model,
   * and an advance it then makes anyway goes to the step gate, so a save
   * that can never work does not trap the step between the two calls.
   */
  private takeUnsavedHold(advertisedName: string): string | null {
    if (this.unsaved.size === 0) return null;
    const failed = [...this.unsaved].map(([target, { toolName, message }]) => {
      const what = target === canonicalToolName(toolName) ? '' : ` of \`${target}\``;
      const first = message.trim().split('\n')[0] ?? '';
      const reason = first.length > 300 ? `${first.slice(0, 299)}…` : first;
      return `- \`${toolName}\`${what}: ${reason}`;
    });
    for (const target of this.unsaved.keys()) this.heldTargets.add(target);
    this.unsaved.clear();
    log.info(
      `unresolved-failure ledger: held ${advertisedName} behind ${failed.length} failed save(s)`,
    );
    return [
      `ERROR: \`${advertisedName}\` was not run: ${failed.length === 1 ? 'a save' : 'saves'} you made for this step failed, so that work is not saved.`,
      ...failed,
      '',
      'Read that result, fix what it names, and save again. Then advance.',
    ].join('\n');
  }
}
