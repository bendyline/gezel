/**
 * Locating meshbench's task pack: Molen's `scripts/meshbench` (plain ESM, no build step).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type PackCommand, resolvePackCommand } from '../bench/pack-launch.ts';

function siblingMolenPack(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..', '..', 'molen', 'scripts', 'meshbench');
}

/**
 * The pack: `--pack <dir>`, else GEZEL_MESHBENCH_PACK, else a sibling `../molen/scripts/meshbench`.
 * `fixtures` swaps in another fixture set laid out like the pack's own (a private holdout).
 */
export function resolveMeshbenchPack(spec?: string, fixtures?: string): PackCommand {
  const pack = resolvePackCommand({
    ...(spec ? { spec } : {}),
    envVar: 'GEZEL_MESHBENCH_PACK',
    sibling: siblingMolenPack(),
    entry: 'cli.mjs',
    missingHint:
      'Check out Molen beside this repository and build its packages (pnpm -r build in ../molen), or pass --pack <path to molen/scripts/meshbench>.',
    tokenEnv: 'MESHBENCH_ENDPOINT_TOKEN',
    env: fixtures ? { MESHBENCH_FIXTURES_DIR: resolve(fixtures) } : {},
  });
  if (fixtures && !existsSync(fixtures)) throw new Error(`No fixture set at ${fixtures}`);
  return pack;
}
