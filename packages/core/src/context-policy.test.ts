import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONTEXT_COMPACT_RATIO,
  contextCompactRatio,
  contextLimitTokens,
  estimatePromptTokens,
  measuredCharsPerToken,
  promptTokenAnchor,
  turnRoomTokens,
  turnStartCompactRatio,
  turnStartCompactTokens,
  unmeasuredToolOutputLimitTokens,
} from './context-policy.js';
import { computeToolBudgetChars } from './local-loop/tool-budget.js';

describe('the shared context limit', () => {
  afterEach(() => {
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = undefined;
    Reflect.deleteProperty(process.env, 'GEZEL_CONTEXT_COMPACT_RATIO');
  });

  it('is one share of the window for every mechanism', () => {
    expect(contextCompactRatio()).toBe(DEFAULT_CONTEXT_COMPACT_RATIO);
    expect(contextLimitTokens(32_768)).toBe(Math.floor(32_768 * DEFAULT_CONTEXT_COMPACT_RATIO));
  });

  it('can be set for a daemon, within sane bounds', () => {
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = '0.7';
    expect(contextCompactRatio()).toBe(0.7);
    expect(contextLimitTokens(10_000)).toBe(7_000);
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = '1.5';
    expect(contextCompactRatio()).toBe(0.98);
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = '0.01';
    expect(contextCompactRatio()).toBe(0.3);
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = 'most of it';
    expect(contextCompactRatio()).toBe(DEFAULT_CONTEXT_COMPACT_RATIO);
  });

  it('compacts a new turn one tool result of room before the limit', () => {
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = '0.85';
    expect(turnRoomTokens(131_072)).toBe(3_000);
    expect(turnRoomTokens(8_192)).toBe(819);
    expect(turnStartCompactTokens(32_768)).toBe(27_852 - 3_000 - 512);
    expect(turnStartCompactRatio(32_768)).toBe(0.74);
    expect(turnStartCompactRatio(131_072)).toBe(0.82);
    // Exactly where the tool budget stops holding a turn's room.
    const edge = turnStartCompactTokens(32_768);
    expect(computeToolBudgetChars(32_768, 0, edge)).toBe(Math.floor(3_000 * 2.8));
    expect(computeToolBudgetChars(32_768, 0, edge + 1)).toBeLessThan(Math.floor(3_000 * 2.8));
  });

  it('budgets tool output up to the same limit, in the engine’s tokens when it has them', () => {
    process.env.GEZEL_CONTEXT_COMPACT_RATIO = '0.85';
    // Unmeasured: 40,000 characters are counted densely, at 3.2 each, and
    // only 88% of the limit is trusted to a count the engine did not give.
    expect(unmeasuredToolOutputLimitTokens(32_768)).toBe(24_509);
    expect(computeToolBudgetChars(32_768, 40_000)).toBe(Math.floor((24_509 - 12_500 - 512) * 2.8));
    // Measured: the engine said those characters are 20,000 tokens.
    expect(computeToolBudgetChars(32_768, 40_000, 20_000)).toBe(
      Math.floor((27_852 - 20_000 - 512) * 2.8),
    );
    expect(computeToolBudgetChars(32_768, 400_000)).toBe(0);
  });
});

describe('estimatePromptTokens', () => {
  it('is characters over four with nothing measured', () => {
    expect(estimatePromptTokens(40_000)).toBe(10_000);
    expect(estimatePromptTokens(40_000, null)).toBe(10_000);
    expect(measuredCharsPerToken(null)).toBe(4);
  });

  it('is the engine’s count plus what was added, at a dense rate', () => {
    const anchor = promptTokenAnchor(124_448, 79_799);
    expect(anchor).not.toBeNull();
    expect(estimatePromptTokens(124_448, anchor)).toBe(79_799);
    expect(estimatePromptTokens(124_448 + 3_200, anchor)).toBe(79_799 + 1_000);
    expect(measuredCharsPerToken(anchor)).toBeCloseTo(1.56, 2);
  });

  it('scales down with the prompt after something was removed', () => {
    const anchor = promptTokenAnchor(100_000, 40_000);
    expect(estimatePromptTokens(50_000, anchor)).toBe(20_000);
  });

  it('refuses a pair no tokenizer produces', () => {
    // A count of only the tokens processed after a cache hit, or a request
    // sent with a narrower tool surface than the estimate counted.
    expect(promptTokenAnchor(100_000, 117)).toBeNull();
    expect(promptTokenAnchor(100, 4_000)).toBeNull();
    expect(promptTokenAnchor(0, 10)).toBeNull();
  });
});
