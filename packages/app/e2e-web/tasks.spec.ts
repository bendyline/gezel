/**
 * Tasks — the cross-project task list and a task's detail view (step tracker +
 * step panel). Uses the seeded tasks.
 */
import { expectNear } from '../e2e/helpers/layout.js';
import { expect, test } from './fixtures/test.js';
import { gotoHome, openAreaView, openTask } from './helpers/nav.js';
import { shot } from './helpers/shot.js';

test.describe('tasks', () => {
  test('list + detail (step tracker, step panel)', async ({ page, world }) => {
    test.skip(!world, 'requires the seeded world');
    await gotoHome(page);

    await openAreaView(page, 'tasks');
    await expect(page.getByTestId('tasks-view')).toBeVisible();
    await shot(page, 'list', {
      area: 'tasks',
      description: 'Tasks list — seeded tasks across the fixture project',
    });

    await openTask(page, world!.taskRefs[0]!);
    const detail = page.getByTestId('task-detail');
    await expect(detail).toBeVisible();
    // The step tracker and the owner's controls wait under Details.
    await detail.getByRole('button', { name: 'Details', exact: true }).first().click();
    await expect(page.locator('.step-tracker').filter({ visible: true }).first()).toBeVisible();
    await shot(page, 'detail', {
      area: 'tasks',
      description: 'Task detail — header, step tracker, description, notes',
    });

    await shot(page, 'step-tracker', {
      area: 'tasks',
      clip: page.locator('.step-tracker').filter({ visible: true }).first(),
      selector: '.step-tracker',
      description: 'Task step tracker — the craftbook phases (Plan → Build → Review)',
    });

    // A task now opens on the Task overview; select a step on the bench to
    // reveal its panel before capturing it.
    await page
      .locator('.step-tracker .bench-step-marker')
      .filter({ visible: true })
      .first()
      .click();
    await expect(page.getByTestId('task-step-panel')).toBeVisible();
    await shot(page, 'step-panel', {
      area: 'tasks',
      clip: page.getByTestId('task-step-panel'),
      selector: '[data-testid=task-step-panel]',
      description: 'Task step panel — the active phase detail',
    });
  });

  test('task chat wears the shared compose frame', async ({ page, world }) => {
    test.skip(!world, 'requires the seeded world');
    await gotoHome(page);
    await openTask(page, world!.taskRefs[0]!);
    const detail = page.getByTestId('task-detail');
    await detail.getByRole('button', { name: /^Chat/ }).click();

    // Without the frame Home and crew chat wear, the task's composer read as
    // a loose text box under the timeline.
    const composer = detail.getByTestId('chat-composer');
    await expect(composer).toBeVisible();
    const frame = await composer.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const host = element.closest('.task-detail-chat')?.getBoundingClientRect();
      if (!host) throw new Error('task chat host did not render');
      return {
        borderStyle: style.borderTopStyle,
        radius: Number.parseFloat(style.borderTopLeftRadius),
        insetLeft: rect.left - host.left,
        insetRight: host.right - rect.right,
      };
    });
    expect(frame.borderStyle).toBe('solid');
    expect(frame.radius).toBeGreaterThan(0);
    expect(frame.insetLeft).toBeGreaterThan(1);
    expectNear(frame.insetRight, frame.insetLeft, 'task composer frame insets');
  });
});
