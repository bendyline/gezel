import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import { AmbientGitHubAuth } from '../github/ambient.js';
import { isGitInstalled, runGit } from './git.js';
import { GitManager } from './manager.js';
import {
  PULL_CHECKOUTS_DIR,
  parsePullCheckoutName,
  pullCheckoutDir,
  taskCheckoutDir,
} from './pull-checkouts.js';

const NO_SECRETS = {
  backend: 'file',
  get: async () => null,
  set: async () => {},
  delete: async () => {},
  has: async () => false,
  listForToolset: async () => [],
} as unknown as SecretStore;

const lf = (s: string) => s.replace(/\r\n/g, '\n');

let scratch: string;
let home: string;
let upstream: string;
let seed: string;
let gitAvailable = true;

async function commit(message: string): Promise<string> {
  await runGit(['add', '-A'], { cwd: seed });
  await runGit(['commit', '-q', '-m', message], { cwd: seed });
  return (await runGit(['rev-parse', 'HEAD'], { cwd: seed })).stdout.trim();
}

/** Publish the seed's HEAD as pull request `n`, the way GitHub keeps it. */
async function publishPull(n: number): Promise<string> {
  const sha = (await runGit(['rev-parse', 'HEAD'], { cwd: seed })).stdout.trim();
  await runGit(['push', '-q', '-f', 'origin', `HEAD:refs/pull/${n}/head`], { cwd: seed });
  return sha;
}

beforeEach(async () => {
  gitAvailable = await isGitInstalled();
  scratch = await mkdtemp(join(tmpdir(), 'gezel-pull-checkouts-'));
  home = join(scratch, 'home');
  if (!gitAvailable) return;
  upstream = join(scratch, 'upstream.git');
  await mkdir(upstream, { recursive: true });
  await runGit(['init', '--bare', '-q'], { cwd: upstream });
  seed = join(scratch, 'seed');
  await mkdir(seed, { recursive: true });
  await runGit(['init', '-q'], { cwd: seed });
  await runGit(['config', 'user.email', 'test@example.com'], { cwd: seed });
  await runGit(['config', 'user.name', 'Test'], { cwd: seed });
  await writeFile(join(seed, 'README.md'), '# main\n', 'utf8');
  await commit('init');
  await runGit(['branch', '-M', 'main'], { cwd: seed });
  await runGit(['remote', 'add', 'origin', upstream], { cwd: seed });
  await runGit(['push', '-q', '-u', 'origin', 'main'], { cwd: seed });
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function manager(): Promise<{ git: GitManager; store: Store }> {
  const store = new Store({ home });
  await store.ensureLayout();
  const git = new GitManager(
    home,
    store,
    NO_SECRETS,
    new AmbientGitHubAuth({ env: {}, ghToken: async () => null }),
  );
  return { git, store };
}

describe('pull request checkouts', () => {
  it('name a folder for the project and task, and parse it back', () => {
    const dir = pullCheckoutDir('/clones/acme', 'my-project', 12);
    expect(dir.replace(/\\/g, '/')).toBe(`/clones/acme/${PULL_CHECKOUTS_DIR}/my-project--12`);
    expect(parsePullCheckoutName('my-project--12')).toEqual({
      projectId: 'my-project',
      ownerNum: 12,
    });
    expect(parsePullCheckoutName('notes')).toBeNull();
    expect(parsePullCheckoutName('x--0')).toBeNull();
    expect(taskCheckoutDir(home, { id: 'p' }, 3)).toBeNull();
  });

  it('check out the pull request head, reuse it, and follow a new commit', async () => {
    if (!gitAvailable) return;
    const { git, store } = await manager();
    const project = await store.createProject({ name: 'Review', github: { url: upstream } });

    await runGit(['checkout', '-q', '-b', 'feature'], { cwd: seed });
    await writeFile(join(seed, 'feature.ts'), 'export const answer = 42;\n', 'utf8');
    await commit('feature');
    const first = await publishPull(12);
    // The person's own checkout is on main; the pull request is elsewhere.
    const made = await git.ensurePullRequestCheckout(project, { ownerNum: 5, number: 12 });
    expect(made.headSha).toBe(first);
    expect(made.dir).toBe(git.pullRequestCheckoutDir(project, 5));
    expect(lf(await readFile(join(made.dir, 'feature.ts'), 'utf8'))).toBe(
      'export const answer = 42;\n',
    );

    const again = await git.ensurePullRequestCheckout(project, {
      ownerNum: 5,
      number: 12,
      headSha: first,
    });
    expect(again).toEqual(made);

    await writeFile(join(seed, 'feature.ts'), 'export const answer = 43;\n', 'utf8');
    const second = await commit('feature, again');
    await publishPull(12);
    const moved = await git.ensurePullRequestCheckout(project, { ownerNum: 5, number: 12 });
    expect(moved.headSha).toBe(second);
    expect(lf(await readFile(join(moved.dir, 'feature.ts'), 'utf8'))).toBe(
      'export const answer = 43;\n',
    );

    // The commit the API named wins when the clone has it, so the checkout
    // matches the mirrored corpus even if a push landed in between.
    const pinned = await git.ensurePullRequestCheckout(project, {
      ownerNum: 5,
      number: 12,
      headSha: first,
    });
    expect(pinned.headSha).toBe(first);
    expect(lf(await readFile(join(pinned.dir, 'feature.ts'), 'utf8'))).toBe(
      'export const answer = 42;\n',
    );
  });

  it('write a symlink in the pull request as a plain file', async () => {
    if (!gitAvailable) return;
    const { git, store } = await manager();
    const project = await store.createProject({ name: 'Links', github: { url: upstream } });
    await runGit(['checkout', '-q', '-b', 'sneaky'], { cwd: seed });
    try {
      await symlink('../../../../../../etc/hosts', join(seed, 'hosts'));
    } catch {
      return; // no symlinks on this machine (Windows without developer mode)
    }
    await commit('add a link out');
    await publishPull(3);
    const { dir } = await git.ensurePullRequestCheckout(project, { ownerNum: 9, number: 3 });
    const entry = await lstat(join(dir, 'hosts'));
    expect(entry.isSymbolicLink()).toBe(false);
    expect(await readFile(join(dir, 'hosts'), 'utf8')).toBe('../../../../../../etc/hosts');
  });

  it('remove a settled task’s checkout, and sweep the ones nothing removed', async () => {
    if (!gitAvailable) return;
    const { git, store } = await manager();
    const project = await store.createProject({ name: 'Sweep', github: { url: upstream } });
    await runGit(['checkout', '-q', '-b', 'one'], { cwd: seed });
    await writeFile(join(seed, 'one.txt'), 'one\n', 'utf8');
    await commit('one');
    await publishPull(1);
    const live = await git.ensurePullRequestCheckout(project, { ownerNum: 1, number: 1 });
    const settled = await git.ensurePullRequestCheckout(project, { ownerNum: 2, number: 1 });
    const removed = await git.ensurePullRequestCheckout(project, { ownerNum: 3, number: 1 });

    await git.removePullRequestCheckout(project, 3);
    expect(existsSync(removed.dir)).toBe(false);

    const swept = await git.sweepPullRequestCheckouts(
      async (projectId, ownerNum) => projectId === project.id && ownerNum === 1,
    );
    expect(swept).toBe(1);
    expect(existsSync(live.dir)).toBe(true);
    expect(existsSync(settled.dir)).toBe(false);
    // The shared clone no longer lists the removed ones as worktrees.
    const bare = join(live.dir, '..', '..');
    const { stdout } = await runGit(['worktree', 'list', '--porcelain'], { cwd: bare });
    expect(stdout.match(/^worktree /gm)).toHaveLength(2);
  });

  it('refuse a project with no repository link', async () => {
    const { git, store } = await manager();
    const project = await store.createProject({ name: 'Unlinked' });
    const full = await store.getProject(project.id);
    await expect(git.ensurePullRequestCheckout(full!, { ownerNum: 1, number: 1 })).rejects.toThrow(
      /no GitHub repo linked/,
    );
  });
});
