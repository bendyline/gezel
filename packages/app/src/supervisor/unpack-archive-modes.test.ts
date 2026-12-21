import { mkdir as makeDirectory, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import * as tar from 'tar';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { unpackArchive } from './unpack-archive.js';

/**
 * What the unpacker asks for, recorded on the way to the real filesystem. A
 * mode Windows ignores is still the mode macOS and Linux would apply, so this
 * holds there too; `unpack-archive.test.ts` checks the result on POSIX.
 */
const asked = vi.hoisted(() => [] as Array<{ path: string; mode: unknown }>);

/** Holds finished writes back until `size` of them wait, then frees all at once. */
const barrier = vi.hoisted(() => ({ size: 0, waiting: [] as Array<() => void> }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    mkdir: (path: string, options?: { mode?: number }) => {
      asked.push({ path, mode: options?.mode });
      return real.mkdir(path, options);
    },
    writeFile: async (path: string, body: Buffer, options: { mode?: number }) => {
      asked.push({ path, mode: options.mode });
      await real.writeFile(path, body, options);
      if (barrier.size === 0) return;
      await new Promise<void>((resolve) => {
        barrier.waiting.push(resolve);
        if (barrier.waiting.length < barrier.size) return;
        barrier.size = 0;
        for (const free of barrier.waiting.splice(0)) free();
      });
    },
    open: (path: string, flags: string, mode: number) => {
      asked.push({ path, mode });
      return real.open(path, flags, mode);
    },
  };
});

let root: string;

beforeEach(async () => {
  root = join(await mkdtemp(join(tmpdir(), 'gezel-unpack-modes-')), 'root');
  await makeDirectory(root);
  asked.length = 0;
  barrier.size = 0;
  barrier.waiting.length = 0;
});

afterEach(async () => {
  await rm(join(root, '..'), { recursive: true, force: true });
});

function entry(path: string, type: string, mode: number, body = Buffer.alloc(0)): Buffer {
  const header = new tar.Header({
    path,
    type,
    mode,
    size: body.length,
    uid: 0,
    gid: 0,
    mtime: new Date(0),
  } as ConstructorParameters<typeof tar.Header>[0]);
  const block = Buffer.alloc(512);
  header.encode(block, 0);
  return Buffer.concat([block, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

/** Stored rather than squeezed, so a small piece of it unpacks to a small piece. */
const gzipped = (...blocks: Buffer[]) => gzipSync(Buffer.concat(blocks), { level: 0 });

const archive = gzipped(
  entry('./', 'Directory', 0o750),
  entry('dir', 'Directory', 0o750),
  entry('dir/inner', 'Directory', 0o500),
  entry('dir/inner/plain', 'File', 0o640, Buffer.from('x')),
  entry('dir/inner/run', 'File', 0o755, Buffer.from('#!')),
  entry('dir/setuid', 'File', 0o6755, Buffer.from('#!')),
  entry('dir/big', 'File', 0o600, Buffer.alloc(1024 * 1024 + 1)),
  entry('unlisted/file', 'File', 0o600, Buffer.from('x')),
  Buffer.alloc(1024),
);

const modes = () =>
  Object.fromEntries(
    asked
      .filter(({ path }) => path !== root)
      .map(({ path, mode }) => [relative(root, path).replace(/\\/g, '/'), mode]),
  );

it('asks for the modes the archive records', async () => {
  // In one piece and in many: headers and bodies then end in the middle of one.
  for (const source of [
    Readable.from([archive]),
    Readable.from(
      Array.from({ length: Math.ceil(archive.length / 500) }, (_, i) =>
        archive.subarray(i * 500, (i + 1) * 500),
      ),
    ),
  ]) {
    await unpackArchive({ source, root });
    expect(modes()).toEqual({
      dir: 0o750,
      // Its owner must be able to fill it.
      'dir/inner': 0o700,
      'dir/inner/plain': 0o640,
      'dir/inner/run': 0o755,
      'dir/setuid': 0o755,
      'dir/big': 0o600,
      unlisted: 0o777,
      'unlisted/file': 0o600,
    });
    await rm(root, { recursive: true });
    await makeDirectory(root);
    asked.length = 0;
  }
});

it('keeps a directory’s mode when its entry had to wait for room', async () => {
  // Fill every slot, so the directory after them waits, then finish all of the
  // writes in one tick. The directory must be recorded before the file inside
  // it is read, or the file makes it instead, with another mode.
  barrier.size = 32;
  await unpackArchive({
    source: Readable.from([
      gzipped(
        ...Array.from({ length: 32 }, (_, i) => entry(`f-${i}`, 'File', 0o644, Buffer.from('x'))),
        entry('late', 'Directory', 0o750),
        entry('late/file', 'File', 0o640, Buffer.from('x')),
        Buffer.alloc(1024),
      ),
    ]),
    root,
  });
  expect(modes()).toMatchObject({ late: 0o750, 'late/file': 0o640 });
});

it('asks for the caller’s modes when it names them', async () => {
  await unpackArchive({
    source: Readable.from([archive]),
    root,
    modes: { directory: 0o755, file: (archived) => (archived & 0o111 ? 0o755 : 0o644) },
  });
  expect(modes()).toEqual({
    dir: 0o755,
    'dir/inner': 0o755,
    'dir/inner/plain': 0o644,
    'dir/inner/run': 0o755,
    'dir/setuid': 0o755,
    'dir/big': 0o644,
    unlisted: 0o755,
    'unlisted/file': 0o644,
  });
});
