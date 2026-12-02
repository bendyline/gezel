import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { _electron as electron } from 'playwright';
import { waitForAppReady } from './helpers/app-ready.js';
import { closeApp } from './helpers/close-app.js';
import { buildLaunchEnv } from './helpers/launch-env.js';
import { captureScreenshot } from './helpers/screenshot.js';

/**
 * End-to-end: the custom-project-type New Project gallery + the Output-pane
 * dashboard pin, exercised against the shipped Language Trainer type. Proves
 * the whole chain — catalog listing → gallery chip → apply engine → pinned
 * type-preview dashboard — renders in the real Electron shell. See
 * docs/project-types.md.
 */

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Wait for the app to actually be sitting on the freshly created project.
 *
 * Creating a typed project is one server-owned operation (crew, scripts,
 * seeded files, craftbooks, schedules) and the view only switches once it
 * commits; on a loaded CI runner the embedded service shares Electron's
 * single main-process event loop with the previous test's background work,
 * so that commit has been seen to take far longer than a dashboard render.
 * Asserting the switch separately — and against the page rather than the
 * preview iframe — keeps a slow or failed create from being reported as a
 * missing string inside the PREVIOUS project's still-mounted dashboard,
 * which is what the failure looked like the one time this flaked.
 *
 * The dialog closes only after the page has switched, and until it does the
 * rest of the window is out of reach, to a person and to a role query alike.
 * A dashboard that drew within 250 ms of Create left `expandRail` looking for
 * its button behind the dialog, finding none, and leaving the rail folded.
 */
async function expectProjectSelected(page: Page, name: string): Promise<void> {
  await expect(page.locator('.project-rail-name.active')).toContainText(name, {
    timeout: 45_000,
  });
  await expect(page.locator('.gz-npd')).toBeHidden();
}

/**
 * Open the navigation rail. Projects folds it to icons while its own project
 * list is open, which hides the crew roster; open it as a person would.
 */
async function expandRail(page: Page): Promise<void> {
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  if (await expand.isVisible()) await expand.click();
}

let gezelHome: string;
let app: ElectronApplication;
let page: Page;

test.setTimeout(90_000);

test.beforeAll(async () => {
  gezelHome = await mkdtemp(join(tmpdir(), 'gezel-project-type-e2e-'));
  app = await electron.launch({
    args: [appRoot],
    env: buildLaunchEnv({
      GEZEL_HOME: gezelHome,
      GEZEL_MOCK_PROVIDER: '1',
      GEZEL_EMBEDDED: '1',
      GEZEL_SKIP_SYSTEM_BOOTSTRAP: '1',
    }),
  });
  page = await app.firstWindow();
  await waitForAppReady(page);
});

test.afterAll(async () => {
  await closeApp(app);
  await rm(gezelHome, { recursive: true, force: true }).catch(() => {});
});

test.beforeEach(async () => {
  // Each case must also work alone or after a failure restarts the worker.
  const crewToggle = page.getByTestId('sidebar-group-toggle-gezels');
  if ((await crewToggle.getAttribute('aria-expanded')) !== 'true') {
    await crewToggle.click();
  }
  await expect(crewToggle).toHaveAttribute('aria-expanded', 'true');
});

test('gallery lists the Language Trainer type and creates a project with a pinned dashboard', async () => {
  // Open the Projects area, then the New Project dialog via its canonical event.
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('gezel:open-tab', { detail: { kind: 'area', area: 'projects' } }),
    );
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('gezel:new-project')));

  // The gallery renders the bundled Language Trainer type as a selectable card.
  const card = page.getByRole('radio', { name: 'Language Trainer' });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await captureScreenshot(page, {
    path: join(appRoot, 'screenshots', 'gezel-project-type-gallery.png'),
    fullPage: false,
  });

  // Selecting it hides the free-form About/Mission and shows the type's copy.
  await card.click();
  // Picking a card advances the dialog to its configure step, where the
  // selection is identified by the detail header rather than the (now
  // unmounted) gallery card.
  await expect(page.getByRole('heading', { name: 'Language Trainer' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Name/ })).toHaveValue(
    'Spanish Language Trainer',
  );

  // Name it and create. The `language` param defaults to "Spanish", so the
  // seeded form is enough — no manual param entry needed.
  await page.getByPlaceholder(/Pet Shop|prototype/).fill('Learn Spanish');
  await page.getByRole('button', { name: /^Create/ }).click();
  await expectProjectSelected(page, 'Learn Spanish');

  // After creation the project view shows the Output pane pinned to the
  // type's dashboard (served from the type source). The dashboard renders
  // "Level" / "Day streak" tiles inside the sandboxed iframe.
  const outputFrame = page.frameLocator('.page-preview-host.project-output-iframe > iframe');
  await expect(outputFrame.getByText('Level', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(outputFrame.getByText('Day streak')).toBeVisible();
  // The `language` param default ("Spanish") is substituted into the seeded
  // progress.json the dashboard reads — no literal `{{language}}` leaks.
  await expect(outputFrame.getByRole('heading', { level: 1 })).toContainText('Spanish');
  await expect(outputFrame.getByText('{{')).toHaveCount(0);

  // Applying the type also creates its Language Trainer gezel. The global
  // sidebar must invalidate its roster after apply (the earlier
  // project-created event fires before this gezel exists).
  await expandRail(page);
  await expect(page.locator('[data-testid="app-sidebar"]')).toContainText('Language Trainer');
  await captureScreenshot(page, {
    path: join(appRoot, 'screenshots', 'gezel-project-type-dashboard.png'),
    fullPage: false,
  });
});

test('gallery creates a Job Hunt project: two-gezel crew and the pipeline board', async () => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('gezel:open-tab', { detail: { kind: 'area', area: 'projects' } }),
    );
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('gezel:new-project')));

  // The bundled Job Hunt type renders under its `growth` category card set.
  const card = page.getByRole('radio', { name: 'Job Hunt' });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.click();
  await expect(page.getByRole('heading', { name: 'Job Hunt' })).toBeVisible();
  // nameTemplate + the role param default drive the suggested name.
  await expect(page.getByRole('textbox', { name: /^Name/ })).toHaveValue(
    'Software Engineer Job Hunt',
  );

  await page.getByRole('button', { name: /^Create/ }).click();
  await expectProjectSelected(page, 'Software Engineer Job Hunt');

  // The pinned dashboard is the pipeline board: one column per stage, seeded
  // empty, with the coach-voiced empty state and no template placeholders.
  // Job Hunt 1.1 (app shell v2) opens on Home and keeps the board under its
  // Applications tab; its Update dialog's Stage picker repeats every stage
  // name, so the column checks are scoped to the board.
  const outputFrame = page.frameLocator('.page-preview-host.project-output-iframe > iframe');
  await outputFrame.getByRole('tab', { name: 'Applications', exact: true }).click({
    timeout: 20_000,
  });
  const board = outputFrame.locator('#board');
  await expect(board.getByText('Applied', { exact: true })).toBeVisible();
  await expect(board.getByText('Screening', { exact: true })).toBeVisible();
  await expect(board.getByText('Interview', { exact: true })).toBeVisible();
  await expect(board.getByText('Offer', { exact: true })).toBeVisible();
  // Gilde 0.3 names the roles in plain English; either line passes.
  await expect(outputFrame.getByText(/tell your (?:Loopbaancoach|career coach)/)).toBeVisible();
  await expect(outputFrame.getByText('{{')).toHaveCount(0);

  // The two-gezel crew materialized: coach voorman + mock interviewer both
  // land on the sidebar roster.
  await expandRail(page);
  await expect(page.locator('[data-testid="app-sidebar"]')).toContainText(
    /Loopbaancoach|Career Coach/,
  );
  await expect(page.locator('[data-testid="app-sidebar"]')).toContainText(
    /Oefen-interviewer|Mock Interviewer/,
  );
  await captureScreenshot(page, {
    path: join(appRoot, 'screenshots', 'gezel-job-hunt-dashboard.png'),
    fullPage: false,
  });
});
