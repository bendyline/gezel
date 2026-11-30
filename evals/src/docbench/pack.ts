/**
 * Launching docbench's task pack, DocBlocks' `@bendyline/docblocks-bench`. The mechanics are the
 * shared bench harness's (`../bench/pack-launch.ts`); this file knows only where DocBlocks keeps
 * its pack and which environment variables it reads.
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchPackManifest } from '@bendyline/gezel/eval';
import {
  type PackCommand,
  type PackRunOptions,
  describePack as describeAnyPack,
  readOutcomes,
  resolvePackCommand,
  runPackTrial as runAnyPackTrial,
} from '../bench/pack-launch.ts';

export { type PackCommand, readOutcomes };
export type { PackRunOptions };

/** Where a sibling DocBlocks checkout keeps its pack, for a developer's machine. */
function siblingDocblocksPack(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..', '..', 'docblocks', 'packages', 'bench');
}

/**
 * The pack to run: `--pack <dir>`, else GEZEL_DOCBENCH_PACK, else a sibling
 * `../docblocks/packages/bench`. A built pack (`dist/cli.js`) runs with Node;
 * an unbuilt checkout says how to build it rather than guessing at a loader.
 * `fixtures` points the pack at another fixture set laid out like its own,
 * such as a private holdout set.
 */
export function resolvePack(spec?: string, fixtures?: string): PackCommand {
  const pack = resolvePackCommand({
    ...(spec ? { spec } : {}),
    envVar: 'GEZEL_DOCBENCH_PACK',
    sibling: siblingDocblocksPack(),
    entry: 'dist/cli.js',
    missingHint:
      'Build it in DocBlocks (npm run build:core && npm run build:react && npm run build:bench), or pass --pack <path to packages/bench>.',
    tokenEnv: 'DOCBENCH_ENDPOINT_TOKEN',
    env: fixtures ? { DOCBENCH_FIXTURES_DIR: resolve(fixtures) } : {},
  });
  if (fixtures && !existsSync(fixtures)) throw new Error(`No fixture set at ${fixtures}`);
  return pack;
}

export function describePack(pack: PackCommand): Promise<BenchPackManifest> {
  return describeAnyPack(pack);
}

/** Run the pack against one endpoint; resolves when it exits. */
export function runPackTrial(pack: PackCommand, options: PackRunOptions): Promise<void> {
  return runAnyPackTrial(pack, options);
}
