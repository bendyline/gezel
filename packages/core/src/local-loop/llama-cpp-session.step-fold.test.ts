import { describe, expect, it } from 'vitest';
import { FOLDED_TURN_STEPS_NOTICE } from '../context-notices.js';
import { ExternalLlamaServer } from './test-utils/external-llama-server.js';

/**
 * A long turn of short steps: in-turn condensation shortens only results of
 * 400 characters or more, so it cannot help here, and with no earlier turns
 * the earlier-turn fold cannot either. The step fold is what keeps the turn
 * alive (Terminal-Bench winning-avg-corewars, 2026-12-08).
 */

interface WireMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

function sseResponse(events: Array<unknown>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const ev of events) {
        const payload = ev === '[DONE]' ? '[DONE]' : JSON.stringify(ev);
        ctrl.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      ctrl.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function commandCall(index: number): Response {
  return sseResponse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call-${index}`,
                type: 'function',
                function: {
                  name: 'run_command',
                  arguments: JSON.stringify({
                    command: `./build.sh --target t${index} ${'--flag '.repeat(45)}`,
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ index: 0, finish_reason: 'tool_calls' }] },
    '[DONE]',
  ]);
}

function reply(text: string): Response {
  return sseResponse([
    { choices: [{ index: 0, delta: { content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ]);
}

function overflow(promptTokens: number, nCtx: number): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 400,
        type: 'exceed_context_size_error',
        message: `request (${promptTokens} tokens) exceeds the available context size (${nCtx} tokens)`,
        n_prompt_tokens: promptTokens,
        n_ctx: nCtx,
      },
    }),
    { status: 400, statusText: 'Bad Request', headers: { 'Content-Type': 'application/json' } },
  );
}

const bridges = {
  isEmpty: () => false,
  getOpenAITools: () => [
    {
      type: 'function' as const,
      name: 'run_command',
      description: 'Run a shell command.',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
      },
    },
  ],
  hasTool: (name: string) => name === 'run_command',
  callTool: async (_name: string, args: Record<string, unknown>) =>
    `✓ $ ${String(args.command).slice(0, 40)} completed (exit 0)\nstdout:\n${'#'.repeat(300)}`,
  stop: async () => {},
};

/** Every tool result answers a call an earlier assistant message in the request made. */
function expectPairedToolResults(messages: WireMessage[]): void {
  const calls = new Set<string>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) calls.add(call.id);
    if (message.role === 'tool') expect(calls.has(message.tool_call_id!)).toBe(true);
  }
}

describe('LlamaCppSession folds a long turn’s older steps', () => {
  it('folds them when the engine refuses the prompt, and the turn goes on', async () => {
    const bodies: Array<{ messages: WireMessage[] }> = [];
    let calls = 0;
    const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      calls++;
      if (calls <= 9) return commandCall(calls);
      if (calls === 10) return overflow(4_100, 4_000);
      return reply('All targets built.');
    }) as typeof fetch;
    const provider = new ExternalLlamaServer({
      baseUrl: 'http://llama.test',
      numCtx: 4_000,
      fetchImpl,
    });
    const session = await provider.createSession({ systemMessage: 'sys', bridges });
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));

    await expect(session.sendAndWait('Build every target.')).resolves.toBe('All targets built.');

    expect(calls).toBe(11);
    const retried = bodies[10]!.messages;
    const request = retried.find((message) => message.role === 'user')!;
    expect(request.content).toMatch(
      /^Build every target\.\n\n\[Gezel removed your first \d+ steps/,
    );
    expect(request.content).toContain('--target t1 ');
    // The newest steps are still there whole, with their results.
    expect(JSON.stringify(retried)).toContain('call-9');
    expect(retried.filter((message) => message.role === 'assistant').length).toBeLessThan(9);
    expectPairedToolResults(retried);
    expect(warnings.filter((warning) => warning === FOLDED_TURN_STEPS_NOTICE)).toHaveLength(1);
  });

  it('folds before the engine has to refuse, and a later fold rewrites the one note', async () => {
    const bodies: Array<{ messages: WireMessage[] }> = [];
    let calls = 0;
    const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      calls++;
      return calls <= 40 ? commandCall(calls) : reply('Done.');
    }) as typeof fetch;
    const provider = new ExternalLlamaServer({
      baseUrl: 'http://llama.test',
      numCtx: 4_000,
      fetchImpl,
    });
    const session = await provider.createSession({ systemMessage: 'sys', bridges });
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));

    await expect(session.sendAndWait('Build every target.')).resolves.toBe('Done.');

    const last = bodies.at(-1)!.messages;
    const request = last.find((message) => message.role === 'user')!;
    expect(request.content!.match(/\[Gezel removed your first/g)).toHaveLength(1);
    const folded = Number(request.content!.match(/first (\d+) steps/)![1]);
    // More than one fold's worth: the second fold carried the first one's record.
    expect(folded).toBeGreaterThan(20);
    expect(request.content).toContain('--target t1 ');
    expectPairedToolResults(last);
    expect(warnings.filter((warning) => warning === FOLDED_TURN_STEPS_NOTICE)).toHaveLength(1);
    // The prompt never grew past the window on the way.
    for (const body of bodies) {
      const chars = JSON.stringify(body.messages).length;
      expect(chars / 4).toBeLessThan(4_000);
    }
  });
});
