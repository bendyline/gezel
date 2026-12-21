import type { MachineMemoryUsage } from '@bendyline/gezel';
import type {
  AppAiActivity,
  AppAiActivityMemory,
  AppAiActivityModel,
} from '@bendyline/gezel/app-models';
import type { EngineLoad } from '../providers/native/provider-pool.js';

export interface AiActivityInput {
  /** This host's engines, and no one else's. */
  loads: readonly EngineLoad[];
  /** Null when there was nothing to measure. */
  usage: MachineMemoryUsage | null;
  /** macOS: what these engines' processes hold, where that could be read. */
  footprintBytes?: number | null;
  /** The memory as it was without a model, where that is known. */
  before?: AppAiActivityMemory | null;
  nameOf(modelId: string): string | undefined;
}

const STATES: readonly AppAiActivityModel['state'][] = ['working', 'loading', 'idle'];

/** What this host's models do now, one row per model, and the memory they hold together. */
export function describeAiActivity(input: AiActivityInput): AppAiActivity {
  const models = new Map<string, AppAiActivityModel>();
  for (const load of input.loads) {
    const id = `${load.provider}:${load.modelId}`;
    const before = models.get(id);
    const name = input.nameOf(load.modelId);
    const state = load.isLoading ? 'loading' : load.running + load.waiting > 0 ? 'working' : 'idle';
    models.set(id, {
      id,
      ...(name ? { name } : {}),
      state: before ? busiest(before.state, state) : state,
      running: (before?.running ?? 0) + load.running,
      waiting: (before?.waiting ?? 0) + load.waiting,
      slots: (before?.slots ?? 0) + load.slots,
      reservedBytes: (before?.reservedBytes ?? 0) + load.residentBytes,
      unloadsAt: latest(before?.unloadsAt ?? null, load.lifecycle?.unloadAt ?? null),
    });
  }
  return {
    models: [...models.values()].sort(
      (a, b) =>
        STATES.indexOf(a.state) - STATES.indexOf(b.state) ||
        b.reservedBytes - a.reservedBytes ||
        a.id.localeCompare(b.id),
    ),
    memory: input.usage && input.usage.totalBytes > 0 ? memoryOf(input.usage, input) : null,
  };
}

/**
 * The memory of these engines alone. The machine-wide sample counts every
 * Gezel as one, the person's own included, so its total is not this app's.
 */
function memoryOf(
  usage: MachineMemoryUsage,
  { loads, footprintBytes, before }: AiActivityInput,
): AppAiActivityMemory {
  const pids = new Set(loads.flatMap(({ lifecycle }) => lifecycle?.pid ?? []));
  const own = (usage.gpuProcesses ?? []).filter(({ pid }) => pids.has(pid));
  const measured =
    own.length > 0
      ? own.reduce((sum, { dedicatedBytes }) => sum + dedicatedBytes, 0)
      : (footprintBytes ?? null);
  // Memory set aside for a model that still loads is not filled, and what is in use is not its yet.
  const reserved = loads.reduce(
    (sum, { residentBytes, isLoading }) => sum + (isLoading ? 0 : residentBytes),
    0,
  );
  // What was set aside can be more than this pool holds, or than is in use. Then all that is in use
  // would seem to be the model's, though the desktop held some of it before the model came.
  const inUse = usage.usedBytes ?? usage.totalBytes;
  const others = before?.kind === usage.kind ? (before.otherBytes ?? 0) : 0;
  const aiBytes =
    measured === null ? Math.min(reserved, Math.max(0, inUse - others)) : Math.min(measured, inUse);
  return {
    kind: usage.kind,
    aiBytes,
    // Without a model it is exactly nothing.
    approximate:
      loads.length > 0 && (measured === null || usage.processAttributionKind === 'estimated'),
    otherBytes: usage.usedBytes === null ? null : usage.usedBytes - aiBytes,
    totalBytes: usage.totalBytes,
  };
}

const busiest = (a: AppAiActivityModel['state'], b: AppAiActivityModel['state']) =>
  STATES.indexOf(a) <= STATES.indexOf(b) ? a : b;

const latest = (a: number | null, b: number | null) =>
  a === null || b === null ? (a ?? b) : Math.max(a, b);
