import { describe, expect, it } from 'vitest';
import { appendRoundText } from './round-text.js';

describe('appendRoundText', () => {
  it('starts each round on a new paragraph', () => {
    expect(appendRoundText('Fixed in `index.html`.', 'The gate rejected the step.')).toBe(
      'Fixed in `index.html`.\n\nThe gate rejected the step.',
    );
  });

  it('adds nothing when either side is empty', () => {
    expect(appendRoundText('', 'First words.')).toBe('First words.');
    expect(appendRoundText('Said already.', '')).toBe('Said already.');
  });

  it('keeps a break the text already has', () => {
    expect(appendRoundText('Line one.\n', 'Line two.')).toBe('Line one.\nLine two.');
    expect(appendRoundText('Line one.', '\n\nLine two.')).toBe('Line one.\n\nLine two.');
  });
});
