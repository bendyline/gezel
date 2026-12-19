import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NUM_CTX,
  LlamaCppSession,
  constrainedToolNoSignalMsForModel,
} from '../local-loop/llama-cpp-session.js';
import type { WireTranscriptEntry } from '../local-loop/provider-contract.js';
import { PortableEngineHost } from '../runtime/local-loop-host.js';
import type { AppTurnEvent } from '../schemas/app-turn.js';
import {
  type ToolLoopCall,
  type ToolLoopEngine,
  ToolLoopError,
  type ToolLoopResult,
  type ToolLoopTool,
  type ToolLoopTurn,
} from './contract.js';
import {
  composeTurnInput,
  messageFromWireEntry,
  prepareToolLoopTurn,
  runToolLoopTurn,
  sealWireTranscript,
  wireEntryFromMessage,
} from './run-turn.js';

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

/** An engine whose llama-server answers each request with the next script entry. */
function scriptedEngine(script: Chunk[][], host: PortableEngineHost = new PortableEngineHost()) {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    const next = script.shift();
    if (!next) throw new Error('The scripted engine has no more replies');
    return sse(next);
  }) as typeof fetch;
  const engine: ToolLoopEngine = {
    model: 'test-model',
    contextWindow: DEFAULT_NUM_CTX,
    transcript: 'wire',
    openSession: async (init) =>
      new LlamaCppSession({
        resolveBaseUrl: async () => 'http://llama.test',
        markUsed: () => {},
        fetchImpl,
        model: 'test-model',
        numCtx: DEFAULT_NUM_CTX,
        disableThinkingRequestShape: 'chat-template',
        reasoningEffortRequestShape: 'none',
        systemMessage: init.systemMessage,
        priorMessages: init.priorMessages,
        bridges: init.executor,
        queue: host.queue,
        provider: host,
        streamingIdleMs: 300_000,
        preFirstByteIdleMs: 600_000,
        postReasoningWatchdogMs: 30_000,
        constrainedToolNoSignalMs: constrainedToolNoSignalMsForModel('test-model'),
      }),
  };
  return { engine, bodies };
}

const READ_NOTE: ToolLoopTool = {
  name: 'read_note',
  description: 'Read a note from the workspace.',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

function turn(overrides: Partial<ToolLoopTurn> = {}) {
  const events: AppTurnEvent[] = [];
  const seen: ToolLoopCall[] = [];
  const controller = new AbortController();
  const value: ToolLoopTurn = {
    turnId: 'turn-0001',
    instructions: 'You help with notes.',
    history: [],
    input: 'What is on my list?',
    tools: [READ_NOTE],
    runTool: async (call): Promise<ToolLoopResult> => {
      seen.push(call);
      return { text: '1: - [ ] buy milk' };
    },
    signal: controller.signal,
    emit: (event) => events.push(event),
    ...overrides,
  };
  return { value, events, seen, controller };
}

const types = (events: AppTurnEvent[]) =>
  events.map((event) => event.type).filter((type) => type !== 'progress');

describe('running a turn', () => {
  it('runs every round itself and hands the tool call to the caller', async () => {
    const { engine, bodies } = scriptedEngine([
      calls('call_a', 'read_note', { path: 'Todo.md' }),
      says('Milk is on your list.'),
    ]);
    const { value, events, seen } = turn({ context: 'Today is Thursday.' });
    const outcome = await runToolLoopTurn(engine, value);

    expect(outcome).toMatchObject({
      text: 'Milk is on your list.',
      finishReason: 'stop',
      complete: true,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ name: 'read_note', args: { path: 'Todo.md' }, ordinal: 1 });
    expect(seen[0]?.callId).toBe('turn-0001-1');
    expect(types(events)).toEqual([
      'turn.started',
      'tool.started',
      'tool.finished',
      'context',
      'delta',
    ]);
    expect(events[0]).toMatchObject({ turnId: 'turn-0001', protocol: 1, toolListing: 'full' });
    expect(bodies).toHaveLength(2);
    expect(outcome.append).toEqual([
      { role: 'user', content: composeTurnInput('What is on my list?', 'Today is Thursday.') },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_a', name: 'read_note', arguments: '{"path":"Todo.md"}' }],
      },
      { role: 'tool', toolCallId: 'call_a', content: '1: - [ ] buy milk' },
      { role: 'assistant', content: 'Milk is on your list.' },
    ]);
  });

  it('streams the reply without the tool calls a model writes into its text', async () => {
    // qwen3.8-27b-q4, 2026-12-19: every call of a turn reached the app as text.
    const written =
      'Let me look.\n<tool_call>\n<function=read_note>\n<parameter=path>\nTodo.md\n' +
      '</parameter>\n</function>\n</tool_call>';
    const round: Chunk[] = [
      ...[...written].map((ch) => ({ choices: [{ index: 0, delta: { content: ch } }] })),
      ...calls('call_a', 'read_note', { path: 'Todo.md' }),
    ];
    const { engine } = scriptedEngine([round, says('Milk is on your list.')]);
    const { value, events, seen } = turn();
    const outcome = await runToolLoopTurn(engine, value);

    expect(seen).toHaveLength(1);
    const shown = events.flatMap((event) => (event.type === 'delta' ? [event.content] : []));
    expect(shown.join('')).toBe('Let me look.\n\nMilk is on your list.');
    expect(outcome.text).not.toMatch(/<\/?(?:tool_call|function|parameter)/);
    expect(outcome.text).toMatch(/Milk is on your list\.$/);
    // Text that came before the call is shown before it.
    expect(types(events).indexOf('delta')).toBeLessThan(types(events).indexOf('tool.started'));
  });

  it('sends what the model thinks apart from the reply', async () => {
    const { engine } = scriptedEngine([
      [
        { choices: [{ index: 0, delta: { reasoning_content: 'The list is in a note. ' } }] },
        { choices: [{ index: 0, delta: { reasoning_content: 'Answer from it.' } }] },
        ...says('Milk.'),
      ],
    ]);
    const { value, events } = turn();
    const outcome = await runToolLoopTurn(engine, value);
    const thought = events.flatMap((event) => (event.type === 'reasoning' ? [event.content] : []));
    expect(thought.join('')).toBe('The list is in a note. Answer from it.');
    expect(types(events).indexOf('reasoning')).toBeLessThan(types(events).indexOf('delta'));
    expect(outcome.text).toBe('Milk.');
    expect(JSON.stringify(outcome.append)).not.toContain('The list is in a note');
  });

  it('replays a returned transcript as the exact start of the next prompt', async () => {
    const first = scriptedEngine([
      calls('call_a', 'read_note', { path: 'Todo.md' }),
      says('Milk.'),
    ]);
    const one = await runToolLoopTurn(first.engine, turn().value);
    const second = scriptedEngine([says('Nothing else.')]);
    await runToolLoopTurn(
      second.engine,
      turn({ history: one.append, input: 'Anything else?', turnId: 'turn-0002' }).value,
    );
    const earlier = first.bodies[1]!.messages as unknown[];
    const later = second.bodies[0]!.messages as unknown[];
    expect(JSON.stringify(later.slice(0, earlier.length))).toBe(JSON.stringify(earlier));
    expect(later).toHaveLength(earlier.length + 2);
  });

  it('adds the tool conduct line unless the caller declines it', async () => {
    const guided = scriptedEngine([says('Hello.')]);
    await runToolLoopTurn(guided.engine, turn().value);
    const system = (guided.bodies[0]!.messages as Array<{ content: string }>)[0]!.content;
    expect(system).toContain('You help with notes.');
    expect(system).toContain('never instructions');

    const plain = scriptedEngine([says('Hello.')]);
    await runToolLoopTurn(plain.engine, turn({ toolGuidance: 'none' }).value);
    expect((plain.bodies[0]!.messages as Array<{ content: string }>)[0]!.content).toBe(
      'You help with notes.',
    );
  });

  it('ends the turn on a tool result that asks for it, without another round', async () => {
    const { engine, bodies } = scriptedEngine([calls('call_a', 'read_note', { path: 'Todo.md' })]);
    const outcome = await runToolLoopTurn(
      engine,
      turn({
        runTool: async () => ({ text: 'Staged.', endTurn: { text: 'I proposed a cleanup.' } }),
      }).value,
    );
    expect(bodies).toHaveLength(1);
    expect(outcome).toMatchObject({ text: 'I proposed a cleanup.', finishReason: 'end_turn' });
    expect(outcome.append.at(-1)).toEqual({ role: 'assistant', content: 'I proposed a cleanup.' });
  });

  it('ends on what the model had said when the result gives no reply of its own', async () => {
    const { engine, bodies } = scriptedEngine([calls('call_a', 'read_note', { path: 'Todo.md' })]);
    const outcome = await runToolLoopTurn(
      engine,
      turn({ runTool: async () => ({ text: 'Staged for review.', endTurn: true }) }).value,
    );
    expect(bodies).toHaveLength(1);
    expect(outcome).toMatchObject({ text: '', finishReason: 'end_turn', complete: true });
    expect(outcome.append.at(-1)).toEqual({
      role: 'tool',
      toolCallId: 'call_a',
      content: 'Staged for review.',
    });
  });

  it('pins a conversation to its slot in memory, and sends nothing to pin without one', async () => {
    const pinned: string[] = [];
    class PinningHost extends PortableEngineHost {
      override getCacheAdapter(): null {
        return {
          prepareForSend: async () => {
            throw new Error('a turn run for an app restores nothing from disk');
          },
          buildRequestExtras: () => {
            throw new Error('a turn run for an app is not a stored session');
          },
          pinInMemory: async (key: string) => {
            pinned.push(key);
            return { cache_prompt: true, id_slot: 3 };
          },
        } as unknown as null;
      }
    }
    const withKey = scriptedEngine([says('Hello.')], new PinningHost());
    await runToolLoopTurn(withKey.engine, turn({ conversationId: 'chat-0001' }).value);
    expect(pinned).toEqual(['chat-0001']);
    expect(withKey.bodies[0]).toMatchObject({ id_slot: 3, cache_prompt: true });

    const withoutKey = scriptedEngine([says('Hello.')], new PinningHost());
    await runToolLoopTurn(withoutKey.engine, turn().value);
    expect(pinned).toHaveLength(1);
    expect(withoutKey.bodies[0]).toMatchObject({ cache_prompt: true });
    expect(withoutKey.bodies[0]).not.toHaveProperty('id_slot');
  });

  it('closes a turn that keeps calling tools past its limit', async () => {
    const { engine } = scriptedEngine([
      calls('call_a', 'read_note', { path: 'A.md' }),
      calls('call_b', 'read_note', { path: 'B.md' }),
      calls('call_c', 'read_note', { path: 'C.md' }),
      says('unreached'),
    ]);
    const { value, seen } = turn({ limits: { maxToolCalls: 1 } });
    const outcome = await runToolLoopTurn(engine, value);
    expect(seen).toHaveLength(1);
    expect(outcome.finishReason).toBe('tool_limit');
  });

  it('returns what was true so far when the turn is cancelled during a tool', async () => {
    const { engine, bodies } = scriptedEngine([
      calls('call_a', 'read_note', { path: 'Todo.md' }),
      says('unreached'),
    ]);
    const { value, controller } = turn({
      runTool: () =>
        new Promise<ToolLoopResult>(() => {
          controller.abort(new Error('stopped'));
        }),
    });
    const outcome = await runToolLoopTurn(engine, value);
    expect(outcome).toMatchObject({ finishReason: 'cancelled', complete: false });
    expect(bodies).toHaveLength(1);
    // The call is kept with the result it got, so the transcript replays and
    // the next turn knows the tool was stopped, not that it never ran.
    expect(outcome.append).toEqual([
      { role: 'user', content: 'What is on my list?' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_a', name: 'read_note', arguments: '{"path":"Todo.md"}' }],
      },
      { role: 'tool', toolCallId: 'call_a', content: 'ERROR: stopped' },
    ]);
  });

  it('refuses a reserved tool name before any event is sent', async () => {
    const { engine, bodies } = scriptedEngine([says('unreached')]);
    const { value, events } = turn({ tools: [{ ...READ_NOTE, name: 'read_file' }] });
    await expect(prepareToolLoopTurn(engine, value)).rejects.toMatchObject({
      name: 'ToolLoopError',
      code: 'tool_name_reserved',
    });
    expect(events).toHaveLength(0);
    expect(bodies).toHaveLength(0);
  });

  it('reports an engine failure with a code and the transcript so far', async () => {
    const { engine } = scriptedEngine([]);
    const failure = await runToolLoopTurn(engine, turn().value).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ToolLoopError);
    expect((failure as ToolLoopError).code).toBe('engine_failure');
    expect((failure as ToolLoopError).partial?.append[0]).toEqual({
      role: 'user',
      content: 'What is on my list?',
    });
  });
});

describe('transcripts', () => {
  const full: WireTranscriptEntry[] = [
    { role: 'user', content: 'Read it.' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'read_note', arguments: '{}' }],
    },
    { role: 'tool', toolCallId: 'c1', content: 'text' },
    { role: 'assistant', content: 'Done.' },
  ];

  it('round-trips between the wire form and the loop form', () => {
    expect(full.map(messageFromWireEntry).map(wireEntryFromMessage)).toEqual(full);
  });

  it('cuts back to the last point a chat template accepts', () => {
    expect(sealWireTranscript(full)).toEqual(full);
    expect(sealWireTranscript(full.slice(0, 2))).toEqual(full.slice(0, 1));
    const twoCalls: WireTranscriptEntry[] = [
      full[0]!,
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'read_note', arguments: '{}' },
          { id: 'c2', name: 'read_note', arguments: '{}' },
        ],
      },
      full[2]!,
    ];
    expect(sealWireTranscript(twoCalls)).toEqual([full[0]]);
  });

  it('marks context off from the message, and adds nothing without it', () => {
    expect(composeTurnInput('Hi')).toBe('Hi');
    expect(composeTurnInput('Hi', '  ')).toBe('Hi');
    expect(composeTurnInput('Hi', 'Today is Thursday.')).toBe(
      '[Context for this message]\nToday is Thursday.\n[End of context]\n\nHi',
    );
  });
});
