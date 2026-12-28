import {
  APP_TURN_MAX_END_TEXT_CHARS,
  APP_TURN_MAX_MESSAGES,
  type AppTurnEvent,
  AppTurnEventSchema,
  type AppTurnFinishReason,
  type AppTurnMessage,
  type AppTurnRequestInput,
  type AppTurnUsage,
} from '@bendyline/gezel-client/app-models';
import { GezelSdkError, errorFromResponse } from './errors.js';
import { readSseDataChunks } from './sse.js';
import type { AppToolDefinition, AppToolHandlerResult, AppTurnToolContext } from './types.js';

/** The largest result a tool may send; the engine refuses more. */
const MAX_RESULT_CHARS = 80_000;
/** How long a stopped turn is given to report what it had done. */
const STOP_GRACE_MS = 10_000;
/** The largest request body a host accepts for a turn. */
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
/** Kept free of the conversation for the request's own framing. */
const REQUEST_SLACK_BYTES = 16 * 1024;
/**
 * The largest event a turn may send: `done` carries every entry of the turn,
 * up to 96 tool results of 80,000 characters each, escaped as JSON.
 */
const MAX_TURN_FRAME_BYTES = 32 * 1024 * 1024;

const utf8 = new TextEncoder();

/**
 * The conversation as one request can carry it. The engine cuts what its
 * window cannot hold, but a request over 512 entries or 4 MiB was refused
 * outright, so a long conversation stopped working instead of being cut.
 * The oldest entries go first, back to a person's message, so no tool result
 * is sent without the call it answers. `reservedBytes` is the rest of the
 * request.
 */
export function historyForRequest(
  messages: readonly AppTurnMessage[],
  reservedBytes = 0,
): AppTurnMessage[] {
  const budget = MAX_REQUEST_BYTES - REQUEST_SLACK_BYTES - reservedBytes;
  let start = messages.length;
  let bytes = 0;
  while (start > 0 && messages.length - start < APP_TURN_MAX_MESSAGES) {
    const size = utf8.encode(JSON.stringify(messages[start - 1])).length + 1;
    if (bytes + size > budget) break;
    bytes += size;
    start -= 1;
  }
  if (start === 0) return [...messages];
  while (start < messages.length && messages[start]?.role !== 'user') start += 1;
  return messages.slice(start);
}

/** A tool for `runTurn`: the app-tool definition, with the turn's context for its handler. */
export type AppTurnTool = AppToolDefinition<AppTurnToolContext>;

/**
 * One turn: instructions, the conversation so far, the new message, and the
 * tools the model may call. Everything but `tools` is the `/v1/turns` request.
 */
export interface RunTurnInput extends Omit<AppTurnRequestInput, 'tools'> {
  tools?: readonly AppTurnTool[];
}

export interface RunTurnOptions {
  /**
   * Stops the turn. It still resolves, with `finishReason: 'cancelled'` and
   * the transcript of what it had done, so the conversation stays true.
   */
  signal?: AbortSignal;
  /** Every event as it arrives: progress, text, each tool call starting and ending. */
  onEvent?(event: AppTurnEvent): void;
}

export interface RunTurnResult {
  turnId: string;
  text: string;
  finishReason: AppTurnFinishReason;
  usage: AppTurnUsage | null;
  /**
   * Entries to append to the conversation. Keep them as they are and send
   * them back as `messages` next turn: that is what lets the engine reuse
   * its prompt cache. They may include entries the engine wrote itself.
   */
  transcript: AppTurnMessage[];
  /** False when the turn stopped part way; the entries are still true. */
  complete: boolean;
}

/** A turn that started and then failed. `transcript` is what it had done. */
export class GezelTurnError extends GezelSdkError {
  readonly transcript?: AppTurnMessage[];
  constructor(message: string, opts: { code?: string; transcript?: AppTurnMessage[] }) {
    super(message, opts.code ? { code: opts.code } : {});
    this.name = 'GezelTurnError';
    if (opts.transcript) this.transcript = opts.transcript;
  }
}

export interface TurnConnection {
  baseUrl: string;
  token(): string;
  fetch: typeof fetch;
}

interface NormalizedResult {
  content: string;
  isError?: boolean;
  endTurn?: boolean | { text: string };
}

function normalize(output: AppToolHandlerResult): NormalizedResult {
  if (output === undefined || output === null) return { content: '' };
  if (typeof output === 'string') return { content: output };
  const content =
    typeof output.content === 'string'
      ? output.content
      : output.content
          .map((block) =>
            block.type === 'text' ? block.text : '[an image, which a turn cannot carry]',
          )
          .join('\n');
  return {
    content,
    ...(output.isError ? { isError: true } : {}),
    ...(output.endTurn ? { endTurn: fittedEnd(output.endTurn) } : {}),
  };
}

/** Gezel refuses a longer closing reply, and the call would then wait out its deadline. */
function fittedEnd(endTurn: boolean | { text: string }): boolean | { text: string } {
  if (typeof endTurn === 'boolean' || endTurn.text.length <= APP_TURN_MAX_END_TEXT_CHARS) {
    return endTurn;
  }
  return { text: `${endTurn.text.slice(0, APP_TURN_MAX_END_TEXT_CHARS - 1)}…` };
}

function fitted(content: string): string {
  if (content.length <= MAX_RESULT_CHARS) return content;
  const note = `\n\n…[result cut: ${(content.length - MAX_RESULT_CHARS).toLocaleString('en-US')} more characters did not fit in one tool result]`;
  return content.slice(0, MAX_RESULT_CHARS - note.length) + note;
}

/**
 * Run one turn on the engine, answering its tool calls with `tools`' handlers.
 *
 * The engine runs every round of the model. Each time the model calls a tool
 * the matching handler runs here, in your process, and its return value is
 * what the model reads. Nothing is stored on the engine's side: keep
 * `transcript` and send it back as `messages` with the next message.
 */
export async function runTurn(
  connection: TurnConnection,
  input: RunTurnInput,
  options: RunTurnOptions = {},
): Promise<RunTurnResult> {
  const { tools = [], ...request } = input;
  const handlers = new Map(tools.map((tool) => [tool.name, tool]));
  const headers = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${connection.token()}`,
  });
  const base = connection.baseUrl.replace(/\/+$/, '');
  options.signal?.throwIfAborted();

  // The caller's signal asks the engine to stop; only this one cuts the stream.
  const transport = new AbortController();
  let turnId = '';
  let contextWindow = 0;
  const running = new Map<string, AbortController>();
  const answers = new Set<Promise<void>>();
  let stopTimer: ReturnType<typeof setTimeout> | undefined;

  const post = (path: string, init: { method?: string; body?: unknown }) =>
    connection.fetch(`${base}/v1/turns/${turnId}${path}`, {
      method: init.method ?? 'POST',
      headers: headers(),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

  const stop = () => {
    for (const call of running.values()) call.abort(options.signal?.reason);
    // Before the turn has an id there is nothing to stop but the request.
    if (!turnId) {
      transport.abort(options.signal?.reason);
      return;
    }
    void post('', { method: 'DELETE' }).catch(() => undefined);
    // The engine answers a stop with `done`; a host that never does must not
    // hold the caller here.
    stopTimer ??= setTimeout(() => transport.abort(options.signal?.reason), STOP_GRACE_MS);
  };
  options.signal?.addEventListener('abort', stop, { once: true });

  const turnRequest = {
    ...request,
    tools: tools.map(({ name, description, inputSchema, timeoutMs, core }) => ({
      name,
      description,
      inputSchema,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(core ? { core: true } : {}),
    })),
  };
  const reserved = utf8.encode(JSON.stringify({ ...turnRequest, messages: [] })).length;
  const response = await connection
    .fetch(`${base}/v1/turns`, {
      method: 'POST',
      headers: { ...headers(), Accept: 'text/event-stream' },
      body: JSON.stringify({
        ...turnRequest,
        messages: historyForRequest(request.messages ?? [], reserved),
      }),
      signal: transport.signal,
    })
    .catch((error: unknown) => {
      options.signal?.removeEventListener('abort', stop);
      throw error;
    });
  if (!response.ok || !response.body) {
    options.signal?.removeEventListener('abort', stop);
    if (!response.ok) throw await errorFromResponse(response);
    throw new GezelSdkError('The turn had no event stream', { code: 'no_stream_body' });
  }

  const answer = async (event: Extract<AppTurnEvent, { type: 'tool.started' }>) => {
    const call = new AbortController();
    running.set(event.callId, call);
    let body: Record<string, unknown>;
    try {
      const tool = handlers.get(event.name);
      if (!tool) throw new Error(`No handler is registered for "${event.name}".`);
      const result = normalize(
        await tool.handler(event.arguments, {
          callId: event.callId,
          signal: call.signal,
          turnId,
          ...(request.conversationId ? { conversationId: request.conversationId } : {}),
          ordinal: event.ordinal,
          budgetChars: event.budgetChars,
          contextWindow,
        }),
      );
      body = { callId: event.callId, ok: true, ...result, content: fitted(result.content) };
    } catch (error) {
      body = {
        callId: event.callId,
        ok: false,
        error: (error instanceof Error ? error.message : String(error)).slice(0, 4_000) || 'failed',
      };
    }
    running.delete(event.callId);
    // A call the engine stopped waiting for answers 404; there is nobody to tell.
    await post('/tool-results', { body }).catch(() => undefined);
  };

  try {
    for await (const data of readSseDataChunks(
      response.body,
      transport.signal,
      MAX_TURN_FRAME_BYTES,
    )) {
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        continue;
      }
      // An event this version does not know is skipped, not an error: the
      // stream may gain kinds in any release.
      const parsed = AppTurnEventSchema.safeParse(raw);
      if (!parsed.success) continue;
      const event = parsed.data;
      if (event.type === 'turn.started') {
        turnId = event.turnId;
        contextWindow = event.contextWindow;
        if (options.signal?.aborted) stop();
      }
      try {
        options.onEvent?.(event);
      } catch {
        // A listener that throws must not strand the turn.
      }
      if (event.type === 'tool.started') {
        // Not awaited: the reader keeps draining events while a handler runs.
        const pending = answer(event);
        answers.add(pending);
        void pending.finally(() => answers.delete(pending));
      } else if (event.type === 'tool.finished') {
        // Still running here means the engine gave up on it (its deadline).
        running.get(event.callId)?.abort(new Error('The engine stopped waiting for this call.'));
      } else if (event.type === 'done') {
        return {
          turnId,
          text: event.text,
          finishReason: event.finishReason,
          usage: event.usage,
          transcript: event.transcript.append,
          complete: event.transcript.complete,
        };
      } else if (event.type === 'error') {
        throw new GezelTurnError(event.message, {
          code: event.code,
          ...(event.transcript ? { transcript: event.transcript.append } : {}),
        });
      }
    }
    options.signal?.throwIfAborted();
    throw new GezelSdkError('The turn ended without a result', { code: 'stream_ended' });
  } finally {
    clearTimeout(stopTimer);
    options.signal?.removeEventListener('abort', stop);
    for (const call of running.values()) call.abort();
    transport.abort();
    await Promise.allSettled(answers);
  }
}
