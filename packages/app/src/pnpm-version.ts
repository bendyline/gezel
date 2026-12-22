/**
 * Pinned pnpm release that ships with this Gezel version.
 *
 * Gezel bundles pnpm's ordinary, platform-neutral npm package and launches
 * its JavaScript entrypoint with Gezel's separately bundled Node runtime.
 * This keeps system-toolset installs working without a global Node/pnpm
 * install and avoids redistributing pnpm's standalone executable.
 *
 * Bumping: run `node scripts/bump-pnpm.mjs <version>` — it fetches the
 * package, computes sha256s, and rewrites this file. The PR diff is the
 * audit trail. Never hand-edit a sha.
 */
export const PNPM_VERSION = '11.29.1';

/** sha256 of the exact ordinary `pnpm` package tarball from the npm registry. */
export const PNPM_PACKAGE_SHA256 =
  '80db3c56a93e915268e9e0f44cf98df41be811a0014bc01bbb9c1a732fc211cf';

/** sha256 of `package/LICENSE` embedded in that package tarball. */
export const PNPM_LICENSE_SHA256 =
  'cbc7e4f9b1da2c7db614f8b33e0489554edde1f4ef80364eadcf76df28573e78';
