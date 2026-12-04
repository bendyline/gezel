import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TRIMMED_TOOL_RESULT_NOTICE } from '../context-notices.js';
import type { LocalToolExecutor } from './engine-host.js';
import { ExternalLlamaServer } from './test-utils/external-llama-server.js';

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

function textReply(text: string, promptTokens: number): Response {
  return sseResponse([
    { choices: [{ index: 0, delta: { content: text } }] },
    {
      choices: [{ index: 0, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 3 },
    },
    '[DONE]',
  ]);
}

function overflow(promptTokens: number, nCtx: number): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 400,
        type: 'exceed_context_size_error',
        message: `request (${promptTokens} tokens) exceeds the available context size (${nCtx} tokens), try increasing it`,
        n_prompt_tokens: promptTokens,
        n_ctx: nCtx,
      },
    }),
    { status: 400, statusText: 'Bad Request', headers: { 'Content-Type': 'application/json' } },
  );
}

/** One tool, `read_file`, whose result is whatever the test hands it. */
function readFileBridge(result: string): LocalToolExecutor {
  return {
    isEmpty: () => false,
    getOpenAITools: () => [
      {
        type: 'function',
        name: 'read_file',
        description: 'Read a file.',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ],
    hasTool: (name) => name === 'read_file',
    callTool: async () => result,
    stop: async () => {},
  };
}

describe('LlamaCppSession — the prompt estimate follows the engine’s own count', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('is characters over four until the engine reports, then its count plus what was added', async () => {
    // 6,000 characters the engine counts as 4,000 tokens: 1.5 each, not 4.
    const dense = 'x'.repeat(6_000);
    globalThis.fetch = (async () => textReply('ok', 4_000)) as typeof fetch;
    const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test', numCtx: 32_768 });
    const session = await provider.createSession({ systemMessage: 'sys' });
    const internal = session as unknown as { estimatePromptChars(): number };

    await session.sendAndWait(dense);
    const afterFirst = session.estimatePromptTokens();
    // The reply itself (two characters) is all that was added since.
    expect(afterFirst).toBeGreaterThanOrEqual(4_000);
    expect(afterFirst).toBeLessThan(4_010);
    expect(Math.ceil(internal.estimatePromptChars() / 4)).toBeLessThan(1_600);
  });

  it('does not take a count from a turn that has not been measured', async () => {
    const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test', numCtx: 32_768 });
    const session = await provider.createSession({
      systemMessage: 'sys',
      priorMessages: [{ role: 'user', content: 'y'.repeat(4_000) }],
    });
    expect(session.estimatePromptTokens()).toBe(Math.ceil((4_000 + 'sys'.length) / 4));
  });
});

describe('LlamaCppSession — the newest tool result is what does not fit', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('cuts the refused result by the engine’s count and finishes the turn', async () => {
    // The incident: an 80,146-character read the cap had sized at 2.8
    // characters per token came to 1.2. Nothing could reclaim the newest
    // result, so the turn ended "ran out of working memory".
    const result = 'ÿPNG'.repeat(20_000);
    const bodies: Array<{ messages: Array<{ role: string; content?: string }> }> = [];
    let requests = 0;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      requests++;
      bodies.push(JSON.parse(String(init?.body)));
      if (requests === 1) {
        return sseResponse([
          {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_read',
                      type: 'function',
                      function: { name: 'read_file', arguments: '{"path":"assets/logo.png"}' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [{ index: 0, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 14_210, completion_tokens: 30 },
          },
          '[DONE]',
        ]);
      }
      if (requests === 2) return overflow(79_799, 65_536);
      return textReply('The file is an image.', 40_000);
    }) as typeof fetch;
    const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test', numCtx: 65_536 });
    const session = await provider.createSession({
      systemMessage: 'sys',
      bridges: readFileBridge(result),
    });
    const warnings: string[] = [];
    session.onWarning?.((message) => warnings.push(message));

    const reply = await session.sendAndWait('what is in assets/logo.png?');

    expect(reply).toBe('The file is an image.');
    expect(requests).toBe(3);
    const refused = bodies[1]?.messages.find((m) => m.role === 'tool')?.content ?? '';
    const retried = bodies[2]?.messages.find((m) => m.role === 'tool')?.content ?? '';
    expect(refused.length).toBe(result.length);
    expect(retried.length).toBeLessThan(refused.length * 0.75);
    expect(retried).toContain('tool output truncated');
    expect(warnings).toContain(TRIMMED_TOOL_RESULT_NOTICE);
  });

  it('gives up after two cuts instead of looping on an engine that keeps refusing', async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      if (requests === 1) {
        return sseResponse([
          {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_read',
                      type: 'function',
                      function: { name: 'read_file', arguments: '{"path":"big.bin"}' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [{ index: 0, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 14_210, completion_tokens: 30 },
          },
          '[DONE]',
        ]);
      }
      return overflow(79_799, 65_536);
    }) as typeof fetch;
    const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test', numCtx: 65_536 });
    const session = await provider.createSession({
      systemMessage: 'sys',
      bridges: readFileBridge('z'.repeat(80_000)),
    });

    await expect(session.sendAndWait('read big.bin')).rejects.toThrow(/ran out of working memory/);
    expect(requests).toBe(4);
  });
});
