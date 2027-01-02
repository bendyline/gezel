import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeField } from '@bendyline/gezk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMarkdownCatalog } from './load.js';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezk-mdadapter-'));
  await mkdir(join(dir, 'Woodworking', 'Joinery'), { recursive: true });
  await mkdir(join(dir, 'Metals'), { recursive: true });
  await mkdir(join(dir, '.hidden'), { recursive: true });
  await writeFile(
    join(dir, 'welcome.md'),
    '# Welcome\n\nThis is the intro paragraph for the corpus.\n',
  );
  await writeFile(
    join(dir, 'Woodworking', 'planes.md'),
    '---\ntitle: Hand Planes\nsummary: A survey of bench planes.\naliases: plane, jack plane\n---\n# Ignored Heading\n\nBody text about planes.\n',
  );
  await writeFile(
    join(dir, 'Woodworking', 'Joinery', 'dovetails.md'),
    '# Dovetail Joints\n\nTails and pins.\n',
  );
  await writeFile(join(dir, 'Metals', 'copper.md'), 'No heading here, just prose.\n');
  await writeFile(join(dir, '.hidden', 'skipped.md'), '# Skipped\n');
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadMarkdownCatalog', () => {
  it('derives the topic tree from folders and a root topic for loose files', async () => {
    const source = await loadMarkdownCatalog(dir, { language: 'en' });
    const byId = new Map(source.topics.map((t) => [t.id, t]));
    expect(byId.get('general')?.name).toBe('General');
    expect(byId.get('woodworking')?.parentId).toBeUndefined();
    expect(byId.get('joinery')?.parentId).toBe('woodworking');
    expect(byId.get('metals')).toBeDefined();
    expect(byId.has('hidden')).toBe(false);
  });

  it('maps files to documents with path ids, titles, and front matter', async () => {
    const source = await loadMarkdownCatalog(dir, { language: 'en' });
    const byId = new Map(source.documents.map((d) => [d.id, d]));
    expect(byId.size).toBe(4);

    const welcome = byId.get('welcome');
    expect(welcome?.title).toBe('Welcome');
    expect(welcome?.topicPath).toEqual(['general']);
    expect(welcome?.summary).toContain('intro paragraph');

    const planes = byId.get('Woodworking/planes');
    expect(planes?.title).toBe('Hand Planes');
    expect(planes?.summary).toBe('A survey of bench planes.');
    expect(planes?.aliases).toEqual(['plane', 'jack plane']);
    expect(planes?.markdown).not.toContain('title: Hand Planes');
    expect(planes?.topicPath).toEqual(['woodworking']);

    const dovetails = byId.get('Woodworking/Joinery/dovetails');
    expect(dovetails?.topicPath).toEqual(['woodworking', 'joinery']);

    const copper = byId.get('Metals/copper');
    expect(copper?.title).toBe('copper');
  });

  it('is deterministic across runs', async () => {
    const a = await loadMarkdownCatalog(dir, { language: 'en' });
    const b = await loadMarkdownCatalog(dir, { language: 'en' });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('skips image files and missing-image warnings while keeping alt text and document links', async () => {
    const root = join(dir, 'skip-images');
    await mkdir(root);
    await writeFile(
      join(root, 'page.md'),
      [
        '# Page',
        '',
        'Before ![Logo](logo.png) after.',
        '![Missing](missing.png) ![Remote](https://example.test/image.png)',
        '[Other](other.md)',
        '',
        '~~~md',
        '![Example](missing.png)',
        '~~~',
      ].join('\n'),
    );
    await writeFile(join(root, 'other.md'), '# Other\n');
    // A directory at the image path proves the adapter never tries to read it.
    await mkdir(join(root, 'logo.png'));
    const warnings: string[] = [];
    const source = await loadMarkdownCatalog(root, {
      language: 'en',
      skipImages: true,
      uri: { publisherId: 'gezel-tests', catalogId: 'skip-images' },
      onWarning: (message) => warnings.push(message),
    });
    expect(source.assets).toEqual([]);
    expect(warnings).toEqual([]);
    const body = source.documents.find((doc) => doc.id === 'page')?.markdown;
    expect(body).toContain('Before Logo after.');
    expect(body).toContain('Missing Remote');
    expect(body).toContain('[Other](knowledge://gezel-tests/skip-images/other)');
    expect(body).toContain('![Example](missing.png)');
  });

  it('reads values for declared fields, and leaves `fields` alone without any', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gezk-mdadapter-fields-'));
    const fields: KnowledgeField[] = [
      { id: 'manuals.product', type: 'keyword', many: true, name: 'Product' },
      { id: 'manuals.published', type: 'date', name: 'Published' },
      { id: 'manuals.pages', type: 'number', name: 'Pages' },
    ];
    const page = async (...lines: string[]) => {
      await writeFile(join(root, 'page.md'), ['---', ...lines, '---', '# Page', ''].join('\n'));
      return loadMarkdownCatalog(root, { language: 'en', fields });
    };
    try {
      const { documents } = await page(
        'fields:',
        '  manuals.product: [k2, 12]',
        '  manuals.published: 2019',
        '  manuals.pages: 48',
        'glaze: ash',
      );
      expect(documents[0]?.fields).toEqual({
        'manuals.product': ['12', 'k2'],
        'manuals.published': '2019',
        'manuals.pages': 48,
      });
      expect(documents[0]?.meta).toEqual({ glaze: 'ash' });
      const none = await page('fields: { manuals.product: [] }');
      expect(none.documents[0]?.fields).toEqual({ 'manuals.product': [] });

      await expect(page('fields: { glaze: ash }')).rejects.toThrow(
        /page.md: front matter gives a value for 'glaze', which the catalog does not declare/,
      );
      await expect(page('fields: { manuals.pages: many }')).rejects.toThrow(
        /page.md: field 'manuals.pages': "many" is not a number/,
      );
      await expect(page('fields:', '  manuals.published:')).rejects.toThrow(
        /write \[\] for "none"/,
      );
      await expect(page('fields: [k2]')).rejects.toThrow(/must map field ids to values/);

      await page('fields: { glaze: ash }').catch(() => undefined);
      const plain = await loadMarkdownCatalog(root, { language: 'en' });
      expect(plain.documents[0]).not.toHaveProperty('fields');
      expect(plain.documents[0]?.meta).toEqual({ fields: { glaze: 'ash' } });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects an empty tree', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'gezk-mdadapter-empty-'));
    try {
      await expect(loadMarkdownCatalog(empty, { language: 'en' })).rejects.toThrow(/no Markdown/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
