/**
 * The hosts a website connection's own pages load from, learned from the
 * windows the person drives (single sign-on, CDNs, an API host). Kept in the
 * connection's private state folder as `hosts.json`, removed with it, and
 * shown to the person, who can take any of them off.
 *
 * Only hosts loaded while the window's main frame was on one of the
 * connection's own sites are learned, never a site the person browsed to.
 */

import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KeyedLock } from '@bendyline/gezel';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import { readJsonToUpdate } from '../../fs/state-file.js';

export const HOSTS_FILE = 'hosts.json';
/** Hosts one connection remembers, at most. */
export const MAX_CONNECTION_HOSTS = 200;

interface HostsFile {
  version: 1;
  hosts: string[];
}

const locks = new KeyedLock();
const HOST_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** A host name in canonical form, or null when it is not one. */
function canonicalHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  return host.length <= 253 && HOST_SHAPE.test(host) ? host : null;
}

function hostsFrom(value: unknown): string[] {
  const file = value as Partial<HostsFile> | null;
  if (file?.version !== 1 || !Array.isArray(file.hosts)) throw new Error('expected a host list');
  return [...new Set(file.hosts.map(canonicalHost).filter((h): h is string => h !== null))];
}

/** The hosts on file. A list that cannot be read allows none. */
export async function readConnectionHosts(stateDir: string): Promise<string[]> {
  try {
    return hostsFrom(JSON.parse(await readFile(join(stateDir, HOSTS_FILE), 'utf8')));
  } catch {
    return [];
  }
}

/** The same for a change, which writes the whole list back: throws when it would not open. */
async function readHostsToUpdate(stateDir: string): Promise<string[]> {
  return (await readJsonToUpdate(join(stateDir, HOSTS_FILE), hostsFrom)) ?? [];
}

async function write(stateDir: string, hosts: string[]): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const file: HostsFile = { version: 1, hosts: [...hosts].sort() };
  await writeFileAtomic(join(stateDir, HOSTS_FILE), JSON.stringify(file));
}

/** Add hosts a window learned; the list keeps the first {@link MAX_CONNECTION_HOSTS}. */
export async function addConnectionHosts(
  stateDir: string,
  learned: readonly string[],
): Promise<string[]> {
  return locks.run(stateDir, async () => {
    const hosts = await readHostsToUpdate(stateDir);
    const known = new Set(hosts);
    for (const raw of learned) {
      if (known.size >= MAX_CONNECTION_HOSTS) break;
      const host = canonicalHost(raw);
      if (host) known.add(host);
    }
    if (known.size === hosts.length) return hosts;
    const next = [...known];
    await write(stateDir, next);
    return next;
  });
}

/** Take one host off the list. */
export async function removeConnectionHost(stateDir: string, host: string): Promise<string[]> {
  return locks.run(stateDir, async () => {
    const hosts = await readHostsToUpdate(stateDir);
    const target = canonicalHost(host);
    const next = hosts.filter((h) => h !== target);
    if (next.length !== hosts.length) await write(stateDir, next);
    return next;
  });
}
