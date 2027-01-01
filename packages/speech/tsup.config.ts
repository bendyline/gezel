import { defineConfig } from 'tsup';

const shared = {
  sourcemap: true,
  clean: false,
  target: 'es2022',
  splitting: false,
  // Gezel's own code is bundled, so an app installs no other Gezel package.
  noExternal: [/^@bendyline\/gezel(?:\/|$)/],
  external: ['onnxruntime-node'],
} as const;

// These build in parallel, so no one's `onSuccess` sees the others' finished files.
// The `build` script strips source-map comments once tsup has exited.
export default defineConfig([
  // Electron main processes are often CommonJS; `shims` gives ESM its __dirname.
  { ...shared, entry: ['src/index.ts'], format: ['esm', 'cjs'], dts: true, shims: true },
  { ...shared, entry: ['src/staging.ts'], format: ['esm'], dts: true },
  { ...shared, entry: ['src/utility.ts', 'src/fake-utility.ts'], format: ['cjs'] },
]);
