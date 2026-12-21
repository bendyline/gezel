import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UvRuntime, uvCacheDir, uvChildEnv } from './uv-runtime.js';

describe('uv cache location', () => {
  it('keeps the cache under the Gezel home unless the person chose one', () => {
    const home = join(tmpdir(), 'gezel-home');
    expect(uvChildEnv({ PATH: '/bin' }, home)).toEqual({
      PATH: '/bin',
      UV_CACHE_DIR: join(home, 'engines', 'uv', 'cache'),
    });
    expect(uvChildEnv({ UV_CACHE_DIR: '/mnt/uv' }, home).UV_CACHE_DIR).toBe('/mnt/uv');
    expect(uvChildEnv({ UV_CACHE_DIR: ' ' }, home).UV_CACHE_DIR).toBe(uvCacheDir(home));
  });

  describe('UvRuntime', () => {
    let home: string;
    const prior = process.env.UV_CACHE_DIR;
    beforeEach(async () => {
      home = await mkdtemp(join(tmpdir(), 'gezel-uv-cache-'));
      delete process.env.UV_CACHE_DIR;
    });
    afterEach(async () => {
      if (prior === undefined) delete process.env.UV_CACHE_DIR;
      else process.env.UV_CACHE_DIR = prior;
      await rm(home, { recursive: true, force: true });
    });

    it('hands every uv run the home cache', async () => {
      const envs: Array<NodeJS.ProcessEnv | undefined> = [];
      const exec = ((
        cmd: string,
        _opts: unknown,
        cb: (err: Error | null, out: { stdout: string; stderr: string }) => void,
      ) => {
        if (cmd === 'uv --version') cb(null, { stdout: 'uv 0.5.12', stderr: '' });
        else if (cmd.includes('--version')) cb(null, { stdout: 'Python 3.11.7', stderr: '' });
        else cb(new Error('not found'), { stdout: '', stderr: '' });
        return {} as unknown;
      }) as unknown as ConstructorParameters<typeof UvRuntime>[0]['exec'];
      const spawn = ((_command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
        envs.push(options.env);
        const child = new EventEmitter() as EventEmitter & {
          stdout: EventEmitter;
          stderr: EventEmitter;
        };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        queueMicrotask(async () => {
          const venv = args.includes('venv') ? args.at(-1) : undefined;
          if (venv) {
            const bin = process.platform === 'win32' ? join(venv, 'Scripts') : join(venv, 'bin');
            await mkdir(bin, { recursive: true });
            await writeFile(join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
          }
          child.emit('exit', 0);
        });
        return child as unknown as ReturnType<typeof import('node:child_process').spawn>;
      }) as unknown as ConstructorParameters<typeof UvRuntime>[0]['spawn'];

      const uv = new UvRuntime({ home, bundledUvBin: null, exec, spawn, onLog: () => {} });
      await uv.ensureVenv({ name: 'mlx', packages: ['mlx-lm==0.25.3'] });

      expect(envs.length).toBeGreaterThanOrEqual(2);
      for (const env of envs) expect(env?.UV_CACHE_DIR).toBe(uvCacheDir(home));
    });
  });
});

// Real processes: the point is what the operating system still has running.
describe.skipIf(process.platform === 'win32')('UvRuntime.shutdown', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'gezel-uv-stop-'));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** A stand-in for uv that makes a venv, then sits in `pip install` with a child of its own. */
  async function fakeUv(stallAt: 'venv' | 'pip'): Promise<string> {
    const path = join(home, 'uv');
    const stall = ['sleep 60 &', `echo "$$ $!" > '${join(home, 'pids')}'`, 'wait'].join('\n');
    await writeFile(
      path,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo "uv 0.9.0"; exit 0; fi',
        'if [ "$1" = "venv" ]; then',
        '  for venv; do :; done',
        '  mkdir -p "$venv/bin"',
        '  printf "#!/bin/sh\\necho Python 3.12.0\\n" > "$venv/bin/python"',
        '  chmod +x "$venv/bin/python"',
        stallAt === 'venv' ? stall : '  exit 0',
        'fi',
        stall,
        '',
      ].join('\n'),
    );
    await chmod(path, 0o755);
    return path;
  }

  async function installerPids(): Promise<number[]> {
    return vi.waitFor(
      async () => {
        const pids = (await readFile(join(home, 'pids'), 'utf8')).trim().split(' ').map(Number);
        expect(pids).toHaveLength(2);
        return pids;
      },
      { timeout: 10_000, interval: 20 },
    );
  }

  it('ends the installer and what it started, and refuses the next install', async () => {
    // `gezel stop` reported the service stopped while `uv pip install` went on
    // downloading for minutes with no parent.
    const uv = new UvRuntime({ home, bundledUvBin: await fakeUv('pip'), onLog: () => {} });
    const install = uv.ensureVenv({ name: 'mlx', packages: ['mlx==1'] });
    const settled = install.catch((err: unknown) => err as Error);
    // Queued behind the first on the per-name lock.
    const queued = uv
      .ensureVenv({ name: 'mlx', packages: ['mlx==1'] })
      .catch((err: unknown) => err as Error);
    const pids = await installerPids();
    expect(pids.every(alive)).toBe(true);

    uv.shutdown();

    for (const outcome of await Promise.all([settled, queued])) {
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toContain('Gezel is shutting down');
    }
    await vi.waitFor(() => expect(pids.some(alive)).toBe(false), { timeout: 5_000 });
    // No manifest, so the next start redoes the install.
    expect(await uv.listVenvs()).toEqual([]);
  });

  it('leaves no half-made venv for the next start to mistake for a finished one', async () => {
    const uv = new UvRuntime({ home, bundledUvBin: await fakeUv('venv'), onLog: () => {} });
    const settled = uv
      .ensureVenv({ name: 'mlx', packages: ['mlx==1'] })
      .catch((err: unknown) => err as Error);
    await installerPids();
    uv.shutdown();
    expect(await settled).toBeInstanceOf(Error);
    expect(existsSync(join(home, 'engines', 'uv', 'venvs', 'mlx'))).toBe(false);
  });
});
