import type { Task } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { findTaskLaunchSessionId } from './owner-thread.js';

type Lineage = Pick<Task, 'launchSessionId' | 'parentTaskRef' | 'cron'>;

function storeOf(tasks: Record<string, Lineage>) {
  return {
    readTask: async (projectId: string, num: number) =>
      (tasks[`${projectId}/${num}`] as Task | undefined) ?? null,
  };
}

describe('findTaskLaunchSessionId', () => {
  it("answers the task's own launcher", async () => {
    expect(await findTaskLaunchSessionId(storeOf({}), { launchSessionId: 'chat-1' })).toBe(
      'chat-1',
    );
  });

  it("answers a fanout shard with its host's launcher", async () => {
    const store = storeOf({ 'p/1': { launchSessionId: 'chat-1' } });
    expect(await findTaskLaunchSessionId(store, { parentTaskRef: 'p/1' })).toBe('chat-1');
  });

  it('walks past a host that has no launcher of its own', async () => {
    const store = storeOf({
      'p/1': { launchSessionId: 'chat-1' },
      'p/2': { parentTaskRef: 'p/1' },
    });
    expect(await findTaskLaunchSessionId(store, { parentTaskRef: 'p/2' })).toBe('chat-1');
  });

  it('stops at a schedule host', async () => {
    const store = storeOf({
      'p/1': { launchSessionId: 'chat-1', cron: { expression: '0 9 * * *' } },
    });
    expect(await findTaskLaunchSessionId(store, { parentTaskRef: 'p/1' })).toBeUndefined();
  });

  it('ends on a cycle or a missing parent', async () => {
    const cycle = storeOf({ 'p/1': { parentTaskRef: 'p/2' }, 'p/2': { parentTaskRef: 'p/1' } });
    expect(await findTaskLaunchSessionId(cycle, { parentTaskRef: 'p/1' })).toBeUndefined();
    expect(await findTaskLaunchSessionId(storeOf({}), { parentTaskRef: 'p/9' })).toBeUndefined();
  });
});
