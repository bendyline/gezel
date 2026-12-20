import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isWithin, prepareRun } from './options.js';

describe('isWithin', () => {
  it.each([
    ['/a', '/a', true],
    ['/a/b', '/a', true],
    ['/ab', '/a', false],
    ['/a/..b', '/a', true],
    ['/', '/a', false],
  ])('%s in %s: %s', (inner, outer, expected) => {
    expect(isWithin(inner, outer)).toBe(expected);
  });
});

describe('prepareRun', () => {
  let root: string;
  let hidden: string;
  let program: string;
  let read: string;
  let write: string;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-options-')));
    hidden = join(root, 'home');
    read = join(hidden, 'project');
    write = join(root, 'out');
    program = join(root, 'bin', 'scan');
    await mkdir(read, { recursive: true });
    await mkdir(write);
    await mkdir(join(root, 'bin'));
    await writeFile(program, '#!/bin/sh\n');
    await chmod(program, 0o755);
    await writeFile(join(hidden, 'tool'), '#!/bin/sh\n');
    await chmod(join(hidden, 'tool'), 0o755);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('resolves a valid run, with the write folder as its working folder', async () => {
    const result = await prepareRun({ program, args: ['--json'], read: [read], write }, [hidden]);
    expect(result).toMatchObject({
      ok: true,
      run: { program, args: ['--json'], read: [read], write, cwd: write, env: {}, programs: [] },
    });
  });

  it('resolves links to where they lead', async () => {
    const link = join(root, 'link');
    await symlink(read, link);
    const result = await prepareRun({ program, read: [link], write }, [hidden]);
    expect(result.ok && result.run.read).toEqual([read]);
  });

  it.each([
    ['a relative program', () => ({ program: 'scan', write })],
    [
      'a program in a folder that holds a hidden one',
      () => ({ program: join(hidden, 'tool'), write }),
    ],
    ['a read folder that holds a hidden one', () => ({ program, read: [root], write })],
    ['a read folder inside the write folder', () => ({ program, read: [write], write })],
    ['a write folder that is missing', () => ({ program, write: join(root, 'missing') })],
    ['a working folder outside', () => ({ program, write, cwd: join(root, 'bin') })],
    ['an environment variable with a bad name', () => ({ program, write, env: { 'A=B': '1' } })],
    ['a limit above its ceiling', () => ({ program, write, limits: { wallMs: 1e12 } })],
    ['a NUL in an argument', () => ({ program, write, args: ['a\0b'] })],
  ])('refuses %s', async (_name, options) => {
    const result = await prepareRun(options(), [hidden]);
    expect(result.ok).toBe(false);
  });
});
