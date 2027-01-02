/**
 * Typed fields across several catalogs. Each catalog declares its own and they
 * sign up to no shared schema: the same id with the same type is the same
 * field, and values are compared exactly. A catalog that cannot answer a
 * question is left out of it and named, so that "not searched" never reads as
 * "nothing found". Platform-neutral, like unified-search.ts.
 */
import {
  type KnowledgeCountsRequestSchema,
  type KnowledgeCountsResponse,
  type KnowledgeField,
  type KnowledgeFieldFilter,
  type KnowledgeFieldInfo,
  type KnowledgeFieldType,
  type KnowledgeNotSearched,
  unansweredFields,
} from '@bendyline/gezel';
import type { KnowledgeCatalogHost } from './catalog-host.js';

/** What this module reads of a mounted catalog. */
export interface FieldCatalog {
  key: string;
  ref: { publisherId: string; catalogId: string };
  /** Empty for a catalog older than format 0.9. */
  fields: readonly KnowledgeField[];
}

const leftOut = (catalog: FieldCatalog, fields: string[]): KnowledgeNotSearched => ({
  publisherId: catalog.ref.publisherId,
  catalogId: catalog.ref.catalogId,
  fields,
});

/** The catalogs that have every field a filter asks for, and the rest by name. */
export function answeringCatalogs<Catalog extends FieldCatalog>(
  catalogs: readonly Catalog[],
  filter: KnowledgeFieldFilter | undefined,
): { catalogs: Catalog[]; notSearched: KnowledgeNotSearched[] } {
  const answering: Catalog[] = [];
  const notSearched: KnowledgeNotSearched[] = [];
  for (const catalog of catalogs) {
    const missing = filter ? unansweredFields(catalog.fields, filter) : [];
    if (missing.length) notSearched.push(leftOut(catalog, missing));
    else answering.push(catalog);
  }
  return { catalogs: answering, notSearched };
}

/** Every field the catalogs declare, each id and type once, in the order they declare them. */
export function declaredFields(catalogs: readonly FieldCatalog[]): KnowledgeFieldInfo[] {
  const fields = new Map<string, KnowledgeFieldInfo>();
  for (const { ref, fields: declared } of catalogs) {
    const from = { publisherId: ref.publisherId, catalogId: ref.catalogId };
    for (const { id, type, name, description, many } of declared) {
      const key = `${type} ${id}`;
      const known = fields.get(key);
      if (!known) {
        fields.set(key, {
          id,
          type,
          name,
          ...(description ? { description } : {}),
          ...(many ? { many } : {}),
          catalogs: [from],
        });
        continue;
      }
      known.catalogs.push(from);
      if (many) known.many = true;
    }
  }
  return [...fields.values()];
}

/**
 * The type to count when catalogs declare one id with several: what most of
 * them mean, then what the first of them means. Only a date can be counted by
 * period, which settles it too.
 */
function countedType(
  catalogs: readonly FieldCatalog[],
  field: string,
  period: 'year' | 'month' | undefined,
): KnowledgeFieldType | null {
  const votes = new Map<KnowledgeFieldType, number>();
  for (const catalog of catalogs) {
    const type = catalog.fields.find((entry) => entry.id === field)?.type;
    if (type && (!period || type === 'date')) votes.set(type, (votes.get(type) ?? 0) + 1);
  }
  let best: KnowledgeFieldType | null = null;
  for (const [type, count] of votes) {
    if (!best || count > (votes.get(best) ?? 0)) best = type;
  }
  return best;
}

/**
 * How many documents have each value of a field, added up by value over the
 * catalogs that have it. A document in two catalogs counts in both.
 */
export async function countFieldValues(
  host: Pick<KnowledgeCatalogHost, 'fieldCounts'>,
  catalogs: readonly FieldCatalog[],
  request: Omit<ReturnType<(typeof KnowledgeCountsRequestSchema)['parse']>, 'catalogs'>,
): Promise<KnowledgeCountsResponse> {
  const { field, period, filter } = request;
  const type = countedType(answeringCatalogs(catalogs, filter).catalogs, field, period);
  const counted: FieldCatalog[] = [];
  const notSearched: KnowledgeNotSearched[] = [];
  for (const catalog of catalogs) {
    const missing = new Set(filter ? unansweredFields(catalog.fields, filter) : []);
    const declared = catalog.fields.find((entry) => entry.id === field);
    if (!declared || (type && declared.type !== type) || (period && declared.type !== 'date')) {
      missing.add(field);
    }
    if (missing.size) notSearched.push(leftOut(catalog, [...missing]));
    else counted.push(catalog);
  }
  const counts = await host.fieldCounts(
    counted.map(({ key }) => key),
    request,
  );
  return { field, type, ...counts, notSearched };
}
