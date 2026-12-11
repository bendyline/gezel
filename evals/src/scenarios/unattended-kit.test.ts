import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAndAwait } from './helpers.ts';
import {
  KIT_BUGS,
  KIT_CHECK,
  KIT_MODULES,
  KIT_REFERENCE_INDEX,
  KIT_SOURCES,
  KIT_TEST_RUNNER,
  kitFailureSummary,
  kitWithBugs,
} from './unattended-kit.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'gezel-shopkit-test-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content, 'utf8');
  }
  return dir;
}

const node = (dir: string, args: string[]) =>
  spawnAndAwait(process.execPath, args, { cwd: dir, env: process.env, timeoutMs: 30_000 });

function libFiles(sources: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(sources).map(([name, source]) => [`lib/${name}.js`, source]),
  );
}

/** The functions the check names as failing. */
function failingFunctions(stderr: string): string[] {
  const listed = kitFailureSummary(stderr).split(', in: ')[1];
  return listed ? listed.split(', ').map((name) => name.trim()) : [];
}

describe('shopkit', () => {
  it('the reference passes the check as long-write seeds it', async () => {
    const dir = await folder({
      'check.js': KIT_CHECK,
      'src/kit.js': KIT_REFERENCE_INDEX,
      ...Object.fromEntries(KIT_MODULES.map((name) => [`src/${name}.js`, KIT_SOURCES[name]])),
    });
    const run = await node(dir, ['check.js']);
    expect(run.stderr).toBe('');
    expect(run.stdout).toMatch(/^OK \d+ checks/);
    expect(run.exitCode).toBe(0);
  });

  it('the check fails with no kit written', async () => {
    const dir = await folder({ 'check.js': KIT_CHECK });
    expect((await node(dir, ['check.js'])).exitCode).not.toBe(0);
  });

  it('has one bug for each exported function, each in its own module once', () => {
    const exported = KIT_MODULES.flatMap((name) => {
      const list = KIT_SOURCES[name].match(/module\.exports = \{([^}]*)\}/)?.[1] ?? '';
      return list
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    });
    expect(exported).toHaveLength(26);
    expect(KIT_BUGS.map((bug) => bug.fn).sort()).toEqual([...exported].sort());
    for (const bug of KIT_BUGS) {
      expect(KIT_SOURCES[bug.module].split(bug.correct).length, bug.fn).toBe(2);
    }
  });

  it('the reference passes the test runner many-fixes seeds', async () => {
    const dir = await folder({ 'test/run.js': KIT_TEST_RUNNER, ...libFiles(KIT_SOURCES) });
    const run = await node(dir, ['test/run.js']);
    expect(run.stderr).toBe('');
    expect(run.exitCode).toBe(0);
  });

  it('each bug alone fails its own function', async () => {
    for (const bug of KIT_BUGS) {
      const dir = await folder({ 'test/run.js': KIT_TEST_RUNNER, ...libFiles(kitWithBugs([bug])) });
      const run = await node(dir, ['test/run.js']);
      expect(run.exitCode, bug.fn).toBe(1);
      expect(failingFunctions(run.stderr), bug.fn).toContain(bug.fn);
    }
  }, 120_000);

  it('the seeded lib fails in every function', async () => {
    const dir = await folder({ 'test/run.js': KIT_TEST_RUNNER, ...libFiles(kitWithBugs()) });
    const run = await node(dir, ['test/run.js']);
    expect(run.exitCode).toBe(1);
    expect(failingFunctions(run.stderr).sort()).toEqual(KIT_BUGS.map((bug) => bug.fn).sort());
  });
});
