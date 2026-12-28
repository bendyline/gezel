/**
 * RemoteSession — Device A's `LLMSession` for a model hosted on a paired
 * server (Device B). The agentic tool loop runs HERE on A (where the project
 * files live); only the model forward-pass is remoted. Structurally this is
 * the OpenAISession tool loop, but instead of calling a cloud SDK it POSTs to
 * `B/v1/remote/infer` and streams back gezel-native SSE frames.
 *
 * Per iteration: POST the transcript → B runs ONE forward-pass and either
 * streams text to completion (done) or halts on a tool call and returns it
 * (B never executes tools). On a tool call A runs it against its LOCAL bridge,
 * appends the result to `priorMessages`, and POSTs again. B stays stateless.
 */

import {
  CONDENSED_TOOL_OUTPUT_NOTICE,
  FOLDED_TURN_STEPS_NOTICE,
  autoCompactedNotice,
  awakeNow,
  contextLimitTokens,
  createLogger,
  isProjectStartingCall,
} from '@bendyline/gezel';
import { LOCAL_TURN_LIMITS } from '@bendyline/gezel-inference/internal/providers/local-turn-policy';
import {
  TOOL_IMAGES_MESSAGE,
  retireInspectedToolImages,
} from '@bendyline/gezel-inference/internal/providers/mlx/tool-image-retention';
import {
  unseenToolImagesNote,
  withoutImages,
} from '@bendyline/gezel-inference/internal/providers/mlx/vision-mode';
import {
  CapacityDeniedError,
  EngineBusyError,
} from '@bendyline/gezel-inference/internal/providers/native/capacity-broker';
import {
  PROJECT_MACRO_FAILURE_CAP,
  deriveProjectMacroClosing,
} from '@bendyline/gezel-inference/internal/providers/project-macro-loop-bail';
import type { ProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import { runInQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import { StreamingSessionBase } from '@bendyline/gezel-inference/internal/providers/streaming-session';
import {
  TERMINAL_ACTION_SKIPPED_OUTPUT,
  terminalToolClosingText,
} from '@bendyline/gezel-inference/internal/providers/terminal-tool-policy';
import { ToolFailureTracker } from '@bendyline/gezel-inference/internal/providers/tool-failure-tracker';
import { ToolRepeatTracker } from '@bendyline/gezel-inference/internal/providers/tool-repeat-tracker';
import type {
  ExternalToolCall,
  ExternalToolSpec,
  ImageAttachment,
  LLMSession,
  ProviderSessionState,
  SendAndWaitOpts,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import { buildTurnUsage } from '@bendyline/gezel-inference/internal/providers/usage-builder';
import {
  type TurnStepFoldState,
  makeRoomInLongTurn,
  replaysReasoning,
  toolRoundLimit,
  withRuntimeNote,
} from '@bendyline/gezel/local-loop';
import {
  type RemoteReachTarget,
  RemoteUnreachableError,
  fetchReachingRemote,
  isRemoteUnreachableError,
} from '../../remotes/unreachable.js';
import {
  isLlamaCppGrammarParseError,
  simplifyJsonSchemaForLlamaCpp,
} from '../llama-cpp/tool-grammar.js';
import type { McpBridgePool } from '../mcp-bridge-pool.js';
import { computeToolBudgetChars } from '../mcp-bridge.js';
import {
  isEngineBusyResponse,
  isTenantConcurrencyResponse,
  remoteBackpressureDelayMs,
  waitForRemoteCapacity,
} from './backpressure.js';
import { TurnClock } from './turn-clock.js';
import { foldRemoteTurnSteps } from './turn-step-fold.js';
import {
  IMAGE_HISTORY_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type PriorMessageWire,
  REMOTE_STREAM_HEARTBEAT_MS,
  type RemoteCacheWarmRequest,
  RemoteInferFrameSchema,
  type RemoteInferRequest,
} from './wire.js';

const log = createLogger('remote-session');

/**
 * Hard bound on local tool-call loops so a runaway remote model can't hang.
 * An unattended turn asks for more (`maxToolRounds`): nobody is there to say
 * "keep going", and the repeat and failure trackers stop a real loop first.
 */
const MAX_TOOL_LOOPS = 24;

export function remoteToolRoundLimit(requested?: number): number {
  return requested === undefined ? MAX_TOOL_LOOPS : toolRoundLimit(requested);
}
const MID_LOOP_COMPACT_MIN_PRIOR = 2;

type RemoteToolGrammarFallback = 'none' | 'simplified' | 'permissive';

/** B's engine for this model takes no image input, so it refused a request whose history carried images. */
class ImageHistoryRefusedError extends Error {}

function imageCount(messages: readonly PriorMessageWire[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role === 'user') count += message.images?.length ?? 0;
  }
  return count;
}

function nativeProviderFromModel(model: string): 'llama-cpp' | 'mlx' | 'ds4' | null {
  const separator = model.indexOf(':');
  if (separator <= 0) return null;
  const provider = model.slice(0, separator);
  return provider === 'llama-cpp' || provider === 'mlx' || provider === 'ds4' ? provider : null;
}

export interface RemoteSessionDeps {
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
  /** The paired server, for reachability reports and the sentence a person reads. */
  remoteId?: string;
  label?: string;
  onReachability?: (reachable: boolean) => void;
  /**
   * Refreshable connection for runtime-managed brokers. Existing chat
   * sessions survive broker restarts (rotated port, cert, and token) by
   * resolving this immediately before every forward pass.
   */
  resolveConnection?: () => { baseUrl: string; token: string; fetch: typeof fetch };
  queue: ProviderQueue;
  /** A's LOCAL tool bridge — tool calls execute here, on A's files. */
  bridges: McpBridgePool;
  systemMessage: string;
  /** B-native model id (the `remote:<id>/` prefix already stripped). */
  model: string;
  systemPromptLayers?: { gezel: string; project: string };
  volatileContext?: string;
  reasoningEffort?: string;
  tuning?: Record<string, unknown>;
  /** Caller-owned tools advertised in capture-and-return mode. */
  externalTools?: ExternalToolSpec[];
  priorMessages: PriorMessageWire[];
  /** Broker-reported post-admission context window. */
  numCtx: number;
  requestCompaction?: NonNullable<SessionOpts['requestCompaction']>;
  activeCraftbookStep?: SessionOpts['activeCraftbookStep'];
  timeoutMs: number;
}

/** What one forward pass on B returned. */
interface RemoteForwardPass {
  text: string;
  toolCalls: ExternalToolCall[];
  reasoning: string;
  /** B's reply ended at the length limit (`DoneFrame.cutOff`). */
  cutOff: boolean;
}

export class RemoteSession extends StreamingSessionBase implements LLMSession {
  /** See `LLMSession.lastTurnCutOff`. */
  lastTurnCutOff = false;
  private lastReasoning: string | undefined;
  private readonly capturesCallerTools: boolean;
  private capturedCalls: ExternalToolCall[] = [];
  private systemMessage: string;
  /** Full A-owned transcript; B deliberately remains stateless. */
  private transcript: PriorMessageWire[];
  /** In-flight view used by pressure estimation during a tool loop. */
  private activePriorMessages: PriorMessageWire[] | null = null;
  private pendingPrompt = '';
  private compactedThisTurn = false;
  /** The turn's own folded steps; see {@link makeRoomInTurn}. */
  private turnStepFold: TurnStepFoldState | null = null;
  private turnStepFoldsThisTurn = 0;
  /** Tool results already sent to B, the only ones a turn may shorten. */
  private presentedToolResults = new WeakSet<PriorMessageWire>();
  /**
   * User-side compatibility level for an older llama.cpp machine broker.
   * Persist it across forward passes so one tool loop does not pay the same
   * rejected rich-schema request after every locally executed tool call.
   */
  private toolGrammarFallback: RemoteToolGrammarFallback = 'none';
  /**
   * Set once B refuses image history for this model. From then on the session
   * behaves like an in-process text-only engine: tool images are dropped with a
   * note instead of riding the next request. Without it, the first tool that
   * returned pictures (`preview_document`'s slide renders) failed the whole
   * turn with HTTP 422 against a llama.cpp machine engine (default/13,
   * 2026-09-30).
   */
  private engineRefusesImages = false;
  numCtx: number;
  readonly model: string;

  constructor(private readonly deps: RemoteSessionDeps) {
    super();
    this.capturesCallerTools = (deps.externalTools?.length ?? 0) > 0;
    this.systemMessage = deps.systemMessage;
    this.transcript = [...deps.priorMessages];
    this.numCtx = deps.numCtx;
    this.model = deps.model;
  }

  providerState(): ProviderSessionState {
    return {}; // B is stateless w.r.t. this session — nothing to persist.
  }

  async disconnect(): Promise<void> {
    this.clearHandlers();
    await this.deps.bridges.stop().catch(() => {});
  }

  getLastTurnReasoning(): string | undefined {
    return this.lastReasoning;
  }

  capturedToolCalls(): ExternalToolCall[] {
    return [...this.capturedCalls];
  }

  getRegisteredToolNames(): string[] {
    return this.deps.bridges.isEmpty() ? [] : this.deps.bridges.getOpenAITools().map((t) => t.name);
  }

  setSystemMessage(text: string): void {
    this.systemMessage = text;
  }

  estimatePromptChars(): number {
    return this.estimatePromptCharsFor(
      this.activePriorMessages ?? this.retainedTranscript(),
      this.pendingPrompt,
    );
  }

  /**
   * The transcript as the next request will send it. A turn that ends on the
   * model's answer still holds the tool images it just inspected; they are
   * retired on that next request, so pressure checks and cache warming must
   * not count or refuse on them in the meantime.
   */
  private retainedTranscript(): PriorMessageWire[] {
    return retireInspectedToolImages(this.transcript);
  }

  /**
   * Ask B to prefill this session's exact current prefix. Unlike the old
   * `/api/cache/warm` proxy, this carries every prompt component B cannot read
   * from disk: system bands, transcript, tuning, and A's local tool schemas.
   */
  async prewarm(sessionId: string): Promise<void> {
    const transcript = this.retainedTranscript();
    if (imageCount(transcript) > 0) return;
    const connection = this.deps.resolveConnection?.() ?? this.deps;
    const tools = this.advertisedTools();
    const body: RemoteCacheWarmRequest = {
      protocolVersion: PROTOCOL_VERSION,
      model: this.deps.model,
      sessionId,
      systemMessage: this.systemMessage,
      ...(this.deps.systemPromptLayers ? { systemPromptLayers: this.deps.systemPromptLayers } : {}),
      ...(this.deps.volatileContext ? { volatileContext: this.deps.volatileContext } : {}),
      priorMessages: [...transcript],
      ...(tools ? { tools } : {}),
      ...(this.deps.tuning ? { tuning: this.deps.tuning } : {}),
    };
    const res = await connection.fetch(`${connection.baseUrl}/v1/remote/cache/warm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${connection.token}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `[remote] /v1/remote/cache/warm returned HTTP ${res.status}${detail ? ` ${detail}` : ''}`,
      );
    }
  }

  /**
   * Whether B renders the reasoning in the transcript it is sent: ds4 always
   * does, another engine only when the model's tuning asks for it. Counting it
   * for the rest compacted a thinking model's conversation long before its
   * window was full.
   */
  private get replaysReasoning(): boolean {
    return (
      nativeProviderFromModel(this.deps.model) === 'ds4' ||
      replaysReasoning(this.deps.tuning as Parameters<typeof replaysReasoning>[0])
    );
  }

  private estimatePromptCharsFor(priorMessages: PriorMessageWire[], prompt: string): number {
    let total =
      this.systemMessage.length + (this.deps.volatileContext?.length ?? 0) + prompt.length;
    for (const message of priorMessages) {
      total += message.content.length;
      if (message.role === 'user') total += (message.images?.length ?? 0) * 8192;
      if ('toolCalls' in message) total += JSON.stringify(message.toolCalls).length;
      if ('toolCallId' in message) total += message.toolCallId.length;
      if (this.replaysReasoning && 'reasoning' in message) total += message.reasoning?.length ?? 0;
    }
    if (!this.deps.bridges.isEmpty()) {
      for (const tool of this.deps.bridges.getOpenAITools()) total += JSON.stringify(tool).length;
    }
    for (const tool of this.deps.externalTools ?? []) total += JSON.stringify(tool).length;
    return total;
  }

  async sendAndWait(prompt: string, opts?: SendAndWaitOpts): Promise<string> {
    return runInQueue(this.deps.queue, opts?.queue, () => this.sendAndWaitInner(prompt, opts));
  }

  private async sendAndWaitInner(prompt: string, opts?: SendAndWaitOpts): Promise<string> {
    this.lastReasoning = undefined;
    this.lastTurnCutOff = false;
    this.capturedCalls = [];
    this.compactedThisTurn = false;
    this.turnStepFold = null;
    this.turnStepFoldsThisTurn = 0;
    const clock = new TurnClock(opts?.timeoutMs ?? this.deps.timeoutMs);
    const priorMessages: PriorMessageWire[] = [...this.retainedTranscript()];
    let currentTurnStartIdx = priorMessages.length;
    let userMessageAdded = false;
    let nextPrompt = prompt;
    let fullText = '';
    let projectMacroResult: string | null = null;
    let projectMacroFailureCount = 0;
    let lastProjectMacroFailure = '';
    const registeredTools = new Set(
      this.deps.bridges.isEmpty()
        ? []
        : this.deps.bridges.getOpenAITools().map((tool) => tool.name),
    );
    const surgicalEditsAvailable =
      registeredTools.has('replace_in_file') ||
      registeredTools.has('insert_at_marker') ||
      registeredTools.has('replace_lines') ||
      registeredTools.has('append_to_file');
    const delegationAvailable = [...registeredTools].some((name) => name.startsWith('delegate_'));
    // B creates a fresh capture-mode provider session for every forward pass,
    // so B-side trackers reset after every tool call. The loop lives here on A;
    // its guards must live here too in order to span the whole user turn.
    const failureTracker = new ToolFailureTracker({
      surgicalEditsAvailable,
      delegationAvailable,
    });
    const repeatTracker = new ToolRepeatTracker();
    const providerLabel = `remote ${this.deps.model.split(':', 1)[0] || 'model'}`;
    this.activePriorMessages = priorMessages;
    this.pendingPrompt = prompt;

    const toolRounds = remoteToolRoundLimit(opts?.maxToolRounds);
    try {
      for (let turn = 0; turn < toolRounds; turn++) {
        clock.throwIfExpired();
        for (const message of priorMessages) {
          if (message.role === 'tool') this.presentedToolResults.add(message);
        }
        const { text, toolCalls, reasoning, cutOff } = await this.postInfer(
          nextPrompt,
          priorMessages,
          opts,
          clock,
          turn === 0,
          opts?.reducedThinking === true || (opts?.reducedStepThinking === true && turn > 0),
        );
        fullText += text;

        // The first forward pass carries the user message in `prompt`; every
        // continuation must move it into priorMessages because B is stateless.
        if (!userMessageAdded) {
          priorMessages.push({
            role: 'user',
            content: prompt,
            ...(opts?.attachments?.length ? { images: opts.attachments.map((a) => a.base64) } : {}),
          });
          userMessageAdded = true;
        }
        this.pendingPrompt = '';

        // External-tool mode belongs to the caller (Codex / another Responses
        // client), not Gezel's local MCP loop. Match the in-process providers:
        // when any caller-owned tools were advertised, capture every call from
        // this model turn and execute none of them. Classification by returned
        // name is unsafe: a hallucinated or bridge-name call must not fall into
        // Gezel's internal execution loop. The caller validates/executes calls
        // and supplies results on its next request through priorMessages.
        if (toolCalls.length > 0 && this.capturesCallerTools) {
          this.capturedCalls = toolCalls.map((call) => ({ ...call }));
          priorMessages.push({
            role: 'assistant',
            content: text,
            toolCalls,
            ...(reasoning ? { reasoning } : {}),
          });
          this.transcript = [...priorMessages];
          return fullText;
        }

        if (toolCalls.length === 0) {
          this.lastTurnCutOff = cutOff;
          priorMessages.push({
            role: 'assistant',
            content: text,
            ...(reasoning && this.replaysReasoning ? { reasoning } : {}),
          });
          this.transcript = [...priorMessages];
          return fullText;
        }

        priorMessages.push({
          role: 'assistant',
          content: text,
          toolCalls,
          ...(reasoning ? { reasoning } : {}),
        });

        // Execute the model's tool calls LOCALLY on A, then continue the loop.
        // The adaptive cap uses the broker-admitted numCtx, exactly like the
        // in-process llama.cpp/MLX/Ollama sessions.
        let terminalActionClosing: string | null = null;
        let approvalPending = false;
        const toolImages: string[] = [];
        for (const call of toolCalls) {
          if (terminalActionClosing) {
            priorMessages.push({
              role: 'tool',
              content: TERMINAL_ACTION_SKIPPED_OUTPUT,
              toolCallId: call.id,
            });
            continue;
          }
          let args: Record<string, unknown> = {};
          try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
          } catch {
            /* leave empty — the tool will surface its own validation error */
          }
          const isProjectMacro = isProjectStartingCall(call.name, args);
          let output: string;
          let outputIsError = false;
          if (isProjectMacro && projectMacroResult) {
            output =
              'The project was already started successfully by an earlier kickoff call in this turn. This duplicate was suppressed; end the turn now.';
          } else {
            try {
              const budgetChars = computeToolBudgetChars(this.numCtx, this.estimatePromptChars());
              const rich = await this.deps.bridges.callToolRich(call.name, args, {
                budgetChars,
                numCtxTokens: this.numCtx,
              });
              output = rich.text;
              outputIsError = rich.isError;
              if (!rich.isError) {
                if (this.engineRefusesImages) output += unseenToolImagesNote(rich.images.length);
                else toolImages.push(...rich.images.map((image) => image.base64));
                approvalPending ||= rich.approvalPending === true;
              }
            } catch (err) {
              output = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
              outputIsError = true;
            }
          }
          if (isProjectMacro && !projectMacroResult) {
            if (outputIsError) {
              projectMacroFailureCount++;
              lastProjectMacroFailure = output;
            } else {
              projectMacroResult = output;
            }
          }
          const trackableOutput =
            outputIsError && !/^\s*ERROR:/i.test(output) ? `ERROR: ${output}` : output;
          if (!outputIsError) {
            terminalActionClosing ??= terminalToolClosingText(undefined, call.name, args, output);
          }
          const tracked = failureTracker.recordResult(call.name, trackableOutput);
          // A re-read of a result the runtime condensed or folded away is how
          // the model gets it back, not a repeat.
          const repeatKey = repeatTracker.keyFor(call.name, args, tracked.output);
          repeatTracker.forgetIfOutOfView(repeatKey, priorMessages);
          const repeated = repeatTracker.recordCall(call.name, args, tracked.output);
          const toolMessage: PriorMessageWire = {
            role: 'tool',
            content: withRuntimeNote(repeated.output, opts?.runtimeNote),
            toolCallId: call.id,
          };
          priorMessages.push(toolMessage);
          repeatTracker.noteShown(repeatKey, toolMessage);
          if (tracked.shouldAbort) {
            this.transcript = [...priorMessages];
            throw ToolFailureTracker.buildAbort({
              providerLabel,
              toolName: call.name,
              count: tracked.count,
              surgicalEditsAvailable,
              delegationAvailable,
              ...(tracked.sourceFailureKind
                ? { sourceFailureKind: tracked.sourceFailureKind }
                : {}),
              ...(tracked.transportFailure ? { transportFailure: true } : {}),
            });
          }
          if (repeated.shouldAbort) {
            this.transcript = [...priorMessages];
            throw ToolRepeatTracker.buildAbort({
              providerLabel,
              toolName: call.name,
              args,
              count: repeated.count,
              registeredTools,
              ...(this.deps.activeCraftbookStep
                ? { activeStep: this.deps.activeCraftbookStep }
                : {}),
            });
          }
        }
        if (terminalActionClosing) {
          priorMessages.push({ role: 'assistant', content: terminalActionClosing });
          this.transcript = [...priorMessages];
          return terminalActionClosing;
        }
        if (projectMacroResult) {
          const closing = deriveProjectMacroClosing(projectMacroResult);
          priorMessages.push({ role: 'assistant', content: closing });
          this.transcript = [...priorMessages];
          return fullText ? `${fullText}\n${closing}` : closing;
        }
        if (projectMacroFailureCount >= PROJECT_MACRO_FAILURE_CAP) {
          const detail = lastProjectMacroFailure
            .replace(/^ERROR:\s*/i, '')
            .replace(/^start_(?:project|job) failed:\s*/i, '')
            .trim();
          const closing = `I couldn't start the project after ${PROJECT_MACRO_FAILURE_CAP} attempts.${detail ? ` ${detail}` : ''}`;
          priorMessages.push({ role: 'assistant', content: closing });
          this.transcript = [...priorMessages];
          return fullText ? `${fullText}\n${closing}` : closing;
        }
        if (toolImages.length)
          priorMessages.push({ role: 'user', content: TOOL_IMAGES_MESSAGE, images: toolImages });
        if (approvalPending) {
          // The user daemon owns approval and queues its answer as a new turn.
          // Preserve complete tool pairs, then free the turn for that answer.
          this.transcript = [...priorMessages];
          return fullText;
        }
        currentTurnStartIdx = await this.maybeCompactMidLoop(priorMessages, currentTurnStartIdx);
        this.makeRoomInTurn(priorMessages, currentTurnStartIdx);
        nextPrompt = ''; // tool results drive the next forward-pass
      }
      this.transcript = [...priorMessages];
      throw new Error('[remote] too many tool-call loops; aborting');
    } finally {
      clock.dispose();
      this.activePriorMessages = null;
      this.pendingPrompt = '';
    }
  }

  /**
   * Make room before each forward pass once the prompt is within a turn's room
   * of the limit: shorten long results the model has read, then fold the
   * turn's older steps. Same contract as the in-process local loops
   * (core local-loop/turn-step-fold.ts).
   */
  private makeRoomInTurn(priorMessages: PriorMessageWire[], turnStart: number): void {
    const room = makeRoomInLongTurn({
      messages: priorMessages,
      turnStart,
      numCtx: this.numCtx,
      estimatePromptChars: () => this.estimatePromptChars(),
      presented: (message) => this.presentedToolResults.has(message),
      previousFold: this.turnStepFold,
      fold: (limitChars) =>
        foldRemoteTurnSteps({
          priorMessages,
          turnStart,
          previous: this.turnStepFold,
          limitChars,
          allow: () => ++this.turnStepFoldsThisTurn <= LOCAL_TURN_LIMITS.inTurnFold,
        }),
    });
    if (room.reclaimed > 0) {
      log.info(
        `[remote] in-turn condensation reclaimed ${room.reclaimed} chars across ${room.shortened} tool result(s)`,
      );
      this.emitWarning(CONDENSED_TOOL_OUTPUT_NOTICE);
    }
    const fold = room.fold;
    if (!fold) return;
    this.turnStepFold = fold.state;
    log.info(
      `[remote] folded ${fold.steps} earlier step(s) of this turn (${fold.removed} messages, ${fold.freed} chars freed; ${fold.state.steps} folded in all)`,
    );
    if (fold.first) this.emitWarning(FOLDED_TURN_STEPS_NOTICE);
  }

  /** Compact older turns while a single remote tool loop is still running. */
  private async maybeCompactMidLoop(
    priorMessages: PriorMessageWire[],
    currentTurnStartIdx: number,
  ): Promise<number> {
    if (this.compactedThisTurn || !this.deps.requestCompaction) return currentTurnStartIdx;
    const estimatedTokens = Math.ceil(this.estimatePromptChars() / 4);
    // The limit every local turn shares (core context-policy.ts).
    if (estimatedTokens < contextLimitTokens(this.numCtx)) return currentTurnStartIdx;
    const prior = priorMessages
      .slice(0, currentTurnStartIdx)
      .filter(
        (m): m is Extract<PriorMessageWire, { role: 'user' | 'assistant' }> =>
          (m.role === 'user' || m.role === 'assistant') && m.content.length > 0,
      )
      .map((m) => ({ role: m.role, content: m.content }));
    if (prior.length < MID_LOOP_COMPACT_MIN_PRIOR) return currentTurnStartIdx;
    this.compactedThisTurn = true;
    try {
      const result = await this.deps.requestCompaction({
        priorMessages: prior,
        estimatedTokens,
        numCtx: this.numCtx,
      });
      if (!result) return currentTurnStartIdx;
      priorMessages.splice(0, currentTurnStartIdx, {
        role: 'assistant',
        content: result.syntheticContent,
      });
      this.emitWarning(autoCompactedNotice(currentTurnStartIdx, this.numCtx));
      log.info(
        `[remote] mid-loop compacted ${currentTurnStartIdx} prior message(s) → 1 synthesis (${result.syntheticContent.length} chars)`,
      );
      return 1;
    } catch (err) {
      log.warn(
        `[remote] mid-loop compaction request failed (continuing un-compacted): ${err instanceof Error ? err.message : String(err)}`,
      );
      return currentTurnStartIdx;
    }
  }

  private async postInfer(
    prompt: string,
    priorMessages: PriorMessageWire[],
    opts: SendAndWaitOpts | undefined,
    clock: TurnClock,
    includeAttachments = true,
    reducedThinking = false,
  ): Promise<RemoteForwardPass> {
    for (;;) {
      // Tool images ride the one request after the tool that returned them,
      // as on an in-process MLX engine (tool-image-retention.ts): resending a
      // deck review's slide renders with every later request re-encoded them
      // and forfeited the prefix cache each time. A text-only engine gets none.
      // In place: the tool loop, pressure estimation, and the transcript saved
      // at the end of the turn all read this array.
      if (imageCount(priorMessages) > 0) {
        const kept = this.engineRefusesImages
          ? withoutImages(priorMessages)
          : retireInspectedToolImages(priorMessages);
        if (kept !== priorMessages) priorMessages.splice(0, priorMessages.length, ...kept);
      }
      try {
        return await this.postInferOnce(
          prompt,
          priorMessages,
          opts,
          clock,
          includeAttachments,
          this.toolGrammarFallback,
          reducedThinking,
        );
      } catch (err) {
        if (err instanceof ImageHistoryRefusedError && !this.engineRefusesImages) {
          this.engineRefusesImages = true;
          log.warn(
            `[remote] ${this.deps.model} takes no image input; continuing without the ${imageCount(priorMessages)} image(s) in this conversation`,
          );
          continue;
        }
        const detail = err instanceof Error ? err.message : String(err);
        if (
          nativeProviderFromModel(this.deps.model) !== 'llama-cpp' ||
          !isLlamaCppGrammarParseError(detail) ||
          !this.advertisedTools()
        ) {
          throw err;
        }
        if (this.toolGrammarFallback === 'none') {
          this.toolGrammarFallback = 'simplified';
          log.warn(
            '[remote] older llama.cpp broker rejected tool grammar; retrying with structural tool schemas',
          );
          continue;
        }
        if (this.toolGrammarFallback === 'simplified') {
          this.toolGrammarFallback = 'permissive';
          log.warn(
            '[remote] structural tool grammar still rejected; retrying with permissive object parameters',
          );
          continue;
        }
        throw err;
      }
    }
  }

  private async postInferOnce(
    prompt: string,
    priorMessages: PriorMessageWire[],
    opts: SendAndWaitOpts | undefined,
    clock: TurnClock,
    includeAttachments: boolean,
    grammarFallback: RemoteToolGrammarFallback,
    reducedThinking: boolean,
  ): Promise<RemoteForwardPass> {
    const tools = this.advertisedTools(grammarFallback);

    const body: RemoteInferRequest = {
      ...(prompt.length > 0 && opts?.fileTurnIntent ? { fileTurnIntent: opts.fileTurnIntent } : {}),
      protocolVersion: priorMessages.some((m) => m.role === 'user' && m.images?.length)
        ? IMAGE_HISTORY_PROTOCOL_VERSION
        : PROTOCOL_VERSION,
      model: this.deps.model,
      systemMessage: this.systemMessage,
      ...(this.deps.systemPromptLayers ? { systemPromptLayers: this.deps.systemPromptLayers } : {}),
      ...(this.deps.volatileContext ? { volatileContext: this.deps.volatileContext } : {}),
      prompt,
      ...(prompt.length > 0 && opts?.classifierText !== undefined
        ? { classifierText: opts.classifierText }
        : {}),
      priorMessages,
      ...(tools ? { tools } : {}),
      ...(includeAttachments && opts?.attachments && opts.attachments.length > 0
        ? {
            attachments: opts.attachments.map((a: ImageAttachment) => ({
              base64: a.base64,
              mimeType: a.mimeType,
              filename: a.filename,
            })),
          }
        : {}),
      ...(this.deps.reasoningEffort ? { reasoningEffort: this.deps.reasoningEffort } : {}),
      ...(this.deps.tuning ? { tuning: this.deps.tuning } : {}),
      ...(reducedThinking ? { reducedThinking: true } : {}),
      queue: {
        lane: opts?.queue?.lane ?? 'interactive',
        ...(opts?.queue?.sessionId ? { sessionId: opts.queue.sessionId } : {}),
        ...(opts?.queue?.gezelId ? { gezelId: opts.queue.gezelId } : {}),
        ...(opts?.queue?.projectId ? { projectId: opts.queue.projectId } : {}),
        ...(opts?.queue?.actorLabel ? { actorLabel: opts.queue.actorLabel } : {}),
        ...(opts?.queue?.job ? { job: opts.queue.job } : {}),
        affinity: opts?.queue?.affinity ?? true,
      },
    };

    let res: Response;
    let start = Date.now();
    let backpressureAttempt = 0;
    let queueWaitPublished = false;
    const requestSignal = opts?.queue?.signal
      ? AbortSignal.any([opts.queue.signal, clock.signal])
      : clock.signal;
    for (;;) {
      const connection = this.deps.resolveConnection?.() ?? this.deps;
      start = Date.now();
      res = await fetchReachingRemote(
        this.reachTarget(),
        connection.fetch,
        `${connection.baseUrl}/v1/remote/infer`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${connection.token}`,
            Accept: 'text/event-stream',
          },
          body: JSON.stringify(body),
          signal: requestSignal,
        },
      );
      if (res.ok && res.body) break;

      const detail = await res.text().catch(() => '');
      if (
        isTenantConcurrencyResponse(res.status, detail) ||
        isEngineBusyResponse(res.status, detail)
      ) {
        if (!queueWaitPublished) {
          queueWaitPublished = true;
          // This is remote queue pressure, not a failed turn. Keep the same
          // UI state as a local ProviderQueue wait and retry until capacity
          // opens or the user cancels.
          opts?.queue?.onQueueWait?.({ aheadOf: 1 });
          log.info(`[remote] ${this.deps.model} waiting for broker capacity or a busy engine`);
        }
        // Waiting for capacity is queue time, like ProviderQueue's local
        // wait, so it must not consume the turn's timeout.
        clock.queued();
        await waitForRemoteCapacity(
          remoteBackpressureDelayMs(res.headers.get('retry-after'), backpressureAttempt++),
          opts?.queue?.signal,
        );
        clock.running();
        continue;
      }
      let payload: { error?: string; message?: string; requestId?: string } = {};
      try {
        const parsed: unknown = JSON.parse(detail);
        if (parsed && typeof parsed === 'object') payload = parsed as typeof payload;
      } catch {
        // Mixed-version brokers may return plain text; keep the diagnostic
        // fallback below for failures without a structured availability code.
      }
      if (payload.error === 'capacity_denied') {
        const error = new CapacityDeniedError(
          payload.message ??
            'This machine does not currently have enough memory to start the model.',
        );
        if (payload.requestId) Object.assign(error, { incidentId: payload.requestId });
        throw error;
      }
      const message = `[remote] /v1/remote/infer returned HTTP ${res.status} ${detail}`.trim();
      if (res.status === 422 && payload.error === 'image_history_not_supported_by_engine') {
        throw new ImageHistoryRefusedError(message);
      }
      throw new Error(message);
    }

    let text = '';
    let reasoning = '';
    let toolCalls: ExternalToolCall[] = [];
    let cutOff = false;
    let errFrame: { code: string; message: string; requestId?: string } | null = null;

    const signal = opts?.queue?.signal;
    const lost = (cause?: unknown) => {
      this.deps.onReachability?.(false);
      const target = this.reachTarget();
      return new RemoteUnreachableError(target.remoteId, target.label, 'stalled', { cause });
    };
    let outcome: 'complete' | 'stalled';
    try {
      outcome = await readSseFrames(
        res.body as ReadableStream<Uint8Array>,
        (raw) => {
          const parsed = RemoteInferFrameSchema.safeParse(raw);
          if (!parsed.success) {
            log.warn(`[remote] dropping unrecognized frame: ${JSON.stringify(raw).slice(0, 120)}`);
            return;
          }
          const frame = parsed.data;
          if (frame.type === 'queued') clock.queued();
          else clock.running();
          switch (frame.type) {
            case 'delta':
              text += frame.text;
              this.emitDelta(frame.text);
              break;
            case 'reasoning_delta':
              this.emitReasoningDelta(frame.text);
              break;
            case 'tool_args_delta':
              this.emitToolArgsDelta(frame.name, frame.text, {
                ...(frame.index !== undefined ? { index: frame.index } : {}),
                ...(frame.id ? { id: frame.id } : {}),
              });
              break;
            case 'wire_pulse':
              this.emitWirePulse();
              break;
            case 'tool_call':
              toolCalls = frame.calls.map((c) => ({
                id: c.id,
                name: c.name,
                arguments: c.arguments,
              }));
              break;
            case 'usage':
              if (frame.contextUtilization?.limit && frame.contextUtilization.limit > 0) {
                // Capacity can change between admission and inference. Keep A's
                // next pressure check calibrated to B's latest empirical limit.
                this.numCtx = frame.contextUtilization.limit;
              }
              this.emitUsage(
                buildTurnUsage({
                  model: frame.model,
                  inputTokens: frame.inputTokens,
                  outputTokens: frame.outputTokens,
                  durationMs: frame.durationMs ?? Date.now() - start,
                  ...(frame.cachedInputTokens !== undefined
                    ? { cachedInputTokens: frame.cachedInputTokens }
                    : {}),
                  ...(frame.contextUtilization !== undefined
                    ? { contextUtilization: frame.contextUtilization }
                    : {}),
                }),
              );
              break;
            case 'reasoning':
              reasoning += frame.text;
              this.lastReasoning = (this.lastReasoning ?? '') + frame.text;
              break;
            case 'warning':
              this.emitWarning(frame.message);
              break;
            case 'queued':
              opts?.queue?.onQueueWait?.({ aheadOf: frame.aheadOf ?? 0 });
              break;
            case 'phase': {
              // New brokers identify the native provider explicitly. Retain the
              // model-prefix fallback so a newly upgraded user daemon can still
              // consume phase frames from the first rolling-compatible broker.
              const provider = frame.provider ?? nativeProviderFromModel(this.deps.model);
              if (provider) {
                if (typeof frame.ttftMs === 'number') {
                  // This is deliberately written by A as well as B: Settings →
                  // Open logs opens the per-user daemon log, while the machine
                  // broker's stdout is admin-protected on packaged installs.
                  log.info(
                    `[remote] TTFT ${frame.ttftMs}ms (engine=${provider} model=${this.deps.model})`,
                  );
                }
                this.emitEnginePhase({
                  provider,
                  phase: frame.phase,
                  ...(frame.detail ? { detail: frame.detail } : {}),
                  ...(typeof frame.progress === 'number' ? { progress: frame.progress } : {}),
                  ...(typeof frame.ttftMs === 'number' ? { ttftMs: frame.ttftMs } : {}),
                  ...(typeof frame.outputTokens === 'number'
                    ? { outputTokens: frame.outputTokens }
                    : {}),
                  ...(typeof frame.tokensPerSec === 'number'
                    ? { tokensPerSec: frame.tokensPerSec }
                    : {}),
                });
              }
              break;
            }
            case 'turn_stats':
              this.emitTurnStats({
                provider: frame.provider,
                promptTokens: frame.promptTokens,
                completionTokens: frame.completionTokens,
                durationMs: frame.durationMs,
                ...(typeof frame.ttftMs === 'number' ? { ttftMs: frame.ttftMs } : {}),
                ...(typeof frame.promptTokensPerSec === 'number'
                  ? { promptTokensPerSec: frame.promptTokensPerSec }
                  : {}),
                ...(typeof frame.cachedPromptTokens === 'number'
                  ? { cachedPromptTokens: frame.cachedPromptTokens }
                  : {}),
                ...(typeof frame.tokensPerSec === 'number'
                  ? { tokensPerSec: frame.tokensPerSec }
                  : {}),
              });
              break;
            case 'engine_stats':
              this.emitEngineStats({
                provider: frame.provider,
                ramAllocBytes: frame.ramAllocBytes,
              });
              break;
            case 'error':
              errFrame = {
                code: frame.code,
                message: frame.message,
                ...(frame.requestId ? { requestId: frame.requestId } : {}),
              };
              break;
            case 'done':
              cutOff = frame.cutOff === true;
              break;
            default:
              break;
          }
        },
        { idleMs: REMOTE_STREAM_IDLE_MS },
      );
    } catch (err) {
      clock.signal.throwIfAborted();
      if (signal?.aborted || !isRemoteUnreachableError(err)) throw err;
      throw lost(err);
    }
    if (outcome === 'stalled' && !signal?.aborted) throw lost();

    if (errFrame) {
      const remoteError = errFrame as { code: string; message: string; requestId?: string };
      const error =
        remoteError.code === 'capacity_denied'
          ? new CapacityDeniedError(remoteError.message)
          : remoteError.code === 'engine_busy'
            ? new EngineBusyError(remoteError.message)
            : new Error(`[remote] ${remoteError.code}: ${remoteError.message}`);
      if (remoteError.requestId) Object.assign(error, { incidentId: remoteError.requestId });
      throw error;
    }
    return { text, toolCalls, reasoning, cutOff };
  }

  private reachTarget(): RemoteReachTarget {
    return {
      remoteId: this.deps.remoteId ?? '',
      label: this.deps.label ?? 'The paired server',
      ...(this.deps.onReachability ? { onReachability: this.deps.onReachability } : {}),
    };
  }

  private advertisedTools(
    grammarFallback: RemoteToolGrammarFallback = 'none',
  ): ExternalToolSpec[] | undefined {
    const bridgeTools = this.deps.bridges.isEmpty()
      ? []
      : this.deps.bridges.getOpenAITools().map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        }));
    const tools = [...bridgeTools, ...(this.deps.externalTools ?? [])];
    if (tools.length === 0) return undefined;
    if (grammarFallback === 'none') return tools;
    return tools.map((tool) => ({
      ...tool,
      parameters:
        grammarFallback === 'simplified'
          ? (simplifyJsonSchemaForLlamaCpp(tool.parameters) as Record<string, unknown>)
          : { type: 'object' },
    }));
  }
}

/**
 * A reply that hears nothing for this long, from a server that has proved it
 * sends keep-alives, has lost its server: three missed heartbeats.
 */
export const REMOTE_STREAM_IDLE_MS = REMOTE_STREAM_HEARTBEAT_MS * 3;
const STREAM_WATCHDOG_POLL_MS = 5_000;

/**
 * Minimal SSE reader: decode the stream, split on the blank-line frame
 * boundary, JSON-parse each `data:` payload, and hand the raw object to the
 * callback (the caller schema-validates). Tolerates `:`-comment keep-alive
 * lines and multi-line `data:` fields.
 *
 * With `idleMs`, a server that vanishes mid-reply (it slept, or this device
 * left its network) ends the read as `'stalled'` instead of waiting on a
 * socket the OS may hold open for many minutes. The watchdog arms only once a
 * keep-alive comment has arrived — a server from before heartbeats can be
 * silent through a long prefill and must not be cut off — and counts awake
 * time, polling rather than arming one timer, so a nap on this side is not
 * mistaken for the server going quiet.
 */
export async function readSseFrames(
  body: ReadableStream<Uint8Array>,
  onFrame: (raw: unknown) => void,
  watch?: { idleMs: number; pollMs?: number },
): Promise<'complete' | 'stalled'> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let heartbeats = false;
  let stalled = false;
  let lastHeard = awakeNow();
  const watchdog = watch
    ? setInterval(() => {
        if (!heartbeats || awakeNow() - lastHeard <= watch.idleMs) return;
        stalled = true;
        void reader.cancel(new Error('remote stream went silent')).catch(() => {});
      }, watch.pollMs ?? STREAM_WATCHDOG_POLL_MS)
    : null;
  watchdog?.unref?.();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      lastHeard = awakeNow();
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const lines = rawEvent.split('\n');
        if (lines.some((line) => line.startsWith(':'))) heartbeats = true;
        const data = lines
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('');
        if (data) {
          try {
            onFrame(JSON.parse(data));
          } catch {
            /* ignore unparseable frame */
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    if (watchdog) clearInterval(watchdog);
    reader.releaseLock();
  }
  return stalled ? 'stalled' : 'complete';
}
