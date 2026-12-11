import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdleRelease, idleMsFromEnv } from './idle-release.js';

describe('createIdleRelease', () => {
  let clock = 0;
  const now = () => clock;
  const advance = async (ms: number) => {
    clock += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_000;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('releases once the window passes with no touch', async () => {
    const release = vi.fn();
    const idle = createIdleRelease({ idleMs: 1_000, release, now });
    idle.touch();
    await advance(900);
    expect(release).not.toHaveBeenCalled();
    await advance(200);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('waits for the shortfall after a later touch', async () => {
    const release = vi.fn();
    const idle = createIdleRelease({ idleMs: 1_000, release, now });
    idle.touch();
    await advance(600);
    idle.touch();
    await advance(600);
    expect(release).not.toHaveBeenCalled();
    await advance(500);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not count time the awake clock did not see', async () => {
    const release = vi.fn();
    const idle = createIdleRelease({ idleMs: 1_000, release, now });
    idle.touch();
    // The timer fires on schedule, but the awake clock barely moved (a nap).
    await vi.advanceTimersByTimeAsync(1_100);
    expect(release).not.toHaveBeenCalled();
    await advance(1_100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('waits another window while busy', async () => {
    const release = vi.fn();
    let busy = true;
    const idle = createIdleRelease({ idleMs: 1_000, release, isBusy: () => busy, now });
    idle.touch();
    await advance(1_100);
    expect(release).not.toHaveBeenCalled();
    busy = false;
    await advance(1_100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('cancel stops a pending release, and 0 never arms', async () => {
    const release = vi.fn();
    const idle = createIdleRelease({ idleMs: 1_000, release, now });
    idle.touch();
    idle.cancel();
    await advance(5_000);
    expect(release).not.toHaveBeenCalled();
    const never = createIdleRelease({ idleMs: 0, release, now });
    never.touch();
    await advance(5_000);
    expect(release).not.toHaveBeenCalled();
  });

  it('re-arms after a release when touched again', async () => {
    const release = vi.fn();
    const idle = createIdleRelease({ idleMs: 1_000, release, now });
    idle.touch();
    await advance(1_100);
    idle.touch();
    await advance(1_100);
    expect(release).toHaveBeenCalledTimes(2);
  });
});

describe('idleMsFromEnv', () => {
  it('reads a number, accepts 0, and falls back otherwise', () => {
    expect(idleMsFromEnv('X', 5, {})).toBe(5);
    expect(idleMsFromEnv('X', 5, { X: '120' })).toBe(120);
    expect(idleMsFromEnv('X', 5, { X: '0' })).toBe(0);
    expect(idleMsFromEnv('X', 5, { X: 'soon' })).toBe(5);
    expect(idleMsFromEnv('X', 5, { X: '-1' })).toBe(5);
  });
});
