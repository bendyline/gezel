import { defineConfig } from 'tsup';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

const shared = {
  sourcemap: true,
  clean: false,
  target: 'es2022',
  splitting: false,
  // Gezel's own code is bundled, so an app installs no other Gezel package.
  noExternal: [/^@bendyline\/gezel(?:\/|$)/],
  external: ['onnxruntime-node'],
} as const;

export default defineConfig([
  // Electron main processes are often CommonJS; `shims` gives ESM its __dirname.
  { ...shared, entry: ['src/index.ts'], format: ['esm', 'cjs'], dts: true, shims: true },
  { ...shared, entry: ['src/staging.ts'], format: ['esm'], dts: true },
  {
    ...shared,
    entry: ['src/utility.ts', 'src/fake-utility.ts'],
    format: ['cjs'],
    onSuccess: () => stripSourcemapCommentsFromBuild(),
  },
]);
