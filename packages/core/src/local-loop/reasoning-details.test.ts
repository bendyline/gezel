import { describe, expect, it } from 'vitest';
import { ReasoningDetailsAccumulator, reasoningDetailsChars } from './reasoning-details.js';

function join(...chunks: unknown[]) {
  const accumulator = new ReasoningDetailsAccumulator();
  for (const chunk of chunks) accumulator.add(chunk);
  return accumulator.result();
}

describe('ReasoningDetailsAccumulator', () => {
  it('joins the pieces of one block and takes the signature that comes last', () => {
    const base = { type: 'reasoning.text', index: 0, format: 'anthropic-claude-v1' };
    expect(
      join(
        [{ ...base, text: 'Look at ' }],
        [{ ...base, text: 'the file.' }],
        [{ ...base, signature: 'sig' }],
      ),
    ).toEqual([{ ...base, text: 'Look at the file.', signature: 'sig' }]);
  });

  it('keeps separate blocks separate, in the order they came', () => {
    expect(
      join(
        [{ type: 'reasoning.summary', index: 0, summary: 'Plan' }],
        [{ type: 'reasoning.encrypted', index: 1, id: 'a', data: 'AAAA' }],
        [{ type: 'reasoning.encrypted', index: 1, id: 'b', data: 'BBBB' }],
        [{ type: 'reasoning.text', index: 2, text: 'Next' }],
      ),
    ).toEqual([
      { type: 'reasoning.summary', index: 0, summary: 'Plan' },
      { type: 'reasoning.encrypted', index: 1, id: 'a', data: 'AAAA' },
      { type: 'reasoning.encrypted', index: 1, id: 'b', data: 'BBBB' },
      { type: 'reasoning.text', index: 2, text: 'Next' },
    ]);
  });

  it('never changes what it was given, and ignores what is not a block', () => {
    const piece = Object.freeze({ type: 'reasoning.text', index: 0, text: 'a' });
    expect(join([piece], [{ ...piece, text: 'b' }], null, 'text', [null, 3])).toEqual([
      { type: 'reasoning.text', index: 0, text: 'ab' },
    ]);
    expect(join(undefined)).toBeUndefined();
  });

  it('counts what the blocks add to the prompt', () => {
    expect(reasoningDetailsChars([{ text: 'abc' }, { data: 'defg' }, { index: 1 }])).toBe(7);
    expect(reasoningDetailsChars(undefined)).toBe(0);
  });
});
