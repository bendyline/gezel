import { type MachineMemoryUsage, MachineMemoryUsageSchema } from '@bendyline/gezel';
import type { ConfigStore } from '../fs/config-store.js';
import type { GpuArbiter } from '../providers/gpu-arbiter.js';
import type { PoolSnapshot } from '../providers/native/provider-pool.js';
import { sampleDarwinSystemMemoryCached } from './darwin-memory.js';
import { sampleDarwinGezelProcessMemoryCached } from './gezel-process-memory.js';
import {
  type MemoryProfile,
  detectMemoryProfileCached,
  sampleMachineMemoryUsage,
  summarizeResidentModels,
} from './memory.js';

export interface ReadMachineMemoryUsageOptions {
  home: string;
  store: Pick<ConfigStore, 'readConfig'>;
  gpuArbiter: Pick<GpuArbiter, 'getDeviceHealthStatus'>;
  /** From `peekEngineStatus()`, so that measuring never starts an engine. */
  engines: PoolSnapshot | null;
  /** The desktop app hosting this service, whose memory is Gezel's too. */
  appRootPid?: number | null;
  /** The computer, where it is known already. Else it is detected, and the budget with it. */
  profile?: MemoryProfile;
}

/**
 * The memory pool behind local inference, as it is now. Cheap enough to poll:
 * accelerator capacity is cached, device telemetry is coalesced by
 * DeviceHealthGate, and main-memory use comes from node:os.
 */
export async function readMachineMemoryUsage(
  opts: ReadMachineMemoryUsageOptions,
): Promise<MachineMemoryUsage> {
  const { engines } = opts;
  const [profile, config] = await Promise.all([
    opts.profile ?? detectMemoryProfileCached(),
    opts.store.readConfig(),
  ]);
  const configuredBackend =
    config.llamaCppBackendOverride && config.llamaCppBackendOverride !== 'auto'
      ? config.llamaCppBackendOverride
      : (process.env.GEZEL_LLAMA_SERVER_BACKEND ?? process.env.GEZEL_LLAMA_DETECTED_BACKEND);
  const forceMainMemory = configuredBackend === 'cpu';
  const unifiedMemory =
    profile.source === 'darwin-unified' ||
    profile.source === 'gpu-integrated' ||
    profile.gpuMemoryKind === 'unified';
  // Main/UMA memory comes from host counters (`vm_stat` on macOS). Avoid
  // spawning any SMI adapter there or on CPU-only hosts, where it cannot
  // improve this sample.
  const sampleDarwinMemory = profile.platform === 'darwin' && (forceMainMemory || unifiedMemory);
  const [deviceHealth, gezelProcessMemory, darwinSystemMemory] = await Promise.all([
    forceMainMemory || profile.source === 'system-ram-fallback' || unifiedMemory
      ? undefined
      : opts.gpuArbiter.getDeviceHealthStatus(1_000),
    sampleDarwinMemory
      ? sampleDarwinGezelProcessMemoryCached({
          home: opts.home,
          appRootPid: opts.appRootPid ?? null,
        })
      : null,
    sampleDarwinMemory
      ? sampleDarwinSystemMemoryCached({ totalBytes: profile.totalRamBytes })
      : null,
  ]);
  const entries = engines?.entries ?? [];
  const engineModelWeightsBytes = entries.reduce(
    (sum, entry) =>
      sum + Math.min(entry.modelWeightsBytes ?? entry.residentBytes, entry.residentBytes),
    0,
  );
  const engineLifecycles = entries.flatMap((entry) =>
    entry.lifecycle
      ? [
          {
            provider: entry.provider,
            modelId: entry.modelId,
            replicaIdx: entry.replicaIdx,
            ...entry.lifecycle,
          },
        ]
      : [],
  );
  return MachineMemoryUsageSchema.parse({
    ...sampleMachineMemoryUsage({
      profile,
      ...(deviceHealth ? { deviceHealth } : {}),
      engineCommittedBytes: engines?.committedBytes ?? 0,
      engineBudgetBytes: engines?.enforced ? engines.budgetBytes : null,
      residentModels: summarizeResidentModels(entries),
      engineLifecycles,
      engineModelWeightsBytes,
      gezelProcessMemory,
      darwinSystemMemory,
      forceMainMemory,
    }),
    enginePools: engines?.pools ?? null,
    ...(engines?.ramSpillover ? { engineRamSpillover: engines.ramSpillover } : {}),
  });
}
