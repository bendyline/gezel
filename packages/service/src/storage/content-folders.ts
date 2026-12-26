import { access, mkdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  type BackupContentFolderId,
  KnowledgeUserRegistrySchema,
  ScriptNameSchema,
  createLogger,
  isSafeEntityId,
} from '@bendyline/gezel';
import {
  KnowledgeRegistry,
  type KnowledgeRegistryEntry,
} from '@bendyline/gezel-inference/internal/knowledge/registry';
import {
  aiAppsRoot,
  craftbookShardPrefix,
  craftbookTemplatesRoot,
  knowledgeCatalogVersionDir,
  knowledgeDir,
  projectTypesRoot,
  userScriptsDir,
} from '@bendyline/gezel/paths';
import { readDirIfPresent } from '../fs/state-file.js';
import { listGezapps, restoreGezapps } from '../project-type/gezapp.js';
import { placeFile, placeFolder } from './place.js';

const log = createLogger('storage');

/**
 * The folders beside the crew and projects that a backup carries: what is in
 * each one, and how a restore adds it back.
 *
 * Both directions read the same layout through the same helpers, so a backup
 * never carries something its restore would then ignore.
 */

export interface ContentFolder {
  id: BackupContentFolderId;
  label: string;
  root: string;
  /** What to archive: files and whole folders, as paths relative to `root`. */
  include: string[];
}

export async function listContentFolders(
  home: string,
): Promise<{ folders: ContentFolder[]; warnings: string[] }> {
  const warnings: string[] = [];
  const folders: ContentFolder[] = [
    {
      id: 'scripts',
      label: 'Your scripts',
      root: userScriptsDir(home),
      include: await scriptFiles(userScriptsDir(home)),
    },
    {
      id: 'craftbook-templates',
      label: 'Your craftbooks',
      root: craftbookTemplatesRoot(home),
      include: await itemFolders(craftbookTemplatesRoot(home)),
    },
    {
      id: 'project-types',
      label: 'Your project types',
      root: projectTypesRoot(home),
      include: await itemFolders(projectTypesRoot(home)),
    },
  ];

  try {
    const apps = (await listGezapps(home)).filter((app) => app.receipt !== null);
    folders.push({
      id: 'ai-apps',
      label: 'AI apps',
      root: aiAppsRoot(home),
      include:
        apps.length === 0
          ? []
          : ['registry.json', ...apps.map((app) => `${app.entry.appId}/${app.entry.version}`)],
    });
  } catch (err) {
    log.warn(`[backup] AI apps left out: ${messageOf(err)}`);
    warnings.push('Your AI apps could not be read, so they are not in this backup.');
  }

  const catalogs = new KnowledgeRegistry(home).read().catalogs;
  const onlyHere = catalogs.filter(isOnlyCopy);
  folders.push({
    id: 'knowledge',
    label: 'Knowledge catalogs',
    root: knowledgeDir(home),
    include:
      onlyHere.length === 0
        ? []
        : ['registry.json', ...onlyHere.map((entry) => catalogFolder(home, entry))],
  });
  if (catalogs.some((entry) => !isOnlyCopy(entry) && entry.source !== 'bundled')) {
    warnings.push(
      'Knowledge catalogs that Gezel can download again are not in this backup. Add them again after restoring.',
    );
  }

  return { folders: folders.filter((folder) => folder.include.length > 0), warnings };
}

/**
 * Add one folder's content from a backup to the one here. Anything already
 * here under the same name is kept as it is. Returns what could not be put
 * back; the rest still lands.
 */
export async function restoreContentFolder(
  home: string,
  id: BackupContentFolderId,
  staged: string,
): Promise<string[]> {
  try {
    switch (id) {
      case 'scripts':
        return await restoreScripts(staged, userScriptsDir(home));
      case 'craftbook-templates':
        return await restoreItemFolders(staged, craftbookTemplatesRoot(home));
      case 'project-types':
        return await restoreItemFolders(staged, projectTypesRoot(home));
      case 'ai-apps':
        return (await restoreGezapps(home, staged)).map((appId) => `AI app ${appId}`);
      case 'knowledge':
        return await restoreCatalogs(home, staged);
    }
  } catch (err) {
    log.warn(`[restore] could not restore ${id}: ${messageOf(err)}`);
    return [id];
  }
}

/** The scripts in a user script library, by file name. */
async function scriptFiles(root: string): Promise<string[]> {
  return ((await readDirIfPresent(root)) ?? [])
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .filter((name) => ScriptNameSchema.safeParse(name.slice(0, -3)).success)
    .sort();
}

async function restoreScripts(staged: string, root: string): Promise<string[]> {
  await mkdir(root, { recursive: true });
  return eachUnrestored(await scriptFiles(staged), 'script', async (name) => {
    await placeFile(join(staged, name), join(root, name));
  });
}

/** Every `<first two letters>/<id>` folder of a local catalog source. */
async function itemFolders(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const prefix of await folderNames(root)) {
    for (const id of await folderNames(join(root, prefix))) {
      if (isSafeEntityId(id) && prefix === craftbookShardPrefix(id)) found.push(`${prefix}/${id}`);
    }
  }
  return found.sort();
}

async function restoreItemFolders(staged: string, root: string): Promise<string[]> {
  return eachUnrestored(await itemFolders(staged), 'item', async (item) => {
    const target = join(root, ...item.split('/'));
    if (await isPresent(target)) return;
    await placeFolder(join(staged, ...item.split('/')), target);
  });
}

/**
 * Whether these may be the only copy of a catalog. One built or added from a
 * file is, one Gezel's catalog lists is a download away, and one from before
 * the source was recorded could be either.
 */
function isOnlyCopy(entry: KnowledgeRegistryEntry): boolean {
  return (
    entry.ref.storageScope === 'user' && entry.source !== 'bundled' && entry.source !== 'gilde'
  );
}

/** A catalog version's folder relative to the knowledge folder, '/'-joined. */
function catalogFolder(home: string, { ref }: KnowledgeRegistryEntry): string {
  const dir = knowledgeCatalogVersionDir(
    home,
    ref.publisherId,
    ref.catalogId,
    ref.version,
    ref.contentDigest,
  );
  return relative(knowledgeDir(home), dir).replaceAll('\\', '/');
}

/**
 * The catalog is only placed and listed here. The knowledge manager checks
 * every byte of it before opening it at the next start, and turns it off with
 * the reason when it does not hold up.
 */
async function restoreCatalogs(home: string, staged: string): Promise<string[]> {
  const carried = KnowledgeUserRegistrySchema.parse(
    JSON.parse(await readFile(join(staged, 'registry.json'), 'utf8')),
  );
  const registry = new KnowledgeRegistry(home);
  const missing = carried.catalogs.filter(
    (entry) =>
      isOnlyCopy(entry) &&
      !registry.read().catalogs.some((here) => here.ref.catalogId === entry.ref.catalogId),
  );
  const byName = new Map(missing.map((entry) => [entry.ref.catalogId, entry]));
  return eachUnrestored([...byName.keys()], 'knowledge catalog', async (name) => {
    const entry = byName.get(name)!;
    const folder = catalogFolder(home, entry).split('/');
    const target = join(knowledgeDir(home), ...folder);
    if (!(await isPresent(target))) await placeFolder(join(staged, ...folder), target);
    registry.upsert(entry.ref, {
      enabled: entry.enabled,
      ...(entry.autoUpdate === undefined ? {} : { autoUpdate: entry.autoUpdate }),
      ...(entry.source === undefined ? {} : { source: entry.source }),
    });
  });
}

/** Restore each name on its own, so one bad item does not cost the others. */
async function eachUnrestored(
  names: string[],
  what: string,
  restore: (name: string) => Promise<void>,
): Promise<string[]> {
  const unrestored: string[] = [];
  for (const name of names) {
    try {
      await restore(name);
    } catch (err) {
      log.warn(`[restore] could not restore ${what} ${name}: ${messageOf(err)}`);
      unrestored.push(name);
    }
  }
  return unrestored;
}

async function folderNames(dir: string): Promise<string[]> {
  const entries = (await readDirIfPresent(dir)) ?? [];
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function isPresent(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
