import { describe, expect, it } from 'vitest';
import { GezelSdkError } from './errors.js';
import { GezelTurnError, type RunTurnInput, historyForRequest, runTurn } from './turn.js';

const TURN_ID = 'turn-0001-abcd';

const started = {
  type: 'turn.started',
  turnId: TURN_ID,
  protocol: 1,
  model: 'llama-cpp:fixture',
  contextWindow: 16_384,
  maxOutputTokens: null,
  toolListing: 'full',
  history: { kept: 0, trimmed: 0, condensed: 0 },
};

const toolStarted = (callId: string, name: string, args: Record<string, unknown>) => ({
  type: 'tool.started',
  callId,
  name,
  arguments: args,
  ordinal: 1,
  budgetChars: 9_000,
  timeoutMs: 60_000,
});

const done = (text: string, finishReason = 'stop', complete = true) => ({
  type: 'done',
  finishReason,
  text,
  usage: null,
  transcript: {
    append: [
      { role: 'user', content: 'What is on my list?' },
      { role: 'assistant', content: text },
    ],
    complete,
  },
});

/** An engine that speaks `/v1/turns` from a script the test drives. */
function fakeEngine(script: {
  /** Events sent as soon as the turn opens. */
  open: unknown[];
  /** Events sent once a tool result arrives. */
  afterResult?: unknown[];
  /** Events sent once the turn is asked to stop. */
  afterStop?: unknown[];
  status?: number;
  errorBody?: unknown;
  /** Close the stream after `open`, as a dropped connection would. */
  closeAfterOpen?: boolean;
}) {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const send = (events: unknown[], close: boolean) => {
    for (const event of events)
      stream?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    if (close) stream?.close();
  };
  const ends = (events: unknown[] | undefined) =>
    events?.some((event) => ['done', 'error'].includes((event as { type: string }).type)) ?? false;
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    requests.push({ method, path: url.pathname, body });
    if (method === 'POST' && url.pathname === '/v1/turns') {
      if (script.status && script.status !== 200) {
        return new Response(JSON.stringify(script.errorBody ?? {}), { status: script.status });
      }
      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          send(script.open, script.closeAfterOpen === true || ends(script.open));
        },
      });
      init?.signal?.addEventListener('abort', () => {
        try {
          stream?.error(init.signal?.reason ?? new Error('aborted'));
        } catch {
          // Already closed.
        }
      });
      return new Response(readable, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (method === 'POST' && url.pathname.endsWith('/tool-results')) {
      send(script.afterResult ?? [], ends(script.afterResult));
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE') {
      send(script.afterStop ?? [], ends(script.afterStop));
      return new Response(null, { status: 202 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return {
    requests,
    connection: { baseUrl: 'http://gezel.test/', token: () => 'secret', fetch: fetchImpl },
  };
}

const input = (extra: Partial<RunTurnInput> = {}): RunTurnInput => ({
  model: 'llama-cpp:fixture',
  instructions: 'You help with notes.',
  input: 'What is on my list?',
  ...extra,
});

describe('runTurn', () => {
  it('runs a handler when the model calls its tool and sends back what it returned', async () => {
    const seen: unknown[] = [];
    const engine = fakeEngine({
      open: [started, toolStarted('c1', 'read_note', { path: 'Todo.md' })],
      afterResult: [{ type: 'delta', content: 'Milk.' }, done('Milk.')],
    });
    const events: string[] = [];
    const result = await runTurn(
      engine.connection,
      input({
        conversationId: 'chat-0001-abcd',
        tools: [
          {
            name: 'read_note',
            description: 'Read a note.',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
            core: true,
            handler: (args, context) => {
              seen.push({ args, context: { ...context, signal: undefined } });
              return '1: - [ ] milk';
            },
          },
        ],
      }),
      { onEvent: (event) => events.push(event.type) },
    );

    expect(result).toMatchObject({
      turnId: TURN_ID,
      text: 'Milk.',
      finishReason: 'stop',
      complete: true,
    });
    expect(result.transcript).toHaveLength(2);
    expect(events).toEqual(['turn.started', 'tool.started', 'delta', 'done']);
    expect(seen).toEqual([
      {
        args: { path: 'Todo.md' },
        context: {
          callId: 'c1',
          signal: undefined,
          turnId: TURN_ID,
          conversationId: 'chat-0001-abcd',
          ordinal: 1,
          budgetChars: 9_000,
          contextWindow: 16_384,
        },
      },
    ]);
    const [open, answer] = engine.requests;
    expect(open).toMatchObject({ method: 'POST', path: '/v1/turns' });
    // Handlers stay here; the engine is sent the definitions only.
    expect((open!.body as { tools: unknown[] }).tools).toEqual([
      {
        name: 'read_note',
        description: 'Read a note.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        core: true,
      },
    ]);
    expect(answer).toEqual({
      method: 'POST',
      path: `/v1/turns/${TURN_ID}/tool-results`,
      body: { callId: 'c1', ok: true, content: '1: - [ ] milk' },
    });
  });

  it('reports a handler that throws, one that fails, and one that ends the turn', async () => {
    const run = async (handler: () => unknown) => {
      const engine = fakeEngine({
        open: [started, toolStarted('c1', 'read_note', {})],
        afterResult: [done('ok')],
      });
      await runTurn(
        engine.connection,
        input({
          tools: [
            {
              name: 'read_note',
              description: 'Read a note.',
              inputSchema: { type: 'object' },
              handler: handler as never,
            },
          ],
        }),
      );
      return engine.requests[1]!.body;
    };
    expect(
      await run(() => {
        throw new Error('disk is gone');
      }),
    ).toEqual({ callId: 'c1', ok: false, error: 'disk is gone' });
    expect(await run(() => ({ content: 'No such note.', isError: true }))).toEqual({
      callId: 'c1',
      ok: true,
      content: 'No such note.',
      isError: true,
    });
    expect(await run(() => ({ content: 'Staged.', endTurn: { text: 'Proposed.' } }))).toEqual({
      callId: 'c1',
      ok: true,
      content: 'Staged.',
      endTurn: { text: 'Proposed.' },
    });
    const closing = (await run(() => ({
      content: 'Staged.',
      endTurn: { text: 'y'.repeat(2_500) },
    }))) as { endTurn: { text: string } };
    expect(closing.endTurn.text).toBe(`${'y'.repeat(1_999)}…`);
    expect(await run(() => undefined)).toEqual({ callId: 'c1', ok: true, content: '' });
    const long = (await run(() => 'x'.repeat(90_000))) as { content: string };
    expect(long.content.length).toBeLessThanOrEqual(80_000);
    expect(long.content).toContain('result cut');
  });

  it('answers a call for a tool it has no handler for, so the model is not left waiting', async () => {
    const engine = fakeEngine({
      open: [started, toolStarted('c1', 'move_note', {})],
      afterResult: [done('ok')],
    });
    await runTurn(engine.connection, input());
    expect(engine.requests[1]!.body).toMatchObject({ callId: 'c1', ok: false });
  });

  it('turns a refusal before the stream into an error with the engine code', async () => {
    const engine = fakeEngine({
      open: [],
      status: 400,
      errorBody: { error: { code: 'tool_name_reserved', message: '"read_file" is reserved.' } },
    });
    const failure = await runTurn(engine.connection, input()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GezelSdkError);
    expect(failure).toMatchObject({ code: 'tool_name_reserved', status: 400 });
  });

  it('turns a failure during the turn into an error carrying what the turn had done', async () => {
    const engine = fakeEngine({
      open: [
        started,
        {
          type: 'error',
          code: 'context_length_exceeded',
          message: 'The conversation no longer fits.',
          transcript: {
            append: [{ role: 'user', content: 'What is on my list?' }],
            complete: false,
          },
        },
      ],
    });
    const failure = await runTurn(engine.connection, input()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GezelTurnError);
    expect(failure).toMatchObject({ code: 'context_length_exceeded' });
    expect((failure as GezelTurnError).transcript).toEqual([
      { role: 'user', content: 'What is on my list?' },
    ]);
  });

  it('skips events it does not know and still finishes', async () => {
    const engine = fakeEngine({
      open: [started, { type: 'something.new', detail: 1 }, done('Hello.')],
    });
    const events: string[] = [];
    const result = await runTurn(engine.connection, input(), {
      onEvent: (event) => events.push(event.type),
    });
    expect(result.text).toBe('Hello.');
    expect(events).toEqual(['turn.started', 'done']);
  });

  it('asks the engine to stop and returns the cancelled turn with its transcript', async () => {
    const controller = new AbortController();
    const engine = fakeEngine({
      open: [started, toolStarted('c1', 'read_note', {})],
      afterStop: [done('', 'cancelled', false)],
    });
    let aborted = false;
    const result = await runTurn(
      engine.connection,
      input({
        tools: [
          {
            name: 'read_note',
            description: 'Read a note.',
            inputSchema: { type: 'object' },
            handler: (_args, context) =>
              new Promise<string>((resolve) => {
                context.signal.addEventListener('abort', () => {
                  aborted = true;
                  resolve('stopped');
                });
                controller.abort(new Error('person pressed stop'));
              }),
          },
        ],
      }),
      { signal: controller.signal },
    );
    expect(result).toMatchObject({ finishReason: 'cancelled', complete: false });
    expect(aborted).toBe(true);
    expect(engine.requests.some((request) => request.method === 'DELETE')).toBe(true);
  });

  it('fails plainly when the stream ends without a result', async () => {
    const engine = fakeEngine({ open: [started], closeAfterOpen: true });
    const failure = await runTurn(engine.connection, input()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GezelSdkError);
    expect(failure).toMatchObject({ code: 'stream_ended' });
  });
});

describe('historyForRequest', () => {
  /** `turns` exchanges of a question, a tool call, its result and an answer. */
  const conversation = (turns: number, size = 10) =>
    Array.from({ length: turns }, (_, index) => [
      { role: 'user' as const, content: `Question ${index}` },
      {
        role: 'assistant' as const,
        content: '',
        toolCalls: [{ id: `call_${index}`, name: 'read_note', arguments: '{"path":"Todo.md"}' }],
      },
      { role: 'tool' as const, toolCallId: `call_${index}`, content: 'x'.repeat(size) },
      { role: 'assistant' as const, content: `Answer ${index}` },
    ]).flat();

  it('sends a conversation that fits as it is', () => {
    const messages = conversation(10);
    expect(historyForRequest(messages)).toEqual(messages);
  });

  it('keeps the newest 512 entries at most, starting at a question', () => {
    const messages = conversation(200);
    const sent = historyForRequest(messages);
    expect(sent.length).toBeLessThanOrEqual(512);
    expect(sent[0]).toMatchObject({ role: 'user' });
    expect(sent.at(-1)).toEqual(messages.at(-1));
    // Never a tool result without the call it answers.
    expect(sent.length % 4).toBe(0);
  });

  it('keeps what fits in the request body, newest first', () => {
    const messages = conversation(8, 1024 * 1024);
    const sent = historyForRequest(messages, 1024);
    const bytes = new TextEncoder().encode(JSON.stringify(sent)).length;
    expect(bytes).toBeLessThan(4 * 1024 * 1024);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toMatchObject({ role: 'user' });
    expect(sent.at(-1)).toEqual(messages.at(-1));
  });
});

describe('runTurn with a long conversation', () => {
  it('sends the newest part instead of a request the engine would refuse', async () => {
    const engine = fakeEngine({ open: [started, done('Done.')] });
    const messages = Array.from({ length: 700 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `Message ${index}`,
    }));
    await runTurn(engine.connection, input({ messages }));
    const sent = (engine.requests[0]?.body as { messages: unknown[] }).messages;
    expect(sent.length).toBeLessThanOrEqual(512);
    expect(sent.at(-1)).toEqual(messages.at(-1));
  });
});
