import { describe, expect, it } from 'vitest';
import { resolveTuning } from '../tuning-resolve.js';
import {
  REOPENED_THINKING_MARGIN_TOKENS,
  THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS,
  VisibleReplyTokenCounter,
  applyThinkingOutsideReplyCap,
  applyUnrequestedReasoningAllowance,
  reopenedThinkingLimitForRequest,
} from './reasoning-budget.js';
import { ExternalLlamaServer } from './test-utils/external-llama-server.js';

const INKLING = 'inkling2-mini-26b-nvfp4';

describe('applyUnrequestedReasoningAllowance', () => {
  const thinkingOff = () => ({
    max_tokens: 400,
    reasoning_budget_tokens: 8192,
    chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'none' },
  });

  it('budgets the thinking outside the reply cap and returns that cap', () => {
    const body: Record<string, unknown> = thinkingOff();
    expect(applyUnrequestedReasoningAllowance(body, 1024)).toBe(400);
    expect(body.reasoning_budget_tokens).toBe(1024);
    expect(body.max_tokens).toBe(1424);
  });

  it('keeps a smaller budget the request already carries', () => {
    const body: Record<string, unknown> = { ...thinkingOff(), reasoning_budget_tokens: 256 };
    expect(applyUnrequestedReasoningAllowance(body, 1024)).toBe(400);
    expect(body.reasoning_budget_tokens).toBe(256);
    expect(body.max_tokens).toBe(656);
  });

  it('leaves a request that is thinking, uncapped, or given no allowance as it was', () => {
    const thinking: Record<string, unknown> = {
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: true },
    };
    expect(applyUnrequestedReasoningAllowance(thinking, 1024)).toBeNull();
    expect(thinking.max_tokens).toBe(400);

    const uncapped: Record<string, unknown> = { ...thinkingOff(), max_tokens: undefined };
    expect(applyUnrequestedReasoningAllowance(uncapped, 1024)).toBeNull();
    expect(uncapped.reasoning_budget_tokens).toBe(8192);

    for (const allowance of [undefined, 0, -5, 1.5]) {
      const body: Record<string, unknown> = thinkingOff();
      expect(applyUnrequestedReasoningAllowance(body, allowance)).toBeNull();
      expect(body).toEqual(thinkingOff());
    }
  });
});

describe('VisibleReplyTokenCounter', () => {
  it('counts only the steps that arrive on reply chunks', () => {
    const counter = new VisibleReplyTokenCounter();
    counter.observe(1, true);
    counter.observe(300, true);
    counter.observe(304, false);
    counter.observe(310, false);
    counter.observe(320, true);
    counter.observe(330, false);
    expect(counter.visibleTokens).toBe(20);
    expect(counter.decodedTokens).toBe(330);
  });

  it('ignores a chunk with no count, or one that does not move it', () => {
    const counter = new VisibleReplyTokenCounter();
    counter.observe(undefined, false);
    counter.observe(5, false);
    counter.observe(5, false);
    counter.observe('6', false);
    expect(counter.visibleTokens).toBe(5);
  });
});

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

/** A llama-server stream: `thinking` tokens of reasoning, then `reply` one-token words. */
function thinkThenReply(thinking: number, reply: number, finish: 'stop' | 'length'): Response {
  const events: unknown[] = [];
  let n = 0;
  for (let i = 0; i < thinking; i += 1) {
    n += 1;
    events.push({
      // Varied, so the repeated-output guard reads it as real thinking.
      choices: [{ index: 0, delta: { reasoning_content: `step ${String(i)} ` } }],
      timings: { predicted_n: n, prompt_n: 900 },
    });
  }
  for (let i = 0; i < reply; i += 1) {
    n += 1;
    events.push({
      choices: [{ index: 0, delta: { content: 'w ' } }],
      timings: { predicted_n: n, prompt_n: 900 },
    });
  }
  events.push({
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    usage: { prompt_tokens: 900, completion_tokens: n },
    timings: { predicted_n: n, prompt_n: 900 },
  });
  events.push('[DONE]');
  return sseResponse(events);
}

async function startSession(
  model: string,
  response: () => Response,
  allowance: number | undefined,
): Promise<{
  session: Awaited<ReturnType<ExternalLlamaServer['createSession']>>;
  requests: Array<Record<string, unknown>>;
}> {
  const requests: Array<Record<string, unknown>> = [];
  const provider = new ExternalLlamaServer({
    baseUrl: 'http://llama.test',
    defaultModel: model,
    fetchImpl: (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response();
    }) as typeof fetch,
  });
  const session = await provider.createSession({
    systemMessage: 'You plan charts.',
    model,
    ...(allowance !== undefined ? { reasoningAllowanceTokens: allowance } : {}),
    // What the OpenAI facade sends for DocBlocks' chart plan: thinking off
    // (`withoutReasoning` writes `low`), the caller's 400-token cap.
    tuning: resolveTuning({
      catalog: {
        sampling: { temperature: 0.2, maxTokens: 400 },
        reasoning: {
          enableThinking: false,
          thinkingBudget: 8192,
          templateKwargs: { reasoning_effort: 'low' },
        },
      },
    }),
  });
  return { session, requests };
}

describe('a capped request on a model that cannot stop thinking', () => {
  it('sends Inkling at its least-thinking value, with its thinking budgeted outside the cap', async () => {
    const { session, requests } = await startSession(
      INKLING,
      () => thinkThenReply(300, 120, 'stop'),
      1024,
    );
    const reply = await session.sendAndWait('Plan two charts.');
    expect(reply.trim().split(' ')).toHaveLength(120);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      max_tokens: 1424,
      reasoning_budget_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'minimal' },
    });
    // The engine counted 420 tokens against a 400 cap; the reply was complete.
    expect(session.lastTurnFinish).toEqual({ reason: 'stop', maxTokens: 400 });
  });

  it('ends the reply at the caller cap and reports it as cut off', async () => {
    const { session } = await startSession(INKLING, () => thinkThenReply(300, 900, 'stop'), 1024);
    const reply = await session.sendAndWait('Plan two charts.');
    expect(reply.trim().split(' ')).toHaveLength(400);
    expect(session.lastTurnFinish).toEqual({ reason: 'length', maxTokens: 400 });
  });

  it('starts each turn with no finish reported', async () => {
    const { session } = await startSession(INKLING, () => thinkThenReply(10, 20, 'stop'), 1024);
    await session.sendAndWait('One.');
    expect(session.lastTurnFinish).not.toBeNull();
    session.lastTurnFinish = { reason: 'length', maxTokens: 1 };
    await session.sendAndWait('Two.');
    expect(session.lastTurnFinish).toEqual({ reason: 'stop', maxTokens: 400 });
  });

  it('keeps the cap whole without an allowance, at the right off value', async () => {
    const { session, requests } = await startSession(
      INKLING,
      () => thinkThenReply(10, 20, 'stop'),
      undefined,
    );
    await session.sendAndWait('Plan two charts.');
    expect(requests[0]).toMatchObject({
      max_tokens: 400,
      reasoning_budget_tokens: 8192,
      chat_template_kwargs: { reasoning_effort: 'minimal' },
    });
    expect(session.lastTurnFinish).toBeNull();
  });

  // Its template ends every prompt with `<think>` and has no switch, so its
  // slide, narration and design-brief replies ran out at the cap with nothing
  // visible (docbench 0.5.1, 2026-12-10).
  it('budgets LFM2.5 2.6B the same way', async () => {
    const { session, requests } = await startSession(
      'lfm2.5-2.6b-q4',
      () => thinkThenReply(300, 120, 'stop'),
      1024,
    );
    const reply = await session.sendAndWait('Plan two charts.');
    expect(reply.trim().split(' ')).toHaveLength(120);
    expect(requests[0]).toMatchObject({ max_tokens: 1424, reasoning_budget_tokens: 1024 });
    expect(session.lastTurnFinish).toEqual({ reason: 'stop', maxTokens: 400 });
  });

  it('changes nothing for a model that can stop thinking', async () => {
    const { session, requests } = await startSession(
      'qwen3.8-27b-q4',
      () => thinkThenReply(0, 30, 'stop'),
      1024,
    );
    await session.sendAndWait('Plan two charts.');
    expect(requests[0]).toMatchObject({
      max_tokens: 400,
      reasoning_budget_tokens: 8192,
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'low' },
    });
    expect(session.lastTurnFinish).toBeNull();
  });
});

describe('applyThinkingOutsideReplyCap', () => {
  it("keeps the cap for the reply, with the model's own budget outside it", () => {
    const body: Record<string, unknown> = {
      max_tokens: 400,
      reasoning_budget_tokens: 4096,
      chat_template_kwargs: { enable_thinking: true },
    };
    expect(applyThinkingOutsideReplyCap(body)).toBe(400);
    expect(body.max_tokens).toBe(4496);
    expect(body.reasoning_budget_tokens).toBe(4096);
  });

  it('uses the fallback budget when the model declares none', () => {
    const body: Record<string, unknown> = { max_tokens: 400 };
    expect(applyThinkingOutsideReplyCap(body)).toBe(400);
    expect(body.reasoning_budget_tokens).toBe(THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS);
    expect(body.max_tokens).toBe(400 + THINKING_OUTSIDE_REPLY_CAP_FALLBACK_TOKENS);
  });

  it('leaves a request with thinking off, or no cap, as it was', () => {
    const off: Record<string, unknown> = {
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: false },
    };
    expect(applyThinkingOutsideReplyCap(off)).toBeNull();
    expect(off.max_tokens).toBe(400);
    const uncapped: Record<string, unknown> = { chat_template_kwargs: { enable_thinking: true } };
    expect(applyThinkingOutsideReplyCap(uncapped)).toBeNull();
    expect(uncapped).not.toHaveProperty('max_tokens');
  });
});

describe('the thinking-outside-reply-cap experiment', () => {
  async function thinkingSession(response: () => Response, flag: boolean) {
    const requests: Array<Record<string, unknown>> = [];
    const provider = new ExternalLlamaServer({
      baseUrl: 'http://llama.test',
      defaultModel: 'qwen3.8-27b-q4',
      fetchImpl: (async (_input, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return response();
      }) as typeof fetch,
    });
    const session = await provider.createSession({
      systemMessage: 'You plan charts.',
      model: 'qwen3.8-27b-q4',
      ...(flag ? { thinkingOutsideReplyCap: true } : {}),
      // A DocBlocks chart request with reasoning left to the model.
      tuning: resolveTuning({
        catalog: {
          sampling: { temperature: 0.2, maxTokens: 400 },
          reasoning: {
            enableThinking: true,
            thinkingBudget: 4096,
            templateKwargs: { reasoning_effort: 'low' },
          },
        },
      }),
    });
    return { session, requests };
  }

  it('holds the reply to the cap while the model thinks outside it', async () => {
    const { session, requests } = await thinkingSession(
      () => thinkThenReply(700, 900, 'stop'),
      true,
    );
    const reply = await session.sendAndWait('Plan two charts.');
    expect(reply.trim().split(' ')).toHaveLength(400);
    expect(requests[0]).toMatchObject({ max_tokens: 4496, reasoning_budget_tokens: 4096 });
    expect(session.lastTurnFinish).toEqual({ reason: 'length', maxTokens: 400 });
  });

  it('reports a complete reply as complete though thinking passed the cap', async () => {
    const { session } = await thinkingSession(() => thinkThenReply(700, 120, 'stop'), true);
    await session.sendAndWait('Plan two charts.');
    expect(session.lastTurnFinish).toEqual({ reason: 'stop', maxTokens: 400 });
  });

  it('changes nothing without the experiment', async () => {
    const { session, requests } = await thinkingSession(
      () => thinkThenReply(100, 120, 'stop'),
      false,
    );
    await session.sendAndWait('Plan two charts.');
    expect(requests[0]).toMatchObject({ max_tokens: 400, reasoning_budget_tokens: 4096 });
    expect(session.lastTurnFinish).toBeNull();
  });
});

describe('reopenedThinkingLimitForRequest', () => {
  it('watches a budget the engine enforces, past the margin', () => {
    expect(reopenedThinkingLimitForRequest({ reasoning_budget_tokens: 8192 }, undefined)).toBe(
      8192 + REOPENED_THINKING_MARGIN_TOKENS,
    );
  });

  it('watches nothing without a budget, with thinking off, or when the engine cannot enforce one', () => {
    expect(reopenedThinkingLimitForRequest({}, undefined)).toBeNull();
    expect(reopenedThinkingLimitForRequest({ reasoning_budget_tokens: 0 }, undefined)).toBeNull();
    expect(
      reopenedThinkingLimitForRequest(
        { reasoning_budget_tokens: 8192, chat_template_kwargs: { enable_thinking: false } },
        undefined,
      ),
    ).toBeNull();
    // DS4: the client budget covers it instead.
    expect(reopenedThinkingLimitForRequest({}, 4096)).toBeNull();
  });
});
