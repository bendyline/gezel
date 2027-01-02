import { describe, expect, it } from 'vitest';
import { BilledUsage } from './billed-usage.js';

describe('BilledUsage', () => {
  it('adds up every request of a turn', () => {
    const billed = new BilledUsage();
    billed.observe({}, { prompt_tokens: 100, completion_tokens: 10, cost: 0.002 });
    billed.observe(
      {},
      {
        prompt_tokens: 150,
        completion_tokens: 20,
        cost: 0.001,
        prompt_tokens_details: { cached_tokens: 90 },
      },
    );
    const totals = billed.totals();
    expect(totals).toMatchObject({ inputTokens: 250, outputTokens: 30, cachedInputTokens: 90 });
    expect(totals?.cost).toBeCloseTo(0.003, 10);
  });

  it('counts a request once when its usage arrives twice', () => {
    const billed = new BilledUsage();
    const request = {};
    billed.observe(request, { prompt_tokens: 1, completion_tokens: 1, cost: 0.1 });
    billed.observe(request, { prompt_tokens: 2, completion_tokens: 2, cost: 0.2 });
    expect(billed.totals()).toEqual({ inputTokens: 2, outputTokens: 2, cost: 0.2 });
  });

  it('knows when something was paid for and not yet reported', () => {
    const billed = new BilledUsage();
    expect(billed.unreported).toBe(false);
    expect(billed.totals()).toBeNull();
    billed.observe({}, { prompt_tokens: 1, completion_tokens: 1 });
    expect(billed.unreported).toBe(true);
    billed.markReported();
    expect(billed.unreported).toBe(false);
    billed.observe({}, { prompt_tokens: 1, completion_tokens: 1 });
    expect(billed.unreported).toBe(true);
  });

  it('names the requests that were cut off before they said what they cost, once', () => {
    const billed = new BilledUsage();
    const finished = {};
    billed.accepted(finished, 'gen-1');
    billed.accepted({}, 'gen-2');
    billed.observe(finished, { prompt_tokens: 1, completion_tokens: 1, cost: 0.1 });
    expect(billed.takeCutOff()).toEqual(['gen-2']);
    expect(billed.takeCutOff()).toEqual([]);
  });

  it('says nothing about cost when the server gave none', () => {
    const billed = new BilledUsage();
    billed.observe({}, { prompt_tokens: 1, completion_tokens: 1 });
    expect(billed.totals()).not.toHaveProperty('cost');
  });
});
