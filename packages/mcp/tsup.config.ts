import { defineConfig } from 'tsup';
import { stripSourcemapCommentsFromBuild } from '../../scripts/strip-sourcemap-comments.mjs';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'lint-contracts': 'src/lint-contracts.ts',
    server: 'src/server.ts',
    // The tool server as a factory, for the daemon to host in its own process.
    'session-server': 'src/session-server.ts',
    // The syntax check, for the daemon to run off its event loop.
    'source-validation': 'src/source-validation.ts',
    harness: 'src/harness-main.ts',
    bin: 'src/bin.ts',
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // `server` and `session-server` share the whole tool server; unsplit, each
  // entry carried its own copy.
  splitting: true,
  banner: { js: '#!/usr/bin/env node' },
  onSuccess: () => stripSourcemapCommentsFromBuild(),
});
