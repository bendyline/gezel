#!/usr/bin/env node
/**
 * Prepare one package after multi-semantic-release has computed its next
 * version: restore local dependency declarations to `workspace:*`, then
 * rebuild core with the product version stamped in when preparing core.
 *
 * WHY THIS EXISTS: `GEZEL_VERSION` is a source constant, not a read of
 * `package.json`, because core is bundled for the browser too and cannot reach
 * for `node:module` at runtime. Every other package imports it rather than
 * inlining it — core is `external` to their tsup builds — so core's `dist` is
 * the single place the product version lives. Without this hook the release
 * workflow's `pnpm build` runs BEFORE semantic-release writes any version, and
 * every published package reports `0.0.0` forever: `gezel --version`,
 * `/api/health` (which the UI renders as "development build"), the system
 * diagnostics, the OpenAPI document, and the engine-download User-Agent.
 *
 * semantic-release runs this with cwd set to the package directory, once per
 * package. Dependency normalization is required for every package because
 * multi-semantic-release replaces workspace ranges with concrete versions
 * before calling configured prepare plugins. Only `packages/core` performs
 * the additional stamped rebuild. publish-npm-release.mjs also runs it for
 * core when it publishes a core version an earlier run tagged, since this
 * run's build of core was never stamped.
 *
 * The stamp goes into core's build, never into `packages/core/src/browser.ts`
 * (see scripts/core-version-stamp.mjs): the checkout stays at `0.0.0`, so
 * nothing stamped can reach a commit, including one made while
 * rehearse-npm-release.mjs runs this script inside `pnpm all`.
 *
 * Env:
 *   GEZEL_RELEASE_DRY_RUN=1  print what would happen instead of doing it.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calVerPrefix } from './calver.mjs';
import { coreEntryPath, readCoreBuiltEntry } from './core-built-entry.mjs';
import {
  CORE_VERSION_SOURCE,
  missingCoreVersionDeclaration,
  releaseStampEnv,
} from './core-version-stamp.mjs';
import { spawnPnpmSync } from './pnpm-cli.mjs';
import {
  findWorkspaceDependencyViolations,
  normalizeWorkspaceManifest,
  readWorkspaceManifests,
} from './workspace-dependencies.mjs';

const version = process.argv[2];
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = process.cwd();
const dryRun = process.env.GEZEL_RELEASE_DRY_RUN === '1';

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\w.]+)?$/.test(version ?? '')) {
  console.error(`prepare-package: expected a version argument, got ${JSON.stringify(version)}`);
  process.exit(1);
}

// multi-semantic-release deliberately replaces changed local workspace ranges
// with the versions it selected before calling semantic-release's prepare
// plugins. Restore the source invariant before the release commit. The
// published pins need none of that rewrite: publish-npm-release.mjs runs after
// every package carries its final version, and pnpm turns each workspace:*
// into the sibling's version on disk.
let currentRecord;
let workspaceNames;
try {
  const workspace = readWorkspaceManifests(repoRoot);
  currentRecord = workspace.records.find(
    ({ path }) => resolve(path) === resolve(packageDir, 'package.json'),
  );
  workspaceNames = workspace.names;
} catch (err) {
  console.error(`prepare-package: could not inspect workspace manifests: ${err.message}`);
  process.exit(1);
}

if (!currentRecord) {
  console.error(`prepare-package: ${packageDir} is not a Gezel workspace package`);
  process.exit(1);
}

const dependencyChanges = findWorkspaceDependencyViolations(currentRecord.manifest, workspaceNames);
if (dependencyChanges.length > 0) {
  const action = dryRun ? 'would restore' : 'restored';
  console.log(
    `prepare-package: ${action} ${dependencyChanges.length} workspace dependency specifier(s) in ${currentRecord.manifest.name}`,
  );
}
if (!dryRun && dependencyChanges.length > 0)
  normalizeWorkspaceManifest(currentRecord, workspaceNames);

if (basename(packageDir) !== 'core') process.exit(0);

// Checked here, before the build, so a drifted declaration fails with its
// name rather than as a tsup plugin error.
const sourcePath = resolve(repoRoot, CORE_VERSION_SOURCE);
const missing = missingCoreVersionDeclaration(readFileSync(sourcePath, 'utf8'));
if (missing) {
  console.error(`prepare-package: could not find ${missing} declaration in ${sourcePath}`);
  process.exit(1);
}

// npm versions are semver and carry no date, but gilde's `minGezelVersion`
// floors are authored as `1.YYDDD`. Stamp today's calendar line alongside the
// published version so floors are compared on the axis they were written for;
// see GEZEL_CONTENT_COMPAT in packages/core/src/browser.ts.
const contentCompat = calVerPrefix();

if (dryRun) {
  console.log(
    `prepare-package: [dry run] would stamp GEZEL_VERSION = '${version}', GEZEL_CONTENT_COMPAT = '${contentCompat}' into a core rebuild`,
  );
  process.exit(0);
}

console.log(
  `prepare-package: rebuilding core with GEZEL_VERSION = '${version}', GEZEL_CONTENT_COMPAT = '${contentCompat}'`,
);

// Rebuild so the tarball publish-npm-release.mjs packs carries the stamp. The
// workflow's earlier `pnpm build` predates the version being known.
const result = spawnPnpmSync(['--filter', '@bendyline/gezel', 'run', 'build'], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: { ...process.env, ...releaseStampEnv({ version, contentCompat }) },
});

if (result.error) {
  console.error(`prepare-package: failed to spawn pnpm: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

const built = readCoreBuiltEntry(coreEntryPath(repoRoot));
if (!built.includes(version)) {
  console.error(
    `prepare-package: core rebuilt but its built entry (dist/index.js and its chunks) does not carry ${version} — refusing to publish a mis-stamped core`,
  );
  process.exit(1);
}
// An unstamped compat value ships a build that every content floor treats as a
// dev build, silently disabling the gate for every consumer of this release.
if (!new RegExp(`GEZEL_CONTENT_COMPAT\\s*=\\s*"${contentCompat}"`).test(built)) {
  console.error(
    `prepare-package: core rebuilt but its built entry (dist/index.js and its chunks) does not carry GEZEL_CONTENT_COMPAT ${contentCompat} — refusing to publish a build that cannot honour content floors`,
  );
  process.exit(1);
}
console.log(`prepare-package: core dist carries ${version} (content compat ${contentCompat})`);
