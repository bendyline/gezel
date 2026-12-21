import type { CatalogService } from '@bendyline/gezel-catalog';
import { type AppAiActivity, AppAiActivitySchema } from '@bendyline/gezel/app-models';
import { Hono } from 'hono';
import type { NativeInference } from '../../providers/native/inference.js';
import { describeAiActivity } from '../../system/ai-activity.js';
import { sampleDarwinProcessFootprintBytes } from '../../system/gezel-process-memory.js';
import { createIdleMemory, lastIdleMemory, measureIdleMemory } from '../../system/idle-memory.js';
import {
  type ReadMachineMemoryUsageOptions,
  readMachineMemoryUsage,
} from '../../system/memory-usage.js';

export interface ActivityContext
  extends Pick<ReadMachineMemoryUsageOptions, 'home' | 'store' | 'gpuArbiter'> {
  chat: Pick<NativeInference, 'peekEngineLoads' | 'peekEngineStatus'>;
  catalog: Pick<CatalogService, 'list'>;
}

/**
 * `GET /v1/activity`: what this host's own models do now, for a status light
 * in the app around it. Asking starts nothing, and while no model is in memory
 * it measures at most once a minute, so an app may ask every few seconds.
 */
export function v1ActivityRoutes(ctx: ActivityContext): Hono {
  const app = new Hono();
  /** A model keeps its name, so the catalog is asked for each once. */
  const names = new Map<string, string | undefined>();
  const learnNames = async (ids: readonly string[]) => {
    const unknown = ids.filter((id) => !names.has(id));
    if (unknown.length === 0) return;
    const items = await ctx.catalog.list('chat-model', { community: false, ids: unknown });
    const found = new Map(items.map(({ manifest }) => [manifest.id, manifest.name]));
    for (const id of unknown) names.set(id, found.get(id));
  };

  const host = () => {
    const { home, store, gpuArbiter } = ctx;
    return { home, store, gpuArbiter, engines: ctx.chat.peekEngineStatus() };
  };
  const idle = createIdleMemory(() => measureIdleMemory(host()));

  app.get('/', async (c) => {
    const loads = ctx.chat.peekEngineLoads();
    if (loads.length === 0)
      return c.json(
        AppAiActivitySchema.parse({
          models: [],
          memory: await idle.read(),
        } satisfies AppAiActivity),
      );
    idle.forget();
    const [usage, footprintBytes] = await Promise.all([
      readMachineMemoryUsage(host()),
      footprintOf(loads.flatMap(({ lifecycle }) => lifecycle?.pid ?? [])),
      learnNames([...new Set(loads.map(({ modelId }) => modelId))]),
    ]);
    const nameOf = (id: string) => names.get(id);
    return c.json(
      AppAiActivitySchema.parse(
        describeAiActivity({ loads, usage, footprintBytes, before: lastIdleMemory(), nameOf }),
      ),
    );
  });
  return app;
}

/** On a Mac, all that these processes hold, graphics memory included. Null unless every one answers. */
async function footprintOf(pids: readonly number[]): Promise<number | null> {
  if (process.platform !== 'darwin' || pids.length === 0) return null;
  const sizes = await Promise.all(pids.map((pid) => sampleDarwinProcessFootprintBytes({ pid })));
  return sizes.reduce<number | null>(
    (sum, size) => (sum === null || size === null ? null : sum + size),
    0,
  );
}
