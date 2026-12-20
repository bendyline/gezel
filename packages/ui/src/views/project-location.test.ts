import { describe, expect, it } from 'vitest';
import { projectLocationOf } from './project-location.js';

describe('projectLocationOf', () => {
  it('opens the Overview itself for a place saved when it was a tab of its own', () => {
    const part = { key: 'pj-alpha:overview', value: { projectId: 'pj-alpha', tab: 'overview' } };
    expect(projectLocationOf(part as never)).toEqual({
      projectId: 'pj-alpha',
      tab: 'map',
      view: 'overview',
    });
  });

  it('opens Tools for a place saved on the old Connections tab', () => {
    expect(
      projectLocationOf({
        key: 'k',
        value: { projectId: 'pj-alpha', tab: 'connections' },
      } as never),
    ).toEqual({ projectId: 'pj-alpha', tab: 'packages' });
  });

  it('keeps any other tab as it was, and refuses one this build has no name for', () => {
    expect(
      projectLocationOf({ key: 'k', value: { projectId: 'pj-alpha', tab: 'tasks' } } as never),
    ).toEqual({ projectId: 'pj-alpha', tab: 'tasks' });
    expect(
      projectLocationOf({ key: 'k', value: { projectId: 'pj-alpha', tab: 'nope' } } as never),
    ).toBeNull();
  });
});
