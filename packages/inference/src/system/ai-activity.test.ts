import type { MachineMemoryUsage } from '@bendyline/gezel';
import { AppAiActivitySchema } from '@bendyline/gezel/app-models';
import { describe, expect, it } from 'vitest';
import type { EngineLoad } from '../providers/native/provider-pool.js';
import { type AiActivityInput, describeAiActivity } from './ai-activity.js';

const GB = 1024 ** 3;

function load(change: Partial<EngineLoad> & { pid?: number; unloadAt?: number } = {}): EngineLoad {
  const { pid, unloadAt, ...rest } = change;
  return {
    provider: 'llama-cpp',
    modelId: 'gemma',
    residentBytes: 5 * GB,
    isLoading: false,
    running: 0,
    waiting: 0,
    slots: 2,
    lifecycle: {
      running: true,
      active: false,
      ...(pid ? { pid } : {}),
      lastUsedAt: null,
      unloadAt: unloadAt ?? null,
      idleTimeoutMs: 300_000,
      releaseReason: null,
    },
    ...rest,
  };
}

function usage(change: Partial<MachineMemoryUsage> = {}): MachineMemoryUsage {
  return {
    kind: 'vram',
    totalBytes: 24 * GB,
    usedBytes: 14 * GB,
    gezelBytesEstimated: 0,
    gezelBytesObserved: null,
    gezelInfraBytes: 0,
    gezelModelWeightsBytes: 0,
    gezelModelCacheBytes: 0,
    engineReservedBytes: 5 * GB,
    engineBudgetBytes: null,
    residentModels: [],
    gezelEngineProcessCount: 1,
    orphanedGezelEngineProcessCount: 0,
    otherBytes: null,
    freeBytes: null,
    sampledAt: '2026-01-01T00:00:00.000Z',
    source: 'device-health',
    deviceNames: [],
    ...change,
  };
}

const describeIt = (input: Partial<AiActivityInput>) => {
  const activity = describeAiActivity({
    loads: [],
    usage: null,
    nameOf: () => undefined,
    ...input,
  });
  return AppAiActivitySchema.parse(activity);
};

describe('describeAiActivity', () => {
  it('counts only the memory of its own engines, and puts other Gezels under the rest', () => {
    const gpuProcesses = [
      { pid: 10, dedicatedBytes: 4 * GB, owner: 'gezel-engine' as const },
      { pid: 99, dedicatedBytes: 8 * GB, owner: 'machine-engine' as const },
    ];
    const { memory } = describeIt({
      loads: [load({ pid: 10 })],
      usage: usage({ gpuProcesses, processAttributionKind: 'measured' }),
    });
    expect(memory).toEqual({
      kind: 'vram',
      aiBytes: 4 * GB,
      approximate: false,
      otherBytes: 10 * GB,
      totalBytes: 24 * GB,
    });
  });

  it('falls back on what was set aside, never more than is in use, and says it is a guess', () => {
    const loads = [load()];
    const guess = describeIt({ loads, usage: usage() }).memory;
    expect(guess).toMatchObject({ aiBytes: 5 * GB, approximate: true, otherBytes: 9 * GB });
    const roomy = describeIt({ loads, usage: usage({ usedBytes: 2 * GB }) }).memory;
    expect(roomy).toMatchObject({ aiBytes: 2 * GB, otherBytes: 0 });
    const unknown = describeIt({ loads, usage: usage({ usedBytes: null }) }).memory;
    expect(unknown).toMatchObject({ aiBytes: 5 * GB, otherBytes: null });
  });

  it('leaves others what they held before the model, when it has to guess', () => {
    // As on Windows without Gezel's own helper: 26 GB set aside, 24 in use, 2 of those by the desktop.
    const loads = [load({ residentBytes: 26 * GB, pid: 10 })];
    const before = {
      ...({ kind: 'vram', aiBytes: 0, approximate: false } as const),
      ...{ otherBytes: 2 * GB, totalBytes: 40 * GB },
    };
    const now = usage({ totalBytes: 40 * GB, usedBytes: 24 * GB });
    expect(describeIt({ loads, usage: now }).memory).toMatchObject({ otherBytes: 0 });
    const guess = describeIt({ loads, usage: now, before }).memory;
    expect(guess).toMatchObject({ aiBytes: 22 * GB, otherBytes: 2 * GB, approximate: true });
    // Not from another pool, and not where the process itself was measured.
    const ram = describeIt({ loads, usage: now, before: { ...before, kind: 'unified' } }).memory;
    expect(ram).toMatchObject({ otherBytes: 0 });
    const gpuProcesses = [{ pid: 10, dedicatedBytes: 23 * GB, owner: 'gezel-engine' as const }];
    const measured = describeIt({ loads, usage: { ...now, gpuProcesses }, before }).memory;
    expect(measured).toMatchObject({ aiBytes: 23 * GB, otherBytes: GB });
  });

  it('leaves the memory in use to others while a model still loads', () => {
    const loads = [load({ isLoading: true, running: 1 })];
    const { memory, models } = describeIt({ loads, usage: usage({ usedBytes: 2 * GB }) });
    expect(memory).toMatchObject({ aiBytes: 0, otherBytes: 2 * GB });
    expect(models[0]).toMatchObject({ state: 'loading', reservedBytes: 5 * GB });
  });

  it('takes the footprint of its processes on a Mac', () => {
    const { memory } = describeIt({
      loads: [load({ pid: 10 })],
      usage: usage({ kind: 'unified' }),
      footprintBytes: 7 * GB,
    });
    expect(memory).toMatchObject({ kind: 'unified', aiBytes: 7 * GB, approximate: false });
  });

  it('adds up the replicas of a model, and puts the busiest model first', () => {
    const { models } = describeIt({
      loads: [
        load({ modelId: 'idle', residentBytes: 9 * GB, unloadAt: 1_000 }),
        load({ modelId: 'new', residentBytes: 0, slots: 0, isLoading: true }),
        load({ running: 2, waiting: 1 }),
        load({ unloadAt: 2_000 }),
      ],
      nameOf: (id) => (id === 'gemma' ? 'Gemma' : undefined),
    });
    expect(models.map(({ id, state }) => [id, state])).toEqual([
      ['llama-cpp:gemma', 'working'],
      ['llama-cpp:new', 'loading'],
      ['llama-cpp:idle', 'idle'],
    ]);
    expect(models[0]).toEqual({
      id: 'llama-cpp:gemma',
      name: 'Gemma',
      state: 'working',
      running: 2,
      waiting: 1,
      slots: 4,
      reservedBytes: 10 * GB,
      unloadsAt: 2_000,
    });
    expect(models[2]?.unloadsAt).toBe(1_000);
  });
});
