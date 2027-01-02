/**
 * `--filter` for the knowledge commands: one clause on a catalog's typed
 * fields per option, all of which have to pass. The short form covers what
 * people type; a value with a comma in it needs the JSON form, which is the
 * clause as every other Gezel surface takes it.
 *
 *   manuals.product=k1,k2         any of these
 *   manuals.product!=k1           says something, and not this
 *   manuals.published=2015..2019  a date or number in this range; either end may be left out
 *   manuals.product               says something about it
 *   !manuals.product              says nothing about it
 */
import {
  type KnowledgeField,
  type KnowledgeFieldClause,
  KnowledgeFieldClauseSchema,
  type KnowledgeFieldFilter,
  KnowledgeFieldFilterSchema,
  type KnowledgeFieldType,
  fieldClauseFits,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';
import { isNotFound } from './cli-errors.js';
import { CliError } from './connection.js';

export const KNOWLEDGE_FILTER_HELP =
  'only documents whose typed field passes, such as manuals.product=k1,k2 or manuals.published=2019.. (repeatable)';

/** Commander's collector for an option given more than once. */
export const collectFilter = (clause: string, earlier: string[] = []): string[] => [
  ...earlier,
  clause,
];

const SHORT_FORM = /^(?<absent>!)?(?<field>[^=!\s]+)(?:(?<operator>!?=)(?<value>.*))?$/su;

/**
 * The filter that these options ask for, its values read as the types the
 * fields have. `where` is what a wrong field is missing from, such as
 * "field-notes".
 */
export function parseKnowledgeFilter(
  given: readonly string[] | undefined,
  declared: readonly Pick<KnowledgeField, 'id' | 'type'>[],
  where: string,
): KnowledgeFieldFilter | undefined {
  if (!given?.length) return undefined;
  const clauses = given.flatMap((text) =>
    /^\s*[[{]/u.test(text) ? jsonClauses(text) : [shortClause(text, declared, where)],
  );
  const filter = KnowledgeFieldFilterSchema.safeParse(clauses);
  if (!filter.success) {
    throw new CliError(`Too many filters: ${filter.error.issues[0]?.message ?? 'invalid'}`);
  }
  for (const clause of filter.data) {
    const type = fieldType(clause.field, declared, where);
    if (!declared.some((field) => field.id === clause.field && fieldClauseFits(field, clause)))
      throw new CliError(
        `--filter: ${clause.field} is a ${type} field, which cannot answer that clause.`,
      );
  }
  return filter.data;
}

/**
 * The same for the catalogs installed in the running Gezel. Where they declare
 * one id with several types, a value is read as the type most of them mean; the
 * answer names the others as not searched.
 */
export async function installedKnowledgeFilter(
  client: Pick<GezelClient, 'knowledgeFields'>,
  given: readonly string[] | undefined,
): Promise<KnowledgeFieldFilter | undefined> {
  if (!given?.length) return undefined;
  const { fields } = await client.knowledgeFields().catch((error: unknown) => {
    throw isNotFound(error)
      ? new CliError('This Gezel cannot filter knowledge by fields. Update Gezel and try again.')
      : error;
  });
  const declared = [...fields].sort((a, b) => b.catalogs.length - a.catalogs.length);
  return parseKnowledgeFilter(given, declared, 'The installed knowledge');
}

function fieldType(
  id: string,
  declared: readonly Pick<KnowledgeField, 'id' | 'type'>[],
  where: string,
): KnowledgeFieldType {
  const field = declared.find((entry) => entry.id === id);
  if (field) return field.type;
  const known = [...new Set(declared.map((entry) => entry.id))].join(', ');
  throw new CliError(
    `${where} has no field '${id}'. ${known ? `It has: ${known}.` : 'It declares no fields.'}`,
  );
}

function jsonClauses(text: string): KnowledgeFieldClause[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CliError(
      `--filter is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return (Array.isArray(parsed) ? parsed : [parsed]).map((clause) => checked(clause, text));
}

function shortClause(
  text: string,
  declared: readonly Pick<KnowledgeField, 'id' | 'type'>[],
  where: string,
): KnowledgeFieldClause {
  const { absent, field, operator, value } = SHORT_FORM.exec(text.trim())?.groups ?? {};
  if (!field || (absent && operator)) {
    throw new CliError(
      `--filter '${text}' is not a clause. Write field=value, field!=value, field=from..to, field or !field.`,
    );
  }
  const type = fieldType(field, declared, where);
  if (!operator) return checked({ field, exists: !absent }, text);
  const test = valueTest(value ?? '', type, text);
  return checked(operator === '!=' ? { field, not: test } : { field, ...test }, text);
}

function valueTest(value: string, type: KnowledgeFieldType, text: string): object {
  if (type === 'date' || type === 'number') {
    const ends = value.split('..');
    if (ends.length === 2) {
      const [from, to] = ends.map((end) => end.trim());
      return {
        ...(from ? { from: readValue(from, type, text) } : {}),
        ...(to ? { to: readValue(to, type, text) } : {}),
      };
    }
  }
  return { in: value.split(',').map((entry) => readValue(entry.trim(), type, text)) };
}

function readValue(
  value: string,
  type: KnowledgeFieldType,
  text: string,
): string | number | boolean {
  if (value === '') throw new CliError(`--filter '${text}' has an empty value.`);
  if (type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number))
      throw new CliError(`--filter '${text}': '${value}' is not a number.`);
    return number;
  }
  if (type === 'boolean') {
    if (value !== 'true' && value !== 'false')
      throw new CliError(`--filter '${text}': '${value}' is not true or false.`);
    return value === 'true';
  }
  return value;
}

/**
 * The clause, or why it is not one. The schema is a union whose own message
 * says only that nothing matched, so the shape closest to the clause speaks.
 */
function checked(clause: unknown, text: string): KnowledgeFieldClause {
  const parsed = KnowledgeFieldClauseSchema.safeParse(clause);
  if (parsed.success) return parsed.data;
  const messages = parsed.error.issues.flatMap((issue) =>
    issue.code === 'invalid_union'
      ? issue.errors
          .filter((branch) => !branch.some(({ code }) => code === 'unrecognized_keys'))
          .flatMap((branch) => branch.map(({ message }) => message))
      : [issue.message],
  );
  throw new CliError(`--filter '${text}': ${messages[0] ?? 'this is not a clause'}`);
}
