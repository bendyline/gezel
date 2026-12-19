import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EngineUnavailableError,
  impliedEngineVariant,
  llamaDownloadVariant,
  resolveEngineToCompletion,
} from '@bendyline/gezel-inference/internal/engines/resolver';
import { resolvePlatformKey } from '@bendyline/gezel/native';
import AdmZip from 'adm-zip';
import * as tar from 'tar';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const PLATFORM_KEY = resolvePlatformKey() as string;
const IS_WIN = process.platform === 'win32';
const EXT = IS_WIN ? 'zip' : 'tar.gz';
const BIN = IS_WIN ? 'llama-server.exe' : 'llama-server';
const VERSION = '9.9.9';
const VARIANT = 'cpu';
const ARCHIVE_NAME = `gezel-native-${VERSION}-${PLATFORM_KEY}-${VARIANT}.${EXT}`;
const BIN_CONTENT = Buffer.from('#!/fake-llama-server\nbytes\n');
const SIDECAR = IS_WIN ? 'cudart64_12.dll' : 'libcudart.so.12.9.99';
const SIDECAR_LINK = 'libcudart.so.12';
const SIDECAR_CONTENT = Buffer.from('fake-cuda-runtime\n');

// Always-accept signature stub so the test never spawns powershell/codesign.
const verifyOverride = async () => ({ result: { status: 'unsigned' as const }, accepted: true });

let server: Server;
let base: string;
let archiveBytes: Buffer;
let sumsBytes: Buffer;
let sumsDigest: string;
let serveTamperedArchive = false;
// Like GitHub with an expired or revoked token: any request carrying one is refused.
let rejectTokens = false;
const authorizations: (string | undefined)[] = [];

async function buildArchive(): Promise<Buffer> {
  if (IS_WIN) {
    const zip = new AdmZip();
    zip.addFile(BIN, BIN_CONTENT);
    zip.addFile(SIDECAR, SIDECAR_CONTENT);
    return zip.toBuffer();
  }
  const stage = await mkdtemp(join(tmpdir(), 'engine-archive-'));
  await writeFile(join(stage, BIN), BIN_CONTENT);
  await writeFile(join(stage, SIDECAR), SIDECAR_CONTENT);
  await symlink(SIDECAR, join(stage, SIDECAR_LINK));
  const file = join(stage, 'a.tgz');
  await tar.create({ gzip: true, file, cwd: stage }, [BIN, SIDECAR, SIDECAR_LINK]);
  const bytes = await readFile(file);
  await rm(stage, { recursive: true, force: true });
  return bytes;
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  archiveBytes = await buildArchive();
  sumsBytes = Buffer.from(`${sha(archiveBytes)}  ${ARCHIVE_NAME}\n`, 'utf8');
  sumsDigest = sha(sumsBytes);

  server = createServer((req, res) => {
    const url = req.url ?? '';
    authorizations.push(req.headers.authorization);
    if (rejectTokens && req.headers.authorization) {
      res.statusCode = 401;
      res.end('{"message":"Bad credentials"}');
      return;
    }
    if (url.includes(`/releases/tags/native-v${VERSION}`)) {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          tag_name: `native-v${VERSION}`,
          assets: [
            { name: 'SHA256SUMS', url: `${base}/sums`, size: sumsBytes.length },
            { name: ARCHIVE_NAME, url: `${base}/archive`, size: archiveBytes.length },
          ],
        }),
      );
      return;
    }
    if (url.startsWith('/sums')) {
      res.end(sumsBytes);
      return;
    }
    if (url.startsWith('/archive')) {
      res.end(
        serveTamperedArchive
          ? Buffer.concat([archiveBytes, Buffer.from('tampered')])
          : archiveBytes,
      );
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const savedEnv: Record<string, string | undefined> = {};
afterEach(() => {
  serveTamperedArchive = false;
  rejectTokens = false;
  authorizations.length = 0;
  for (const k of [
    'GEZEL_LLAMA_SERVER_BIN',
    'GEZEL_NATIVE_BIN_DIR',
    'GEZEL_LLAMA_SERVER_BACKEND',
    'GEZEL_SQLITE_VEC_PATH',
    'GEZEL_DEVICE_HEALTH_BIN',
    'GEZEL_GITHUB_TOKEN',
    'GITHUB_TOKEN',
  ]) {
    if (k in savedEnv) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});
function snapshotEnv() {
  for (const k of [
    'GEZEL_LLAMA_SERVER_BIN',
    'GEZEL_NATIVE_BIN_DIR',
    'GEZEL_LLAMA_SERVER_BACKEND',
    'GEZEL_SQLITE_VEC_PATH',
    'GEZEL_DEVICE_HEALTH_BIN',
    'GEZEL_GITHUB_TOKEN',
    'GITHUB_TOKEN',
  ]) {
    savedEnv[k] = process.env[k];
  }
}

async function freshHome() {
  return mkdtemp(join(tmpdir(), 'engine-home-'));
}

describe('resolveEngine — happy path', () => {
  it('downloads, verifies, caches, and stamps the env var', async () => {
    snapshotEnv();
    const home = await freshHome();
    let verifyCalls = 0;
    const countingVerifyOverride = async () => {
      verifyCalls += 1;
      return { result: { status: 'unsigned' as const }, accepted: true };
    };
    try {
      const result = await resolveEngineToCompletion({
        engine: 'llama-server',
        home,
        variant: VARIANT,
        version: VERSION,
        githubApiBase: base,
        token: 'fixture',
        expectedSha256sumsDigest: sumsDigest,
        expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
        signaturePolicy: 'off',
        verifyOverride: countingVerifyOverride,
      });
      const expectedPath = join(
        home,
        'engines',
        'native-bin',
        VERSION,
        `${PLATFORM_KEY}-${VARIANT}`,
        BIN,
      );
      expect(result.binPath).toBe(expectedPath);
      expect(result.cached).toBe(false);
      expect(existsSync(expectedPath)).toBe(true);
      expect((await readFile(expectedPath)).equals(BIN_CONTENT)).toBe(true);
      const extractedDir = join(
        home,
        'engines',
        'native-bin',
        VERSION,
        `${PLATFORM_KEY}-${VARIANT}`,
      );
      expect((await readFile(join(extractedDir, SIDECAR))).equals(SIDECAR_CONTENT)).toBe(true);
      if (!IS_WIN) {
        expect(await readlink(join(extractedDir, SIDECAR_LINK))).toBe(SIDECAR);
      }
      expect(process.env.GEZEL_LLAMA_SERVER_BIN).toBe(expectedPath);
      expect(process.env.GEZEL_LLAMA_SERVER_BACKEND).toBe(VARIANT);

      // Second resolve hits the fast path.
      const again = await resolveEngineToCompletion({
        engine: 'llama-server',
        home,
        variant: VARIANT,
        version: VERSION,
        githubApiBase: base,
        token: 'fixture',
        expectedSha256sumsDigest: sumsDigest,
        expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
        signaturePolicy: 'off',
        verifyOverride: countingVerifyOverride,
      });
      expect(again.cached).toBe(true);
      expect(verifyCalls).toBe(2);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  // npm's sqlite-vec has no Windows-on-ARM build; that bare archive carries
  // vec0.dll, and the next database open should find it without a reboot.
  it('stamps a sqlite-vec extension that sits in the release beside the engine', async () => {
    snapshotEnv();
    delete process.env.GEZEL_SQLITE_VEC_PATH;
    const home = await freshHome();
    try {
      const ext = IS_WIN ? 'dll' : process.platform === 'darwin' ? 'dylib' : 'so';
      const bareKey = join(home, 'engines', 'native-bin', VERSION, PLATFORM_KEY);
      await mkdir(bareKey, { recursive: true });
      await writeFile(join(bareKey, `vec0.${ext}`), 'extension');
      await resolveEngineToCompletion({
        engine: 'llama-server',
        home,
        variant: VARIANT,
        version: VERSION,
        githubApiBase: base,
        token: 'fixture',
        expectedSha256sumsDigest: sumsDigest,
        expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
        signaturePolicy: 'off',
        verifyOverride: async () => ({ result: { status: 'unsigned' as const }, accepted: true }),
      });
      expect(process.env.GEZEL_SQLITE_VEC_PATH).toBe(join(bareKey, `vec0.${ext}`));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('resolveEngine — the device-health helper', () => {
  const HELPER = `gezel-device-health${IS_WIN ? '.exe' : ''}`;
  const dirOf = (home: string) =>
    join(home, 'engines', 'native-bin', VERSION, `${PLATFORM_KEY}-${VARIANT}`);

  async function resolveWith(home: string, verify: typeof verifyOverride | undefined) {
    return resolveEngineToCompletion({
      engine: 'llama-server',
      home,
      variant: VARIANT,
      version: VERSION,
      githubApiBase: base,
      token: 'fixture',
      expectedSha256sumsDigest: sumsDigest,
      expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
      signaturePolicy: 'off',
      ...(verify ? { verifyOverride: verify } : {}),
    });
  }

  it('uses the one beside the engine, only if its signature is accepted', async () => {
    snapshotEnv();
    delete process.env.GEZEL_DEVICE_HEALTH_BIN;
    const home = await freshHome();
    try {
      // Releases up to 0.1.68 have none, and the engine works without.
      await resolveWith(home, verifyOverride);
      expect(process.env.GEZEL_DEVICE_HEALTH_BIN).toBeUndefined();

      const helper = join(dirOf(home), HELPER);
      await writeFile(helper, 'helper');
      const refuseHelper = async (path?: string) => ({
        result: { status: 'unsigned' as const },
        accepted: path !== helper,
      });
      expect((await resolveWith(home, refuseHelper)).cached).toBe(true);
      expect(process.env.GEZEL_DEVICE_HEALTH_BIN).toBeUndefined();

      await resolveWith(home, verifyOverride);
      expect(process.env.GEZEL_DEVICE_HEALTH_BIN).toBe(helper);

      process.env.GEZEL_DEVICE_HEALTH_BIN = '/an/operator/chose/this';
      await resolveWith(home, verifyOverride);
      expect(process.env.GEZEL_DEVICE_HEALTH_BIN).toBe('/an/operator/chose/this');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('resolveEngine — GitHub token', () => {
  const resolveWithToken = (home: string, token?: string | null) =>
    resolveEngineToCompletion({
      engine: 'llama-server',
      home,
      variant: VARIANT,
      version: VERSION,
      githubApiBase: base,
      ...(token === undefined ? {} : { token }),
      expectedSha256sumsDigest: sumsDigest,
      expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
      signaturePolicy: 'off',
      verifyOverride,
    });

  it('drops a token GitHub rejects and finishes the public download anonymously', async () => {
    snapshotEnv();
    const home = await freshHome();
    rejectTokens = true;
    try {
      const result = await resolveWithToken(home, 'expired');
      expect(result.cached).toBe(false);
      // One refused attempt with the token, then every request goes without it.
      expect(authorizations[0]).toBe('Bearer expired');
      expect(authorizations.slice(1).length).toBeGreaterThanOrEqual(3);
      expect(authorizations.slice(1).every((value) => value === undefined)).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  // Embedding apps run this resolver; it must not borrow the user's `gh` login.
  it('takes an optional token from the environment only, never the GitHub CLI', async () => {
    snapshotEnv();
    delete process.env.GEZEL_GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    const anonymousHome = await freshHome();
    const tokenHome = await freshHome();
    try {
      await resolveWithToken(anonymousHome);
      expect(authorizations.length).toBeGreaterThanOrEqual(3);
      expect(authorizations.every((value) => value === undefined)).toBe(true);

      authorizations.length = 0;
      process.env.GEZEL_GITHUB_TOKEN = 'from-env';
      await resolveWithToken(tokenHome);
      expect(authorizations.every((value) => value === 'Bearer from-env')).toBe(true);
    } finally {
      await rm(anonymousHome, { recursive: true, force: true });
      await rm(tokenHome, { recursive: true, force: true });
    }
  });
});

describe('resolveEngine — verification', () => {
  it('rejects a tampered archive (sha mismatch)', async () => {
    snapshotEnv();
    serveTamperedArchive = true;
    const home = await freshHome();
    try {
      await expect(
        resolveEngineToCompletion({
          engine: 'llama-server',
          home,
          variant: VARIANT,
          version: VERSION,
          githubApiBase: base,
          token: 'fixture',
          expectedSha256sumsDigest: sumsDigest,
          signaturePolicy: 'off',
          verifyOverride,
        }),
      ).rejects.toThrow(/integrity check/i);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('rejects when the pinned SHA256SUMS digest does not match', async () => {
    snapshotEnv();
    const home = await freshHome();
    try {
      await expect(
        resolveEngineToCompletion({
          engine: 'llama-server',
          home,
          variant: VARIANT,
          version: VERSION,
          githubApiBase: base,
          token: 'fixture',
          expectedSha256sumsDigest: 'a'.repeat(64), // wrong pin
          signaturePolicy: 'off',
          verifyOverride,
        }),
      ).rejects.toThrow(/SHA256SUMS digest mismatch/i);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('rejects when SHA256SUMS disagrees with the bundled archive checksum', async () => {
    snapshotEnv();
    const home = await freshHome();
    try {
      await expect(
        resolveEngineToCompletion({
          engine: 'llama-server',
          home,
          variant: VARIANT,
          version: VERSION,
          githubApiBase: base,
          token: 'fixture',
          expectedSha256sumsDigest: sumsDigest,
          expectedArchiveSha256: { [ARCHIVE_NAME]: 'f'.repeat(64) },
          signaturePolicy: 'off',
          verifyOverride,
        }),
      ).rejects.toThrow(/archive checksum mismatch/i);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('defaults first-party binaries to required publisher validation', async () => {
    snapshotEnv();
    const home = await freshHome();
    let observed:
      | {
          policy: string;
          expectedPublisher?: string;
        }
      | undefined;
    try {
      await resolveEngineToCompletion({
        engine: 'llama-server',
        home,
        variant: VARIANT,
        version: VERSION,
        githubApiBase: base,
        token: 'fixture',
        expectedSha256sumsDigest: sumsDigest,
        expectedArchiveSha256: { [ARCHIVE_NAME]: sha(archiveBytes) },
        verifyOverride: async (_path, opts) => {
          observed = opts;
          return { result: { status: 'valid' }, accepted: true };
        },
      });
      expect(observed).toMatchObject({
        policy: 'require',
        expectedPublisher: 'Bendyline LLC',
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('rejects when signature policy rejects the binary', async () => {
    snapshotEnv();
    const home = await freshHome();
    try {
      await expect(
        resolveEngineToCompletion({
          engine: 'llama-server',
          home,
          variant: VARIANT,
          version: VERSION,
          githubApiBase: base,
          token: 'fixture',
          expectedSha256sumsDigest: sumsDigest,
          signaturePolicy: 'require',
          verifyOverride: async () => ({ result: { status: 'invalid' as const }, accepted: false }),
        }),
      ).rejects.toThrow(/signature policy/i);
      // Nothing published on rejection.
      expect(
        existsSync(join(home, 'engines', 'native-bin', VERSION, `${PLATFORM_KEY}-${VARIANT}`, BIN)),
      ).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('resolveEngine — availability gates', () => {
  it('treats an explicit version override as unpinned unless its digest is supplied', async () => {
    snapshotEnv();
    const home = await freshHome();
    try {
      const result = await resolveEngineToCompletion({
        engine: 'llama-server',
        home,
        variant: VARIANT,
        version: VERSION,
        githubApiBase: base,
        token: 'fixture',
        signaturePolicy: 'off',
        verifyOverride,
      });
      expect(result.cached).toBe(false);
      expect(existsSync(result.binPath)).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('refuses to download when unpinned and no override is given', async () => {
    snapshotEnv();
    const prior = process.env.GEZEL_NATIVE_ENGINE_VERSION;
    delete process.env.GEZEL_NATIVE_ENGINE_VERSION;
    const home = await freshHome();
    try {
      await expect(
        resolveEngineToCompletion({
          engine: 'llama-server',
          home,
          variant: VARIANT,
          githubApiBase: base,
          token: 'fixture',
        }),
      ).rejects.toThrow(EngineUnavailableError);
    } finally {
      if (prior !== undefined) process.env.GEZEL_NATIVE_ENGINE_VERSION = prior;
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('impliedEngineVariant', () => {
  it('derives -metal for llama-server on macOS (the only darwin build)', () => {
    // Wild-caught: `POST /api/engines/binaries/llama-server/ensure` with no
    // variant extracted the bare darwin-arm64 archive and failed with
    // "none of [gezel-llama-server, llama-server] were inside it".
    expect(impliedEngineVariant('llama-server', 'darwin')).toBe('metal');
  });

  it('derives -cuda for ds4-server on Linux, but not on macOS', () => {
    expect(impliedEngineVariant('ds4-server', 'linux')).toBe('cuda');
    expect(impliedEngineVariant('ds4-server', 'darwin')).toBeUndefined();
  });

  it('leaves llama-server variant to the caller where it is a real choice', () => {
    expect(impliedEngineVariant('llama-server', 'linux')).toBeUndefined();
    expect(impliedEngineVariant('llama-server', 'win32')).toBeUndefined();
  });

  it('implies nothing for engines that ship in the bare archive', () => {
    for (const engine of ['sd-server', 'whisper-server', 'uv'] as const) {
      expect(impliedEngineVariant(engine, 'darwin')).toBeUndefined();
      expect(impliedEngineVariant(engine, 'linux')).toBeUndefined();
    }
  });
});

describe('llamaDownloadVariant', () => {
  const archives = (keys: string[], ext = 'zip') =>
    Object.fromEntries(keys.map((key) => [`gezel-native-0.1.58-${key}.${ext}`, 'a'.repeat(64)]));

  it('takes the next build down when the release has no archive for the probe', () => {
    // A ROCm probe against a release cut before the -rocm keys existed.
    expect(
      llamaDownloadVariant('rocm', {
        platform: 'win32',
        platformKey: 'win32-x64',
        version: '0.1.58',
        archives: archives(['win32-x64-vulkan', 'win32-x64-cpu']),
        rocmWorth: () => true,
      }),
    ).toBe('vulkan');
  });

  it('downloads ROCm only when the GPU is known to be one it supports', () => {
    const opts = {
      platform: 'linux' as const,
      platformKey: 'linux-x64',
      version: '0.1.58',
      archives: archives(['linux-x64-rocm', 'linux-x64-vulkan', 'linux-x64-cpu'], 'tar.gz'),
    };
    expect(llamaDownloadVariant('rocm', { ...opts, rocmWorth: () => true })).toBe('rocm');
    expect(llamaDownloadVariant('rocm', { ...opts, rocmWorth: () => false })).toBe('vulkan');
  });

  it('leaves CUDA, an unknown value, and macOS as they were', () => {
    const opts = {
      platform: 'linux' as const,
      platformKey: 'linux-x64',
      version: '0.1.58',
      archives: null,
    };
    expect(llamaDownloadVariant('cuda', opts)).toBe('cuda');
    expect(llamaDownloadVariant(undefined, opts)).toBeUndefined();
    expect(llamaDownloadVariant('rocm', { ...opts, platform: 'darwin' })).toBe('metal');
  });
});
