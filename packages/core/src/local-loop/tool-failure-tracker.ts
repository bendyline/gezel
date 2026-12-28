/**
 * Per-turn consecutive-failure tracker for the local-provider tool
 * loop. Catches the failure mode where a model (Qwen 3.6 27B at heavy
 * quant in particular) keeps re-emitting a tool call with a
 * structurally-wrong argument shape, gets the same Zod-validation
 * error every time, "diagnoses" the schema in chat, and re-tries —
 * forever, until the 30-min wall-clock cap or 96-iteration loop cap
 * fires. Both backstops are too slow for a real user.
 *
 * Failure detection: most bridge failures are `ERROR:`-prefixed, but
 * some MCP handlers return plain teaching errors such as "replace_lines
 * was rejected..." or "Write failed: fetch failed". Treat those as
 * failures too so source-edit validation loops get the same guardrails.
 *
 * Counter scope is **per-tool-name**. A different tool succeeding does
 * NOT reset another tool's counter — the model could be ping-ponging
 * between two broken calls. The same tool succeeding on a different
 * arg shape DOES reset (the schema is satisfied, model recovered).
 *
 * Two thresholds:
 *   - `softWarningAt` (default 3) — append a runtime nudge to the
 *     tool result text the model sees on its next iteration. Tells it
 *     to stop retrying and either explain to the user or pick a
 *     different approach. The wording is structured to override the
 *     cookbook's retry-leaning rules.
 *   - `hardAbortAt` (default 5) — caller breaks the loop and surfaces
 *     a user-facing error. The transcript is preserved so debugging
 *     is possible.
 */

import { TurnAbortError } from './turn-abort-error.js';

const SOFT_WARNING_AT_DEFAULT = 3;
const HARD_ABORT_AT_DEFAULT = 5;
const TRANSPORT_ABORT_AT = 2;
const NON_RETRYABLE_ABORT_AT = 2;
/** A write cannot recover from missing evidence by changing its prose. */
const GROUNDING_REQUIRED_ABORT_AT = 3;

/**
 * `write_artifact` refusals caused by an existing workspace file at the
 * target path abort sooner than the generic limit. Unlike a malformed-args
 * error, retrying is *structurally* hopeless: the call shape is fine, the
 * PATH is the problem, so an identical retry can never succeed — and a role
 * without `write_file` (a voorman) has no valid retry at all. The only
 * correct move is to hand off. We nudge toward a handoff from the FIRST
 * refusal (below) and abort after this many, instead of burning the full
 * `hardAbortAt` budget on a doomed call. Wild-caught (qwen3.6
 * voorman "Space Shooter Arcade"): after correctly delegating the change,
 * the foreman also tried to `write_artifact("script.js")` herself and
 * re-issued the identical refused call until the 5-fail hard abort killed
 * the turn.
 */
const ARTIFACT_COLLISION_ABORT_AT = 3;

/**
 * The write guard refuses a write far shorter than the file it would replace.
 * Gemma 4 12B sent the same 676-byte fragment for a 5,921-byte page five times
 * and heard "re-emitting the whole file keeps corrupting it" — but nothing had
 * been written, and it believed it was sending the whole file (petshop,
 * 2026-10-30). The refusal is explained from the first one, and the turn stops
 * at the third byte-identical refusal instead of the fifth.
 */
const FRAGMENT_REPEAT_ABORT_AT = 3;

/**
 * The write tools refuse text aimed at a raster image path (`sunset.png`), and
 * the refusal names the tool that can make one. No retry of the write can
 * succeed, so this is the non-retryable shape: one chance to follow the named
 * tool, then stop. A qwen3.8-27b Illustrator wrote "placeholder" into
 * `sunset.png` five times and was told at the third to edit the file by line
 * number (tool-routing-image, 2026-12-02).
 */
const RASTER_IMAGE_ABORT_AT = 2;

/** Why a source write failed, which picks the next corrective. */
export type SourceWriteFailureKind =
  | 'truncated'
  | 'not-persisted'
  | 'grounding-required'
  | 'fragment'
  | 'raster-image';

export interface ToolFailureTrackerOpts {
  softWarningAt?: number;
  hardAbortAt?: number;
  /**
   * Surgical edit tools (`replace_in_file` / `insert_at_marker` / …) are on
   * the roster this turn — i.e. the deliverable is a MODIFICATION of an
   * existing file, not a fresh create. When set, a repeated source-edit
   * failure steers the model toward a targeted patch instead of the
   * default "re-emit the entire file" advice, which only re-corrupts a
   * large file a weak model can't reproduce. See the source-edit branches
   * in {@link recordResult} / {@link buildAbortMessage}.
   */
  surgicalEditsAvailable?: boolean;
  /**
   * Role-delegation tools (`delegate_meester` / `delegate_voorman` / …) are
   * on the roster this turn. When set, repeated source-edit failures steer
   * the model to HAND THE FILE to a more capable model instead of thrashing
   * to a plain abort — the edit-tool merry-go-round is a coordination/
   * coherence limit a bigger model clears, not something more nudging fixes.
   * Wild-caught: a gemma4-12b couldn't land any edit to a 9 KB
   * file (full rewrite truncated + guard-rejected, byte-match patches
   * missed) and just aborted, with delegate_* tools sitting unused.
   */
  delegationAvailable?: boolean;
  /**
   * Whether `write_artifact` / `write_file` are on this turn's roster. A
   * read that keeps answering "not found" is usually a deliverable the
   * model was told to CREATE, so the corrective names the writer — but only
   * one the turn actually wired.
   */
  artifactWriterAvailable?: boolean;
  workspaceWriterAvailable?: boolean;
  /**
   * Whether `list_artifacts` or `list_dir` is on this turn's roster. Without
   * one, "list the directory" is advice the model cannot follow, so the
   * corrective tells it to stop guessing instead.
   */
  listerAvailable?: boolean;
}

/** What a provider keeps of the failing call that ended its tool loop. */
export interface ToolFailureLoop {
  tool: string;
  count: number;
  sourceFailureKind?: SourceWriteFailureKind;
  transportFailure?: boolean;
  missingPath?: boolean;
}

export interface ToolFailureResult {
  /** The tool output, possibly augmented with a soft-warning footer. */
  output: string;
  /** True when the consecutive-fail count hit `hardAbortAt`. */
  shouldAbort: boolean;
  /** Current consecutive-fail count for this tool (0 when result was a success). */
  count: number;
  /** Source-write failure class used to choose the next-turn corrective. */
  sourceFailureKind?: SourceWriteFailureKind;
  /** The shared internal MCP/service transport failed, not this tool's schema. */
  transportFailure?: boolean;
  /** The failing calls were reads of a path that does not exist. */
  missingPath?: boolean;
}

export class ToolFailureTracker {
  private readonly failures = new Map<string, number>();
  private readonly lastFailureOutput = new Map<string, string>();
  private readonly identicalFailures = new Map<string, number>();
  private transportFailures = 0;
  private readonly softWarningAt: number;
  private readonly hardAbortAt: number;
  private readonly surgicalEditsAvailable: boolean;
  private readonly delegationAvailable: boolean;
  private readonly artifactWriterAvailable: boolean;
  private readonly workspaceWriterAvailable: boolean;
  private readonly listerAvailable: boolean;

  constructor(opts: ToolFailureTrackerOpts = {}) {
    this.softWarningAt = opts.softWarningAt ?? SOFT_WARNING_AT_DEFAULT;
    this.hardAbortAt = opts.hardAbortAt ?? HARD_ABORT_AT_DEFAULT;
    this.surgicalEditsAvailable = opts.surgicalEditsAvailable ?? false;
    this.delegationAvailable = opts.delegationAvailable ?? false;
    this.artifactWriterAvailable = opts.artifactWriterAvailable ?? false;
    this.workspaceWriterAvailable = opts.workspaceWriterAvailable ?? false;
    this.listerAvailable = opts.listerAvailable ?? false;
  }

  /**
   * Record the outcome of one tool call. Returns the (possibly-
   * augmented) output the caller should hand back to the model, plus
   * a flag indicating the loop should now abort.
   */
  recordResult(toolName: string, output: string): ToolFailureResult {
    if (!isFailureOutput(output)) {
      // Success — reset this tool's counter.
      this.failures.set(toolName, 0);
      this.lastFailureOutput.delete(toolName);
      this.identicalFailures.delete(toolName);
      // Any successful MCP call proves the shared backchannel is reachable.
      this.transportFailures = 0;
      return { output, shouldAbort: false, count: 0 };
    }
    if (isTransportFailureOutput(output)) {
      this.transportFailures += 1;
      const count = this.transportFailures;
      if (count >= TRANSPORT_ABORT_AT) {
        return { output, shouldAbort: true, count, transportFailure: true };
      }
      return {
        output: `${output}\n\n[runtime] Gezel's internal tool connection is unavailable. Do not retry this call or switch to another tool; they share the same connection. End the turn and report the internal connection failure.`,
        shouldAbort: false,
        count,
        transportFailure: true,
      };
    }
    const identical =
      this.lastFailureOutput.get(toolName) === output
        ? (this.identicalFailures.get(toolName) ?? 1) + 1
        : 1;
    this.identicalFailures.set(toolName, identical);
    this.lastFailureOutput.set(toolName, output);
    if (isCommandExitFailure(toolName, output)) {
      // The tool worked: the command ran, and its exit code and output are the
      // result. Edit, build, test makes a new one each time, so only an exact
      // repeat counts toward the stop. A Qwen4 run compiling a C extension hit
      // a missing header, a type error, an import error and a segfault, editing
      // between each, and was stopped as five failures (Terminal-Bench,
      // 2026-12-08).
      this.failures.set(toolName, 0);
      if (identical >= this.hardAbortAt) {
        return { output, shouldAbort: true, count: identical };
      }
      if (identical >= this.softWarningAt) {
        return {
          output: `${output}\n\n[runtime] This command failed the same way ${identical} times in a row. Running it again will not change the result: change the code, the command or the approach first.`,
          shouldAbort: false,
          count: identical,
        };
      }
      return { output, shouldAbort: false, count: identical };
    }
    const fails = (this.failures.get(toolName) ?? 0) + 1;
    this.failures.set(toolName, fails);
    // A tool may label a stale reference as non-retryable while still
    // offering a different recovery tool (for example list_projects or
    // start_project). Give the model one chance to follow that route, but
    // stop the turn if it ignores the directive and submits another failing
    // call to the same tool. A corrected call that succeeds still resets the
    // counter through the success branch above.
    if (isNonRetryableFailureOutput(output)) {
      if (fails >= NON_RETRYABLE_ABORT_AT) {
        return { output, shouldAbort: true, count: fails };
      }
      return {
        output: `${output}\n\n[runtime] This reference is stale. Do not call \`${toolName}\` again with it. Use the recovery action named in the error instead.`,
        shouldAbort: false,
        count: fails,
      };
    }
    // Unrecoverable workspace-collision refusal: a short, handoff-shaped
    // nudge from the very first failure, and a lower abort ceiling. The
    // path (not the args) is wrong, so the generic "STOP retrying / pick a
    // different call shape" nudge — which only fires at `softWarningAt` —
    // is both too late and aimed at the wrong fix. There is no different
    // call shape; there is only a handoff.
    if (isUnrecoverableArtifactCollision(output)) {
      if (fails >= ARTIFACT_COLLISION_ABORT_AT) {
        return { output, shouldAbort: true, count: fails };
      }
      return {
        output: `${output}\n\n[runtime] \`${toolName}\` was refused because the path is a WORKSPACE file — this call will never succeed (you don't have workspace write access) and retrying is pointless. If you've already delegated this file to a developer, you're done: stop. Otherwise hand off NOW — e.g. \`message_gezel\` / \`delegate_developer\`, or \`ensure_gezel\` + \`create_task\` + \`assign_task\`. Do not call \`${toolName}\` for this path again.`,
        shouldAbort: false,
        count: fails,
      };
    }
    if (isRasterImageWriteRefusal(output)) {
      const sourceFailureKind = 'raster-image' as const;
      if (fails >= RASTER_IMAGE_ABORT_AT) {
        return { output, shouldAbort: true, count: fails, sourceFailureKind };
      }
      const next = /`generate_image\(/.test(output)
        ? ' Your next call must be `generate_image` with `saveAs` set to this path.'
        : ' Use the tool named above, or say in your reply that no tool on your roster can make the image.';
      return {
        output: `${output}\n\n[runtime] Nothing was written. No text, placeholder or base64 becomes an image, so \`${toolName}\` can never make this file. Do not call \`${toolName}\` for this path again.${next}`,
        shouldAbort: false,
        count: fails,
        sourceFailureKind,
      };
    }
    if (isDraftPlanGateFailure(toolName, output)) {
      if (fails >= this.hardAbortAt) {
        return { output, shouldAbort: true, count: fails };
      }
      return {
        output: `${output}\n\n[runtime] This draft-plan failure means one or more build steps still lack a deliverable gate. STOP calling \`${toolName}\`. Your next tool call must be \`set_step_deliverable\` for one exact step id listed above. Repeat one \`set_step_deliverable({ task, stepId, path, kind })\` call per listed ungated step, then continue. Do not narrate that gates were attached until \`set_step_deliverable\` returns success.`,
        shouldAbort: false,
        count: fails,
      };
    }
    if (isMissingPathReadFailure(toolName, output)) {
      // The call shape is fine; the path is not there. On invoice-run
      // (2026-09-18) a gate named `tasks/1/scope.md` as missing and the model
      // spent five `read_file` calls looking for it, then was told it
      // "couldn't find a working call shape" — the one diagnosis that could
      // not help, since the file was its own deliverable to create.
      if (fails >= this.hardAbortAt) {
        return { output, shouldAbort: true, count: fails, missingPath: true };
      }
      if (fails >= this.softWarningAt) {
        return {
          output: `${output}\n\n[runtime] This is your ${ordinalSuffix(fails)} consecutive \`${toolName}\` on a path that does not exist. The call shape is fine — the file is not there, and reading it again cannot create it. ${missingPathRemedy(this.artifactWriterAvailable, this.workspaceWriterAvailable, this.listerAvailable)}`,
          shouldAbort: false,
          count: fails,
          missingPath: true,
        };
      }
      return { output, shouldAbort: false, count: fails, missingPath: true };
    }
    const sourceFailureKind: SourceWriteFailureKind | undefined = isSourceEditFailureTool(toolName)
      ? isGroundingRequiredWriteFailure(output)
        ? 'grounding-required'
        : isTruncatedSourceWriteFailure(output)
          ? 'truncated'
          : isAtomicallyRejectedSourceWriteFailure(output)
            ? 'not-persisted'
            : isFragmentWriteRefusal(output)
              ? 'fragment'
              : undefined
      : undefined;
    if (sourceFailureKind === 'fragment') {
      if (identical >= FRAGMENT_REPEAT_ABORT_AT || fails >= this.hardAbortAt) {
        return { output, shouldAbort: true, count: fails, sourceFailureKind };
      }
      return {
        output: `${output}\n\n[runtime] ${fragmentCorrective(this.surgicalEditsAvailable)}`,
        shouldAbort: false,
        count: fails,
        sourceFailureKind,
      };
    }
    if (sourceFailureKind === 'grounding-required' && fails >= GROUNDING_REQUIRED_ABORT_AT) {
      return { output, shouldAbort: true, count: fails, sourceFailureKind };
    }
    if (fails >= this.hardAbortAt) {
      return {
        output,
        shouldAbort: true,
        count: fails,
        ...(sourceFailureKind ? { sourceFailureKind } : {}),
      };
    }
    if (fails >= this.softWarningAt) {
      if (isSourceEditFailureTool(toolName)) {
        const output2 =
          sourceFailureKind === 'grounding-required'
            ? `${output}\n\n[runtime] This write is blocked because you have not collected source evidence. STOP calling \`${toolName}\`. Follow the lookup instruction above now; only write after a research tool returns evidence.`
            : this.surgicalEditsAvailable && !sourceFailureKind
              ? `${output}\n\n[runtime] This is your ${ordinalSuffix(fails)} consecutive failure of \`${toolName}\` this turn. STOP re-emitting the whole file — retyping the full source keeps corrupting it. Make a TARGETED edit by LINE NUMBER: \`replace_lines({ path, startLine, endLine, content })\` — read the line range off the \`read_file\` gutter and supply ONLY the corrected lines (no \`find\` string to reproduce). If the latest user/check message names a different missing deliverable path, write that exact path next.${this.delegationAvailable ? DELEGATE_HANDOFF_HINT : ''}`
              : `${output}\n\n[runtime] This is your ${ordinalSuffix(fails)} consecutive failure of \`${toolName}\` this turn. STOP retrying fragments or surgical edits.${
                  this.delegationAvailable
                    ? DELEGATE_HANDOFF_HINT
                    : ' If the latest user/check message names a different missing deliverable path, write that exact path next. Otherwise read the current file if needed, then call `write_file` once with the complete corrected source file: full HTML/JS/CSS from the first byte through the final closing tag.'
                }`;
        return {
          output: output2,
          shouldAbort: false,
          count: fails,
          ...(sourceFailureKind ? { sourceFailureKind } : {}),
        };
      }
      return {
        output: `${output}\n\n[runtime] This is your ${ordinalSuffix(fails)} consecutive failure of \`${toolName}\` this turn. STOP retrying \`${toolName}\` — the same call shape will keep failing. Either tell the user the structured call failed and ask them to retry, or accomplish the work a different way.`,
        shouldAbort: false,
        count: fails,
      };
    }
    return {
      output,
      shouldAbort: false,
      count: fails,
      ...(sourceFailureKind ? { sourceFailureKind } : {}),
    };
  }

  /**
   * Build the user-facing error message thrown when `shouldAbort` is
   * true. Provider name flows in so the message reads "[Mac AI]" /
   * "[Ollama]" / "[llama.cpp]" — same convention as the rest of each
   * provider's error surface.
   */
  static buildAbortMessage(opts: {
    providerLabel: string;
    toolName: string;
    count: number;
    /** See {@link ToolFailureTrackerOpts.surgicalEditsAvailable}. */
    surgicalEditsAvailable?: boolean;
    /** See {@link ToolFailureTrackerOpts.delegationAvailable}. */
    delegationAvailable?: boolean;
    /** See {@link ToolFailureResult.sourceFailureKind}. */
    sourceFailureKind?: SourceWriteFailureKind;
    transportFailure?: boolean;
    /** See {@link ToolFailureResult.missingPath}. */
    missingPath?: boolean;
    artifactWriterAvailable?: boolean;
    workspaceWriterAvailable?: boolean;
    listerAvailable?: boolean;
  }): string {
    if (opts.missingPath) {
      return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` answered "not found" ${opts.count} times in a row this turn. The path does not exist and reading it again cannot create it. ${missingPathRemedy(opts.artifactWriterAvailable ?? false, opts.workspaceWriterAvailable ?? false, opts.listerAvailable ?? false)}`;
    }
    if (opts.sourceFailureKind === 'raster-image') {
      return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` was refused ${opts.count} times: text written to an image path is not an image, and nothing was written. Do not write text to that path again. Make the image with the tool the refusal named, or say in your reply that no tool on your roster can make one.`;
    }
    if (opts.transportFailure) {
      return `[${opts.providerLabel}] aborting — Gezel's internal tool connection failed ${opts.count} times in this turn. The calls were not rejected by their schemas; the local service backchannel was unavailable, so changing tools or arguments cannot recover this turn.`;
    }
    if (isSourceEditFailureTool(opts.toolName)) {
      if (opts.sourceFailureKind === 'fragment') {
        return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` was refused ${opts.count} times. ${fragmentCorrective(opts.surgicalEditsAvailable ?? false)}`;
      }
      if (opts.sourceFailureKind === 'grounding-required') {
        return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` was blocked ${opts.count} times because no source evidence had been collected. STOP writing. In the next continuation, call the research or search tool named in the latest refusal first, then write from its returned evidence.`;
      }
      // Burned the whole budget failing to edit one file — a coordination/
      // coherence limit more nudging won't clear. If the model can delegate,
      // that's the move (a bigger model lands the edit); only fall back to
      // edit-tool advice when there's no one to hand off to.
      if (opts.delegationAvailable) {
        return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` failed ${opts.count} times in a row this turn. You've shown you can't land this edit. STOP editing this file yourself and hand it to a more capable model: \`delegate_meester\` (or \`delegate_voorman\`), naming the file and the exact change needed.`;
      }
      if (opts.surgicalEditsAvailable && !opts.sourceFailureKind) {
        return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` failed ${opts.count} times in a row this turn. Re-emitting the whole file keeps corrupting it. Don't rewrite the entire file — make one targeted \`replace_lines({ path, startLine, endLine, content })\` edit by line number (read the range off the \`read_file\` gutter; supply only the corrected lines). If the latest user/check message names a different missing deliverable path, write that exact path next.`;
      }
      return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` failed ${opts.count} times in a row this turn. Stop emitting source fragments or more surgical edits. If the latest user/check message names a different missing deliverable path, write that exact path next. Otherwise your next attempt must use one complete \`write_file({ path, content })\` call for the same file, containing the entire corrected source file from first byte through final closing tag.`;
    }
    // Deliberately does NOT assert that the arguments were malformed. This
    // line used to read "the model couldn't find a working call shape", which
    // on schema-migration was simply false — every call logged `keys=path`
    // and the real cause was a repair surface with no creating tool in it.
    // A wrong diagnosis here costs more than no diagnosis: it sends whoever
    // reads it hunting for an argument-schema bug that does not exist.
    return `[${opts.providerLabel}] aborting — \`${opts.toolName}\` failed ${opts.count} times in a row this turn. The tool result history is preserved, and the repeated error text there is the diagnosis — the arguments may be fine and the call still impossible (a path that does not exist, or a tool that cannot create one). Ask the gezel to try a different approach, or report the bug.`;
  }

  /**
   * Plain-language summary for the user-facing failure banner — the
   * counterpart to {@link buildAbortMessage}'s model-facing corrective.
   * No `[provider]` prefix and no "you must call X" imperatives: the user
   * can't act on tool-call advice, so we tell them what happened and what
   * they can do (retry, or move to a stronger model).
   */
  static buildUserMessage(opts: {
    toolName: string;
    count: number;
    delegationAvailable?: boolean;
    sourceFailureKind?: SourceWriteFailureKind;
    transportFailure?: boolean;
    missingPath?: boolean;
  }): string {
    if (opts.missingPath) {
      return 'The model kept reading a file that does not exist, so the turn was stopped. Try sending your message again.';
    }
    if (opts.sourceFailureKind === 'raster-image') {
      return 'The model kept writing text into an image file, so the turn was stopped. Nothing was written. Try sending your message again.';
    }
    if (opts.transportFailure) {
      return `Gezel lost its internal tool connection, so the turn was stopped after ${opts.count} failed calls. Your chat and completed tool history were preserved; retry after the service reconnects.`;
    }
    if (isSourceEditFailureTool(opts.toolName)) {
      if (opts.sourceFailureKind === 'fragment') {
        return 'The model kept sending part of a file in place of the whole file, so the turn was stopped. Nothing was overwritten. Try sending your message again.';
      }
      if (opts.sourceFailureKind === 'grounding-required') {
        return `The model kept trying to save factual text before researching, so the turn was stopped after ${opts.count} blocked writes. The next continuation will be directed to collect source evidence first.`;
      }
      const handoff = opts.delegationAvailable
        ? ' Try sending your message again, or hand the file to a more capable model.'
        : ' Try sending your message again, or switch to a more capable model in Settings.';
      return `The model couldn't apply its file edit after ${opts.count} tries, so the turn was stopped.${handoff}`;
    }
    return `The model's \`${opts.toolName}\` calls failed ${opts.count} times in a row, so the turn was stopped. Try sending your message again.`;
  }

  /**
   * Build the {@link TurnAbortError} to throw — model-facing corrective on
   * `message`, user-facing summary on `userMessage`. Throw sites use this
   * instead of `new Error(buildAbortMessage(...))` so both audiences are
   * carried through to the chat manager's catch.
   */
  /** Build the abort for a provider's tool loop from what it kept of the failure. */
  static buildLoopAbort(args: {
    providerLabel: string;
    loop: ToolFailureLoop;
    surgicalEditsAvailable: boolean;
    delegationAvailable: boolean;
    artifactWriterAvailable: boolean;
    workspaceWriterAvailable: boolean;
    listerAvailable?: boolean;
  }): TurnAbortError {
    const { loop } = args;
    return ToolFailureTracker.buildAbort({
      providerLabel: args.providerLabel,
      toolName: loop.tool,
      count: loop.count,
      surgicalEditsAvailable: args.surgicalEditsAvailable,
      delegationAvailable: args.delegationAvailable,
      ...(loop.sourceFailureKind ? { sourceFailureKind: loop.sourceFailureKind } : {}),
      ...(loop.transportFailure ? { transportFailure: true } : {}),
      ...(loop.missingPath
        ? {
            missingPath: true,
            artifactWriterAvailable: args.artifactWriterAvailable,
            workspaceWriterAvailable: args.workspaceWriterAvailable,
            listerAvailable: args.listerAvailable ?? false,
          }
        : {}),
    });
  }

  static buildAbort(opts: {
    providerLabel: string;
    toolName: string;
    count: number;
    surgicalEditsAvailable?: boolean;
    delegationAvailable?: boolean;
    sourceFailureKind?: SourceWriteFailureKind;
    transportFailure?: boolean;
    missingPath?: boolean;
    artifactWriterAvailable?: boolean;
    workspaceWriterAvailable?: boolean;
    listerAvailable?: boolean;
  }): TurnAbortError {
    return new TurnAbortError(
      ToolFailureTracker.buildAbortMessage(opts),
      ToolFailureTracker.buildUserMessage(opts),
    );
  }
}

const MISSING_PATH_READ_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'read_files',
  'read_artifact',
  'read_artifacts',
  'stat',
  'list_dir',
  'list_artifacts',
  'grep_files',
  'grep_artifact',
  'validate',
  'read_doc_as_markdown',
]);

function isMissingPathReadFailure(toolName: string, output: string): boolean {
  return MISSING_PATH_READ_TOOLS.has(toolName) && /\bnot found\b/i.test(output);
}

/**
 * Name only the writer and lister the turn actually wired — a hint that
 * prescribes an absent tool is the McKinley Park shape (ADR 0001).
 */
function missingPathRemedy(
  artifactWriter: boolean,
  workspaceWriter: boolean,
  lister: boolean,
): string {
  const otherwise = lister
    ? 'Otherwise list the directory once and read the real path.'
    : 'Otherwise stop guessing: read only paths that appear exactly in your instructions or in a file you have already read.';
  if (artifactWriter && workspaceWriter) {
    return `If a gate or check named this path as YOUR deliverable, create it now: paths under \`tasks/<n>/\` are artifacts — \`write_artifact\`; other paths are workspace files — \`write_file\`. ${otherwise}`;
  }
  if (artifactWriter) {
    return `If a gate or check named this path as YOUR deliverable, create it now with \`write_artifact\` at exactly that path. ${otherwise}`;
  }
  if (workspaceWriter) {
    return `If a gate or check named this path as YOUR deliverable, create it now with \`write_file\` at exactly that path. ${otherwise}`;
  }
  return 'This roster cannot create files: record the blocker in a task note and end the turn instead of reading the path again.';
}

function isSourceEditFailureTool(toolName: string): boolean {
  return (
    toolName === 'write_file' || toolName === 'replace_in_file' || toolName === 'replace_lines'
  );
}

function isFailureOutput(output: string): boolean {
  const trimmed = output.trimStart();
  return (
    /^ERROR:/i.test(trimmed) ||
    /^[\w.-]+\s+was\s+rejected\b/i.test(trimmed) ||
    /^Write failed:/i.test(trimmed) ||
    /^Tool call failed:/i.test(trimmed) ||
    isGroundingRequiredWriteFailure(trimmed) ||
    isDraftPlanGateFailure('', trimmed)
  );
}

/** `run_command`'s heading for a command that ran and exited nonzero (mcp `formatRunCommandResult`). */
function isCommandExitFailure(toolName: string, output: string): boolean {
  if (toolName !== 'run_command') return false;
  const heading = output.trimStart().split('\n', 1)[0] ?? '';
  return /^(?:ERROR:\s*)?✗ \$ .* failed \(exit -?\d+\)\s*$/.test(heading);
}

function isTransportFailureOutput(output: string): boolean {
  // A command report came back over that connection. A refused connection in it
  // is the command's own: a test run against a server that is not up yet.
  if (/^(?:ERROR:\s*)?✗ /.test(output.trimStart())) return false;
  return /\bfetch failed\b|\bECONNREFUSED\b|\bECONNRESET\b|\bsocket hang up\b|\bconnection refused\b/i.test(
    output,
  );
}

function isNonRetryableFailureOutput(output: string): boolean {
  return /\[runtime:\s*non-retryable\]/i.test(output);
}

function isDraftPlanGateFailure(toolName: string, output: string): boolean {
  return (
    (toolName === '' || toolName === 'set_task_status') &&
    /^Cannot change draft task\b/i.test(output.trimStart()) &&
    /\bset_step_deliverable\b/i.test(output)
  );
}

/**
 * One-line steer to hand a repeatedly-failing file edit to a more capable
 * model. Used by both the soft nudge and the hard abort when delegation
 * tools are on the roster.
 */
const DELEGATE_HANDOFF_HINT =
  ' If edits keep failing, this file is beyond what you can reliably edit — STOP and hand it to a more capable model: `delegate_meester` (or `delegate_voorman`), naming the file and the exact change needed.';

function isTruncatedSourceWriteFailure(output: string): boolean {
  return /content looks truncated|final HTML tag is incomplete|<script>`? tag is opened but not closed|starts as full HTML but ends before|complete file contents in one tool call/i.test(
    output,
  );
}

/** The write tools' refusal of text aimed at a .png/.jpg/.webp path (mcp `rasterImageWriteRefusal`). */
function isRasterImageWriteRefusal(output: string): boolean {
  return /is a raster image, and text written to it is not an image/i.test(output);
}

/** The write guard's refusal of a write far shorter than the file it replaces. */
function isFragmentWriteRefusal(output: string): boolean {
  return /much shorter source file/i.test(output);
}

function fragmentCorrective(surgicalEditsAvailable: boolean): string {
  const edit = surgicalEditsAvailable
    ? ' To change part of it, edit only those lines with `replace_lines({ path, startLine, endLine, content })`, reading the range off the `read_file` gutter.'
    : '';
  return `Nothing was written, and the file on disk is unchanged: what you sent is much shorter than the file it would replace, so it reads as a fragment, not the whole file.${edit} To replace the file, read it, then send every line of the new version. Sending the same content again will be refused again.`;
}

function isAtomicallyRejectedSourceWriteFailure(output: string): boolean {
  return /THE FILE WAS NOT WRITTEN|no bytes from this call were persisted|rejected atomically/i.test(
    output,
  );
}

function isGroundingRequiredWriteFailure(output: string): boolean {
  return /no source evidence has been collected|facts that no evidence in this conversation shows/i.test(
    output,
  );
}

/**
 * A `write_artifact` refusal triggered by a pre-existing workspace file at
 * the same path — the MCP server's `Refusing write_artifact("…") because a
 * workspace … already exists at that path` guard. Detected on the output
 * text (prefixed `ERROR:` by the bridge), since that's all the tracker
 * sees. An identical retry can never clear it, so it gets the
 * `ARTIFACT_COLLISION_ABORT_AT` fast path rather than the generic budget.
 */
function isUnrecoverableArtifactCollision(output: string): boolean {
  return /Refusing write_artifact\(/i.test(output);
}

/** "1st", "2nd", "3rd", "4th"... for the failure-loop nudge text. */
function ordinalSuffix(n: number): string {
  const rem100 = n % 100;
  const suffix =
    rem100 >= 11 && rem100 <= 13
      ? 'th'
      : n % 10 === 1
        ? 'st'
        : n % 10 === 2
          ? 'nd'
          : n % 10 === 3
            ? 'rd'
            : 'th';
  return `${n}${suffix}`;
}
