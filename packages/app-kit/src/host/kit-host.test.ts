import { describe, expect, it, vi } from 'vitest';
import type { AiPreferences, AiProgress, AiStatus } from '../port/types.js';
import {
  type KitConnectOptions,
  type KitConnection,
  type KitConnector,
  type KitDetection,
  type KitHostOptions,
  type KitModelProgress,
  createKitHost,
} from './kit-host.js';
import type { KitModelEntry } from './models.js';

const READY_ENTRIES: KitModelEntry[] = [
  { id: 'gezel:writer', owned_by: 'gezel', name: 'Writer', is_fallback: true },
  { id: 'llama-cpp:qwen3-4b', owned_by: 'llama-cpp', locality: 'on-device' },
];

const sdkError = (code: string) => Object.assign(new Error(`provider said ${code}`), { code });

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeConnection implements KitConnection {
  closed = false;
  revoked = false;
  readonly prepares: Array<{ id: string; allowDownload: boolean }> = [];
  prepareImpl:
    | ((
        id: string,
        options: { signal?: AbortSignal; onProgress?(p: KitModelProgress): void },
      ) => Promise<void>)
    | null = null;
  listImpl: (() => Promise<KitModelEntry[]>) | null = null;
  readonly models = {
    list: async () => (this.listImpl ? this.listImpl() : this.entries),
    prepare: async (
      id: string,
      options: {
        allowDownload?: boolean;
        signal?: AbortSignal;
        onProgress?(progress: KitModelProgress): void;
      } = {},
    ) => {
      this.prepares.push({ id, allowDownload: options.allowDownload === true });
      await this.prepareImpl?.(id, options);
    },
  };

  constructor(
    readonly mode: 'installed' | 'hosted',
    public entries: KitModelEntry[] = READY_ENTRIES,
  ) {}

  async revoke() {
    this.revoked = true;
  }

  async close() {
    this.closed = true;
  }
}

class FakeConnector implements KitConnector<FakeConnection> {
  readonly providerName = 'Gezel';
  detection: KitDetection = { installed: true, running: true, version: '1.26', canHost: true };
  readonly attempts: KitConnectOptions[] = [];
  readonly connections: FakeConnection[] = [];
  detects = 0;
  forgets = 0;
  /** By default an interactive attempt shows a code and connects the person's Gezel; a silent one hosts. */
  connectImpl: (options: KitConnectOptions) => Promise<FakeConnection> = async (options) => {
    if (options.interactive) {
      options.onVerificationCode?.('WXYZ-1234');
      return new FakeConnection('installed');
    }
    return new FakeConnection('hosted');
  };

  async detect() {
    this.detects += 1;
    return this.detection;
  }

  async connect(options: KitConnectOptions) {
    this.attempts.push(options);
    const connection = await this.connectImpl(options);
    this.connections.push(connection);
    return connection;
  }

  async forget() {
    this.forgets += 1;
  }
}

class MemoryPreferences {
  writes: AiPreferences[] = [];
  constructor(public value: AiPreferences = { enabled: false, model: null }) {}
  async read() {
    return this.value;
  }
  async write(preferences: AiPreferences) {
    this.writes.push(preferences);
    this.value = preferences;
  }
}

function setup(
  preferences: AiPreferences = { enabled: false, model: null },
  options: Partial<KitHostOptions<FakeConnection>> = {},
) {
  const connector = new FakeConnector();
  const store = new MemoryPreferences(preferences);
  const host = createKitHost({ connector, preferences: store, ...options });
  const statuses: AiStatus[] = [];
  host.onStatus((status) => statuses.push(status));
  return { connector, store, host, statuses };
}

describe('kit host: opt-out starts nothing', () => {
  it('neither detects nor connects at startup while AI is off', async () => {
    const { connector, host } = setup();
    await host.start();
    await settle();
    expect(connector.attempts).toHaveLength(0);
    expect(connector.detects).toBe(0);
    expect(await host.status()).toEqual({ kind: 'unavailable', reason: 'opt-out' });
  });

  it('answers whether the person’s Gezel is installed without connecting', async () => {
    const { connector, host } = setup();
    expect(await host.providerInstalled()).toBe(true);
    expect(connector.attempts).toHaveLength(0);
  });

  it('refuses to connect while AI is off', async () => {
    const { connector, host } = setup();
    const result = await host.connect();
    expect(result.ok).toBe(false);
    expect(connector.attempts).toHaveLength(0);
  });

  it('turning AI off closes the connection, keeps the grant, and reports opt-out', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    await host.start();
    await settle();
    await host.setPreferences({ enabled: false });
    const connection = connector.connections[0];
    expect(connection?.closed).toBe(true);
    expect(connection?.revoked).toBe(false);
    expect(connector.forgets).toBe(0);
    expect(await host.status()).toEqual({ kind: 'unavailable', reason: 'opt-out' });
    expect(host.currentConnection()).toBeNull();
  });
});

describe('kit host: only a gesture can prompt', () => {
  it('reconnects silently at startup, never offering a code handler', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    await host.start();
    await settle();
    expect(connector.attempts).toHaveLength(1);
    expect(connector.attempts[0]?.interactive).toBe(false);
    expect(connector.attempts[0]?.onVerificationCode).toBeUndefined();
    const status = await host.status();
    expect(status).toMatchObject({ kind: 'ready', provider: { mode: 'hosted', name: 'Gezel' } });
  });

  it('turning AI on reconnects silently', async () => {
    const { connector, host } = setup();
    await host.setPreferences({ enabled: true });
    await settle();
    expect(connector.attempts.map((attempt) => attempt.interactive)).toEqual([false]);
  });

  it('shows the verification code while approval is pending, then becomes ready', async () => {
    const { connector, host, statuses } = setup({ enabled: true, model: null });
    await host.start();
    await settle();
    const result = await host.connect();
    expect(result.ok).toBe(true);
    expect(connector.attempts.map((attempt) => attempt.interactive)).toEqual([false, true]);
    expect(statuses).toContainEqual({
      kind: 'connecting',
      step: 'awaiting-approval',
      verificationCode: 'WXYZ-1234',
      progress: null,
    });
    expect(await host.status()).toMatchObject({ kind: 'ready', provider: { mode: 'installed' } });
    // The hosted connection it replaced was closed, not revoked.
    expect(connector.connections[0]?.closed).toBe(true);
  });

  it('lets a silent reconnect that reached the person’s Gezel stand, instead of prompting', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async () => new FakeConnection('installed');
    void host.start();
    const result = await host.connect();
    expect(result.ok).toBe(true);
    expect(connector.attempts.map((attempt) => attempt.interactive)).toEqual([false]);
  });

  it('reports a declined connection as a retryable error', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async (options) => {
      if (options.interactive) throw sdkError('user_denied');
      return new FakeConnection('hosted');
    };
    await host.start();
    await settle();
    const result = await host.connect();
    expect(result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    expect(await host.status()).toMatchObject({ kind: 'error', retryable: true });
  });

  it('disconnect revokes the person’s Gezel and falls back to hosting', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async (options) =>
      new FakeConnection(options.interactive ? 'installed' : 'hosted');
    await host.start();
    await settle();
    await host.connect();
    await host.disconnect();
    await settle();
    expect(connector.connections[1]?.revoked).toBe(true);
    expect(await host.status()).toMatchObject({ kind: 'ready', provider: { mode: 'hosted' } });
    expect(connector.attempts.at(-1)?.interactive).toBe(false);
  });

  it('reconnects silently when the provider vanishes', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    await host.start();
    await settle();
    const first = connector.connections[0];
    if (!first) throw new Error('no connection');
    first.listImpl = async () => {
      throw sdkError('daemon_not_running');
    };
    const result = await host.models();
    expect(result).toMatchObject({ ok: false, error: { code: 'provider-unavailable' } });
    await settle();
    expect(first.closed).toBe(true);
    expect(connector.attempts.map((attempt) => attempt.interactive)).toEqual([false, false]);
    expect(await host.status()).toMatchObject({ kind: 'ready' });
  });
});

describe('kit host: detection and hosting', () => {
  it('hosts when no Gezel is installed, as long as it can', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.detection = { installed: false, running: false, version: null, canHost: true };
    await host.start();
    await settle();
    expect(await host.status()).toMatchObject({ kind: 'ready', provider: { mode: 'hosted' } });
  });

  it('reports a missing provider when it cannot host', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.detection = { installed: false, running: false, version: null, canHost: false };
    await host.start();
    await settle();
    expect(connector.attempts).toHaveLength(0);
    expect(await host.status()).toEqual({ kind: 'unavailable', reason: 'not-installed' });
  });

  it('explains why the hosted provider cannot run here', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.detection = {
      installed: false,
      running: false,
      version: null,
      canHost: false,
      hostUnavailableReason: 'This Mac needs macOS 15 to run AI on the device.',
    };
    await host.start();
    await settle();
    expect(await host.status()).toEqual({
      kind: 'error',
      error: {
        code: 'runtime-missing',
        message: 'This Mac needs macOS 15 to run AI on the device.',
      },
      retryable: false,
    });
  });

  it('works without a detect step, as on a phone', async () => {
    const connector: KitConnector = { connect: async () => new FakeConnection('hosted') };
    const host = createKitHost({
      connector,
      preferences: new MemoryPreferences({ enabled: true, model: null }),
    });
    expect(await host.providerInstalled()).toBe(false);
    await host.start();
    await settle();
    expect(await host.status()).toMatchObject({ kind: 'ready', provider: { mode: 'hosted' } });
  });

  it('shows engine progress while the selected model is prepared, without downloading', async () => {
    const { connector, host, statuses } = setup({ enabled: true, model: 'llama-cpp:qwen3-4b' });
    connector.connectImpl = async () => {
      const connection = new FakeConnection('hosted');
      connection.prepareImpl = async (_id, options) => {
        options.onProgress?.({
          phase: 'engine',
          message: 'Getting the engine',
          bytesWritten: 1,
          totalBytes: 4,
        });
      };
      return connection;
    };
    await host.start();
    await settle();
    expect(connector.connections[0]?.prepares).toEqual([
      { id: 'llama-cpp:qwen3-4b', allowDownload: false },
    ]);
    expect(statuses).toContainEqual({
      kind: 'connecting',
      step: 'preparing-model',
      verificationCode: null,
      progress: { phase: 'engine', message: 'Getting the engine', percent: 25 },
    });
    expect(await host.status()).toMatchObject({
      kind: 'ready',
      model: { id: 'llama-cpp:qwen3-4b' },
    });
  });

  it('leaves no connection open when preparation fails', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async () => {
      const connection = new FakeConnection('hosted');
      connection.prepareImpl = async () => {
        throw sdkError('engine_launch_failed');
      };
      return connection;
    };
    await host.start();
    await settle();
    expect(connector.connections[0]?.closed).toBe(true);
    expect(await host.status()).toMatchObject({
      kind: 'error',
      error: { code: 'runtime-missing' },
    });
  });

  it('becomes ready with no model when the person can download one', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async () => new FakeConnection('hosted', []);
    await host.start();
    await settle();
    expect(await host.status()).toMatchObject({ kind: 'ready', model: null });
  });

  it('refuses a hosted provider with no model when the app downloads none', async () => {
    const { connector, host } = setup({ enabled: true, model: null }, { modelDownloads: false });
    connector.connectImpl = async () => new FakeConnection('hosted', []);
    await host.start();
    await settle();
    expect(connector.connections[0]?.closed).toBe(true);
    expect(await host.status()).toMatchObject({
      kind: 'error',
      error: { code: 'model-unavailable' },
    });
  });
});

describe('kit host: preferences and models', () => {
  it('applies concurrent patches in order', async () => {
    const { host, store } = setup();
    await Promise.all([
      host.setPreferences({ model: 'a' }),
      host.setPreferences({ model: 'b' }),
      host.setPreferences({ model: 'c' }),
    ]);
    expect(store.writes.map((written) => written.model)).toEqual(['a', 'b', 'c']);
  });

  it('keeps app-specific preferences through a patch', async () => {
    const { host } = setup({
      enabled: false,
      model: null,
      reviewMode: 'explicit',
    } as AiPreferences);
    const next = await host.setPreferences({ model: 'x' });
    expect(next).toEqual({ enabled: false, model: 'x', reviewMode: 'explicit' });
  });

  describe('when what it stored would not open', () => {
    const saved = { enabled: true, model: 'x', reviewMode: 'explicit' } as AiPreferences;
    const locked = () => Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });

    it('refuses a change rather than writing the defaults over it', async () => {
      const { host, store } = setup(saved);
      const read = vi.spyOn(store, 'read').mockRejectedValue(locked());
      expect(await host.getPreferences()).toEqual({ enabled: false, model: null });
      await expect(host.setPreferences({ model: 'y' })).rejects.toThrow('EBUSY');
      expect(store.writes).toEqual([]);

      read.mockRestore();
      expect(await host.setPreferences({ model: 'y' })).toEqual({ ...saved, model: 'y' });
    });

    it('reads again at the next use, so one failure at the start does not last', async () => {
      const { host, store } = setup(saved);
      vi.spyOn(store, 'read').mockRejectedValueOnce(locked());
      await host.start();
      expect(await host.getPreferences()).toEqual(saved);
      expect(await host.setPreferences({ model: 'y' })).toEqual({ ...saved, model: 'y' });
    });

    it('takes any other failure for a store that has nothing yet', async () => {
      const { host, store } = setup();
      vi.spyOn(store, 'read').mockRejectedValue(new Error('no preferences saved'));
      expect(await host.setPreferences({ enabled: true })).toEqual({ enabled: true, model: null });
      expect(store.writes).toHaveLength(1);
    });
  });

  it('follows the model preference, falling back to the default when it is gone', async () => {
    const { host } = setup({ enabled: true, model: 'llama-cpp:qwen3-4b' });
    await host.start();
    await settle();
    expect(await host.status()).toMatchObject({ model: { id: 'llama-cpp:qwen3-4b' } });
    await host.setPreferences({ model: 'gone:model' });
    expect(await host.status()).toMatchObject({ model: { id: 'gezel:writer' } });
  });

  it('lists downloadable models apart from installed ones', async () => {
    const { connector, host } = setup({ enabled: true, model: null });
    connector.connectImpl = async () =>
      new FakeConnection('hosted', [
        ...READY_ENTRIES,
        { id: 'llama-cpp:gemma', availability: 'download-required', download_bytes: 5_000_000_000 },
      ]);
    await host.start();
    await settle();
    const installed = await host.models();
    const available = await host.availableModels();
    expect(installed.ok && installed.value.map((model) => model.id)).toEqual([
      'gezel:writer',
      'llama-cpp:qwen3-4b',
    ]);
    expect(available.ok && available.value.map((model) => model.id)).toEqual(['llama-cpp:gemma']);
  });
});

describe('kit host: model installs end exactly once', () => {
  async function readyHost() {
    const context = setup({ enabled: true, model: null });
    context.connector.connectImpl = async () =>
      new FakeConnection('hosted', [
        ...READY_ENTRIES,
        { id: 'llama-cpp:gemma', availability: 'download-required' },
      ]);
    await context.host.start();
    await settle();
    const connection = context.connector.connections[0];
    if (!connection) throw new Error('no connection');
    return { ...context, connection };
  }

  it('reports progress, then the installed model', async () => {
    const { host, connection } = await readyHost();
    connection.prepareImpl = async (id, options) => {
      options.onProgress?.({ phase: 'downloading', message: 'Downloading', percent: 60 });
      connection.entries = connection.entries.map((entry) =>
        entry.id === id ? { id, owned_by: 'llama-cpp', locality: 'on-device' } : entry,
      );
    };
    const progress: AiProgress[] = [];
    const result = await host.installModel('llama-cpp:gemma', (event) => progress.push(event)).done;
    expect(result).toMatchObject({ ok: true, value: { id: 'llama-cpp:gemma', local: true } });
    expect(progress).toEqual([
      { phase: 'downloading', message: 'Downloading', percent: 60 },
      { phase: 'ready', message: 'Model is ready.', percent: 100 },
    ]);
    expect(connection.prepares.at(-1)).toEqual({ id: 'llama-cpp:gemma', allowDownload: true });
  });

  it('ends a cancelled install once, as cancelled', async () => {
    const { host, connection } = await readyHost();
    connection.prepareImpl = (_id, options) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      });
    const handle = host.installModel('llama-cpp:gemma');
    await settle();
    handle.cancel();
    handle.cancel();
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });

  it('reports a finished download whose model is still not ready', async () => {
    const { host } = await readyHost();
    const result = await host.installModel('llama-cpp:gemma').done;
    expect(result).toMatchObject({ ok: false, error: { code: 'model-download-failed' } });
  });

  it('refuses a third download while two run', async () => {
    const { host, connection } = await readyHost();
    connection.prepareImpl = () => new Promise(() => undefined);
    host.installModel('a');
    host.installModel('b');
    expect(await host.installModel('c').done).toMatchObject({
      ok: false,
      error: { code: 'budget-exceeded' },
    });
  });

  it('cancels a running install when AI is switched off', async () => {
    const { host, connection } = await readyHost();
    connection.prepareImpl = (_id, options) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      });
    const handle = host.installModel('llama-cpp:gemma');
    await settle();
    await host.setPreferences({ enabled: false });
    expect(await handle.done).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });
});
