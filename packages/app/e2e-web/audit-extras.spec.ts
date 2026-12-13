/**
 * Gallery frames for the surfaces the original tour skipped: the remaining
 * project IDE tabs (the Views tab's Overview and Village, Tools) and the
 * bundled Handboek catalog.
 */
import { expect, test } from './fixtures/test.js';
import { settle } from './helpers/determinism.js';
import { expectHandboekArticle, openFirstHandboekArticle } from './helpers/handboek.js';
import { gotoHome, openArea, openProject, showMoreProjectSections } from './helpers/nav.js';
import { shot } from './helpers/shot.js';

const EXTRA_TABS = [
  // The Views tab opens on the Overview until another view is chosen.
  { value: 'map', name: 'ide-overview', desc: 'Project IDE — Overview, the first of the Views' },
  { value: 'packages', name: 'ide-tools', desc: 'Project IDE — Tools tab' },
];

test.describe('audit extras', () => {
  test('remaining project tabs', async ({ page, world }) => {
    test.skip(!world, 'requires the seeded world');
    await gotoHome(page);
    await openProject(page, world!.projectId);
    await expect(page.getByTestId('project-tab-chat')).toBeVisible({ timeout: 15_000 });
    // Tools waits behind the More key.
    await showMoreProjectSections(page);

    for (const t of EXTRA_TABS) {
      const trigger = page.getByTestId(`project-tab-${t.value}`);
      if (!(await trigger.isVisible().catch(() => false))) continue;
      await trigger.click();
      await settle(page);
      await shot(page, t.name, { area: 'projects', description: t.desc });
    }

    // The Village is chosen from the Views tab's menu: a click on the current
    // tab opens it.
    const views = page.getByTestId('project-tab-map');
    if (await views.isVisible().catch(() => false)) {
      if ((await views.getAttribute('aria-selected')) !== 'true') await views.click();
      await views.click();
      const village = page.getByRole('menuitemradio', { name: /^Village/ });
      if (await village.isVisible().catch(() => false)) {
        await village.click();
        await settle(page);
        // The village map renders async; give it a beat before framing.
        await page.waitForTimeout(2000);
        await shot(page, 'ide-village', {
          area: 'projects',
          description: 'Project IDE — Village map of the workspace',
        });
      }
    }
  });

  test('handboek home', async ({ page }) => {
    await gotoHome(page);
    await openArea(page, 'knowledge');
    await openFirstHandboekArticle(page);
    await expectHandboekArticle(page);
    await shot(page, 'home', { area: 'handboek', description: 'Handboek — in-app manual home' });
  });
});
