import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { _electron as electron } from 'playwright';
import { waitForAppReady } from './helpers/app-ready.js';
import { closeApp } from './helpers/close-app.js';
import { buildLaunchEnv } from './helpers/launch-env.js';
import { expectNear } from './helpers/layout.js';
import { captureScreenshot } from './helpers/screenshot.js';
import { unfoldSettingsGroup } from './helpers/settings-nav.js';

const _dirname = dirname(fileURLToPath(import.meta.url));

let app: ElectronApplication;
let page: Page;
let gezelHome: string;

const screenshotDir = join(_dirname, '..', 'screenshots');
const UI_LOAD_TIMEOUT_MS = 60_000;
const HOOK_TIMEOUT_MS = UI_LOAD_TIMEOUT_MS + 30_000;

test.beforeAll(async () => {
  test.setTimeout(HOOK_TIMEOUT_MS);
  gezelHome = await mkdtemp(join(tmpdir(), 'gezel-e2e-'));

  app = await electron.launch({
    args: [join(_dirname, '..')],
    env: buildLaunchEnv({
      GEZEL_HOME: gezelHome,
      // Force the supervisor into embedded mode for speed. The spawn path
      // has its own dedicated spec.
      GEZEL_EMBEDDED: '1',
      // Keep the smoke hermetic and independent of developer credentials.
      GEZEL_MOCK_PROVIDER: '1',
      // Skip the on-device first-run download (Gemma 4 E4B is ~5 GB) and
      // the system-toolset bootstrap (Chromium tarball). Without this the
      // UI parks on the first-run install wizard and the regular nav
      // never appears.
      GEZEL_SKIP_SYSTEM_BOOTSTRAP: '1',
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

test('01 - app window opens with correct title', async () => {
  // The BrowserWindow is created before the embedded service is ready and
  // navigates from the splash to the daemon URL. During that handoff Electron
  // briefly exposes a generated "Loading https://…" title, so wait for the
  // served UI's document title instead of snapshotting the transient value.
  await expect(page).toHaveTitle('Gezel');
  await captureScreenshot(page, {
    path: join(screenshotDir, '01-initial-load.png'),
    fullPage: true,
  });
});

test('02 - header carries no navigation and the left sidebar lists every area', async () => {
  const header = page.locator('.app-header');
  await expect(header).toBeVisible();

  // Navigation lives in the left sidebar, which leads with Home; the header
  // has no brand key or menu of its own.
  await expect(header.locator('.app-header-brand')).toHaveCount(0);
  await expect(header.locator('.app-nav-hamburger')).toHaveCount(0);

  const sidebar = page.locator('[data-testid="app-sidebar"]');
  await expect(sidebar).toBeVisible();
  await captureScreenshot(page, { path: join(screenshotDir, '02-header.png'), fullPage: true });

  // Groups (with inline lists) + top-level area links.
  await expect(page.locator('[data-testid="sidebar-group-projects"]')).toBeVisible();
  await expect(page.locator('[data-testid="sidebar-group-gezels"]')).toBeVisible();
  await expect(page.locator('[data-testid="sidebar-group-documents"]')).toBeVisible();
  await expect(page.locator('[data-testid="sidebar-area-settings"]')).toBeVisible();
  // Tasks and History fold into the Workshop group, one click away.
  await expect(page.locator('[data-testid="sidebar-group-workshop"]')).toBeVisible();
  await showWorkshop();
  await expect(page.locator('[data-testid="sidebar-area-tasks"]')).toBeVisible();
  await expect(page.locator('[data-testid="sidebar-area-history"]')).toBeVisible();

  const sidebarText = (await sidebar.textContent()) ?? '';
  expect(sidebarText).not.toContain('Agents');
});

// The native window-control overlay paints only its own height, so a header
// band taller than it leaves the buttons and their hover fills floating above
// a strip of bar — a mis-sized titlebar. That is easy to introduce (a vertical
// margin on any header pill grew the band 6px past the overlay once) and
// invisible without measuring, so assert the geometry directly.
test('02b - the header band matches the native window-control overlay', async () => {
  test.skip(process.platform === 'darwin', 'macOS uses traffic lights, not a painted overlay');

  const geometry = await page.evaluate(() => {
    const wco = navigator.windowControlsOverlay;
    if (!wco?.visible) return null;
    const header = document.querySelector('.app-header');
    if (!header) return null;
    return {
      headerHeight: header.getBoundingClientRect().height,
      overlayHeight: wco.getTitlebarAreaRect().height,
    };
  });

  // Older Electron/Chromium or a hidden overlay leaves nothing to compare.
  test.skip(geometry === null, 'window controls overlay unavailable');
  if (!geometry) return;

  expectNear(geometry.headerHeight, geometry.overlayHeight);
});

const WORKSHOP_AREAS = ['tasks', 'craftbooks', 'scripts', 'history'];

/** Open the rail's Workshop group when it is closed; its title toggles it. */
async function showWorkshop(): Promise<void> {
  const workshop = page.locator('[data-testid="sidebar-group-workshop"]');
  if ((await workshop.getAttribute('aria-expanded')) !== 'true') await workshop.click();
}

async function openArea(area: string): Promise<void> {
  const link = page.locator(`[data-testid="sidebar-area-${area}"]`);
  if (WORKSHOP_AREAS.includes(area) && !(await link.isVisible())) await showWorkshop();
  await link.click();
}

async function expandGroup(id: string): Promise<void> {
  // An area with its own list folds the rail to icons; open it as a person
  // would, which pins it open there.
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  if (await expand.isVisible()) await expand.click();
  // The caret button toggles the inline list; the sibling `sidebar-group-${id}`
  // button navigates to the area instead (and carries no aria-expanded).
  const toggle = page.locator(`[data-testid="sidebar-group-toggle-${id}"]`);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

test('03 - no error messages on initial load', async () => {
  const errors = page.locator('.error');
  const errorCount = await errors.count();
  if (errorCount > 0) {
    const errorTexts = await errors.allTextContents();
    console.log('Errors found:', errorTexts);
  }
  await captureScreenshot(page, { path: join(screenshotDir, '03-no-errors.png'), fullPage: true });
  expect(errorCount).toBe(0);
});

test('04 - gezels list loads without JSON parse error', async () => {
  await expandGroup('gezels');
  await page.waitForTimeout(1000);
  await captureScreenshot(page, { path: join(screenshotDir, '04-gezels.png'), fullPage: true });

  // Should NOT see "Unexpected token" or "not valid JSON"
  const body = await page.textContent('body');
  expect(body).not.toContain('Unexpected token');
  expect(body).not.toContain('not valid JSON');
});

test('05 - can create a gezel via the sidebar "+"', async () => {
  // The Gezels group "+" opens the Gezels view and pops the create dialog.
  await page.locator('[aria-label="New crew member"]').click();
  await page.waitForTimeout(300);
  const dialog = page.getByRole('dialog', { name: 'New crew member', exact: true });
  await expect(dialog).toBeVisible();
  // Clear the pre-filled random name and type ours.
  await dialog.locator('input').first().fill('TestBot');
  await dialog.locator('button:has-text("Create")').click();
  // handleCreate awaits createGezel, then dismisses the dialog (setShowCreate(false)).
  // Waiting for the dialog to disappear is a deterministic "create resolved" signal —
  // far more robust than a fixed sleep (the old source of the flake).
  await expect(dialog).toBeHidden();
  await captureScreenshot(page, {
    path: join(screenshotDir, '05-gezel-created.png'),
    fullPage: true,
  });

  // The new gezel flows back into the sidebar list via the async
  // `gezel:gezel-updated` event, which can lag the dialog close under cold-start
  // load. Web-first assertion with headroom so we retry until the event lands.
  await expandGroup('gezels');
  await expect(page.locator('[data-testid="app-sidebar"]')).toContainText('TestBot', {
    timeout: 15_000,
  });
});

test('06 - settings area loads', async () => {
  await openArea('settings');
  await page.waitForTimeout(1000);
  await captureScreenshot(page, { path: join(screenshotDir, '06-settings.png'), fullPage: true });

  // The provider pages sit under "Artificial intelligence", folded until opened.
  await unfoldSettingsGroup(page, 'ai');
  const body = await page.textContent('body');
  expect(body).toContain('GitHub Copilot');
  expect(body).toContain('OpenAI');
  expect(body).not.toContain('Longview');
});

test('07 - projects group hides the built-in default project', async () => {
  // The "Default" project is an always-present scratchpad, not a user-created
  // project, so the sidebar hides it (HIDDEN_PROJECT_IDS in Sidebar.tsx). With
  // no user projects in a fresh home dir, the group offers a way to start one.
  await expandGroup('projects');
  await captureScreenshot(page, { path: join(screenshotDir, '07-projects.png'), fullPage: true });

  const sidebar = page.locator('[data-testid="app-sidebar"]');
  await expect(sidebar).toContainText('Start your first project');
  // The empty state names Default in its prose; what must be absent is a row.
  await expect(sidebar.locator('.app-sidebar-proj-row', { hasText: 'Default' })).toHaveCount(0);
});

test('08 - Home routes to the meester home', async () => {
  await page.locator('[data-testid="sidebar-meester"]').click();
  await page.waitForTimeout(1000);
  await captureScreenshot(page, { path: join(screenshotDir, '08-home.png'), fullPage: true });

  const body = await page.textContent('body');
  expect(body).not.toContain('Unexpected token');
});

test('09 - no old branding anywhere', async () => {
  // Home + each area, snapshotting the body so any stray "Longview" /
  // "Agents" branding shows up in the aggregated text.
  await page.locator('[data-testid="sidebar-meester"]').click();
  await page.waitForTimeout(500);
  await expandGroup('gezels');
  await expandGroup('projects');
  for (const area of ['tasks', 'settings']) {
    await openArea(area);
    await page.waitForTimeout(500);
  }
  await captureScreenshot(page, {
    path: join(screenshotDir, '09-final-state.png'),
    fullPage: true,
  });

  const fullText = await page.textContent('body');
  expect(fullText).not.toContain('Longview');
  expect(fullText).not.toContain('Agents');
});
