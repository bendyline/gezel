import { describe, expect, it } from 'vitest';
import type { Task, TaskCraftbookStep } from '../schemas/task.js';
import {
  bookGateScriptFault,
  bookGateScriptFaultNotice,
  bookGateScriptFaultRemedy,
} from './gate-script-fault.js';

const STEP = {
  id: 'check',
  name: 'Check the report',
  gate: { at: 'completion', scripts: [{ name: 'checkReport', scope: 'craftbook' }] },
} as unknown as TaskCraftbookStep;

function task(overrides: Partial<Task> = {}): Task {
  return {
    ref: 'default/7',
    craftbook: {
      id: 'weekly-report',
      name: 'Weekly report',
      entryStepId: 'check',
      steps: [STEP],
      scripts: { checkReport: 'return;' },
    },
    sourceCraftbookIds: [{ role: 'main', catalogId: 'weekly-report' }],
    ...overrides,
  } as unknown as Task;
}

const RUNS = [{ scriptName: 'checkReport', runId: 'r1', error: 'script exited with code 1' }];

describe('bookGateScriptFault', () => {
  it('names the book, the step, the script and what the gate reported', () => {
    const fault = bookGateScriptFault({
      task: task(),
      step: STEP,
      runs: RUNS,
      message: 'Gate script "checkReport" failed: SyntaxError: Illegal return statement.',
    });
    expect(fault).toEqual({
      bookId: 'weekly-report',
      taskRef: 'default/7',
      stepId: 'check',
      stepName: 'Check the report',
      scriptName: 'checkReport',
      diagnostic: 'Gate script "checkReport" failed: SyntaxError: Illegal return statement.',
    });
    const notice = bookGateScriptFaultNotice(fault!);
    expect(notice).toContain('Task default/7, started from your book "weekly-report"');
    expect(notice).toContain('gate script "checkReport" could not run');
    expect(notice).toContain('SyntaxError: Illegal return statement');
    expect(notice).toContain('`craftbook_write` (the book "weekly-report", not the task)');
    expect(notice).toContain('Leave the paused task for the person.');
    expect(bookGateScriptFaultRemedy(fault!)).toContain(
      'correct the script `checkReport` in the book `weekly-report`',
    );
  });

  it('trims a long diagnostic', () => {
    const fault = bookGateScriptFault({
      task: task(),
      step: STEP,
      runs: RUNS,
      message: 'x'.repeat(5_000),
    });
    expect(fault!.diagnostic.length).toBeLessThanOrEqual(601);
    expect(fault!.diagnostic.endsWith('…')).toBe(true);
  });

  it('falls back to the run error when the gate gave no message', () => {
    const fault = bookGateScriptFault({ task: task(), step: STEP, runs: RUNS });
    expect(fault!.diagnostic).toBe('script exited with code 1');
  });

  it('is null for a fault the book cannot fix', () => {
    const standard = {
      ...STEP,
      gate: { at: 'completion', scripts: [{ name: 'checkReport', scope: 'standard' }] },
    } as unknown as TaskCraftbookStep;
    expect(bookGateScriptFault({ task: task(), step: standard, runs: RUNS })).toBeNull();
    expect(
      bookGateScriptFault({ task: task({ sourceCraftbookIds: [] }), step: STEP, runs: RUNS }),
    ).toBeNull();
    expect(
      bookGateScriptFault({ task: task(), step: STEP, runs: [{ scriptName: 'checkReport' }] }),
    ).toBeNull();
    const noCopy = task();
    noCopy.craftbook = { ...noCopy.craftbook, scripts: {} };
    expect(bookGateScriptFault({ task: noCopy, step: STEP, runs: RUNS })).toBeNull();
  });
});
