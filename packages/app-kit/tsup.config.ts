import { copyFileSync } from 'node:fs';
import { defineConfig } from 'tsup';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

export default defineConfig({
  // Every entry but ./host runs in a renderer or a sandboxed preload as well
  // as in Node, so none imports Node built-ins.
  entry: [
    'src/index.ts',
    'src/host.ts',
    'src/electron-main.ts',
    'src/electron-preload.ts',
    'src/react.ts',
    'src/testing.ts',
  ],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // One copy of the port's parsers across entries.
  splitting: true,
  // The SDK is an optional peer the host loads on first use; never a copy of our own.
  external: ['react', 'react/jsx-runtime', /^@bendyline\/gezel-app-sdk(?:\/|$)/],
  onSuccess: async () => {
    copyFileSync('src/react/styles.css', 'dist/styles.css');
    await stripSourcemapCommentsFromBuild();
  },
});
