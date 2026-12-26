import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGitInstalled, runGit } from '../git/git.js';
import { classifyFile } from './classify.js';
import { exifTakenAt, runWorkspaceContentIndex } from './content-indexer.js';
import { IndexStore } from './index-store.js';
import { extractCodeSymbols, extractMarkdownOutline } from './symbols.js';

/** Folders that are there and will not open. */
const locked = vi.hoisted(() => new Set<string>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readdir: (path: string, options: never) => {
      if (!locked.has(path)) return fs.readdir(path, options);
      return Promise.reject(Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }));
    },
  };
});

let dir: string;
let artifacts: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-ci-'));
  artifacts = await mkdtemp(join(tmpdir(), 'gezel-ci-artifacts-'));
});
afterEach(async () => {
  locked.clear();
  await rm(dir, { recursive: true, force: true });
  await rm(artifacts, { recursive: true, force: true });
});

it('runs native grammar compilation in the isolated integration lane', ({ task }) => {
  expect(task.file.projectName).toBe('integration');
});

describe('classifyFile', () => {
  it('classifies code, markdown, docs, images, and trivia', () => {
    expect(classifyFile('src/a.ts', 100)).toMatchObject({
      lang: 'typescript',
      kind: 'code',
      modality: 'code',
      trivial: false,
    });
    expect(classifyFile('README.md', 100)).toMatchObject({ kind: 'markdown', modality: 'text' });
    expect(classifyFile('deck.pptx', 100)).toMatchObject({ modality: 'doc', trivial: false });
    expect(classifyFile('photo.jpg', 100)).toMatchObject({ modality: 'image', trivial: false });
    // Web sources are code: without this a project's index.html fell to kind
    // 'other' — never reviewed, never security-scanned, excluded from every
    // coverage denominator while the status read "complete".
    expect(classifyFile('index.html', 100)).toMatchObject({
      lang: 'html',
      kind: 'code',
      modality: 'code',
      trivial: false,
    });
    expect(classifyFile('styles.css', 100)).toMatchObject({ lang: 'css', kind: 'code' });
    expect(classifyFile('App.vue', 100)).toMatchObject({ lang: 'vue', kind: 'code' });
    expect(classifyFile('pnpm-lock.yaml', 100).trivial).toBe(true);
    expect(classifyFile('app.min.js', 100).trivial).toBe(true);
    expect(classifyFile('huge.ts', 9_999_999).trivial).toBe(true);
  });
});

describe('isDenseBlob', () => {
  it('flags machine-generated blobs and spares normal files', async () => {
    const { isDenseBlob } = await import('./classify.js');
    expect(isDenseBlob(428 * 1024, 31)).toBe(true); // iconData.ts shape
    expect(isDenseBlob(400 * 1024, 8000)).toBe(false); // long but normal
    expect(isDenseBlob(50 * 1024, 3)).toBe(false); // dense but small
  });

  it('the indexer records a dense blob as trivial with no symbols or chunks', async () => {
    const bigLine = `export const data = "${'x'.repeat(200 * 1024)}";`;
    await writeFile(join(dir, 'iconData.ts'), `${bigLine}\nexport function decoy() {}\n`);
    await writeFile(join(dir, 'normal.ts'), 'export function fine() { return 1; }\n');
    await runWorkspaceContentIndex(dir, 'dense', artifacts);
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'dense',
      kind: 'workspace',
      rootPath: dir,
    }))!;
    expect(store.getFile('iconData.ts')?.trivial).toBe(true);
    expect(store.searchSymbols({ name: 'decoy' })).toHaveLength(0);
    expect(store.getFile('normal.ts')?.trivial).toBe(false);
    expect(store.searchSymbols({ name: 'fine' })).toHaveLength(1);
    // The enrichment work-list must not include the blob.
    expect(store.filesNeedingEnrichment(50).map((f) => f.path)).toEqual(['normal.ts']);
    store.close();
  });
});

describe('extractCodeSymbols (web-tree-sitter)', () => {
  it('extracts functions, classes, methods, and arrow consts from TS', async () => {
    const code = [
      'export function alpha(a: number) { return a; }',
      'export const gamma = (x: number) => x * 2;',
      'class Beta {',
      '  doThing() { return 1; }',
      '}',
      'interface Shape { area(): number; }',
    ].join('\n');
    const syms = await extractCodeSymbols('typescript', code);
    // Null only if web-tree-sitter is unavailable in this env; we expect it here.
    expect(syms).not.toBeNull();
    const byName = new Map(syms!.map((s) => [s.name, s]));
    expect(byName.get('alpha')).toMatchObject({ kind: 'function', lineStart: 1 });
    expect(byName.get('gamma')).toMatchObject({ kind: 'function', lineStart: 2 });
    expect(byName.get('Beta')).toMatchObject({ kind: 'class', lineStart: 3, lineEnd: 5 });
    expect(byName.get('doThing')).toMatchObject({ kind: 'method', parent: 'Beta' });
    expect(byName.get('Shape')).toMatchObject({ kind: 'interface' });
  });
});

describe('extractMarkdownOutline', () => {
  it('builds a heading outline with section line ranges', () => {
    const md = ['# Title', 'intro', '## A', 'a body', '## B', 'b body'].join('\n');
    const syms = extractMarkdownOutline(md);
    expect(syms.map((s) => s.name)).toEqual(['Title', 'A', 'B']);
    expect(syms[0]).toMatchObject({ kind: 'h1', lineStart: 1 });
    expect(syms[1]).toMatchObject({ kind: 'h2', lineStart: 3, lineEnd: 4 });
  });
});

describe('runWorkspaceContentIndex', () => {
  it('indexes a workspace, then a re-run is a no-op; deletes prune', async () => {
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'a.ts'), 'export function alpha() { return 1; }\n');
    await writeFile(join(dir, 'README.md'), '# Hello\nworld\n');

    const first = await runWorkspaceContentIndex(dir, 'col-1', artifacts);
    expect(first).not.toBeNull();
    expect(first!.scanned).toBeGreaterThanOrEqual(2);
    expect(first!.changed).toBeGreaterThanOrEqual(2);
    expect(first!.symbols).toBeGreaterThanOrEqual(2);

    // find_symbol-style lookup works against the persisted store.
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'col-1',
      kind: 'workspace',
      rootPath: dir,
    }))!;
    expect(store.searchSymbols({ name: 'alpha' })[0]).toMatchObject({
      filePath: 'src/a.ts',
      kind: 'function',
    });
    store.close();

    // Re-run with no edits → nothing changes.
    const second = await runWorkspaceContentIndex(dir, 'col-1', artifacts);
    expect(second!.changed).toBe(0);
    expect(second!.skipped).toBeGreaterThanOrEqual(2);

    // Delete a file → pruned on next run.
    await rm(join(dir, 'src', 'a.ts'));
    const third = await runWorkspaceContentIndex(dir, 'col-1', artifacts);
    expect(third!.removed).toBe(1);
  });

  it('does not put gitignored files into the content database', async () => {
    if (!(await isGitInstalled())) return;
    await runGit(['init', '-q'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await mkdir(join(dir, 'generated'), { recursive: true });
    await writeFile(join(dir, '.gitignore'), 'generated/\n');
    await writeFile(join(dir, 'src', 'visible.ts'), 'export const visible = true;\n');
    await writeFile(join(dir, 'generated', 'ignored.ts'), 'export const ignored = true;\n');

    await runWorkspaceContentIndex(dir, 'gitignore', artifacts);
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'gitignore',
      kind: 'workspace',
      rootPath: dir,
    }))!;
    expect(store.getFile('src/visible.ts')).toBeDefined();
    expect(store.getFile('generated/ignored.ts')).toBeUndefined();
    store.close();
  });

  it('makes plain-text bodies keyword-searchable during the static pass', async () => {
    await writeFile(
      join(dir, 'driving-notes.txt'),
      `${'general notes\n'.repeat(500)}zqLimitedSlipDifferentialTail\n`,
    );
    await runWorkspaceContentIndex(dir, 'text-search', artifacts);
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'text-search',
      kind: 'workspace',
      rootPath: dir,
    }))!;

    expect(store.searchDocs('zqLimitedSlipDifferentialTail')).toEqual([
      expect.objectContaining({ filePath: 'driving-notes.txt' }),
    ]);
    store.close();
  });

  it('re-extracts when content changes but mtime-only touches do not', async () => {
    await writeFile(join(dir, 'a.ts'), 'export function one() {}\n');
    await runWorkspaceContentIndex(dir, 'c', artifacts);

    // mtime-only touch: same content → no change.
    const future = new Date(Date.now() + 60_000);
    await utimes(join(dir, 'a.ts'), future, future);
    const touched = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(touched!.changed).toBe(0);

    // real edit → re-extract.
    await writeFile(join(dir, 'a.ts'), 'export function one() {}\nexport function two() {}\n');
    const edited = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(edited!.changed).toBe(1);
    expect(edited!.symbols).toBe(2);
  });

  it('an extractor-version bump forces one re-extract of code files only', async () => {
    await writeFile(join(dir, 'a.ts'), "import { x } from './b.js';\nexport const y = x;\n");
    await writeFile(join(dir, 'b.ts'), 'export const x = 1;\n');
    await writeFile(join(dir, 'README.md'), '# Hello\nworld\n');
    await runWorkspaceContentIndex(dir, 'c', artifacts);

    const dbPath = join(dir, '.gezel', 'index', 'index.db');
    const openStore = async () =>
      (await IndexStore.open(dbPath, { collectionId: 'c', kind: 'workspace', rootPath: dir }))!;

    // Simulate a pre-bindings install: wipe the recorded bindings and roll the
    // stamp back, as if the rows were written by an older extractor.
    let store = await openStore();
    expect(store.allImportsWithBindings().find((i) => i.raw === './b.js')?.bindings).toEqual([
      { name: 'x', local: 'x', kind: 'named' },
    ]);
    store.putImports('a.ts', store.getFile('a.ts')!.hash, [{ raw: './b.js' }]);
    store.setMeta('extractor_version', '1');
    store.close();

    // Zero content changes — the version mismatch alone re-extracts code files.
    const forced = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(forced!.changed).toBeGreaterThanOrEqual(2); // a.ts + b.ts, not README
    expect(forced!.docsConverted).toBe(0);

    store = await openStore();
    expect(store.allImportsWithBindings().find((i) => i.raw === './b.js')?.bindings).toEqual([
      { name: 'x', local: 'x', kind: 'named' },
    ]);
    expect(store.getMeta('extractor_version')).toBeDefined();
    store.close();

    // Next run is a normal no-op again.
    const settled = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(settled!.changed).toBe(0);
  });
});

describe('shadow tree GC', () => {
  it('sweeps orphaned companion dirs and keeps live ones', async () => {
    // A doc whose source is alive (conversion outcome irrelevant — the bytes
    // are not a real docx) and an orphan with no source at all.
    await mkdir(join(dir, 'docs'), { recursive: true });
    await writeFile(join(dir, 'docs', 'live.docx'), 'not-really-a-docx');
    const liveCompanion = join(artifacts, 'shadow', 'docs', 'live.docx_files');
    const orphanCompanion = join(artifacts, 'shadow', 'docs', 'gone.docx_files');
    await mkdir(liveCompanion, { recursive: true });
    await writeFile(join(liveCompanion, 'live.md'), 'stale but live');
    await mkdir(orphanCompanion, { recursive: true });
    await writeFile(join(orphanCompanion, 'gone.md'), 'orphan');

    await runWorkspaceContentIndex(dir, 'c', artifacts);

    expect(existsSync(liveCompanion)).toBe(true);
    expect(existsSync(orphanCompanion)).toBe(false);
  });

  it('deleting a doc source removes its companion dir with the DB row', async () => {
    await writeFile(join(dir, 'spec.docx'), 'bytes');
    const companion = join(artifacts, 'shadow', 'spec.docx_files');
    await mkdir(companion, { recursive: true });
    await writeFile(join(companion, 'spec.md'), 'converted');
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(existsSync(companion)).toBe(true);

    await rm(join(dir, 'spec.docx'));
    const pruned = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(pruned!.removed).toBe(1);
    expect(existsSync(companion)).toBe(false);
  });

  it('never writes converted docs into the workspace .gezel/files tree', async () => {
    await writeFile(join(dir, 'spec.docx'), 'bytes');
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(existsSync(join(dir, '.gezel', 'files'))).toBe(false);
  });
});

describe('unconvertible doc formats', () => {
  it('a doc format with no importer indexes a name stub instead of vanishing', async () => {
    await writeFile(join(dir, 'meeting-notes.odt'), 'odf-bytes');
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'c',
      kind: 'workspace',
      rootPath: dir,
    }))!;
    expect(store.getMetadata('meeting-notes.odt')['doc:convert']).toBe('unsupported');
    // Findable by filename words — previously these files had zero chunks,
    // making them the only workspace content invisible to search entirely.
    const hits = store.searchDocs('meeting notes', 5);
    expect(hits.some((h) => h.filePath === 'meeting-notes.odt')).toBe(true);
    store.close();
  });
});

describe('capped walk', () => {
  it('a capped walk indexes what it saw but never prunes rows or sweeps shadows', async () => {
    // Full pass first: three sources, one with a shadow companion, plus a
    // genuine orphan companion the sweep would normally remove.
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n');
    await writeFile(join(dir, 'b.ts'), 'export const b = 2;\n');
    await writeFile(join(dir, 'spec.docx'), 'bytes');
    const companion = join(artifacts, 'shadow', 'spec.docx_files');
    await mkdir(companion, { recursive: true });
    await writeFile(join(companion, 'spec.md'), 'converted');
    const orphan = join(artifacts, 'shadow', 'gone.docx_files');
    await mkdir(orphan, { recursive: true });
    await writeFile(join(orphan, 'gone.md'), 'orphan');
    const full = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(full!.scanned).toBe(3);
    // The full pass swept the orphan; reseed it to prove the capped pass
    // skips the sweep entirely rather than sparing live dirs by luck.
    await mkdir(orphan, { recursive: true });
    await writeFile(join(orphan, 'gone.md'), 'orphan');

    // Capped pass: only 2 of 3 files are walked. Whichever fell past the cap
    // must keep its DB row, its shadow companion must survive, and the orphan
    // sweep must not run at all.
    const capped = await runWorkspaceContentIndex(dir, 'c', artifacts, { maxFiles: 2 });
    expect(capped!.scanned).toBe(2);
    expect(capped!.removed).toBe(0);
    const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
      collectionId: 'c',
      kind: 'workspace',
      rootPath: dir,
    }))!;
    expect(store.allFiles()).toHaveLength(3);
    store.close();
    expect(existsSync(companion)).toBe(true);
    expect(existsSync(orphan)).toBe(true);

    // A later uncapped pass reconciles normally: the orphan goes, live stays.
    const settled = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(settled!.removed).toBe(0);
    expect(existsSync(companion)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
  });
});

describe('a folder that would not open', () => {
  it('keeps its rows and conversions until a pass can read it again', async () => {
    await mkdir(join(dir, 'docs'));
    await writeFile(join(dir, 'docs', 'spec.docx'), 'bytes');
    await writeFile(join(dir, 'gone.ts'), 'export const a = 1;\n');
    const companion = join(artifacts, 'shadow', 'docs', 'spec.docx_files');
    await mkdir(companion, { recursive: true });
    await writeFile(join(companion, 'spec.md'), 'converted');
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    const indexed = async () => {
      const store = (await IndexStore.open(join(dir, '.gezel', 'index', 'index.db'), {
        collectionId: 'c',
        kind: 'workspace',
        rootPath: dir,
      }))!;
      const paths = store.allFiles().map((f) => f.path);
      store.close();
      return paths;
    };

    locked.add(join(dir, 'docs'));
    await rm(join(dir, 'gone.ts'));
    const partial = await runWorkspaceContentIndex(dir, 'c', artifacts);
    expect(partial!.removed).toBe(1);
    expect(await indexed()).toEqual(['docs/spec.docx']);
    expect(existsSync(join(companion, 'spec.md'))).toBe(true);

    locked.clear();
    await rm(join(dir, 'docs', 'spec.docx'));
    expect((await runWorkspaceContentIndex(dir, 'c', artifacts))!.removed).toBe(1);
    expect(await indexed()).toEqual([]);
    expect(existsSync(companion)).toBe(false);
  });
});

describe('image metadata version bump', () => {
  // Minimal valid PNG header declaring 800x600.
  const png = (seed: number) =>
    Buffer.concat([
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x03, 0x20, 0x00, 0x00, 0x02, 0x58, 0x08, 0x02, 0x00, 0x00, 0x00,
      ]),
      Buffer.alloc(8, seed),
    ]);
  const dbPath = () => join(dir, '.gezel', 'index', 'index.db');
  const openStore = async () =>
    (await IndexStore.open(dbPath(), { collectionId: 'c', kind: 'workspace', rootPath: dir }))!;

  it('re-reads each photo once even when every walk is capped', async () => {
    for (const n of [1, 2, 3]) await writeFile(join(dir, `p${n}.png`), png(n));
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    let store = await openStore();
    store.setMeta('image_meta_version', '2');
    store.close();

    // A library past the file cap: every walk stops short, so the version
    // stamp cannot be written, and each pass used to re-read every photo.
    let rereads = 0;
    for (let pass = 0; pass < 3; pass++) {
      rereads += (await runWorkspaceContentIndex(dir, 'c', artifacts, { maxFiles: 2 }))!.changed;
    }
    store = await openStore();
    expect(store.getMeta('image_meta_version')).toBe('2');
    store.close();

    // A complete walk re-reads only what the capped ones never reached.
    rereads += (await runWorkspaceContentIndex(dir, 'c', artifacts))!.changed;
    expect(rereads).toBe(3);
    store = await openStore();
    expect(store.getMeta('image_meta_version')).not.toBe('2');
    store.close();
    expect((await runWorkspaceContentIndex(dir, 'c', artifacts))!.changed).toBe(0);
  });

  it('starts over when the version moves again after a downgrade', async () => {
    await writeFile(join(dir, 'p1.png'), png(1));
    await runWorkspaceContentIndex(dir, 'c', artifacts);
    for (const version of ['2', '1']) {
      const store = await openStore();
      store.setMeta('image_meta_version', version);
      store.close();
      expect((await runWorkspaceContentIndex(dir, 'c', artifacts))!.changed).toBe(1);
    }
  });
});

describe('exifTakenAt', () => {
  it('reads the camera time and refuses the all-zero placeholder', () => {
    expect(exifTakenAt('2019:07:04 18:22:01')).toBe('2019-07-04T18:22:01');
    expect(exifTakenAt('0000:00:00 00:00:00')).toBeUndefined();
    expect(exifTakenAt('2019:13:04 18:22:01')).toBeUndefined();
    expect(exifTakenAt(undefined)).toBeUndefined();
  });
});
