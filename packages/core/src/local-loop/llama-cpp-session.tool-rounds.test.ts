import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_TURN_LIMITS } from './local-turn-policy.js';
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

/** A server that asks for one more `lookup` until `rounds` requests, then answers. */
function serverThatCallsTools(rounds: number): { requests: () => number } {
  let requests = 0;
  globalThis.fetch = (async () => {
    requests += 1;
    if (requests > rounds) {
      return sse([{ choices: [{ index: 0, delta: { content: 'done' } }] }, '[DONE]']);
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
                  id: `call_${requests}`,
                  type: 'function',
                  function: { name: 'lookup', arguments: JSON.stringify({ step: requests }) },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ index: 0, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ]);
  }) as typeof fetch;
  return { requests: () => requests };
}

async function sessionWithLookup() {
  const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test' });
  const session = await provider.createSession({ systemMessage: 'sys', model: 'qwen' });
  const internal = session as unknown as { deps: { bridges: unknown } };
  internal.deps.bridges = {
    isEmpty: () => false,
    getOpenAITools: () => [
      {
        name: 'lookup',
        description: 'Look something up.',
        parameters: { type: 'object', properties: { step: { type: 'number' } } },
      },
    ],
    hasTool: (name: string) => name === 'lookup',
    callTool: async (_name: string, args: Record<string, unknown>) => `found ${String(args.step)}`,
  };
  return session;
}

describe('tool rounds per turn', () => {
  it('stops a turn at the rounds it was given', async () => {
    const server = serverThatCallsTools(10);
    const session = await sessionWithLookup();
    await expect(session.sendAndWait('look it up', { maxToolRounds: 3 })).rejects.toThrow(
      /too many tool-call loops \(>3\)/,
    );
    expect(server.requests()).toBe(3);
  });

  it('runs past the ordinary cap when an unattended turn allows it', async () => {
    const rounds = LOCAL_TURN_LIMITS.iterations + 4;
    const server = serverThatCallsTools(rounds);
    const session = await sessionWithLookup();
    await expect(session.sendAndWait('look it up', { maxToolRounds: rounds + 1 })).resolves.toBe(
      'done',
    );
    expect(server.requests()).toBe(rounds + 1);
  });
});
