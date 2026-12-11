/** A window closed to the tray is released after this much awake time (docs/footprint.md). */
export const HIDDEN_WINDOW_RELEASE_MS = 15 * 60_000;

const TICK_MS = 60_000;

export interface HiddenWindowRelease {
  /** The window was hidden to the tray: start counting. */
  hidden(): void;
  /** The window is back, or gone: stop counting. */
  shown(): void;
}

/**
 * Release a window that sat hidden in the tray. Its renderer holds a few
 * hundred megabytes, and a person who closed Gezel to the tray is using
 * other apps; the tray, notifications and the daemon keep running without
 * it, and opening Gezel again builds a fresh window on the view it showed.
 *
 * Counts awake time only: each tick adds at most two ticks' worth, so a
 * laptop that slept with the window hidden does not release it the moment
 * it wakes. Electron's main process runs no suspend monitor of its own, so
 * `awakeNow()` there would be the wall clock. `isHeld` defers the release
 * while the page is still doing something a person would miss, such as
 * playing sound.
 */
export function createHiddenWindowRelease(opts: {
  releaseAfterMs?: number;
  isHeld: () => boolean;
  release: () => void;
  now?: () => number;
  tickMs?: number;
}): HiddenWindowRelease {
  const releaseAfterMs = opts.releaseAfterMs ?? HIDDEN_WINDOW_RELEASE_MS;
  const tickMs = opts.tickMs ?? TICK_MS;
  const now = opts.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let awakeHidden = 0;
  let lastTick = 0;

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    const at = now();
    awakeHidden += Math.max(0, Math.min(at - lastTick, 2 * tickMs));
    lastTick = at;
    if (awakeHidden < releaseAfterMs || opts.isHeld()) return;
    stop();
    opts.release();
  };

  return {
    hidden() {
      if (timer) return;
      awakeHidden = 0;
      lastTick = now();
      timer = setInterval(tick, Math.min(tickMs, releaseAfterMs));
    },
    shown: stop,
  };
}

/** `GEZEL_HIDDEN_WINDOW_RELEASE_MS` overrides the wait (0 turns the release off), for tests. */
export function hiddenWindowReleaseMs(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.GEZEL_HIDDEN_WINDOW_RELEASE_MS;
  if (raw === undefined || raw === '') return HIDDEN_WINDOW_RELEASE_MS;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 0) return HIDDEN_WINDOW_RELEASE_MS;
  return ms === 0 ? null : ms;
}
