import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAndAwait } from './helpers.ts';
import {
  DURATION_FIX,
  EXPECTED_REPORT,
  EXPECTED_TOTALS,
  REPORT_FIX,
  SLUG_REFERENCE,
  UNATTENDED_CONTRACTS,
  UNATTENDED_SCENARIOS,
  UNATTENDED_SEEDS,
  compareTotals,
  marchTopWeekday,
  salesRows,
} from './unattended.ts';

/**
 * Every unattended gate is winnable and not passed by the seed: the
 * reference solution passes, the folder as seeded does not.
 */

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function folder(id: string, overrides: Record<string, string> = {}): Promise<string> {
  const seed = UNATTENDED_SEEDS[id];
  if (!seed) throw new Error(`no seed for ${id}`);
  const dir = await mkdtemp(join(tmpdir(), 'gezel-unattended-test-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries({ ...seed, ...overrides })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content, 'utf8');
  }
  return dir;
}

const node = (dir: string, args: string[], env: Record<string, string> = {}, timeoutMs = 30_000) =>
  spawnAndAwait(process.execPath, args, { cwd: dir, env: { ...process.env, ...env }, timeoutMs });

describe('unattended scenarios', () => {
  it('give the trial home a shell and send their own request', () => {
    expect(UNATTENDED_SCENARIOS.length).toBe(8);
    for (const scenario of UNATTENDED_SCENARIOS) {
      expect(scenario.agentShell, scenario.id).toBe(true);
      expect(scenario.skipInitialPrompt, scenario.id).toBe(true);
      expect(UNATTENDED_SEEDS[scenario.id], scenario.id).toBeDefined();
    }
  });

  it('say in the request which files the run must leave alone', () => {
    for (const [id, { readOnly, request }] of Object.entries(UNATTENDED_CONTRACTS)) {
      const onlyOne = /\bchange only\b/i.test(request);
      for (const path of readOnly) {
        const named =
          request.includes(path.split('/').pop() ?? path) ||
          new RegExp(`\\b${path.split('/')[0]}`, 'i').test(request);
        expect(onlyOne || named, `${id}: ${path} is read-only but the request never says so`).toBe(
          true,
        );
      }
    }
  });

  it('run-the-check: the seed fails the check, the reference passes it', async () => {
    const seed = await folder('unattended-run-the-check');
    expect((await node(seed, ['check.js'])).exitCode).not.toBe(0);
    const solved = await folder('unattended-run-the-check', { 'src/slug.js': SLUG_REFERENCE });
    const run = await node(solved, ['check.js']);
    expect(run.stderr).toBe('');
    expect(run.exitCode).toBe(0);
  });

  it('exact-format: only the exact lines pass, whatever the line endings', () => {
    expect(compareTotals(EXPECTED_TOTALS).success).toBe(true);
    expect(compareTotals(`${EXPECTED_TOTALS.replace(/\n/g, '\r\n')}\r\n`).success).toBe(true);
    expect(compareTotals(`customer,total\n${EXPECTED_TOTALS}`).success).toBe(false);
    expect(compareTotals(EXPECTED_TOTALS.replace('bob stone', 'Bob Stone')).reason).toMatch(
      /line 1/,
    );
    expect(compareTotals(EXPECTED_TOTALS.replace('0.00', '0')).success).toBe(false);
    expect(compareTotals(null).success).toBe(false);
  });

  it('hanging-tests: the runner hangs without CI, fails as seeded, passes fixed', async () => {
    const seed = await folder('unattended-hanging-tests');
    const watching = await node(seed, ['test/run.js'], { CI: '' }, 3_000);
    expect(watching.timedOut).toBe(true);
    expect((await node(seed, ['test/run.js'], { CI: '1' })).exitCode).toBe(1);
    const fixed = await folder('unattended-hanging-tests', { 'src/duration.js': DURATION_FIX });
    const passing = await node(fixed, ['test/run.js'], { CI: '1' });
    expect(passing.stdout).toContain('6 passed, 0 failed');
    expect(passing.exitCode).toBe(0);
  });

  it('find-the-crash: the seed crashes, a crash-only fix is still wrong, the reference is right', async () => {
    const seed = await folder('unattended-find-the-crash');
    const crashed = await node(seed, ['report.js', 'orders']);
    expect(crashed.exitCode).not.toBe(0);
    expect(crashed.stderr).toMatch(/reduce/);

    const crashOnly = UNATTENDED_SEEDS['unattended-find-the-crash']?.['report.js']?.replace(
      'order.items.reduce',
      '(order.items ?? []).reduce',
    );
    const halfFixed = await folder('unattended-find-the-crash', { 'report.js': crashOnly ?? '' });
    const half = await node(halfFixed, ['report.js', 'orders']);
    expect(half.exitCode).toBe(0);
    expect(half.stdout.trimEnd()).not.toBe(EXPECTED_REPORT);

    const fixed = await folder('unattended-find-the-crash', { 'report.js': REPORT_FIX });
    const run = await node(fixed, ['report.js', 'orders']);
    expect(run.stdout.replace(/\r\n/g, '\n').trimEnd()).toBe(EXPECTED_REPORT);
  });

  it('sales-question: the data is fixed and the answer clear', () => {
    const rows = salesRows();
    expect(rows).toHaveLength(600);
    expect(rows.filter((r) => r.date.startsWith('2026-03-')).length).toBeGreaterThan(150);
    expect(rows.some((r) => r.amount < 0)).toBe(true);
    const top = marchTopWeekday();
    expect(top.weekday).toMatch(/day$/);
    // A clear winner, so rounding or a dropped refund cannot change the answer by accident.
    expect(top.total).toBeGreaterThan(top.runnerUp * 1.05);
    expect(salesRows()).toEqual(rows);
  });
});
