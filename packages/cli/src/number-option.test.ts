import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { measure, wholeNumber } from './number-option.js';

/** What `gezel find --limit <text>` would print, or the number it would use. */
function parse(parser: (text: string) => number, text: string): number | string {
  let said = '';
  const command = new Command('find')
    .exitOverride()
    .configureOutput({
      writeErr: (line) => {
        said += line;
      },
    })
    .option('--limit <n>', 'maximum results', parser);
  try {
    command.parse(['--limit', text], { from: 'user' });
  } catch {
    return said.trim();
  }
  return command.opts<{ limit: number }>().limit;
}

describe('number options', () => {
  it('takes a whole number in range', () => {
    expect(parse(wholeNumber(1, 50), '10')).toBe(10);
    expect(parse(wholeNumber(1), '5000')).toBe(5000);
    expect(parse(wholeNumber(0, 65_535), '0')).toBe(0);
  });

  it('names the option, what was typed and what to type instead', () => {
    expect(parse(wholeNumber(1, 50), 'abc')).toBe(
      "error: option '--limit <n>' argument 'abc' is invalid. Use a whole number from 1 to 50.",
    );
    for (const text of ['5x', '1.5', '0', '51', '-3', '', 'NaN', '1e1']) {
      expect(parse(wholeNumber(1, 50), text), text).toMatch(/Use a whole number from 1 to 50\.$/);
    }
    expect(parse(wholeNumber(1), 'abc')).toMatch(/Use a whole number of 1 or more\.$/);
  });

  it('takes a measure with a sign and a fraction, and nothing else', () => {
    expect(parse(measure(-180, 180), '-122.3321')).toBe(-122.3321);
    for (const text of ['north', '181', '', 'Infinity']) {
      expect(parse(measure(-180, 180), text), text).toMatch(/Use a number from -180 to 180\.$/);
    }
  });
});
