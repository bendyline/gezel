import { BundledSource } from '@bendyline/gezel-catalog';
import type { CraftbookTemplateSummary } from './types.ts';

export async function loadCraftbookTemplates(): Promise<CraftbookTemplateSummary[]> {
  // The legacy index omits step tool policies. Audit what this build actually launches.
  const entries = await new BundledSource().list('craftbook-template');
  return entries
    .flatMap(({ manifest }) =>
      manifest.kind === 'craftbook-template'
        ? [{ ...manifest, triggers: manifest.triggers ?? [] }]
        : [],
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function loadCraftbookTemplateMap(): Promise<Map<string, CraftbookTemplateSummary>> {
  const templates = await loadCraftbookTemplates();
  return new Map(templates.map((template) => [template.id, template]));
}
