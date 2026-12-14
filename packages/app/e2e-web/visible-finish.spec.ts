import { readFile } from 'node:fs/promises';
import { GezelClient } from '@bendyline/gezel-client';
import { expect, test } from './fixtures/test.js';
import { gotoHome, openProject, openTask } from './helpers/nav.js';

test.use({ daemonGroup: 'visible-finish' });

test('reopens and exports a saved task result from Home at desktop and phone widths', async ({
  page,
  daemon,
  context,
}, info) => {
  const api = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
  const project = await api.createProject({ name: 'Friday science review' });
  const title = 'Field trip packing list';
  const shared = 'The shared packing list';
  await api.writeDocument('packing-list.md', shared);
  const task = await api.createTask(project.id, {
    title,
    description: 'Prepare a packing list for the class field trip.',
    assignee: { kind: 'user' },
    steps: [{ name: 'Review the list', terminal: true }],
  });
  const markdown =
    '# Field trip packing list\n\n- Water bottle\n- Science notebook\n- Packed lunch\n';
  await gotoHome(page);
  await openTask(page, task.ref);
  const card = page.getByTestId('task-detail').getByTestId('deliverable-card');
  await expect(card).toHaveCount(0);
  await api.writeProjectArtifact(project.id, `tasks/${task.num}/packing-list.md`, markdown);
  await expect(card).toContainText(title, { timeout: 15000 });
  await expect(card.getByText('Saved in Friday science review')).toBeVisible();
  await api.setTaskStatus(project.id, task.num, 'complete');
  await expect(card).toHaveClass(/deliverable-card--final/);
  await page.screenshot({ path: info.outputPath('task-result.png') });
  await page.getByTestId('sidebar-meester').click();
  await page.getByRole('tab', { name: 'Recent work' }).click();
  const result = page.locator('.home-recent-work .deliverable-card').filter({ hasText: title });
  await expect(result).toContainText('Saved in Friday science review');
  await page.screenshot({ path: info.outputPath('home-recent-work.png') });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: daemon.baseURL });
  await result.getByRole('button', { name: 'Copy list' }).click();
  // The Windows clipboard hands plain text back with CRLF line endings.
  await expect
    .poll(async () =>
      (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'),
    )
    .toBe(markdown);
  const download = page.waitForEvent('download');
  await result.getByRole('button', { name: 'Export PDF' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/Field trip packing list\.pdf/i);
  expect((await readFile((await file.path())!)).subarray(0, 5).toString()).toBe('%PDF-');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(result.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  expect(await result.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('phone-recent-work.png') });
  await result.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page
    .locator('.squisq-wysiwyg-editor:visible')
    .filter({ hasText: 'Science notebook' });
  await expect(editor).toBeVisible();
  await editor.getByText('Science notebook', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Remember the field guide.');
  await expect
    .poll(
      async () =>
        (await api.readProjectArtifact(project.id, `tasks/${task.num}/packing-list.md`)).content,
    )
    .toContain('Remember the field guide.');
  expect((await api.readDocument('packing-list.md')).content).toBe(shared);
});

test('the deck form reports the saved count and opens practice; quote exports keep the prior price', async ({
  page,
  daemon,
}, info) => {
  test.skip(
    !process.env.GEZEL_GILDE_DATA_DIR,
    'Requires the catalog checkout with the two new page versions.',
  );
  test.setTimeout(120000);
  const api = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
  const deck = await api.createProject({ name: 'Friday science deck' });
  await api.applyProjectType(deck.id, {
    typeId: 'flashcards',
    version: '1.3.1',
    params: { subject: 'Weather' },
  });
  await gotoHome(page);
  await openProject(page, deck.id);
  await page.keyboard.press('F5');
  const frame = page.frameLocator('.project-output-iframe iframe:visible');
  await frame.getByRole('tab', { name: 'Cards', exact: true }).click();
  await frame
    .locator('#forge-notes')
    .fill('Clouds contain droplets of water. Wind moves the clouds.');
  await frame.locator('#forge-go').click();
  await expect(frame.locator('#forge-status')).toContainText('Waiting for cards');
  const added = await api.runProjectScript(deck.id, {
    name: 'deck-store',
    input: { action: 'add_cards', cards: [{ front: 'What moves clouds?', back: 'Wind.' }] },
  });
  expect(added.error).toBeUndefined();
  const receipt = (added.output as { summary: string }).summary;
  await expect(frame.locator('#forge-status')).toHaveText(receipt, { timeout: 15000 });
  await page.screenshot({ path: info.outputPath('deck-saved.png') });
  await frame.locator('#forge-practice').click();
  await expect(frame.locator('#stage')).toContainText('What moves clouds?');
  const job = await api.createProject({ name: 'Café estimates' });
  await api.applyProjectType(job.id, { typeId: 'quotes-and-bids', version: '1.1.1' });
  const run = async (input: Record<string, unknown>) => {
    const r = await api.runProjectScript(job.id, { name: 'quote-store', input });
    expect(r.error).toBeUndefined();
  };
  await run({ action: 'add', title: 'Café lighting', client: 'Harbor Café' });
  await run({
    action: 'add_line',
    id: 'q-1',
    description: 'Fixtures',
    kind: 'materials',
    qty: 2,
    rate: 50,
  });
  await openProject(page, job.id);
  await frame.getByRole('tab', { name: 'Quotes', exact: true }).click();
  await frame.getByRole('button', { name: 'Export quote copy' }).click();
  await expect(frame.locator('#b-meta')).toContainText('Last exported');
  const saved = async () =>
    JSON.parse((await api.readProjectWorkspaceFile(job.id, 'quotes.json')).content).records[0];
  const first = await saved();
  expect(first.status).toBe('draft');
  expect(
    (await api.readProjectWorkspaceFile(job.id, first.fields.exports[0].path)).content,
  ).toContain('$100.00');
  await run({
    action: 'add_line',
    id: 'q-1',
    description: 'Labor',
    kind: 'labor',
    qty: 1,
    rate: 75,
  });
  await run({ action: 'export_copy', id: 'q-1' });
  const next = await saved();
  expect(next.fields.exports[1].path).not.toBe(first.fields.exports[0].path);
  expect(
    (await api.readProjectWorkspaceFile(job.id, next.fields.exports[1].path)).content,
  ).toContain('$175.00');
  expect(
    (await api.readProjectWorkspaceFile(job.id, first.fields.exports[0].path)).content,
  ).not.toContain('$175.00');
  await run({ action: 'send', id: 'q-1' });
  await expect(frame.locator('#b-meta')).toContainText('sent');
  await frame.locator('#b-keys summary').click();
  await expect(frame.locator('#b-keys details button')).toHaveCount(2);
  await expect(frame.locator('#b-keys details button').first()).toContainText(
    'Version 2 · $175.00',
  );
  await page.screenshot({ path: info.outputPath('quote-versions.png') });
  await page.getByTestId('sidebar-meester').click();
  await page.getByRole('tab', { name: 'Recent work' }).click();
  await expect(page.locator('.home-recent-work')).toContainText('Café lighting · exported copy');
  await expect(page.locator('.home-recent-work')).toContainText('Weather flashcards');
  const older = page
    .locator('.home-recent-work .deliverable-card')
    .filter({ hasText: 'Café lighting · exported copy 1' });
  const opened = page.waitForResponse(
    (r) => {
      const url = new URL(r.url());
      return (
        url.pathname.endsWith(`/${job.id}/workspace/read`) &&
        url.searchParams.get('path') === first.fields.exports[0].path
      );
    },
    { timeout: 15000 },
  );
  await older.getByRole('button', { name: 'Open', exact: true }).click();
  expect((await opened).ok()).toBe(true);
  const reopened = page.locator('.squisq-wysiwyg-editor:visible');
  await expect(reopened).toContainText('$100.00');
  await expect(reopened).not.toContainText('$175.00');
});
