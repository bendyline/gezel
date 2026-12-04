import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

/** A write whose arguments stop mid-string, as a reply does when it runs out of tokens. */
function cutOffToolCall(usage: { prompt_tokens: number; completion_tokens: number }): Response {
  return sseResponse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_write',
                type: 'function',
                function: {
                  name: 'write_file',
                  arguments: '{"path":"report.md","content":"# Report\\n\\nThe first section says',
                },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ index: 0, finish_reason: 'length' }], usage },
    '[DONE]',
  ]);
}

const PRIOR = [
  { role: 'user' as const, content: 'Q1' },
  { role: 'assistant' as const, content: 'A1' },
  { role: 'user' as const, content: 'Q2' },
  { role: 'assistant' as const, content: 'A2' },
];

const WRITE_FILE = {
  name: 'write_file',
  description: 'Write a file.',
  parameters: { type: 'object', additionalProperties: true },
};

async function runCutOffTurn(opts: {
  numCtx: number;
  usage: { prompt_tokens: number; completion_tokens: number };
}): Promise<{ compactions: number; warnings: string[]; requests: number }> {
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    if (requests === 1) return cutOffToolCall(opts.usage);
    return sseResponse([
      { choices: [{ index: 0, delta: { content: 'done' } }] },
      {
        choices: [{ index: 0, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 1 },
      },
      '[DONE]',
    ]);
  }) as typeof fetch;
  let compactions = 0;
  const provider = new ExternalLlamaServer({ baseUrl: 'http://llama.test', numCtx: opts.numCtx });
  const session = await provider.createSession({
    systemMessage: 'sys',
    priorMessages: PRIOR,
    externalTools: [WRITE_FILE],
    requestCompaction: async () => {
      compactions++;
      return { syntheticContent: '[Earlier in this conversation, condensed: Q1 A1 Q2 A2]' };
    },
  });
  const warnings: string[] = [];
  session.onWarning?.((message) => warnings.push(message));
  await session.sendAndWait('write the report');
  return { compactions, warnings, requests };
}

describe('LlamaCppSession — a tool call cut off by finish_reason "length"', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('keeps earlier turns when the reply reached its own output ceiling', async () => {
    // 9,973 of 65,536 tokens: the window had room, the request's max_tokens did not.
    const run = await runCutOffTurn({
      numCtx: 65_536,
      usage: { prompt_tokens: 5_877, completion_tokens: 4_096 },
    });

    expect(run.compactions).toBe(0);
    expect(run.warnings.some((message) => message.startsWith('Auto-compacted'))).toBe(false);
  });

  it('still folds earlier turns when the window is what ran out', async () => {
    const run = await runCutOffTurn({
      numCtx: 8_192,
      usage: { prompt_tokens: 7_600, completion_tokens: 592 },
    });

    expect(run.compactions).toBe(1);
    expect(run.warnings.some((message) => message.startsWith('Auto-compacted'))).toBe(true);
  });
});
