import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RUN_SERVER_KEY_ENV,
  type RunServerClient,
  RunTrajectoryWriter,
  ensureRunServerModel,
  planRunModel,
} from './run-model.js';

describe('planRunModel', () => {
  it('runs on the default model when nothing is named', () => {
    expect(planRunModel({}, {})).toEqual({ kind: 'default' });
  });

  it('takes a provider and model', () => {
    expect(planRunModel({ model: 'llama-cpp:qwen4-35b-a3b' }, {})).toEqual({
      kind: 'chosen',
      model: 'llama-cpp:qwen4-35b-a3b',
    });
  });

  it('asks for a provider when the model has none', () => {
    expect(() => planRunModel({ model: 'Qwen/Qwen4-35B-A3B' }, {})).toThrow(/needs a provider/);
  });

  it('reads a server, its model, its window, and the key from the environment only', () => {
    expect(
      planRunModel(
        {
          server: 'http://127.0.0.1:8080/v1/',
          model: 'Qwen/Qwen4-35B-A3B',
          contextWindow: '65536',
        },
        { [RUN_SERVER_KEY_ENV]: ' hlb-sandbox-1 ' },
      ),
    ).toEqual({
      kind: 'server',
      baseUrl: 'http://127.0.0.1:8080/v1',
      modelId: 'Qwen/Qwen4-35B-A3B',
      contextWindow: 65536,
      apiKey: 'hlb-sandbox-1',
    });
  });

  it('refuses what it cannot use', () => {
    expect(() => planRunModel({ server: 'http://x/v1' }, {})).toThrow(/needs --model/);
    expect(() => planRunModel({ server: 'ftp://x/v1', model: 'm' }, {})).toThrow(/http/);
    expect(() => planRunModel({ server: 'not a url', model: 'm' }, {})).toThrow(/not an address/);
    expect(() => planRunModel({ server: 'http://u:p@x/v1', model: 'm' }, {})).toThrow(/password/);
    expect(() => planRunModel({ model: 'llama-cpp:m', contextWindow: '8192' }, {})).toThrow(
      /--server/,
    );
    expect(() =>
      planRunModel({ server: 'http://x/v1', model: 'm', contextWindow: '12.5' }, {}),
    ).toThrow(/whole number/);
    expect(() => planRunModel({ model: 'llama-cpp:m', serverType: 'vllm' }, {})).toThrow(
      /--server/,
    );
    expect(() =>
      planRunModel({ server: 'http://x/v1', model: 'm', serverType: 'ollama' }, {}),
    ).toThrow(/generic, llama-cpp/);
  });

  it('takes whether the model on the server is sent images, only with a server', () => {
    expect(planRunModel({ server: 'http://x/v1', model: 'm', images: true }, {})).toMatchObject({
      kind: 'server',
      images: true,
    });
    expect(planRunModel({ server: 'http://x/v1', model: 'm', images: false }, {})).toMatchObject({
      images: false,
    });
    expect(planRunModel({ server: 'http://x/v1', model: 'm' }, {})).not.toHaveProperty('images');
    expect(() => planRunModel({ model: 'llama-cpp:m', images: true }, {})).toThrow(/--server/);
  });

  it('takes what kind of server it is', () => {
    expect(
      planRunModel({ server: 'http://x/v1', model: 'm', serverType: 'llama-cpp' }, {}),
    ).toMatchObject({ kind: 'server', flavor: 'llama-cpp' });
  });
});

function serverClient(servers: Array<{ id: string; baseUrl: string; flavor?: string }>) {
  const calls: Array<[string, unknown]> = [];
  const client = {
    listModelServers: async () => ({ servers, flavors: [] }),
    addModelServer: async (body: unknown) => {
      calls.push(['add', body]);
      return { id: '127-0-0-1-8080' };
    },
    updateModelServer: async (id: string, body: unknown) => {
      calls.push(['update', { id, body }]);
      return { id };
    },
  } as unknown as RunServerClient;
  return { client, calls };
}

describe('ensureRunServerModel', () => {
  const plan = {
    kind: 'server' as const,
    baseUrl: 'http://127.0.0.1:8080/v1',
    modelId: 'Qwen/Qwen4-35B-A3B',
    contextWindow: 65536,
    apiKey: 'k',
  };

  it('adds the server and names the model on it', async () => {
    const { client, calls } = serverClient([]);
    await expect(ensureRunServerModel(client, plan)).resolves.toBe(
      'openai-compatible:127-0-0-1-8080/Qwen/Qwen4-35B-A3B',
    );
    expect(calls).toEqual([
      [
        'add',
        {
          name: '127.0.0.1:8080',
          baseUrl: 'http://127.0.0.1:8080/v1',
          apiKey: 'k',
          models: { 'Qwen/Qwen4-35B-A3B': { contextWindow: 65536, contextWindowSource: 'person' } },
        },
      ],
    ]);
  });

  it('reuses the server already at that address', async () => {
    const { client, calls } = serverClient([{ id: 'meter', baseUrl: 'http://127.0.0.1:8080/v1/' }]);
    await expect(
      ensureRunServerModel(client, { ...plan, apiKey: undefined, contextWindow: undefined }),
    ).resolves.toBe('openai-compatible:meter/Qwen/Qwen4-35B-A3B');
    expect(calls).toEqual([]);
  });

  it('sets the model to take images on the server it adds or reuses', async () => {
    const added = serverClient([]);
    await ensureRunServerModel(added.client, { ...plan, images: true });
    expect(added.calls[0]?.[1]).toMatchObject({
      models: {
        'Qwen/Qwen4-35B-A3B': {
          contextWindow: 65536,
          contextWindowSource: 'person',
          images: true,
        },
      },
    });

    const reused = serverClient([{ id: 'meter', baseUrl: 'http://127.0.0.1:8080/v1' }]);
    await ensureRunServerModel(reused.client, {
      ...plan,
      apiKey: undefined,
      contextWindow: undefined,
      images: false,
    });
    expect(reused.calls).toEqual([
      ['update', { id: 'meter', body: { models: { 'Qwen/Qwen4-35B-A3B': { images: false } } } }],
    ]);
  });

  it('adds a server with its kind, and changes the kind of one it reuses', async () => {
    const added = serverClient([]);
    await ensureRunServerModel(added.client, { ...plan, flavor: 'llama-cpp' });
    expect(added.calls[0]?.[1]).toMatchObject({ flavor: 'llama-cpp' });

    const reused = serverClient([
      { id: 'meter', baseUrl: 'http://127.0.0.1:8080/v1', flavor: 'generic' },
    ]);
    await ensureRunServerModel(reused.client, {
      ...plan,
      apiKey: undefined,
      contextWindow: undefined,
      flavor: 'llama-cpp',
    });
    expect(reused.calls).toEqual([['update', { id: 'meter', body: { flavor: 'llama-cpp' } }]]);

    const same = serverClient([
      { id: 'meter', baseUrl: 'http://127.0.0.1:8080/v1', flavor: 'llama-cpp' },
    ]);
    await ensureRunServerModel(same.client, {
      ...plan,
      apiKey: undefined,
      contextWindow: undefined,
      flavor: 'llama-cpp',
    });
    expect(same.calls).toEqual([]);
  });
});

describe('RunTrajectoryWriter', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('writes the whole file at the end, settled, and only once', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-run-trajectory-'));
    const path = join(dir, 'agent', 'trajectory.json');
    const reads: boolean[] = [];
    const writer = new RunTrajectoryWriter(
      path,
      async (settle) => {
        reads.push(settle);
        return { schema_version: 'ATIF-v1.8', steps: reads.length };
      },
      () => {},
    );
    await writer.final(true);
    await writer.final(false);
    expect(reads).toEqual([true]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      schema_version: 'ATIF-v1.8',
      steps: 1,
    });
    expect(await readdir(join(dir, 'agent'))).toEqual(['trajectory.json']);
  });

  it('writes at most once per interval while the run goes', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-run-trajectory-'));
    let reads = 0;
    const writer = new RunTrajectoryWriter(
      join(dir, 't.json'),
      async () => ({ reads: ++reads }),
      () => {},
      300,
    );
    const until = async (n: number) => {
      const deadline = Date.now() + 5000;
      while (reads < n && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    };
    writer.poke();
    writer.poke();
    writer.poke();
    await until(1);
    expect(reads).toBe(1);
    writer.poke();
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(1);
    await until(2);
    expect(reads).toBe(2);
    await writer.final(false);
  });

  it('reports a failed write once and never throws', async () => {
    const warnings: string[] = [];
    const writer = new RunTrajectoryWriter(
      join(tmpdir(), 'x.json'),
      async () => {
        throw new Error('daemon stopped');
      },
      (text) => warnings.push(text),
    );
    await writer.final(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('daemon stopped');
  });
});
