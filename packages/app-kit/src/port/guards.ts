/** Shape checks the wire parsers share. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** A fixed key set, with a declared subset allowed to be absent. */
export function hasKeysWithin(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) return false;
  return required.every((key) => Object.hasOwn(value, key));
}

export function isFiniteInRange(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
  );
}

export function isNonNegativeInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum;
}

/** A string within bounds that carries no NUL. */
export function isBoundedString(
  value: unknown,
  maximumCharacters: number,
  minimumCharacters = 0,
): value is string {
  return (
    typeof value === 'string' &&
    value.length >= minimumCharacters &&
    value.length <= maximumCharacters &&
    !value.includes('\0')
  );
}
