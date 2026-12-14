/**
 * Starting a task from the New task dialog. Starting needs task work allowed,
 * which this spec turns on; its own daemon keeps that from the gallery world,
 * which stays chat-only.
 */
import { GezelClient } from '@bendyline/gezel-client';
import { expect, test } from './fixtures/test.js';
import { gotoHome, openAreaView } from './helpers/nav.js';
import { shot } from './helpers/shot.js';

test.use({ daemonGroup: 'task-start' });

test('new-task dialog: craftbook gallery → create and start', async ({ page, world, daemon }) => {
  test.skip(!world, 'requires the seeded world');
  const client = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
  await client.updateConfig({ aiEngagementMode: 'scheduled' });
  await gotoHome(page);

  await openAreaView(page, 'tasks');
  await expect(page.getByTestId('tasks-view')).toBeVisible();
  await page.getByRole('button', { name: '+ New task' }).click();

  // The gallery dialog: general card + the real bundled craftbook catalog.
  const dialog = page.locator('.gz-ntd');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'General task' })).toBeVisible();
  await shot(page, 'new-dialog', {
    area: 'tasks',
    description: 'New Task dialog — craftbook gallery with rail, cards, and properties pane',
  });

  // Whether or not a recommended shelf resolved for the fixture project,
  // the full catalog is one rail click away.
  await dialog.getByRole('button', { name: /All plans/ }).click();
  // Use a setup-free catalog book for the create-and-fire path. Books such
  // as Accessibility Audit deliberately disable creation until their
  // required toolsets are installed; that setup gate has separate coverage.
  const bookCard = dialog.getByRole('radio', { name: 'A/B Ad Copy Variations' });
  await expect(bookCard).toBeVisible();

  // Selecting a craftbook fills the pane: recipe steps + suggested title.
  await bookCard.click();
  await expect(dialog.getByText('More options')).toBeVisible();
  await expect(dialog.locator('.gz-npd-hero-name')).toHaveText('A/B Ad Copy Variations');
  await shot(page, 'new-dialog-craftbook', {
    area: 'tasks',
    description: 'New Task dialog — a selected craftbook previewing its recipe steps',
  });

  await dialog.getByRole('button', { name: 'Start now' }).click();
  await expect(dialog).not.toBeVisible();

  // One-time catalog craftbooks start immediately and land active.
  const detail = page.getByTestId('task-detail');
  await expect(detail).toBeVisible();
  await expect(detail.locator('.task-detail-status-badge')).toHaveClass(/status-active/);
});
