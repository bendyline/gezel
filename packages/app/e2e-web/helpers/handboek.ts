import { type Page, expect } from '@playwright/test';

/**
 * Knowledge opens on a catalog's overview, not inside an article, so a spec
 * about the Handboek's articles opens the first one (the welcome) itself.
 */
export async function openFirstHandboekArticle(page: Page): Promise<void> {
  const view = page.getByTestId('knowledge-view');
  await expect(view.locator('.knowledge-catalog-name')).toHaveText('Gezel Help');
  // A phone shows the topics first, and the documents only once one is chosen.
  await view.getByRole('button', { name: 'All documents' }).click();
  await view.locator('.gk-viewer-row').first().click();
}

/** The bundled catalog, selected article, parsed prose, and inline assets are ready. */
export async function expectHandboekArticle(
  page: Page,
  article?: { title: string },
): Promise<void> {
  const view = page.getByTestId('knowledge-view');
  await expect(view).toBeVisible();
  await expect(view.locator('.knowledge-catalog-name')).toHaveText('Gezel Help');
  await expect(view.getByRole('region', { name: 'Article' })).toHaveAttribute('aria-busy', 'false');
  const heading = view.locator('.gk-viewer-title');
  await expect(heading).toBeVisible();
  if (article) await expect(heading).toHaveText(article.title);
  const doc = view.locator('.gk-viewer-body');
  await expect(doc).toBeVisible();
  await expect(doc).toContainText(/\S/);
  await expect(view.locator('.error, [role="alert"]')).toHaveCount(0);
  await expect
    .poll(
      () =>
        doc
          .locator('img')
          .evaluateAll((images) =>
            images.every(
              (img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0,
            ),
          ),
      { message: 'Handboek inline images must load before capture' },
    )
    .toBe(true);
}
