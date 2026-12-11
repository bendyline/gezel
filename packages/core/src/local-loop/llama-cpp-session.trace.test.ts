import { afterEach, describe, expect, it } from 'vitest';
import { buildAtifTrajectory } from '../trajectory/atif.js';
import type { TurnTraceEvent } from './provider-contract.js';
import { ExternalLlamaServer } from './test-utils/external-llama-server.js';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const ev of events) {
        ctrl.enqueue(encoder.encode(`data: ${ev === '[DONE]' ? ev : JSON.stringify(ev)}\n\n`));
      }
      ctrl.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** One `lookup` call, then the answer, each request reporting its tokens. */
function serverThatLooksUpOnce(): void {
  let requests = 0;
  globalThis.fetch = (async () => {
    requests += 1;
    const usage = { prompt_tokens: 100 * requests, completion_tokens: 10 };
    if (requests > 1) {
      return sse([
        { choices: [{ index: 0, delta: { content: 'It is 42.' } }] },
        { choices: [{ index: 0, finish_reason: 'stop' }], usage },
        '[DONE]',
      ]);
    }
    return sse([
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'lookup', arguments: '{"q":"answer"}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ index: 0, finish_reason: 'tool_calls' }], usage },
      '[DONE]',
    ]);
  }) as typeof fetch;
}

async function sessionWithLookup() {
  const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test' });
  const session = await provider.createSession({ systemMessage: 'You are Ada.', model: 'qwen' });
  const internal = session as unknown as { deps: { bridges: unknown } };
  internal.deps.bridges = {
    isEmpty: () => false,
    getOpenAITools: () => [
      {
        name: 'lookup',
        description: 'Look something up.',
        parameters: { type: 'object', properties: { q: { type: 'string' } } },
      },
    ],
    hasTool: (name: string) => name === 'lookup',
    callTool: async () => 'the answer is 42',
  };
  return session;
}

describe('a traced turn', () => {
  it('reports every message and model call as the model saw them', async () => {
    serverThatLooksUpOnce();
    const session = await sessionWithLookup();
    const events: TurnTraceEvent[] = [];
    await expect(
      session.sendAndWait('What is the answer?', { trace: (event) => events.push(event) }),
    ).resolves.toBe('It is 42.');

    const shape = events.map((event) =>
      event.kind === 'message' ? `${event.kind}:${event.message.role}` : event.kind,
    );
    expect(shape).toEqual([
      'message:system',
      'message:user',
      'model_call',
      'message:assistant',
      'message:tool',
      'model_call',
      'message:assistant',
    ]);
    expect(events[0]).toMatchObject({ message: { role: 'system', content: 'You are Ada.' } });
    expect(events[3]).toMatchObject({
      message: { toolCalls: [{ id: 'call_1', name: 'lookup', arguments: '{"q":"answer"}' }] },
    });
    expect(events[4]).toMatchObject({ message: { toolCallId: 'call_1' } });
    expect(events[2]).toMatchObject({
      finishReason: 'tool_calls',
      usage: { promptTokens: 100, completionTokens: 10 },
    });

    const trajectory = buildAtifTrajectory({
      events: [...events, { kind: 'turn_end', at: Date.now(), outcome: 'done' }],
      agent: { name: 'gezel', version: '0.0.0' },
    });
    expect(trajectory.steps.map((step) => step.source)).toEqual([
      'system',
      'user',
      'agent',
      'agent',
    ]);
    expect(trajectory.final_metrics.total_prompt_tokens).toBe(300);
  });

  it('records the system prompt again only when it changes', async () => {
    serverThatLooksUpOnce();
    const session = await sessionWithLookup();
    await session.sendAndWait('What is the answer?', { trace: () => {} });
    serverThatLooksUpOnce();
    const second: TurnTraceEvent[] = [];
    await session.sendAndWait('And again?', { trace: (event) => second.push(event) });
    expect(second.some((e) => e.kind === 'message' && e.message.role === 'system')).toBe(false);
    expect(second[0]).toMatchObject({ message: { role: 'user', content: 'And again?' } });
  });

  it('traces nothing for a send that did not ask', async () => {
    serverThatLooksUpOnce();
    const session = await sessionWithLookup();
    await expect(session.sendAndWait('What is the answer?')).resolves.toBe('It is 42.');
  });
});
