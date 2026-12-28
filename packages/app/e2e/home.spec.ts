import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * Home Workshop E2E — once a provider is configured (here, the mock
 * provider on a fresh GEZEL_HOME), Home is a row of tabs that opens on the
 * full-width meester conversation.
 * Captures a full-page screenshot for visual review against the design handoff.
 */
import { type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { _electron as electron } from 'playwright';
import { waitForAppReady } from './helpers/app-ready.js';
import { closeApp } from './helpers/close-app.js';
import { openChatTab, openGreetingTab } from './helpers/greeting.js';
import { buildLaunchEnv } from './helpers/launch-env.js';
import { LAYOUT_TOLERANCE_PX, expectLayoutToMatch } from './helpers/layout.js';
import { captureScreenshot } from './helpers/screenshot.js';

const _dirname = dirname(fileURLToPath(import.meta.url));
const screenshotDir = join(_dirname, '..', 'screenshots');
const appRoot = join(_dirname, '..');

let gezelHome: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  gezelHome = await mkdtemp(join(tmpdir(), 'gezel-home-e2e-'));
  // A morning review opens its own tab. This spec exercises the ordinary Home.
  await writeFile(
    join(gezelHome, 'config.json'),
    JSON.stringify({ nightShift: { enabled: false } }),
  );
  app = await electron.launch({
    args: [appRoot],
    env: buildLaunchEnv({
      GEZEL_HOME: gezelHome,
      GEZEL_MOCK_PROVIDER: '1',
      GEZEL_EMBEDDED: '1',
    }),
  });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await waitForAppReady(page);
});

test.afterAll(async () => {
  await closeApp(app);
  await rm(gezelHome, { recursive: true, force: true }).catch(() => {});
});

test('Home renders the workshop once configured', async () => {
  // The app opens on Home; the workshop appears after the provider probe
  // resolves ok (mock provider) and the meester is auto-provisioned.
  await expect(page.getByTestId('home-workshop')).toBeVisible({ timeout: 20000 });

  // The greeting (time of day only: there is no stored user name) is the first
  // tab. Nobody has used this home yet, so it opens on the Meester's welcome.
  const tabs = page.getByTestId('home-tabs').getByRole('tab');
  await expect(tabs.first()).toHaveText(/^Good (morning|afternoon|evening)$/);
  await expect(tabs.nth(1)).toHaveText(/^Chat\b/);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

  // The meester conversation fills the workshop body; there is no side rail.
  await expect(page.locator('.home-workshop-conversation')).toBeVisible();
  await expect(page.locator('.home-workshop-rail')).toHaveCount(0);
  await expect(page.getByText('On your bench')).toHaveCount(0);
  await expect(page.getByText('The crew today')).toHaveCount(0);
  await expect(page.getByText(/^Jobs in /)).toHaveCount(0);

  // The workshop fits the window (no page-tall growth) and the composer is
  // reachable without scrolling — the conversation scrolls internally.
  const fits = await page.evaluate((tolerance) => {
    const ws = document.querySelector('.home-workshop');
    return ws ? ws.getBoundingClientRect().height <= window.innerHeight + tolerance : false;
  }, LAYOUT_TOLERANCE_PX);
  expect(fits).toBe(true);
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();

  await captureScreenshot(page, {
    path: join(screenshotDir, 'home-01-workshop.png'),
    fullPage: true,
  });
});

test('each tab takes the page and the conversation keeps its place', async () => {
  // The empty thread holds the Meester's introduction.
  await expect(
    page.getByTestId('meester-welcome').getByRole('heading', { name: /I run things here/ }),
  ).toBeVisible({ timeout: 20_000 });
  const conversation = page.getByTestId('meester-chat');
  const bounds = await conversation.boundingBox();
  const editor = conversation.locator('[data-testid="chat-composer"] [contenteditable="true"]');
  await editor.fill('A half-written thought');

  // A tab covers the conversation completely: no strip of it is left to press.
  await openGreetingTab(page);
  await expect(page.getByText('Tip of the day')).toBeVisible();
  await expect(conversation).toBeHidden();
  expectLayoutToMatch(await page.locator('.home-workshop-panel').boundingBox(), bounds);

  // The tour tab swaps the greeting + tip for the tour content in place.
  const tour = page.getByRole('tab', { name: 'Help' });
  await tour.click();
  await expect(tour).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Tip of the day')).toBeHidden();
  await expect(page.getByRole('button', { name: /Open in Help/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Read' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Watch' })).toBeVisible();
  await expect(page.getByText(/off-disk/i)).toHaveCount(0);
  await captureScreenshot(page, {
    path: join(screenshotDir, 'home-03-workshop-tour.png'),
    fullPage: true,
  });

  await openChatTab(page);
  expectLayoutToMatch(await conversation.boundingBox(), bounds);
  await expect(editor).toHaveText('A half-written thought');
});
