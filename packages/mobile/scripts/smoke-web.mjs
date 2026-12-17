import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Test the production bundle and its real portable filesystem/API transport.
// Native inference is intentionally unavailable in an ordinary browser; Android
// instrumentation exercises provider generation with the native test fixture.
const { chromium } = createRequire(new URL('../../ui/package.json', import.meta.url))('playwright');
const url = process.argv[2] ?? 'http://127.0.0.1:4178';
const screenshots = process.argv[3];
const browser = await chromium.launch({ headless: true });
let page;
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  await context.addInitScript(() => {
    // The client captures fetch during module initialization. Observe host API
    // results before that happens, including errors swallowed by optional UI.
    // Never record the bearer token, request headers or document contents.
    window.__gezelSmokeCalls = [];
    let bridge;
    Object.defineProperty(window, '__GEZEL__', {
      configurable: true,
      get: () => bridge,
      set: (value) => {
        bridge = value;
        if (!value?.fetch) return;
        const fetch = value.fetch;
        value.fetch = async (...args) => {
          const input = args[0];
          const path = new URL(typeof input === 'string' ? input : input.url, location.origin)
            .pathname;
          const method = args[1]?.method ?? input?.method ?? 'GET';
          try {
            const response = await fetch(...args);
            window.__gezelSmokeCalls.push({ path, method, status: response.status });
            return response;
          } catch (error) {
            window.__gezelSmokeCalls.push({ path, method, error: String(error) });
            throw error;
          }
        };
      },
    });
  });
  page = await context.newPage();
  const errors = [];
  const failedCalls = [];
  const externalRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== new URL(url).origin) {
      externalRequests.push(request.url());
    }
  });
  async function checkpoint(name) {
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      `${name} overflows horizontally`,
    );
    failedCalls.push(
      ...(await page.evaluate(() =>
        window.__gezelSmokeCalls.filter((call) => call.error || call.status >= 500),
      )),
    );
    assert.deepEqual(failedCalls, [], `${name} called an unavailable host API`);
    assert.deepEqual(errors, [], `${name} has an uncaught browser error`);
    const unnamed = [];
    for (const role of [
      'button',
      'combobox',
      'textbox',
      'searchbox',
      'spinbutton',
      'checkbox',
      'radio',
      'tab',
      'link',
    ]) {
      for (const control of await page.getByRole(role, { name: /^\s*$/ }).all()) {
        if (await control.isVisible())
          unnamed.push({
            role,
            html: (await control.evaluate((element) => element.outerHTML)).slice(0, 400),
          });
      }
    }
    assert.deepEqual(unnamed, [], `${name} has visible controls without accessible names`);
    // A narrow composer's thread picker is an editor-toolbar key and takes the
    // toolbar's size, like the attach keys beside it (docs/ux.md).
    for (const control of await page
      .locator('.app-compact')
      .locator(
        '.task-detail-actions button, .task-step-panel .gz-select-trigger, .gezel-chat-project-select, .gezel-chat-session-select:not(.squisq-toolbar-button)',
      )
      .all()) {
      if (!(await control.isVisible())) continue;
      const target = await control.boundingBox();
      assert(
        target && target.width >= 44 && target.height >= 44,
        `${name} compact control must be at least 44px in each dimension: ${await control.evaluate((element) => element.outerHTML.slice(0, 400))}`,
      );
    }
    for (const modal of await page
      .locator('[role="dialog"]:visible, [role="alertdialog"]:visible')
      .all()) {
      const bounds = await modal.boundingBox();
      const viewport = page.viewportSize();
      assert(
        bounds &&
          bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= viewport.width + 1 &&
          bounds.y + bounds.height <= viewport.height + 1,
        `${name} dialog must fit within the viewport`,
      );
      assert.equal(
        await modal.evaluate((element) => element.scrollWidth > element.clientWidth + 1),
        false,
        `${name} dialog overflows horizontally`,
      );
      for (const button of await modal.locator('.gz-dialog-actions button').all()) {
        const action = await button.boundingBox();
        assert(
          action &&
            action.x >= 0 &&
            action.y >= 0 &&
            action.x + action.width <= viewport.width + 1 &&
            action.y + action.height <= viewport.height + 1,
          `${name} dialog action must stay visible`,
        );
      }
    }
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
      await page.screenshot({ path: resolve(screenshots, `${name}.png`) });
    }
    console.log(`Passed ${name}`);
  }
  // Cleared before every document load: the rail-close below is re-armed per
  // page, not per install, so a reload or goto that skips it reintroduces the
  // race on whichever step next reaches for the rail.
  let booted = false;
  async function navigation() {
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const nav = page.getByRole('navigation', { name: 'Primary navigation', exact: true });
    const open = page.getByRole('button', { name: 'Navigation', exact: true });
    if (!booted) {
      // Every load boots with the rail open and closes it once the first-run
      // estimate lands, about 100ms later, for as long as no model is ready —
      // which is the whole run here. A rail opened before that settles is
      // closed underneath the next step, and which side of the close a run
      // lands on moves with bundle size, so wait it out. The header button is
      // mounted while the rail is still open, so only its pressed state marks
      // the close.
      await page.getByRole('button', { name: 'Navigation', exact: true, pressed: false }).waitFor();
      booted = true;
    }
    // The rail is either already open or sits behind the header button, and
    // which one shows depends on where the app last was. Wait for whichever
    // arrives rather than sampling once: immediately after a load neither is
    // mounted, and committing to one path waits out the whole timeout on a
    // page that was always going to show the other.
    await nav.or(open).first().waitFor();
    // The button stays in the compact header and toggles, so pressing it over
    // an open rail closes it.
    if (!(await nav.isVisible())) await open.click();
    await nav.waitFor();
    return nav;
  }
  async function openProject() {
    const nav = await navigation();
    await nav.getByRole('button', { name: 'Offline field notes', exact: true }).click();
    await page.getByRole('tablist', { name: 'Project sections', exact: true }).waitFor();
  }
  /** A project section's tab, or its entry in the tab row's "…" menu. */
  async function openProjectSection(value) {
    const target = page.getByTestId(`project-tab-${value}`);
    if (!(await target.isVisible()))
      await page
        .locator('.project-section-tabs:visible')
        .getByRole('button', { name: 'More sections', exact: true })
        .click();
    await target.click();
  }
  async function globalSearch() {
    const input = page.getByRole('combobox', { name: 'Search', exact: true });
    if (await input.isVisible()) return input;
    // Compact layout collapses global search behind a header button carrying
    // the same accessible name; it becomes the input once activated.
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await input.waitFor();
    return input;
  }
  async function settingsSection(name) {
    // Compact layout names the open Settings section in a dropdown; the wide
    // layout lists every section as a button beside the form.
    const listed = page.getByRole('button', { name, exact: true });
    const picker = page.getByRole('combobox', { name: 'Settings section', exact: true });
    await listed.or(picker).first().waitFor();
    if (!(await picker.isVisible())) return listed.click();
    await picker.click();
    await page.getByRole('option', { name, exact: true }).click();
    await picker.filter({ hasText: name }).waitFor();
  }
  /** A new file at the top of one of the Files tree's folders (Artifacts, Workspace). */
  async function createFile(folder, name, text) {
    await page.getByRole('button', { name: `Actions for ${folder}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'New file…', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
    await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.locator('[contenteditable="true"]').fill(text);
    await page.getByText('Saved', { exact: true }).waitFor();
  }

  await page.goto(url);
  const writeDraft = page.getByRole('button', { name: 'Write a draft', exact: true });
  await writeDraft.waitFor();
  assert(!(await page.getByRole('textbox', { name: 'Message' }).isVisible()));
  await checkpoint('phone-first-run');
  await writeDraft.click();
  const homeComposer = page.getByTestId('chat-composer').filter({ visible: true });
  await homeComposer.getByRole('textbox', { name: 'Message' }).waitFor();
  await homeComposer.getByRole('button', { name: 'Tools', exact: true }).click();
  await homeComposer.getByRole('button', { name: 'Attach file', exact: true }).waitFor();
  await homeComposer.getByRole('button', { name: 'Tools', exact: true }).click();
  const nav = await navigation();
  // Tasks sits in the More group, which starts closed.
  await nav.getByRole('button', { name: 'More', exact: true }).click();
  for (const name of ['Projects', 'Documents', 'Crew', 'Tasks', 'Settings']) {
    assert.equal(await nav.getByRole('button', { name, exact: true }).isEnabled(), true);
  }
  for (const name of ['Knowledge', 'History']) {
    assert.equal(await nav.getByRole('button', { name, exact: true }).count(), 0);
  }
  await checkpoint('phone-navigation');

  const projectTrigger = nav.getByRole('button', { name: 'New project', exact: true });
  await projectTrigger.focus();
  await page.keyboard.press('Enter');
  const projectDialog = page.getByRole('dialog');
  await projectDialog.waitFor();
  for (let index = 0; index < 25; index++) {
    await page.keyboard.press(index % 3 === 0 ? 'Shift+Tab' : 'Tab');
    assert(
      await projectDialog.evaluate((element) => element.contains(document.activeElement)),
      'Project dialog must keep keyboard focus inside',
    );
  }
  await page.keyboard.press('Escape');
  await projectDialog.waitFor({ state: 'hidden' });
  const restoredFocus = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    visible:
      document.activeElement instanceof HTMLElement &&
      document.activeElement.getClientRects().length > 0,
    label:
      document.activeElement?.getAttribute('aria-label') ??
      document.activeElement?.textContent?.slice(0, 80),
  }));
  assert(
    restoredFocus.visible && restoredFocus.tag !== 'BODY',
    `Closing the project dialog must restore focus to the visible destination: ${JSON.stringify(restoredFocus)}`,
  );
  await checkpoint('phone-dialog-keyboard');

  await navigation();
  await nav.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('radio', { name: 'General', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Offline field notes');
  await page
    .getByRole('textbox', { name: 'Purpose', exact: true })
    .fill('A field journal stored on this device.');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  // Workspace is a developer tab, hidden on a project that holds no code
  // until the person turns it on. Artifacts shows on every project.
  await openProjectSection('about');
  const projectTabs = page.getByRole('group', { name: 'Project tabs', exact: true });
  await projectTabs.getByRole('checkbox', { name: 'Workspace', exact: true }).click();

  // One tree: Artifacts and Workspace are its two top folders.
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await createFile('Workspace', 'brief.md', 'A quiet morning by the river.');
  await checkpoint('phone-workspace');

  await page.getByRole('button', { name: 'Back to files', exact: true }).click();
  await createFile('Artifacts', 'report.md', 'Field report: three herons beside the river.');
  await checkpoint('phone-artifact');
  // Both files in the one tree, each under its own top folder.
  await page.getByRole('button', { name: 'Back to files', exact: true }).click();
  await page.getByRole('button', { name: 'brief.md', exact: true }).waitFor();
  await page.getByRole('button', { name: 'report.md', exact: true }).waitFor();
  await checkpoint('phone-files');

  await (await navigation()).getByRole('button', { name: 'New document', exact: true }).click();
  await page.getByRole('textbox', { name: 'Path', exact: true }).fill('field-guide');
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  // The project stays mounted, hidden, behind the document, and its artifact
  // editor keeps an editor and a "Saved" of its own.
  const documentDetail = page.getByTestId('document-detail');
  await documentDetail
    .locator('[contenteditable="true"]')
    .fill('Keep careful notes about local wildlife.');
  await documentDetail.getByText('Saved', { exact: true }).waitFor();
  await checkpoint('phone-document');

  await (await navigation()).getByRole('button', { name: 'New crew member', exact: true }).click();
  await page.getByText('Customize name, pronouns and appearance').click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Ada Field Guide');
  await page.getByRole('textbox', { name: 'Role', exact: true }).fill('Nature observer');
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Ada Field Guide', exact: true }).waitFor();
  await checkpoint('phone-gezel');

  await openProject();
  await openProjectSection('about');
  await page.getByRole('button', { name: 'Add crew member', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Ada Field Guide/ })
    .click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page
    .getByRole('region', { name: 'Crew', exact: true })
    .getByText('Ada Field Guide', { exact: true })
    .waitFor();
  await checkpoint('phone-project-settings');
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await page.getByRole('button', { name: 'Choose recipients', exact: true }).click();
  await page.getByRole('button', { name: 'Talk to Ada Field Guide', exact: true }).click();
  await page
    .locator('[contenteditable="true"]')
    .fill('Review [my brief](workspace/brief.md) using [the guide](documents/field-guide.md).');
  await page.waitForFunction(() =>
    window.__gezelSmokeCalls.some(
      (call) =>
        call.path.endsWith('/prompt-drafts') && call.method === 'POST' && call.status === 200,
    ),
  );
  await checkpoint('phone-project-chat');
  await page
    .locator('.project-chat')
    .getByRole('button', { name: 'Set up AI', exact: true })
    .click();
  await page.getByRole('region', { name: 'On-device models' }).waitFor();
  await openProject();
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await page
    .locator('.project-chat [contenteditable="true"]')
    .getByText('Review', { exact: false })
    .waitFor();

  booted = false;
  await page.reload();
  await openProject();
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await page.locator('[contenteditable="true"]').getByText('Review', { exact: false }).waitFor();
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.getByText('brief.md', { exact: true }).click();
  await page
    .locator('[contenteditable="true"]')
    .getByText('A quiet morning by the river.', { exact: true })
    .waitFor();
  await page.getByRole('button', { name: 'Back to files', exact: true }).click();
  await page.getByText('report.md', { exact: true }).click();
  await page
    .locator('[contenteditable="true"]')
    .getByText('Field report: three herons beside the river.', { exact: true })
    .waitFor();
  // A shared document opens from the same tree, in the Documents editor.
  const projectFiles = page.locator('.project-files-layout-files');
  await page.getByRole('button', { name: 'Back to files', exact: true }).click();
  await projectFiles.getByRole('button', { name: 'field-guide', exact: true }).click();
  await projectFiles
    .getByTestId('document-detail')
    .getByText('Keep careful notes about local wildlife.', { exact: true })
    .waitFor();
  await checkpoint('phone-files-shared-document');
  await (await navigation()).getByRole('button', { name: 'Documents', exact: true }).click();
  await page.getByTestId('documents-view').getByText('field-guide.md', { exact: true }).click();
  await page
    .locator('[contenteditable="true"]')
    .getByText('Keep careful notes about local wildlife.', { exact: true })
    .waitFor();
  await checkpoint('phone-persisted-document');

  const backToFiles = page.getByRole('button', { name: 'Back to files', exact: true });
  if (await backToFiles.isVisible()) await backToFiles.click();
  await page
    .getByRole('searchbox', { name: 'Search document contents', exact: true })
    .fill('wildlife');
  await page
    .locator('.documents-search-snippet')
    .getByText('Keep careful notes about local wildlife.', { exact: false })
    .waitFor();
  await checkpoint('phone-document-search');
  await (await globalSearch()).fill('herons');
  await page
    .getByTestId('search-palette')
    .getByRole('option')
    .filter({ hasText: 'report.md' })
    .waitFor();
  await checkpoint('phone-global-search');
  await (await globalSearch()).fill('');
  await (await globalSearch()).press('Escape');

  await openProject();
  await openProjectSection('tasks');
  await page.getByRole('button', { name: '+ New task', exact: true }).click();
  await page.getByRole('radio', { name: 'General task', exact: true }).click();
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Review the field notes');
  await page
    .getByRole('textbox', { name: /Description/ })
    .fill('Read the brief and prepare a short report.');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Review the field notes', exact: true }).waitFor();
  await page
    .getByTestId('task-detail')
    .getByRole('button', { name: 'Set up AI', exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByTestId('task-detail')
      .getByRole('button', { name: /Start task|Run step|Try again/ })
      .count(),
    0,
  );
  await page
    .locator('.task-notes-composer [contenteditable="true"]')
    .fill('Use the saved field guide.');
  await page.getByRole('button', { name: 'Post note', exact: true }).click();
  await page
    .locator('.task-notes-feed')
    .getByText('Use the saved field guide.', { exact: true })
    .waitFor();
  await page
    .getByRole('heading', { name: 'Review the field notes', exact: true })
    .scrollIntoViewIfNeeded();
  const taskDetail = await page.locator('.task-detail').boundingBox();
  assert(
    taskDetail &&
      taskDetail.width >= 300 &&
      taskDetail.x >= 0 &&
      taskDetail.x + taskDetail.width <= 391,
    'Phone task details need a full-width readable panel',
  );
  await checkpoint('phone-task-detail');
  await page.getByRole('button', { name: 'Back to tasks', exact: true }).click();
  await page.getByRole('button', { name: /Review the field notes/ }).click();
  await page.getByRole('heading', { name: 'Review the field notes', exact: true }).waitFor();

  await (await navigation()).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  const settingsPanel = await page.locator('.settings-panel').boundingBox();
  const navigationButton = await page
    .getByRole('button', { name: 'Navigation', exact: true })
    .boundingBox();
  const modelPicker = await page
    .getByRole('combobox', { name: 'Model', exact: true })
    .boundingBox();
  assert(
    settingsPanel && settingsPanel.width >= 300,
    'Phone Settings needs a readable full-width panel',
  );
  assert(
    navigationButton &&
      navigationButton.height >= 44 &&
      navigationButton.y >= 0 &&
      navigationButton.y + navigationButton.height <= 844,
    'Settings must keep the Navigation control fully visible and tappable',
  );
  assert(
    modelPicker && modelPicker.x >= 0 && modelPicker.x + modelPicker.width <= 391,
    'Phone model picker must remain inside the viewport',
  );
  await checkpoint('phone-model-settings');
  await settingsSection('General');
  await page.getByRole('checkbox', { name: 'Show advanced features', exact: true }).click();
  assert(
    await page
      .getByRole('checkbox', { name: 'Show advanced features', exact: true, checked: true })
      .isEnabled(),
  );
  await (await navigation()).getByRole('button', { name: 'Scripts', exact: true }).click();
  await page.getByRole('heading', { name: 'Scripts', exact: true }).waitFor();
  await checkpoint('phone-scripts');
  await (await navigation()).getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsSection('Backup and restore');
  await page.getByRole('button', { name: 'Back up content…', exact: true }).click();
  const backupDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Choose where to save…', exact: true }).click();
  const download = await backupDownload;
  const archive = await readFile(await download.path());
  assert.equal(
    archive.subarray(0, 4).toString('hex'),
    '504b0304',
    'Export must contain real ZIP bytes',
  );
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await openProject();
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.getByText('brief.md', { exact: true }).click();
  await page.locator('[contenteditable="true"]').fill('A newer draft after the backup.');
  await page.getByText('Saved', { exact: true }).waitFor();
  await (await navigation()).getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsSection('Backup and restore');
  await page.getByRole('button', { name: 'Restore from a backup…', exact: true }).click();
  await page.getByLabel('Backup file', { exact: true }).setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/zip',
    buffer: archive,
  });
  await page.getByText(/item\(s\) already exist here/).waitFor();
  const restoreButton = page.getByRole('button', { name: /^Restore \d+ item\(s\)$/ });
  assert.equal(
    await restoreButton.isDisabled(),
    true,
    'Conflicting content requires explicit replacement selection',
  );
  for (const checkbox of await page
    .getByRole('checkbox', { name: 'replace the one already here', exact: true })
    .all())
    await checkbox.check();
  await page.getByRole('button', { name: 'Review replacements' }).click();
  const reviewText = page.getByText(/Confirm replacement of/);
  await reviewText.waitFor();
  await page.waitForFunction(
    (el) => {
      const box = el.getBoundingClientRect();
      return (
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      );
    },
    await reviewText.elementHandle(),
  );
  await checkpoint('phone-backup-review');
  booted = false;
  await Promise.all([page.waitForEvent('load'), restoreButton.click()]);
  await openProject();
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  await page.getByText('brief.md', { exact: true }).click();
  await page
    .locator('[contenteditable="true"]')
    .getByText('A quiet morning by the river.', { exact: true })
    .waitFor();
  await openProjectSection('tasks');
  await page.getByRole('button', { name: /Review the field notes/ }).click();
  await page.getByRole('heading', { name: 'Review the field notes', exact: true }).waitFor();
  await page
    .locator('.task-notes-feed')
    .getByText('Use the saved field guide.', { exact: true })
    .waitFor();
  await checkpoint('phone-restored-project');
  await page.setViewportSize({ width: 1024, height: 768 });
  // Below 1200px the desktop rail folds to icons until the person opens it.
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await openProject();
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await page.locator('[contenteditable="true"]').getByText('Review', { exact: false }).waitFor();
  await checkpoint('tablet-project');
  const previewUrl = new URL(url);
  previewUrl.searchParams.set('layout', 'mobile');
  booted = false;
  await page.goto(previewUrl.href);
  await (await navigation()).getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsSection('Backup and restore');
  await page.getByRole('button', { name: 'Back up content…', exact: true }).click();
  await page.locator('.gz-backup-dialog .storage-list li').first().waitFor();
  const frame = await page.locator('.app-mobile-preview').boundingBox();
  const previewDialog = await page.getByRole('alertdialog').boundingBox();
  assert(
    frame &&
      previewDialog &&
      previewDialog.x >= frame.x &&
      previewDialog.x + previewDialog.width <= frame.x + frame.width + 1,
    'Desktop mobile preview dialogs must fit the same narrow app frame',
  );
  await checkpoint('desktop-mobile-preview-backup');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  booted = false;
  await page.goto(url);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await navigation();
  for (const name of ['Projects', 'Documents']) {
    const rect = await page
      .locator('.app-sidebar-group-label:visible')
      .filter({ hasText: new RegExp(`^${name}$`) })
      .first()
      .boundingBox();
    assert(rect && rect.height < 50, `Navigation label must fit on one line: ${name}`);
  }
  await checkpoint('phone-large-text-navigation');
  await openProject();
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  const largeTextDraft = page.locator('.chat-composer [contenteditable="true"]');
  // The saved draft loads after the tab opens and remounts the editor; a node
  // caught before that detaches mid-scroll.
  await largeTextDraft.getByText('Review', { exact: false }).waitFor();
  const compactComposer = page.locator('.project-chat .chat-composer:visible');
  const reason = compactComposer.locator('.chat-composer-held-text');
  await reason.scrollIntoViewIfNeeded();
  assert(await reason.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await checkpoint('phone-large-text-explanation');
  await largeTextDraft.focus();
  // Reachable means a scroll brings the draft into view once layout settles.
  // Settled, it ends 17 px above the edge; a single sample taken mid-relayout
  // after the resize and the font change has caught it past the edge in CI.
  let draftBounds;
  for (let attempt = 0; attempt < 20; attempt++) {
    await largeTextDraft.scrollIntoViewIfNeeded();
    draftBounds = await largeTextDraft.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom, innerHeight };
    });
    // Scrolling lands on whole pixels; a fractional box can end just past the edge.
    if (draftBounds.top >= 0 && draftBounds.bottom <= draftBounds.innerHeight + 1) break;
    await page.waitForTimeout(250);
  }
  assert(
    draftBounds.top >= 0 && draftBounds.bottom <= draftBounds.innerHeight + 1,
    `The draft must remain reachable at 200% text size: ${JSON.stringify(draftBounds)}`,
  );
  const nextAction = compactComposer.getByRole('button', { name: 'Set up AI', exact: true });
  const fits = (el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1;
  };
  assert(await nextAction.evaluate(fits), 'The setup action must stay visible at large text');
  await checkpoint('phone-large-text-project');
  await page.setViewportSize({ width: 320, height: 350 });
  await page.waitForFunction(() => document.documentElement.dataset.keyboard === 'open');
  await page.waitForFunction(fits, await nextAction.elementHandle());
  await page.waitForFunction(() => {
    const body = document.activeElement?.closest('.chat-composer-body');
    if (!body) return false;
    const visible = body.getBoundingClientRect();
    const selection = window.getSelection();
    if (!selection?.rangeCount || !document.activeElement.contains(selection.focusNode))
      return false;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    const caret = range.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.max(1, caret.left), caret.top + caret.height / 2);
    return (
      caret.height > 0 &&
      document.activeElement.contains(hit) &&
      caret.top >= visible.top - 1 &&
      caret.bottom <= visible.bottom + 1
    );
  });
  await checkpoint('phone-keyboard-large-text');
  await nextAction.click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('region', { name: 'On-device models' }).waitFor();
  await openProject();
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await largeTextDraft.getByText('Review', { exact: false }).waitFor();
  await (await navigation()).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 640 });
    for (const size of [100, 150, 200]) {
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = `${value}%`;
      }, size);
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const picker = page.locator('.settings-nav-picker-trigger:visible');
      await picker.waitFor();
      const rect = await picker.boundingBox();
      assert(
        rect &&
          rect.width >= 120 &&
          rect.height >= 44 &&
          rect.height < 130 &&
          rect.x >= 0 &&
          rect.x + rect.width <= width + 1,
        `Readable settings picker at ${width} / ${size}`,
      );
      const control = page.getByRole('combobox', { name: 'Model', exact: true });
      await control.waitFor();
      const pos = await control.boundingBox();
      if (width === 320 && size === 200) await checkpoint('phone-large-text-settings');
      assert(
        pos && pos.y + pos.height <= 640,
        `First setup action must fit at ${width} / ${size} ${JSON.stringify(pos)}`,
      );
    }
  }
  await page.setViewportSize({ width: 320, height: 640 });
  assert.deepEqual(
    externalRequests,
    [],
    'Offline product workflow must not need an external service',
  );
  console.log(
    'Shared mobile UI: project, gezel, crew, workspace, artifact, document, draft persistence, lexical search, tasks, scripts, ZIP export/review/restore, phone/tablet layout and host capability checks passed.',
  );
} catch (error) {
  if (page) console.error(await page.locator('body').ariaSnapshot());
  throw error;
} finally {
  await browser.close();
}
