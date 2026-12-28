/**
 * Home — its tabs: the greeting first (frozen clock), then the Meester's
 * conversation.
 */
import { openChatTab } from '../e2e/helpers/greeting.js';
import { expect, test } from './fixtures/test.js';
import { setTheme } from './helpers/determinism.js';
import { gotoHome } from './helpers/nav.js';
import { shot } from './helpers/shot.js';

test.use({ daemonGroup: 'home' });

test.describe('home / workshop', () => {
  test('workshop and greeting', async ({ page }) => {
    await gotoHome(page);

    // The frozen clock pins the greeting to the afternoon. The conversation is
    // named for the Meester where there is room.
    const tabs = page.getByTestId('home-tabs').getByRole('tab');
    await expect(tabs.first()).toHaveText('Good afternoon');
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.nth(1)).toHaveText('Chat with Ada Lovelace');
    await expect(page.getByTestId('meester-chat')).toBeHidden();

    await shot(page, 'workshop', {
      area: 'home',
      description: 'Home, open on the greeting',
    });

    await setTheme(page, 'dark');
    await shot(page, 'workshop', {
      area: 'home',
      theme: 'dark',
      description: 'Home, dark theme',
    });
    await setTheme(page, 'light');

    await expect(page.getByRole('tabpanel', { name: 'Good afternoon' })).toContainText(
      'Good afternoon.',
    );
    await shot(page, 'greeting', {
      area: 'home',
      clip: page.locator('.home-workshop-panel'),
      selector: '.home-workshop-panel',
      description: 'Greeting tab — time-of-day headline (frozen to "Good afternoon")',
    });

    await openChatTab(page);
    await expect(page.getByTestId('meester-chat')).toBeVisible();
    await shot(page, 'meester-chat', {
      area: 'home',
      clip: page.getByTestId('meester-chat'),
      selector: '[data-testid=meester-chat]',
      description: 'Meester conversation column with the seeded exchange',
    });
  });
});
