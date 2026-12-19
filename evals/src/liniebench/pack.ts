/**
 * Locating Liniebench's task pack: Linie's `packages/bench`, built with `pnpm build`.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type PackCommand, resolvePackCommand } from '../bench/pack-launch.ts';
import type { ArmBenchProfile } from '../meshbench/generate.ts';

/** The window Linie gives each question, on every computer. */
export const LINIEBENCH_LAUNCH_CONTEXT = 32_768;

export const LINIEBENCH_PROFILE: ArmBenchProfile = {
  name: 'liniebench',
  launchContext: LINIEBENCH_LAUNCH_CONTEXT,
  extraArgs: [],
  allowImages: false,
};

/** What people get. Scores are for this arm, and the others are compared with it. */
export const PRODUCT_ARM = 'product';

function siblingLiniePack(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..', '..', 'linie', 'packages', 'bench');
}

/**
 * The pack: `--pack <dir>`, else GEZEL_LINIEBENCH_PACK, else a sibling `../linie/packages/bench`.
 * `fixtures` names another set of the pack (`dev`), or a folder such as the private holdout.
 */
export function resolveLiniebenchPack(spec?: string, fixtures?: string): PackCommand {
  const isFolder = fixtures !== undefined && /[\\/]/u.test(fixtures);
  if (isFolder && !existsSync(fixtures)) throw new Error(`No fixture set at ${fixtures}`);
  return resolvePackCommand({
    ...(spec ? { spec } : {}),
    envVar: 'GEZEL_LINIEBENCH_PACK',
    sibling: siblingLiniePack(),
    entry: 'dist/cli.js',
    missingHint:
      'Check out Linie beside this repository and run `pnpm build` there, or pass --pack <path to linie/packages/bench>.',
    tokenEnv: 'LINIEBENCH_ENDPOINT_TOKEN',
    env: fixtures ? { LINIEBENCH_FIXTURES_DIR: isFolder ? resolve(fixtures) : fixtures } : {},
  });
}
