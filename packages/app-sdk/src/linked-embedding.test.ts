import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GezelApp } from './client.js';
import type { DesktopEmbeddingConnection } from './desktop-embedding.js';
import { GezelSdkError } from './errors.js';
import { createLinkedEmbedding } from './linked-embedding.js';
import { createModelManager } from './model-manager.js';
import { GezelTurnError } from './turn.js';
import type { ModelListEntry } from './types.js';

vi.mock('./ai-activity.js', () => ({
  readAiActivity: async (app: unknown) => ({
    models: app ? [{ id: 'llama-cpp:own', state: 'idle' }] : [],
    memory: null,
  }),
}));

const LOCAL = 'llama-cpp:small';
const CLOUD = 'openai:gpt-5';
const TURNS = {
  supported: true,
  transcript: 'wire',
  max_tools: 64,
  reliability: 'verified',
} as const;

const entry = (id: string, over: Partial<ModelListEntry> = {}): ModelListEntry => ({
  id,
  object: 'model',
  created: 0,
  owned_by: id.split(':')[0] ?? '',
  availability: 'available',
  ...over,
});

/** An app surface that says who answered. */
function surface(who: string, models: ModelListEntry[] = []) {
  const chat = vi.fn(async (_request: unknown) => ({ answeredBy: who }));
  const runTurn = vi.fn(async (_input: unknown, _options?: unknown) => ({ text: who }));
  const list = vi.fn(async () => ({ object: 'list', data: models }));
  return { chat, runTurn, models: list, app: { chat, runTurn, models: list } as never as GezelApp };
}

let gezelModels: ModelListEntry[];
let ownModels: ModelListEntry[];
let theirs: ReturnType<typeof surface>;
let mine: ReturnType<typeof surface>;
let open: GezelApp | null;
const prepare = vi.fn(async (id: string) => id);
const close = vi.fn(async () => {});
const own = vi.fn(async () => {
  const models = createModelManager({
    cancellation: 'observation',
    prepareAvailable: true,
    preparesSeveral: true,
    list: async () => ownModels,
    prepare,
    remove: async () => {},
  });
  return {
    app: mine.app,
    models,
    mode: 'hosted',
    revoke: async () => {},
    close,
  } as DesktopEmbeddingConnection;
});
const link = {
  current: vi.fn(async () => open),
  resume: vi.fn(async () => ({ status: 'off' }) as const),
};
const embedding = (over = {}) => createLinkedEmbedding({ own, link, ...over });
const ask = (model: string) => ({ model, messages: [{ role: 'user' as const, content: 'hi' }] });

beforeEach(() => {
  vi.clearAllMocks();
  link.resume.mockImplementation(async () => ({ status: 'off' }) as const);
  gezelModels = [
    entry(LOCAL),
    entry(CLOUD, { runs_on: 'cloud', company: 'OpenAI', locality: 'network' }),
    entry('gezel:ada', { owned_by: 'gezel' }),
  ];
  ownModels = [entry(LOCAL, { tool_loop: TURNS })];
  theirs = surface('gezel', gezelModels);
  mine = surface('app');
  open = theirs.app;
});

describe('createLinkedEmbedding', () => {
  it('asks Gezel, without starting the engines of the app', async () => {
    const models = embedding();
    await models.prepare(LOCAL);
    expect(await models.chat(ask(LOCAL))).toEqual({ answeredBy: 'gezel' });
    expect(await models.chat(ask(CLOUD))).toEqual({ answeredBy: 'gezel' });
    expect(own).not.toHaveBeenCalled();
    expect(theirs.models).toHaveBeenCalledTimes(1);
  });

  it('runs a model on this computer in the app when Gezel is away', async () => {
    open = null;
    const models = embedding();
    expect(await models.chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
    await expect(models.chat(ask(CLOUD))).rejects.toMatchObject({ code: 'gezel_away' });
    await expect(models.prepare(CLOUD)).rejects.toMatchObject({ code: 'gezel_away' });
  });

  it('works without a link', async () => {
    const models = embedding({ link: null });
    expect(await models.chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('makes a model ready in the app when Gezel closes after it was prepared there', async () => {
    const models = embedding();
    await models.prepare(LOCAL);
    open = null;
    const answers = await Promise.all([models.chat(ask(LOCAL)), models.chat(ask(LOCAL))]);
    expect(answers).toEqual([{ answeredBy: 'app' }, { answeredBy: 'app' }]);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('puts a question again when Gezel closes before it answers', async () => {
    theirs.chat.mockRejectedValue(new TypeError('fetch failed'));
    link.resume.mockImplementation(async () => {
      open = null;
      return { status: 'off' };
    });
    expect(await embedding().chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
    await expect(embedding().chat(ask(CLOUD))).rejects.toMatchObject({ code: 'gezel_away' });
  });

  it('stays with Gezel until the app prepares the model again, for an app that wants that', async () => {
    const models = embedding({ staysInGezel: true });
    await models.prepare(LOCAL);
    theirs.chat.mockRejectedValue(new TypeError('fetch failed'));
    link.resume.mockImplementation(async () => {
      open = null;
      return { status: 'off' };
    });
    // The question that was open, and every one after it.
    await expect(models.chat(ask(LOCAL))).rejects.toMatchObject({ code: 'gezel_away' });
    await expect(models.chat(ask(LOCAL))).rejects.toMatchObject({ code: 'gezel_away' });
    expect(own).not.toHaveBeenCalled();
    await models.prepare(LOCAL);
    expect(await models.chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('puts a question again to a Gezel that was started again', async () => {
    theirs.chat.mockRejectedValue(new TypeError('fetch failed'));
    const restarted = surface('gezel again', gezelModels);
    link.resume.mockImplementation(async () => {
      open = restarted.app;
      return { status: 'off' };
    });
    expect(await embedding().chat(ask(CLOUD))).toEqual({ answeredBy: 'gezel again' });
    expect(own).not.toHaveBeenCalled();
  });

  it('leaves an answer of Gezel as it is, a refusal too', async () => {
    const refusal = new GezelSdkError('too many requests', { status: 429 });
    theirs.chat.mockRejectedValue(refusal);
    await expect(embedding().chat(ask(LOCAL))).rejects.toBe(refusal);
    expect(link.resume).not.toHaveBeenCalled();
    // Gezel is there, so the request itself is at fault.
    const broken = new TypeError('terminated');
    theirs.chat.mockRejectedValue(broken);
    await expect(embedding().chat(ask(LOCAL))).rejects.toBe(broken);
    expect(own).not.toHaveBeenCalled();
  });

  it('does not repeat what the app stopped', async () => {
    const stop = new AbortController();
    theirs.chat.mockImplementation(async () => {
      stop.abort();
      throw stop.signal.reason;
    });
    await expect(embedding().chat(ask(LOCAL), { signal: stop.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(own).not.toHaveBeenCalled();
  });

  it('runs a turn in the app when Gezel cannot run one', async () => {
    const models = embedding();
    expect(await models.runTurn({ ...ask(LOCAL), tools: [] } as never)).toEqual({ text: 'app' });
    gezelModels[0] = entry(LOCAL, { tool_loop: TURNS });
    expect(await embedding().runTurn({ ...ask(LOCAL) } as never)).toEqual({ text: 'gezel' });
  });

  it('never starts a turn again once it was under way', async () => {
    gezelModels[0] = entry(LOCAL, { tool_loop: TURNS });
    link.resume.mockImplementation(async () => {
      open = null;
      return { status: 'off' };
    });
    theirs.runTurn.mockImplementation(async (_input, options) => {
      (options as { onEvent(event: unknown): void }).onEvent({ type: 'turn.started' });
      throw new TypeError('terminated');
    });
    await expect(embedding().runTurn(ask(LOCAL) as never)).rejects.toThrow('terminated');
    theirs.runTurn.mockRejectedValue(new GezelTurnError('out of memory', {}));
    await expect(embedding().runTurn(ask(LOCAL) as never)).rejects.toThrow('out of memory');
    expect(own).not.toHaveBeenCalled();
  });

  it('leaves a model to the app when its window in Gezel is too small', async () => {
    gezelModels[0] = entry(LOCAL, { launch_context_window: 8_192 });
    expect(await embedding({ minContextWindow: 32_768 }).chat(ask(LOCAL))).toEqual({
      answeredBy: 'app',
    });
  });

  it('never sends what is for this computer to another one that Gezel uses', async () => {
    gezelModels[0] = entry(LOCAL, { runs_on: 'local-network', locality: 'network' });
    expect(await embedding().chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
  });

  it('does not load a model twice for an app that runs turns too', async () => {
    const models = embedding({ usesTurns: true });
    expect(await models.chat(ask(LOCAL))).toEqual({ answeredBy: 'app' });
    expect(await models.chat(ask(CLOUD))).toEqual({ answeredBy: 'gezel' });
    gezelModels[0] = entry(LOCAL, { tool_loop: TURNS });
    expect(await embedding({ usesTurns: true }).chat(ask(LOCAL))).toEqual({ answeredBy: 'gezel' });
  });

  it('shows the models of both as one list', async () => {
    ownModels = [
      entry(LOCAL, { tool_loop: TURNS }),
      entry('mlx:large', { availability: 'download-required', download_bytes: 9 }),
      entry('llama-cpp:other', { availability: 'download-required' }),
    ];
    gezelModels.push(
      entry('mlx:large', { removable: true }),
      entry('ollama:qwen'),
      entry('codex-cli:gpt-5'),
      entry('llama-cpp:absent', { availability: 'download-required' }),
    );
    const manager = await embedding().models();
    const list = await manager.list();
    expect(list.map(({ id, availability }) => [id, availability])).toEqual([
      [LOCAL, 'available'],
      ['mlx:large', 'available'],
      ['llama-cpp:other', 'download-required'],
      [CLOUD, 'available'],
      ['ollama:qwen', 'available'],
    ]);
    // It is Gezel's, so it is removed there.
    expect(list.find(({ id }) => id === 'mlx:large')?.removable).toBe(false);
    // Nothing of the app can run a turn on these.
    expect(list.find(({ id }) => id === CLOUD)?.tool_loop?.supported).toBe(false);
    expect(list.find(({ id }) => id === LOCAL)?.tool_loop?.supported).toBe(true);
    await manager.prepare(CLOUD);
    expect(prepare).not.toHaveBeenCalled();
    await manager.prepare('llama-cpp:other', { allowDownload: true }).catch(() => {});
    expect(prepare).toHaveBeenCalledWith('llama-cpp:other', expect.anything());
  });

  it('still lists the models of the app when Gezel does not answer', async () => {
    theirs.models.mockRejectedValue(new TypeError('fetch failed'));
    const list = await (await embedding().models()).list();
    expect(list.map(({ id }) => id)).toEqual([LOCAL]);
    expect(link.resume).toHaveBeenCalled();
  });

  it('shows what this app asks of Gezel', async () => {
    let answer = () => {};
    theirs.chat.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ answeredBy: 'gezel' });
        }),
    );
    const models = embedding();
    const asking = models.chat(ask(CLOUD));
    await vi.waitFor(() => expect(theirs.chat).toHaveBeenCalled());
    expect((await models.activity())?.models).toEqual([
      expect.objectContaining({ id: CLOUD, state: 'working', running: 1 }),
    ]);
    answer();
    await asking;
    expect((await models.activity())?.models).toEqual([]);
    expect(own).not.toHaveBeenCalled();
  });

  it('closes only what it opened', async () => {
    const models = embedding();
    await models.close();
    expect(own).not.toHaveBeenCalled();
    await models.models();
    await models.close();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
