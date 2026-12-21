import { AppAiActivityMemorySchema } from '@bendyline/gezel/app-models';
import type { DeviceHealthStatusSnapshot } from '@bendyline/gezel/native';
import { describe, expect, it, vi } from 'vitest';
import { createIdleMemory, lastIdleMemory, measureUnhostedMemory } from './idle-memory.js';
import type { MemoryProfile } from './memory.js';

const GB = 1024 ** 3;

const used = (gigabytes: number) => ({
  kind: 'vram' as const,
  aiBytes: 0,
  approximate: false,
  otherBytes: gigabytes * GB,
  totalBytes: 24 * GB,
});

describe('createIdleMemory', () => {
  function setUp() {
    const clock = { now: 0 };
    const measure = vi.fn(async () => used(measure.mock.calls.length));
    return { clock, measure, idle: createIdleMemory(measure, () => clock.now) };
  }

  it('measures once a minute, however often it is asked', async () => {
    const { clock, measure, idle } = setUp();
    expect(await idle.read()).toEqual(used(1));
    clock.now = 59_999;
    expect(await idle.read()).toEqual(used(1));
    expect(measure).toHaveBeenCalledTimes(1);
    clock.now = 60_000;
    expect(await idle.read()).toEqual(used(2));
  });

  it('does not hold on to a measurement that may still count a model', async () => {
    const { idle } = setUp();
    await idle.read();
    idle.forget();
    // The model only just left, so its memory can still be in use.
    expect(await idle.read()).toEqual(used(2));
    expect(lastIdleMemory()).toEqual(used(1));
    expect(await idle.read()).toEqual(used(3));
    expect(await idle.read()).toEqual(used(3));
    expect(lastIdleMemory()).toEqual(used(3));
    // One came while this was measured.
    idle.forget();
    await idle.read();
    const late = idle.read();
    idle.forget();
    await late;
    expect(lastIdleMemory()).toEqual(used(3));
  });

  it('measures once for all who ask at the same time, and tries again after a failure', async () => {
    const measure = vi.fn(async () => used(9)).mockRejectedValueOnce(new Error('gone'));
    const idle = createIdleMemory(measure);
    await expect(Promise.all([idle.read(), idle.read()])).rejects.toThrow('gone');
    expect(measure).toHaveBeenCalledTimes(1);
    expect(await idle.read()).toEqual(used(9));
  });
});

describe('measureUnhostedMemory', () => {
  const computer: MemoryProfile = {
    platform: 'win32',
    totalRamBytes: 64 * GB,
    gpuVramBytes: 24 * GB,
    gpuMemoryKind: 'discrete',
    source: 'gpu-nvidia',
    usableBytes: 22 * GB,
    budgetBytes: 22 * GB,
  };
  function measure(change: Partial<MemoryProfile>) {
    const status = vi.fn(
      async (): Promise<DeviceHealthStatusSnapshot> => ({
        state: 'healthy',
        mode: 'observe' as DeviceHealthStatusSnapshot['mode'],
        sampledAt: '2026-01-01T00:00:00.000Z',
        sources: ['nvidia-smi'],
        readings: [
          { vendor: 'nvidia', deviceId: '0', memoryTotalMb: 24 * 1024, memoryUsedMb: 9 * 1024 },
        ],
        reasons: [],
        summary: '',
      }),
    );
    const memory = measureUnhostedMemory(async () => ({ ...computer, ...change }), { status });
    return { memory, status };
  }

  it("shows a graphics card's own memory, not the computer's", async () => {
    const memory = await measure({}).memory;
    expect(AppAiActivityMemorySchema.parse(memory)).toEqual(used(9));
  });

  it('shows the one pool where processor and graphics share it, without asking a card', async () => {
    const { memory, status } = measure({ gpuMemoryKind: 'unified' });
    expect(await memory).toMatchObject({ kind: 'unified', aiBytes: 0, totalBytes: 64 * GB });
    expect(status).not.toHaveBeenCalled();
  });

  it('leaves a computer whose card only an engine knows to the host', async () => {
    const { memory } = measure({
      gpuVramBytes: null,
      gpuMemoryKind: 'none',
      source: 'system-ram-fallback',
    });
    expect(await memory).toBeNull();
  });
});
