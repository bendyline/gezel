import type { AppTurnEvent, AppTurnTool } from '@bendyline/gezel-app-sdk/browser';
import type { MobileModelSource } from '@bendyline/gezel/mobile-providers';
import { describe, expect, it, vi } from 'vitest';
import { mobileCatalog } from './catalog.js';
import type { GezelRuntimePlugin } from './definitions.js';
import { connectRuntime } from './transport.js';

type Chunk = Record<string, unknown>;
type Round = (body: { messages: Array<Record<string, unknown>> }) => Chunk[] | Promise<Chunk[]>;

const toolCall = (id: string, name: string, args: Record<string, unknown>): Chunk[] => [
  {
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  },
  { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
];
const answer = (text: string): Chunk[] => [
  { choices: [{ index: 0, delta: { role: 'assistant', content: text } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
];

/**
 * A phone whose llama.cpp chat layer answers each round from `rounds`, as
 * llama-server would stream it, with one installed model at `contextTokens`.
 */
function phone(
  rounds: Round[],
  options: { contextTokens?: number; structuredChat?: boolean; source?: MobileModelSource } = {},
) {
  const listeners = new Map<string, (event: unknown) => void>();
  const unsupported = vi.fn(async (): Promise<never> => {
    throw new Error('Unexpected management call');
  });
  let round = 0;
  const plugin: GezelRuntimePlugin = {
    providers: vi.fn(async () => ({
      providers: [
        {
          id: 'llama-cpp' as const,
          name: 'Local model',
          locality: 'on-device' as const,
          availability: 'available' as const,
          contextTokens: 32_768,
          maxOutputTokens: 4096,
          capabilities: {
            text: true as const,
            tools: false,
            structuredOutput: false as const,
            images: false as const,
            foregroundOnly: true as const,
            ...(options.structuredChat === false ? {} : { structuredChat: true }),
          },
        },
      ],
    })),
    listModels: vi.fn(async () => ({
      models: [
        {
          id: 'local',
          name: 'Fixture',
          sizeBytes: 4,
          ...('contextTokens' in options
            ? options.contextTokens === undefined
              ? {}
              : { contextTokens: options.contextTokens }
            : { contextTokens: 16_384 }),
          ...(options.source ? { source: options.source } : {}),
        },
      ],
      selectedModelId: 'local',
    })),
    generate: vi.fn(async () => {
      throw new Error('A turn never uses plain generation');
    }),
    chat: vi.fn<NonNullable<GezelRuntimePlugin['chat']>>(async ({ requestId, requestJson }) => {
      const script = rounds[Math.min(round++, rounds.length - 1)]!;
      const chunks = await script(JSON.parse(requestJson));
      listeners.get('chatChunk')?.({ requestId, chunks: chunks.map((c) => JSON.stringify(c)) });
      return { status: 'ok' };
    }),
    cancel: vi.fn(async () => {}),
    addListener: vi.fn(async (name: string, listener: (event: unknown) => void) => {
      listeners.set(name, listener);
      return {
        remove: async () => {
          listeners.delete(name);
        },
      };
    }) as unknown as GezelRuntimePlugin['addListener'],
    releaseModel: vi.fn(async () => {}),
    prepareProvider: unsupported,
    cancelProviderPreparation: unsupported,
    importModel: unsupported,
    selectModel: unsupported,
    removeModel: unsupported,
    resolveModelSource: unsupported,
    cancelModelSourceResolution: unsupported,
    listModelDownloads: unsupported,
    startModelDownload: unsupported,
    resumeModelDownload: unsupported,
    cancelModelDownload: unsupported,
    removeModelDownload: unsupported,
  };
  const requests = () =>
    vi
      .mocked(plugin.chat!)
      .mock.calls.map(
        ([call]) => JSON.parse(call.requestJson) as { messages: Array<Record<string, unknown>> },
      );
  return { plugin, requests };
}

const readNote = (
  handler: AppTurnTool['handler'] = async () => '1: - [ ] milk\n2: - [ ] eggs',
): AppTurnTool => ({
  name: 'read_note',
  description: 'Read one note, with line numbers.',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
  core: true,
  handler,
});

const turn = (tools: AppTurnTool[]) => ({
  model: 'llama-cpp:local',
  instructions: 'You help with notes.',
  input: 'What is on my todo list?',
  context: 'Today is 2026-12-05.',
  tools,
});

describe('/v1/turns on a phone', () => {
  it('runs a turn with the app’s tools through the in-app engine and returns its transcript', async () => {
    const { plugin, requests } = phone([
      () => toolCall('call_1', 'read_note', { path: 'Todo.md' }),
      () => answer('You have two things to buy: milk and eggs.'),
    ]);
    const app = connectRuntime(plugin);
    try {
      const events: AppTurnEvent[] = [];
      const handler = vi.fn(async () => '1: - [ ] milk\n2: - [ ] eggs');
      const result = await app.runTurn(turn([readNote(handler)]), {
        onEvent: (event) => events.push(event),
      });

      expect(result.finishReason).toBe('stop');
      expect(result.text).toBe('You have two things to buy: milk and eggs.');
      expect(result.complete).toBe(true);
      expect(result.transcript.map((entry) => entry.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'assistant',
      ]);
      expect(result.transcript[0]?.content).toContain('Today is 2026-12-05.');
      expect(handler).toHaveBeenCalledWith(
        { path: 'Todo.md' },
        expect.objectContaining({ turnId: result.turnId, ordinal: 1 }),
      );
      const kinds = events.map((event) => event.type);
      expect(kinds[0]).toBe('turn.started');
      expect(kinds).toEqual(expect.arrayContaining(['tool.started', 'tool.finished', 'done']));
      expect(events[0]).toMatchObject({ contextWindow: 16_384, model: 'llama-cpp:local' });

      // Both rounds went to llama.cpp's own chat layer, the second carrying
      // the tool's result, as llama-server receives them on a desktop.
      const [first, second] = requests();
      expect(first?.messages.at(-1)).toMatchObject({ role: 'user' });
      expect(second?.messages.at(-1)).toMatchObject({
        role: 'tool',
        content: expect.stringContaining('milk'),
      });
      expect(plugin.generate).not.toHaveBeenCalled();

      // The next turn replays the transcript exactly, so the engine can reuse its cache.
      const next = phone([() => answer('Milk and eggs.')]);
      const again = connectRuntime(next.plugin);
      try {
        await again.runTurn({
          ...turn([readNote()]),
          input: 'And again?',
          messages: result.transcript,
        });
        const replayed = next.requests()[0]!.messages.map((message) => message.role);
        expect(replayed.slice(1)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
      } finally {
        await again.close();
      }
    } finally {
      await app.close();
    }
  });

  it('lists tool turns only for a llama.cpp model with structured chat and a roomy window', async () => {
    const roomy = connectRuntime(phone([]).plugin);
    const small = connectRuntime(phone([], { contextTokens: 4096 }).plugin);
    const unmeasured = connectRuntime(phone([], { contextTokens: undefined }).plugin);
    const legacy = connectRuntime(phone([], { structuredChat: false }).plugin);
    try {
      expect((await roomy.models()).data[0]).toMatchObject({
        launch_context_window: 16_384,
        tool_loop: { supported: true, transcript: 'wire', reliability: 'unverified' },
      });
      for (const app of [small, unmeasured, legacy])
        expect((await app.models()).data[0]).not.toHaveProperty('tool_loop');
      await expect(small.runTurn(turn([readNote()]))).rejects.toMatchObject({
        code: 'tool_loop_not_supported',
      });
    } finally {
      await Promise.all([roomy.close(), small.close(), unmeasured.close(), legacy.close()]);
    }
  });

  it('refuses a tool named like one of Gezel’s own before touching the engine', async () => {
    const { plugin } = phone([() => answer('never')]);
    const app = connectRuntime(plugin);
    try {
      await expect(
        app.runTurn(turn([{ ...readNote(), name: 'write_file' }])),
      ).rejects.toMatchObject({ code: 'tool_name_reserved' });
      expect(plugin.chat).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('holds the engine for the whole turn, between rounds too', async () => {
    let answerTool!: (text: string) => void;
    const { plugin } = phone([
      () => toolCall('call_1', 'read_note', { path: 'Todo.md' }),
      () => answer('Done.'),
    ]);
    const app = connectRuntime(plugin);
    try {
      const running = app.runTurn(
        turn([
          readNote(
            () =>
              new Promise<string>((resolve) => {
                answerTool = resolve;
              }),
          ),
        ]),
      );
      // The model has asked for a note and waits on the app: no request is
      // running on the engine now, yet nothing else may take it.
      await vi.waitFor(() => expect(answerTool).toBeTypeOf('function'));
      await expect(
        app.chat({ model: 'llama-cpp:local', messages: [{ role: 'user', content: 'Hi' }] }),
      ).rejects.toMatchObject({ code: 'busy' });
      const other = connectRuntime(plugin);
      await expect(other.runTurn(turn([readNote()]))).rejects.toMatchObject({
        code: 'turn_busy',
      });
      await other.close();

      answerTool('1: - [ ] milk');
      await expect(running).resolves.toMatchObject({ text: 'Done.' });
      // Let go once it ended.
      await expect(
        app.chat({ model: 'llama-cpp:local', messages: [{ role: 'user', content: 'Hi' }] }),
      ).resolves.toBeDefined();
    } finally {
      await app.close();
    }
  });

  it('stops a turn while a tool runs and still returns what it had done', async () => {
    const { plugin } = phone([
      () => toolCall('call_1', 'read_note', { path: 'Todo.md' }),
      () => answer('never reached'),
    ]);
    const app = connectRuntime(plugin);
    const controller = new AbortController();
    const toolSignal = { aborted: false };
    try {
      const running = app.runTurn(
        turn([
          readNote(
            (_args, context) =>
              new Promise<string>((resolve) => {
                context.signal.addEventListener('abort', () => {
                  toolSignal.aborted = true;
                  resolve('late');
                });
                controller.abort();
              }),
          ),
        ]),
        { signal: controller.signal },
      );
      const result = await running;
      expect(result.finishReason).toBe('cancelled');
      expect(result.complete).toBe(false);
      expect(result.transcript[0]).toMatchObject({ role: 'user' });
      expect(toolSignal.aborted).toBe(true);
      expect(plugin.chat).toHaveBeenCalledTimes(1);

      // The engine is free again.
      const next = await app.runTurn({
        ...turn([]),
        input: 'Hello',
      });
      expect(next.finishReason).toBe('stop');
    } finally {
      await app.close();
    }
  });

  it('tunes a downloaded catalog model as the desktop does', async () => {
    const entry = mobileCatalog.find((model) => model.tuning?.sampling?.topK !== undefined)!;
    const { plugin, requests } = phone([() => answer('Hello.')], {
      source: { ...entry.source, sizeBytes: entry.approxSizeBytes },
    });
    const app = connectRuntime(plugin);
    try {
      await app.runTurn({ ...turn([readNote()]), input: 'Hello' });
      expect(requests()[0]).toMatchObject({ top_k: entry.tuning!.sampling!.topK });
    } finally {
      await app.close();
    }
  });
});
