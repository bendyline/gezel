/**
 * The tool loop as one contract: an engine that can open a session, a turn
 * (instructions, history, the new message, tools and the function that runs
 * them), and the events that come back. The desktop route, the phone's
 * in-process transport and Gezel's own runtimes all drive the same runner
 * through it, so a model behaves the same wherever a turn runs and an app
 * writes its tools once.
 *
 * The host supplies only {@link ToolLoopEngine}. Everything a product layers
 * on top (its own tool wrappers, a failure ledger, a task's terminal tools)
 * arrives through {@link ToolLoopHooks}, so the runner itself knows nothing
 * about projects, sessions or stores.
 */

import type { HostToolExecutor, SystemPromptLayers } from '../local-loop/engine-host.js';
import type { McpServerSpec } from '../local-loop/mcp-spec.js';
import type { McpToolWrapper, McpToolWrapperContext } from '../local-loop/mcp-wrapper-types.js';
import type {
  ActiveCraftbookStep,
  LLMSession,
  SendAndWaitOpts,
  TerminalToolPolicy,
  WireTranscriptEntry,
} from '../local-loop/provider-contract.js';
import type { UnresolvedToolFailureLedger } from '../local-loop/unresolved-tool-failure-ledger.js';
import type { ResolvedModelProfile } from '../model-profile/types.js';
import type {
  AppTurnErrorCode,
  AppTurnEvent,
  AppTurnFinishReason,
  AppTurnUsage,
} from '../schemas/app-turn.js';

/** A tool as a turn offers it to the model. */
export interface ToolLoopTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments; an object schema. */
  parameters: Record<string, unknown>;
  /** How long one call may run, awake time. Defaults to a minute. */
  timeoutMs?: number;
  /** Kept when the roster shrinks to fit a small window. */
  core?: boolean;
}

/** One call the model made, handed to whoever runs the turn's tools. */
export interface ToolLoopCall {
  callId: string;
  name: string;
  /** Repaired against the tool's schema and checked for required fields. */
  args: Record<string, unknown>;
  /** 1 for the turn's first call. */
  ordinal: number;
  /**
   * Characters of result the context window has room for. A longer result
   * is cut, so a tool that can page (a file reader) should use this to
   * return a whole first part and say how to ask for the rest.
   */
  budgetChars: number;
  /** The model's window on this machine, in tokens. */
  contextWindow: number;
  timeoutMs: number;
  /** Fires when the turn is cancelled or the call runs out of time. */
  signal: AbortSignal;
}

export interface ToolLoopResult {
  text: string;
  /** The tool ran and failed; `text` is what the model should read about it. */
  isError?: boolean;
  /**
   * End the turn after this result. With `text`, that text is the turn's
   * reply; without, the reply is whatever the model had already said.
   */
  endTurn?: boolean | { text: string };
}

/** What a session is opened with. */
export interface ToolLoopSessionInit {
  systemMessage: string;
  priorMessages: WireTranscriptEntry[];
  executor: HostToolExecutor;
  temperature?: number;
  reasoningEffort?: string;
  maxOutputTokens?: number;
  volatileContext?: string;
  systemPromptLayers?: SystemPromptLayers;
  terminalToolPolicy?: TerminalToolPolicy;
  activeCraftbookStep?: ActiveCraftbookStep;
}

/**
 * The model a turn runs on, as one host reaches it. This is the whole of
 * what differs between the daemon, an embedded inference host and a phone.
 */
export interface ToolLoopEngine {
  readonly model: string;
  /** The window the model runs with on this machine, in tokens. */
  readonly contextWindow: number;
  /** The reply cap the engine applies, when it has one of its own. */
  readonly maxOutputTokens?: number;
  /**
   * `wire`: sessions return a transcript that replays tool calls and
   * results exactly. `text`: the engine keeps only what was said.
   */
  readonly transcript: 'wire' | 'text';
  readonly profile?: ResolvedModelProfile;
  /** Phone or tablet hardware, where each prompt token is slow to read. */
  readonly constrainedDevice?: boolean;
  openSession(init: ToolLoopSessionInit): Promise<LLMSession>;
  /** The turn's ceiling and its place in the engine's queue. */
  readonly send?: Pick<SendAndWaitOpts, 'timeoutMs' | 'queue'>;
}

/**
 * Where a product plugs its own behavior into the runner. An app-facing host
 * passes none of these; Gezel's runtimes pass what they used to hard-wire.
 */
export interface ToolLoopHooks {
  /** Extra per-call wrappers, run with {@link wrapperSpec} as their server. */
  wrappers?: readonly McpToolWrapper[];
  /**
   * The tool server the wrappers are matched against. Defaults to an
   * in-memory app server, which only the general wrappers apply to.
   */
  wrapperSpec?: McpServerSpec;
  modelTier?: McpToolWrapperContext['modelTier'];
  isMeester?: boolean;
  ledger?: UnresolvedToolFailureLedger;
  /** Maps a name the model used onto a tool in the roster (legacy spellings). */
  resolveName?(name: string): string | undefined;
  /** Overrides the description the model is shown for a tool. */
  describeTool?(name: string): string | undefined;
  /** Runs before each call; throwing fails that call with the message. */
  beforeCall?(call: ToolLoopCall): Promise<void>;
  /**
   * `gezel` (the default) refuses tools named like Gezel's own, whose names
   * the loop keys behavior on. Only a host that offers Gezel's real tools
   * passes `none`.
   */
  reservedNames?: 'gezel' | 'none';
  session?: Pick<
    ToolLoopSessionInit,
    'terminalToolPolicy' | 'activeCraftbookStep' | 'volatileContext' | 'systemPromptLayers'
  > & { requiredTool?: string };
}

export interface ToolLoopLimits {
  /** Tool calls the turn may make. Defaults to 24, at most 96. */
  maxToolCalls?: number;
  /** Default time for one call when its tool names none. */
  toolTimeoutMs?: number;
  maxOutputTokens?: number;
}

/** One turn, as whoever runs it describes it. */
export interface ToolLoopTurn {
  turnId: string;
  /** The system prompt. Identical across a conversation's turns. */
  instructions: string;
  /** The conversation before this turn, as earlier turns returned it. */
  history: readonly WireTranscriptEntry[];
  input: string;
  /** Per-turn facts; sent with the message, never in the system prompt. */
  context?: string;
  tools: readonly ToolLoopTool[];
  runTool(call: ToolLoopCall): Promise<ToolLoopResult>;
  limits?: ToolLoopLimits;
  temperature?: number;
  reasoningEffort?: string;
  /** Ties this turn's prompt cache to earlier turns of the conversation. */
  conversationId?: string;
  /** `none` leaves the instructions exactly as given. */
  toolGuidance?: 'auto' | 'none';
  signal: AbortSignal;
  emit(event: AppTurnEvent): void;
  hooks?: ToolLoopHooks;
}

export interface ToolLoopOutcome {
  text: string;
  finishReason: AppTurnFinishReason;
  usage: AppTurnUsage | null;
  /** Entries to append to the conversation, the user entry first. */
  append: WireTranscriptEntry[];
  /** False when the turn stopped part way; the entries are still true. */
  complete: boolean;
}

/** A turn that could not start, or stopped, for a reason an app can act on. */
export class ToolLoopError extends Error {
  constructor(
    readonly code: AppTurnErrorCode,
    message: string,
    /** What the turn had already produced, when it had started. */
    readonly partial?: Pick<ToolLoopOutcome, 'append'>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ToolLoopError';
  }
}
