import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as atomic from '@bendyline/gezel-inference/internal/fs/atomic';
import {
  gezelPaths,
  projectArtifactsDir,
  projectTaskFile,
  projectTaskNextIdFile,
} from '@bendyline/gezel/paths';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskFilesStore } from './task-files-store.js';

describe('TaskFilesStore.nextProjectTaskNum', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'gezel-tasknum-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('a failed allocation rejects its caller without poisoning later ones', async () => {
    const store = new TaskFilesStore({ home });
    const counter = projectTaskNextIdFile(home, 'alpha');
    // An unreadable counter must fail closed, then recover after repair.
    await mkdir(counter, { recursive: true });
    await expect(store.nextProjectTaskNum('alpha')).rejects.toThrow();

    await rm(counter, { recursive: true, force: true });
    await expect(store.nextProjectTaskNum('alpha')).resolves.toBe(1);
    await expect(store.nextProjectTaskNum('alpha')).resolves.toBe(2);
  });

  it('a failure in one project leaves other projects unaffected', async () => {
    const store = new TaskFilesStore({ home });
    await mkdir(projectTaskNextIdFile(home, 'alpha'), { recursive: true });
    await expect(store.nextProjectTaskNum('alpha')).rejects.toThrow();
    await expect(store.nextProjectTaskNum('beta')).resolves.toBe(1);
  });

  it('releases a failed counter publication without reusing an issued number', async () => {
    const store = new TaskFilesStore({ home });
    expect(await store.nextProjectTaskNum('alpha')).toBe(1);
    const spy = vi
      .spyOn(atomic, 'writeFileAtomic')
      .mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    try {
      const results = await Promise.allSettled([
        store.nextProjectTaskNum('alpha'),
        new TaskFilesStore({ home }).nextProjectTaskNum('alpha'),
      ]);
      expect(results).toMatchObject([
        { status: 'rejected', reason: { code: 'ENOSPC' } },
        { status: 'fulfilled', value: 2 },
      ]);
    } finally {
      spy.mockRestore();
    }
    expect(await new TaskFilesStore({ home }).nextProjectTaskNum('alpha')).toBe(3);
  });

  // Gezels can create folders in the artifacts drawer. A stray numeric folder
  // there used to throw "repair it before creating a task" for every new task
  // in the project, or jump numbering to the end of the safe-integer range.
  it('ignores drawer folders no task could own', async () => {
    const drawer = projectArtifactsDir(home, 'alpha');
    await mkdir(join(drawer, 'tasks', '99999999999999999999'), { recursive: true });
    await mkdir(join(drawer, 'tasks', '9007199254740990'), { recursive: true });
    await mkdir(join(drawer, 'diffpacks', '123456789012345'), { recursive: true });
    await mkdir(join(drawer, 'tasks', '7'), { recursive: true });
    expect(await new TaskFilesStore({ home }).nextProjectTaskNum('alpha')).toBe(8);
  });

  it('still refuses an out-of-range number in the store-owned tasks folder', async () => {
    await mkdir(join(dirname(projectTaskFile(home, 'alpha', 1)), '..', '99999999999999999999'), {
      recursive: true,
    });
    await expect(new TaskFilesStore({ home }).nextProjectTaskNum('alpha')).rejects.toThrow(
      /repair it before creating a task/,
    );
  });
});

describe('TaskFilesStore.listAllTasks', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'gezel-task-list-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('ignores centralized OS/sync junk and unsafe dot folders during scheduler scans', async () => {
    const writeTask = async (projectId: string, num: number): Promise<void> => {
      const taskFile = projectTaskFile(home, projectId, num);
      await mkdir(dirname(taskFile), { recursive: true });
      await writeFile(
        taskFile,
        `${JSON.stringify({
          projectId,
          num,
          ref: `${projectId}/${num}`,
          title: 'Scheduler fixture',
          status: 'active',
          assignee: { kind: 'user' },
          createdBy: { kind: 'user' },
          craftbook: {
            id: 'fixture',
            name: 'Fixture',
            entryStepId: 'work',
            steps: [{ id: 'work', name: 'Work', createdAt: '2026-08-25T00:00:00.000Z' }],
            createdAt: '2026-08-25T00:00:00.000Z',
            updatedAt: '2026-08-25T00:00:00.000Z',
          },
          createdAt: '2026-08-25T00:00:00.000Z',
          updatedAt: '2026-08-25T00:00:00.000Z',
        })}\n`,
      );
    };

    await writeTask('alpha', 1);
    // These names are valid entity ids, so this proves the shared junk
    // predicate excludes them rather than relying only on id validation.
    await writeTask('Thumbs.db', 98);
    await writeTask('desktop.ini', 99);
    await writeTask('unfinished.partial', 100);
    await writeFile(join(gezelPaths(home).projects, '.DS_Store'), 'finder metadata');
    await mkdir(join(gezelPaths(home).projects, '.git'), { recursive: true });

    const tasks = await new TaskFilesStore({ home }).listAllTasks();
    expect(tasks.map((task) => task.ref)).toEqual(['alpha/1']);
  });

  it('reuses a listing until a task is written through the store or it is invalidated', async () => {
    const raw = (projectId: string, num: number, revision?: number) => ({
      projectId,
      num,
      ref: `${projectId}/${num}`,
      title: 'Listing fixture',
      status: 'active',
      assignee: { kind: 'user' },
      createdBy: { kind: 'user' },
      craftbook: {
        id: 'fixture',
        name: 'Fixture',
        entryStepId: 'work',
        steps: [{ id: 'work', name: 'Work', createdAt: '2026-08-25T00:00:00.000Z' }],
        createdAt: '2026-08-25T00:00:00.000Z',
        updatedAt: '2026-08-25T00:00:00.000Z',
      },
      createdAt: '2026-08-25T00:00:00.000Z',
      updatedAt: `2026-08-25T00:00:0${num}.000Z`,
      ...(revision !== undefined ? { revision } : {}),
    });
    const writeRaw = async (projectId: string, num: number) => {
      const taskFile = projectTaskFile(home, projectId, num);
      await mkdir(dirname(taskFile), { recursive: true });
      await writeFile(taskFile, `${JSON.stringify(raw(projectId, num))}\n`);
    };
    const store = new TaskFilesStore({ home });
    store.reuseListingInTests = true;
    await writeRaw('alpha', 1);
    expect((await store.listAllTasks()).map((t) => t.ref)).toEqual(['alpha/1']);

    // Written behind the store's back: the reused listing does not see it yet.
    await writeRaw('alpha', 2);
    expect((await store.listAllTasks()).map((t) => t.ref)).toEqual(['alpha/1']);

    // A write through the store makes the next listing read the folders again.
    await store.createTask(raw('alpha', 3) as unknown as Parameters<typeof store.createTask>[0]);
    expect((await store.listAllTasks()).map((t) => t.ref)).toEqual([
      'alpha/3',
      'alpha/2',
      'alpha/1',
    ]);

    await writeRaw('beta', 4);
    store.invalidateTaskListing();
    expect((await store.listAllTasks()).map((t) => t.ref)).toContain('beta/4');

    // The caller owns the array it gets.
    const first = await store.listAllTasks();
    first.pop();
    expect((await store.listAllTasks()).length).toBe(4);
  });
});
