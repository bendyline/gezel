import type { Task } from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CliError } from './connection.js';
import { printTaskWait } from './task-wait-report.js';

const task = (status: Task['status'], extra: Partial<Task> = {}) =>
  ({ status, projectId: 'p', num: 1, ref: 'p/1', craftbook: {}, ...extra }) as Task;

function clientFor(found: Task, notes: Array<{ at: string; text: string }> = []) {
  return {
    getTaskByRef: vi.fn().mockResolvedValue(found),
    listTaskChildren: vi.fn(),
    listTaskNotes: vi.fn().mockResolvedValue({ notes }),
    listProjectArtifacts: vi.fn().mockRejectedValue(new Error('offline')),
    resolveReferenceFileLocation: vi.fn().mockRejectedValue(new Error('offline')),
  } as unknown as GezelClient;
}

describe('printTaskWait', () => {
  let log: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  const exitCode = process.exitCode;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = exitCode;
  });

  it('says why a blocked task stopped and where its notes are', async () => {
    const client = clientFor(task('paused'), [
      { at: '2026-12-13T10:00:00Z', text: '# Paused for help\n\nThe folder is read-only.' },
    ]);
    const result = await printTaskWait(client, 'p/1', { timeoutMs: 100 });
    expect(result.outcome).toBe('blocked');
    expect(process.exitCode).toBe(2);
    expect(log).toHaveBeenCalledWith('p/1: blocked');
    expect(error).toHaveBeenCalledWith('Paused for help: The folder is read-only.');
    expect(error).toHaveBeenCalledWith('See its notes with `gezel task notes p/1`.');
  });

  it('reports a finished task as one JSON line even when its output cannot be listed', async () => {
    const result = await printTaskWait(
      clientFor(task('complete', { artifactDir: 'tasks/1' })),
      'p/1',
      { json: true, timeoutMs: 100 },
    );
    expect(result.outcome).toBe('complete');
    expect(process.exitCode).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      outcome: 'complete',
      exitCode: 0,
    });
  });

  it('refuses to copy the output of a task that has no folder', async () => {
    await expect(
      printTaskWait(clientFor(task('complete')), 'p/1', { timeoutMs: 100, out: 'out' }),
    ).rejects.toBeInstanceOf(CliError);
  });
});
