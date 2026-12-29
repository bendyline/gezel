import type { TurnUsage } from '@bendyline/gezel/local-loop';
import { expect, it } from 'vitest';
import { TurnCosts } from './turn-costs.js';

const usage = (cost?: number): TurnUsage => ({
  model: 'm',
  inputTokens: 1,
  outputTokens: 1,
  durationMs: 1,
  at: '2026-12-29T00:00:00.000Z',
  ...(cost === undefined ? {} : { cost }),
});

it('adds up a reply’s requests and starts over with the next one', () => {
  const costs = new TurnCosts();
  costs.add('s', 'openrouter', usage(0.25));
  costs.add('s', 'openrouter', usage(0.5));
  costs.add('other', 'openrouter', usage(1));
  expect(costs.take('s')).toEqual({ costUsd: 0.75 });
  expect(costs.take('s')).toEqual({});
});

it('never shows Copilot’s premium requests, or a free reply, as money', () => {
  const costs = new TurnCosts();
  costs.add('s', 'copilot', usage(1));
  costs.add('s', 'openrouter', usage(0));
  costs.add('s', 'openrouter', usage());
  expect(costs.take('s')).toEqual({});
});
