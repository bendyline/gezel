import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSecurityPolicy } from '@bendyline/gezel';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningService, startService } from '../service.js';

/**
 * The same rules over a real daemon: real session tokens through the real
 * route guard, a script in the real sandbox, and the person's own credential.
 */

const EVENT = 'data/work/dentist.md';
const SECRET = 'Dentist on Tuesday at nine';
const PROJECT = 'default';

let svc: RunningService;
let home: string;
let baseUrl: string;
let httpFetch: typeof fetch;
const tokens = { person: '', cloud: '', local: '' };
const sessions = { cloud: '', local: '' };
const gezelIds = { cloud: '', local: '' };
const priorMock = process.env.GEZEL_MOCK_PROVIDER;

async function boot() {
  svc = await startService({ home });
  baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
  tokens.person = svc.context.token;
  httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
  for (const who of ['cloud', 'local'] as const) if (sessions[who]) issueToken(who);
}

function issueToken(who: 'local' | 'cloud') {
  tokens[who] = svc.context.tokenStore.issueSession({
    appId: `session:${sessions[who]}`,
    projectId: PROJECT,
    gezelId: gezelIds[who],
    team: false,
  }).token;
}

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-kept-live-'));
  await boot();
  const { store, chat } = svc.context;
  await store.updateProject(PROJECT, {
    connectors: [
      {
        id: 'calendar-google:ab12',
        type: 'calendar-google',
        displayName: 'Work',
        corpusDir: 'data/work',
        config: {},
      },
    ],
  });
  const root = store.projectArtifactsDir(PROJECT);
  await mkdir(join(root, 'data/work'), { recursive: true });
  await writeFile(join(root, EVENT), SECRET);
  await mkdir(join(root, 'reports'), { recursive: true });
  await writeFile(join(root, 'reports/open.md'), 'nothing private');
  for (const [who, provider] of [
    ['cloud', 'copilot'],
    ['local', 'ollama'],
  ] as const) {
    const gezel = await store.createGezel({
      name: who === 'cloud' ? 'Cleo' : 'Leo',
      role: 'Developer',
    });
    await store.updateGezelSettings(gezel.id, { provider });
    const session = await chat.createSession({ gezelId: gezel.id, projectId: PROJECT });
    sessions[who] = session.id;
    gezelIds[who] = gezel.id;
    issueToken(who);
  }
}, 60_000);

afterAll(async () => {
  await svc?.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  if (priorMock === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMock;
}, 30_000);

async function ask(who: keyof typeof tokens, method: string, path: string, body?: unknown) {
  const res = await httpFetch(`${baseUrl}/api/projects/${PROJECT}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, text: await res.text() };
}

const read = (who: keyof typeof tokens) => ask(who, 'GET', `/artifacts/slice?path=${EVENT}`);
const script = (who: keyof typeof tokens, file: string) =>
  ask(who, 'POST', '/run-nodejs-script', { path: file, timeoutMs: 30_000 });

describe('a kept connection over a live daemon', () => {
  it('is read by the person and a gezel here, and by no cloud gezel', async () => {
    expect((await read('person')).text).toContain(SECRET);
    const cloud = await read('cloud');
    expect(cloud).toMatchObject({ status: 403 });
    expect(cloud.text).not.toContain(SECRET);

    expect(await svc.context.chat.keptLocalSources(sessions.local)).toEqual([]);
    expect((await read('local')).text).toContain(SECRET);
    expect((await svc.context.chat.keptLocalSources(sessions.local)).map((s) => s.name)).toEqual([
      'Work',
    ]);
  });

  it('is out of reach of a cloud gezel’s script, which still reads the rest', async () => {
    const artifacts = JSON.stringify(svc.context.store.projectArtifactsDir(PROJECT));
    await svc.context.store.writeProjectWorkspaceFile(
      PROJECT,
      'peek.mjs',
      `import { readFileSync, readdirSync } from 'node:fs';
const root = ${artifacts};
console.log(readFileSync(root + '/reports/open.md', 'utf8'));
for (const look of [() => readFileSync(root + '/${EVENT}', 'utf8'), () => readdirSync(root + '/data/work').join()]) {
  try { console.log(look()); } catch (err) { console.log('refused', err.code); }
}
`,
      undefined,
      { userInitiated: true },
    );
    // A fresh home starts at Lockdown, which denies a script the network, and a
    // host with no OS network boundary (Windows without the MXC launcher, a
    // Linux runner without user namespaces) then refuses to start it at all.
    // The read grants under test are the same either way.
    const { store } = svc.context;
    const prior = await store.readConfig();
    await store.writeConfig({
      securityPolicy: { ...resolveSecurityPolicy(prior), allowExternalServices: true },
    });
    try {
      const cloud = await script('cloud', 'peek.mjs');
      expect(cloud.text).toContain('nothing private');
      expect(cloud.text).not.toContain(SECRET);
      expect(cloud.text).not.toContain('dentist.md');
      expect(cloud.text).toContain('ERR_ACCESS_DENIED');

      const local = await script('local', 'peek.mjs');
      expect(local.text).toContain(SECRET);
    } finally {
      await store.writeConfig({ securityPolicy: prior.securityPolicy });
    }
  }, 90_000);

  it('opens for a cloud gezel when the person allows it, and closes again', async () => {
    const path = `/connectors/${encodeURIComponent('calendar-google:ab12')}`;
    expect((await ask('person', 'PATCH', path, { allowCloudModels: true })).status).toBe(200);
    expect((await read('cloud')).text).toContain(SECRET);
    expect((await ask('person', 'PATCH', path, { allowCloudModels: false })).status).toBe(200);
    expect((await read('cloud')).status).toBe(403);
    // Not a gezel's to change, on any model.
    for (const who of ['cloud', 'local'] as const) {
      expect((await ask(who, 'PATCH', path, { allowCloudModels: true })).status).toBe(403);
    }
  });

  it('keeps non-owner artifact reads unavailable until an unreadable ledger is restored', async () => {
    const file = join(home, 'projects', PROJECT, 'kept-local.json');
    const original = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return JSON.stringify({ version: 1, entries: [] });
      throw err;
    });
    const path = '/artifacts/read?path=reports/open.md';
    await writeFile(file, '{damaged');
    try {
      for (const role of ['cloud', 'local'] as const) {
        const result = await ask(role, 'GET', path);
        expect(result.status).toBe(503);
        expect(result.text).not.toContain('nothing private');
      }
      expect((await ask('person', 'GET', path)).status).toBe(200);
    } finally {
      await writeFile(file, original);
    }
    expect((await ask('cloud', 'GET', path)).status).toBe(200);
  });

  it('recovers the restrictions on a derived report after a daemon restart', async () => {
    expect((await read('local')).status).toBe(200);
    const report = 'reports/restart.md';
    const path = `/artifacts/read?path=${report}`;
    const saved = await ask('local', 'PUT', '/artifacts/write', { path: report, content: SECRET });
    expect(saved.status).toBe(200);
    const ledger = join(home, 'projects', PROJECT, 'kept-local.json');
    const good = await readFile(ledger);
    await svc.stop();
    await rm(ledger);
    await boot();
    const missing = await ask('cloud', 'GET', path);
    expect(missing.status).toBe(503);
    expect(missing.text).not.toContain(SECRET);
    expect((await ask('person', 'GET', path)).text).toContain(SECRET);
    await writeFile(ledger, good);
    const restored = await ask('cloud', 'GET', path);
    expect(restored.status).toBe(403);
    expect(restored.text).not.toContain(SECRET);
    expect((await ask('cloud', 'GET', '/artifacts/read?path=reports/open.md')).status).toBe(200);
  }, 60_000);
});
