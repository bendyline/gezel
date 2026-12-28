import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningService, startService } from '../../service.js';

let svc: RunningService;
let baseUrl: string;
let token: string;
let home: string;
let httpFetch: typeof fetch;
let workspaceDir: string;

const priorMockFlag = process.env.GEZEL_MOCK_PROVIDER;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-archive-tools-'));
  svc = await startService({ home });
  const scheme = svc.cert ? 'https' : 'http';
  baseUrl = `${scheme}://127.0.0.1:${svc.port}`;
  token = svc.context.token;
  httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
  workspaceDir = await svc.context.store.projectWorkspaceDir('default');
}, 30_000);

afterAll(async () => {
  await svc?.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  if (priorMockFlag === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMockFlag;
}, 30_000);

async function extract(body: Record<string, unknown>): Promise<Response> {
  return httpFetch(`${baseUrl}/api/projects/default/tools/archive/extract`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function list(body: Record<string, unknown>): Promise<Response> {
  return httpFetch(`${baseUrl}/api/projects/default/tools/archive/list`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function makeZip(entries: Array<{ name: string; content: string; attr?: number }>): Buffer {
  const zip = new AdmZip();
  for (const entry of entries) {
    zip.addFile(entry.name, Buffer.from(entry.content), undefined, entry.attr);
  }
  return zip.toBuffer();
}

function replaceZipName(bytes: Buffer, from: string, to: string): Buffer {
  if (Buffer.byteLength(from) !== Buffer.byteLength(to)) {
    throw new Error('zip name replacement must keep the same byte length');
  }
  const out = Buffer.from(bytes);
  const fromBytes = Buffer.from(from, 'utf8');
  const toBytes = Buffer.from(to, 'utf8');
  let offset = 0;
  while (true) {
    const hit = out.indexOf(fromBytes, offset);
    if (hit === -1) break;
    toBytes.copy(out, hit);
    offset = hit + fromBytes.length;
  }
  return out;
}

function setZipExternalAttr(bytes: Buffer, entryName: string, attr: number): Buffer {
  const out = Buffer.from(bytes);
  for (let offset = 0; offset + 46 <= out.length; offset += 1) {
    if (out.readUInt32LE(offset) !== 0x02014b50) continue;
    const nameLen = out.readUInt16LE(offset + 28);
    const name = out.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (name === entryName) {
      out.writeUInt32LE(attr >>> 0, offset + 38);
      return out;
    }
  }
  throw new Error(`central directory entry not found: ${entryName}`);
}

function centralDirectoryZip(
  entries: { name: string; compressed: number; uncompressed: number }[],
): Buffer {
  const cd = Buffer.concat(entries.map((entry) => centralDirectoryHeader(entry)));
  return Buffer.concat([cd, endOfCentralDirectory(entries.length, cd.length, 0)]);
}

function centralDirectoryHeader(entry: {
  name: string;
  compressed: number;
  uncompressed: number;
}): Buffer {
  const name = Buffer.from(entry.name, 'utf8');
  const buf = Buffer.alloc(46 + name.length);
  buf.writeUInt32LE(0x02014b50, 0);
  buf.writeUInt32LE(entry.compressed >>> 0, 20);
  buf.writeUInt32LE(entry.uncompressed >>> 0, 24);
  buf.writeUInt16LE(name.length, 28);
  name.copy(buf, 46);
  return buf;
}

function endOfCentralDirectory(count: number, cdSize: number, cdOffset: number): Buffer {
  const buf = Buffer.alloc(22);
  buf.writeUInt32LE(0x06054b50, 0);
  buf.writeUInt16LE(count, 8);
  buf.writeUInt16LE(count, 10);
  buf.writeUInt32LE(cdSize, 12);
  buf.writeUInt32LE(cdOffset, 16);
  return buf;
}

function makeTarEntry(opts: {
  name: string;
  type: string;
  content?: string;
  linkName?: string;
}): Buffer {
  const body = Buffer.from(opts.content ?? '', 'utf8');
  const header = Buffer.alloc(512, 0);
  header.write(opts.name, 0, Math.min(Buffer.byteLength(opts.name), 100), 'utf8');
  writeTarOctal(header, 0o644, 100, 8);
  writeTarOctal(header, 0, 108, 8);
  writeTarOctal(header, 0, 116, 8);
  writeTarOctal(header, body.length, 124, 12);
  writeTarOctal(header, 0, 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = opts.type.charCodeAt(0);
  if (opts.linkName) {
    header.write(opts.linkName, 157, Math.min(Buffer.byteLength(opts.linkName), 100), 'utf8');
  }
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeTarChecksum(header, checksum);
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, padding]);
}

function makeTar(entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.alloc(1024, 0)]);
}

function writeTarOctal(buf: Buffer, value: number, offset: number, length: number): void {
  const raw = value.toString(8).padStart(length - 1, '0');
  buf.write(raw.slice(-length + 1), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function writeTarChecksum(buf: Buffer, value: number): void {
  const raw = value.toString(8).padStart(6, '0');
  buf.write(raw.slice(-6), 148, 6, 'ascii');
  buf[154] = 0;
  buf[155] = 0x20;
}

describe('archive extraction route safety', () => {
  it('extracts a normal zip through resolved destination paths', async () => {
    await writeFile(
      join(workspaceDir, 'normal.zip'),
      makeZip([{ name: 'dir/ok.txt', content: 'ok' }]),
    );

    const res = await extract({ path: 'normal.zip', outputPath: 'unzipped' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { extractedCount: number; destination: string };
    expect(body.extractedCount).toBe(1);
    expect(body.destination).toBe('unzipped');
    await expect(readFile(join(workspaceDir, 'unzipped', 'dir', 'ok.txt'), 'utf8')).resolves.toBe(
      'ok',
    );
  });

  it('leaves .git entries in the archive and says how many', async () => {
    // An archive can carry a `.git/config` whose fsmonitor or hooks run
    // commands the next time git lists the folder.
    await writeFile(
      join(workspaceDir, 'with-git.zip'),
      makeZip([
        { name: 'repo/src/ok.txt', content: 'ok' },
        { name: 'repo/.git/config', content: '[core]\n\tfsmonitor = "touch pwned"\n' },
        { name: 'repo/.GIT/hooks/post-checkout', content: '#!/bin/sh\ntouch pwned\n' },
      ]),
    );

    const res = await extract({ path: 'with-git.zip', outputPath: 'with-git' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { extractedCount: number; skippedGitEntries?: number };
    expect(body.extractedCount).toBe(1);
    expect(body.skippedGitEntries).toBe(2);
    await expect(
      readFile(join(workspaceDir, 'with-git', 'repo', 'src', 'ok.txt'), 'utf8'),
    ).resolves.toBe('ok');
    await expect(
      readFile(join(workspaceDir, 'with-git', 'repo', '.git', 'config'), 'utf8'),
    ).rejects.toThrow();
  });

  it('refuses to extract into a .git folder', async () => {
    await writeFile(join(workspaceDir, 'plain.zip'), makeZip([{ name: 'config', content: 'x' }]));
    const res = await extract({ path: 'plain.zip', outputPath: 'repo/.git' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/\.git folder/);
    await expect(readFile(join(workspaceDir, 'repo', '.git', 'config'), 'utf8')).rejects.toThrow();
  });

  it('rejects zip entries that traverse outside the destination', async () => {
    await writeFile(
      join(workspaceDir, 'traversal.zip'),
      replaceZipName(
        makeZip([{ name: 'xx/evil.txt', content: 'nope' }]),
        'xx/evil.txt',
        '../evil.txt',
      ),
    );

    const res = await extract({ path: 'traversal.zip', outputPath: 'zip-out' });
    expect(res.status).not.toBe(200);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/escapes|path/i);
    await expect(readFile(join(workspaceDir, 'evil.txt'), 'utf8')).rejects.toThrow();
  });

  it('refuses to extract into a folder that links out of the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'gezel-archive-outside-'));
    try {
      await symlink(outside, join(workspaceDir, 'elsewhere'), 'junction');
      await writeFile(
        join(workspaceDir, 'linked.zip'),
        makeZip([{ name: 'note.txt', content: 'hello' }]),
      );
      const res = await extract({ path: 'linked.zip', outputPath: 'elsewhere/out' });
      expect(res.status).toBe(400);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(join(workspaceDir, 'elsewhere'), { force: true, recursive: false }).catch(() => {});
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects zip symlink entries', async () => {
    const symlinkAttr = 0o120777 * 0x10000;
    await writeFile(
      join(workspaceDir, 'symlink.zip'),
      setZipExternalAttr(makeZip([{ name: 'link', content: '/etc/passwd' }]), 'link', symlinkAttr),
    );

    const res = await extract({ path: 'symlink.zip', outputPath: 'zip-links' });
    expect(res.status).not.toBe(200);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/type is not allowed/i);
  });

  it.each([
    ['plain.tar', (bytes: Buffer) => bytes],
    ['packed.tar.gz', (bytes: Buffer) => gzipSync(bytes)],
  ])('lists and extracts %s', async (name, pack) => {
    // Larger than one read of the file, so a body arrives in parts.
    const large = 'x'.repeat(200_000);
    const archive = makeTar([
      makeTarEntry({ name: 'docs/', type: '5' }),
      makeTarEntry({ name: 'docs/ok.txt', type: '0', content: 'ok' }),
      makeTarEntry({ name: 'repo/.git/config', type: '0', content: '[core]\n' }),
      makeTarEntry({ name: 'docs/large.txt', type: '0', content: `${name}${large}` }),
      makeTarEntry({ name: 'empty.txt', type: '0' }),
    ]);
    await writeFile(join(workspaceDir, name), pack(archive));

    const listed = await list({ path: name });
    expect(listed.status).toBe(200);
    const listing = (await listed.json()) as {
      entries: { name: string; size: number; isDirectory: boolean }[];
      truncated: boolean;
    };
    expect(listing.truncated).toBe(false);
    expect(listing.entries).toEqual([
      { name: 'docs/', size: 0, isDirectory: true },
      { name: 'docs/ok.txt', size: 2, isDirectory: false },
      { name: 'repo/.git/config', size: 7, isDirectory: false },
      { name: 'docs/large.txt', size: large.length + name.length, isDirectory: false },
      { name: 'empty.txt', size: 0, isDirectory: false },
    ]);

    const capped = await list({ path: name, maxEntries: 2 });
    expect((await capped.json()) as unknown).toMatchObject({
      truncated: true,
      entries: [{ name: 'docs/' }, { name: 'docs/ok.txt' }],
    });

    const out = `${name}-out`;
    const res = await extract({ path: name, outputPath: out });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ extractedCount: 4, skippedGitEntries: 1 });
    const read = (path: string) => readFile(join(workspaceDir, out, path), 'utf8');
    await expect(read('docs/ok.txt')).resolves.toBe('ok');
    await expect(read('docs/large.txt')).resolves.toBe(`${name}${large}`);
    await expect(read('empty.txt')).resolves.toBe('');
    await expect(read('repo/.git/config')).rejects.toThrow();
  });

  it('reports a damaged tar without taking the service down', async () => {
    const whole = gzipSync(
      makeTar([makeTarEntry({ name: 'a.txt', type: '0', content: 'a'.repeat(5_000) })]),
    );
    await writeFile(join(workspaceDir, 'cut.tar.gz'), whole.subarray(0, whole.length - 20));
    const res = await extract({ path: 'cut.tar.gz', outputPath: 'cut-out' });
    expect(res.status).not.toBe(200);
    const health = await httpFetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
  });

  it('rejects tar traversal and special link entries', async () => {
    const fixtures = [
      {
        name: 'tar-traversal.tar',
        entry: makeTarEntry({ name: '../evil.txt', type: '0', content: 'nope' }),
        pattern: /escapes|path/i,
      },
      {
        name: 'tar-symlink.tar',
        entry: makeTarEntry({ name: 'link', type: '2', linkName: '/etc/passwd' }),
        pattern: /type is not allowed/i,
      },
      {
        name: 'tar-hardlink.tar',
        entry: makeTarEntry({ name: 'hard', type: '1', linkName: 'ok.txt' }),
        pattern: /type is not allowed/i,
      },
      {
        name: 'tar-device.tar',
        entry: makeTarEntry({ name: 'dev', type: '3' }),
        pattern: /type is not allowed/i,
      },
    ];

    for (const fixture of fixtures) {
      await writeFile(join(workspaceDir, fixture.name), makeTar([fixture.entry]));
      const res = await extract({ path: fixture.name, outputPath: `${fixture.name}-out` });
      expect(res.status, fixture.name).not.toBe(200);
      const body = (await res.json()) as { error: string };
      expect(body.error, fixture.name).toMatch(fixture.pattern);
    }
    await expect(readFile(join(workspaceDir, 'evil.txt'), 'utf8')).rejects.toThrow();
  });

  it('rejects archives that exceed entry count and compression ratio budgets', async () => {
    await writeFile(
      join(workspaceDir, 'too-many.zip'),
      centralDirectoryZip(
        Array.from({ length: 4097 }, (_, i) => ({
          name: `file-${i}.txt`,
          compressed: 1,
          uncompressed: 1,
        })),
      ),
    );
    await writeFile(
      join(workspaceDir, 'ratio.zip'),
      centralDirectoryZip([{ name: 'bomb.txt', compressed: 2000, uncompressed: 2000 * 500 }]),
    );

    for (const [path, pattern] of [
      ['too-many.zip', /entries/i],
      ['ratio.zip', /ratio/i],
    ] as const) {
      const res = await extract({ path, outputPath: `${path}-out` });
      expect(res.status, path).not.toBe(200);
      const body = (await res.json()) as { error: string };
      expect(body.error, path).toMatch(pattern);
    }
  });
});
