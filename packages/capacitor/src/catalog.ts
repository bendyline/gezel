import { type MobileCatalogEntry, MobileCatalogSchema } from '@bendyline/gezel/mobile-providers';
import snapshot from './catalog.json';

/** The models a phone may download, with what a turn on each is tuned from. */
export const mobileCatalog: readonly MobileCatalogEntry[] = MobileCatalogSchema.parse(
  snapshot.models,
);
export const mobileCatalogVersion = snapshot.version;

/** The catalog entry an installed model was downloaded from; an imported file has none. */
export function catalogEntryFor(catalogId: string | undefined): MobileCatalogEntry | undefined {
  return catalogId
    ? mobileCatalog.find((entry) => entry.source.catalogId === catalogId)
    : undefined;
}
