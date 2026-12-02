import { join } from 'node:path';
import {
  createLogger,
  formatSuspension,
  onSuspension,
  startSuspendMonitor,
  stopSuspendMonitor,
} from '@bendyline/gezel';
import { ensurePrivateUserHome } from '@bendyline/gezel-inference/internal/fs/home-permissions';
import { startResponsivenessMonitor } from '@bendyline/gezel-inference/internal/perf/responsiveness';
import { acquireSingleInstanceLock } from '@bendyline/gezel-inference/internal/runtime-lock';
import { gezelPaths } from '@bendyline/gezel/paths';
import type { RunningService } from './service-options.js';

const log = createLogger('service');
const powerLog = createLogger('power');
type Rollback = Array<() => void | Promise<void>>;

export async function withProductHome(
  home: string,
  boot: (privateUserHome: boolean, rollback: Rollback) => Promise<RunningService>,
): Promise<RunningService> {
  const privateUserHome = process.env.GEZEL_SYSTEM_SCOPE !== '1';
  // Secure the home before the runtime lock or config probe creates/reads any
  // per-user state. Store.ensureLayout repeats this idempotently so direct
  // Store consumers receive the same invariant.
  if (privateUserHome) await ensurePrivateUserHome(home);
  // Single-instance lock: refuse to boot a second daemon on the same home,
  // which would race the shared on-disk state (config/sessions/tasks/runtime
  // files). Acquired before any expensive setup so a refused start does
  // minimal work; released in stop(). A hard crash leaves a stale lock the
  // next start reclaims via a pid-liveness check.
  const runtimeDir = join(home, 'runtime');
  const runtimeLock = await acquireSingleInstanceLock({
    runtimeDir,
    lockPath: join(runtimeDir, 'lock'),
  });
  const rollback: Rollback = [];
  try {
    const service = await boot(privateUserHome, rollback);
    rollback.length = 0;
    const stop = service.stop;
    let stopped: Promise<void> | undefined;
    service.stop = () => {
      stopped ??= stop().finally(() => runtimeLock.release());
      return stopped;
    };
    return service;
  } catch (error) {
    try {
      for (const close of rollback.reverse()) {
        try {
          await close();
        } catch (cleanupError) {
          log.error(`[service] failed startup cleanup: ${String(cleanupError)}`);
        }
      }
    } finally {
      await runtimeLock.release();
    }
    throw error;
  }
}

export function startProductMonitors(home: string, rollback: Rollback, profileWhen: () => boolean) {
  // Sleep-aware clock, started before anything can arm a deadline. Every
  // long-running budget in the daemon — engine turns, one-shots, MCP tool
  // calls, engine idle eviction — is measured in awake time, and a budget
  // built before the monitor runs would silently keep the old wall-clock
  // semantics for its whole life.
  startSuspendMonitor();
  rollback.push(stopSuspendMonitor);
  const suspendLogOff = onSuspension((event) => {
    powerLog.warn(
      `host resumed after ${formatSuspension(event.suspendedMs)} suspended — in-flight deadlines were credited that time rather than charged for it`,
    );
  });
  rollback.push(suspendLogOff);
  // Started as early as the suspend clock so a block during boot is caught
  // too. The CPU profile that explains a block follows debug mode, read live.
  const stopResponsivenessMonitor = startResponsivenessMonitor({
    logsDir: gezelPaths(home).logs,
    profileWhen,
  });
  rollback.push(stopResponsivenessMonitor);
  return async () => {
    suspendLogOff();
    stopSuspendMonitor();
    await stopResponsivenessMonitor();
  };
}
