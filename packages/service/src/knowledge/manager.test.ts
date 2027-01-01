import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInProcessCatalogHost } from '@bendyline/gezel-inference/internal/knowledge/catalog-host';
import type { KnowledgeInstallEvent } from '@bendyline/gezel-inference/internal/knowledge/install';
import {
  KnowledgeManager,
  KnowledgeNotFoundError,
} from '@bendyline/gezel-inference/internal/knowledge/manager';
import { knowledgeCatalogVersionDir } from '@bendyline/gezel/paths';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestCatalog, testHashVector } from './test-catalog-fixture.js';

let dir: string;
let home: string;
let archivePath: string;
let manager: KnowledgeManager;

async function runInstall(m: KnowledgeManager, path: string): Promise<KnowledgeInstallEvent[]> {
  const { jobId } = m.startInstall({ kind: 'file', path });
  const events: KnowledgeInstallEvent[] = [];
  await new Promise<void>((resolve) => {
    const unsub = m.subscribeJob(jobId, (event) => {
      events.push(event);
      if (event.type === 'done' || event.type === 'error') {
        unsub?.();
        resolve();
      }
    });
    if (!unsub) resolve();
  });
  return events;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-manager-'));
  home = join(dir, 'home');
  archivePath = join(dir, 'test-notes-1.0.0.gezk');
  await buildTestCatalog({ outputPath: archivePath, workDir: join(dir, 'work') });
  manager = new KnowledgeManager({ home, host: await createInProcessCatalogHost() });
  await manager.start();
}, 60_000);

afterAll(async () => {
  await manager.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('KnowledgeManager', () => {
  it('installs a catalog from a file and mounts it', async () => {
    const events = await runInstall(manager, archivePath);
    const done = events.find((e) => e.type === 'done');
    expect(done, JSON.stringify(events)).toBeDefined();
    const list = await manager.list();
    expect(list.length).toBe(1);
    expect(list[0]?.ref.catalogId).toBe('test-notes');
    expect(list[0]?.enabled).toBe(true);
    expect(list[0]?.mounted).toBe(true);
    expect(list[0]?.documents).toBe(2);
    // The hash-embed profile is not the daemon's embedder → FTS-only.
    expect(list[0]?.vectorCompatible).toBe(false);
  });

  it('serves the shipped TOC and document bodies', async () => {
    const topics = await manager.topics('test-notes');
    expect(topics.map((t) => t.name).sort()).toEqual(['Finishing', 'Joinery']);
    const page = await manager.documentsPage('test-notes', { topicId: 'joinery' });
    expect(page.total).toBe(1);
    const doc = await manager.getDocument('test-notes', 'dovetails');
    expect(doc?.markdown).toContain('Tails and pins');
  });

  it('installs and browses shared TOC references without duplicating documents or citations', async () => {
    const path = join(dir, 'shared-toc.gezk');
    await buildTestCatalog({
      outputPath: path,
      workDir: join(dir, 'shared-toc-work'),
      id: 'shared-toc',
      withSharedToc: true,
    });
    const local = new KnowledgeManager({
      home: join(dir, 'shared-toc-home'),
      host: await createInProcessCatalogHost(),
    });
    await local.start();
    try {
      const events = await runInstall(local, path);
      expect(
        events.some((e) => e.type === 'done'),
        JSON.stringify(events),
      ).toBe(true);
      const listing = await local.documentsPage('shared-toc', { topicId: 'finishing' });
      expect(listing.documents.map((d) => d.id)).toEqual(['dovetails', 'shellac']);
      expect(listing.documents[0]?.topicId).toBe('finishing');
      expect((await local.documentsPage('shared-toc', {})).total).toBe(2);
      const topic = (await local.topics('shared-toc')).find((t) => t.id === 'finishing');
      expect(topic?.totalDocumentCount).toBe(2);
      const read = await local.getDocument('shared-toc', listing.documents[0]?.id ?? '');
      expect(read?.markdown).toContain('Tails and pins');
      const citation = await local.resolveCitation('knowledge://gezel-tests/shared-toc/dovetails');
      expect(citation.ok && citation.markdown).toBe(read?.markdown);
    } finally {
      await local.stop();
    }
  });

  it("returns an article's other passages when asked, after its best one", async () => {
    const path = join(dir, 'sections.gezk');
    await buildTestCatalog({
      outputPath: path,
      workDir: join(dir, 'sections-work'),
      id: 'sections',
      withSections: true,
    });
    const local = new KnowledgeManager({
      home: join(dir, 'sections-home'),
      host: await createInProcessCatalogHost(),
    });
    await local.start();
    try {
      const events = await runInstall(local, path);
      expect(
        events.some((e) => e.type === 'done'),
        JSON.stringify(events),
      ).toBe(true);
      const passagesOf = (results: { documentId?: string; uri?: string }[]) =>
        results.filter((r) => r.documentId === 'hand-cut').map((r) => r.uri);
      const one = await local.searchUnified('dovetail', { vector: null, maxResults: 10 });
      expect(passagesOf(one)).toHaveLength(1);
      const several = await local.searchUnified('dovetail', {
        vector: null,
        maxResults: 10,
        chunksPerDocument: 3,
      });
      const uris = passagesOf(several);
      expect(uris.length).toBeGreaterThan(1);
      expect(uris.length).toBeLessThanOrEqual(3);
      expect(new Set(uris).size).toBe(uris.length);
      expect(uris.every((uri) => /#chunk=[0-9a-f]{32}$/.test(uri ?? ''))).toBe(true);
    } finally {
      await local.stop();
    }
  });

  it('fills a search scoped to one catalog past the per-catalog cap', async () => {
    const path = join(dir, 'variants.gezk');
    await buildTestCatalog({
      outputPath: path,
      workDir: join(dir, 'variants-work'),
      id: 'variants',
      dovetailVariants: 12,
    });
    const local = new KnowledgeManager({
      home: join(dir, 'variants-home'),
      host: await createInProcessCatalogHost(),
    });
    await local.start();
    try {
      const events = await runInstall(local, path);
      expect(
        events.some((e) => e.type === 'done'),
        JSON.stringify(events),
      ).toBe(true);
      const results = await local.searchUnified('dovetail', {
        vector: null,
        maxResults: 20,
        catalogs: ['variants'],
      });
      expect(results.length).toBe(13);
    } finally {
      await local.stop();
    }
  });

  it('answers explicit search with cited knowledge results', async () => {
    const results = await manager.searchUnified('dovetail corner joint', {
      vector: null,
      maxResults: 10,
    });
    expect(results.length).toBeGreaterThan(0);
    const hit = results[0];
    expect(hit?.kind).toBe('knowledge');
    expect(hit?.catalogId).toBe('test-notes');
    expect(hit?.uri).toMatch(/^knowledge:\/\/gezel-tests\/test-notes\//);
    expect(hit?.retrievalSource).toBe('knowledge');
  });

  it('resolves a citation from a search hit to its passage, and refuses made-up ones', async () => {
    const [hit] = await manager.searchUnified('dovetail corner joint', {
      vector: null,
      maxResults: 5,
    });
    const uri = hit?.uri ?? '';
    expect(uri).toMatch(/#chunk=[0-9a-f]{32}$/);
    const cited = await manager.resolveCitation(uri);
    expect(cited.ok).toBe(true);
    if (cited.ok) {
      expect(cited.chunk?.documentId).toBe('dovetails');
      expect(cited.chunk?.text.length).toBeGreaterThan(0);
    }
    const passage = await manager.getPassage(
      'test-notes',
      'dovetails',
      uri.split('#chunk=')[1] ?? '',
    );
    expect(passage?.text).toBe(cited.ok ? cited.chunk?.text : undefined);
    expect(passage?.lineEnd).toBeGreaterThanOrEqual(passage?.lineStart ?? 0);

    const article = await manager.resolveCitation(uri.split('#')[0] ?? '');
    expect(article.ok && article.markdown).toContain('Tails and pins');
    expect(
      await manager.resolveCitation(uri.replace(/#chunk=.*/, `#chunk=${'0'.repeat(32)}`)),
    ).toEqual({ ok: false, reason: 'no-passage' });
    expect(
      await manager.resolveCitation('knowledge://gezel-tests/test-notes/invented-joint'),
    ).toEqual({ ok: false, reason: 'no-document' });
    expect(await manager.resolveCitation('knowledge://someone-else/test-notes/dovetails')).toEqual({
      ok: false,
      reason: 'catalog-not-installed',
    });
    expect(await manager.resolveCitation('knowledge://nope')).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await manager.getPassage('test-notes', 'dovetails', '0'.repeat(32))).toBeNull();
  });

  it('semantic path reranks with the exact-vector query', async () => {
    // The fixture profile is not vector-compatible with the daemon embedder,
    // so the manager must refuse the vector and still answer via FTS.
    const chunkText = 'Tails and pins interlock to form a strong corner joint';
    const results = await manager.searchUnified(chunkText, {
      vector: testHashVector(chunkText),
      maxResults: 5,
    });
    expect(results.some((r) => r.documentId === 'dovetails')).toBe(true);
    expect(results.every((r) => typeof r.relevance === 'number')).toBe(true);
  });

  it('project policy off/selected filters the active catalogs', async () => {
    const withPolicy = new KnowledgeManager({
      home,
      host: await createInProcessCatalogHost(),
      projectPolicy: async (projectId) =>
        projectId === 'off-project'
          ? { mode: 'off' }
          : projectId === 'selected-project'
            ? { mode: 'selected', refs: [{ publisherId: 'gezel-tests', catalogId: 'test-notes' }] }
            : null,
    });
    await withPolicy.start();
    try {
      const off = await withPolicy.searchUnified('dovetail', {
        vector: null,
        maxResults: 5,
        projectId: 'off-project',
      });
      expect(off).toEqual([]);
      const selected = await withPolicy.searchUnified('dovetail', {
        vector: null,
        maxResults: 5,
        projectId: 'selected-project',
      });
      expect(selected.length).toBeGreaterThan(0);
    } finally {
      await withPolicy.stop();
    }
  });

  it('runs the deep checks once for the same bytes, and hashes them at every start', async () => {
    const stampNow = () => manager.registry.find('gezel-tests', 'test-notes')?.deepVerified;
    const stamp = stampNow();
    expect(stamp).toMatch(/^\d+:[0-9a-f]{64}$/);

    /** Start a second manager on the same home and say how it validated. */
    const startAgain = async (change?: (m: KnowledgeManager) => void) => {
      const host = await createInProcessCatalogHost();
      const deep: (boolean | undefined)[] = [];
      const validate = host.validate.bind(host);
      host.validate = (rootDir, goDeep) => {
        deep.push(goDeep);
        return validate(rootDir, goDeep);
      };
      const again = new KnowledgeManager({ home, host });
      change?.(again);
      await again.start();
      const status = (await again.list()).find((c) => c.ref.catalogId === 'test-notes');
      const stored = again.registry.find('gezel-tests', 'test-notes')?.deepVerified;
      await again.stop();
      return { deep, mounted: status?.mounted, stored };
    };

    expect(await startAgain()).toEqual({ deep: [false], mounted: true, stored: stamp });
    // No stamp, or one from older checks: looked at in full, and stamped again.
    const forgotten = await startAgain((m) =>
      m.registry.setDeepVerified('gezel-tests', 'test-notes', '0:older'),
    );
    expect(forgotten).toEqual({ deep: [true], mounted: true, stored: stamp });
    expect(await startAgain()).toEqual({ deep: [false], mounted: true, stored: stamp });
  });

  it('quarantines a corrupted catalog on remount with a reason', async () => {
    const entry = manager.registry.find('gezel-tests', 'test-notes');
    expect(entry).not.toBeNull();
    const rootDir = knowledgeCatalogVersionDir(
      home,
      'gezel-tests',
      'test-notes',
      '1.0.0',
      entry?.ref.contentDigest ?? '',
    );
    const routerPath = join(rootDir, 'index', 'router.db');
    // Unmount first — the mounted database holds a read lock on Windows.
    await manager.setEnabled('test-notes', false);
    const original = Buffer.from(await readFile(routerPath));
    const corrupted = Buffer.from(original);
    corrupted[Math.floor(corrupted.length / 2)] =
      (corrupted[Math.floor(corrupted.length / 2)] as number) ^ 0xff;
    await writeFile(routerPath, corrupted);

    await manager.setEnabled('test-notes', true);
    const list = await manager.list();
    const status = list.find((c) => c.ref.catalogId === 'test-notes');
    expect(status?.enabled).toBe(false);
    expect(status?.disabledReason).toMatch(/file:|verification/);
    expect(status?.mounted).toBe(false);

    // Repair and re-enable — quarantine is recoverable.
    await writeFile(routerPath, original);
    await manager.setEnabled('test-notes', true);
    const healed = (await manager.list()).find((c) => c.ref.catalogId === 'test-notes');
    expect(healed?.enabled).toBe(true);
    expect(healed?.mounted).toBe(true);
  });

  it('remove unmounts, forgets, and deletes the private bytes', async () => {
    expect(await manager.remove('test-notes')).toBe(true);
    expect((await manager.list()).length).toBe(0);
    const results = await manager.searchUnified('dovetail', { vector: null, maxResults: 5 });
    expect(results).toEqual([]);
    expect(await manager.remove('test-notes')).toBe(false);
  });
});

describe('KnowledgeManager — per-profile query embedding', () => {
  let profileDir: string;
  let profileHome: string;
  let profileManager: KnowledgeManager;
  const embedded: string[] = [];
  /** A test may steer the vector arm at a chosen text while the query text says something else. */
  let embedOverride: ((text: string) => number[]) | null = null;
  /** While set, the query model is still loading: every embed waits on it. */
  let embedGate: Promise<void> | null = null;

  beforeAll(async () => {
    profileDir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-profile-'));
    profileHome = join(profileDir, 'home');
    const { MULTILINGUAL_E5_SMALL_1 } = await import('@bendyline/gezel-knowledge');
    const archive = join(profileDir, 'e5-notes-1.0.0.gezk');
    await buildTestCatalog({
      outputPath: archive,
      workDir: join(profileDir, 'work'),
      id: 'e5-notes',
      embeddingProfile: MULTILINGUAL_E5_SMALL_1,
    });
    profileManager = new KnowledgeManager({
      home: profileHome,
      host: await createInProcessCatalogHost(),
      embedQueryForProfile: async (text, profile, opts) => {
        if (opts?.localFilesOnly) embedded.push(`cached:${text}`);
        embedded.push(`${profile.id}:${text}`);
        if (embedGate) await embedGate;
        return embedOverride ? embedOverride(text) : testHashVector(text);
      },
    });
    await profileManager.start();
    await runInstall(profileManager, archive);
  }, 60_000);

  afterAll(async () => {
    await profileManager?.stop();
    await rm(profileDir, { recursive: true, force: true });
  });

  it('mounts a registered foreign profile in profile mode, not keyword-only', async () => {
    const status = (await profileManager.list()).find((c) => c.ref.catalogId === 'e5-notes');
    expect(status?.mounted).toBe(true);
    expect(status?.semanticSearch).toBe('profile');
    expect(status?.vectorCompatible).toBe(true);
  });

  it('embeds the query with the catalog profile and reaches the vector path', async () => {
    // The hash embedder gives the exact stored vector back for the exact
    // embed input the compiler built: passage prefix + title header + text.
    // Read the stored chunk through the host to rebuild that input verbatim.
    const stored = (
      await profileManager.host.search({
        query: 'dovetail',
        shardBudget: 6,
        finalK: 24,
        includeChunkFts: true,
        catalogKeys: ['gezel-tests/e5-notes'],
      })
    ).chunks.find((hit) => hit.documentId === 'dovetails');
    expect(stored).toBeDefined();
    if (!stored) return;
    const path = stored.headingPath.filter((h) => h !== stored.title);
    const header = path.length > 0 ? `${stored.title}\n${path.join(' > ')}\n` : `${stored.title}\n`;
    const embedInput = `passage: ${header}${stored.text}`;
    const results = await profileManager.searchUnified(embedInput, {
      vector: null,
      maxResults: 5,
    });
    expect(embedded.some((e) => e.startsWith('multilingual-e5-small@1:'))).toBe(true);
    const dovetails = results.find((r) => r.documentId === 'dovetails');
    expect(dovetails).toBeDefined();
    expect(dovetails?.relevance).toBe(1);
  });

  it('falls back to the keyword arms when the catalog refuses the query vector', async () => {
    // A query one dimension short is what an embedder that ignored a
    // profile's truncation looks like from the catalog's side.
    embedOverride = () => new Array<number>(383).fill(1 / Math.sqrt(383));
    try {
      const results = await profileManager.searchUnified('Shellac', {
        vector: null,
        maxResults: 5,
      });
      expect(results.map((r) => r.documentId)).toContain('shellac');
    } finally {
      embedOverride = null;
    }
  });

  it('propagates the app retrieval policy to catalog embedding models', async () => {
    await profileManager.searchUnified('dovetail', {
      vector: null,
      maxResults: 5,
      localModelsOnly: true,
    });
    expect(embedded).toContain('cached:dovetail');
  });

  it('fuses the arms: two lexical arms naming a document outrank a lone vector hit', async () => {
    // Steer the vector arm at the dovetails chunk (its exact stored embed
    // input) while the query TEXT names shellac, which the doc-title arm
    // and the chunk-body arm both find. Under the old cosine-first order the
    // steered chunk sat on top at relevance 1.0 and shellac trailed at 0.6.
    const stored = (
      await profileManager.host.search({
        query: 'dovetail',
        shardBudget: 6,
        finalK: 24,
        includeChunkFts: true,
        catalogKeys: ['gezel-tests/e5-notes'],
      })
    ).chunks.find((hit) => hit.documentId === 'dovetails');
    expect(stored).toBeDefined();
    if (!stored) return;
    const path = stored.headingPath.filter((h) => h !== stored.title);
    const header = path.length > 0 ? `${stored.title}\n${path.join(' > ')}\n` : `${stored.title}\n`;
    const dovetailsInput = `passage: ${header}${stored.text}`;
    embedOverride = () => testHashVector(dovetailsInput);
    try {
      const results = await profileManager.searchUnified('Shellac', {
        vector: null,
        maxResults: 5,
      });
      expect(results.map((r) => r.documentId)).toEqual(['shellac', 'dovetails']);
      // One entry per document, with the chunk that named it as the snippet.
      expect(results[0]?.snippet).toContain('dries fast');
      expect(results[0]?.relevance).toBe(1);
      expect(results[1]?.relevance).toBeCloseTo(11 / 12, 6);
      expect(results[1]?.snippet).toContain('Tails and pins');
    } finally {
      embedOverride = null;
    }
  });

  describe('vector floors and arm labels', () => {
    /** The dovetails chunk's exact embed input, so a steered query vector lands on it. */
    async function dovetailsEmbedInput(): Promise<string> {
      const stored = (
        await profileManager.host.search({
          query: 'dovetail',
          shardBudget: 6,
          finalK: 24,
          includeChunkFts: true,
          catalogKeys: ['gezel-tests/e5-notes'],
        })
      ).chunks.find((hit) => hit.documentId === 'dovetails');
      if (!stored) throw new Error('fixture chunk missing');
      const path = stored.headingPath.filter((h) => h !== stored.title);
      const header =
        path.length > 0 ? `${stored.title}\n${path.join(' > ')}\n` : `${stored.title}\n`;
      return `passage: ${header}${stored.text}`;
    }

    /** Search 'Shellac' with the vector arm steered at dovetails, under a given floor. */
    async function steeredSearch(floor: number | null) {
      const input = await dovetailsEmbedInput();
      const manager = new KnowledgeManager({
        home: profileHome,
        host: await createInProcessCatalogHost(),
        embedQueryForProfile: async () => testHashVector(input),
        vectorFloors: { floorFor: () => floor },
      });
      await manager.start();
      try {
        return await manager.searchUnified('Shellac', { vector: null, maxResults: 5 });
      } finally {
        await manager.stop();
      }
    }

    it('labels a hit `vector` with its similarity when it clears a measured floor', async () => {
      const results = await steeredSearch(0.5);
      const dovetails = results.find((r) => r.documentId === 'dovetails');
      expect(dovetails?.arm).toBe('vector');
      expect(dovetails?.similarity).toBeGreaterThan(0.9);
      // Shellac was found by its title and body text only.
      const shellac = results.find((r) => r.documentId === 'shellac');
      expect(shellac?.arm).toBe('fts');
      expect(shellac?.similarity).toBeUndefined();
    });

    it('drops a vector hit under its floor: it neither ranks nor appears', async () => {
      // The fixture's hash vectors are not unit length, so its "cosine" can
      // exceed 1; an infinite floor is unreachable whatever the scale.
      const results = await steeredSearch(Number.POSITIVE_INFINITY);
      expect(results.map((r) => r.documentId)).toEqual(['shellac']);
    });

    it('keeps an unmeasured profile ranking by vector, labelled `fts` so injection wants grounding', async () => {
      // A profile with no recorded floor (every registered one has one today).
      const results = await steeredSearch(null);
      const dovetails = results.find((r) => r.documentId === 'dovetails');
      expect(dovetails).toBeDefined();
      expect(dovetails?.arm).toBe('fts');
      expect(dovetails?.similarity).toBeUndefined();
    });
  });

  it('a document every arm names comes first, once', async () => {
    const results = await profileManager.searchUnified('Dovetail Joints', {
      vector: null,
      maxResults: 5,
    });
    expect(results[0]?.documentId).toBe('dovetails');
    expect(new Set(results.map((r) => r.documentId)).size).toBe(results.length);
  });

  it('answers keyword-only when the query model misses the embed budget', async () => {
    let release = (): void => {};
    embedGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const results = await profileManager.searchUnified('dovetail', {
        vector: null,
        maxResults: 5,
        queryEmbedBudgetMs: 20,
      });
      expect(results.some((r) => r.documentId === 'dovetails')).toBe(true);
    } finally {
      embedGate = null;
      release();
    }
  });
});

describe('KnowledgeManager — search model download progress', () => {
  let progressDir: string;

  beforeAll(async () => {
    progressDir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-progress-'));
  });

  afterAll(async () => {
    await rm(progressDir, { recursive: true, force: true });
  });

  it('streams the profile model download as embedder bytes before done', async () => {
    const { MULTILINGUAL_E5_SMALL_1 } = await import('@bendyline/gezel-knowledge');
    const archive = join(progressDir, 'e5-progress-1.0.0.gezk');
    await buildTestCatalog({
      outputPath: archive,
      workDir: join(progressDir, 'work'),
      id: 'e5-progress',
      embeddingProfile: MULTILINGUAL_E5_SMALL_1,
    });
    const progressManager = new KnowledgeManager({
      home: join(progressDir, 'home'),
      host: await createInProcessCatalogHost(),
      embedQueryForProfile: async (text, _profile, opts) => {
        opts?.onDownloadProgress?.({ bytesDone: 100, bytesTotal: 300 });
        await new Promise((resolve) => setTimeout(resolve, 300));
        opts?.onDownloadProgress?.({ bytesDone: 300, bytesTotal: 300 });
        return testHashVector(text);
      },
    });
    await progressManager.start();
    try {
      const events = await runInstall(progressManager, archive);
      const embedder = events.flatMap((e) =>
        e.type === 'progress' && e.phase === 'embedder' ? [[e.bytesDone, e.bytesTotal]] : [],
      );
      expect(embedder).toEqual([
        [0, 0],
        [100, 300],
        [300, 300],
      ]);
      const models = events.flatMap((e) =>
        e.type === 'progress' && e.phase === 'embedder' ? [e.searchModel] : [],
      );
      expect(models).toEqual(
        Array(3).fill({
          profileId: MULTILINGUAL_E5_SMALL_1.id,
          repo: MULTILINGUAL_E5_SMALL_1.model.repo,
        }),
      );
      expect(events.at(-1)?.type).toBe('done');
    } finally {
      await progressManager.stop();
    }
  }, 60_000);

  it('finishes the catalog install with a warning when optional profile prewarm stalls', async () => {
    const { MULTILINGUAL_E5_SMALL_1 } = await import('@bendyline/gezel-knowledge');
    const archive = join(progressDir, 'e5-timeout-1.0.0.gezk');
    await buildTestCatalog({
      outputPath: archive,
      workDir: join(progressDir, 'timeout-work'),
      id: 'e5-timeout',
      embeddingProfile: MULTILINGUAL_E5_SMALL_1,
    });
    const timeoutManager = new KnowledgeManager({
      home: join(progressDir, 'timeout-home'),
      host: await createInProcessCatalogHost(),
      profilePrewarmTimeoutMs: 10,
      embedQueryForProfile: async () => new Promise<number[]>(() => {}),
    });
    await timeoutManager.start();
    try {
      const events = await runInstall(timeoutManager, archive);
      const done = events.at(-1);
      expect(done).toMatchObject({ type: 'done' });
      expect(done && 'warning' in done ? done.warning : undefined).toMatch(/prewarm exceeded 10ms/);
    } finally {
      await timeoutManager.stop();
    }
  });
});

describe('KnowledgeManager with a registered profile id whose pins differ', () => {
  let pinDir: string;
  let pinManager: KnowledgeManager;
  const embedded: string[] = [];

  beforeAll(async () => {
    pinDir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-pin-'));
    const { MULTILINGUAL_E5_SMALL_1 } = await import('@bendyline/gezel-knowledge');
    // Same id, same repo and revision — but produced from the fp16 graph. A
    // reader that matched on id alone would search it with fp32 vectors.
    const archive = join(pinDir, 'e5-fp16-notes-1.0.0.gezk');
    await buildTestCatalog({
      outputPath: archive,
      workDir: join(pinDir, 'work'),
      id: 'e5-fp16-notes',
      embeddingProfile: {
        ...MULTILINGUAL_E5_SMALL_1,
        model: {
          ...MULTILINGUAL_E5_SMALL_1.model,
          onnxFile: 'onnx/model_fp16.onnx',
          onnxDigest: `sha256:${'f'.repeat(64)}`,
        },
      },
    });
    pinManager = new KnowledgeManager({
      home: join(pinDir, 'home'),
      host: await createInProcessCatalogHost(),
      embedQueryForProfile: async (text, profile) => {
        embedded.push(`${profile.id}:${text}`);
        return testHashVector(text);
      },
    });
    await pinManager.start();
    await runInstall(pinManager, archive);
  }, 60_000);

  afterAll(async () => {
    await pinManager?.stop();
    await rm(pinDir, { recursive: true, force: true });
  });

  it('mounts keyword-only and never embeds a query for it', async () => {
    const status = (await pinManager.list()).find((c) => c.ref.catalogId === 'e5-fp16-notes');
    expect(status?.mounted).toBe(true);
    expect(status?.semanticSearch).toBe('keyword-only');
    expect(status?.vectorCompatible).toBe(false);
    const results = await pinManager.searchUnified('dovetail', { vector: null, maxResults: 5 });
    expect(embedded).toEqual([]);
    expect(results.some((r) => r.documentId === 'dovetails')).toBe(true);
  });
});

describe('KnowledgeManager asset access', () => {
  beforeAll(async () => {
    // The first describe removed the catalog; mount it again for this one.
    await runInstall(manager, archivePath);
  });

  it('refuses assets of catalogs that are not mounted', async () => {
    await expect(manager.readAsset('nope', 'assets/mark.png')).rejects.toBeInstanceOf(
      KnowledgeNotFoundError,
    );
    await expect(manager.assets('nope')).rejects.toBeInstanceOf(KnowledgeNotFoundError);
  });

  it('reports no assets for a catalog that ships none', async () => {
    expect(await manager.assets('test-notes')).toEqual([]);
    expect(await manager.readAsset('test-notes', 'assets/mark.png')).toBeNull();
  });
});

describe('radius discovery and project scope', () => {
  it('deduplicates regional copies before pagination, binds cursors, and filters before search', async () => {
    let mode: 'inherit' | 'off' = 'inherit';
    const local = new KnowledgeManager({
      home: join(dir, 'spatial-home'),
      host: await createInProcessCatalogHost(),
      projectPolicy: async () => ({ mode }),
      bundledHandboekArchive: null,
    });
    await local.start();
    try {
      for (const id of ['regional-a', 'regional-b']) {
        const path = join(dir, `${id}.gezk`);
        await buildTestCatalog({
          id,
          outputPath: path,
          workDir: join(dir, `${id}-work`),
          withLocations: true,
          withArticleIds: true,
        });
        expect((await runInstall(local, path)).some((e) => e.type === 'done')).toBe(true);
      }
      const request = {
        spatial: { latitude: 47.6062, longitude: -122.3321, radiusMeters: 50_000 },
        limit: 1,
      };
      const first = await local.nearby(request, 'project');
      expect(first.total).toBe(2);
      expect(first.documents[0]?.id).toBe('wikipedia-1');
      const second = await local.nearby({ ...request, cursor: first.nextCursor }, 'project');
      expect(second.documents[0]?.id).toBe('wikipedia-2');
      expect(second.nextCursor).toBeUndefined();
      await expect(
        local.nearby(
          {
            ...request,
            spatial: { ...request.spatial, radiusMeters: 1 },
            cursor: first.nextCursor,
          },
          'project',
        ),
      ).rejects.toThrow('stale');
      expect(
        (
          await local.searchUnified('corner joint', {
            vector: null,
            maxResults: 10,
            spatial: request.spatial,
            catalogs: ['regional-b'],
          })
        ).every((hit) => hit.catalogId === 'regional-b' && hit.distanceMeters !== undefined),
      ).toBe(true);
      expect((await local.nearby({ ...request, catalogs: [] }, 'project')).total).toBe(0);
      const both = ['regional-a', 'regional-b'];
      const { places, more } = await local.places({ spatial: request.spatial, limit: 10 }, both);
      expect(more).toBe(false);
      // Two catalogs hold both articles; each is one place, with where it is and what it is.
      expect(places.map((place) => place.uri.split('/').at(-1)).sort()).toEqual([
        'wikipedia-1',
        'wikipedia-2',
      ]);
      expect(places.find((place) => place.title === 'Dovetail Joints')).toMatchObject({
        description: 'Interlocking corner joinery.',
        topic: { id: 'joinery', name: 'Joinery' },
        location: { id: 'seattle', latitude: 47.6062, longitude: -122.3321 },
        distanceMeters: 0,
      });
      expect(
        (await local.places({ spatial: request.spatial, limit: 10 }, ['regional-b'])).places.every(
          (place) => place.catalogId === 'regional-b',
        ),
      ).toBe(true);
      expect(await local.places({ spatial: request.spatial, limit: 1 }, both)).toMatchObject({
        places: [expect.anything()],
        more: true,
      });
      expect((await local.places({ spatial: request.spatial, limit: 10 }, [])).places).toEqual([]);
      mode = 'off';
      expect((await local.nearby(request, 'project')).total).toBe(0);
      await expect(
        local.nearby({ ...request, cursor: first.nextCursor }, 'project'),
      ).rejects.toThrow('stale');
      expect(
        await local.searchUnified('corner joint', {
          vector: null,
          maxResults: 10,
          spatial: request.spatial,
          projectId: 'project',
        }),
      ).toEqual([]);
    } finally {
      await local.stop();
    }
  });
});
