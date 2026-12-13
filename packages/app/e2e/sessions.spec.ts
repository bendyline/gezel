import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveThreadTitle } from '@bendyline/gezel';
/**
 * Sessions E2E — exercises the session picker, send-and-reply, restart
 * persistence, and "new session" flows on the Meester chat surface that
 * lives on the Home view. Uses GEZEL_MOCK_PROVIDER=1 so it runs without
 * real credentials.
 */
import { type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { _electron as electron } from 'playwright';
import { waitForAppReady } from './helpers/app-ready.js';
import { closeApp } from './helpers/close-app.js';
import { openGreetingTab } from './helpers/greeting.js';
import { buildLaunchEnv } from './helpers/launch-env.js';
import { captureScreenshot } from './helpers/screenshot.js';

const _dirname = dirname(fileURLToPath(import.meta.url));
const screenshotDir = join(_dirname, '..', 'screenshots');
const appRoot = join(_dirname, '..');

let gezelHome: string;

/**
 * One message, typed as two lines. The line break is the point: Shift+Enter
 * opens a new line in the chat composer and Enter is what sends,
 * so a draft that survives the first keypress proves the split.
 */
const FIRST_LINE = 'hello from e2e';
const SECOND_LINE = 'still drafting';

// Playwright replaces the worker after a failure, so each test must own its
// home and create the conversation it needs without relying on an earlier test.
test.beforeEach(async () => {
  gezelHome = await mkdtemp(join(tmpdir(), 'gezel-sessions-e2e-'));
  // A scheduled morning review can reopen Home's intro over the composer,
  // including after restart. Session tests need a quiet, predictable home.
  await writeFile(
    join(gezelHome, 'config.json'),
    JSON.stringify({ aiEngagementMode: 'reactive', nightShift: { enabled: false } }),
  );
});

test.afterEach(async () => {
  await rm(gezelHome, { recursive: true, force: true }).catch(() => {});
});

/** The thread picker waits under the composer's "Conversation history" disclosure. */
async function openThreadPicker(page: Page): Promise<void> {
  const picker = page.locator('.gezel-chat-session-select').first();
  if (!(await picker.isVisible())) {
    await page.getByText('Conversation history', { exact: true }).first().click();
  }
  await picker.click();
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [appRoot],
    env: buildLaunchEnv({
      GEZEL_HOME: gezelHome,
      GEZEL_MOCK_PROVIDER: '1',
      GEZEL_EMBEDDED: '1',
      // Session persistence is the behavior under test. Do not make app
      // shutdown wait for unrelated post-turn memory extraction.
      GEZEL_DISABLE_MEMORY_EXTRACTION: '1',
    }),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await waitForAppReady(page);
  // Home is the default view and is where the Meester chat lives — click
  // the rail's Home row anyway so the test works even if we later default
  // elsewhere.
  const home = page.getByTestId('sidebar-meester');
  await expect(home).toBeVisible({ timeout: 20_000 });
  await home.click();
  await openGreetingTab(page);
  await page.getByRole('button', { name: 'Return to Meester chat', exact: true }).click();
  const conversation = page.getByRole('region', { name: 'Meester chat', exact: true });
  await expect(conversation).not.toHaveAttribute('inert');
  // The strip invites writing, so returning puts the caret in the composer.
  await expect(
    conversation.locator('[data-testid="chat-composer"] [contenteditable="true"]'),
  ).toBeFocused();
  await expect(page.locator('.squisq-wysiwyg-editor').first()).toBeVisible({ timeout: 20_000 });
  return { app, page };
}

test('sessions — send a message, it persists, shows up after restart', async () => {
  // This is the only E2E that deliberately performs two complete Electron
  // lifecycles in one test. Keep a lifecycle-sized budget for slow CI hosts;
  // retries are disabled suite-wide, so a genuine timeout remains visible.
  test.setTimeout(150_000);

  // First launch: send a message to the auto-provisioned Meester, close.
  {
    const { app, page } = await launch();
    try {
      await captureScreenshot(page, {
        path: join(screenshotDir, 'sessions-01-chat-opened.png'),
        fullPage: true,
      });

      // Type into the composer. Squisq renders a contenteditable div;
      // focus it and type.
      const editor = page.locator('.squisq-wysiwyg-editor').first();
      await editor.click();
      await page.keyboard.type(FIRST_LINE);
      // Shift+Enter is a new line, not a send. Proving that needs the real
      // editor: jsdom cannot tell a paragraph break from a swallowed key.
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type(SECOND_LINE);
      await expect(page.locator('.msg-user')).toHaveCount(0);
      await captureScreenshot(page, {
        path: join(screenshotDir, 'sessions-02-typed.png'),
        fullPage: true,
      });

      // A bare Enter sends; Shift+Enter is a new line in the draft.
      await page.keyboard.press('Enter');

      // Auto-recall may prepend indexed context to the provider prompt, so
      // assert within an assistant bubble rather than requiring the user text
      // to follow "Mock reply:" immediately (or matching the user's bubble).
      const reply = page
        .locator('.msg-from-gezel, .msg-assistant')
        .filter({ hasText: 'Mock reply:' })
        .filter({ hasText: FIRST_LINE })
        .filter({ hasText: SECOND_LINE })
        .last();
      await expect(reply).toBeVisible({ timeout: 90_000 });
      await captureScreenshot(page, {
        path: join(screenshotDir, 'sessions-03-reply.png'),
        fullPage: true,
      });
    } finally {
      await closeApp(app);
    }
  }

  // Second launch with the same GEZEL_HOME — session should restore.
  {
    const { app, page } = await launch();
    try {
      // Auto-opens the most recent session; wait for its persisted reply to
      // render instead of assuming a fixed restart delay is enough.
      const persistedReply = page
        .locator('.msg-from-gezel, .msg-assistant')
        .filter({ hasText: 'Mock reply:' })
        .filter({ hasText: FIRST_LINE })
        .last();
      await expect(persistedReply).toBeVisible({ timeout: 15_000 });
      await captureScreenshot(page, {
        path: join(screenshotDir, 'sessions-04-restarted.png'),
        fullPage: true,
      });

      // Home opens on a fresh thread, so the restored conversation is listed
      // in the picker rather than selected. The service compacts the starter
      // into a deterministic thread title instead of retaining the raw
      // prompt, so use that shared algorithm for the integration check.
      await openThreadPicker(page);
      await expect(
        page
          .locator('.gezel-chat-session-menu')
          .getByText(deriveThreadTitle(`${FIRST_LINE}\n${SECOND_LINE}`), { exact: true }),
      ).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press('Escape');
    } finally {
      await closeApp(app);
    }
  }
});

test("sessions — the picker's New thread row starts a fresh thread", async () => {
  // A full Electron launch sits inside this test, and the launch helper
  // alone can spend 40s waiting on the window. The suite default is 30s.
  test.setTimeout(90_000);

  const { app, page } = await launch();
  try {
    const prompt = 'hello from the session picker test';
    const editor = page.locator('.squisq-wysiwyg-editor').first();
    await editor.fill(prompt);
    await expect(editor).toHaveText(prompt);
    await expect(editor).toBeFocused();
    await editor.press('Enter');
    await expect(
      page
        .locator('.msg-from-gezel, .msg-assistant')
        .filter({ hasText: 'Mock reply:' })
        .filter({ hasText: prompt })
        .last(),
    ).toBeVisible({ timeout: 30_000 });

    // Leave a populated thread: comparing "New thread" with itself would
    // prove nothing, even if the picker opened successfully.
    const threadTitle = deriveThreadTitle(prompt);
    const sessionTrigger = page.locator('.gezel-chat-session-select').first();
    await openThreadPicker(page);
    await page
      .locator('.gezel-chat-session-menu')
      .getByText(threadTitle, { exact: true })
      .click({ timeout: 10_000 });
    await expect(sessionTrigger.locator('.session-row-title')).toHaveText(threadTitle, {
      timeout: 10_000,
    });

    // A fresh thread is a destination in the picker, not a button — the
    // toolbar's own button drafts a second message inside the open thread.
    // Scope to the menu: the trigger renders the same row as its placeholder,
    // and New draft is a sibling action row.
    await sessionTrigger.click();
    await page
      .locator('.gezel-chat-session-menu .session-row-action')
      .filter({ hasText: 'New thread' })
      .click();
    await expect(sessionTrigger).toHaveText('New thread', { timeout: 10_000 });
    await captureScreenshot(page, {
      path: join(screenshotDir, 'sessions-05-new-session.png'),
      fullPage: true,
    });
  } finally {
    await closeApp(app);
  }
});
