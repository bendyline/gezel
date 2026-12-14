import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { catchUpReleaseCommits, changesBesideReleases } from './release-catch-up.mjs';

test('release commits and their files are told apart from everything else', () => {
  const beside = changesBesideReleases({
    commits: [
      { sha: 'a', subject: 'chore(release): @bendyline/gezel-cli@1.3.11 [skip ci]' },
      { sha: 'b', subject: 'chore(release): gezel-mcp@1.0.13 [skip ci]' },
      { sha: 'c', subject: 'fix: something real' },
      { sha: 'd', subject: 'chore(release): tidy the release scripts' },
    ],
    files: [
      'packages/cli/package.json',
      'packages/cli/CHANGELOG.md',
      'packages/mcp/server.json',
      'packages/cli/src/index.ts',
      'scripts/publish-npm-release.mjs',
    ],
  });
  assert.deepEqual(
    beside.commits.map(({ sha }) => sha),
    ['c', 'd'],
  );
  assert.deepEqual(beside.files, ['packages/cli/src/index.ts', 'scripts/publish-npm-release.mjs']);
});

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

/** A clone at the tested commit, and a way to push commits to its origin from elsewhere. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gezel-release-catch-up-'));
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const other = join(root, 'other');
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
  for (const dir of [work, other]) {
    mkdirSync(dir);
    git(dir, 'init', '--quiet', '--initial-branch=main');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'remote', 'add', 'origin', origin);
  }
  const commit = (dir, file, subject) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), `${subject}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '--quiet', '-m', subject);
  };
  commit(work, 'packages/cli/src/index.ts', 'feat: the tested change');
  git(work, 'push', '--quiet', 'origin', 'main');
  git(other, 'fetch', '--quiet', 'origin');
  git(other, 'reset', '--quiet', '--hard', 'origin/main');
  const pushFromElsewhere = (file, subject) => {
    commit(other, file, subject);
    git(other, 'push', '--quiet', 'origin', 'main');
  };
  return {
    work,
    head: () => git(work, 'rev-parse', 'HEAD'),
    tip: () => git(other, 'rev-parse', 'HEAD'),
    pushFromElsewhere,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const run = (cwd) => catchUpReleaseCommits({ cwd, branch: 'main', log: () => {} });

test('a branch still at the tested commit is left alone', () => {
  const repo = fixture();
  try {
    const tested = repo.head();
    assert.deepEqual(run(repo.work), { moved: 0 });
    assert.equal(repo.head(), tested);
  } finally {
    repo.cleanup();
  }
});

test('the release commits of an earlier run are fast-forwarded over', () => {
  const repo = fixture();
  try {
    repo.pushFromElsewhere(
      'packages/cli/package.json',
      'chore(release): @bendyline/gezel-cli@1.3.11 [skip ci]',
    );
    repo.pushFromElsewhere(
      'packages/cli/CHANGELOG.md',
      'chore(release): gezel-cli@1.0.13 [skip ci]',
    );
    assert.deepEqual(run(repo.work), { moved: 2 });
    assert.equal(repo.head(), repo.tip());
  } finally {
    repo.cleanup();
  }
});

test('untested code on the branch stops the release instead of releasing nothing', () => {
  const repo = fixture();
  try {
    const tested = repo.head();
    repo.pushFromElsewhere(
      'packages/cli/package.json',
      'chore(release): @bendyline/gezel-cli@1.3.11 [skip ci]',
    );
    repo.pushFromElsewhere('packages/cli/src/index.ts', 'fix: merged while the gate ran');
    assert.throws(
      () => run(repo.work),
      (error) =>
        /moved past the tested commit/.test(error.message) &&
        /fix: merged while the gate ran/.test(error.message) &&
        /packages\/cli\/src\/index\.ts/.test(error.message) &&
        /Dispatch a new release/.test(error.message),
    );
    assert.equal(repo.head(), tested);
  } finally {
    repo.cleanup();
  }
});
