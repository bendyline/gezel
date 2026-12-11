/**
 * The machine service runs with umask 077, so the folders it creates on the
 * way to a shared catalog (`knowledge/<publisher>/<catalog>/<version>/`) start
 * out 0700. Publishing must open every one of them, not only the catalog's own
 * folder: on 2026-12-06 a retail Mac answered EACCES on manifest.json because
 * `knowledge/` was still the service's alone.
 */

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createKnowledgeAssetsBroker,
  sharedKnowledgeVersionDir,
} from '@bendyline/gezel-inference/internal/machine-engine/knowledge-assets';
import { SHARED_ASSETS_ENV } from '@bendyline/gezel-inference/internal/models/storage-roots';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestCatalog } from '../knowledge/test-catalog-fixture.js';

let dir: string;
let sharedAssets: string;
let dropDir: string;
let expectedDigest: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-knowledge-publish-'));
  sharedAssets = join(dir, 'assets');
  dropDir = join(dir, 'drop');
  await mkdir(dropDir, { recursive: true });
  const archivePath = join(dropDir, 'test-notes-1.0.0.gezk');
  await buildTestCatalog({ outputPath: archivePath, workDir: join(dir, 'work') });
  expectedDigest = createHash('sha256')
    .update(await readFile(archivePath))
    .digest('hex');
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const mode = async (path: string) => (await stat(path)).mode & 0o777;

describe.skipIf(process.platform === 'win32')('shared knowledge publication', () => {
  it('opens every folder above the catalog, and repairs a store published before it did', async () => {
    const coordinate = {
      publisherId: 'gezel-tests',
      catalogId: 'test-notes',
      version: '1.0.0',
      expectedDigest,
    };
    const root = join(sharedAssets, 'knowledge');
    const target = sharedKnowledgeVersionDir(root, coordinate);
    const parents = [
      root,
      join(root, 'gezel-tests'),
      join(root, 'gezel-tests', 'test-notes'),
      join(root, 'gezel-tests', 'test-notes', '1.0.0'),
    ];
    for (const folder of parents) {
      await mkdir(folder, { recursive: true });
      await chmod(folder, 0o700);
    }
    const broker = createKnowledgeAssetsBroker({
      [SHARED_ASSETS_ENV]: sharedAssets,
      GEZEL_SYSTEM_SCOPE: '1',
      GEZEL_KNOWLEDGE_REGISTRY_DIR: dropDir,
    });

    expect(await broker.ensure(coordinate)).toEqual({ status: 'ready', path: target });
    for (const folder of [...parents, target]) expect(await mode(folder), folder).toBe(0o755);
    expect(await mode(join(target, 'manifest.json'))).toBe(0o644);
    expect(await mode(join(root, 'inventory.json'))).toBe(0o644);

    // A store left the way earlier releases left it: the next ensure, which
    // finds the catalog already there, opens it again.
    for (const folder of parents) await chmod(folder, 0o700);
    await chmod(join(target, 'manifest.json'), 0o600);
    await chmod(join(root, 'inventory.json'), 0o600);
    expect(await broker.ensure(coordinate)).toEqual({ status: 'ready', path: target });
    for (const folder of parents) expect(await mode(folder), folder).toBe(0o755);
    expect(await mode(join(target, 'manifest.json'))).toBe(0o644);
    expect(await mode(join(root, 'inventory.json'))).toBe(0o644);
  }, 60_000);
});
