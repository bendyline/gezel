import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MlxLogFile } from './log.js';

describe('MlxLogFile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-mlx-log-'));
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T12:00:00Z') });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it('starts a new file when the day changes, and keeps writing', async () => {
    const log = new MlxLogFile(dir);
    log.write('yesterday');
    await log.flush();
    vi.setSystemTime(new Date('2026-12-25T00:00:01Z'));
    log.write('today');
    log.write('still today');
    await log.close();

    expect(await readFile(join(dir, 'mlx-server-2026-12-24.log'), 'utf8')).toBe('yesterday\n');
    expect(await readFile(join(dir, 'mlx-server-2026-12-25.log'), 'utf8')).toBe(
      'today\nstill today\n',
    );
  });

  it('starts a new file when the current one is full', async () => {
    const full = join(dir, 'mlx-server-2026-12-24.log');
    await writeFile(full, '');
    await truncate(full, 10 * 1024 * 1024);
    const log = new MlxLogFile(dir);
    log.write('next');
    await log.close();

    expect((await readdir(dir)).sort()).toEqual([
      'mlx-server-2026-12-24-1.log',
      'mlx-server-2026-12-24.log',
    ]);
    expect(await readFile(join(dir, 'mlx-server-2026-12-24-1.log'), 'utf8')).toBe('next\n');
  });
});
