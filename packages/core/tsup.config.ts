import { copyFile, mkdir } from 'node:fs/promises';
import { defineConfig } from 'tsup';
import { releaseStampFromEnv, releaseStampPlugin } from '../../scripts/core-version-stamp.mjs';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

// A release build (scripts/prepare-package.mjs) stamps GEZEL_VERSION and
// GEZEL_CONTENT_COMPAT into the compiled output only. Rewriting src/browser.ts
// instead let a commit made mid-release capture the stamp.
const releaseStamp = releaseStampFromEnv(process.env);

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/schemas/app-models.ts',
    'src/browser.ts',
    // `./base` — Zod-free helpers for workers, child processes and Electron's
    // main process, which must not build the schema graph (docs/footprint.md).
    'src/base.ts',
    // `./shell` — the few schemas and policies Electron's main process uses on
    // top of `./base`, without the root's whole schema graph.
    'src/shell.ts',
    'src/paths.ts',
    'src/schemas/index.ts',
    'src/schemas/mobile-provider.ts',
    'src/mobile/inference.ts',
    'src/runtime/index.ts',
    // `./local-loop` — the local-model turn loop the daemon's providers and
    // the portable runtime share. Off the main entry so its classes have one
    // identity per consumer and the UI never bundles it.
    'src/local-loop/index.ts',
    // `./tool-loop` — one turn with the caller's own tools: the contract the
    // `/v1/turns` route, the phone transport and the SDK share. Browser-safe.
    'src/tool-loop/index.ts',
    'src/kokoro/index.ts',
    'src/speech-models/index.ts',
    'src/poppetje/index.ts',
    'src/markdown/index.ts',
    // `./native` ships the llama-cpp backend probe + bundled-engine
    // discovery used by BOTH the Electron supervisor (pre-spawn) AND
    // the service (boot-time, covers system-service launches where the
    // supervisor isn't in the picture). Lives in core so the supervisor
    // can statically import it: importing from @bendyline/gezel-service
    // would force electron-builder's pnpm walker to copy the service's
    // ~100 transitive deps into app.asar, conflicting with the canonical
    // service-bundle tree under app.asar.unpacked. The probe has no
    // runtime deps (only Node built-ins).
    'src/native/index.ts',
    // `./checks` — pure deliverable-check predicates shared by the gate
    // engine (service), the script stdlib (re-bundled into the sandbox
    // via @bendyline/gezel-sdk/checks), and the eval harness. Must stay
    // dependency-free.
    'src/checks/index.ts',
    // `./grounding` — the `[n]` citation check behind factual writing. Apps
    // check AI drafts with it, so it must stay dependency-free and small.
    'src/grounding/index.ts',
    // `./pages` — page libraries: the line schema, and the resolver, import
    // map and HTML rewrite the desktop preview, the phones and embedding
    // apps share. Off the main entry so the UI's startup bundle skips it.
    'src/pages/index.ts',
    // `./remote` — remote serving's client side for every host: the
    // `/v1/remote/*` wire contract, connect-code pairing (SPAKE2 on
    // WebCrypto), and identities. The daemon and the phone both import it.
    'src/remote/index.ts',
    // Parser-backed, presentation-only SVG sanitizer shared by service,
    // catalog ingestion, and the UI's final rendering boundary.
    'src/svg/index.ts',
    // `./eval` — the in-app eval runner's contract. Kept off the main entry
    // so its schemas stay out of the UI's startup bundle (see src/eval/index.ts).
    'src/eval/index.ts',
    // `./queue-status` — `GET /api/queues` wire shapes. Off the main entry for
    // the same reason as `./eval`: the UI only needs the types, and a
    // re-export would ship the zod schemas twice in its startup bundle (once
    // in `browser.js`, once in `schemas/index.js` via the client).
    'src/schemas/queue-status.ts',
  ],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Entries share most of their code: the schemas, and the local loop that
  // both `./local-loop` and `./runtime` run. Unsplit, every entry carried its
  // own copy, which put the published tarball at 3.36 MB (budget 2.6 MB) and
  // gave a consumer of two entries two copies of each class. Shared modules
  // now live in chunks every entry imports.
  splitting: true,
  esbuildPlugins: releaseStamp ? [releaseStampPlugin(releaseStamp, 'src/browser.ts')] : [],
  onSuccess: async () => {
    await stripSourcemapCommentsFromBuild();
    await mkdir('dist/speech-models', { recursive: true });
    await copyFile('src/speech-models/LICENSE.kokoro.txt', 'dist/speech-models/LICENSE.kokoro.txt');
    // The Kokoro frontend's sense table is generated from misaki's dictionaries.
    await mkdir('dist/kokoro', { recursive: true });
    await copyFile('src/kokoro/LICENSE.misaki.txt', 'dist/kokoro/LICENSE.misaki.txt');
  },
});
