#!/usr/bin/env node
/**
 * Stamp every release-version surface with a date-based version.
 *
 * Format: 1.YYDDD.RUN
 *   YY  — two-digit year
 *   DDD — zero-padded day-of-year (001-366)
 *   RUN — caller-supplied increment (typically GitHub Actions run number)
 *
 * Example: on 2026-04-19 with run #42, version becomes 1.26109.42.
 *
 * Versions are sortable as plain SemVer (no prerelease suffix), which keeps
 * electron-updater happy — it would treat `1.0.0-42` as a prerelease and
 * skip auto-updating from it to a stable.
 *
 * Usage:
 *   node scripts/stamp-version.mjs --inc <N>
 *   node scripts/stamp-version.mjs --inc $GITHUB_RUN_NUMBER
 *   node scripts/stamp-version.mjs --version <X.Y.Z>
 *   node scripts/stamp-version.mjs --inc <N> --print  # do not write
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calVerDate, calVerPrefix } from './calver.mjs';
import { missingCoreVersionDeclaration, stampCoreVersionSource } from './core-version-stamp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const packagePaths = [
  resolve(repoRoot, 'package.json'),
  resolve(repoRoot, 'packages/app/package.json'),
  resolve(repoRoot, 'packages/core/package.json'),
  resolve(repoRoot, 'packages/service/package.json'),
];
// Rewritten in place, unlike the npm release's build-time stamp, because this
// only ever runs in a release job's throwaway checkout.
const coreVersionPath = resolve(repoRoot, 'packages/core/src/browser.ts');
// AppStream clients (Ubuntu App Center, GNOME Software, KDE Discover) read the
// installed version from the metainfo's <releases>. It holds one entry.
const metainfoPath = resolve(repoRoot, 'packages/app/assets/com.bendyline.gezel.metainfo.xml');
const metainfoReleasePattern = /<release version="[^"]*" date="[^"]*" \/>/g;

function arg(name) {
  const idx = process.argv.indexOf(name);
  if (idx === -1 || idx === process.argv.length - 1) return undefined;
  return process.argv[idx + 1];
}

const inc = arg('--inc');
const explicitVersion = arg('--version');
if ((inc === undefined) === (explicitVersion === undefined)) {
  console.error('usage: stamp-version.mjs (--inc <run-number> | --version <X.Y.Z>) [--print]');
  process.exit(1);
}
let version;
if (explicitVersion !== undefined) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(explicitVersion)) {
    console.error(
      `--version must be a numeric X.Y.Z version (got ${JSON.stringify(explicitVersion)})`,
    );
    process.exit(1);
  }
  version = explicitVersion;
} else {
  const incNum = Number.parseInt(inc, 10);
  if (!Number.isFinite(incNum) || incNum < 0 || String(incNum) !== inc) {
    console.error(`--inc must be a non-negative integer (got ${JSON.stringify(inc)})`);
    process.exit(1);
  }

  version = `${calVerPrefix()}.${incNum}`;
}

if (process.argv.includes('--print')) {
  console.log(version);
  process.exit(0);
}

// Read and validate every target before the first write. A missing/corrupt
// surface must never leave a checkout stamped only halfway.
const packageVersionPattern = /^ {2}"version": "[^"]*",$/m;
const packages = packagePaths.map((pkgPath) => {
  const source = readFileSync(pkgPath, 'utf8');
  JSON.parse(source);
  if (!packageVersionPattern.test(source)) {
    console.error(`could not find formatted top-level version field in ${pkgPath}`);
    process.exit(1);
  }
  return { pkgPath, source };
});
const coreSource = readFileSync(coreVersionPath, 'utf8');
const missingDeclaration = missingCoreVersionDeclaration(coreSource);
if (missingDeclaration) {
  console.error(`could not find ${missingDeclaration} declaration in ${coreVersionPath}`);
  process.exit(1);
}
const metainfoSource = readFileSync(metainfoPath, 'utf8');
if ((metainfoSource.match(metainfoReleasePattern) ?? []).length !== 1) {
  console.error(`expected exactly one <release version="…" date="…" /> in ${metainfoPath}`);
  process.exit(1);
}
// The day the version names, so the date matches the version even when a run
// finishes after midnight UTC; today for a version on another scheme.
const releaseDate = calVerDate(version) ?? new Date().toISOString().slice(0, 10);

for (const { pkgPath, source } of packages) {
  writeFileSync(pkgPath, source.replace(packageVersionPattern, `  "version": "${version}",`));
  console.log(`stamped ${pkgPath} → ${version}`);
}

// The content compat is already the calendar line here, so floors compare
// against the same value. Stamped explicitly anyway: the npm channel sets it
// to something else, and a checkout that only ran this must not inherit a
// stale compat.
writeFileSync(
  coreVersionPath,
  stampCoreVersionSource(coreSource, { version, contentCompat: version }),
);
console.log(`stamped ${coreVersionPath} → ${version}`);

writeFileSync(
  metainfoPath,
  metainfoSource.replace(
    metainfoReleasePattern,
    `<release version="${version}" date="${releaseDate}" />`,
  ),
);
console.log(`stamped ${metainfoPath} → ${version} (${releaseDate})`);
