import { awakeNow } from '@bendyline/gezel/base';

/**
 * Give something back once it has gone unused for a while: a model worker, a
 * cache, a listing. Idle time is awake time, so a laptop nap does not count
 * as idleness nobody could have avoided ("deadlines budget in AWAKE time"
 * in docs/engineering/engines-and-models.md).
 *
 * One timer, armed at the first touch. When it fires it re-reads the awake
 * clock and, if anything touched it since, re-arms for the shortfall, the way
 * `NativeEngineSupervisor.armIdleTimer` does. A touch therefore costs a
 * timestamp, not a clearTimeout/setTimeout pair, and a timer that fires on the
 * wake-up burst after a suspension cannot release early.
 */
export interface IdleRelease {
  /** Record use now. The release runs `idleMs` of awake time after the last touch. */
  touch(): void;
  /** Stop waiting. Nothing is released until the next touch. */
  cancel(): void;
}

export interface IdleReleaseOptions {
  /** Awake milliseconds without a touch before `release` runs; 0 or less never releases. */
  idleMs: number;
  /** Work still in flight: wait another full window instead of releasing. */
  isBusy?: () => boolean;
  release: () => void | Promise<void>;
  /** The clock, for tests. Defaults to the awake clock. */
  now?: () => number;
}

export function createIdleRelease(opts: IdleReleaseOptions): IdleRelease {
  const now = opts.now ?? awakeNow;
  let lastUsed = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = (delayMs: number) => {
    timer = setTimeout(fire, Math.max(0, delayMs) + 50);
    timer.unref?.();
  };

  const fire = () => {
    timer = null;
    const since = now() - lastUsed;
    if (since < opts.idleMs) {
      arm(opts.idleMs - since);
      return;
    }
    let busy = false;
    try {
      busy = opts.isBusy?.() === true;
    } catch {
      busy = true;
    }
    if (busy) {
      lastUsed = now();
      arm(opts.idleMs);
      return;
    }
    void Promise.resolve()
      .then(opts.release)
      .catch(() => {});
  };

  return {
    touch() {
      if (!(opts.idleMs > 0)) return;
      lastUsed = now();
      if (!timer) arm(opts.idleMs);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * An idle window from an environment variable, else `fallbackMs`. Tests and
 * operators shorten or lengthen a window without a rebuild; `0` turns the
 * release off.
 */
export function idleMsFromEnv(
  name: string,
  fallbackMs: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallbackMs;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallbackMs;
}
