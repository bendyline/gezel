import {
  type Craftbook,
  CraftbookSchema,
  validateCraftbookFanout,
  validateCraftbookScriptRefs,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import type { Store } from '../fs/store.js';

/**
 * Save a new plan under an id nothing else answers to. Ids come from names,
 * and a name used twice wrote over the first plan; every name without a Latin
 * letter gives the same id. The catalog's ids count as taken too, because a
 * plan of the person's hides the catalog plan it shares one with.
 */
export async function saveNewPlan(
  { store, catalog }: { store: Store; catalog: CatalogService },
  book: Craftbook,
  options: { projectId?: string } = {},
): Promise<Craftbook> {
  const saved = await store.createCraftbook(book, {
    ...options,
    isTaken: async (id) => (await catalog.get('craftbook-template', id).catch(() => null)) !== null,
  });
  return saved!;
}

/**
 * Why a plan put together from another one would not work, or could not be read
 * back: a script or a fan-out its steps name is not in it, or the schema its
 * reader uses refuses it.
 */
export function newPlanProblems(book: Craftbook): string[] {
  const parsed = CraftbookSchema.safeParse(book);
  return [
    ...new Set([
      ...validateCraftbookScriptRefs({ ...book, scripts: book.scripts ?? {} }),
      ...validateCraftbookFanout(book),
      ...(parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)),
    ]),
  ];
}
