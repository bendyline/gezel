import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
});
