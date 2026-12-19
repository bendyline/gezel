import { describe, expect, it, vi } from 'vitest';
import { createDesktopEmbedding } from './desktop-embedding.js';
import { connectOrHost } from './gezel.js';
vi.mock('./gezel.js', () => ({ connectOrHost: vi.fn() }));
describe('desktop embedding policy', () => {
  it('requests only inference, keeps initial connection silent, prompts only on reconnect', async () => {
    const close = vi.fn(async () => {});
    vi.mocked(connectOrHost).mockResolvedValue({
      hosting: false,
      openai: { models: async () => ({ object: 'list', data: [] }) },
      close,
    } as never);
    const onVerificationCode = vi.fn();
    const host = createDesktopEmbedding({
      appId: 'fixture',
      appName: 'Fixture',
      host: {},
      onVerificationCode,
    });
    await host.setEnabled(true);
    await host.models.list();
    expect(connectOrHost).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scopes: ['openai'],
        requireVerificationCode: true,
        host: expect.objectContaining({
          mode: 'in-process',
          inferenceOnly: true,
          systemBootstrap: false,
        }),
      }),
    );
    expect(vi.mocked(connectOrHost).mock.calls.at(-1)?.[0]).not.toHaveProperty(
      'onVerificationCode',
    );
    await host.reconnect();
    expect(vi.mocked(connectOrHost).mock.calls.at(-1)?.[0].onVerificationCode).toBe(
      onVerificationCode,
    );
    await host.close();
    expect(close).toHaveBeenCalledTimes(2);
  });
});

it('opts into catalog authority without product access and keeps explicit downloads separate from engine preparation', async () => {
  const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
  const ensureModel = vi.fn(async () => ({}));
  const installed = {
    id: 'llama-cpp:writer',
    object: 'model',
    created: 0,
    owned_by: 'llama-cpp',
    availability: 'available',
  };
  const knowledge = { retrieve: vi.fn(), state: vi.fn(), update: vi.fn() };
  vi.mocked(connectOrHost).mockResolvedValue({
    hosting: true,
    openai: {
      models: async () => ({
        data: [installed, { ...installed, id: 'mlx:writer', owned_by: 'mlx' }],
      }),
      knowledge,
    },
    ensureModel,
    close: vi.fn(),
  } as never);
  const connection = await connectDesktopEmbedding(
    {
      appId: 'editor',
      appName: 'Editor',
      knowledge: true,
      host: { distributionProfile: 'store', nativeBinDir: '/bundled' },
    },
    { interactive: false },
  );
  expect(vi.mocked(connectOrHost).mock.calls.at(-1)?.[0].scopes).toEqual(['openai', 'knowledge']);
  expect(connection.knowledge).toBe(knowledge);
  expect((await connection.models.list()).map((entry) => entry.id)).toEqual(['llama-cpp:writer']);
  await connection.models.prepare(installed.id);
  expect(ensureModel).toHaveBeenCalledWith(
    expect.objectContaining({
      engine: 'llama-cpp',
      model: 'writer',
      allowWeightDownload: false,
      pinAsDefault: false,
    }),
  );
  await connection.close();
});

it('never permits disallowed hosted engines', async () => {
  const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
  const ensureModel = vi.fn(async () => ({}));
  const entry = {
    id: 'ds4:writer',
    object: 'model',
    created: 0,
    owned_by: 'ds4',
    availability: 'download-required',
  };
  vi.mocked(connectOrHost).mockResolvedValue({
    hosting: true,
    openai: { models: async () => ({ data: [entry] }) },
    ensureModel,
    close: vi.fn(),
  } as never);
  const connection = await connectDesktopEmbedding(
    { appId: 'editor', appName: 'Editor', hostedEngines: ['llama-cpp'], host: {} },
    { interactive: false },
  );
  await expect(connection.models.prepare(entry.id, { allowDownload: true })).rejects.toMatchObject({
    code: 'model_unavailable',
  });
  expect(ensureModel).not.toHaveBeenCalled();
  await connection.close();
});

it('revokes only a standalone grant and forgets the token even when revocation fails', async () => {
  const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
  const revoke = vi.fn(async () => {
    throw new Error('offline');
  });
  const forget = vi.fn();
  const close = vi.fn();
  vi.mocked(connectOrHost).mockResolvedValue({
    hosting: false,
    openai: { models: vi.fn(), revokeMyToken: revoke },
    close,
  } as never);
  const connection = await connectDesktopEmbedding(
    { appId: 'editor', appName: 'Editor', tokenStorage: { save: vi.fn(), delete: forget } },
    { interactive: false },
  );
  await expect(connection.revoke()).rejects.toThrow('offline');
  expect(forget).toHaveBeenCalledWith('editor');
  await connection.close();
  await connection.close();
  expect(close).toHaveBeenCalledOnce();
});

it('does not grant a weight download during ordinary preparation, and aborts explicit downloads', async () => {
  const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
  const controller = new AbortController();
  const ensureModel = vi.fn(async (options) => {
    expect(options.allowWeightDownload).toBe(true);
    expect(options.signal.aborted).toBe(false);
    controller.abort();
    options.signal.throwIfAborted();
  });
  const entry = {
    id: 'llama-cpp:writer',
    object: 'model',
    created: 0,
    owned_by: 'llama-cpp',
    availability: 'download-required',
  };
  vi.mocked(connectOrHost).mockResolvedValue({
    hosting: true,
    openai: { models: async () => ({ data: [entry] }) },
    ensureModel,
    close: vi.fn(),
  } as never);
  const connection = await connectDesktopEmbedding(
    { appId: 'editor', appName: 'Editor', host: {} },
    { interactive: false },
  );
  await expect(connection.models.prepare(entry.id)).rejects.toMatchObject({
    code: 'model_download_required',
  });
  expect(ensureModel).not.toHaveBeenCalled();
  await expect(
    connection.models.prepare(entry.id, { allowDownload: true, signal: controller.signal }),
  ).rejects.toMatchObject({ code: 'aborted' });
  expect(ensureModel).toHaveBeenCalledOnce();
  await connection.close();
});

describe('managing the models of a hosted Gezel', () => {
  const build = (engine: string, usable = true) => ({
    id: `${engine}:writer`,
    engine,
    usable,
    quantization: `${engine}-bits`,
    download_bytes: engine.length,
  });
  const entry = {
    id: 'mlx:writer',
    object: 'model',
    created: 0,
    owned_by: 'mlx',
    engine: 'mlx',
    availability: 'download-required',
    download_bytes: 3,
    docbench: { score: 90, band: 1, version: '1' },
    builds: [build('mlx'), build('llama-cpp')],
  };
  async function hosted(data: object[], options = {}, openai = {}) {
    const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
    vi.mocked(connectOrHost).mockResolvedValue({
      hosting: true,
      openai: { models: async () => ({ data }), ...openai },
      close: vi.fn(),
    } as never);
    return connectDesktopEmbedding(
      { appId: 'editor', appName: 'Editor', host: {}, ...options },
      { interactive: false },
    );
  }

  it('offers its own build where Gezel suggests one for an engine the app does not carry', async () => {
    const connection = await hosted([entry], { hostedEngines: ['llama-cpp'] });
    const [model, ...others] = await connection.models.list();
    expect(others).toEqual([]);
    expect(model).toMatchObject({
      id: 'llama-cpp:writer',
      engine: 'llama-cpp',
      quantization: 'llama-cpp-bits',
      download_bytes: 9,
      builds: [build('llama-cpp')],
    });
    // Measured on the other engine.
    expect(model).not.toHaveProperty('docbench');
    await connection.close();
  });

  it('keeps the suggestion and every build where the app carries all engines', async () => {
    const connection = await hosted([entry]);
    expect(await connection.models.list()).toMatchObject([
      { id: 'mlx:writer', builds: [{ engine: 'mlx' }, { engine: 'llama-cpp' }] },
    ]);
    await connection.close();
  });

  it('does not offer a build that cannot run or is already listed', async () => {
    const options = { hostedEngines: ['llama-cpp'] as const };
    const unusable = { ...entry, builds: [build('mlx'), build('llama-cpp', false)] };
    const first = await hosted([unusable], options);
    expect(await first.models.list()).toEqual([]);
    await first.close();
    const installed = { ...entry, id: 'llama-cpp:writer', availability: 'available' };
    const second = await hosted([entry, installed], options);
    expect((await second.models.list()).map(({ id }) => id)).toEqual(['llama-cpp:writer']);
    await second.close();
  });

  it('stops a download by its job, and removes a model', async () => {
    const cancelEnsureModel = vi.fn(async () => true);
    const removeModel = vi.fn(async () => {});
    const download = { state: 'downloading', bytes_written: 1, job_id: 'job' };
    const running = { ...entry, availability: 'downloading', download };
    const connection = await hosted([running], {}, { cancelEnsureModel, removeModel });
    expect(await connection.models.cancelDownload?.('mlx:writer')).toBe(true);
    expect(cancelEnsureModel).toHaveBeenCalledWith('job', expect.anything());
    expect(await connection.models.cancelDownload?.('mlx:other')).toBe(false);
    await connection.models.remove?.('mlx:writer');
    expect(removeModel).toHaveBeenCalledWith('mlx:writer', expect.anything());
    await connection.close();
  });

  it('offers command lines only where the app asked for them', async () => {
    const cli = { ...entry, id: 'codex-cli:gpt-x', owned_by: 'codex-cli', source: 'cli' };
    const openai = {
      commandLines: vi.fn(async () => []),
      addCommandLineModel: vi.fn(async () => cli.id),
    };
    const plain = await hosted([], {}, openai);
    expect(plain.models).not.toHaveProperty('commandLines');
    await plain.close();

    const host = { commandLines: true };
    const available = { ...cli, availability: 'available', builds: undefined };
    const connection = await hosted([available], { host }, openai);
    expect(vi.mocked(connectOrHost).mock.calls.at(-1)?.[0].host).toMatchObject(host);
    expect(await connection.models.commandLines?.look()).toEqual([]);
    expect(await connection.models.commandLines?.add('codex-cli', 'gpt-x')).toBe(cli.id);
    expect((await connection.models.list()).map(({ id }) => id)).toEqual([cli.id]);
    // Nothing is fetched or loaded for it.
    expect(await connection.models.prepare(cli.id)).toMatchObject({ id: cli.id });
    await connection.close();
  });

  it("never manages the models of the person's own Gezel", async () => {
    const { connectDesktopEmbedding } = await import('./desktop-embedding.js');
    vi.mocked(connectOrHost).mockResolvedValue({
      hosting: false,
      openai: { models: async () => ({ data: [entry] }) },
      close: vi.fn(),
    } as never);
    const { models, close } = await connectDesktopEmbedding(
      { appId: 'editor', appName: 'Editor' },
      { interactive: false },
    );
    expect(models.remove).toBeUndefined();
    expect(models.cancelDownload).toBeUndefined();
    await close();
  });
});
