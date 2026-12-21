/**
 * Runs one turn through an engine's session, with the turn's own tools.
 *
 * Preparing is separate from running so a host can refuse a turn with a
 * plain error (a bad roster, a model that cannot loop) before it has opened
 * an event stream, and stream everything after.
 */

import type {
  LLMSession,
  TurnUsage,
  WireTranscriptEntry,
} from '../local-loop/provider-contract.js';
import { createLogger } from '../log.js';
import {
  APP_TURN_PROTOCOL,
  type AppTurnEvent,
  type AppTurnFinishReason,
  type AppTurnMessage,
  type AppTurnUsage,
} from '../schemas/app-turn.js';
import { isTurnCancelledMessage } from '../turn-cancel.js';
import { CallbackToolExecutor } from './callback-executor.js';
import {
  type ToolLoopEngine,
  ToolLoopError,
  type ToolLoopOutcome,
  type ToolLoopTurn,
} from './contract.js';
import { type HistoryFit, fitWireHistory } from './fit-history.js';
import {
  type ToolListingChoice,
  assertToolRoster,
  chooseToolListing,
  toolConductNote,
} from './listing.js';
import { createChatProgressReporter } from './progress.js';
import { ReplyPrinter, visibleReply } from './visible-reply.js';

const log = createLogger('tool-loop');

/**
 * The message as the model receives it. Per-turn context goes ahead of the
 * person's words, marked off so neither reads as part of the other, and it
 * is this exact text the transcript keeps: replaying it reproduces the
 * prompt the engine cached.
 */
export function composeTurnInput(input: string, context?: string): string {
  const facts = context?.trim();
  return facts ? `[Context for this message]\n${facts}\n[End of context]\n\n${input}` : input;
}

export function wireEntryFromMessage(message: AppTurnMessage): WireTranscriptEntry {
  if (message.role === 'tool') {
    return { role: 'tool', content: message.content, toolCallId: message.toolCallId };
  }
  if (message.role === 'assistant' && message.toolCalls) {
    return { role: 'assistant', content: message.content, toolCalls: message.toolCalls };
  }
  return { role: message.role, content: message.content };
}

export function messageFromWireEntry(entry: WireTranscriptEntry): AppTurnMessage {
  if (entry.role === 'tool') {
    return { role: 'tool', toolCallId: entry.toolCallId, content: entry.content };
  }
  if ('toolCalls' in entry && entry.toolCalls.length > 0) {
    return { role: 'assistant', content: entry.content, toolCalls: entry.toolCalls };
  }
  return { role: entry.role, content: entry.content };
}

/**
 * Cuts a transcript back to its last point a chat template accepts: a turn
 * stopped while a tool ran leaves a call with no result, and replaying that
 * is an error on every engine.
 */
export function sealWireTranscript(entries: readonly WireTranscriptEntry[]): WireTranscriptEntry[] {
  const sealed: WireTranscriptEntry[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (entry.role === 'tool') continue;
    if (!('toolCalls' in entry) || entry.toolCalls.length === 0) {
      sealed.push(entry);
      continue;
    }
    const results: WireTranscriptEntry[] = [];
    let next = index + 1;
    while (next < entries.length && entries[next]!.role === 'tool') results.push(entries[next++]!);
    const answered = new Set(
      results.map((result) => (result as { toolCallId: string }).toolCallId),
    );
    if (!entry.toolCalls.every((call) => answered.has(call.id))) break;
    sealed.push(entry, ...results);
    index = next - 1;
  }
  return sealed;
}

function usageOf(usage: TurnUsage | null): AppTurnUsage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cachedInputTokens !== undefined
      ? { cachedInputTokens: usage.cachedInputTokens }
      : {}),
  };
}

export interface PreparedToolLoopTurn {
  /** What `turn.started` will report; known before any event is sent. */
  readonly started: Extract<AppTurnEvent, { type: 'turn.started' }>;
  /** Runs the turn to its end. Call once. */
  run(): Promise<ToolLoopOutcome>;
  /** Releases the session without running, for a host that changes its mind. */
  discard(): Promise<void>;
}

interface Prepared {
  session: LLMSession;
  executor: CallbackToolExecutor;
  listing: ToolListingChoice;
  fit: HistoryFit;
  prompt: string;
  /** Where the executor's events go; the run points it at its own forwarder. */
  toolEvents: { emit(event: AppTurnEvent): void };
}

/**
 * Checks the turn, chooses its tool listing, fits its history and opens the
 * session. Throws {@link ToolLoopError} when the turn cannot run as asked.
 */
export async function prepareToolLoopTurn(
  engine: ToolLoopEngine,
  turn: ToolLoopTurn,
): Promise<PreparedToolLoopTurn> {
  const hooks = turn.hooks;
  assertToolRoster(turn.tools, hooks?.reservedNames ?? 'gezel');
  const listing = chooseToolListing(turn.tools, {
    contextWindow: engine.contextWindow,
    ...(engine.constrainedDevice ? { constrainedDevice: true } : {}),
  });
  const tier = hooks?.modelTier ?? engine.profile?.tier;
  const systemMessage =
    turn.toolGuidance !== 'none' && listing.tools.length > 0
      ? `${turn.instructions}\n\n${toolConductNote(tier)}`.trim()
      : turn.instructions;
  const prompt = composeTurnInput(turn.input, turn.context);
  const fit = fitWireHistory(turn.history, {
    contextWindow: engine.contextWindow,
    fixedChars: systemMessage.length + listing.tokens * 4 + prompt.length,
  });
  const toolEvents = { emit: turn.emit as (event: AppTurnEvent) => void };
  const executor = new CallbackToolExecutor({
    tools: listing.tools,
    run: turn.runTool,
    contextWindow: engine.contextWindow,
    signal: turn.signal,
    ...(turn.limits ? { limits: turn.limits } : {}),
    hooks: { ...hooks, ...(tier ? { modelTier: tier } : {}) },
    ...(engine.profile ? { profile: engine.profile } : {}),
    emit: (event) => toolEvents.emit(event),
    newCallId: (ordinal) => `${turn.turnId}-${ordinal}`,
  });
  const maxOutputTokens = turn.limits?.maxOutputTokens ?? engine.maxOutputTokens;
  const { requiredTool: _requiredTool, ...sessionHooks } = hooks?.session ?? {};
  const session = await engine.openSession({
    systemMessage,
    priorMessages: fit.entries,
    executor,
    ...(turn.temperature !== undefined ? { temperature: turn.temperature } : {}),
    ...(turn.reasoningEffort ? { reasoningEffort: turn.reasoningEffort } : {}),
    ...(turn.limits?.maxOutputTokens !== undefined
      ? { maxOutputTokens: turn.limits.maxOutputTokens }
      : {}),
    ...sessionHooks,
  });
  const prepared: Prepared = { session, executor, listing, fit, prompt, toolEvents };
  let used = false;
  return {
    started: {
      type: 'turn.started',
      turnId: turn.turnId,
      protocol: APP_TURN_PROTOCOL,
      model: session.model ?? engine.model,
      contextWindow: session.numCtx ?? engine.contextWindow,
      maxOutputTokens: maxOutputTokens ?? null,
      toolListing: listing.listing,
      history: { kept: fit.kept, trimmed: fit.trimmed, condensed: fit.condensed },
    },
    run() {
      if (used) throw new Error('A prepared turn runs once');
      used = true;
      return runPrepared(engine, turn, prepared);
    },
    async discard() {
      if (used) return;
      used = true;
      await session.disconnect().catch(() => undefined);
    },
  };
}

/** {@link prepareToolLoopTurn} and its run in one call, emitting `turn.started` first. */
export async function runToolLoopTurn(
  engine: ToolLoopEngine,
  turn: ToolLoopTurn,
): Promise<ToolLoopOutcome> {
  const prepared = await prepareToolLoopTurn(engine, turn);
  turn.emit(prepared.started);
  return prepared.run();
}

async function runPrepared(
  engine: ToolLoopEngine,
  turn: ToolLoopTurn,
  { session, executor, fit, prompt, toolEvents }: Prepared,
): Promise<ToolLoopOutcome> {
  const window = session.numCtx ?? engine.contextWindow;
  let streamed = '';
  let usage: TurnUsage | null = null;
  const progress = createChatProgressReporter((value) =>
    turn.emit({ type: 'progress', progress: value }),
  );
  const reportContext = () => {
    const chars = session.estimatePromptChars?.();
    if (chars === undefined) return;
    turn.emit({
      type: 'context',
      usedTokens: Math.ceil(chars / 3.2),
      window,
      condensed: false,
    });
  };
  const emit = turn.emit;
  // An app shows `delta` as the reply, so it gets the reply without the tool
  // calls a local model may write into its text. `streamed` and the transcript
  // keep what the model wrote.
  const reply = new ReplyPrinter((content) => emit({ type: 'delta', content }));
  // The window fills as tool results land, so a reading follows each one.
  toolEvents.emit = (event) => {
    if (event.type === 'tool.started') reply.toolCalled();
    emit(event);
    if (event.type === 'tool.finished') reportContext();
  };

  const unsubscribe = [
    session.onDelta((chunk) => {
      streamed += chunk;
      progress.activity('generating');
      reply.push(chunk);
    }),
    session.onUsage((value) => {
      usage = value;
    }),
    session.onReasoningDelta?.((chunk) => {
      progress.activity('reasoning');
      if (chunk) emit({ type: 'reasoning', content: chunk });
    }),
    session.onEnginePhase?.((event) => progress.engine(event)),
    session.onWarning?.((message) => emit({ type: 'notice', code: 'engine_warning', message })),
  ];

  /** This turn's entries, from the session where it can say, else from what was heard. */
  const appended = (text: string, complete: boolean): WireTranscriptEntry[] => {
    const transcript = engine.transcript === 'wire' ? session.getWireTranscript?.() : undefined;
    if (transcript && transcript.length >= fit.entries.length) {
      const own = transcript.slice(fit.entries.length);
      return complete ? own : sealWireTranscript(own);
    }
    const entries: WireTranscriptEntry[] = [{ role: 'user', content: prompt }];
    if (text) entries.push({ role: 'assistant', content: text });
    return entries;
  };

  progress.start();
  try {
    const text = await session.sendAndWait(prompt, {
      ...(engine.send?.timeoutMs !== undefined ? { timeoutMs: engine.send.timeoutMs } : {}),
      ...(turn.hooks?.session?.requiredTool
        ? { requiredTool: turn.hooks.session.requiredTool }
        : {}),
      ...(turn.conversationId ? { cacheKey: turn.conversationId } : {}),
      queue: { lane: 'interactive', ...engine.send?.queue, signal: turn.signal },
    });
    progress.flush();
    reply.finish(text);
    const finishReason: AppTurnFinishReason =
      executor.turnEnd ?? (session.lastTurnFinish?.reason === 'length' ? 'length' : 'stop');
    return {
      text: visibleReply(text, false),
      finishReason,
      usage: usageOf(usage),
      append: appended(text, true),
      complete: true,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (turn.signal.aborted || isTurnCancelledMessage(message)) {
      return {
        // What was shown: a call cut off mid-way is not part of the reply.
        text: reply.shown,
        finishReason: 'cancelled',
        usage: usageOf(usage),
        append: appended(streamed, false),
        complete: false,
      };
    }
    if (error instanceof ToolLoopError) throw error;
    const code = (error as { code?: unknown }).code;
    log.warn(`turn ${turn.turnId} failed: ${message}`);
    throw new ToolLoopError(
      code === 'context-overflow' ? 'context_length_exceeded' : 'engine_failure',
      message,
      { append: appended(streamed, false) },
      { cause: error },
    );
  } finally {
    for (const off of unsubscribe) off?.();
    await session.disconnect().catch(() => undefined);
    await executor.stop();
  }
}
