import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BootMaintenanceDeps, startBootMaintenance } from './boot-maintenance.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fakeDeps(isStopping: () => boolean = () => false, unattended = false) {
  const deps = {
    store: {
      refreshStartupHome: vi.fn(async () => {}),
      listProjects: vi.fn(async () => []),
      readTask: vi.fn(async () => null),
      listProjectQuestions: vi.fn(async () => []),
      updateProjectQuestions: vi.fn(async () => {}),
    },
    chat: {
      runIdleSummarizationSweep: vi.fn(async () => {}),
      releaseIdleSessions: vi.fn(async () => []),
      runMemoryCatchUp: vi.fn(async () => ({ read: 0, failed: 0, waiting: 0 })),
    },
    chatEvents: { publishProjectEvent: vi.fn() },
    projectTypeUpgrader: { requestSweep: vi.fn() },
    relevance: { bootWarm: vi.fn(async () => {}) },
    mediaSearch: { bootWarm: vi.fn(async () => {}) },
    optionalDownloads: { boot: vi.fn(async () => {}) },
    ...(unattended ? { unattended: true } : {}),
    isStopping,
  };
  return { deps, typed: deps as unknown as BootMaintenanceDeps };
}

describe('boot maintenance', () => {
  it('runs the deferred boot work and the idle timers on schedule', () => {
    const { deps, typed } = fakeDeps();
    startBootMaintenance(typed);
    vi.advanceTimersByTime(2_000);
    expect(deps.projectTypeUpgrader.requestSweep).toHaveBeenCalledWith('startup');
    vi.advanceTimersByTime(18_000);
    expect(deps.relevance.bootWarm).toHaveBeenCalledOnce();
    expect(deps.mediaSearch.bootWarm).toHaveBeenCalledWith({ install: false });
    vi.advanceTimersByTime(40_000);
    expect(deps.store.refreshStartupHome).toHaveBeenCalledOnce();
    expect(deps.chat.runIdleSummarizationSweep).toHaveBeenCalledOnce();
    // Idle sessions and tool bridges are swept every minute.
    expect(deps.chat.releaseIdleSessions).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(4 * 60_000);
    expect(deps.chat.releaseIdleSessions).toHaveBeenCalledTimes(5);
    // Finished conversations are read into memory five minutes in, then hourly.
    expect(deps.chat.runMemoryCatchUp).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60 * 60_000);
    expect(deps.chat.runMemoryCatchUp).toHaveBeenCalledTimes(2);
  });

  it('stop() cancels the deferred work and the idle timers', () => {
    const { deps, typed } = fakeDeps();
    startBootMaintenance(typed).stop();
    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect(deps.projectTypeUpgrader.requestSweep).not.toHaveBeenCalled();
    expect(deps.relevance.bootWarm).not.toHaveBeenCalled();
    expect(deps.store.refreshStartupHome).not.toHaveBeenCalled();
    expect(deps.chat.runIdleSummarizationSweep).not.toHaveBeenCalled();
    expect(deps.chat.releaseIdleSessions).not.toHaveBeenCalled();
    expect(deps.chat.runMemoryCatchUp).not.toHaveBeenCalled();
  });

  it('skips deferred work that comes due after shutdown has begun', () => {
    let stopping = false;
    const { deps, typed } = fakeDeps(() => stopping);
    startBootMaintenance(typed);
    stopping = true;
    vi.advanceTimersByTime(60_000);
    expect(deps.projectTypeUpgrader.requestSweep).not.toHaveBeenCalled();
    expect(deps.store.refreshStartupHome).not.toHaveBeenCalled();
  });

  it('keeps only the housekeeping that calls no model and fetches nothing when unattended', () => {
    const { deps, typed } = fakeDeps(() => false, true);
    startBootMaintenance(typed);
    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect(deps.store.refreshStartupHome).toHaveBeenCalledOnce();
    expect(deps.chat.releaseIdleSessions).toHaveBeenCalled();
    expect(deps.chat.runIdleSummarizationSweep).not.toHaveBeenCalled();
    expect(deps.chat.runMemoryCatchUp).not.toHaveBeenCalled();
    expect(deps.projectTypeUpgrader.requestSweep).not.toHaveBeenCalled();
    expect(deps.relevance.bootWarm).not.toHaveBeenCalled();
    expect(deps.mediaSearch.bootWarm).not.toHaveBeenCalled();
    expect(deps.optionalDownloads.boot).not.toHaveBeenCalled();
  });
});
