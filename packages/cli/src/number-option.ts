import { InvalidArgumentError } from 'commander';

const range = (min: number, max: number): string =>
  max === Number.POSITIVE_INFINITY ? `of ${min} or more` : `from ${min} to ${max}`;

/**
 * A commander parser for an option that counts something. `parseInt` and
 * `Number` turned `--limit abc` into NaN, which the command then failed on
 * without naming the option, and read `5x` as 5.
 */
export function wholeNumber(min: number, max = Number.POSITIVE_INFINITY): (text: string) => number {
  return (text) => {
    const value = Number(text);
    if (!/^\d+$/.test(text.trim()) || value < min || value > max) {
      throw new InvalidArgumentError(`Use a whole number ${range(min, max)}.`);
    }
    return value;
  };
}

/** A commander parser for a measure, such as degrees or meters. */
export function measure(min: number, max = Number.POSITIVE_INFINITY): (text: string) => number {
  return (text) => {
    const value = Number(text);
    if (text.trim() === '' || !Number.isFinite(value) || value < min || value > max) {
      throw new InvalidArgumentError(`Use a number ${range(min, max)}.`);
    }
    return value;
  };
}
