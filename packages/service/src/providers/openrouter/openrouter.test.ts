import { GEZEL_VERSION, type OpenRouterConfig } from '@bendyline/gezel';
import type { LLMSession, TurnUsage } from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { status } from '../../connectors/testing/fake-http.js';
import { openRouterAttribution } from './attribution.js';
import {
  OpenRouterRequestError,
  describeOpenRouterFailure,
  openRouterErrorNeedsPerson,
} from './errors.js';
import { createOpenRouterFetch } from './fetch.js';
import {
  OPENROUTER_FREE_ROUTER,
  RECOMMENDED_FREE_MODELS,
  RECOMMENDED_PAID_MODELS,
  defaultOpenRouterModel,
} from './models.js';
import { OpenRouterConnection, OpenRouterProvider } from './provider.js';
import {
  FAKE_KEY,
  type FakeChatReply,
  FakeOpenRouter,
  REASONING,
  toolCall,
} from './testing/fake-openrouter.js';

const API = 'https://openrouter.ai/api/v1';
const CLAUDE = 'anthropic/claude-sonnet-5.5';
const GPT = 'openai/gpt-6.1-sol';
const GEMINI = 'google/gemini-3.8-flash';
const GLM = 'z-ai/glm-5.3';
const GLM_FREE = 'z-ai/glm-5.3:free';

const sessions: LLMSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

function setup(preferences: OpenRouterConfig = {}, version = '1.2.3') {
  const fake = new FakeOpenRouter();
  const connection = new OpenRouterConnection({
    apiKey: FAKE_KEY,
    readPreferences: async () => preferences,
    baseFetch: fake.fetch,
    version,
    chargeWaitsMs: [0, 0, 0],
  });
  const provider = new OpenRouterProvider(connection);
  const usage: TurnUsage[] = [];
  const executed: unknown[] = [];
  const open = async (model: string, opts: { tools?: boolean; effort?: string } = {}) => {
    const session = await provider.forModel(model).createSession({
      systemMessage: 'You are careful.',
      model,
      ...(opts.effort ? { reasoningEffort: opts.effort } : {}),
    });
    sessions.push(session);
    session.onUsage?.((turn) => usage.push(turn));
    if (opts.tools !== false) {
      (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
        isEmpty: () => false,
        getOpenAITools: () => [
          {
            name: 'read_file',
            description: 'Read a file.',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
          },
        ],
        hasTool: (name: string) => name === 'read_file',
        callTool: async (_name: string, args: unknown) => {
          executed.push(args);
          return 'buy milk';
        },
        stop: async () => {},
      };
    }
    return session;
  };
  return { fake, connection, provider, open, usage, executed };
}

const readsTheFile = (
  reasoning: Array<Record<string, unknown>>,
  over: Partial<FakeChatReply> = {},
): FakeChatReply => ({
  deltas: [...reasoning, ...toolCall('call_1', 'read_file', { path: 'notes.md' })],
  ...over,
});

describe('a tool turn through OpenRouter', () => {
  it.each([
    ['Claude', CLAUDE, REASONING.claude],
    ['Gemini', GEMINI, REASONING.gemini],
    ['GPT', GPT, REASONING.gpt],
  ])('hands %s its own reasoning blocks back unchanged', async (_name, model, reasoning) => {
    const { fake, open, executed } = setup();
    fake.reply(readsTheFile(reasoning), { deltas: [{ content: 'You need milk.' }] });
    const session = await open(model);
    expect(await session.sendAndWait('What is in notes.md?')).toBe('You need milk.');
    expect(executed).toEqual([{ path: 'notes.md' }]);
    expect(fake.chats).toHaveLength(2);
    const assistant = fake.chats[1]!.messages.find((message) => message.role === 'assistant');
    expect(assistant?.reasoning_details).toBeDefined();
  });

  it('runs an open model that reasons in plain text', async () => {
    const { fake, open, executed } = setup();
    fake.reply(readsTheFile([{ reasoning: 'Read it first.' }]), {
      deltas: [{ content: 'You need milk.' }],
    });
    const session = await open(GLM);
    expect(await session.sendAndWait('What is in notes.md?')).toBe('You need milk.');
    expect(executed).toHaveLength(1);
    expect(JSON.stringify(fake.chats[1])).not.toContain('reasoning_details');
  });

  it('adds up what every tool round cost', async () => {
    const { fake, open, usage } = setup();
    fake.reply(
      readsTheFile(REASONING.claude, { cost: 0.02, promptTokens: 1_000, completionTokens: 40 }),
      {
        deltas: [{ content: 'You need milk.' }],
        cost: 0.03,
        promptTokens: 1_200,
        completionTokens: 10,
        cachedTokens: 900,
      },
    );
    await (await open(CLAUDE)).sendAndWait('What is in notes.md?');
    expect(usage).toHaveLength(1);
    expect(usage[0]!.cost).toBeCloseTo(0.05);
    expect(usage[0]).toMatchObject({
      model: CLAUDE,
      inputTokens: 2_200,
      outputTokens: 50,
      cachedInputTokens: 900,
    });
  });

  it('still reports the rounds a failed turn paid for', async () => {
    const { fake, open, usage } = setup();
    fake.reply(readsTheFile(REASONING.claude, { cost: 0.02 }), {
      deltas: [{ content: 'You ne' }],
      streamError: { code: 502, message: 'Provider disconnected' },
    });
    const session = await open(CLAUDE);
    await expect(session.sendAndWait('What is in notes.md?')).rejects.toBeInstanceOf(
      OpenRouterRequestError,
    );
    expect(usage.at(-1)?.cost).toBeCloseTo(0.02);
  });
});

describe('a reply that is stopped', () => {
  const stoppedBy = ({ signal }: AbortController) => ({
    queue: { lane: 'interactive' as const, signal },
  });
  const stopOnceWriting = async (session: LLMSession, prompt: string) => {
    const stop = new AbortController();
    session.onDelta((text) => {
      if (text.includes('Once')) stop.abort();
    });
    await expect(session.sendAndWait(prompt, stoppedBy(stop))).rejects.toThrow();
  };

  it('is reported with what it cost as soon as OpenRouter lists it', async () => {
    const { fake, open, usage } = setup();
    fake.reply({
      deltas: [{ content: 'Once upon' }],
      neverEnds: true,
      cost: 0.004,
      promptTokens: 1_200,
      completionTokens: 90,
      cachedTokens: 700,
    });
    await stopOnceWriting(await open(CLAUDE), 'Tell me a long story.');
    await vi.waitFor(() => expect(usage).toHaveLength(1));
    expect(usage[0]).toMatchObject({
      model: CLAUDE,
      cost: 0.004,
      inputTokens: 1_200,
      outputTokens: 90,
      cachedInputTokens: 700,
      lateFor: expect.any(String),
    });
  });

  it('counts its finished steps too, though stopping closes the session first', async () => {
    const { fake, open, usage } = setup();
    fake.reply(readsTheFile(REASONING.claude, { cost: 0.02 }), {
      deltas: [{ content: 'Once upon' }],
      neverEnds: true,
      cost: 0.03,
    });
    const session = await open(CLAUDE);
    const stop = new AbortController();
    session.onDelta((text) => {
      if (!text.includes('Once')) return;
      stop.abort();
      void session.disconnect();
    });
    await expect(session.sendAndWait('Go.', stoppedBy(stop))).rejects.toThrow();
    await vi.waitFor(() => expect(usage).toHaveLength(2));
    expect(usage.map(({ cost, lateFor }) => [cost, lateFor !== undefined])).toEqual([
      [0.02, false],
      [0.03, true],
    ]);
  });

  it('stays without a cost when OpenRouter never lists one', async () => {
    const { fake, open, usage } = setup();
    fake.chargeLag = 99;
    fake.reply({ deltas: [{ content: 'Once upon' }], neverEnds: true });
    await stopOnceWriting(await open(CLAUDE), 'Tell me a long story.');
    await vi.waitFor(() => expect(fake.http.requests('GET', `${API}/generation`)).toHaveLength(3));
    expect(usage).toEqual([]);
  });

  it('asks for no cost when every reply finished', async () => {
    const { fake, open } = setup();
    await (await open(CLAUDE)).sendAndWait('Hello.');
    expect(fake.http.requests('GET', `${API}/generation`)).toEqual([]);
  });
});

describe('what a request says', () => {
  it('asks only for what the model takes, and then insists on it', async () => {
    const { fake, open } = setup();
    await (await open(CLAUDE)).sendAndWait('Hello.');
    await (await open(GPT)).sendAndWait('Hello.');
    await (await open(GLM)).sendAndWait('Hello.');
    for (const chat of fake.chats) {
      expect(chat.provider).toMatchObject({ require_parameters: true, data_collection: 'deny' });
      expect(chat).toMatchObject({ stream: true, session_id: expect.any(String) });
      expect(chat).not.toHaveProperty('chat_template_kwargs');
      expect(chat).not.toHaveProperty('cache_prompt');
    }
    // Claude and GPT list no sampling settings.
    expect(fake.chats[0]).not.toHaveProperty('temperature');
    // Only Claude has to be asked to cache.
    expect(fake.chats.map((chat) => 'cache_control' in chat)).toEqual([true, false, false]);
    expect(new Set(fake.chats.map((chat) => chat.session_id)).size).toBe(3);
  });

  it('marks Claude’s system prompt, so a new conversation reuses it', async () => {
    const { fake, open } = setup();
    const claude = await open(CLAUDE);
    await claude.sendAndWait('Hello.');
    await claude.sendAndWait('And again.');
    await (await open(GPT)).sendAndWait('Hello.');
    const marks = (chat: (typeof fake.chats)[number]) =>
      JSON.stringify(chat.messages).split('"cache_control"').length - 1;
    expect(fake.chats.map(marks)).toEqual([1, 1, 0]);
    const [first, second] = fake.chats.map((chat) => chat.messages[0]!);
    expect(first).toEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: expect.stringContaining('You are careful.'),
          cache_control: { type: 'ephemeral' },
        },
      ],
    });
    // One changed character would miss the cache.
    expect(second).toEqual(first);
    expect(typeof fake.chats[2]!.messages[0]!.content).toBe('string');
  });

  it('sends the reasoning effort the person picked, in OpenRouter’s field', async () => {
    const { fake, open } = setup();
    await (await open(CLAUDE, { effort: 'low' })).sendAndWait('Hello.');
    expect(fake.chats[0]!.reasoning).toEqual({ effort: 'low' });
    expect(fake.chats[0]).not.toHaveProperty('reasoning_effort');
  });

  it('refuses companies that train on it, unless the person allowed that for free models', async () => {
    const { fake, open } = setup({ allowTrainingOnFreeModels: true });
    await (await open(GLM_FREE)).sendAndWait('Hello.');
    await (await open(GLM)).sendAndWait('Hello.');
    expect(
      fake.chats.map((chat) => (chat.provider as Record<string, unknown>).data_collection),
    ).toEqual(['allow', 'deny']);
  });

  it('applies a changed privacy choice to the next request of an open conversation', async () => {
    const preferences: OpenRouterConfig = {};
    const { fake, open } = setup(preferences);
    const session = await open(CLAUDE);
    await session.sendAndWait('Hello.');
    preferences.zeroDataRetention = true;
    await session.sendAndWait('And again.');
    expect(fake.chats.map((chat) => (chat.provider as Record<string, unknown>).zdr)).toEqual([
      undefined,
      true,
    ]);
  });

  it('says why a model that cannot use tools is no use here', async () => {
    const { open } = setup();
    const session = await open('google/gemini-3.1-flash-image');
    await expect(session.sendAndWait('Hello.')).rejects.toMatchObject({ kind: 'not_supported' });
  });
});

describe('crediting Gezel', () => {
  it('names the app from a released build and nobody from a development one', async () => {
    const released = setup({}, '1.2.3');
    await (await released.open(CLAUDE)).sendAndWait('Hello.');
    const development = setup({}, '0.0.0');
    await (await development.open(CLAUDE)).sendAndWait('Hello.');
    for (const call of released.fake.http.calls) {
      expect(call.headers.get('http-referer')).toBe('https://gezel.com');
      expect(call.headers.get('x-openrouter-title')).toBe('Gezel');
      expect(call.headers.get('x-openrouter-categories')).toBe(
        'personal-agent,workflow-automation',
      );
    }
    expect(development.fake.http.calls.length).toBeGreaterThan(0);
    for (const call of development.fake.http.calls) {
      expect([...call.headers.keys()].filter((name) => /referer|x-openrouter/.test(name))).toEqual(
        [],
      );
    }
  });

  // Release CI stamps GEZEL_VERSION in core before running this suite, so the
  // default is checked against the stamp rather than assumed to be a dev build.
  it('goes by the version of the running build unless told otherwise', () => {
    expect(openRouterAttribution('0.0.0')).toEqual({});
    expect(openRouterAttribution('1.2.3')).not.toEqual({});
    expect(openRouterAttribution()).toEqual(openRouterAttribution(GEZEL_VERSION));
  });
});

describe('failures', () => {
  const failing = (
    code: number,
    error: Record<string, unknown>,
    headers?: Record<string, string>,
  ) =>
    describeOpenRouterFailure({
      status: code,
      body: JSON.stringify({ error: { code, ...error } }),
      headers: new Headers(headers),
      model: CLAUDE,
    });

  it.each([
    [401, { message: 'User not found.' }, 'key_refused', true],
    [402, { message: 'Insufficient credits' }, 'out_of_credit', true],
    [402, { message: 'x', metadata: { limit_source: 'openrouter_key_limit' } }, 'key_limit', true],
    [
      402,
      { message: 'x', metadata: { limit_source: 'openrouter_in_flight_budget' } },
      'busy',
      false,
    ],
    [403, { message: 'x', metadata: { reasons: ['violence'] } }, 'blocked', true],
    [
      404,
      { message: 'No endpoints found matching your data policy (Free model training).' },
      'blocked',
      true,
    ],
    [404, { message: 'No endpoints found that support tool use.' }, 'not_supported', true],
    [
      404,
      { message: 'No endpoints found that can handle the requested parameters.' },
      'not_supported',
      true,
    ],
    [400, { message: 'anthropic/claude-nope is not a valid model ID' }, 'not_supported', true],
    [408, { message: 'x' }, 'unavailable', false],
    [429, { message: 'Rate limit exceeded: free-models-per-day' }, 'free_limit', true],
    [429, { message: 'Rate limit exceeded: free-models-per-min' }, 'busy', false],
    [429, { message: 'Provider returned error' }, 'busy', false],
    [502, { message: 'x' }, 'unavailable', false],
    [503, { message: 'x' }, 'unavailable', false],
  ] as const)('%i %j is %s', (code, error, kind, needsPerson) => {
    const failure = failing(code, error);
    expect(failure.kind).toBe(kind);
    expect(openRouterErrorNeedsPerson(failure)).toBe(needsPerson);
    expect(failure.isActionable).toBe(true);
    // Every message is a sentence for a person, never a status or a body.
    expect(failure.message).toMatch(/^[A-Z"].*\.$/);
    expect(failure.message).not.toMatch(/\b[45]\d\d\b|\{|undefined/);
  });

  it('names a model OpenRouter does not have', async () => {
    const { open } = setup();
    await expect((await open('anthropic/claude-nope')).sendAndWait('Hello.')).rejects.toMatchObject(
      {
        kind: 'not_supported',
        message: expect.stringMatching(/no model called .*claude-nope/i),
      },
    );
  });

  it('shortens a request that is over the window and asks again', async () => {
    const { fake, open } = setup();
    fake.reply(readsTheFile(REASONING.claude), {
      overflows: { window: 8_000, asked: 21_000 },
      deltas: [],
    });
    const session = await open(CLAUDE);
    const { bridges } = (session as unknown as { deps: { bridges: { callTool: unknown } } }).deps;
    bridges.callTool = async () => 'Buy milk, and then some more milk.\n'.repeat(2_400);
    expect(await session.sendAndWait('What is in notes.md?')).toBe('Done.');
    const sizes = fake.chats.map((chat) => JSON.stringify(chat.messages).length);
    expect(sizes).toHaveLength(3);
    expect(sizes[2]).toBeLessThan(sizes[1]! / 2);
  });

  it('says when the free requests start over', () => {
    const reset = new Date(Date.now() + 3_600_000);
    const failure = failing(
      429,
      { message: 'Rate limit exceeded: free-models-per-day' },
      { 'x-ratelimit-reset': String(reset.getTime()) },
    );
    expect(failure.details.resetsAt).toEqual(reset);
    expect(failure.message).toContain('start over');
  });

  it('reaches the caller of a turn as itself, with the money kinds never retried', async () => {
    const { fake, open } = setup();
    fake.http.failNext(
      { url: `${API}/chat/completions` },
      () => status(402, { error: { code: 402, message: 'Insufficient credits' } }),
      5,
    );
    const session = await open(CLAUDE);
    const error = await session.sendAndWait('Hello.').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OpenRouterRequestError);
    expect(error).toMatchObject({ kind: 'out_of_credit' });
    expect(
      fake.http.calls.filter((call) => call.url.pathname.endsWith('/chat/completions')),
    ).toHaveLength(1);
  });

  it('names a failure that arrives after the answer began', async () => {
    const { fake, open } = setup();
    fake.reply({
      deltas: [{ content: 'You ne' }],
      streamError: {
        code: 402,
        message: 'x',
        metadata: { limit_source: 'openrouter_key_limit' },
      },
    });
    await expect((await open(CLAUDE)).sendAndWait('Hello.')).rejects.toMatchObject({
      kind: 'key_limit',
    });
  });

  it('waits out a short pause and gives up on a long one', async () => {
    const waits: number[] = [];
    const attempt = async (retryAfter: string) => {
      const fake = new FakeOpenRouter();
      fake.http.failNext(
        { url: `${API}/key` },
        () =>
          status(
            429,
            { error: { code: 429, message: 'Slow down' } },
            { 'retry-after': retryAfter },
          ),
        1,
      );
      const send = createOpenRouterFetch({
        apiKey: FAKE_KEY,
        baseFetch: fake.fetch,
        sleep: async (ms) => {
          waits.push(ms);
        },
      });
      return send(`${API}/key`);
    };
    expect((await attempt('2')).ok).toBe(true);
    await expect(attempt('600')).rejects.toMatchObject({ kind: 'busy' });
    expect(waits).toEqual([2_000]);
  });

  it('never sends the key anywhere else, or follows a redirect with it', async () => {
    const baseFetch = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }),
    );
    const send = createOpenRouterFetch({
      apiKey: FAKE_KEY,
      baseFetch: baseFetch as unknown as typeof fetch,
    });
    await expect(send('https://evil.test/api/v1/key')).rejects.toThrow(/elsewhere/);
    expect(baseFetch).not.toHaveBeenCalled();
    await expect(send(`${API}/key`)).rejects.toBeInstanceOf(OpenRouterRequestError);
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect((baseFetch.mock.calls as unknown[][])[0]![1]).toMatchObject({ redirect: 'manual' });
  });

  it('says so when it cannot reach OpenRouter, without the key', async () => {
    const send = createOpenRouterFetch({
      apiKey: FAKE_KEY,
      baseFetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    const error = (await send(`${API}/key`).catch((err: unknown) => err)) as Error;
    expect(error).toMatchObject({ kind: 'unreachable' });
    expect(error.message).not.toContain('sk-or');
  });
});

describe('the model list', () => {
  it('suggests tested models first and leaves out what a crew cannot use', async () => {
    const { provider } = setup();
    const models = await provider.listModels();
    const ids = models.map((model) => model.id);
    expect(ids.slice(0, 3)).toEqual([CLAUDE, GPT, GLM]);
    expect(ids).not.toContain('google/gemini-3.8-flash:batch');
    expect(ids).not.toContain('google/gemini-3.1-flash-image');
    expect(models[0]).toMatchObject({
      name: 'Claude Sonnet 5.5',
      group: 'Recommended',
      description: 'Anthropic',
      contextWindow: 256_000,
      supportsImages: true,
      pricing: { inputPerMillion: 2, outputPerMillion: 10 },
    });
    expect(models.find((model) => model.id === GLM_FREE)).toMatchObject({ free: true });
    expect(models.find((model) => model.id === GEMINI)?.group).toBe('Google');
  });

  it('picks the first suggestion OpenRouter still offers', () => {
    expect(defaultOpenRouterModel('credits', new Map())).toBe(RECOMMENDED_PAID_MODELS[0]);
    expect(defaultOpenRouterModel('free', new Map())).toBe(OPENROUTER_FREE_ROUTER);
    const offered = new Map([[RECOMMENDED_FREE_MODELS[1]!, {} as never]]);
    expect(defaultOpenRouterModel('free', offered, true)).toBe(RECOMMENDED_FREE_MODELS[1]);
    // Its companies all train, so it refuses a person who has not allowed that.
    expect(defaultOpenRouterModel('free', offered)).toBe(OPENROUTER_FREE_ROUTER);
  });

  it('gives each model its own window over one connection', async () => {
    const { provider } = setup();
    await provider.listModels();
    expect(provider.forModel(OPENROUTER_FREE_ROUTER).getContextWindow()).toBe(200_000);
    expect(provider.forModel(CLAUDE).getContextWindow()).toBe(256_000);
    expect(provider.forModel(CLAUDE).queue).toBe(provider.queue);
  });

  it('refuses a new session once the key has changed', async () => {
    const { provider } = setup();
    await provider.shutdown();
    await expect(provider.createSession({ systemMessage: 'x' })).rejects.toThrow(/changed/);
  });
});
