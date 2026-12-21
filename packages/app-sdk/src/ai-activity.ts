import type { GezelApp } from './client.js';
import type { AppAiActivity, AppAiActivityMemory } from './types.js';

/** Loaded by name: the SDK is built before the package that has it, and apps may leave that out. */
const MEASURING = '@bendyline/gezel-inference/internal/system/idle-memory';

/**
 * What the AI in your app does now, and the memory it shares with everything
 * else, for a status light such as `<EnginePill>` in the app kit. Pass the
 * connection's `app`, or null while there is none.
 *
 * Asking never starts a host, so it may be polled from the moment your app
 * opens. The memory is the pool that models load into: a graphics card's own,
 * or what processor and graphics share. While no model is in memory it is
 * measured at most once a minute. Null from a Gezel that does not say.
 */
export async function readAiActivity(
  app: Pick<GezelApp, 'activity'> | null | undefined,
): Promise<AppAiActivity | null> {
  return app ? app.activity() : { models: [], memory: await unhostedMemory() };
}

/** Null without the inference package, or where it cannot tell. The light then has no bar. */
async function unhostedMemory(): Promise<AppAiActivityMemory | null> {
  try {
    const { readUnhostedMemory } = (await import(MEASURING)) as {
      readUnhostedMemory(): Promise<AppAiActivityMemory | null>;
    };
    return await readUnhostedMemory();
  } catch {
    return null;
  }
}
