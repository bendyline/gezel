import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  MLX_PROMPT_CACHE_MAX_IDLE_MS,
  markMlxPromptCacheLaunch,
  mlxPromptCacheFingerprint,
  sweepMlxPromptCache,
} from './prompt-cache-sweep.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 3, 12);

let base: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'gezel-mlx-cache-'));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const fp = (n: number) => n.toString(16).padStart(24, '0');

/** A fingerprint folder holding `bytes` of oMLX blocks, last started `ageDays` ago. */
async function folder(
  name: string,
  opts: { bytes?: number; ageDays?: number; root?: string } = {},
) {
  const dir = join(opts.root ?? base, name);
  await mkdir(join(dir, 'omlx-cache'), { recursive: true });
  await writeFile(join(dir, 'omlx-cache', 'block-0'), Buffer.alloc(opts.bytes ?? 10));
  const when = new Date(NOW - (opts.ageDays ?? 1) * DAY);
  await utimes(dir, when, when);
  return dir;
}

const sweep = (opts: {
  installed?: ReadonlySet<string> | null;
  totalBudgetBytes?: number;
  protectedDirs?: ReadonlySet<string>;
}) =>
  sweepMlxPromptCache({
    base,
    installed: opts.installed === undefined ? null : opts.installed,
    totalBudgetBytes: opts.totalBudgetBytes ?? Number.MAX_SAFE_INTEGER,
    protectedDirs: opts.protectedDirs ?? new Set(),
    now: NOW,
  });

describe('sweepMlxPromptCache', () => {
  it("removes the previous engine's files and keeps oMLX's, with the start time intact", async () => {
    const dir = await folder(fp(1));
    await writeFile(join(dir, '0a1b2c3d-0000-4000-8000-000000000000.safetensors'), 'x');
    await writeFile(join(dir, 'mlx-session-1.safetensors'), 'x');
    await writeFile(join(dir, 'prefix-band-ab.json'), '{}');
    await mkdir(join(base, `${fp(1)}-vision`));
    await writeFile(join(base, `${fp(1)}-vision`, 's.safetensors'), 'x');
    const started = new Date(NOW - 3 * DAY);
    await utimes(dir, started, started);

    const result = await sweep({});

    expect(result.legacyEntriesRemoved).toBe(4);
    expect(result.legacyBytesRemoved).toBe(5);
    expect(result.removed).toEqual([]);
    expect(existsSync(join(dir, 'omlx-cache', 'block-0'))).toBe(true);
    expect(existsSync(join(dir, 'mlx-session-1.safetensors'))).toBe(false);
    expect(existsSync(join(base, `${fp(1)}-vision`))).toBe(false);
    expect((await stat(dir)).mtimeMs).toBe(started.getTime());
  });

  it('removes a folder the previous engine left with nothing of oMLX in it', async () => {
    const dir = join(base, fp(2));
    await mkdir(dir);
    await writeFile(join(dir, 'prefix-abc.safetensors'), 'x');

    const result = await sweep({});

    expect(result.removed.map((r) => r.reason)).toEqual(['empty']);
    expect(existsSync(dir)).toBe(false);
  });

  it('removes folders of models that are no longer installed', async () => {
    const kept = await folder(fp(3));
    const gone = await folder(fp(4), { bytes: 100 });

    const result = await sweep({ installed: new Set([fp(3)]) });

    expect(result.removed).toEqual([{ path: gone, reason: 'orphan', bytes: 100 }]);
    expect(existsSync(kept)).toBe(true);
  });

  it('leaves orphans alone when the installed set is unknown', async () => {
    const dir = await folder(fp(5));
    await sweep({ installed: null });
    expect(existsSync(dir)).toBe(true);
  });

  it('removes a folder no engine has started on for a month', async () => {
    const idleDays = MLX_PROMPT_CACHE_MAX_IDLE_MS / DAY;
    const fresh = await folder(fp(6), { ageDays: idleDays - 1 });
    const stale = await folder(fp(7), { ageDays: idleDays + 1 });

    const result = await sweep({ installed: new Set([fp(6), fp(7)]) });

    expect(result.removed.map((r) => [r.path, r.reason])).toEqual([[stale, 'idle']]);
    expect(existsSync(fresh)).toBe(true);
  });

  it('removes the least recently started folders until the total fits', async () => {
    const oldest = await folder(fp(8), { bytes: 400, ageDays: 9 });
    const middle = await folder(fp(9), { bytes: 400, ageDays: 5 });
    const newest = await folder(fp(10), { bytes: 400, ageDays: 1 });

    const result = await sweep({ totalBudgetBytes: 900 });

    expect(result.removed.map((r) => [r.path, r.reason])).toEqual([[oldest, 'budget']]);
    expect(existsSync(middle)).toBe(true);
    expect(existsSync(newest)).toBe(true);
  });

  it('never removes a folder an engine of this process started on', async () => {
    const running = await folder(fp(11), { bytes: 1000, ageDays: 400 });

    const result = await sweep({
      installed: new Set(),
      totalBudgetBytes: 0,
      protectedDirs: new Set([running]),
    });

    expect(result.removed).toEqual([]);
    expect(existsSync(running)).toBe(true);
  });

  it("sweeps replicas' folders under the same rules", async () => {
    const replicaRoot = join(base, 'replica-1');
    const gone = await folder(fp(12), { root: replicaRoot });
    const kept = await folder(fp(13), { root: replicaRoot });

    const result = await sweep({ installed: new Set([fp(13)]) });

    expect(result.removed.map((r) => r.path)).toEqual([gone]);
    expect(existsSync(kept)).toBe(true);
  });

  it('protects a launched folder by default and stamps its start time', async () => {
    const dir = join(base, fp(14));
    await markMlxPromptCacheLaunch(dir);
    expect(Date.now() - (await stat(dir)).mtimeMs).toBeLessThan(60_000);

    const result = await sweepMlxPromptCache({
      base,
      installed: new Set(),
      totalBudgetBytes: 0,
      now: NOW,
    });

    expect(result.removed).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });
});

describe('mlxPromptCacheFingerprint', () => {
  it('is a 24-hex folder name that changes when the install does', () => {
    const model = { id: 'gemma', catalogVersion: '1.0.0', installedAt: 't1', modelDir: '/m' };
    expect(mlxPromptCacheFingerprint(model)).toMatch(/^[0-9a-f]{24}$/);
    expect(mlxPromptCacheFingerprint({ ...model })).toBe(mlxPromptCacheFingerprint(model));
    expect(mlxPromptCacheFingerprint({ ...model, catalogVersion: '1.0.1' })).not.toBe(
      mlxPromptCacheFingerprint(model),
    );
    expect(mlxPromptCacheFingerprint({ ...model, installedAt: 't2' })).not.toBe(
      mlxPromptCacheFingerprint(model),
    );
  });
});
