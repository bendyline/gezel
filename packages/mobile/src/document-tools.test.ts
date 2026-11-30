import { parseArtifactRef, parseConversionResult } from '@bendyline/docblocks/mcp';
import { type DocumentToolName, PortableStore } from '@bendyline/gezel/runtime';
import { describe, expect, it } from 'vitest';
import { MemoryFiles } from '../../core/src/runtime/test-files.js';
import { createDocumentTools } from './document-tools.js';

async function fixture() {
  const store = new PortableStore({ files: new MemoryFiles(), version: '1' });
  await store.ensureLayout();
  const tools = createDocumentTools(store);
  const owner = { id: 'estimate-chat', projectId: 'default' };
  const grants = new Set(['read_file', 'read_artifact', 'write_artifact']);
  const call = (name: DocumentToolName, args: Record<string, unknown>) =>
    tools.run(name, args, owner, grants);
  return { store, tools, owner, grants, call };
}
describe('bundled mobile document tools', () => {
  it('exports editable slides, spreadsheets, books and browser documents from the bundled registry', async () => {
    const { call } = await fixture();
    const { results } = (await call('convert_document', {
      source: {
        kind: 'markdown',
        markdown: '# Estimate\n\n| Item | Price |\n| --- | ---: |\n| Wiring | 175 |',
      },
      targets: ['pptx', 'xlsx', 'csv', 'epub', 'html', 'htmlzip', 'dbk', 'md'].map((format) => ({
        format,
      })),
    })) as { results: Array<{ artifact: { format: string; size: number } }> };
    expect(results).toHaveLength(8);
    for (const result of results) {
      expect(parseConversionResult(result)).toBeTruthy();
      expect(result.artifact.size).toBeGreaterThan(10);
    }
  });
  it('preserves a linked image from the same project and refuses a file from an ungranted root', async () => {
    const { store, call, tools, owner } = await fixture();
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rV0AAAAASUVORK5CYII=',
      ),
      (c) => c.charCodeAt(0),
    );
    await store.writeFileBytes('workspace', 'default', 'quotes/site.png', png);
    await store.writeFile(
      'workspace',
      'default',
      'quotes/estimate.md',
      '# Job site\n\n![Lighting fixture](site.png)',
    );
    const args = {
      source: { kind: 'file', rootId: 'workspace', path: 'quotes/estimate.md' },
      targets: [{ format: 'dbk' }],
    };
    await expect(
      tools.run('convert_document', args, owner, new Set(['read_artifact'])),
    ).rejects.toThrow(/readable/);
    const { results } = (await call('convert_document', args)) as {
      results: [{ sourceAssets: { path: string }[]; artifact: { uri: string } }];
    };
    expect(results[0].sourceAssets).toMatchObject([{ path: 'site.png', size: png.length }]);
    await call('save_artifact', {
      artifactUri: results[0].artifact.uri,
      destination: { rootId: 'artifacts', path: 'estimate.dbk' },
    });
    const { zipToContainer } = await import('@bendyline/squisq-formats/container');
    const archive = await store.readFileBytes('artifacts', 'default', 'estimate.dbk');
    const saved = await zipToContainer(new Uint8Array(archive!).buffer);
    expect(new Uint8Array((await saved.readFile('site.png'))!)).toEqual(png);
  });
  it('converts an estimate, saves exact Word and PDF bytes, and reopens the saved Word file', async () => {
    const { store, call, tools, owner, grants } = await fixture();
    await store.writeFile(
      'workspace',
      'default',
      'Estimate.md',
      '# Café lighting\n\nFixtures and labor: $175.00',
    );
    const { results } = (await call('convert_document', {
      source: { kind: 'file', rootId: 'workspace', path: 'Estimate.md' },
      targets: [{ format: 'docx' }, { format: 'pdf', pageSize: 'a4' }],
    })) as { results: { artifact: { uri: string; sha256: string; format: string } }[] };
    for (const result of results) {
      const { artifact } = result;
      expect(parseConversionResult(result)).toBeTruthy();
      expect(parseArtifactRef(artifact)).toBeTruthy();
      const path = `estimates/lighting.${artifact.format}`;
      const args = { artifactUri: artifact.uri, destination: { rootId: 'artifacts', path } };
      await expect(
        tools.run('save_artifact', args, { ...owner, id: 'another-chat' }, grants),
      ).rejects.toThrow(/another conversation/);
      await expect(tools.run('save_artifact', args, owner, new Set(['read_file']))).rejects.toThrow(
        /writable/,
      );
      await expect(call('save_artifact', args)).resolves.toMatchObject({ sha256: artifact.sha256 });
      await expect(call('save_artifact', args)).rejects.toThrow(/exists/);
      const bytes = (await store.readFileBytes('artifacts', 'default', path))!;
      if (artifact.format === 'pdf')
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
      else {
        expect([...bytes.subarray(0, 4)]).toEqual([80, 75, 3, 4]);
        const source = { kind: 'file', rootId: 'artifacts', path };
        const info = await call('inspect_document', { source });
        expect(info).toMatchObject({ sourceSha256: artifact.sha256 });
        expect(JSON.stringify(await call('preview_document', { source }))).toContain('$175.00');
        await store.writeFile('artifacts', 'default', path, 'An intervening edit');
        await expect(
          call('save_artifact', {
            ...args,
            destination: {
              ...args.destination,
              ifExists: 'replace',
              expectedSha256: artifact.sha256,
            },
          }),
        ).rejects.toThrow(/changed/);
      }
    }
  });
});
