import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HIDDEN_WINDOW_RELEASE_MS,
  createHiddenWindowRelease,
  hiddenWindowReleaseMs,
} from './hidden-window-release.js';

describe('hidden window release', () => {
  afterEach(() => vi.useRealTimers());

  it('releases a window hidden for the whole wait', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const timer = createHiddenWindowRelease({ isHeld: () => false, release });
    timer.hidden();
    vi.advanceTimersByTime(HIDDEN_WINDOW_RELEASE_MS - 60_000);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HIDDEN_WINDOW_RELEASE_MS);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('starts over when the window is shown again', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const timer = createHiddenWindowRelease({ isHeld: () => false, release });
    timer.hidden();
    vi.advanceTimersByTime(10 * 60_000);
    timer.shown();
    timer.hidden();
    vi.advanceTimersByTime(10 * 60_000);
    expect(release).not.toHaveBeenCalled();
  });

  it('waits while the page holds the window', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    let held = true;
    const timer = createHiddenWindowRelease({ isHeld: () => held, release });
    timer.hidden();
    vi.advanceTimersByTime(HIDDEN_WINDOW_RELEASE_MS * 2);
    expect(release).not.toHaveBeenCalled();
    held = false;
    vi.advanceTimersByTime(60_000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not count a sleep as time the window sat hidden', () => {
    vi.useFakeTimers();
    let clock = 0;
    const release = vi.fn();
    const timer = createHiddenWindowRelease({
      isHeld: () => false,
      release,
      now: () => clock,
    });
    timer.hidden();
    for (let minute = 1; minute <= 5; minute++) {
      clock += 60_000;
      vi.advanceTimersByTime(60_000);
    }
    // Eight hours asleep arrive as one late tick.
    clock += 8 * 60 * 60_000;
    vi.advanceTimersByTime(60_000);
    expect(release).not.toHaveBeenCalled();
  });

  it('reads the wait from the environment, where 0 turns it off', () => {
    expect(hiddenWindowReleaseMs({})).toBe(HIDDEN_WINDOW_RELEASE_MS);
    expect(hiddenWindowReleaseMs({ GEZEL_HIDDEN_WINDOW_RELEASE_MS: '2000' })).toBe(2000);
    expect(hiddenWindowReleaseMs({ GEZEL_HIDDEN_WINDOW_RELEASE_MS: '0' })).toBeNull();
    expect(hiddenWindowReleaseMs({ GEZEL_HIDDEN_WINDOW_RELEASE_MS: 'soon' })).toBe(
      HIDDEN_WINDOW_RELEASE_MS,
    );
  });
});
