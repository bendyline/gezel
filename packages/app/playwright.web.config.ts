import { defineConfig } from '@playwright/test';
import { VIEWPORTS } from './e2e-web/helpers/determinism.js';

/**
 * Browser (HTTP) UX suite — drives the React UI served by an in-process gezel
 * daemon in web mode, and writes a predictable screenshot gallery to
 * ux-screenshots/. Separate from playwright.config.ts (the Electron suite):
 * unlike Electron launches, browser contexts + per-worker ephemeral-port
 * daemons isolate cleanly, so this suite parallelizes.
 */
export default defineConfig({
  testDir: './e2e-web',
  globalSetup: './e2e-web/fixtures/global-setup.ts',
  globalTeardown: './e2e-web/fixtures/global-teardown.ts',
  // Specs import service source, which require()s script-runtime's ES modules
  // (scripts/script-runtime-lazy.ts). Transpiled by Playwright, those modules
  // become CommonJS whose `@bendyline/gezel` import resolves through the
  // `require` condition core does not export; left alone, Node loads them as
  // ES modules, as the daemon does.
  build: { external: ['**/script-runtime/dist/**'] },
  // Boot + seed happen in the worker fixture and are charged to the first test;
  // give real headroom for a cold first boot.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  // A retry can collect evidence for the known renderer hang, but must not
  // turn it green: PR #103 passed on retries before the same hang failed main.
  retries: 1,
  failOnFlakyTests: true,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    // Overridden per-worker by the daemon fixture; a valid placeholder so
    // relative page.goto('/') type-checks before the override resolves.
    baseURL: 'http://127.0.0.1:6228',
    browserName: 'chromium',
    // Use the full browser's headless mode. The separate headless shell blocked
    // its renderer on CI while the browser and daemon remained responsive.
    // `playwright install chromium` already installs both executables.
    channel: 'chromium',
    contextOptions: { reducedMotion: 'reduce' },
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
    viewport: VIEWPORTS.default,
    deviceScaleFactor: 2,
    trace: 'retain-on-failure',
    // Built-in failure screenshots go to test-results/, separate from the gallery.
    screenshot: 'only-on-failure',
    launchOptions: {
      // Cross-machine pixel stability.
      args: ['--force-color-profile=srgb', '--font-render-hinting=none'],
    },
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: [/compact\.spec\.ts/],
      use: { viewport: VIEWPORTS.default, deviceScaleFactor: 2 },
    },
    {
      // Narrow viewport only runs the compact-layout spec(s).
      name: 'narrow',
      testMatch: [/compact\.spec\.ts/],
      use: { viewport: VIEWPORTS.narrow, deviceScaleFactor: 2 },
    },
  ],
});
