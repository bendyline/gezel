import type { Task } from '@bendyline/gezel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { postSniffFeedback } from '../../sniff-feedback.ts';
import type { EvalContext } from '../../types.ts';
import { authorFanoutScenario } from './author-fanout.ts';
import { sendWorkerKickoff } from './helpers.ts';

vi.mock('../../sniff-feedback.ts', () => ({ postSniffFeedback: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

const BOOK_ID = 'store-health-sweep';

function context(opts: { spawn: boolean; tasks: Task[] }): EvalContext {
  return {
    meesterId: 'meester',
    state: new Map<string, unknown>(),
    log: vi.fn(),
    logChanged: vi.fn(),
    recordSniff: vi.fn(),
    client: {
      sendChatMessage: vi.fn(async () => ({})),
      listProjects: async () => ({
        projects: [{ id: 'store-health-sweep', name: 'Store Health Sweep' }],
      }),
      listCraftbooks: async () => ({
        craftbooks: [{ id: BOOK_ID, name: 'Store health sweep', source: 'local', stepCount: 2 }],
      }),
      getCraftbook: async () => ({
        craftbook: {
          id: BOOK_ID,
          steps: [{ id: 'fanout' }, { id: 'finish' }],
          ...(opts.spawn
            ? { spawn: { overFile: 'data/stores.json', steps: [{ id: 'write-up' }] } }
            : {}),
        },
      }),
      listProjectTasks: async () => ({ tasks: opts.tasks }),
      fetchProjectWorkspaceBlob: async () => {
        throw new Error('missing');
      },
    },
  } as unknown as EvalContext;
}

const run = (ref: string, status: string) =>
  ({ ref, status, craftbook: { id: BOOK_ID } }) as unknown as Task;
const child = (ref: string, parentTaskRef: string) =>
  ({ ref, status: 'active', craftbook: { id: 'task-3ec0bc01' }, parentTaskRef }) as unknown as Task;

describe('craftbook-author-fanout repair routing', () => {
  it('sends a book-shape repair to the author the kickoff went to', async () => {
    // Qwen 3.8 27B, 2026-12-29: a book with no spawn block, repaired by role,
    // reached a Developer-role step gezel that could not edit it.
    const ctx = context({ spawn: false, tasks: [run('store-health-sweep/2', 'complete')] });
    await sendWorkerKickoff(ctx, 'reza', 'store-health-sweep', 'Four stores need write-ups.');

    await authorFanoutScenario.successCheck(ctx);

    expect(postSniffFeedback).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({
        failReason: expect.stringContaining('declares no per-item fanout'),
      }),
      expect.objectContaining({ targetGezelId: 'reza' }),
    );
  });

  it('keeps ordinary routing while a sound book is still short of runs', async () => {
    const host = run('store-health-sweep/1', 'active');
    const ctx = context({
      spawn: true,
      tasks: [
        host,
        child('store-health-sweep/2', host.ref),
        child('store-health-sweep/3', host.ref),
      ],
    });
    await sendWorkerKickoff(ctx, 'reza', 'store-health-sweep', 'Four stores need write-ups.');

    await authorFanoutScenario.successCheck(ctx);

    expect(postSniffFeedback).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ failReason: expect.stringContaining('has produced 2 of') }),
      expect.not.objectContaining({ targetGezelId: expect.anything() }),
    );
  });
});
