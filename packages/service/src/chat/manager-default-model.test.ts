import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatSession } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import type { LlamaCppModelManager } from '@bendyline/gezel-inference/internal/providers/llama-cpp/index';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { createRemotesRegistry } from '../remotes/registry.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager, effectiveSessionModel, effectiveSessionReasoningEffort } from './manager.js';

/**
 * A `config.defaultModel` pin can name weights that never landed — first-run
 * pins the hardware recommendation before the download, so an abandoned fetch
 * leaves the install pointing at a model no engine has. In a machine-service
 * install that id used to be forwarded verbatim to the broker, which answered
 * `model_not_loaded` on every turn, and the Settings picker that would repair it
 * stays hidden while only one model is installed. Sessions must reconcile the
 * pin against inventory instead.
 */

const noopMemory = {
  save: async () => {},
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

describe('effectiveSessionReasoningEffort', () => {
  const config = { defaultReasoningEffort: { 'llama-cpp': 'medium' } };

  it('keeps an effort chosen for this thread over the gezel and the install', () => {
    expect(
      effectiveSessionReasoningEffort({
        record: {
          providerName: 'llama-cpp',
          reasoningEffort: 'low',
          reasoningEffortSource: 'chosen',
        },
        frontmatterEffort: 'high',
        config,
      }),
    ).toBe('low');
  });

  it('follows the live settings over the default a thread was opened with', () => {
    const record = { providerName: 'llama-cpp' as const, reasoningEffort: 'low' };
    expect(effectiveSessionReasoningEffort({ record, frontmatterEffort: 'high', config })).toBe(
      'high',
    );
    expect(effectiveSessionReasoningEffort({ record, config })).toBe('medium');
    expect(effectiveSessionReasoningEffort({ record, config: {} })).toBe('low');
  });
});

describe('effectiveSessionModel', () => {
  const record = {
    providerName: 'llama-cpp' as const,
    model: 'historical-model',
  };

  it('uses the same live-default precedence for admission and inference', () => {
    expect(
      effectiveSessionModel({
        record,
        config: { defaultModel: { 'llama-cpp': 'current-default' } },
      }),
    ).toBe('current-default');
    expect(
      effectiveSessionModel({
        record,
        frontmatterModel: 'gezel-model',
        config: { defaultModel: { 'llama-cpp': 'current-default' } },
      }),
    ).toBe('gezel-model');
  });

  it('honors the Night Shift model ahead of the ordinary install default', () => {
    expect(
      effectiveSessionModel({
        record: { ...record, nightShift: true },
        config: {
          defaultModel: { 'llama-cpp': 'current-default' },
          nightShift: {
            enabled: true,
            modelOverride: {
              enabled: true,
              provider: 'llama-cpp',
              model: 'night-model',
            },
          },
        },
      }),
    ).toBe('night-model');
  });

  it('keeps an explicit capability route ahead of the ordinary install default', () => {
    expect(
      effectiveSessionModel({
        record: {
          ...record,
          model: 'routed-model',
          modelSource: 'capability-routing',
        },
        config: { defaultModel: { 'llama-cpp': 'current-default' } },
      }),
    ).toBe('routed-model');
    expect(
      effectiveSessionModel({
        record: {
          ...record,
          model: 'routed-model',
          modelSource: 'capability-routing',
        },
        frontmatterModel: 'gezel-model',
        config: { defaultModel: { 'llama-cpp': 'current-default' } },
      }),
    ).toBe('gezel-model');
  });
});

const GEMMA = {
  id: 'gemma4-e4b-q4',
  name: 'Gemma 4 (E4B, Q4)',
  approxSizeBytes: 4_275_373_792,
  installedAt: '2026-08-17T02:47:07.293Z',
  chatTemplatePresent: true,
};

/** A store holding exactly `installed`, mirroring the wild-caught inventory. */
function fakeModelStore(installed: Array<typeof GEMMA>) {
  const listInstalled = vi.fn(async () => installed);
  const resolveModel = vi.fn(async (id: string) => installed.find((m) => m.id === id) ?? null);
  return {
    listInstalled,
    resolveModel,
    store: { listInstalled, resolveModel } as unknown as LlamaCppModelManager,
  };
}

async function machineEngineManager(opts: {
  pinnedDefault?: string;
  installed: Array<typeof GEMMA>;
}) {
  const home = await mkdtemp(join(tmpdir(), 'gezel-default-model-'));
  const store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({
    provider: 'llama-cpp',
    firstRunCompleted: true,
    ...(opts.pinnedDefault ? { defaultModel: { 'llama-cpp': opts.pinnedDefault } } : {}),
  });
  const remotes = await createRemotesRegistry({ home });
  remotes.setEphemeral({
    remoteId: 'this-machine',
    baseUrl: 'https://127.0.0.1:6228',
    displayName: 'This Linux device',
    token: 'machine-token',
    pinnedIdentityKey: 'test-key',
    pinnedIdentityFingerprint: 'test-fingerprint',
    scopes: ['remote-inference', 'machine-models'],
    pairedAt: Date.now(),
    managed: 'machine-engine',
  });
  const models = fakeModelStore(opts.installed);
  const manager = new ChatManager({
    store,
    events: new ChatEventBus(),
    memory: noopMemory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    llamaCppModels: models.store,
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
  manager.setRemotesRegistry(remotes);
  manager.setMachineEngineRemoteResolver(() => 'this-machine');
  cleanups.push(async () => {
    await manager.shutdown();
    await rm(home, { recursive: true, force: true });
  });
  return { manager, store, models };
}

function sessionRecord(model: string): ChatSession {
  return {
    version: 1,
    id: 'session-1',
    gezelId: 'bastien',
    projectId: 'default',
    providerName: 'llama-cpp',
    model,
    title: 'New thread',
    providerState: {},
    messages: [],
    createdAt: '2026-08-17T13:05:15.551Z',
    lastActivityAt: '2026-08-17T13:05:15.551Z',
  };
}

describe('ChatManager — a default model whose weights never landed', () => {
  it('serves the installed model instead of forwarding the dead pin to the broker', async () => {
    const { manager } = await machineEngineManager({
      pinnedDefault: 'qwen3.6-27b-q8',
      installed: [GEMMA],
    });

    const provider = await manager.ensureProviderForSession(sessionRecord('qwen3.6-27b-q8'));

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
  });

  it('repins the install default so Settings and the engine pill stop disagreeing', async () => {
    const { manager, store } = await machineEngineManager({
      pinnedDefault: 'qwen3.6-27b-q8',
      installed: [GEMMA],
    });

    await manager.ensureProviderForSession(sessionRecord('qwen3.6-27b-q8'));

    expect((await store.readConfig()).defaultModel?.['llama-cpp']).toBe('gemma4-e4b-q4');
  });

  it('repins once per dead id however many sessions hit it', async () => {
    const { manager, models } = await machineEngineManager({
      pinnedDefault: 'qwen3.6-27b-q8',
      installed: [GEMMA],
    });

    await manager.ensureProviderForSession(sessionRecord('qwen3.6-27b-q8'));
    await manager.ensureProviderForSession(sessionRecord('qwen3.6-27b-q8'));

    // The second build reads the repaired config, so it resolves a live model
    // and never reaches the inventory listing at all.
    expect(models.listInstalled).toHaveBeenCalledTimes(1);
  });

  it("substitutes for a dead gezel pin without rewriting the user's frontmatter choice", async () => {
    const { manager, store } = await machineEngineManager({
      pinnedDefault: 'gemma4-e4b-q4',
      installed: [GEMMA],
    });

    const provider = await manager.ensureProviderForSession(sessionRecord('gemma4-e4b-q4'), {
      parsed: { frontmatter: { model: 'qwen3.8-27b-q4' } },
    });

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
    expect((await store.readConfig()).defaultModel?.['llama-cpp']).toBe('gemma4-e4b-q4');
  });

  it('passes the pin through untouched when there is nothing better to offer', async () => {
    const { manager, store } = await machineEngineManager({
      pinnedDefault: 'qwen3.6-27b-q8',
      installed: [],
    });

    // Nothing installed is the fresh-install state the download banner owns.
    // Substituting is impossible and rewriting the pin would erase the
    // recommendation the banner is waiting to fetch.
    const provider = await manager.ensureProviderForSession(sessionRecord('qwen3.6-27b-q8'));

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:qwen3.6-27b-q8');
    expect((await store.readConfig()).defaultModel?.['llama-cpp']).toBe('qwen3.6-27b-q8');
  });

  it('leaves a live pin alone without listing the inventory', async () => {
    const { manager, models } = await machineEngineManager({
      pinnedDefault: 'gemma4-e4b-q4',
      installed: [GEMMA],
    });

    const provider = await manager.ensureProviderForSession(sessionRecord('gemma4-e4b-q4'));

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
    expect(models.listInstalled).not.toHaveBeenCalled();
  });
});

describe('ChatManager.getProviderForModel — /v1 callers', () => {
  it('rejects an explicitly named missing model rather than silently swapping it', async () => {
    const { manager } = await machineEngineManager({
      pinnedDefault: 'gemma4-e4b-q4',
      installed: [GEMMA],
    });

    await expect(manager.getProviderForModel('llama-cpp', 'qwen3.6-27b-q8')).rejects.toThrow(
      /not available locally/i,
    );
  });

  it('says app turns cannot run on a local model it hands to the machine engine', async () => {
    const { manager } = await machineEngineManager({
      pinnedDefault: 'gemma4-e4b-q4',
      installed: [GEMMA],
    });

    const provider = await manager.getProviderForModel('llama-cpp', 'gemma4-e4b-q4');

    // The two answers must agree: `/v1/models` lists `tool_loop` from the
    // first, and `/v1/turns` refuses a provider without a tool executor.
    expect(provider.supportsToolExecutor).not.toBe(true);
    expect(manager.runsAppToolLoop('llama-cpp')).toBe(false);
    manager.setMachineEngineRemoteResolver(undefined);
    expect(manager.runsAppToolLoop('llama-cpp')).toBe(true);
  });

  it('reconciles the config default it falls back to', async () => {
    const { manager } = await machineEngineManager({
      pinnedDefault: 'qwen3.6-27b-q8',
      installed: [GEMMA],
    });

    const provider = await manager.getProviderForModel('llama-cpp');

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
  });
});

/**
 * A CLI home on a computer with the desktop app reached the machine engine
 * with no `defaultModel` and every turn failed "No llama-cpp model is selected
 * for the machine engine service" while the broker had a model ready
 * (2026-12-11 npm ship audit). A local engine falls back to an installed model
 * on its own; the machine route must too, by the same rule
 * (`unpinnedChatModel`), so `gezel model list` names the model turns use.
 */
describe('ChatManager — a machine-engine turn that names no model', () => {
  const QWEN = {
    ...GEMMA,
    id: 'qwen3.8-27b-q4',
    name: 'Qwen 3.8 (27B, Q4)',
    approxSizeBytes: 16_500_000_000,
    installedAt: '2026-11-02T10:00:00.000Z',
  };

  function unpinnedRecord(): ChatSession {
    return { ...sessionRecord('unused'), model: undefined };
  }

  it("runs the broker's first listed model instead of failing, and pins nothing", async () => {
    const { manager, store, models } = await machineEngineManager({ installed: [] });
    const inventory = vi.fn(async () => [QWEN, GEMMA]);
    manager.setMachineEngineModelInventory(inventory);

    const provider = await manager.ensureProviderForSession(unpinnedRecord());

    // The model `gezel model list` marks in use: the first in the listing.
    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:qwen3.8-27b-q4');
    expect(inventory).toHaveBeenCalledWith('llama-cpp');
    // The broker serves the turn, so its store decides, not this home's.
    expect(models.listInstalled).not.toHaveBeenCalled();
    // A choice for the turn, as the local engine makes one: first run and
    // Settings still own the pin.
    expect((await store.readConfig()).defaultModel?.['llama-cpp']).toBeUndefined();
  });

  it('chooses the same model for /v1 callers that name none', async () => {
    const { manager } = await machineEngineManager({ installed: [] });
    manager.setMachineEngineModelInventory(async () => [QWEN, GEMMA]);

    const provider = await manager.getProviderForModel('llama-cpp');

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:qwen3.8-27b-q4');
  });

  it('passes over a model imported from Hugging Face, even the newest one', async () => {
    // 2026-12-13: the newest install was an imported Qwen 2.5 7B, and every
    // CLI turn ran on it while `gezel model list` named another model.
    const imported = {
      ...GEMMA,
      id: 'hf-qwen2.5-7b-instruct-q4-k-m-cir4di',
      name: 'Qwen2.5 7B Instruct (Q4_K_M)',
      installedAt: '2026-12-01T10:00:00.000Z',
    };
    const { manager } = await machineEngineManager({ installed: [] });
    manager.setMachineEngineModelInventory(async () => [imported, QWEN, GEMMA]);

    const provider = await manager.ensureProviderForSession(unpinnedRecord());

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:qwen3.8-27b-q4');
  });

  it("reads this home's store when no broker inventory is attached", async () => {
    const { manager } = await machineEngineManager({ installed: [GEMMA] });

    const provider = await manager.ensureProviderForSession(unpinnedRecord());

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
  });

  it('leaves a pinned model alone without listing the broker', async () => {
    const { manager } = await machineEngineManager({
      pinnedDefault: 'gemma4-e4b-q4',
      installed: [GEMMA],
    });
    const inventory = vi.fn(async () => [GEMMA, QWEN]);
    manager.setMachineEngineModelInventory(inventory);

    const provider = await manager.ensureProviderForSession(unpinnedRecord());

    expect(provider.getEffectiveModelId?.()).toBe('llama-cpp:gemma4-e4b-q4');
    expect(inventory).not.toHaveBeenCalled();
  });

  it('says plainly that nothing is installed when the broker has no model', async () => {
    const { manager } = await machineEngineManager({ installed: [] });
    manager.setMachineEngineModelInventory(async () => []);

    await expect(manager.ensureProviderForSession(unpinnedRecord())).rejects.toThrow(
      /No llama-cpp model is installed on this computer's Gezel engine yet/,
    );
  });

  it('treats an unreadable broker inventory as empty rather than crashing', async () => {
    const { manager } = await machineEngineManager({ installed: [] });
    manager.setMachineEngineModelInventory(async () => {
      throw new Error('the machine engine answered HTTP 503 for its models');
    });

    await expect(manager.getProviderForModel('llama-cpp')).rejects.toThrow(
      /No llama-cpp model is installed/,
    );
  });
});
