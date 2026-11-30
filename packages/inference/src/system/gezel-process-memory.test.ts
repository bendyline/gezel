import type { MachineMemoryUsage } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import {
  parseProcessList,
  processTreePids,
  sampleDarwinGezelProcessMemory,
} from './gezel-process-memory.js';
import { withClientProcessMemory } from './memory.js';

const HOME = '/Users/test/.gezel-dev';

// A dev launch: Electron main (30417) with its helpers, the service in a
// utility process (30427) that started two tool servers and the MLX engine.
const DEV_TREE = `
    1     0 /sbin/launchd
30411  1601 node scripts/app.mjs
30417 30411 /path/Electron.app/Contents/MacOS/Electron .
30418 30417 /path/Electron Helper (GPU).app/Contents/MacOS/Electron Helper (GPU)
30427 30417 /path/Electron Helper.app/Contents/MacOS/Electron Helper --type=utility
30469 30417 /path/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)
18428 30427 node /repo/packages/mcp/dist/server.js
29610 30427 node /repo/packages/mcp/dist/server.js
33490 30427 ${HOME}/engines/uv/venvs/mlx/bin/python /repo/gezel_mlx_server.py --model ${HOME}/engines/mlx/m
44000  1601 /Applications/Visual Studio Code.app/Contents/MacOS/Code
`;

describe('processTreePids', () => {
  it('collects the roots and everything under them, nothing beside them', () => {
    const entries = parseProcessList(DEV_TREE);
    expect(processTreePids(entries, [30427]).sort((a, b) => a - b)).toEqual([
      18428, 29610, 30427, 33490,
    ]);
    expect(processTreePids(entries, [30427, 30417]).sort((a, b) => a - b)).toEqual([
      18428, 29610, 30417, 30418, 30427, 30469, 33490,
    ]);
  });

  it('never climbs to launchd, and keeps a root ps has not listed yet', () => {
    expect(processTreePids(parseProcessList(DEV_TREE), [1])).toEqual([]);
    expect(processTreePids([], [777])).toEqual([777]);
  });
});

describe('sampleDarwinGezelProcessMemory', () => {
  // 2026-11-29: the window, its helpers and the tool servers (about 1.7 GB)
  // were filed under "Other".
  it('measures the app hosting the service and every process the service started', async () => {
    const run = vi.fn(async (command: string, _args: string[]) =>
      command === '/bin/ps' ? DEV_TREE : 'Summary Footprint: 39580000000 B',
    );
    await expect(
      sampleDarwinGezelProcessMemory({
        home: HOME,
        platform: 'darwin',
        servicePid: 30427,
        appRootPid: 30417,
        run,
      }),
    ).resolves.toEqual({
      bytes: 39_580_000_000,
      engineProcessCount: 1,
      orphanedEngineProcessCount: 0,
    });
    const pids = run.mock.calls[1]![1].filter((_, i, all) => all[i - 1] === '--pid');
    expect(pids).toEqual(['18428', '29610', '30417', '30418', '30427', '30469', '33490']);
  });

  it('measures only its own tree for a daemon no app hosts', async () => {
    const run = vi.fn(async (command: string, _args: string[]) =>
      command === '/bin/ps' ? DEV_TREE : 'Summary Footprint: 1 B',
    );
    await sampleDarwinGezelProcessMemory({
      home: HOME,
      platform: 'darwin',
      servicePid: 30427,
      appRootPid: null,
      run,
    });
    const pids = run.mock.calls[1]![1].filter((_, i, all) => all[i - 1] === '--pid');
    expect(pids).toEqual(['18428', '29610', '30427', '33490']);
  });
});

describe('withClientProcessMemory', () => {
  const GB = 1024 ** 3;
  const usage = {
    kind: 'unified',
    totalBytes: 128 * GB,
    usedBytes: 101 * GB,
    gezelBytesEstimated: 30 * GB,
    gezelBytesObserved: 36 * GB,
    gezelInfraBytes: 3 * GB,
    gezelModelWeightsBytes: 16 * GB,
    gezelModelCacheBytes: 17 * GB,
    otherBytes: 65 * GB,
    cachedBytes: 16 * GB,
    freeBytes: 11 * GB,
  } as MachineMemoryUsage;

  it('moves the person’s own daemon and app from Other to Gezel', () => {
    expect(withClientProcessMemory(usage, 2 * GB)).toMatchObject({
      usedBytes: 101 * GB,
      gezelBytesEstimated: 32 * GB,
      gezelBytesObserved: 38 * GB,
      gezelInfraBytes: 5 * GB,
      otherBytes: 63 * GB,
    });
  });

  it('never moves more than Other holds, and leaves a video-memory pool alone', () => {
    expect(withClientProcessMemory({ ...usage, otherBytes: GB }, 2 * GB).otherBytes).toBe(0);
    const vram = { ...usage, kind: 'vram' } as MachineMemoryUsage;
    expect(withClientProcessMemory(vram, 2 * GB)).toBe(vram);
  });
});
