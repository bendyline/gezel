import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GezelClient } from './client.js';
import {
  DaemonExitedDuringStartupError,
  DaemonInAnotherNamespaceError,
  type SpawnLike,
  SpawnedDaemonExitedError,
  describeStartupFailure,
  discoverOrSpawn,
  readStartupFailure,
  readStartupStall,
  KEYCHAIN_READ_MARKER,
  stopOwnedDaemon,
} from './discover-or-spawn.js';
import type { RuntimeInfo } from './discovery.js';

function makeFakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    unref: ReturnType<typeof vi.fn>;
    kill: ReturnType<typeof vi.fn>;
    stdout: null;
    stderr: null;
    stdin: {
      destroyed: boolean;
      writableEnded: boolean;
      end: ReturnType<typeof vi.fn>;
    };
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
  };
  child.pid = 9999;
  child.unref = vi.fn();
  child.stdout = null;
  child.stderr = null;
  child.stdin = {
    destroyed: false,
    writableEnded: false,
    end: vi.fn(() => {
      child.stdin.writableEnded = true;
      child.exitCode = 0;
      queueMicrotask(() => child.emit('exit', 0, null));
    }),
  };
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn((signal: NodeJS.Signals = 'SIGTERM') => {
    child.signalCode = signal;
    queueMicrotask(() => child.emit('exit', null, signal));
    return true;
  });
  return child as unknown as import('node:child_process').ChildProcess;
}

const sampleRuntime: RuntimeInfo = {
  pid: 1234,
  port: 45678,
  token: 'test-token',
  baseUrl: 'http://127.0.0.1:45678',
  cert: null,
};

/** What the daemon from `makeFakeChild()` publishes once it is up. */
const spawnedRuntime: RuntimeInfo = {
  ...sampleRuntime,
  pid: 9999,
  port: 45679,
  baseUrl: 'http://127.0.0.1:45679',
};

function fakeClient() {
  return new GezelClient({
    baseUrl: 'http://127.0.0.1:0',
    token: 'x',
    fetch: (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
  });
}

describe('discoverOrSpawn', () => {
  // --disable-sigusr1: otherwise any process of the account, a sandboxed
  // script included, can open the daemon's inspector and run code inside it.
  it.each([undefined, '0', '1'])(
    'starts with the inspector signal off and opts into baseline WASM only when enabled (%s)',
    async (value) => {
      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      await discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        env: value === undefined ? {} : { GEZEL_WASM_BASELINE: value },
        timeoutMs: 20,
        pollIntervalMs: 5,
        spawnFn,
        readRuntimeFn: async () => null,
        isProcessAliveFn: () => false,
        clientFactory: fakeClient,
      }).catch(() => undefined);
      expect(spawnFn.mock.calls[0]?.[1]).toEqual(
        value === '1'
          ? ['--disable-sigusr1', '--liftoff-only', '--no-wasm-tier-up', '/fake/gezeld.js']
          : ['--disable-sigusr1', '/fake/gezeld.js'],
      );
    },
  );

  // Regression: the supervisor spawns `process.execPath`, which under Electron
  // is the app binary. Without this flag Electron ignores the script argument
  // and boots a second copy of the app — it never writes runtime files, so the
  // caller waited out its whole startup budget and fell back to embedded on
  // every packaged per-user launch.
  describe('daemon child environment', () => {
    // Must await inside: discoverOrSpawn reaches its spawn only after the
    // runtime-file await, so a synchronous finally would restore the real
    // process.versions before the code under test ever reads it.
    async function withElectron<T>(version: string | undefined, run: () => Promise<T>): Promise<T> {
      const original = process.versions;
      const patched = { ...original };
      if (version === undefined) delete (patched as { electron?: string }).electron;
      else (patched as { electron?: string }).electron = version;
      Object.defineProperty(process, 'versions', { value: patched, configurable: true });
      try {
        return await run();
      } finally {
        Object.defineProperty(process, 'versions', { value: original, configurable: true });
      }
    }

    async function spawnAndCaptureEnv(
      electronVersion: string | undefined,
      env?: NodeJS.ProcessEnv,
    ): Promise<NodeJS.ProcessEnv | undefined> {
      // Typed as SpawnLike so `mock.calls[0][2].env` is checked, not `never`.
      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      await withElectron(electronVersion, () =>
        discoverOrSpawn({
          daemonEntry: '/fake/gezeld.js',
          timeoutMs: 20,
          pollIntervalMs: 5,
          ...(env ? { env } : {}),
          spawnFn,
          readRuntimeFn: async () => null,
          isProcessAliveFn: () => false,
          clientFactory: fakeClient,
        }).catch(() => undefined),
      );
      expect(spawnFn).toHaveBeenCalled();
      return spawnFn.mock.calls[0]?.[2]?.env;
    }

    it('runs the Electron binary as node so it starts gezeld, not a second app', async () => {
      const spawned = await spawnAndCaptureEnv('39.0.0', { GEZEL_HOME: '/tmp/home' });
      expect(spawned?.ELECTRON_RUN_AS_NODE).toBe('1');
      expect(spawned?.GEZEL_HOME).toBe('/tmp/home');
    });

    it('leaves the flag off outside Electron, where execPath is already node', async () => {
      const spawned = await spawnAndCaptureEnv(undefined, { GEZEL_HOME: '/tmp/home' });
      expect(spawned?.ELECTRON_RUN_AS_NODE).toBeUndefined();
    });

    it('never mutates the caller env, so the flag cannot leak into later spawns', async () => {
      const callerEnv: NodeJS.ProcessEnv = { GEZEL_HOME: '/tmp/home' };
      const spawned = await spawnAndCaptureEnv('39.0.0', callerEnv);
      expect(spawned?.ELECTRON_RUN_AS_NODE).toBe('1');
      expect(callerEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(spawned).not.toBe(callerEnv);
    });

    it('opts attached pipe-owned daemons into stdin EOF shutdown without mutating the caller', async () => {
      const callerEnv: NodeJS.ProcessEnv = { GEZEL_HOME: '/tmp/home' };
      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      const result = await discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        stdio: 'pipe',
        env: callerEnv,
        timeoutMs: 100,
        pollIntervalMs: 1,
        spawnFn,
        readRuntimeFn: async () => spawnedRuntime,
        isProcessAliveFn: () => true,
        clientFactory: fakeClient,
        forceSpawn: true,
      });

      expect(result.outcome).toBe('spawned');
      expect(spawnFn.mock.calls[0]?.[2].env?.GEZEL_SHUTDOWN_ON_STDIN_EOF).toBe('1');
      expect(callerEnv.GEZEL_SHUTDOWN_ON_STDIN_EOF).toBeUndefined();
    });

    it('does not opt detached or inherited-stdio daemons into stdin EOF shutdown', async () => {
      const detachedEnv = await spawnAndCaptureEnv(undefined, { GEZEL_HOME: '/tmp/home' });
      expect(detachedEnv?.GEZEL_SHUTDOWN_ON_STDIN_EOF).toBeUndefined();

      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      await discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        stdio: 'inherit',
        timeoutMs: 20,
        pollIntervalMs: 2,
        spawnFn,
        readRuntimeFn: async () => null,
        isProcessAliveFn: () => false,
        clientFactory: fakeClient,
      }).catch(() => undefined);
      expect(spawnFn.mock.calls[0]?.[2].env?.GEZEL_SHUTDOWN_ON_STDIN_EOF).toBeUndefined();
    });

    it('asks a detached daemon to keep its own log, since nothing else sees its output', async () => {
      const callerEnv: NodeJS.ProcessEnv = { GEZEL_HOME: '/tmp/home' };
      const spawned = await spawnAndCaptureEnv(undefined, callerEnv);
      expect(spawned?.GEZEL_DAEMON_LOG_FILE).toBe('1');
      expect(callerEnv.GEZEL_DAEMON_LOG_FILE).toBeUndefined();
    });

    it('keeps a pipe-owned daemon off its own log even when the caller env carries the flag', async () => {
      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      await discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        stdio: 'pipe',
        env: { GEZEL_HOME: '/tmp/home', GEZEL_DAEMON_LOG_FILE: '1' },
        timeoutMs: 100,
        pollIntervalMs: 1,
        spawnFn,
        readRuntimeFn: async () => spawnedRuntime,
        isProcessAliveFn: () => true,
        clientFactory: fakeClient,
        forceSpawn: true,
      });
      expect(spawnFn.mock.calls[0]?.[2].env?.GEZEL_DAEMON_LOG_FILE).toBeUndefined();
    });

    it('lets a caller that discards piped output opt into the log file', async () => {
      const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
      await discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        stdio: 'pipe',
        writeLogFile: true,
        env: { GEZEL_HOME: '/tmp/home' },
        timeoutMs: 100,
        pollIntervalMs: 1,
        spawnFn,
        readRuntimeFn: async () => spawnedRuntime,
        isProcessAliveFn: () => true,
        clientFactory: fakeClient,
        forceSpawn: true,
      });
      expect(spawnFn.mock.calls[0]?.[2].env?.GEZEL_DAEMON_LOG_FILE).toBe('1');
    });
  });

  describe('owned daemon shutdown', () => {
    it('uses stdin EOF on Windows and does not signal or taskkill a child that exits cleanly', async () => {
      const child = makeFakeChild();
      const terminateWindowsTree = vi.fn(async () => {});

      await stopOwnedDaemon(child, undefined, {
        platform: 'win32',
        graceMs: 20,
        forceMs: 20,
        terminateWindowsTree,
      });

      expect(child.stdin?.end).toHaveBeenCalledOnce();
      expect(child.kill).not.toHaveBeenCalled();
      expect(terminateWindowsTree).not.toHaveBeenCalled();
    });

    it('falls back to a Windows process-tree kill when stdin EOF is ignored', async () => {
      const child = makeFakeChild();
      const mutable = child as unknown as {
        pid: number;
        signalCode: NodeJS.Signals | null;
        stdin: { end: ReturnType<typeof vi.fn> };
      };
      mutable.pid = 43210;
      mutable.stdin.end.mockImplementation(() => {
        // Deliberately remain alive through the graceful window.
      });
      const terminateWindowsTree = vi.fn(async () => {
        mutable.signalCode = 'SIGKILL';
        queueMicrotask(() => child.emit('exit', null, 'SIGKILL'));
      });

      await stopOwnedDaemon(child, undefined, {
        platform: 'win32',
        graceMs: 5,
        forceMs: 20,
        terminateWindowsTree,
      });

      expect(terminateWindowsTree).toHaveBeenCalledWith(43210);
      expect(child.kill).not.toHaveBeenCalled();
    });

    it('logs the complete POSIX escalation and unconfirmed child state', async () => {
      const child = makeFakeChild();
      const mutable = child as unknown as {
        stdin: { end: ReturnType<typeof vi.fn> };
        kill: ReturnType<typeof vi.fn>;
      };
      mutable.stdin.end.mockImplementation(() => {
        // Keep the fake alive through the graceful deadline.
      });
      mutable.kill.mockImplementation(() => false);
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

      await stopOwnedDaemon(child, logger, {
        platform: 'linux',
        graceMs: 1,
        forceMs: 1,
      });

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('stopping owned daemon platform=linux'),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('did not confirm exit within 1ms after stdin-EOF'),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('sent SIGKILL to owned daemon accepted=false'),
      );
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'did not confirm exit within 1ms after forced stop; pid=9999 killed=false exitCode=null signalCode=null',
        ),
      );
    });
  });

  it('adopts a running daemon when runtime files + pid are live', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      spawnFn,
      readRuntimeFn: async () => sampleRuntime,
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(result.outcome).toBe('adopted');
    expect(result.pid).toBe(sampleRuntime.pid);
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('allows a healthy existing daemon more than one second to respond by default', async () => {
    vi.useFakeTimers();
    try {
      const spawnFn = vi.fn(() => makeFakeChild());
      const clientFactory = () =>
        new GezelClient({
          baseUrl: 'http://127.0.0.1:0',
          token: 'x',
          fetch: (() =>
            new Promise<Response>((resolve) => {
              setTimeout(() => {
                resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
              }, 1500);
            })) as typeof fetch,
        });

      const adoption = discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        timeoutMs: 5000,
        spawnFn,
        readRuntimeFn: async () => sampleRuntime,
        isProcessAliveFn: () => true,
        // Real file I/O would settle after the clock below has already moved.
        readForeignLockHolderFn: async () => null,
        clientFactory,
      });

      await vi.advanceTimersByTimeAsync(1500);
      await expect(adoption).resolves.toMatchObject({
        outcome: 'adopted',
        pid: sampleRuntime.pid,
      });
      expect(spawnFn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('spawns when no runtime files exist, then adopts after health succeeds', async () => {
    const spawnFn = vi.fn<SpawnLike>(() => makeFakeChild());
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      // First read: no runtime yet. Second read: runtime is written.
      return reads === 1 ? null : spawnedRuntime;
    });
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      detached: true,
      pollIntervalMs: 5,
      timeoutMs: 200,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn.mock.calls[0]?.[2].windowsHide).toBe(
      process.platform === 'win32' ? true : undefined,
    );
    expect(result.outcome).toBe('spawned');
    expect(result.pid).toBe(spawnedRuntime.pid);
    // Detached spawns don't return a child handle.
    expect(result.child).toBeUndefined();
  });

  it('can require an already-running daemon without spawning a replacement', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    await expect(
      discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        spawnIfMissing: false,
        spawnFn,
        readRuntimeFn: async () => null,
        isProcessAliveFn: () => false,
        clientFactory: fakeClient,
      }),
    ).rejects.toMatchObject({ name: 'DaemonNotRunningError' });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('refuses to spawn beside a live pid whose daemon fails its health check', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    let reads = 0;
    // A live pid may still own the home even when its listener is wedged.
    // Starting a second process would create concurrent writers.
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      return reads === 1 ? { ...sampleRuntime, pid: 7 } : sampleRuntime;
    });
    let healthCalls = 0;
    const clientFactory = ({ token }: { token: string }) =>
      new GezelClient({
        baseUrl: 'http://127.0.0.1:0',
        token,
        fetch: (async () => {
          healthCalls += 1;
          return new Response('refused', { status: 503 });
        }) as typeof fetch,
      });
    await expect(
      discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        pollIntervalMs: 5,
        timeoutMs: 200,
        spawnFn,
        readRuntimeFn,
        isProcessAliveFn: () => true,
        clientFactory,
      }),
    ).rejects.toThrow(/refusing to spawn another daemon/i);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(healthCalls).toBe(1);
  });

  it('treats a dead pid in runtime files as stale and spawns', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      // First read returns stale runtime (dead pid); later reads return a
      // fresh runtime after spawn.
      return reads === 1 ? { ...sampleRuntime, pid: 9 } : spawnedRuntime;
    });
    const isProcessAliveFn = (pid: number) => pid !== 9;
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      pollIntervalMs: 5,
      timeoutMs: 200,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn,
      clientFactory: fakeClient,
    });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('spawned');
  });

  // A one-shot `docker run … gezel do` on a volume a running container serves
  // read pid 7 from its runtime files, found an unrelated pid 7 of its own
  // alive (often itself), failed health against its own loopback and dumped
  // LiveDaemonUnhealthyError. With that container gone it could never run.
  it.each([false, true])(
    'refuses a home a daemon in another container is serving (forceSpawn=%s)',
    async (forceSpawn) => {
      const spawnFn = vi.fn(() => makeFakeChild());
      await expect(
        discoverOrSpawn({
          daemonEntry: '/fake/gezeld.js',
          forceSpawn,
          spawnFn,
          readRuntimeFn: async () => null,
          readForeignLockHolderFn: async () => ({
            holder: { pid: 7, hostname: '3f2a9c1b' },
            alive: true,
          }),
          isProcessAliveFn: () => true,
          clientFactory: fakeClient,
        }),
      ).rejects.toThrow(DaemonInAnotherNamespaceError);
      expect(spawnFn).not.toHaveBeenCalled();
    },
  );

  it('spawns over what a container that stopped serving left behind', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    let reads = 0;
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      pollIntervalMs: 5,
      timeoutMs: 200,
      spawnFn,
      // readRuntime ignores the leftover files until our child takes the lock.
      readRuntimeFn: async () => (++reads === 1 ? null : spawnedRuntime),
      readForeignLockHolderFn: async () => ({
        holder: { pid: 7, hostname: '3f2a9c1b' },
        alive: false,
      }),
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('spawned');
  });

  it('adopted result never carries a child handle', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      detached: false,
      spawnFn,
      readRuntimeFn: async () => sampleRuntime,
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(result.outcome).toBe('adopted');
    expect(result.child).toBeUndefined();
  });

  it('returns child handle when attached and we actually spawned', async () => {
    const fakeChild = makeFakeChild();
    const spawnFn = vi.fn(() => fakeChild);
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      return reads === 1 ? null : spawnedRuntime;
    });
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      detached: false,
      pollIntervalMs: 5,
      timeoutMs: 200,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(result.outcome).toBe('spawned');
    expect(result.child).toBe(fakeChild);
  });

  it('forceSpawn skips adoption but still polls for the fresh daemon', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    // The first poll still sees the old daemon's live runtime. WITHOUT
    // forceSpawn it would be adopted; WITH it we must spawn anew and then
    // detect the fresh daemon via the poll (the poll uses the same
    // readRuntimeFn, which is exactly why a null override would have blinded
    // it and timed out).
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      return reads === 1 ? sampleRuntime : spawnedRuntime;
    });
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      forceSpawn: true,
      pollIntervalMs: 5,
      timeoutMs: 200,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe('spawned');
    expect(result.pid).toBe(spawnedRuntime.pid);
  });

  // Regression: an autostart daemon relaunched by launchd's KeepAlive won the
  // single-instance lock, our child exited 1, and the poll accepted the
  // winner's runtime — so the app reported a version from August while
  // believing it had spawned the one it shipped.
  it('never hands back a daemon that won the home from its own child', async () => {
    const child = makeFakeChild();
    const spawnFn = vi.fn(() => child);
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      if (reads === 2) {
        child.emit('exit', 1, null);
      }
      return reads === 1 ? null : sampleRuntime;
    });
    const clientFactory = vi.fn(fakeClient);
    const error = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      detached: false,
      pollIntervalMs: 5,
      timeoutMs: 500,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(DaemonExitedDuringStartupError);
    expect(error).toMatchObject({ exitCode: 1, holderPid: sampleRuntime.pid });
    expect(String(error)).toMatch(/another daemon \(pid 1234\) already owns this home/);
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it('keeps waiting for its own child while another runtime is still published', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    let reads = 0;
    const readRuntimeFn = vi.fn(async () => {
      reads += 1;
      return reads <= 3 ? sampleRuntime : spawnedRuntime;
    });
    const clientFactory = vi.fn(fakeClient);
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      forceSpawn: true,
      pollIntervalMs: 5,
      timeoutMs: 500,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory,
    });
    expect(result.pid).toBe(spawnedRuntime.pid);
    expect(clientFactory).toHaveBeenCalledTimes(1);
    expect(clientFactory).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: spawnedRuntime.baseUrl }),
    );
  });

  it('reports a child that dies during startup without waiting out the deadline', async () => {
    const child = makeFakeChild();
    const spawnFn = vi.fn(() => {
      setTimeout(() => child.emit('exit', 1, null), 0);
      return child;
    });
    const startedAt = Date.now();
    const error = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      detached: false,
      pollIntervalMs: 5,
      timeoutMs: 5_000,
      spawnFn,
      readRuntimeFn: async () => null,
      isProcessAliveFn: () => false,
      clientFactory: fakeClient,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(DaemonExitedDuringStartupError);
    expect(error).toMatchObject({ exitCode: 1, holderPid: null });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
  });

  it("forceSpawn never mistakes another daemon's runtime files for its own", async () => {
    // One daemon is already running for this home. The forced spawn loses
    // the home lock and exits; it must not report the old daemon as started.
    const child = makeFakeChild();
    const spawnFn = vi.fn(() => {
      setTimeout(() => child.emit('exit', 1, null), 10);
      return child;
    });
    await expect(
      discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        forceSpawn: true,
        pollIntervalMs: 2,
        timeoutMs: 2_000,
        spawnFn,
        readRuntimeFn: async () => sampleRuntime,
        isProcessAliveFn: () => true,
        clientFactory: fakeClient,
      }),
    ).rejects.toThrow(SpawnedDaemonExitedError);
  });

  it('an unforced spawn reports the daemon that won a concurrent start for the caller to check', async () => {
    const child = makeFakeChild();
    let reads = 0;
    const error = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      pollIntervalMs: 2,
      timeoutMs: 200,
      spawnFn: vi.fn(() => {
        setTimeout(() => child.emit('exit', 1, null), 10);
        return child;
      }),
      readRuntimeFn: async () => (reads++ === 0 ? null : sampleRuntime),
      isProcessAliveFn: () => true,
      clientFactory: fakeClient,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(DaemonExitedDuringStartupError);
    expect(error).toMatchObject({ code: 1, exitCode: 1, holderPid: sampleRuntime.pid });
  });

  it('times out when the daemon never writes its runtime files', async () => {
    const child = makeFakeChild();
    const spawnFn = vi.fn(() => child);
    await expect(
      discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        detached: false,
        pollIntervalMs: 5,
        timeoutMs: 30,
        spawnFn,
        readRuntimeFn: async () => null,
        isProcessAliveFn: () => false,
        clientFactory: fakeClient,
      }),
    ).rejects.toThrow(/Timed out/);
    expect(child.stdin?.end).toHaveBeenCalledOnce();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('keeps polling through a transient health failure', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    let reads = 0;
    const readRuntimeFn = async () => {
      reads += 1;
      return reads >= 2 ? spawnedRuntime : null;
    };
    let healthCalls = 0;
    const clientFactory = () =>
      new GezelClient({
        baseUrl: 'http://127.0.0.1:0',
        token: 'x',
        fetch: (async () => {
          healthCalls += 1;
          if (healthCalls === 1) {
            // Simulate "server bound port but not yet ready": health errors.
            return new Response('server starting', { status: 503 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as typeof fetch,
      });
    const result = await discoverOrSpawn({
      daemonEntry: '/fake/gezeld.js',
      pollIntervalMs: 5,
      timeoutMs: 300,
      spawnFn,
      readRuntimeFn,
      isProcessAliveFn: () => true,
      clientFactory,
    });
    expect(result.outcome).toBe('spawned');
    expect(healthCalls).toBeGreaterThanOrEqual(2);
  });

  it('enforces the wall-clock deadline when health never settles or observes abort', async () => {
    const spawnFn = vi.fn(() => makeFakeChild());
    const neverSettles = new Promise<Response>(() => {});
    const clientFactory = () =>
      new GezelClient({
        baseUrl: 'http://127.0.0.1:0',
        token: 'x',
        // Deliberately ignore RequestInit.signal. The discovery deadline must
        // remain real even for a broken/custom fetch implementation.
        fetch: (() => neverSettles) as typeof fetch,
      });

    const startedAt = Date.now();
    await expect(
      discoverOrSpawn({
        daemonEntry: '/fake/gezeld.js',
        forceSpawn: true,
        pollIntervalMs: 2,
        timeoutMs: 40,
        healthTimeoutMs: 8,
        spawnFn,
        readRuntimeFn: async () => spawnedRuntime,
        isProcessAliveFn: () => true,
        clientFactory,
      }),
    ).rejects.toThrow(/Timed out after 40ms waiting for gezeld to start.*Check .*logs/);

    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});

describe('startup failures in plain words', () => {
  it('names a taken port by its number', () => {
    expect(
      describeStartupFailure('Error: listen EADDRINUSE: address already in use 127.0.0.1:6228'),
    ).toBe('port 6228 is already in use by another program');
    expect(
      describeStartupFailure('Error: listen EADDRINUSE: address already in use [::1]:6230'),
    ).toBe('port 6230 is already in use by another program');
    expect(describeStartupFailure('TypeError: something else broke')).toBe('something else broke');
  });

  it("reads the cause from the home's own log, and only from a log written since the spawn", async () => {
    const home = await mkdtemp(join(tmpdir(), 'gezel-startup-log-'));
    try {
      const logs = join(home, 'logs');
      await mkdir(logs, { recursive: true });
      const log = join(logs, 'service-2026-12-14.log');
      await writeFile(
        log,
        [
          '2026-12-14T02:06:11.767Z INFO  [service] [duckdb] no query engine resolved',
          'gezeld startup: Error: listen EADDRINUSE: address already in use 127.0.0.1:6228',
          '    at Http2SecureServer.setupListenHandle [as _listen2] (node:net:2390:16)',
          '',
        ].join('\n'),
      );
      expect(await readStartupFailure(logs, Date.now() - 60_000)).toBe(
        'port 6228 is already in use by another program',
      );
      const old = new Date(Date.now() - 3_600_000);
      await utimes(log, old, old);
      expect(await readStartupFailure(logs, Date.now() - 60_000)).toBeUndefined();
      expect(await readStartupFailure(join(home, 'missing'), 0)).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('says why a daemon that never answered was stuck, from its own log', async () => {
    const home = await mkdtemp(join(tmpdir(), 'gezel-startup-stall-'));
    try {
      const logs = join(home, 'logs');
      await mkdir(logs, { recursive: true });
      const log = join(logs, 'service-2026-12-18.log');
      await writeFile(
        log,
        [
          '2026-12-18T16:15:23.788Z INFO  [service] [secrets] backend=keyring',
          `2026-12-18T16:15:23.789Z INFO  [service] [identity] ${KEYCHAIN_READ_MARKER}`,
          '',
        ].join('\n'),
      );
      expect(await readStartupStall(logs, Date.now() - 60_000)).toMatch(
        /OS keychain, which may be waiting for you to allow it in a dialog/,
      );
      await writeFile(
        log,
        '2026-12-18T16:15:23.788Z INFO  [service] [secrets] backend=keyring\n',
      );
      expect(await readStartupStall(logs, Date.now() - 60_000)).toBe(
        'its log ends with "[service] [secrets] backend=keyring"',
      );
      const old = new Date(Date.now() - 3_600_000);
      await utimes(log, old, old);
      expect(await readStartupStall(logs, Date.now() - 60_000)).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('says what failed and where the log is, without a home it does not know', () => {
    const named = new DaemonExitedDuringStartupError(1, null, null, {
      logsDir: '/homes/cli/logs',
      cause: 'port 6228 is already in use by another program',
    });
    expect(named.message).toBe(
      'The Gezel service could not start: port 6228 is already in use by another program. Its log is in /homes/cli/logs',
    );
    expect(named.startupFailure).toBe('port 6228 is already in use by another program');
    expect(new DaemonExitedDuringStartupError(1, null, null, { logsDir: '/h/logs' }).message).toBe(
      'gezeld exited during startup (exit code 1). Its log is in /h/logs',
    );
  });
});
