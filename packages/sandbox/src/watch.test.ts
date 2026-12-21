import { describe, expect, it } from 'vitest';
import { parseCpuTime, parsePs, treeOf } from './watch.js';

describe('parseCpuTime', () => {
  it.each([
    ['0:00.51', 510],
    ['34:27.93', 34 * 60_000 + 27_930],
    ['1234:05.00', 1234 * 60_000 + 5_000],
    ['01:02:03', 3_723_000],
    ['2-01:00:00', 49 * 3_600_000],
  ])('reads %s', (text, ms) => {
    expect(parseCpuTime(text)).toBe(ms);
  });

  it('refuses what is not a time', () => {
    expect(parseCpuTime('soon')).toBeNull();
  });
});

describe('treeOf', () => {
  const rows = parsePs(
    [
      '  1     0     1  37168  34:27.93',
      ' 10     1    10   1000   0:01.00', // the run
      ' 11    10    10   2000   0:02.00', // in its group
      ' 12    11    12   3000   0:03.00', // its own group, below the run
      ' 13     1    13   4000   0:04.00', // someone else
      'garbage',
    ].join('\n'),
  );

  it('parses each line that it can', () => {
    expect(rows.map((row) => row.pid)).toEqual([1, 10, 11, 12, 13]);
    expect(rows[1]).toEqual({ pid: 10, ppid: 1, pgid: 10, rssBytes: 1000 * 1024, cpuMs: 1000 });
  });

  it('finds the group and what descends from it, and nothing else', () => {
    expect(treeOf(rows, 10).map((row) => row.pid)).toEqual([10, 11, 12]);
  });
});
