import { describe, it } from 'vitest';
import { type IpcMainEventLike, registerAiHostIpc } from '../electron/main.js';
import { createAiHostBridge } from '../electron/preload.js';
import { createKitHost } from '../host/kit-host.js';
import type { AiHost, AiPreferences } from '../port/types.js';
import { aiHostContract } from './contract.js';
import { createFakeAiHost } from './fake-host.js';

function kitHost(): AiHost {
  let preferences: AiPreferences = { enabled: false, model: null };
  const host = createKitHost({
    connector: {
      detect: async () => ({ installed: false, running: false, version: null, canHost: true }),
      connect: async () => ({
        mode: 'hosted' as const,
        models: {
          list: async () => [
            { id: 'llama-cpp:qwen3-4b', locality: 'on-device' as const },
            { id: 'llama-cpp:gemma', availability: 'download-required' as const },
          ],
          prepare: async (id: string) => {
            if (id === 'contract:no-such-model')
              throw Object.assign(new Error('nope'), { code: 'model_not_found' });
          },
        },
        close: async () => undefined,
      }),
    },
    preferences: {
      read: async () => preferences,
      write: async (next) => {
        preferences = next;
      },
    },
  });
  void host.start();
  return host;
}

/** A host reached over the Electron bridge, through an in-memory IPC that clones as Electron does. */
function overBridge(inner: AiHost): AiHost {
  const handlers = new Map<string, (event: IpcMainEventLike, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>();
  const webContents = {
    id: 1,
    send(channel: string, ...args: unknown[]) {
      for (const listener of [...(listeners.get(channel) ?? [])])
        listener({}, ...structuredClone(args));
    },
    isDestroyed: () => false,
    once: () => undefined,
    on: () => undefined,
  };
  registerAiHostIpc({
    host: inner,
    ipcMain: {
      handle: (channel, listener) => handlers.set(channel, listener),
      removeHandler: (channel) => handlers.delete(channel),
    },
    isTrustedSender: () => true,
    renderers: () => [webContents],
  });
  return createAiHostBridge({
    ipcRenderer: {
      async invoke(channel: string, ...args: unknown[]) {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`no handler for ${channel}`);
        return structuredClone(await handler({ sender: webContents }, ...structuredClone(args)));
      },
      on(channel, listener) {
        let set = listeners.get(channel);
        if (!set) {
          set = new Set();
          listeners.set(channel, set);
        }
        set.add(listener);
      },
      removeListener(channel, listener) {
        listeners.get(channel)?.delete(listener);
      },
    },
  });
}

describe.each([
  ['the fake host', () => createFakeAiHost()],
  ['the kit host', kitHost],
  ['the kit host over the Electron bridge', () => overBridge(kitHost())],
] as const)('AI host contract: %s', (_name, create) => {
  for (const check of aiHostContract({ create })) it(check.name, check.run);
});
