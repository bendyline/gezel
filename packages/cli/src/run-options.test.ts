import type { Project } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import { type RunEditsClient, allowRunEdits, unattendedRequested } from './run-options.js';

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

describe('GEZEL_UNATTENDED', () => {
  it('means the same as --unattended', () => {
    expect(unattendedRequested({ GEZEL_UNATTENDED: '1' })).toBe(true);
    expect(unattendedRequested({ GEZEL_UNATTENDED: 'TRUE' })).toBe(true);
    expect(unattendedRequested({ GEZEL_UNATTENDED: '0' })).toBe(false);
    expect(unattendedRequested({})).toBe(false);
  });
});
