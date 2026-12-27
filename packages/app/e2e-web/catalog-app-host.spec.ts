import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareSemver } from '@bendyline/gezel';
import { GezelClient } from '@bendyline/gezel-client';
import { expect, test } from './fixtures/test.js';
import { exerciseAppActions } from './helpers/app-actions.js';
import { catalogPages } from './helpers/catalog-apps.js';
import { exerciseMealGroceries } from './helpers/meal-groceries.js';
import { gotoHome, openProject } from './helpers/nav.js';

test.use({ daemonGroup: 'catalog-app-host' });

for (const app of catalogPages()) {
  test(`${app.id}: adopts, embeds chat, persists page actions and preserves seeds on update`, async ({
    page,
    daemon,
  }, info) => {
    test.setTimeout(150_000);
    const api = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
    const manifest = JSON.parse(await readFile(join(app.dir, 'manifest.json'), 'utf8'));
    const project = await api.createProject({ name: `App audit ${app.id}` });
    await api.applyProjectType(project.id, { typeId: app.id, version: manifest.version });
    if (app.id === 'image-feed' || app.id === 'social-feed') {
      await api.writeProjectWorkspaceFile(project.id, {
        path: 'posts/workshop-note/post.md',
        content:
          '---\ntitle: A note from the workshop\nstatus: idea\nplatforms: [bluesky]\ncreated: 2026-11-01\n---\n\nA real post to review with the crew.\n',
      });
      await api.writeProjectWorkspaceFile(project.id, {
        path: 'posts/index.json',
        content: JSON.stringify({
          posts: [
            {
              id: 'workshop-note',
              title: 'A note from the workshop',
              status: 'idea',
              platforms: ['bluesky'],
              created: '2026-11-01',
            },
          ],
        }),
      });
    }
    await gotoHome(page);
    await openProject(page, project.id);
    const frame = page.frameLocator('.project-output-iframe iframe');
    await expect(frame.locator('gezel-app-layout')).toHaveCount(1);
    await page.keyboard.press('F5');
    if (app.id !== 'media-library') {
      const chat = page.locator('.page-chat-slot');
      await expect(chat).toBeVisible();
      const editor = chat.locator('.squisq-wysiwyg-editor');
      await expect(editor).toBeVisible();
      await editor.fill('A draft to keep while working.');
      await frame.getByRole('button', { name: 'Hide conversation' }).click();
      await expect(chat).toBeHidden();
      await frame.getByRole('button', { name: 'Show conversation' }).click();
      await expect(editor).toHaveText('A draft to keep while working.');
      await page.getByRole('button', { name: 'Restore output pane', exact: true }).click();
      await expect(chat).toBeHidden();
      await page.keyboard.press('F5');
      await expect(editor).toHaveText('A draft to keep while working.');
      if (app.id === 'language-trainer') {
        await editor.fill('Let’s practice ordering coffee.');
        await editor.press('Enter');
        await expect(chat).toContainText('Mock reply:', { timeout: 30_000 });
        const detail = await api.getProject(project.id);
        const sessions = await api.listChatSessions({ projectId: project.id });
        expect(
          sessions.sessions.every((session) => session.gezelId === detail.voormanGezelId),
        ).toBe(true);
      }
    }
    if (app.id === 'social-participation') {
      const crew = (await api.getProject(project.id)).voormanGezelId;
      expect(crew).toBeTruthy();
      const dialog = frame.getByRole('dialog');
      const key = (name: string) => frame.getByRole('button', { name, exact: true });
      await key('Set up profile').click();
      await dialog.getByLabel('What do you want to contribute?').fill('Share field experience');
      await dialog.getByLabel('Topics or phrases', { exact: false }).fill('Maps');
      await dialog.getByLabel('What have you tried yourself?').fill('Reading a canal plan');
      await key('Save profile').click();
      await expect(frame.locator('#summary')).toHaveText('Share field experience');
      await key('Add a discussion').click();
      await dialog.getByLabel('Discussion title').fill('A lost canal');
      await dialog.getByLabel('Original HTTPS link').fill('https://example.org/canal');
      await dialog.getByLabel('Why does it matter?').fill('Local history');
      await dialog.getByLabel('What could you add?').fill('Explain a bend on a map');
      await key('Add discussion').click();
      await key('Save').click();
      await key('Save changes').click();
      await frame.getByRole('tab', { name: 'Opportunities' }).click();
      await key('Mark contributed').click();
      await dialog.getByRole('checkbox').check();
      await dialog.getByLabel('Your note or contribution').fill('Shared a map reference');
      await key('Confirm contribution').click();
      await frame.getByRole('tab', { name: 'People' }).click();
      await key('Add a person').click();
      await dialog.getByLabel('Name', { exact: true }).fill('Sam');
      await key('Save person').click();
      await expect(frame.locator('#people')).toContainText('Sam');
      await frame.getByRole('tab', { name: 'Sources' }).click();
      await frame.locator('gezel-file-adder input').setInputFiles({
        name: 'Connections.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'First Name,Last Name,URL,Connected On\nJo,West,https://www.linkedin.com/in/fixture,1 Jan 2026',
        ),
      });
      await dialog.getByRole('checkbox').check();
      await key('Import selected').click();
      await expect(frame.locator('#sources')).toContainText('1 added');
      await api.applyProjectType(project.id, {
        typeId: app.id,
        version: manifest.version,
        seedPolicy: 'preserve',
      });
      expect((await api.getProject(project.id)).voormanGezelId).toBe(crew);
      await page.reload();
      await expect(frame.locator('#summary')).toHaveText('Share field experience');
      await frame.getByRole('tab', { name: 'Activity' }).click();
      await expect(frame.locator('#activity')).toContainText('Shared a map reference');
      await frame.getByRole('tab', { name: 'Sources' }).click();
      await expect(frame.locator('#sources')).toContainText('1 added');
      await api.updateProject(project.id, { managedWorkspaceWritePolicy: 'deny' });
      await frame.getByRole('tab', { name: 'Home' }).click();
      await key('Edit profile').click();
      await dialog.getByLabel('What do you want to contribute?').fill('Keep this draft');
      await key('Save profile').click();
      await expect(dialog.getByRole('alert')).toContainText('Could not save');
      await expect(dialog.getByLabel('What do you want to contribute?')).toHaveValue(
        'Keep this draft',
      );
      await key('Cancel').click();
    }
    const { saved, unsaved } = await exerciseAppActions(
      frame,
      ({ type, name }) =>
        type === 'number'
          ? '7'
          : type === 'date'
            ? '2026-11-20'
            : type === 'url'
              ? 'https://example.com/job'
              : name === 'colors'
                ? '#27352D, #557A5B, #FAF7F2'
                : name === 'donor'
                  ? 'Mara'
                  : name === 'date'
                    ? 'Day 1'
                    : 'A useful test note',
      {
        // A fresh project starts empty, and pickers leave out finished records. Choosing each
        // list's first real option keeps records in an early state that later forms can still pick.
        preferOption: ({ name }, values) =>
          name === 'stage'
            ? app.id === 'job-hunt'
              ? 'screening'
              : 'drafting'
            : values.find((value) => value),
        timeout: 20_000,
        allowEmptyChoices: true,
      },
    );
    for (const title of unsaved)
      info.annotations.push({ type: 'unsaved', description: `${title}: nothing to choose yet` });
    if (app.id === 'meal-planner' && compareSemver(manifest.version, '1.2.0') >= 0) {
      await exerciseMealGroceries(frame);
      await page.reload();
      await expect(frame.locator('#week')).toContainText('Roasted squash');
      await expect(frame.locator('#groceries')).toContainText('Caraway');
      await expect(frame.locator('#groceries')).not.toContainText('Kabocha');
    }
    if (saved) {
      // Real state must survive both a reread and reapplication of the app definition.
      const paths: string[] = manifest.workspaceSeed ?? [];
      const before = await Promise.all(
        paths.map((path) => api.readProjectWorkspaceFile(project.id, path)),
      );
      await api.applyProjectType(project.id, {
        typeId: app.id,
        version: manifest.version,
        seedPolicy: 'preserve',
      });
      const after = await Promise.all(
        paths.map((path) => api.readProjectWorkspaceFile(project.id, path)),
      );
      expect(after.map((file) => file.content)).toEqual(before.map((file) => file.content));
      await expect(
        api.invokeProjectPageTool(project.id, { tool: 'not_a_declared_page_action', input: {} }),
      ).rejects.toThrow();
    }
    if (app.id === 'image-feed' || app.id === 'social-feed') {
      // An idea is not on Image Feed's Home, which shows what needs the person; it is on Posts.
      const posts = frame.locator('gezel-tabs [role="tab"]', { hasText: 'Posts' });
      if (await posts.count()) await posts.click();
      await frame.locator('[data-post="workshop-note"]').click();
      await expect(frame.getByRole('dialog')).toContainText('A real post to review with the crew.');
      // The conversation stays on screen, dimmed with the page, until the dialog closes.
      await expect(page.locator('.page-chat-slot')).toHaveAttribute('data-dimmed', 'true');
      await frame.locator('[data-move="draft"]').click();
      await expect(frame.locator('#d-meta')).toContainText(/draft/i);
      expect(
        (await api.readProjectWorkspaceFile(project.id, 'posts/workshop-note/post.md')).content,
      ).toContain('status: draft');
      await frame.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(page.locator('.page-chat-slot')).toBeVisible();
      await expect(page.locator('.page-chat-slot')).not.toHaveAttribute('data-dimmed');
    }
    await expect(frame.locator('#app-load-error')).toBeHidden();
    await page.screenshot({ path: info.outputPath(`${app.id}-host.png`) });
  });
}

test('page edits respect a denied workspace policy and retain the entered draft', async ({
  page,
  daemon,
}) => {
  test.skip(!process.env.GILDE_DIR, 'Requires the catalog checkout.');
  const app = catalogPages().find((app) => app.id === 'meal-planner')!;
  const manifest = JSON.parse(await readFile(join(app.dir, 'manifest.json'), 'utf8'));
  const api = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
  const project = await api.createProject({ name: 'Read-only kitchen' });
  await api.applyProjectType(project.id, { typeId: app.id, version: manifest.version });
  const before = await api.readProjectWorkspaceFile(project.id, 'menu.json');
  await api.updateProject(project.id, { managedWorkspaceWritePolicy: 'deny' });
  await gotoHome(page);
  await openProject(page, project.id);
  const frame = page.frameLocator('.project-output-iframe iframe');
  const form = frame
    .locator('gezel-action-form[data-presentation="dialog"]')
    .filter({ has: frame.locator('button.trigger:not([hidden])', { hasText: 'Plan a meal' }) });
  await form.locator('button.trigger').click();
  const dialog = form.locator('dialog');
  await dialog.getByLabel('Meal', { exact: true }).fill('A meal to keep in the draft');
  // A dialog's last button submits it, whatever the app labels it; a failed save keeps it open.
  await dialog.locator('.buttons button').last().click();
  await expect(dialog.getByRole('status')).toContainText('Could not save.');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Meal', { exact: true })).toHaveValue(
    'A meal to keep in the draft',
  );
  expect((await api.readProjectWorkspaceFile(project.id, 'menu.json')).content).toBe(
    before.content,
  );
  await expect(
    api.invokeProjectPageTool(project.id, {
      tool: 'set_menu',
      input: { day: 'monday', meal: 'not allowed' },
    }),
  ).rejects.toThrow();
});
