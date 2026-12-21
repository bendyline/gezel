/**
 * Keywords that OpenAI's strict mode enforces. Anything else in a schema is a
 * 400 when `strict` is true, not a keyword it ignores.
 * https://developers.openai.com/api/docs/guides/structured-outputs#supported-schemas
 */
const STRICT_KEYWORDS: ReadonlySet<string> = new Set([
  '$defs',
  '$ref',
  'additionalProperties',
  'anyOf',
  'const',
  'description',
  'enum',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'format',
  'items',
  'maxItems',
  'maxLength',
  'maximum',
  'minItems',
  'minLength',
  'minimum',
  'multipleOf',
  'pattern',
  'properties',
  'required',
  'title',
  'type',
]);

/** String formats strict mode knows. `uri` is not one of them. */
const STRICT_FORMATS: ReadonlySet<unknown> = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'ipv4',
  'ipv6',
  'uuid',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether OpenAI can hold a reply to this schema exactly. It wants an object
 * at the root, every property required and no others allowed. A schema that
 * asks for more still works with `strict: false`, as a strong hint.
 */
export function fitsOpenAIStrictMode(schema: unknown): boolean {
  return isRecord(schema) && schema.type === 'object' && fits(schema);
}

function fits(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  if (Object.keys(schema).some((key) => !STRICT_KEYWORDS.has(key))) return false;
  if (schema.format !== undefined && !STRICT_FORMATS.has(schema.format)) return false;
  if (schema.type === 'object') {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (schema.additionalProperties !== false) return false;
    if (Object.keys(properties).some((key) => !required.includes(key))) return false;
    if (!Object.values(properties).every(fits)) return false;
  }
  if (schema.items !== undefined && !fits(schema.items)) return false;
  if (schema.anyOf !== undefined && !(Array.isArray(schema.anyOf) && schema.anyOf.every(fits)))
    return false;
  return !isRecord(schema.$defs) || Object.values(schema.$defs).every(fits);
}
