#!/usr/bin/env node
/**
 * Bring the npm release job's checkout up to the branch it releases, when the
 * branch has moved only by release commits.
 *
 * WHY: the release job checks out the commit the verify jobs tested
 * (`github.sha`), and semantic-release will not release from a checkout that
 * is behind its remote branch. It says so in one log line and exits 0 having
 * released nothing; the publish step then finds every checkout version
 * already on npm, and the job goes green. That is exactly the state after a
 * release that failed partway: main has moved on by the release commits the
 * failed run pushed, so "Re-run failed jobs", the obvious way to finish the
 * release, would quietly finish nothing. Release commits change only package
 * manifests, changelogs and server.json, never what the verify jobs tested,
 * so the job fast-forwards over them. Anything else on the branch means main
 * no longer holds what was tested, and the job fails and says to dispatch a
 * new release.
 *
 * Usage: node scripts/release-catch-up.mjs <branch>
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Subject `@semantic-release/git` writes (`.releaserc.json`). */
export const RELEASE_COMMIT_SUBJECT = /^chore\(release\): \S+@\d+\.\d+\.\d+\S* \[skip ci\]$/;
/** The only files a release commit touches (`.releaserc.json` git assets). */
export const RELEASE_COMMIT_FILE =
  /^packages\/[^/]+\/(?:CHANGELOG\.md|package\.json|server\.json)$/;

/**
 * What lies between the tested commit and the branch that is not a release.
 *
 * @param {{ commits: { sha: string, subject: string }[], files: string[] }} input
 */
export function changesBesideReleases({ commits, files }) {
  return {
    commits: commits.filter(({ subject }) => !RELEASE_COMMIT_SUBJECT.test(subject)),
    files: files.filter((file) => !RELEASE_COMMIT_FILE.test(file)),
  };
}

function defaultGit(cwd) {
  return (args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
}

/**
 * @param {{ cwd: string, branch: string, remote?: string, git?: (args: string[]) => { status: number | null, stdout: string, stderr: string }, log?: (message: string) => void }} input
 * @returns {{ moved: number }}
 */
export function catchUpReleaseCommits({
  cwd,
  branch,
  remote = 'origin',
  git = defaultGit(cwd),
  log = console.log,
}) {
  const must = (args) => {
    const result = git(args);
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  };

  const tracking = `refs/remotes/${remote}/${branch}`;
  must(['fetch', '--quiet', '--tags', remote, `+refs/heads/${branch}:${tracking}`]);
  const head = must(['rev-parse', 'HEAD']);
  const tip = must(['rev-parse', tracking]);
  if (head === tip) {
    log(`release-catch-up: ${branch} is still at the tested commit ${head}`);
    return { moved: 0 };
  }
  if (git(['merge-base', '--is-ancestor', head, tip]).status !== 0) {
    throw new Error(
      `${branch} (${tip}) does not contain the tested commit ${head}; dispatch a new release from ${branch}`,
    );
  }

  const commits = must(['log', '--format=%H%x09%s', `${head}..${tip}`])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ...subject] = line.split('\t');
      return { sha, subject: subject.join('\t') };
    });
  const files = must(['diff', '--name-only', head, tip]).split('\n').filter(Boolean);
  const beside = changesBesideReleases({ commits, files });
  if (beside.commits.length > 0 || beside.files.length > 0) {
    throw new Error(
      [
        `${branch} has moved past the tested commit ${head} by more than release commits:`,
        ...beside.commits.map(({ sha, subject }) => `  ${sha.slice(0, 10)} ${subject}`),
        ...beside.files.map((file) => `  ${file}`),
        `This job would release code the verify jobs never tested. Dispatch a new release from ${branch}.`,
      ].join('\n'),
    );
  }

  must(['merge', '--ff-only', '--quiet', tip]);
  log(
    `release-catch-up: moved over ${commits.length} release commit(s) an earlier run pushed, to ${tip}`,
  );
  return { moved: commits.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const branch = process.argv[2];
  if (!branch) {
    console.error('usage: node scripts/release-catch-up.mjs <branch>');
    process.exit(2);
  }
  try {
    catchUpReleaseCommits({
      cwd: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
      branch,
    });
  } catch (error) {
    console.error(`release-catch-up: ${error.message}`);
    process.exit(1);
  }
}
