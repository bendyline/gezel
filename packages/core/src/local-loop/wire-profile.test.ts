import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResolvedTuning } from '../tuning-resolve.js';
import { tryParseContextOverflow } from './llama-cpp-session.js';
import type { TurnUsage } from './provider-contract.js';
import { ExternalLlamaServer } from './test-utils/external-llama-server.js';
import {
  LLAMA_SERVER_WIRE_PROFILE,
  OPENAI_CHAT_COMPLETIONS_BODY_KEYS,
  OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
  applyWireProfileBodyFilter,
} from './wire-profile.js';

/**
 * A real OpenAI-compatible gateway's reply (an Express server in front of
 * llama-server, recorded 2026-12-06 with its address and key removed): a role
 * chunk with `content: null`, reasoning in `reasoning_content`, one tool call
 * streamed by index, and a usage chunk with `choices: []` that carries both
 * the standard cached-token count and llama.cpp's `timings`.
 */
const GATEWAY_TOOL_CALL_STREAM = readFileSync(
  new URL('./__fixtures__/openai-compatible/llama-gateway-tool-call.sse', import.meta.url),
  'utf8',
);

function streamOf(text: string): Response {
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function sse(events: unknown[]): Response {
  const frames = events.map((e) => `data: ${e === '[DONE]' ? e : JSON.stringify(e)}\n\n`);
  return streamOf(frames.join(''));
}

const answer = (content: string) =>
  sse([
    { choices: [{ index: 0, delta: { content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ]);

const READ_FILE = {
  name: 'read_file',
  description: 'Read a workspace text file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
};

const LLAMA_HEAVY_TUNING = {
  sampling: {
    temperature: 0.6,
    topP: 0.95,
    topK: 20,
    minP: 0.05,
    maxTokens: 2048,
    seed: 7,
    repetitionPenalty: 1.05,
    repetitionContext: 256,
    frequencyPenalty: 0.1,
    presencePenalty: 0.2,
    dry: { multiplier: 0.8, base: 1.75, allowedLength: 2 },
    xtc: { probability: 0.5, threshold: 0.1 },
  },
  reasoning: {
    effort: 'low',
    enableThinking: true,
    thinkingBudget: 512,
    templateKwargs: { reasoning_effort: 'high' },
  },
  output: { grammar: 'root ::= "x"' },
  toolChoice: 'auto',
  promptTags: {},
  wasThinking: true,
} as unknown as ResolvedTuning;

interface Recorded {
  url: string;
  body: Record<string, unknown>;
}

function recordingFetch(replies: Array<() => Response>): {
  fetchImpl: typeof fetch;
  requests: Recorded[];
} {
  const requests: Recorded[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
    return reply();
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const sessions: Array<{ disconnect(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.disconnect()));
});

async function sessionOn(
  fetchImpl: typeof fetch,
  opts: { wire?: typeof OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE; tuning?: ResolvedTuning } = {},
) {
  const server = new ExternalLlamaServer({
    baseUrl: 'https://model-server.test/v1/openai',
    defaultModel: 'ghost-local/inkling-2:mini',
    includeUsageInStream: true,
    fetchImpl,
    ...(opts.wire ? { wire: opts.wire } : {}),
  });
  const executed: Array<[string, unknown]> = [];
  const session = await server.createSession({
    systemMessage: 'You are a careful assistant.',
    ...(opts.tuning ? { tuning: opts.tuning } : {}),
    bridges: {
      isEmpty: () => false,
      getOpenAITools: () => [READ_FILE],
      hasTool: (name: string) => name === READ_FILE.name,
      callTool: async (name: string, args: Record<string, unknown>) => {
        executed.push([name, args]);
        return 'buy milk';
      },
      stop: async () => {},
    } as never,
  });
  sessions.push(session);
  return { session, executed };
}

describe('OpenAI Chat Completions wire profile', () => {
  it('posts to the API root the person gave and sends only public API fields', async () => {
    const { fetchImpl, requests } = recordingFetch([() => answer('Hello.')]);
    const { session } = await sessionOn(fetchImpl, {
      wire: OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
      tuning: LLAMA_HEAVY_TUNING,
    });
    await session.sendAndWait('Say hello.');

    expect(requests).toHaveLength(1);
    const { url, body } = requests[0]!;
    expect(url).toBe('https://model-server.test/v1/openai/chat/completions');
    for (const key of Object.keys(body)) {
      expect(OPENAI_CHAT_COMPLETIONS_BODY_KEYS.has(key), `unexpected field ${key}`).toBe(true);
    }
    expect(body).toMatchObject({
      model: 'ghost-local/inkling-2:mini',
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.6,
      top_p: 0.95,
      max_tokens: 2048,
      seed: 7,
      frequency_penalty: 0.1,
      presence_penalty: 0.2,
      reasoning_effort: 'low',
      tool_choice: 'auto',
    });
    expect(body).not.toHaveProperty('timings_per_token');
    expect(body).not.toHaveProperty('cache_prompt');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('reasoning_budget_tokens');
    expect(body).not.toHaveProperty('grammar');
    expect(body).not.toHaveProperty('top_k');
    expect(Array.isArray(body.tools)).toBe(true);
  });

  it('writes a JSON schema as the standard response_format', async () => {
    const { fetchImpl, requests } = recordingFetch([() => answer('{"total":28}')]);
    const schema = { type: 'object', properties: { total: { type: 'number' } } };
    const { session } = await sessionOn(fetchImpl, {
      wire: OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
      tuning: {
        sampling: {},
        reasoning: {},
        output: { jsonSchema: schema },
        promptTags: {},
        wasThinking: false,
      } as unknown as ResolvedTuning,
    });
    await session.sendAndWait('Total?');
    expect(requests[0]!.body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'response', strict: true, schema },
    });
    expect(requests[0]!.body).not.toHaveProperty('json_schema');
  });

  it("runs a tool call from a real gateway's stream and reads its standard usage", async () => {
    const withoutTimings = GATEWAY_TOOL_CALL_STREAM.replace(/,"timings":\{[^}]*\}/, '');
    const { fetchImpl, requests } = recordingFetch([
      () => streamOf(withoutTimings),
      () => answer('It says: buy milk.'),
    ]);
    const { session, executed } = await sessionOn(fetchImpl, {
      wire: OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
    });
    const reasoning: string[] = [];
    const usage: TurnUsage[] = [];
    session.onReasoningDelta?.((chunk) => reasoning.push(chunk));
    session.onUsage?.((u) => usage.push(u));

    const result = await session.sendAndWait('Read the file notes.md using the read_file tool.');

    expect(executed).toEqual([['read_file', { path: 'notes.md' }]]);
    expect(result).toBe('It says: buy milk.');
    expect(reasoning.join('')).toContain('read the file notes.md');
    expect(requests).toHaveLength(2);
    const first = usage[0];
    expect(first?.inputTokens).toBe(126);
    expect(first?.cachedInputTokens).toBe(122);
  });

  it('reads reasoning sent as `reasoning`, which the llama-server profile ignores', async () => {
    const reply = () =>
      sse([
        { choices: [{ index: 0, delta: { reasoning: 'Thinking it over.' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }] },
        '[DONE]',
      ]);
    for (const [wire, expected] of [
      [OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE, 'Thinking it over.'],
      [LLAMA_SERVER_WIRE_PROFILE, ''],
    ] as const) {
      const { fetchImpl } = recordingFetch([reply]);
      const { session } = await sessionOn(fetchImpl, { wire });
      const reasoning: string[] = [];
      session.onReasoningDelta?.((chunk) => reasoning.push(chunk));
      await session.sendAndWait('Go.');
      expect(reasoning.join('')).toBe(expected);
    }
  });

  it('keeps the llama-server request unchanged when no profile is given', async () => {
    const { fetchImpl, requests } = recordingFetch([() => answer('Hello.')]);
    const { session } = await sessionOn(fetchImpl, { tuning: LLAMA_HEAVY_TUNING });
    await session.sendAndWait('Say hello.');
    const { url, body } = requests[0]!;
    expect(url).toBe('https://model-server.test/v1/openai/v1/chat/completions');
    expect(body).toMatchObject({ timings_per_token: true, cache_prompt: true, top_k: 20 });
  });
});

describe('applyWireProfileBodyFilter', () => {
  it('returns the same object when nothing is dropped, and a copy otherwise', () => {
    const clean = { model: 'm', messages: [], stream: true };
    expect(applyWireProfileBodyFilter(clean, OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE)).toBe(clean);
    const llama = { ...clean, id_slot: 1, cache_prompt: true };
    const filtered = applyWireProfileBodyFilter(llama, OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE);
    expect(filtered).toEqual(clean);
    expect(llama).toHaveProperty('id_slot', 1);
  });

  it('never filters for the llama-server profile', () => {
    const body = { model: 'm', id_slot: 1 };
    expect(applyWireProfileBodyFilter(body, LLAMA_SERVER_WIRE_PROFILE)).toBe(body);
  });
});

describe('tryParseContextOverflow across servers', () => {
  it("reads a gateway's llama-server error that lost its counts", () => {
    const body = JSON.stringify({
      error: {
        message:
          'request (150016 tokens) exceeds the available context size (131072 tokens), try increasing it',
        type: 'exceed_context_size_error',
        param: null,
        code: 'upstream_error',
      },
    });
    expect(tryParseContextOverflow(body)).toEqual({ promptTokens: 150016, nCtx: 131072 });
  });

  it("reads OpenAI's wording under `error` and at the top level", () => {
    const nested = JSON.stringify({
      error: {
        message:
          "This model's maximum context length is 32768 tokens. However, you requested 40000 tokens (39000 in the messages, 1000 in the completion). Please reduce the length of the messages or completion.",
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
      },
    });
    expect(tryParseContextOverflow(nested)).toEqual({ promptTokens: 40000, nCtx: 32768 });
    const topLevel = JSON.stringify({
      object: 'error',
      message:
        "This model's maximum context length is 8192 tokens. However, your messages resulted in 9001 tokens.",
      type: 'BadRequestError',
      code: 400,
    });
    expect(tryParseContextOverflow(topLevel)).toEqual({ promptTokens: 9001, nCtx: 8192 });
  });

  it("reads OpenRouter's estimate of the prompt", () => {
    const body = JSON.stringify({
      error: {
        message:
          "This endpoint's maximum context length is 16384 tokens. However, you requested about 44298 tokens (44240 of text input, 38 of tool input, 20 in the output). Please reduce the length of the input, or use the context-compression plugin to compress your prompt automatically.",
        code: 400,
        metadata: { provider_name: null },
      },
    });
    expect(tryParseContextOverflow(body)).toEqual({ promptTokens: 44298, nCtx: 16384 });
  });

  it('ignores errors that are not about context size', () => {
    const key = JSON.stringify({
      error: { message: 'Invalid API key provided.', code: 'invalid_api_key' },
    });
    expect(tryParseContextOverflow(key)).toBeNull();
    expect(tryParseContextOverflow('<!DOCTYPE html><pre>Cannot GET /props</pre>')).toBeNull();
  });
});
