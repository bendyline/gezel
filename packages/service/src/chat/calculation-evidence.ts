import { computedFrom } from '@bendyline/gezel';

/**
 * What a calculation proves.
 *
 * `calculate` and `run_sql` run what the model wrote, so their output can hold
 * numbers the model made up: `console.log(48200)` prints one. A number counts
 * as evidence when it was worked out from project files or from numbers the
 * session already had. One the model typed in itself does not.
 */

const PLAIN_NUMBER = /(?<![\w.])\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?(?!\w)/gi;
/** "48,200" is one number in prose and two in an array, so code is read both ways. */
const GROUPED_NUMBER = /(?<![\w.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w,])/g;
const WRITTEN_NUMBER = new RegExp(`${GROUPED_NUMBER.source}|${PLAIN_NUMBER.source}`, 'gi');

/** Unit conversions and calendar arithmetic, which every calculation types in. */
const CONVERSION_FACTORS = new Set([360, 365, 366, 1024, 3600, 7200, 86400]);

function numberValue(written: string): number {
  return Number(written.replace(/[,_]/g, ''));
}

function isPowerOfTen(value: number): boolean {
  return value >= 1 && Number.isInteger(Math.log10(value));
}

function valuesMatching(text: string, pattern: RegExp): number[] {
  return [...text.matchAll(pattern)].map((m) => numberValue(m[0])).filter(Number.isFinite);
}

/** The code or statements a calculation ran. */
export function calculationSource(args: Record<string, unknown>): string {
  return [args.code, args.sql].filter((v): v is string => typeof v === 'string').join('\n');
}

/**
 * The part of a calculation's result that can back a fact, or null when none
 * of it can. `known` is everything the session had been shown or told before
 * the calculation ran.
 */
export function calculationEvidence(
  args: Record<string, unknown>,
  result: string,
  known: readonly string[],
): string | null {
  const source = calculationSource(args);
  const typed = new Set(valuesMatching(source, PLAIN_NUMBER));
  const grouped = new Set(valuesMatching(source, GROUPED_NUMBER));
  for (const text of known) {
    if (typed.size === 0 && grouped.size === 0) break;
    for (const value of valuesMatching(text, PLAIN_NUMBER)) typed.delete(value);
    for (const value of valuesMatching(text, GROUPED_NUMBER)) {
      typed.delete(value);
      grouped.delete(value);
    }
  }
  // A rate, a row limit or a rounding place says nothing about what a total
  // was made of; a figure in the hundreds or more does.
  const inputs = [...typed].filter(
    (value) => value >= 100 && !isPowerOfTen(value) && !CONVERSION_FACTORS.has(value),
  );
  const typedRows = /\binsert\s+into\b|\bvalues\s*\(/i.test(source);
  if (inputs.length > 0 && (computedFrom(result).length === 0 || typedRows)) return null;
  return result.replace(WRITTEN_NUMBER, (written) => {
    const value = numberValue(written);
    const madeUp = typed.has(value) || grouped.has(value);
    return madeUp && value >= 10 && !isPowerOfTen(value) ? '…' : written;
  });
}
