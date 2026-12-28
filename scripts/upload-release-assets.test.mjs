import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planAssets, uploadReleaseAssets } from './upload-release-assets.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function stageAssets(t, files) {
  const directory = mkdtempSync(join(tmpdir(), 'gezel-release-assets-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, data] of Object.entries(files)) writeFileSync(join(directory, name), data);
  const lines = Object.entries(files).map(([name, data]) => `${sha256(data)}  ${name}\n`);
  writeFileSync(join(directory, 'SHA256SUMS'), lines.join(''));
  return directory;
}

/**
 * Enough of GitHub's release API to upload against. `onUpload(name, attempt)`
 * picks how one upload goes: undefined to accept it, 'stall' to stop reading
 * and never answer, 'crawl' to read a little at a time, 'corrupt' to store different bytes, or a status to return.
 */
async function fakeGitHub(t, { draft = true, assets = [], onUpload = () => undefined } = {}) {
  const state = { assets: [...assets], uploads: [], deleted: [], inFlight: 0, maxInFlight: 0 };
  let nextId = 1000;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    assert.equal(request.headers.authorization, 'Bearer test-token');

    if (request.method === 'GET' && url.pathname === '/repos/o/r/releases/7') {
      const upload_url = `http://${request.headers.host}/upload/7/assets{?name,label}`;
      return reply(200, { tag_name: 'v1.2.3', draft, upload_url });
    }
    if (request.method === 'GET' && url.pathname === '/repos/o/r/releases/7/assets') {
      return reply(200, state.assets);
    }
    if (request.method === 'DELETE') {
      const id = Number(url.pathname.split('/').at(-1));
      state.deleted.push(state.assets.find((asset) => asset.id === id)?.name);
      state.assets = state.assets.filter((asset) => asset.id !== id);
      return reply(204);
    }

    const name = url.searchParams.get('name');
    state.uploads.push(name);
    if (state.assets.some((asset) => asset.name === name)) {
      return reply(422, { errors: [{ code: 'already_exists' }] });
    }
    const asset = { id: nextId++, name, state: 'starter', size: 0, digest: null };
    state.assets.push(asset);
    const outcome = onUpload(name, state.uploads.filter((upload) => upload === name).length);
    if (outcome === 'stall') return request.pause();
    if (outcome === 'crawl') {
      const crawl = setInterval(() => request.read(), 20);
      request.on('close', () => clearInterval(crawl));
      return;
    }
    if (typeof outcome === 'number') return reply(outcome, { message: 'refused' });

    state.maxInFlight = Math.max(state.maxInFlight, ++state.inFlight);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    state.inFlight--;
    const data = Buffer.concat(chunks);
    asset.state = 'uploaded';
    asset.size = data.length;
    asset.digest = `sha256:${outcome === 'corrupt' ? sha256('other') : sha256(data)}`;
    return reply(201, asset);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { state, apiUrl: `http://127.0.0.1:${server.address().port}` };
}

const upload = (directory, apiUrl, overrides) =>
  uploadReleaseAssets({
    directory,
    apiUrl,
    releaseId: 7,
    repository: 'o/r',
    token: 'test-token',
    inactivityMs: 300,
    retryDelaysMs: [1, 1],
    ...overrides,
  });

test('uploads every staged file, one at a time', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa', 'b.deb': 'bbbb', 'latest.yml': 'v: 1' });
  const { state, apiUrl } = await fakeGitHub(t);
  await upload(directory, apiUrl);
  assert.deepEqual(state.uploads, ['SHA256SUMS', 'a.exe', 'b.deb', 'latest.yml']);
  assert.equal(state.maxInFlight, 1);
  assert.equal(
    state.assets.find((asset) => asset.name === 'b.deb').digest.slice(7),
    sha256('bbbb'),
  );
});

test('a stalled upload is dropped, its placeholder deleted, and only that file resent', async (t) => {
  // Larger than the socket buffers, so the stall happens mid-body as it did on v1.26362.118.
  const directory = stageAssets(t, { 'a.exe': Buffer.alloc(16 * 1024 * 1024, 7), 'b.deb': 'b' });
  const { state, apiUrl } = await fakeGitHub(t, {
    onUpload: (name, attempt) => (name === 'a.exe' && attempt === 1 ? 'stall' : undefined),
  });
  await upload(directory, apiUrl);
  assert.deepEqual(state.uploads, ['SHA256SUMS', 'a.exe', 'a.exe', 'b.deb']);
  assert.deepEqual(state.deleted, ['a.exe']);
  assert.ok(state.assets.every((asset) => asset.state === 'uploaded'));
});

test('an upload that crawls without going quiet is cut off and resent', async (t) => {
  const directory = stageAssets(t, { 'a.exe': Buffer.alloc(64 * 1024 * 1024, 7) });
  const { state, apiUrl } = await fakeGitHub(t, {
    onUpload: (name, attempt) => (name === 'a.exe' && attempt === 1 ? 'crawl' : undefined),
  });
  const warnings = [];
  t.mock.method(console, 'log', (line) => warnings.push(line));
  await upload(directory, apiUrl, { inactivityMs: 5_000, attemptMs: 1_000 });
  assert.match(warnings.join('\n'), /Uploading a\.exe failed \(not finished after 1 s\)/);
  assert.deepEqual(state.uploads, ['SHA256SUMS', 'a.exe', 'a.exe']);
});

test('server errors and corrupted uploads are retried', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa', 'b.deb': 'bbbb' });
  const { state, apiUrl } = await fakeGitHub(t, {
    onUpload: (name, attempt) => {
      if (attempt > 1) return undefined;
      return { 'a.exe': 502, 'b.deb': 'corrupt' }[name];
    },
  });
  await upload(directory, apiUrl);
  assert.deepEqual(state.uploads, ['SHA256SUMS', 'a.exe', 'a.exe', 'b.deb', 'b.deb']);
});

test('a re-run keeps finished files and replaces the unfinished one', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa', 'b.deb': 'bbbb' });
  const { state, apiUrl } = await fakeGitHub(t, {
    assets: [
      { id: 1, name: 'a.exe', state: 'starter', size: 3, digest: null },
      { id: 2, name: 'b.deb', state: 'uploaded', size: 4, digest: `sha256:${sha256('bbbb')}` },
    ],
  });
  await upload(directory, apiUrl);
  assert.deepEqual(state.uploads, ['SHA256SUMS', 'a.exe']);
  assert.deepEqual(state.deleted, ['a.exe']);
});

test('gives up with the file named once the retries run out', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa' });
  const { state, apiUrl } = await fakeGitHub(t, {
    onUpload: (name) => (name === 'a.exe' ? 503 : undefined),
  });
  await assert.rejects(upload(directory, apiUrl), /Uploading a\.exe failed after 3 attempt.*503/);
  assert.equal(state.uploads.filter((name) => name === 'a.exe').length, 3);
});

test('a permission error fails at once', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa' });
  const { state, apiUrl } = await fakeGitHub(t, { onUpload: () => 403 });
  await assert.rejects(upload(directory, apiUrl), /failed after 1 attempt.*403/);
  assert.equal(state.uploads.length, 1);
});

test('never touches a published release', async (t) => {
  const directory = stageAssets(t, { 'a.exe': 'aaa' });
  const { state, apiUrl } = await fakeGitHub(t, { draft: false });
  await assert.rejects(upload(directory, apiUrl), /already published/);
  assert.deepEqual([state.uploads, state.deleted], [[], []]);
});

test('refuses a directory that disagrees with SHA256SUMS', (t) => {
  const unlisted = stageAssets(t, { 'a.exe': 'aaa' });
  writeFileSync(join(unlisted, 'stray.zip'), 'x');
  assert.throws(() => planAssets(unlisted), /not listed in SHA256SUMS: stray\.zip/);

  const absent = stageAssets(t, { 'a.exe': 'aaa', 'b.deb': 'bbbb' });
  rmSync(join(absent, 'b.deb'));
  assert.throws(() => planAssets(absent), /listed in SHA256SUMS but absent: b\.deb/);
});

test('the command needs a release id, a directory and a token', () => {
  const script = fileURLToPath(new URL('./upload-release-assets.mjs', import.meta.url));
  const env = { ...process.env, GH_TOKEN: '', GITHUB_REPOSITORY: '' };
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
  assert.equal(run().status, 2);
  assert.match(run('--release-id', '7', 'x').stderr, /GH_TOKEN and GITHUB_REPOSITORY/);
});
