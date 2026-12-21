import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedModelProfile } from '../../model-profile/types.js';
import type { LLMSession } from '../types.js';
import { MlxProvider } from './provider.js';
import { describeMissingRequiredToolArgs } from './tool-call-protocol.js';

const profile = {
  catalogId: 'qwen-test',
  tier: 'medium',
  style: { family: 'qwen', reasoningFormat: 'think', toolCallFormat: 'function-call' },
  behaviors: [{ id: 'tools.mlx-grammar', config: undefined, behavior: {} as never }],
} as ResolvedModelProfile;

const definition = {
  name: 'lookup_record',
  description: 'Look up a record',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
  },
};

function reply(delta: Record<string, unknown>): Response {
  const frame = { choices: [{ index: 0, delta, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function nativeCall(args: Record<string, unknown>): Record<string, unknown> {
  return {
    tool_calls: [
      {
        index: 0,
        id: 'lookup',
        type: 'function',
        function: { name: 'lookup_record', arguments: JSON.stringify(args) },
      },
    ],
  };
}

const sessions: LLMSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

async function exercise(first: Record<string, unknown>, firstValidatorFailure = false) {
  const bodies: Array<Record<string, unknown>> = [];
  const responses = [first, nativeCall({ query: 'invoice' }), { content: 'Found it.' }];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return reply(responses.shift() ?? { content: 'Done.' });
  });
  const provider = new MlxProvider({
    baseUrl: 'http://engine.test',
    fetchImpl: fetchImpl as typeof fetch,
  });
  const session = await provider.createSession({ systemMessage: 'system', profile });
  sessions.push(session);
  const execute = vi.fn(async (..._args: unknown[]) => 'Found invoice.');
  if (firstValidatorFailure) {
    execute.mockResolvedValueOnce(
      'ERROR: lookup_record rejected by validator. Missing required fields: scope',
    );
  }
  (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
    isEmpty: () => false,
    getOpenAITools: () => [definition],
    hasTool: (name: string) => name === definition.name,
    hasCallableRestriction: () => false,
    isRestrictedFromCalling: () => false,
    callTool: execute,
    stop: async () => {},
  };
  await session.sendAndWait('Find the invoice record.');
  // Check that a failed salvage does not disable drafting on later user turns either.
  await session.sendAndWait('Thanks.');
  const feedback = (bodies[1]?.messages as Array<{ role: string; content: string }>).find(
    (message) => message.role === 'tool',
  )?.content;
  return { bodies, execute, feedback };
}

describe('MLX required-field refusal', () => {
  it.each([
    ['prose', { content: 'lookup_record({})' }],
    ['native', nativeCall({})],
    ['Hermes envelope', { content: '<tool_call><function=lookup_record></function></tool_call>' }],
  ])(
    'refuses a %s call missing a required field and lets the model retry',
    async (_label, first) => {
      const { bodies, execute, feedback } = await exercise(first as Record<string, unknown>);
      expect(feedback).toContain('query');
      // oMLX enforces no tool grammar, so nothing grammar-shaped goes out.
      expect(bodies.every((body) => body.tool_grammar === undefined)).toBe(true);
      expect(bodies.every((body) => body.disable_speculation === undefined)).toBe(true);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]).toEqual([
        'lookup_record',
        { query: 'invoice' },
        expect.any(Object),
      ]);
    },
  );

  it('passes a stricter MCP schema refusal back to the model', async () => {
    const { execute, feedback } = await exercise(
      { content: 'lookup_record({"query":"invoice"})' },
      true,
    );
    expect(feedback).toContain('Missing required fields: scope');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('says what the refused call carried, and where a nested field went', async () => {
    const { execute, feedback } = await exercise({
      content: 'lookup_record({"filter":{"query":"invoice"}})',
    });
    expect(feedback).toContain('missing required fields: query');
    expect(feedback).toContain("This call's top-level arguments were: filter.");
    expect(feedback).toContain(
      '`query` is inside `filter`; it belongs at the top level, beside it.',
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('words the refusal the way Gemma 4 26B needed it (Qualla media review)', () => {
    expect(
      describeMissingRequiredToolArgs('write_artifact', ['path'], {
        jsonContent: { binding: 'b', path: 'out.json', units: [] },
      }),
    ).toBe(
      'ERROR: write_artifact was not executed because its arguments are missing required fields: path. ' +
        "This call's top-level arguments were: jsonContent. " +
        '`path` is inside `jsonContent`; it belongs at the top level, beside it. ' +
        'Retry the call with all declared required fields.',
    );
    expect(describeMissingRequiredToolArgs('read_artifact', ['path'], {})).toContain(
      'top-level arguments were: none.',
    );
  });
});
