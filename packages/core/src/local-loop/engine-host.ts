/**
 * What the local loop needs from the host it runs in: something to execute
 * tools, the engine it talks to, and that engine's prompt cache. The daemon
 * supplies its MCP bridge pool and llama-server provider; a phone supplies
 * its own tool executor and native engine. The loop never sees which.
 */

import type { ProviderQueue } from '../runtime/provider-queue.js';
import type {
  DegenerateEngineReport,
  DegenerateRecovery,
  DraftAcceptanceSample,
  DraftAcceptanceVerdict,
} from './degenerate-output.js';

/** A tool as the model is offered it (OpenAI function-tool shape). */
export interface LocalToolDefinition {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
}

/** How much of the context a tool result may take. */
export interface LocalToolOutputBudget {
  budgetChars?: number;
  numCtxTokens?: number;
  /** Reclaim context for this result before capping it. Receives only its
   * character count, bounded by the ordinary output ceiling. The returned
   * budget is still subject to all normal caps. */
  prepareOutputBudget?: (resultChars: number) => Promise<number>;
  onImages?: (images: Array<{ base64: string; mimeType: string }>) => void;
  onApprovalPending?: () => void;
  /**
   * The tool's result asks for the turn to end once it is recorded. With
   * `text`, that text is the turn's reply; without, the reply is what the
   * model had already said. A session that cannot end a turn early leaves
   * this unset, and the executor's caller sees the turn continue.
   */
  onEndTurn?: (text?: string) => void;
}

/** Runs the model's tool calls; results come back as the text the model reads. */
export interface LocalToolExecutor {
  isEmpty(): boolean;
  getOpenAITools(): LocalToolDefinition[];
  hasTool(name: string): boolean;
  callTool(
    name: string,
    args: Record<string, unknown>,
    opts?: LocalToolOutputBudget,
  ): Promise<string>;
  stop(): Promise<void>;
}

/**
 * The executor a provider's session is built with. Beyond running calls it
 * answers the two questions a provider asks before offering a tool, and can
 * report a failure as a value instead of the `ERROR:` text the loop reads.
 */
export interface HostToolExecutor extends LocalToolExecutor {
  hasCallableRestriction(): boolean;
  isRestrictedFromCalling(name: string): boolean;
  callToolRich(
    name: string,
    args: Record<string, unknown>,
    options?: LocalToolOutputBudget,
  ): Promise<{ text: string; isError: boolean }>;
}

/** The stable system prompt split at the gezel/project boundary, for layered prefix caches. */
export interface SystemPromptLayers {
  /** Gezel-identity leading prefix (before the project-context band). */
  gezel: string;
  /** Full stable system message (= the bytes sent as messages[0]). */
  project: string;
}

/** The engine's per-session prompt cache, when it has one. */
export interface LocalPromptCacheAdapter {
  prepareForSend(
    sessionId: string,
    systemMessage: string,
    layers?: SystemPromptLayers,
  ): Promise<void>;
  buildRequestExtras(sessionId: string): Record<string, unknown>;
  /**
   * Request fields that keep `key` on one slot for as long as the engine
   * runs, with nothing restored from disk or saved to it under that key. For
   * a conversation the engine does not own (a turn run for an app): it gets
   * the slot that already holds its prefix, and its content never outlives
   * the engine process. Optional; without it such a turn relies on the
   * engine's own prefix matching.
   */
  pinInMemory?(key: string): Promise<Record<string, unknown>>;
}

/**
 * How far a tool grammar was relaxed after llama.cpp rejected it: pattern
 * constraints stripped, then structural schemas, then no grammar at all.
 */
export type ToolGrammarFallback = 'none' | 'strip-patterns' | 'simplified' | 'permissive';

/** The engine the loop sends requests to, and the state it keeps across sessions. */
export interface LocalEngineHost {
  /** Provider name, for disposal errors and queue attribution. */
  readonly name: string;
  /** The engine's scheduler; a turn holds a slot for its whole tool loop. */
  readonly queue: ProviderQueue;
  readonly supportsForcedToolChoice: boolean;
  readonly isDisposed: boolean;
  acquireExclusiveEngineRequest(
    label: string,
    signal?: AbortSignal,
    onWait?: (info: { aheadOf: number }) => void,
  ): Promise<() => void>;
  getCacheAdapter(): LocalPromptCacheAdapter | null | undefined;
  toolGrammarFloorFor(toolCount: number): ToolGrammarFallback;
  noteToolGrammarFloor(toolCount: number, tier: ToolGrammarFallback): void;
  noteForcedToolChoiceUnsupported(): void;
  /**
   * The turn loop gave up on the engine's output (see degenerate-output.ts).
   * Drop the saved prompt state this session would restore, since a
   * corrupted snapshot restored into a fresh engine fails the same way, and
   * restart the engine without saving anything it holds when the report
   * condemns it (`DegenerateStrikes`). A boolean answer is read as
   * restarted or not. Optional: a host that cannot restart its engine leaves
   * it out and the turn simply ends.
   */
  recoverFromDegenerateOutput?(
    report: DegenerateEngineReport,
  ): Promise<DegenerateRecovery | boolean>;
  /**
   * Judge one reply's draft acceptance against this engine process's own
   * record. Optional; only hosts that can restart their engine supply it.
   */
  judgeDraftAcceptance?(sample: DraftAcceptanceSample): DraftAcceptanceVerdict;
  // Method syntax: the host keeps its own session type.
  _registerActiveSession(session: object): void;
  _deregisterActiveSession(session: object): void;
}

export type NativeEnginePanicKind =
  | 'cuda-invalid-argument'
  | 'cuda-out-of-memory'
  | 'cuda-illegal-memory-access'
  | 'cuda-device-assert'
  /**
   * The CUDA build carries no code this GPU can run: no kernel image for its
   * architecture, or PTX the installed driver is too old to compile. A fact
   * about the build and the machine, never the work, so unlike every other
   * printed fault it counts toward the build's quarantine. The linux-arm64
   * CUDA build ships GB10 kernels only, so any other arm64 NVIDIA GPU dies
   * this way on every start.
   */
  | 'cuda-unsupported-device'
  | 'cuda-error'
  | 'vulkan-out-of-memory'
  | 'assertion-failed'
  /**
   * Linux's out-of-memory killer stopped the engine: it died by SIGKILL
   * that the supervisor did not send, and the kernel's `oom_kill` counter
   * rose while it ran. The computer ran out of memory — the model and
   * everything else running together did not fit — so it is never a
   * fault of the build, and moving weights from GPU to RAM cannot help.
   */
  | 'host-out-of-memory'
  /**
   * Windows: the engine could not load a runtime DLL the whole machine
   * provides, most often the Microsoft Visual C++ runtime, which nothing
   * installs for an npm or CLI install. Inferred from a silent DLL load
   * status (missing-dll.ts), never printed. The machine's, not the build's:
   * every build needs the same runtime, so it never counts toward a
   * quarantine, and installing the runtime is the fix.
   */
  | 'missing-runtime'
  /**
   * SIGILL. Every other kind is recognized from a line the engine
   * printed; this one is inferred from the signal, because a binary
   * whose instructions the CPU cannot decode usually dies without
   * printing anything at all. That silence is exactly what made it hard
   * to diagnose in the field — the crash reported a bare signal name and
   * no attribution, so it read as a generic engine fault rather than
   * "this build cannot run on this machine."
   *
   * Two distinct causes land here and both mean the same thing for the
   * user: an instruction above the CPU's feature level (a build tuned to
   * the CI runner rather than to the target), or a `ud2` trap on an
   * unreachable/abort path inside GPU library init.
   */
  | 'illegal-instruction';

export interface NativeEngineExitSnapshot {
  /** Stable correlation key included in the lifecycle log and provider error. */
  incidentId: string;
  pid?: number;
  startedAt: number;
  exitedAt: number;
  uptimeMs: number;
  code: number | null;
  signal: NodeJS.Signals | null;
  expected: boolean;
  expectedReason?: string;
  panicKind?: NativeEnginePanicKind;
  panicLine?: string;
  /**
   * Windows: the DLL an engine could not load at startup, and what a person
   * can do about it. Present only when the import check named one.
   */
  dllLoadFailure?: {
    kind: 'vc-runtime' | 'graphics-driver' | 'engine-files' | 'other';
    dll?: string;
    /** For the person. */
    summary: string;
  };
  /**
   * False when the engine died during startup, before it ever answered
   * on its readiness endpoint. The distinction decides whether a crash
   * is attributable to the BUILD (never worked here) or to the WORK (a
   * model, a request, an allocation) — only the former is safe to
   * quarantine a backend over.
   */
  reachedReady: boolean;
  /** Bounded stdout/stderr tail retained in memory for diagnostics. */
  outputTail: string;
  diagnostics?: Record<string, string | number | boolean>;
}
