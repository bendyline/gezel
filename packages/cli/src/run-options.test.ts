import { type Project, turnCancelledMessage } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import {
  type RunEditsClient,
  allowRunEdits,
  parseRunTimeLimit,
  runErrorExitCode,
  runTimeLimitMs,
  unattendedRequested,
} from './run-options.js';

function client(project: Partial<Project>) {
  const updates: Array<Record<string, unknown>> = [];
  const fake = {
    getProject: vi.fn(async () => ({ id: 'p', name: 'p', ...project }) as Project),
    updateProject: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
      updates.push(patch);
      return { id: 'p', name: 'p', ...project, ...patch } as Project;
    }),
  };
  return { fake: fake as unknown as RunEditsClient, updates };
}

describe('gezel run --allow-edits', () => {
  it('lets the run change a read-only folder, then puts it back', async () => {
    const { fake, updates } = client({ workingDir: '/work/app' });
    const written: string[] = [];
    const restore = await allowRunEdits(fake, 'p', (t) => written.push(t));
    expect(updates).toEqual([{ managedWorkspaceWritePolicy: 'allow' }]);
    expect(written.join('')).toContain('/work/app');
    await restore?.();
    expect(updates.at(-1)?.managedWorkspaceWritePolicy).not.toBe('allow');
  });

  it('changes nothing in a folder that already allows edits', async () => {
    const { fake, updates } = client({
      workingDir: '/work/app',
      managedWorkspaceWritePolicy: 'allow',
    });
    expect(await allowRunEdits(fake, 'p', () => {})).toBeNull();
    expect(updates).toEqual([]);
  });
});

describe('gezel run --time-limit', () => {
  it('reads seconds, minutes and hours', () => {
    expect(parseRunTimeLimit('90')).toBe(90_000);
    expect(parseRunTimeLimit('90s')).toBe(90_000);
    expect(parseRunTimeLimit('15m')).toBe(900_000);
    expect(parseRunTimeLimit('1.5h')).toBe(5_400_000);
    expect(parseRunTimeLimit(' 2 minutes ')).toBe(120_000);
  });

  it('refuses what is not a duration, too short, or longer than a run may take', () => {
    expect(() => parseRunTimeLimit('soon')).toThrow(/duration/);
    expect(() => parseRunTimeLimit('5s')).toThrow(/at least/);
    expect(() => parseRunTimeLimit('5h')).toThrow(/at most/);
  });

  it('applies to unattended runs only', () => {
    expect(runTimeLimitMs(undefined, false)).toBeUndefined();
    expect(runTimeLimitMs('15m', true)).toBe(900_000);
    expect(() => runTimeLimitMs('15m', false)).toThrow(/--unattended/);
  });

  it('exits 124 when the run was stopped at its limit, 1 for any other error', () => {
    expect(runErrorExitCode([turnCancelledMessage('time-limit')])).toBe(124);
    expect(runErrorExitCode([`[llama.cpp] ${turnCancelledMessage('time-limit')}`])).toBe(124);
    expect(runErrorExitCode(['engine crashed'])).toBe(1);
  });
});

describe('GEZEL_UNATTENDED', () => {
  it('means the same as --unattended', () => {
    expect(unattendedRequested({ GEZEL_UNATTENDED: '1' })).toBe(true);
    expect(unattendedRequested({ GEZEL_UNATTENDED: 'TRUE' })).toBe(true);
    expect(unattendedRequested({ GEZEL_UNATTENDED: '0' })).toBe(false);
    expect(unattendedRequested({})).toBe(false);
  });
});
