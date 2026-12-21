import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, defineConfig } from 'tsup';
import { ensureHandboekGezk } from '../../scripts/handboek-gezk-lock.mjs';
import { buildProjectPageTypography } from '../../scripts/project-page-typography.mjs';
import { stageServiceFontLegalBundle } from '../../scripts/service-font-legal.mjs';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

/**
 * Gezel's own Google sign-in app (`src/connectors/builtin-oauth-clients.ts`).
 * Google forbids committing client credentials to a public repository, so
 * only the desktop release workflows supply them, from CI secrets, through
 * GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_ID / _SECRET. Google's token endpoint
 * refuses a desktop client without its secret, so it takes both or neither.
 * A build without them removes any copy an earlier build left, so the file
 * never outlives the build that wrote it, and scripts/publish-npm-release.mjs
 * refuses to put it on npm.
 */
function builtinGoogleClient(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '';
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      'GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_ID and GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_SECRET must be set together',
    );
  }
  return clientId ? { clientId, clientSecret } : null;
}

// Checked when the config loads, so a half-set pair stops the build before it
// cleans dist/, not partway through onSuccess with the tree half staged.
const BUILTIN_GOOGLE_CLIENT = builtinGoogleClient();

function writeBuiltinOAuthClients(): void {
  const file = 'dist/builtin-oauth-clients.json';
  if (!BUILTIN_GOOGLE_CLIENT) {
    rmSync(file, { force: true });
    return;
  }
  writeFileSync(
    file,
    `${JSON.stringify({ GEZEL_GOOGLE_CLIENT_ID: BUILTIN_GOOGLE_CLIENT }, null, 2)}\n`,
  );
}

/**
 * Compile the eval harness (`evals/`) into `dist/evals/`, so every install —
 * packaged app, npm, CLI — can run in-app evals without a source checkout.
 *
 * Built after the daemon because it resolves everything it imports from the
 * service's own dependencies at runtime (`@bendyline/gezel-service` itself
 * through the package self-reference, for `evaluateGate` and the trial
 * daemon entry). Only the harness's code and `js-yaml` are inlined; the
 * `playwright` and `vitest` imports stay external and resolve only in a
 * checkout — installed, the harness drives the product's managed Chromium
 * through `playwright-core` and reports a missing Vitest as ungradable.
 *
 * Split into shared chunks inside `dist/evals/`, so `import.meta.url` of the
 * harness code is that directory and the sidecar assets below resolve.
 */
async function buildEvalHarness(): Promise<void> {
  const evalsSrc = resolve(__dirname, '..', '..', 'evals', 'src');
  const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const runtimeDeps = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ];
  await build({
    config: false,
    entry: {
      all: resolve(evalsSrc, 'bin', 'all.ts'),
      catalog: resolve(evalsSrc, 'bin', 'catalog.ts'),
    },
    outDir: 'dist/evals',
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    splitting: true,
    sourcemap: false,
    clean: true,
    dts: false,
    silent: true,
    external: [
      ...runtimeDeps,
      '@bendyline/gezel-service',
      '@github/copilot-sdk',
      'playwright',
      'vitest',
    ],
    esbuildPlugins: [
      {
        // Scenarios that drive Bendyline's private repositories never ship:
        // the in-app Benchmarks list shows every bundled scenario's text.
        name: 'omit-private-scenarios',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /[\\/]private-scenarios\.ts$/ }, () => ({
            path: resolve(evalsSrc, 'scenarios', 'private-scenarios.published.ts'),
          }));
        },
      },
    ],
  });
  cpSync(
    resolve(evalsSrc, 'scenarios', 'failing-tests-spec.vitest.config.mjs'),
    'dist/evals/failing-tests-spec.vitest.config.mjs',
  );
  // Read while the scenario registry loads, so without it `gezel bench` cannot
  // even list what it runs.
  cpSync(resolve(evalsSrc, 'scenarios', 'unattended-kit'), 'dist/evals/unattended-kit', {
    recursive: true,
  });
  cpSync(resolve(evalsSrc, 'index-bench', 'corpora'), 'dist/evals/corpora', { recursive: true });
  // js-yaml is the one third-party module inlined above; carry its notice.
  const jsYamlLicense = resolve(
    __dirname,
    '..',
    '..',
    'evals',
    'node_modules',
    'js-yaml',
    'LICENSE',
  );
  if (existsSync(jsYamlLicense)) {
    mkdirSync('dist/evals/licenses', { recursive: true });
    cpSync(jsYamlLicense, 'dist/evals/licenses/js-yaml.LICENSE');
  }
}

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    gezapp: 'src/gezapp-entry.ts',
    // `bin/gezeld` is the path every host spawns; it is a dependency-free
    // launcher that refuses an unsupported Node before loading the daemon
    // entry, whose imports would otherwise crash first (see node-version.ts).
    'bin/gezeld': 'src/bin/gezeld-launcher.ts',
    'bin/gezeld-main': 'src/bin/gezeld.ts',
    // Spawned as a separate process by sandbox-convert.ts to parse untrusted
    // attachments in isolation; must exist as its own file, not bundled into
    // index.js. squisq stays external (see below), so this stays small.
    'index-store/convert-worker': 'src/index-store/convert-worker.ts',
    // The text-embedding, GGUF-metadata, knowledge-search and relevance-model
    // workers are emitted by @bendyline/gezel-inference, which owns them.
    // Sibling worker for CLIP image embeddings (+ the face lane's ONNX
    // sessions). Separate from the text embed worker so the two modalities'
    // models, memory budgets, and crash accounting stay independent.
    'memory/image-embed-worker': 'src/memory/image-embed-worker.ts',
    // Deterministic workspace file/classification/symbol/SQLite indexing is
    // CPU-heavy on large repositories. Keep it off the daemon event loop (and
    // therefore off Electron's main thread in embedded dev mode).
    'index-store/static-index-worker': 'src/index-store/static-index-worker.ts',
    // Native dashboard rasterization AND PNG encoding block their caller.
    'ambient/dashboard-composite-worker': 'src/ambient/dashboard-composite-worker.ts',
    // Kokoro speech synthesis. An ONNX run blocks its thread for a whole
    // sentence; in embedded mode the event loop it would block is Electron's
    // main process, which beachballed the app for as long as a chat reply
    // took to narrate.
    'providers/audio/kokoro-worker': 'src/providers/audio/kokoro-worker.ts',
    // Portable guest execution must never occupy the daemon/Electron event loop.
    'scripts/quickjs-worker': 'src/scripts/quickjs-worker.ts',
    // The website connector's page capture: the only code that drives a
    // browser at live web pages. A child process of its own, so the daemon
    // cannot have its Chromium launch patched, and stopping it is a kill.
    'page-capture/capture-worker': 'src/page-capture/capture-worker.ts',
    // Acting on a signed-in site for a gezel (ADR 0037): the same contained
    // browser, driven only through fixed commands, in its own child process.
    'page-act/act-worker': 'src/page-act/act-worker.ts',
    // Short synchronous work (image decoding and encoding) off the event loop:
    // the threads of `blocking/pool.ts`, started on demand, ended when idle.
    'blocking/blocking-worker': 'src/blocking/blocking-worker.ts',
    // Standalone subpath (`@bendyline/gezel-service/handboek`) so the CLI's
    // static-site export can run the documentation engine without importing
    // the whole daemon.
    handboek: 'src/handboek/engine.ts',
    // Standalone subpath (`@bendyline/gezel-service/native-release`): the pinned
    // native engine release as data, for hosts that ship engines beside the
    // daemon. A leaf — importing it loads no daemon code.
    'native-release': 'src/native-release-entry.ts',
    // Electron's startup verifier must not import the daemon on the UI thread.
    'native-verification': 'src/native-verification-entry.ts',
    // Standalone subpath (`@bendyline/gezel-service/media`): multimodal
    // embedding for catalog builds and the media bench, without the daemon.
    media: 'src/media-entry.ts',
  },
  format: ['esm'],
  // Only the package's two public import surfaces need bundled declarations.
  // Passing every executable entry to rollup-plugin-dts also makes its worker
  // typecheck the daemon and all internal workers as independent roots.
  // Those 13-byte `export {}` worker declarations are not published APIs and
  // can push Node's isolated worker heap over its limit on memory-constrained
  // builds.
  dts: {
    entry: {
      index: 'src/index.ts',
      gezapp: 'src/gezapp-entry.ts',
      handboek: 'src/handboek/engine.ts',
      'native-release': 'src/native-release-entry.ts',
      'native-verification': 'src/native-verification-entry.ts',
      media: 'src/media-entry.ts',
    },
  },
  sourcemap: true,
  clean: true,
  target: 'es2022',
  splitting: false,
  banner: { js: '#!/usr/bin/env node' },
  // `@github/copilot-sdk` is installed at runtime into
  // `~/.gezel/system-toolsets/@github__copilot-sdk@<ver>/` (see
  // system-toolsets manifest + bootstrap). In dev it's available as a
  // devDependency and we fall back to that via a bare `await import(...)`,
  // but we never want it bundled — the resolved path lives on the user's
  // disk, not inside the Electron asar.
  //
  // `typescript` is imported by `scripts/meta.ts` to parse the `meta`
  // export from a script file without executing it. Bundling TS's own
  // source trips tsup's ESM converter — TS uses dynamic `require('fs')`
  // internally, which ESM refuses. Keep it external; the daemon loads it
  // from `node_modules/typescript` at runtime.
  //
  // `undici` is used by sd-cpp / image-gen for a custom dispatcher that
  // disables Node's default 5-min `headersTimeout`/`bodyTimeout` — long
  // diffusion runs hold the loopback HTTP request open well past 5
  // minutes. Same reason as `typescript`: undici uses dynamic `require`
  // calls internally that tsup's ESM converter can't bundle. Loaded
  // from node_modules at runtime instead.
  // `sqlite-vec` ships a prebuilt loadable extension binary and resolves its
  // path via `getLoadablePath()` relative to its own package dir on disk —
  // bundling it would break that resolution. Keep it external; loaded from
  // node_modules at runtime. (`node:sqlite` is a builtin, already external.)
  // `node-pty` is an optional native terminal adapter, dynamically imported
  // only on the first terminal command. Keep that import external so the
  // service entrypoint can load when optional dependencies were omitted.
  // squisq (document import/export) + its XML polyfill are loaded from
  // node_modules at runtime. squisq is large and has its own dynamic-require
  // internals (jszip, pdfjs-dist); bundling it into the daemon is both wasteful
  // and fragile. `@xmldom/xmldom` backs the DOMParser polyfill the DOCX importer
  // needs under node (no browser DOMParser global).
  external: [
    // bin/gezeld-main imports the daemon through the package's own name so it
    // stays a thin launcher over dist/index.js instead of a second bundle.
    '@bendyline/gezel-service',
    '@github/copilot-sdk',
    'typescript',
    'undici',
    'sqlite-vec',
    'node-pty',
    '@xmldom/xmldom',
    /^@bendyline\/squisq/,
    // Mail stack: imapflow (IMAP client) + mailparser (MIME) have dynamic
    // require internals (iconv-lite encodings, libmime); load from node_modules.
    'imapflow',
    'mailparser',
  ],
  // Copy non-TS assets that ship alongside the bundle (the MLX server and
  // Kokoro lexicon ship with @bendyline/gezel-inference instead). tsup
  // doesn't copy non-TS source by default;
  // we handle it explicitly here so a single `pnpm build` produces a
  // ready-to-run dist tree. Done as an inline function (not a `node -e`
  // shell string) because PowerShell 5.1 mangles forward slashes inside
  // embedded JS string literals when invoking native commands.
  onSuccess: async () => {
    // Project pages inherit the shell's fonts even in a headless service install.
    writeFileSync(
      'dist/page-typography.css',
      buildProjectPageTypography(resolve(__dirname, '../ui')),
    );
    writeBuiltinOAuthClients();
    // Handboek content: the hand-curated documentation tree lives at the
    // repo root (docs/handboek/) so humans author it next to the other
    // docs, and ships inside the service package so the engine can serve
    // it from any install (findHandboekContent() probes dist/handboek-content
    // first). Unlike the UI copy below this one is a hard requirement —
    // a service without its documentation is a packaging bug.
    const handboekSrc = resolve(__dirname, '..', '..', 'docs', 'handboek');
    if (!existsSync(handboekSrc)) {
      throw new Error(`handboek content missing at ${handboekSrc} — docs/handboek must exist`);
    }
    // The root README.md is the authors' guide (skills, macros, conventions),
    // not an article: the loader never reads it, so it stays out of the
    // published package. So does assets/scorecards/, the evidence behind each
    // published scorecard: the in-app Handboek links it on gezel.com, and each
    // run adds 300-500 KB packed to a package that has a size budget.
    const excluded = new Set([
      resolve(handboekSrc, 'README.md'),
      resolve(handboekSrc, 'assets', 'scorecards'),
    ]);
    cpSync(handboekSrc, 'dist/handboek-content', {
      recursive: true,
      filter: (source) => !excluded.has(resolve(source)),
    });
    // Build the Handboek catalog: a build product, never committed. A fast
    // input hash on every build; a re-render when its sources moved (docs,
    // the Handboek engine, the catalog loader, or the Gilde pin), and a
    // re-embed only when the rendered articles changed. Runs here because the
    // builder renders through this build's own dist/handboek.js. Under CI a
    // failed build fails this one — v1.26273.82 shipped the previous
    // release's notes from a stale archive.
    const handboek = ensureHandboekGezk({ watch: process.argv.includes('--watch') });
    if (handboek === 'missing') {
      // Local builds only. The daemon runs without a Handboek, and packaging
      // (scripts/build-service-bundle.mjs) refuses a tree without one.
      console.warn('[handboek] dist/ has no in-app Handboek catalog');
    } else {
      cpSync(resolve(__dirname, 'assets', 'handboek', 'handboek.gezk'), 'dist/handboek.gezk');
    }
    // The bundled diffusers video server (`gezel_video_server.py`),
    // spawned at runtime against the user's `video` venv.
    cpSync('src/providers/video/python', 'dist/providers/video/python', { recursive: true });

    // Stage the workspace UI bundle into `dist/ui/` so an installed
    // service (e.g. the Node-only CLI distribution) can serve the browser
    // UI: `findBundledUi()` in src/bin/gezeld.ts probes `<bin>/../ui` first,
    // which resolves to `dist/ui` once bundled. The Electron app stages its
    // own copy separately (packages/app/tsup.config.ts); this is the copy
    // that ships inside the published @bendyline/gezel-service package.
    // Best-effort: a daemon with no UI bundle still runs headless (the
    // server falls back to a placeholder page), so a missing bundle in a
    // headless/CI build is a warning, not a failure.
    const uiSrc = resolve(__dirname, '..', 'ui', 'dist');
    if (existsSync(uiSrc)) {
      cpSync(uiSrc, 'dist/ui', { recursive: true });
    } else {
      console.warn(
        `[tsup] no UI bundle at ${uiSrc} — run \`pnpm --filter @bendyline/gezel-ui build\` before building the service to ship the browser UI (\`gezel start --web\`). The daemon still runs headless without it.`,
      );
    }
    // The Office task pane (packages/ui vite.office.config.ts) and the
    // LibreOffice extension, staged beside the UI: the daemon finds both as
    // siblings of its UI directory (office-host/assets.ts). Best-effort like
    // the UI; tests/published/bundledAssets.test.ts fails a tarball that
    // lacks them.
    const officeSrc = resolve(__dirname, '..', 'ui', 'dist-office');
    if (existsSync(officeSrc)) {
      cpSync(officeSrc, 'dist/office', { recursive: true });
    } else {
      console.warn(
        `[tsup] no Office pane at ${officeSrc} — run \`pnpm --filter @bendyline/gezel-ui build:office\` to ship the Word/Excel/PowerPoint add-in.`,
      );
    }
    const oxtSrc = resolve(__dirname, '..', 'libreoffice-extension', 'dist', 'gezel.oxt');
    if (existsSync(oxtSrc)) {
      mkdirSync('dist/libreoffice', { recursive: true });
      cpSync(oxtSrc, 'dist/libreoffice/gezel.oxt');
    } else {
      console.warn(
        `[tsup] no LibreOffice extension at ${oxtSrc} — run \`pnpm --filter @bendyline/gezel-libreoffice-extension build\` to ship it.`,
      );
    }
    // npm publishes this dist/ui copy independently of Electron's staged
    // resources/licenses tree. Keep the notice, every font's canonical legal
    // text, and the texts of every package compiled into the UI and Office
    // bundles beside it so that distribution channel is self-contained.
    await buildEvalHarness();
    await stageServiceFontLegalBundle();
    // Loaded by Node, not inlined into this config: the license scripts are
    // also CLIs that start with a shebang, and the config bundler prepends
    // code to every file it inlines, which turns the shebang into a syntax error.
    const licenses = pathToFileURL(
      resolve(__dirname, '../../scripts/service-bundled-licenses.mjs'),
    );
    const { stageServiceBundledLicenses } = await import(licenses.href);
    await stageServiceBundledLicenses();
    await stripSourcemapCommentsFromBuild();
  },
});
