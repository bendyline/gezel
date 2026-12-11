import { APP_TOOL_MAX_RESULT_CHARS, turnCancelledMessage } from '@bendyline/gezel';
import { GezelSdkError } from '@bendyline/gezel-app-sdk/browser';
import {
  type AppTurnEvent,
  type AppTurnRequest,
  AppTurnRequestSchema,
  AppTurnToolResultSchema,
} from '@bendyline/gezel/app-models';
import type { PortableInference } from '@bendyline/gezel/mobile-inference';
import { resolveMobileInferenceLimits } from '@bendyline/gezel/mobile-providers';
import {
  type ToolLoopCall,
  ToolLoopError,
  type ToolLoopResult,
  type ToolLoopTool,
  assertToolRoster,
  messageFromWireEntry,
  nativeToolLoopEngine,
  prepareToolLoopTurn,
  wireEntryFromMessage,
} from '@bendyline/gezel/tool-loop';
import { catalogEntryFor } from './catalog.js';
import { claimEngineForTurn } from './engine-lease.js';
import { MIN_TOOL_LOOP_WINDOW, requireModel, runsToolLoop } from './models.js';

interface LiveTurn {
  controller: AbortController;
  pending: Map<string, (result: ToolLoopResult) => void>;
  /** Settles once the turn has ended and let go of the engine. */
  done: Promise<void>;
}

const abortError = () => new DOMException('The operation was aborted', 'AbortError');

function issues(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }) {
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}

function turnError(error: ToolLoopError): GezelSdkError {
  return new GezelSdkError(error.message, { code: error.code, cause: error });
}

/**
 * `/v1/turns` inside the app: the contract the desktop serves, on the phone's
 * own engine. The app's tools run in its own process as everywhere else;
 * nothing about the conversation is kept here once a turn ends.
 */
export function createTurnRoutes(inference: PortableInference) {
  const turns = new Map<string, LiveTurn>();

  const live = (turnId: string): LiveTurn => {
    const turn = turns.get(turnId);
    if (!turn) throw new GezelSdkError('No such turn is running.', { code: 'turn_not_found' });
    return turn;
  };

  async function start(request: Request): Promise<Response> {
    const parsed = AppTurnRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new GezelSdkError(issues(parsed.error), { code: 'invalid_request' });
    const body: AppTurnRequest = parsed.data;
    const { provider, model, modelId } = await requireModel(inference, body.model);
    const contextWindow = resolveMobileInferenceLimits(provider, model?.contextTokens).contextSize;
    if (!runsToolLoop(inference, provider, contextWindow))
      throw new GezelSdkError(
        `"${body.model}" cannot run a turn with an app's tools on this phone. It needs an imported or downloaded llama.cpp model running with at least a ${MIN_TOOL_LOOP_WINDOW.toLocaleString('en-US')}-token window; GET /v1/models lists the models whose "tool_loop.supported" is true.`,
        { code: 'tool_loop_not_supported' },
      );
    const tools: ToolLoopTool[] = body.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      ...(tool.timeoutMs !== undefined ? { timeoutMs: tool.timeoutMs } : {}),
      ...(tool.core ? { core: true } : {}),
    }));
    try {
      assertToolRoster(tools, 'gezel');
    } catch (error) {
      throw error instanceof ToolLoopError ? turnError(error) : error;
    }
    request.signal.throwIfAborted();

    const turnId = crypto.randomUUID();
    const release = claimEngineForTurn(inference, turnId);
    let finish!: () => void;
    const turn: LiveTurn = {
      controller: new AbortController(),
      pending: new Map(),
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    const cancel = () => {
      if (!turn.controller.signal.aborted)
        turn.controller.abort(new Error(turnCancelledMessage('user-stop')));
    };
    const end = () => {
      request.signal.removeEventListener('abort', cancel);
      turns.delete(turnId);
      for (const [callId, settle] of turn.pending)
        settle({ text: `The turn ended before \`${callId}\` was answered.`, isError: true });
      turn.pending.clear();
      release();
      finish();
    };
    turns.set(turnId, turn);
    // A caller that leaves while the model loads must not leave a turn
    // holding the engine with nobody to answer its tools.
    request.signal.addEventListener('abort', cancel, { once: true });

    let emit: (event: AppTurnEvent) => void = () => undefined;
    const runTool = (call: ToolLoopCall): Promise<ToolLoopResult> =>
      new Promise((resolve) => {
        turn.pending.set(call.callId, (result) => {
          if (turn.pending.delete(call.callId)) resolve(result);
        });
        call.signal.addEventListener('abort', () => turn.pending.delete(call.callId), {
          once: true,
        });
      });

    let prepared: Awaited<ReturnType<typeof prepareToolLoopTurn>>;
    try {
      const catalog = catalogEntryFor(model?.source?.catalogId);
      prepared = await prepareToolLoopTurn(
        nativeToolLoopEngine({
          inference,
          model: body.model,
          modelId,
          contextWindow,
          ...(catalog ? { catalog } : {}),
        }),
        {
          turnId,
          instructions: body.instructions,
          history: body.messages.map(wireEntryFromMessage),
          input: body.input,
          ...(body.context ? { context: body.context } : {}),
          tools,
          runTool,
          ...(body.limits ? { limits: body.limits } : {}),
          ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
          ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}),
          ...(body.conversationId ? { conversationId: body.conversationId } : {}),
          ...(body.toolGuidance ? { toolGuidance: body.toolGuidance } : {}),
          signal: turn.controller.signal,
          emit: (event) => emit(event),
        },
      );
    } catch (error) {
      end();
      if (turn.controller.signal.aborted) throw abortError();
      throw error instanceof ToolLoopError ? turnError(error) : error;
    }
    if (turn.controller.signal.aborted) {
      await prepared.discard();
      end();
      throw abortError();
    }

    const encoder = new TextEncoder();
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: AppTurnEvent) => {
          if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };
        emit = send;
        send(prepared.started);
        void prepared
          .run()
          .then(
            (outcome) =>
              send({
                type: 'done',
                finishReason: outcome.finishReason,
                text: outcome.text,
                usage: outcome.usage,
                transcript: {
                  append: outcome.append.map(messageFromWireEntry),
                  complete: outcome.complete,
                },
              }),
            (error: unknown) => {
              const partial = error instanceof ToolLoopError ? error.partial : undefined;
              send({
                type: 'error',
                code: error instanceof ToolLoopError ? error.code : 'engine_failure',
                message: error instanceof Error ? error.message : String(error),
                ...(partial
                  ? {
                      transcript: {
                        append: partial.append.map(messageFromWireEntry),
                        complete: false,
                      },
                    }
                  : {}),
              });
            },
          )
          .finally(() => {
            end();
            if (!closed) {
              closed = true;
              controller.close();
            }
          });
      },
      // The reader went away: nobody is left to run the tools.
      cancel() {
        closed = true;
        cancel();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }

  async function toolResult(turnId: string, request: Request): Promise<Response> {
    const turn = live(turnId);
    const raw = (await request.json().catch(() => null)) as {
      callId?: unknown;
      content?: unknown;
    } | null;
    const settle = turn.pending.get(typeof raw?.callId === 'string' ? raw.callId : '');
    if (!settle)
      throw new GezelSdkError(
        'That call is not waiting for a result: it was answered, timed out, or never made.',
        { code: 'turn_not_found' },
      );
    if (typeof raw?.content === 'string' && raw.content.length > APP_TOOL_MAX_RESULT_CHARS) {
      // Settled as a failure, so the model hears why instead of the turn
      // waiting out the tool's time.
      const message = `The result was ${raw.content.length.toLocaleString('en-US')} characters; a tool result may be at most ${APP_TOOL_MAX_RESULT_CHARS.toLocaleString('en-US')}. Return a part of it and say how to ask for the rest.`;
      settle({ text: message, isError: true });
      throw new GezelSdkError(message, { code: 'result_too_large' });
    }
    const parsed = AppTurnToolResultSchema.safeParse(raw);
    if (!parsed.success) throw new GezelSdkError(issues(parsed.error), { code: 'invalid_request' });
    const result = parsed.data;
    settle(
      result.ok
        ? {
            text: result.content,
            ...(result.isError ? { isError: true } : {}),
            ...(result.endTurn ? { endTurn: result.endTurn } : {}),
          }
        : { text: result.error, isError: true },
    );
    return new Response(null, { status: 204 });
  }

  /** The stream stays open and ends with `done`, so the caller's transcript stays true. */
  function stop(turnId: string): Response {
    live(turnId).controller.abort(new Error(turnCancelledMessage('user-stop')));
    return new Response(null, { status: 202 });
  }

  /** Stops this client's turns and waits until each has let go of the engine. */
  async function close(): Promise<void> {
    const running = [...turns.values()];
    for (const turn of running) turn.controller.abort(new Error(turnCancelledMessage('user-stop')));
    await Promise.all(running.map((turn) => turn.done));
  }

  return { start, toolResult, stop, close };
}
