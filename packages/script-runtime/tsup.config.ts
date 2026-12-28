import { defineConfig } from 'tsup';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/quickjs.ts',
    'src/calculate.ts',
    'src/sql.ts',
    // The hosts for the two above, and the worker each one starts.
    'src/compute.ts',
    'src/compute-worker.ts',
    'src/web-compute.ts',
    'src/compute-web-worker.ts',
    'src/meta.ts',
    'src/source.ts',
    'src/compile.ts',
    'src/preview-module.ts',
    'src/web-worker.ts',
    'src/worker-protocol.ts',
  ],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  platform: 'neutral',
  external: [/^node:/],
  splitting: false,
  onSuccess: () => stripSourcemapCommentsFromBuild(),
});
