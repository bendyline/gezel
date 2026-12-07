import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

/**
 * Ollama's name reads as local, but its address can be another computer and
 * its `-cloud` models answer from Ollama's servers. Camera pictures, photo
 * locations, private memories and self-starting night work used to go by the
 * name alone; they now ask the same question as kept connection data. These
 * are the ChatManager answers every one of those checks reads.
 */

let home: string;
let store: Store;
let manager: ChatManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-ollama-address-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  await store.updateGezelSettings('ada', { provider: 'ollama', model: 'qwen3:8b' });
  manager = new ChatManager({
    store,
    events: new ChatEventBus(),
    memory: {} as unknown as MemoryManager,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
});

afterEach(async () => {
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
});

async function answers(): Promise<boolean[]> {
  const session = await manager.createSession({ gezelId: 'ada' });
  return [
    await manager.sessionRunsOnThisComputer(session.id),
    await manager.gezelRunsOnThisComputer('ada'),
    await manager.gezelRunsOnThisComputer('ada', { nightShift: true }),
  ];
}

describe('Ollama and what a turn may be shown', () => {
  it('counts Ollama on this computer as here', async () => {
    expect(await answers()).toEqual([true, true, true]);
    await store.writeConfig({ ollamaBaseUrl: 'http://127.0.0.1:11434' });
    expect(await answers()).toEqual([true, true, true]);
  });

  it('counts Ollama at another address as away', async () => {
    await store.writeConfig({ ollamaBaseUrl: 'http://192.168.1.20:11434' });
    expect(await answers()).toEqual([false, false, false]);
  });

  it('counts an Ollama-hosted model as away, wherever Ollama runs', async () => {
    await store.updateGezelSettings('ada', { model: 'gpt-oss:120b-cloud' });
    expect(await answers()).toEqual([false, false, false]);
  });

  it('judges night work by the night model', async () => {
    await store.writeConfig({
      nightShift: {
        modelOverride: { enabled: true, provider: 'ollama', model: 'gpt-oss:120b-cloud' },
      },
    });
    const [, day, night] = await answers();
    expect(day).toBe(true);
    expect(night).toBe(false);
  });
});
