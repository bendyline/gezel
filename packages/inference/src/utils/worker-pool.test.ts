import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WorkerPool } from './worker-pool.js';

let dir: string;
let entry: string;
let vitest: string | undefined;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-pool-'));
  entry = join(dir, 'double.mjs');
  // A plain worker speaking the pool's protocol, so the test needs no build.
  await writeFile(
    entry,
    [
      "import { parentPort } from 'node:worker_threads';",
      'parentPort.on("message", ({ id, job }) => {',
      '  if (job.exit) process.exit(3);',
      '  if (job.fail) parentPort.postMessage({ id, error: "no good" });',
      '  else parentPort.postMessage({ id, result: job.n * 2 });',
      '});',
    ].join('\n'),
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  if (vitest !== undefined) process.env.VITEST = vitest;
});

type Job = { n: number; fail?: boolean; exit?: boolean };

function threadPool(opts: { idleMs?: number } = {}) {
  vitest = process.env.VITEST;
  delete process.env.VITEST;
  return new WorkerPool<Job, number>({
    name: 'test-pool',
    entry: () => entry,
    runInline: async () => -1,
    ...opts,
  });
}

describe('WorkerPool', () => {
  it('runs jobs on threads and returns their results', async () => {
    const pool = threadPool();
    try {
      const results = await Promise.all([1, 2, 3, 4].map((n) => pool.run({ n })));
      expect(results).toEqual([2, 4, 6, 8]);
    } finally {
      await pool.shutdown();
    }
  });

  it('rejects a job the worker failed, and one whose thread died', async () => {
    const pool = threadPool();
    try {
      await expect(pool.run({ n: 1, fail: true })).rejects.toThrow('no good');
      await expect(pool.run({ n: 1, exit: true })).rejects.toThrow(/exited with code 3/);
      // A new thread takes the next job.
      expect(await pool.run({ n: 5 })).toBe(10);
    } finally {
      await pool.shutdown();
    }
  });

  it('runs inline under Vitest and when the entry is missing', async () => {
    const inline = new WorkerPool<Job, number>({
      name: 'inline-pool',
      entry: () => null,
      runInline: async (job) => job.n + 100,
    });
    expect(await inline.run({ n: 1 })).toBe(101);
    vitest = process.env.VITEST;
    delete process.env.VITEST;
    expect(await inline.run({ n: 2 })).toBe(102);
  });

  it('ends its threads when idle and starts again on the next job', async () => {
    const pool = threadPool({ idleMs: 50 });
    try {
      expect(await pool.run({ n: 1 })).toBe(2);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await pool.run({ n: 2 })).toBe(4);
    } finally {
      await pool.shutdown();
    }
  });
});
