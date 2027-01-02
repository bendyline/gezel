/**
 * The llama.cpp turn loop: one chat session against an OpenAI-compatible
 * `/v1/chat/completions` endpoint served by llama.cpp's own chat layer, with
 * the tool loop, salvage, constrained modes, repeat/failure tracking and
 * recovery around it. The daemon runs it against llama-server (and ds4); a
 * phone runs the same code against llama.cpp compiled into the app. Hosts
 * supply the transport (`fetchImpl` / `resolveBaseUrl`), the tool executor
 * and the engine host; nothing else differs between them.
 */

import {
  CONDENSED_TOOL_OUTPUT_NOTICE,
  FOLDED_TURN_STEPS_NOTICE,
  TRIMMED_TOOL_RESULT_NOTICE,
  autoCompactedNotice,
} from '../context-notices.js';
import {
  type PromptTokenAnchor,
  contextLimitTokens,
  estimatePromptTokens as estimateTokensFromAnchor,
  promptTokenAnchor,
  turnRoomTokens,
} from '../context-policy.js';
import { createLogger } from '../log.js';
import {
  type StartupCrashVerdict,
  formatExitCode,
  unrunnableBuildExit,
} from '../native/unrunnable-build.js';
import { leaksUntaggedReasoning } from '../ollama-models.js';
import {
  AbortedWhileQueuedError,
  type ProviderQueue,
  type QueueLease,
  UNQUEUED_LEASE,
} from '../runtime/provider-queue.js';
import { AwakeBudget, createAwakeTimeout } from '../suspend-clock.js';
import { ARTIFACT_WRITE_TOOLS } from '../tools/step-kit.js';
import { createThinkSplitter } from '../transform/think-splitter.js';
import { applyTuning } from '../tuning-apply.js';
import type { ResolvedTuning } from '../tuning-resolve.js';
import { turnCancelledMessage } from '../turn-cancel.js';
import { isProjectStartingCall } from '../work-routing/project-macro.js';
import { type BilledRequestUsage, BilledUsage } from './billed-usage.js';
import { prepareSalvagedCodeBlocks } from './code-block-salvage.js';
import { IN_TURN_KEEP_INTACT, condenseTurnToolResults } from './condense-presented-output.js';
import {
  FILE_REPAIR_MUTATION_TOOLS as SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES,
  FILE_REPAIR_READ_TOOLS as SCENARIO_FILE_REPAIR_READ_ONLY_TOOL_NAMES,
  FILE_REPAIR_TOOLS as SCENARIO_FILE_REPAIR_TOOL_NAMES,
  chatCompletionToolName,
  hasWriteFileTool,
  isFileRepairPrompt as isScenarioFileRepairPrompt,
  isSourceFileRepairPrompt as isSourceFileScenarioRepairPrompt,
  readFileOnlyTools,
  requiredToolOnly,
  fileRepairTargetPath as scenarioRepairTargetPath,
  writeFileOnlyTools,
} from './constrained-turn.js';
import {
  DEGENERATE_CONTENT_RUN_CHARS,
  DEGENERATE_REASONING_RUN_CHARS,
  type DegenerateEngineReport,
  type DegenerateRecovery,
  type DegenerateRun,
  DegenerateRunDetector,
  type DraftAcceptanceSample,
  buildDegenerateModelMessage,
  buildDegenerateUserMessage,
  describeDegenerateReport,
  normalizeDegenerateRecovery,
} from './degenerate-output.js';
import { DeliverableReadPaceTracker } from './deliverable-read-pacing.js';
import {
  extractDirectFileWorkPrerequisiteReadPaths,
  extractDirectFileWorkTargetPath,
  extractSingleFileSourceRepairTargetPath,
  hasDirectFileDeliverableWording,
  hasExplicitFullFileRewriteWording,
  isSingleFileSourceRepairRequest,
} from './direct-file-work-prompt.js';
import { collapseDuplicateToolCalls } from './duplicate-tool-calls.js';
import type {
  LocalEngineHost,
  LocalToolExecutor,
  NativeEngineExitSnapshot,
  SystemPromptLayers,
  ToolGrammarFallback,
} from './engine-host.js';
import {
  buildImmediateFileWriteNoMutationNudge,
  buildPrerequisiteRepairReadNudge,
  buildScenarioRepairNoMutationNudge,
  completeWorkspaceReadPaths,
  extractPrerequisiteRepairReadPaths,
  normalizeWorkspacePathForCompare,
  remainingPrerequisiteRepairReadPaths,
} from './file-repair-policy.js';
import { keepFileTurnThinking } from './file-turn-thinking.js';
import { sniffImageMime } from './image-mime.js';
import {
  findLoosePathArg,
  hasSalvageableImmediateFileWriteContent,
  looksLikeLooseSingleFileHtml,
  looseUnescapeToolArgumentText,
  salvageImmediateFileWriteArgs,
  tryRepairMalformedWriteToolArguments,
} from './immediate-write-salvage.js';
import {
  appendCapTruncationHintToRejectedWrite,
  appendTruncationHintToToolResult,
  buildUnknownToolNudge,
  callCutByOutputLimit,
  capRetryMaxTokens,
  cutOffCommandNotRunOutput,
  findClaudeInvokeToolCallSpans,
  findGemmaNativeToolCallSpans,
  findHermesFunctionToolCallSpans,
  findProseToolCallSpans,
  findShellToolCallSpans,
  findTruncatedJsonEnvelope,
  findTruncatedProseToolCall,
  findUnrecognizedFunctionMarkup,
  findUnrecognizedToolEnvelope,
  findXmlTagToolCallSpans,
  foldPreToolPreamble,
  isInlineCommandToolName,
  isPayloadMutationToolName,
  isWriteShapedToolName,
  parseJsonEnvelopeToolCalls,
  salvageWriteShapedTruncation,
  stripClaudeInvokeToolCallsFromText,
  stripGemmaNativeToolCallsFromText,
  stripHermesFunctionToolCallsFromText,
  stripJsonEnvelopesFromText,
  stripProseToolCallsFromText,
  stripShellToolCallsFromText,
  stripXmlTagToolCallsFromText,
} from './local-tool-call-salvage.js';
import {
  ConstrainedWriteRecovery,
  FileWriteOutcomes,
  LOCAL_TURN_LIMITS,
  LocalTurnPolicy,
  compactLocalTurn,
  isMissingRepairTargetOutput,
  mutationOnlyRepairTools as mutationOnlyScenarioRepairTools,
  patchOnlyRepairTools as patchOnlyExistingSourceEditTools,
  planFileTurn,
  sourceRepairTools as sourceFileScenarioRepairTools,
  toolRoundLimit,
  turnCheckpoint,
} from './local-turn-policy.js';
import {
  type LocalLoopProfile,
  type TurnRambleDetectionConfig,
  extractReasoningWithProfile,
  profileBehaviorConfig,
  profileHasBehavior,
} from './profile.js';
import { prepareSalvagedProseDocument } from './prose-document-salvage.js';
import type {
  ActiveCraftbookStep,
  CompactionRequester,
  ExternalToolCall,
  ExternalToolSpec,
  ImageAttachment,
  LLMSession,
  ProviderSessionState,
  SendAndWaitOpts,
  TerminalToolPolicy,
  ToolSurfaceSize,
  TraceMessage,
  TurnTraceEvent,
  TurnUsage,
  WireTranscriptEntry,
} from './provider-contract.js';
import { runOnLiveProvider } from './provider-disposal.js';
import { buildRambleAbortMessage } from './ramble-abort-message.js';
import { RambleDetector, inertRambleDetector, outputIsConstrained } from './ramble-detector.js';
import {
  VisibleReplyTokenCounter,
  applyLlamaCppReasoningBudgetOverride,
  applyReducedThinkingBudget,
  applyThinkingOutsideReplyCap,
  applyUnrequestedReasoningAllowance,
  buildThinkingBudgetCorrective,
  clientThinkingBudgetForRequest,
  estimateReasoningTokens,
  reopenedThinkingLimitForRequest,
  thinkingDisabledOnRequest,
  thinkingStoppedAtEngineBudget,
} from './reasoning-budget.js';
import {
  alignReasoningDepthWithThinkingSwitch,
  declaredReasoningDepthKwarg,
  downgradeReasoningDepthKwargs,
  matchReasoningEffortLevel,
} from './reasoning-depth.js';
import {
  type ReasoningDetail,
  ReasoningDetailsAccumulator,
  reasoningDetailsChars,
} from './reasoning-details.js';
import { replaysReasoning } from './reasoning-replay.js';
import {
  type RequiredInput,
  opensOnlyRequiredInputs,
  requiredInputsRead,
  turnRequiredInputs,
  unreadRequiredInputs,
} from './required-input-reads.js';
import { appendRoundText } from './round-text.js';
import { isSseComment, readSseEvents } from './sse.js';
import { standaloneTurnMessages } from './standalone-turn.js';
import { type EnginePhaseEvent, StreamingSessionBase } from './streaming-session.js';
import {
  DeliverableReadySteer,
  TERMINAL_ACTION_SKIPPED_OUTPUT,
  terminalToolClosingText,
} from './terminal-tool-policy.js';
import { withRuntimeNote } from './time-budget-notes.js';
import { coerceToolCallArgs } from './tool-arg-schema-coercion.js';
import { capToolOutput, computeToolBudgetChars, toolSurfaceSize } from './tool-budget.js';
import { type ToolFailureLoop, ToolFailureTracker } from './tool-failure-tracker.js';
import {
  isLlamaCppForcedToolChoiceError,
  isLlamaCppGrammarParseError,
  isLlamaCppStructuredOutputSamplerError,
  normalizeJsonSchemaForLlamaCpp,
  simplifyJsonSchemaForLlamaCpp,
  stripJsonSchemaPatternsForLlamaCpp,
} from './tool-grammar.js';
import { ToolRepeatTracker } from './tool-repeat-tracker.js';
import { TurnAbortError } from './turn-abort-error.js';
import { type TurnStepFoldState, foldTurnSteps } from './turn-step-fold.js';
import { type BuildTurnUsageOpts, buildTurnUsage } from './usage-builder.js';
import {
  type ChatWireProfile,
  LLAMA_SERVER_WIRE_PROFILE,
  applyWireProfileBodyFilter,
  reasoningDeltaOf,
} from './wire-profile.js';
import { wireTranscriptOf } from './wire-transcript.js';

const log = createLogger('llama-cpp');

export class NativeEngineCrashedError extends Error {
  readonly code = 'native-engine-crash';
  readonly engine = 'llama-cpp';
  readonly incidentId: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly panicKind?: NativeEngineExitSnapshot['panicKind'];
  readonly diagnostics?: NativeEngineExitSnapshot['diagnostics'];

  constructor(
    readonly snapshot: NativeEngineExitSnapshot,
    cause?: unknown,
    /** What the crash did to its build's standing, when the owner counted it. */
    verdict?: StartupCrashVerdict,
  ) {
    const causeMessage = cause instanceof Error ? cause.message : cause ? String(cause) : '';
    // Windows reports a crash as an exit status, never a signal.
    const detail = snapshot.panicKind
      ? ` (${snapshot.panicKind})`
      : snapshot.signal
        ? ` (${snapshot.signal})`
        : snapshot.code
          ? ` (exit ${formatExitCode(snapshot.code)})`
          : '';
    // Say what the restart will actually do. Only the crash that completes
    // a build's strikes changes anything (llama-quarantine.ts); before that
    // the same build relaunches, and "Gezel will switch" would be untrue.
    // The strike copy avoids "cannot run on this machine", which the chat
    // reads as "do not offer Retry", because retrying is how the count
    // advances.
    const backend = snapshot.diagnostics?.backend;
    const unrunnable = unrunnableBuildExit(
      snapshot,
      typeof backend === 'string' ? backend : undefined,
    );
    const remaining = verdict?.kind === 'strike' ? verdict.threshold - verdict.strikes : 0;
    // An out-of-memory kill says nothing about the build, and a plain
    // "it will restart" invites the same retry into the same shortage.
    const outOfMemory = snapshot.panicKind === 'host-out-of-memory';
    const strikeOutcome =
      !unrunnable || !verdict
        ? ''
        : verdict.kind === 'quarantined'
          ? ` Gezel will ${
              verdict.switchedTo
                ? 'switch to another engine backend on the next request.'
                : 'use another engine backend the next time it starts.'
            }`
          : ` If it fails to start ${remaining} more ${
              remaining === 1 ? 'time' : 'times'
            } in a row, Gezel will switch to another engine backend.`;
    // A DLL Windows could not load fails every start the same way; the
    // summary names it and says what to install. A missing machine-wide
    // runtime is classified, so it carries no strike sentence.
    const dllFailure = snapshot.dllLoadFailure;
    const outcome = outOfMemory
      ? 'The computer ran out of memory, so Linux stopped the engine. It will restart on the next request; if this keeps happening, close programs that use a lot of memory, or choose a smaller model or a shorter context.'
      : dllFailure
        ? `${dllFailure.summary}${strikeOutcome}`
        : !unrunnable || !verdict
          ? 'It will restart on the next request.'
          : verdict.kind === 'quarantined'
            ? `${unrunnable.summary}${strikeOutcome}`
            : `It will restart on the next request.${strikeOutcome}`;
    super(
      `[llama-cpp] on-device engine ${outOfMemory ? 'ran out of memory' : dllFailure ? 'could not start' : 'crashed'}${detail}; incident=${snapshot.incidentId}. ` +
        // The supervisor's own error repeats the DLL summary; say it once.
        `${outcome}${causeMessage && !dllFailure ? ` Transport reported: ${causeMessage}` : ''}`,
      { cause },
    );
    this.name = 'NativeEngineCrashedError';
    this.incidentId = snapshot.incidentId;
    this.exitCode = snapshot.code;
    this.signal = snapshot.signal;
    if (snapshot.panicKind) this.panicKind = snapshot.panicKind;
    if (snapshot.diagnostics) this.diagnostics = { ...snapshot.diagnostics };
  }
}

/**
 * Parse an env-var override expressed as positive integer milliseconds.
 * Returns null when unset, empty, or non-positive — callers use
 * `?? defaultMs` to fall through cleanly. Lives at module scope so the
 * constructor body stays readable.
 */
export function parseEnvMs(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isGemmaChannelProfile(profile: LocalLoopProfile | undefined): boolean {
  return profile?.style.family === 'gemma' && profile.style.reasoningFormat === 'channel';
}

/**
 * Default total wall-clock budget for one `sendAndWait` call. Callers
 * (ChatManager, TaskRunner) typically pass their own via `opts.timeoutMs`.
 */
const DEFAULT_TIMEOUT_MS = 120_000;
/**
 * Cadence for the live `generating` phase carrying llama-server's running
 * token/rate counters. Fast enough that the status readout ticks visibly,
 * slow enough that a 200 tok/s decode doesn't push an event per token onto
 * the chat bus. Matches the MLX provider's phase throttle.
 */
const GENERATING_PHASE_MIN_INTERVAL_MS = 300;
// This is a floor, not a preferred cap. A model with a larger catalog
// `sampling.maxTokens` keeps that larger value; models with no tuning land
// on this fallback. Keep the fallback bounded for small local models, and
// give large/code-heavy models an explicit catalog value instead.
const IMMEDIATE_FILE_WRITE_MIN_TOKENS = 4_096;
// Max automatic append_to_file continuations after an immediate-write
// truncation before bailing with the partial. Mirrors the MLX provider:
// on EOS-flush of a write_file larger than the per-turn token cap, we
// surface append_to_file and loop until the tail lands or we hit this cap,
// instead of bailing on an incomplete file the weak model never finished.
const MAX_IMMEDIATE_WRITE_CONTINUATIONS = LOCAL_TURN_LIMITS.writeContinuations;
// Minimal append_to_file surfaced ONLY during a write-continuation (the
// base immediate-write surface is write_file-only). Lets the model emit a
// truncated file's tail rather than re-writing the whole file.
const APPEND_TO_FILE_CONTINUATION_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'append_to_file',
    description:
      'Append text to the END of an existing workspace file. Use this to write the remaining tail of a file whose previous write_file was truncated mid-content. Do not repeat content already on disk — start exactly where the file currently ends.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path of the file to append to.' },
        content: {
          type: 'string',
          description: 'Text appended verbatim at the current end of the file.',
        },
      },
      required: ['path', 'content'],
    },
  },
};
const IMMEDIATE_FILE_WRITE_TEXT_ABORT_CHARS = 4_096;
const IMMEDIATE_FILE_WRITE_PROMPT_SUFFIX =
  '\n\n[Local-model rescue: make this a compact first pass. Your entire visible output should be one `write_file` tool call. Prioritize a complete, runnable file over decorative extras; include every requested behavior and any named asset path. Do not include planning prose.]';
const SCENARIO_FILE_REPAIR_MAX_TOKENS = 4_096;
const SCENARIO_FILE_REPAIR_TEXT_ABORT_CHARS = 2_048;
// Extended prose cap for repair turns that legitimately restate whole-file
// content: an explicit full-rewrite ask, or a buffer already mid-payload
// (unclosed code fence / inline tool-call markup). Wild-caught on
// craftbook-audiobook-master-pack (gemma4-e2b): the 2048-char abort truncated
// a full-file JSON rewrite mid-repair, converting a salvageable rewrite into
// a no-mutation corrective. Deferring until the payload closes lets the
// ramble-recovery code-block salvage promote the completed payload to a
// write_file; the extended cap keeps the anti-poisoning bound.
const SCENARIO_FILE_REPAIR_PAYLOAD_TEXT_ABORT_CHARS = 8_192;
const SCENARIO_FILE_REPAIR_PROMPT_SUFFIX =
  '\n\n[Local-model repair mode: your next output must start with one tool call, not planning prose. Follow the concrete tool instruction in the repair request: if it names `append_to_file`, call `append_to_file`; if it names `replace_in_file`, call `replace_in_file`; if it names `write_file({ path: "...", content: ... })`, call `write_file` for that named path with the corrected complete content. Expand or patch the named file and preserve unrelated files. Do not reply with verification prose.]';
const PREREQUISITE_REPAIR_READ_PROMPT_SUFFIX =
  '\n\n[Local-model provenance-read mode: this repair explicitly requires successful reads before any final claim mutation. While the read-only tool surface is active, call `read_file` for one of the remaining allowed source paths immediately. Do not plan, summarize, or edit early. After every required source read succeeds, the tool surface will switch to file mutations for the grounded repair.]';
const SCENARIO_SOURCE_REPAIR_PROMPT_SUFFIX =
  '\n\n[Local-model source repair mode: the source file already exists. Preserve passing behavior and fix only the newest named failing check. Address failing requirements and preserve behavior that already passes. Repair compiler or syntax errors before behavioral failures so the next check sees a valid program. A duplicate-identifier error means delete one duplicate declaration; for example, an object literal must not contain both a data property and a getter with the same name. If a failure list names a missing field or behavior, implement that named requirement now. Use `read_file` if you need current snippets or line numbers, then patch with `replace_in_file` or `replace_lines` for the smallest relevant snippet/range. Do not re-emit the whole file with `write_file` unless the check explicitly requires a complete rewrite or the runtime escalates after repeated repair failures.]';
const SCENARIO_SOURCE_REPAIR_PATCH_PROMPT_SUFFIX =
  '\n\n[Local-model source patch mode: you already read the current source this repair turn. Your next output must start with `replace_in_file` or `replace_lines` for the smallest snippet/range that satisfies the newest missing signal or failing check. If the check reports a compiler or syntax error, fix that error first. For a duplicate identifier, remove one duplicate declaration instead of rewriting the surrounding behavior; an object literal cannot keep both a data property and a getter with the same name. Do not edit signals listed as fired; do not rename, recase, or polish already-passing controls while the missing signal remains absent.]';
const CROSS_FILE_COMPILER_DEPENDENCY_READ_PROMPT_SUFFIX =
  '\n\n[Local-model dependency refresh: the compiler failure depends on a type or identifier defined outside the checked file. Your next output must be one `read_file` call for the existing source file that defines or exports that symbol. Do not guess its fields, property types, import path, or a replacement type name. Do not restore any draft that produced an earlier compiler error in this repair sequence.]';
const SCENARIO_SOURCE_FULL_REWRITE_PROMPT_SUFFIX =
  '\n\n[Local-model source rewrite mode: the newest check explicitly requires a complete whole-file rewrite. Your next output must start with `write_file` for the named source file and include the complete corrected contents. Do not read, patch, append, or reply in prose before writing.]';
const SCENARIO_FULL_REWRITE_PROMPT_SUFFIX =
  '\n\n[Local-model full-file rewrite mode: the newest check explicitly requires a complete whole-file rewrite. Your next output must start with `write_file` for the named checked file and include the complete corrected contents. Do not read, patch, append, or reply in prose before writing.]';
const SCENARIO_SOURCE_REWRITE_FALLBACK_PROMPT_SUFFIX =
  '\n\n[Local-model source rewrite fallback: repeated repair attempts did not change the source file. Your next output must start with `write_file` for the relevant source file and include the complete corrected contents. Do not read or try another guessed patch before writing.]';
const SCENARIO_SOURCE_REWRITE_REFRESH_PROMPT_SUFFIX =
  '\n\n[Local-model source rewrite refresh: the repair is escalating to a complete rewrite, but your prior source view may now be stale. Read the exact target source file once now. After that read succeeds, rewrite from those current bytes; do not invent imports, dependencies, APIs, or surrounding code that are not present in the fresh read.]';
const EXISTING_SOURCE_EDIT_MAX_TOKENS = 2_048;
const EXISTING_SOURCE_EDIT_PROMPT_SUFFIX =
  '\n\n[Local-model edit mode: preserve working behavior and implement the requested delta with workspace tools. Treat the newest user/scenario message as the delta; target its newest named requirement and preserve older passing behavior without polishing it. Start with `read_file` only if you have not inspected the target file yet; otherwise start with one edit tool call. Prefer `replace_in_file` or `replace_lines` for small changes. Use `write_file` only when emitting complete corrected file contents. Do not include planning prose.]';
const EXISTING_SOURCE_EDIT_PATCH_PROMPT_SUFFIX =
  '\n\n[Local-model patch mode: you already inspected the current source this turn. Your next output must start with `replace_lines` or `replace_in_file` for the smallest relevant range/snippet that satisfies the newest named requirement or failing check. Do not re-emit the whole file with `write_file`.]';
const DIRECT_FILE_WORK_MAX_TOKENS = 4_096;
// After reads, the model often emits the entire deliverable as write_file
// arguments. Keep this high enough for JSON/CSV outputs; 1k truncated DS4.
const DIRECT_FILE_WORK_AFTER_READ_MAX_TOKENS = 4_096;
const DIRECT_FILE_WORK_SCRIPT_HELPER_PATH = 'scripts/clean_data.mjs';
const CONSTRAINED_TOOL_NO_SIGNAL_CHUNK_LIMIT = 32;
const CONSTRAINED_TOOL_REASONING_CHAR_LIMIT = 1_024;
const CONSTRAINED_TOOL_NO_SIGNAL_MS = 45_000;
/**
 * Visible prose a rescue-forced request may stream before its tool call.
 *
 * Forcing does not make a model call first. llama.cpp v0.9.0 builds the
 * `tool_choice: "required"` grammar as `optional(prose until the call
 * marker) + tool_call + end` (common/chat-auto-parser-generator.cpp): the
 * model may open in prose and is then forbidden to stop until it emits a
 * call. A model that writes its call as text never does. Imported
 * Qwen2.5-0.5B, 20K tokens into the fitness probe, wrote
 * `write_file(proeve.txt, "PROEVE OK")` and then looped `</tools></tool_call>`
 * junk for 2,400 chars until the ramble guard ended the turn. Unforced, it
 * wrote the same line and stopped. A forced reply that is working puts a
 * sentence at most before its call, so past this limit the request is
 * abandoned and re-issued unforced.
 */
const FORCED_TOOL_CHOICE_PROSE_LIMIT_CHARS = 512;
// DeepSeek R1 keeps emitting private reasoning even when constrained turns
// request thinking=false. GPT-OSS has a separate native reasoning-effort
// control, but even its low setting benefits from the same bounded allowance.
// Keep the normal guard tight for models that honor no-think mode.
const EXPANDED_CONSTRAINED_TOOL_REASONING_CHAR_LIMIT = 3_072;
const EXPANDED_CONSTRAINED_TOOL_NO_SIGNAL_MS = 90_000;
// Engine-side cap for a constrained turn whose template ignores
// enable_thinking. Without it the model reasons past the char limit above and
// the turn is cancelled before its tool call: every repair attempt on the
// 2026-10-14 failing-tests-spec run died at ~3,073 chars. llama-server closes
// the <think> block at this budget and the model goes on to the call (a
// 128-token probe still wrote a valid file). The client guard sits above the
// budget so it never fires first, and the budget sits above the old guard so a
// turn that used to finish its reasoning still does: a 512-token budget
// (~2,250 chars) cut game-writing turns shorter than before and cost
// tankcombat its one-draft pass. 1,024 tokens is ~4,500 chars at LFM2.5's
// ~4.4 chars/token.
const CONSTRAINED_TURN_ENGINE_REASONING_BUDGET_TOKENS = 1_024;
const ENGINE_BUDGETED_CONSTRAINED_TOOL_REASONING_CHAR_LIMIT = 6_144;

function isDeepSeekR1Model(model: string | undefined): boolean {
  return model === 'deepseek-r1-8b-q4';
}

function isGptOss20bModel(model: string | undefined): boolean {
  return model === 'gpt-oss-20b-q4';
}

// Muse Glimmer's template has no no-think mode at all — only a
// `reasoning_strength` dial, which constrained turns already pull down to
// `low` (see disableThinkingForConstrainedTurn). Even there it plans past the
// tight budget on a whole-file deliverable: measured 2026-08-10 on the
// tictactoe eval, the turn aborted at 1025 reasoning chars against the 1024
// limit. Same shape as the GPT-OSS note above — a native depth control that
// still wants the bounded allowance rather than the strict one. Prefix-matched
// so sibling quants (dynamic / q8) inherit it.
function isMuseGlimmerModel(model: string | undefined): boolean {
  return model?.startsWith('muse-glimmer') === true;
}

// LFM2.5-24B-A2B and LFM2.5-2.6B always open <think>: their templates end the
// generation prompt with `<|im_start|>assistant\n<think>` and have no
// enable_thinking switch. Constrained file work must allow that phase to reach
// a tool call instead of cancelling it at the ordinary 1,024-character limit,
// and a capped reply must not lose its cap to thinking: the 2.6B's slide,
// narration and design-brief answers all ran out at the cap with nothing
// visible while asked for no reasoning (docbench 0.2.1 and 0.5.1, 2026-12-10).
// Sibling quants share the template. LFM3 has its own and is not listed.
const ALWAYS_THINKING_LFM_PREFIXES = ['lfm2.5-24b-a2b-', 'lfm2.5-2.6b-'] as const;

function isAlwaysThinkingLfmModel(model: string | undefined): boolean {
  return ALWAYS_THINKING_LFM_PREFIXES.some((prefix) => model?.startsWith(prefix) === true);
}

// Inkling 2 Mini's template has no enable_thinking. Constrained turns pin its
// reasoning_effort to its least-thinking value (reasoning-depth.ts), yet on a
// hard repair, or a turn whose instructions pull two ways, it still writes
// 1-3K chars of analysis before the call: with `none` on the wire,
// conflict-synthesis and wikipedia-research-brief aborted 16 times at ~1,025
// chars (2026-11-27). Same engine-budgeted allowance as LFM2.5-24B.
function isInklingModel(model: string | undefined): boolean {
  return model?.startsWith('inkling') === true;
}

// Mistral 5 always thinks; its lowest level is `low`. At `low` its repair turns
// wrote about 1,025 chars before the call and were aborted six times in a row,
// which ended ops-runbook-anomaly (llama.cpp b13665, 2026-12-23).
function isMistral5Model(model: string | undefined): boolean {
  return model?.startsWith('mistral-5-') === true;
}

/** Templates that cannot stop reasoning, so llama-server ends it at a token budget instead. */
function usesEngineBudgetedConstrainedReasoning(model: string | undefined): boolean {
  return isAlwaysThinkingLfmModel(model) || isInklingModel(model) || isMistral5Model(model);
}

function needsExpandedConstrainedToolReasoning(model: string | undefined): boolean {
  return (
    isDeepSeekR1Model(model) ||
    isGptOss20bModel(model) ||
    isMuseGlimmerModel(model) ||
    usesEngineBudgetedConstrainedReasoning(model)
  );
}

export function constrainedToolReasoningCharLimitForModel(model: string): number {
  if (usesEngineBudgetedConstrainedReasoning(model)) {
    return ENGINE_BUDGETED_CONSTRAINED_TOOL_REASONING_CHAR_LIMIT;
  }
  return needsExpandedConstrainedToolReasoning(model)
    ? EXPANDED_CONSTRAINED_TOOL_REASONING_CHAR_LIMIT
    : CONSTRAINED_TOOL_REASONING_CHAR_LIMIT;
}

export function constrainedToolNoSignalMsForModel(model: string | undefined): number {
  return needsExpandedConstrainedToolReasoning(model)
    ? EXPANDED_CONSTRAINED_TOOL_NO_SIGNAL_MS
    : CONSTRAINED_TOOL_NO_SIGNAL_MS;
}
const DIRECT_FILE_WORK_PROMPT_SUFFIX =
  '\n\n[Local-model file-work mode: this turn has a concrete workspace file deliverable. Use reads only to inspect required inputs, then write the named output file. Do not answer with a plan or paste file contents in chat. The turn is not complete until `write_file`, `append_to_file`, `replace_in_file`, `replace_lines`, or a workspace-writing `run_nodejs_script` has succeeded.]';
const DIRECT_FILE_WORK_AFTER_READ_PROMPT_SUFFIX =
  '\n\n[Local-model write-now mode: you already inspected the relevant inputs. Your next output must start with a workspace mutation. Use `write_file` for small direct deliverables; use a helper script when the output is a derived data file and `run_nodejs_script` is exposed. Do not call `read_file`, `read_files`, `list_dir`, `stat`, or `validate` again before writing.]';
const DIRECT_FILE_WORK_PREREQUISITE_READ_PROMPT_SUFFIX =
  '\n\n[Local-model prerequisite-read mode: the request explicitly names source files. Read every named source successfully before writing the output. While sources remain, call only `read_file`; after the final source read, the tool surface will switch to file mutations.]';
const DOM_NULL_REPAIR_PROMPT_SUFFIX =
  '\n\n[DOM null repair: the browser error says code read or set a property on `null`. That usually means a selector/id/class in JavaScript does not exist in the HTML shell yet, or the code runs before that node exists. Before editing, compare `getElementById(...)` / `querySelector(...)` names in the JS modules against actual `id` / `class` attributes in the HTML. Patch the mismatch or move initialization after the DOM nodes exist; do not rewrite unrelated passing behavior.]';
// A surgical patch never needs the 4K whole-file budget — stage 2
// (immediate-write) owns whole-file rewrites.
const GATE_SURGICAL_EDIT_MAX_TOKENS = 2_048;
const GATE_SURGICAL_EDIT_PROMPT_SUFFIX =
  '\n\n[Local-model gate patch mode: the deliverable exists and failed named checks. Your next output must start with `replace_in_file` (or `replace_lines`) making the smallest edit that clears the FIRST failing check. Copy the `find` text from the file content you already produced this session. Do not re-emit the whole file, do not read, do not reply in prose.]';
const DIRECT_FILE_WORK_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read_file',
  'read_files',
  'list_dir',
  'stat',
  'validate',
  'make_dir',
  'write_file',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'run_nodejs_script',
]);
const DIRECT_FILE_WORK_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read_file',
  'read_files',
  'list_dir',
  'stat',
  'validate',
]);
const DIRECT_FILE_WORK_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'write_file',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'run_nodejs_script',
]);
const SCRIPTED_DIRECT_FILE_WORK_PROMPT_RE =
  /\b(?:write|create|generate|use|run)\s+(?:a\s+)?(?:node(?:\.js)?\s+)?script\b|\bnode\s+script\b|\bscript\s+and\s+run\b/i;
const SCENARIO_FILE_REPAIR_NO_MUTATION_LIMIT = LOCAL_TURN_LIMITS.noProgress;

/**
 * Default context window (tokens) for sessions handed out by this
 * provider when `opts.numCtx` is not passed. Bumped 32K → 49K → 65K
 * as the matrix-3 petshop ran into a
 * second OOM at 49K. Kept in lockstep with ChatManager's
 * `PREFERRED_CTX_DEFAULT` — see the long comment block there for
 * the petshop-OOM rationale and KV-cache memory budget.
 */
export const DEFAULT_NUM_CTX = 65_536;

/** A transcript message as a trace records it (`TraceMessage`). */
function traceMessageOf(message: ChatMessage): TraceMessage {
  const content = typeof message.content === 'string' ? message.content : '';
  if (message.role === 'tool') {
    return { role: 'tool', toolCallId: message.tool_call_id ?? '', content };
  }
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content,
      ...(message.tool_calls?.length
        ? {
            toolCalls: message.tool_calls.map((call) => ({
              id: call.id,
              name: call.function.name,
              arguments: call.function.arguments,
            })),
          }
        : {}),
    };
  }
  return { role: message.role, content };
}

/**
 * Messages kept in memory for this session. Matches the Chat
 * Completions schema so we can pass the list straight into the
 * request body without per-turn transformation.
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  /**
   * Verbatim private reasoning captured from this assistant turn's SSE
   * `reasoning_content` channel. Attached for a model whose tuning sets
   * `reasoning.replayHistory` (see `replaysReasoning`), and when the provider
   * was built with `replayReasoningContent` (ds4): ds4-server re-renders
   * replayed assistant turns as `<think>{reasoning_content}</think>` and
   * compares the result token-by-token against its live KV cache, so
   * echoing the exact bytes back is what keeps agentic continuations on
   * the cached path instead of a minutes-long full-tail re-prefill.
   */
  reasoning_content?: string;
  /**
   * The same turn's structured reasoning, on a server that signs or encrypts it
   * (`ChatWireProfile.replayReasoningDetails`). Sent back exactly as received.
   */
  reasoning_details?: ReasoningDetail[];
  /**
   * Images the user attached to this turn. Held in their decoded form rather
   * than pre-serialized so the in-memory history stays plain-string `content`
   * — every compaction, replay, and reasoning-strip path reads `.content` as
   * text. {@link toWireMessages} converts these at the request boundary.
   */
  attachments?: ImageAttachment[];
}

/** OpenAI-compatible typed content, which is what llama-server actually reads. */
type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface WireMessage extends Omit<ChatMessage, 'content' | 'attachments'> {
  content: string | null | WireContentPart[];
}

/**
 * Expand attached images into typed content parts.
 *
 * This replaced an Ollama-shaped `images: string[]` field that llama-server
 * silently ignored — so no local model could see a pasted screenshot even when
 * launched with `--mmproj`, and the two catalog models that do ship a
 * projector were paying its prompt-cache cost for nothing.
 *
 * Messages without attachments are returned BY REFERENCE, not copied. The
 * per-turn nudge logic appends to `userMsg.content` in place after the request
 * body has been assembled, relying on the body holding the same objects as
 * `this.messages` — copying here silently dropped every nudge.
 */
export function toWireMessages(messages: ReadonlyArray<ChatMessage>): WireMessage[] {
  return messages.map((m) => {
    if (!m.attachments) return m;
    if (m.attachments.length === 0) {
      const { attachments: _empty, ...rest } = m;
      return rest;
    }
    const { attachments, content, ...rest } = m;
    return {
      ...rest,
      content: [
        { type: 'text' as const, text: content ?? '' },
        ...attachments.map((a) => ({
          type: 'image_url' as const,
          image_url: { url: `data:${a.mimeType};base64,${a.base64}` },
        })),
      ],
    };
  });
}

/**
 * Apply {@link toWireMessages} at serialization time.
 *
 * Deliberately called inside `JSON.stringify(...)` rather than when the body
 * is built: everything between those two points may still mutate the message
 * list in place.
 */
function withWireMessages(body: Record<string, unknown>): Record<string, unknown> {
  const messages = body.messages as ChatMessage[] | undefined;
  if (!messages?.some((m) => m.attachments?.length)) return body;
  return { ...body, messages: toWireMessages(messages) };
}

interface ChatCompletionTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

function hasJsonSchemaPatternsForLlamaCpp(tools: ChatCompletionTool[]): boolean {
  return tools.some(
    (tool) =>
      stripJsonSchemaPatternsForLlamaCpp(tool.function.parameters) !== tool.function.parameters,
  );
}

/**
 * The recovery ladder in ascending permissiveness. Index order is the
 * comparison key for {@link LlamaCppProvider.noteToolGrammarFloor} — the
 * remembered floor may only ever move toward more permissive.
 */
export const TOOL_GRAMMAR_FALLBACK_ORDER: readonly ToolGrammarFallback[] = [
  'none',
  'strip-patterns',
  'simplified',
  'permissive',
];

function applyToolGrammarFallback(
  tools: ChatCompletionTool[],
  fallback: ToolGrammarFallback,
): ChatCompletionTool[] {
  if (fallback === 'none') return tools;
  return tools.map((tool) => ({
    ...tool,
    function: {
      ...tool.function,
      parameters:
        fallback === 'strip-patterns'
          ? stripJsonSchemaPatternsForLlamaCpp(tool.function.parameters)
          : fallback === 'simplified'
            ? simplifyJsonSchemaForLlamaCpp(tool.function.parameters)
            : { type: 'object' },
    },
  }));
}

export function isExistingSourceEditTurn(
  prompt: string,
  tools: ChatCompletionTool[] | undefined,
): boolean {
  if (!tools || tools.length === 0) return false;
  if (isScenarioFileRepairPrompt(prompt)) return false;
  const names = tools
    .map((tool) => chatCompletionToolName(tool))
    .filter((name): name is string => !!name);
  if (!names.some((name) => SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(name))) return false;
  if (!names.every((name) => SCENARIO_FILE_REPAIR_TOOL_NAMES.has(name))) return false;
  if (isRevisionForWorkspaceFilePrompt(prompt)) return true;
  if (isSingleFileSourceRepairRequest(prompt)) return true;
  if (
    !/\b(?:modify|update|change|add|switch|remove|continue evolving|refactor|edit)\b/i.test(prompt)
  ) {
    return false;
  }
  if (!/\b(?:existing|same)\b(?:\s+[\w'-]+){0,5}\s+(?:codebase|file|app|project)\b/i.test(prompt)) {
    return false;
  }
  return /`?[\w./-]+\.(?:html?|css|mjs|cjs|json|jsx|js|tsx|ts|md)`?/i.test(prompt);
}

function isRevisionForWorkspaceFilePrompt(prompt: string): boolean {
  return /^\s*Revision\s+\d+\s+for\s+`?[\w./-]+\.(?:html?|css|mjs|cjs|json|jsx|js|tsx|ts|md)`?\s*:/i.test(
    prompt,
  );
}

/**
 * The gate-escalation ladder's stage-1 turn: a `GATE_TARGETED_EDIT:`
 * marker from `buildStageOneNudge` (tasks/gate-escalation.ts — the single
 * producer, feeding the task, scheduler, and chat delivery channels).
 * First-move mode: unlike the sibling repair modes there is no read
 * precondition — the failing file's content is already in-context from
 * the attempt the gate just rejected. Loses to scenario-repair
 * structurally; stage-2 (`GATE_FULL_REWRITE`) trips immediate-write
 * instead, never this. MLX/Ollama have no equivalent — the marker is
 * inert prompt text there, which is acceptable (steering without
 * mechanics).
 */
export function isGateSurgicalEditTurn(
  prompt: string,
  tools: ChatCompletionTool[] | undefined,
): boolean {
  if (!prompt.includes('GATE_TARGETED_EDIT:')) return false;
  if (isScenarioFileRepairPrompt(prompt)) return false;
  // Artifact-surface stage-1 directives repair through the drawer's own
  // writers — clamping that turn to the workspace patch tools would strand it.
  if (ARTIFACT_WRITE_TOOLS.some((name) => prompt.includes(name))) return false;
  // Same escape for the note surface: a fileless gate is repaired with
  // `write_task_note`, which a patch-only clamp strips outright.
  if (prompt.includes('write_task_note')) return false;
  const names = (tools ?? [])
    .map((tool) => chatCompletionToolName(tool))
    .filter((name): name is string => !!name);
  return names.includes('replace_in_file') || names.includes('replace_lines');
}

/**
 * Names on this iteration's wire. A runtime hint may name only these; the
 * union of every tool that exists is not what the model can call.
 */
function liveWireToolNames(body: Record<string, unknown>): Set<string> {
  return new Set(
    (Array.isArray(body.tools) ? (body.tools as ChatCompletionTool[]) : [])
      .map((tool) => chatCompletionToolName(tool))
      .filter((name): name is string => typeof name === 'string'),
  );
}

function hasDirectFileWorkToolSurface(tools: ChatCompletionTool[] | undefined): boolean {
  if (!tools || tools.length === 0) return false;
  const names = tools
    .map((tool) => chatCompletionToolName(tool))
    .filter((name): name is string => !!name);
  if (!names.includes('write_file')) return false;
  return names.every((name) => DIRECT_FILE_WORK_TOOL_NAMES.has(name));
}

export function isDirectFileWorkTurn(
  prompt: string,
  tools: ChatCompletionTool[] | undefined,
): boolean {
  if (isScenarioFileRepairPrompt(prompt)) return false;
  return hasDirectFileWorkToolSurface(tools) && hasDirectFileDeliverableWording(prompt);
}

const PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT = 2;

function scenarioRepairPostReadMutationTargetPath(prompt: string): string | null {
  return /\bmutate exactly\s+`([^`]+)`/i.exec(prompt)?.[1] ?? null;
}

function isDomNullRuntimeRepairPrompt(prompt: string): boolean {
  return /Cannot\s+(?:read|set)\s+propert(?:y|ies)\s+of\s+null/i.test(prompt);
}

function buildDirectFileWorkPrerequisiteReadNudge(context: {
  remainingPaths: readonly string[];
  noProgressNudges: number;
}): string {
  const nextPath = context.remainingPaths[0];
  const remaining = context.remainingPaths.map((path) => `\`${path}\``).join(', ');
  const retry =
    context.noProgressNudges >= PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT
      ? 'This is the final automatic source-read retry.'
      : 'Continue the bounded source-gathering phase now.';
  return `[system] This file deliverable explicitly requires successful source reads before writing. Remaining required source(s): ${remaining}. ${retry} Your next response must START with \`read_file({ path: "${nextPath}" })\`. Do not plan, summarize, or write the output until every listed read succeeds; after the last required read, the tool surface will switch to file mutations.`;
}

function buildDirectFileWorkNoMutationNudge(
  knownToolNames: ReadonlySet<string>,
  context: {
    targetPath: string | null;
    readOnlyCalls: number;
    readFilePaths: readonly string[];
    noMutationNudges?: number;
    scriptHelperMode?: boolean;
    scriptHelperWritten?: boolean;
  },
): string {
  const mutationTools = [...DIRECT_FILE_WORK_MUTATION_TOOL_NAMES].filter((name) =>
    knownToolNames.has(name),
  );
  const menu =
    mutationTools.length > 0
      ? mutationTools.map((name) => `\`${name}\``).join(', ')
      : '`write_file`';
  const target = context.targetPath
    ? ` The required output file is \`${context.targetPath}\`.`
    : '';
  const readPathText =
    context.readFilePaths.length > 0
      ? ` You already read ${context.readFilePaths.map((path) => `\`${path}\``).join(', ')}.`
      : '';
  const noMutationNudges =
    'noMutationNudges' in context && typeof context.noMutationNudges === 'number'
      ? context.noMutationNudges
      : 0;
  if (context.scriptHelperMode) {
    const next = context.scriptHelperWritten
      ? `START with \`run_nodejs_script\` for exactly \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\`.`
      : `START with \`write_file\` for exactly \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\` containing the complete Node ESM helper.`;
    return `[system] Your derived-data turn ended without completing the required helper step.${target}${readPathText} Your next response must ${next} Do not call a read/check tool, hand-serialize the final data file, or reply in prose first.`;
  }
  const canWriteFile = knownToolNames.has('write_file');
  const canRunScript = knownToolNames.has('run_nodejs_script');
  const writeInstruction =
    canWriteFile && noMutationNudges > 0
      ? 'Your next response must START with `write_file` for the output file.'
      : canRunScript && noMutationNudges <= 1
        ? 'Your next response must START with `run_nodejs_script` that writes the output file, or `write_file` with the complete output contents.'
        : `Your next response must START with one mutation tool call (${menu}) for the output file.`;
  const doNotRead =
    context.readOnlyCalls > 0 ? ' Do not call another read/check tool before writing.' : '';
  return `[system] Your file-work turn ended after diagnostic reads/prose but no output file was written.${target}${readPathText}${doNotRead} ${writeInstruction} Do not describe the result until after that tool succeeds.`;
}

function buildDirectFileWorkScriptHelperPromptSuffix(targetPath: string): string {
  return `\n\n[Local-model data-transform mode: this output is a derived data file, so do not serialize the whole JSON/CSV by hand through \`write_file\`. First call \`write_file\` for exactly \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\` with a short Node helper script. Because this helper is an \`.mjs\` file, write plain JavaScript with ESM \`import\` declarations — never \`require(...)\`, TypeScript annotations, or backslash-escaped JavaScript delimiters. The helper itself must use fs.readFileSync/fs.writeFileSync to inspect the named input files on disk and write the final deliverable to \`${targetPath}\`; create the output's parent directory recursively before writing it, and do not catch or suppress transform/write errors. Every parser loop must consume input on each iteration: if you use global \`RegExp.exec\`, its pattern must not match an empty string (or you must advance \`lastIndex\` after an empty match). After the helper file is written, call \`run_nodejs_script\` for exactly \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\`. Do not call another read/check tool before writing the helper.]`;
}

function buildDirectFileWorkRunScriptNudge(targetPath: string | null): string {
  const target = targetPath ? ` The helper must write \`${targetPath}\`.` : '';
  return `[system] The helper script was written. Now run it: your next response must START with \`run_nodejs_script\` for \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\`.${target} Do not call read/check tools or describe the result before running the script.`;
}

function buildDirectFileWorkScriptFailureNudge(
  targetPath: string | null,
  failureOutput: string,
): string {
  const target = targetPath ? ` The required output is still \`${targetPath}\`.` : '';
  const compactFailure = failureOutput.replace(/\s+$/g, '').slice(0, 1_500);
  const nonTerminationCorrective =
    /\b(?:timed out|exceeded\b[^\n]*\btimeout|was killed|SIGKILL|heap out of memory|allocation failed|exit -1)\b/i.test(
      compactFailure,
    )
      ? ' This was a timeout or forced termination consistent with runaway work: replace or bound the loop that failed to terminate instead of re-emitting the same source. Every loop must make observable progress. In particular, a global RegExp.exec loop must reject zero-length matches or explicitly advance lastIndex when match[0] is empty.'
      : '';
  return `[system] The helper script ran and FAILED, so it did not produce a usable derived-data deliverable.${target} Fix the FIRST execution error below.${nonTerminationCorrective} Your next response must START with \`write_file\` rewriting exactly \`${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}\` as complete corrected ESM source; do not hand-write the final data file, do not read inputs in chat, and do not reply in prose. Preserve the on-disk transform approach, create the output parent directory, and let failures exit non-zero. After the corrected helper is written, run it again.

Helper execution failure:
${compactFailure}`;
}

function buildDirectFileWorkUnchangedHelperError(failureOutput: string): string {
  const compactFailure = failureOutput.replace(/\s+$/g, '').slice(0, 1_500);
  return `ERROR: This helper rewrite is byte-for-byte identical to the helper source that just failed, so it was not written and will not be run again. Change the source to fix the prior execution failure; re-emitting identical code is not progress. If the failure was a timeout, replace or bound the non-terminating loop and ensure every parser iteration consumes input. Then call \`write_file\` again with the complete changed helper.

Previous helper execution failure:
${compactFailure}`;
}

function buildDirectFileWorkRejectedWriteNudge(path: string): string {
  return `\n\n[Local-model rejected-write recovery: the previous \`write_file\` call for \`${path}\` was rejected atomically. THE FILE WAS NOT WRITTEN by that call; the rejected draft does not exist on disk. Re-emit the complete corrected file now with \`write_file\` for exactly \`${path}\`. Do not call read_file, append_to_file, replace_in_file, or replace_lines against the rejected draft; there is nothing from that call to inspect or patch.]`;
}

function appendDirectFileWorkRejectedWriteHint(output: string, path: string): string {
  if (output.includes('THE FILE WAS NOT WRITTEN')) return output;
  return `${output}\n\n[runtime] This \`write_file\` was rejected atomically: THE FILE WAS NOT WRITTEN by this call, and the rejected draft does not exist on disk. Retry \`${path}\` with one complete corrected \`write_file\` call. Do not read, append to, or patch the rejected draft.`;
}

// The MCP edit tools read their target before patching it, and a 404 on that
// read surfaces as the service's bare `not found` body, never the edit
// endpoint's "file does not exist … use write_file" wording. schema-migration
// (gemma4-31b, 2026-09-23) answered `replace_lines` on the missing test file
// with exactly that, so the write_file create path never opened. Whole-output
// match only: replace_in_file's anchor miss ("`find` string was not found in
// …") names a file that exists and must stay a patch retry.
const BARE_NOT_FOUND_EDIT_OUTPUT_RE = /^\s*(?:ERROR:\s*)?not found\.?\s*$/i;

export function missingFileEditRecoveryPath(
  toolName: string,
  args: Record<string, unknown>,
  output: string,
): string | null {
  if (toolName !== 'replace_in_file' && toolName !== 'replace_lines') return null;
  if (
    !/(?:\bENOENT\b|\bfile[- ]not[- ]found\b|\bfile does not exist\b|\bno such file\b)/i.test(
      output,
    ) &&
    !BARE_NOT_FOUND_EDIT_OUTPUT_RE.test(output)
  ) {
    return null;
  }
  return typeof args.path === 'string' && args.path.trim() ? args.path.trim() : null;
}

function buildMissingFileCreateNudge(path: string): string {
  return `\n\n[Local-model missing-file recovery: \`${path}\` does not exist, so surgical edit tools cannot succeed. Your next response must START with \`write_file\` for exactly \`${path}\` with the complete new file contents. Do not retry \`replace_in_file\` or \`replace_lines\` until the file has been created.]`;
}

function appendMissingFileCreateHint(output: string, path: string): string {
  if (output.includes('[runtime] Missing-file transition:')) return output;
  return `${output}\n\n[runtime] Missing-file transition: \`${path}\` does not exist. Create it now with one complete \`write_file\` call; another surgical edit cannot work.`;
}

function shouldUseScenarioRepairMutationOnlySurface(context: {
  noMutationNudges: number;
  readOnlyCalls: number;
  failedMutationCalls: number;
}): boolean {
  return (
    context.noMutationNudges >= 2 ||
    context.readOnlyCalls >= 2 ||
    (context.failedMutationCalls > 0 && context.readOnlyCalls > 0)
  );
}

function shouldAllowScriptedDirectFileWork(prompt: string): boolean {
  const match = SCRIPTED_DIRECT_FILE_WORK_PROMPT_RE.exec(prompt);
  if (!match) return false;
  const prefix = prompt.slice(Math.max(0, match.index - 40), match.index);
  // Suggestions keep the normal read-first/direct-write path. An actual
  // fs.readFileSync + fs.writeFileSync contract is handled separately by
  // shouldStartScriptedDataFileWork, even when phrased inside "if you write".
  return !/\b(?:if\s+you|you\s+(?:may|can|could)|optionally|if\s+(?:needed|useful)|consider|feel\s+free\s+to)\s*[,;:]?\s*$/i.test(
    prefix,
  );
}

export function shouldPreferScriptedDataFileWork(
  prompt: string,
  targetPath: string | null,
): boolean {
  if (!targetPath || !/\.(?:json|csv|tsv|ndjson)$/i.test(targetPath)) return false;
  return (
    /\b(?:csv|tsv|dataset|exports?|transform|normalize|normalise|deduplicat|parse|sort|raw\s+inputs?|raw\s+files?|etl|wrangl|clean\s+up)\b/i.test(
      prompt,
    ) || /\bfs\.readFileSync\b|\bfs\.writeFileSync\b/i.test(prompt)
  );
}

function hasNamedDataInputPath(prompt: string, targetPath: string): boolean {
  const target = normalizeWorkspacePathForCompare(targetPath).toLowerCase();
  const paths = prompt.match(/[\w./-]+\.(?:csv|tsv|json|ndjson|txt)\b/gi) ?? [];
  return paths.some((path) => normalizeWorkspacePathForCompare(path).toLowerCase() !== target);
}

/**
 * Some derived-data prompts already provide the input paths, transform rules,
 * and an explicit on-disk script contract. In that case a chat-side read is
 * unnecessary: the helper should read the inputs itself. Entering helper mode
 * immediately also prevents a local model from hand-serializing a large JSON
 * or CSV payload before it has inspected the source files.
 */
export function shouldStartScriptedDataFileWork(
  prompt: string,
  targetPath: string | null,
): boolean {
  if (!shouldPreferScriptedDataFileWork(prompt, targetPath)) return false;
  if (!targetPath || !hasNamedDataInputPath(prompt, targetPath)) return false;
  const explicitReadThen = /\bread\b[\s\S]{0,160}\bthen\b/i.test(prompt);
  return (
    (shouldAllowScriptedDirectFileWork(prompt) && !explicitReadThen) ||
    (/\bfs\.readFileSync\b/i.test(prompt) && /\bfs\.writeFileSync\b/i.test(prompt)) ||
    /\b(?:do not hand-(?:type|serialize)|compute (?:the rows|them)|derived data file)\b/i.test(
      prompt,
    )
  );
}

function directFileWorkAfterReadTools(
  tools: ChatCompletionTool[] | undefined,
  context: {
    prompt: string;
    forceWriteFile?: boolean;
    preferScriptHelper?: boolean;
    scriptHelperWritten?: boolean;
  },
): ChatCompletionTool[] | undefined {
  if (!tools) return undefined;
  const writeFile = tools.find((tool) => chatCompletionToolName(tool) === 'write_file');
  const runNode = tools.find((tool) => chatCompletionToolName(tool) === 'run_nodejs_script');
  if (context.preferScriptHelper && writeFile && runNode) {
    return context.scriptHelperWritten ? [runNode] : [writeFile];
  }
  if (writeFile) {
    if (context.forceWriteFile) return [writeFile];
    if (runNode && shouldAllowScriptedDirectFileWork(context.prompt)) {
      return [writeFile, runNode];
    }
    return [writeFile];
  }
  const mutationTools = tools.filter((tool) => {
    const name = chatCompletionToolName(tool);
    return !!name && DIRECT_FILE_WORK_MUTATION_TOOL_NAMES.has(name);
  });
  return mutationTools.length > 0 ? mutationTools : tools;
}

function compactToolForConstrainedLocalTurn(
  tool: ChatCompletionTool,
  context: {
    writeFileTargetPath?: string | null;
    fileMutationTargetPath?: string | null;
    runNodeScriptTargetPath?: string | null;
    readFileTargetPaths?: readonly string[] | null;
  } = {},
): ChatCompletionTool {
  const name = chatCompletionToolName(tool);
  if (name === 'write_file') {
    const targetPath =
      context.writeFileTargetPath?.trim() || context.fileMutationTargetPath?.trim() || null;
    return {
      type: 'function',
      function: {
        name,
        description: targetPath
          ? `Create or overwrite exactly ${targetPath}. Do not write a helper script or any other path.`
          : 'Create or overwrite one UTF-8 text file in the project workspace. Use the exact workspace-relative path and the complete file contents.',
        parameters: {
          type: 'object',
          properties: {
            path: targetPath
              ? {
                  type: 'string',
                  enum: [targetPath],
                  description: `Must be exactly ${targetPath}.`,
                }
              : { type: 'string', description: 'Workspace-relative output path.' },
            content: { type: 'string', description: 'Complete file contents.' },
          },
          required: ['path', 'content'],
        },
      },
    };
  }
  if (name === 'run_nodejs_script') {
    const targetPath = context.runNodeScriptTargetPath?.trim() || null;
    return {
      type: 'function',
      function: {
        name,
        description: targetPath
          ? `Run exactly ${targetPath}. Do not run any other script path.`
          : 'Run an existing Node.js or TypeScript script from the project workspace. The script may read and write workspace files with fs.',
        parameters: {
          type: 'object',
          properties: {
            path: targetPath
              ? {
                  type: 'string',
                  enum: [targetPath],
                  description: `Must be exactly ${targetPath}.`,
                }
              : { type: 'string', description: 'Workspace-relative script path.' },
            args: { type: 'array', items: { type: 'string' }, description: 'Optional arguments.' },
            timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds.' },
          },
          required: ['path'],
        },
      },
    };
  }
  if (name === 'read_file') {
    const targetPaths = context.readFileTargetPaths?.filter((path) => path.trim()) ?? [];
    return {
      type: 'function',
      function: {
        name,
        description: 'Read a workspace text file.',
        parameters: {
          type: 'object',
          properties: {
            path:
              targetPaths.length > 0
                ? {
                    type: 'string',
                    enum: targetPaths,
                    description: 'Must be one of the remaining prerequisite source paths.',
                  }
                : { type: 'string', description: 'Workspace-relative path.' },
            raw: {
              type: 'boolean',
              description: 'When true, return raw contents without line gutters.',
            },
            startLine: {
              type: 'integer',
              minimum: 1,
              maximum: 10_000_000,
              description: 'Optional 1-based first line to read (inclusive).',
            },
            endLine: {
              type: 'integer',
              minimum: 1,
              maximum: 10_000_000,
              description: 'Optional 1-based last line to read (inclusive).',
            },
          },
          required: ['path'],
        },
      },
    };
  }
  if (name === 'replace_in_file') {
    const targetPath = context.fileMutationTargetPath?.trim() || null;
    return {
      type: 'function',
      function: {
        name,
        description: targetPath
          ? `Replace a literal substring in exactly ${targetPath}. Do not patch any other path.`
          : 'Replace a literal substring in an existing workspace file.',
        parameters: {
          type: 'object',
          properties: {
            path: targetPath
              ? {
                  type: 'string',
                  enum: [targetPath],
                  description: `Must be exactly ${targetPath}.`,
                }
              : { type: 'string', description: 'Workspace-relative path.' },
            find: { type: 'string', description: 'Exact text to replace.' },
            replace: { type: 'string', description: 'Replacement text.' },
            occurrence: {
              oneOf: [{ type: 'number' }, { type: 'string' }],
              description: 'Optional occurrence selector, e.g. 1 or all.',
            },
          },
          required: ['path', 'find', 'replace'],
        },
      },
    };
  }
  if (name === 'replace_lines') {
    const targetPath = context.fileMutationTargetPath?.trim() || null;
    return {
      type: 'function',
      function: {
        name,
        description: targetPath
          ? `Replace an inclusive line range in exactly ${targetPath}. Do not patch any other path.`
          : 'Replace an inclusive line range in an existing workspace file.',
        parameters: {
          type: 'object',
          properties: {
            path: targetPath
              ? {
                  type: 'string',
                  enum: [targetPath],
                  description: `Must be exactly ${targetPath}.`,
                }
              : { type: 'string', description: 'Workspace-relative path.' },
            startLine: { type: 'number', description: 'First 1-based line to replace.' },
            endLine: { type: 'number', description: 'Last 1-based line to replace.' },
            content: { type: 'string', description: 'Replacement text for the range.' },
          },
          required: ['path', 'startLine', 'endLine', 'content'],
        },
      },
    };
  }
  if (name === 'append_to_file') {
    const targetPath = context.fileMutationTargetPath?.trim() || null;
    return {
      type: 'function',
      function: {
        name,
        description: targetPath
          ? `Append text to exactly ${targetPath}. Do not append to any other path.`
          : 'Append text to the end of an existing workspace file.',
        parameters: {
          type: 'object',
          properties: {
            path: targetPath
              ? {
                  type: 'string',
                  enum: [targetPath],
                  description: `Must be exactly ${targetPath}.`,
                }
              : { type: 'string', description: 'Workspace-relative path.' },
            content: { type: 'string', description: 'Text to append.' },
            create: { type: 'boolean', description: 'Create the file if missing.' },
          },
          required: ['path', 'content'],
        },
      },
    };
  }
  return tool;
}

function compactToolsForConstrainedLocalTurn(
  tools: ChatCompletionTool[] | undefined,
  context: {
    writeFileTargetPath?: string | null;
    fileMutationTargetPath?: string | null;
    runNodeScriptTargetPath?: string | null;
    readFileTargetPaths?: readonly string[] | null;
  } = {},
): ChatCompletionTool[] | undefined {
  return tools?.map((tool) => compactToolForConstrainedLocalTurn(tool, context));
}

function directFileWorkMutationSatisfiesTarget(
  toolName: string,
  args: Record<string, unknown>,
  targetPath: string | null,
): boolean {
  if (toolName === 'run_nodejs_script') return true;
  if (!targetPath) return true;
  if (typeof args.path !== 'string') return false;
  const writtenPath = normalizeWorkspacePathForCompare(args.path);
  const target = normalizeWorkspacePathForCompare(targetPath);
  return writtenPath === target;
}

function fileMutationWrongTargetError(
  toolName: string,
  args: Record<string, unknown>,
  targetPath: string,
): string | null {
  const action =
    toolName === 'write_file' ? 'write' : toolName === 'append_to_file' ? 'append to' : 'patch';
  if (typeof args.path !== 'string') {
    return `ERROR: This constrained repair turn must ${action} exactly \`${targetPath}\`, but the ${toolName} call did not include a string path. Retry ${toolName} with path exactly \`${targetPath}\`.`;
  }
  const writtenPath = normalizeWorkspacePathForCompare(args.path);
  const target = normalizeWorkspacePathForCompare(targetPath);
  if (writtenPath === target) return null;
  const pathInstruction =
    target === normalizeWorkspacePathForCompare(DIRECT_FILE_WORK_SCRIPT_HELPER_PATH)
      ? 'Do not write the final deliverable in this call; write the helper script path exactly.'
      : 'Do not write helper scripts or intermediate files.';
  const retryDetail = toolName === 'write_file' ? ' and the complete file contents' : '';
  return `ERROR: This constrained repair turn must ${action} exactly \`${targetPath}\`, but you called ${toolName} for \`${args.path}\`. ${pathInstruction} Retry ${toolName} with path exactly \`${targetPath}\`${retryDetail}.`;
}

export function runNodeScriptWrongTargetError(
  args: Record<string, unknown>,
  targetPath: string,
): string | null {
  if (typeof args.path !== 'string') {
    return `ERROR: This constrained script-run turn must run exactly \`${targetPath}\`, but the tool call did not include a string path. Retry with path exactly \`${targetPath}\`.`;
  }
  if (
    normalizeWorkspacePathForCompare(args.path) === normalizeWorkspacePathForCompare(targetPath)
  ) {
    return null;
  }
  return `ERROR: This constrained script-run turn must run exactly \`${targetPath}\`, but you called run_nodejs_script for \`${args.path}\`. Retry with path exactly \`${targetPath}\`; do not run a different or nonexistent helper.`;
}

function mutationToolOutputSucceeded(output: string): boolean {
  return !output.startsWith('ERROR:') && !output.startsWith('✗ ');
}

function appendScenarioRepairFailedMutationHint(
  output: string,
  toolName: string,
  args: Record<string, unknown>,
  failureCount: number,
  context: { sourceFileRepair?: boolean } = {},
): string {
  const path = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '';
  const pathText = path ? ` for \`${path}\`` : '';
  if (context.sourceFileRepair) {
    if (failureCount >= 2) {
      return `${output}\n\n[runtime] This is the second repair edit that did not change the workspace. Stop guessing surgical matches. Your next mutation tool call must be \`write_file\`${pathText} with the complete corrected source file. Do not read or try another patch before writing.`;
    }
    const nextMove = `If you already read the relevant file, copy the exact current snippet or line numbers and use \`replace_in_file\` or \`replace_lines\`${pathText} instead of guessing another \`${toolName}\` patch.`;
    return `${output}\n\n[runtime] This repair edit did not change the workspace. ${nextMove} Do not rewrite the whole source file. Only call \`${toolName}\` again if you copy the \`find\` text exactly from a fresh read.`;
  }
  const nextMove =
    failureCount >= 2
      ? `Your next mutation tool call should be \`write_file\`${pathText} with the complete corrected source file, not another guessed \`${toolName}\` patch.`
      : `If you already read the relevant file, use \`write_file\`${pathText} with the complete corrected source file instead of guessing another \`${toolName}\` snippet.`;
  return `${output}\n\n[runtime] This repair edit did not change the workspace. ${nextMove} If you have not read the exact current file yet, read it once, then write the full corrected file. Only call \`${toolName}\` again if you copy the \`find\` text exactly from a fresh read.`;
}

function setChatTemplateKwarg(body: Record<string, unknown>, key: string, value: unknown): void {
  const existing = body.chat_template_kwargs;
  if (existing && typeof existing === 'object' && existing !== null) {
    (existing as Record<string, unknown>)[key] = value;
    return;
  }
  body.chat_template_kwargs = { [key]: value };
}

export type DisableThinkingRequestShape = 'chat-template' | 'deepseek';
/**
 * How the session's reasoning effort reaches the engine beyond the tuning,
 * which already writes it onto a template's declared depth variable
 * (`withReasoningEffort` in tuning-resolve.ts).
 *
 * - `none`: the tuning is the only path.
 * - `ds4`: ds4-server takes the effort verbatim, in the template kwargs and
 *   the top-level field.
 * - `openai`: a server that takes OpenAI's top-level `reasoning_effort`
 *   (LM Studio, vLLM) gets it there when the template has no depth variable
 *   Gezel knows, clamped to the low, medium and high that field accepts.
 */
export type ReasoningEffortRequestShape = 'none' | 'ds4' | 'openai';

/** The values OpenAI's Chat Completions `reasoning_effort` takes on every server. */
const OPENAI_COMPATIBLE_REASONING_EFFORTS: readonly string[] = ['low', 'medium', 'high'];

/**
 * Write the session's reasoning effort in the form the engine takes, after
 * the tuning (see {@link ReasoningEffortRequestShape}). For ds4 the
 * chat-template form stays the source of truth because Qwen's catalog
 * profiles already use it; {@link syncReasoningEffortRequest} mirrors it to
 * the top-level field immediately before the request is sent.
 */
function applySessionReasoningEffort(
  body: Record<string, unknown>,
  shape: ReasoningEffortRequestShape,
  reasoningEffort: string | undefined,
): void {
  if (!reasoningEffort) return;
  if (shape === 'ds4') {
    setChatTemplateKwarg(body, 'reasoning_effort', reasoningEffort);
    return;
  }
  if (shape !== 'openai') return;
  const kwargs = body.chat_template_kwargs;
  const declared =
    kwargs && typeof kwargs === 'object' && !Array.isArray(kwargs)
      ? declaredReasoningDepthKwarg(kwargs as Record<string, unknown>)
      : undefined;
  if (declared) return;
  const effort = matchReasoningEffortLevel(reasoningEffort, OPENAI_COMPATIBLE_REASONING_EFFORTS);
  if (effort) body.reasoning_effort = effort;
}

/**
 * Keep ds4-server's two accepted effort shapes identical after constrained
 * turn rewriting. The rewrite may lower a catalog/session effort to `low`, so
 * this must run at the final wire boundary rather than only after tuning.
 */
function syncReasoningEffortRequest(
  body: Record<string, unknown>,
  shape: ReasoningEffortRequestShape,
): void {
  if (shape !== 'ds4') return;
  const kwargs = body.chat_template_kwargs;
  if (!kwargs || typeof kwargs !== 'object' || Array.isArray(kwargs)) return;
  const effort = (kwargs as Record<string, unknown>).reasoning_effort;
  if (typeof effort === 'string') body.reasoning_effort = effort;
}

/**
 * Reasoning-depth handling now lives in `../reasoning-depth.ts` so both local
 * engines share one definition.
 *
 * Load-bearing for templates that have no `enable_thinking` at all: Muse
 * Glimmer reads only `reasoning_strength`, so the disable below is a silent
 * no-op there and the model keeps reasoning at its manifest default until the
 * immediate-write guard kills the turn. Measured 2026-08-10 on the tictactoe
 * eval — 1027 reasoning chars against the 1024 limit, two aborted turns and a
 * poisoned-session recovery on a run that otherwise passed.
 */

export interface LlamaCppReasoningRequestDiagnostic {
  reasoningBudgetTokens?: number;
  enableThinking?: boolean;
  reasoningEffort?: string | number | boolean;
  reasoningStrength?: string | number | boolean;
}

/**
 * Extract only the non-sensitive reasoning controls that will reach the engine.
 * Keeping this at the final request-body boundary lets evals prove
 * an effort arm did not collapse after profile resolution or constrained-turn
 * rewriting, without logging prompts, messages, or tool arguments.
 */
export function llamaCppReasoningRequestDiagnostic(
  body: Record<string, unknown>,
): LlamaCppReasoningRequestDiagnostic | null {
  const raw = body.chat_template_kwargs;
  const kwargs =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const diagnostic: LlamaCppReasoningRequestDiagnostic = {};
  if (typeof body.reasoning_budget_tokens === 'number') {
    diagnostic.reasoningBudgetTokens = body.reasoning_budget_tokens;
  }
  if (typeof kwargs.enable_thinking === 'boolean') {
    diagnostic.enableThinking = kwargs.enable_thinking;
  }
  if (
    typeof kwargs.reasoning_effort === 'string' ||
    typeof kwargs.reasoning_effort === 'number' ||
    typeof kwargs.reasoning_effort === 'boolean'
  ) {
    diagnostic.reasoningEffort = kwargs.reasoning_effort;
  }
  if (
    typeof kwargs.reasoning_strength === 'string' ||
    typeof kwargs.reasoning_strength === 'number' ||
    typeof kwargs.reasoning_strength === 'boolean'
  ) {
    diagnostic.reasoningStrength = kwargs.reasoning_strength;
  }
  return Object.keys(diagnostic).length > 0 ? diagnostic : null;
}

function disableThinkingForConstrainedTurn(
  body: Record<string, unknown>,
  shape: DisableThinkingRequestShape,
  model: string | undefined,
): void {
  setChatTemplateKwarg(body, 'enable_thinking', false);
  downgradeReasoningDepthKwargs(body, model);
  // llama.cpp's bundled GPT-OSS template ignores enable_thinking and defaults
  // reasoning_effort to "medium". Set the template's actual control for terse,
  // tool-constrained turns so the model can reach the required call promptly.
  // Kept explicit because that manifest predates `reasoning.templateKwargs`
  // and so declares no dial for the loop above to find.
  if (isGptOss20bModel(model)) {
    setChatTemplateKwarg(body, 'reasoning_effort', 'low');
  }
  // Only llama-server accepts a per-request budget; DS4 strips the field.
  if (shape === 'chat-template' && usesEngineBudgetedConstrainedReasoning(model)) {
    const current = body.reasoning_budget_tokens;
    body.reasoning_budget_tokens =
      typeof current === 'number' && current > 0
        ? Math.min(current, CONSTRAINED_TURN_ENGINE_REASONING_BUDGET_TOKENS)
        : CONSTRAINED_TURN_ENGINE_REASONING_BUDGET_TOKENS;
  }
  if (shape === 'deepseek') {
    body.think = false;
    body.thinking = { type: 'disabled' };
  }
}

function describeRequestThinking(body: Record<string, unknown>): string {
  return thinkingDisabledOnRequest(body)
    ? 'thinking disabled'
    : `thinking budget ${String(body.reasoning_budget_tokens ?? 'engine default')}`;
}

export function hasInProgressFileRewritePayload(content: string): boolean {
  const fences = content.match(/```/g)?.length ?? 0;
  if (fences % 2 === 1) return true;
  const lower = content.toLowerCase();
  const lastToolCallOpen = lower.lastIndexOf('<tool_call>');
  if (lastToolCallOpen >= 0 && !lower.includes('</tool_call>', lastToolCallOpen)) return true;
  const lastFunctionOpen = lower.lastIndexOf('<function=');
  if (lastFunctionOpen >= 0 && !lower.includes('</function>', lastFunctionOpen)) return true;
  return false;
}

export function scenarioRepairTextAbortThreshold(
  content: string,
  fullFileRewriteExpected: boolean,
): number {
  return fullFileRewriteExpected || hasInProgressFileRewritePayload(content)
    ? SCENARIO_FILE_REPAIR_PAYLOAD_TEXT_ABORT_CHARS
    : SCENARIO_FILE_REPAIR_TEXT_ABORT_CHARS;
}

export function hasSalvageableImmediateStructuredWriteArgs(rawArguments: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArguments);
  } catch {
    // A closing </html> can arrive before the JSON string/record closes.
    // Aborting at that point turns a healthy structured call into a lossy
    // best-effort repair and can feed an invalid partial to source guards.
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const args = parsed as Record<string, unknown>;
  if (typeof args.path !== 'string' || typeof args.content !== 'string') return false;
  return /<\/html>\s*$/i.test(args.content) && looksLikeLooseSingleFileHtml(args.content);
}

export function isRecoverableImmediateFileWriteError(output: string): boolean {
  return (
    output.startsWith('ERROR:') &&
    /Invalid first draft\s+\S+\s+was saved anyway so you can continue with/i.test(output)
  );
}

export interface StructuredToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

const WRITE_TRANSCRIPT_COMPACT_TOOL_NAMES = new Set(['write_file', 'append_to_file']);
const WRITE_TRANSCRIPT_COMPACT_MIN_CHARS = 2_000;

export function compactSuccessfulWriteToolCallForTranscript(
  call: StructuredToolCall,
  args: Record<string, unknown>,
  output: string,
): boolean {
  if (output.startsWith('ERROR:')) return false;
  if (!WRITE_TRANSCRIPT_COMPACT_TOOL_NAMES.has(call.function.name)) return false;
  const fieldName =
    typeof args.content === 'string' ? 'content' : typeof args.text === 'string' ? 'text' : null;
  if (!fieldName) return false;
  const content = args[fieldName];
  if (typeof content !== 'string' || content.length < WRITE_TRANSCRIPT_COMPACT_MIN_CHARS) {
    return false;
  }
  // Drop the field rather than leave a note in it: a note where content was
  // is text a model can copy, and qwen3.8 resent it as the next file
  // (conflict-synthesis, 2026-10-06). A bare count gives nothing to copy, and
  // a reused call without content fails validation in plain words.
  const { [fieldName]: _omitted, ...rest } = args;
  call.function.arguments = JSON.stringify({ ...rest, omittedChars: content.length });
  return true;
}

export function engineRequestAbortError(label: string): Error {
  const err = new Error(`[llama-cpp] engine request ${label} cancelled while waiting for a slot`);
  err.name = 'AbortError';
  return err;
}

/**
 * Per-turn handle the session exposes to the provider so out-of-band
 * engine signals (parsed from llama-server stdout via the supervisor's
 * `onRawLine`) can influence the in-flight turn. Today's only consumer
 * is the post-reasoning silent-stall watchdog — when the engine emits
 * `reasoning-budget: deactivated (natural end)`, the handle's
 * `onReasoningEnded()` arms a tight 30-second timer in the stream pump
 * that fires `ctrl.abort()` with `abortKind = 'post-reasoning-silent'`
 * unless a visible content chunk arrives first. Set on
 * `sendAndWaitInner` entry, cleared on exit; the session's
 * `notifyReasoningEnded` no-ops when no turn is in flight.
 */
interface ActiveTurnHandle {
  onReasoningEnded: () => void;
}

export interface LlamaCppSessionDeps {
  resolveBaseUrl: () => Promise<string>;
  /**
   * What the server accepts beyond the shared OpenAI shape. Absent: Gezel's
   * own engines (llama-server, ds4, the phone), {@link LLAMA_SERVER_WIRE_PROFILE}.
   */
  wire?: ChatWireProfile;
  acquireGpuLease?: () => Promise<(() => void) | undefined>;
  markUsed: () => void;
  /** Correlate a transport teardown with a supervised child exit. */
  waitForNativeEngineExit?: (sinceMs: number) => Promise<NativeEngineExitSnapshot | undefined>;
  fetchImpl: typeof fetch;
  /**
   * The last change to a request body before its wire profile filters it, for a
   * server whose requests depend on the model (what it supports, how it thinks).
   */
  prepareBody?: (body: Record<string, unknown>) => Record<string, unknown>;
  /**
   * Put a failure the server reports inside the stream into words a person can
   * act on. The turn then ends with that error; without it, or when it returns
   * null, the turn goes on with what had arrived.
   */
  describeStreamError?: (event: unknown) => Error | null;
  /**
   * For a server that bills for replies it was stopped from finishing: the
   * response header that names the request, and how to ask what it cost.
   */
  cutOffCharges?: {
    header: string;
    find: (requestId: string) => Promise<BilledRequestUsage | null>;
  };
  /**
   * Whether wording-driven file turns may narrow the tools, switch thinking off
   * and cap the reply. On by default: small local models need it. Off for a
   * large hosted model, which only loses its judgment to it.
   */
  fileTurnModes?: boolean;
  model: string;
  /** Append `stream_options:{include_usage:true}` to chat requests (ds4 opt-in). */
  includeUsageInStream?: boolean;
  /** Echo per-turn `reasoning_content` on committed assistant messages (ds4 opt-in). */
  replayReasoningContent?: boolean;
  /** See {@link LlamaCppProvider.visionEnabled}. */
  visionEnabled?: boolean;
  /** See {@link LlamaCppProvider.disableThinkingRequestShape}. */
  disableThinkingRequestShape: DisableThinkingRequestShape;
  /** See {@link LlamaCppProvider.reasoningEffortRequestShape}. */
  reasoningEffortRequestShape: ReasoningEffortRequestShape;
  /** Request-scoped reasoning effort selected for this session. */
  reasoningEffort?: string;
  /**
   * For a caller that switched thinking off and capped its reply: thinking a
   * model's template cannot stop may take up to this many tokens outside that
   * cap. See {@link applyUnrequestedReasoningAllowance}.
   */
  reasoningAllowanceTokens?: number;
  /**
   * Hold a caller's `max_tokens` to the visible reply when thinking stays on,
   * the thinking budgeted outside it. Set for capped `/v1` requests. See
   * {@link applyThinkingOutsideReplyCap}.
   */
  thinkingOutsideReplyCap?: boolean;
  /**
   * Raw launch-time reasoning-budget override for controlled evals
   * (`GEZEL_LLAMA_REASONING_BUDGET_TOKENS` on the desktop), read per request.
   */
  reasoningBudgetOverride?: () => string | undefined;
  /**
   * Context window (tokens) the underlying llama-server booted with.
   * Surfaced on the session as `numCtx` so {@link ChatManager.checkContextPressure}
   * can pressure-check and invoke compactInFlight, same as Ollama.
   * Required — the supervisor must know the cap to pass `--ctx-size`,
   * so we have a concrete value to report.
   */
  numCtx: number;
  systemMessage: string;
  /** Layered prefix-cache keys (flag ON only). See {@link SystemPromptLayers}. */
  systemPromptLayers?: SystemPromptLayers;
  /** Volatile band seeded as a frozen system message after messages[0] (flag ON only). */
  volatileContext?: string;
  priorMessages: Array<
    | { role: 'user' | 'assistant'; content: string; images?: string[]; reasoning?: string }
    | {
        role: 'assistant';
        content: string;
        toolCalls: ExternalToolCall[];
        reasoning?: string;
      }
    | { role: 'tool'; content: string; toolCallId: string }
  >;
  bridges: LocalToolExecutor;
  /**
   * Caller-supplied external tool definitions. Advertised in the
   * `/v1/chat/completions` request body alongside any bridge tools;
   * the model's calls against these names halt the loop instead of
   * being executed through the bridge — captured via
   * {@link LLMSession.capturedToolCalls}.
   */
  externalTools?: ExternalToolSpec[];
  queue: ProviderQueue;
  /**
   * Back-reference so the session can register/deregister itself
   * with the provider's active-session set during `sendAndWaitInner`.
   * Used to fan out supervisor-side phase events (model load
   * progress) to every session currently waiting on engine startup.
   */
  provider: LocalEngineHost;
  /**
   * Mid-tool-loop compaction hook — see {@link SessionOpts.requestCompaction}.
   * Asked for when the prompt reaches the shared context limit
   * (`contextLimitTokens`), or when the next tool result would not fit under it.
   * Threaded straight through from createSession opts.
   */
  requestCompaction?: CompactionRequester;
  /** Manager-owned direct file-work clamp state for this session surface. */
  forceDirectFileWork?: boolean;
  /** Expected output path paired with the manager-owned clamp state. */
  directFileWorkTargetPath?: string;
  /** Mid-stream silence cap (ms). See provider's same-named field. */
  streamingIdleMs: number;
  /** Pre-first-byte cap (ms). See provider's same-named field. */
  preFirstByteIdleMs: number;
  /** Post-reasoning silent-stall cap (ms). See provider's same-named field. */
  postReasoningWatchdogMs: number;
  /** Constrained mutation no-tool-signal cap (ms). See provider's same-named field. */
  constrainedToolNoSignalMs: number;
  /**
   * Resolved per-model behavior profile. Same role as Ollama's: gates
   * the ramble detector + pre-tool preamble fold on profile opt-in.
   */
  profile?: LocalLoopProfile;
  /** Active craftbook step — passed to anti-spin abort messages. */
  activeCraftbookStep?: ActiveCraftbookStep;
  /**
   * Resolved per-model tuning. Applied to the OpenAI-compatible request
   * body via `LLAMA_CPP_TUNING_MAP` at request-build time. Includes
   * DRY/XTC samplers, grammar / json_schema for structured output, and
   * `enable_thinking` via `chat_template_kwargs`.
   */
  tuning?: ResolvedTuning;
  terminalToolPolicy?: TerminalToolPolicy;
}

/**
 * Tool-output headroom one in-turn condensation buys, as a share of the
 * context window. Reclaiming only what the next result needed made every read
 * in a long loop condense again, and each condensation rewrites an older
 * message — which invalidates llama.cpp's cached prefix from that point and
 * re-prefills the rest. Wild-caught on large-pr-review (2026-09-23): 16
 * condensations in one turn, each followed by a 35–58k-token re-prefill, 28 of
 * the turn's 39 prompt-processing minutes spent re-reading its own prompt. One
 * condensation costs one re-prefill however much it reclaims, so reclaim room
 * for several more results at once.
 */
const IN_TURN_CONDENSE_HEADROOM_RATIO = 0.3;
/** The least of a refused tool result that is still worth delivering. */
const MIN_REFUSED_RESULT_CHARS = 1_000;
/**
 * Minimum prior-message count required to bother running a one-shot
 * compaction. Below this the synthesis cost (a full LLM call on the
 * same model) outweighs the freed tokens. Aligned with the manager-
 * side check (`COMPACTION_KEEP_TAIL + 2` floor in compactInFlight).
 */

export class LlamaCppSession extends StreamingSessionBase implements LLMSession {
  /** Whether this session sends the model images: the engine or server it talks to takes them. */
  get supportsImageInput(): boolean {
    return this.deps.visionEnabled === true;
  }

  private readonly messages: ChatMessage[];
  /**
   * Ask the engine to force a tool call on this constrained turn, unless it
   * has already told us it cannot build the eager grammar that requires
   * (`isLlamaCppForcedToolChoiceError`). Every constrained/rescue path goes
   * through here rather than assigning `tool_choice` directly, so a model
   * that rejects the forced shape degrades to an ordinary tool-advertising
   * turn — the model may still call the tool, it just is not compelled to —
   * instead of 400ing the very rescue meant to save the turn.
   */
  private forceToolChoice(body: Record<string, unknown>): void {
    if (this.deps.provider.supportsForcedToolChoice && !this.forcedToolChoiceTrapsProse) {
      body.tool_choice = 'required';
      this.rescueForcedBodies.add(body);
      return;
    }
    delete body.tool_choice;
  }
  /**
   * Request bodies whose `tool_choice: "required"` came from a rescue here,
   * not from a caller or the model's tuning. Only these are watched for the
   * forced-prose trap ({@link FORCED_TOOL_CHOICE_PROSE_LIMIT_CHARS}); a
   * caller that asked for `required` keeps what it asked for.
   */
  private readonly rescueForcedBodies = new WeakSet<object>();
  /**
   * Set once a rescue-forced request trapped the model in prose. Later
   * rescues in this session go out unforced. Session-scoped, unlike the
   * provider's `forcedToolChoiceUnsupported`, because the trap depends on
   * the conversation: the same 0.5B model called cleanly at short context.
   */
  private forcedToolChoiceTrapsProse = false;
  private flattenToolMessagesForStrictAlternation = false;
  /**
   * See `LLMSession.lastTurnFinish`. Reported only for a turn whose reply cap
   * left thinking out ({@link applyUnrequestedReasoningAllowance}): there the
   * engine's own token count includes the thinking, so a caller inferring
   * truncation from usage would read a complete reply as cut off.
   */
  lastTurnFinish: { reason: 'stop' | 'length'; maxTokens?: number } | null = null;
  /** See `LLMSession.lastTurnCutOff`. */
  lastTurnCutOff = false;
  /**
   * Set when the engine could not build a grammar for this request's
   * `json_schema` / JSON mode (see {@link isLlamaCppStructuredOutputSamplerError}).
   * Later requests in this session go out unconstrained instead of replaying
   * the rejection; the caller already validates what comes back.
   */
  private structuredOutputUnsupported = false;
  private compactWriteTranscript = false;
  /**
   * Collapse every `role:'system'` turn into one leading system message
   * before each request. Set proactively from the
   * `provider.merge-system-messages` behavior (Qwen 3.x family) and
   * reactively when a chat template rejects a non-leading system turn with
   * a 500 (see `tryParseSystemMessageOrderingError`). gezel's layered
   * prefix cache seeds the volatile band as a second system message after
   * messages[0]; templates that allow only one system message at the start
   * 500 on it, poisoning the session before any tool call lands.
   */
  private mergeSystemMessages = false;
  /**
   * Index of the current turn's user message in `this.messages`. Set
   * when the user message is pushed at the start of `sendAndWaitInner`;
   * used by {@link maybeCompactMidLoop} to identify the boundary
   * between "prior history that's safe to compact" and "this turn's
   * in-flight tool loop that must be preserved verbatim". Reset to 0
   * outside an active turn.
   */
  private currentTurnStartIdx = 0;
  /** The running turn's trace sink (`SendAndWaitOpts.trace`); null outside a traced send. */
  private activeTrace: ((event: TurnTraceEvent) => void) | null = null;
  /** The system prompt as last traced, so a trace records it once and again only when it changes. */
  private tracedSystemPrompt: string | null = null;
  /** Tool results may be condensed only after a successful model request
   * has carried them. Several calls in one response must not erase an
   * earlier result before the model has received it even once. */
  private submittedToolResults = new WeakSet<ChatMessage>();
  /**
   * This turn's folded steps: the request they were folded into, its text
   * before the first fold, and one line per folded call. A later fold adds
   * lines and rewrites the note, so notes never stack.
   */
  private turnStepFold: TurnStepFoldState | null = null;
  /**
   * Per-turn guard: at most one mid-loop compaction per `sendAndWait`.
   * Prevents a runaway double-compaction loop if the synthesis itself
   * doesn't free enough tokens (the manager-side `MAX_COMPACTIONS_PER_SEND`
   * is the cross-turn equivalent). Reset on each `sendAndWait` entry.
   */
  private turnPolicy = new LocalTurnPolicy();
  /**
   * Aggregated `<think>` / `<reasoning>` text captured this turn,
   * across every iteration of the tool loop. Reset at the top of
   * each `sendAndWaitInner`. ChatManager reads it via
   * `getLastTurnReasoning()` after the turn resolves and stashes
   * the trace on the assistant message.
   */
  private lastTurnReasoning = '';
  private toolSurface: ToolSurfaceSize | undefined;
  /**
   * Active in-turn handle the provider's stdout pipeline writes to
   * when it detects engine-level reasoning-budget transitions. Set on
   * `sendAndWaitInner` entry, cleared on exit. The stream pump uses
   * the handle to install a tight post-reasoning watchdog so the
   * "model finished thinking and then went silent" failure mode is
   * caught in ~30s instead of waiting for the 5-min `streamingIdleMs`
   * to fire. Wild-caught squisq-review:
   * llama-server emitted `reasoning-budget: deactivated (natural end)`
   * at T+4:17 and then produced zero further tokens — the streaming
   * idle didn't fire until ~5 min later. With this handle the
   * sentence "the model gave up post-reasoning" becomes detectable in
   * 30s and the turn aborts with an actionable error.
   */
  private activeTurnHandle: ActiveTurnHandle | null = null;

  /**
   * Provider-side notification that the engine just emitted
   * `reasoning-budget: deactivated (natural end)`. Best-effort
   * attribution: the supervisor's stdout-parser doesn't carry slot
   * id on the reasoning lines, so we fan the signal out to every
   * active session. The post-reasoning watchdog only matters when
   * the next visible chunk DOESN'T arrive — sessions that ARE
   * legitimately streaming content will cancel the watchdog on the
   * next `delta.content` tick, so the fan-out is safe.
   */
  notifyReasoningEnded(): void {
    const handle = this.activeTurnHandle;
    if (!handle) return;
    handle.onReasoningEnded();
  }

  private readonly externalToolNames: Set<string>;
  private capturedCalls: ExternalToolCall[] = [];

  /** What this session's server accepts; see {@link ChatWireProfile}. */
  private get wire(): ChatWireProfile {
    return this.deps.wire ?? LLAMA_SERVER_WIRE_PROFILE;
  }

  /** What this turn's requests were billed for; null on a server that does not bill. */
  private billed: BilledUsage | null = null;

  /** The body as it leaves: shaped for the model, then filtered by the wire profile. */
  private wireBody(body: Record<string, unknown>): string {
    const prepared = this.deps.prepareBody ? this.deps.prepareBody(body) : body;
    return JSON.stringify(applyWireProfileBodyFilter(withWireMessages(prepared), this.wire));
  }

  /** One turn's usage: every billed request, or the last one's on a local engine. */
  private turnUsage(last: BuildTurnUsageOpts): TurnUsage {
    const totals = this.billed?.totals();
    this.billed?.markReported();
    return buildTurnUsage(totals ? { ...last, ...totals } : last);
  }

  /** Ask what requests cut off mid-reply cost, and report it once the server knows. */
  private async reportCutOffCharges(
    requestIds: readonly string[],
    endedAt: string,
    report: (usage: TurnUsage) => void,
  ): Promise<void> {
    const find = this.deps.cutOffCharges?.find;
    if (!find) return;
    const charges = new BilledUsage();
    await Promise.all(
      requestIds.map(async (id) => {
        const usage = await find(id).catch(() => null);
        if (usage) charges.observe({ id }, usage);
      }),
    );
    const totals = charges.totals();
    if (!totals) return;
    report({
      ...buildTurnUsage({ model: this.deps.model, durationMs: 0, ...totals }),
      lateFor: endedAt,
    });
  }

  /** Whether past reasoning goes back to the engine: its own choice (ds4) or the model's. */
  private get replaysReasoning(): boolean {
    return this.deps.replayReasoningContent === true || replaysReasoning(this.deps.tuning);
  }

  /**
   * llama-server is started with `--no-reasoning-preserve`, under which the
   * template drops the reasoning a request carries. This turns it back on for
   * the one request.
   */
  private keepReplayedReasoning(body: Record<string, unknown>): void {
    if (this.deps.disableThinkingRequestShape !== 'chat-template') return;
    if (replaysReasoning(this.deps.tuning)) setChatTemplateKwarg(body, 'preserve_reasoning', true);
  }

  /**
   * Thinking for a turn that writes or repairs one file: off, or left at the
   * model's budget when its tuning asks for that. Call it after the turn's own
   * `max_tokens`, which llama-server counts thinking against. A request that
   * may only read (`readsOnly`) has nothing to think about yet.
   */
  private shapeFileTurnThinking(body: Record<string, unknown>, readsOnly = false): void {
    const budget =
      !readsOnly && this.deps.disableThinkingRequestShape === 'chat-template'
        ? keepFileTurnThinking(body, this.deps.tuning, 'reasoning_budget_tokens')
        : null;
    if (budget === null) {
      disableThinkingForConstrainedTurn(
        body,
        this.deps.disableThinkingRequestShape,
        this.deps.model,
      );
      return;
    }
    if (typeof body.max_tokens === 'number') body.max_tokens += budget;
  }

  constructor(private readonly deps: LlamaCppSessionDeps) {
    super();
    this.externalToolNames = new Set((deps.externalTools ?? []).map((t) => t.name));
    this.messages = [{ role: 'system', content: deps.systemMessage }];
    // Layered prefix caching (flag ON): the volatile band is a SEPARATE
    // frozen system message right after the stable system message, so the
    // stable `[system][tools]` prefix the engine sees stays reusable
    // across sessions. The chat template renders this as a second system
    // turn after the first turn's system+tools block, before the
    // transcript — exactly where we want the per-session/per-turn context.
    if (deps.volatileContext) {
      this.messages.push({ role: 'system', content: deps.volatileContext });
    }
    // Strict-alternation templates (Mistral family) reject the
    // assistant(tool_calls) -> tool transcript with a 500. The
    // `provider.flatten-tool-transcript` marker flattens it proactively from
    // turn 1 so each gezel doesn't burn its first tool turn on the reactive
    // recovery below (`tryParseStrictAlternationTemplateError`).
    if (profileHasBehavior(deps.profile, 'provider.flatten-tool-transcript')) {
      this.flattenToolMessagesForStrictAlternation = true;
    }
    if (profileHasBehavior(deps.profile, 'provider.compact-write-transcript')) {
      this.compactWriteTranscript = true;
    }
    // Single-system-message templates (Qwen 3.x family) `raise_exception`
    // on the volatile band's second system turn. The
    // `provider.merge-system-messages` marker collapses system turns into
    // one leading message proactively from turn 1 so each gezel doesn't
    // burn its first turn on the reactive recovery below
    // (`tryParseSystemMessageOrderingError`).
    if (profileHasBehavior(deps.profile, 'provider.merge-system-messages')) {
      this.mergeSystemMessages = true;
    }
    // Translate the widened priorMessages shape into llama-cpp's
    // ChatMessage schema. role:'tool' becomes a tool message carrying
    // `tool_call_id`; role:'assistant' with toolCalls carries the
    // `tool_calls` array OpenAI-style; plain user/assistant turns pass
    // through verbatim. A user turn's images become attachments when the
    // projector is loaded — the machine engine rebuilds every remote forward
    // pass from this list, so it is the only way a tool's rendered slides
    // reach a vision model there.
    for (const m of deps.priorMessages) {
      if (m.role === 'tool') {
        this.messages.push({
          role: 'tool',
          content: m.content,
          tool_call_id: m.toolCallId,
        });
        continue;
      }
      if (m.role === 'assistant' && 'toolCalls' in m && m.toolCalls.length > 0) {
        this.messages.push({
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: tc.arguments },
          })),
          ...(this.replaysReasoning && m.reasoning ? { reasoning_content: m.reasoning } : {}),
        });
        continue;
      }
      if (m.role === 'user' && m.images?.length && deps.visionEnabled) {
        this.messages.push({
          role: 'user',
          content: m.content,
          attachments: m.images.map((base64, index) => ({
            base64,
            mimeType: sniffImageMime(base64),
            filename: `prior-image-${index}`,
          })),
        });
        continue;
      }
      this.messages.push({
        role: m.role,
        content: m.content,
        ...(m.role === 'assistant' && this.replaysReasoning && m.reasoning
          ? { reasoning_content: m.reasoning }
          : {}),
      });
    }
  }

  getToolSurface(): ToolSurfaceSize | undefined {
    return this.toolSurface;
  }

  getWireTranscript(): WireTranscriptEntry[] | undefined {
    return wireTranscriptOf(this.messages);
  }

  capturedToolCalls(): ExternalToolCall[] {
    return [...this.capturedCalls];
  }

  getLastTurnReasoning(): string | undefined {
    return this.lastTurnReasoning.length > 0 ? this.lastTurnReasoning : undefined;
  }

  /**
   * Running length of the same trace {@link getLastTurnReasoning}
   * returns — read when a tool call fires so the persisted call can
   * carry the offset it fired at.
   */
  getCurrentTurnReasoningLength(): number {
    return this.lastTurnReasoning.length;
  }

  /** Total context window (tokens) llama-server booted with. */
  get numCtx(): number {
    return this.deps.numCtx;
  }

  /**
   * Character-based estimate of the prompt size the next
   * `/v1/chat/completions` will see. Mirrors {@link OllamaSession.estimatePromptChars}
   * so {@link ChatManager.checkContextPressure} can reuse the same
   * 4-chars/token heuristic to decide whether to warn or compact.
   *
   * Includes the function-calling schema (`body.tools`) — llama-server
   * templates it into the wire prompt before the model sees a token,
   * so on a tool-heavy session (60+ MCP tools on a researcher gezel)
   * it can outweigh the entire chat transcript on turn 1. Without
   * this accounting the pressure check sees a near-empty window
   * and never fires.
   */
  estimatePromptChars(): number {
    let total = 0;
    for (const m of this.messages) {
      if (typeof m.content === 'string') total += m.content.length;
      total += m.reasoning_content?.length ?? 0;
      total += reasoningDetailsChars(m.reasoning_details);
      total += (m.attachments?.length ?? 0) * 8192;
      if (m.tool_calls) {
        for (const tc of m.tool_calls)
          total += tc.function.arguments.length + tc.function.name.length;
      }
    }
    if (!this.deps.bridges.isEmpty()) {
      for (const t of this.deps.bridges.getOpenAITools()) {
        total += JSON.stringify(t).length;
      }
    }
    return total;
  }

  /**
   * The engine's last count of this session's prompt, beside the characters
   * the estimate counted for the same request. Null until a full-surface
   * request has come back with a count.
   */
  private tokenAnchor: PromptTokenAnchor | null = null;

  /**
   * Tokens the next request's prompt holds: the engine's last count plus
   * what has been added since, or characters over four before the engine has
   * reported anything. What every pressure decision here is measured in.
   */
  estimatePromptTokens(): number {
    return estimateTokensFromAnchor(this.estimatePromptChars(), this.tokenAnchor);
  }

  /**
   * Room for tool output under the shared limit, for a prompt of `promptChars`.
   *
   * Counted the way {@link estimatePromptTokens} counts, anchored or not. A
   * session with no anchor yet (every rebuild, every restart) used the
   * budget's own denser fallback here while the manager's check before the
   * turn read this session at four characters a token, so in the fifth of the
   * window between the two the mid-turn fold ran on the first step and the
   * summary never got its chance.
   */
  private toolBudgetChars(promptChars = this.estimatePromptChars()): number {
    return computeToolBudgetChars(
      this.deps.numCtx,
      promptChars,
      estimateTokensFromAnchor(promptChars, this.tokenAnchor),
    );
  }

  /**
   * Prefill-only request: POST the exact `[system][tools][transcript]`
   * prefix the next real turn will send, decoding a single token. The
   * engine's prompt cache (ds4's token-text disk KV, llama-server's
   * `cache_prompt` slots) ends up holding a byte-identical prefix of
   * the next real request, so that turn's prefill collapses to just
   * the new user message.
   *
   * The body is assembled through the SAME pipeline as
   * {@link sendAndWaitInner} — wire-message transforms, bridge +
   * external tools, catalog tuning — because a one-token divergence
   * anywhere in the rendered prompt voids the prefix match. The only
   * differences: no user message is appended, `max_tokens` is forced
   * to 1, and nothing is pushed to history.
   *
   * Callers (the ds4 cache adapter's `warm`) normally gate on engine-idle.
   * The provider's physical request gate remains authoritative here so a
   * warm racing a newly-started turn waits instead of touching its cache slot.
   */
  async prefillOnly(opts?: { timeoutMs?: number; sessionId?: string }): Promise<void> {
    // The signal bounds physical-slot waiting and the HTTP request. Engine
    // startup and cache restore retain their own existing backstops; the
    // physical lease still starts before cache preparation so a warm cannot
    // save/restore a slot another session is actively using.
    const requestSignal = AbortSignal.timeout(opts?.timeoutMs ?? 10 * 60_000);
    const label = `cache-warm:${(opts?.sessionId ?? 'anonymous').slice(0, 8)}`;
    const releaseEngineRequest = await this.deps.provider.acquireExclusiveEngineRequest(
      label,
      requestSignal,
    );
    try {
      const baseUrl = await this.deps.resolveBaseUrl();
      let wireMessages: ChatMessage[] = this.flattenToolMessagesForStrictAlternation
        ? flattenToolMessagesForStrictAlternation(this.messages)
        : this.messages;
      if (this.mergeSystemMessages) {
        wireMessages = mergeSystemMessagesIntoFirst(wireMessages);
      }
      const bridgeTools = this.deps.bridges.isEmpty()
        ? []
        : toChatCompletionsTools(this.deps.bridges);
      const externalAsChatCompletions: ChatCompletionTool[] = (this.deps.externalTools ?? []).map(
        (t) => ({
          type: 'function' as const,
          function: {
            name: t.name,
            description: t.description ?? '',
            parameters: normalizeJsonSchemaForLlamaCpp(t.parameters),
          },
        }),
      );
      const tools = [...bridgeTools, ...externalAsChatCompletions];
      const body: Record<string, unknown> = {
        model: this.deps.model,
        messages: wireMessages,
        stream: false,
      };
      if (this.deps.tuning) applyTuning(body, this.deps.tuning, this.wire.tuningMap);
      this.keepReplayedReasoning(body);
      applySessionReasoningEffort(
        body,
        this.deps.reasoningEffortRequestShape,
        this.deps.reasoningEffort,
      );
      applyLlamaCppReasoningBudgetOverride(
        body,
        this.deps.disableThinkingRequestShape === 'chat-template',
        this.deps.reasoningBudgetOverride?.(),
      );
      // After tuning so a catalog `maxTokens` can't re-widen the decode.
      body.max_tokens = 1;
      if (tools.length > 0) body.tools = tools;
      if (opts?.sessionId) {
        const adapter = this.deps.provider.getCacheAdapter();
        if (adapter) {
          await adapter.prepareForSend(
            opts.sessionId,
            this.deps.systemMessage,
            this.deps.systemPromptLayers,
          );
          Object.assign(body, adapter.buildRequestExtras(opts.sessionId));
        }
      }
      alignReasoningDepthWithThinkingSwitch(body);
      syncReasoningEffortRequest(body, this.deps.reasoningEffortRequestShape);
      const res = await this.deps.fetchImpl(`${baseUrl}${this.wire.chatPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: this.wireBody(body),
        signal: requestSignal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`prefillOnly: HTTP ${res.status} ${txt.slice(0, 200)}`);
      }
      await res.text().catch(() => '');
    } finally {
      releaseEngineRequest();
    }
  }

  /**
   * Public wrapper around the protected `emitEnginePhase` so the
   * provider (via `LlamaCppProvider.onStdoutLine`) can push phase
   * events sourced from the supervisor's stdout classifier. Called
   * from outside the session; protected emit method stays reserved
   * for internal per-turn milestones.
   */
  publishEnginePhase(ev: EnginePhaseEvent): void {
    this.emitEnginePhase(ev);
  }

  /**
   * Public wrapper around `emitEngineStats` so the provider can
   * fan the one-shot post-load RAM total out to every currently-
   * registered session.
   */
  publishEngineStats(ev: { ramAllocBytes: number }): void {
    this.emitEngineStats({ provider: 'llama-cpp', ramAllocBytes: ev.ramAllocBytes });
  }

  get isDisposed(): boolean {
    return this.deps.provider.isDisposed;
  }

  async sendAndWait(prompt: string, opts?: SendAndWaitOpts): Promise<string> {
    this.lastTurnBail = null;
    this.lastTurnFinish = null;
    this.lastTurnCutOff = false;
    // Ask-spawned sub-sessions bypass the TS-side queue to avoid the
    // ask_specialist / ask_gezel deadlock (asker holds the only slot
    // while waiting on the consultation's reply). llama-server's own
    // `--parallel` allocator still serializes against the slot pool,
    // so bypassing the FIFO is safe. See MlxSession.sendAndWait for
    // the same rationale.
    return runOnLiveProvider(this.deps.provider, opts, async (lease) => {
      this.beginTrace(opts?.trace);
      const billed = this.wire.billedUsage ? new BilledUsage() : null;
      this.billed = billed;
      const report = this.usageReporter();
      const startedAt = Date.now();
      try {
        return await this.sendAndWaitInner(prompt, opts, lease);
      } finally {
        this.activeTrace = null;
        // A turn that failed or was stopped still paid for the rounds it ran.
        if (billed?.unreported) {
          report(
            this.turnUsage({
              model: this.deps.model,
              inputTokens: 0,
              outputTokens: 0,
              durationMs: Date.now() - startedAt,
            }),
          );
        }
        const cutOff = billed?.takeCutOff() ?? [];
        if (cutOff.length > 0) {
          void this.reportCutOffCharges(cutOff, new Date().toISOString(), report);
        }
      }
    });
  }

  /**
   * Start a traced send: record the leading system messages (the prompt and
   * any volatile band) when the trace has not seen them as they are now.
   */
  private beginTrace(trace: SendAndWaitOpts['trace']): void {
    this.activeTrace = trace ?? null;
    if (!trace) return;
    const system: string[] = [];
    for (const message of this.messages) {
      if (message.role !== 'system') break;
      if (typeof message.content === 'string') system.push(message.content);
    }
    const key = system.join('\u0000');
    if (system.length === 0 || key === this.tracedSystemPrompt) return;
    this.tracedSystemPrompt = key;
    const at = Date.now();
    for (const content of system)
      trace({ kind: 'message', at, message: { role: 'system', content } });
  }

  /** Add a message to the transcript, and to the running turn's trace. */
  private pushMessage(message: ChatMessage): void {
    this.messages.push(message);
    if (this.activeTrace) {
      this.activeTrace({ kind: 'message', at: Date.now(), message: traceMessageOf(message) });
    }
  }

  /**
   * End the turn on output no healthy model produces, after the host decides
   * whether the engine must restart. A restart is awaited so the retry the
   * caller makes cannot land on the process that produced it.
   */
  private async degenerateEngineOutputError(
    report: DegenerateEngineReport,
  ): Promise<TurnAbortError> {
    let recovery: DegenerateRecovery = 'unavailable';
    try {
      recovery = normalizeDegenerateRecovery(
        await this.deps.provider.recoverFromDegenerateOutput?.(report),
      );
    } catch (err) {
      log.warn(
        `[llama-cpp] engine restart after degenerate output failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    log.error(
      `[llama-cpp] degenerate output model=${this.deps.model} (${describeDegenerateReport(report)}) — engine ${recovery === 'restarted' ? 'restarted' : recovery === 'kept' ? 'kept (first run)' : 'not restarted'}`,
    );
    return new TurnAbortError(
      buildDegenerateModelMessage('[llama-cpp]', report, recovery),
      buildDegenerateUserMessage(report, recovery),
    );
  }

  private async maybeCompactMidLoop(opts?: { force?: boolean }): Promise<boolean> {
    return compactLocalTurn(
      this.turnPolicy,
      {
        messages: this.messages,
        turnStart: this.currentTurnStartIdx,
        estimatedTokens: this.estimatePromptTokens(),
        promptChars: this.estimatePromptChars(),
        numCtx: this.deps.numCtx,
        request: this.deps.requestCompaction,
        replace: (start, count, content) => {
          this.messages.splice(start, count, { role: 'assistant', content });
          this.currentTurnStartIdx = start + 1;
          this.activeTrace?.({
            kind: 'compaction',
            at: Date.now(),
            replacedMessages: count,
            summary: content,
          });
        },
        warn: (error) => log.warn('Mid-loop compaction failed', { error: String(error) }),
        completed: (removed) => this.emitWarning(autoCompactedNotice(removed, this.deps.numCtx)),
      },
      opts?.force,
    );
  }

  /**
   * Whether a reply that ended with `finish_reason: "length"` ran out of
   * window, as opposed to reaching its own `max_tokens`. The engine's count
   * of the request decides when it reported one; the estimate stands in
   * otherwise.
   */
  private outputCutByWindow(
    usage: { prompt_tokens: number; completion_tokens: number } | null,
  ): boolean {
    const usedTokens =
      usage && usage.prompt_tokens > 0
        ? usage.prompt_tokens + usage.completion_tokens
        : this.estimatePromptTokens();
    return usedTokens >= contextLimitTokens(this.deps.numCtx);
  }

  /**
   * Cut the tool results the engine just refused to take.
   *
   * Every other layer protects the newest results: the earlier-turn fold
   * cannot see this turn, and in-turn condensation keeps the newest two and
   * only touches results the model has already read. So when the newest
   * result is itself what does not fit, nothing could reclaim it and the turn
   * died: a 312,144-character read capped to 80,146 characters came to 65,589
   * tokens, 1.2 characters each against the 2.8 the cap assumed.
   *
   * The engine's refusal carries its own count, which sizes the cut exactly.
   * The model has not seen these results, so they keep a delivery cutoff: it
   * is told the rest was dropped and how to get it.
   */
  private shrinkRefusedToolResults(overflow: { promptTokens: number; nCtx: number }): number {
    if (!this.turnPolicy.retry('overflowShrink')) return 0;
    const promptChars = this.estimatePromptChars();
    const excessTokens =
      overflow.promptTokens - contextLimitTokens(Math.min(this.deps.numCtx, overflow.nCtx));
    if (excessTokens <= 0 || promptChars <= 0) return 0;
    const charsPerToken = Math.min(4, Math.max(0.5, promptChars / overflow.promptTokens));
    let toShed = Math.ceil(excessTokens * charsPerToken * 1.15);

    const refused = this.messages
      .slice(this.currentTurnStartIdx)
      .filter(
        (m): m is ChatMessage & { content: string } =>
          m.role === 'tool' && typeof m.content === 'string' && !this.submittedToolResults.has(m),
      )
      .sort((a, b) => b.content.length - a.content.length);
    let reclaimed = 0;
    for (const message of refused) {
      if (toShed <= 0) break;
      const before = message.content.length;
      const keep = Math.max(MIN_REFUSED_RESULT_CHARS, before - toShed);
      if (keep >= before) continue;
      const cut = capToolOutput(message.content, keep);
      const saved = before - cut.length;
      if (saved <= 0) continue;
      message.content = cut;
      reclaimed += saved;
      toShed -= saved;
    }
    if (reclaimed > 0) {
      log.info(
        `[llama-cpp] engine refused ${overflow.promptTokens}/${overflow.nCtx} tokens — cut ${reclaimed} chars from the newest tool result(s) at ${charsPerToken.toFixed(2)} chars/token`,
      );
      this.emitWarning(TRIMMED_TOOL_RESULT_NOTICE);
    }
    return reclaimed;
  }

  /**
   * Shrink THIS turn's accumulated tool results in place.
   *
   * The blind spot `maybeCompactMidLoop` cannot cover: it folds only
   * `[1, currentTurnStartIdx)` — the prior turns — and the manager's
   * force-fit works on `record.messages`, which never contains the
   * in-flight turn. So when a long tool loop overflows the window inside
   * a single turn, both recovery layers report "nothing to remove"
   * (`removed=0 nope`) and the identical over-budget request is re-sent
   * until the turn dies. Wild-caught on 4 craftbooks in the 2026-07-24
   * matrix, each overshooting by only 111–919 tokens.
   *
   * Structure is never touched — only `content` strings of `role:'tool'`
   * messages — so assistant/tool `tool_call_id` pairing stays valid and
   * the chat template still renders. Oldest results shrink first and the
   * newest `IN_TURN_KEEP_INTACT` stay whole: the model needs the most recent
   * observation verbatim to take its next step, while a 40-turn-old
   * directory listing is safely summarizable.
   *
   * Returns the number of chars reclaimed (0 when there was nothing to
   * shrink, which is the honest "this layer can't help" signal).
   */
  private condenseInTurnToolResults(toolHeadroomChars?: number): number {
    const limitTokens = contextLimitTokens(this.deps.numCtx);
    const estimated = this.estimatePromptChars();
    const request = this.messages[this.currentTurnStartIdx];
    const fold = this.turnStepFold;
    const requestText = fold && fold.request === request ? fold.original : request?.content;
    const { reclaimed, shortened } = condenseTurnToolResults({
      messages: this.messages,
      turnStart: this.currentTurnStartIdx,
      presented: (message) => this.submittedToolResults.has(message),
      ...(request?.role === 'user' && typeof requestText === 'string' ? { requestText } : {}),
      enough: (freed) =>
        toolHeadroomChars === undefined
          ? estimateTokensFromAnchor(estimated - freed, this.tokenAnchor) <= limitTokens
          : this.toolBudgetChars(estimated - freed) >= toolHeadroomChars,
    });
    if (reclaimed > 0) {
      log.info(
        `[llama-cpp] in-turn condensation reclaimed ${reclaimed} chars across ${shortened} tool result(s) (kept the newest ${IN_TURN_KEEP_INTACT} intact)`,
      );
      this.emitWarning(CONDENSED_TOOL_OUTPUT_NOTICE);
    }
    return reclaimed;
  }

  /**
   * Fold this turn's older steps into a record on the request, keeping the
   * request and the newest steps whole (see turn-step-fold.ts).
   *
   * The layer after in-turn condensation: that one shortens long results the
   * model has read, and a turn of many short steps grows past it. Returns
   * false when the turn has too few steps to fold, or folding them would free
   * too little to be worth a re-prefill.
   */
  private foldEarlierTurnSteps(): boolean {
    const promptChars = this.estimatePromptChars();
    const charsPerToken = Math.min(
      4,
      Math.max(1, promptChars / Math.max(1, this.estimatePromptTokens())),
    );
    const fold = foldTurnSteps({
      messages: this.messages,
      turnStart: this.currentTurnStartIdx,
      previous: this.turnStepFold,
      limitChars: contextLimitTokens(this.deps.numCtx) * charsPerToken,
      allow: () => this.turnPolicy.retry('inTurnFold'),
    });
    if (!fold) return false;
    this.turnStepFold = fold.state;
    this.activeTrace?.({
      kind: 'compaction',
      at: Date.now(),
      replacedMessages: fold.removed,
      summary: fold.note,
    });
    log.info(
      `[llama-cpp] folded ${fold.steps} earlier step(s) of this turn (${fold.removed} messages, ${fold.freed} chars freed; ${fold.state.steps} folded in all)`,
    );
    if (fold.first) this.emitWarning(FOLDED_TURN_STEPS_NOTICE);
    return true;
  }

  /** The adaptive tool cap can run out well before the engine overflows.
   * Waiting for an HTTP overflow leaves every subsequent read at the 500-char
   * floor. Reclaim older observations before the next request, preserving the
   * newest two and all user/assistant messages as in overflow recovery. */
  private async makeRoomForToolResults(resultChars?: number): Promise<void> {
    // With no result in hand, the room a turn should have is one useful
    // tool result: the same amount the manager's pre-turn check keeps free,
    // so between turns the summary there runs before this fold can.
    const minimum =
      resultChars ?? Math.max(500, Math.floor(turnRoomTokens(this.deps.numCtx) * 2.8));
    if (this.toolBudgetChars() >= minimum) return;
    await this.maybeCompactMidLoop({ force: true });
    if (this.toolBudgetChars() >= minimum) return;
    const needed = resultChars === undefined ? minimum * 2 : minimum;
    this.condenseInTurnToolResults(
      Math.max(needed, Math.floor(this.deps.numCtx * IN_TURN_CONDENSE_HEADROOM_RATIO * 2.8)),
    );
    if (this.toolBudgetChars() >= minimum) return;
    this.foldEarlierTurnSteps();
  }

  private async prepareToolOutputBudget(resultChars: number): Promise<number> {
    await this.makeRoomForToolResults(resultChars);
    return this.toolBudgetChars();
  }

  /**
   * Between tool-loop iterations, hand the queue slot to another
   * conversation that has waited, once this turn has held it for the queue's
   * quantum. A single-slot engine otherwise ran one tool loop to the end: a
   * delegated image generator waited 72 minutes behind a developer's turn on
   * ds4 and never ran (2026-10-20). Waiting to resume is not this turn's
   * doing, so it spends none of its budget.
   */
  private async yieldQueueSlot(
    lease: QueueLease,
    budget: AwakeBudget,
    opts: SendAndWaitOpts | undefined,
  ): Promise<void> {
    const resumeBudget = budget.hold();
    const startedAt = Date.now();
    const session = (opts?.queue?.sessionId ?? 'anonymous').slice(0, 8);
    try {
      const yielded = await lease.yieldIfContended(() =>
        log.info(`[llama-cpp] session=${session} handed its queue slot to a waiting conversation`),
      );
      if (yielded) {
        log.info(
          `[llama-cpp] session=${session} resumed after ${Math.round((Date.now() - startedAt) / 1000)}s`,
        );
      }
    } catch (err) {
      if (err instanceof AbortedWhileQueuedError || opts?.queue?.signal?.aborted) {
        throw new Error(turnCancelledMessage());
      }
      throw err;
    } finally {
      resumeBudget();
    }
  }

  private async sendAndWaitInner(
    sentPrompt: string,
    opts?: SendAndWaitOpts,
    lease: QueueLease = UNQUEUED_LEASE,
  ): Promise<string> {
    // `sentPrompt` is what the model gets. Every lexical reading of the turn
    // below (file-write turns, read inputs, target paths) uses `prompt`: the
    // same text without the untrusted excerpts the chat layer prepended.
    const prompt = opts?.classifierText ?? sentPrompt;
    const totalTimeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // Awake-time budget — see the same construction in the MLX provider. A
    // host suspension freezes this process, llama-server, and the socket
    // between them alike, so wall clock spent asleep is time no turn could
    // have used and must not be charged against it.
    const budget = new AwakeBudget(totalTimeoutMs);
    // Hard ceiling on tool-call rounds this turn. Real exploration chains
    // dozens of reads; the ordinary cap leaves room for the long tail
    // without letting a runaway model spin forever, and an unattended turn
    // gets more (`toolRoundLimit`).
    const maxToolRounds = toolRoundLimit(opts?.maxToolRounds);
    // The wording-driven file-turn modes below end the turn once a write
    // lands; an unattended run has no one to take it from there.
    const fileTurnModes = opts?.unattended !== true && this.deps.fileTurnModes !== false;
    const turnTimeoutError = () =>
      new Error(
        `[llama-cpp] timed out after ${Math.round(totalTimeoutMs / 1000)}s${budget.describeSuspension()}`,
      );
    const start = Date.now();

    // Images only ride along when the server has a projector loaded. Otherwise
    // the chat layer has already replaced them with a text digest, and base64
    // sent to a blind server just burns context on bytes it discards.
    const attachments = opts?.attachments ?? [];
    const continueFromToolResult = opts?.continueFromToolResult === true;
    if (continueFromToolResult) {
      if (sentPrompt.length > 0 || attachments.length > 0) {
        throw new Error(
          '[llama.cpp] a tool-result continuation cannot include a new prompt or attachments',
        );
      }
      // A tool's images follow its result as a user turn (the machine engine
      // rebuilds that shape from a remote transcript), the same as MLX.
      const last = this.messages.at(-1);
      if (last?.role !== 'tool' && !(last?.role === 'user' && last.attachments?.length)) {
        throw new Error('[llama.cpp] a tool-result continuation requires a trailing tool result');
      }
    }
    const userMsg: ChatMessage = { role: 'user', content: sentPrompt };
    if (attachments.length > 0) {
      if (this.deps.visionEnabled) userMsg.attachments = [...attachments];
      else
        log.debug(
          `[llama-cpp] dropping ${attachments.length} image attachment(s) — engine has no vision projector loaded`,
        );
    }
    // Mark where the current turn starts so mid-loop compaction can
    // tell "compact this" (everything before) from "preserve verbatim"
    // (this turn's user msg + tool loop). Index captured BEFORE the
    // push so `currentTurnStartIdx` points at the user message itself.
    this.currentTurnStartIdx = this.messages.length;
    this.turnStepFold = null;
    this.turnPolicy = new LocalTurnPolicy(
      turnCheckpoint(opts?.queue?.signal, () => budget.expired(), turnTimeoutError),
    );
    this.turnPolicy.checkpoint();
    // Reset captured reasoning at the top of each turn — manager
    // reads `getLastTurnReasoning()` after this resolves.
    this.lastTurnReasoning = '';
    if (!continueFromToolResult) this.pushMessage(userMsg);

    // Reset captures — each sendAndWait surfaces only its own externals.
    this.capturedCalls = [];
    const bridgeTools = this.deps.bridges.isEmpty()
      ? []
      : toChatCompletionsTools(this.deps.bridges);
    const externalAsChatCompletions: ChatCompletionTool[] = (this.deps.externalTools ?? []).map(
      (t) => ({
        type: 'function' as const,
        function: {
          name: t.name,
          description: t.description ?? '',
          parameters: normalizeJsonSchemaForLlamaCpp(t.parameters),
        },
      }),
    );
    const tools =
      bridgeTools.length + externalAsChatCompletions.length > 0
        ? [...bridgeTools, ...externalAsChatCompletions]
        : undefined;
    // Schemas are templated into the prompt by llama-server, so their JSON
    // size is prompt tokens. Pairs with the system prompt's section sizes for
    // full accounting.
    this.toolSurface = toolSurfaceSize(tools ?? []);
    if (tools) {
      log.debug(
        `wire tools=${tools.length} schemaChars=${tools.reduce((n, t) => n + JSON.stringify(t).length, 0)}`,
      );
    }
    const collectKnownToolNames = (): Set<string> => {
      const known = new Set<string>();
      if (!this.deps.bridges.isEmpty()) {
        for (const t of this.deps.bridges.getOpenAITools()) known.add(t.name);
      }
      for (const name of this.externalToolNames) known.add(name);
      return known;
    };
    // Tool-name → declared input schema, for repairing salvaged calls
    // whose structural arguments the markup formats flattened into
    // strings. See tool-arg-schema-coercion.ts.
    const toolArgSchemas = new Map<string, Record<string, unknown>>();
    for (const t of tools ?? []) {
      const schema = t.function.parameters as Record<string, unknown> | undefined;
      if (t.function.name && schema) toolArgSchemas.set(t.function.name, schema);
    }
    // Surgical edit tools on the roster ⇒ deliverable is a modify of an
    // existing file; a repeated source-write failure steers toward a
    // targeted patch rather than "re-emit the whole file." Same as MLX.
    const knownToolNamesForFailures = collectKnownToolNames();
    const surgicalEditsAvailableForFailures =
      knownToolNamesForFailures.has('replace_in_file') ||
      knownToolNamesForFailures.has('insert_at_marker') ||
      knownToolNamesForFailures.has('replace_lines') ||
      knownToolNamesForFailures.has('append_to_file');
    // Delegation tools on the roster → repeated edit failures can hand the
    // file to a more capable model instead of thrashing to a plain abort.
    const delegationAvailableForFailures = [...knownToolNamesForFailures].some((n) =>
      n.startsWith('delegate_'),
    );
    // Per-tool consecutive-failure tracker. See ToolFailureTracker for
    // the threshold rationale; same logic the MLX provider uses.
    const writerFlagsForFailures = {
      artifactWriterAvailable: knownToolNamesForFailures.has('write_artifact'),
      workspaceWriterAvailable: knownToolNamesForFailures.has('write_file'),
      listerAvailable:
        knownToolNamesForFailures.has('list_artifacts') ||
        knownToolNamesForFailures.has('list_dir'),
    };
    const failureTracker = new ToolFailureTracker({
      surgicalEditsAvailable: surgicalEditsAvailableForFailures,
      delegationAvailable: delegationAvailableForFailures,
      ...writerFlagsForFailures,
    });
    // Per-turn same-(name, args) repeat tracker. Catches the
    // narrative-spinning loop. See ToolRepeatTracker docstring.
    const repeatTracker = new ToolRepeatTracker();
    const deliverableReadPaceTracker = DeliverableReadPaceTracker.forTurn({
      text: prompt,
      intent: opts?.fileTurnIntent,
      knownTools: knownToolNamesForFailures,
      step: this.deps.activeCraftbookStep,
    });
    const deliverableReadySteer = DeliverableReadySteer.forStep(this.deps.activeCraftbookStep);
    // Per-turn ask_user_question dedup + post-question prose-fold
    // signal. See the matching block in MlxSession for the rationale.
    let askedQuestionThisTurn = false;
    // Per-turn project-macro guard. See MlxSession for the wild-caught
    // scenario — local cold-start models brainstorming variations of
    // start_project in one response and producing N duplicate projects.
    let startedProjectOrJobThisTurn: { tool: string; firstResult: string } | null = null;
    let fullText = '';
    let lastUsage: {
      prompt_tokens: number;
      completion_tokens: number;
      /** From llama-server's `timings.predicted_per_second` — decode rate. */
      predicted_per_second?: number;
      /** From llama-server's `timings.prompt_per_second` — prefill rate. */
      prompt_per_second?: number;
      /** From llama-server's `timings.cache_n` — prompt tokens reused. */
      cache_n?: number;
    } | null = null;
    // TTFT stopwatch — null until the first content delta arrives for
    // this whole turn (across every tool-loop iteration). Non-null on
    // subsequent iterations means we've already seen the first token
    // so the "prefill" phase doesn't re-fire on each tool loop.
    let firstTokenAt: number | null = null;
    // Throttle for the live `generating` phase carrying llama-server's
    // running `timings` counters. Turn-scoped so a tool loop's second
    // iteration doesn't restart the cadence.
    let lastGeneratingPhaseAt = 0;
    // Register with the provider so supervisor-side phase events
    // (model load progress) fan out to this session while it's in-
    // flight. Deregister in the finally block below.
    this.deps.provider._registerActiveSession(this);

    // Auto-continuation state for truncated immediate-writes — see the
    // matching block in the MLX provider.
    let writeContinuationActive = false;
    let writeContinuations = 0;
    let scenarioRepairMutationSucceeded = false;
    let existingSourceEditMutationSucceeded = false;
    let directFileWorkMutationSucceeded = false;
    let scenarioRepairNoMutationNudges = 0;
    let scenarioRepairReadOnlyCalls = 0;
    const requiredInputReads: RequiredInput[] = [];
    const requiredInputs = turnRequiredInputs(
      this.deps.activeCraftbookStep?.requiredInputs,
      prompt,
      opts?.fileTurnIntent,
    );
    let requiredInputHoldLogged = false;
    // A grounding refusal takes precedence over file-only recovery. Otherwise
    // the next request cannot call the research tool the write guard requires.
    const writeRecovery = new ConstrainedWriteRecovery();
    const fileWrites = new FileWriteOutcomes();
    const prerequisiteRepairReadPaths =
      opts?.fileTurnIntent?.kind === 'repair-file' && opts.fileTurnIntent.readPaths
        ? opts.fileTurnIntent.readPaths.map(normalizeWorkspacePathForCompare)
        : extractPrerequisiteRepairReadPaths(prompt);
    let prerequisiteRepairNoProgressNudges = 0;
    let scenarioRepairFailedMutationCalls = 0;
    let scenarioRepairMissingTargetCalls = 0;
    let scenarioRepairDiagnosticReadRetryPending = false;
    const scenarioRepairReadFilePaths: string[] = [];
    let existingSourceEditNoMutationNudges = 0;
    let existingSourceEditReadOnlyCalls = 0;
    let existingSourceEditFailedMutationCalls = 0;
    let existingSourceEditFailedMutationPath: string | null = null;
    const existingSourceEditReadFilePaths: string[] = [];
    let immediateFileWriteNoMutationNudges = 0;
    let directFileWorkNoMutationNudges = 0;
    let directFileWorkReadOnlyCalls = 0;
    const directFileWorkPrerequisiteReadPaths = extractDirectFileWorkPrerequisiteReadPaths(
      prompt,
      extractDirectFileWorkTargetPath(prompt) ?? this.deps.directFileWorkTargetPath ?? null,
    );
    let directFileWorkPrerequisiteNoProgressNudges = 0;
    let directFileWorkScriptHelperWritten = false;
    let directFileWorkScriptHelperFailure: string | null = null;
    let directFileWorkScriptHelperContent: string | null = null;
    let directFileWorkScriptHelperFailedContent: string | null = null;
    let directFileWorkRejectedWritePath: string | null = null;
    let missingFileCreatePath: string | null = null;
    // One widened resend per send after llama-server discards a whole
    // generation that named a roster tool the narrowed wire surface left out.
    // See `isLlamaServerOutputFormatRejection`.
    let wireSurfaceWidenedAfterRejection = false;
    let widenNextWireSurface = false;
    // Set when the previous request was cut off for overrunning a thinking
    // budget the engine cannot enforce itself; its re-issue runs thinking-off.
    let thinkingOffRetryPending = false;
    // Output cap for the iterations after a payload write was cut at the cap
    // (`capRetryMaxTokens`); null until that happens this send.
    let capRetryCap: number | null = null;
    const directFileWorkReadFilePaths: string[] = [];
    // llama.cpp builds vary in which JSON-Schema constructs their aggregate
    // tool-grammar converter accepts. Recover in stages while MCP/Zod remains
    // the authority at execution: patterns first (only when that changes the
    // request), then a useful structural schema, finally a permissive object.
    let toolGrammarFallback: ToolGrammarFallback = 'none';
    // The GPU lease is acquired per loop iteration and normally released by
    // that iteration's `cleanupTurn`. The loop body is thousands of lines with
    // many `throw` sites (bounded-repair guardrails, deadline checks, grammar
    // fallbacks), and any one of them escaping before `cleanupTurn` is
    // installed used to leak the lease permanently: the arbiter's `activeLease`
    // stayed `'llm'`, and every later acquirer parked forever on a promise only
    // a release could resolve. That wedged the whole daemon — every session,
    // not just this one — with a healthy, idle engine, until gezeld restarted.
    // Holding the release here lets the outer `finally` guarantee it no matter
    // how the loop exits.
    let releaseActiveGpuLease: (() => void) | null = null;
    let releaseActiveEngineRequest: (() => void) | null = null;

    try {
      for (let turn = 0; turn < maxToolRounds; turn++) {
        this.turnPolicy.checkpoint();
        if (budget.expired()) throw turnTimeoutError();
        if (turn > 0) await this.yieldQueueSlot(lease, budget, opts);

        // Check every iteration, including the first. Tool schemas can fill
        // most of a local context window before a single result exists, and
        // the session's exact post-clamp roster is more accurate here than
        // the manager's earlier boundary estimate.
        await this.maybeCompactMidLoop();
        if (tools?.length) await this.makeRoomForToolResults();

        const engineRequestLabel = `${(opts?.queue?.sessionId ?? 'anonymous').slice(0, 8)}#${turn}`;
        if (budget.expired()) throw turnTimeoutError();
        const engineDeadline = createAwakeTimeout(budget.remainingMs());
        const engineDeadlineSignal = engineDeadline.signal;
        const engineWaitSignal = opts?.queue?.signal
          ? AbortSignal.any([opts.queue.signal, engineDeadlineSignal])
          : engineDeadlineSignal;
        let releaseEngineRequest: () => void;
        try {
          releaseEngineRequest = await this.deps.provider.acquireExclusiveEngineRequest(
            engineRequestLabel,
            engineWaitSignal,
            // Same channel the ProviderQueue wait uses: to the user, "parked
            // behind the queue" and "parked behind the engine's only slot"
            // are one state — this turn has not started yet.
            opts?.queue?.onQueueWait,
          );
        } catch (err) {
          if ((err as Error).name === 'AbortError') {
            if (opts?.queue?.signal?.aborted) {
              throw new Error(turnCancelledMessage());
            }
            if (engineDeadlineSignal.aborted) throw turnTimeoutError();
          }
          throw err;
        } finally {
          // The signal only guards the wait for a slot; the turn's own ticker
          // owns the deadline from here.
          engineDeadline.dispose();
        }
        let engineRequestReleased = false;
        const releaseEngineRequestOnce = () => {
          if (engineRequestReleased) return;
          engineRequestReleased = true;
          releaseActiveEngineRequest = null;
          releaseEngineRequest();
        };
        releaseActiveEngineRequest = releaseEngineRequestOnce;
        if (budget.expired()) {
          releaseEngineRequestOnce();
          throw turnTimeoutError();
        }

        const releaseGpuLease = await this.deps.acquireGpuLease?.();
        let gpuLeaseReleased = false;
        const releaseGpuLeaseOnce = () => {
          if (gpuLeaseReleased) return;
          gpuLeaseReleased = true;
          releaseActiveGpuLease = null;
          releaseGpuLease?.();
        };
        releaseActiveGpuLease = releaseGpuLeaseOnce;
        let baseUrl: string;
        try {
          baseUrl = await this.deps.resolveBaseUrl();
        } catch (err) {
          releaseGpuLeaseOnce();
          releaseEngineRequestOnce();
          throw err;
        }
        // A standalone turn's seed carries the whole state: earlier turns
        // stay in the transcript but not in the request.
        const transcript = opts?.standalone
          ? standaloneTurnMessages(this.messages, this.currentTurnStartIdx)
          : this.messages;
        let wireMessages: ChatMessage[] = this.flattenToolMessagesForStrictAlternation
          ? flattenToolMessagesForStrictAlternation(transcript)
          : transcript;
        if (this.mergeSystemMessages) {
          wireMessages = mergeSystemMessagesIntoFirst(wireMessages);
        }
        const body: Record<string, unknown> = {
          model: this.deps.model,
          messages: wireMessages,
          stream: true,
          // ds4-server emits per-turn usage only when asked; llama-server
          // surfaces its own custom timings the session already parses.
          ...(this.deps.includeUsageInStream ? { stream_options: { include_usage: true } } : {}),
          // Ask llama-server for its per-request `timings` block, which carries
          // `predicted_per_second` (decode rate), `prompt_per_second` (prefill
          // rate) and `cache_n` (prompt tokens served from cache). Without it
          // the stream's `usage` has token COUNTS only, so throughput was
          // reachable solely by scraping stdout — which meant the product had
          // no decode rate to show at all. Unknown request fields are ignored
          // by servers that predate the option, so this is safe to always send.
          ...(this.wire.requestTimings ? { timings_per_token: true } : {}),
        };
        // Per-model tuning. Writes temperature/top_p/top_k/min_p plus
        // DRY/XTC, grammar / json_schema, tool_choice, and
        // chat_template_kwargs.enable_thinking onto the OpenAI-compat
        // request body. Catalog tuning blocks live on each chat-model
        // identity; gezel frontmatter `tuning` overrides apply on top.
        if (this.deps.tuning) {
          applyTuning(body, this.deps.tuning, this.wire.tuningMap);
        }
        this.keepReplayedReasoning(body);
        if (this.structuredOutputUnsupported) {
          // A raw GBNF `grammar` still works on these models; only the
          // template-built grammars behind these two fields fail.
          delete body.json_schema;
          delete body.response_format;
        }
        applySessionReasoningEffort(
          body,
          this.deps.reasoningEffortRequestShape,
          this.deps.reasoningEffort,
        );
        // Before the override below, so an eval's pinned budget still wins and
        // an engine without a native budget enforces the reduced one client-side.
        if (opts?.reducedThinking) {
          const reduced = applyReducedThinkingBudget(body, 'reasoning_budget_tokens');
          if (reduced && turn === 0) {
            log.info(
              `[llama-cpp] reduced thinking budget for this turn model=${this.deps.model ?? 'unknown'} budget=${reduced.from} → ${reduced.to}`,
            );
          }
        } else if (opts?.reducedStepThinking && turn > 0) {
          const reduced = applyReducedThinkingBudget(body, 'reasoning_budget_tokens');
          if (reduced && turn === 1) {
            log.info(
              `[llama-cpp] reduced thinking budget between tool steps model=${this.deps.model ?? 'unknown'} budget=${reduced.from} → ${reduced.to}`,
            );
          }
        }
        const unenforcedThinkingBudget = applyLlamaCppReasoningBudgetOverride(
          body,
          this.deps.disableThinkingRequestShape === 'chat-template',
          this.deps.reasoningBudgetOverride?.(),
        );
        if (thinkingOffRetryPending) {
          disableThinkingForConstrainedTurn(
            body,
            this.deps.disableThinkingRequestShape,
            this.deps.model,
          );
        }
        // Continuation-iteration output cap — see SendAndWaitOpts.
        // Iteration 0 keeps the catalog cap so a tool call is never cut
        // off before it starts; wrap-up iterations get the tight cap.
        if (turn > 0 && opts?.continuationMaxTokens && opts.continuationMaxTokens > 0) {
          const current =
            typeof body.max_tokens === 'number' ? body.max_tokens : Number.POSITIVE_INFINITY;
          body.max_tokens = Math.min(current, opts.continuationMaxTokens);
        }
        if (
          capRetryCap !== null &&
          typeof body.max_tokens === 'number' &&
          body.max_tokens < capRetryCap
        ) {
          log.info(
            `[llama-cpp] cap-truncation retry: max_tokens ${body.max_tokens} -> ${capRetryCap}`,
          );
          body.max_tokens = capRetryCap;
        }
        const fileTurnPlan =
          writeRecovery.active || !fileTurnModes
            ? { kind: 'ordinary' as const }
            : planFileTurn(prompt, tools, opts?.fileTurnIntent);
        const unreadInputs = unreadRequiredInputs(requiredInputs, requiredInputReads);
        const immediateFileWriteTurn =
          fileTurnPlan.kind === 'create-file' && unreadInputs.length === 0;
        if (
          fileTurnPlan.kind === 'create-file' &&
          unreadInputs.length > 0 &&
          !requiredInputHoldLogged
        ) {
          requiredInputHoldLogged = true;
          log.info(
            `[llama-cpp] turn ${turn} immediate-write held: input(s) unread (${unreadInputs.map((i) => i.path).join(', ')})`,
          );
        }
        const immediateFileWriteTarget = immediateFileWriteTurn
          ? (opts?.fileTurnIntent?.path ?? extractDirectFileWorkTargetPath(prompt))
          : null;
        const inferredDirectFileWorkTarget =
          extractDirectFileWorkTargetPath(prompt) ?? this.deps.directFileWorkTargetPath ?? null;
        // Derived-data repairs must keep the helper-write → execute loop
        // intact. Generic scenario/source repair mode treats the checked
        // output as an ordinary existing file and may end the turn after a
        // helper script mutation, before that helper is executed. Prefer the
        // scripted direct-file state machine whenever its tools are present.
        const scriptedDataFileWorkTurn =
          fileTurnModes &&
          !writeRecovery.active &&
          !immediateFileWriteTurn &&
          shouldPreferScriptedDataFileWork(prompt, inferredDirectFileWorkTarget) &&
          hasWriteFileTool(tools) &&
          (tools?.some((tool) => chatCompletionToolName(tool) === 'run_nodejs_script') ?? false);
        const scenarioFileRepairTurn =
          !scriptedDataFileWorkTurn && fileTurnPlan.kind === 'repair-file';
        const existingSourceEditTurn =
          fileTurnModes &&
          !writeRecovery.active &&
          !scriptedDataFileWorkTurn &&
          fileTurnPlan.kind === 'ordinary' &&
          isExistingSourceEditTurn(prompt, tools);
        // Stage-1 gate-escalation turns: marker-gated, so immediate-write
        // can't co-fire (stage-1 text carries no trigger phrase), but the
        // explicit guards document the intended precedence — every existing
        // mode wins; this mode fills the previously-inert gap.
        const gateSurgicalEditTurn =
          fileTurnModes &&
          !writeRecovery.active &&
          !immediateFileWriteTurn &&
          !scenarioFileRepairTurn &&
          !existingSourceEditTurn &&
          isGateSurgicalEditTurn(prompt, tools);
        const directFileWorkTurn =
          fileTurnModes &&
          !writeRecovery.active &&
          !immediateFileWriteTurn &&
          !scenarioFileRepairTurn &&
          !existingSourceEditTurn &&
          !gateSurgicalEditTurn &&
          (scriptedDataFileWorkTurn || this.deps.forceDirectFileWork === true
            ? hasDirectFileWorkToolSurface(tools)
            : isDirectFileWorkTurn(prompt, tools));
        const directFileWorkTarget = directFileWorkTurn
          ? this.deps.forceDirectFileWork && this.deps.directFileWorkTargetPath
            ? this.deps.directFileWorkTargetPath
            : inferredDirectFileWorkTarget
          : null;
        const directFileWorkScriptHelperMode =
          directFileWorkTurn &&
          shouldPreferScriptedDataFileWork(prompt, directFileWorkTarget) &&
          hasWriteFileTool(tools) &&
          (tools?.some((tool) => chatCompletionToolName(tool) === 'run_nodejs_script') ?? false) &&
          (directFileWorkReadOnlyCalls > 0 ||
            shouldStartScriptedDataFileWork(prompt, directFileWorkTarget));
        const sourceFileScenarioRepairTurn =
          scenarioFileRepairTurn && isSourceFileScenarioRepairPrompt(prompt, opts?.fileTurnIntent);
        const crossFileCompilerRepairTurn =
          sourceFileScenarioRepairTurn &&
          /(?:cannot find name|does not exist on type|is not assignable to type)/i.test(prompt);
        const crossFileCompilerDependencyReadPending =
          crossFileCompilerRepairTurn && scenarioRepairReadOnlyCalls === 1;
        const remainingPrerequisiteReadPaths = scenarioFileRepairTurn
          ? remainingPrerequisiteRepairReadPaths(
              prerequisiteRepairReadPaths,
              scenarioRepairReadFilePaths,
            )
          : [];
        const prerequisiteRepairReadsPending = remainingPrerequisiteReadPaths.length > 0;
        const remainingDirectFileWorkPrerequisiteReadPaths =
          directFileWorkTurn && !directFileWorkScriptHelperMode
            ? remainingPrerequisiteRepairReadPaths(
                directFileWorkPrerequisiteReadPaths,
                directFileWorkReadFilePaths,
              )
            : [];
        const directFileWorkPrerequisiteReadsPending =
          remainingDirectFileWorkPrerequisiteReadPaths.length > 0;
        if (
          prerequisiteRepairReadsPending &&
          scenarioRepairReadOnlyCalls >
            prerequisiteRepairReadPaths.length + PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT
        ) {
          throw new Error(
            `[llama-cpp] prerequisite source-read repair exceeded its bounded read allowance before reading: ${remainingPrerequisiteReadPaths.join(', ')}`,
          );
        }
        if (
          directFileWorkPrerequisiteReadsPending &&
          directFileWorkReadOnlyCalls >
            directFileWorkPrerequisiteReadPaths.length + PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT
        ) {
          throw new Error(
            `[llama-cpp] direct file-work prerequisite reads exceeded their bounded allowance before reading: ${remainingDirectFileWorkPrerequisiteReadPaths.join(', ')}`,
          );
        }
        const explicitFullRewriteScenarioRepairTurn =
          scenarioFileRepairTurn &&
          !prerequisiteRepairReadsPending &&
          (opts?.fileTurnIntent?.kind === 'repair-file' && opts.fileTurnIntent.strategy
            ? opts.fileTurnIntent.strategy === 'rewrite'
            : hasExplicitFullFileRewriteWording(prompt));
        const fullRewriteScenarioRepairTurn =
          sourceFileScenarioRepairTurn && explicitFullRewriteScenarioRepairTurn;
        // A confirmed-missing target flips to the rewrite surface on the FIRST
        // sighting, not the second: the patch surface cannot create a file, so
        // a second read of a path that is not there teaches nothing the first
        // did not. See `isMissingRepairTargetOutput`.
        const sourceRewriteFallback =
          sourceFileScenarioRepairTurn &&
          !fullRewriteScenarioRepairTurn &&
          (scenarioRepairNoMutationNudges >= 2 ||
            scenarioRepairFailedMutationCalls >= 2 ||
            scenarioRepairMissingTargetCalls >= 1);
        const existingSourceRewriteFallback =
          existingSourceEditTurn &&
          (existingSourceEditNoMutationNudges >= 2 || existingSourceEditFailedMutationCalls >= 2);
        // Pin an evidence-grounded post-read repair when sniff feedback names
        // the bounded mutation target explicitly. Other scenario repairs may
        // legitimately fix a dependency rather than the checked entry point,
        // so they retain the older pin only for whole-file rewrite fallbacks.
        const postReadMutationTarget =
          opts?.fileTurnIntent?.kind === 'repair-file'
            ? (opts.fileTurnIntent.mutationPath ?? null)
            : scenarioRepairPostReadMutationTargetPath(prompt);
        const scenarioRepairWriteTarget =
          scenarioFileRepairTurn && postReadMutationTarget
            ? postReadMutationTarget
            : scenarioFileRepairTurn &&
                (explicitFullRewriteScenarioRepairTurn || sourceRewriteFallback)
              ? (scenarioRepairTargetPath(prompt, opts?.fileTurnIntent) ??
                scenarioRepairReadFilePaths.at(-1) ??
                null)
              : null;
        // Never demand a refresh read of a target we already know is absent:
        // this branch pins a read_file-ONLY surface and orders the model to
        // emit exactly that call, so on a missing path it re-enters the same
        // dead end with fewer tools than before.
        const sourceRewriteRefreshReadPending =
          sourceRewriteFallback &&
          scenarioRepairMissingTargetCalls === 0 &&
          missingFileCreatePath === null &&
          scenarioRepairWriteTarget !== null &&
          !scenarioRepairReadFilePaths.some(
            (path) =>
              normalizeWorkspacePathForCompare(path) ===
              normalizeWorkspacePathForCompare(scenarioRepairWriteTarget),
          );
        const existingSourceEditWriteTarget = existingSourceEditTurn
          ? (extractSingleFileSourceRepairTargetPath(prompt) ??
            existingSourceEditFailedMutationPath ??
            existingSourceEditReadFilePaths.at(-1) ??
            null)
          : null;
        const useGemmaRepairToolGrammarFallback =
          isGemmaChannelProfile(this.deps.profile) &&
          (scenarioFileRepairTurn || existingSourceEditTurn || gateSurgicalEditTurn);
        // Gemma's native repair grammar is useful on the first attempt: it
        // keeps thinking available while the model inspects an unfamiliar
        // source file. Once that attempt returns without a mutation, however,
        // repeating the optional-tool shape just reproduces short reasoning-
        // only turns. Escalate the bounded retry to a required tool call while
        // preserving the already narrowed patch/rewrite surface.
        const useGemmaScenarioRepairToolGrammarFallback =
          useGemmaRepairToolGrammarFallback && scenarioRepairNoMutationNudges === 0;
        const useGemmaExistingSourceEditToolGrammarFallback =
          useGemmaRepairToolGrammarFallback && existingSourceEditNoMutationNudges === 0;
        const constrainedToolSignalMode = prerequisiteRepairReadsPending
          ? 'scenario-prerequisite-read'
          : directFileWorkPrerequisiteReadsPending
            ? 'direct-file-work'
            : immediateFileWriteTurn
              ? 'immediate-write'
              : gateSurgicalEditTurn
                ? 'gate-surgical-edit'
                : directFileWorkTurn &&
                    (directFileWorkReadOnlyCalls > 0 ||
                      directFileWorkRejectedWritePath !== null ||
                      directFileWorkScriptHelperMode)
                  ? 'direct-file-work'
                  : existingSourceEditTurn && existingSourceEditReadOnlyCalls > 0
                    ? 'existing-source-edit'
                    : scenarioFileRepairTurn &&
                        (fullRewriteScenarioRepairTurn || scenarioRepairReadOnlyCalls > 0)
                      ? 'scenario-repair'
                      : null;
        const pushImmediateFileWriteNoMutationCorrective = () => {
          immediateFileWriteNoMutationNudges = this.turnPolicy.requireProgressRetry();
          const nudge = buildImmediateFileWriteNoMutationNudge({
            targetPath: immediateFileWriteTarget,
            noMutationNudges: immediateFileWriteNoMutationNudges,
          });
          log.warn(
            `[llama-cpp] immediate-write no-mutation corrective ${immediateFileWriteNoMutationNudges}/${SCENARIO_FILE_REPAIR_NO_MUTATION_LIMIT}`,
          );
          this.pushMessage({ role: 'user', content: nudge });
        };
        const pushDirectFileWorkNoMutationCorrective = () => {
          directFileWorkNoMutationNudges = this.turnPolicy.requireProgressRetry();
          const nudge = directFileWorkScriptHelperFailure
            ? buildDirectFileWorkScriptFailureNudge(
                directFileWorkTarget,
                directFileWorkScriptHelperFailure,
              )
            : buildDirectFileWorkNoMutationNudge(collectKnownToolNames(), {
                targetPath: directFileWorkTarget,
                readOnlyCalls: directFileWorkReadOnlyCalls,
                readFilePaths: directFileWorkReadFilePaths,
                noMutationNudges: directFileWorkNoMutationNudges,
                scriptHelperMode: directFileWorkScriptHelperMode,
                scriptHelperWritten: directFileWorkScriptHelperWritten,
              });
          log.warn(
            `[llama-cpp] direct-file-work no-mutation corrective ${directFileWorkNoMutationNudges}/${SCENARIO_FILE_REPAIR_NO_MUTATION_LIMIT}`,
          );
          this.pushMessage({ role: 'user', content: nudge });
        };
        let requestTools = tools;
        // A turn whose whole job is one call (a game reaction's move): the
        // first request offers that tool alone and requires it, terse like
        // every other constrained turn here.
        if (turn === 0 && opts?.requiredTool) {
          const required = requiredToolOnly(tools, opts.requiredTool);
          if (required.length) {
            requestTools = required;
            this.forceToolChoice(body);
            disableThinkingForConstrainedTurn(
              body,
              this.deps.disableThinkingRequestShape,
              this.deps.model,
            );
            log.debug(`[llama-cpp] required-call turn: ${opts.requiredTool} only`);
          }
        }
        if (immediateFileWriteTurn) {
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model rescue:')
          ) {
            userMsg.content += IMMEDIATE_FILE_WRITE_PROMPT_SUFFIX;
          }
          if (
            typeof body.max_tokens !== 'number' ||
            body.max_tokens < IMMEDIATE_FILE_WRITE_MIN_TOKENS
          ) {
            body.max_tokens = IMMEDIATE_FILE_WRITE_MIN_TOKENS;
          }
          body.temperature = 0.2;
          body.top_p = 0.8;
          this.forceToolChoice(body);
          requestTools = writeFileOnlyTools(tools);
          this.shapeFileTurnThinking(body);
          log.debug(
            `[llama-cpp] immediate-write mode: write_file-only surface, ${describeRequestThinking(body)}, max_tokens=${body.max_tokens}`,
          );
        }
        if (directFileWorkTurn) {
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model file-work mode:')
          ) {
            userMsg.content += DIRECT_FILE_WORK_PROMPT_SUFFIX;
          }
          if (
            directFileWorkPrerequisiteReadPaths.length > 0 &&
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model prerequisite-read mode:')
          ) {
            userMsg.content += DIRECT_FILE_WORK_PREREQUISITE_READ_PROMPT_SUFFIX;
          }
          if (directFileWorkReadOnlyCalls > 0 && !directFileWorkPrerequisiteReadsPending) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes('[Local-model write-now mode:')
            ) {
              userMsg.content += DIRECT_FILE_WORK_AFTER_READ_PROMPT_SUFFIX;
            }
          }
          if (
            directFileWorkScriptHelperMode &&
            directFileWorkTarget &&
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model data-transform mode:')
          ) {
            userMsg.content += buildDirectFileWorkScriptHelperPromptSuffix(directFileWorkTarget);
          }
          if (directFileWorkPrerequisiteReadsPending) {
            requestTools = readFileOnlyTools(tools);
            log.debug(
              `[llama-cpp] direct-file-work prerequisite-read surface: read_file only; remaining=${remainingDirectFileWorkPrerequisiteReadPaths.join(',')}`,
            );
          } else if (directFileWorkReadOnlyCalls > 0 || directFileWorkScriptHelperMode) {
            requestTools = directFileWorkAfterReadTools(tools, {
              prompt,
              forceWriteFile: directFileWorkNoMutationNudges > 0,
              preferScriptHelper: directFileWorkScriptHelperMode,
              scriptHelperWritten: directFileWorkScriptHelperWritten,
            });
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] direct-file-work write-now tool surface: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          }
          if (directFileWorkRejectedWritePath) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes('[Local-model rejected-write recovery:')
            ) {
              userMsg.content += buildDirectFileWorkRejectedWriteNudge(
                directFileWorkRejectedWritePath,
              );
            }
            requestTools = writeFileOnlyTools(tools);
            log.debug(
              `[llama-cpp] direct-file-work rejected-write recovery: write_file-only path=${directFileWorkRejectedWritePath}`,
            );
          }
          const currentMax =
            typeof body.max_tokens === 'number' ? body.max_tokens : Number.POSITIVE_INFINITY;
          body.max_tokens = Math.min(
            currentMax,
            directFileWorkReadOnlyCalls > 0
              ? DIRECT_FILE_WORK_AFTER_READ_MAX_TOKENS
              : DIRECT_FILE_WORK_MAX_TOKENS,
          );
          body.temperature = 0.2;
          body.top_p = 0.8;
          this.forceToolChoice(body);
          this.shapeFileTurnThinking(body, directFileWorkPrerequisiteReadsPending);
          log.debug(
            `[llama-cpp] direct-file-work mode: compact file surface, ${describeRequestThinking(body)}, max_tokens=${body.max_tokens}`,
          );
        }
        if (scenarioFileRepairTurn) {
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model repair mode:')
          ) {
            userMsg.content += SCENARIO_FILE_REPAIR_PROMPT_SUFFIX;
          }
          if (
            typeof userMsg.content === 'string' &&
            isDomNullRuntimeRepairPrompt(prompt) &&
            !userMsg.content.includes('[DOM null repair:')
          ) {
            userMsg.content += DOM_NULL_REPAIR_PROMPT_SUFFIX;
          }
          const currentMax =
            typeof body.max_tokens === 'number' ? body.max_tokens : Number.POSITIVE_INFINITY;
          body.max_tokens = Math.min(currentMax, SCENARIO_FILE_REPAIR_MAX_TOKENS);
          body.temperature = 0.2;
          body.top_p = 0.8;
          if (useGemmaScenarioRepairToolGrammarFallback) {
            delete body.tool_choice;
          } else {
            this.forceToolChoice(body);
            this.shapeFileTurnThinking(body);
          }
          log.debug(
            `[llama-cpp] scenario-repair mode: direct file repair surface, ${
              useGemmaScenarioRepairToolGrammarFallback
                ? 'Gemma grammar fallback active'
                : describeRequestThinking(body)
            }, max_tokens=${body.max_tokens}`,
          );
          if (prerequisiteRepairReadsPending) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes('[Local-model provenance-read mode:')
            ) {
              userMsg.content += PREREQUISITE_REPAIR_READ_PROMPT_SUFFIX;
            }
            requestTools = readFileOnlyTools(tools);
            this.forceToolChoice(body);
            disableThinkingForConstrainedTurn(
              body,
              this.deps.disableThinkingRequestShape,
              this.deps.model,
            );
            log.debug(
              `[llama-cpp] scenario-repair prerequisite-read surface: read_file remaining=${remainingPrerequisiteReadPaths.join(',')}`,
            );
          } else if (explicitFullRewriteScenarioRepairTurn) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes(
                sourceFileScenarioRepairTurn
                  ? '[Local-model source rewrite mode:'
                  : '[Local-model full-file rewrite mode:',
              )
            ) {
              userMsg.content += sourceFileScenarioRepairTurn
                ? SCENARIO_SOURCE_FULL_REWRITE_PROMPT_SUFFIX
                : SCENARIO_FULL_REWRITE_PROMPT_SUFFIX;
            }
            requestTools = writeFileOnlyTools(tools);
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] scenario-repair explicit source rewrite tool surface: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          } else if (sourceRewriteRefreshReadPending) {
            if (typeof userMsg.content === 'string') {
              userMsg.content = userMsg.content.replace(
                SCENARIO_SOURCE_REPAIR_PATCH_PROMPT_SUFFIX,
                '',
              );
              if (!userMsg.content.includes('[Local-model source rewrite refresh:')) {
                userMsg.content += `${SCENARIO_SOURCE_REWRITE_REFRESH_PROMPT_SUFFIX} Your entire next output must be one \`read_file({ path: ${JSON.stringify(scenarioRepairWriteTarget)}, raw: true })\` tool call.`;
              }
            }
            requestTools = readFileOnlyTools(tools);
            this.forceToolChoice(body);
            disableThinkingForConstrainedTurn(
              body,
              this.deps.disableThinkingRequestShape,
              this.deps.model,
            );
            log.debug(
              `[llama-cpp] scenario-repair source rewrite refresh-read surface: read_file target=${scenarioRepairWriteTarget}`,
            );
          } else if (sourceRewriteFallback) {
            if (typeof userMsg.content === 'string') {
              userMsg.content = userMsg.content.replace(
                SCENARIO_SOURCE_REPAIR_PATCH_PROMPT_SUFFIX,
                '',
              );
              if (!userMsg.content.includes('[Local-model source rewrite fallback:')) {
                userMsg.content += SCENARIO_SOURCE_REWRITE_FALLBACK_PROMPT_SUFFIX;
              }
            }
            requestTools = writeFileOnlyTools(tools);
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] scenario-repair source rewrite fallback tool surface: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          } else if (sourceFileScenarioRepairTurn) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes('[Local-model source repair mode:')
            ) {
              userMsg.content += SCENARIO_SOURCE_REPAIR_PROMPT_SUFFIX;
            }
            if (
              scenarioRepairReadOnlyCalls > 0 &&
              !scenarioRepairDiagnosticReadRetryPending &&
              !crossFileCompilerDependencyReadPending
            ) {
              if (
                typeof userMsg.content === 'string' &&
                !userMsg.content.includes('[Local-model source patch mode:')
              ) {
                userMsg.content += SCENARIO_SOURCE_REPAIR_PATCH_PROMPT_SUFFIX;
              }
              requestTools = patchOnlyExistingSourceEditTools(tools);
              if (requestTools !== tools) {
                log.debug(
                  `[llama-cpp] scenario-repair source patch-only tool surface: ${
                    requestTools
                      ?.map((tool) => chatCompletionToolName(tool))
                      .filter(Boolean)
                      .join(',') ?? 'none'
                  }`,
                );
              }
            } else {
              if (
                crossFileCompilerDependencyReadPending &&
                typeof userMsg.content === 'string' &&
                !userMsg.content.includes('[Local-model dependency refresh:')
              ) {
                userMsg.content += CROSS_FILE_COMPILER_DEPENDENCY_READ_PROMPT_SUFFIX;
              }
              requestTools = sourceFileScenarioRepairTools(tools);
              if (requestTools !== tools) {
                log.debug(
                  `[llama-cpp] scenario-repair source tool surface: ${
                    requestTools
                      ?.map((tool) => chatCompletionToolName(tool))
                      .filter(Boolean)
                      .join(',') ?? 'none'
                  }`,
                );
              }
            }
          } else if (
            shouldUseScenarioRepairMutationOnlySurface({
              noMutationNudges: scenarioRepairNoMutationNudges,
              readOnlyCalls: scenarioRepairReadOnlyCalls,
              failedMutationCalls: scenarioRepairFailedMutationCalls,
            })
          ) {
            requestTools = mutationOnlyScenarioRepairTools(tools);
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] scenario-repair mutation-only tool surface: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          }
        }
        if (existingSourceEditTurn) {
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model edit mode:')
          ) {
            userMsg.content += EXISTING_SOURCE_EDIT_PROMPT_SUFFIX;
          }
          if (existingSourceRewriteFallback) {
            if (typeof userMsg.content === 'string') {
              userMsg.content = userMsg.content.replace(
                EXISTING_SOURCE_EDIT_PATCH_PROMPT_SUFFIX,
                '',
              );
              if (!userMsg.content.includes('[Local-model source rewrite fallback:')) {
                userMsg.content += SCENARIO_SOURCE_REWRITE_FALLBACK_PROMPT_SUFFIX;
              }
            }
            requestTools = writeFileOnlyTools(tools);
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] existing-source-edit rewrite fallback tool surface: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          } else if (existingSourceEditReadOnlyCalls > 0) {
            if (
              typeof userMsg.content === 'string' &&
              !userMsg.content.includes('[Local-model patch mode:')
            ) {
              userMsg.content += EXISTING_SOURCE_EDIT_PATCH_PROMPT_SUFFIX;
            }
            requestTools = patchOnlyExistingSourceEditTools(tools);
            if (requestTools !== tools) {
              log.debug(
                `[llama-cpp] existing-source-edit patch-only tool surface after read: ${
                  requestTools
                    ?.map((tool) => chatCompletionToolName(tool))
                    .filter(Boolean)
                    .join(',') ?? 'none'
                }`,
              );
            }
          }
          const currentMax =
            typeof body.max_tokens === 'number' ? body.max_tokens : Number.POSITIVE_INFINITY;
          body.max_tokens = Math.min(currentMax, EXISTING_SOURCE_EDIT_MAX_TOKENS);
          body.temperature = 0.2;
          body.top_p = 0.8;
          if (useGemmaExistingSourceEditToolGrammarFallback) {
            delete body.tool_choice;
          } else {
            this.forceToolChoice(body);
            this.shapeFileTurnThinking(body);
          }
          log.debug(
            `[llama-cpp] existing-source-edit mode: direct edit surface, ${
              useGemmaExistingSourceEditToolGrammarFallback
                ? 'Gemma grammar fallback active'
                : describeRequestThinking(body)
            }, max_tokens=${body.max_tokens}`,
          );
        }
        if (gateSurgicalEditTurn) {
          // First-move mode: no read precondition — the failing content is
          // in-context from the attempt the gate just rejected, and the
          // whitespace-flexible edit matcher tolerates sloppy `find`
          // reproduction. A missed patch falls through to the gate's
          // re-reject and the ladder's stage 2 (immediate-write rewrite) —
          // no corrective machinery of its own.
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model gate patch mode:')
          ) {
            userMsg.content += GATE_SURGICAL_EDIT_PROMPT_SUFFIX;
          }
          requestTools = patchOnlyExistingSourceEditTools(tools);
          const currentMax =
            typeof body.max_tokens === 'number' ? body.max_tokens : Number.POSITIVE_INFINITY;
          body.max_tokens = Math.min(currentMax, GATE_SURGICAL_EDIT_MAX_TOKENS);
          body.temperature = 0.2;
          body.top_p = 0.8;
          if (useGemmaRepairToolGrammarFallback) {
            delete body.tool_choice;
          } else {
            this.forceToolChoice(body);
            this.shapeFileTurnThinking(body);
          }
          log.debug(
            `[llama-cpp] gate-surgical-edit mode: patch-only surface ${
              requestTools
                ?.map((tool) => chatCompletionToolName(tool))
                .filter(Boolean)
                .join(',') ?? 'none'
            }, ${
              useGemmaRepairToolGrammarFallback
                ? 'Gemma grammar fallback active'
                : describeRequestThinking(body)
            }, max_tokens=${body.max_tokens}`,
          );
        }
        if (writeRecovery.lookupPending) {
          requestTools = tools?.filter(
            (tool) => chatCompletionToolName(tool) === writeRecovery.lookupPending,
          );
          this.forceToolChoice(body);
          disableThinkingForConstrainedTurn(
            body,
            this.deps.disableThinkingRequestShape,
            this.deps.model,
          );
          log.debug(
            `[llama-cpp] grounding recovery: research-only surface=${writeRecovery.lookupPending}`,
          );
        }
        if (missingFileCreatePath && !writeRecovery.active) {
          if (
            typeof userMsg.content === 'string' &&
            !userMsg.content.includes('[Local-model missing-file recovery:')
          ) {
            userMsg.content += buildMissingFileCreateNudge(missingFileCreatePath);
          }
          requestTools = writeFileOnlyTools(tools);
          this.forceToolChoice(body);
          this.shapeFileTurnThinking(body);
          log.debug(
            `[llama-cpp] missing-file recovery: write_file-only path=${missingFileCreatePath}`,
          );
        }
        if (
          requestTools &&
          requestTools.length > 0 &&
          (immediateFileWriteTurn ||
            directFileWorkTurn ||
            scenarioFileRepairTurn ||
            existingSourceEditTurn ||
            gateSurgicalEditTurn)
        ) {
          const constrainedWriteFileTarget: string | null =
            missingFileCreatePath ??
            immediateFileWriteTarget ??
            directFileWorkRejectedWritePath ??
            scenarioRepairWriteTarget ??
            existingSourceEditWriteTarget ??
            (directFileWorkScriptHelperMode && !directFileWorkScriptHelperWritten
              ? DIRECT_FILE_WORK_SCRIPT_HELPER_PATH
              : directFileWorkTurn && shouldAllowScriptedDirectFileWork(prompt)
                ? null
                : directFileWorkTarget);
          const constrainedRunNodeScriptTarget =
            directFileWorkScriptHelperMode && directFileWorkScriptHelperWritten
              ? DIRECT_FILE_WORK_SCRIPT_HELPER_PATH
              : null;
          requestTools = compactToolsForConstrainedLocalTurn(requestTools, {
            writeFileTargetPath: constrainedWriteFileTarget,
            fileMutationTargetPath:
              scenarioRepairWriteTarget ?? existingSourceEditWriteTarget ?? directFileWorkTarget,
            runNodeScriptTargetPath: constrainedRunNodeScriptTarget,
            readFileTargetPaths: prerequisiteRepairReadsPending
              ? remainingPrerequisiteReadPaths
              : directFileWorkPrerequisiteReadsPending
                ? remainingDirectFileWorkPrerequisiteReadPaths
                : sourceRewriteRefreshReadPending && scenarioRepairWriteTarget
                  ? [scenarioRepairWriteTarget]
                  : null,
          });
        }
        if (widenNextWireSurface) {
          widenNextWireSurface = false;
          const widened = widenWireToolSurface(requestTools, tools);
          if (widened) {
            requestTools = widened;
            log.debug(
              `[llama-cpp] engine-rejection resend wire surface: ${widened
                .map((tool) => chatCompletionToolName(tool))
                .join(',')}`,
            );
          }
        }
        if (requestTools && requestTools.length > 0) body.tools = requestTools;
        // What the estimate counts for exactly this request, so the engine's
        // own token count can be set beside it. A narrowed tool surface is a
        // different prompt from the one the estimate describes: skip those.
        const requestPromptChars = requestTools === tools ? this.estimatePromptChars() : null;
        // Write-continuation: surface append_to_file so the model can
        // finish a truncated file by appending its tail (base surface is
        // write_file-only). Only active after an immediate-write truncation.
        if (writeContinuationActive && Array.isArray(body.tools)) {
          if (!body.tools.some((t) => chatCompletionToolName(t) === 'append_to_file')) {
            body.tools = [...body.tools, APPEND_TO_FILE_CONTINUATION_TOOL];
          }
        }
        // Start at whatever this engine build has already proven it needs
        // for a payload this size, rather than re-deriving it through two
        // rejected round-trips on every single turn.
        if (toolGrammarFallback === 'none' && Array.isArray(body.tools)) {
          toolGrammarFallback = this.deps.provider.toolGrammarFloorFor(body.tools.length);
        }
        if (toolGrammarFallback !== 'none' && Array.isArray(body.tools)) {
          body.tools = applyToolGrammarFallback(
            body.tools as ChatCompletionTool[],
            toolGrammarFallback,
          );
        }
        // llama-server accepts the named-object form only since v1.1.0, and
        // the other engines this session drives may not, so keep `required`
        // as a string; the compact one-tool surface already determines which
        // function can be called.
        // Cache reuse extras come from the engine's cache adapter (Phase
        // 1+). Without an adapter (no controller wired, e.g. in tests),
        // fall back to the unconditional `cache_prompt: true` we shipped
        // in Phase 0 so the no-controller path keeps benefiting from
        // llama-server's slot reuse without explicit slot pinning.
        // `prepareForSend` is async so disk-restore (Phase 1.2/1.3) can
        // run before the slot is pinned in the request body — without
        // it the slot would be empty on first restore-and-go scenarios.
        const adapter = this.deps.provider.getCacheAdapter();
        const sessionId = opts?.queue?.sessionId;
        if (adapter && sessionId) {
          await adapter.prepareForSend(
            sessionId,
            this.deps.systemMessage,
            this.deps.systemPromptLayers,
          );
          Object.assign(body, adapter.buildRequestExtras(sessionId));
        } else if (adapter?.pinInMemory && opts?.cacheKey) {
          Object.assign(body, await adapter.pinInMemory(opts.cacheKey));
        } else if (this.wire.promptCacheDefault) {
          body.cache_prompt = true;
        }

        const ctrl = new AbortController();
        // `abortKind` distinguishes the abort cause so the error
        // message can reflect what actually happened — idle vs hard
        // wallclock vs external user-cancel. Mirrors Ollama's same-
        // named field; see Ollama for the full design notes.
        //
        // `'post-reasoning-silent'` covers the case where the engine
        // emits `reasoning-budget: deactivated (natural end)` and then
        // produces zero further visible tokens. The default 5-min
        // `streamingIdleMs` watchdog catches this too, but slowly;
        // the post-reasoning detector aborts in ~30s for a faster
        // recovery loop. See the watchdog setup further below.
        let abortKind:
          | 'idle'
          | 'hard'
          | 'external'
          | 'post-reasoning-silent'
          | 'post-reasoning-runaway'
          | null = null;
        let idlePhase: 'pre-first-byte' | 'streaming' = 'pre-first-byte';
        const externalSignal = opts?.queue?.signal;
        const onExternalAbort = () => {
          abortKind = 'external';
          ctrl.abort();
        };
        if (externalSignal) {
          if (externalSignal.aborted) onExternalAbort();
          else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
        // Deadline poll rather than a single armed timer: a `setTimeout` armed
        // before a suspension fires the instant the host resumes, killing a
        // turn that never got its budget. Polling re-reads the awake budget,
        // so a nap defers the abort; drift stays bounded by the 2 s interval.
        const hardTimer = setInterval(() => {
          if (!budget.expired()) return;
          abortKind = 'hard';
          ctrl.abort();
          clearInterval(hardTimer);
        }, 2_000);
        // Idle-stream watchdog. Without this, a wedged llama-server
        // (model stalled mid-generation, KV-cache eviction, GPU
        // pressure, or — the case in one captured transcript — a 500 from a
        // truncated tool-call JSON that left the runtime's
        // `await sendAndWait` pending) would keep the engine pill at
        // "Preparing" indefinitely with no `done` event. Reset on
        // every chunk via `resetIdle()` below.
        //
        // "Is the wire alive" and "which budget applies" are DIFFERENT
        // questions, and conflating them false-kills long prefills.
        // llama-server emits framing pulses before it has decoded
        // anything; those prove the server hasn't wedged (so they must
        // rearm the timer) but they do NOT mean generation started. The
        // budget therefore keys off `generationStarted` — set only when a
        // content / reasoning / tool-call delta actually arrives — so a
        // still-prefilling turn keeps the generous `preFirstByteIdleMs`
        // (600s, explicitly sized for KV-cold prefill) instead of the
        // between-tokens `streamingIdleMs`. The old code flipped to the
        // streaming budget on the first pulse of any kind, which is only
        // safe while streaming is the more generous of the two — false
        // whenever an operator or the eval harness tightens it
        // (`GEZEL_LLAMA_CPP_STREAMING_IDLE_MS=120000` in evals/src/spawn.ts).
        // Wild-caught in the 2026-07-25 craftbook matrix: 57 aborts across
        // 13 trials, every one reporting "0 chars in 120s", every one on a
        // long repair-loop prompt, and all 13 trials lost.
        // The tight streaming budget earns its keep ONLY when there is
        // buffered visible content to salvage: the idle abort commits that
        // buffer as the assistant turn (see the `turnContent.length > 0`
        // salvage branch), which is why the eval harness tightens it — to
        // fire before its own retry-loop kills the trial. A turn that has
        // streamed only PRIVATE REASONING has nothing to commit, so an
        // early abort is pure loss: it destroys a turn the model was still
        // working on. Such a turn is budgeted like prefill — "the model has
        // produced nothing usable yet" is one concept, whether it is still
        // reading the prompt or still thinking. The hard per-turn timeout
        // remains the backstop for a genuinely wedged engine.
        //
        // Measured: 3 books that failed 0/3 with 15 idle aborts under the
        // 120s streaming budget passed 3/3 with zero aborts at 300s; every
        // one of those aborts had `received 0 chars` — reasoning-only turns.
        const { streamingIdleMs, preFirstByteIdleMs } = this.deps;
        let generationStarted = false;
        let sawVisibleContent = false;
        let idleTimer = setTimeout(() => {
          abortKind = 'idle';
          ctrl.abort();
        }, preFirstByteIdleMs);
        let firstByteAt: number | null = null;
        let lastChunkAt: number | null = null;
        // Post-reasoning silent-stall watchdog. Armed by the provider's
        // stdout pipeline when llama-server emits `reasoning-budget:
        // deactivated (natural end)`. If no visible content chunk
        // arrives within 30s of arming, fires `ctrl.abort()` with a
        // distinct `abortKind` so the error message + recovery path
        // can react specifically to "model finished thinking but
        // produced no output." Cleared when a content chunk arrives
        // (sets `postReasoningArmed = false` in the chunk handler) and
        // in `cleanupTurn`. Wild-caught squisq-review.
        const POST_REASONING_WATCHDOG_MS = this.deps.postReasoningWatchdogMs;
        // Absolute ceiling on a continuous *reasoning-only* streak after
        // the model has already signalled it finished thinking. A model
        // that keeps emitting `reasoning_content` is alive (not wedged),
        // so each reasoning chunk refreshes the 30s idle budget below —
        // but a model that ruminates past this ceiling without ever
        // producing visible content or a tool call is genuinely stuck.
        // Abort then, with an accurate `post-reasoning-runaway` message,
        // instead of either false-killing a live engine at 30s or
        // waiting out the 5-min streaming-idle. Wild-caught:
        // gemma4-12b ended thinking early, streamed 994 reasoning tokens
        // on `reasoning_content` (invisible to content/tool path), and
        // the 30s watchdog killed a turn that was still generating.
        const POST_REASONING_REASONING_CAP_MS = 120_000;
        let postReasoningTimer: NodeJS.Timeout | null = null;
        // Once reasoning ends, stay armed for the rest of the turn —
        // re-armed on every chunk so "model emitted one token then
        // went silent" is caught at 30s instead of waiting for the
        // 5-min streaming-idle. Wild-caught petshop
        // validation matrix: reasoning ended, 1 chunk arrived
        // (canceled the one-shot version of this watchdog), then 5
        // min of silence. With re-arming, the watchdog fires 30s
        // after the LAST chunk instead.
        let postReasoningActive = false;
        // When the current post-reasoning window opened, or was last
        // reset by a real content / tool-call delta. The reasoning-only
        // streak is measured from here against the cap above, so a
        // healthy think→act→think pattern isn't penalised by an earlier
        // reasoning stretch.
        let postReasoningWindowStartedAt = 0;
        // Chars of private reasoning streamed AFTER the model signalled
        // it was done thinking. Surfaced in the stall diagnostics so the
        // failure reads "ruminated N chars off-channel" rather than the
        // old misleading "0 chars / context full" guess.
        let postReasoningReasoningChars = 0;
        // Last KV-cache size (tokens) the liveness probe observed per engine
        // slot for the current 30s window. The engine grows a slot's cache by
        // one token per decode step, so a rising count means it's actively
        // generating.
        let lastDecodeProgress: Map<unknown, number> | null = null;
        // KV-cache liveness probe. `peg-gemma4` (and any format that parses
        // the model's NATIVE tool-call tokens server-side) BUFFERS a tool
        // call instead of streaming its arguments — llama-server emits no
        // SSE delta of any kind until the whole call parses, so a large
        // `write_file` is indistinguishable from a wedged engine to a
        // delta-based watchdog. Wild-caught: gemma4-12b decoded
        // 999 tokens of a buffered write_file with zero deltas and the 30s
        // watchdog killed it mid-generation. Before declaring a silent
        // stall, ask the engine whether its KV cache is still growing; if
        // it is, the model is alive and mid-tool-call — re-arm instead of
        // aborting. Best-effort: a null probe (no /slots, parse failure)
        // falls through to the original abort so a real wedge never hangs.
        //
        // Slots are compared one by one, and only this turn's own when the
        // request named it: the largest of them can be an idle conversation
        // that hides this turn's growth.
        const probeEngineDecodeProgress = async (): Promise<Map<unknown, number> | null> => {
          try {
            const r = await this.deps.fetchImpl(`${baseUrl}/slots`, {
              headers: { Accept: 'application/json' },
            });
            if (!r.ok) return null;
            const slots: unknown = await r.json();
            if (!Array.isArray(slots)) return null;
            const tokens = new Map<unknown, number>();
            for (const [index, slot] of slots.entries()) {
              // A slot's resident tokens, prompt plus everything decoded so
              // far. llama-server has no `n_cache_tokens`; reading that name
              // left this probe blind, so a buffered call that outlasted the
              // window was aborted as a wedge.
              const { id = index, n_prompt_tokens: n } = slot as {
                id?: unknown;
                n_prompt_tokens?: unknown;
              };
              if (typeof n === 'number') tokens.set(id, n);
            }
            const own = tokens.get(body.id_slot);
            if (own !== undefined) return new Map([[body.id_slot, own]]);
            return tokens.size > 0 ? tokens : null;
          } catch {
            return null;
          }
        };
        const armPostReasoningWatchdog = () => {
          if (postReasoningTimer) clearTimeout(postReasoningTimer);
          if (!postReasoningActive) {
            postReasoningWindowStartedAt = Date.now();
            // Fresh post-reasoning window for this engine call — capture a
            // cache baseline so the first fire can tell "decoded during the
            // window" from "wedged." Runs once per call (refresh re-arms
            // with `postReasoningActive` already true, skipping this), so
            // it never spams /slots. If the probe fails the baseline stays
            // null and the first fire grants one extra window before any
            // abort.
            lastDecodeProgress = null;
            void probeEngineDecodeProgress().then((tokens) => {
              lastDecodeProgress ??= tokens;
            });
          }
          postReasoningActive = true;
          postReasoningTimer = setTimeout(() => {
            postReasoningTimer = null;
            void (async () => {
              const progress = await probeEngineDecodeProgress();
              // Stale fire: while we awaited the probe, a delta re-armed a
              // fresh timer, the turn aborted, or cleanup ran. Drop it.
              if (!postReasoningActive || postReasoningTimer !== null || ctrl.signal.aborted) {
                return;
              }
              const baseline = lastDecodeProgress;
              const grown = [...(progress ?? [])].find(
                ([slot, tokens]) => tokens > (baseline?.get(slot) ?? -1),
              );
              if (progress && grown) {
                if (baseline !== null) {
                  log.info(
                    `[llama-cpp] post-reasoning watchdog: engine still decoding (KV cache ${baseline.get(grown[0]) ?? 0}→${grown[1]} tok) — buffered output, re-arming instead of aborting`,
                  );
                }
                lastDecodeProgress = progress;
                armPostReasoningWatchdog();
                return;
              }
              // No measurable decode progress (or probe unavailable) — the
              // engine really did go silent. Abort as before.
              postReasoningActive = false;
              log.warn(
                '[llama-cpp] post-reasoning watchdog FIRING — calling ctrl.abort() (abortKind=post-reasoning-silent)',
              );
              abortKind = 'post-reasoning-silent';
              ctrl.abort();
            })();
          }, POST_REASONING_WATCHDOG_MS);
        };
        const cancelPostReasoningWatchdog = () => {
          if (postReasoningTimer) {
            clearTimeout(postReasoningTimer);
            postReasoningTimer = null;
          }
          postReasoningActive = false;
        };
        // Re-arm rather than cancel when a *visible* chunk (content or
        // tool-call) arrives during the post-reasoning window — keeps the
        // tight 30s budget active until the next chunk or the turn ends,
        // and resets the reasoning-streak window since the model just
        // produced real output. Outside the window (e.g. before reasoning
        // ever fires), this is a no-op.
        const refreshPostReasoningWatchdog = () => {
          if (!postReasoningActive) return;
          postReasoningWindowStartedAt = Date.now();
          armPostReasoningWatchdog();
        };
        // A `reasoning_content` chunk arrived after reasoning ended. The
        // engine is alive, so refresh the 30s idle budget — but enforce
        // the absolute reasoning-streak ceiling so genuine "thinks itself
        // into silence" runaway still aborts (with a distinct abortKind).
        const refreshPostReasoningWatchdogOnReasoning = () => {
          if (!postReasoningActive) return;
          if (Date.now() - postReasoningWindowStartedAt >= POST_REASONING_REASONING_CAP_MS) {
            log.warn(
              '[llama-cpp] post-reasoning watchdog FIRING — reasoning-only streak exceeded cap (abortKind=post-reasoning-runaway)',
            );
            abortKind = 'post-reasoning-runaway';
            cancelPostReasoningWatchdog();
            ctrl.abort();
            return;
          }
          armPostReasoningWatchdog();
        };
        // Install the active-turn handle so the provider's
        // `notifyReasoningEnded()` (called from `onStdoutLine`) can
        // arm this watchdog. Cleared in `cleanupTurn` so a subsequent
        // tool-loop iteration installs its own fresh handle.
        //
        // The signal reaches every session on the engine, so one that arrives
        // before this request has a response may be another turn's. It is held
        // until then: this turn may still be queued or reading its prompt, and
        // the pre-first-byte timer owns that wait.
        let responseStarted = false;
        let reasoningEndedEarly = false;
        this.activeTurnHandle = {
          onReasoningEnded: () => {
            if (responseStarted) armPostReasoningWatchdog();
            else reasoningEndedEarly = true;
          },
        };
        // Throttle supervisor.markUsed() to once per minute. Without this,
        // a long single-turn generation (10+ min of token streaming) trips
        // the supervisor's idle-stop timer mid-stream — the supervisor only
        // knows "activity" via turn-boundary markUsed() calls, so a quiet
        // request envelope with a noisy body looks idle to it. Throttling
        // avoids re-arming the timer on every chunk while still keeping
        // the supervisor's "is anything happening?" view accurate.
        // Citation: tankcombat trial — 1.7 MB streamed, 10-min
        // idle timeout killed the engine, empty assistant message persisted.
        const MARK_USED_THROTTLE_MS = 60_000;
        let lastMarkUsedAt = Date.now();
        // Stream-active heartbeat: log once every 5s while chunks are
        // flowing so external watchers (the eval harness's daemon-log
        // scanner) have a "model is still emitting tokens" signal.
        // Without this, a pure-text-generation phase (no tool calls, no
        // commits, no workspace writes) is invisible to the eval-level
        // no-progress watchdog and gets false-killed at 5 min while the
        // engine is actively producing thousands of tokens. Wild-caught
        // squisq-review-12-35-55-aaen: 3,416 chunks streamed
        // over 10 min, fingerprint stuck because tools+commits+workspace
        // all flat. Cost: ~12 log lines per minute during streaming, ~zero
        // when idle.
        const STREAM_PULSE_INTERVAL_MS = 5_000;
        let lastStreamPulseAt = Date.now();
        let chunksSincePulse = 0;
        let totalChunksThisTurn = 0;
        const resetIdle = () => {
          const now = Date.now();
          if (firstByteAt === null) firstByteAt = now;
          lastChunkAt = now;
          if (now - lastMarkUsedAt >= MARK_USED_THROTTLE_MS) {
            this.deps.markUsed();
            lastMarkUsedAt = now;
          }
          clearTimeout(idleTimer);
          idleTimer = setTimeout(
            () => {
              abortKind = 'idle';
              ctrl.abort();
            },
            // Tight budget only once there is something salvageable.
            generationStarted && sawVisibleContent ? streamingIdleMs : preFirstByteIdleMs,
          );
        };
        /**
         * Promote the turn out of prefill: the model has emitted a real
         * token (visible content, private reasoning, or a tool-call
         * fragment), so the between-tokens budget now applies. Rearms
         * immediately so the tighter budget takes effect on this chunk
         * rather than one chunk late.
         */
        const markGenerationStarted = () => {
          if (generationStarted) return;
          generationStarted = true;
          idlePhase = 'streaming';
          resetIdle();
        };
        let constrainedToolSignalTimer: NodeJS.Timeout | null = null;
        let constrainedToolSignalAborted = false;
        let constrainedToolNoSignalChunks = 0;
        let constrainedToolReasoningChars = 0;
        // A file turn that kept its thinking is bounded by its engine budget
        // and by `reopenedThinkingLimit`, so these guards wait for its reply.
        const fileTurnThinks =
          this.deps.tuning?.reasoning?.thinkOnFileTurns === true &&
          !thinkingDisabledOnRequest(body);
        const constrainedToolReasoningCharLimit = fileTurnThinks
          ? Number.POSITIVE_INFINITY
          : constrainedToolReasoningCharLimitForModel(this.deps.model);
        let sawStructuredToolSignal = false;
        const abortConstrainedToolNoSignal = (trigger: string) => {
          if (
            !constrainedToolSignalMode ||
            sawStructuredToolSignal ||
            constrainedToolSignalAborted ||
            ctrl.signal.aborted
          ) {
            return;
          }
          constrainedToolSignalAborted = true;
          if (constrainedToolSignalTimer) {
            clearTimeout(constrainedToolSignalTimer);
            constrainedToolSignalTimer = null;
          }
          log.warn(
            `[llama-cpp] ABORT-FIRED reason=${constrainedToolSignalMode}-no-tool-signal ` +
              `(${trigger}, noSignalChunks=${constrainedToolNoSignalChunks}, reasoningChars=${constrainedToolReasoningChars}) afterMs=${Date.now() - start}`,
          );
          ctrl.abort();
        };
        const armConstrainedToolSignalTimer = () => {
          if (
            !constrainedToolSignalMode ||
            constrainedToolSignalTimer ||
            sawStructuredToolSignal ||
            this.deps.constrainedToolNoSignalMs <= 0
          ) {
            return;
          }
          constrainedToolSignalTimer = setTimeout(() => {
            abortConstrainedToolNoSignal(`wallMs=${this.deps.constrainedToolNoSignalMs}`);
          }, this.deps.constrainedToolNoSignalMs);
        };
        const cleanupTurn = () => {
          clearInterval(hardTimer);
          clearTimeout(idleTimer);
          if (constrainedToolSignalTimer) {
            clearTimeout(constrainedToolSignalTimer);
            constrainedToolSignalTimer = null;
          }
          cancelPostReasoningWatchdog();
          releaseGpuLeaseOnce();
          releaseEngineRequestOnce();
          // Clear so a subsequent iteration installs its own handle.
          // Stdout signals after this point have no in-flight turn to
          // affect, which is the correct semantic — `notifyReasoningEnded`
          // no-ops when `activeTurnHandle` is null.
          this.activeTurnHandle = null;
          externalSignal?.removeEventListener('abort', onExternalAbort);
        };

        let res: Response;
        const requestStartedAt = Date.now();
        // Resolved at the final request boundary, after every constrained-turn
        // rewrite that may have switched thinking off for this request.
        let clientThinkingBudget: number | null = null;
        // The decode count past which a model whose budget the engine
        // enforces is thinking again; see reopenedThinkingLimitForRequest.
        let reopenedThinkingLimit: number | null = null;
        // The caller's reply cap, when thinking this model cannot stop is
        // budgeted outside it; the stream then holds the reply to it.
        let visibleReplyCap: number | null = null;
        try {
          // Constrained-turn rewrites above can lower the nested effort. Sync
          // only at the final boundary so the top-level field cannot retain a
          // stale, more expensive value.
          alignReasoningDepthWithThinkingSwitch(body);
          syncReasoningEffortRequest(body, this.deps.reasoningEffortRequestShape);
          // Needs an engine that takes a request budget and reports a live
          // decode count on every chunk, so the visible cap is exact.
          if (
            this.deps.disableThinkingRequestShape === 'chat-template' &&
            this.wire.requestTimings
          ) {
            if (usesEngineBudgetedConstrainedReasoning(this.deps.model)) {
              visibleReplyCap = applyUnrequestedReasoningAllowance(
                body,
                this.deps.reasoningAllowanceTokens,
              );
            }
            if (visibleReplyCap === null && this.deps.thinkingOutsideReplyCap) {
              visibleReplyCap = applyThinkingOutsideReplyCap(body);
            }
          }
          clientThinkingBudget = clientThinkingBudgetForRequest(body, unenforcedThinkingBudget);
          reopenedThinkingLimit =
            this.wire.requestTimings && !thinkingOffRetryPending
              ? reopenedThinkingLimitForRequest(body, unenforcedThinkingBudget)
              : null;
          const reasoningDiagnostic = llamaCppReasoningRequestDiagnostic(body);
          if (reasoningDiagnostic) {
            log.debug(
              `[llama-cpp] request-reasoning ${JSON.stringify({
                model: this.deps.model,
                iteration: turn,
                ...reasoningDiagnostic,
                ...(visibleReplyCap !== null
                  ? { replyCap: visibleReplyCap, maxTokens: body.max_tokens }
                  : {}),
              })}`,
            );
          }
          res = await this.deps.fetchImpl(`${baseUrl}${this.wire.chatPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: this.wireBody(body),
            signal: ctrl.signal,
          });
          responseStarted = true;
          if (reasoningEndedEarly) armPostReasoningWatchdog();
        } catch (err) {
          cleanupTurn();
          this.deps.markUsed();
          if ((err as Error).name !== 'AbortError') {
            const nativeExit = await this.deps.waitForNativeEngineExit?.(requestStartedAt);
            if (nativeExit) throw new NativeEngineCrashedError(nativeExit, err);
          }
          if ((err as Error).name === 'AbortError') {
            if (abortKind === 'external' || externalSignal?.aborted) {
              throw new Error(turnCancelledMessage());
            }
            if (abortKind === 'idle') {
              // Pre-first-byte vs streaming-idle messages mirror Ollama
              // so the user sees consistent diagnostics across local
              // engines. Bracketed in `[llama-cpp]` so log search
              // narrows fast when triaging hung turns.
              throw new Error(
                `[llama-cpp] no generated tokens after ${Math.round(preFirstByteIdleMs / 1000)}s; aborting (model likely still loading, or prompt prefill never finished${firstByteAt !== null ? ' — the wire was alive, but only framing pulses arrived' : ''}). Try retrying with a shorter prompt; if it persists, the engine may need a restart.`,
              );
            }
            throw turnTimeoutError();
          }
          // A transport that already says what went wrong in words a person
          // can act on (a model server's refused key or unreachable address)
          // keeps its message; Gezel's own engines never throw one.
          if ((err as { isActionable?: unknown } | null)?.isActionable === true) throw err;
          throw new Error(
            `[llama-cpp] ${this.wire.chatPath} unreachable at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if (!res.ok || !res.body) {
          cleanupTurn();
          this.deps.markUsed();
          const txt = await res.text().catch(() => '');
          const failedGrammarTools = Array.isArray(body.tools)
            ? (body.tools as ChatCompletionTool[])
            : [];
          if (failedGrammarTools.length > 0 && isLlamaCppGrammarParseError(txt)) {
            // Remember every rung this payload size needed, so the next
            // turn (and every other session on this engine) starts here
            // instead of replaying the rejection.
            const rememberFloor = () =>
              this.deps.provider.noteToolGrammarFloor(
                failedGrammarTools.length,
                toolGrammarFallback,
              );
            if (toolGrammarFallback === 'none') {
              if (hasJsonSchemaPatternsForLlamaCpp(failedGrammarTools)) {
                toolGrammarFallback = 'strip-patterns';
                log.warn(
                  '[llama-cpp] tool grammar rejected by server; retrying without JSON Schema pattern constraints',
                );
              } else {
                toolGrammarFallback = 'simplified';
                log.warn(
                  '[llama-cpp] tool grammar rejected by server; no pattern constraints to remove, retrying with structural tool schemas',
                );
              }
              rememberFloor();
              continue;
            }
            if (toolGrammarFallback === 'strip-patterns') {
              toolGrammarFallback = 'simplified';
              log.warn(
                '[llama-cpp] pattern-free tool grammar still rejected; retrying with structural tool schemas',
              );
              rememberFloor();
              continue;
            }
            if (toolGrammarFallback === 'simplified') {
              toolGrammarFallback = 'permissive';
              log.warn(
                '[llama-cpp] structural tool grammar still rejected; retrying with permissive object parameters',
              );
              rememberFloor();
              continue;
            }
          }
          // A forced tool call this model cannot build an eager grammar for.
          // No schema rung fixes it (the ladder above deliberately does not
          // match this error), so drop the constraint, remember it
          // engine-wide, and retry the same turn advertising the same tools
          // — the rescue still gets its narrowed tool surface and its
          // prompt suffix, it just cannot compel the call.
          if (
            body.tool_choice === 'required' &&
            isLlamaCppForcedToolChoiceError(txt) &&
            this.deps.provider.supportsForcedToolChoice
          ) {
            this.deps.provider.noteForcedToolChoiceUnsupported();
            delete body.tool_choice;
            log.warn(
              '[llama-cpp] engine rejected tool_choice=required for this model; retrying with an unforced tool call and disabling forced tool choice for this engine',
            );
            continue;
          }
          // Structured output the engine cannot build a grammar for on this
          // model. Answering unconstrained is better than not answering: the
          // caller asked for JSON in its prompt and validates the reply, and
          // without this every schema request on the model failed outright.
          if (
            (body.json_schema !== undefined || body.response_format !== undefined) &&
            !this.structuredOutputUnsupported &&
            isLlamaCppStructuredOutputSamplerError(txt)
          ) {
            this.structuredOutputUnsupported = true;
            log.warn(
              '[llama-cpp] engine could not build a grammar for this JSON schema on this model; retrying without the output constraint',
            );
            continue;
          }
          if (
            tryParseStrictAlternationTemplateError(txt) &&
            !this.flattenToolMessagesForStrictAlternation
          ) {
            this.flattenToolMessagesForStrictAlternation = true;
            log.warn(
              '[llama-cpp] chat template rejected tool-role transcript; retrying with flattened tool results',
            );
            continue;
          }
          // Single-system-message templates (Qwen 3.x) reject the volatile
          // band's second system turn with a `raise_exception("System
          // message must be at the beginning...")` 500. Mirror the
          // strict-alternation recovery: collapse system turns into one
          // leading message and retry within this runSend so the turn
          // never poisons the session.
          if (tryParseSystemMessageOrderingError(txt) && !this.mergeSystemMessages) {
            this.mergeSystemMessages = true;
            log.warn(
              '[llama-cpp] chat template rejected a non-leading system message; retrying with merged system message',
            );
            continue;
          }
          // Recognize the context-overflow error upstream returns as
          // `{"error":{"code":400,"type":"exceed_context_size_error",
          // "n_prompt_tokens":N,"n_ctx":M}}` and surface it as a
          // clean actionable message instead of the raw JSON. This
          // is the last-resort fallback after Layers 1 & 2 — the
          // adaptive tool cap should keep us from getting here in
          // normal tool flows, but a giant user message or
          // reasoning-heavy history can still overshoot.
          const overflow = tryParseContextOverflow(txt);
          if (overflow) {
            // Reactive recovery (option B) — mirror the toolParseFail
            // path below. When compaction is wired and hasn't fired
            // this turn, fold the prior transcript into one synthesis
            // and retry; the next iteration's request runs with a
            // shorter prompt and the model gets a fresh chance to
            // fit. Without this branch, multi-gezel scenarios where
            // the session history grows beyond numCtx (observed in
            // the petshop eval at 84k vs 65k) bubble the
            // overflow to ChatManager and the orchestration loop
            // never recovers.
            // The refusal is the engine's exact count of this prompt: the
            // best anchor the estimate will ever get.
            if (requestPromptChars !== null) {
              this.tokenAnchor =
                promptTokenAnchor(requestPromptChars, overflow.promptTokens) ?? this.tokenAnchor;
            }
            const recovered = await this.maybeCompactMidLoop({ force: true });
            if (recovered) continue;
            // Tier 2: the prior transcript had nothing foldable (a long
            // tool loop inside ONE turn is the common shape), so shrink
            // this turn's own older tool results instead. This is the
            // only layer that can see them — see condenseInTurnToolResults.
            if (this.condenseInTurnToolResults() > 0) continue;
            // Tier 3: a long turn of short steps, which condensation cannot
            // shorten. Its older steps become a record on the request.
            if (this.foldEarlierTurnSteps()) continue;
            // Tier 4: what does not fit is the newest result itself.
            if (this.shrinkRefusedToolResults(overflow) > 0) continue;
            const err = new Error(
              `The model ran out of working memory: ${overflow.promptTokens.toLocaleString('en-US')} tokens needed but only ${overflow.nCtx.toLocaleString('en-US')} available. Try asking a narrower question, or ask me to search for a specific piece of info rather than fetching a whole page.`,
            );
            (err as Error & { isActionable: boolean }).isActionable = true;
            // Machine-readable marker: ChatManager's send loop catches this
            // code, force-compacts the session, and retries the turn once.
            (err as Error & { code: string }).code = 'context-overflow';
            throw err;
          }
          // Recognize llama-server's tool-call JSON parser failure.
          // When the model gets squeezed for context mid-tool-call,
          // its args get cut off mid-string ("Generate 2-3 new) and
          // llama-server's strict JSON parser throws a 500. Without
          // this branch the 500 bubbles up as a fatal session error
          // and the user loses their chat thread.
          //
          // Two-tier recovery:
          //   1. Reactive compaction (option B). If compaction hasn't
          //      already fired this turn AND the manager wired a
          //      `requestCompaction` callback, force-compact the prior
          //      history and `continue` the tool loop. The next
          //      iteration's request runs with a shorter transcript;
          //      the model has a fresh chance to emit a tool call
          //      that fits. Bounded to one compaction per turn (the
          //      `compactedThisTurn` flag inside maybeCompactMidLoop)
          //      so we can't loop forever on a synthesis that itself
          //      doesn't free enough room.
          //   2. Fall-through warning. Compaction unavailable, already
          //      used this turn, or didn't help → emit an actionable
          //      message and end the turn cleanly. The user can retry;
          //      raising `config.llamaCppNumCtx` is the durable fix.
          const toolParseFail = tryParseToolCallParseError(txt);
          if (toolParseFail) {
            const recovered = await this.maybeCompactMidLoop({ force: true });
            if (recovered) {
              // Don't push anything — the model's truncated output
              // was already discarded by llama-server. The for-loop
              // increment-and-continue retries the request with the
              // freshly compacted transcript.
              continue;
            }
            // Same second tier as the overflow branch: a mid-string
            // argument cut-off IS context pressure, and when the squeeze
            // came from this turn's own tool loop the prior-fold has
            // nothing to give.
            if (this.condenseInTurnToolResults() > 0) continue;
            if (this.foldEarlierTurnSteps()) continue;
            this.emitWarning(
              'The on-device model started a tool call but its arguments got cut off mid-string before it could finish — usually means the prompt + history filled the context window. Try a shorter follow-up message, or raise `llamaCppNumCtx` in Settings → On-device → Advanced.',
            );
            if (fullText.length > 0) {
              this.pushMessage({ role: 'assistant', content: fullText });
            }
            return fullText;
          }
          throw new Error(
            `[llama-cpp] ${this.wire.chatPath} returned ${res.status} ${res.statusText}: ${txt.slice(0, 200)}`,
          );
        }

        const requestId =
          this.deps.cutOffCharges && res.headers.get(this.deps.cutOffCharges.header);
        if (requestId) this.billed?.accepted(body, requestId);

        for (const message of this.messages) {
          if (message.role === 'tool') this.submittedToolResults.add(message);
        }

        // Engine is up — the /v1/chat/completions response is open, so
        // we're past model-load and waiting for the first token. Only
        // emit `prefill` on the first tool-loop iteration; subsequent
        // iterations shouldn't downgrade "generating" back to "prefill".
        if (firstTokenAt === null) {
          this.emitEnginePhase({
            provider: 'llama-cpp',
            phase: 'prefill',
            detail: 'Thinking it through',
          });
        }

        let turnContent = '';
        // Verbatim `reasoning_content` bytes for THIS tool-loop iteration.
        // Committed onto the assistant message when the provider replays
        // reasoning (ds4) — see {@link ChatMessage.reasoning_content}.
        let turnReasoning = '';
        // Usage for THIS tool-loop iteration. `lastUsage` intentionally
        // remains turn-scoped for final telemetry, but truncation recovery
        // must compare the current request's completion count with its own
        // max_tokens rather than accidentally reusing a prior iteration.
        let iterationUsage: { prompt_tokens: number; completion_tokens: number } | null = null;
        let finishReason: string | null = null;
        let engineStreamError: string | null = null;
        let engineStreamFailure: Error | null = null;
        const reasoningDetails = this.wire.replayReasoningDetails
          ? new ReasoningDetailsAccumulator()
          : null;
        const visibleReplyTokens = visibleReplyCap !== null ? new VisibleReplyTokenCounter() : null;
        let lastPromptTokens: number | null = null;
        // Reasoning tokens at the moment this request was cut off for
        // overrunning `clientThinkingBudget` or `reopenedThinkingLimit`; null
        // while within budget.
        let thinkingBudgetOverrunTokens: number | null = null;
        let thinkingReopened = false;
        const toolCallAccumulator = new ToolCallAccumulator();
        // Code-block salvage accumulator. When the ramble detector
        // aborts with NO recognizable tool-call markup but the buffered
        // prose contains a fenced code block (the "Here's the file:
        // ```html …```" pattern small models drift into instead of
        // calling write_file), each block is promoted to a synthesized
        // write call. Declared outside the try/catch so the post-exit
        // toolCalls merge can include it. Mirrors MlxSession.
        let codeBlockRepaired: Array<{
          id: string;
          type: 'function';
          function: { name: string; arguments: string };
        }> = [];
        // Wall-of-prose detector. See MlxSession for the rationale.
        // `RambleDetector` measures prose-since-last-action (re-arms
        // after every tool-call signal); the boolean version this
        // replaced disarmed permanently on first markup and missed
        // the common "wrote one tool then rambled" pattern.
        // Profile-driven: opted in via `turn.ramble-detection`. Absent
        // → detector disabled.
        const rambleConfig = profileBehaviorConfig<TurnRambleDetectionConfig>(
          this.deps.profile,
          'turn.ramble-detection',
        );
        const ramble = outputIsConstrained(this.deps.tuning)
          ? inertRambleDetector()
          : rambleConfig
            ? new RambleDetector({
                threshold: rambleConfig.coldThreshold,
                postActionThreshold: rambleConfig.postActionThreshold,
                enabled: true,
                // Models that leak untagged reasoning narrate their plan
                // in the open before acting; give the cold cap room to
                // reach the tool call. Prefer the profile opt-in, but also
                // honor the model-id family signal so a verbose family whose
                // profile is missing `turn.preamble-folding` (config drift)
                // still gets the leaky budget instead of the tight 6k cap.
                leakyReasoning:
                  profileHasBehavior(this.deps.profile, 'turn.preamble-folding') ||
                  leaksUntaggedReasoning(this.deps.model),
              })
            : // No length-cap opt-in for this model, but the repetition
              // guard is safe to run on any local model (it fires only on
              // degenerate low-novelty loops, never on legitimate prose) —
              // it is the sole protection a non-verbose model like ds4 gets
              // against a runaway repetition loop. See RambleDetector.
              new RambleDetector({ threshold: 6000, enabled: false, repetitionGuardEnabled: true });
        let rambleAborted = false;
        // One character (or a short cycle) repeated past anything a real
        // reply contains, on either channel. Unlike the ramble detector this
        // reads the thinking channel too, and it is not gated on the model
        // family: no healthy model emits it. See degenerate-output.ts.
        const reasoningRunDetector = new DegenerateRunDetector(
          'reasoning',
          DEGENERATE_REASONING_RUN_CHARS,
        );
        const contentRunDetector = new DegenerateRunDetector(
          'content',
          DEGENERATE_CONTENT_RUN_CHARS,
        );
        let degenerateRun: DegenerateRun | null = null;
        // This reply's speculative-decoding counts, from the final chunk's
        // `timings` (llama-server adds `draft_n` / `draft_n_accepted` when
        // it drafted). Judged against the engine's own record after the
        // stream ends.
        let iterationDraft: DraftAcceptanceSample | null = null;
        // Tool name for the live tool-args channel — only the first
        // fragment of a streamed tool call carries `function.name`.
        let liveToolArgsName = '';
        let immediateWriteStructuredAborted = false;
        // Forced-prose trap (FORCED_TOOL_CHOICE_PROSE_LIMIT_CHARS). Prose on
        // a rescue-forced request is held back from the chat until a call
        // starts, so a trapped request can be discarded without a trace.
        const watchForcedProse =
          body.tool_choice === 'required' && this.rescueForcedBodies.has(body);
        const forcedProseLimit =
          profileHasBehavior(this.deps.profile, 'turn.preamble-folding') ||
          leaksUntaggedReasoning(this.deps.model)
            ? FORCED_TOOL_CHOICE_PROSE_LIMIT_CHARS * 2
            : FORCED_TOOL_CHOICE_PROSE_LIMIT_CHARS;
        let heldForcedProse = '';
        let forcedProseTrapped = false;
        // Inline `<think>` in content goes to the reasoning channel, as the
        // committed reply already strips it (`extractReasoningWithProfile`).
        // Streaming it raw put Nanbeige 4.2's empty `<think></think>`, written
        // with thinking off after the template had closed it, ahead of every
        // JSON reply a /v1 client streamed: docbench 0.5.1 slides failed 8/8
        // on "the reply is not a JSON object" (2026-12-10).
        const visibleStream = createThinkSplitter({
          onThinking: (text) => this.emitReasoningDelta(text),
          onOutput: (text) => this.emitDelta(text),
        });
        const streamedFileWriteDebug = (): string => {
          const rawWriteArgs = toolCallAccumulator.rawArgumentsForTool('write_file');
          const argSuffix = rawWriteArgs === null ? '' : ` argChars=${rawWriteArgs.length}`;
          return ` chars=${turnContent.length}${argSuffix}`;
        };
        try {
          for await (const event of readSseEvents(res.body, { comments: true })) {
            // Reset the idle watchdog on every chunk — including bare
            // framing pulses with no delta content. The watchdog's
            // signal is "is the wire still alive"; any chunk arriving
            // proves llama-server hasn't wedged. The first reset also
            // flips `idlePhase` from 'pre-first-byte' to 'streaming'
            // so a subsequent silence trips the (typically more
            // generous) streaming budget rather than the cold-start
            // budget.
            resetIdle();
            if (event === '[DONE]') break;
            // SSE comment keepalives (`: prefill`) — ds4-server pings one
            // every ~5s while prompt processing runs, and on a 284B SSD-
            // streamed model prefill is minutes long with no data chunks
            // at all. Treat them like bare framing pulses: the wire is
            // alive, the engine is working. Without this the chat shows
            // "silent for 38s" over a perfectly healthy prefill.
            if (isSseComment(event)) {
              this.emitWirePulse();
              continue;
            }
            const streamError = llamaServerStreamErrorMessage(event);
            if (streamError !== null) {
              engineStreamError = streamError;
              engineStreamFailure = this.deps.describeStreamError?.(event) ?? null;
              break;
            }
            const chunk = event as ChatCompletionChunk;
            const choice = chunk.choices?.[0];
            const delta = choice?.delta;
            const hasContent = Boolean(delta?.content);
            const hasToolCalls = Boolean(delta?.tool_calls && delta.tool_calls.length > 0);
            const reasoningChunk = reasoningDeltaOf(delta, this.wire);
            reasoningDetails?.add(delta?.reasoning_details);
            const hasReasoning = reasoningChunk !== null && reasoningChunk.length > 0;
            if (visibleReplyTokens !== null) {
              const live = (chunk as { timings?: { predicted_n?: unknown; prompt_n?: unknown } })
                .timings;
              visibleReplyTokens.observe(live?.predicted_n, hasReasoning);
              if (typeof live?.prompt_n === 'number') lastPromptTokens = live.prompt_n;
            }
            // TTFT means first model activity, not merely first user-visible
            // prose. Reasoning-only and structured-tool turns can spend the
            // entire generation without a `content` delta, so measuring only
            // there made those turns look permanently stuck and produced no
            // TTFT log at all.
            if ((hasContent || hasReasoning || hasToolCalls) && firstTokenAt === null) {
              firstTokenAt = Date.now();
              const ttft = firstTokenAt - start;
              log.info(`[llama-cpp] TTFT ${ttft}ms (session model=${this.deps.model})`);
              this.emitEnginePhase({
                provider: 'llama-cpp',
                phase: 'generating',
                detail: `First token in ${(ttft / 1000).toFixed(1)}s`,
                ttftMs: ttft,
              });
            }
            // Prompt evaluation and server-side queueing can legitimately be
            // much longer than the constrained-action budget. Start that
            // budget only once the model has actually begun decoding visible
            // or private reasoning. The separate pre-first-byte watchdog
            // continues to catch a genuinely wedged prefill.
            // Any real token ends prefill and hands the turn to the
            // between-tokens idle budget (see `markGenerationStarted`).
            if (hasContent || hasReasoning || hasToolCalls) {
              markGenerationStarted();
            }
            // ONLY visible content licenses the tight budget, because
            // `turnContent` is exactly what the idle-abort salvage branch
            // commits. Streaming tool-call ARGUMENTS look like progress but
            // land in the accumulator, not `turnContent` — promoting on them
            // re-creates the same unsalvageable early kill this rule exists
            // to prevent (wild-caught: form-fill-batch stalled 5× mid
            // immediate-write args, argChars=1178, turnContent=0). Wedged
            // tool-call streams stay covered by the constrained-tool
            // no-signal watchdog and the hard per-turn timeout.
            if (hasContent && !sawVisibleContent) {
              sawVisibleContent = true;
              resetIdle();
            }
            if (!hasToolCalls && (hasContent || (hasReasoning && !fileTurnThinks))) {
              armConstrainedToolSignalTimer();
            }
            // Private-reasoning tokens arrive on a separate SSE field
            // (`reasoning_content`) that never feeds `turnContent` or the
            // tool-call accumulator. They still prove the engine is alive
            // and making progress, so refresh the post-reasoning watchdog
            // — but through the *bounded* path so a model that ruminates
            // forever after it claimed to be done still aborts at the
            // reasoning-streak cap. Without this, a verbose family that
            // re-enters thinking post-"done" (gemma4-12b)
            // gets its still-generating turn false-killed at 30s with the
            // misleading "0 chars / context full" stall. Track the volume
            // so the diagnostics can say what actually happened.
            if (hasReasoning) {
              refreshPostReasoningWatchdogOnReasoning();
              postReasoningReasoningChars += reasoningChunk.length;
              constrainedToolReasoningChars += reasoningChunk.length;
              turnReasoning += reasoningChunk;
              // Stream the think phase live on its own channel. It never
              // joins `turnContent` (the committed reply stays clean) — the
              // UI renders it as a distinct "thinking" block that collapses
              // into the message's reasoning expander once the turn commits.
              // This is also what keeps the silence timer alive during a
              // long hidden-reasoning stretch, so it never false-trips the
              // "looks stalled" banner.
              this.emitReasoningDelta(reasoningChunk);
              const reasoningRun = reasoningRunDetector.observe(reasoningChunk);
              if (reasoningRun) {
                degenerateRun = reasoningRun;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=degenerate-output channel=reasoning unit=${JSON.stringify(reasoningRun.unit)} run=${reasoningRun.length} afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
                break;
              }
              // DS4 cannot take a request budget, so nothing else bounds its
              // thinking: deepseek-v4-flash-284b-q2 (thinkingBudget 4096)
              // twice spent the whole 16,384-token cap reasoning — ~18 min
              // each, no content, no tool call — and both pptx trials died
              // (2026-09-29 sweep). Stop at the budget and re-issue this
              // iteration with thinking off. Only while nothing actionable
              // has streamed: cutting a tool call or visible reply would
              // discard real work.
              // An engine that enforces the budget ends thinking there once,
              // and a model can open a second thinking block after it; the
              // same retry covers that.
              if (
                (clientThinkingBudget !== null || reopenedThinkingLimit !== null) &&
                turnContent.length === 0 &&
                !sawStructuredToolSignal
              ) {
                const liveDecoded = (chunk as { timings?: { predicted_n?: unknown } }).timings
                  ?.predicted_n;
                const reasoningTokens = estimateReasoningTokens(
                  turnReasoning.length,
                  typeof liveDecoded === 'number' ? liveDecoded : undefined,
                );
                if (clientThinkingBudget !== null && reasoningTokens > clientThinkingBudget) {
                  thinkingBudgetOverrunTokens = reasoningTokens;
                  ctrl.abort();
                  break;
                }
                if (
                  reopenedThinkingLimit !== null &&
                  typeof liveDecoded === 'number' &&
                  liveDecoded > reopenedThinkingLimit
                ) {
                  thinkingBudgetOverrunTokens = liveDecoded;
                  thinkingReopened = true;
                  ctrl.abort();
                  break;
                }
              }
            }
            // Any usable delta — visible content OR a tool-call —
            // refreshes the post-reasoning silent-stall watchdog
            // (re-arms the 30s timer). Once reasoning ends, the
            // watchdog stays armed until the turn ends or 30s pass
            // with no chunk; "model emitted one token then went
            // silent" is caught at 30s instead of waiting for the
            // 5-min streaming-idle.
            if (hasContent || hasToolCalls) {
              refreshPostReasoningWatchdog();
              chunksSincePulse += 1;
              totalChunksThisTurn += 1;
              const now = Date.now();
              if (now - lastStreamPulseAt >= STREAM_PULSE_INTERVAL_MS) {
                log.info(
                  `[llama-cpp] stream-active session=${opts?.queue?.sessionId?.slice(0, 8) ?? '?'} chunks=${chunksSincePulse}/total=${totalChunksThisTurn}${immediateFileWriteTurn || scenarioFileRepairTurn || existingSourceEditTurn ? streamedFileWriteDebug() : ''}`,
                );
                lastStreamPulseAt = now;
                chunksSincePulse = 0;
              }
            }
            if (hasContent) {
              turnContent += delta!.content!;
              if (watchForcedProse && !sawStructuredToolSignal) {
                heldForcedProse += delta!.content!;
              } else {
                visibleStream.push(delta!.content!);
              }
              const contentRun = contentRunDetector.observe(delta!.content!);
              if (contentRun) {
                degenerateRun = contentRun;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=degenerate-output channel=content unit=${JSON.stringify(contentRun.unit)} run=${contentRun.length} afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
                break;
              }
              if (!rambleAborted && ramble.observeContent(turnContent)) {
                rambleAborted = true;
                const rambleMode = ramble.firedOnRepetition
                  ? 'repetition-loop'
                  : ramble.inPostActionMode
                    ? 'post-action'
                    : 'cold';
                const repeatedUnit = ramble.firedOnRepetition
                  ? ` unit=${JSON.stringify(ramble.repetitionText)}`
                  : '';
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=ramble (${rambleMode}; ${ramble.proseSinceLastAction} chars since last signal, cap ${ramble.activeThreshold}) afterMs=${Date.now() - start}${repeatedUnit}`,
                );
                ctrl.abort();
              }
              if (
                immediateFileWriteTurn &&
                !sawStructuredToolSignal &&
                !rambleAborted &&
                (hasSalvageableImmediateFileWriteContent(turnContent, prompt) ||
                  turnContent.length >= IMMEDIATE_FILE_WRITE_TEXT_ABORT_CHARS)
              ) {
                rambleAborted = true;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=immediate-write-text (${turnContent.length} chars without structured write_file) afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
              }
              if (
                scenarioFileRepairTurn &&
                !sawStructuredToolSignal &&
                !rambleAborted &&
                turnContent.length >=
                  scenarioRepairTextAbortThreshold(
                    turnContent,
                    explicitFullRewriteScenarioRepairTurn || sourceRewriteFallback,
                  )
              ) {
                rambleAborted = true;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=scenario-repair-text (${turnContent.length} chars without structured repair tool) afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
              }
              if (
                existingSourceEditTurn &&
                !sawStructuredToolSignal &&
                !rambleAborted &&
                turnContent.length >=
                  scenarioRepairTextAbortThreshold(turnContent, existingSourceRewriteFallback)
              ) {
                rambleAborted = true;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=existing-source-edit-text (${turnContent.length} chars without structured edit tool) afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
              }
              // After the salvage-oriented aborts above, which recover a
              // file body written as text and must keep first claim on it.
              if (
                watchForcedProse &&
                !sawStructuredToolSignal &&
                !rambleAborted &&
                turnContent.trim().length >= forcedProseLimit
              ) {
                forcedProseTrapped = true;
                log.warn(
                  `[llama-cpp] ABORT-FIRED reason=forced-tool-choice-prose (${turnContent.length} chars with no call under a rescue's tool_choice=required, limit ${forcedProseLimit}) afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
                break;
              }
            }
            if (hasToolCalls) {
              if (heldForcedProse) {
                visibleStream.push(heldForcedProse);
                heldForcedProse = '';
              }
              sawStructuredToolSignal = true;
              if (constrainedToolSignalTimer) {
                clearTimeout(constrainedToolSignalTimer);
                constrainedToolSignalTimer = null;
              }
              // Tool-argument streaming emits no deltas, so without this
              // pulse a multi-minute write_file is invisible to the manager
              // (and looks stalled to the UI + stall watchdogs).
              this.emitWirePulse();
              ramble.recordStructuredAction(turnContent.length);
              for (const tc of delta!.tool_calls!) {
                toolCallAccumulator.ingest(tc);
                // Live tool-args channel: stream the argument fragments so
                // the UI can show *what* the model is writing during a long
                // structured call (see onToolArgsDelta). The name only
                // rides the first fragment of each call — remember it so
                // later argument-only fragments stay attributed.
                if (tc.function?.name) liveToolArgsName = tc.function.name;
                const argChunk = tc.function?.arguments ?? '';
                if (tc.function?.name || argChunk.length > 0) {
                  this.emitToolArgsDelta(liveToolArgsName, argChunk, {
                    index: tc.index,
                    ...(tc.id ? { id: tc.id } : {}),
                  });
                }
              }
              if (
                immediateFileWriteTurn &&
                !immediateWriteStructuredAborted &&
                hasSalvageableImmediateStructuredWriteArgs(
                  toolCallAccumulator.rawArgumentsForTool('write_file') ?? '',
                )
              ) {
                immediateWriteStructuredAborted = true;
                log.error(
                  `[llama-cpp] ABORT-FIRED reason=immediate-write-structured (${toolCallAccumulator.rawArgumentsForTool('write_file')?.length ?? 0} arg chars) afterMs=${Date.now() - start}`,
                );
                ctrl.abort();
              }
            }
            // `timings_per_token` puts llama-server's running counters on
            // EVERY chunk, not just the final usage one — an exact decoded
            // token count and an exact decode rate, live. Publish them so the
            // status readouts stop estimating both from streamed characters
            // (chars/4) and marking the result approximate.
            if (firstTokenAt !== null) {
              const live = (chunk as { timings?: Record<string, unknown> }).timings;
              const decodedTokens =
                typeof live?.predicted_n === 'number' ? live.predicted_n : undefined;
              const decodeRate =
                typeof live?.predicted_per_second === 'number'
                  ? live.predicted_per_second
                  : undefined;
              const nowMs = Date.now();
              if (
                decodedTokens !== undefined &&
                decodedTokens > 0 &&
                nowMs - lastGeneratingPhaseAt >= GENERATING_PHASE_MIN_INTERVAL_MS
              ) {
                lastGeneratingPhaseAt = nowMs;
                this.emitEnginePhase({
                  provider: 'llama-cpp',
                  phase: 'generating',
                  // No `detail`: the counters are the payload, and the
                  // phase's own copy belongs to the UI.
                  outputTokens: decodedTokens,
                  ...(decodeRate !== undefined && decodeRate > 0
                    ? { tokensPerSec: decodeRate }
                    : {}),
                });
              }
            }
            if (chunk.usage) {
              // `timings` rides alongside `usage` when `timings_per_token` is
              // set; it is the only HTTP source of decode/prefill rate.
              const t = (chunk as { timings?: Record<string, unknown> }).timings;
              const extendedUsage = chunk.usage as typeof chunk.usage & {
                prompt_tps?: number;
                generation_tps?: number;
                cached_tokens?: number;
              };
              const perSec =
                typeof t?.predicted_per_second === 'number'
                  ? t.predicted_per_second
                  : extendedUsage.generation_tps;
              const promptPerSec =
                typeof t?.prompt_per_second === 'number'
                  ? t.prompt_per_second
                  : extendedUsage.prompt_tps;
              const cacheN =
                typeof t?.cache_n === 'number'
                  ? t.cache_n
                  : (extendedUsage.cached_tokens ??
                    (this.wire.standardCachedTokens
                      ? chunk.usage.prompt_tokens_details?.cached_tokens
                      : undefined));
              if (typeof t?.draft_n === 'number' && typeof t.draft_n_accepted === 'number') {
                iterationDraft = { drafted: t.draft_n, accepted: t.draft_n_accepted };
              }
              if (requestPromptChars !== null) {
                this.tokenAnchor =
                  promptTokenAnchor(requestPromptChars, chunk.usage.prompt_tokens) ??
                  this.tokenAnchor;
              }
              iterationUsage = {
                prompt_tokens: chunk.usage.prompt_tokens,
                completion_tokens: chunk.usage.completion_tokens,
                ...(perSec !== undefined && perSec > 0 ? { predicted_per_second: perSec } : {}),
                ...(promptPerSec !== undefined && promptPerSec > 0
                  ? { prompt_per_second: promptPerSec }
                  : {}),
                ...(cacheN !== undefined && cacheN > 0 ? { cache_n: cacheN } : {}),
              };
              lastUsage = iterationUsage;
              this.billed?.observe(body, chunk.usage);
            }
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
            }
            // The reply reached the caller's cap: end it here, as the engine
            // would have without the thinking, and keep what arrived.
            if (
              visibleReplyCap !== null &&
              visibleReplyTokens !== null &&
              finishReason === null &&
              visibleReplyTokens.visibleTokens >= visibleReplyCap
            ) {
              finishReason = 'length';
              iterationUsage = {
                prompt_tokens: lastPromptTokens ?? 0,
                completion_tokens: visibleReplyTokens.decodedTokens,
              };
              lastUsage = iterationUsage;
              ctrl.abort();
              break;
            }
            // Wire pulse: a genuinely bare framing chunk — no content, no
            // reasoning, no tool args, no usage. Matches Ollama's behavior
            // so the UI shows "engine alive but silent" dots. Reasoning
            // chunks are excluded (`!hasReasoning`): they carry real
            // progress and stream live via `emitReasoningDelta` above.
            if (!hasContent && !hasReasoning && !hasToolCalls && !chunk.usage) {
              this.emitWirePulse();
              // A reasoning chunk is NOT a bare framing chunk — it is the
              // model legitimately thinking (streamed live via
              // `emitReasoningDelta` above, which resets the UI silence
              // timer), and it is already bounded by
              // CONSTRAINED_TOOL_REASONING_CHAR_LIMIT. Counting it here
              // killed every Gemma grammar-fallback repair turn ~32
              // reasoning-chunks (~130 chars) into the think phase, long
              // before the model could emit its tool call — the turn then
              // failed "no-tool-signal" 2/2 and the handoff died.
              // Wild-caught core sweep (gemma4-e4b-q4:
              // schema-migration + symptom-debug, deterministic).
              if (constrainedToolSignalMode && !sawStructuredToolSignal) {
                constrainedToolNoSignalChunks += 1;
              }
            }
            if (
              constrainedToolSignalMode &&
              !sawStructuredToolSignal &&
              !constrainedToolSignalAborted &&
              (constrainedToolNoSignalChunks >= CONSTRAINED_TOOL_NO_SIGNAL_CHUNK_LIMIT ||
                constrainedToolReasoningChars >= constrainedToolReasoningCharLimit)
            ) {
              abortConstrainedToolNoSignal(
                constrainedToolNoSignalChunks >= CONSTRAINED_TOOL_NO_SIGNAL_CHUNK_LIMIT
                  ? `noSignalChunkLimit=${CONSTRAINED_TOOL_NO_SIGNAL_CHUNK_LIMIT}`
                  : `reasoningCharLimit=${constrainedToolReasoningCharLimit}`,
              );
            }
          }
        } catch (err) {
          cleanupTurn();
          this.deps.markUsed();
          if ((err as Error).name !== 'AbortError') {
            const nativeExit = await this.deps.waitForNativeEngineExit?.(requestStartedAt);
            if (nativeExit) throw new NativeEngineCrashedError(nativeExit, err);
          }
          // Recovery path: a `ramble` abort that has salvageable
          // tool-call markup falls through to the salvage block
          // below instead of throwing. See MlxSession for the
          // rationale — keeps the model's queued tools alive so
          // the next iteration sees results. `recoveredFromIdleStall`
          // is the parallel case for mid-stream silence — when the
          // idle watchdog fires AFTER the model has streamed real
          // content, throwing would discard the buffer; instead we
          // commit what arrived as the assistant turn with a warning
          // so the next orchestration loop sees the partial output.
          // Wild-caught squisq-review: 200+ chunks of
          // qwen3.6 output streamed then went silent, the existing
          // throw path discarded all of it, the session committed
          // zero assistant messages, and the eval harness's retry-loop
          // killed the trial 2m 45s later with no usable artifact.
          let recoveredFromRamble = false;
          let recoveredFromIdleStall = false;
          if ((err as Error).name === 'AbortError') {
            if (abortKind === 'external' || externalSignal?.aborted) {
              throw new Error(turnCancelledMessage());
            }
            if (constrainedToolSignalAborted) {
              finishReason ??= `${constrainedToolSignalMode ?? 'constrained'}-no-tool-signal`;
              recoveredFromRamble = true;
            } else if (immediateWriteStructuredAborted) {
              finishReason ??= 'immediate-write-structured-recovered';
              recoveredFromRamble = true;
            } else if (rambleAborted) {
              const hasSalvageableMarkup = /<tool_call>|<function=/i.test(turnContent);
              if (hasSalvageableMarkup) {
                this.emitWarning(
                  `Stopped the planning monologue (${turnContent.length} chars without follow-through) — firing the tool calls you queued. Take a smaller next step.`,
                );
                finishReason ??= 'ramble-recovered';
                recoveredFromRamble = true;
              } else {
                // Last-ditch salvage: small models often inline code in
                // fenced blocks instead of calling the write tool.
                // Promote each block to a synthesized write call. Prefer
                // `write_file` (salvaged source belongs in the workspace,
                // not the artifacts drawer — the abort copy itself says
                // so); fall back to `write_artifact` only when the role
                // has no workspace-write surface. Both take the same
                // `{path, content}` shape. Gate on the chosen tool being
                // wired so we never fabricate a call to a missing tool.
                // Shared with MlxSession.
                const knownToolNames = collectKnownToolNames();
                const salvageToolName = knownToolNames.has('write_file')
                  ? 'write_file'
                  : knownToolNames.has('write_artifact')
                    ? 'write_artifact'
                    : null;
                if (salvageToolName) {
                  const blocks = prepareSalvagedCodeBlocks(
                    turnContent,
                    this.deps.activeCraftbookStep?.deliverableFile,
                  );
                  if (blocks.length > 0) {
                    codeBlockRepaired = blocks.map((b, i) => ({
                      id: `code-salvage-${turn}-${i}`,
                      type: 'function' as const,
                      function: {
                        name: salvageToolName,
                        arguments: JSON.stringify({ path: b.filename, content: b.content }),
                      },
                    }));
                    log.info(
                      `[llama-cpp] code-block-salvage: extracted ${blocks.length} ` +
                        `fenced block(s) from ${turnContent.length}-char ramble buffer ` +
                        `→ ${salvageToolName} (${blocks.map((b) => `${b.lang}:${b.filename}`).join(', ')})`,
                    );
                    this.emitWarning(
                      `The model wrote ${blocks.length === 1 ? 'a code block' : `${blocks.length} code blocks`} in chat instead of calling ${salvageToolName} — promoting them to actual file writes. Ask the model to use tools directly next time.`,
                    );
                    finishReason ??= 'ramble-recovered';
                    recoveredFromRamble = true;
                  }
                }
                if (
                  !recoveredFromRamble &&
                  immediateFileWriteTurn &&
                  knownToolNames.has('write_file')
                ) {
                  const salvaged = salvageImmediateFileWriteArgs(
                    turnContent,
                    prompt,
                    opts?.fileTurnIntent?.path,
                  );
                  if (salvaged) {
                    codeBlockRepaired = [
                      {
                        id: `immediate-write-salvage-${turn}`,
                        type: 'function',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify(salvaged),
                        },
                      },
                    ];
                    log.info(
                      `[llama-cpp] immediate-write-salvage: promoted ${turnContent.length}-char text buffer to write_file path=${salvaged.path} bytes=${salvaged.content.length}`,
                    );
                    this.emitWarning(
                      `The model wrote the file body in chat instead of calling write_file; promoting it to a workspace file at ${salvaged.path}.`,
                    );
                    finishReason ??= 'ramble-recovered';
                    recoveredFromRamble = true;
                  }
                }
                if (
                  !recoveredFromRamble &&
                  (scenarioFileRepairTurn || existingSourceEditTurn) &&
                  !askedQuestionThisTurn
                ) {
                  const modeLabel = scenarioFileRepairTurn
                    ? 'scenario-repair'
                    : 'existing-source-edit';
                  log.warn(
                    `[llama-cpp] ${modeLabel} ramble aborted after ${turnContent.length} chars; converting to no-mutation corrective instead of poisoning the session`,
                  );
                  finishReason ??= `${modeLabel}-ramble-nudged`;
                  recoveredFromRamble = true;
                }
                if (!recoveredFromRamble) {
                  throw new Error(
                    buildRambleAbortMessage({
                      providerLabel: '[llama-cpp]',
                      charCount: turnContent.length,
                      knownToolNames,
                      ...(this.deps.activeCraftbookStep?.deliverableFile
                        ? { deliverableFile: this.deps.activeCraftbookStep.deliverableFile }
                        : {}),
                      ...(this.deps.activeCraftbookStep?.deliverableIsArtifact
                        ? { deliverableIsArtifact: true }
                        : {}),
                    }),
                  );
                }
              }
            } else if (
              abortKind === 'post-reasoning-silent' ||
              abortKind === 'post-reasoning-runaway'
            ) {
              // Engine emitted `reasoning-budget: deactivated (natural
              // end)` and then either produced nothing for 30s
              // (`-silent`) or ruminated on `reasoning_content` past the
              // streak cap without acting (`-runaway`). Default
              // streaming-idle (5 min) would catch the silent case too,
              // but slowly. Throw an actionable message so the manager's
              // continuation path can re-prompt with "you finished
              // thinking but produced nothing — act now or write what you
              // have." Wild-caught squisq-review;
              // `reasoning_content` accounting was added later.
              //
              // Report MEASURED numbers instead of the old "context is
              // probably full" guess — that guess sent debuggers down the
              // wrong path on the gemma4-12b case where the prompt was
              // only ~12% of the window. `fillNote` states the real
              // context fill; `reasoningNote` states how much private
              // reasoning streamed off-channel before the abort.
              const ctxTokens = this.deps.numCtx;
              const promptTokens = lastUsage?.prompt_tokens;
              const fillNote =
                promptTokens && ctxTokens
                  ? ` Prompt was ${promptTokens} tok (~${Math.round(
                      (promptTokens / ctxTokens) * 100,
                    )}% of the ${ctxTokens}-tok window), so context was ${
                      promptTokens / ctxTokens >= 0.85 ? 'indeed near full' : 'NOT near full'
                    }.`
                  : '';
              const reasoningNote =
                postReasoningReasoningChars > 0
                  ? ` After signalling it was done thinking, the engine streamed ${postReasoningReasoningChars} more chars of private reasoning — it ruminated off-channel instead of emitting content or a tool call (raise the model's thinkingBudget or simplify the step).`
                  : '';
              if (abortKind === 'post-reasoning-runaway') {
                throw new Error(
                  `[llama-cpp] post-reasoning runaway — the model signalled it finished thinking, then kept emitting private reasoning for ${
                    POST_REASONING_REASONING_CAP_MS / 1000
                  }s without producing any visible content or tool call. Aborting so the orchestrator can re-prompt.${reasoningNote}${fillNote} Received ${turnContent.length} chars of visible content.`,
                );
              }
              throw new Error(
                `[llama-cpp] post-reasoning silent stall — the model finished its thinking phase but produced no visible content or tool call within ${POST_REASONING_WATCHDOG_MS / 1000}s. Aborting this turn so the orchestrator can re-prompt.${reasoningNote}${fillNote} Received ${turnContent.length} chars of visible content before the silence.`,
              );
            } else if (abortKind === 'idle') {
              // Same idle-abort branches as the fetch-level catch
              // above. The streaming body can also throw AbortError when
              // the watchdog fires after the fetch has already returned
              // — that's the case a captured transcript hit (fetch
              // returned 200 + a stream that went silent).
              if (idlePhase === 'pre-first-byte') {
                throw new Error(
                  `[llama-cpp] no generated tokens after ${Math.round(preFirstByteIdleMs / 1000)}s; aborting (model likely still loading, or prompt prefill never finished${firstByteAt !== null ? ' — the wire was alive, but only framing pulses arrived' : ''}). Try retrying with a shorter prompt; if it persists, the engine may need a restart.`,
                );
              }
              const sinceFirstByte =
                firstByteAt !== null ? Math.round((Date.now() - firstByteAt) / 1000) : null;
              const sinceLastChunk =
                lastChunkAt !== null ? Math.round((Date.now() - lastChunkAt) / 1000) : null;
              const stats =
                sinceFirstByte !== null && sinceLastChunk !== null
                  ? `received ${turnContent.length} chars in ${sinceFirstByte}s before going silent for ${sinceLastChunk}s`
                  : `received ${turnContent.length} chars before stalling`;
              // Salvage path: if we received real content before the
              // stall, commit it as the assistant turn rather than
              // discarding the whole buffer. The orchestrator gets a
              // visible reply with a warning attached, the next turn
              // can react to it, and the user isn't staring at an
              // empty bubble after a multi-minute generation. Only
              // applies when there's actual buffered text — empty
              // turnContent (post-reasoning-silent class) still throws.
              if (turnContent.length > 0) {
                this.emitWarning(
                  `Stream went silent ${sinceLastChunk ?? '?'}s mid-generation; salvaging the ${turnContent.length} chars that arrived before the stall. Take a smaller next step.`,
                );
                finishReason ??= 'idle-stall-salvaged';
                recoveredFromIdleStall = true;
              } else {
                throw new Error(
                  `[llama-cpp] no output for ${Math.round(streamingIdleMs / 1000)}s mid-stream; aborting (${stats}).`,
                );
              }
            } else {
              throw turnTimeoutError();
            }
          }
          if (!recoveredFromRamble && !recoveredFromIdleStall) throw err;
        } finally {
          cleanupTurn();
          this.deps.markUsed();
        }
        if (this.activeTrace) {
          const usage = iterationUsage as {
            prompt_tokens: number;
            completion_tokens: number;
            cache_n?: number;
          } | null;
          this.activeTrace({
            kind: 'model_call',
            at: requestStartedAt,
            durationMs: Date.now() - requestStartedAt,
            ...(turnReasoning ? { reasoning: turnReasoning } : {}),
            ...(finishReason ? { finishReason } : {}),
            ...(usage
              ? {
                  usage: {
                    promptTokens: usage.prompt_tokens,
                    completionTokens: usage.completion_tokens,
                    ...(usage.cache_n !== undefined ? { cachedTokens: usage.cache_n } : {}),
                  },
                }
              : {}),
          });
        }

        thinkingOffRetryPending = false;
        if (visibleReplyCap !== null) {
          this.lastTurnFinish = {
            reason: finishReason === 'length' ? 'length' : 'stop',
            maxTokens: visibleReplyCap,
          };
        }
        if (!forcedProseTrapped && heldForcedProse) {
          visibleStream.push(heldForcedProse);
          heldForcedProse = '';
        }
        visibleStream.flush();
        if (engineStreamFailure !== null) throw engineStreamFailure;
        if (degenerateRun !== null) {
          throw await this.degenerateEngineOutputError({
            kind: 'repeated-output',
            ...degenerateRun,
            ...(opts?.queue?.sessionId ? { sessionId: opts.queue.sessionId } : {}),
          });
        }
        if (iterationDraft !== null && this.deps.provider.judgeDraftAcceptance) {
          const verdict = this.deps.provider.judgeDraftAcceptance(iterationDraft);
          if (verdict.sick) {
            throw await this.degenerateEngineOutputError({
              kind: 'draft-collapse',
              drafted: verdict.drafted,
              accepted: verdict.accepted,
              baseline: verdict.baseline,
              ...(opts?.queue?.sessionId ? { sessionId: opts.queue.sessionId } : {}),
            });
          }
        }
        let thinkingStoppedEmpty = false;
        if (
          thinkingBudgetOverrunTokens === null &&
          finishReason !== 'length' &&
          turnContent.trim().length === 0 &&
          !sawStructuredToolSignal &&
          thinkingStoppedAtEngineBudget(
            body,
            reopenedThinkingLimit,
            iterationUsage?.completion_tokens,
          )
        ) {
          thinkingBudgetOverrunTokens = iterationUsage?.completion_tokens ?? 0;
          thinkingStoppedEmpty = true;
        }
        if (thinkingBudgetOverrunTokens !== null) {
          log.info(
            thinkingStoppedEmpty
              ? `[llama-cpp] reply stopped empty where the engine ended thinking at its budget model=${this.deps.model ?? 'unknown'} budget=${String(body.reasoning_budget_tokens)} decodedTokens=${thinkingBudgetOverrunTokens} → retrying iteration ${turn} with thinking off`
              : thinkingReopened
                ? `[llama-cpp] thinking resumed after the engine ended it at its budget model=${this.deps.model ?? 'unknown'} limit=${reopenedThinkingLimit} decodedTokens=${thinkingBudgetOverrunTokens} → retrying iteration ${turn} with thinking off`
                : `[llama-cpp] thinking budget enforced client-side model=${this.deps.model ?? 'unknown'} budget=${clientThinkingBudget} reasoningTokens≈${thinkingBudgetOverrunTokens} → retrying iteration ${turn} with thinking off`,
          );
          // Keep what already streamed live in the reasoning expander.
          this.lastTurnReasoning =
            this.lastTurnReasoning.length > 0
              ? `${this.lastTurnReasoning}\n\n${turnReasoning}`
              : turnReasoning;
          this.pushMessage({
            role: 'user',
            content: buildThinkingBudgetCorrective(
              Array.isArray(body.tools) && body.tools.length > 0,
            ),
          });
          thinkingOffRetryPending = true;
          // Re-issue the same iteration: the next index would pick up
          // `continuationMaxTokens`, and a wrap-up cap can truncate the very
          // tool call this retry exists to get. Bounded — a thinking-off
          // request has no client budget and no reopen limit, so it cannot
          // land here again.
          turn -= 1;
          continue;
        }
        if (forcedProseTrapped) {
          // Same transcript, no corrective: the model never saw the discarded
          // prose, and unforced it can end its turn, after which the ordinary
          // salvage and no-call correctives apply. Bounded: with the flag set,
          // forceToolChoice no longer forces, so this cannot fire again.
          this.forcedToolChoiceTrapsProse = true;
          log.warn(
            `[llama-cpp] tool_choice=required trapped model=${this.deps.model ?? 'unknown'} in prose (${turnContent.length} chars, no call) → re-issuing iteration ${turn} unforced; later rescues in this session stay unforced`,
          );
          turn -= 1;
          continue;
        }

        if (engineStreamError !== null) {
          // When nothing reached us, no salvage layer has bytes to work on:
          // the only recovery is to regenerate on a surface the engine's
          // parser accepts. Wild-caught on gemma4-31b / schema-migration: a
          // read_file-only refresh surface, a complete, correct `write_file`
          // for the missing test file, and all 4096 tokens discarded three
          // turns running while the provider reported "no mutation".
          const wholeGenerationDropped =
            turnContent.trim().length === 0 && !sawStructuredToolSignal;
          const widened =
            wholeGenerationDropped &&
            !wireSurfaceWidenedAfterRejection &&
            isLlamaServerOutputFormatRejection(engineStreamError)
              ? widenWireToolSurface(requestTools, tools)
              : null;
          if (widened && this.turnPolicy.retry('malformed', 'engine-output-format-rejected')) {
            wireSurfaceWidenedAfterRejection = true;
            widenNextWireSurface = true;
            log.warn(
              `[llama-cpp] llama-server discarded the whole generation (${engineStreamError}) on a narrowed tool surface [${
                requestTools?.map((tool) => chatCompletionToolName(tool)).join(',') ?? ''
              }]; resending once with the turn's full tool surface`,
            );
            continue;
          }
          log.warn(`[llama-cpp] llama-server stream error: ${engineStreamError}`);
          if (wholeGenerationDropped) {
            this.emitWarning(
              "The on-device engine rejected the model's output as unparseable and discarded it, so nothing from that attempt could be used.",
            );
          }
        }

        let toolCalls = toolCallAccumulator.finalize();
        // Merge any code-block salvage synthesized in the ramble-abort
        // path above. It only populates when no structured calls fired,
        // so this is additive; making `toolCalls` non-empty also
        // correctly short-circuits the prose-shaped salvage below.
        if (codeBlockRepaired.length > 0) {
          toolCalls = [...toolCalls, ...codeBlockRepaired];
        }
        if (toolCalls.length === 0 && shouldPromoteCompletedCodeBlock(turnContent)) {
          const knownToolNames = collectKnownToolNames();
          const salvageToolName = knownToolNames.has('write_file')
            ? 'write_file'
            : knownToolNames.has('write_artifact')
              ? 'write_artifact'
              : null;
          if (salvageToolName) {
            const blocks = prepareSalvagedCodeBlocks(
              turnContent,
              this.deps.activeCraftbookStep?.deliverableFile,
            );
            if (blocks.length > 0) {
              toolCalls = blocks.map((b, i) => ({
                id: `code-complete-salvage-${turn}-${i}`,
                type: 'function' as const,
                function: {
                  name: salvageToolName,
                  arguments: JSON.stringify({ path: b.filename, content: b.content }),
                },
              }));
              log.info(
                `[llama-cpp] code-block-salvage: promoted ${blocks.length} completed-turn fenced block(s) ` +
                  `→ ${salvageToolName} (${blocks.map((b) => `${b.lang}:${b.filename}`).join(', ')})`,
              );
              this.emitWarning(
                `The model wrote ${blocks.length === 1 ? 'a code block' : `${blocks.length} code blocks`} in chat instead of calling ${salvageToolName} — promoting them to actual file writes.`,
              );
            }
          }
        }
        // Prose-document salvage — the unfenced sibling of the block
        // above. A review/report deliverable is markdown all the way
        // down, so the model never fences it and the whole buffer would
        // otherwise stay in chat where the step's gate cannot see it.
        // Only runs on a turn the model ended itself with a complete
        // document; `finishReason === 'length'` is a truncation.
        if (toolCalls.length === 0 && !rambleAborted && finishReason !== 'length') {
          const knownToolNames = collectKnownToolNames();
          const deliverable = this.deps.activeCraftbookStep?.deliverableFile;
          const salvageToolName = this.deps.activeCraftbookStep?.deliverableIsArtifact
            ? knownToolNames.has('write_artifact')
              ? 'write_artifact'
              : null
            : knownToolNames.has('write_file')
              ? 'write_file'
              : null;
          const document = salvageToolName
            ? prepareSalvagedProseDocument({
                text: turnContent,
                deliverableFile: deliverable,
                streamComplete: true,
              })
            : null;
          if (document && salvageToolName && deliverable) {
            toolCalls = [
              {
                id: `prose-doc-salvage-${turn}`,
                type: 'function' as const,
                function: {
                  name: salvageToolName,
                  arguments: JSON.stringify({ path: deliverable, content: document }),
                },
              },
            ];
            log.info(
              `[llama-cpp] prose-document-salvage: promoted ${document.length}-char markdown ` +
                `buffer to ${salvageToolName} path=${deliverable}`,
            );
            this.emitWarning(
              `The model wrote ${deliverable} in chat instead of calling ${salvageToolName} — promoting it to a real write.`,
            );
          }
        }
        this.turnPolicy.checkpoint();
        let unknownCall: { wanted: string; suggestion: string | null } | null = null;
        let malformedStructuredCallIds = new Set<string>();
        let malformedStructuredCallPaths = new Map<string, string>();
        if (toolCalls.length > 0) {
          const normalized = normalizeMalformedStructuredToolCalls(
            toolCalls,
            collectKnownToolNames(),
            // A malformed write at the output ceiling is not repairable: the
            // missing JSON tail may also be missing file bytes. Executing the
            // loose prefix can silently replace a complete file with a
            // truncated one. Valid, fully parseable calls remain eligible.
            finishReason !== 'length',
          );
          toolCalls = normalized.toolCalls;
          malformedStructuredCallIds = new Set(normalized.sanitizedIds);
          malformedStructuredCallPaths = normalized.sanitizedPaths;
          for (const r of normalized.repaired) {
            log.info(
              `[llama-cpp] repaired malformed structured ${r.name} args (path=${r.path}, content=${r.bytes} bytes)`,
            );
          }
          if (normalized.sanitized.length > 0) {
            log.info(
              `[llama-cpp] sanitized malformed structured tool args: ${normalized.sanitized.join(', ')}`,
            );
            if (finishReason === 'length') {
              // Folding earlier turns helps only when the window cut the call
              // short. When the request's own output ceiling did, the retry
              // meets the same ceiling, and the fold has thrown away history
              // and the cached prefix for nothing: in the eval logs 34 of 50
              // mid-turn compactions came from here, at 10-17% of the window,
              // each telling the person the context had been compacted "so
              // the current turn could continue".
              const cutByWindow = this.outputCutByWindow(iterationUsage);
              const recovered = cutByWindow && (await this.maybeCompactMidLoop({ force: true }));
              if (
                recovered ||
                this.condenseInTurnToolResults() > 0 ||
                (cutByWindow && this.foldEarlierTurnSteps())
              ) {
                // The cut-off call was never committed or executed. Retry
                // from the shorter prompt so the model can emit complete
                // arguments instead of turning `{}` into a fake validation
                // failure.
                continue;
              }
              this.emitWarning(
                'The model hit its output limit in the middle of a tool call. The incomplete call was not executed; reduce the request scope or increase the on-device context/output limits before retrying.',
              );
            }
          }
        }
        // Tracks ids of calls synthesized by the truncation salvage
        // stage — their tool results get an `append_to_file` continuation
        // hint appended via {@link appendTruncationHintToToolResult}.
        // Lives for one tool-loop iteration. Mirrors MLX's same-named
        // variable.
        const truncatedCallIds = new Set<string>();

        // Prose-shaped tool-call salvage. Small models on llama.cpp
        // sometimes treat tool-call emission as decoration — they
        // write `name(args)` in a markdown code block instead of
        // emitting a structured tool_calls event. If nothing fired
        // through the structured stream but the streamed text
        // contains a recognizable call shape, promote it. Strict
        // gating (known-tools set + JSON parse) prevents false
        // positives on legitimate prose. Shared with MLX + Ollama.
        if (toolCalls.length === 0 && turnContent.length > 0) {
          const knownToolNames = collectKnownToolNames();
          const gemmaNativeSalvaged = findGemmaNativeToolCallSpans(turnContent, knownToolNames);
          const proseSalvaged =
            gemmaNativeSalvaged.length > 0
              ? []
              : findProseToolCallSpans(turnContent, knownToolNames);
          // Anthropic-style XML tag form (`<browser_navigate url="..." />`).
          // Qwen 3.6 27B emits this when it's been told `<|tool_call|>`
          // markup is wrong — it picks the next-most-familiar tool-use
          // shape from training data. Run before the JSON envelope
          // salvage so a tag like `<list_projects />` doesn't get
          // mis-parsed by the JSON walker.
          const xmlTagSalvaged =
            gemmaNativeSalvaged.length > 0 || proseSalvaged.length > 0
              ? []
              : findXmlTagToolCallSpans(turnContent, knownToolNames);
          // Anthropic-style `<function_calls><invoke name="X">...</invoke></function_calls>`
          // markup. Wild-caught on Qwen 3.6 27B *after* the simpler
          // self-closing XML form was salvaged away — the model picks
          // its second-most-familiar shape from training (the literal
          // Claude tool-use XML). Parameters arrive as nested
          // `<parameter name="K">value</parameter>` elements.
          const claudeInvokeSalvaged =
            gemmaNativeSalvaged.length > 0 || proseSalvaged.length > 0 || xmlTagSalvaged.length > 0
              ? []
              : findClaudeInvokeToolCallSpans(turnContent, knownToolNames);
          // Hermes-2-Pro / Functionary `<function=NAME><parameter=K>V</parameter></function>`
          // markup, often wrapped in Qwen's canonical `<tool_call>` envelope
          // (since Qwen 3.6 has been trained on both corpora and at heavy
          // quant mixes them).
          const hermesSalvaged =
            gemmaNativeSalvaged.length > 0 ||
            proseSalvaged.length > 0 ||
            xmlTagSalvaged.length > 0 ||
            claudeInvokeSalvaged.length > 0
              ? []
              : findHermesFunctionToolCallSpans(turnContent, knownToolNames);
          // Shell-style `<tool_call>name key="value"` per line, no
          // closing tag, no JSON envelope. Wild-caught on Qwen 3.6
          // 27B as the next-most-familiar shape after the Anthropic
          // invoke form was closed off — apparently a degraded form
          // of Qwen's canonical `<tool_call>...JSON...</tool_call>`
          // template where the JSON wrapper got dropped.
          const shellSalvaged =
            proseSalvaged.length > 0 ||
            gemmaNativeSalvaged.length > 0 ||
            xmlTagSalvaged.length > 0 ||
            claudeInvokeSalvaged.length > 0 ||
            hermesSalvaged.length > 0
              ? []
              : findShellToolCallSpans(turnContent, knownToolNames);
          // Walk the streamed text for *every* JSON envelope (Qwen et al
          // sometimes chain several back-to-back) AND for a truncated
          // tail (model stopped mid-call when it ran out of output
          // budget). Previously we only promoted the first envelope; the
          // rest stayed as visible text and never fired.
          const envelopeSalvaged =
            proseSalvaged.length > 0 ||
            gemmaNativeSalvaged.length > 0 ||
            xmlTagSalvaged.length > 0 ||
            claudeInvokeSalvaged.length > 0 ||
            hermesSalvaged.length > 0 ||
            shellSalvaged.length > 0
              ? []
              : parseJsonEnvelopeToolCalls(turnContent, knownToolNames);
          const envelopeTruncated =
            proseSalvaged.length > 0 ||
            gemmaNativeSalvaged.length > 0 ||
            xmlTagSalvaged.length > 0 ||
            claudeInvokeSalvaged.length > 0 ||
            hermesSalvaged.length > 0 ||
            shellSalvaged.length > 0
              ? null
              : findTruncatedJsonEnvelope(turnContent, knownToolNames);
          const uncutContent = turnContent;
          if (gemmaNativeSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${gemmaNativeSalvaged.length} Gemma-native tool call(s): ` +
                `${gemmaNativeSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = gemmaNativeSalvaged.map((parsed, idx) => ({
              id: `gemma-native-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            turnContent = stripGemmaNativeToolCallsFromText(turnContent, gemmaNativeSalvaged);
          } else if (proseSalvaged.length > 0) {
            // Successful salvage — the tool fires correctly through
            // the returned `toolCalls`. No yellow toast; salvage IS
            // the success case and a warning every time trains users
            // to ignore the channel.
            log.info(
              `[llama-cpp] salvaged ${proseSalvaged.length} prose-shaped tool call(s): ` +
                `${proseSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = proseSalvaged.map((parsed, idx) => ({
              id: `prose-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            // Strip every salvaged prose body so the persisted bubble
            // doesn't show the calls as decoration alongside the
            // actual tool widgets.
            turnContent = stripProseToolCallsFromText(turnContent, proseSalvaged);
          } else if (xmlTagSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${xmlTagSalvaged.length} XML-tag tool call(s): ` +
                `${xmlTagSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = xmlTagSalvaged.map((parsed, idx) => ({
              id: `xml-tag-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            turnContent = stripXmlTagToolCallsFromText(turnContent, xmlTagSalvaged);
          } else if (claudeInvokeSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${claudeInvokeSalvaged.length} Claude-invoke tool call(s): ` +
                `${claudeInvokeSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = claudeInvokeSalvaged.map((parsed, idx) => ({
              id: `claude-invoke-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            turnContent = stripClaudeInvokeToolCallsFromText(turnContent, claudeInvokeSalvaged);
          } else if (hermesSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${hermesSalvaged.length} Hermes-style tool call(s): ` +
                `${hermesSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = hermesSalvaged.map((parsed, idx) => ({
              id: `hermes-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            turnContent = stripHermesFunctionToolCallsFromText(turnContent, hermesSalvaged);
          } else if (shellSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${shellSalvaged.length} shell-style tool call(s): ` +
                `${shellSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = shellSalvaged.map((parsed, idx) => ({
              id: `shell-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
            turnContent = stripShellToolCallsFromText(turnContent, shellSalvaged);
          } else if (envelopeSalvaged.length > 0) {
            log.info(
              `[llama-cpp] salvaged ${envelopeSalvaged.length} JSON-envelope tool call(s): ` +
                `${envelopeSalvaged.map((c) => c.name).join(', ')}`,
            );
            toolCalls = envelopeSalvaged.map((parsed, idx) => ({
              id: `json-envelope-repair-${Date.now()}-${idx}`,
              type: 'function' as const,
              function: {
                name: parsed.name,
                arguments: JSON.stringify(parsed.arguments),
              },
            }));
          }
          if (envelopeSalvaged.length > 0 || envelopeTruncated) {
            turnContent = stripJsonEnvelopesFromText(
              turnContent,
              envelopeSalvaged,
              envelopeTruncated?.matchStart,
            );
          }
          // Repair and immediate-write surfaces ask for exactly one call and
          // end the turn once a mutation lands so validation can run. A
          // second recovered call was composed after the model had already
          // finished — gemma4-31b wrote the test file, then "**Wait**, I
          // still need MIGRATION.md" — so it would skip that validation and
          // is the likeliest to be cut off.
          if (toolCalls.length > 1 && (scenarioFileRepairTurn || immediateFileWriteTurn)) {
            log.info(
              `[llama-cpp] single-call surface: executing the first of ${toolCalls.length} salvaged calls; dropped ${toolCalls
                .slice(1)
                .map((call) => call.function.name)
                .join(', ')}`,
            );
            toolCalls = toolCalls.slice(0, 1);
          }
          // Hide unrecognized-name JSON envelopes from the bubble too
          // — the next loop iteration (when the corrective nudge is
          // wired in) will retry; surfacing the failed first attempt
          // as raw JSON in the user's view is just noise.
          if (toolCalls.length === 0 && !envelopeTruncated) {
            const miss =
              findUnrecognizedToolEnvelope(turnContent, knownToolNames) ??
              findUnrecognizedFunctionMarkup(turnContent, knownToolNames);
            unknownCall = miss;
            if (
              miss &&
              'matchStart' in miss &&
              typeof miss.matchStart === 'number' &&
              'matchEnd' in miss &&
              typeof miss.matchEnd === 'number'
            ) {
              turnContent = stripJsonEnvelopesFromText(turnContent, [
                { matchStart: miss.matchStart, matchEnd: miss.matchEnd },
              ]);
            }
          }
          // Layer 3 — truncation-with-partial-args salvage. When the
          // model started a write-shaped call but the stream cut off
          // mid-content, land the partial bytes anyway and tag the
          // synthesized call so the tool-result auto-continuation
          // hint fires. Shared with MLX + Ollama providers via
          // {@link salvageWriteShapedTruncation}. Only runs when no
          // other salvage path produced a call this iteration.
          if (toolCalls.length === 0) {
            const salvage = salvageWriteShapedTruncation(
              envelopeTruncated ? uncutContent : turnContent,
              knownToolNames,
              `truncated-salvage-llama-cpp-${Date.now()}`,
            );
            if (salvage.synthesizedCall) {
              const s = salvage.synthesizedCall;
              toolCalls = [
                {
                  id: s.id,
                  type: 'function' as const,
                  function: {
                    name: s.name,
                    arguments: JSON.stringify(s.argsObject),
                  },
                },
              ];
              truncatedCallIds.add(s.id);
              log.info(
                `[llama-cpp] salvaged truncated ${s.name} call (path=${s.argsObject.path}, partial=${s.argsObject.content.length} bytes) — continuation hint will fire on the tool result`,
              );
              turnContent = salvage.strippedContent;
            }
          }
          if (envelopeTruncated && toolCalls.length === 0) {
            log.info(`[llama-cpp] truncated JSON-envelope tool call: ${envelopeTruncated.wanted}`);
            this.emitWarning(
              `The model's last tool call (\`${envelopeTruncated.wanted}\`) was cut off mid-stream and was skipped. Try again — or raise the output token cap if this happens often.`,
            );
          } else if (toolCalls.length === 0) {
            // Prose-shaped truncation — `name(args` with no closing paren.
            const proseTruncated = findTruncatedProseToolCall(turnContent, knownToolNames);
            if (proseTruncated) {
              log.info(`[llama-cpp] truncated prose tool call: ${proseTruncated.wanted}`);
              this.emitWarning(
                `The model started calling \`${proseTruncated.wanted}\` but was cut off mid-args. It likely spent its output budget on reasoning before reaching the tool call. Try again — or raise the output token cap.`,
              );
            }
          }
        }
        if (toolCalls.length === 0 && unknownCall) {
          if (this.turnPolicy.retry('malformed', `u:${unknownCall.wanted.toLowerCase()}`)) {
            this.pushMessage({
              role: 'user',
              content: buildUnknownToolNudge(
                unknownCall.wanted,
                unknownCall.suggestion,
                collectKnownToolNames(),
                new Map(),
              ),
            });
            continue;
          }
          this.emitWarning(
            'The model could not call an available tool after bounded recovery. No tool ran.',
          );
          return fullText;
        }
        // Every markup salvage format above is a flat KEY→text map, so a
        // parameter declared `object`/`array` arrives as a string. Repair
        // against the declared schema at the one point all salvage paths
        // converge. Schema-gated: a genuine string argument (a JSON
        // file's `content`) is never reinterpreted.
        {
          const coerced = coerceToolCallArgs(toolCalls, (n) => toolArgSchemas.get(n));
          for (const r of coerced.repaired) {
            log.info(`[llama-cpp] repaired flattened arg(s) on ${r.name}: ${r.paths.join(', ')}`);
          }
          // After coercion, so two spellings of the same arguments compare equal.
          const collapsed = collapseDuplicateToolCalls(coerced.calls);
          for (const d of collapsed.dropped) {
            log.info(
              `[llama-cpp] collapsed ${d.count} duplicate ${d.name} call(s) emitted in this generation`,
            );
          }
          toolCalls = collapsed.calls as typeof toolCalls;
        }
        // Always pull `<think>…</think>` reasoning out of the visible
        // commit and stash the captured trace so the chat bubble can
        // render it behind a collapsed expander instead of dropping it.
        let stepReasoning = turnReasoning;
        {
          const split = extractReasoningWithProfile(turnContent, this.deps.profile);
          turnContent = split.visible;
          stepReasoning ||= split.reasoning ?? '';
          if (split.reasoning) {
            this.lastTurnReasoning =
              this.lastTurnReasoning.length > 0
                ? `${this.lastTurnReasoning}\n\n${split.reasoning}`
                : split.reasoning;
          }
          // Separate-channel reasoning (SSE `reasoning_content`, ds4-style)
          // joins the same captured trace. Mutually exclusive with inline
          // `<think>` per model family, so no double-count in practice.
          if (turnReasoning.length > 0) {
            this.lastTurnReasoning =
              this.lastTurnReasoning.length > 0
                ? `${this.lastTurnReasoning}\n\n${turnReasoning}`
                : turnReasoning;
          }
        }

        const stepReasoningDetails = reasoningDetails?.result();
        const replayedReasoning = {
          ...(this.replaysReasoning && stepReasoning ? { reasoning_content: stepReasoning } : {}),
          ...(stepReasoningDetails ? { reasoning_details: stepReasoningDetails } : {}),
        };

        // Preserve the exact visible bytes DS4 sampled before a tool call.
        // `foldPreToolPreamble` intentionally removes that narration from the
        // user-facing answer, but DS4 token-compares the next request against
        // its live KV. Replaying the folded content makes the request diverge
        // at the assistant tail even when `reasoning_content` and DSML are
        // otherwise byte-identical, forcing a disk-checkpoint refill. Keep the
        // raw content only in DS4's internal assistant tool-call transcript;
        // `fullText` below still receives the folded form.
        const replayTurnContent = turnContent;

        // Auto-fold pre-tool preamble for verbose-family models. When
        // the turn produced tool calls, the visible text the model
        // emitted (untagged) is almost always reasoning — "Let me
        // navigate to the URL", "I should use browser_navigate". The
        // user's substantive answer comes after the tool runs, in the
        // next iteration of the tool loop. Cf.
        // {@link foldPreToolPreamble} for the gating rationale.
        turnContent = foldPreToolPreamble({
          text: turnContent,
          toolCallsFired: toolCalls.length > 0,
          modelLeaksReasoning: profileHasBehavior(this.deps.profile, 'turn.preamble-folding'),
          askedQuestionThisTurn,
        });

        if (
          toolCalls.length === 0 &&
          scenarioFileRepairTurn &&
          prerequisiteRepairReadsPending &&
          !askedQuestionThisTurn
        ) {
          prerequisiteRepairNoProgressNudges += 1;
          if (prerequisiteRepairNoProgressNudges > PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT) {
            throw new Error(
              `[llama-cpp] prerequisite source-read repair ended without reading the remaining source(s) after ${PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT} corrective nudge(s): ${remainingPrerequisiteReadPaths.join(', ')}`,
            );
          }
          const nudge = buildPrerequisiteRepairReadNudge({
            remainingPaths: remainingPrerequisiteReadPaths,
            noProgressNudges: prerequisiteRepairNoProgressNudges,
          });
          log.warn(
            `[llama-cpp] scenario-repair prerequisite-read no-progress corrective ${prerequisiteRepairNoProgressNudges}/${PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT}`,
          );
          this.pushMessage({ role: 'user', content: nudge });
          continue;
        }

        if (
          toolCalls.length === 0 &&
          directFileWorkTurn &&
          directFileWorkPrerequisiteReadsPending &&
          !askedQuestionThisTurn
        ) {
          directFileWorkPrerequisiteNoProgressNudges += 1;
          if (directFileWorkPrerequisiteNoProgressNudges > PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT) {
            throw new Error(
              `[llama-cpp] direct file-work turn ended without reading the remaining source(s) after ${PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT} corrective nudge(s): ${remainingDirectFileWorkPrerequisiteReadPaths.join(', ')}`,
            );
          }
          const nudge = buildDirectFileWorkPrerequisiteReadNudge({
            remainingPaths: remainingDirectFileWorkPrerequisiteReadPaths,
            noProgressNudges: directFileWorkPrerequisiteNoProgressNudges,
          });
          log.warn(
            `[llama-cpp] direct-file-work prerequisite-read no-progress corrective ${directFileWorkPrerequisiteNoProgressNudges}/${PREREQUISITE_REPAIR_NO_PROGRESS_LIMIT}`,
          );
          this.pushMessage({ role: 'user', content: nudge });
          continue;
        }

        if (
          toolCalls.length === 0 &&
          (scenarioFileRepairTurn || existingSourceEditTurn) &&
          !scenarioRepairMutationSucceeded &&
          !existingSourceEditMutationSucceeded &&
          !askedQuestionThisTurn
        ) {
          const noMutationNudges = this.turnPolicy.requireProgressRetry();
          if (scenarioFileRepairTurn) scenarioRepairNoMutationNudges = noMutationNudges;
          else existingSourceEditNoMutationNudges = noMutationNudges;
          if (
            scenarioFileRepairTurn &&
            noMutationNudges === 1 &&
            scenarioRepairReadOnlyCalls > 0 &&
            !isGemmaChannelProfile(this.deps.profile)
          ) {
            scenarioRepairDiagnosticReadRetryPending = true;
          }
          const readOnlyCallsForNudge = scenarioFileRepairTurn
            ? scenarioRepairReadOnlyCalls
            : existingSourceEditReadOnlyCalls;
          const readFilePathsForNudge = scenarioFileRepairTurn
            ? scenarioRepairReadFilePaths
            : existingSourceEditReadFilePaths;
          const nudge = buildScenarioRepairNoMutationNudge(collectKnownToolNames(), {
            readOnlyCalls: readOnlyCallsForNudge,
            readFilePaths: readFilePathsForNudge,
            failedMutationCalls: scenarioFileRepairTurn
              ? scenarioRepairFailedMutationCalls
              : existingSourceEditFailedMutationCalls,
            noMutationNudges,
          });
          log.warn(
            `[llama-cpp] ${scenarioFileRepairTurn ? 'scenario-repair' : 'existing-source-edit'} no-mutation corrective ${noMutationNudges}/${SCENARIO_FILE_REPAIR_NO_MUTATION_LIMIT}`,
          );
          this.pushMessage({ role: 'user', content: nudge });
          continue;
        }
        if (
          toolCalls.length === 0 &&
          immediateFileWriteTurn &&
          !fileWrites.anyLanded &&
          !askedQuestionThisTurn
        ) {
          pushImmediateFileWriteNoMutationCorrective();
          continue;
        }
        if (
          toolCalls.length === 0 &&
          directFileWorkTurn &&
          !directFileWorkMutationSucceeded &&
          !askedQuestionThisTurn
        ) {
          pushDirectFileWorkNoMutationCorrective();
          continue;
        }

        // Append to fullText AFTER every salvage path has had its turn
        // at stripping. Earlier ordering meant the un-stripped prose /
        // envelope / reasoning text still landed in the persisted
        // assistant message even though the salvage worked.
        fullText = appendRoundText(fullText, turnContent);

        // External tool capture: when the model invoked any caller-
        // supplied external tool, halt the loop and surface ALL
        // pending calls (external + bridge) to the caller. Bridge
        // calls in the same turn go unexecuted — the caller (the
        // `/v1/chat/completions` route) takes the next turn and
        // decides how to satisfy each.
        if (
          toolCalls.length > 0 &&
          toolCalls.some((tc) => this.externalToolNames.has(tc.function.name))
        ) {
          this.capturedCalls = toolCalls.map((tc) => ({
            id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
          }));
          // Commit the assistant turn so a follow-up sendAndWait sees
          // a coherent transcript even though we're halting here.
          this.pushMessage({
            role: 'assistant',
            content: (this.replaysReasoning ? replayTurnContent : turnContent) || null,
            tool_calls: toolCalls,
            ...replayedReasoning,
          });
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs: Date.now() - start,
              }),
            );
          }
          return fullText;
        }

        if (toolCalls.length === 0) {
          // Normal turn end — commit assistant message, emit usage, return.
          this.pushMessage({
            role: 'assistant',
            content: turnContent,
            ...replayedReasoning,
          });
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
            // Per-turn telemetry for the UI engine pill and fitness probe.
            // Prefer llama-server's own decode-loop timing. Re-deriving from
            // `completion_tokens / (end - first streamed token)` overstates
            // thinking models because completion_tokens includes private
            // reasoning the server may finish before it emits any SSE delta.
            // Keep the wall-clock estimate only for older servers that omit
            // the timings block.
            const generationMs =
              firstTokenAt !== null ? Math.max(1, Date.now() - firstTokenAt) : durationMs;
            const wallTokensPerSec =
              lastUsage.completion_tokens > 0 && generationMs > 0
                ? lastUsage.completion_tokens / (generationMs / 1000)
                : undefined;
            const tokensPerSec = lastUsage.predicted_per_second ?? wallTokensPerSec;
            this.emitTurnStats({
              provider: 'llama-cpp',
              promptTokens: lastUsage.prompt_tokens,
              completionTokens: lastUsage.completion_tokens,
              durationMs,
              ...(firstTokenAt !== null ? { ttftMs: Math.max(0, firstTokenAt - start) } : {}),
              ...(lastUsage.prompt_per_second !== undefined
                ? { promptTokensPerSec: lastUsage.prompt_per_second }
                : {}),
              ...(lastUsage.cache_n !== undefined ? { cachedPromptTokens: lastUsage.cache_n } : {}),
              ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
            });
          }
          // Surface a warning when the model was truncated by the
          // output length cap. Mirrors Ollama's `num_predict` warning.
          if (finishReason === 'length') {
            this.lastTurnCutOff = true;
            this.emitWarning(
              'Model output was cut off at the length limit. The last turn may be incomplete.',
            );
          }
          return fullText;
        }

        // Tool loop: commit assistant's tool_calls message, invoke each,
        // append tool-output messages, iterate.
        this.pushMessage({
          role: 'assistant',
          content: (this.replaysReasoning ? replayTurnContent : turnContent) || null,
          tool_calls: toolCalls,
          ...replayedReasoning,
        });
        let abortDueToFailureLoop: ToolFailureLoop | null = null;
        let terminalActionClosing: string | null = null;
        // A tool result asked for the turn to end (`onEndTurn`). An object,
        // because the executor sets it from inside the call.
        const endTurn: { requested: boolean; text?: string } = { requested: false };
        const toolImages: ImageAttachment[] = [];
        const immediateFileWritePaths: string[] = [];
        const immediatePartialWritePaths: string[] = [];
        // Set when an immediate-write / continuation write this turn was
        // EOS-flushed (truncated) — drives the bail-vs-loop decision below.
        let immediateWriteTruncated = false;
        if (scenarioRepairDiagnosticReadRetryPending && toolCalls.length > 0) {
          // The first no-mutation corrective may grant exactly one more
          // diagnostic action. Consume that grant on any structured call so
          // repeated reads cannot keep the source-repair surface widened.
          scenarioRepairDiagnosticReadRetryPending = false;
        }
        for (const call of toolCalls) {
          this.turnPolicy.checkpoint();
          this.turnPolicy.checkpoint();
          if (terminalActionClosing || endTurn.requested) {
            this.pushMessage({
              role: 'tool',
              content: TERMINAL_ACTION_SKIPPED_OUTPUT,
              tool_call_id: call.id,
            });
            continue;
          }
          let args: Record<string, unknown> = {};
          try {
            args = call.function.arguments.length > 0 ? JSON.parse(call.function.arguments) : {};
          } catch {
            /* bad JSON — let the tool see empty args and decide what to do */
          }
          const constrainedFileMutationTarget: string | null =
            SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(call.function.name)
              ? (missingFileCreatePath ??
                immediateFileWriteTarget ??
                directFileWorkRejectedWritePath ??
                scenarioRepairWriteTarget ??
                existingSourceEditWriteTarget ??
                (directFileWorkScriptHelperMode && !directFileWorkScriptHelperWritten
                  ? DIRECT_FILE_WORK_SCRIPT_HELPER_PATH
                  : directFileWorkTurn && shouldAllowScriptedDirectFileWork(prompt)
                    ? null
                    : directFileWorkTarget))
              : null;
          const constrainedWriteFileTarget: string | null =
            call.function.name === 'write_file' ? constrainedFileMutationTarget : null;
          const constrainedRunNodeScriptTarget: string | null =
            call.function.name === 'run_nodejs_script' &&
            directFileWorkScriptHelperMode &&
            directFileWorkScriptHelperWritten
              ? DIRECT_FILE_WORK_SCRIPT_HELPER_PATH
              : null;
          const directFileWorkScriptHelperUnchangedRewrite =
            directFileWorkScriptHelperMode &&
            call.function.name === 'write_file' &&
            directFileWorkScriptHelperFailure !== null &&
            directFileWorkScriptHelperFailedContent !== null &&
            typeof args.path === 'string' &&
            normalizeWorkspacePathForCompare(args.path) ===
              normalizeWorkspacePathForCompare(DIRECT_FILE_WORK_SCRIPT_HELPER_PATH) &&
            typeof args.content === 'string' &&
            args.content === directFileWorkScriptHelperFailedContent;
          let output: string;
          // Suppress duplicate ask_user_question per turn. See the
          // matching block in MlxSession for the rationale.
          if (call.function.name === 'ask_user_question' && askedQuestionThisTurn) {
            output =
              "You already posted a question card to the user earlier in this turn. The second `ask_user_question` call was suppressed so the user only sees one card. END YOUR TURN NOW — the user's answer to the first question will arrive as the next user message; this turn produces no further visible content.";
          } else if (malformedStructuredCallIds.has(call.id)) {
            if (
              !this.turnPolicy.retry(
                'malformed',
                `args:${call.function.name}:${call.function.arguments}`,
              )
            ) {
              throw new Error(
                'Malformed tool-call recovery budget exhausted; no tool was executed.',
              );
            }
            output = `ERROR: \`${call.function.name}\` was not executed because the model emitted malformed JSON arguments. Emit one new compact call with valid JSON and every required field. Do not claim the tool succeeded.`;
          } else if (
            isInlineCommandToolName(call.function.name) &&
            callCutByOutputLimit({
              callIndex: toolCalls.indexOf(call),
              callCount: toolCalls.length,
              finishReason,
              completionTokens: iterationUsage?.completion_tokens,
              maxTokens: typeof body.max_tokens === 'number' ? body.max_tokens : null,
            })
          ) {
            const cutAt = typeof body.max_tokens === 'number' ? body.max_tokens : null;
            output = cutOffCommandNotRunOutput(call.function.name, cutAt);
            if (cutAt !== null) {
              capRetryCap = capRetryMaxTokens(
                cutAt,
                this.deps.numCtx,
                iterationUsage?.prompt_tokens ?? this.estimatePromptTokens(),
              );
            }
            log.info(
              `[llama-cpp] cap-truncated command not run tool=${call.function.name} id=${call.id} max_tokens=${cutAt ?? 'unset'}`,
            );
            this.emitWarning(
              `The model reached its output limit while writing a \`${call.function.name}\` call, so the command was not run; it was asked to send it again.`,
            );
          } else if (
            isProjectStartingCall(call.function.name, args) &&
            startedProjectOrJobThisTurn
          ) {
            output = `You already called \`${startedProjectOrJobThisTurn.tool}\` earlier in this turn — the kickoff is in flight. Do NOT call another project-start tool to brainstorm names or scopes; each call creates a real project, crew lead, and kickoff task. END YOUR TURN NOW — tell the user one sentence about the project that's spinning up. The voorman picks the work up from here.`;
          } else if (directFileWorkScriptHelperUnchangedRewrite) {
            output = buildDirectFileWorkUnchangedHelperError(
              directFileWorkScriptHelperFailure ?? 'The previous helper execution failed.',
            );
            log.warn(
              `[llama-cpp] direct-file-work rejected byte-identical failed helper rewrite path=${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}`,
            );
          } else if (constrainedFileMutationTarget) {
            output =
              fileMutationWrongTargetError(
                call.function.name,
                args,
                constrainedFileMutationTarget,
              ) ??
              (await this.deps.bridges
                .callTool(call.function.name, args, {
                  budgetChars: this.toolBudgetChars(),
                  numCtxTokens: this.deps.numCtx,
                  prepareOutputBudget: (chars) => this.prepareToolOutputBudget(chars),
                })
                .catch((err) => `ERROR: ${err instanceof Error ? err.message : String(err)}`));
          } else if (constrainedRunNodeScriptTarget) {
            output =
              runNodeScriptWrongTargetError(args, constrainedRunNodeScriptTarget) ??
              (await this.deps.bridges
                .callTool(call.function.name, args, {
                  budgetChars: this.toolBudgetChars(),
                  numCtxTokens: this.deps.numCtx,
                  prepareOutputBudget: (chars) => this.prepareToolOutputBudget(chars),
                })
                .catch((err) => `ERROR: ${err instanceof Error ? err.message : String(err)}`));
          } else if (call.function.name === 'read_image_as_base64' && !this.deps.visionEnabled) {
            // Do not record a successful image read when pixels cannot reach the model.
            output =
              'ERROR: Image inspection requires a loaded vision projector. No image was delivered; do not claim visual observations.';
          } else if (this.deps.bridges.hasTool(call.function.name)) {
            try {
              // Adaptive cap: compute how many chars of tool output
              // can fit in the remaining context budget. Target a
              // 75% working fraction of numCtx (leaves room for the
              // assistant's response + future turns); subtract the
              // current transcript's estimated tokens. Char→token
              // approximated at 4:1. The bridge applies a small
              // hard floor (CAP_TOOL_OUTPUT_HARD_FLOOR) so even an
              // exhausted-context budget delivers a usable sentinel
              // with a "small result slice, refine" footer.
              const budgetChars = this.toolBudgetChars();
              output = await this.deps.bridges.callTool(call.function.name, args, {
                budgetChars,
                numCtxTokens: this.deps.numCtx,
                prepareOutputBudget: (chars) => this.prepareToolOutputBudget(chars),
                onApprovalPending: () => {
                  askedQuestionThisTurn = true;
                },
                onEndTurn: (text) => {
                  endTurn.requested = true;
                  if (text) endTurn.text = text;
                },
                onImages: (images) => {
                  if (this.deps.visionEnabled)
                    toolImages.push(
                      ...images.map((image, index) => ({
                        ...image,
                        filename: `${call.id}-${index}`,
                      })),
                    );
                },
              });
            } catch (err) {
              output = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
            }
            if (call.function.name === 'ask_user_question' && !output.startsWith('ERROR:')) {
              askedQuestionThisTurn = true;
            }
            if (isProjectStartingCall(call.function.name, args) && !output.startsWith('ERROR:')) {
              startedProjectOrJobThisTurn = { tool: call.function.name, firstResult: output };
            }
          } else {
            output = `ERROR: tool ${call.function.name} is not available`;
          }
          const missingEditPath = missingFileEditRecoveryPath(call.function.name, args, output);
          if (missingEditPath) {
            missingFileCreatePath = missingEditPath;
            output = appendMissingFileCreateHint(output, missingEditPath);
            log.warn(
              `[llama-cpp] surgical edit targeted a missing file; forcing create path=${missingEditPath}`,
            );
          }
          const writeShapedCall = isWriteShapedToolName(call.function.name);
          // Cap detection covers every payload-carrying mutation, not just
          // whole-file writes: `insert_at_marker` / `replace_in_file` /
          // `replace_lines` / `apply_patch` carry bodies just as large and
          // fail the same way. Whole-file-only bookkeeping above keeps
          // `writeShapedCall`.
          const payloadMutationCall = isPayloadMutationToolName(call.function.name);
          const requestMaxTokens = typeof body.max_tokens === 'number' ? body.max_tokens : null;
          // ds4-server can recover a tool envelope that was cut at the
          // generation limit and then report finish_reason=tool_calls. The
          // explicit `length` signal is therefore not sufficient: usage at
          // the request cap plus a failed write is the reliable fallback.
          const failedWriteHitOutputLimit =
            payloadMutationCall &&
            output.startsWith('ERROR:') &&
            (finishReason === 'length' ||
              (requestMaxTokens !== null &&
                iterationUsage !== null &&
                iterationUsage.completion_tokens >= requestMaxTokens));
          const recoverableImmediateWriteError = isRecoverableImmediateFileWriteError(output);
          const truncatedWriteCall = truncatedCallIds.has(call.id) || failedWriteHitOutputLimit;
          if ((immediateFileWriteTurn || writeContinuationActive) && writeShapedCall) {
            const path = typeof args.path === 'string' ? args.path : '';
            // A turn held to one file refuses every other path on purpose.
            if (
              immediateFileWriteTarget === null ||
              normalizeWorkspacePathForCompare(path) ===
                normalizeWorkspacePathForCompare(immediateFileWriteTarget)
            )
              fileWrites.record(path, !output.startsWith('ERROR:'));
            if (!output.startsWith('ERROR:')) {
              immediateFileWritePaths.push(path);
            } else if (recoverableImmediateWriteError || failedWriteHitOutputLimit) {
              immediatePartialWritePaths.push(path);
            }
            // Truncated write → file still incomplete; loop a continuation.
            if (truncatedWriteCall) immediateWriteTruncated = true;
            if (recoverableImmediateWriteError) {
              log.info(
                `[llama-cpp] immediate write_file saved invalid first draft path=${path}; continuing in-turn for repair`,
              );
            }
          }
          if (
            scenarioFileRepairTurn &&
            SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(call.function.name) &&
            mutationToolOutputSucceeded(output)
          ) {
            scenarioRepairMutationSucceeded = true;
          }
          if (
            existingSourceEditTurn &&
            SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(call.function.name) &&
            mutationToolOutputSucceeded(output)
          ) {
            existingSourceEditMutationSucceeded = true;
          }
          if (
            directFileWorkTurn &&
            DIRECT_FILE_WORK_MUTATION_TOOL_NAMES.has(call.function.name) &&
            mutationToolOutputSucceeded(output) &&
            directFileWorkMutationSatisfiesTarget(call.function.name, args, directFileWorkTarget)
          ) {
            directFileWorkMutationSucceeded = true;
          }
          if (
            missingFileCreatePath &&
            call.function.name === 'write_file' &&
            mutationToolOutputSucceeded(output) &&
            typeof args.path === 'string' &&
            normalizeWorkspacePathForCompare(args.path) ===
              normalizeWorkspacePathForCompare(missingFileCreatePath)
          ) {
            missingFileCreatePath = null;
          }
          if (directFileWorkTurn && call.function.name === 'write_file') {
            if (directFileWorkScriptHelperUnchangedRewrite) {
              // This is a semantic no-op guard, not an atomic write
              // rejection: the previously persisted helper still exists.
              directFileWorkRejectedWritePath = null;
            } else if (
              mutationToolOutputSucceeded(output) ||
              isRecoverableImmediateFileWriteError(output)
            ) {
              directFileWorkRejectedWritePath = null;
            } else {
              const rejectedPath: string | null =
                constrainedWriteFileTarget ??
                (typeof args.path === 'string' ? args.path : directFileWorkTarget);
              if (rejectedPath) {
                directFileWorkRejectedWritePath = rejectedPath;
                output = appendDirectFileWorkRejectedWriteHint(output, rejectedPath);
                log.warn(
                  `[llama-cpp] direct-file-work write rejected atomically; forcing complete retry path=${rejectedPath}`,
                );
              }
            }
          }
          const directFileWorkScriptHelperJustWritten =
            directFileWorkScriptHelperMode &&
            call.function.name === 'write_file' &&
            mutationToolOutputSucceeded(output) &&
            typeof args.path === 'string' &&
            normalizeWorkspacePathForCompare(args.path) ===
              normalizeWorkspacePathForCompare(DIRECT_FILE_WORK_SCRIPT_HELPER_PATH);
          if (directFileWorkScriptHelperJustWritten) {
            directFileWorkScriptHelperWritten = true;
            directFileWorkScriptHelperFailure = null;
            directFileWorkScriptHelperContent =
              typeof args.content === 'string' ? args.content : null;
            directFileWorkScriptHelperFailedContent = null;
            // A persisted helper is concrete progress. Give a later runtime
            // failure its own bounded repair budget instead of inheriting an
            // earlier no-tool corrective and aborting after one retry.
            directFileWorkNoMutationNudges = 0;
            log.info(
              `[llama-cpp] direct-file-work helper script written; forcing run_nodejs_script next path=${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}`,
            );
          }
          const directFileWorkScriptHelperRunFailed =
            directFileWorkScriptHelperMode &&
            call.function.name === 'run_nodejs_script' &&
            !mutationToolOutputSucceeded(output) &&
            typeof args.path === 'string' &&
            normalizeWorkspacePathForCompare(args.path) ===
              normalizeWorkspacePathForCompare(DIRECT_FILE_WORK_SCRIPT_HELPER_PATH);
          if (directFileWorkScriptHelperRunFailed) {
            directFileWorkScriptHelperWritten = false;
            directFileWorkScriptHelperFailure = output;
            directFileWorkScriptHelperFailedContent = directFileWorkScriptHelperContent;
            directFileWorkNoMutationNudges = 0;
            log.warn(
              `[llama-cpp] direct-file-work helper execution failed; forcing helper rewrite path=${DIRECT_FILE_WORK_SCRIPT_HELPER_PATH}`,
            );
          }
          if (scenarioFileRepairTurn && isMissingRepairTargetOutput(call.function.name, output)) {
            scenarioRepairMissingTargetCalls += 1;
          }
          if (
            scenarioFileRepairTurn &&
            SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(call.function.name) &&
            !mutationToolOutputSucceeded(output)
          ) {
            scenarioRepairFailedMutationCalls += 1;
            output = appendScenarioRepairFailedMutationHint(
              output,
              call.function.name,
              args,
              scenarioRepairFailedMutationCalls,
              { sourceFileRepair: sourceFileScenarioRepairTurn },
            );
          }
          if (
            existingSourceEditTurn &&
            SCENARIO_FILE_REPAIR_MUTATION_TOOL_NAMES.has(call.function.name) &&
            !mutationToolOutputSucceeded(output)
          ) {
            existingSourceEditFailedMutationCalls += 1;
            if (typeof args.path === 'string' && args.path.trim()) {
              existingSourceEditFailedMutationPath = args.path.trim();
            }
            output = appendScenarioRepairFailedMutationHint(
              output,
              call.function.name,
              args,
              existingSourceEditFailedMutationCalls,
              { sourceFileRepair: true },
            );
          }
          if (
            scenarioFileRepairTurn &&
            SCENARIO_FILE_REPAIR_READ_ONLY_TOOL_NAMES.has(call.function.name) &&
            !output.startsWith('ERROR:')
          ) {
            scenarioRepairReadOnlyCalls += 1;
            for (const normalizedPath of completeWorkspaceReadPaths(
              call.function.name,
              args,
              output,
            )) {
              const alreadyRead = scenarioRepairReadFilePaths.some(
                (path) =>
                  normalizeWorkspacePathForCompare(path).toLowerCase() ===
                  normalizeWorkspacePathForCompare(normalizedPath).toLowerCase(),
              );
              if (!alreadyRead) {
                scenarioRepairReadFilePaths.push(normalizedPath);
                const satisfiedPrerequisite = prerequisiteRepairReadPaths.some(
                  (path) =>
                    normalizeWorkspacePathForCompare(path).toLowerCase() ===
                    normalizeWorkspacePathForCompare(normalizedPath).toLowerCase(),
                );
                if (satisfiedPrerequisite) prerequisiteRepairNoProgressNudges = 0;
              }
            }
          }
          if (
            existingSourceEditTurn &&
            SCENARIO_FILE_REPAIR_READ_ONLY_TOOL_NAMES.has(call.function.name) &&
            !output.startsWith('ERROR:')
          ) {
            existingSourceEditReadOnlyCalls += 1;
            for (const normalizedPath of completeWorkspaceReadPaths(
              call.function.name,
              args,
              output,
            )) {
              if (!existingSourceEditReadFilePaths.includes(normalizedPath)) {
                existingSourceEditReadFilePaths.push(normalizedPath);
              }
            }
          }
          if (
            directFileWorkTurn &&
            DIRECT_FILE_WORK_READ_ONLY_TOOL_NAMES.has(call.function.name) &&
            !output.startsWith('ERROR:')
          ) {
            directFileWorkReadOnlyCalls += 1;
            for (const normalizedPath of completeWorkspaceReadPaths(
              call.function.name,
              args,
              output,
            )) {
              if (!directFileWorkReadFilePaths.includes(normalizedPath)) {
                directFileWorkReadFilePaths.push(normalizedPath);
                const satisfiedPrerequisite = directFileWorkPrerequisiteReadPaths.some(
                  (path) =>
                    normalizeWorkspacePathForCompare(path).toLowerCase() ===
                    normalizeWorkspacePathForCompare(normalizedPath).toLowerCase(),
                );
                if (satisfiedPrerequisite) directFileWorkPrerequisiteNoProgressNudges = 0;
              }
            }
          }
          // Auto-continuation hint for truncated write-shaped tool
          // calls. Mirrors MLX + Ollama via the shared helper.
          if (truncatedWriteCall) {
            const before = output.length;
            output = appendTruncationHintToToolResult(output, call.function.name, args);
            if (output.length !== before) {
              const path = typeof args.path === 'string' ? args.path : '(unknown)';
              const bytes = typeof args.content === 'string' ? args.content.length : 0;
              log.info(
                `[llama-cpp] auto-continuation hint appended to tool=${call.function.name} id=${call.id} path=${path} bytes=${bytes}`,
              );
            }
          }
          // The partial-bytes hint above deliberately skips ERROR results.
          // When the write was REJECTED because generation hit the output
          // cap (ds4 repairs the cut-off call and the validator refuses the
          // half-file), the model's instinct is a full rewrite — which hits
          // the same cap again. Steer it to targeted edits instead, unless
          // the MCP layer already saved the draft for append-based recovery.
          if (failedWriteHitOutputLimit && !recoverableImmediateWriteError) {
            const before = output.length;
            // When the cap cut the ARGUMENTS json (not just the file body)
            // the call arrives sanitized to `{}`, so `args.content` is gone
            // and the helper's usual truncation proof with it. That is the
            // most common shape of this failure, not an exotic one — vouch
            // for it explicitly and hand over the recovered path.
            const argsLostToCap = malformedStructuredCallIds.has(call.id);
            const recoveredPath = malformedStructuredCallPaths.get(call.id) ?? null;
            // The remedy has to be checkable against what this turn actually
            // wired, not against the union of every write tool that exists.
            const liveToolNames = liveWireToolNames(body);
            output = appendCapTruncationHintToRejectedWrite(
              output,
              call.function.name,
              args,
              requestMaxTokens,
              {
                argsLostToCap,
                pathHint: recoveredPath,
                availableToolNames: liveToolNames,
                taskStep: this.deps.activeCraftbookStep !== undefined,
              },
            );
            if (output.length !== before) {
              if (requestMaxTokens !== null) {
                capRetryCap = capRetryMaxTokens(
                  requestMaxTokens,
                  this.deps.numCtx,
                  iterationUsage?.prompt_tokens ?? this.estimatePromptTokens(),
                );
              }
              const path =
                recoveredPath ?? (typeof args.path === 'string' ? args.path : '(unknown)');
              // Two very different outcomes share this branch, and a
              // postmortem needs to tell them apart: a steer the model can
              // act on, versus a hard ceiling with no incremental path.
              const noRemedy = output.includes('No incremental edit tool is wired this turn');
              log.info(
                `[llama-cpp] cap-truncated rejected write — ${noRemedy ? 'no incremental tool wired; escalation hint' : 'incremental-edit hint'} appended tool=${call.function.name} id=${call.id} path=${path} args-lost=${argsLostToCap} max_tokens=${requestMaxTokens ?? 'unset'}`,
              );
              this.emitWarning(
                noRemedy
                  ? `The model hit its output-token cap mid-\`${call.function.name}\` (${path}) and this session has no incremental edit tool for that target, so the deliverable cannot be written in one call at the current cap.`
                  : `The model hit its output-token cap mid-\`${call.function.name}\` (${path}); the edit was rejected and it was steered to incremental edits instead of a full rewrite.`,
              );
            }
          }
          const openedInputs = requiredInputsRead(call.function.name, args, output);
          requiredInputReads.push(...openedInputs);
          const tracked = failureTracker.recordResult(call.function.name, output);
          writeRecovery.recordResult(call.function.name, output, tracked, tools);
          terminalActionClosing ??= terminalToolClosingText(
            this.deps.terminalToolPolicy,
            call.function.name,
            args,
            output,
          );
          if (endTurn.text) terminalActionClosing ??= endTurn.text;
          // A re-read of a result the runtime condensed or folded away is how
          // the model gets it back, not a repeat.
          const repeatKey = repeatTracker.keyFor(call.function.name, args, tracked.output);
          repeatTracker.forgetIfOutOfView(repeatKey, this.messages);
          const repeated = repeatTracker.recordCall(call.function.name, args, tracked.output);
          const paced = deliverableReadPaceTracker?.recordCall(
            call.function.name,
            repeated.output,
            {
              requiredInput: opensOnlyRequiredInputs(openedInputs, requiredInputs),
            },
          );
          const readyFooter = await deliverableReadySteer?.footerFor(
            call.function.name,
            args,
            output,
            () => liveWireToolNames(body),
          );
          if (readyFooter) {
            log.info(
              `[llama-cpp] deliverable-ready footer appended tool=${call.function.name} path=${deliverableReadySteer?.deliverableFile} fired=${deliverableReadySteer?.firedCount}`,
            );
          }
          const toolResultContent = withRuntimeNote(
            readyFooter
              ? `${paced?.output ?? repeated.output}\n\n${readyFooter}`
              : (paced?.output ?? repeated.output),
            opts?.runtimeNote,
          );
          const toolMessage: ChatMessage = {
            role: 'tool',
            content: toolResultContent,
            tool_call_id: call.id,
          };
          this.pushMessage(toolMessage);
          repeatTracker.noteShown(repeatKey, toolMessage);
          if (directFileWorkScriptHelperJustWritten) {
            this.pushMessage({
              role: 'user',
              content: buildDirectFileWorkRunScriptNudge(directFileWorkTarget),
            });
          }
          if (directFileWorkScriptHelperRunFailed) {
            this.pushMessage({
              role: 'user',
              content: buildDirectFileWorkScriptFailureNudge(directFileWorkTarget, output),
            });
          }
          if (
            this.compactWriteTranscript &&
            compactSuccessfulWriteToolCallForTranscript(call, args, toolResultContent)
          ) {
            const path = typeof args.path === 'string' ? args.path : '(unknown path)';
            const bytes =
              typeof args.content === 'string'
                ? args.content.length
                : typeof args.text === 'string'
                  ? args.text.length
                  : 0;
            log.info(
              `[llama-cpp] compacted ${call.function.name} transcript args path=${path} bytes=${bytes}`,
            );
          }
          if (tracked.shouldAbort) {
            abortDueToFailureLoop = {
              tool: call.function.name,
              count: tracked.count,
              ...(tracked.sourceFailureKind
                ? { sourceFailureKind: tracked.sourceFailureKind }
                : {}),
              ...(tracked.transportFailure ? { transportFailure: true } : {}),
              ...(tracked.missingPath ? { missingPath: true } : {}),
            };
            break;
          }
          if (paced?.shouldAbort && deliverableReadPaceTracker) {
            throw deliverableReadPaceTracker.buildAbort('llama.cpp');
          }
          if (repeated.shouldAbort) {
            throw ToolRepeatTracker.buildAbort({
              providerLabel: 'llama.cpp',
              toolName: call.function.name,
              args,
              count: repeated.count,
              registeredTools: this.deps.bridges.isEmpty()
                ? []
                : this.deps.bridges.getOpenAITools().map((t) => t.name),
              ...(this.deps.activeCraftbookStep
                ? { activeStep: this.deps.activeCraftbookStep }
                : {}),
            });
          }
        }
        if (toolImages.length)
          this.pushMessage({
            role: 'user',
            content:
              'Images returned by the preceding tools. Inspect the pixels before judging them.',
            attachments: toolImages,
          });
        // Terminal: a tool posted a question or command approval. Its card is in
        // front of the user, the question is registered, and its answer
        // arrives as the NEXT user message (the questions-route contract).
        // End the turn HERE rather than issue another generation request —
        // otherwise the turn hangs in-flight forever waiting on a follow-up
        // that must never come (the "6000-second stuck session" bug: an
        // autonomous check-in asked a question and then wedged, engine idle-
        // unloaded, spinner stuck). Highest-priority terminal — a turn that
        // asked a question ends regardless of any other mode. Mirrors the
        // mutation-landed early-returns below.
        // A tool result that ends the turn without a reply of its own ends it
        // the same way: on what the model had already said.
        const endedByToolResult = endTurn.requested && !terminalActionClosing;
        if (askedQuestionThisTurn || endedByToolResult) {
          log.info(
            askedQuestionThisTurn
              ? '[llama-cpp] question or command approval posted; ending turn (answer arrives as the next message)'
              : '[llama-cpp] a tool result ended the turn',
          );
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
          }
          return fullText;
        }
        if (!terminalActionClosing && !abortDueToFailureLoop && deliverableReadySteer) {
          const backstop = await deliverableReadySteer.backstopClosing();
          if (backstop) {
            log.info(
              `[llama-cpp] deliverable-ready backstop: ${deliverableReadySteer.deliverableFile} stayed ready through the grace iterations; ending turn for the end-of-turn advance`,
            );
            terminalActionClosing = backstop;
          }
        }
        if (terminalActionClosing && !abortDueToFailureLoop) {
          this.pushMessage({ role: 'assistant', content: terminalActionClosing });
          fullText = terminalActionClosing;
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs: Date.now() - start,
              }),
            );
          }
          log.info('[llama-cpp] terminal action tool succeeded; ending turn without regeneration');
          return fullText;
        }
        if (
          (immediateFileWriteTurn || writeContinuationActive) &&
          immediatePartialWritePaths.length > 0
        ) {
          // Truncated mid-content with continuation budget left — keep the
          // turn alive (append_to_file is now surfaced) instead of bailing
          // on a partial file. The tool result already carries the
          // "append the rest" hint.
          if (immediateWriteTruncated && this.turnPolicy.retry('writeContinuations')) {
            writeContinuationActive = true;
            writeContinuations++;
            log.info(
              `[llama-cpp] immediate-write truncated — auto-continuation ${writeContinuations}/${MAX_IMMEDIATE_WRITE_CONTINUATIONS} (append_to_file surfaced) paths=${immediatePartialWritePaths.join(',')}`,
            );
            continue;
          }
          if (immediateWriteTruncated) {
            throw new Error(
              `[llama-cpp] immediate file write remained truncated after ${MAX_IMMEDIATE_WRITE_CONTINUATIONS} continuation attempt(s): ${immediatePartialWritePaths.join(', ')}`,
            );
          }
          // A first-write syntax failure was persisted for recovery but did
          // not hit the output cap. Let the same hot turn see the validator
          // result and re-emit a corrected complete write_file call instead of
          // fabricating a success close and waiting for an external retry.
          // Repeated identical failures still fall through to the shared
          // failure-loop guard below rather than spinning until the global
          // tool-turn ceiling.
          if (!abortDueToFailureLoop) continue;
        }
        if (
          (immediateFileWriteTurn || writeContinuationActive) &&
          immediateFileWritePaths.length > 0 &&
          !writeRecovery.active
        ) {
          if (
            fileWrites.missing.length > 0 &&
            !abortDueToFailureLoop &&
            this.turnPolicy.retry('refusedWrites')
          ) {
            log.info(
              `[llama-cpp] immediate-write: keeping the turn open for refused files paths=${fileWrites.missing.join(',')}`,
            );
            continue;
          }
          const closingText = fileWrites.closing();
          this.pushMessage({ role: 'assistant', content: closingText });
          this.lastTurnBail = 'immediate-write';
          fullText = fullText ? `${fullText}\n${closingText}` : closingText;
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
          }
          return fullText;
        }
        if (scenarioFileRepairTurn && scenarioRepairMutationSucceeded && !writeRecovery.active) {
          log.info(
            '[llama-cpp] scenario-repair mutation landed; ending turn so validation feedback can run',
          );
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
          }
          return fullText;
        }
        if (
          existingSourceEditTurn &&
          existingSourceEditMutationSucceeded &&
          !writeRecovery.active
        ) {
          log.info(
            '[llama-cpp] existing-source-edit mutation landed; ending turn so validation feedback can run',
          );
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
          }
          return fullText;
        }
        if (directFileWorkTurn && directFileWorkMutationSucceeded && !writeRecovery.active) {
          log.info(
            '[llama-cpp] direct-file-work mutation landed; ending turn so validation feedback can run',
          );
          if (lastUsage && (lastUsage.prompt_tokens > 0 || lastUsage.completion_tokens > 0)) {
            const durationMs = Date.now() - start;
            this.emitUsage(
              this.turnUsage({
                model: this.deps.model,
                inputTokens: lastUsage.prompt_tokens,
                outputTokens: lastUsage.completion_tokens,
                ...(lastUsage.predicted_per_second !== undefined
                  ? { outputTokensPerSec: lastUsage.predicted_per_second }
                  : {}),
                ...(lastUsage.cache_n !== undefined
                  ? { cachedInputTokens: lastUsage.cache_n }
                  : {}),
                durationMs,
              }),
            );
          }
          return fullText;
        }
        if (abortDueToFailureLoop) {
          throw ToolFailureTracker.buildLoopAbort({
            providerLabel: 'llama.cpp',
            loop: abortDueToFailureLoop,
            surgicalEditsAvailable: surgicalEditsAvailableForFailures,
            delegationAvailable: delegationAvailableForFailures,
            ...writerFlagsForFailures,
          });
        }
      }

      throw new Error(
        `[llama-cpp] too many tool-call loops (>${maxToolRounds}); aborting to prevent runaway`,
      );
    } finally {
      // Safety net for every escape the per-iteration `cleanupTurn` misses.
      // No-ops on the normal path — both per-request release functions are
      // idempotent and null their handles when they run.
      releaseActiveGpuLease?.();
      releaseActiveEngineRequest?.();
      this.deps.provider._deregisterActiveSession(this);
    }
  }

  providerState(): ProviderSessionState {
    // Stateless — the transcript lives in ChatSession.messages on disk.
    return {};
  }

  getRegisteredToolNames(): string[] {
    if (this.deps.bridges.isEmpty()) return [];
    return this.deps.bridges.getOpenAITools().map((t) => t.name);
  }

  setSystemMessage(text: string): void {
    // Replace the system message in-place. The constructor always
    // installs a `{role: 'system'}` entry at index 0; the manager
    // calls this right after `createSession` returns, before any
    // user/assistant messages have been appended.
    if (this.messages.length === 0 || this.messages[0]?.role !== 'system') {
      this.messages.unshift({ role: 'system', content: text });
      this.currentTurnStartIdx += 1;
    } else {
      this.messages[0] = { role: 'system', content: text };
    }
    // Keep the prefix-cache mapping in sync with the bytes actually sent.
    // `prepareForSend` keys on `deps.systemMessage` (legacy) / the layered
    // `project` band, so without this a mid-session refresh (live-tools
    // swap) would leave the cache keyed on the ORIGINAL prompt — the
    // pre-existing staleness bug. The refresh only changes the tools
    // block, which lives in the late `project` layer (not the `gezel`
    // identity prefix), so update `project` and keep `gezel`.
    this.deps.systemMessage = text;
    if (this.deps.systemPromptLayers) {
      this.deps.systemPromptLayers = {
        gezel: this.deps.systemPromptLayers.gezel,
        project: text,
      };
    }
  }

  async disconnect(): Promise<void> {
    this.clearHandlers();
    try {
      await this.deps.bridges.stop();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Accumulates tool_calls deltas across streaming chunks. OpenAI Chat
 * Completions streams tool calls incrementally: the `function.arguments`
 * field arrives in chunks keyed by `index`, with `id` + `name` only on
 * the first delta for each index. `finalize` returns the completed
 * calls in index order, ready to execute.
 *
 * Exported for targeted unit tests; not part of the public provider
 * surface.
 */
export class ToolCallAccumulator {
  private readonly byIndex = new Map<number, { id: string; name: string; arguments: string }>();

  ingest(delta: ToolCallDelta): void {
    const idx = delta.index;
    let entry = this.byIndex.get(idx);
    if (!entry) {
      entry = { id: '', name: '', arguments: '' };
      this.byIndex.set(idx, entry);
    }
    if (delta.id) entry.id = delta.id;
    if (delta.function?.name) entry.name = delta.function.name;
    if (delta.function?.arguments) entry.arguments += delta.function.arguments;
  }

  rawArgumentsForTool(name: string): string | null {
    for (const entry of this.byIndex.values()) {
      if (entry.name === name) return entry.arguments;
    }
    return null;
  }

  finalize(): StructuredToolCall[] {
    return Array.from(this.byIndex.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({
        id: v.id,
        type: 'function' as const,
        function: { name: v.name, arguments: v.arguments },
      }));
  }
}

export function normalizeMalformedStructuredToolCalls(
  toolCalls: StructuredToolCall[],
  knownToolNames: ReadonlySet<string>,
  allowMalformedWriteRepair = true,
): {
  toolCalls: StructuredToolCall[];
  repaired: Array<{ name: string; path: string; bytes: number }>;
  sanitized: string[];
  sanitizedIds: string[];
  /**
   * Call id → path recovered from the unparseable argument prefix, when
   * the truncation left one readable. Sanitizing to `{}` erases the only
   * evidence of which file the model was mid-way through, and the
   * cap-truncation steer needs to name it.
   */
  sanitizedPaths: Map<string, string>;
} {
  const repaired: Array<{ name: string; path: string; bytes: number }> = [];
  const sanitized: string[] = [];
  const sanitizedIds: string[] = [];
  const sanitizedPaths = new Map<string, string>();
  const normalized = toolCalls.map((call): StructuredToolCall => {
    const raw = call.function.arguments;
    try {
      const parsed = raw.length > 0 ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return call;
    } catch {
      // Try the write-shaped repair below.
    }
    const repairedArgs = allowMalformedWriteRepair
      ? tryRepairMalformedWriteToolArguments(call.function.name, raw, knownToolNames)
      : null;
    if (repairedArgs) {
      repaired.push({
        name: call.function.name,
        path: repairedArgs.path,
        bytes: repairedArgs.content.length,
      });
      return {
        ...call,
        function: { ...call.function, arguments: JSON.stringify(repairedArgs) },
      };
    }
    sanitized.push(call.function.name || '<unknown>');
    sanitizedIds.push(call.id);
    if (isPayloadMutationToolName(call.function.name)) {
      const recoveredPath = findLoosePathArg(looseUnescapeToolArgumentText(raw))?.value;
      if (recoveredPath) sanitizedPaths.set(call.id, recoveredPath);
    }
    return { ...call, function: { ...call.function, arguments: '{}' } };
  });
  return { toolCalls: normalized, repaired, sanitized, sanitizedIds, sanitizedPaths };
}

/**
 * Convert the MCP bridge's OpenAI-Responses-shape tools
 * (`{type:'function', name, description, parameters}`) into OpenAI
 * Chat-Completions shape (`{type:'function', function:{...}}`).
 * Ollama has an identical helper inline in its provider file; we
 * duplicate rather than share because the wire protocols happen to
 * overlap here and Phase 2 might diverge them (e.g. llama.cpp's
 * grammar / structured-output additions).
 */
function toChatCompletionsTools(bridges: LocalToolExecutor): ChatCompletionTool[] {
  return bridges.getOpenAITools().map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: normalizeJsonSchemaForLlamaCpp(t.parameters),
    },
  }));
}

/**
 * Some GGUF chat templates expose OpenAI-compatible `/v1/chat/completions`
 * but are still plain user/assistant templates internally. Mistral 7B's
 * `[INST]` template is the wild-caught case: after a tool loop it rejects
 * `assistant(tool_calls) -> tool` transcripts with "Conversation roles must
 * alternate user/assistant". Flattening preserves the tool output as a user
 * message and drops OpenAI-only fields for the retry.
 */
export function flattenToolMessagesForStrictAlternation(
  messages: readonly ChatMessage[],
): ChatMessage[] {
  const out: ChatMessage[] = [];
  const toolNamesById = new Map<string, string>();

  const append = (msg: ChatMessage): void => {
    const prev = out[out.length - 1];
    if (prev && prev.role === msg.role && prev.role !== 'system') {
      prev.content = joinNonEmpty(prev.content, msg.content);
      return;
    }
    out.push(msg);
  };

  for (const msg of messages) {
    if (msg.role === 'tool') {
      const toolName = msg.tool_call_id ? toolNamesById.get(msg.tool_call_id) : undefined;
      append({
        role: 'user',
        content: `Tool result${toolName ? ` for ${toolName}` : ''}${msg.tool_call_id ? ` (${msg.tool_call_id})` : ''}:\n${msg.content ?? ''}`,
      });
      continue;
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      for (const call of msg.tool_calls) {
        toolNamesById.set(call.id, call.function.name);
      }
      append({
        role: 'assistant',
        content: joinNonEmpty(
          msg.content,
          `I called ${msg.tool_calls
            .map((call) => `${call.function.name} (${call.id})`)
            .join(', ')}.`,
        ),
      });
      continue;
    }

    append({ ...msg, tool_calls: undefined, tool_call_id: undefined });
  }

  return out;
}

/**
 * Collapse every `role:'system'` turn into a single system message at
 * index 0, preserving the relative order of all non-system turns. For
 * chat templates that allow only one system message at the start of the
 * conversation (Qwen 3.x family). gezel's layered prefix cache seeds the
 * per-session volatile band as a SECOND system message after messages[0];
 * those templates 500 on it. Merging keeps the same instruction content
 * (joined with a blank line) in a single compliant turn.
 *
 * No-op shape when there's 0 or 1 system message (returns an equivalent
 * array). Empty/`null`-content system turns are dropped from the merge.
 */
export function mergeSystemMessagesIntoFirst(messages: readonly ChatMessage[]): ChatMessage[] {
  const systemParts: string[] = [];
  const rest: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content.length > 0) systemParts.push(m.content);
      continue;
    }
    rest.push(m);
  }
  if (systemParts.length === 0) return [...messages];
  return [{ role: 'system', content: systemParts.join('\n\n') }, ...rest];
}

function joinNonEmpty(left: string | null, right: string | null): string {
  if (left && right) return `${left}\n\n${right}`;
  return left ?? right ?? '';
}

function shouldPromoteCompletedCodeBlock(text: string): boolean {
  if (!/```[a-zA-Z0-9_+-]*\s*\n/.test(text)) return false;
  return (
    /\b(create_file|write_file|write file|write the file|create the file|create the `?index\.html`?|update the `?index\.html`?|now that the file is written)\b/i.test(
      text,
    ) ||
    /\b(?:updated|revised|corrected|completed?)\s+(?:the\s+)?`?index\.html`?\s+file\b/i.test(
      text,
    ) ||
    /\b(updated|revised|corrected|complete|full)\s+HTML\b/i.test(text) ||
    /\bhere(?:'|’)s the (?:updated|revised|corrected|complete|full) HTML\b/i.test(text) ||
    /\bhere is the content of\s+`?(?:workspace\/)?index\.html`?/i.test(text)
  );
}

/**
 * Parse an OpenAI-compatible SSE stream into one JSON object per
 * `data:` frame. Emits the literal string `'[DONE]'` for the
 * terminator frame so the caller can break cleanly. Handles the two
 * line-ending conventions seen in the wild (\n\n and \r\n\r\n).
 *
 * Exported for targeted unit tests; not part of the public provider
 * surface.
 */
/**
 * Parse llama-server's `exceed_context_size_error` response shape and
 * extract the concrete token counts. Returns null for anything that
 * doesn't match — a generic 400 falls through to the default error
 * path. Exported for testing. Upstream body looks like:
 *
 * ```json
 * {"error":{"code":400,"message":"request (48514 tokens) exceeds the available context size (16384 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":48514,"n_ctx":16384}}
 * ```
 *
 * We prefer the structured fields; regex-matching the message text is
 * a last-resort fallback for older llama-server builds where the
 * numbers only appear in the human-readable string.
 */
/**
 * Parse llama-server's `Failed to parse tool call arguments as JSON`
 * 500 response. Fires when the model's tool-call args get cut off
 * mid-string before it can close the JSON — typically because the
 * slot's context budget filled up while the model was still
 * serializing arguments. The server discards the partial output and
 * returns a 500 with the parse-error message. Returns null for
 * anything that doesn't match — a generic 500 falls through to the
 * default error path. Exported for testing. Upstream body looks
 * like:
 *
 * ```json
 * {"error":{"code":500,"message":"Failed to parse tool call arguments as JSON: [json.exception.parse_error.101] parse error at line 1, column 312: syntax error while parsing value - invalid string: missing closing quote; last read: '\"Generate 2-3 new'","type":"server_error"}}
 * ```
 *
 * The captured `partial` is the last-read fragment when the parser
 * gave up — useful for surfacing in a warning so the user can see
 * what the model was trying to write. Falls back to an empty string
 * if the message format doesn't match the regex.
 */
export function tryParseToolCallParseError(body: string): { partial: string } | null {
  try {
    const parsed = JSON.parse(body) as {
      error?: {
        type?: string;
        message?: string;
      };
    };
    const msg = parsed?.error?.message ?? '';
    if (!msg.includes('Failed to parse tool call arguments')) return null;
    const marker = "last read: '";
    const markerIdx = msg.indexOf(marker);
    if (markerIdx < 0) return { partial: '' };
    let partial = msg.slice(markerIdx + marker.length);
    if (partial.endsWith("'")) partial = partial.slice(0, -1);
    return { partial };
  } catch {
    return null;
  }
}

/**
 * llama-server reports a failure that happens after the SSE headers went out
 * as one final `data: {"error":{…}}` frame and then closes the stream — no
 * `choices`, no `[DONE]`. Returns that frame's message, else null.
 *
 * The frame that matters is the chat-format parser rejecting a FINISHED
 * generation (see {@link isLlamaServerOutputFormatRejection}). The stream
 * pump used to skip it as a chunk with no `choices`, so a turn whose output
 * the engine threw away looked exactly like a model that said nothing.
 */
export function llamaServerStreamErrorMessage(event: unknown): string | null {
  if (typeof event !== 'object' || event === null || !('error' in event)) return null;
  const error = (event as { error?: unknown }).error;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    return typeof message === 'string' && message.length > 0 ? message : 'unknown stream error';
  }
  return null;
}

/**
 * llama-server's final (non-partial) chat parse THROWS when the generation
 * does not fit the format's PEG grammar — "The model produced output that
 * does not match the expected peg-gemma4 format" — and the generated text is
 * never sent: partial parses of the same prefix produced no deltas, so the
 * client receives nothing but this error. The peg-gemma4 grammar's tool-name
 * alternation is built from the request's `tools`, so a well-formed call to a
 * roster tool the turn left off the wire is rejected wholesale.
 */
export function isLlamaServerOutputFormatRejection(message: string): boolean {
  return /does not match the expected \S+ format/i.test(message);
}

/**
 * The wire surface plus every tool of the turn's full surface it withheld, or
 * null when it withheld nothing (widening would resend the same request).
 */
export function widenWireToolSurface<T extends { function: { name: string } }>(
  wire: readonly T[] | undefined,
  full: readonly T[] | undefined,
): T[] | null {
  if (!wire || !full) return null;
  const onWire = new Set(wire.map((tool) => tool.function.name));
  const withheld = full.filter((tool) => !onWire.has(tool.function.name));
  return withheld.length > 0 ? [...wire, ...withheld] : null;
}

export function tryParseStrictAlternationTemplateError(body: string): boolean {
  if (body.includes('Conversation roles must alternate user/assistant')) return true;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return Boolean(
      parsed.error?.message?.includes('Conversation roles must alternate user/assistant'),
    );
  } catch {
    return false;
  }
}

/**
 * Detect the chat-template error raised by single-system-message templates
 * (Qwen 3.x family) when a `role:'system'` turn appears anywhere but the
 * start: `raise_exception("System message must be at the beginning of the
 * conversation")`. Matched on the stable, distinctive substring so it
 * survives minor template-wording differences across quantizations. The
 * caller flips {@link LlamaCppSession.mergeSystemMessages} and retries.
 */
export function tryParseSystemMessageOrderingError(body: string): boolean {
  const NEEDLE = 'System message must be at the beginning';
  if (body.includes(NEEDLE)) return true;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return Boolean(parsed.error?.message?.includes(NEEDLE));
  } catch {
    return false;
  }
}

export function tryParseContextOverflow(
  body: string,
): { promptTokens: number; nCtx: number } | null {
  let parsed: {
    error?: { type?: string; n_prompt_tokens?: number; n_ctx?: number; message?: string } | string;
    message?: string;
  };
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const error = parsed?.error && typeof parsed.error === 'object' ? parsed.error : undefined;
  if (error?.type === 'exceed_context_size_error') {
    const promptTokens = error.n_prompt_tokens;
    const nCtx = error.n_ctx;
    if (typeof promptTokens === 'number' && typeof nCtx === 'number') {
      return { promptTokens, nCtx };
    }
    // A gateway in front of llama-server can keep the type and message but
    // drop the counts: "request (150016 tokens) exceeds the available context
    // size (131072 tokens)".
    const m = (error.message ?? '').match(/\((\d+)\s*tokens?\)[^(]*\((\d+)\s*tokens?\)/);
    if (m) {
      const p = Number.parseInt(m[1]!, 10);
      const n = Number.parseInt(m[2]!, 10);
      if (!Number.isNaN(p) && !Number.isNaN(n)) return { promptTokens: p, nCtx: n };
    }
    return null;
  }
  // OpenAI's wording, which other servers copy: "This model's maximum context
  // length is 32768 tokens. However, you requested 40000 tokens" or "your
  // messages resulted in 40000 tokens"; OpenRouter's "you requested about 40000
  // tokens"; vLLM's "your prompt contains 40000
  // input tokens" (v0.15+) and "your request has 40000 input tokens" (up to
  // v0.14). The message sits under `error` or, on older vLLM, at the top level.
  const message =
    error?.message ?? (typeof parsed?.error === 'string' ? parsed.error : parsed?.message) ?? '';
  const nCtx = message.match(/maximum context length is (\d+) tokens/i)?.[1];
  const prompt = message.match(
    /(?:requested|resulted in|contains|has)(?: about)? (\d+)(?: input)? tokens/i,
  )?.[1];
  if (nCtx && prompt) {
    return { promptTokens: Number.parseInt(prompt, 10), nCtx: Number.parseInt(nCtx, 10) };
  }
  return null;
}

interface ChatCompletionChunk {
  /** In-stream failure frame; see {@link llamaServerStreamErrorMessage}. */
  error?: { message?: string; code?: number; type?: string } | string;
  choices?: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string | null;
      // Private reasoning channel. llama-server emits this (separate
      // from `content`) when it parses the model's think channel
      // server-side — which it does by default under `--reasoning-budget`
      // (no `--reasoning-format none` is passed at launch). Verbose
      // families stream their whole chain-of-thought here; it never
      // reaches `content`, so the stream pump must watch it explicitly
      // or the post-reasoning watchdog mistakes "engine ruminating" for
      // "engine wedged." See the chunk handler in `sendAndWaitInner`.
      reasoning_content?: string | null;
      /** The same channel under the name vLLM and others use; read only when the wire profile lists it. */
      reasoning?: string | null;
      /** Structured reasoning; read only when the wire profile replays it. */
      reasoning_details?: unknown;
      tool_calls?: ToolCallDelta[];
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    /** US dollars, on a server that prices its own requests. */
    cost?: number;
  };
}

interface ToolCallDelta {
  index: number;
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    arguments?: string;
  };
}
