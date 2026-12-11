import { type ChatModelManifest, findSettingsDonorByName, modelNameKey } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { CatalogService } from './service.js';
import { BundledSource } from './source.js';

/**
 * A model on a model server borrows the settings of the catalog entry for the
 * same model by name (`findSettingsDonorByName`). Against the pinned catalog:
 * every curated entry's own id, and its Ollama tag, must lead back to an entry
 * for the same model, never to a namesake of another size or variant.
 */
describe('settings by model name, against the bundled catalog', () => {
  it("leads every curated entry's own names back to the same model", async () => {
    const service = new CatalogService([new BundledSource()]);
    const curated = (await service.list('chat-model'))
      .filter((item) => item.sourceId !== 'imported' && item.manifest.kind === 'chat-model')
      .map((item) => item.manifest as ChatModelManifest);
    expect(curated.length).toBeGreaterThan(10);
    const wrong: string[] = [];
    for (const manifest of curated) {
      for (const name of [manifest.id, manifest.ollama?.tag]) {
        if (!name) continue;
        const donor = findSettingsDonorByName(curated, name);
        if (donor && modelNameKey(donor.id) !== modelNameKey(manifest.id)) {
          wrong.push(`${name} -> ${donor.id}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('leads every curated id back to that build, whose settings can differ from its siblings', async () => {
    const service = new CatalogService([new BundledSource()]);
    const curated = (await service.list('chat-model'))
      .filter((item) => item.sourceId !== 'imported' && item.manifest.kind === 'chat-model')
      .map((item) => item.manifest as ChatModelManifest);
    const elsewhere = curated
      .map((manifest) => [manifest.id, findSettingsDonorByName(curated, manifest.id)?.id] as const)
      .filter(([id, donor]) => donor !== id)
      .map(([id, donor]) => `${id} -> ${donor ?? 'nothing'}`);
    expect(elsewhere).toEqual([]);
  });
});
