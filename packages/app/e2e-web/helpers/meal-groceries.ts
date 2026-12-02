import { type FrameLocator, type Page, expect } from '@playwright/test';

/** The same shopping trip must work in the installed app and the exported demo. */
export async function exerciseMealGroceries(root: Page | FrameLocator): Promise<void> {
  await root.getByRole('tab', { name: 'Home' }).click();
  const dialog = root.locator('gezel-action-form dialog[open]');
  const groceries = root.locator('#groceries .item');
  const changeDinner = async (day: string, meal: string, ingredients: string) => {
    await root.getByRole('button', { name: new RegExp(`${day}’s dinner`) }).click();
    await dialog.getByLabel('Meal', { exact: true }).fill(meal);
    await dialog.getByLabel(/Ingredients/).fill(ingredients);
    await dialog.getByRole('button', { name: 'Save meal' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(root.locator('#week')).toContainText(meal);
  };
  await changeDinner('Monday', 'Saffron rice', 'Saffron, Wild rice');
  await changeDinner('Tuesday', 'Saffron stew', 'saffron, Caraway');
  await expect(groceries.filter({ hasText: /^saffron$/i })).toHaveCount(1);
  await expect(groceries.filter({ hasText: /^Wild rice$/ })).toHaveCount(1);
  await changeDinner('Monday', 'Roasted squash', 'Kabocha');
  await expect(groceries.filter({ hasText: /^Wild rice$/ })).toHaveCount(0);
  await expect(groceries.filter({ hasText: /^saffron$/i })).toHaveCount(1);
  await root.getByRole('button', { name: 'Mark Kabocha stocked' }).click();
  await expect(dialog.getByLabel('Item', { exact: true })).toHaveValue('Kabocha');
  await dialog.getByRole('button', { name: 'Add item' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(groceries.filter({ hasText: /^Kabocha$/ })).toHaveCount(0);
  await expect(groceries.filter({ hasText: /^Caraway$/ })).toHaveCount(1);
  await root.getByRole('tab', { name: 'Pantry' }).click();
  await expect(root.locator('#pantry li').filter({ hasText: 'Kabocha' })).toContainText(/stocked/i);
  await root.getByRole('tab', { name: 'Home' }).click();
}
