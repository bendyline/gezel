import { defineConfig } from 'vitest/config';

// Component tests run in jsdom; everything else in node. Each project names
// its own files: an include at the root would be merged into both.
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'node', include: ['src/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: { name: 'dom', include: ['src/**/*.test.tsx'], environment: 'jsdom' },
      },
    ],
  },
});
