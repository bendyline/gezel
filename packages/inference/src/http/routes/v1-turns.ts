import { randomUUID } from 'node:crypto';
import {
  APP_TOOL_MAX_RESULT_CHARS,
  type ProviderName,
  createLogger,
  isLocalProvider,
  turnCancelledMessage,
} from '@bendyline/gezel';
import {
  type AppTurnEvent,
  type AppTurnRequest,
  AppTurnRequestSchema,
  AppTurnToolResultSchema,
} from '@bendyline/gezel/app-models';
import {
  type ToolLoopCall,
  type ToolLoopEngine,
  ToolLoopError,
  type ToolLoopResult,
  messageFromWireEntry,
  prepareToolLoopTurn,
  wireEntryFromMessage,
} from '@bendyline/gezel/tool-loop';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { OLLAMA_TURN_TIMEOUT_MS } from '../../providers/turn-timeout.js';
import { ModelNotInstalledError, type SessionOpts } from '../../providers/types.js';
import type { InferenceContext } from '../inference-context.js';
import { profileForCallerOwnedInference } from '../openai-compat/caller-owned-profile.js';
import { callerOwnedTargetRefusal } from '../openai-compat/caller-providers.js';
import { engineFailure } from '../openai-compat/engine-failure.js';
import { resolveModelTarget } from '../openai-compat/translate.js';

const log = createLogger('v1-turns');

const CLOUD_TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** A window to budget against when an engine cannot say what it launched with. */
const UNKNOWN_CONTEXT_WINDOW = 8_192;

export interface V1TurnsRoutesOptions {
  /** Providers this host serves; others answer `provider_not_allowed`. */
  allowedProviders?: readonly ProviderName[];
}

interface PendingCall {
  settle(result: ToolLoopResult): void;
}

interface LiveTurn {
  appId: string;
  conversationKey?: string;
  controller: AbortController;
  pending: Map<string, PendingCall>;
}

type Status = 400 | 403 | 404 | 409 | 413 | 500;

function refusal(code: string, message: string) {
  return { error: { code, message, type: 'invalid_request_error' as const } };
}

function statusFor(error: ToolLoopError): Status {
  return error.code === 'engine_failure' ? 500 : 400;
}

/**
 * `POST /v1/turns`: one chat turn the engine runs to its end while the caller
 * runs the tools. See `AppTurnRequestSchema` in core for the contract.
 *
 * Nothing here outlives a turn. The registry below exists only so the
 * caller's tool results and its stop request can find the turn that is
 * waiting for them; it is keyed by the caller as well as the turn, so one
 * app cannot answer or stop another's.
 */
export function v1TurnsRoutes(ctx: InferenceContext, opts: V1TurnsRoutesOptions = {}): Hono {
  const app = new Hono();
  const turns = new Map<string, LiveTurn>();
  const conversations = new Map<string, string>();

  const owned = (turnId: string, appId: string): LiveTurn | undefined => {
    const turn = turns.get(turnId);
    return turn && turn.appId === appId ? turn : undefined;
  };

  app.post('/', async (c) => {
    let request: AppTurnRequest;
    try {
      request = AppTurnRequestSchema.parse(await c.req.json());
    } catch (error) {
      const message =
        error instanceof Error && 'issues' in error
          ? (error as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues
              .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
              .join('; ')
          : 'Request body is not valid JSON.';
      return c.json(refusal('invalid_request', message), 400);
    }

    const target = resolveModelTarget(request.model);
    if (!target?.model) {
      return c.json(
        refusal(
          'model_not_found',
          `"${request.model}" is not a model a turn can run on. Use a <provider>:<model> id from GET /v1/models whose "tool_loop.supported" is true.`,
        ),
        404,
      );
    }
    if (opts.allowedProviders && !opts.allowedProviders.includes(target.provider)) {
      return c.json(
        refusal('provider_not_allowed', 'This host only serves on-device models.'),
        403,
      );
    }
    const refused = callerOwnedTargetRefusal(target);
    if (refused) return c.json(refusal('provider_not_allowed', refused), 403);

    const auth = c.get('auth' as never) as { appId?: string; appName?: string } | undefined;
    const appId = auth?.appId ?? 'app';
    const appName = auth?.appName ?? appId;
    const conversationKey = request.conversationId
      ? `${appId}:${request.conversationId}`
      : undefined;
    if (conversationKey && conversations.has(conversationKey)) {
      return c.json(
        refusal(
          'turn_busy',
          'A turn is already running for this conversation. Wait for it or stop it.',
        ),
        409,
      );
    }

    const turnId = randomUUID();
    const live: LiveTurn = {
      appId,
      ...(conversationKey ? { conversationKey } : {}),
      controller: new AbortController(),
      pending: new Map(),
    };
    const release = () => {
      turns.delete(turnId);
      if (conversationKey && conversations.get(conversationKey) === turnId) {
        conversations.delete(conversationKey);
      }
      for (const [callId, call] of live.pending) {
        call.settle({ text: `The turn ended before \`${callId}\` was answered.`, isError: true });
      }
      live.pending.clear();
    };
    // Claimed before the first await, so two requests for one conversation
    // cannot both pass the check above.
    turns.set(turnId, live);
    if (conversationKey) conversations.set(conversationKey, turnId);

    let events: (event: AppTurnEvent) => void = () => undefined;
    const runTool = (call: ToolLoopCall): Promise<ToolLoopResult> =>
      new Promise((resolve) => {
        const settle = (result: ToolLoopResult) => {
          if (!live.pending.delete(call.callId)) return;
          resolve(result);
        };
        live.pending.set(call.callId, { settle });
        // The executor has already stopped waiting; this only clears the entry
        // so a late answer is told the call is gone.
        call.signal.addEventListener('abort', () => live.pending.delete(call.callId), {
          once: true,
        });
      });

    let prepared: Awaited<ReturnType<typeof prepareToolLoopTurn>>;
    try {
      const provider = await ctx.chat.getProviderForModel(target.provider, target.model);
      if (provider.supportsToolExecutor !== true) {
        release();
        return c.json(
          refusal(
            'tool_loop_not_supported',
            `"${request.model}" cannot run a turn with an app's tools on this host. GET /v1/models lists the models whose "tool_loop.supported" is true.`,
          ),
          400,
        );
      }
      const defaults = await ctx.chat
        .resolveModelSessionDefaults(target.provider, target.model, {})
        .catch(() => null);
      const profile = defaults ? profileForCallerOwnedInference(defaults.profile) : undefined;
      const tuning = defaults
        ? {
            ...defaults.tuning,
            sampling: {
              ...defaults.tuning.sampling,
              ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
              ...(request.limits?.maxOutputTokens !== undefined
                ? { maxTokens: request.limits.maxOutputTokens }
                : {}),
            },
          }
        : undefined;
      const contextWindow =
        (await provider.prepareContextWindow?.(target.model, live.controller.signal)) ??
        provider.getContextWindow?.() ??
        UNKNOWN_CONTEXT_WINDOW;

      const engine: ToolLoopEngine = {
        model: request.model,
        contextWindow,
        transcript: provider.nativeTools ? 'text' : 'wire',
        ...(profile ? { profile } : {}),
        openSession: (init) => {
          const sessionOpts: SessionOpts = {
            systemMessage: init.systemMessage,
            model: target.model,
            ...(init.priorMessages.length > 0 ? { priorMessages: init.priorMessages } : {}),
            toolExecutorFactory: async () => init.executor,
            ...(tuning ? { tuning } : {}),
            ...(init.reasoningEffort ? { reasoningEffort: init.reasoningEffort } : {}),
            ...(profile ? { profile } : {}),
            ...(init.terminalToolPolicy ? { terminalToolPolicy: init.terminalToolPolicy } : {}),
          };
          return provider.createSession(sessionOpts);
        },
        send: {
          timeoutMs:
            isLocalProvider(target.provider) || target.provider === 'remote'
              ? OLLAMA_TURN_TIMEOUT_MS
              : CLOUD_TURN_TIMEOUT_MS,
          // No `sessionId`: the caller owns this turn, so the queue's own
          // open and stop controls must not be able to operate it.
          queue: { lane: 'interactive', actorLabel: appName, job: appName },
        },
      };

      prepared = await prepareToolLoopTurn(engine, {
        turnId,
        instructions: request.instructions,
        history: request.messages.map(wireEntryFromMessage),
        input: request.input,
        ...(request.context ? { context: request.context } : {}),
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
          ...(tool.timeoutMs !== undefined ? { timeoutMs: tool.timeoutMs } : {}),
          ...(tool.core ? { core: true } : {}),
        })),
        runTool,
        ...(request.limits ? { limits: request.limits } : {}),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
        ...(conversationKey ? { conversationId: conversationKey } : {}),
        ...(request.toolGuidance ? { toolGuidance: request.toolGuidance } : {}),
        signal: live.controller.signal,
        emit: (event) => events(event),
      });
    } catch (error) {
      release();
      if (error instanceof ToolLoopError) {
        return c.json(refusal(error.code, error.message), statusFor(error));
      }
      if (error instanceof ModelNotInstalledError) {
        return c.json(refusal('model_not_found', error.message), 404);
      }
      const failure = engineFailure(error);
      const message = error instanceof Error ? error.message : String(error);
      log.warn(`turn could not start on ${request.model}: ${message}`);
      return c.json({ error: { code: failure.code, message, type: failure.type } }, failure.status);
    }

    const stop = () => {
      if (!live.controller.signal.aborted) {
        live.controller.abort(new Error(turnCancelledMessage('user-stop')));
      }
    };
    // Hono reports a closed stream only once the body is cancelled; a client
    // that aborts its request before reading may never get that far.
    c.req.raw.signal.addEventListener('abort', stop, { once: true });

    return streamSSE(c, async (stream) => {
      stream.onAbort(stop);
      // Session callbacks are synchronous; writes are chained here so no
      // callback ever waits on the socket, and none arrives out of order.
      let writes: Promise<unknown> = Promise.resolve();
      const send = (event: AppTurnEvent) => {
        writes = writes
          .then(() => stream.writeSSE({ data: JSON.stringify(event) }))
          .catch(() => undefined);
      };
      events = send;
      send(prepared.started);
      const startedAt = Date.now();
      try {
        const outcome = await prepared.run();
        send({
          type: 'done',
          finishReason: outcome.finishReason,
          text: outcome.text,
          usage: outcome.usage,
          transcript: {
            append: outcome.append.map(messageFromWireEntry),
            complete: outcome.complete,
          },
        });
        log.info(
          `turn ${turnId} for ${appName} on ${request.model}: ${outcome.finishReason} after ${Math.round((Date.now() - startedAt) / 1000)}s`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const partial = error instanceof ToolLoopError ? error.partial : undefined;
        send({
          type: 'error',
          code: error instanceof ToolLoopError ? error.code : engineFailure(error).code,
          message,
          ...(partial
            ? { transcript: { append: partial.append.map(messageFromWireEntry), complete: false } }
            : {}),
        });
        log.warn(`turn ${turnId} for ${appName} on ${request.model} failed: ${message}`);
      } finally {
        c.req.raw.signal.removeEventListener('abort', stop);
        release();
        await writes;
      }
    });
  });

  app.post('/:turnId/tool-results', async (c) => {
    const auth = c.get('auth' as never) as { appId?: string } | undefined;
    const turn = owned(c.req.param('turnId'), auth?.appId ?? 'app');
    if (!turn) return c.json(refusal('turn_not_found', 'No such turn is running.'), 404);
    const raw = (await c.req.json().catch(() => null)) as {
      callId?: unknown;
      content?: unknown;
    } | null;
    const callId = typeof raw?.callId === 'string' ? raw.callId : '';
    const call = turn.pending.get(callId);
    if (!call) {
      return c.json(
        refusal(
          'turn_not_found',
          'That call is not waiting for a result: it was answered, timed out, or never made.',
        ),
        404,
      );
    }
    if (typeof raw?.content === 'string' && raw.content.length > APP_TOOL_MAX_RESULT_CHARS) {
      // Settled as a failure, never left waiting: the model learns the result
      // could not be delivered instead of the turn stalling until the timeout.
      const message = `The result was ${raw.content.length.toLocaleString('en-US')} characters; a tool result may be at most ${APP_TOOL_MAX_RESULT_CHARS.toLocaleString('en-US')}. Return a part of it and say how to ask for the rest.`;
      call.settle({ text: message, isError: true });
      return c.json(refusal('result_too_large', message), 413);
    }
    const parsed = AppTurnToolResultSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        refusal(
          'invalid_request',
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        ),
        400,
      );
    }
    const result = parsed.data;
    call.settle(
      result.ok
        ? {
            text: result.content,
            ...(result.isError ? { isError: true } : {}),
            ...(result.endTurn ? { endTurn: result.endTurn } : {}),
          }
        : { text: result.error, isError: true },
    );
    return c.body(null, 204);
  });

  app.delete('/:turnId', (c) => {
    const auth = c.get('auth' as never) as { appId?: string } | undefined;
    const turn = owned(c.req.param('turnId'), auth?.appId ?? 'app');
    if (!turn) return c.json(refusal('turn_not_found', 'No such turn is running.'), 404);
    // The stream stays open: it ends with `done`, carrying what the turn had
    // produced, so the caller's transcript stays true.
    turn.controller.abort(new Error(turnCancelledMessage('user-stop')));
    return c.body(null, 202);
  });

  return app;
}
