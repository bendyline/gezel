import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: {
      GEZEL_MOCK_PROVIDER: '1',
      GEZEL_NATIVE_CAPACITY_AUTHORITY: 'local',
      GEZEL_LOG_LEVEL: 'error',
      // The automatic window's 64K ceiling is host-derived (no discrete card,
      // 24 GB or less), and a CI runner is such a host.
      GEZEL_AUTO_CONTEXT_CEILING_TOKENS: 'off',
    },
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
