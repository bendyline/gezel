import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectDetail } from '@bendyline/gezel';
import type {
  SecretKey,
  SecretStore,
  SecretStoreBackend,
} from '@bendyline/gezel-inference/internal/secrets/types';
import { projectStorageDir } from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { AmbientGitHubAuth } from '../github/ambient.js';
import type { GitHubRemoteError as RemoteError } from './remote-failure.js';

const runGitMock = vi.hoisted(() => vi.fn());
const isGitInstalledMock = vi.hoisted(() => vi.fn());

vi.mock('./git.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./git.js')>();
  return {
    ...actual,
    isGitInstalled: isGitInstalledMock,
    runGit: runGitMock,
  };
});

const { GitManager, MissingPatError } = await import('./manager.js');
const { GitError } = await import('./git.js');
const { GitHubRemoteError, classifyGitRemoteFailure } = await import('./remote-failure.js');

class InMemorySecrets implements SecretStore {
  readonly backend: SecretStoreBackend = 'file';
  private readonly map = new Map<string, string>();

  private key(k: SecretKey): string {
    if (k.kind === 'toolset') return `t:${k.toolsetId}:${k.fieldId}`;
    if (k.kind === 'providerCredential') return `p:${k.name}`;
    return `k:${k.kind}`;
  }

  async get(k: SecretKey): Promise<string | null> {
    return this.map.get(this.key(k)) ?? null;
  }

  async set(k: SecretKey, value: string): Promise<void> {
    this.map.set(this.key(k), value);
  }

  async delete(k: SecretKey): Promise<void> {
    this.map.delete(this.key(k));
  }

  async has(k: SecretKey): Promise<boolean> {
    return this.map.has(this.key(k));
  }

  async listForToolset(): Promise<string[]> {
    return [];
  }
}

const SENTINEL = 'GEZEL_MANAGER_CLONE_AUTH_SENTINEL';
const REPO_URL = 'https://github.com/octocat/Hello-World';
const REPO_URL_WITH_STALE_CREDENTIALS =
  'https://stale-user:stale-token@github.com/octocat/Hello-World';
const CLEAN_CLONE_URL = `${REPO_URL}.git`;
// GitHub's git endpoint refuses Bearer for every token kind; Basic with the
// `x-access-token` user is the form it accepts.
const SENTINEL_BASIC = Buffer.from(`x-access-token:${SENTINEL}`, 'utf8').toString('base64');
const AUTH_CONFIG = `http.https://github.com/.extraheader=AUTHORIZATION: Basic ${SENTINEL_BASIC}`;

let home: string;
let store: Store;
let secrets: InMemorySecrets;
let manager: InstanceType<typeof GitManager>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-clone-auth-test-'));
  store = new Store({ home });
  await store.ensureLayout();
  secrets = new InMemorySecrets();
  await secrets.set({ kind: 'toolset', toolsetId: 'github', fieldId: 'token' }, SENTINEL);
  manager = new GitManager(
    home,
    store,
    secrets,
    new AmbientGitHubAuth({ env: {}, ghToken: async () => null }),
  );
  isGitInstalledMock.mockReset();
  isGitInstalledMock.mockResolvedValue(true);
  runGitMock.mockReset();
  runGitMock.mockImplementation(async (args: string[]) => ({
    stdout: args.includes('rev-parse') ? 'main\n' : '',
    stderr: '',
  }));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function cloneCall(): string[] {
  const call = runGitMock.mock.calls.find(([args]) => (args as string[]).includes('clone'));
  expect(call, 'expected GitManager to invoke git clone').toBeDefined();
  return call![0] as string[];
}

function expectHeaderAuthWithCleanUrl(args: string[]): void {
  expect(args).toContain(AUTH_CONFIG);
  expect(args).toContain(CLEAN_CLONE_URL);
  expect(args.join(' ')).not.toContain(`x-access-token:${SENTINEL}`);
  expect(args.join(' ')).not.toContain('Bearer');
  expect(args.filter((arg) => arg.includes(SENTINEL_BASIC))).toEqual([AUTH_CONFIG]);
}

function cloneFailsWith(stderr: string): void {
  runGitMock.mockImplementation(async (args: string[]) => {
    if (args.includes('clone')) {
      throw new GitError(`git clone exited with code 128: ${stderr}`, 128, stderr);
    }
    return { stdout: '', stderr: '' };
  });
}

const GCM_REFUSED =
  "Cloning into bare repository '/tmp/x'...\nfatal: Cannot prompt because user interactivity has been disabled.\nfatal: unable to get password from user\n";

describe('GitManager clone authentication', () => {
  it('uses one-shot header auth and a credential-free URL for an ordinary clone', async () => {
    const created = await store.createProject({
      name: 'ordinary clone',
      github: { url: REPO_URL },
    });
    const project = (await store.getProject(created.id)) as ProjectDetail;

    await manager.ensureClone(project);

    const args = cloneCall();
    expect(args.slice(0, 3)).toEqual(['-c', AUTH_CONFIG, 'clone']);
    expectHeaderAuthWithCleanUrl(args);
  });

  it('uses one-shot header auth and a credential-free URL for a bare shared clone', async () => {
    await manager.ensureSharedClone(REPO_URL_WITH_STALE_CREDENTIALS);

    const args = cloneCall();
    expect(args.slice(0, 5)).toEqual(['-c', AUTH_CONFIG, 'clone', '--bare', '--filter=blob:none']);
    expectHeaderAuthWithCleanUrl(args);
    expect(args.join(' ')).not.toContain('stale-user');
    expect(args.join(' ')).not.toContain('stale-token');
  });

  it('redacts the encoded header as well as the token', async () => {
    cloneFailsWith(GCM_REFUSED);
    const err = await manager.ensureSharedClone(REPO_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const redact = (
      runGitMock.mock.calls.find(([a]) => (a as string[]).includes('clone'))![1] as {
        redact: string[];
      }
    ).redact;
    expect(redact).toEqual(expect.arrayContaining([SENTINEL, SENTINEL_BASIC]));
  });
});

describe('GitManager remote failures', () => {
  it('turns a refused saved token into a sentence naming the repository and the fix', async () => {
    cloneFailsWith(GCM_REFUSED);
    const err = await manager.ensureSharedClone(REPO_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubRemoteError);
    expect((err as RemoteError).reason).toBe('auth');
    expect((err as RemoteError).isActionable).toBe(true);
    expect((err as Error).message).toBe(
      "GitHub did not accept the token saved in Gezel for octocat/Hello-World. Sign in again from the project's GitHub tab, then try again.",
    );
    expect((err as Error).message).not.toContain('extraheader');
    expect((err as RemoteError).stderr).toContain('unable to get password');
  });

  it('names the GitHub CLI when its sign-in was refused, and reads it again next time', async () => {
    let ghCalls = 0;
    const ghManager = new GitManager(
      home,
      store,
      new InMemorySecrets(),
      new AmbientGitHubAuth({
        env: {},
        ghToken: async () => {
          ghCalls++;
          return 'gho_cli_token';
        },
      }),
    );
    cloneFailsWith(
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
    );
    const err = await ghManager.ensureSharedClone(REPO_URL).catch((e: unknown) => e);
    expect((err as Error).message).toContain('GitHub CLI sign-in for octocat/Hello-World');
    expect((err as Error).message).toContain('gh auth login');
    const before = ghCalls;
    await ghManager.getToken();
    expect(ghCalls).toBe(before + 1);
  });

  it('asks for a sign-in when no credential was sent', async () => {
    const anonymous = new GitManager(
      home,
      store,
      new InMemorySecrets(),
      new AmbientGitHubAuth({ env: {}, ghToken: async () => null }),
    );
    cloneFailsWith(GCM_REFUSED);
    await expect(anonymous.ensureSharedClone(REPO_URL)).rejects.toBeInstanceOf(MissingPatError);
  });

  it('says when GitHub cannot find the repository', async () => {
    cloneFailsWith(
      "remote: Repository not found.\nfatal: repository 'https://github.com/octocat/Hello-World.git/' not found\n",
    );
    const err = await manager.ensureSharedClone(REPO_URL).catch((e: unknown) => e);
    expect((err as RemoteError).reason).toBe('not-found');
    expect((err as Error).message).toContain('could not find octocat/Hello-World');
  });

  it('leaves a failure it does not recognize as git reported it', async () => {
    cloneFailsWith('fatal: destination path already exists and is not an empty directory.\n');
    const err = await manager.ensureSharedClone(REPO_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err).not.toBeInstanceOf(GitHubRemoteError);
  });
});

describe('classifyGitRemoteFailure', () => {
  it.each([
    [GCM_REFUSED, 'auth'],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth'],
    ['remote: Invalid username or token.\nfatal: Authentication failed', 'auth'],
    [
      "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
      'auth',
    ],
    ['remote: Repository not found.', 'not-found'],
    [
      "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
      'offline',
    ],
    ['fatal: bad object HEAD', null],
  ])('%s → %s', (stderr, expected) => {
    expect(classifyGitRemoteFailure(stderr)).toBe(expected);
  });
});

describe('GitManager credential scope', () => {
  /** A project whose workspace is already a git checkout with this `origin`. */
  async function projectWithCheckout(origin: string): Promise<ProjectDetail> {
    const created = await store.createProject({ name: 'checkout', github: { url: REPO_URL } });
    await mkdir(join(projectStorageDir(home, created.id), 'workspace', '.git'), {
      recursive: true,
    });
    runGitMock.mockImplementation(async (args: string[]) => ({
      stdout: args.includes('get-url') ? `${origin}\n` : args.includes('rev-parse') ? 'main\n' : '',
      stderr: '',
    }));
    return (await store.getProject(created.id)) as ProjectDetail;
  }

  function pullCall(): string[] {
    const call = runGitMock.mock.calls.find(([args]) => (args as string[]).includes('pull'));
    expect(call, 'expected GitManager to invoke git pull').toBeDefined();
    return call![0] as string[];
  }

  it("sends the token, scoped to GitHub, when the checkout's origin is the linked repo", async () => {
    const project = await projectWithCheckout(CLEAN_CLONE_URL);

    await manager.pull(project);

    expect(pullCall().slice(0, 2)).toEqual(['-c', AUTH_CONFIG]);
  });

  it("sends no token when the checkout's origin is another host", async () => {
    const project = await projectWithCheckout('https://gitlab.example.com/someone/else.git');

    await manager.pull(project);

    expect(pullCall().join(' ')).not.toContain(SENTINEL);
    expect(pullCall().join(' ')).not.toContain('extraheader');
  });

  it('never asks the GitHub CLI for a token for a project with no GitHub link', async () => {
    const ghToken = vi.fn(async () => 'gh-token');
    const ambientManager = new GitManager(
      home,
      store,
      new InMemorySecrets(),
      new AmbientGitHubAuth({ env: {}, ghToken }),
    );
    const created = await store.createProject({ name: 'no link' });
    const project = (await store.getProject(created.id)) as ProjectDetail;

    const status = await ambientManager.status(project);

    expect(status).toMatchObject({ exists: false, hasPat: false, credentialSource: 'none' });
    expect(ghToken).not.toHaveBeenCalled();
  });
});
