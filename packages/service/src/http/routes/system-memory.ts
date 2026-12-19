import { MachineMemoryUsageSchema } from '@bendyline/gezel';
import { usesMachineEngine } from '@bendyline/gezel-inference/internal/http/routes/machine-engine-proxy';
import { sampleDarwinGezelProcessMemoryCached } from '@bendyline/gezel-inference/internal/system/gezel-process-memory';
import { withClientProcessMemory } from '@bendyline/gezel-inference/internal/system/memory';
import { readMachineMemoryUsage } from '@bendyline/gezel-inference/internal/system/memory-usage';
import { Hono, type MiddlewareHandler } from 'hono';
import { hostingAppPid } from '../../daemon-host.js';
import type { EngineContext } from '../engine-context.js';

/**
 * Hands `/memory/usage` to the machine engine when it owns the engines, then
 * moves the person's own daemon and desktop app out of "Other": the machine
 * engine runs under its own account and cannot measure them. Continues to the
 * local route otherwise.
 */
export function systemMemoryUsageProxy(
  ctx: Pick<EngineContext, 'home' | 'machineEngine'>,
): MiddlewareHandler {
  return async (c, next) => {
    const bridge = ctx.machineEngine;
    if (!bridge || !usesMachineEngine(ctx)) {
      await next();
      return;
    }
    const response = await bridge.proxy(
      c.req.raw,
      '/api/system/memory',
      '/v1/remote/manage/system/memory',
    );
    if (!response.ok || process.platform !== 'darwin') return response;
    const raw: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    const parsed = MachineMemoryUsageSchema.safeParse(raw);
    if (!parsed.success) return response;
    const own = await sampleDarwinGezelProcessMemoryCached({
      home: ctx.home,
      appRootPid: hostingAppPid(),
    });
    if (!own) return response;
    return c.json({
      ...(raw as Record<string, unknown>),
      ...withClientProcessMemory(parsed.data, own.bytes),
    });
  };
}
/** Live memory pool behind local inference, for a status surface to poll while it is open. */
export function systemMemoryRoutes(ctx: EngineContext): Hono {
  const app = new Hono();
  app.get('/usage', async (c) =>
    c.json(
      await readMachineMemoryUsage({
        home: ctx.home,
        store: ctx.store,
        gpuArbiter: ctx.gpuArbiter,
        engines: ctx.chat.peekEngineStatus(),
        appRootPid: hostingAppPid(),
      }),
    ),
  );
  return app;
}
