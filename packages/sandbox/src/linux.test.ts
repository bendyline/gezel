import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from './limits.js';
import { LINUX_LIMIT_EXITS, elfInterpreter, linuxHelperArgs, parseProcStat } from './linux.js';

/** A 64-bit little-endian ELF header with one program header: the loader's name. */
function elfWithLoader(loader: string): Buffer {
  const name = Buffer.from(`${loader}\0`);
  const file = Buffer.alloc(120 + name.length);
  file.writeUInt32BE(0x7f454c46, 0);
  file[4] = 2;
  file[5] = 1;
  file.writeBigUInt64LE(64n, 32);
  file.writeUInt16LE(56, 54);
  file.writeUInt16LE(1, 56);
  file.writeUInt32LE(3, 64);
  file.writeBigUInt64LE(120n, 72);
  file.writeBigUInt64LE(BigInt(name.length), 96);
  name.copy(file, 120);
  return file;
}

describe('elfInterpreter', () => {
  let root: string;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-elf-')));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reads the loader a program names', async () => {
    const path = join(root, 'dynamic');
    await writeFile(path, elfWithLoader('/lib/ld-linux-aarch64.so.1'));
    expect(await elfInterpreter(path)).toBe('/lib/ld-linux-aarch64.so.1');
  });

  it('finds none in a script, a static program or a missing file', async () => {
    const script = join(root, 'script');
    await writeFile(script, '#!/bin/sh\necho hi\n');
    expect(await elfInterpreter(script)).toBeNull();
    const fixed = elfWithLoader('/x');
    fixed.writeUInt32LE(1, 64); // A loadable segment, not a loader.
    const staticProgram = join(root, 'static');
    await writeFile(staticProgram, fixed);
    expect(await elfInterpreter(staticProgram)).toBeNull();
    expect(await elfInterpreter(join(root, 'missing'))).toBeNull();
  });
});

describe('linuxHelperArgs', () => {
  let root: string;
  let program: string;
  let loader: string;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-args-')));
    loader = join(root, 'ld.so');
    program = join(root, 'scanner');
    await writeFile(loader, 'loader');
    await writeFile(program, elfWithLoader(loader));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const input = (programs: string[] = []) => ({
    program,
    args: ['dir', '/project'],
    programs,
    read: ['/project'],
    write: '/out',
    scratch: '/scratch',
    limits: { ...DEFAULT_LIMITS, cpuMs: 2500, writeBytes: 1024 },
  });

  it('allows the program and its loader to run, and nothing else', async () => {
    const args = await linuxHelperArgs(input());
    const pairs = (flag: string) => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
    expect(pairs('--exec')).toEqual([program, loader]);
    expect(pairs('--read')).toEqual(expect.arrayContaining(['/project', root]));
    expect(pairs('--write')).toEqual(expect.arrayContaining(['/out', '/scratch']));
    expect(args).toEqual(expect.arrayContaining(['--deny-sockets', '--deny-signals', '--reap']));
    expect(args).toContain('--deny-processes');
    expect(pairs('--cpu-seconds')).toEqual(['4']);
    expect(pairs('--file-bytes')).toEqual(['1025']);
    expect(args.slice(args.indexOf('--'))).toEqual(['--', program, 'dir', '/project']);
  });

  it('lets the program start the programs it names', async () => {
    const args = await linuxHelperArgs(input([loader]));
    expect(args).not.toContain('--deny-processes');
  });

  it('knows the kernel’s limit signals', () => {
    expect(LINUX_LIMIT_EXITS[152]).toBe('cpuMs');
    expect(LINUX_LIMIT_EXITS[153]).toBe('writeBytes');
  });
});

describe('parseProcStat', () => {
  it('reads a process, whatever its name holds', () => {
    const line =
      '4242 (my (odd) prog) S 4200 4242 4242 0 -1 4194560 100 0 0 0 150 50 0 0 20 0 3 0 1000 123456789 2048 18446744073709551615';
    expect(parseProcStat(line, 4096)).toEqual({
      pid: 4242,
      ppid: 4200,
      pgid: 4242,
      rssBytes: 2048 * 4096,
      cpuMs: 2000,
    });
  });

  it('refuses a line it cannot read', () => {
    expect(parseProcStat('garbage', 4096)).toBeNull();
    expect(parseProcStat('12 (x) S', 4096)).toBeNull();
  });
});
