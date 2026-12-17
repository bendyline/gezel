import { GitError } from './git.js';
import type { GitHubCredentialSource } from './manager.js';

/**
 * Why GitHub turned a git command down, read from git's own output.
 *
 * A refused or missing sign-in makes git ask for credentials again, and the
 * service never lets it prompt, so the failure reads as a prompt that could
 * not open. Plain git says "could not read Username … terminal prompts
 * disabled"; Git Credential Manager (the Windows default) says "Cannot prompt
 * because user interactivity has been disabled … unable to get password from
 * user". Both mean the same thing here.
 */
export type GitRemoteFailure = 'auth' | 'not-found' | 'offline';

const AUTH_SIGNS = [
  'could not read username',
  'could not read password',
  'terminal prompts disabled',
  'unable to get password',
  'user interactivity has been disabled',
  'authentication failed',
  'invalid username or password',
  'invalid username or token',
  'returned error: 401',
  'returned error: 403',
];

const NOT_FOUND_SIGNS = ['repository not found', 'returned error: 404'];

const OFFLINE_SIGNS = [
  'could not resolve host',
  'failed to connect',
  'could not connect to server',
  'connection timed out',
  'operation timed out',
  'network is unreachable',
  'connection refused',
  'connection was reset',
];

export function classifyGitRemoteFailure(text: string): GitRemoteFailure | null {
  const lower = text.toLowerCase();
  if (AUTH_SIGNS.some((sign) => lower.includes(sign))) return 'auth';
  if (NOT_FOUND_SIGNS.some((sign) => lower.includes(sign))) return 'not-found';
  if (OFFLINE_SIGNS.some((sign) => lower.includes(sign))) return 'offline';
  return null;
}

/** What the person reads when GitHub turns a git command down. */
export function gitHubRemoteFailureMessage(
  reason: GitRemoteFailure,
  repo: string,
  source: GitHubCredentialSource,
): string {
  if (reason === 'offline') {
    return 'Gezel could not reach GitHub. Check the internet connection, then try again.';
  }
  if (reason === 'not-found') {
    return `GitHub could not find ${repo}, or the account Gezel signed in with cannot open it. Check the project's GitHub link, then try again.`;
  }
  switch (source) {
    case 'gh':
      return `GitHub did not accept the GitHub CLI sign-in for ${repo}. Run "gh auth login" in a terminal, or sign in from the project's GitHub tab, then try again.`;
    case 'env':
      return `GitHub did not accept the token in GH_TOKEN or GITHUB_TOKEN for ${repo}. Update or remove it, then try again.`;
    case 'pat':
      return `GitHub did not accept the token saved in Gezel for ${repo}. Sign in again from the project's GitHub tab, then try again.`;
    case 'none':
      return `${repo} needs a GitHub sign-in. Sign in from the project's GitHub tab, or run "gh auth login" in a terminal, then try again.`;
  }
}

/**
 * GitHub turned a git command down. The message is written for the person
 * (`isActionable`, as the providers mark theirs); git's own output stays on
 * `stderr` and in the log.
 */
export class GitHubRemoteError extends GitError {
  readonly isActionable = true;

  constructor(
    readonly reason: GitRemoteFailure,
    message: string,
    cause: GitError,
  ) {
    super(message, cause.code, cause.stderr);
    this.name = 'GitHubRemoteError';
  }
}
