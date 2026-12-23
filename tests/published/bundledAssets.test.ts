/**
 * Assets the service tarball must carry, and the native-release pin.
 *
 * `packages/service/tsup.config.ts` stages these into `dist/` in an
 * `onSuccess` hook rather than through the TypeScript build:
 *
 *   dist/ui/               the web UI, so `gezel start --web` works from a
 *                          Node-only npm install with nothing else fetched
 *   dist/handboek-content/ the end-user handbook the daemon serves
 *   dist/handboek.gezk     the in-app Handboek catalog, built just in time;
 *                          a local build that could not embed it ships none
 *
 * A hook is a silent-failure surface: if it stops running, the build still
 * succeeds, the tarball still publishes, and the failure only shows up as a
 * blank page for a user who installed from npm.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MXC_EXECUTOR_SHA256,
  MXC_LICENSE_SHA256,
  MXC_TARBALL_INTEGRITY,
  MXC_TARBALL_SHA256,
  MXC_TARBALL_URL,
  MXC_VERSION,
} from '../../packages/core/src/native/mxc-pin';
import {
  NATIVE_ENGINE_RELEASE,
  SHA256SUMS_DIGEST,
  isPlaceholderDigest,
} from '../../packages/inference/src/engines/native-manifest';
import {
  SERVICE_WORKER_ENTRIES,
  type ServiceWorkerEntry,
  findServiceWorkerEntry,
} from '../../packages/inference/src/utils/service-worker-entry';
import {
  SQUISQ_FONTS_PATH,
  squisqFormatsFontsDir,
} from '../../packages/service/src/http/static-ui';
import { REPO_ROOT, loadPublishedPackages } from './_packages';

const packages = loadPublishedPackages();
const service = packages.find((p) => p.dir === 'service')!;
const inference = packages.find((p) => p.dir === 'inference')!;
const scriptRuntime = packages.find((p) => p.dir === 'script-runtime')!;
const inferenceWorkers = new Set(['embeddings', 'gguf-metadata', 'knowledge', 'relevance-model']);
const workerNames = Object.keys(SERVICE_WORKER_ENTRIES) as ServiceWorkerEntry[];

function rendererPayloadContainsLame(root: string): boolean {
  const lameSignature = /bug in LAME encoding library|lame\.sf\.net|ILAME %s version/;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (entry.name.endsWith('.wasm')) {
        if (lameSignature.test(readFileSync(path).toString('latin1'))) return true;
        continue;
      }
      if (!entry.name.endsWith('.js')) continue;
      const source = readFileSync(path, 'utf8');
      if (lameSignature.test(source)) return true;
      for (const match of source.matchAll(/base64,([A-Za-z0-9+/=]{1024,})/g)) {
        const decoded = Buffer.from(match[1]!, 'base64').toString('latin1');
        if (lameSignature.test(decoded)) return true;
      }
    }
  }
  return false;
}

describe('service bundled assets', () => {
  it('stages the web UI into dist/ui', () => {
    expect(existsSync(resolve(service.dist, 'ui/index.html'))).toBe(true);
  });

  it('stages the Office task pane beside the UI', () => {
    // The daemon serves these at /office/* on its Office listener, and the
    // add-in manifests it writes name them; a missing page is a blank pane.
    for (const f of [
      'office/word/taskpane.html',
      'office/excel/taskpane.html',
      'office/powerpoint/taskpane.html',
      'office/commands.html',
      'office/history-guard.js',
      'office/icons/icon-16.png',
      'office/icons/icon-32.png',
      'office/icons/icon-64.png',
      'office/icons/icon-80.png',
    ]) {
      expect(existsSync(resolve(service.dist, f)), f).toBe(true);
    }
  });

  it('stages the LibreOffice extension beside the UI', () => {
    const oxt = resolve(service.dist, 'libreoffice/gezel.oxt');
    expect(existsSync(oxt)).toBe(true);
    // A zip, not an empty placeholder: `PK\x03\x04`.
    expect(readFileSync(oxt).subarray(0, 4).toString('hex')).toBe('504b0304');
  });

  it('stages the handboek content', () => {
    expect(existsSync(resolve(service.dist, 'handboek-content'))).toBe(true);
    expect(existsSync(resolve(service.dist, 'handboek.gezk'))).toBe(true);
  });

  it('stages BOTH harper proofing binaries beside the UI', () => {
    // Spelling/grammar is local-first like everything else here: squisq
    // reaches harper.js only through a dynamic import and there is no CDN
    // fallback, so the engine has to be on disk or the feature silently
    // hangs on "Proofing...". Both binaries are required — the full engine
    // finds its slim sibling by substituting the filename in its own URL,
    // so shipping one without the other 404s inside the worker.
    for (const f of ['harper_wasm_bg.wasm', 'harper_wasm_slim_bg.wasm', 'LICENSE.txt']) {
      expect(existsSync(resolve(service.dist, 'ui/harper', f)), f).toBe(true);
    }
  });

  it('does not ship harper twice', () => {
    // `harper.js/binary` locates the engine with `new URL(..., import.meta.url)`,
    // which Vite would emit as a second, content-hashed 15.8 MB copy under
    // assets/ — one that cannot even work, since the slim-sibling filename
    // substitution finds no match in a hashed name. The UI build stubs that
    // entry out (packages/ui/scripts/vite-harper-wasm.ts); this guards it.
    // Other opt-in engines may legitimately publish their own WASM here
    // (IronCalc does). Identify a duplicate by content instead of treating
    // every renderer WASM asset as Harper.
    const harper = ['harper_wasm_bg.wasm', 'harper_wasm_slim_bg.wasm'].map((file) =>
      readFileSync(resolve(service.dist, 'ui/harper', file)),
    );
    const assets = resolve(service.dist, 'ui/assets');
    const duplicates = existsSync(assets)
      ? readdirSync(assets)
          .filter((file) => file.endsWith('.wasm'))
          .filter((file) => {
            const contents = readFileSync(resolve(assets, file));
            return harper.some((binary) => binary.equals(contents));
          })
      : [];
    expect(duplicates).toEqual([]);
  });

  it("fetches squisq-formats' PDF fonts from the daemon instead of shipping a copy", () => {
    // ~20 MB the daemon already installs in its own squisq-formats. The UI
    // build points squisq's loader at the daemon's route instead of emitting
    // them into dist/ui (packages/ui/scripts/vite-squisq-fonts.ts), so every
    // font the UI asks for must be one the daemon has.
    const fontsDir = squisqFormatsFontsDir();
    expect(fontsDir).toBeTruthy();
    const fonts = readdirSync(fontsDir!).filter((file) => /\.(?:ttf|otf)$/.test(file));
    expect(fonts.length).toBeGreaterThan(0);
    const assets = readdirSync(resolve(service.dist, 'ui/assets'));
    const loader = assets
      .filter((file) => file.endsWith('.js'))
      .map((file) => readFileSync(resolve(service.dist, 'ui/assets', file), 'utf8'))
      .find((source) => source.includes(`${SQUISQ_FONTS_PATH}/`));
    expect(loader, 'no UI chunk loads fonts from the daemon').toBeTruthy();
    for (const font of fonts) {
      // By extension too: Font Awesome's WOFF2 files share the OTF names and
      // belong in the UI (squisq-editor-react's stylesheet uses them).
      const ext = font.slice(font.lastIndexOf('.'));
      const stem = font.slice(0, -ext.length);
      expect(
        assets.filter(
          (file) => file.endsWith(ext) && (file === font || file.startsWith(`${stem}-`)),
        ),
        font,
      ).toEqual([]);
    }
    for (const match of loader!.matchAll(
      new RegExp(`${SQUISQ_FONTS_PATH}/([A-Za-z0-9_.-]+)`, 'g'),
    )) {
      expect(fonts, match[1]).toContain(match[1]);
    }
  });

  // Started as a worker by its path beside compute.js, so nothing imports it.
  it('ships the worker that calculations run on', () => {
    expect(existsSync(resolve(scriptRuntime.dist, 'compute-worker.js'))).toBe(true);
  });

  it('does not ship the browser ffmpeg runtime', () => {
    expect(existsSync(resolve(service.dist, 'ui/ffmpeg-core/ffmpeg-core.js'))).toBe(false);
    expect(existsSync(resolve(service.dist, 'ui/ffmpeg-core/ffmpeg-core.wasm'))).toBe(false);
    // Nor ffmpeg.wasm's worker, which Vite emitted for a code path it then
    // tree-shook (packages/ui/scripts/vite-no-browser-ffmpeg.ts).
    const assets = resolve(service.dist, 'ui/assets');
    const naming = existsSync(assets)
      ? readdirSync(assets)
          .filter((file) => file.endsWith('.js'))
          .filter((file) => readFileSync(resolve(assets, file), 'utf8').includes('@ffmpeg/core'))
      : [];
    expect(naming).toEqual([]);
  });

  it('does not ship the LAME MP3 encoder hidden in a renderer payload', () => {
    // @audio/encode-mp3 -> wasm-media-encoders self-declared as MIT even
    // though the emitted base64 WASM statically contained LAME 3.100. Decode
    // embedded data URIs as well as checking ordinary JS/WASM assets so npm
    // metadata cannot hide the same payload from the ship gate again.
    expect(rendererPayloadContainsLame(resolve(service.dist, 'ui'))).toBe(false);
  });

  it('does not ship eval scenarios that drive private repositories', () => {
    // The in-app Benchmarks list shows every compiled scenario's id and
    // description, so a private scenario in dist/evals publishes the private
    // repository's name and layout (evals/src/scenarios/private-scenarios.ts).
    const evalsDir = resolve(service.dist, 'evals');
    expect(existsSync(evalsDir)).toBe(true);
    const leaking = readdirSync(evalsDir)
      .filter((name) => name.endsWith('.js'))
      // `molen` but not a surname such as Molenaar in a fixture roster.
      .filter((name) => /\bmolen(?![a-z])/i.test(readFileSync(resolve(evalsDir, name), 'utf8')));
    expect(leaking).toEqual([]);
  });

  it('loads the bundled eval harness with every file its scenarios read', () => {
    // Scenarios read fixtures beside themselves while the registry loads, and
    // the bundle flattens them all into dist/evals. A fixture folder nobody
    // staged made every `gezel bench` command fail on an npm install, while a
    // source checkout runs the harness from evals/ and never noticed. Loading
    // the registry covers a new fixture without anyone listing it here.
    const stdout = execFileSync(process.execPath, [resolve(service.dist, 'evals/catalog.js')], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const catalog = JSON.parse(stdout) as { scenarios: unknown[] };
    expect(catalog.scenarios.length).toBeGreaterThan(0);
  }, 60_000);

  it('stages the MLX engine python tree, including its hard imports', () => {
    // gezel_mlx_server.py imports omlx_runtime and the gezel_mlx_* helpers
    // at module top, so a dropped sibling kills the whole MLX engine at
    // boot — but only for people who installed from npm, the same silent
    // failure mode as the handboek hook.
    // The list is read from the server itself, so a module added to its
    // sibling imports is covered without anyone remembering to list it here.
    // An import is a sibling when the source tree has that module; the rest
    // (uvicorn, fastapi) come from the engine's Python environment.
    const pythonDir = resolve(
      packages.find((pkg) => pkg.name === '@bendyline/gezel-inference')!.dist,
      'providers/mlx/python',
    );
    const sourceDir = resolve(REPO_ROOT, 'packages/inference/src/providers/mlx/python');
    const server = readFileSync(resolve(pythonDir, 'gezel_mlx_server.py'), 'utf8');
    const siblings = [...server.matchAll(/^import (\w+)(?: as \w+)? {2}# noqa: E402$/gm)]
      .map((m) => `${m[1]}.py`)
      .filter((file) => existsSync(resolve(sourceDir, file)));
    expect(siblings).toEqual(
      expect.arrayContaining(['omlx_runtime.py', 'gezel_mlx_protocol.py', 'gezel_mlx_flights.py']),
    );
    for (const f of ['gezel_mlx_server.py', ...siblings]) {
      expect(existsSync(resolve(pythonDir, f)), f).toBe(true);
    }
    // omlx_runtime imports the vetted-code gate when a model loads; without
    // it, or without a reviewed copy, models such as Qwen4 refuse to start.
    expect(existsSync(resolve(pythonDir, 'gezel_mlx_vetted_code.py'))).toBe(true);
    const manifest = JSON.parse(
      readFileSync(resolve(pythonDir, 'gezel_vetted/manifest.json'), 'utf8'),
    ) as { bundles: Array<{ id: string; files: Record<string, string> }> };
    for (const bundle of manifest.bundles) {
      for (const file of ['__init__.py', ...Object.keys(bundle.files)]) {
        const path = resolve(pythonDir, 'gezel_vetted', bundle.id, file);
        expect(existsSync(path), path).toBe(true);
      }
    }
  });
});

/**
 * Worker threads the daemon spawns by path, resolved the way the daemon
 * resolves them.
 *
 * These are separate tsup entries, so `existsSync` on the emitted files only
 * proves the build wrote them — not that the running daemon can find them. The
 * two questions have had different answers: through v1.26219.45 all four
 * workers were emitted correctly and none were reachable, because each caller
 * resolved candidates relative to `import.meta.url` assuming that meant
 * `dist/`. It does in embedded mode. Every spawned and packaged install enters
 * through `dist/bin/gezeld.js`, where it means `dist/bin/`, so every probe
 * missed and the daemon silently ran without workers: no enhanced GGUF
 * metadata in the model UI, embeddings back on the event loop, indexing and
 * document conversion degraded. Dev and CI never saw it.
 *
 * This is the third instance of the same class in this repo — see the
 * `findHandboekContent()` note in CLAUDE.md, which probed a path correct for
 * `dist/index.js` and wrong for the one entry point an npm install runs. So
 * assert reachability from the daemon entrypoint specifically, and drive the
 * list from the resolver's own table: a fifth worker is covered the moment it
 * is registered, without touching this file.
 */
describe('capacitor bundled assets', () => {
  const capacitor = packages.find((p) => p.dir === 'capacitor')!;

  it('stages the knowledge worker and the SQLite it loads', () => {
    expect(existsSync(resolve(capacitor.dist, 'knowledge-worker.js'))).toBe(true);
    expect(existsSync(resolve(capacitor.dist, 'sqlite3.wasm'))).toBe(true);
  });

  // The entry runs in a WebView. One inference module importing knowledge's
  // root entry instead of `/browser` bundled node:sqlite and CommonJS yaml into
  // it, and importing the package threw `Dynamic require of "process"`
  // (2026-11-20 npm rehearsal).
  it('keeps Node-only modules out of the WebView entry', () => {
    const source = readFileSync(resolve(capacitor.dist, 'index.js'), 'utf8');
    const nodeOnly = [
      ...source.matchAll(/\bfrom\s+["'](node:[^"']+|module)["']/g),
      ...source.matchAll(/\b__require\(\s*["']([^"']+)["']/g),
      ...source.matchAll(/["'](node:sqlite)["']/g),
    ].map((match) => match[1]);
    expect([...new Set(nodeOnly)]).toEqual([]);
  });

  it('stages license texts for what its bundles compile in', () => {
    expect(existsSync(resolve(capacitor.dist, 'licenses/npm/manifest.json'))).toBe(true);
  });

  it('stages the Kokoro dictionaries speech plans phonemes from', () => {
    for (const file of ['lexicon-us-en.txt.gz', 'lexicon-gb-en.txt.gz', 'LICENSE']) {
      expect(existsSync(resolve(capacitor.path, 'kokoro-lexicon', file)), file).toBe(true);
    }
  });

  it('lists them in the tarball, with the staged native payloads', () => {
    const shipped = capacitor.pkg.files ?? [];
    for (const entry of ['dist', 'kokoro-lexicon', 'native', 'embedding-manifest.json']) {
      expect(shipped).toContain(entry);
    }
  });
});

describe('service worker entrypoints', () => {
  const daemonEntry = pathToFileURL(resolve(service.dist, 'bin/gezeld.js')).href;
  const ownerEntry = (name: string, fallback: string) =>
    inferenceWorkers.has(name)
      ? pathToFileURL(resolve(inference.dist, 'providers/native/inference.js')).href
      : fallback;
  const embeddedEntry = pathToFileURL(resolve(service.dist, 'index.js')).href;

  it('emits every registered worker', () => {
    expect(workerNames.length).toBeGreaterThan(0);
    for (const name of workerNames) {
      const built = resolve(
        inferenceWorkers.has(name) ? inference.dist : service.dist,
        SERVICE_WORKER_ENTRIES[name].built,
      );
      expect(existsSync(built), `${name}: tsup did not emit ${built}`).toBe(true);
    }
  });

  // The regression that shipped. Resolution from `dist/bin/gezeld.js` is the
  // path every packaged install and every `gezel start` takes.
  it.each(workerNames)('resolves %s from the daemon entrypoint', (name) => {
    const resolved = findServiceWorkerEntry(ownerEntry(name, daemonEntry), name);
    expect(
      resolved,
      `${name} is unreachable from dist/bin/gezeld.js — the daemon would run without it`,
    ).not.toBeNull();
    expect(existsSync(resolved!)).toBe(true);
  });

  it.each(workerNames)('resolves %s from the embedded entrypoint', (name) => {
    expect(findServiceWorkerEntry(ownerEntry(name, embeddedEntry), name)).not.toBeNull();
  });

  // Both entrypoints must land on the same file. Diverging here would mean
  // embedded and packaged runs execute different worker code.
  it.each(workerNames)('resolves %s identically from both entrypoints', (name) => {
    expect(findServiceWorkerEntry(ownerEntry(name, daemonEntry), name)).toBe(
      findServiceWorkerEntry(ownerEntry(name, embeddedEntry), name),
    );
  });
});

describe('native engine release pin', () => {
  it('points at a real release, not the placeholder', () => {
    // A placeholder digest makes `isEnginePinned()` false, which silently
    // disables on-device engine auto-download for everyone who installed
    // from npm — they have no bundled binaries and no repo checkout to fall
    // back to. Re-pin with `node scripts/pin-native-release.mjs --latest`.
    expect(isPlaceholderDigest(SHA256SUMS_DIGEST)).toBe(false);
    expect(NATIVE_ENGINE_RELEASE).not.toBe('0.0.0');
    expect(NATIVE_ENGINE_RELEASE).toMatch(/^\d+\.\d+\.\d+/);
    expect(SHA256SUMS_DIGEST).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('MXC launcher pin', () => {
  it('is a real pin, not a placeholder', () => {
    // An npm install downloads the launcher against these values, and a
    // Windows installer stages it against them; a placeholder disables MXC
    // containment for both without failing anything else.
    expect(MXC_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(MXC_TARBALL_URL).toBe(
      `https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-${MXC_VERSION}.tgz`,
    );
    expect(MXC_TARBALL_INTEGRITY).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    for (const sha of [
      MXC_TARBALL_SHA256,
      MXC_LICENSE_SHA256,
      MXC_EXECUTOR_SHA256.x64,
      MXC_EXECUTOR_SHA256.arm64,
    ]) {
      expect(sha).toMatch(/^[0-9a-f]{64}$/);
      expect(isPlaceholderDigest(sha)).toBe(false);
    }
  });
});
