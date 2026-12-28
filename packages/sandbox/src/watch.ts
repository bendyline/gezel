import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { listLinuxProcesses } from './linux.js';

export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  rssBytes: number;
  cpuMs: number;
}

const PS = '/bin/ps';
const PS_COLUMNS = 'pid=,ppid=,pgid=,rss=,time=';

/** Processor time as macOS `ps` prints it: `m:ss.cc`, where minutes go past 59. */
export function parseCpuTime(text: string): number | null {
  const match = /^(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  return match ? Math.round((Number(match[1]) * 60 + Number(match[2])) * 1000) : null;
}

export function parsePs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const [pid, ppid, pgid, rss, time] = line.trim().split(/\s+/);
    const cpuMs = parseCpuTime(time ?? '');
    const numbers = [pid, ppid, pgid, rss].map(Number);
    if (cpuMs === null || numbers.some((n) => !Number.isSafeInteger(n))) continue;
    const [p, pp, pg, kb] = numbers as [number, number, number, number];
    rows.push({ pid: p, ppid: pp, pgid: pg, rssBytes: kb * 1024, cpuMs });
  }
  return rows;
}

/** The run's processes: its process group, and whatever descends from its first process. */
export function treeOf(rows: readonly ProcessRow[], root: number): ProcessRow[] {
  const members = new Set<number>([root]);
  for (const row of rows) if (row.pgid === root) members.add(row.pid);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (!members.has(row.pid) && members.has(row.ppid)) {
        members.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => members.has(row.pid));
}

/** Every process on this computer. An empty list means they could not be read. */
export function listProcesses(): Promise<ProcessRow[]> {
  if (process.platform === 'linux') return listLinuxProcesses();
  return new Promise((resolve) => {
    execFile(
      PS,
      ['-axo', PS_COLUMNS],
      { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, env: { PATH: '/usr/bin:/bin' } },
      (error, stdout) => resolve(error ? [] : parsePs(stdout)),
    );
  });
}

/** Past this many entries a write folder counts as full. Counting them would take too long. */
export const MAX_COUNTED_ENTRIES = 1_000_000;

/** Bytes in a folder, links not followed. `Infinity` when it holds too many entries to count. */
export async function folderBytes(folder: string): Promise<number> {
  let bytes = 0;
  let entries = 0;
  const pending = [folder];
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue; // Removed while we looked.
    }
    for (const name of names) {
      entries += 1;
      if (entries > MAX_COUNTED_ENTRIES) return Number.POSITIVE_INFINITY;
      const path = join(dir, name);
      try {
        const info = await lstat(path);
        if (info.isDirectory()) pending.push(path);
        else bytes += info.size;
      } catch {
        // Removed while we looked.
      }
    }
  }
  return bytes;
}
