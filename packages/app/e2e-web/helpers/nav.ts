/** Shared navigation helpers for the browser UX specs. */
import { type Page, expect } from '@playwright/test';
import { openChatTab } from '../../e2e/helpers/greeting.js';
import { settle } from './determinism.js';

/** Navigate to the Home workshop and wait for it to mount. */
export async function gotoHome(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('home-workshop')).toBeVisible({ timeout: 30_000 });
  await settle(page);
}

/** Go to Home and open the Meester's conversation. */
export async function gotoMeesterChat(page: Page): Promise<void> {
  await gotoHome(page);
  const conversation = await openChatTab(page);
  await expect(
    conversation.locator('[data-testid="chat-composer"] [contenteditable="true"]'),
  ).toBeVisible();
}

/** The rail's Workshop group holds these links and starts closed. */
const WORKSHOP_AREAS = new Set(['tasks', 'craftbooks', 'scripts', 'history']);

/**
 * Click a sidebar area link (tasks | craftbooks | scripts | history |
 * knowledge | settings), opening the Workshop group first when the link is
 * one of its children and is not showing.
 */
export async function openArea(page: Page, area: string): Promise<void> {
  const link = page.getByTestId(`sidebar-area-${area}`);
  if (WORKSHOP_AREAS.has(area) && !(await link.isVisible())) await expandGroup(page, 'workshop');
  await link.click();
  await settle(page);
}

/**
 * Expand a sidebar group (projects | gezels | documents | workshop) if
 * collapsed. Only Workshop's title reports and toggles its state; the other
 * titles open their area.
 */
export async function expandGroup(page: Page, id: string): Promise<void> {
  const toggle = page.getByTestId(`sidebar-group-${id}`);
  await toggle.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click();
    await settle(page);
  }
}

/** Open any tab via the app's unified navigation event (RecentTabInput shape). */
export async function openTab(page: Page, detail: Record<string, unknown>): Promise<void> {
  await page.evaluate((d) => {
    window.dispatchEvent(new CustomEvent('gezel:open-tab', { detail: d }));
  }, detail);
  await settle(page);
}

/** Open a top-level area view (projects | gezels | documents | tasks | craftbooks | scripts | history | settings). */
export async function openAreaView(page: Page, area: string): Promise<void> {
  await openTab(page, { kind: 'area', area });
}

export async function openProject(page: Page, projectId: string): Promise<void> {
  await openTab(page, { kind: 'project', id: projectId });
}

/**
 * Open an open project's section by its tab value. Sections the tab row has
 * no room for wait in its "…" menu; `workspace` and `artifacts` are the two
 * top folders of the Files tab's one tree, so either opens Files.
 */
export async function openProjectSection(page: Page, value: string): Promise<void> {
  await expect(page.getByTestId('project-tab-chat')).toBeVisible({ timeout: 15_000 });
  if (value === 'workspace' || value === 'artifacts') {
    await page.getByTestId('project-tab-files').click();
    await expect(
      page
        .locator('.file-tree')
        .getByRole('button', {
          name: value === 'artifacts' ? 'Artifacts' : 'Workspace',
          exact: true,
        })
        .first(),
    ).toBeVisible();
    return;
  }
  await revealProjectSection(page, value);
  await page.getByTestId(`project-tab-${value}`).click();
}

/**
 * Makes a project section clickable: its tab, or its entry in the tab row's
 * "…" menu when the row has no room for it (both carry the same test id).
 * False when the project does not show that section at all.
 */
export async function revealProjectSection(page: Page, value: string): Promise<boolean> {
  const target = page.getByTestId(`project-tab-${value}`);
  if (await target.isVisible()) return true;
  const more = page
    .locator('.project-section-tabs')
    .filter({ visible: true })
    .getByRole('button', { name: 'More sections', exact: true });
  if (!(await more.isVisible())) return false;
  await more.click();
  if (await target.isVisible()) return true;
  await page.keyboard.press('Escape');
  return false;
}

export async function openGezel(page: Page, gezelId: string): Promise<void> {
  await openTab(page, { kind: 'gezel', id: gezelId });
}

export async function openTask(page: Page, taskRef: string): Promise<void> {
  await openTab(page, { kind: 'task', ref: taskRef });
}
