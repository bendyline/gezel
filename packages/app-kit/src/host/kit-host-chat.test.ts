import { describe, expect, it } from 'vitest';
import { type AiChatEvent, type AiTurnEvent, parseAiTurnEvent } from '../port/chat.js';
import type { AiPreferences } from '../port/types.js';
import { type KitTurnWireEvent, buildChatCompletionBody } from './chat.js';
import { type KitConnection, type KitHostOptions, createKitHost } from './kit-host.js';
import type { KitKnowledgeContext } from './knowledge.js';
import type { KitModelEntry } from './models.js';

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function chunk(content: string, extra: Record<string, unknown> = {}) {
  return {
    model: 'llama-cpp:qwen',
    choices: [{ delta: { content }, finish_reason: null }],
    ...extra,
  };
}

/** A stream that yields its chunks, then waits until released or aborted. */
function stream(chunks: unknown[], signal?: AbortSignal, hold = false) {
  return (async function* () {
    for (const item of chunks) yield item;
    if (hold) {
      await new Promise<void>((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
  })();
}

interface TurnTool {
  name: string;
  handler(args: Record<string, unknown>, context: Record<string, unknown>): Promise<unknown>;
}

class FakeApp {
  readonly bodies: Array<Record<string, unknown>> = [];
  chunks: unknown[] = [
    chunk('Hello'),
    chunk(' there'),
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } },
  ];
  hold = false;
  turnImpl:
    | ((
        input: { tools: TurnTool[]; messages: unknown[] },
        options: { signal: AbortSignal; onEvent(event: KitTurnWireEvent): void },
      ) => Promise<unknown>)
    | null = null;

  async chat(request: object, options?: { signal?: AbortSignal }): Promise<AsyncIterable<unknown>> {
    this.bodies.push(request as Record<string, unknown>);
    return stream(this.chunks, options?.signal, this.hold);
  }

  async runTurn(
    input: object,
    options: { signal: AbortSignal; onEvent(event: KitTurnWireEvent): void },
  ) {
    if (!this.turnImpl) throw new Error('no turn');
    return (await this.turnImpl(
      input as { tools: TurnTool[]; messages: unknown[] },
      options,
    )) as never;
  }
}

function connection(app: FakeApp, mode: 'installed' | 'hosted' = 'installed'): KitConnection {
  return {
    mode,
    app,
    models: {
      list: async () => [
        {
          id: 'llama-cpp:qwen',
          owned_by: 'llama-cpp',
          locality: 'on-device',
          context_window: 32_768,
        },
      ],
      prepare: async () => undefined,
      inspect: async (id) =>
        id === 'llama-cpp:qwen'
          ? { availability: 'available' }
          : { availability: 'download-required', unavailable_reason: 'Download it first.' },
    },
    knowledge: {
      state: async () => ({ catalogs: [{ id: 'science', name: 'Science', enabled: true }] }),
      update: async () => undefined,
      retrieve: async () => ({}),
    },
    close: async () => undefined,
  };
}

const knowledgeContext: KitKnowledgeContext = async (client, messages, options) =>
  client && options.query !== 'nothing'
    ? {
        messages: [{ role: 'system', content: 'Reference passages…' }, ...messages],
        status: 'used',
        passages: [
          {
            uri: 'knowledge://bendyline/science/roses#p1',
            title: 'Roses',
            catalogId: 'science',
            text: 'Red.',
          },
        ],
      }
    : { messages, status: 'none', passages: [] };

async function readyHost(
  app: FakeApp,
  options: Partial<KitHostOptions> = {},
  mode?: 'installed' | 'hosted',
) {
  let preferences: AiPreferences = { enabled: true, model: null };
  const host = createKitHost({
    connector: { connect: async () => connection(app, mode) },
    preferences: {
      read: async () => preferences,
      write: async (next) => {
        preferences = next;
      },
    },
    sdk: { knowledgeContext },
    ...options,
  });
  await host.start();
  await settle();
  expect((await host.status()).kind).toBe('ready');
  return host;
}

describe('kit host chat', () => {
  it('streams a reply and ends it once, with the evaluated body', async () => {
    const app = new FakeApp();
    const host = await readyHost(app);
    const events: AiChatEvent[] = [];
    const handle = host.chat(
      { messages: [{ role: 'user', content: 'Hi' }], purpose: 'write', searchKnowledge: false },
      (event) => events.push(event),
    );
    expect(await handle.done).toEqual({
      ok: true,
      value: {
        text: 'Hello there',
        model: 'llama-cpp:qwen',
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 2 },
      },
    });
    expect(events.map((event) => event.kind)).toEqual(['delta', 'delta', 'done']);
    // A local writing request may use the whole window and may reason.
    expect(app.bodies[0]).toEqual({
      model: 'llama-cpp:qwen',
      messages: [{ role: 'user', content: 'Hi' }],
      max_tokens: 32_768,
      stream: true,
      stream_options: { include_usage: true, include_progress: true },
    });
  });

  it('reports what the catalogs added before any text', async () => {
    const app = new FakeApp();
    const host = await readyHost(app);
    const events: AiChatEvent[] = [];
    await host.chat(
      {
        messages: [{ role: 'user', content: 'Roses?' }],
        purpose: 'chat',
        knowledgeCitations: true,
      },
      (event) => events.push(event),
    ).done;
    expect(events[0]).toEqual({
      kind: 'knowledge',
      knowledge: {
        outcome: 'used',
        sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
        evidence: [
          {
            title: 'Roses',
            catalogId: 'science',
            text: 'Red.',
            uri: 'knowledge://bendyline/science/roses#p1',
          },
        ],
      },
    });
    expect(app.bodies[0]?.messages).toEqual([
      { role: 'system', content: 'Reference passages…' },
      { role: 'user', content: 'Roses?' },
    ]);
    expect(app.bodies[0]?.reasoning_effort).toBe('none');
  });

  it('ends a stopped stream with what had arrived', async () => {
    const app = new FakeApp();
    app.chunks = [chunk('Part')];
    app.hold = true;
    const host = await readyHost(app);
    const handle = host.chat(
      { messages: [{ role: 'user', content: 'Hi' }], purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    await settle();
    expect((await host.status()).kind === 'ready' && (await host.status())).toMatchObject({
      activeRequests: 1,
    });
    handle.cancel();
    expect(await handle.done).toMatchObject({
      ok: true,
      value: { text: 'Part', finishReason: 'cancelled' },
    });
    await settle();
    expect(await host.status()).toMatchObject({ activeRequests: 0 });
  });

  it('refuses a malformed request and one past the budget, before the provider sees them', async () => {
    const app = new FakeApp();
    app.hold = true;
    const host = await readyHost(app, { maxConcurrentChats: 1 });
    const invalid = host.chat({ messages: [], purpose: 'chat' }, () => undefined);
    expect(await invalid.done).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    const first = host.chat(
      { messages: [{ role: 'user', content: 'a' }], purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    const second = host.chat(
      { messages: [{ role: 'user', content: 'b' }], purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    expect(await second.done).toMatchObject({ ok: false, error: { code: 'budget-exceeded' } });
    first.cancel();
    await first.done;
    expect(app.bodies).toHaveLength(1);
  });

  it('asks a hosted provider for a ready model only', async () => {
    const app = new FakeApp();
    const host = await readyHost(app, {}, 'hosted');
    const handle = host.chat(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        purpose: 'chat',
        model: 'llama-cpp:big',
        searchKnowledge: false,
      },
      () => undefined,
    );
    expect(await handle.done).toEqual({
      ok: false,
      error: { code: 'model-unavailable', message: 'Download it first.' },
    });
    expect(app.bodies).toHaveLength(0);
  });

  it('ends a stream as closed when AI is turned off under it', async () => {
    const app = new FakeApp();
    app.hold = true;
    const host = await readyHost(app);
    const handle = host.chat(
      { messages: [{ role: 'user', content: 'Hi' }], purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    await settle();
    await host.setPreferences({ enabled: false });
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });

  it('builds the body with the app’s own function when given one', async () => {
    const app = new FakeApp();
    const host = await readyHost(app, {
      chatBody: (input) => ({ model: input.model, messages: input.messages, seed: 7 }),
    });
    await host.chat(
      { messages: [{ role: 'user', content: 'Hi' }], purpose: 'study', searchKnowledge: false },
      () => undefined,
    ).done;
    expect(app.bodies[0]).toMatchObject({ seed: 7, stream: true });
    expect(app.bodies[0]).not.toHaveProperty('reasoning_effort');
  });
});

describe('kit host tool turns', () => {
  const request = {
    instructions: 'Help.',
    history: [],
    input: 'What is on my list?',
    tools: [
      {
        name: 'read_note',
        description: 'Read a note.',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ],
  };

  it('runs the app’s tools for the model and returns the transcript to keep', async () => {
    const app = new FakeApp();
    app.turnImpl = async (input, options) => {
      options.onEvent({
        type: 'turn.started',
        model: 'llama-cpp:qwen',
        contextWindow: 8_192,
        toolListing: 'full',
        history: { kept: 0, trimmed: 0, condensed: 0 },
      });
      const result = await input.tools[0]?.handler(
        { path: 'todo.md' },
        {
          callId: 'call-1',
          signal: options.signal,
          ordinal: 1,
          budgetChars: 999_999,
          contextWindow: 8_192,
        },
      );
      expect(result).toEqual({ content: 'Milk, eggs.' });
      options.onEvent({ type: 'reasoning', content: 'The note lists two things.' });
      options.onEvent({ type: 'delta', content: 'Milk and eggs.' });
      return {
        text: 'Milk and eggs.',
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 4 },
        transcript: [
          { role: 'user', content: 'What is on my list?' },
          { role: 'assistant', content: 'Milk and eggs.' },
        ],
        complete: true,
      };
    };
    const host = await readyHost(app);
    const events: AiTurnEvent[] = [];
    const calls: unknown[] = [];
    const handle = host.runTurn(request, {
      onEvent: (event) => events.push(event),
      async onToolCall(call) {
        calls.push({ name: call.name, arguments: call.arguments, budget: call.budgetCharacters });
        return { text: 'Milk, eggs.' };
      },
    });
    expect(await handle.done).toEqual({
      ok: true,
      value: {
        text: 'Milk and eggs.',
        model: 'llama-cpp:qwen',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 4 },
        append: [
          { role: 'user', content: 'What is on my list?' },
          { role: 'assistant', content: 'Milk and eggs.' },
        ],
        complete: true,
      },
    });
    // The result budget is capped at what a tool result may carry.
    expect(calls).toEqual([{ name: 'read_note', arguments: { path: 'todo.md' }, budget: 80_000 }]);
    expect(events.map((event) => event.kind)).toEqual(['started', 'reasoning', 'delta', 'done']);
    expect(events[1]).toEqual({ kind: 'reasoning', text: 'The note lists two things.' });
    // Every event crosses to the page through the port's parser.
    for (const event of events) expect(parseAiTurnEvent(event)).toEqual(event);
  });

  it('reports a tool that throws or answers malformed as a failed call', async () => {
    const app = new FakeApp();
    const results: unknown[] = [];
    app.turnImpl = async (input, options) => {
      const context = {
        callId: 'c',
        signal: options.signal,
        ordinal: 1,
        budgetChars: 1_000,
        contextWindow: 8_192,
      };
      results.push(await input.tools[0]?.handler({}, context));
      results.push(await input.tools[0]?.handler({}, { ...context, callId: 'd', ordinal: 2 }));
      return { text: 'ok', finishReason: 'stop', usage: null, transcript: [], complete: true };
    };
    const host = await readyHost(app);
    let call = 0;
    await host.runTurn(request, {
      onEvent: () => undefined,
      async onToolCall() {
        call += 1;
        if (call === 1) throw new Error('The note is locked.');
        return { text: 'x', isError: 'yes' } as never;
      },
    }).done;
    expect(results).toEqual([
      { content: 'The note is locked.', isError: true },
      {
        content: 'The tool returned a result that was too large or malformed to deliver.',
        isError: true,
      },
    ]);
  });

  it('tells a running tool it was stopped, and ends the turn as cancelled', async () => {
    const app = new FakeApp();
    app.turnImpl = async (input, options) => {
      await input.tools[0]?.handler(
        {},
        {
          callId: 'c',
          signal: options.signal,
          ordinal: 1,
          budgetChars: 1_000,
          contextWindow: 8_192,
        },
      );
      throw Object.assign(new Error('stopped'), {
        transcript: [{ role: 'user', content: 'What is on my list?' }],
      });
    };
    const host = await readyHost(app);
    let stopped = false;
    let toolStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    const handle = host.runTurn(request, {
      onEvent: () => undefined,
      onToolCall: (call) =>
        new Promise((resolve) => {
          call.onCancel(() => {
            stopped = true;
            resolve({ text: 'stopped', isError: true });
          });
          toolStarted();
        }),
    });
    await started;
    handle.cancel();
    expect(await handle.done).toEqual({
      ok: true,
      value: {
        text: '',
        model: 'llama-cpp:qwen',
        finishReason: 'cancelled',
        usage: null,
        append: [{ role: 'user', content: 'What is on my list?' }],
        complete: false,
      },
    });
    expect(stopped).toBe(true);
  });

  it('answers unsupported where the connection has no tool turns', async () => {
    const app = new FakeApp();
    const host = await readyHost(app);
    (app as { runTurn?: unknown }).runTurn = undefined;
    const handle = host.runTurn(request, {
      onEvent: () => undefined,
      onToolCall: async () => ({ text: '' }),
    });
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  });
});

describe('the default chat body', () => {
  // Pinned: the docbench task pack sends what a product request sends.
  it.each([
    [
      { model: 'llama-cpp:a', messages: [], purpose: 'write', contextWindow: 8_192 },
      { model: 'llama-cpp:a', messages: [], max_tokens: 8_192 },
    ],
    [
      { model: 'openai:b', messages: [], purpose: 'write', contextWindow: 8_192 },
      { model: 'openai:b', messages: [] },
    ],
    [
      { model: 'mlx:c', messages: [], purpose: 'review', maxTokens: 8_192 },
      { model: 'mlx:c', messages: [], max_tokens: 8_192 },
    ],
    [
      { model: 'anthropic:d', messages: [], purpose: 'review' },
      { model: 'anthropic:d', messages: [], reasoning_effort: 'none' },
    ],
    [
      { model: 'llama-cpp:e', messages: [], purpose: 'study', maxTokens: 400, temperature: 0.2 },
      {
        model: 'llama-cpp:e',
        messages: [],
        reasoning_effort: 'none',
        temperature: 0.2,
        max_tokens: 400,
      },
    ],
    [
      {
        model: 'ds4:f',
        messages: [],
        purpose: 'chat',
        responseFormat: { type: 'json_schema' as const, name: 'slide', schema: { type: 'object' } },
      },
      {
        model: 'ds4:f',
        messages: [],
        reasoning_effort: 'none',
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'slide', schema: { type: 'object' }, strict: true },
        },
      },
    ],
  ])('%#', (input, body) => {
    expect(buildChatCompletionBody(input)).toEqual(body);
  });
});

describe('kit host tool-turn listing', () => {
  it('offers a model tool turns only through a connection that can run them', async () => {
    const entry: KitModelEntry = {
      id: 'llama-cpp:qwen',
      owned_by: 'llama-cpp',
      locality: 'on-device',
      tool_loop: { supported: true, max_tools: 32, transcript: 'wire', reliability: 'verified' },
    };
    const listed = async (app: FakeApp) => {
      const live = connection(app);
      const host = createKitHost({
        connector: {
          connect: async () => ({ ...live, models: { ...live.models, list: async () => [entry] } }),
        },
        preferences: {
          read: async () => ({ enabled: true, model: null }),
          write: async () => undefined,
        },
        sdk: { knowledgeContext },
      });
      await host.start();
      await settle();
      const models = await host.models();
      return models.ok ? models.value[0]?.toolTurns : 'failed';
    };
    expect(await listed(new FakeApp())).toMatchObject({ supported: true });
    const withoutTurns = new FakeApp();
    (withoutTurns as { runTurn?: unknown }).runTurn = undefined;
    expect(await listed(withoutTurns)).toBeUndefined();
  });
});

/** A stream the test feeds by hand, honoring abort like the SDK's. */
class ControlledStream {
  private readonly queue: unknown[] = [];
  private ended = false;
  private failure: unknown = null;
  private wake: (() => void) | null = null;
  constructor(private readonly signal?: AbortSignal) {
    signal?.addEventListener('abort', () => this.notify());
  }
  push(content: string, extra: Record<string, unknown> = {}) {
    this.queue.push(chunk(content, extra));
    this.notify();
  }
  raw(value: unknown) {
    this.queue.push(value);
    this.notify();
  }
  end() {
    this.ended = true;
    this.notify();
  }
  fail(error: unknown) {
    this.failure = error;
    this.notify();
  }
  private notify() {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (this.queue.length) {
        yield this.queue.shift();
        continue;
      }
      if (this.failure) throw this.failure;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

class ControlledApp extends FakeApp {
  readonly streams: ControlledStream[] = [];
  override async chat(request: object, options?: { signal?: AbortSignal }) {
    this.bodies.push(request as Record<string, unknown>);
    const stream = new ControlledStream(options?.signal);
    this.streams.push(stream);
    return stream as unknown as AsyncIterable<unknown>;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = {
  messages: [{ role: 'user' as const, content: 'Hi' }],
  purpose: 'chat',
  searchKnowledge: false,
};

describe('kit host chat: what DocBlocks pinned', () => {
  it('uses a model the request names over the preference', async () => {
    const app = new FakeApp();
    const host = await readyHost(app);
    await host.chat({ ...plain, model: 'gezel:writer' }, () => undefined).done;
    expect(app.bodies[0]?.model).toBe('gezel:writer');
  });

  it('relays progress without ending the stream, and it stays cancellable', async () => {
    const app = new ControlledApp();
    const host = await readyHost(app);
    const events: AiChatEvent[] = [];
    const handle = host.chat(plain, (event) => events.push(event));
    await settle();
    app.streams[0]?.raw({
      choices: [],
      gezel_progress: { phase: 'prefill', percent: 40, outputTokens: null, tokensPerSecond: null },
    });
    await settle();
    expect(events).toEqual([
      {
        kind: 'progress',
        progress: { phase: 'prefill', percent: 40, outputTokens: null, tokensPerSecond: null },
      },
    ]);
    handle.cancel();
    expect(await handle.done).toMatchObject({ ok: true, value: { finishReason: 'cancelled' } });
  });

  it('waits past the stall limit for the first text, then times out a stall once text flows', async () => {
    const app = new ControlledApp();
    const host = await readyHost(app, { streamIdleTimeoutMs: 40, firstTextTimeoutMs: 400 });
    const handle = host.chat(plain, () => undefined);
    await wait(100);
    app.streams[0]?.push('Hel');
    await wait(150);
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'timeout' } });
  });

  it('still gives up on a connection that never produces text', async () => {
    const app = new ControlledApp();
    const host = await readyHost(app, { streamIdleTimeoutMs: 20, firstTextTimeoutMs: 60 });
    const handle = host.chat(plain, () => undefined);
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'timeout' } });
  });

  it('carries a draft to the document-size boundary, and stops there with length', async () => {
    const app = new FakeApp();
    const limit = 20 * 1024 * 1024;
    app.chunks = [chunk('a'.repeat(limit - 1)), chunk('bcd')];
    const host = await readyHost(app);
    const result = await host.chat(plain, () => undefined).done;
    expect(result.ok && result.value.text.length).toBe(limit);
    expect(result.ok && result.value.finishReason).toBe('length');
  });

  it('splits a large delta without separating a surrogate pair', async () => {
    const app = new FakeApp();
    app.chunks = [chunk(`${'a'.repeat(16 * 1024 - 1)}😀${'b'.repeat(10)}`)];
    const host = await readyHost(app);
    const deltas: string[] = [];
    await host.chat(plain, (event) => {
      if (event.kind === 'delta') deltas.push(event.text);
    }).done;
    expect(deltas.every((delta) => delta.length <= 16 * 1024)).toBe(true);
    expect(deltas.join('')).toBe(`${'a'.repeat(16 * 1024 - 1)}😀${'b'.repeat(10)}`);
    expect(deltas[0]?.endsWith('a')).toBe(true);
  });

  it('refuses a request while not connected', async () => {
    const host = createKitHost({
      connector: { connect: async () => connection(new FakeApp()) },
      preferences: {
        read: async () => ({ enabled: false, model: null }),
        write: async () => undefined,
      },
      sdk: { knowledgeContext },
    });
    expect(await host.chat(plain, () => undefined).done).toMatchObject({
      ok: false,
      error: { code: 'provider-unavailable' },
    });
  });

  it('reconnects silently when the provider vanishes mid-stream', async () => {
    const app = new ControlledApp();
    let connects = 0;
    let preferences: AiPreferences = { enabled: true, model: null };
    const host = createKitHost({
      connector: {
        connect: async (options) => {
          connects += 1;
          expect(options.interactive).toBe(false);
          return connection(app);
        },
      },
      preferences: {
        read: async () => preferences,
        write: async (next) => {
          preferences = next;
        },
      },
      sdk: { knowledgeContext },
    });
    await host.start();
    await settle();
    const handle = host.chat(plain, () => undefined);
    await settle();
    app.streams[0]?.fail(Object.assign(new Error('gone'), { code: 'daemon_not_running' }));
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'provider-unavailable' } });
    await settle();
    expect(connects).toBe(2);
    expect((await host.status()).kind).toBe('ready');
  });
});

describe('kit host tool turns: what DocBlocks pinned', () => {
  const turn = {
    instructions: 'Help.',
    history: [],
    input: 'Go',
    tools: [{ name: 'slow_tool', description: 'Takes a while.', parameters: { type: 'object' } }],
  };
  const context = (signal: AbortSignal) => ({
    callId: 'c',
    signal,
    ordinal: 1,
    budgetChars: 1_000,
    contextWindow: 8_192,
  });

  it('does not count a running tool against the model’s stall limit', async () => {
    const app = new FakeApp();
    app.turnImpl = async (input, options) => {
      options.onEvent({ type: 'delta', content: 'Working' });
      await input.tools[0]?.handler({}, context(options.signal));
      return { text: 'Done', finishReason: 'stop', usage: null, transcript: [], complete: true };
    };
    const host = await readyHost(app, { streamIdleTimeoutMs: 30, firstTextTimeoutMs: 30 });
    const handle = host.runTurn(turn, {
      onEvent: () => undefined,
      onToolCall: async () => {
        await wait(120);
        return { text: 'ok' };
      },
    });
    expect(await handle.done).toMatchObject({ ok: true, value: { text: 'Done' } });
  });

  it('times out a model that goes quiet, keeping what the turn had done', async () => {
    const app = new FakeApp();
    app.turnImpl = (_input, options) =>
      new Promise((_resolve, reject) => {
        options.onEvent({ type: 'delta', content: 'Started' });
        options.signal.addEventListener('abort', () =>
          reject(
            Object.assign(new Error('stopped'), { transcript: [{ role: 'user', content: 'Go' }] }),
          ),
        );
      });
    const host = await readyHost(app, { streamIdleTimeoutMs: 30, firstTextTimeoutMs: 30 });
    const events: AiTurnEvent[] = [];
    const result = await host.runTurn(turn, {
      onEvent: (event) => events.push(event),
      onToolCall: async () => ({ text: '' }),
    }).done;
    expect(result).toMatchObject({ ok: false, error: { code: 'timeout' } });
    expect(events.at(-1)).toMatchObject({
      kind: 'error',
      append: [{ role: 'user', content: 'Go' }],
    });
  });

  it('reports a failed turn with its code and the transcript it had reached', async () => {
    const app = new FakeApp();
    app.turnImpl = async () => {
      throw Object.assign(new Error('engine said no'), {
        code: 'context_length_exceeded',
        transcript: [{ role: 'user', content: 'Go' }],
      });
    };
    const host = await readyHost(app);
    const events: AiTurnEvent[] = [];
    const result = await host.runTurn(turn, {
      onEvent: (event) => events.push(event),
      onToolCall: async () => ({ text: '' }),
    }).done;
    expect(result).toMatchObject({ ok: false, error: { code: 'budget-exceeded' } });
    expect(events.at(-1)).toMatchObject({
      kind: 'error',
      append: [{ role: 'user', content: 'Go' }],
    });
  });

  it('shares the request budget with chats', async () => {
    const app = new ControlledApp();
    const host = await readyHost(app, { maxConcurrentChats: 1 });
    const chat = host.chat(plain, () => undefined);
    const result = await host.runTurn(turn, {
      onEvent: () => undefined,
      onToolCall: async () => ({ text: '' }),
    }).done;
    expect(result).toMatchObject({ ok: false, error: { code: 'budget-exceeded' } });
    chat.cancel();
    await chat.done;
  });
});
