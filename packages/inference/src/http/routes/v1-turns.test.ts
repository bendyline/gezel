import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppTurnEvent } from '@bendyline/gezel/app-models';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RunningInferenceService, startService } from '../../inference-service.js';
import { LlamaCppProvider } from '../../providers/llama-cpp/provider.js';
import type { LLMProvider } from '../../providers/types.js';

vi.mock('../../memory/embeddings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../memory/embeddings.js')>()),
  embedBatch: async (texts: string[]) => texts.map((text) => [text.length, 1]),
}));

type Chunk = Record<string, unknown> | '[DONE]';

function sse(events: Chunk[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          const payload = event === '[DONE]' ? '[DONE]' : JSON.stringify(event);
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const says = (content: string): Chunk[] => [
  { choices: [{ index: 0, delta: { content } }] },
  { choices: [{ index: 0, finish_reason: 'stop' }] },
  '[DONE]',
];

const calls = (id: string, name: string, args: Record<string, unknown>): Chunk[] => [
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
  },
  { choices: [{ index: 0, finish_reason: 'tool_calls' }] },
  '[DONE]',
];

let running: RunningInferenceService | undefined;
let home: string | undefined;

afterEach(async () => {
  await running?.stop();
  running = undefined;
  if (home) await rm(home, { recursive: true, force: true });
});

/** A host whose llama.cpp engine answers each request with the next script entry. */
async function start(script: Chunk[][], provider?: LLMProvider) {
  const bodies: Array<Record<string, unknown>> = [];
  const engine =
    provider ??
    new LlamaCppProvider({
      baseUrl: 'http://llama.test',
      defaultModel: 'fixture',
      fetchImpl: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        const next = script.shift();
        if (!next) throw new Error('The scripted engine has no more replies');
        return sse(next);
      }) as typeof fetch,
    });
  home = await mkdtemp(join(tmpdir(), 'gezel-turns-'));
  running = await startService({ home, providers: new Map([['llama-cpp', engine]]) });
  return { bodies };
}

function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  return running!.fetch(`http://gezel.local${path}`, {
    method: init.method ?? 'POST',
    headers: {
      Authorization: `Bearer ${running!.clientToken}`,
      'Content-Type': 'application/json',
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

const READ_NOTE = {
  name: 'read_note',
  description: 'Read a note from the workspace.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

const turn = (extra: Record<string, unknown> = {}) => ({
  model: 'llama-cpp:fixture',
  instructions: 'You help with notes.',
  input: 'What is on my list?',
  tools: [READ_NOTE],
  ...extra,
});

/** The turn's events as they arrive; `onEvent` may answer a tool call. */
async function readEvents(
  response: Response,
  onEvent: (event: AppTurnEvent) => void | Promise<void> = () => undefined,
): Promise<AppTurnEvent[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: AppTurnEvent[] = [];
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return events;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('');
      if (!data) continue;
      const event = JSON.parse(data) as AppTurnEvent;
      events.push(event);
      await onEvent(event);
    }
  }
}

const kinds = (events: AppTurnEvent[]) =>
  events.map((event) => event.type).filter((type) => type !== 'progress');

describe('POST /v1/turns', () => {
  it('runs the loop and waits for the caller to answer each tool call', async () => {
    const { bodies } = await start([
      calls('call_a', 'read_note', { path: 'Todo.md' }),
      says('Milk is on your list.'),
    ]);
    const response = await call('/v1/turns', { body: turn({ context: 'Today is Thursday.' }) });
    expect(response.status).toBe(200);
    let turnId = '';
    const events = await readEvents(response, async (event) => {
      if (event.type === 'turn.started') turnId = event.turnId;
      if (event.type !== 'tool.started') return;
      expect(event).toMatchObject({
        name: 'read_note',
        arguments: { path: 'Todo.md' },
        ordinal: 1,
      });
      const answered = await call(`/v1/turns/${turnId}/tool-results`, {
        body: { callId: event.callId, ok: true, content: '1: - [ ] buy milk' },
      });
      expect(answered.status).toBe(204);
    });

    expect(kinds(events)).toEqual([
      'turn.started',
      'tool.started',
      'tool.finished',
      'context',
      'delta',
      'done',
    ]);
    const done = events.at(-1);
    expect(done).toMatchObject({
      type: 'done',
      finishReason: 'stop',
      text: 'Milk is on your list.',
    });
    if (done?.type !== 'done') throw new Error('no done event');
    expect(done.transcript.complete).toBe(true);
    expect(done.transcript.append.map((entry) => entry.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(done.transcript.append[0]?.content).toContain('Today is Thursday.');
    expect(bodies).toHaveLength(2);
    // The caller's tool reached the model through the engine's own tool surface.
    expect(JSON.stringify(bodies[0]?.tools)).toContain('read_note');
  });

  it('accepts the returned transcript as the next turn and replays it exactly', async () => {
    const first = await start([calls('call_a', 'read_note', { path: 'Todo.md' }), says('Milk.')]);
    let turnId = '';
    const events = await readEvents(await call('/v1/turns', { body: turn() }), async (event) => {
      if (event.type === 'turn.started') turnId = event.turnId;
      if (event.type === 'tool.started') {
        await call(`/v1/turns/${turnId}/tool-results`, {
          body: { callId: event.callId, ok: true, content: '1: - [ ] milk' },
        });
      }
    });
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('no done event');
    const earlier = first.bodies[1]!.messages as unknown[];
    await running!.stop();
    running = undefined;

    const second = await start([says('Nothing else.')]);
    const next = await readEvents(
      await call('/v1/turns', {
        body: turn({ messages: done.transcript.append, input: 'Anything else?' }),
      }),
    );
    expect(next.at(-1)).toMatchObject({ type: 'done', text: 'Nothing else.' });
    const later = second.bodies[0]!.messages as unknown[];
    expect(JSON.stringify(later.slice(0, earlier.length))).toBe(JSON.stringify(earlier));
  });

  it('refuses a reserved tool name with a plain error, before any stream', async () => {
    await start([says('unreached')]);
    const response = await call('/v1/turns', {
      body: turn({ tools: [{ ...READ_NOTE, name: 'read_file' }] }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toMatchObject({ error: { code: 'tool_name_reserved' } });
  });

  it('refuses a request it does not understand, and a model it cannot name', async () => {
    await start([]);
    const typo = await call('/v1/turns', { body: turn({ maxTokens: 5 }) });
    expect(typo.status).toBe(400);
    expect(await typo.json()).toMatchObject({ error: { code: 'invalid_request' } });
    const unknown = await call('/v1/turns', { body: turn({ model: 'gpt-4o' }) });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: 'model_not_found' } });
  });

  it('refuses an engine that would answer as if the turn had no tools', async () => {
    const plain: LLMProvider = {
      name: 'llama-cpp',
      supportsPriorMessages: true,
      initialize: async () => {},
      shutdown: async () => {},
      listModels: async () => [{ id: 'fixture', name: 'Fixture' }],
      createSession: async () => {
        throw new Error('a session must not be opened');
      },
    };
    await start([], plain);
    const response = await call('/v1/turns', { body: turn() });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'tool_loop_not_supported' } });
  });

  it('tells the model when a result was too large, instead of leaving the turn waiting', async () => {
    await start([calls('call_a', 'read_note', { path: 'Huge.md' }), says('That note is too big.')]);
    let turnId = '';
    const events = await readEvents(await call('/v1/turns', { body: turn() }), async (event) => {
      if (event.type === 'turn.started') turnId = event.turnId;
      if (event.type !== 'tool.started') return;
      const answered = await call(`/v1/turns/${turnId}/tool-results`, {
        body: { callId: event.callId, ok: true, content: 'x'.repeat(80_001) },
      });
      expect(answered.status).toBe(413);
      expect(await answered.json()).toMatchObject({ error: { code: 'result_too_large' } });
    });
    expect(events.find((event) => event.type === 'tool.finished')).toMatchObject({ isError: true });
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'That note is too big.' });
  });

  it('answers 404 for a result nobody is waiting for', async () => {
    await start([says('Hello.')]);
    const stray = await call('/v1/turns/00000000-0000-4000-8000-000000000000/tool-results', {
      body: { callId: 'nope', ok: true, content: 'x' },
    });
    expect(stray.status).toBe(404);
    expect(await stray.json()).toMatchObject({ error: { code: 'turn_not_found' } });
  });

  it('stops on request and still ends the stream with what the turn had done', async () => {
    await start([calls('call_a', 'read_note', { path: 'Todo.md' }), says('unreached')]);
    let turnId = '';
    const events = await readEvents(await call('/v1/turns', { body: turn() }), async (event) => {
      if (event.type === 'turn.started') turnId = event.turnId;
      if (event.type !== 'tool.started') return;
      const stopped = await call(`/v1/turns/${turnId}`, { method: 'DELETE' });
      expect(stopped.status).toBe(202);
    });
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', finishReason: 'cancelled' });
    if (done?.type !== 'done') throw new Error('no done event');
    expect(done.transcript.complete).toBe(false);
    expect(done.transcript.append[0]).toMatchObject({ role: 'user' });
  });

  it('runs one turn at a time for a conversation', async () => {
    await start([calls('call_a', 'read_note', { path: 'Todo.md' }), says('Done.')]);
    const body = turn({ conversationId: 'chat-0001-abcd' });
    let turnId = '';
    const events = await readEvents(await call('/v1/turns', { body }), async (event) => {
      if (event.type === 'turn.started') turnId = event.turnId;
      if (event.type !== 'tool.started') return;
      const second = await call('/v1/turns', { body });
      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({ error: { code: 'turn_busy' } });
      await call(`/v1/turns/${turnId}/tool-results`, {
        body: { callId: event.callId, ok: true, content: 'ok' },
      });
    });
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Done.' });
    // Released when the turn ended.
    await running!.stop();
    running = undefined;
    await start([says('Again.')]);
    expect((await call('/v1/turns', { body })).status).toBe(200);
  });
});

describe('discovering turns', () => {
  it('lists the feature in health and says which models can run a turn', async () => {
    await start([]);
    const health = (await (await call('/api/health', { method: 'GET' })).json()) as {
      features?: string[];
    };
    expect(health.features).toContain('turns.v1');
    const models = (await (await call('/v1/models', { method: 'GET' })).json()) as {
      data: Array<{ id: string; tool_loop?: { supported: boolean; transcript: string } }>;
    };
    expect(models.data.find((model) => model.id === 'llama-cpp:fixture')?.tool_loop).toMatchObject({
      supported: true,
      transcript: 'wire',
    });
  });
});
