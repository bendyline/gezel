import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type UnpackedEntry, unpackArchive } from './unpack-archive.js';

const posixOnly = process.platform === 'win32' ? it.skip : it;

let scratch: string;
let root: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'gezel-unpack-'));
  root = join(scratch, 'root');
  await mkdir(root);
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function inventory(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const path = relative(dir, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) found[path] = `symlink ${await readlink(full)}`;
      else if (entry.isDirectory()) {
        found[`${path}/`] = 'directory';
        await walk(full);
      } else {
        found[path] = createHash('sha256')
          .update(await readFile(full))
          .digest('hex');
      }
    }
  }
  await walk(dir);
  return found;
}

interface RawEntry {
  path: string;
  type?: string;
  /** A type letter tar does not define. */
  typeCode?: string;
  body?: string | Buffer;
  linkpath?: string;
  mode?: number;
}

/** An archive byte for byte, so it can say what no packer would write. */
function rawArchive(entries: RawEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? '');
    const header = new tar.Header({
      path: entry.path,
      type: entry.type ?? 'File',
      size: body.length,
      mode: entry.mode ?? 0o644,
      uid: 0,
      gid: 0,
      mtime: new Date(0),
      ...(entry.linkpath === undefined ? {} : { linkpath: entry.linkpath }),
    } as ConstructorParameters<typeof tar.Header>[0]);
    const block = Buffer.alloc(512);
    header.encode(block, 0);
    if (entry.typeCode) {
      block.write(entry.typeCode, 156, 'ascii');
      block.fill(' ', 148, 156);
      const sum = block.reduce((total, byte) => total + byte, 0);
      block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    }
    blocks.push(block, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function unpackRaw(entries: RawEntry[], platform?: NodeJS.Platform): Promise<void> {
  return unpackArchive({
    source: Readable.from([rawArchive(entries)]),
    root,
    ...(platform ? { platform } : {}),
  });
}

async function packTree(source: string): Promise<string> {
  const archive = join(scratch, 'tree.tar.gz');
  tar.create({ gzip: true, file: archive, cwd: source, portable: true, strict: true, sync: true }, [
    '.',
  ]);
  return archive;
}

describe('unpackArchive', () => {
  it('writes exactly the tree that was packed', async () => {
    const source = join(scratch, 'source');
    const deep = join(
      source,
      ...Array.from({ length: 8 }, (_, i) => `level-${i}-${'x'.repeat(36)}`),
    );
    await mkdir(deep, { recursive: true });
    await mkdir(join(source, 'empty-dir'));
    await writeFile(join(deep, 'past-the-260-character-limit.txt'), 'deep');
    await writeFile(join(source, 'empty.txt'), '');
    await writeFile(join(source, 'naïve-файл.txt'), 'unicode');
    // One of each side of the line between collected and streamed bodies.
    await writeFile(join(source, 'exactly-1-mib.bin'), randomBytes(1024 * 1024));
    await writeFile(join(source, 'streamed.bin'), randomBytes(3 * 1024 * 1024 + 17));
    // More files than are ever written at once.
    for (let dir = 0; dir < 10; dir++) {
      await mkdir(join(source, `pkg-${dir}`, 'lib'), { recursive: true });
      for (let file = 0; file < 30; file++) {
        await writeFile(join(source, `pkg-${dir}`, 'lib', `m-${file}.js`), `${dir}/${file}`);
      }
    }
    const archive = await packTree(source);

    const entries: UnpackedEntry[] = [];
    await unpackArchive({
      source: createReadStream(archive, { highWaterMark: 64 * 1024 }),
      root,
      onEntry: (entry) => entries.push(entry),
    });

    const expected = await inventory(source);
    expect(await inventory(root)).toEqual(expected);
    const files = Object.values(expected).filter((value) => value !== 'directory');
    expect(entries.filter((entry) => entry.type === 'file')).toHaveLength(files.length);
  });

  it('keeps more bodies waiting than it holds in memory, without stalling', async () => {
    const body = Buffer.alloc(1_000_000, 'x');
    await unpackRaw(Array.from({ length: 70 }, (_, i) => ({ path: `f-${i}.bin`, body })));
    expect(await readdir(root)).toHaveLength(70);
  }, 30_000);

  it('makes parents an archive does not list', async () => {
    await unpackRaw([{ path: 'a/b/c.txt', body: 'c' }]);
    expect(await readFile(join(root, 'a', 'b', 'c.txt'), 'utf8')).toBe('c');
  });

  posixOnly('creates entries with the archive’s modes, or the caller’s', async () => {
    const entries: RawEntry[] = [
      { path: 'dir', type: 'Directory', mode: 0o750 },
      { path: 'dir/run', body: '#!', mode: 0o755 },
      { path: 'dir/setuid', body: '#!', mode: 0o6755 },
      { path: 'dir/plain', body: 'x', mode: 0o640 },
    ];
    await unpackRaw(entries);
    const mode = async (path: string) => (await stat(join(root, path))).mode & 0o7777;
    expect(await mode('dir')).toBe(0o750);
    expect(await mode('dir/run')).toBe(0o755);
    expect(await mode('dir/setuid')).toBe(0o755);
    expect(await mode('dir/plain')).toBe(0o640);

    const other = join(scratch, 'other');
    await mkdir(other);
    await unpackArchive({
      source: Readable.from([rawArchive(entries)]),
      root: other,
      modes: { directory: 0o755, file: (archived) => (archived & 0o111 ? 0o755 : 0o644) },
    });
    expect((await stat(join(other, 'dir'))).mode & 0o7777).toBe(0o755);
    expect((await stat(join(other, 'dir', 'plain'))).mode & 0o7777).toBe(0o644);
  });

  it('links a second name to a file in the archive', async () => {
    await unpackRaw([
      // Before its target, which the archive may list later.
      { path: 'second.txt', type: 'Link', linkpath: 'dir/first.txt' },
      { path: 'dir/first.txt', body: 'one file' },
    ]);
    expect(await readFile(join(root, 'second.txt'), 'utf8')).toBe('one file');
    expect((await stat(join(root, 'second.txt'))).nlink).toBe(2);
  });

  posixOnly('creates symlinks that stay inside, exactly as archived', async () => {
    await unpackRaw([
      { path: 'node_modules/.bin/tool', type: 'SymbolicLink', linkpath: '../tool/cli.js' },
      { path: 'node_modules/tool/cli.js', body: '#!' },
      { path: 'lib.so', type: 'SymbolicLink', linkpath: './lib.so.1' },
    ]);
    expect(await readlink(join(root, 'node_modules', '.bin', 'tool'))).toBe('../tool/cli.js');
    expect(await readlink(join(root, 'lib.so'))).toBe('./lib.so.1');
  });

  describe('refuses', () => {
    const outside = /is not below its root/;
    const badName = /is not a Windows file name/;
    const badLink = /leads outside the archive/;
    const cases: Array<[string, RegExp, RawEntry[], NodeJS.Platform?]> = [
      ['a climb out of the root', outside, [{ path: '../escape.txt', body: 'x' }]],
      ['a climb from inside', outside, [{ path: 'a/../../escape.txt', body: 'x' }]],
      ['a climb that stays inside', outside, [{ path: 'a/../b.txt', body: 'x' }]],
      ['an absolute path', outside, [{ path: '/escape.txt', body: 'x' }]],
      ['a directory climb', outside, [{ path: '../escape', type: 'Directory' }]],
      ['an empty path component', outside, [{ path: 'a//b.txt', body: 'x' }]],
      [
        'a link in place of its root',
        /where its root is/,
        [{ path: './', type: 'SymbolicLink', linkpath: 'x' }],
      ],
      [
        'one file twice',
        /names a\.txt twice/,
        [
          { path: 'a.txt', body: 'first' },
          { path: './a.txt', body: 'second' },
        ],
      ],
      [
        'a file that is also a directory',
        /EEXIST|ENOTDIR|ENOENT|EISDIR/,
        [
          { path: 'a', body: 'x' },
          { path: 'a/b.txt', body: 'x' },
        ],
      ],
      ['a device', /unsupported type/, [{ path: 'null', type: 'CharacterDevice' }]],
      ['a pipe', /unsupported type/, [{ path: 'fifo', type: 'FIFO' }]],
      ['a type tar does not define', /unsupported type/, [{ path: 'a', typeCode: 'Z' }]],
      [
        'a hard link to nothing',
        /is not a file in it/,
        [{ path: 'a', type: 'Link', linkpath: 'missing' }],
      ],
      [
        'a hard link out of the root',
        outside,
        [{ path: 'a', type: 'Link', linkpath: '../outside.txt' }],
      ],
      [
        'an absolute symlink',
        badLink,
        [{ path: 'a', type: 'SymbolicLink', linkpath: '/etc/passwd' }],
      ],
      [
        'a symlink out of the root',
        badLink,
        [{ path: 'a', type: 'SymbolicLink', linkpath: '../outside.txt' }],
      ],
      [
        'an empty symlink',
        /linkpath required/,
        [{ path: 'a', type: 'SymbolicLink', linkpath: '' }],
      ],
      [
        'a symlink that climbs past the root from below it',
        badLink,
        [{ path: 'd/e/a', type: 'SymbolicLink', linkpath: '../../../outside.txt' }],
      ],
      [
        // Inside as text. Through `b`, which leads up a level, it is not.
        'a symlink that climbs behind another link',
        badLink,
        [
          { path: 'x/y.txt', body: 'x' },
          { path: 'a', type: 'SymbolicLink', linkpath: 'd/b/../../outside.txt' },
        ],
      ],
      ['a drive', badName, [{ path: 'C:evil.txt', body: 'x' }], 'win32'],
      ['a stream', badName, [{ path: 'a.txt:hidden', body: 'x' }], 'win32'],
      ['a trailing dot', badName, [{ path: 'a./b.txt', body: 'x' }], 'win32'],
      ['a trailing space', badName, [{ path: '.. /b.txt', body: 'x' }], 'win32'],
      [
        // Already a climb on a Windows host, where tar reads `\\` as `/`.
        'a backslash climb',
        /is not below its root|is not a Windows file name/,
        [{ path: 'a\\..\\..\\escape.txt', body: 'x' }],
        'win32',
      ],
    ];

    it.each(cases)('%s', async (_name, reason, entries, platform) => {
      await writeFile(join(scratch, 'outside.txt'), 'untouched');
      await expect(unpackRaw(entries, platform)).rejects.toThrow(reason);
      expect((await readdir(scratch)).sort()).toEqual(['outside.txt', 'root']);
      expect(await readFile(join(scratch, 'outside.txt'), 'utf8')).toBe('untouched');
    });

    it('a file written through a link in the same archive', async () => {
      const outside = join(scratch, 'outside');
      await mkdir(outside);
      for (const linkpath of ['../outside', 'real']) {
        await expect(
          unpackRaw([
            { path: 'real', type: 'Directory' },
            { path: 'a', type: 'SymbolicLink', linkpath },
            { path: 'a/evil.txt', body: 'x' },
          ]),
        ).rejects.toThrow();
        expect(await readdir(outside)).toEqual([]);
        expect(await readdir(join(root, 'real'))).toEqual([]);
        await rm(root, { recursive: true });
        await mkdir(root);
      }
    });

    it('to replace anything already there', async () => {
      await writeFile(join(root, 'kept.txt'), 'mine');
      await expect(unpackRaw([{ path: 'kept.txt', body: 'theirs' }])).rejects.toThrow(/EEXIST/);
      expect(await readFile(join(root, 'kept.txt'), 'utf8')).toBe('mine');

      // A directory it did not make may be a link to somewhere else.
      await mkdir(join(root, 'dir'));
      await expect(unpackRaw([{ path: 'dir/new.txt', body: 'x' }])).rejects.toThrow(/EEXIST/);
      expect(await readdir(join(root, 'dir'))).toEqual([]);
    });
  });

  describe('a damaged archive', () => {
    const good = () =>
      rawArchive([
        { path: 'a.txt', body: 'x'.repeat(2000) },
        { path: 'big.bin', body: randomBytes(2 * 1024 * 1024) },
        { path: 'z.txt', body: 'z' },
      ]);

    it.each<[string, (archive: Buffer) => Buffer]>([
      ['cut short', (archive) => archive.subarray(0, Math.floor(archive.length / 2))],
      [
        'with a flipped byte',
        (archive) => {
          const damaged = Buffer.from(archive);
          const at = Math.floor(damaged.length / 2);
          damaged[at] = (damaged[at] ?? 0) ^ 0xff;
          return damaged;
        },
      ],
      ['that is not one', () => Buffer.from('not a tarball '.repeat(400))],
      ['that is empty', () => Buffer.alloc(0)],
    ])('%s fails and leaves nothing open', async (_name, damage) => {
      await expect(
        unpackArchive({ source: Readable.from([damage(good())]), root }),
      ).rejects.toThrow();
      // Windows refuses to remove a file that is still open.
      await rm(root, { recursive: true });
    });

    it('whose source fails half way through a file fails with that error', async () => {
      const archive = good();
      const source = new PassThrough();
      source.write(archive.subarray(0, archive.length - 1024 * 1024));
      setTimeout(() => source.destroy(new Error('disk went away')), 20);
      await expect(unpackArchive({ source, root })).rejects.toThrow('disk went away');
      await rm(root, { recursive: true });
    });

    // A destroyed entry neither yields nor ends, so a source that fails while a
    // chunk is being written, rather than awaited, once left this waiting for
    // good: an installer that hangs on a damaged download.
    it('whose source fails while a chunk is being written never hangs', async () => {
      const archive = good();
      for (let delay = 0; delay < 40; delay++) {
        const target = join(scratch, `attempt-${delay}`);
        await mkdir(target);
        const source = new PassThrough();
        const attempt = unpackArchive({ source, root: target });
        const stop = expect(attempt).rejects.toThrow('gone');
        for (let at = 0; at < archive.length - 65_536; at += 65_536) {
          source.write(archive.subarray(at, at + 65_536));
        }
        for (let turn = 0; turn < delay; turn++) await new Promise((r) => setImmediate(r));
        source.destroy(new Error('gone'));
        await stop;
        await rm(target, { recursive: true });
      }
    }, 20_000);
  });

  it('stops at the first error and settles every write before rejecting', async () => {
    const entries: RawEntry[] = Array.from({ length: 200 }, (_, i) => ({
      path: `f-${i}.txt`,
      body: 'x',
    }));
    let seen = 0;
    await expect(
      unpackArchive({
        source: Readable.from([rawArchive(entries)]),
        root,
        onEntry: () => {
          seen += 1;
          if (seen === 100) throw new Error('caller said stop');
        },
      }),
    ).rejects.toThrow('caller said stop');
    expect(seen).toBe(100);
    const written = (await readdir(root)).length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await readdir(root)).length).toBe(written);
    await rm(root, { recursive: true });
  });

  posixOnly('reports a write that fails', async () => {
    await mkdir(join(root, 'locked'));
    await chmod(root, 0o500);
    try {
      if (process.getuid?.() === 0) return;
      await expect(unpackRaw([{ path: 'a.txt', body: 'x' }])).rejects.toThrow(/EACCES/);
      expect((await lstat(root)).isDirectory()).toBe(true);
    } finally {
      await chmod(root, 0o700);
    }
  });
});
