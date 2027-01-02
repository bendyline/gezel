/**
 * Typed knowledge fields for a model: the filter it writes, and how fields,
 * counts and left-out catalogs read as text. The HTTP contract is core's
 * schemas/knowledge.ts.
 */
import {
  type KnowledgeCountsResponse,
  type KnowledgeFieldFilter,
  KnowledgeFieldFilterSchema,
  type KnowledgeFieldInfo,
  type KnowledgeNotSearched,
} from '@bendyline/gezel';
import { z } from 'zod';

const bound = z.union([z.string(), z.number()]).optional();
const test = {
  in: z
    .array(z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('Any of these values.'),
  from: bound.describe('A date (2019, 2019-04) or number, included.'),
  to: bound,
};
/**
 * Flatter than the contract, whose union of clause shapes costs 2,300
 * characters in the tool list of every session, and this 600.
 * `readKnowledgeFilter` holds what a model wrote to the contract.
 */
export const KnowledgeFilterInputSchema = z
  .array(
    z.object({
      field: z.string().describe('A field id from `knowledge_fields`.'),
      ...test,
      not: z.object(test).optional().describe('Everything but this.'),
      exists: z.boolean().optional(),
    }),
  )
  .max(16)
  .optional()
  .describe(
    'Keep only knowledge articles whose typed fields meet every clause, e.g. [{"field":"manuals.product","in":["k2"]},{"field":"manuals.published","from":"2019"}].',
  );

export function readKnowledgeFilter(
  input: z.infer<typeof KnowledgeFilterInputSchema>,
): KnowledgeFieldFilter | undefined {
  if (!input?.length) return undefined;
  const parsed = KnowledgeFieldFilterSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const clause = input[Number(parsed.error.issues[0]?.path[0] ?? 0)];
  throw new Error(
    `filter: this clause cannot be read: ${JSON.stringify(clause)}. Name one field and ask one thing of it: "in" with values of one type, "from" and/or "to" with dates or numbers in order, "not" with either of those, or "exists" with true or false. Dates are YYYY, YYYY-MM or YYYY-MM-DD.`,
  );
}

/** Said beside every filtered answer, so that an absence there is not taken for "none match". */
export function notSearchedText(notSearched: readonly KnowledgeNotSearched[] | undefined): string {
  if (!notSearched?.length) return '';
  const catalogs = notSearched.map(({ catalogId, fields }) =>
    fields.length
      ? `${catalogId} (no ${fields.join(', ')} to filter by)`
      : `${catalogId} (could not be opened)`,
  );
  return `Not searched: ${catalogs.join('; ')}.`;
}

const number = (count: number): string => count.toLocaleString('en-US');

export function knowledgeFieldsText(fields: readonly KnowledgeFieldInfo[]): string {
  if (fields.length === 0) return 'The knowledge catalogs here declare no typed fields.';
  return fields
    .map(({ id, type, name, description, many, catalogs }) => {
      const about = description ? `: ${description}` : '';
      const where = catalogs.map(({ catalogId }) => catalogId).join(', ');
      return `${id} (${type}${many ? ', may have several' : ''}) — ${name}${about} [${where}]`;
    })
    .join('\n');
}

export function knowledgeCountsText(counts: KnowledgeCountsResponse): string {
  const left = notSearchedText(counts.notSearched);
  if (!counts.type) {
    return [`No knowledge catalog here can count ${counts.field}.`, left]
      .filter(Boolean)
      .join('\n');
  }
  const silent = counts.documents - counts.answered - counts.none;
  return [
    `${counts.field}: ${number(counts.documents)} articles; ${number(counts.answered)} have a value, ${number(counts.none)} say they have none, ${number(silent)} do not say.`,
    ...counts.values.map(
      ({ value, name, documents }) =>
        `${String(value)}${name ? ` (${name})` : ''}: ${number(documents)}`,
    ),
    counts.more ? 'There are more values; raise `limit` or add a filter.' : '',
    left,
  ]
    .filter(Boolean)
    .join('\n');
}
