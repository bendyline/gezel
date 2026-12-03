import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

const noopMemory = {
  save: async () => {},
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

describe('ChatManager — coordinator routing clamps on MLX', () => {
  // The prompt bytes under test do not depend on embeddings; loading the
  // embedder for the routing preview cost 12 s of this test's 14.6 s.
  beforeEach(() => {
    vi.stubEnv('GEZEL_DISABLE_EMBEDDINGS', '1');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('narrows the roster an MLX meester sees when a build request routes the turn', async () => {
    // The previous MLX server confined tool calls with a decode-time grammar,
    // so the clamp could narrow only what was callable and keep the prompt
    // byte-identical. oMLX enforces no tool grammar, so the clamp narrows the
    // rendered roster, as on every other engine; oMLX's content-keyed cache
    // reuses the prompt up to the roster and re-prefills the rest.
    const home = await mkdtemp(join(tmpdir(), 'gezel-mlx-meester-callable-'));
    const localStore = new Store({ home });
    await localStore.ensureLayout();
    await localStore.createGezel({ name: 'Mira', role: 'Meester' });
    await localStore.writeConfig({
      meesterGezelId: 'mira',
      provider: 'mlx',
      defaultModel: { mlx: 'gemma4-e4b-q4' },
    });
    const localMock = new MockProvider({ name: 'mlx' });
    const localMgr = new ChatManager({
      store: localStore,
      events: new ChatEventBus(),
      memory: noopMemory,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      providers: [['mlx', localMock]],
      catalog: new CatalogService(),
      secrets: new FileSecretStore(home),
    });
    try {
      const session = await localMgr.createSession({ gezelId: 'mira', projectId: 'default' });
      localMock.script('Happy to help.');
      await localMgr.send(session.id, 'What should we tackle first today?');
      localMock.script('Project is starting.');
      await localMgr.send(session.id, 'Can we build a tank combat game?');

      const [ordinary, routed] = localMock.calls.filter((c) => c.kind === 'create');
      expect(routed).toBeDefined();
      expect(ordinary!.opts!.toolAllowlist!.has('write_artifact')).toBe(true);
      // A small model routes through start_work by default.
      expect(routed!.opts!.toolAllowlist!.has('start_work')).toBe(true);
      expect(routed!.opts!.toolAllowlist!.has('write_artifact')).toBe(false);
      expect(ordinary!.opts!.callableToolRestriction).toBeUndefined();
      expect(routed!.opts!.callableToolRestriction).toBeUndefined();
    } finally {
      await localMgr.drainBackground();
      await localMgr.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});
