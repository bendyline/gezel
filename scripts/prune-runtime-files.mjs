/**
 * Remove build-time-only files from a deployed runtime tree.
 *
 * `pnpm deploy` faithfully copies everything published by every production
 * dependency. That is the right default for correctness, but it also means a
 * packaged service carries thousands of source maps, TypeScript declarations,
 * debug symbols and dependency test suites that Node never opens. On Windows,
 * every one of those files is an individual tar extraction + Defender scan on
 * first launch.
 *
 * The two declaration exceptions below are real runtime assets: the service's
 * `/api/scripts/sdk-types` route reads them from disk and sends them to Monaco
 * so the in-app script editor has IntelliSense. Keep that allowlist narrow and
 * covered by tests rather than treating every first-party declaration as
 * runtime data.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

const SOURCE_MAP_SUFFIXES = [
  '.js.map',
  '.mjs.map',
  '.cjs.map',
  '.jsx.map',
  '.ts.map',
  '.mts.map',
  '.cts.map',
  '.tsx.map',
  '.css.map',
  '.wasm.map',
];

const DECLARATION_SUFFIXES = ['.d.ts', '.d.mts', '.d.cts'];

function slash(path) {
  return path.replace(/\\/g, '/');
}

/**
 * Declaration files the running product reads as content, not as Node types.
 */
export function isRuntimeDeclaration(relativePath) {
  const path = slash(relativePath);
  return (
    /(?:^|\/)node_modules\/@bendyline\/gezel-sdk\/dist\/[^/]+\.d\.ts$/.test(path) ||
    /(?:^|\/)node_modules\/@bendyline\/gezel\/dist\/checks\/index\.d\.ts$/.test(path)
  );
}

/**
 * Builds a deployed runtime never loads and must not carry.
 *
 * `kokoro-js` ships a browser bundle with eSpeak NG inlined. Node never
 * resolves it: the package's exports map offers only the Node entry, and that
 * one takes `phonemizer` as an ordinary dependency, which Gezel replaces with
 * the stub in packages/phonemizer-compat. But an unpacked dependency tree
 * copies every file in a package, and distributing the bytes is what GPL-3
 * turns on, not loading them. Gezel is MIT and ships through app stores.
 */
export function isUndistributableBundlerBuild(relativePath) {
  return /(?:^|\/)node_modules\/kokoro-js\/dist\/kokoro\.web\.js$/.test(slash(relativePath));
}

/**
 * Package folders no runtime reads.
 *
 * `@bendyline/squisq-react` lists Font Awesome as a dependency, yet its dist
 * already carries everything it uses: `dist/styles` bundles the stylesheets
 * beside copies of the webfonts, and the standalone player inlines them. So
 * `pnpm deploy` copied the whole package for nothing: an SVG per icon twice
 * (`svgs`, `svgs-full`), sprites, JS, SCSS and metadata, ~5,800 files and
 * ~41 MB, each one a tar extraction and a Defender scan on first launch. The
 * stylesheets, webfonts and license stay for anything that imports the
 * package's own CSS.
 */
export function isUnusedPackageAsset(relativePath) {
  return /(?:^|\/)node_modules\/@fortawesome\/fontawesome-free\/(?:svgs|svgs-full|sprites|sprites-full|js|metadata|scss|less)\//.test(
    slash(relativePath),
  );
}

/**
 * Split a path into the package that owns it (the folder after its last
 * `node_modules/`) and the parts inside that package. Null outside
 * node_modules.
 */
function packageParts(relativePath) {
  const parts = slash(relativePath).split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= parts.length) return null;
  const scoped = parts[at + 1].startsWith('@');
  const inside = at + (scoped ? 3 : 2);
  if (inside > parts.length) return null;
  return { name: parts.slice(at + 1, inside).join('/'), inner: parts.slice(inside) };
}

/**
 * Windows debug databases. node-pty publishes its prebuilds with their .pdb
 * files beside them: about 26 MB a Windows build that nothing loads.
 */
export function isDebugSymbolFile(relativePath) {
  return packageParts(relativePath) !== null && slash(relativePath).toLowerCase().endsWith('.pdb');
}

/** Package-root folders electron-builder also leaves out of app.asar. */
const PACKAGE_TEST_DIRECTORIES = new Set([
  'test',
  'tests',
  '__tests__',
  'powered-test',
  'example',
  'examples',
]);

/**
 * A dependency's own tests and examples: its package-root test folders, any
 * `__tests__` or `__mocks__` folder, and `*.test.*` / `*.spec.*` scripts.
 * The RC carried 1,286 of them, mostly zod's TypeScript sources under
 * DocBlocks. Gezel's own packages are exempt by owner, not by path: Gilde's
 * craftbook samples hold `test/` folders that gezels are handed as content.
 */
export function isPackageTestFile(relativePath) {
  const owner = packageParts(relativePath);
  if (!owner || owner.name.startsWith('@bendyline/') || owner.inner.length === 0) return false;
  const { inner } = owner;
  if (inner.length > 1 && PACKAGE_TEST_DIRECTORIES.has(inner[0])) return true;
  if (inner.slice(0, -1).some((part) => part === '__tests__' || part === '__mocks__')) return true;
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(inner[inner.length - 1]);
}

/**
 * Gilde's `authoring/` tree is the source its catalog content is generated
 * from (the catalog package's authoring scripts and tests read it from a
 * checkout); the runtime reads only `data/`. License and notice files stay:
 * `authoring/gstack/LICENSE.gstack` is the copy of gstack's MIT notice that
 * travels with the craftbooks adapted from it.
 */
export function isAuthoringSource(relativePath) {
  const owner = packageParts(relativePath);
  if (owner?.name !== '@bendyline/gilde' || owner.inner[0] !== 'authoring') return false;
  return !/^(?:licen[cs]e|notice|copying)/i.test(owner.inner[owner.inner.length - 1]);
}

/**
 * Return `source-map`, `type-declaration`, `bundler-only`, `unused-asset`,
 * `debug-symbols`, `test-file`, `authoring-source`, or null.
 */
export function runtimePruneReason(relativePath) {
  const path = slash(relativePath).toLowerCase();
  if (isUndistributableBundlerBuild(relativePath)) return 'bundler-only';
  if (isUnusedPackageAsset(relativePath)) return 'unused-asset';
  if (SOURCE_MAP_SUFFIXES.some((suffix) => path.endsWith(suffix))) return 'source-map';
  if (
    DECLARATION_SUFFIXES.some((suffix) => path.endsWith(suffix)) &&
    !isRuntimeDeclaration(relativePath)
  ) {
    return 'type-declaration';
  }
  if (isDebugSymbolFile(relativePath)) return 'debug-symbols';
  if (isPackageTestFile(relativePath)) return 'test-file';
  if (isAuthoringSource(relativePath)) return 'authoring-source';
  return null;
}

const ONNXRUNTIME_VERSIONED_DYLIB =
  /(?:^|\/)node_modules\/onnxruntime-node\/bin\/[^/]+\/darwin\/[^/]+\/(libonnxruntime\.(\d+))\.\d+\.\d+\.dylib$/;

function sha256File(path) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolveHash(hash.digest('hex')))
      .on('error', rejectHash);
  });
}

/**
 * onnxruntime-node's macOS build ships `libonnxruntime.1.30.0.dylib` and
 * `libonnxruntime.1.dylib` as two real 44 MB files, because an npm tarball
 * cannot carry the symlink between them. The binding links the short name,
 * which is also the library's own install name, so the versioned copy is
 * never opened. It is dropped only while the two are byte-identical, which
 * they are until signing; the bundle's onnxruntime import check proves the
 * binding still loads.
 */
export async function duplicateLibraryReason(fullPath, relativePath) {
  const match = ONNXRUNTIME_VERSIONED_DYLIB.exec(slash(relativePath));
  if (!match) return null;
  const sibling = join(dirname(fullPath), `${match[1]}.dylib`);
  const [own, other] = await Promise.all([lstat(fullPath), lstat(sibling)]).catch(() => []);
  if (!own?.isFile() || !other?.isFile() || own.size !== other.size) return null;
  const [ownHash, otherHash] = await Promise.all([sha256File(fullPath), sha256File(sibling)]);
  return ownHash === otherHash ? 'duplicate-library' : null;
}

/**
 * Prune disposable files under `root` and remove directories made empty by
 * the pass. Symlinks are never followed or removed here; bundle builders own
 * their symlink policy separately.
 */
export async function pruneRuntimeFiles(root, options = {}) {
  const dryRun = options.dryRun ?? false;
  const removed = [];
  const byReason = {
    'source-map': 0,
    'type-declaration': 0,
    'bundler-only': 0,
    'unused-asset': 0,
    'debug-symbols': 0,
    'test-file': 0,
    'authoring-source': 0,
    'duplicate-library': 0,
  };
  let bytes = 0;
  let emptyDirectories = 0;

  async function walk(dir, isRoot = false) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    let survivors = 0;
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        survivors += 1;
        continue;
      }
      if (entry.isDirectory()) {
        const empty = await walk(full);
        if (empty) {
          emptyDirectories += 1;
          if (!dryRun) await rmdir(full);
        } else {
          survivors += 1;
        }
        continue;
      }
      if (!entry.isFile()) {
        survivors += 1;
        continue;
      }
      const rel = relative(root, full);
      const reason = runtimePruneReason(rel) ?? (await duplicateLibraryReason(full, rel));
      if (!reason) {
        survivors += 1;
        continue;
      }
      const size = await stat(full).then(
        (value) => value.size,
        () => 0,
      );
      removed.push({ path: full, reason, size });
      byReason[reason] += 1;
      bytes += size;
      if (!dryRun) await rm(full, { force: true });
    }
    return !isRoot && survivors === 0;
  }

  await walk(root, true);
  return { removed, byReason, bytes, emptyDirectories };
}

/** Prune and emit a stable one-line build report. */
export async function pruneRuntimeFilesWithReport(root, options = {}) {
  const result = await pruneRuntimeFiles(root, options);
  console.log(
    `[prune-runtime] removed ${result.removed.length} files ` +
      `(${result.byReason['source-map']} source maps, ` +
      `${result.byReason['type-declaration']} declarations, ` +
      `${result.byReason['bundler-only']} undistributable bundler builds, ` +
      `${result.byReason['unused-asset']} unused package assets, ` +
      `${result.byReason['debug-symbols']} debug symbol files, ` +
      `${result.byReason['test-file']} dependency tests and examples, ` +
      `${result.byReason['authoring-source']} catalog authoring sources, ` +
      `${result.byReason['duplicate-library']} duplicate libraries; ` +
      `${(result.bytes / 1048576).toFixed(1)} MB) and ` +
      `${result.emptyDirectories} empty directories`,
  );
  return result;
}

/**
 * Assert that the declaration allowlist still covers the files consumed by
 * `/api/sdk/types`. This runs against the real deployed graph after pruning,
 * so a future SDK output-layout change fails the release build loudly.
 */
export async function verifyRuntimeDeclarationAssets(root) {
  const sdkDist = join(root, 'node_modules', '@bendyline', 'gezel-sdk', 'dist');
  const sdkEntries = await readdir(sdkDist, { withFileTypes: true }).catch(() => []);
  const sdkDeclarations = sdkEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.d.ts'))
    .map((entry) => join(sdkDist, entry.name));
  const checksDeclaration = join(
    root,
    'node_modules',
    '@bendyline',
    'gezel',
    'dist',
    'checks',
    'index.d.ts',
  );
  const checksSize = await stat(checksDeclaration).then(
    (value) => value.size,
    () => 0,
  );
  if (sdkDeclarations.length === 0 || checksSize === 0) {
    throw new Error(
      '[prune-runtime] runtime declaration assets are missing; the script editor would lose Gezel SDK IntelliSense',
    );
  }
  return {
    sdkDeclarations: sdkDeclarations.length,
    checksDeclaration,
    total: sdkDeclarations.length + 1,
  };
}
