import { defineConfig } from 'vitest/config';

// The runner tests start one or two real Node processes each. That takes about
// a second apiece, but passes Vitest's 5s default when the host is throttled:
// on 2026-12-28 a Windows PC in Modern Standby failed five of them.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
