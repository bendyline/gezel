/**
 * electron-builder `beforePack` hook. It runs before electron-builder copies
 * anything, on every platform:
 *
 * 1. Strip `sourceMappingURL` comments from the web builds staged in
 *    dist/ui and dist/office. Their maps stay beside them for local
 *    `pnpm app` runs, and electron-builder.yml leaves every map out of the
 *    installer, so without this the installer ships ~555 comments pointing
 *    at files that are not there. Only at
 *    packaging: a dev renderer keeps its maps until the next pack, and the
 *    next `pnpm build` copies fresh ones. dist/main.js keeps its comment on
 *    purpose (electron-builder.yml keeps Electron-process maps for local
 *    builds).
 *
 * 2. On Windows, compile the installer's permission helper (gezel-acl.exe)
 *    so `win.extraFiles` can ship it. electron-builder signs an extraFiles
 *    executable as it copies it (through sign.cjs), and the afterPack sweep
 *    catches one that copy missed. Not the native release: the helper is
 *    .NET IL, the same for every arch, and its arguments must match this
 *    release's NSIS hooks. A failed compile fails the build: without the
 *    helper the installer cannot secure the machine data folder and never
 *    registers the machine service. See build-installer-security.cjs.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { compileInstallerSecurity } = require('./build-installer-security.cjs');

const STAGED_WEB_BUILDS = ['dist/ui', 'dist/office'];

function appDirOf(context) {
  const info = context.packager?.info;
  return info?.appDir ?? info?.projectDir ?? null;
}

async function stripStagedSourcemapComments(appDir) {
  const roots = STAGED_WEB_BUILDS.map((dir) => path.join(appDir, dir)).filter((dir) =>
    fs.existsSync(dir),
  );
  if (roots.length === 0) return null;
  const script = path.join(__dirname, '..', '..', '..', 'scripts', 'strip-sourcemap-comments.mjs');
  const { stripSourcemapComments } = await import(pathToFileURL(script).href);
  const result = await stripSourcemapComments(roots);
  console.log(
    `[strip-sourcemaps] removed ${result.commentsRemoved} comment(s) from ${result.filesChanged} staged web file(s)`,
  );
  return result;
}

module.exports = async function beforePack(context) {
  const appDir = appDirOf(context);
  if (appDir) await stripStagedSourcemapComments(appDir);
  if (context.electronPlatformName !== 'win32') return;
  const built = compileInstallerSecurity();
  console.log(`[installer-security] built ${built}`);
};
