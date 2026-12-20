import { existsSync } from 'node:fs';
import { open, readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import type { SandboxLimits } from './limits.js';
import type { ProcessRow } from './watch.js';

let helper: string | undefined;

/** The `gezel-sandbox` helper that runs programs, set by `configureSandbox`. */
export function linuxHelper(): string | undefined {
  return helper;
}

export function setLinuxHelper(path: string | undefined): void {
  helper = path;
}

/**
 * Folders that hold the person's files. On Linux nothing is readable unless a
 * rule allows it, so these only keep a caller from allowing one of them whole.
 */
export async function linuxHiddenRoots(): Promise<string[]> {
  const roots = ['/home', '/root', '/media', '/mnt', '/run/media', '/tmp', '/var/tmp'];
  try {
    roots.push(await realpath(homedir()));
  } catch {
    // No home folder: nothing more to hide.
  }
  return [...new Set(roots)];
}

/** What a program needs to start: the C library and its settings, and randomness. */
const SYSTEM_READ = [
  '/usr',
  '/lib',
  '/lib64',
  '/lib32',
  '/bin',
  '/sbin',
  '/etc',
  '/dev/urandom',
  '/dev/random',
  '/dev/zero',
];
const SYSTEM_WRITE = ['/dev/null'];

/** The rules this package asks `gezel-sandbox` for. A build without one is not used. */
export const REQUIRED_HELPER_FEATURES = [
  'deny-sockets',
  'deny-processes',
  'deny-signals',
  'landlock',
  'limits',
  'reap',
] as const;

export interface LinuxRunInput {
  program: string;
  args: readonly string[];
  programs: readonly string[];
  read: readonly string[];
  write: string;
  scratch: string;
  limits: SandboxLimits;
}

/** Arguments for `gezel-sandbox` that start one run. */
export async function linuxHelperArgs(input: LinuxRunInput): Promise<string[]> {
  const programs = [input.program, ...input.programs];
  // Each program by itself, so that it can start no other program in its folder.
  const exec = new Set<string>();
  const folders = new Set<string>();
  for (const program of programs) {
    exec.add(program);
    folders.add(dirname(program));
    // A program linked against the C library is started by its loader, which
    // the kernel opens to execute.
    const interpreter = await elfInterpreter(program);
    if (interpreter) {
      try {
        exec.add(await realpath(interpreter));
      } catch {
        // No loader there: the program cannot start, and says so.
      }
    }
  }
  const args = ['--deny-sockets', '--deny-signals', '--reap'];
  if (input.programs.length === 0) args.push('--deny-processes');
  for (const path of SYSTEM_READ.filter((path) => existsSync(path))) args.push('--read', path);
  for (const path of input.read) args.push('--read', path);
  for (const path of folders) args.push('--read', path);
  for (const path of SYSTEM_WRITE.filter((path) => existsSync(path))) args.push('--write', path);
  args.push('--write', input.write, '--write', input.scratch);
  for (const path of exec) args.push('--exec', path);
  // The kernel's own limits back up the measurements. Processor time counts
  // per process here, so the measured total stays the one that stops a run. A
  // file may grow one byte past the write limit, so that the measurement after
  // the run finds the limit passed: Node, for one, ignores SIGXFSZ and fails
  // the write instead.
  args.push('--cpu-seconds', String(Math.ceil(input.limits.cpuMs / 1000) + 1));
  args.push('--file-bytes', String(input.limits.writeBytes + 1));
  args.push('--', input.program, ...input.args);
  return args;
}

/** Signals that the kernel sends when a process passes its limits: SIGXCPU and SIGXFSZ. */
export const LINUX_LIMIT_EXITS: Readonly<Record<number, 'cpuMs' | 'writeBytes'>> = {
  [128 + 24]: 'cpuMs',
  [128 + 25]: 'writeBytes',
};

const PT_INTERP = 3;

/** The loader an ELF program names, or null for a static program or something else. */
export async function elfInterpreter(path: string): Promise<string | null> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(path, 'r');
  } catch {
    return null; // A program that may be run but not read: the kernel starts it.
  }
  try {
    const header = Buffer.alloc(64);
    const { bytesRead } = await file.read(header, 0, 64, 0);
    if (bytesRead < 52 || header.readUInt32BE(0) !== 0x7f454c46) return null;
    const is64 = header[4] === 2;
    if (header[5] !== 1) return null; // Big-endian: not a platform this runs on.
    const phoff = is64 ? Number(header.readBigUInt64LE(32)) : header.readUInt32LE(28);
    const phentsize = header.readUInt16LE(is64 ? 54 : 42);
    const phnum = header.readUInt16LE(is64 ? 56 : 44);
    if (phnum > 256 || phentsize < (is64 ? 56 : 32)) return null;
    const table = Buffer.alloc(phentsize * phnum);
    await file.read(table, 0, table.length, phoff);
    for (let i = 0; i < phnum; i++) {
      const entry = table.subarray(i * phentsize, (i + 1) * phentsize);
      if (entry.readUInt32LE(0) !== PT_INTERP) continue;
      const offset = is64 ? Number(entry.readBigUInt64LE(8)) : entry.readUInt32LE(4);
      const size = is64 ? Number(entry.readBigUInt64LE(32)) : entry.readUInt32LE(16);
      if (size < 2 || size > 4096) return null;
      const name = Buffer.alloc(size);
      await file.read(name, 0, size, offset);
      return name.toString('utf8').replace(/\0.*$/s, '');
    }
    return null;
  } finally {
    await file.close();
  }
}

/** Processor time in /proc is counted in ticks of USER_HZ, which Linux fixes at 100. */
const MS_PER_TICK = 10;
let pageSize: number | undefined;

async function linuxPageSize(): Promise<number> {
  if (pageSize !== undefined) return pageSize;
  pageSize = 4096;
  try {
    const smaps = await readFile('/proc/self/smaps', 'utf8');
    const match = /^KernelPageSize:\s+(\d+) kB$/m.exec(smaps);
    if (match) pageSize = Number(match[1]) * 1024;
  } catch {
    // Keep the common size.
  }
  return pageSize;
}

/** Every process, from /proc, so that no `ps` is needed. */
export async function listLinuxProcesses(): Promise<ProcessRow[]> {
  const page = await linuxPageSize();
  let names: string[];
  try {
    names = await readdir('/proc');
  } catch {
    return [];
  }
  const rows: ProcessRow[] = [];
  await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        let stat: string;
        try {
          stat = await readFile(`/proc/${name}/stat`, 'utf8');
        } catch {
          return; // Ended while we looked.
        }
        const row = parseProcStat(stat, page);
        if (row) rows.push(row);
      }),
  );
  return rows;
}

/** One line of /proc/<pid>/stat. The command name may hold spaces and parentheses. */
export function parseProcStat(line: string, page: number): ProcessRow | null {
  const open = line.indexOf('(');
  const close = line.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(line.slice(0, open).trim());
  const fields = line
    .slice(close + 2)
    .trim()
    .split(' ');
  // Field 3 of the line is the first here: state, ppid, pgrp, ... utime (14),
  // stime (15), ... rss in pages (24).
  const ppid = Number(fields[1]);
  const pgid = Number(fields[2]);
  const ticks = Number(fields[11]) + Number(fields[12]);
  const rssPages = Number(fields[21]);
  if (![pid, ppid, pgid, ticks, rssPages].every(Number.isSafeInteger)) return null;
  return { pid, ppid, pgid, rssBytes: rssPages * page, cpuMs: ticks * MS_PER_TICK };
}
