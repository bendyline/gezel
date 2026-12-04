import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as discovery from '../runtime-discovery.js';
import { startService } from '../service.js';

const migrate = vi.hoisted(() => vi.fn(async (_home: string) => 0));
vi.mock('@bendyline/gezel-inference/internal/models/storage-roots', async (original) => ({
  ...(await original<object>()),
  migrateLegacySystemModels: migrate,
}));
vi.mock('../system/gezel-process-cleanup.js', () => ({
  reapOrphanedGezelEngineProcesses: async () => ({ targetedPids: [], remainingPids: [] }),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-product-rollback-'));
  vi.stubEnv('GEZEL_MOCK_PROVIDER', '1');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
});

it('releases the live home lock for another process when model migration fails', async () => {
  const runtimeDir = join(home, 'runtime');
  const lockPath = join(runtimeDir, 'lock');
  migrate.mockImplementationOnce(async () => {
    expect((await stat(lockPath)).isFile()).toBe(true);
    throw new Error('interrupted migration');
  });
  await expect(startService({ home, role: 'user' })).rejects.toThrow('interrupted migration');
  await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  // Reacquiring from this test process alone can reclaim its own PID.
  await promisify(execFile)(process.execPath, [
    '--input-type=module',
    '-e',
    `
    const { acquireSingleInstanceLock } = await import(process.argv[1]);
    const lock = await acquireSingleInstanceLock({ runtimeDir: process.argv[2], lockPath: process.argv[3] });
    await lock.release();
  `,
    import.meta.resolve('@bendyline/gezel-inference/internal/runtime-lock'),
    runtimeDir,
    lockPath,
  ]);
});

it('withdraws discovery and frees the bound port when late startup fails', async () => {
  let publishedPort = 0;
  const publish = discovery.writeRuntime;
  vi.spyOn(discovery, 'writeRuntime').mockImplementationOnce(async (args) => {
    await publish(args);
    publishedPort = args.port;
    throw new Error('interrupted publication');
  });
  const options = { home, role: 'user' as const, machineEngineDiscovery: false, officeHostPort: 0 };
  await expect(startService(options)).rejects.toThrow('interrupted publication');
  expect(publishedPort).toBeGreaterThan(0);
  for (const name of ['lock', 'port', 'pid', 'auth-token', 'service-role']) {
    await expect(stat(join(home, 'runtime', name))).rejects.toMatchObject({ code: 'ENOENT' });
  }
  const retry = await startService({ ...options, port: publishedPort });
  try {
    expect(retry.port).toBe(publishedPort);
  } finally {
    await retry.stop();
  }
}, 60_000);
