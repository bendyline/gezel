/**
 * Pull request checkouts: a pull request's head, checked out for one task to
 * read in place of the project's workspace.
 *
 * A review that verifies its findings with `read_file` and `grep_files` in
 * the project's own folder reads whatever branch the person has checked out,
 * with whatever they have not committed. That is the pull request only when
 * the person happens to be on its branch, which a review a lookout started
 * never is.
 *
 * Each checkout is a detached worktree of the repository's shared bare clone
 * (`git-clones/<key>/`), in a folder inside that clone named for the project
 * and the task that made it. So it shares the clone's objects, lives in the
 * "Code checkouts" storage that is never backed up, and holds the clone in
 * place while it exists (the clone sweep keeps a clone with worktrees).
 *
 * The code is someone else's. It is checked out with symlinks written as
 * plain files, so a link in the pull request cannot point a reader outside
 * the folder, and with Git LFS left as pointers. Nothing ever runs in it.
 */

import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type ProjectDetail, createLogger } from '@bendyline/gezel';
import { sharedCloneDir } from '@bendyline/gezel/paths';
import { sharedCloneKey } from '../github/url.js';
import { runGit, worktreeRemove } from './git.js';

const log = createLogger('git');

/** The folder inside a shared clone that holds its pull request checkouts. */
export const PULL_CHECKOUTS_DIR = 'gezel-checkouts';

const COMMIT_SHA = /^[0-9a-f]{40,64}$/;
const FETCH_TIMEOUT_MS = 5 * 60_000;
/** A first checkout of a partial clone downloads every file of the tree. */
const CHECKOUT_TIMEOUT_MS = 15 * 60_000;

export interface GitCredentials {
  baseArgs: string[];
  redact: string[];
}

function folderName(projectId: string, ownerNum: number): string {
  return `${projectId.replace(/[^A-Za-z0-9._-]/g, '_')}--${ownerNum}`;
}

/** The folder one task's pull request checkout lives in, inside the shared clone. */
export function pullCheckoutDir(bareDir: string, projectId: string, ownerNum: number): string {
  return join(bareDir, PULL_CHECKOUTS_DIR, folderName(projectId, ownerNum));
}

/**
 * The folder task `ownerNum`'s checkout lives in, from the project's linked
 * repository; null when the project has no GitHub link. Pure path math, so a
 * reader that holds no GitManager (the chat layer) agrees with it.
 */
export function taskCheckoutDir(
  home: string,
  project: Pick<ProjectDetail, 'id' | 'github'>,
  ownerNum: number,
): string | null {
  const key = project.github?.url ? sharedCloneKey(project.github.url) : null;
  return key ? pullCheckoutDir(sharedCloneDir(home, key), project.id, ownerNum) : null;
}

/** Where the fetched head of pull request `number` is kept in the shared clone. */
export function pullRequestRef(number: number): string {
  return `refs/gezel/pull/${number}`;
}

/** The project and task a checkout folder belongs to, from its name. */
export function parsePullCheckoutName(
  name: string,
): { projectId: string; ownerNum: number } | null {
  const m = /^(.+)--([1-9]\d*)$/.exec(name);
  if (!m) return null;
  const ownerNum = Number(m[2]);
  return Number.isSafeInteger(ownerNum) ? { projectId: m[1]!, ownerNum } : null;
}

async function hasCommit(bareDir: string, sha: string): Promise<boolean> {
  try {
    await runGit(['cat-file', '-e', `${sha}^{commit}`], { cwd: bareDir, timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** The commit a checkout folder is at, or null when there is no checkout there. */
async function checkedOutAt(dir: string): Promise<string | null> {
  try {
    if (!(await stat(dir)).isDirectory()) return null;
    const { stdout } = await runGit(['rev-parse', '--verify', 'HEAD'], {
      cwd: dir,
      timeoutMs: 10_000,
    });
    const sha = stdout.trim();
    return COMMIT_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Remove a checkout and its registration in the shared clone. Best effort. */
export async function removePullCheckout(bareDir: string, dir: string): Promise<void> {
  await worktreeRemove(bareDir, dir, { force: true }).catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await runGit(['worktree', 'prune'], { cwd: bareDir, timeoutMs: 30_000 }).catch(() => {});
}

/**
 * Fetch pull request `number` into the shared clone and check it out at
 * `dir`. `headSha` is the commit the caller read from the API: it is used
 * when the clone has it, so the checkout matches the mirrored corpus even if
 * someone pushed in between; otherwise the freshly fetched head wins. A
 * checkout already at the chosen commit is kept.
 */
export async function checkoutPullRequest(input: {
  bareDir: string;
  dir: string;
  number: number;
  headSha?: string;
  credentials: GitCredentials;
}): Promise<{ headSha: string; reused: boolean }> {
  const { bareDir, dir, number, credentials } = input;
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`not a pull request number: ${number}`);
  }
  const ref = pullRequestRef(number);
  // Pull requests from forks live on the base repository as
  // `refs/pull/<n>/head`, so one fetch serves every pull request.
  await runGit(
    [
      ...credentials.baseArgs,
      'fetch',
      '--no-tags',
      '--quiet',
      'origin',
      `+refs/pull/${number}/head:${ref}`,
    ],
    { cwd: bareDir, redact: credentials.redact, timeoutMs: FETCH_TIMEOUT_MS },
  );
  const fetched = (
    await runGit(['rev-parse', '--verify', `${ref}^{commit}`], { cwd: bareDir })
  ).stdout.trim();
  const wanted = input.headSha?.toLowerCase();
  const headSha =
    wanted && COMMIT_SHA.test(wanted) && wanted !== fetched && (await hasCommit(bareDir, wanted))
      ? wanted
      : fetched;
  if (!COMMIT_SHA.test(headSha)) {
    throw new Error(`could not resolve the head of pull request #${number}`);
  }
  if ((await checkedOutAt(dir)) === headSha) return { headSha, reused: true };

  await removePullCheckout(bareDir, dir);
  await mkdir(dirname(dir), { recursive: true });
  await runGit(
    [
      ...credentials.baseArgs,
      // A symlink in the pull request becomes a small text file naming its
      // target, so nothing in the tree can lead a reader out of it.
      '-c',
      'core.symlinks=false',
      ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
      'worktree',
      'add',
      '--detach',
      '--force',
      dir,
      headSha,
    ],
    {
      cwd: bareDir,
      redact: credentials.redact,
      // A partial clone fetches the files it checks out from GitHub, so the
      // credentials ride along. Large files stay as Git LFS pointers.
      env: { GIT_LFS_SKIP_SMUDGE: '1' },
      timeoutMs: CHECKOUT_TIMEOUT_MS,
    },
  );
  log.info(`[git] checked out pull request #${number} at ${headSha.slice(0, 12)} in ${dir}`);
  return { headSha, reused: false };
}

/**
 * Remove every checkout in `clonesRoot` whose task is no longer live. A
 * checkout normally goes when its task settles; this catches a daemon that
 * stopped first, and a launch that failed after the checkout was made.
 */
export async function sweepPullCheckouts(
  clonesRoot: string,
  isLive: (projectId: string, ownerNum: number) => Promise<boolean>,
): Promise<number> {
  let removed = 0;
  const clones = await readdir(clonesRoot).catch(() => [] as string[]);
  for (const clone of clones) {
    const bareDir = join(clonesRoot, clone);
    const root = join(bareDir, PULL_CHECKOUTS_DIR);
    const names = await readdir(root).catch(() => [] as string[]);
    for (const name of names) {
      const owner = parsePullCheckoutName(name);
      if (owner && (await isLive(owner.projectId, owner.ownerNum).catch(() => true))) continue;
      await removePullCheckout(bareDir, join(root, name));
      removed++;
    }
  }
  return removed;
}
