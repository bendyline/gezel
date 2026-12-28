import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogRotator, redactLogLine } from './log-rotator.js';

const token = `ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;

describe('redactLogLine', () => {
  it('scrubs credential shapes and query tokens, like the daemon log file', () => {
    expect(redactLogLine(`gh says ${token}`)).toBe('gh says [REDACTED]');
    expect(redactLogLine('open https://127.0.0.1:6228/?token=abc123&x=1')).toBe(
      'open https://127.0.0.1:6228/?token=[REDACTED]&x=1',
    );
  });

  it('leaves ordinary lines alone', () => {
    const line = '[supervisor] extracted service bundle v1.26335.115 in 4m35s (34632 files)';
    expect(redactLogLine(line)).toBe(line);
  });
});

describe('LogRotator', () => {
  let dir = '';

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  // Every desktop path writes through here: a spawned daemon's output, an
  // embedded service's tee, and supervisor diagnostics.
  it('writes redacted lines to the service log', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-log-rotator-'));
    const rotator = new LogRotator({ dir });
    await rotator.write(`[gezeld] token in output ${token}`);
    await rotator.write('[gezeld] ready');
    await rotator.close();

    const [file] = await readdir(dir);
    expect(file).toMatch(/^service-\d{4}-\d{2}-\d{2}\.log$/);
    const text = await readFile(join(dir, file!), 'utf8');
    expect(text).toBe('[gezeld] token in output [REDACTED]\n[gezeld] ready\n');
  });

  // The main process ends the app on any unhandled error, and vitest fails the
  // run on one, so these two hold the promise that the log never raises any.
  it('drops lines when the log folder cannot be made, then recovers', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-log-rotator-'));
    const logs = join(dir, 'logs');
    await writeFile(logs, 'a file where the folder goes');
    const onFailure = vi.fn();
    const rotator = new LogRotator({ dir: logs, onFailure, retryAfterMs: 20 });
    await rotator.write('lost');
    await rotator.write('lost too');
    expect(onFailure).toHaveBeenCalledTimes(1);

    await rm(logs);
    await vi.waitFor(async () => {
      await rotator.write('kept');
      expect(await readdir(logs)).toHaveLength(1);
    });
    await rotator.close();
    const [file] = await readdir(logs);
    expect(await readFile(join(logs, file!), 'utf8')).toContain('kept\n');
  });

  it('survives a log file it cannot write', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gezel-log-rotator-'));
    // A folder with the log's own name fails the open, as a full disk fails a write.
    const today = new Date().toISOString().slice(0, 10);
    await mkdir(join(dir, `service-${today}.log`));
    const onFailure = vi.fn();
    const rotator = new LogRotator({ dir, onFailure });
    await rotator.write('lost');
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
    await rotator.write('lost too');
    await rotator.close();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});
