import type { Task, TaskCraftbookStep } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  sessionRecipeRefusal,
  stepOrderRefusal,
  stepPatchRefusal,
  stepRemovalRefusal,
} from './session-recipe-guard.js';

const GATE = { checks: [{ kind: 'fileExists', path: 'out/report.md' }] };

function task(status: string, steps: TaskCraftbookStep[]): Task {
  return {
    status,
    craftbook: { id: 'cb', name: 'Recipe', entryStepId: steps[0]!.id, steps },
  } as unknown as Task;
}

const draft = (): TaskCraftbookStep[] => [
  { id: 'draft', name: 'Draft', gate: GATE } as unknown as TaskCraftbookStep,
  { id: 'review', name: 'Review' } as unknown as TaskCraftbookStep,
];
const withApproval = (): TaskCraftbookStep[] => [
  { id: 'draft', name: 'Draft' } as unknown as TaskCraftbookStep,
  { id: 'approve', name: 'Approve', assignee: { kind: 'user' } } as unknown as TaskCraftbookStep,
  { id: 'publish', name: 'Publish' } as unknown as TaskCraftbookStep,
];

describe('session recipe guard', () => {
  it('leaves a draft nobody started, with no step of the person’s, open to the gezel writing it', () => {
    const t = task('draft', draft());
    expect(stepRemovalRefusal(t, 'review')).toBeNull();
    expect(stepPatchRefusal(t, 'draft', { gate: null })).toBeNull();
    expect(stepOrderRefusal(t, ['review', 'draft'])).toBeNull();
  });

  it('never lets a gezel change, remove or route around the person’s own step', () => {
    for (const status of ['draft', 'active']) {
      const t = task(status, withApproval());
      expect(stepRemovalRefusal(t, 'approve')).toMatch(/person's own step/);
      expect(
        stepPatchRefusal(t, 'approve', { assignee: { kind: 'gezel', gezelId: 'gz-1' } }),
      ).toMatch(/person's own step/);
      expect(stepPatchRefusal(t, 'draft', { next: 'publish' })).toMatch(/where "Draft" leads/);
      expect(stepOrderRefusal(t, ['draft', 'publish', 'approve'])).toMatch(/order/);
    }
  });

  it('lets a started task gain checks and steps but not lose or change them', () => {
    const t = task('active', draft());
    expect(stepPatchRefusal(t, 'draft', { gate: null })).toMatch(/keeps the checks/);
    expect(
      stepPatchRefusal(t, 'draft', {
        gate: { checks: [{ kind: 'fileExists', path: 'x.md' }] },
      } as never),
    ).toMatch(/keeps the checks/);
    expect(stepPatchRefusal(t, 'review', { gate: GATE } as never)).toBeNull();
    expect(stepPatchRefusal(t, 'review', { prompt: 'Read it twice.' } as never)).toBeNull();
    expect(stepRemovalRefusal(t, 'review')).toMatch(/keeps its steps/);
  });

  it('refuses a replaced recipe that drops a check or adds a step that ends the task early', () => {
    const t = task('active', draft());
    const steps = draft();
    expect(
      sessionRecipeRefusal(t, {
        entryStepId: 'draft',
        steps: [{ ...steps[0]!, gate: undefined } as TaskCraftbookStep, steps[1]!],
      }),
    ).toMatch(/keeps the checks/);
    expect(
      sessionRecipeRefusal(t, {
        entryStepId: 'draft',
        steps: [
          steps[0]!,
          { id: 'done', name: 'Done', terminal: true } as TaskCraftbookStep,
          steps[1]!,
        ],
      }),
    ).toMatch(/cannot end the task/);
    expect(
      sessionRecipeRefusal(t, {
        entryStepId: 'draft',
        steps: [...steps, { id: 'extra', name: 'Extra' } as TaskCraftbookStep],
      }),
    ).toBeNull();
    expect(sessionRecipeRefusal(t, { entryStepId: 'review', steps })).toMatch(/first step/);
  });

  it('names what a refused step started with and says the rest of the change is allowed', () => {
    // craftbook-edit-midtask: the task's last step ends it, and the write both
    // fixed that step's prompt and pointed it at a new verify step.
    const started = [
      { id: 'draft', name: 'Draft the brief', next: 'polish' },
      { id: 'polish', name: 'Polish and close', terminal: true, prompt: 'Polish it.' },
    ] as unknown as TaskCraftbookStep[];
    const t = task('active', started);
    const refusal = sessionRecipeRefusal(t, {
      entryStepId: 'draft',
      steps: [
        started[0]!,
        { ...started[1]!, terminal: undefined, next: 'verify', prompt: 'Add ## Source Register.' },
        { id: 'verify', name: 'Verify', terminal: true } as TaskCraftbookStep,
      ],
    });
    expect(refusal).toMatch(/where "Polish and close" leads \(terminal: true, it ends the task\)/);
    expect(refusal).toMatch(/Everything else in this change is allowed/);
    expect(refusal).toMatch(/step prompts, names and descriptions can change/);
    // The same write with the routing left alone passes.
    expect(
      sessionRecipeRefusal(t, {
        entryStepId: 'draft',
        steps: [
          started[0]!,
          { ...started[1]!, prompt: 'Add ## Source Register.' },
          { id: 'verify', name: 'Verify' } as TaskCraftbookStep,
        ],
      }),
    ).toBeNull();
  });

  it('keeps the source of a script a started gate runs, and leaves other scripts open', () => {
    const gate = { at: 'completion', scripts: [{ name: 'checkReport', scope: 'craftbook' }] };
    const steps = [
      { id: 'draft', name: 'Draft', gate } as unknown as TaskCraftbookStep,
      { id: 'review', name: 'Review' } as unknown as TaskCraftbookStep,
    ];
    const withScripts = (status: string): Task => {
      const t = task(status, steps);
      t.craftbook.scripts = { checkReport: 'gezel.output(ok);', prepare: 'void 0;' };
      return t;
    };
    const t = withScripts('active');
    const write = (scripts: Record<string, string> | null) =>
      sessionRecipeRefusal(t, { entryStepId: 'draft', steps, scripts });

    expect(write({ checkReport: 'gezel.output(approve);', prepare: 'void 0;' })).toMatch(
      /the script "checkReport" its gate runs; a gezel cannot change or remove that script/,
    );
    expect(write({ prepare: 'void 0;' })).toMatch(/cannot change or remove that script/);
    expect(write(null)).toMatch(/cannot change or remove that script/);
    expect(write({ checkReport: 'gezel.output(ok);', prepare: 'void 0;' })).toBeNull();
    expect(write({ checkReport: 'gezel.output(ok);', prepare: 'void 1;', added: 'x' })).toBeNull();
    // A write that leaves the scripts alone, like a step patch, is not about them.
    expect(sessionRecipeRefusal(t, { entryStepId: 'draft', steps })).toBeNull();
    // A draft nobody started is still being written.
    expect(
      sessionRecipeRefusal(withScripts('draft'), { entryStepId: 'draft', steps, scripts: null }),
    ).toBeNull();
  });

  it('keeps a started gate from picking up a copy it did not start with', () => {
    const steps = [
      {
        id: 'draft',
        name: 'Draft',
        gate: { at: 'completion', scripts: [{ name: 'checkReport', scope: 'craftbook' }] },
      } as unknown as TaskCraftbookStep,
    ];
    const t = task('active', steps);
    expect(
      sessionRecipeRefusal(t, { entryStepId: 'draft', steps, scripts: { checkReport: 'x' } }),
    ).toMatch(/cannot change or remove that script/);
  });

  it('keeps the contract a started task is judged by', () => {
    const contract = { goal: 'A sourced report.', deliverables: [], criteria: [] };
    const steps = draft();
    const started = task('active', steps);
    started.craftbook.contract = contract;
    const write = (t: Task, goal?: string) =>
      sessionRecipeRefusal(t, {
        entryStepId: 'draft',
        steps,
        ...(goal ? { contract: { ...contract, goal } } : {}),
      });
    expect(write(started, 'Any report.')).toMatch(/keeps the contract it started with/);
    expect(write(started, contract.goal)).toBeNull();
    expect(write(started)).toBeNull();
    // One added to a task that had none asks for more, not less.
    expect(write(task('active', steps), 'Any report.')).toBeNull();
  });

  it('reports a removed step as the removal, not as the edge that led to it', () => {
    const t = task('active', [
      { id: 'draft', name: 'Draft the brief', next: 'polish' },
      { id: 'polish', name: 'Polish and close', terminal: true },
    ] as unknown as TaskCraftbookStep[]);
    expect(stepRemovalRefusal(t, 'polish')).toMatch(/cannot remove "Polish and close"/);
  });
});
