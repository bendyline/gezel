import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGitInstalled, runGit } from '../git/git.js';
import { writeCloudPlaceholder } from '../test-support/cloud-placeholder.js';
import { discoverWorkspaceFiles, isUnderUnread, looksCloudOnly } from './file-walk.js';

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

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-walk-'));
});
afterEach(async () => {
  locked.clear();
  await rm(dir, { recursive: true, force: true });
});

async function seedPicturesFolder(): Promise<void> {
  await mkdir(join(dir, 'Photos Library.photoslibrary', 'originals', '0'), { recursive: true });
  await writeFile(join(dir, 'Photos Library.photoslibrary', 'originals', '0', 'IMG_1.heic'), 'x');
  await mkdir(join(dir, 'Old.photolibrary', 'Masters'), { recursive: true });
  await writeFile(join(dir, 'Old.photolibrary', 'Masters', 'IMG_2.jpg'), 'x');
  await mkdir(join(dir, 'Trips'), { recursive: true });
  await writeFile(join(dir, 'Trips', 'beach.jpg'), 'x');
}

describe('discoverWorkspaceFiles', () => {
  it("skips a photo app's library package in a plain folder", async () => {
    await seedPicturesFolder();
    const { files } = await discoverWorkspaceFiles(dir, { maxFiles: 100 });
    expect(files.map((f) => f.path)).toEqual(['Trips/beach.jpg']);
  });

  it('skips the library package in a git listing too', async () => {
    if (!(await isGitInstalled())) return;
    await seedPicturesFolder();
    await runGit(['init', '-q'], { cwd: dir });
    const { files } = await discoverWorkspaceFiles(dir, { maxFiles: 100 });
    expect(files.map((f) => f.path)).toEqual(['Trips/beach.jpg']);
  });

  // AppleDouble files carry an image extension but hold no image: the vision
  // engine refused each one three times (2026-10-08).
  it('skips OS and sync droppings, in a plain folder and a git listing', async () => {
    await writeFile(join(dir, 'IMG_0001.JPEG'), 'x');
    await writeFile(join(dir, '._IMG_0001.JPEG'), 'x');
    await writeFile(join(dir, '.DS_Store'), 'x');
    await writeFile(join(dir, '~$notes.docx'), 'x');
    expect((await discoverWorkspaceFiles(dir, { maxFiles: 100 })).files.map((f) => f.path)).toEqual(
      ['IMG_0001.JPEG'],
    );
    if (!(await isGitInstalled())) return;
    await runGit(['init', '-q'], { cwd: dir });
    expect((await discoverWorkspaceFiles(dir, { maxFiles: 100 })).files.map((f) => f.path)).toEqual(
      ['IMG_0001.JPEG'],
    );
  });

  it('flags a file whose bytes are not on disk', async () => {
    await writeFile(join(dir, 'local.jpg'), Buffer.alloc(64 * 1024, 1));
    await writeCloudPlaceholder(join(dir, 'in-icloud.jpg'), 64 * 1024);

    const { files } = await discoverWorkspaceFiles(dir, { maxFiles: 100 });
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.cloudOnly ?? false]));
    expect(byPath).toEqual({ 'local.jpg': false, 'in-icloud.jpg': true });
  });
});

describe('what a walk could not read', () => {
  it('names a folder that would not open, and a workspace that is not there', async () => {
    await mkdir(join(dir, 'notes', 'old'), { recursive: true });
    await writeFile(join(dir, 'notes', 'old', 'a.md'), 'x');
    await writeFile(join(dir, 'b.md'), 'x');
    expect((await discoverWorkspaceFiles(dir, { maxFiles: 100 })).unread).toEqual([]);

    locked.add(join(dir, 'notes', 'old'));
    const walk = await discoverWorkspaceFiles(dir, { maxFiles: 100 });
    expect(walk.files.map((f) => f.path)).toEqual(['b.md']);
    expect(walk.unread).toEqual(['notes/old']);

    // An unplugged drive is not a folder someone emptied.
    const unplugged = await discoverWorkspaceFiles(join(dir, 'gone'), { maxFiles: 100 });
    expect(unplugged).toEqual({ files: [], capped: false, unread: [''] });
  });

  it('covers what is below such a folder, and not its neighbors', () => {
    expect(isUnderUnread('notes/old/a.md', ['notes/old'])).toBe(true);
    expect(isUnderUnread('notes/old', ['notes/old'])).toBe(true);
    expect(isUnderUnread('notes/older.md', ['notes/old'])).toBe(false);
    expect(isUnderUnread('b.md', [''])).toBe(true);
    expect(isUnderUnread('b.md', [])).toBe(false);
  });
});

describe('looksCloudOnly', () => {
  it('needs a real size with nothing allocated', () => {
    expect(looksCloudOnly({ size: 2_000_000, blocks: 0 })).toBe(true);
    expect(looksCloudOnly({ size: 2_000_000, blocks: 3912 })).toBe(false);
    // Tiny files can be stored inline with no blocks of their own.
    expect(looksCloudOnly({ size: 900, blocks: 0 })).toBe(false);
    expect(looksCloudOnly({ size: 0, blocks: 0 })).toBe(false);
    // A platform that reports no block count never claims a placeholder.
    expect(looksCloudOnly({ size: 2_000_000 })).toBe(false);
  });
});
