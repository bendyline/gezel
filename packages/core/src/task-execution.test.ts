import { describe, expect, it } from 'vitest';
import type { Task, TaskCraftbookStep } from './schemas/task.js';
import {
  isContextOverflowError,
  isOwnerStep,
  reassignTaskSteps,
  stepOwnerGezelId,
  taskActiveAssignee,
} from './task-execution.js';
import { bumpStepActivation } from './tasks/step-activation.js';

const step = (over: Partial<TaskCraftbookStep> = {}): TaskCraftbookStep =>
  ({ id: 'owner-review', name: 'Owner Review', ...over }) as TaskCraftbookStep;

const task = (s: TaskCraftbookStep, assignee: Task['assignee']): Task =>
  ({
    ref: 'default/2',
    assignee,
    activeStepId: s.id,
    craftbook: { steps: [s] },
  }) as unknown as Task;

describe('stepOwnerGezelId', () => {
  it('gives an owner step to no gezel, whatever else is on record', () => {
    const owner = step({ assignee: { kind: 'user' }, suggestedGezelId: 'omroeper' });
    expect(isOwnerStep(owner)).toBe(true);
    expect(stepOwnerGezelId(task(owner, { kind: 'gezel', gezelId: 'kylian' }), owner)).toBe(
      undefined,
    );
    // The portable runtime reads the same step as the person's.
    expect(taskActiveAssignee(task(owner, { kind: 'gezel', gezelId: 'kylian' }))).toEqual({
      kind: 'user',
    });
  });

  it('resolves a gezel step as before: step, then role, then task', () => {
    const t = (s: TaskCraftbookStep) => task(s, { kind: 'gezel', gezelId: 'kylian' });
    const pinned = step({ assignee: { kind: 'gezel', gezelId: 'dina' } });
    expect(stepOwnerGezelId(t(pinned), pinned)).toBe('dina');
    const suggested = step({ suggestedGezelId: 'omroeper' });
    expect(stepOwnerGezelId(t(suggested), suggested)).toBe('omroeper');
    const bare = step();
    expect(stepOwnerGezelId(t(bare), bare)).toBe('kylian');
    expect(isOwnerStep(bare)).toBe(false);
  });
});

describe('isContextOverflowError', () => {
  it.each([
    "This conversation is too long for Android's on-device AI. Start a new conversation.",
    'Input text length exceeds the limit. Please check the countTokens API.',
    'This conversation is too long for Apple on-device AI. Start a new conversation.',
    'Prompt plus requested output exceeds the context; shorten the transcript or output',
  ])('recognizes %j', (message) => {
    expect(isContextOverflowError(new Error(message))).toBe(true);
  });

  it('leaves other failures alone', () => {
    expect(isContextOverflowError(new Error('Android on-device AI is busy'))).toBe(false);
  });
});

describe('reassignTaskSteps', () => {
  const deck = (over: Partial<Task> = {}): Task =>
    ({
      ref: 'default/22',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'daouda' },
      activeStepId: 'outline',
      craftbook: {
        steps: [
          { id: 'outline', name: 'Outline the deck', suggestedGezelId: 'daouda' },
          { id: 'design', name: 'Design the slides', suggestedGezelId: 'jessica' },
          { id: 'review', name: 'Owner review', assignee: { kind: 'user' } },
        ],
      },
      ...over,
    }) as unknown as Task;
  const agathe = { kind: 'gezel', gezelId: 'agathe' } as const;

  it('moves only the active step of a stepwise task, and says whose it was', () => {
    const moved = reassignTaskSteps(deck(), agathe);
    expect(moved.movedStepIds).toEqual(['outline']);
    expect(moved.activeMovedFrom).toBe('daouda');
    expect(moved.steps[0]).toEqual({ id: 'outline', name: 'Outline the deck', assignee: agathe });
    expect(moved.steps[1]?.suggestedGezelId).toBe('jessica');
  });

  it('moves every unfinished step the owner held in a one-owner task', () => {
    const pinned = { kind: 'gezel', gezelId: 'daouda' } as const;
    const moved = reassignTaskSteps(
      deck({
        executionMode: 'generalist',
        craftbook: {
          steps: [
            { id: 'research', name: 'Research', assignee: pinned, completedAt: '2026-12-04' },
            { id: 'outline', name: 'Outline', assignee: pinned },
            { id: 'design', name: 'Design', assignee: pinned },
            { id: 'review', name: 'Owner review', assignee: { kind: 'user' } },
          ],
        } as Task['craftbook'],
      }),
      agathe,
    );
    expect(moved.movedStepIds).toEqual(['outline', 'design']);
    expect(moved.steps[0]?.assignee).toEqual(pinned);
    expect(moved.steps[3]?.assignee).toEqual({ kind: 'user' });
  });

  it('moves nothing for the person, for the step’s own owner, or for a schedule host', () => {
    expect(reassignTaskSteps(deck(), { kind: 'user' }).movedStepIds).toEqual([]);
    expect(reassignTaskSteps(deck(), { kind: 'gezel', gezelId: 'daouda' }).movedStepIds).toEqual(
      [],
    );
    expect(
      reassignTaskSteps(deck({ cron: { expression: '0 9 * * *' } } as Partial<Task>), agathe)
        .movedStepIds,
    ).toEqual([]);
  });

  it('pins an active step nobody owned without asking for a restart', () => {
    const moved = reassignTaskSteps(
      deck({
        assignee: { kind: 'user' },
        craftbook: { steps: [{ id: 'outline', name: 'Outline' }] } as Task['craftbook'],
      }),
      agathe,
    );
    expect(moved.movedStepIds).toEqual(['outline']);
    expect(moved.activeMovedFrom).toBeUndefined();
  });

  it('leaves a person’s active step with the person', () => {
    const moved = reassignTaskSteps(deck({ activeStepId: 'review' }), agathe);
    expect(moved.movedStepIds).toEqual([]);
  });
});

describe('bumpStepActivation keepSetup', () => {
  it('starts a new pass but keeps a setup that already ran and the gate budget', () => {
    const [bumped] = bumpStepActivation(
      [
        {
          id: 'outline',
          name: 'Outline',
          lastActivatedAt: '2026-12-04T22:25:21Z',
          onEnterCompletedAt: '2026-12-04T22:25:22Z',
          gateAttempts: 2,
          attemptCount: 1,
        } as TaskCraftbookStep,
      ],
      'outline',
      '2026-12-04T22:37:00Z',
      { preserveGateBudget: true, keepSetup: true },
    );
    expect(bumped).toMatchObject({
      lastActivatedAt: '2026-12-04T22:37:00Z',
      onEnterCompletedAt: '2026-12-04T22:25:22Z',
      gateAttempts: 2,
      attemptCount: 2,
    });
  });
});
