/**
 * What this process holds right now, for `GET /api/system/perf` and the
 * footprint tests (docs/footprint.md): heap figures, and whether each
 * long-lived worker is alive.
 *
 * A worker host registers a probe when its module loads. The probe reads a
 * variable the host already keeps, so asking costs nothing and the registry
 * never keeps a worker alive.
 */

export type WorkerProbe = () => boolean;

const probes = new Map<string, WorkerProbe>();

/** Register (or replace) the liveness probe for one named worker. */
export function registerWorkerProbe(name: string, probe: WorkerProbe): void {
  probes.set(name, probe);
}

/** Every registered worker by name: true while one is running. */
export function workerLiveness(): Record<string, boolean> {
  const alive: Record<string, boolean> = {};
  for (const [name, probe] of probes) {
    try {
      alive[name] = probe();
    } catch {
      alive[name] = false;
    }
  }
  return alive;
}

export interface ProcessMemoryFigures {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
}

export function processMemoryFigures(): ProcessMemoryFigures {
  const usage = process.memoryUsage();
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
  };
}
