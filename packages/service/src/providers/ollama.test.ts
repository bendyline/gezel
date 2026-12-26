import {
  CONDENSED_TOOL_OUTPUT_NOTICE,
  FOLDED_TURN_STEPS_NOTICE,
  resetSuspendClockForTests,
  startSuspendMonitor,
  turnCancelledMessage,
} from '@bendyline/gezel';
import type { TurnUsage } from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpBridgePool } from './mcp-bridge-pool.js';
import {
  OllamaProvider,
  type ToolCallEntry,
  buildLoopBailMessage,
  detectRepeatCall,
  heuristicNumCtx,
  stableArgsKey,
} from './ollama.js';

/**
 * Build a mock `fetch` that matches URLs by substring and returns canned
 * responses. Each URL can resolve to either a static JSON body or a
 * ReadableStream of NDJSON chunks. Unhandled URLs reject loudly.
 */
function stubFetch(handlers: Record<string, () => Response | Promise<Response>>): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === 'string' ? input : input.toString();
    for (const [pattern, fn] of Object.entries(handlers)) {
      if (url.includes(pattern)) return fn();
    }
    throw new Error(`[test-fetch] no handler for ${url}`);
  }) as typeof fetch;
}

function ndjsonResponse(lines: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const line of lines) {
        ctrl.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      }
      ctrl.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

let originalFetch: typeof fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('OllamaProvider.listModels', () => {
  it('maps /api/tags into ModelInfo[] with family-based tool support', async () => {
    globalThis.fetch = stubFetch({
      '/api/tags': () =>
        new Response(
          JSON.stringify({
            models: [
              { name: 'llama3.2', details: { parameter_size: '3B' } },
              { name: 'qwen2.5:7b', details: { parameter_size: '7B' } },
              { name: 'phi3:mini', details: { parameter_size: '3.8B' } },
            ],
          }),
          { status: 200 },
        ),
    });

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const models = await provider.listModels();
    expect(models).toHaveLength(3);
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(byId.get('llama3.2')?.supportsTools).toBe(true);
    expect(byId.get('llama3.2')?.parameterSize).toBe('3B');
    expect(byId.get('qwen2.5:7b')?.supportsTools).toBe(true);
    // phi3 isn't on the tool-capable allowlist.
    expect(byId.get('phi3:mini')?.supportsTools).toBe(false);
  });

  it('forwards cancellation to the lazy /api/tags initialization probe', async () => {
    const requestSignal: { value: AbortSignal | undefined } = { value: undefined };
    globalThis.fetch = (async (_input, init) => {
      requestSignal.value = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(requestSignal.value?.reason);
        requestSignal.value?.addEventListener('abort', onAbort, { once: true });
      });
    }) as typeof fetch;
    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const controller = new AbortController();

    const pending = provider.initialize(controller.signal);
    expect(requestSignal.value).toBe(controller.signal);
    controller.abort(new DOMException('setup discovery timed out', 'AbortError'));

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestSignal.value?.aborted).toBe(true);
  });
});

describe('OllamaProvider chat turn', () => {
  it('streams deltas and returns the full concatenated text', async () => {
    globalThis.fetch = stubFetch({
      '/api/tags': () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
      '/api/chat': () =>
        ndjsonResponse([
          { message: { role: 'assistant', content: 'Hello' } },
          { message: { role: 'assistant', content: ' there' } },
          {
            message: { role: 'assistant', content: '!' },
            done: true,
            prompt_eval_count: 9,
            eval_count: 3,
          },
        ]),
    });

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'You are a test.',
      model: 'llama3.2',
    });
    const deltas: string[] = [];
    session.onDelta((c) => deltas.push(c));
    const usage: Array<{ inputTokens: number; outputTokens: number }> = [];
    session.onUsage((u) =>
      usage.push({ inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
    );

    const reply = await session.sendAndWait('hi');
    expect(reply).toBe('Hello there!');
    expect(deltas).toEqual(['Hello', ' there', '!']);
    expect(usage).toEqual([{ inputTokens: 9, outputTokens: 3 }]);
  });

  it('populates TurnUsage.contextUtilization with prompt_eval_count vs num_ctx', async () => {
    globalThis.fetch = stubFetch({
      '/api/tags': () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
      '/api/chat': () =>
        ndjsonResponse([
          {
            message: { role: 'assistant', content: 'ok' },
            done: true,
            prompt_eval_count: 1234,
            eval_count: 5,
          },
        ]),
    });

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'sys',
      model: 'llama3.2',
      numCtx: 4096,
    });
    const usage: TurnUsage[] = [];
    session.onUsage((u) => usage.push(u));

    await session.sendAndWait('hi');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.contextUtilization).toEqual({ used: 1234, limit: 4096 });
  });

  it('logs a truncation-likely warning when prompt_eval_count ≥ 95% of num_ctx', async () => {
    globalThis.fetch = stubFetch({
      '/api/tags': () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
      '/api/chat': () =>
        ndjsonResponse([
          {
            message: { role: 'assistant', content: 'ok' },
            done: true,
            // 3900 / 4096 ≈ 95.2% — just over the threshold.
            prompt_eval_count: 3900,
            eval_count: 1,
          },
        ]),
    });

    const warnSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'sys',
      model: 'llama3.2',
      numCtx: 4096,
    });

    await session.sendAndWait('hi');
    const truncWarn = warnSpy.mock.calls.find((args) =>
      args.some((a) => typeof a === 'string' && a.includes('context truncation likely')),
    );
    expect(truncWarn).toBeTruthy();
    expect(truncWarn?.[0]).toMatch(/3900\/4096/);
  });

  it('aborts the fetch when the caller-supplied signal fires', async () => {
    // Fetch that resolves to a stream which only closes when the
    // fetch signal fires. ollama's sendAndWait must wire the
    // external signal into the fetch call so user-initiated cancel
    // propagates through; without that wire the stream hangs, the
    // reader loop never exits, and the test trips the 5s timeout.
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      let streamCtrl: ReadableStreamDefaultController<Uint8Array> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          streamCtrl = c;
        },
      });
      const abortStream = () => {
        streamCtrl?.error(new DOMException('aborted', 'AbortError'));
      };
      if (init?.signal) {
        if (init.signal.aborted) abortStream();
        else init.signal.addEventListener('abort', abortStream, { once: true });
      }
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'You are a test.',
      model: 'llama3.2',
    });

    const ctrl = new AbortController();
    const pending = session.sendAndWait('hi', {
      queue: { lane: 'interactive', signal: ctrl.signal },
    });
    // Let the fetch start + stream reader attach before aborting.
    await new Promise<void>((r) => setTimeout(r, 10));
    ctrl.abort();
    await expect(pending).rejects.toThrow(turnCancelledMessage());
  });
});

describe('OllamaSession when one reply makes several tool calls', () => {
  // Ollama streams each call in a chunk of its own. Each chunk replaced the
  // calls before it, so only the last one ran.
  const call = (name: string, args: Record<string, unknown>) => ({
    message: {
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name, arguments: args } }],
    },
  });

  function stubReplies(replies: unknown[][]) {
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
      bodies.push(JSON.parse(String(init?.body)));
      return ndjsonResponse(replies[bodies.length - 1]!);
    }) as typeof fetch;
    return bodies;
  }

  it('runs every one, in order, and keeps them all in the conversation', async () => {
    const bodies = stubReplies([
      [
        call('read_file', { path: 'a.ts' }),
        call('read_file', { path: 'b.ts' }),
        call('list_files', {}),
        { message: { role: 'assistant', content: '' }, done: true },
      ],
      [{ message: { role: 'assistant', content: 'Read both.' }, done: true }],
    ]);
    const ran: Array<[string, Record<string, unknown>]> = [];
    vi.spyOn(McpBridgePool, 'fromSessionOpts').mockResolvedValue({
      isEmpty: () => false,
      getOpenAITools: () =>
        ['read_file', 'list_files'].map((name) => ({
          type: 'function',
          name,
          description: '',
          parameters: { type: 'object' },
        })),
      hasTool: () => true,
      callTool: async (name: string, args: Record<string, unknown>) => {
        ran.push([name, args]);
        return `result ${ran.length}`;
      },
      stop: async () => {},
    } as unknown as McpBridgePool);

    const session = await new OllamaProvider({ baseUrl: 'http://ollama.test' }).createSession({
      systemMessage: 'sys',
      model: 'qwen3',
    });
    await expect(session.sendAndWait('Read a.ts and b.ts.')).resolves.toBe('Read both.');

    expect(ran).toEqual([
      ['read_file', { path: 'a.ts' }],
      ['read_file', { path: 'b.ts' }],
      ['list_files', {}],
    ]);
    const [assistant, ...results] = bodies[1]!.messages.slice(-4);
    expect(assistant?.tool_calls).toHaveLength(3);
    expect(results.map((m) => m.content)).toEqual(['result 1', 'result 2', 'result 3']);
  });

  it('hands every one to a caller that runs its own tools', async () => {
    stubReplies([
      [
        call('get_weather', { city: 'Delft' }),
        call('get_weather', { city: 'Gouda' }),
        { message: { role: 'assistant', content: '' }, done: true },
      ],
    ]);
    const session = await new OllamaProvider({ baseUrl: 'http://ollama.test' }).createSession({
      systemMessage: 'sys',
      model: 'qwen3',
      externalTools: [{ name: 'get_weather', description: '', parameters: { type: 'object' } }],
    });
    await session.sendAndWait('Weather in Delft and Gouda?');
    expect(session.capturedToolCalls?.().map((c) => JSON.parse(c.arguments))).toEqual([
      { city: 'Delft' },
      { city: 'Gouda' },
    ]);
  });
});

describe("OllamaSession folds a long turn's own steps", () => {
  it('replaces older steps with a record once one tool loop outgrows the window', async () => {
    // Results under the 400 characters worth shortening: only a fold makes room.
    const steps = 40;
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const pass = bodies.length;
      return ndjsonResponse([
        pass <= steps
          ? {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { function: { name: 'run_command', arguments: { command: `make t${pass}` } } },
                ],
              },
              done: true,
            }
          : { message: { role: 'assistant', content: 'built' }, done: true },
      ]);
    }) as typeof fetch;
    vi.spyOn(McpBridgePool, 'fromSessionOpts').mockResolvedValue({
      isEmpty: () => false,
      getOpenAITools: () => [
        { type: 'function', name: 'run_command', description: '', parameters: { type: 'object' } },
      ],
      hasTool: (name: string) => name === 'run_command',
      callTool: async (_name: string, args: Record<string, unknown>) =>
        `✓ $ ${String(args.command)} completed (exit 0)\n${'.'.repeat(300)}\ndone`,
      stop: async () => {},
    } as unknown as McpBridgePool);

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'sys',
      model: 'qwen3',
      numCtx: 4_000,
    });
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));

    await expect(session.sendAndWait('Build every target.')).resolves.toBe('built');

    const last = bodies.at(-1)!.messages;
    const request = last.find((m) => m.role === 'user')!;
    expect(String(request.content)).toMatch(
      /^Build every target\.\n\n\[Gezel removed your first \d+ steps/,
    );
    expect(String(request.content)).toContain('- run_command: ✓ $ make t1 completed (exit 0)');
    expect(last.filter((m) => String(m.content).includes('[Gezel removed'))).toHaveLength(1);
    expect(last.length).toBeLessThan(2 + steps * 2);
    // Every result still follows the call it answers.
    last.forEach((m, index) => {
      if (m.role === 'tool') expect(['assistant', 'tool']).toContain(last[index - 1]?.role);
    });
    expect(warnings.filter((w) => w === FOLDED_TURN_STEPS_NOTICE)).toHaveLength(1);
  });
});

describe('OllamaSession when a typed write_file call is cut off', () => {
  it.each([
    ['JSON', '{"tool":"write_file","args":{"path":"notes.md","lines":3,"content":"# Notes\\nFirst'],
    [
      'Hermes markup',
      '<function=write_file><parameter=path>notes.md</parameter><parameter=content>\n# Notes\nFirst',
    ],
  ])(
    'saves the part that arrived and tells the model it is not finished (%s)',
    async (_n, typed) => {
      const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
        bodies.push(JSON.parse(String(init?.body)));
        const content = bodies.length === 1 ? typed : 'finished';
        return ndjsonResponse([{ message: { role: 'assistant', content }, done: true }]);
      }) as typeof fetch;
      const written: Array<Record<string, unknown>> = [];
      vi.spyOn(McpBridgePool, 'fromSessionOpts').mockResolvedValue({
        isEmpty: () => false,
        getOpenAITools: () => [
          { type: 'function', name: 'write_file', description: '', parameters: { type: 'object' } },
        ],
        hasTool: (name: string) => name === 'write_file',
        callTool: async (_name: string, args: Record<string, unknown>) => {
          written.push(args);
          return 'Wrote notes.md';
        },
        stop: async () => {},
      } as unknown as McpBridgePool);

      const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
      const session = await provider.createSession({ systemMessage: 'sys', model: 'qwen3' });
      await expect(session.sendAndWait('Write the notes.')).resolves.toBe('finished');

      expect(written).toEqual([{ path: 'notes.md', content: '# Notes\nFirst' }]);
      const result = bodies[1]!.messages.find((m) => m.role === 'tool');
      expect(String(result?.content)).toContain('append_to_file');
    },
  );
});

describe('OllamaSession on a slow turn', () => {
  const encoder = new TextEncoder();
  const line = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** An Ollama whose chat reply is written by `reply`, one line at a time. */
  function slowOllama(reply: (send: (value: unknown) => void) => Promise<void>): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
      if (String(input).includes('/api/ps')) return new Response(JSON.stringify({ models: [] }));
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(ctrl) {
            init?.signal?.addEventListener('abort', () =>
              ctrl.error(new DOMException('aborted', 'AbortError')),
            );
            await reply((value) => ctrl.enqueue(line(value)));
            if (!init?.signal?.aborted) ctrl.close();
          },
        }),
      );
    }) as typeof fetch;
  }

  it('shows separate thinking as reasoning and does not take it for a stall', async () => {
    vi.useFakeTimers();
    try {
      const provider = new OllamaProvider({
        baseUrl: 'http://ollama.test',
        preFirstByteIdleMs: 60_000,
        streamingIdleMs: 60_000,
        think: true,
        fetchImpl: slowOllama(async (send) => {
          for (const thinking of ['First, ', 'the date. ', 'Then the place.']) {
            await wait(40_000);
            send({ message: { role: 'assistant', content: '', thinking }, done: false });
          }
          send({ message: { role: 'assistant', content: 'Tuesday, in Delft.' }, done: true });
        }),
      });
      const session = await provider.createSession({ systemMessage: 'sys', model: 'qwen3' });
      const reasoning: string[] = [];
      session.onReasoningDelta?.((chunk) => reasoning.push(chunk));
      const reply = session.sendAndWait('When and where?', { timeoutMs: 600_000 });
      await vi.advanceTimersByTimeAsync(130_000);

      await expect(reply).resolves.toBe('Tuesday, in Delft.');
      expect(reasoning.join('')).toBe('First, the date. Then the place.');
      expect(session.getLastTurnReasoning?.()).toBe('First, the date. Then the place.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count the time the computer slept against the turn', async () => {
    vi.useFakeTimers();
    resetSuspendClockForTests();
    startSuspendMonitor();
    try {
      const provider = new OllamaProvider({
        baseUrl: 'http://ollama.test',
        fetchImpl: slowOllama(async (send) => {
          await wait(40_000);
          send({ message: { role: 'assistant', content: 'Still here.' }, done: true });
        }),
      });
      const session = await provider.createSession({ systemMessage: 'sys', model: 'qwen3' });
      const reply = session.sendAndWait('hi', { timeoutMs: 60_000 });
      await vi.advanceTimersByTimeAsync(20_000);
      vi.setSystemTime(Date.now() + 15 * 60_000);
      await vi.advanceTimersByTimeAsync(25_000);
      await expect(reply).resolves.toBe('Still here.');
    } finally {
      resetSuspendClockForTests();
      vi.useRealTimers();
    }
  });

  it('keeps waiting on a build that reports something new each time', async () => {
    let polls = 0;
    let requests = 0;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
      requests += 1;
      return ndjsonResponse([
        requests <= 4
          ? {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { function: { name: 'read_command_output', arguments: { runId: 'run-1' } } },
                ],
              },
              done: true,
            }
          : { message: { role: 'assistant', content: 'The build passed.' }, done: true },
      ]);
    }) as typeof fetch;
    vi.spyOn(McpBridgePool, 'fromSessionOpts').mockResolvedValue({
      isEmpty: () => false,
      getOpenAITools: () => [
        {
          type: 'function',
          name: 'read_command_output',
          description: '',
          parameters: { type: 'object' },
        },
      ],
      hasTool: () => true,
      callTool: async () => `compiled ${++polls * 10} of 40 files`,
      stop: async () => {},
    } as unknown as McpBridgePool);
    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({ systemMessage: 'sys', model: 'qwen3' });
    await expect(session.sendAndWait('Build it.')).resolves.toBe('The build passed.');
    expect(polls).toBe(4);
  });
});

describe('OllamaSession shortens results it has read in a long turn', () => {
  it('keeps the newest results whole and never shortens one Ollama has not seen', async () => {
    const steps = 10;
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) return new Response(JSON.stringify({ models: [] }));
      bodies.push(JSON.parse(String(init?.body)));
      const pass = bodies.length;
      return ndjsonResponse([
        pass <= steps
          ? {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { function: { name: 'read_file', arguments: { path: `src/f${pass}.ts` } } },
                ],
              },
              done: true,
            }
          : { message: { role: 'assistant', content: 'read them' }, done: true },
      ]);
    }) as typeof fetch;
    vi.spyOn(McpBridgePool, 'fromSessionOpts').mockResolvedValue({
      isEmpty: () => false,
      getOpenAITools: () => [
        { type: 'function', name: 'read_file', description: '', parameters: { type: 'object' } },
      ],
      hasTool: (name: string) => name === 'read_file',
      callTool: async (_name: string, args: Record<string, unknown>) =>
        `${String(args.path)}\n${'x'.repeat(3_000)}`,
      stop: async () => {},
    } as unknown as McpBridgePool);

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'sys',
      model: 'qwen3',
      numCtx: 8_000,
    });
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));

    await expect(session.sendAndWait('Read the sources.')).resolves.toBe('read them');

    expect(warnings).toContain(CONDENSED_TOOL_OUTPUT_NOTICE);
    for (const body of bodies) {
      const results = body.messages.filter((m) => m.role === 'tool');
      if (results.length > 0) expect(String(results.at(-1)!.content).length).toBeGreaterThan(3_000);
    }
    expect(
      bodies
        .at(-1)!
        .messages.some(
          (m) =>
            m.role === 'tool' && String(m.content).startsWith('[Earlier tool response shortened'),
        ),
    ).toBe(true);
  });
});

describe('OllamaSession num_ctx wiring', () => {
  it('sends the caller-supplied num_ctx via options.num_ctx', async () => {
    const chatBodies: unknown[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      if (url.includes('/api/chat')) {
        if (init?.body) chatBodies.push(JSON.parse(init.body as string));
        return ndjsonResponse([{ message: { role: 'assistant', content: 'ok' }, done: true }]);
      }
      throw new Error(`[test-fetch] no handler for ${url}`);
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'SYS',
      model: 'llama3.2',
      numCtx: 16384,
    });
    await session.sendAndWait('hi');

    expect(chatBodies).toHaveLength(1);
    const body = chatBodies[0] as { options?: Record<string, number> };
    expect(body.options?.num_ctx).toBe(16384);
  });

  it('falls back to the parameter-size heuristic when num_ctx is not pinned', async () => {
    const chatBodies: unknown[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'tiny-model', details: { parameter_size: '3B' } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/chat')) {
        if (init?.body) chatBodies.push(JSON.parse(init.body as string));
        return ndjsonResponse([{ message: { role: 'assistant', content: 'ok' }, done: true }]);
      }
      throw new Error(`[test-fetch] no handler for ${url}`);
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'SYS',
      model: 'tiny-model',
    });
    await session.sendAndWait('hi');

    const body = chatBodies[0] as { options?: Record<string, number> };
    expect(body.options?.num_ctx).toBe(16384);
  });

  it('says when a reply was cut off at the length limit, and only for that turn', async () => {
    const replies = [
      [
        {
          message: { role: 'assistant', content: 'Let me fix them all:' },
          done: true,
          done_reason: 'length',
        },
      ],
      [{ message: { role: 'assistant', content: 'Fixed.' }, done: true, done_reason: 'stop' }],
    ];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      if (url.includes('/api/chat')) return ndjsonResponse(replies.shift() ?? []);
      throw new Error(`[test-fetch] no handler for ${url}`);
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'SYS',
      model: 'llama3.2',
      numCtx: 16384,
    });
    await session.sendAndWait('Fix the bugs.');
    expect(session.lastTurnCutOff).toBe(true);
    await session.sendAndWait('Go on.');
    expect(session.lastTurnCutOff).toBe(false);
  });

  it('reports the window a session will get before the prompt is built', async () => {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'tiny-model', details: { parameter_size: '3B' } },
              { name: 'big-model', details: { parameter_size: '32B' } },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`[test-fetch] no handler for ${url}`);
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    expect(await provider.prepareContextWindow('tiny-model')).toBe(16384);
    expect(await provider.prepareContextWindow('big-model')).toBe(65536);
  });
});

describe('heuristicNumCtx', () => {
  it('maps parameter-size strings onto tiered defaults', () => {
    expect(heuristicNumCtx(undefined)).toBe(32768);
    expect(heuristicNumCtx('1B')).toBe(16384);
    expect(heuristicNumCtx('3B')).toBe(16384);
    expect(heuristicNumCtx('7B')).toBe(32768);
    expect(heuristicNumCtx('13B')).toBe(32768);
    expect(heuristicNumCtx('30B')).toBe(65536);
    expect(heuristicNumCtx('70B')).toBe(65536);
  });
});

describe('OllamaSession priorMessages seeding', () => {
  it('passes the seeded transcript + new user message to /api/chat', async () => {
    const chatBodies: unknown[] = [];
    globalThis.fetch = stubFetch({
      '/api/tags': () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
      '/api/chat': async () =>
        ndjsonResponse([{ message: { role: 'assistant', content: 'ok' }, done: true }]),
    });
    // Spy on fetch to inspect the body of /api/chat calls.
    const originalStub = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/chat') && init?.body) {
        chatBodies.push(JSON.parse(init.body as string));
      }
      return originalStub(input, init);
    }) as typeof fetch;

    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'SYS',
      model: 'llama3.2',
      priorMessages: [
        { role: 'user', content: 'earlier user turn' },
        { role: 'assistant', content: 'earlier reply' },
      ],
    });
    await session.sendAndWait('current question');

    expect(chatBodies).toHaveLength(1);
    const body = chatBodies[0] as { messages: Array<{ role: string; content: string }> };
    expect(body.messages.map((m) => [m.role, m.content])).toEqual([
      ['system', 'SYS'],
      ['user', 'earlier user turn'],
      ['assistant', 'earlier reply'],
      ['user', 'current question'],
    ]);
  });

  it('continues from a seeded tool result without appending an empty user turn', async () => {
    const chatBodies: unknown[] = [];
    const baseFetch = stubFetch({
      '/api/tags': () => new Response(JSON.stringify({ models: [] }), { status: 200 }),
      '/api/chat': async () =>
        ndjsonResponse([{ message: { role: 'assistant', content: 'Built it.' }, done: true }]),
    });
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/chat') && init?.body) {
        chatBodies.push(JSON.parse(init.body as string));
      }
      return baseFetch(input, init);
    }) as typeof fetch;
    const provider = new OllamaProvider({ baseUrl: 'http://ollama.test' });
    const session = await provider.createSession({
      systemMessage: 'SYS',
      model: 'llama3.2',
      priorMessages: [
        { role: 'user', content: 'Build index.html.' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'note-1', name: 'write_task_note', arguments: '{"ref":"frogger/1"}' }],
        },
        { role: 'tool', content: 'Appended note.', toolCallId: 'note-1' },
      ],
    });

    await session.sendAndWait('', { continueFromToolResult: true });

    const body = chatBodies[0] as { messages: Array<{ role: string; content: string }> };
    expect(body.messages.at(-1)).toMatchObject({ role: 'tool', content: 'Appended note.' });
    expect(body.messages).not.toContainEqual({ role: 'user', content: '' });
  });
});

describe('ollama tool-loop bail', () => {
  const entry = (name: string, args: unknown): ToolCallEntry => ({
    name,
    argsKey: stableArgsKey(args),
  });

  it('detectRepeatCall returns null for diverse, legitimate exploration', () => {
    const log: ToolCallEntry[] = [
      entry('list_dir', { path: 'src' }),
      entry('read_file', { path: 'src/a.ts' }),
      entry('read_file', { path: 'src/b.ts' }),
      entry('read_file', { path: 'src/c.ts' }),
      entry('stat', { path: 'src/d.ts' }),
    ];
    expect(detectRepeatCall(log)).toBeNull();
  });

  it('detectRepeatCall fires when the same (name, args) pair appears 3 times in a row', () => {
    const log: ToolCallEntry[] = [
      entry('list_dir', { path: 'src' }),
      entry('read_file', { path: 'src/a.ts' }),
      entry('read_file', { path: 'src/a.ts' }),
      entry('read_file', { path: 'src/a.ts' }),
    ];
    const hit = detectRepeatCall(log);
    expect(hit).not.toBeNull();
    expect(hit?.name).toBe('read_file');
    expect(hit?.count).toBe(3);
  });

  it('detectRepeatCall does NOT fire on spaced-out cumulative repeats', () => {
    // Developer-style exploration pass: same ref is re-read after each
    // state change. That's legitimate context refresh, not a stuck loop.
    const log: ToolCallEntry[] = [
      entry('list_artifacts', {}),
      entry('list_tasks', {}),
      entry('read_task_notes', { ref: 'saint-louis-trip/1' }),
      entry('get_task', { ref: 'saint-louis-trip/2' }),
      entry('search_memory', { query: 'saint louis' }),
      entry('read_task_notes', { ref: 'saint-louis-trip/1' }),
      entry('write_task_note', { text: 'breakdown' }),
      entry('get_task', { ref: 'saint-louis-trip/1' }),
      entry('advance_task_step', { ref: 'saint-louis-trip/1' }),
      entry('list_tasks', { status: 'active' }),
      entry('ask_user_question', { question: 'what next?' }),
      entry('advance_task_step', { ref: 'saint-louis-trip/1' }),
      entry('ask_user_question', { question: 'what work?' }),
      entry('read_task_notes', { ref: 'saint-louis-trip/1' }),
    ];
    expect(detectRepeatCall(log)).toBeNull();
  });

  it('detectRepeatCall treats different args as distinct', () => {
    const log: ToolCallEntry[] = [
      entry('read_file', { path: 'src/a.ts' }),
      entry('read_file', { path: 'src/b.ts' }),
      entry('read_file', { path: 'src/c.ts' }),
    ];
    expect(detectRepeatCall(log)).toBeNull();
  });

  it('detectRepeatCall fires only on the tail — prior diverse work is fine', () => {
    // Long legitimate run, then the model falls into a spin at the end.
    const log: ToolCallEntry[] = [
      entry('list_tasks', {}),
      entry('read_task_notes', { ref: 'a' }),
      entry('read_file', { path: 'x' }),
      entry('list_dir', { path: 'y' }),
      entry('list_dir', { path: 'y' }),
      entry('list_dir', { path: 'y' }),
    ];
    const hit = detectRepeatCall(log);
    expect(hit?.name).toBe('list_dir');
  });

  it('buildLoopBailMessage (cap) names the reason and lists top tools in non-debug mode', () => {
    const callLog: ToolCallEntry[] = [
      entry('read_file', { path: 'a' }),
      entry('read_file', { path: 'b' }),
      entry('list_dir', { path: 'src' }),
    ];
    const msg = buildLoopBailMessage({ reason: 'cap', callLog, debugOn: false });
    expect(msg).toContain('96 tool-call rounds');
    expect(msg).toContain('read_file ×2');
    expect(msg).toContain('list_dir ×1');
    expect(msg).not.toContain('Sequence:');
  });

  it('buildLoopBailMessage (repeat) names the looped tool', () => {
    const callLog: ToolCallEntry[] = [
      entry('read_file', { path: 'a' }),
      entry('read_file', { path: 'a' }),
      entry('read_file', { path: 'a' }),
    ];
    const msg = buildLoopBailMessage({
      reason: 'repeat',
      callLog,
      debugOn: false,
      repeat: {
        name: 'read_file',
        count: 3,
      },
    });
    expect(msg).toContain('`read_file`');
    expect(msg).toContain('3× in a row');
  });

  it('buildLoopBailMessage in debug mode appends an ordered sequence', () => {
    const callLog: ToolCallEntry[] = [
      entry('list_dir', { path: 'src' }),
      entry('read_file', { path: 'src/a.ts' }),
    ];
    const msg = buildLoopBailMessage({ reason: 'cap', callLog, debugOn: true });
    expect(msg).toContain('Sequence:');
    expect(msg).toContain('1. list_dir({"path":"src"})');
    expect(msg).toContain('2. read_file({"path":"src/a.ts"})');
  });

  it('buildLoopBailMessage in debug mode clips a runaway sequence', () => {
    const callLog: ToolCallEntry[] = Array.from({ length: 60 }, (_, i) =>
      entry('read_file', { path: `f${i}.ts` }),
    );
    const msg = buildLoopBailMessage({ reason: 'cap', callLog, debugOn: true });
    expect(msg).toContain('…(20 more)');
  });
});
