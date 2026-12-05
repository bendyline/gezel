import { useSyncExternalStore } from 'react';
import { type RelativeTimeOptions, type TimeInput, formatRelativeTime } from './relative-time.js';
import { setVisibleInterval } from './visible-interval.js';

/**
 * Every live relative label on screen shares this one clock. A long project
 * timeline holds hundreds of terminal cards; one timer per label would wake
 * the renderer hundreds of times a tick. Paused while the window is hidden,
 * and re-read at once when it is shown again.
 */
const TICK_MS = 15_000;
const listeners = new Set<() => void>();
let stopTicking: (() => void) | null = null;

function subscribeToClock(listener: () => void): () => void {
  listeners.add(listener);
  stopTicking ??= setVisibleInterval(() => {
    for (const tick of listeners) tick();
  }, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stopTicking) {
      stopTicking();
      stopTicking = null;
    }
  };
}

/**
 * {@link formatRelativeTime} that keeps itself current ("just now" becomes
 * "1 minute ago" without a reload). The snapshot is the label string, so a
 * tick re-renders a component only when its words change. Minute-grained:
 * the clock is too slow for the `seconds` option, so it is not offered.
 */
export function useRelativeTime(
  at: TimeInput,
  opts: Pick<RelativeTimeOptions, 'style' | 'fallback'> = {},
): string {
  const read = () => formatRelativeTime(at, opts);
  return useSyncExternalStore(subscribeToClock, read, read);
}
