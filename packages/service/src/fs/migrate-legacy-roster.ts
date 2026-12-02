import fs from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel';

const log = createLogger('store');

async function existing(path: string) {
  try {
    return await fs.lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Run before seeding an empty roster. A failed move is retried on the next boot. */
export async function migrateLegacyRoster(home: string, gezels: string): Promise<void> {
  const agents = join(home, 'agents');
  const legacy = await existing(agents);
  if (!legacy) return;
  if (!legacy.isDirectory()) throw new Error(`Expected a legacy roster directory at ${agents}`);
  const current = await existing(gezels);
  if (!current) {
    await fs.rename(agents, gezels);
    return;
  }
  if (!current.isDirectory()) throw new Error(`Expected a roster directory at ${gezels}`);

  // Older boots could create both roots. Move intact identities and leave
  // both copies of any collision available for deliberate reconciliation.
  let retained = false;
  for (const entry of await fs.readdir(agents, { withFileTypes: true })) {
    const destination = join(gezels, entry.name);
    if (!entry.isDirectory() || (await existing(destination))) {
      log.warn(`[store] retained legacy roster entry at ${join(agents, entry.name)}`);
      retained = true;
      continue;
    }
    await fs.rename(join(agents, entry.name), destination);
  }
  if (!retained) await fs.rmdir(agents);
}
