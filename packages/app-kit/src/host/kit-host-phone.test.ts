import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type EmbeddingConnection,
  GezelApp,
  GezelSdkError,
  type ModelListEntry,
  type ModelManager,
  createModelManager,
} from '@bendyline/gezel-app-sdk/browser';
import { describe, expect, it } from 'vitest';
import type { AiChatEvent, AiTurnEvent } from '../port/chat.js';
import type { AiPreferences } from '../port/types.js';
import { type KitConnector, createKitHost } from './kit-host.js';

/**
 * A phone runs the kit's host in the app's own webview, over Gezel's
 * Capacitor runtime: no Electron bridge, no Gezel of the person's own to
 * find, one engine, and a runtime that refuses what a model does not list.
 * These tests drive the host over the SDK pieces a phone uses (`GezelApp` in
 * portable mode over an in-process fetch, the SDK's model manager and its
 * `knowledgeContext`), with an engine that answers and refuses as
 * `@bendyline/gezel-capacitor`'s transport does, so a desktop-only
 * assumption in the host fails here.
 */

const ORIGIN = 'https://gezel.native.invalid';
const TOKEN = 'native-token';
const INSTALLED = 'llama-cpp:qwen3-1.7b';
const APPLE = 'apple-foundation-models:apple-foundation-models';
const CATALOG = 'catalog:gemma-4-e2b';
const DOWNLOADED = 'llama-cpp:gemma-4-e2b';
const BASE_OPTIONS = ['model', 'messages', 'stream', 'max_tokens'];
const PREFERENCES_KEY = 'ai-preferences';

/** A model as the phone runtime's `listModels` reports it. */
function phoneModel(id: string, extra: Record<string, unknown> = {}): ModelListEntry {
  return {
    id,
    object: 'model',
    created: 0,
    owned_by: 'llama-cpp',
    name: id.slice(id.indexOf(':') + 1),
    locality: 'on-device',
    preparation: 'app-download',
    availability: 'available',
    context_window: 8_192,
    max_output_tokens: 2_048,
    default_output_tokens: 1_024,
    supported_options: BASE_OPTIONS,
    ...extra,
  } as ModelListEntry;
}

class PhoneModels {
  downloaded = false;
  readonly prepared: Array<{ id: string; allowDownload: boolean | undefined }> = [];

  listing(): ModelListEntry[] {
    return [
      phoneModel(INSTALLED, {
        supported_options: [...BASE_OPTIONS, 'temperature', 'reasoning_effort'],
        tool_loop: { supported: true, transcript: 'wire', max_tools: 8, reliability: 'unverified' },
      }),
      phoneModel(APPLE, {
        owned_by: 'apple-foundation-models',
        name: 'Apple Foundation Models',
        preparation: 'system-settings',
        context_window: 4_096,
        max_output_tokens: 1_024,
      }),
      this.downloaded
        ? phoneModel(DOWNLOADED, { aliases: [CATALOG] })
        : phoneModel(CATALOG, {
            name: 'Gemma 4 E2B',
            availability: 'download-required',
            download_bytes: 1_500_000_000,
            reason_code: 'model_download_required',
            unavailable_reason: 'Prepare this model to use it',
            recovery_actions: ['prepare'],
          }),
    ];
  }

  /** A fresh manager per connection, as `connectEmbeddingRuntime` makes one. */
  create(): ModelManager {
    return createModelManager({
      cancellation: 'download',
      list: async () => this.listing(),
      prepare: async (id, options) => {
        this.prepared.push({ id, allowDownload: options.allowDownload });
        options.onProgress?.({
          phase: 'downloading',
          message: 'Preparing Gemma 4 E2B',
          bytesWritten: 750_000_000,
          totalBytes: 1_500_000_000,
        });
        this.downloaded = true;
        return DOWNLOADED;
      },
    });
  }
}

interface Reply {
  readonly pieces: readonly string[];
  readonly hold?: Promise<void>;
}

const CHAT_KEYS = [
  'model',
  'messages',
  'stream',
  'max_tokens',
  'stream_options',
  'temperature',
  'reasoning_effort',
];
const TURN_ID = 'turn-0001-abcd';

/** Answers the routes the phone's transport serves, and refuses what it refuses. */
class PhoneEngine {
  readonly chats: Array<Record<string, unknown>> = [];
  readonly turns: Array<Record<string, unknown>> = [];
  readonly toolResults: unknown[] = [];
  reply: Reply = { pieces: ['Hello', ' from the phone.'] };
  /** Requests running now, and the most at once: the phone has one engine. */
  running = 0;
  mostAtOnce = 0;
  private turnStream: ReadableStreamDefaultController<Uint8Array> | null = null;
  private endTurn: () => void = () => undefined;
  private readonly encoder = new TextEncoder();

  constructor(private readonly models: PhoneModels) {}

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== ORIGIN || request.headers.get('authorization') !== `Bearer ${TOKEN}`)
      throw new GezelSdkError('Unknown native connection', { code: 'unauthorized' });
    if (request.method === 'POST' && url.pathname === '/v1/chat/completions')
      return this.chat(request);
    if (request.method === 'POST' && url.pathname === '/v1/turns') return this.turn(request);
    if (request.method === 'POST' && url.pathname === `/v1/turns/${TURN_ID}/tool-results`) {
      this.toolResults.push(await request.json());
      this.send(this.turnStream, { type: 'delta', content: 'Milk.' });
      this.send(this.turnStream, {
        type: 'done',
        finishReason: 'stop',
        text: 'Milk.',
        usage: null,
        transcript: {
          append: [
            { role: 'user', content: 'What is on my list?' },
            { role: 'assistant', content: 'Milk.' },
          ],
          complete: true,
        },
      });
      this.turnStream?.close();
      this.endTurn();
      return new Response(null, { status: 204 });
    }
    throw new GezelSdkError('This operation is unavailable in the on-device text runtime', {
      code: 'unsupported_capability',
    });
  };

  private begin(): () => void {
    this.running += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.running);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.running -= 1;
    };
  }

  private send(
    controller: ReadableStreamDefaultController<Uint8Array> | null,
    data: unknown,
  ): void {
    controller?.enqueue(
      this.encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`),
    );
  }

  private async chat(request: Request): Promise<Response> {
    const body = (await request.json()) as Record<string, unknown>;
    this.chats.push(body);
    const model = this.models.listing().find((entry) => entry.id === body.model);
    const options = model?.supported_options ?? [];
    // As the runtime's `prepareChat` refuses them.
    if (
      Object.keys(body).some((key) => !CHAT_KEYS.includes(key)) ||
      ['temperature', 'reasoning_effort'].some((key) => key in body && !options.includes(key))
    )
      throw new GezelSdkError('The native text runtime does not support this request option', {
        code: 'unsupported_capability',
      });
    if (
      typeof body.max_tokens === 'number' &&
      model?.max_output_tokens !== undefined &&
      body.max_tokens > model.max_output_tokens
    )
      throw new GezelSdkError('Token budget is outside the provider limits', {
        code: 'invalid_request',
      });
    const messages = body.messages as Array<{ role: string }>;
    if (messages.some((message, index) => message.role === 'system' && index !== 0))
      throw new GezelSdkError('Invalid conversation', { code: 'invalid_request' });

    const end = this.begin();
    const { pieces, hold } = this.reply;
    const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) => ({
      id: `chat-${this.chats.length}`,
      object: 'chat.completion.chunk',
      created: 0,
      model: body.model,
      choices,
      ...extra,
    });
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        request.signal.addEventListener(
          'abort',
          () => {
            end();
            try {
              controller.error(new DOMException('The operation was aborted', 'AbortError'));
            } catch {
              // Already closed.
            }
          },
          { once: true },
        );
        void (async () => {
          this.send(
            controller,
            chunk([], {
              gezel_progress: {
                phase: 'prefill',
                percent: 40,
                outputTokens: null,
                tokensPerSecond: null,
              },
            }),
          );
          for (const piece of pieces) {
            this.send(
              controller,
              chunk([
                { index: 0, delta: { role: 'assistant', content: piece }, finish_reason: null },
              ]),
            );
          }
          await hold;
          if (request.signal.aborted) return;
          this.send(controller, chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]));
          this.send(controller, '[DONE]');
          end();
          controller.close();
        })();
      },
      cancel: () => end(),
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }

  private async turn(request: Request): Promise<Response> {
    const body = (await request.json()) as Record<string, unknown>;
    this.turns.push(body);
    this.endTurn = this.begin();
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.turnStream = controller;
        this.send(controller, {
          type: 'turn.started',
          turnId: TURN_ID,
          protocol: 1,
          model: body.model,
          contextWindow: 8_192,
          maxOutputTokens: null,
          toolListing: 'full',
          history: { kept: 0, trimmed: 0, condensed: 0 },
        });
        this.send(controller, {
          type: 'tool.started',
          callId: 'c1',
          name: 'read_note',
          arguments: { path: 'Todo.md' },
          ordinal: 1,
          budgetChars: 9_000,
          timeoutMs: 60_000,
        });
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }
}

const CATALOG_STATE = {
  id: 'science',
  name: 'Science',
  description: 'Science reference',
  version: '1',
  installedVersion: '1',
  enabled: true,
  updateAvailable: false,
  downloadBytes: 1_000,
  documents: 20,
  state: 'installed' as const,
  percent: null,
  message: null,
};

/** The catalogs a phone keeps itself (`createMobileKnowledge`), with no article list. */
function phoneCatalogs() {
  const updates: unknown[] = [];
  const queries: unknown[] = [];
  const knowledge: NonNullable<EmbeddingConnection['knowledge']> = {
    state: async () => ({
      catalogs: [CATALOG_STATE],
      reranker: { ready: false, downloading: false, message: null },
      improvement: { downloadBytes: 23_000_000, downloading: false, percent: null },
    }),
    update: async (action) => {
      updates.push(action);
    },
    retrieve: async (query) => {
      queries.push(query);
      return {
        reranked: false,
        passages: [
          {
            uri: 'knowledge://bendyline/science/roses#p1',
            title: 'Roses',
            text: 'Roses are red.',
            catalogId: 'science',
            version: '1',
          },
        ],
      };
    },
  };
  return { knowledge, updates, queries };
}

function createPhone(enabled: boolean) {
  const models = new PhoneModels();
  const engine = new PhoneEngine(models);
  const catalogs = phoneCatalogs();
  // Preferences live in the webview's own storage, as strings.
  const storage = new Map<string, string>([
    [PREFERENCES_KEY, JSON.stringify({ enabled, model: null })],
  ]);
  const connects: boolean[] = [];
  const counts = { closes: 0 };
  // A phone has no Gezel of the person's own to find or forget: no `detect`, no `forget`.
  const connector: KitConnector = {
    async connect({ interactive }) {
      connects.push(interactive);
      const app = new GezelApp({
        baseUrl: ORIGIN,
        token: TOKEN,
        fetch: engine.fetch,
        responseFormat: 'portable',
      });
      const manager = models.create();
      const connection: EmbeddingConnection = {
        app,
        models: manager,
        knowledge: catalogs.knowledge,
        async close() {
          await manager.close();
          await app.close();
          counts.closes += 1;
        },
      };
      return { ...connection, mode: 'hosted' as const };
    },
  };
  const host = createKitHost({
    connector,
    preferences: {
      read: async () => JSON.parse(storage.get(PREFERENCES_KEY) ?? 'null') as AiPreferences,
      write: async (next) => {
        storage.set(PREFERENCES_KEY, JSON.stringify(next));
      },
    },
    // The phone has one engine.
    maxConcurrentChats: 1,
  });
  return { host, models, engine, catalogs, connects, counts };
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function readyPhone() {
  const phone = createPhone(true);
  await phone.host.start();
  await waitFor(async () => (await phone.host.status()).kind === 'ready', 'the phone to connect');
  return phone;
}

const hello = [{ role: 'user' as const, content: 'Hi' }];

describe('kit host on a phone', () => {
  it('connects silently with AI turned on, and loads or downloads nothing to do it', async () => {
    const phone = createPhone(false);
    await phone.host.start();
    expect(phone.connects).toEqual([]);
    expect(await phone.host.providerInstalled()).toBe(false);

    await phone.host.setPreferences({ enabled: true });
    await waitFor(async () => (await phone.host.status()).kind === 'ready', 'the phone to connect');
    expect(await phone.host.status()).toMatchObject({
      kind: 'ready',
      provider: { name: 'Gezel', mode: 'hosted' },
      model: { id: INSTALLED, local: true },
    });
    expect(phone.connects).toEqual([false]);
    expect(phone.models.prepared).toEqual([]);
    expect(phone.engine.chats).toEqual([]);
    await phone.host.dispose();
  });

  it('offers catalog downloads and reports the model a download installs', async () => {
    const phone = await readyPhone();
    const listed = await phone.host.models();
    expect(listed.ok && listed.value.map((model) => model.id)).toEqual([INSTALLED, APPLE]);
    expect(await phone.host.availableModels()).toMatchObject({
      ok: true,
      value: [{ id: CATALOG, downloadBytes: 1_500_000_000 }],
    });

    const progress: unknown[] = [];
    const install = phone.host.installModel(CATALOG, (event) => progress.push(event));
    // The phone installs a catalog download under an id of its own.
    expect(await install.done).toMatchObject({ ok: true, value: { id: DOWNLOADED, local: true } });
    expect(phone.models.prepared).toEqual([{ id: CATALOG, allowDownload: true }]);
    expect(progress).toContainEqual({
      phase: 'downloading',
      message: 'Preparing Gemma 4 E2B',
      percent: 50,
    });
    await phone.host.dispose();
  });

  it('streams a reply through the phone’s portable client', async () => {
    const phone = await readyPhone();
    const events: AiChatEvent[] = [];
    const handle = phone.host.chat(
      { messages: hello, purpose: 'chat', searchKnowledge: false },
      (event) => events.push(event),
    );
    expect(await handle.done).toEqual({
      ok: true,
      value: { text: 'Hello from the phone.', model: INSTALLED, finishReason: 'stop', usage: null },
    });
    expect(events.map((event) => event.kind)).toEqual(['progress', 'delta', 'delta', 'done']);
    expect(phone.engine.chats).toEqual([
      {
        model: INSTALLED,
        messages: hello,
        reasoning_effort: 'none',
        stream: true,
        stream_options: { include_usage: true, include_progress: true },
      },
    ]);
    await phone.host.dispose();
  });

  it('keeps a request within what its model lists, since the phone refuses the rest', async () => {
    const phone = await readyPhone();
    // Apple's model takes no sampling options.
    const chat = await phone.host.chat(
      { messages: hello, purpose: 'chat', model: APPLE, temperature: 0.2, searchKnowledge: false },
      () => undefined,
    ).done;
    expect(chat).toMatchObject({ ok: true, value: { model: APPLE } });
    // A local writing request defaults to the whole 8,192-token window; this
    // model's replies stop at 2,048.
    const write = await phone.host.chat(
      { messages: hello, purpose: 'write', searchKnowledge: false },
      () => undefined,
    ).done;
    expect(write).toMatchObject({ ok: true, value: { model: INSTALLED } });
    expect(phone.engine.chats[0]).not.toHaveProperty('temperature');
    expect(phone.engine.chats[0]).not.toHaveProperty('reasoning_effort');
    expect(phone.engine.chats[1]).toMatchObject({ max_tokens: 2_048 });
    await phone.host.dispose();
  });

  it('gives the phone’s one engine one request at a time', async () => {
    const phone = await readyPhone();
    let release: () => void = () => undefined;
    phone.engine.reply = {
      pieces: ['Part'],
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const first = phone.host.chat(
      { messages: hello, purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    await waitFor(() => phone.engine.running === 1, 'the first reply to start');
    const second = phone.host.chat(
      { messages: hello, purpose: 'chat', searchKnowledge: false },
      () => undefined,
    );
    const turn = phone.host.runTurn(
      { instructions: 'Help.', history: [], input: 'What is on my list?', tools: [] },
      { onEvent: () => undefined, onToolCall: async () => ({ text: '' }) },
    );
    release();
    expect(await first.done).toMatchObject({ ok: true, value: { text: 'Part' } });
    await Promise.all([second.done, turn.done]);
    expect(phone.engine.mostAtOnce).toBe(1);
    await phone.host.dispose();
  });

  it('runs a tool turn through the phone’s turn routes', async () => {
    const phone = await readyPhone();
    const events: AiTurnEvent[] = [];
    const calls: unknown[] = [];
    const handle = phone.host.runTurn(
      {
        instructions: 'Help.',
        history: [],
        input: 'What is on my list?',
        tools: [
          {
            name: 'read_note',
            description: 'Read a note.',
            parameters: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ],
      },
      {
        onEvent: (event) => events.push(event),
        async onToolCall(call) {
          calls.push({ name: call.name, arguments: call.arguments });
          return { text: 'Milk, eggs.' };
        },
      },
    );
    expect(await handle.done).toMatchObject({
      ok: true,
      value: { text: 'Milk.', model: INSTALLED, finishReason: 'stop', complete: true },
    });
    expect(calls).toEqual([{ name: 'read_note', arguments: { path: 'Todo.md' } }]);
    expect(phone.engine.turns[0]).toMatchObject({ model: INSTALLED, input: 'What is on my list?' });
    expect(phone.engine.toolResults).toEqual([
      expect.objectContaining({ callId: 'c1', ok: true, content: 'Milk, eggs.' }),
    ]);
    expect(events.at(-1)?.kind).toBe('done');
    await phone.host.dispose();
  });

  it('searches the catalogs a phone keeps, which offer no article list', async () => {
    const phone = await readyPhone();
    const { host, catalogs, engine } = phone;
    expect(await host.knowledge?.state()).toMatchObject({
      ok: true,
      value: {
        catalogs: [{ id: 'science', name: 'Science' }],
        improvement: { downloadBytes: 23_000_000, downloading: false },
      },
    });
    await host.knowledge?.update({ action: 'install', catalogId: 'science' });
    expect(catalogs.updates).toEqual([
      { action: 'install', catalogId: 'science' },
      { action: 'prepare-reranker' },
    ]);
    expect(await host.knowledge?.search?.('roses')).toEqual({ ok: true, value: null });

    const events: AiChatEvent[] = [];
    await host.chat(
      {
        messages: [
          { role: 'system', content: 'You help with notes.' },
          { role: 'user', content: 'Tell me about roses.' },
        ],
        purpose: 'chat',
        knowledgeCitations: true,
      },
      (event) => events.push(event),
    ).done;
    expect(catalogs.queries).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'knowledge',
      knowledge: {
        outcome: 'used',
        sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
      },
    });
    // The phone takes one system message, first: the passages join it.
    const sent = engine.chats.at(-1)?.messages as Array<{ role: string }>;
    expect(sent.map((message) => message.role)).toEqual(['system', 'user']);
    await host.dispose();
  });

  it('closes the connection when AI is turned off, which frees the engine', async () => {
    const phone = await readyPhone();
    await phone.host.setPreferences({ enabled: false });
    expect(phone.counts.closes).toBe(1);
    expect(await phone.host.status()).toEqual({ kind: 'unavailable', reason: 'opt-out' });
    await phone.host.dispose();
    expect(phone.counts.closes).toBe(1);
  });
});

const SOURCE = fileURLToPath(new URL('..', import.meta.url));
/** Node and Electron APIs a phone webview lacks, as code rather than prose. */
const NOT_IN_A_WEBVIEW = [
  /from ['"]node:/,
  /from ['"]electron['"]/,
  /\brequire\(/,
  /\bprocess\.[a-z]/,
  /\bBuffer\b/,
  /\b__dirname\b/,
];

async function sourceFiles(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const child = join(path, entry.name);
      if (entry.isDirectory()) return sourceFiles(child);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [child] : [];
    }),
  );
  return files.flat();
}

describe('the parts a phone loads', () => {
  it('use nothing a webview lacks', async () => {
    const files = [
      ...(await sourceFiles(join(SOURCE, 'port'))),
      ...(await sourceFiles(join(SOURCE, 'host'))),
      ...(await sourceFiles(join(SOURCE, 'react'))),
      ...['index.ts', 'host.ts', 'react.ts'].map((name) => join(SOURCE, name)),
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      for (const pattern of NOT_IN_A_WEBVIEW) {
        if (pattern.test(text)) offenders.push(`${file.slice(SOURCE.length)}: ${pattern}`);
      }
    }
    expect(files.length).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });
});
