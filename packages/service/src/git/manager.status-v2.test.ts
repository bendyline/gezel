import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  SecretKey,
  SecretStore,
  SecretStoreBackend,
} from '@bendyline/gezel-inference/internal/secrets/types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { AmbientGitHubAuth } from '../github/ambient.js';
import { isGitInstalled, runGit } from './git.js';
import { GitManager } from './manager.js';

vi.setConfig({ testTimeout: 60_000 });

/**
 * Status reads a checkout in one `git status --porcelain=v2 --branch` run
 * (docs/footprint.md). Each case here builds a real repository and checks
 * that run against the old question-by-question path, field for field.
 */

class NoSecrets implements SecretStore {
  readonly backend: SecretStoreBackend = 'file';
  async get(_key: SecretKey): Promise<string | null> {
    return null;
  }
  async set(): Promise<void> {}
  async delete(): Promise<void> {}
  async has(): Promise<boolean> {
    return false;
  }
  async listForToolset(): Promise<string[]> {
    return [];
  }
}

interface StatusPaths {
  checkoutStatusInOneRun(dir: string): Promise<unknown>;
  checkoutStatusRunByRun(dir: string): Promise<unknown>;
}

let gitAvailable = true;
let home: string;
let scratch: string;
let paths: StatusPaths;

beforeAll(async () => {
  gitAvailable = await isGitInstalled();
  home = await mkdtemp(join(tmpdir(), 'gezel-status-home-'));
  scratch = await mkdtemp(join(tmpdir(), 'gezel-status-'));
  const store = new Store({ home });
  await store.ensureLayout();
  const manager = new GitManager(
    home,
    store,
    new NoSecrets(),
    new AmbientGitHubAuth({ env: {}, ghToken: async () => null }),
  );
  paths = manager as unknown as StatusPaths;
});

afterAll(async () => {
  const opts = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
  await rm(home, opts);
  await rm(scratch, opts);
});

let counter = 0;
async function git(dir: string, ...args: string[]): Promise<string> {
  return (await runGit(args, { cwd: dir })).stdout;
}

async function repo(name: string): Promise<string> {
  const dir = join(scratch, `${name}-${++counter}`);
  await runGit(['init', '-b', 'main', dir], { cwd: scratch });
  await git(dir, 'config', 'user.email', 'test@example.com');
  await git(dir, 'config', 'user.name', 'Test');
  await git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

async function commit(dir: string, file: string, body: string, message: string): Promise<void> {
  await writeFile(join(dir, file), body);
  await git(dir, 'add', file);
  await git(dir, 'commit', '-m', message);
}

/** A bare remote with one commit on main, and a clone of it tracking origin/main. */
async function remoteAndClone(): Promise<{ remote: string; clone: string; other: string }> {
  const seed = await repo('seed');
  await commit(seed, 'a.txt', 'one\n', 'first');
  const remote = join(scratch, `remote-${++counter}.git`);
  await runGit(['clone', '--bare', seed, remote], { cwd: scratch });
  const clone = join(scratch, `clone-${++counter}`);
  await runGit(['clone', remote, clone], { cwd: scratch });
  const other = join(scratch, `other-${++counter}`);
  await runGit(['clone', remote, other], { cwd: scratch });
  for (const dir of [clone, other]) {
    await git(dir, 'config', 'user.email', 'test@example.com');
    await git(dir, 'config', 'user.name', 'Test');
    await git(dir, 'config', 'commit.gpgsign', 'false');
  }
  return { remote, clone, other };
}

async function expectSameStatus(dir: string): Promise<void> {
  const oneRun = await paths.checkoutStatusInOneRun(dir);
  const runByRun = await paths.checkoutStatusRunByRun(dir);
  expect(oneRun).not.toBeNull();
  expect(oneRun).toEqual(runByRun);
}

describe('status in one git run', () => {
  it('matches on a branch both ahead of and behind its upstream', async () => {
    if (!gitAvailable) return;
    const { clone, other } = await remoteAndClone();
    await commit(other, 'b.txt', 'theirs\n', 'remote side');
    await git(other, 'push', 'origin', 'main');
    await commit(clone, 'c.txt', 'mine\n', 'local side');
    await git(clone, 'fetch', 'origin');
    await expectSameStatus(clone);
    expect(await paths.checkoutStatusInOneRun(clone)).toMatchObject({
      branch: 'main',
      counts: { ahead: 1, behind: 1 },
      hasUpstream: true,
    });
  });

  it('matches on a dirty tree with edits, a staged rename, a deletion and untracked files', async () => {
    if (!gitAvailable) return;
    const { clone } = await remoteAndClone();
    await commit(clone, 'gone.txt', 'x\n', 'to delete');
    await commit(clone, 'move.txt', 'moving\n', 'to rename');
    await writeFile(join(clone, 'a.txt'), 'changed\n');
    await git(clone, 'mv', 'move.txt', 'moved.txt');
    await git(clone, 'rm', '-q', 'gone.txt');
    await writeFile(join(clone, 'new file.txt'), 'untracked\n');
    await expectSameStatus(clone);
    expect(await paths.checkoutStatusInOneRun(clone)).toMatchObject({
      working: { dirty: true, changesCount: 4, conflictedCount: 0 },
    });
  });

  it('matches on an unborn branch', async () => {
    if (!gitAvailable) return;
    const dir = await repo('unborn');
    await writeFile(join(dir, 'draft.txt'), 'first\n');
    await expectSameStatus(dir);
    expect(await paths.checkoutStatusInOneRun(dir)).toMatchObject({ branch: undefined });
  });

  it('matches on a detached HEAD', async () => {
    if (!gitAvailable) return;
    const { clone } = await remoteAndClone();
    await commit(clone, 'b.txt', 'two\n', 'second');
    await git(clone, 'checkout', '-q', '--detach', 'HEAD~1');
    await expectSameStatus(clone);
  });

  it('matches when the upstream was deleted and pruned', async () => {
    if (!gitAvailable) return;
    const { clone, other } = await remoteAndClone();
    await git(other, 'checkout', '-q', '-b', 'feature');
    await commit(other, 'f.txt', 'feature\n', 'feature');
    await git(other, 'push', '-q', 'origin', 'feature');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'checkout', '-q', '-b', 'feature', '--track', 'origin/feature');
    await git(other, 'push', '-q', 'origin', '--delete', 'feature');
    await git(clone, 'fetch', '-q', '--prune', 'origin');
    await expectSameStatus(clone);
    expect(await paths.checkoutStatusInOneRun(clone)).toMatchObject({ hasUpstream: false });
  });

  it('matches on a branch with no upstream whose origin branch exists', async () => {
    if (!gitAvailable) return;
    const { clone, other } = await remoteAndClone();
    await git(other, 'checkout', '-q', '-b', 'topic');
    await commit(other, 't.txt', 'topic\n', 'topic');
    await git(other, 'push', '-q', 'origin', 'topic');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'checkout', '-q', '--no-track', '-b', 'topic', 'origin/topic');
    await commit(clone, 'u.txt', 'local\n', 'local');
    await expectSameStatus(clone);
    expect(await paths.checkoutStatusInOneRun(clone)).toMatchObject({
      hasUpstream: true,
      counts: { ahead: 1, behind: 0 },
    });
  });

  it('matches during a merge with a conflict', async () => {
    if (!gitAvailable) return;
    const { clone, other } = await remoteAndClone();
    await commit(other, 'a.txt', 'theirs\n', 'their edit');
    await git(other, 'push', '-q', 'origin', 'main');
    await commit(clone, 'a.txt', 'mine\n', 'my edit');
    await git(clone, 'fetch', '-q', 'origin');
    await runGit(['merge', 'origin/main'], { cwd: clone }).catch(() => {});
    await expectSameStatus(clone);
    expect(await paths.checkoutStatusInOneRun(clone)).toMatchObject({
      mergeInProgress: true,
      working: { conflictedCount: 1 },
    });
  });
});
