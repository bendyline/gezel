import type { AppAiActivityMemory } from '@bendyline/gezel/app-models';
import { DeviceHealthGate, createSystemDeviceHealthProbe } from '@bendyline/gezel/native';
import { gezelHome } from '@bendyline/gezel/paths';
import { describeAiActivity } from './ai-activity.js';
import { type ReadMachineMemoryUsageOptions, readMachineMemoryUsage } from './memory-usage.js';
import { type MemoryProfile, peekMemoryProfile } from './memory.js';

/**
 * How long a measurement stands while no model is in memory. Measuring runs a
 * graphics driver's own tool, which wakes the sleeping card of a laptop, so a
 * light in a title bar must not do it as often as it asks.
 */
const IDLE_MS = 60_000;

type Memory = AppAiActivityMemory | null;

let last: Memory = null;

/**
 * The memory as it was when last measured without a model, by a host or before
 * there was one. It helps to tell a model's share from the rest later.
 */
export const lastIdleMemory = (): Memory => last;

/** Measures at most once a minute, however often it is asked. */
export function createIdleMemory(measure: () => Promise<Memory>, now: () => number = Date.now) {
  let kept: { memory: Memory; until: number } | null = null;
  let pending: Promise<Memory> | null = null;
  let hadModel = false;
  return {
    read(): Promise<Memory> {
      if (kept && now() < kept.until) return Promise.resolve(kept.memory);
      // Right after a model left, its memory can still count as in use, so that one does not stand.
      const isSettled = !hadModel;
      hadModel = false;
      pending ??= measure()
        .then((memory) => {
          if (isSettled && !hadModel) {
            kept = { memory, until: now() + IDLE_MS };
            last = memory;
          }
          return memory;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
    /** A model is in memory, so what was measured before it no longer holds. */
    forget(): void {
      kept = null;
      hadModel = true;
    },
  };
}

/** The pool that models would load into, with all that is in use counted as other programs'. */
export async function measureIdleMemory(opts: ReadMachineMemoryUsageOptions): Promise<Memory> {
  const usage = await readMachineMemoryUsage(opts);
  return describeAiActivity({ loads: [], usage, nameOf: () => undefined }).memory;
}

/**
 * The same where no host runs. Null where only a host can tell which pool that
 * is: its engine knows graphics cards whose driver has no tool of its own, and
 * main memory would be the wrong answer for those.
 */
export async function measureUnhostedMemory(
  profile: () => Promise<MemoryProfile>,
  gate: Pick<DeviceHealthGate, 'status'>,
): Promise<Memory> {
  const found = await profile();
  if (found.source === 'system-ram-fallback') return null;
  return measureIdleMemory({
    home: gezelHome(),
    profile: found,
    store: { readConfig: async () => ({}) },
    gpuArbiter: { getDeviceHealthStatus: (maxAgeMs) => gate.status(maxAgeMs) },
    engines: null,
  });
}

const gate = new DeviceHealthGate({ probe: createSystemDeviceHealthProbe() });
const unhosted = createIdleMemory(() => measureUnhostedMemory(peekMemoryProfile, gate));

/** {@link measureUnhostedMemory} on this computer, at most once a minute. */
export const readUnhostedMemory = (): Promise<Memory> => unhosted.read();
