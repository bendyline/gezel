import { CONDENSED_TOOL_OUTPUT_NOTICE, FOLDED_TURN_STEPS_NOTICE } from '@bendyline/gezel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LLMSession } from '../types.js';
import { MlxProvider } from './provider.js';

/**
 * A long MLX turn. This loop has no engine count to go by and no recovery from
 * a refused prompt, so it makes room before each step: long results it has
 * read are shortened, and a turn of many short steps folds its older ones
 * (Terminal-Bench winning-avg-corewars, 2026-12-08, on llama.cpp; the same
 * shape reaches MLX).
 */

const definition = {
  type: 'function' as const,
  name: 'run_command',
  description: 'Run a shell command.',
  parameters: {
    type: 'object',
    properties: { command: { type: 'string' } },
    required: ['command'],
  },
};

function frame(delta: Record<string, unknown>, finish: string): Response {
  const body = { choices: [{ index: 0, delta, finish_reason: finish }] };
  return new Response(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function commandCall(index: number): Response {
  return frame(
    {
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
    'tool_calls',
  );
}

interface WireMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{ id: string }>;
  tool_call_id?: string;
}

function fakeBridges(result: (command: string) => string) {
  return {
    isEmpty: () => false,
    getOpenAITools: () => [definition],
    hasTool: (name: string) => name === definition.name,
    hasCallableRestriction: () => false,
    isRestrictedFromCalling: () => false,
    callTool: async (_name: string, args: Record<string, unknown>) => result(String(args.command)),
    stop: async () => {},
  };
}

const sessions: LLMSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

describe('MLX long turn', () => {
  it('folds its older steps into a record on the request and keeps the window', async () => {
    const bodies: Array<{ messages: WireMessage[] }> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      calls++;
      return calls <= 40 ? commandCall(calls) : frame({ content: 'Done.' }, 'stop');
    });
    const provider = new MlxProvider({
      baseUrl: 'http://engine.test',
      numCtx: 4_000,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const session = await provider.createSession({ systemMessage: 'system' });
    sessions.push(session);
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
      isEmpty: () => false,
      getOpenAITools: () => [definition],
      hasTool: (name: string) => name === definition.name,
      hasCallableRestriction: () => false,
      isRestrictedFromCalling: () => false,
      callTool: async (_name: string, args: Record<string, unknown>) =>
        `✓ $ ${String(args.command).slice(0, 40)} completed (exit 0)\nstdout:\n${'#'.repeat(300)}`,
      stop: async () => {},
    };

    await expect(session.sendAndWait('Build every target.')).resolves.toContain('Done.');

    const last = bodies.at(-1)!.messages;
    const request = last.find((message) => message.role === 'user')!;
    expect(request.content).toMatch(
      /^Build every target\.\n\n\[Gezel removed your first \d+ steps/,
    );
    expect(request.content!.match(/\[Gezel removed your first/g)).toHaveLength(1);
    const calledIds = new Set<string>();
    for (const message of last) {
      for (const call of message.tool_calls ?? []) calledIds.add(call.id);
      if (message.role === 'tool') expect(calledIds.has(message.tool_call_id!)).toBe(true);
    }
    for (const body of bodies) {
      expect(JSON.stringify(body.messages).length / 4).toBeLessThan(4_000);
    }
    expect(warnings.filter((warning) => warning === FOLDED_TURN_STEPS_NOTICE)).toHaveLength(1);
  });

  it('shortens long results it has already read, never one it has not', async () => {
    const bodies: Array<{ messages: WireMessage[] }> = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      calls++;
      return calls <= 12 ? commandCall(calls) : frame({ content: 'Done.' }, 'stop');
    });
    const provider = new MlxProvider({
      baseUrl: 'http://engine.test',
      numCtx: 8_000,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const session = await provider.createSession({ systemMessage: 'system' });
    sessions.push(session);
    const warnings: string[] = [];
    session.onWarning?.((warning) => warnings.push(warning));
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = fakeBridges(
      (command) => `✓ $ ${command.slice(0, 40)} completed (exit 0)\nstdout:\n${'#'.repeat(2_500)}`,
    );

    await expect(session.sendAndWait('Build every target.')).resolves.toContain('Done.');

    expect(warnings).toContain(CONDENSED_TOOL_OUTPUT_NOTICE);
    const last = bodies.at(-1)!.messages;
    expect(
      last.some(
        (message) =>
          message.role === 'tool' &&
          /^\[Earlier tool response shortened/.test(message.content ?? ''),
      ),
    ).toBe(true);
    for (const body of bodies) {
      const results = body.messages.filter((message) => message.role === 'tool');
      // The newest result arrives whole: the model has not seen it yet.
      if (results.length > 0) expect(results.at(-1)!.content!.length).toBeGreaterThan(2_500);
    }
  });
});
