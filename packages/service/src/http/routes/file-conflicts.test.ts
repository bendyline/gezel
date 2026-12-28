import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GezelApiError, GezelClient } from '@bendyline/gezel-client';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type RunningService, startService } from '../../service.js';

/**
 * A new file or a rename used to replace whatever already had that name, and
 * nothing said so. These go through the client the app uses, so the option has
 * to survive the client, the route and the store.
 */

let svc: RunningService;
let home: string;
let client: GezelClient;
let projectId: string;

const priorMockFlag = process.env.GEZEL_MOCK_PROVIDER;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-file-conflicts-'));
  svc = await startService({ home });
  client = new GezelClient({
    baseUrl: `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`,
    token: svc.context.token,
    ...(svc.cert ? { fetch: createTrustingFetch({ cert: svc.cert.certPem }) } : {}),
  });
}, 30_000);

afterAll(async () => {
  await svc.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  if (priorMockFlag === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMockFlag;
}, 30_000);

beforeEach(async () => {
  projectId = (await client.createProject({ name: 'Harbor' })).id;
});

const conflict = (call: Promise<unknown>) =>
  call.then(
    () => 'no error',
    (err) => (err instanceof GezelApiError ? err.status : err),
  );

describe('a new file never replaces one that exists', () => {
  it.each([
    {
      where: 'the library',
      write: (path: string, content: string, options?: { createOnly?: boolean }) =>
        client.writeDocument(path, content, options),
      read: async (path: string) => (await client.readDocument(path)).content,
    },
    {
      where: 'a workspace',
      write: (path: string, content: string, options?: { createOnly?: boolean }) =>
        client.writeProjectWorkspaceFile(projectId, { path, content, ...options }),
      read: async (path: string) =>
        (await client.readProjectWorkspaceFile(projectId, path)).content,
    },
    {
      where: 'the artifacts drawer',
      write: (path: string, content: string, options?: { createOnly?: boolean }) =>
        client.writeProjectArtifact(projectId, path, content, options),
      read: async (path: string) => (await client.readProjectArtifact(projectId, path)).content,
    },
  ])('in $where', async ({ write, read }) => {
    await write('plans/notes.md', '', { createOnly: true });
    await write('plans/notes.md', '# Kept');
    expect(await conflict(write('plans/notes.md', '', { createOnly: true }))).toBe(409);
    expect(await conflict(write('plans', '', { createOnly: true }))).toBe(409);
    expect(await read('plans/notes.md')).toBe('# Kept');
  });
});

describe('renaming in a workspace', () => {
  const write = (path: string, content: string) =>
    client.writeProjectWorkspaceFile(projectId, { path, content });
  const read = async (path: string) =>
    (await client.readProjectWorkspaceFile(projectId, path)).content;

  it('refuses a name another file has', async () => {
    await write('draft.md', 'draft');
    await write('final.md', 'final');
    const rename = client.renameProjectWorkspacePath(projectId, {
      fromPath: 'draft.md',
      toPath: 'final.md',
    });
    expect(await conflict(rename)).toBe(409);
    expect(await read('final.md')).toBe('final');
    expect(await read('draft.md')).toBe('draft');
  });

  it('still changes only the capitals in a name', async () => {
    await write('readme.md', 'hello');
    await client.renameProjectWorkspacePath(projectId, {
      fromPath: 'readme.md',
      toPath: 'README.md',
    });
    expect(await readdir(await svc.context.store.projectWorkspaceDir(projectId))).toContain(
      'README.md',
    );
  });

  it('leaves a gezel its documented rename, which replaces', async () => {
    await write('draft.md', 'draft');
    await write('final.md', 'final');
    await client.renameProjectWorkspacePath(projectId, {
      fromPath: 'draft.md',
      toPath: 'final.md',
      gezelId: 'ada',
    });
    expect(await read('final.md')).toBe('draft');
  });
});
