import { resolveTuning } from '@bendyline/gezel-inference/internal/model-profile/tuning';
import { MlxProvider } from '@bendyline/gezel-inference/internal/providers/mlx/provider';
import { describe, expect, it, vi } from 'vitest';

// A `/v1` caller's `max_tokens` is for the reply it will read. On the MLX
// sidecar every thinking token counts against `max_tokens`, so a capped
// request that leaves thinking on gets its thinking budgeted outside the cap
// and the stream holds the reply to it, as on llama-server.

/** One SSE frame per piece of text, each carrying the running output count. */
function stream(pieces: string[], finish: 'stop' | 'length' = 'stop'): Response {
  const frames = pieces.map(
    (content, i) =>
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
        usage: { input_tokens: 20, output_tokens: i + 1 },
      })}\n\n`,
  );
  frames.push(
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: { content: '' }, finish_reason: finish }],
      usage: { input_tokens: 20, output_tokens: pieces.length },
    })}\n\n`,
    'data: [DONE]\n\n',
  );
  return new Response(frames.join(''), {
    headers: { 'content-type': 'text/event-stream', 'x-gezel-reasoning-open': '1' },
  });
}

const THINKING_THEN_REPLY = [
  'Weighing ',
  'the ',
  'request.',
  '</think>',
  'One ',
  'two ',
  'three ',
  'four ',
  'five.',
];

async function turn(opts: {
  pieces: string[];
  maxTokens: number;
  thinkingBudget?: number;
  enableThinking?: boolean;
  thinkingOutsideReplyCap?: boolean;
}) {
  const fetchImpl = vi.fn().mockResolvedValue(stream(opts.pieces));
  const provider = new MlxProvider({
    baseUrl: 'http://engine.test',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  const session = await provider.createSession({
    systemMessage: 'Be brief.',
    profile: {
      catalogId: 'test-model',
      tier: 'medium',
      style: { family: 'qwen', reasoningFormat: 'think', toolCallFormat: 'function-call' },
      behaviors: [],
    },
    tuning: resolveTuning({
      catalog: {
        reasoning: {
          ...(opts.enableThinking !== undefined ? { enableThinking: opts.enableThinking } : {}),
          ...(opts.thinkingBudget !== undefined ? { thinkingBudget: opts.thinkingBudget } : {}),
        },
      },
      override: { sampling: { maxTokens: opts.maxTokens } },
    }),
    ...(opts.thinkingOutsideReplyCap ? { thinkingOutsideReplyCap: true } : {}),
  });
  let visible = '';
  session.onDelta((chunk) => {
    visible += chunk;
  });
  try {
    const reply = await session.sendAndWait('Count to five.');
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string) as Record<
      string,
      unknown
    >;
    return { reply, visible, body, finish: session.lastTurnFinish };
  } finally {
    await session.disconnect();
  }
}

describe('MLX reply cap with thinking left on', () => {
  it('budgets the thinking outside the cap and holds the reply to it', async () => {
    const out = await turn({
      pieces: THINKING_THEN_REPLY,
      maxTokens: 3,
      thinkingBudget: 50,
      thinkingOutsideReplyCap: true,
    });
    expect(out.body.max_thinking_tokens).toBe(50);
    expect(out.body.max_tokens).toBe(53);
    expect(out.reply).toBe('One two three');
    expect(out.finish).toEqual({ reason: 'length', maxTokens: 3 });
  });

  it('reports a reply that fit under its cap as finished', async () => {
    const out = await turn({
      pieces: THINKING_THEN_REPLY,
      maxTokens: 10,
      thinkingBudget: 50,
      thinkingOutsideReplyCap: true,
    });
    expect(out.reply).toBe('One two three four five.');
    expect(out.finish).toEqual({ reason: 'stop', maxTokens: 10 });
  });

  it('gives a model without a declared budget the fallback budget', async () => {
    const out = await turn({
      pieces: THINKING_THEN_REPLY,
      maxTokens: 10,
      thinkingOutsideReplyCap: true,
    });
    expect(out.body.max_thinking_tokens).toBe(4096);
    expect(out.body.max_tokens).toBe(4106);
  });

  it('leaves a request that turned thinking off as it was', async () => {
    const out = await turn({
      pieces: ['One ', 'two.'],
      maxTokens: 10,
      enableThinking: false,
      thinkingOutsideReplyCap: true,
    });
    expect(out.body.max_tokens).toBe(10);
    expect(out.body.max_thinking_tokens).toBeUndefined();
    expect(out.finish).toBeNull();
  });

  it('changes nothing for a session that did not ask for it', async () => {
    const out = await turn({ pieces: THINKING_THEN_REPLY, maxTokens: 10, thinkingBudget: 50 });
    expect(out.body.max_tokens).toBe(10);
    expect(out.finish).toBeNull();
  });
});
