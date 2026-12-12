import { GezelClient } from '@bendyline/gezel-client';
import { expect, test } from './fixtures/test.js';
import { gotoMeesterChat } from './helpers/nav.js';

test.use({ daemonGroup: 'consumer-work' });

test('save a private report, find a teaching job and save it without dispatch', async ({
  page,
  daemon,
}, info) => {
  const client = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
  await gotoMeesterChat(page);
  const capture = async (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first();
  await expect(page.getByRole('group', { name: 'Quick tasks' }).first()).toBeVisible();
  await capture('home');
  const outgoing: string[] = [];
  await page.route('https://github.com/**', (route) => {
    outgoing.push(route.request().url());
    return route.abort();
  });
  await button('Report this result').click();
  await page.getByLabel('Private note or excerpt (optional)').fill('Contact me@example.com');
  await button('Preview').click();
  await expect(page.getByText('Public issue preview')).toBeVisible();
  await expect(page.getByText('Private note · Contact [email]')).toBeVisible();
  await capture('report');
  await button('Save draft').click();
  await expect(page.getByText(/Draft saved\. Open Saved/)).toBeVisible();
  expect((await client.resultReportDrafts()).at(-1)?.excerpt).toBe('Contact [email]');
  expect(outgoing).toEqual([]);
  await button('Done').click();
  const search = page.getByTestId('titlebar-search-input');
  await search.fill('quiz');
  await expect(page.getByRole('option', { name: /Make a class quiz/i }).first()).toBeVisible();
  await capture('search');
  await page
    .getByRole('option', { name: /Make a class quiz/i })
    .first()
    .click();
  await button('Try an example').click();
  await capture('teaching');
  await button('Save draft').click();
  await expect(page.getByText('Draft saved', { exact: true }).first()).toBeVisible();
  const { tasks } = await client.listTasks();
  const lesson = tasks.find((t) => t.title === 'Make a class quiz');
  expect(lesson?.status).toBe('draft');
  expect(lesson?.description).toContain('water cycle');
  await capture('task');
  await button('Allow task work in Settings').click();
  await expect(page.getByText('AI engagement', { exact: true }).first()).toBeVisible();

  // This suite uses the local mock provider and an inert credential.
  await client.updateConfig({ aiEngagementMode: 'scheduled' });
  await page.reload();
  await page
    .getByRole('button', { name: /^Home (—|·)/ })
    .first()
    .click();
  await expect(button('Open saved draft · Make a class quiz')).toBeVisible();
  await button('Draft a reply').click();
  await button('Try an example').click();
  await button('Start now').click();
  await expect(page.getByText('Allow this request?')).toBeVisible();
  await capture('consent');
  await page
    .getByRole('dialog', { name: 'Allow this request?' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  await expect(page.getByLabel('Paste a review or message')).toHaveValue(/pickup/);
  expect((await client.listTasks()).tasks.filter((t) => t.title === 'Draft a reply')).toHaveLength(
    0,
  );
  await button('Start now').click();
  await button('Allow once').click();
  await expect
    .poll(
      async () =>
        (await client.listTasks()).tasks.filter(
          (t) => t.title === 'Draft a reply' && t.status !== 'draft',
        ).length,
    )
    .toBe(1);
});
