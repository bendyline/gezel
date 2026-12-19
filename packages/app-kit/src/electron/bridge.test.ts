import { describe, expect, it } from 'vitest';
import type { ModelLibrary } from '../port/library.js';
import type { AiHost, AiProgress, AiStatus } from '../port/types.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import { createFakeModelLibrary, fakeLibraryModel } from '../testing/fake-library.js';
import { aiChannels } from './channels.js';
import { type IpcMainEventLike, registerAiHostIpc } from './main.js';
import { createAiHostBridge } from './preload.js';

type Listener = (event: unknown, ...args: unknown[]) => void;

/** One renderer: its `webContents` as main sees it, and its `ipcRenderer`. */
class FakeRenderer {
  private destroyed = false;
  private readonly lifecycle = new Map<string, Array<() => void>>();
  private readonly listeners = new Map<string, Set<Listener>>();
  readonly webContents;
  readonly ipcRenderer;

  constructor(
    readonly id: number,
    private readonly ipc: FakeIpcMain,
    readonly trusted = true,
  ) {
    const renderer = this;
    this.webContents = {
      id,
      send(channel: string, ...args: unknown[]) {
        // Electron serializes every message: nothing but data crosses.
        const cloned = structuredClone(args);
        for (const listener of [...(renderer.listeners.get(channel) ?? [])])
          listener({}, ...cloned);
      },
      isDestroyed: () => renderer.destroyed,
      once: (event: string, listener: () => void) => renderer.addLifecycle(event, listener),
      on: (event: string, listener: () => void) => renderer.addLifecycle(event, listener),
    };
    this.ipcRenderer = {
      invoke: (channel: string, ...args: unknown[]) => renderer.ipc.invoke(renderer, channel, args),
      on(channel: string, listener: Listener) {
        let set = renderer.listeners.get(channel);
        if (!set) {
          set = new Set();
          renderer.listeners.set(channel, set);
        }
        set.add(listener);
      },
      removeListener(channel: string, listener: Listener) {
        renderer.listeners.get(channel)?.delete(listener);
      },
    };
  }

  private addLifecycle(event: string, listener: () => void) {
    const list = this.lifecycle.get(event) ?? [];
    list.push(listener);
    this.lifecycle.set(event, list);
  }

  emit(event: 'destroyed' | 'did-navigate' | 'render-process-gone') {
    if (event === 'destroyed') this.destroyed = true;
    for (const listener of this.lifecycle.get(event) ?? []) listener();
  }

  listenerCount(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0;
  }
}

class FakeIpcMain {
  readonly handlers = new Map<string, (event: IpcMainEventLike, ...args: unknown[]) => unknown>();
  handle(channel: string, listener: (event: IpcMainEventLike, ...args: unknown[]) => unknown) {
    if (this.handlers.has(channel)) throw new Error(`second handler for ${channel}`);
    this.handlers.set(channel, listener);
  }
  removeHandler(channel: string) {
    this.handlers.delete(channel);
  }
  async invoke(renderer: FakeRenderer, channel: string, args: unknown[]) {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for '${channel}'`);
    // Electron's event carries the sender frame the app's trust check reads; this one says outright.
    const event: IpcMainEventLike & { trusted: boolean } = {
      sender: renderer.webContents,
      trusted: renderer.trusted,
    };
    const result = await handler(event, ...structuredClone(args));
    return structuredClone(result);
  }
}

function bridged(host: AiHost) {
  const ipcMain = new FakeIpcMain();
  const renderers: FakeRenderer[] = [];
  const registration = registerAiHostIpc({
    host,
    ipcMain,
    isTrustedSender: (event) => (event as unknown as { trusted: boolean }).trusted,
    renderers: () => renderers.map((renderer) => renderer.webContents),
  });
  const open = (trusted = true) => {
    const renderer = new FakeRenderer(renderers.length + 1, ipcMain, trusted);
    renderers.push(renderer);
    return {
      renderer,
      ai: createAiHostBridge({ ipcRenderer: renderer.ipcRenderer, appName: 'Sentinel' }),
    };
  };
  return { ipcMain, open, registration };
}

const download = {
  id: 'llama-cpp:gemma',
  label: 'Gemma',
  contextWindow: null,
  downloadBytes: 5_000_000_000,
  state: 'download-required' as const,
  fit: null,
  score: null,
  recommended: true,
};

describe('Electron bridge', () => {
  it('carries the host’s answers and pushes its status to every renderer', async () => {
    const host = createFakeAiHost();
    const { open } = bridged(host);
    const first = open();
    const second = open();
    expect(await first.ai.status()).toEqual({ kind: 'unavailable', reason: 'opt-out' });
    const seen: AiStatus[] = [];
    second.ai.onStatus((status) => seen.push(status));
    const preferences = await first.ai.setPreferences({ enabled: true });
    expect(preferences).toEqual({ enabled: true, model: null });
    expect(seen.at(-1)).toMatchObject({ kind: 'ready', provider: { mode: 'hosted' } });
    expect(await first.ai.models()).toEqual({ ok: true, value: [] });
    expect(await first.ai.providerInstalled()).toBe(false);
  });

  it('refuses a call from a page the app does not trust', async () => {
    const { open } = bridged(createFakeAiHost());
    const stranger = open(false);
    await expect(stranger.ai.getPreferences()).rejects.toThrow(/untrusted/);
  });

  it('refuses a preference patch it cannot bound', async () => {
    const { open } = bridged(createFakeAiHost());
    const { ai } = open();
    await expect(
      ai.setPreferences({ enabled: true, notes: { nested: true } } as never),
    ).rejects.toThrow(/Invalid AI preferences/);
  });

  it('streams a model install to the renderer that started it, ending once', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      availableModels: [download],
      installs: 'manual',
    });
    const { open } = bridged(host);
    const { ai } = open();
    if (!ai.installModel || !ai.availableModels) throw new Error('downloads missing');
    expect(await ai.availableModels()).toEqual({ ok: true, value: [download] });
    const progress: AiProgress[] = [];
    const handle = ai.installModel(download.id, (event) => progress.push(event));
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.progressInstall(download.id, {
      phase: 'downloading',
      message: 'Downloading',
      percent: 30,
    });
    host.finishInstall(download.id);
    const result = await handle.done;
    expect(result).toMatchObject({ ok: true, value: { id: download.id, local: true } });
    expect(progress).toEqual([{ phase: 'downloading', message: 'Downloading', percent: 30 }]);
  });

  it('cancels a renderer’s installs when it navigates away', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      availableModels: [download],
      installs: 'manual',
    });
    const { open } = bridged(host);
    const { ai, renderer } = open();
    const handle = ai.installModel?.(download.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderer.emit('did-navigate');
    expect(await handle?.done).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(renderer.listenerCount(aiChannels().installEvent)).toBe(0);
  });

  it('lets one renderer cancel only its own installs', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      availableModels: [download],
      installs: 'manual',
    });
    const { ipcMain, open } = bridged(host);
    const owner = open();
    const other = open();
    const handle = owner.ai.installModel?.(download.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The other renderer guesses the id: main scopes ids by sender, so nothing happens.
    const ownerIds = [...ipcMain.handlers.keys()];
    expect(ownerIds).toContain(aiChannels().installCancel);
    await other.renderer.ipcRenderer.invoke(aiChannels().installCancel, 'model-guess-1');
    host.finishInstall(download.id);
    expect(await handle?.done).toMatchObject({ ok: true });
  });

  it('ends an install with an error when main answers something unreadable', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      availableModels: [download],
      installs: 'manual',
    });
    const { open } = bridged(host);
    const { renderer } = open();
    let requestId = '';
    const ai = createAiHostBridge({
      appName: 'Sentinel',
      ipcRenderer: {
        ...renderer.ipcRenderer,
        invoke: (channel: string, ...args: unknown[]) => {
          if (channel === aiChannels().installStart) requestId = String(args[0]);
          return renderer.ipcRenderer.invoke(channel, ...args);
        },
      },
    });
    const handle = ai.installModel?.(download.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const channel = aiChannels().installEvent;
    // Another request's event is not this one's business.
    renderer.webContents.send(channel, {
      requestId: 'someone-else',
      event: { kind: 'done', model: {} },
    });
    renderer.webContents.send(channel, { requestId, event: { kind: 'done', model: { id: '' } } });
    expect(await handle?.done).toEqual({
      ok: false,
      error: {
        code: 'unknown',
        message: 'Sentinel received model download progress it could not read. Try again.',
      },
    });
    expect(renderer.listenerCount(channel)).toBe(0);
  });

  it('omits model downloads when the app has none', async () => {
    const { open } = bridged(createFakeAiHost({ modelDownloads: false }));
    const renderer = open().renderer;
    const ai = createAiHostBridge({ ipcRenderer: renderer.ipcRenderer, modelDownloads: false });
    expect(ai.availableModels).toBeUndefined();
    expect(ai.installModel).toBeUndefined();
  });

  it('removes its handlers and cancels installs when disposed', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      availableModels: [download],
      installs: 'manual',
    });
    const { ipcMain, open, registration } = bridged(host);
    const handle = open().ai.installModel?.(download.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    registration.dispose();
    expect(ipcMain.handlers.size).toBe(0);
    expect(await handle?.done).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });
});

describe('Electron bridge: knowledge', () => {
  const catalog = {
    id: 'science',
    name: 'Science',
    description: 'Science reference',
    version: '1',
    installedVersion: null,
    enabled: false,
    updateAvailable: false,
    downloadBytes: null,
    documents: null,
    state: 'available' as const,
    percent: null,
    message: null,
  };

  it('carries catalog state and actions, and null answers that mean “none”', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      knowledge: { catalogs: [catalog], found: null, articles: null },
    });
    const { ai } = bridged(host).open();
    expect(await ai.knowledge?.state()).toEqual({
      ok: true,
      value: { catalogs: [catalog], improvement: null },
    });
    expect(await ai.knowledge?.update({ action: 'install', catalogId: 'science' })).toEqual({
      ok: true,
      value: null,
    });
    expect(host.knowledgeActions).toEqual([{ action: 'install', catalogId: 'science' }]);
    expect(await ai.knowledge?.find?.('roses')).toEqual({ ok: true, value: null });
    expect(await ai.knowledge?.search?.('roses')).toEqual({ ok: true, value: null });
  });

  it('refuses a malformed action in the preload, before main sees it', async () => {
    const host = createFakeAiHost({ preferences: { enabled: true }, knowledge: {} });
    const { ai } = bridged(host).open();
    expect(await ai.knowledge?.update({ action: 'prepare-reranker' } as never)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    });
    expect(host.knowledgeActions).toEqual([]);
  });

  it('gives each window its own knowledge calls and releases them when it closes', async () => {
    const owners: string[] = [];
    const released: string[] = [];
    const host = createFakeAiHost({ preferences: { enabled: true }, knowledge: {} });
    const scoped = Object.assign(host, {
      knowledgeFor(owner: string) {
        owners.push(owner);
        return host.knowledge;
      },
      release(owner: string) {
        released.push(owner);
      },
    });
    const { open } = bridged(scoped);
    const window = open();
    await window.ai.knowledge?.state();
    expect(owners).toEqual(['renderer:1']);
    window.renderer.emit('destroyed');
    expect(released).toEqual(['renderer:1']);
  });

  it('answers unsupported when main’s host offers no knowledge', async () => {
    const { ai } = bridged(createFakeAiHost({ preferences: { enabled: true } })).open();
    expect(await ai.knowledge?.state()).toMatchObject({
      ok: false,
      error: { code: 'unsupported' },
    });
  });
});

describe('Electron bridge: chat and tool turns', () => {
  const request = {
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
  };

  it('streams a chat to the window that asked, ending it once', async () => {
    const host = createFakeAiHost({ preferences: { enabled: true }, reply: () => 'Hello there' });
    const { open } = bridged(host);
    const asker = open();
    const other = open();
    const seen: string[] = [];
    const handle = asker.ai.chat?.(
      { messages: [{ role: 'user', content: 'Hi' }], purpose: 'chat' },
      (event) => seen.push(event.kind),
    );
    expect(await handle?.done).toMatchObject({ ok: true, value: { text: 'Hello there' } });
    expect(seen).toEqual(['delta', 'delta', 'done']);
    expect(other.renderer.listenerCount('gezel-ai:chat:event')).toBe(0);
    expect(asker.renderer.listenerCount('gezel-ai:chat:event')).toBe(0);
  });

  it('refuses a chat it cannot bound with an error event, not a rejection', async () => {
    const { open } = bridged(createFakeAiHost({ preferences: { enabled: true } }));
    const { ai } = open();
    const handle = ai.chat?.({ messages: [], purpose: 'chat' }, () => undefined);
    expect(await handle?.done).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
  });

  it('runs a tool turn’s tools in the window that started it', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      turn: async (_request, run) => {
        const result = await run.call('read_note', { path: 'todo.md' });
        run.delta(`It says: ${result.text}`);
        return `It says: ${result.text}`;
      },
    });
    const { ai } = bridged(host).open();
    const calls: unknown[] = [];
    const handle = ai.runTurn?.(request, {
      onEvent: () => undefined,
      async onToolCall(call) {
        calls.push({ name: call.name, arguments: call.arguments, ordinal: call.ordinal });
        return { text: 'Milk, eggs.' };
      },
    });
    expect(await handle?.done).toMatchObject({
      ok: true,
      value: {
        text: 'It says: Milk, eggs.',
        append: [
          { role: 'user', content: 'What is on my list?' },
          { role: 'assistant', content: 'It says: Milk, eggs.' },
        ],
      },
    });
    expect(calls).toEqual([{ name: 'read_note', arguments: { path: 'todo.md' }, ordinal: 1 }]);
  });

  it('answers a tool still running when its window closes, and stops the turn', async () => {
    let toolResult: unknown;
    const host = createFakeAiHost({
      preferences: { enabled: true },
      turn: async (_request, run) => {
        toolResult = await run.call('read_note', {});
        return 'late';
      },
    });
    const { open } = bridged(host);
    const window = open();
    let toolStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    window.ai.runTurn?.(request, {
      onEvent: () => undefined,
      onToolCall: () => {
        toolStarted();
        return new Promise(() => undefined);
      },
    });
    await started;
    window.renderer.emit('destroyed');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toolResult).toEqual({
      text: 'The tool did not finish: its window was closed.',
      isError: true,
    });
  });

  it('passes a stop to the tool when the host stops waiting for it', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      turn: async (_request, run) => {
        await run.call('read_note', {});
        return '';
      },
    });
    const { ai } = bridged(host).open();
    let stopped = false;
    let toolStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    const handle = ai.runTurn?.(request, {
      onEvent: () => undefined,
      onToolCall: (call) =>
        new Promise((resolve) => {
          call.onCancel(() => {
            stopped = true;
            resolve({ text: 'stopped', isError: true });
          });
          toolStarted();
        }),
    });
    await started;
    handle?.cancel();
    expect(await handle?.done).toMatchObject({ ok: true, value: { finishReason: 'cancelled' } });
    expect(stopped).toBe(true);
  });
});

describe('the model library across the bridge', () => {
  it('reaches every window, refuses strangers and outlives the window that started a download', async () => {
    const library = createFakeModelLibrary([fakeLibraryModel({ id: 'llama-cpp:a' })]);
    const ipc = new FakeIpcMain();
    const windows = [new FakeRenderer(1, ipc), new FakeRenderer(2, ipc)] as const;
    const stranger = new FakeRenderer(3, ipc, false);
    const bridge = registerAiHostIpc({
      host: createFakeAiHost({ library }),
      ipcMain: ipc,
      isTrustedSender: ({ sender }) => sender.id !== 3,
      renderers: () => windows.map(({ webContents }) => webContents),
    });
    const of = ({ ipcRenderer }: FakeRenderer) =>
      createAiHostBridge({ ipcRenderer }).library as ModelLibrary;
    const [first, second] = [of(windows[0]), of(windows[1])];
    const heard: unknown[] = [];
    const stop = second.onChange((change) => heard.push(change));

    expect(await first.add('llama-cpp:a')).toEqual({ ok: true, value: null });
    expect(heard).toEqual([{ kind: 'models' }]);
    windows[0].emit('destroyed');
    const transfer = { phase: 'downloading', bytesDone: 1, bytesTotal: 4, percent: 25 } as const;
    library.progress('llama-cpp:a', transfer);
    expect(heard.at(-1)).toEqual({ kind: 'progress', id: 'llama-cpp:a', transfer });
    expect(library.calls).toEqual(['add llama-cpp:a']);
    expect(await second.list()).toMatchObject({
      ok: true,
      value: [{ id: 'llama-cpp:a', state: 'downloading' }],
    });

    library.refuseNext({ code: 'rate-limited', message: 'Busy.' });
    expect(await second.remove('llama-cpp:a')).toMatchObject({ error: { message: 'Busy.' } });
    expect(await second.remove('')).toMatchObject({ ok: false });
    expect(await of(stranger).remove('llama-cpp:a')).toMatchObject({ ok: false });
    expect(library.calls).toEqual(['add llama-cpp:a', 'remove llama-cpp:a']);

    stop();
    bridge.dispose();
    library.setModels([]);
    expect(heard).toHaveLength(2);
  });
});
