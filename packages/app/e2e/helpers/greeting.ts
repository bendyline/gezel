import { type Locator, type Page, expect } from '@playwright/test';

/** Named for the time of day the test happens to run. */
export const GREETING_TAB = /^Good (morning|afternoon|evening)$/;

/** Home's tab row. The start screen draws the same one under the same name. */
const homeTabs = (page: Page) => page.getByRole('tablist', { name: 'Home', exact: true });

/** Open Home's greeting tab. */
export async function openGreetingTab(page: Page): Promise<void> {
  const tab = homeTabs(page).getByRole('tab', { name: GREETING_TAB });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/**
 * Open Home's conversation with the Meester. Home opens on the greeting, except
 * for someone who has not used Gezel yet.
 */
export async function openChatTab(page: Page): Promise<Locator> {
  const tab = homeTabs(page).getByRole('tab', { name: /^Chat\b/ });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const conversation = page.getByTestId('home-tabs').getByRole('tabpanel', { name: /^Chat\b/ });
  await expect(conversation).toBeVisible();
  return conversation;
}
