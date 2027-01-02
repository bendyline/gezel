import type { NightShiftTasksResponse, Task } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context.js';
import { nightShiftRoutes } from './night-shift.js';

function task(ref: string, title: string): Task {
  const [projectId, rawNum] = ref.split('/');
  const now = new Date().toISOString();
  return {
    projectId: projectId!,
    num: Number(rawNum),
    ref,
    title,
    status: 'active',
    assignee: { kind: 'gezel', gezelId: 'worker' },
    craftbook: {
      id: `book-${rawNum}`,
      name: title,
      steps: [{ id: 'work', name: 'Work', createdAt: now }],
      entryStepId: 'work',
      createdAt: now,
      updatedAt: now,
    },
    activeStepId: 'work',
    nightShift: { enabled: true },
    createdAt: now,
    updatedAt: now,
    createdBy: { kind: 'user' },
  };
}

describe('night-shift task status', () => {
  it('links each queued task to its own existing report, never another task in the project', async () => {
    const pending = [task('p1/1', 'Security review'), task('p1/2', 'Docs review')];
    pending[0]!.craftbook.steps[0]!.advanceWhen = { file: 'reports/security.md', artifact: true };
    pending[1]!.craftbook.steps[0]!.advanceWhen = { file: 'reports/docs.md', artifact: true };
    const ctx = {
      nightShift: {
        isActive: () => false,
        listPendingTasks: async () => pending,
        quotaHeldTaskRefs: () => new Set<string>(),
        waitsForSpendingLimit: () => false,
      },
      chat: { activeTaskRefs: () => new Set<string>() },
      taskRunner: {
        workSnapshot: () => ({ queuedTaskRefs: pending.map((t) => t.ref), dispatchedTaskRefs: [] }),
      },
      store: {
        getProject: async () => ({ id: 'p1', name: 'Project One' }),
        statProjectArtifactPath: async (_projectId: string, path: string) =>
          path === 'reports/security.md'
            ? { kind: 'file', mtime: '2026-06-21T02:00:00.000Z' }
            : { kind: 'missing' },
      },
    } as unknown as ServiceContext;

    const response = await nightShiftRoutes(ctx).request('/tasks');
    expect(response.status).toBe(200);
    const { upcoming } = (await response.json()) as NightShiftTasksResponse;
    expect(upcoming[0]?.latestReport).toEqual({ projectId: 'p1', path: 'reports/security.md' });
    expect(upcoming[1]).not.toHaveProperty('latestReport');
  });

  it('reports only real runner work and includes live indexing', async () => {
    const ctx = {
      nightShift: {
        isActive: () => true,
        listPendingTasks: async () => [
          task('p1/1', 'Running'),
          task('p1/2', 'Queued'),
          task('p1/3', 'Eligible but stranded'),
        ],
        quotaHeldTaskRefs: () => new Set<string>(),
        waitsForSpendingLimit: () => false,
      },
      chat: { activeTaskRefs: () => new Set(['p1/1']) },
      taskRunner: {
        workSnapshot: () => ({ queuedTaskRefs: ['p1/2'], dispatchedTaskRefs: [] }),
      },
      indexEnrichment: {
        getActivity: () => ({
          id: 'index-enrichment',
          title: 'Workspace indexing',
          detail: 'Studying workspace files',
          projectName: 'Project One',
        }),
      },
      store: { getProject: async () => ({ id: 'p1', name: 'Project One' }) },
    } as unknown as ServiceContext;

    const response = await nightShiftRoutes(ctx).request('/tasks');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      background: [
        {
          id: 'index-enrichment',
          title: 'Workspace indexing',
          detail: 'Studying workspace files',
          projectName: 'Project One',
        },
      ],
      active: [
        {
          ref: 'p1/1',
          title: 'Running',
          projectName: 'Project One',
          stepName: 'Work',
        },
      ],
      upcoming: [
        {
          ref: 'p1/2',
          title: 'Queued',
          projectName: 'Project One',
          stepName: 'Work',
        },
      ],
    });
  });

  // Handoffs parked for the night window are deliberately kept out of the
  // header's task queue, so this menu is the only place the user can see
  // that tonight's work is accounted for. Answering it only while a shift
  // runs would make the work invisible for the whole day.
  it('lists work queued for tonight while the shift is off', async () => {
    const ctx = {
      nightShift: {
        isActive: () => false,
        listPendingTasks: async () => [task('p1/2', 'Queued for tonight')],
        quotaHeldTaskRefs: () => new Set<string>(),
        waitsForSpendingLimit: () => false,
      },
      chat: { activeTaskRefs: () => new Set<string>() },
      taskRunner: {
        workSnapshot: () => ({ queuedTaskRefs: ['p1/2'], dispatchedTaskRefs: [] }),
      },
      indexEnrichment: {
        getActivity: () => ({ id: 'index-enrichment', title: 'Workspace indexing' }),
      },
      store: { getProject: async () => ({ id: 'p1', name: 'Project One' }) },
    } as unknown as ServiceContext;

    const response = await nightShiftRoutes(ctx).request('/tasks');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      // Daytime indexing belongs to the day, not to tonight's plan.
      background: [],
      active: [],
      upcoming: [
        {
          ref: 'p1/2',
          title: 'Queued for tonight',
          projectName: 'Project One',
          stepName: 'Work',
        },
      ],
    });
  });

  it('marks upcoming rows the quota reserve is holding', async () => {
    const ctx = {
      nightShift: {
        isActive: () => false,
        listPendingTasks: async () => [task('p1/2', 'Waiting on quota')],
        quotaHeldTaskRefs: () => new Set(['p1/2']),
        waitsForSpendingLimit: (ref: string) => ref === 'p1/2',
        waitsForKeyPermission: () => false,
      },
      chat: { activeTaskRefs: () => new Set<string>() },
      taskRunner: {
        workSnapshot: () => ({ queuedTaskRefs: ['p1/2'], dispatchedTaskRefs: [] }),
      },
      indexEnrichment: {
        getActivity: () => null,
      },
      store: { getProject: async () => ({ id: 'p1', name: 'Project One' }) },
    } as unknown as ServiceContext;

    const response = await nightShiftRoutes(ctx).request('/tasks');
    expect(response.status).toBe(200);
    const { upcoming } = (await response.json()) as NightShiftTasksResponse;
    expect(upcoming[0]).toMatchObject({ quotaHeld: true, needsSpendingLimit: true });
    expect(upcoming[0]).not.toHaveProperty('needsKeyPermission');
  });
});

describe('night-shift status', () => {
  const HOLD_STATUS = {
    heldTaskCount: 2,
    reasons: [
      {
        provider: 'copilot',
        bucket: 'premium_interactions',
        remainingPercent: 12,
        floorPercent: 20,
        rule: 'overall',
      },
    ],
  };

  const WINDOW = {
    start: '2026-07-29T22:00:00.000Z',
    end: '2026-07-30T06:00:00.000Z',
    open: false,
  };

  function statusCtx(quotaHold: typeof HOLD_STATUS | null): ServiceContext {
    return {
      nightShift: {
        isActive: () => false,
        source: () => null,
        quotaHoldStatus: () => quotaHold,
        isHeldOnBattery: () => false,
        windowBounds: () => WINDOW,
        startedAtIso: () => null,
      },
    } as unknown as ServiceContext;
  }

  it('embeds the quota-hold summary while work is parked by the reserve', async () => {
    const response = await nightShiftRoutes(statusCtx(HOLD_STATUS)).request('/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      active: false,
      source: null,
      window: WINDOW,
      startedAt: null,
      quotaHold: HOLD_STATUS,
    });
  });

  it('omits quotaHold entirely when nothing is held', async () => {
    const response = await nightShiftRoutes(statusCtx(null)).request('/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      active: false,
      source: null,
      window: WINDOW,
      startedAt: null,
    });
  });

  // The period the menu names has to come from the daemon: the UI can't
  // derive "when did this shift actually start" from the window hours —
  // a sleeping machine or mid-window work makes the two differ.
  it('names the running period with its own start', async () => {
    const ctx = {
      nightShift: {
        isActive: () => true,
        source: () => 'scheduled',
        quotaHoldStatus: () => null,
        isHeldOnBattery: () => false,
        windowBounds: () => ({ ...WINDOW, open: true }),
        startedAtIso: () => '2026-07-29T23:12:00.000Z',
      },
    } as unknown as ServiceContext;

    const body = (await (await nightShiftRoutes(ctx).request('/status')).json()) as {
      startedAt: string;
      window: { open: boolean };
    };
    expect(body.startedAt).toBe('2026-07-29T23:12:00.000Z');
    expect(body.window.open).toBe(true);
  });
});

describe('night-shift status on battery', () => {
  it('says the shift is standing down on battery', async () => {
    const ctx = {
      nightShift: {
        isActive: () => false,
        source: () => null,
        quotaHoldStatus: () => null,
        isHeldOnBattery: () => true,
        windowBounds: () => null,
        startedAtIso: () => null,
      },
    } as unknown as ServiceContext;
    const body = (await (await nightShiftRoutes(ctx).request('/status')).json()) as {
      heldOnBattery?: boolean;
    };
    expect(body.heldOnBattery).toBe(true);
  });
});

describe('night-shift tally', () => {
  function tallyCtx(events: Array<{ kind: string; at: string; details?: unknown }>) {
    let historyCalls = 0;
    // A real running shift keeps one persisted start time. Capture it once so
    // consecutive requests describe the same tally period even when the test
    // crosses a millisecond boundary.
    const startedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const ctx = {
      nightShift: {
        isActive: () => true,
        currentWindow: () => ({ startHour: 22, endHour: 6 }),
        startedAtIso: () => startedAt,
      },
      history: {
        listEvents: async () => {
          historyCalls++;
          return events;
        },
      },
      store: { listProjects: async () => [{ id: 'p1' }] },
      contentIndex: {
        workCountsSince: async () => ({ summarized: 42, reviewed: 7, described: 2 }),
      },
    } as unknown as ServiceContext;
    return { ctx, calls: () => historyCalls };
  }

  it('counts the finished work of the period across the log and the index', async () => {
    const at = new Date().toISOString();
    const { ctx } = tallyCtx([
      { kind: 'task.status.changed', at, details: { status: 'complete' } },
      { kind: 'task.status.changed', at, details: { status: 'paused' } },
      { kind: 'task.step.completed', at },
      { kind: 'workspace.write', at },
      { kind: 'tool.called', at },
    ]);

    const body = (await (await nightShiftRoutes(ctx).request('/tally')).json()) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      live: true,
      tasksCompleted: 1,
      stepsCompleted: 1,
      filesWritten: 1,
      toolCalls: 1,
      filesIndexed: 42,
      filesReviewed: 7,
      mediaDescribed: 2,
    });
  });

  // The menu polls every 5s; the build behind it sweeps the audit log and
  // opens every project's index.
  it('memoizes the build across a poll cadence', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-17T23:00:00.000Z'));
      const { ctx, calls } = tallyCtx([]);
      const routes = nightShiftRoutes(ctx);
      await routes.request('/tally');
      vi.advanceTimersByTime(5_000);
      await routes.request('/tally');
      expect(calls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
