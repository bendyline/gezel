import type Anthropic from '@anthropic-ai/sdk';
import { isContextOverflowError } from '@bendyline/gezel';
import { ProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import { describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  AnthropicSession,
  type AnthropicSessionDeps,
  anthropicContextOverflow,
  anthropicOverflowPromptTokens,
} from './anthropic.js';
import { McpBridgePool } from './mcp-bridge-pool.js';

function textTurn(text: string, usage: Record<string, number>): unknown[] {
  return [
    { type: 'message_start', message: { usage } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ];
}

function stubAnthropic(create: (request: unknown) => Promise<AsyncIterable<unknown>>): Anthropic {
  return { messages: { create } } as unknown as Anthropic;
}

async function streamOf(events: unknown[]): Promise<AsyncIterable<unknown>> {
  return (async function* () {
    for (const event of events) yield event;
  })();
}

async function makeSession(overrides: Partial<AnthropicSessionDeps>): Promise<AnthropicSession> {
  return new AnthropicSession({
    anthropic: stubAnthropic(() => streamOf(textTurn('ok', { input_tokens: 10 }))),
    model: 'claude-test',
    systemMessage: 'You are a test assistant.',
    bridges: await McpBridgePool.fromSessionOpts({ systemMessage: '' }, '[test]'),
    priorMessages: [],
    queue: new ProviderQueue({ concurrency: 1 }),
    ...overrides,
  });
}

/** The error the SDK raises for a prompt over the model's window. */
function promptTooLong(): Error {
  const err = new Error(
    '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 215000 tokens > 200000 maximum"}}',
  );
  Object.assign(err, { status: 400, type: 'invalid_request_error' });
  return err;
}

describe('AnthropicSession — a thread that outgrew the window', () => {
  it('reports the refusal as a context overflow the manager can recover from', async () => {
    const session = await makeSession({
      anthropic: stubAnthropic(async () => {
        throw promptTooLong();
      }),
      contextWindow: 200_000,
    });

    const failure = await session.sendAndWait('carry on').catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error & { code?: string }).code).toBe('context-overflow');
    expect(isContextOverflowError(failure)).toBe(true);
    expect((failure as Error).message).toContain('215000 tokens > 200000 maximum');
  });

  it('recognizes the refusal when it arrives mid-stream', async () => {
    const session = await makeSession({
      anthropic: stubAnthropic(async () =>
        (async function* () {
          yield { type: 'message_start', message: { usage: { input_tokens: 10 } } };
          throw promptTooLong();
        })(),
      ),
      contextWindow: 200_000,
    });

    await expect(session.sendAndWait('carry on')).rejects.toMatchObject({
      code: 'context-overflow',
    });
  });

  it('leaves every other 400 exactly as the SDK raised it', () => {
    const other = Object.assign(new Error('400 messages: roles must alternate'), { status: 400 });
    expect(anthropicContextOverflow(other)).toBeNull();
    expect(anthropicContextOverflow(new Error('prompt is too long'))).toBeNull();
    expect(isContextOverflowError(other)).toBe(false);
  });
});

describe('AnthropicSession — how full the window is', () => {
  it('reports no window, and so no pressure, unless it was given one', async () => {
    const session = await makeSession({});
    expect(session.numCtx).toBeUndefined();
  });

  it('counts the system prompt, the tools and every message', async () => {
    const session = await makeSession({
      contextWindow: 200_000,
      systemMessage: 's'.repeat(1_000),
      priorMessages: [
        { role: 'user', content: 'u'.repeat(2_000) },
        {
          role: 'assistant',
          content: 'a'.repeat(500),
          toolCalls: [{ id: 't1', name: 'read_file', arguments: '{"path":"notes.md"}' }],
        },
        { role: 'tool', content: 'r'.repeat(3_000), toolCallId: 't1' },
      ],
      externalTools: [{ name: 'read_file', description: 'Read.', parameters: { type: 'object' } }],
    });

    const chars = session.estimatePromptChars();

    expect(chars).toBeGreaterThan(1_000 + 2_000 + 500 + 3_000);
    expect(chars).toBeLessThan(1_000 + 2_000 + 500 + 3_000 + 200);
    expect(session.estimatePromptTokens()).toBe(Math.ceil(chars / 4));
  });

  it('takes the API’s own count once a reply has come back, cache reads included', async () => {
    const session = await makeSession({
      contextWindow: 200_000,
      anthropic: stubAnthropic(() =>
        streamOf(
          textTurn('ok', {
            input_tokens: 400,
            cache_read_input_tokens: 9_000,
            cache_creation_input_tokens: 600,
          }),
        ),
      ),
      systemMessage: 's'.repeat(30_000),
    });

    await session.sendAndWait('hello');

    // 10,000 tokens for the request, plus the two-character reply since.
    expect(session.estimatePromptTokens()).toBe(10_001);
  });

  it('takes the count out of a refusal, so the recovery knows how far over it is', async () => {
    const session = await makeSession({
      contextWindow: 200_000,
      anthropic: stubAnthropic(async () => {
        throw promptTooLong();
      }),
      systemMessage: 's'.repeat(600_000),
    });
    expect(session.estimatePromptTokens()).toBeLessThan(200_000);

    await session.sendAndWait('carry on').catch(() => {});

    expect(session.estimatePromptTokens()).toBe(215_000);
  });

  it('sizes each result of a parallel round after the ones before it', async () => {
    // The round's results join the transcript together, after the last one.
    // Sized against the transcript alone, four parallel reads each got the
    // room that was there before any of them.
    const session = await makeSession({ contextWindow: 200_000 });
    const internal = session as unknown as {
      toolOutputBudget(roundChars?: number): { budgetChars: number };
    };

    const first = internal.toolOutputBudget().budgetChars;
    const second = internal.toolOutputBudget(80_000).budgetChars;

    expect(first - second).toBe(Math.floor((80_000 / 3.2) * 2.8));
  });
});

describe('AnthropicProvider — the model’s context window', () => {
  it('asks the Models API once per model and falls back to the smallest window', async () => {
    const provider = new AnthropicProvider({ apiKey: 'test' });
    let lookups = 0;
    const internal = provider as unknown as {
      anthropic: unknown;
      contextWindowFor(model: string): Promise<number>;
    };
    internal.anthropic = {
      models: {
        retrieve: async (id: string) => {
          lookups++;
          if (id === 'claude-unknown') throw new Error('404 not found');
          return { id, max_input_tokens: 1_000_000 };
        },
      },
    };

    expect(await internal.contextWindowFor('claude-opus-5-5')).toBe(1_000_000);
    expect(await internal.contextWindowFor('claude-opus-5-5')).toBe(1_000_000);
    expect(lookups).toBe(1);
    // A model the API does not know is not asked about again at the start of
    // every session: each one would wait on a lookup that cannot succeed.
    expect(await internal.contextWindowFor('claude-unknown')).toBe(200_000);
    expect(await internal.contextWindowFor('claude-unknown')).toBe(200_000);
    expect(lookups).toBe(2);
  });

  it('does not hold a new session for a lookup that hangs, and keeps a late answer', async () => {
    vi.useFakeTimers();
    try {
      const provider = new AnthropicProvider({ apiKey: 'test' });
      let answer: (value: { max_input_tokens: number }) => void = () => {};
      const internal = provider as unknown as {
        anthropic: unknown;
        contextWindowFor(model: string): Promise<number>;
      };
      internal.anthropic = {
        models: {
          retrieve: () =>
            new Promise<{ max_input_tokens: number }>((resolve) => {
              answer = resolve;
            }),
        },
      };

      const waiting = internal.contextWindowFor('claude-opus-5-5');
      await vi.advanceTimersByTimeAsync(5_100);
      expect(await waiting).toBe(200_000);

      answer({ max_input_tokens: 1_000_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(await internal.contextWindowFor('claude-opus-5-5')).toBe(1_000_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the prompt size out of a refusal', () => {
    expect(
      anthropicOverflowPromptTokens(
        Object.assign(new Error('400 prompt is too long: 213462 tokens > 200000 maximum'), {
          status: 400,
        }),
      ),
    ).toBe(213_462);
    expect(
      anthropicOverflowPromptTokens(new Error('400 messages: roles must alternate')),
    ).toBeNull();
  });
});

describe('AnthropicSession: a reply that was to follow a schema', () => {
  const answering = (stopReason: string, jsonSchema?: Record<string, unknown>) => {
    const events = textTurn('{"a":', { input_tokens: 10 });
    events[4] = {
      type: 'message_delta',
      delta: { stop_reason: stopReason },
      usage: { output_tokens: 3 },
    };
    return makeSession({
      model: 'claude-opus-5-6',
      anthropic: stubAnthropic(() => streamOf(events)),
      tuning: {
        sampling: {},
        reasoning: {},
        output: jsonSchema ? { jsonSchema } : {},
        promptTags: {},
        wasThinking: false,
      },
    });
  };
  const schema = { type: 'object', properties: { a: { type: 'string' } } };

  it.each(['schema_enforcement_failed', 'refusal'])('fails on %s', async (stopReason) => {
    const session = await answering(stopReason, schema);
    await expect(session.sendAndWait('go')).rejects.toThrow(stopReason);
  });

  it('leaves a refusal in a chat as it was', async () => {
    const session = await answering('refusal');
    await expect(session.sendAndWait('go')).resolves.toBe('{"a":');
  });

  it('says when the reply was cut off', async () => {
    const session = await answering('max_tokens', schema);
    await session.sendAndWait('go');
    expect(session.lastTurnFinish).toEqual({ reason: 'length' });
  });
});
