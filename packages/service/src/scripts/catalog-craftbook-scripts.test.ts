import { CatalogService } from '@bendyline/gezel-catalog';
import { validateCraftbookScripts } from '@bendyline/gezel-script-runtime/source';
import { expect, it } from 'vitest';

it('validates every active craftbook and project type script with the runtime save checks', async () => {
  const catalog = new CatalogService();
  const [books, apps] = await Promise.all([
    catalog.list('craftbook-template'),
    catalog.list('project-type'),
  ]);
  expect(books.length).toBeGreaterThan(0);
  const errors: string[] = [];
  for (const { manifest } of [...books, ...apps]) {
    if (
      (manifest.kind !== 'craftbook-template' && manifest.kind !== 'project-type') ||
      !manifest.scripts
    )
      continue;
    for (const { name, diagnostics } of validateCraftbookScripts(manifest.scripts)) {
      for (const diagnostic of diagnostics) {
        if (diagnostic.severity === 'error') {
          errors.push(`${manifest.id}@${manifest.version}/${name}: ${diagnostic.message}`);
        }
      }
    }
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

it('resolves the declared app and its project-scoped gate scripts for each workflow test', async () => {
  const catalog = new CatalogService();
  const books = await catalog.list('craftbook-template');
  for (const { manifest: book } of books) {
    if (book.kind !== 'craftbook-template') continue;
    const sidecar = await catalog.getCraftbookTestSpec(book.id, book.version);
    const type = sidecar?.spec.setup.projectType;
    if (!type) continue;
    const app = (await catalog.get('project-type', type.typeId))?.manifest;
    expect(app?.kind, `${book.id} needs ${type.typeId}`).toBe('project-type');
    if (app?.kind !== 'project-type') continue;
    for (const step of book.steps) {
      if (!step.gate || !('scripts' in step.gate)) continue;
      for (const ref of step.gate.scripts ?? []) {
        if ((ref.scope ?? 'project') !== 'project') continue;
        expect(
          app.scripts?.[ref.name],
          `${book.id}/${step.id} needs ${type.typeId}/${ref.name}`,
        ).toBeTruthy();
      }
    }
  }
}, 30_000);
