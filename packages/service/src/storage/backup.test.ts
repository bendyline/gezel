import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { access, appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { BackupManifestSchema } from '@bendyline/gezel';
import { KnowledgeRegistry } from '@bendyline/gezel-inference/internal/knowledge/registry';
import { knowledgeCatalogVersionDir } from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as yauzl from 'yauzl';
import { Store } from '../fs/store.js';
import { planBackup, runBackup } from './backup.js';
import { StorageJobManager } from './job-manager.js';

/** Runs between a file being listed and being opened for the archive. */
const beforeOpen = vi.hoisted(() => ({ run: async (_path: string): Promise<void> => {} }));
/** Folders that are there and will not open. */
const locked = vi.hoisted(() => new Set<string>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      await beforeOpen.run(String(args[0]));
      return fs.open(...args);
    },
    readdir: (path: string, options: never) => {
      if (!locked.has(path)) return fs.readdir(path, options);
      return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
    },
  };
});

/** When set, the archive's disk is full after this many bytes. */
const disk = vi.hoisted(() => ({ room: Number.POSITIVE_INFINITY }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    createWriteStream: (...args: Parameters<typeof fs.createWriteStream>) => {
      if (disk.room === Number.POSITIVE_INFINITY) return fs.createWriteStream(...args);
      let room = disk.room;
      return new Writable({
        write(chunk: Buffer, _encoding, done) {
          room -= chunk.length;
          done(
            room < 0 ? Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }) : null,
          );
        },
      });
    },
  };
});

let home: string;
let out: string;
let store: Store;
let jobs: StorageJobManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-backup-'));
  out = await mkdtemp(join(tmpdir(), 'gezel-backup-out-'));
  store = new Store({ home });
  await store.ensureLayout();
  jobs = new StorageJobManager();
});

afterEach(async () => {
  beforeOpen.run = async () => {};
  locked.clear();
  disk.room = Number.POSITIVE_INFINITY;
  await rm(home, { recursive: true, force: true });
  await rm(out, { recursive: true, force: true });
});

function deps() {
  return { home, store, jobs, version: '1.2.3' };
}

async function backupTo(file: string, request: Record<string, unknown> = {}) {
  const job = jobs.create('backup');
  const result = await runBackup(deps(), { outPath: file, ...request }, job);
  return { result, job: jobs.get(job.id)! };
}

/** Every entry path inside the archive. */
async function entriesOf(archive: string): Promise<string[]> {
  return new Promise((resolvePromise, reject) => {
    const names: string[] = [];
    yauzl.open(archive, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('no zip'));
      zip.on('entry', (entry: yauzl.Entry) => {
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', () => resolvePromise(names));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

async function readEntry(archive: string, name: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(archive, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('no zip'));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== name) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) return reject(streamErr ?? new Error('no stream'));
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
          stream.on('error', reject);
        });
      });
      zip.on('end', () => reject(new Error(`entry not found: ${name}`)));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

describe('planBackup', () => {
  it('lists the user’s work and says secrets are excluded', async () => {
    const gezel = await store.createGezel({ name: 'Archivist' });
    await store.createProject({ name: 'Roof Survey' });

    const plan = await planBackup(deps());

    expect(plan.secretsExcluded).toBe(true);
    expect(plan.items.some((i) => i.kind === 'gezel' && i.id === gezel.id)).toBe(true);
    expect(plan.items.some((i) => i.kind === 'project')).toBe(true);
    expect(plan.totalBytes).toBeGreaterThan(0);
  });

  it('says which catalogs it leaves out because Gezel can download them again', async () => {
    new KnowledgeRegistry(home).upsert(
      {
        publisherId: 'gezel',
        catalogId: 'world-facts',
        version: '1.0.0',
        contentDigest: 'a'.repeat(64),
        storageScope: 'user',
      },
      { source: 'gilde' },
    );
    const plan = await planBackup(deps());
    expect(plan.items.some((i) => i.id === 'knowledge')).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/can download again are not in this backup/);
  });

  it('reports the destination’s free space when asked about one', async () => {
    await store.createGezel({ name: 'Archivist' });
    const plan = await planBackup(deps(), { destPath: join(out, 'backup.zip') });
    expect(plan.destFreeBytes).toBeGreaterThan(0);
  });
});

describe('runBackup', () => {
  it('writes an archive with a manifest describing what it holds', async () => {
    const gezel = await store.createGezel({ name: 'Archivist' });
    const file = join(out, 'backup.zip');

    const { result, job } = await backupTo(file);

    expect(job.status).toBe('done');
    const manifest = BackupManifestSchema.parse(JSON.parse(await readEntry(file, 'manifest.json')));
    expect(manifest.kind).toBe('gezel-backup');
    expect(manifest.gezelVersion).toBe('1.2.3');
    expect(manifest.items.some((i) => i.id === gezel.id)).toBe(true);
    expect(result.manifest.secretsExcluded).toBe(true);
  });

  it('never carries device-bound credentials into a portable file', async () => {
    // These are meaningless on another machine and a liability in a file
    // someone emails to themselves.
    await store.createGezel({ name: 'Archivist' });
    await writeFile(join(home, 'secrets.enc'), 'ENCRYPTED-SECRET-MATERIAL');
    await writeFile(join(home, 'secrets.key'), 'KEY-MATERIAL');
    await writeFile(join(home, 'tokens.json'), '{"github":"ghp_realtoken"}');
    await writeFile(join(home, 'remotes.json'), '{"peer":"bearer-token"}');
    await writeFile(join(home, 'device-identity.json'), '{"key":"device"}');

    const file = join(out, 'backup.zip');
    await backupTo(file);

    const entries = await entriesOf(file);
    for (const secret of [
      'secrets.enc',
      'secrets.key',
      'tokens.json',
      'remotes.json',
      'device-identity.json',
    ]) {
      expect(entries.some((e) => e.includes(secret))).toBe(false);
    }
  });

  it('carries the gezel’s prose and chat history', async () => {
    const gezel = await store.createGezel({ name: 'Archivist' });
    await writeFile(join(home, 'gezels', gezel.id, 'about.md'), '# Who I am\n\nThe archivist.');

    const file = join(out, 'backup.zip');
    await backupTo(file);

    expect(await readEntry(file, `gezels/${gezel.id}/about.md`)).toContain('The archivist.');
  });

  it('leaves out the indexes a fresh install rebuilds', async () => {
    const gezel = await store.createGezel({ name: 'Archivist' });
    const indexDir = join(home, 'gezels', gezel.id, 'memories', 'index');
    await mkdir(indexDir, { recursive: true });
    await writeFile(join(indexDir, 'mem.db'), 'x'.repeat(50_000));

    const file = join(out, 'backup.zip');
    await backupTo(file);

    const entries = await entriesOf(file);
    expect(entries.some((e) => e.includes('memories/index'))).toBe(false);
  });

  it('includes project working files by default and omits them on request', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    await writeFile(join(home, 'projects', project.id, 'workspace', 'notes.md'), '# Notes');

    const withWorkspace = join(out, 'with.zip');
    await backupTo(withWorkspace);
    expect((await entriesOf(withWorkspace)).some((e) => e.endsWith('workspace/notes.md'))).toBe(
      true,
    );

    const without = join(out, 'without.zip');
    await backupTo(without, { excludeWorkspaces: true });
    expect((await entriesOf(without)).some((e) => e.endsWith('workspace/notes.md'))).toBe(false);
  });

  it('records in the manifest when working files were left out', async () => {
    // A replace restore of this archive must keep the working files it lacks.
    await store.createProject({ name: 'Roof Survey' });
    const without = await backupTo(join(out, 'without.zip'), { excludeWorkspaces: true });
    const withFiles = await backupTo(join(out, 'with.zip'));
    expect(without.result.manifest.excludedWorkspaces).toBe(true);
    expect(withFiles.result.manifest.excludedWorkspaces).toBe(false);
  });

  it('backs up only what the request selected', async () => {
    const keep = await store.createGezel({ name: 'Keep' });
    const skip = await store.createGezel({ name: 'Skip' });

    const file = join(out, 'partial.zip');
    await backupTo(file, { include: { gezels: [keep.id], documents: false, settings: false } });

    const entries = await entriesOf(file);
    expect(entries.some((e) => e.startsWith(`gezels/${keep.id}/`))).toBe(true);
    expect(entries.some((e) => e.startsWith(`gezels/${skip.id}/`))).toBe(false);
  });

  it('stores a single-file item at its own name, not nested under itself', async () => {
    // `settings/config.json/config.json` looks harmless in a listing but
    // means restore finds nothing where it looks, so settings silently never
    // come back.
    await store.writeConfig({ provider: 'llama-cpp' });

    const file = join(out, 'settings.zip');
    await backupTo(file);

    const entries = await entriesOf(file);
    expect(entries).toContain('settings/config.json');
    expect(entries.some((e) => e.includes('config.json/config.json'))).toBe(false);
  });

  it('archives the document library under its own prefix', async () => {
    await writeFile(join(home, 'documents', 'mission.md'), '# Mission');

    const file = join(out, 'docs.zip');
    await backupTo(file);

    expect(await readEntry(file, 'documents/mission.md')).toContain('# Mission');
  });

  it('carries what the person made or added beside their crew and projects', async () => {
    const put = async (path: string, text = path) => {
      await mkdir(join(home, path, '..'), { recursive: true });
      await writeFile(join(home, path), text);
    };
    await store.createGezel({ name: 'Archivist' });
    await put('scripts/tally.ts');
    await put('craftbook-templates/ro/roof-check/manifest.json');
    await put('craftbook-templates/ro/roof-check/versions/1.0.0/manifest.json');
    await put('project-types/fi/field-visit/manifest.json');
    const registry = new KnowledgeRegistry(home);
    for (const [catalogId, digit, source] of [
      ['roof-codes', 'a', 'file'],
      ['world-facts', 'b', 'gilde'],
    ] as const) {
      const ref = {
        publisherId: 'me',
        catalogId,
        version: '1.0.0',
        contentDigest: digit.repeat(64),
        storageScope: 'user' as const,
      };
      registry.upsert(ref, { source });
      const dir = knowledgeCatalogVersionDir(home, 'me', catalogId, '1.0.0', ref.contentDigest);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'manifest.json'), '{}');
    }
    await put('knowledge/downloads/half.gezk.partial');

    const file = join(out, 'backup.zip');
    const { result } = await backupTo(file);

    const content = (await entriesOf(file)).filter((e) => e.startsWith('content/')).sort();
    expect(content).toEqual([
      'content/craftbook-templates/ro/roof-check/manifest.json',
      'content/craftbook-templates/ro/roof-check/versions/1.0.0/manifest.json',
      `content/knowledge/catalogs/me/roof-codes/1.0.0/${'a'.repeat(16)}/manifest.json`,
      'content/knowledge/registry.json',
      'content/project-types/fi/field-visit/manifest.json',
      'content/scripts/tally.ts',
    ]);
    expect(
      result.manifest.items.filter((i) => i.kind === 'content-folder').map((i) => i.id),
    ).toEqual(['scripts', 'craftbook-templates', 'project-types', 'knowledge']);

    const without = join(out, 'without.zip');
    await backupTo(without, { include: { content: false } });
    expect((await entriesOf(without)).some((e) => e.startsWith('content/'))).toBe(false);
  });

  it('finishes when files it has listed are deleted before the archive is written', async () => {
    // The ZIP library opened every file only after the last one was listed. A
    // file deleted meanwhile raised an event nobody handled, which stopped
    // the daemon.
    const project = await store.createProject({ name: 'Roof Survey' });
    const workspace = join(home, 'projects', project.id, 'workspace');
    for (let n = 0; n < 40; n++) await writeFile(join(workspace, `note-${n}.md`), `note ${n}`);
    const update = jobs.update.bind(jobs);
    vi.spyOn(jobs, 'update').mockImplementation((id, patch) => {
      update(id, patch);
      if (patch.itemsDone) rmSync(workspace, { recursive: true, force: true });
    });

    const file = join(out, 'backup.zip');
    const { job } = await backupTo(file, { include: { gezels: [], projects: [project.id] } });
    expect(job.status).toBe('done');
    expect((await entriesOf(file)).filter((e) => e.includes('/note-'))).toHaveLength(40);
  });

  it('leaves out a file that is gone, and says exactly what it holds', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    const workspace = join(home, 'projects', project.id, 'workspace');
    const log = join(workspace, 'visits.log');
    await writeFile(join(workspace, 'draft.md'), 'soon gone');
    await writeFile(log, 'one\n');
    beforeOpen.run = async (path) => {
      if (path.endsWith('draft.md')) await rm(path, { force: true });
      if (path === log) await appendFile(path, 'two\n');
    };

    const file = join(out, 'backup.zip');
    await backupTo(file, { include: { projects: [project.id] } });

    const entries = await entriesOf(file);
    expect(entries.some((e) => e.endsWith('draft.md'))).toBe(false);
    expect(await readEntry(file, `projects/${project.id}/workspace/visits.log`)).toBe('one\ntwo\n');
    const manifest = BackupManifestSchema.parse(JSON.parse(await readEntry(file, 'manifest.json')));
    const item = manifest.items.find((i) => i.id === project.id)!;
    const files = entries.filter((e) => e.startsWith(`${item.entryPrefix}/`));
    expect(item.fileCount).toBe(files.length);
    let bytes = 0;
    for (const entry of files) bytes += Buffer.byteLength(await readEntry(file, entry));
    expect(item.bytes).toBe(bytes);
  });

  it('stops with the reason when the disk fills while a file is being read', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    const video = join(home, 'projects', project.id, 'workspace', 'walkthrough.mp4');
    await writeFile(video, randomBytes(4 * 1024 * 1024));
    disk.room = 512 * 1024;

    const job = jobs.create('backup');
    await expect(runBackup(deps(), { outPath: join(out, 'backup.zip') }, job)).rejects.toThrow(
      /no space left/,
    );
    expect(jobs.get(job.id)?.error).toMatch(/no space left/);
  });

  it('names the file it cannot read, and leaves no archive behind', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    await writeFile(join(home, 'projects', project.id, 'workspace', 'open.xlsx'), 'cells');
    beforeOpen.run = async (path) => {
      if (path.endsWith('open.xlsx'))
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    };

    const file = join(out, 'backup.zip');
    const job = jobs.create('backup');
    await expect(runBackup(deps(), { outPath: file }, job)).rejects.toThrow(/open\.xlsx/);
    expect(jobs.get(job.id)).toMatchObject({ status: 'error' });
    expect(jobs.get(job.id)?.error).toMatch(/No backup was made.*open\.xlsx.*try again/);
    await expect(access(file)).rejects.toThrow();
    await expect(access(`${file}.partial`)).rejects.toThrow();
  });

  it('stops at a folder it cannot read, which the plan already named', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    const photos = join(home, 'projects', project.id, 'workspace', 'photos');
    await mkdir(photos);
    await writeFile(join(photos, 'roof.jpg'), 'pixels');
    locked.add(photos);

    const plan = await planBackup(deps(), {});
    expect(plan.warnings.join('\n')).toContain(photos);
    const file = join(out, 'backup.zip');
    const job = jobs.create('backup');
    await expect(runBackup(deps(), { outPath: file }, job)).rejects.toThrow(/photos/);
    await expect(access(file)).rejects.toThrow();
  });

  it('keeps a project in the backup when its whole folder will not open', async () => {
    const project = await store.createProject({ name: 'Roof Survey' });
    locked.add(join(home, 'projects', project.id));
    const plan = await planBackup(deps(), {});
    expect(plan.items.map((item) => item.id)).toContain(project.id);
  });

  it('carries a gezel and a project Gezel can no longer open, and says so', async () => {
    const gezel = await store.createGezel({ name: 'Archivist' });
    const project = await store.createProject({ name: 'Roof Survey' });
    await writeFile(join(home, 'gezels', gezel.id, 'gezel.md'), '---\nid: [cut off');
    await writeFile(join(home, 'projects', project.id, 'project.json'), '{"id": "cut off');
    store = new Store({ home });

    const plan = await planBackup(deps(), {});
    for (const id of [gezel.id, project.id]) {
      expect(plan.items.map((item) => item.id)).toContain(id);
      expect(plan.warnings.join('\n')).toContain(`"${id}" does not open in Gezel`);
    }
    const file = join(out, 'backup.zip');
    await backupTo(file);
    const entries = await entriesOf(file);
    expect(entries.some((e) => e.endsWith(`${gezel.id}/gezel.md`))).toBe(true);
    expect(entries).toContain(`projects/${project.id}/project.json`);
  });

  it('leaves no file behind when the run fails', async () => {
    // Nothing to archive is a failure, not an empty archive that looks like
    // a successful backup of an empty account.
    const file = join(out, 'empty.zip');
    const job = jobs.create('backup');
    await expect(
      runBackup(
        deps(),
        { outPath: file, include: { gezels: [], documents: false, settings: false } },
        job,
      ),
    ).rejects.toThrow(/Nothing selected/);

    await expect(access(file)).rejects.toThrow();
    await expect(access(`${file}.partial`)).rejects.toThrow();
    expect(jobs.get(job.id)?.status).toBe('error');
  });

  it('records where the source install kept its folders, for diagnosis only', async () => {
    await store.createGezel({ name: 'Archivist' });
    const file = join(out, 'backup.zip');
    const { result } = await backupTo(file);
    // Null here means "this install used the default layout" — restore never
    // applies these paths regardless.
    expect(result.manifest.externalFolders).toBeNull();
  });
});
