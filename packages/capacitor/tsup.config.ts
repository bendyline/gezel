import { defineConfig } from 'tsup';

// dist/knowledge-worker.js is built by scripts/build-knowledge-worker.mjs.
export default defineConfig({
  // speech.js alone is for apps that only speak: index.js brings the whole App SDK.
  entry: ['src/index.ts', 'src/speech.ts'],
  format: ['esm'],
  dts: { compilerOptions: { stripInternal: true } },
  target: 'es2022',
  splitting: false,
  // Names the packages bundled in, for scripts/stage-bundled-licenses.mjs.
  metafile: true,
});
