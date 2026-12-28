import { createWriteStream } from 'node:fs';
import { type FileHandle, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  BACKUP_MANIFEST_KIND,
  BACKUP_SCHEMA_VERSION,
  type BackupManifest,
  type BackupPlan,
  type BackupPlanItem,
  type BackupRequest,
  type StorageJob,
} from '@bendyline/gezel';
import {
  BACKUP_DERIVED_SUBPATHS,
  backupEntryPrefix,
  createLogger,
  decodeProjectGezelId,
  isSafeEntityId,
  isSharedLibraryProject,
  selectBackupItems,
} from '@bendyline/gezel';
import { isPathInside } from '@bendyline/gezel-inference/internal/fs/safe-paths';
import { checkDiskSpace } from '@bendyline/gezel-inference/internal/utils/disk-space';
import { gezelDir, gezelPaths, projectStorageDir, userMemoriesDir } from '@bendyline/gezel/paths';
import * as yazl from 'yazl';
import { isMissingError } from '../fs/missing-error.js';
import { isPresent, readDirIfPresent } from '../fs/state-file.js';
import type { Store } from '../fs/store.js';
import { listContentFolders } from './content-folders.js';
import type { StorageJobManager } from './job-manager.js';
import { type TreeSize, measureTree } from './sizes.js';

const log = createLogger('storage');

/**
 * Writes a portable archive of the things only the user has.
 *
 * The whole point is a person can clear their disk — or replace their
 * machine — without losing work. So the contents are chosen by that test:
 * everything you would miss, nothing a fresh install rebuilds on its own,
 * and never the device-bound credentials, which mean nothing on another
 * machine and would be a liability travelling in a file.
 */

/** Warn above this: a multi-GB repo inside a project surprises people. */
const LARGE_WORKSPACE_BYTES = 2 * 1024 ** 3;

/**
 * Derived state a fresh install rebuilds; carrying it wastes GBs. The list
 * is the shared backup policy, so a phone reading this archive skips the
 * same subtrees. Script-run audits are a desktop-only extra: the portable
 * host deliberately carries its own.
 */
function derivedExclusions(dir: string, kind: 'gezel' | 'project'): string[] {
  return BACKUP_DERIVED_SUBPATHS[kind].map((sub) => join(dir, ...sub.split('/')));
}

/** Settings files worth carrying to a new machine. */
function settingsFiles(home: string): string[] {
  const paths = gezelPaths(home);
  return [paths.config, join(home, 'history.jsonl')];
}

export interface BackupDeps {
  home: string;
  store: Store;
  jobs: StorageJobManager;
  version: string;
}

interface SourceItem extends BackupPlanItem {
  /** Absolute directory (or file) this item archives. */
  sourcePath: string;
  /** Path prefix inside the archive. */
  entryPrefix: string;
  exclude: string[];
  /** Archive only these paths under `sourcePath`, '/'-joined. */
  include?: string[];
}

/**
 * Enumerate what a backup would contain, with sizes, before writing anything.
 */
export async function planBackup(
  deps: BackupDeps,
  opts: { destPath?: string; excludeWorkspaces?: boolean } = {},
): Promise<BackupPlan> {
  const { items, warnings } = await collectItems(deps, opts.excludeWorkspaces === true);
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);

  for (const item of items) {
    if (item.kind === 'project' && item.bytes > LARGE_WORKSPACE_BYTES) {
      warnings.push(
        `"${item.label}" is ${(item.bytes / 1024 ** 3).toFixed(1)} GB — its working files are included. Use the option to leave workspaces out if you keep them in version control.`,
      );
    }
    if (item.external) {
      warnings.push(
        `"${item.label}" is stored outside Gezel's folder; it is copied into the backup.`,
      );
    }
  }

  let destFreeBytes: number | undefined;
  if (opts.destPath) {
    const space = await checkDiskSpace(dirname(resolve(opts.destPath)), totalBytes);
    if (space.known) {
      destFreeBytes = space.freeBytes;
      if (!space.ok) {
        warnings.push('There may not be enough room at the destination for everything selected.');
      }
    }
  }

  return {
    items: items.map(
      ({ sourcePath: _s, entryPrefix: _e, exclude: _x, include: _i, ...item }) => item,
    ),
    totalBytes,
    secretsExcluded: true,
    warnings,
    ...(destFreeBytes === undefined ? {} : { destFreeBytes }),
  };
}

async function collectItems(
  deps: BackupDeps,
  excludeWorkspaces: boolean,
): Promise<{ items: SourceItem[]; warnings: string[] }> {
  const { home, store } = deps;
  const external = store.externalFolders;
  const items: SourceItem[] = [];
  const warnings: string[] = [];

  /**
   * How much an item holds, or null when that is nothing. An item with a
   * folder that would not open stays in, however little was counted: the run
   * then stops at that folder and names it, where leaving the item out made a
   * backup without it that looked complete.
   */
  const measure = async (path: string, exclude?: string[]): Promise<TreeSize | null> => {
    const unread: string[] = [];
    const size = await measureTree(path, exclude, (dir) => unread.push(dir));
    for (const dir of unread) {
      warnings.push(
        `${dir} could not be read. Close any program that has it open, or the backup will stop there.`,
      );
    }
    return size.fileCount === 0 && unread.length === 0 ? null : size;
  };
  const damaged = (id: string) => {
    warnings.push(`"${id}" does not open in Gezel. Its files are in this backup as they are.`);
    return { id, name: id };
  };

  const crew = await store.listGezels();
  const crewRoot = gezelPaths(home, external).gezels;
  for (const gezel of [
    ...crew,
    ...(await unlistedRecords(crewRoot, 'gezel.md', crew)).map(damaged),
  ]) {
    const dir = gezelDir(home, gezel.id, external);
    const exclude = derivedExclusions(dir, 'gezel');
    const size = await measure(dir, exclude);
    if (!size) continue;
    items.push({
      kind: 'gezel',
      id: gezel.id,
      label: gezel.name ?? gezel.id,
      bytes: size.bytes,
      fileCount: size.fileCount,
      external: !isPathInside(dir, home),
      sourcePath: dir,
      entryPrefix: `gezels/${gezel.id}`,
      exclude,
    });
  }

  const projects = await store.listProjects();
  const projectsRoot = gezelPaths(home).projects;
  for (const project of [
    // The library travels as its own item so a restore lands the documents
    // in whatever shared project the target install already booted with.
    ...projects.filter((project) => !isSharedLibraryProject(project)),
    ...(await unlistedRecords(projectsRoot, 'project.json', projects)).map(damaged),
  ]) {
    const dir = projectStorageDir(home, project.id);
    const exclude = [...derivedExclusions(dir, 'project'), join(dir, 'scripts', 'runs')];
    if (excludeWorkspaces) exclude.push(join(dir, 'workspace'));
    const size = await measure(dir, exclude);
    if (!size) continue;
    items.push({
      kind: 'project',
      id: project.id,
      label: project.name ?? project.id,
      bytes: size.bytes,
      fileCount: size.fileCount,
      external: !isPathInside(dir, home),
      sourcePath: dir,
      entryPrefix: `projects/${project.id}`,
      exclude,
    });
  }

  const documentsRoot = gezelPaths(home, external).documents;
  const documentsSize = await measure(documentsRoot);
  if (documentsSize) {
    items.push({
      kind: 'document-root',
      id: 'documents',
      label: 'Shared documents',
      bytes: documentsSize.bytes,
      fileCount: documentsSize.fileCount,
      external: !isPathInside(documentsRoot, home),
      sourcePath: documentsRoot,
      entryPrefix: 'documents',
      exclude: [],
    });
  }

  // The person's own memories: their daily files only. The index is derived,
  // and compaction's archive and state belong to this machine.
  const memoriesRoot = userMemoriesDir(home);
  const memoryExclude = ['index', 'archive', 'compaction-state.json', 'summary.md'].map((name) =>
    join(memoriesRoot, name),
  );
  const memoriesSize = await measure(memoriesRoot, memoryExclude);
  if (memoriesSize) {
    items.push({
      kind: 'memory-root',
      id: 'memories',
      label: 'About you',
      bytes: memoriesSize.bytes,
      fileCount: memoriesSize.fileCount,
      external: false,
      sourcePath: memoriesRoot,
      entryPrefix: 'memories',
      exclude: memoryExclude,
    });
  }

  const content = await listContentFolders(home);
  for (const { id, label, root, include } of content.folders) {
    const size: TreeSize = { bytes: 0, fileCount: 0 };
    let empty = true;
    for (const path of include) {
      const part = await measure(join(root, path));
      if (!part) continue;
      empty = false;
      size.bytes += part.bytes;
      size.fileCount += part.fileCount;
    }
    if (empty) continue;
    items.push({
      kind: 'content-folder',
      id,
      label,
      ...size,
      external: false,
      sourcePath: root,
      entryPrefix: backupEntryPrefix({ kind: 'content-folder', id }),
      exclude: [],
      include,
    });
  }

  for (const file of settingsFiles(home)) {
    const size = await measure(file);
    if (!size) continue;
    items.push({
      kind: 'settings-file',
      id: relative(home, file).split(sep).join('/'),
      label: relative(home, file),
      bytes: size.bytes,
      fileCount: size.fileCount,
      external: false,
      sourcePath: file,
      entryPrefix: `settings/${relative(home, file).split(sep).join('/')}`,
      exclude: [],
    });
  }

  return { items, warnings: [...warnings, ...content.warnings] };
}

/**
 * Folders under `root` that hold a `record` the listing left out, because it
 * would not open or does not parse. They are still the person's work.
 */
async function unlistedRecords(
  root: string,
  record: string,
  listed: ReadonlyArray<{ id: string }>,
): Promise<string[]> {
  const known = new Set(listed.map(({ id }) => id));
  const out: string[] = [];
  for (const entry of (await readDirIfPresent(root)) ?? []) {
    const id = entry.name;
    if (!entry.isDirectory() || known.has(id)) continue;
    // A project's own gezel keeps only its face here; its project carries it.
    if (!isSafeEntityId(id) || decodeProjectGezelId(id)) continue;
    if (await isPresent(join(root, id, record))) out.push(id);
  }
  return out;
}

/**
 * The archive while it is being written.
 *
 * A home in use changes under a backup: history grows, a draft is deleted,
 * another program holds a file. The ZIP library reports all of that as an
 * event, and an error event nobody listens for stops the whole daemon. So
 * each file is opened and read here, one at a time, and a failure is an
 * ordinary rejection that names the file.
 */
class ArchiveWriter {
  private readonly zip = new yazl.ZipFile();
  private readonly output = this.zip.outputStream as Readable;
  private readonly written: Promise<void>;
  private failure: unknown;
  private reading: Readable | null = null;
  private bytes = 0;

  constructor(path: string) {
    this.zip.on('error', (err: Error) => this.output.destroy(err));
    this.written = pipeline(this.output, createWriteStream(path, { flags: 'wx' }));
    // A full disk ends the output while a file is still being read, and that
    // read would then wait forever for room to write.
    this.written.catch((err: Error) => {
      this.failure = err;
      this.reading?.destroy(err);
    });
  }

  /** Archive one file. Returns the bytes written, or null when it is gone. */
  async add(path: string, entryName: string): Promise<number | null> {
    if (this.failure) throw this.failure;
    const handle = await openToRead(path);
    if (!handle) return null;
    try {
      const info = await handle.stat();
      if (!info.isFile()) return null;
      const options = {
        mtime: info.mtime,
        mode: info.mode,
        // Model-free content compresses; the office documents and images in
        // a workspace mostly do not, and trying costs time either way.
        compress: !isPrecompressed(entryName),
      };
      if (info.size === 0) {
        this.zip.addBuffer(Buffer.alloc(0), entryName, options);
        return 0;
      }
      // Only what was there when it was opened: a log still being written to
      // would otherwise have no end.
      const source = handle.createReadStream({ end: info.size - 1, autoClose: false });
      this.reading = source;
      this.zip.addReadStream(source, entryName, options);
      await finished(source);
      this.bytes += source.bytesRead;
      return source.bytesRead;
    } catch (err) {
      throw err === this.failure ? err : unreadable(path, err);
    } finally {
      this.reading = null;
      await handle.close().catch(() => {});
    }
  }

  async finish(manifest: BackupManifest): Promise<void> {
    this.zip.addBuffer(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), 'manifest.json');
    this.zip.end({ forceZip64Format: this.bytes >= 0xffff_ffff, comment: '' });
    await this.written;
  }

  /** Stop writing and let go of the file, so it can be deleted. */
  async abandon(): Promise<void> {
    this.output.destroy();
    await this.written.catch(() => {});
  }
}

/** Open a file to archive, or null when it was deleted since it was listed. */
async function openToRead(path: string): Promise<FileHandle | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await open(path, 'r');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      // Windows refuses a file for a moment while it is replaced or scanned.
      const passing = process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES'].includes(code);
      if (!passing || attempt === 5) throw unreadable(path, err);
      await sleep(20 * 2 ** (attempt - 1));
    }
  }
}

function unreadable(path: string, err: unknown): Error {
  const code = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
  return new Error(
    `No backup was made, because ${path} could not be read (${code}). If another program has it open, close that program and try again.`,
    { cause: err },
  );
}

/**
 * Write the archive. Streams to `<outPath>.partial` and renames on success,
 * so an interrupted run never leaves a truncated file wearing the name of a
 * finished backup — the one file someone reaches for when things go wrong.
 */
export async function runBackup(
  deps: BackupDeps,
  request: BackupRequest,
  job: StorageJob,
): Promise<{ path: string; manifest: BackupManifest }> {
  const { jobs } = deps;
  jobs.update(job.id, { status: 'running' });
  const partialPath = `${request.outPath}.partial`;

  try {
    jobs.setPhase(job.id, 'scan');
    const all = await collectItems(deps, request.excludeWorkspaces === true);
    const selected = selectBackupItems(all.items, request.include);
    if (selected.length === 0) throw new Error('Nothing selected to back up.');

    jobs.update(job.id, {
      totalItems: selected.length,
      totalBytes: selected.reduce((sum, item) => sum + item.bytes, 0),
    });

    await mkdir(dirname(resolve(request.outPath)), { recursive: true });
    await rm(partialPath, { force: true });

    jobs.setPhase(job.id, 'write');
    const carried: BackupManifest['items'] = [];
    const archive = new ArchiveWriter(partialPath);
    let manifest: BackupManifest;
    try {
      let bytesDone = 0;
      let itemsDone = 0;
      for (const item of selected) {
        jobs.setPhase(job.id, 'write', item.label);
        let bytes = 0;
        let fileCount = 0;
        for (const file of await itemFiles(item)) {
          // A single-file item (config.json) already names the entry with its
          // prefix; only directory items append a path within them.
          const entryName =
            file.relative === '' ? item.entryPrefix : `${item.entryPrefix}/${file.relative}`;
          const written = await archive.add(file.absolute, entryName);
          if (written === null) continue;
          bytes += written;
          fileCount += 1;
        }
        const { kind, id, label, entryPrefix } = item;
        if (fileCount > 0) carried.push({ kind, id, label, entryPrefix, bytes, fileCount });
        bytesDone += bytes;
        itemsDone += 1;
        jobs.update(job.id, { itemsDone, bytesDone });
      }
      if (carried.length === 0) throw new Error('Nothing selected to back up.');
      // Last, so it states what the archive holds: a phone refuses one whose
      // files do not add up to it.
      manifest = {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        kind: BACKUP_MANIFEST_KIND,
        createdAt: new Date().toISOString(),
        gezelVersion: deps.version,
        platform: process.platform,
        // A replace restore reads this to keep the working files this backup
        // left out, rather than deleting them.
        excludedWorkspaces: request.excludeWorkspaces === true,
        // Recorded for diagnosis only. Restore never applies another machine's
        // paths — they mean nothing here.
        externalFolders: deps.store.externalFolders ? { ...deps.store.externalFolders } : null,
        items: carried,
        secretsExcluded: true,
      };
      await archive.finish(manifest);
    } catch (err) {
      await archive.abandon();
      throw err;
    }
    await rename(partialPath, request.outPath);

    jobs.finish(job.id, {});
    log.info(`[backup] wrote ${request.outPath} (${carried.length} items)`);
    return { path: request.outPath, manifest };
  } catch (err) {
    await rm(partialPath, { force: true }).catch(() => {});
    const reason = err instanceof Error ? err.message : String(err);
    jobs.finish(job.id, { error: reason });
    throw err;
  }
}

const PRECOMPRESSED =
  /\.(zip|gz|tgz|bz2|xz|7z|png|jpe?g|gif|webp|mp4|mov|mp3|wav|pdf|gguf|safetensors)$/i;
function isPrecompressed(path: string): boolean {
  return PRECOMPRESSED.test(path);
}

interface WalkedFile {
  absolute: string;
  /** '/'-joined path relative to the item root; '' when the item is a file. */
  relative: string;
}

async function itemFiles(item: SourceItem): Promise<WalkedFile[]> {
  if (!item.include) return walkFiles(item.sourcePath, item.exclude);
  const files: WalkedFile[] = [];
  for (const path of item.include) {
    for (const file of await walkFiles(join(item.sourcePath, path), item.exclude)) {
      files.push({
        ...file,
        relative: file.relative === '' ? path : `${path}/${file.relative}`,
      });
    }
  }
  return files;
}

/**
 * Collect regular files under `root`, skipping excluded subtrees, symlinks,
 * and the atomic-write debris that is meaningless outside this machine. Throws
 * when a folder is there and cannot be read, like {@link openToRead} does for
 * a file: a backup that leaves something out must not look like a whole one.
 */
async function walkFiles(root: string, exclude: string[]): Promise<WalkedFile[]> {
  const skip = new Set(exclude.map((p) => resolve(p)));
  const out: WalkedFile[] = [];

  const info = await lstat(root).catch((err) => {
    if (isMissingError(err)) return null;
    throw unreadable(root, err);
  });
  if (!info) return out;
  if (info.isSymbolicLink()) return out;
  if (!info.isDirectory()) {
    return [{ absolute: root, relative: '' }];
  }

  const visit = async (dir: string): Promise<void> => {
    if (skip.has(resolve(dir))) return;
    const entries = await readDirIfPresent(dir).catch((err) => {
      throw unreadable(dir, err);
    });
    for (const entry of entries ?? []) {
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      // A half-written atomic-write temp file is not content.
      if (entry.name.includes('.tmp-')) continue;
      out.push({ absolute, relative: relative(root, absolute).split(sep).join('/') });
    }
  };
  await visit(root);
  return out;
}
