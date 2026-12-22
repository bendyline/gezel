/**
 * Unpack a tarball of many small files into an empty directory, quickly.
 *
 * node-tar still parses the archive (header checksums, long names). Only its
 * writer is replaced. node-tar unpacks into directories it knows nothing
 * about, so for every file it walks each parent again, a failed `mkdir` and an
 * `lstat` per level, one after another, in case someone put a symlink there. At
 * the service bundle's average depth that is a dozen round trips before a file
 * is opened: 87-116 s on Windows for 34,579 files that take 17 s here.
 *
 * This writer unpacks into one directory, empty and private to the caller, and
 * creates everything in it itself, which gives the same guarantee without
 * looking: it remembers the directories it made, never opens a path that
 * exists (`wx`), and creates symlinks only after the last file, so no write
 * can go through one. Anything else in the way fails the unpack.
 *
 * Kept free of relative imports and of TypeScript that cannot be stripped:
 * `scripts/verify-bundle-archive.mjs` imports this file as it is, so the
 * release build round-trips its archive through the code that ships.
 */
import { link, mkdir, open, symlink, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import * as tar from 'tar';

/** Enough to keep libuv's threads busy; more only holds more file handles. */
const MAX_ACTIVE = 32;
/** Bodies held in memory at once, across every file being written. */
const MAX_ACTIVE_BYTES = 64 * 1024 * 1024;
/** A bigger file is streamed to disk rather than collected first. */
const STREAM_ABOVE_BYTES = 1024 * 1024;
/**
 * Decompression takes turns with the file writes on Node's four worker threads,
 * so each turn yields a lot and a few turns' worth is ready ahead of the
 * parser. In steps of 64 KiB a real bundle took over a third longer.
 */
const GUNZIP_OPTIONS = { chunkSize: 256 * 1024, readableHighWaterMark: 1024 * 1024 };

export interface UnpackedEntry {
  /** Relative to the root, with `/` separators. */
  path: string;
  type: 'file' | 'directory' | 'link' | 'symlink';
}

export interface UnpackArchiveOptions {
  /** The gzipped tarball's bytes. Destroyed when unpacking fails. */
  source: Readable;
  /** An existing, empty directory that only this account can write. */
  root: string;
  /**
   * Modes to create entries with instead of the archive's. The umask applies
   * either way, as it did with node-tar.
   */
  modes?: { directory: number; file(archived: number): number };
  /** Called as each entry is read, before it is written. */
  onEntry?(entry: UnpackedEntry): void;
  /** Defaults to `process.platform`; decides which names are refused. */
  platform?: NodeJS.Platform;
}

/** Where the body of one file goes, a piece at a time. */
interface FileBody {
  write(chunk: Uint8Array): Promise<void>;
  end(): Promise<void>;
  /** Let go of it when the archive will not be read to its end. */
  abandon(): Promise<void>;
}

/**
 * Resolves once every entry is on disk. On failure it rejects only after every
 * write in flight has settled, so the caller can delete the root at once.
 */
export async function unpackArchive(opts: UnpackArchiveOptions): Promise<void> {
  const { root } = opts;
  const platform = opts.platform ?? process.platform;
  const directories = new Map<string, Promise<void>>([['', Promise.resolve()]]);
  const files = new Set<string>();
  const hardlinks: Array<{ path: string; target: string }> = [];
  const symlinks: Array<{ path: string; target: string }> = [];
  const tasks = new Set<Promise<void>>();
  // The parser and not `tar.entries()`, which leaves out devices, pipes and
  // unknown types without a word. This refuses them.
  const parser = new tar.Parser({
    strict: true,
    platform: platform === 'win32' ? 'win32' : 'posix',
  });
  const gunzip = createGunzip(GUNZIP_OPTIONS);
  let activeBytes = 0;
  let wake: (() => void) | null = null;
  let failure: Error | null = null;

  const fail = (err: unknown): void => {
    if (failure) return;
    failure = err instanceof Error ? err : new Error(String(err));
    // Takes the source with it, and ends the wait for its next bytes.
    gunzip.destroy(failure);
  };

  const throwIfFailed = (): void => {
    if (failure) throw failure;
  };

  /** Let `work` finish in the background. `bytes` is what it holds in memory. */
  const start = (work: Promise<void>, bytes = 0): void => {
    activeBytes += bytes;
    const task = work.catch(fail).finally(() => {
      activeBytes -= bytes;
      tasks.delete(task);
      wake?.();
    });
    tasks.add(task);
  };

  const waitForRoom = async (): Promise<void> => {
    while (tasks.size >= MAX_ACTIVE || activeBytes >= MAX_ACTIVE_BYTES) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
    throwIfFailed();
  };

  const ensureDirectory = (path: string, mode = opts.modes?.directory ?? 0o777): Promise<void> => {
    const known = directories.get(path);
    if (known) return known;
    const made = ensureDirectory(parentOf(path)).then(async () => {
      await mkdir(join(root, path), { mode });
    });
    // Whoever needs the directory sees the failure; this only keeps one that
    // nobody awaits from being reported as unhandled.
    made.catch(() => {});
    directories.set(path, made);
    return made;
  };

  /** The file whose body is being read. */
  let reading: FileBody | null = null;

  const openFile = async (entry: tar.EntryData, path: string): Promise<FileBody> => {
    if (files.has(path)) throw new Error(`Archive names ${path} twice`);
    files.add(path);
    const { size } = entry;
    const archived = (entry.mode ?? 0o666) & 0o777;
    const mode = opts.modes?.file(archived) ?? archived;
    const parent = ensureDirectory(parentOf(path));
    const absolute = join(root, path);
    let length = 0;
    const assertComplete = (): void => {
      if (length !== size) throw new Error(`Archive entry ${path} is incomplete`);
    };
    if (size <= STREAM_ABOVE_BYTES) {
      const body = Buffer.allocUnsafe(size);
      return {
        async write(chunk) {
          body.set(chunk, length);
          length += chunk.length;
        },
        async end() {
          assertComplete();
          start(
            parent.then(() => writeFile(absolute, body, { flag: 'wx', mode })),
            size,
          );
        },
        async abandon() {},
      };
    }
    await parent;
    const handle = await open(absolute, 'wx', mode);
    return {
      async write(chunk) {
        // On a handle, writeFile continues from the current position.
        await handle.writeFile(chunk);
        length += chunk.length;
      },
      async end() {
        await handle.close();
        assertComplete();
      },
      abandon: () => handle.close(),
    };
  };

  const accept = async (entry: tar.EntryData): Promise<void> => {
    const path = entryPath(entry.path, platform);
    switch (entry.type) {
      case 'Directory':
      case 'GNUDumpDir':
        opts.onEntry?.({ path, type: 'directory' });
        start(
          ensureDirectory(path, opts.modes?.directory ?? ((entry.mode ?? 0o777) & 0o777) | 0o700),
        );
        return;
      case 'File':
      case 'OldFile':
      case 'ContiguousFile':
        if (!path) throw new Error('Archive names a file where its root is');
        opts.onEntry?.({ path, type: 'file' });
        reading = await openFile(entry, path);
        return;
      case 'Link':
      case 'SymbolicLink': {
        if (!path) throw new Error('Archive names a link where its root is');
        const target = entry.linkpath ?? '';
        const symbolic = entry.type === 'SymbolicLink';
        opts.onEntry?.({ path, type: symbolic ? 'symlink' : 'link' });
        (symbolic ? symlinks : hardlinks).push({ path, target });
        return;
      }
      default:
        throw new Error(`Archive entry ${path} has unsupported type ${entry.type}`);
    }
  };

  /** Handle everything the parser can tell from the bytes it has. */
  const parse = async (): Promise<void> => {
    for (let event = parser.next(); event; event = parser.next()) {
      throwIfFailed();
      if (event.type === 'entry') {
        await waitForRoom();
        await accept(event.entry);
      } else if (event.type === 'body') {
        await reading?.write(event.data);
      } else if (event.type === 'entryEnd') {
        const body: FileBody | null = reading;
        reading = null;
        await body?.end();
      }
    }
  };

  // Fails with the source's own error, and destroys the source if reading stops.
  const feeding = pipeline(opts.source, gunzip);
  // Reported by the loop below, which sees the same error.
  feeding.catch(() => {});
  try {
    for await (const chunk of gunzip) {
      parser.push(chunk);
      await parse();
    }
    parser.end();
    await parse();
    // To the last byte: the caller may be hashing them as they pass.
    await feeding;
  } catch (err) {
    fail(err);
    await (reading as FileBody | null)?.abandon().catch(() => {});
  }
  while (tasks.size > 0) await Promise.all(tasks);
  throwIfFailed();

  // Every directory is real before the first symlink exists, so none of these
  // can be reached through one.
  for (const { path } of [...hardlinks, ...symlinks]) await ensureDirectory(parentOf(path));
  await Promise.all(directories.values());
  for (const { path, target } of hardlinks) {
    const existing = entryPath(target, platform);
    if (!files.has(existing)) {
      throw new Error(`Archive links ${path} to ${target}, which is not a file in it`);
    }
    await link(join(root, existing), join(root, path));
    files.add(path);
  }
  for (const { path, target } of symlinks) {
    assertContainedSymlink(path, target, platform);
    await symlink(target, join(root, path));
  }
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** An archive name as a path below the root, or an error; `''` is the root. */
function entryPath(name: string, platform: NodeJS.Platform): string {
  const path = name.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (path === '' || path === '.') {
    if (posix.isAbsolute(name)) throw new Error(`Archive entry ${name} is not below its root`);
    return '';
  }
  for (const part of path.split('/')) {
    if (part === '' || part === '.' || part === '..' || part.includes('\0')) {
      throw new Error(`Archive entry ${name} is not below its root`);
    }
    // A drive, a stream, a separator, or a name Windows would quietly rewrite.
    if (platform === 'win32' && (hasWindowsSpecial(part) || /[. ]$/.test(part))) {
      throw new Error(`Archive entry ${name} is not a Windows file name`);
    }
  }
  return path;
}

function hasWindowsSpecial(part: string): boolean {
  for (const char of part) {
    if (char < ' ' || '<>:"|?*\\'.includes(char)) return true;
  }
  return false;
}

/**
 * A symlink may climb only with leading `..`, from its own directory, which is
 * a real one, and never past the root. After that no `..`: behind another
 * link, one climbs from wherever that link leads.
 */
function assertContainedSymlink(path: string, target: string, platform: NodeJS.Platform): void {
  const parts = target.split('/');
  const climbs = parts.findIndex((part) => part !== '..');
  const below = climbs < 0 ? [] : parts.slice(climbs);
  const depth = path.split('/').length - 1;
  if (
    target === '' ||
    posix.isAbsolute(target) ||
    target.includes('\0') ||
    (platform === 'win32' && /[\\:]/.test(target)) ||
    (climbs < 0 ? parts.length : climbs) > depth ||
    below.includes('..')
  ) {
    throw new Error(`Archive symlink ${path} -> ${target} leads outside the archive`);
  }
}
