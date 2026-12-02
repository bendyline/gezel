import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  duplicateLibraryReason,
  isRuntimeDeclaration,
  pruneRuntimeFiles,
  runtimePruneReason,
  verifyRuntimeDeclarationAssets,
} from './prune-runtime-files.mjs';

describe('runtimePruneReason', () => {
  it('classifies JavaScript, TypeScript, CSS, and WebAssembly source maps', () => {
    for (const name of [
      'dist/index.js.map',
      'dist/index.mjs.map',
      'dist/index.cjs.map',
      'src/index.ts.map',
      'src/index.mts.map',
      'styles/app.css.map',
      'debug/engine.wasm.map',
    ]) {
      assert.equal(runtimePruneReason(name), 'source-map', name);
    }
  });

  it('does not mistake an ordinary map data file for a source map', () => {
    assert.equal(runtimePruneReason('data/world.map'), null);
  });

  it('removes declarations except the two editor type surfaces', () => {
    assert.equal(runtimePruneReason('dist/index.d.ts'), 'type-declaration');
    assert.equal(
      runtimePruneReason('node_modules/openai/resources/index.d.mts'),
      'type-declaration',
    );
    assert.equal(runtimePruneReason('node_modules/date-fns/index.d.cts'), 'type-declaration');
    assert.equal(runtimePruneReason('node_modules/@bendyline/gezel-sdk/dist/index.d.ts'), null);
    assert.equal(runtimePruneReason('node_modules/@bendyline/gezel/dist/checks/index.d.ts'), null);
    assert.equal(
      isRuntimeDeclaration('nested/node_modules/@bendyline/gezel-sdk/dist/types-a1b2c3.d.ts'),
      true,
    );
  });

  it('keeps executable TypeScript source for packages that expose or load it at runtime', () => {
    assert.equal(runtimePruneReason('node_modules/example/src/index.ts'), null);
    assert.equal(runtimePruneReason('node_modules/example/bin/loader.mts'), null);
    assert.equal(runtimePruneReason('node_modules/example/config.cts'), null);
  });
});

describe('pruneRuntimeFiles', () => {
  let root;

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'gezel-runtime-prune-'));
    const files = {
      'dist/index.js': 'export const ready = true;',
      'dist/index.js.map': '{}',
      'dist/types/only.d.ts': 'export interface Only {}',
      'node_modules/openai/index.js': 'module.exports = {};',
      'node_modules/openai/index.d.mts': 'export interface OpenAI {}',
      'node_modules/openai/src/index.ts': 'export const source = true;',
      'node_modules/@bendyline/gezel-sdk/dist/index.d.ts': 'export interface Sdk {}',
      'node_modules/@bendyline/gezel-sdk/dist/types-abc.d.ts': 'export interface Shared {}',
      'node_modules/@bendyline/gezel/dist/checks/index.d.ts': 'export interface Checks {}',
      'node_modules/@bendyline/gezel/dist/index.d.ts': 'export interface Core {}',
      'node_modules/maps/data/world.map': 'runtime map data',
      'node_modules/maps/debug/worker.wasm.map': '{}',
      'node_modules/pkg/LICENSE': 'license',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), content);
    }
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('prunes only disposable files and removes newly empty directories', async () => {
    const result = await pruneRuntimeFiles(root);
    assert.deepEqual(result.byReason, {
      'source-map': 2,
      'type-declaration': 3,
      'bundler-only': 0,
      'unused-asset': 0,
      'debug-symbols': 0,
      'test-file': 0,
      'authoring-source': 0,
      'duplicate-library': 0,
    });
    assert.equal(result.removed.length, 5);

    for (const path of [
      'dist/index.js.map',
      'dist/types/only.d.ts',
      'node_modules/openai/index.d.mts',
      'node_modules/@bendyline/gezel/dist/index.d.ts',
      'node_modules/maps/debug/worker.wasm.map',
    ]) {
      assert.equal(existsSync(join(root, path)), false, path);
    }
    assert.equal(existsSync(join(root, 'dist/types')), false);

    for (const path of [
      'dist/index.js',
      'node_modules/openai/index.js',
      'node_modules/openai/src/index.ts',
      'node_modules/@bendyline/gezel-sdk/dist/index.d.ts',
      'node_modules/@bendyline/gezel-sdk/dist/types-abc.d.ts',
      'node_modules/@bendyline/gezel/dist/checks/index.d.ts',
      'node_modules/maps/data/world.map',
      'node_modules/pkg/LICENSE',
    ]) {
      assert.equal(existsSync(join(root, path)), true, path);
    }

    const declarations = await verifyRuntimeDeclarationAssets(root);
    assert.deepEqual(
      { sdkDeclarations: declarations.sdkDeclarations, total: declarations.total },
      { sdkDeclarations: 2, total: 3 },
    );
  });

  it('supports a non-mutating dry run', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'gezel-runtime-prune-dry-'));
    const map = join(scratch, 'index.js.map');
    await writeFile(map, '{}');
    const result = await pruneRuntimeFiles(scratch, { dryRun: true });
    assert.equal(result.removed.length, 1);
    assert.equal(existsSync(map), true);
    await rm(scratch, { recursive: true, force: true });
  });

  it('rejects a pruned tree missing editor declaration assets', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'gezel-runtime-prune-missing-types-'));
    await assert.rejects(
      verifyRuntimeDeclarationAssets(scratch),
      /script editor would lose Gezel SDK IntelliSense/,
    );
    await rm(scratch, { recursive: true, force: true });
  });
});

describe('release bundle wiring', () => {
  it('prunes both deployed runtimes and excludes Electron entry source maps', async () => {
    const [serviceBuilder, nodeBuilder, electronBuilder] = await Promise.all([
      readFile(new URL('./build-service-bundle.mjs', import.meta.url), 'utf8'),
      readFile(new URL('./build-node-bundle.mjs', import.meta.url), 'utf8'),
      readFile(new URL('../packages/app/electron-builder.yml', import.meta.url), 'utf8'),
    ]);
    for (const [name, source] of [
      ['service bundle', serviceBuilder],
      ['node bundle', nodeBuilder],
    ]) {
      assert.match(source, /pruneRuntimeFilesWithReport\(target\)/, name);
    }
    assert.match(serviceBuilder, /verifyBundleArchiveRoundTrip/);
    assert.match(serviceBuilder, /await createBundleArchive\(\{ sourceDir: src, archivePath \}\)/);
    assert.doesNotMatch(electronBuilder, /^\s+- dist\/(?:main|extract-service-bundle)\.js\.map$/m);
    assert.match(electronBuilder, /^\s+- '!dist\/ui\/\*\*\/\*\.map'$/m);
  });
});

describe('undistributable bundler builds', () => {
  it("drops kokoro-js's web bundle, which inlines GPL-3 eSpeak NG", () => {
    assert.equal(runtimePruneReason('node_modules/kokoro-js/dist/kokoro.web.js'), 'bundler-only');
    assert.equal(
      runtimePruneReason('app/node_modules/kokoro-js/dist/kokoro.web.js'),
      'bundler-only',
    );
  });

  it('keeps the Node entries the product actually loads', () => {
    assert.equal(runtimePruneReason('node_modules/kokoro-js/dist/kokoro.js'), null);
    assert.equal(runtimePruneReason('node_modules/kokoro-js/dist/kokoro.cjs'), null);
  });

  it('does not match a similarly named file from another package', () => {
    assert.equal(runtimePruneReason('node_modules/other/dist/kokoro.web.js'), null);
  });
});

describe('unused package assets', () => {
  const fontAwesome = 'node_modules/@fortawesome/fontawesome-free';

  it("drops Font Awesome's per-icon SVGs, sprites, JS, SCSS and metadata, wherever it is deployed", () => {
    for (const path of [
      `${fontAwesome}/svgs/solid/house.svg`,
      `${fontAwesome}/svgs-full/brands/github.svg`,
      `${fontAwesome}/sprites/solid.svg`,
      `${fontAwesome}/sprites-full/regular.svg`,
      `${fontAwesome}/js/all.min.js`,
      `${fontAwesome}/metadata/icon-families.json`,
      `${fontAwesome}/scss/_variables.scss`,
      `${fontAwesome}/less/variables.less`,
      `node_modules/@bendyline/docblocks-cli/${fontAwesome}/svgs/solid/house.svg`,
    ]) {
      assert.equal(runtimePruneReason(path), 'unused-asset', path);
    }
  });

  it('keeps the stylesheets, webfonts, license and manifest a CSS import would need', () => {
    for (const path of [
      `${fontAwesome}/css/all.min.css`,
      `${fontAwesome}/webfonts/fa-solid-900.woff2`,
      `${fontAwesome}/LICENSE.txt`,
      `${fontAwesome}/package.json`,
    ]) {
      assert.equal(runtimePruneReason(path), null, path);
    }
  });

  it('does not match the same folder names in another package', () => {
    assert.equal(runtimePruneReason('node_modules/@fortawesome/other/svgs/a.svg'), null);
    assert.equal(runtimePruneReason('node_modules/icons/svgs/a.svg'), null);
    assert.equal(runtimePruneReason('node_modules/@bendyline/squisq-react/dist/js/a.js'), null);
  });
});

describe('debug symbols', () => {
  it("drops node-pty's Windows .pdb files", () => {
    assert.equal(
      runtimePruneReason('node_modules/node-pty/prebuilds/win32-x64/conpty.pdb'),
      'debug-symbols',
    );
    assert.equal(runtimePruneReason('node_modules/node-pty/prebuilds/win32-x64/pty.node'), null);
  });

  it('leaves a .pdb outside any package alone', () => {
    assert.equal(runtimePruneReason('dist/tools/helper.pdb'), null);
  });
});

describe('dependency tests and examples', () => {
  it('drops package-root test and example folders, the same set electron-builder leaves out', () => {
    for (const path of [
      'node_modules/pino/test/basic.test.js',
      'node_modules/pino/test/fixtures/transport.js',
      'node_modules/fast-uri/test/uri-js.test.js',
      'node_modules/@protobufjs/utf8/tests/index.js',
      'node_modules/object-inspect/example/all.js',
      'node_modules/pino/examples/basic.js',
      'node_modules/pdf-lib/node_modules/tslib/test/validateModuleExportsMatchCommonJS/index.js',
    ]) {
      assert.equal(runtimePruneReason(path), 'test-file', path);
    }
  });

  it('drops test scripts and __tests__ folders anywhere in a dependency', () => {
    for (const path of [
      'node_modules/@bendyline/docblocks/node_modules/zod/src/v4/classic/tests/string.test.ts',
      'node_modules/zod/src/v3/tests/array.test.ts',
      'node_modules/json-with-bigint/__tests__/parse.js',
      'node_modules/thing/lib/__mocks__/fs.js',
      'node_modules/thing/dist/parser.spec.mjs',
    ]) {
      assert.equal(runtimePruneReason(path), 'test-file', path);
    }
  });

  it("keeps a package's runtime files, including a nested folder that happens to be named test", () => {
    for (const path of [
      'node_modules/pino/pino.js',
      'node_modules/thing/test',
      'node_modules/thing/lib/test/helpers.js',
      'node_modules/thing/lib/testing.js',
      'node_modules/zod/src/v4/classic/schemas.ts',
    ]) {
      assert.equal(runtimePruneReason(path), null, path);
    }
  });

  it("never treats Gezel's own packages as test code: Gilde's craftbook samples are content", () => {
    for (const path of [
      'node_modules/@bendyline/gilde/data/craftbook-templates/ex/explain-code-folder/versions/1.0.0/samples/todo-cli/test/store.test.js',
      'node_modules/@bendyline/gezel-service/test/fixture.js',
      'node_modules/@bendyline/docblocks/dist/convert.test.js',
    ]) {
      assert.equal(runtimePruneReason(path), null, path);
    }
  });
});

describe('catalog authoring sources', () => {
  const gilde = 'node_modules/@bendyline/gilde';

  it("drops Gilde's authoring tree, which only the catalog's authoring scripts read", () => {
    for (const path of [
      `${gilde}/authoring/gstack/snapshots/investigate/SKILL.md`,
      `${gilde}/authoring/chat-models/gemma4-12b-q4.json`,
      `${gilde}/authoring/knowledge-keywords/rules.json`,
    ]) {
      assert.equal(runtimePruneReason(path), 'authoring-source', path);
    }
  });

  it("keeps the license notices that travel with content adapted from others, and Gilde's data", () => {
    for (const path of [
      `${gilde}/authoring/gstack/LICENSE.gstack`,
      `${gilde}/authoring/NOTICE.md`,
      `${gilde}/data/chat-models/index.json`,
      `${gilde}/README.md`,
      'node_modules/other/authoring/notes.md',
    ]) {
      assert.equal(runtimePruneReason(path), null, path);
    }
  });
});

describe('duplicate libraries', () => {
  const dir = 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64';
  let root;

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'gezel-runtime-prune-dylib-'));
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function stage(name, files) {
    const base = join(root, name, dir);
    await mkdir(base, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      await writeFile(join(base, file), content);
    }
    return join(root, name);
  }

  it("drops onnxruntime's versioned macOS copy while it matches the name the binding links", async () => {
    const tree = await stage('same', {
      'libonnxruntime.1.30.0.dylib': 'library bytes',
      'libonnxruntime.1.dylib': 'library bytes',
      'onnxruntime_binding.node': 'binding',
    });
    const result = await pruneRuntimeFiles(tree);
    assert.equal(result.byReason['duplicate-library'], 1);
    assert.equal(existsSync(join(tree, dir, 'libonnxruntime.1.30.0.dylib')), false);
    assert.equal(existsSync(join(tree, dir, 'libonnxruntime.1.dylib')), true);
    assert.equal(existsSync(join(tree, dir, 'onnxruntime_binding.node')), true);
  });

  it('keeps both when they differ, or when the linked name is missing', async () => {
    const differ = await stage('differ', {
      'libonnxruntime.1.30.0.dylib': 'one build',
      'libonnxruntime.1.dylib': 'another build',
    });
    const lone = await stage('lone', { 'libonnxruntime.1.30.0.dylib': 'library bytes' });
    for (const tree of [differ, lone]) {
      const versioned = join(tree, dir, 'libonnxruntime.1.30.0.dylib');
      assert.equal(
        await duplicateLibraryReason(versioned, join(dir, 'libonnxruntime.1.30.0.dylib')),
        null,
      );
    }
  });

  it('applies to onnxruntime-node on macOS only', async () => {
    const other = join('node_modules/other/lib', 'libfoo.1.2.3.dylib');
    assert.equal(await duplicateLibraryReason(join(root, other), other), null);
  });
});
