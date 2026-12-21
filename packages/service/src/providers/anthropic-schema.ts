/**
 * A caller's JSON Schema as Claude's structured outputs take it. The API
 * answers 400 to every keyword it cannot enforce, so those are taken out and
 * told to the model in the description instead: the same bargain as the SDK's
 * `transformJSONSchema`, which also takes out `enum`, and that one matters.
 * https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
 */
type Schema = Record<string, unknown>;

/** Copied as they are. The keywords that hold other schemas are handled one by one. */
const PLAIN_KEYWORDS: ReadonlySet<string> = new Set([
  '$ref',
  'const',
  'description',
  'enum',
  'required',
  'title',
  'type',
]);

const FORMATS: ReadonlySet<unknown> = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
]);

/** Families the structured outputs page lists. A newer one is added with its request contract. */
const SUPPORTED_MODELS =
  /^claude-(?:(?:fable|mythos|opus|sonnet)-5(?:-|$)|haiku-(?:5|4-5)(?:-|$)|opus-4-[5-8](?:-|$)|sonnet-4-6(?:-|$)|mythos-preview$)/;

export function anthropicStructuredOutput(model: string): boolean {
  return SUPPORTED_MODELS.test(model);
}

const isRecord = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Null where Claude could not return what the schema describes: a map has no
 * keys to list, and the API would fill it with `{}` and report no error.
 */
export function anthropicOutputSchema(schema: unknown): Schema | null {
  if (!isRecord(schema)) return null;
  const out: Schema = {};
  const told: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (value === undefined || key === '$schema') continue;
    if (PLAIN_KEYWORDS.has(key)) {
      out[key] = value;
    } else if (key === 'properties' || key === '$defs' || key === 'definitions') {
      const entries = converted(value);
      if (!entries) return null;
      out[key] = entries;
    } else if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      const schemas = Array.isArray(value) ? value.map(anthropicOutputSchema) : [null];
      if (schemas.includes(null)) return null;
      out[key === 'oneOf' ? 'anyOf' : key] = schemas;
    } else if (key === 'items') {
      const items = anthropicOutputSchema(value);
      if (!items) return null;
      out.items = items;
    } else if (key === 'additionalProperties') {
      if (value !== false) return null;
    } else if (
      (key === 'format' && FORMATS.has(value)) ||
      (key === 'minItems' && (value === 0 || value === 1))
    ) {
      out[key] = value;
    } else {
      told.push(`${key}: ${JSON.stringify(value)}`);
    }
  }
  if (out.type === 'object') {
    if (!isRecord(out.properties)) return null;
    out.additionalProperties = false;
  }
  if (told.length > 0) {
    out.description = [out.description, `{${told.join(', ')}}`].filter(Boolean).join('\n\n');
  }
  return out;
}

function converted(value: unknown): Schema | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value).map(
    ([name, schema]) => [name, anthropicOutputSchema(schema)] as const,
  );
  return entries.some(([, schema]) => schema === null) ? null : Object.fromEntries(entries);
}
