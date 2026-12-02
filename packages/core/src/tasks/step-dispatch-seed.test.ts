import { describe, expect, it } from 'vitest';
import type { Task } from '../schemas/task.js';
import { buildStepDispatchSeed } from './step-dispatch-seed.js';

const task = {
  projectId: 'repair-day',
  num: 3,
  ref: 'repair-day/3',
  title: 'Prepare repair handover',
  status: 'active',
  assignee: { kind: 'gezel', gezelId: 'wren' },
  activeStepId: 'write',
  craftbook: {
    name: 'Handover',
    description: 'Hand a job to the next volunteer.',
    steps: [
      { id: 'gather', name: 'Gather', description: 'Collect the facts' },
      {
        id: 'write',
        name: 'Write the note',
        prompt: 'Write `tasks/3/handover.md` naming the owner.',
        toolPolicy: { outputMedium: 'artifact' },
        advanceWhen: { file: 'tasks/3/handover.md', artifact: true },
      },
      {
        id: 'route',
        name: 'Route',
        prompt: 'Call `list_gezels` once.',
        toolPolicy: { outputMedium: 'none', allowTools: ['list_gezels'] },
      },
    ],
  },
} as unknown as Task;

const base = {
  task,
  taskRef: task.ref,
  stepId: 'write',
  selfHandoff: false,
  resumedExisting: false,
};

describe('buildStepDispatchSeed', () => {
  it('orients a fresh launch with the craftbook arc', () => {
    expect(buildStepDispatchSeed({ ...base, kind: 'entry' }).seed).toBe(
      'Task repair-day/3 ("Prepare repair handover") was just created from the **Handover** craftbook. Hand a job to the next volunteer.\n\nIts steps:\n1. Gather — Collect the facts\n2. Write the note ← your step\n3. Route\n\n' +
        'You\'ve been assigned task repair-day/3 (step `write`). Follow the step instructions already in your prompt — start with the first tool call they name, then keep working through the procedure. Save the result to "tasks/3/handover.md" in the artifacts drawer. When the step is done, call `advance_task_step({ ref: "repair-day/3", stepId: "write" })` to hand off to whoever\'s next.',
    );
  });

  it('names who handed the step over', () => {
    expect(buildStepDispatchSeed({ ...base, fromGezelDisplayName: 'Noor' }).seed).toBe(
      'Noor has handed step `write` of task repair-day/3 to you. Follow the step instructions already in your prompt — start with the first tool call they name, then keep working through the procedure. Save the result to "tasks/3/handover.md" in the artifacts drawer. When the step is done, call `advance_task_step({ ref: "repair-day/3", stepId: "write" })` to hand off to whoever\'s next.',
    );
  });

  it('continues a self-handoff, with the outline note for a generalist task', () => {
    const generalist = { ...task, executionMode: 'generalist' } as Task;
    expect(buildStepDispatchSeed({ ...base, task: generalist, selfHandoff: true }).seed).toContain(
      "which is yours as well. The Task outline in your prompt shows where this step sits in the whole task; only the active step's procedure is in force now. Please continue:",
    );
  });

  it('marks an artifact checkpoint as an exact outcome only with a completion gate', () => {
    const result = buildStepDispatchSeed(base);
    expect(result.dispatchStep?.id).toBe('write');
    expect(result.artifactCheckpointOutcome).toBe(false);
    expect(result.requiresExactOutcome).toBe(false);
  });

  it('uses the resolved workspace file on handoff and retry', () => {
    const step = {
      ...task.craftbook.steps[1]!,
      id: 'draft',
      toolPolicy: { outputMedium: 'workspace' as const },
      advanceWhen: { file: '{{destination}}' },
    };
    const inbox = {
      ...task,
      craftbookParams: { destination: 'drafts.md' },
      craftbook: { ...task.craftbook, steps: [step] },
    };
    for (const kind of ['handoff', 'retry'] as const) {
      const result = buildStepDispatchSeed({ ...base, task: inbox, stepId: 'draft', kind });
      expect(result.outputInstruction).toContain('"drafts.md" in the project workspace');
      expect(result.seed).toContain(result.outputInstruction);
    }
    expect(
      buildStepDispatchSeed({ ...base, task: { ...inbox, craftbookParams: {} }, stepId: 'draft' })
        .outputInstruction,
    ).toBe('');
    const legacyStep = { ...step, toolPolicy: undefined };
    const legacy = { ...inbox, craftbook: { ...inbox.craftbook, steps: [legacyStep] } };
    expect(
      buildStepDispatchSeed({ ...base, task: legacy, stepId: 'draft' }).outputInstruction,
    ).toContain('"drafts.md" in the project workspace');
    const scripted = {
      ...legacyStep,
      onEnter: [{ name: 'prepare', inputs: { outFile: '{{destination}}' } }],
    };
    expect(
      buildStepDispatchSeed({
        ...base,
        task: { ...legacy, craftbook: { ...legacy.craftbook, steps: [scripted] } },
        stepId: 'draft',
      }).outputInstruction,
    ).toBe('');
  });

  it('repeats a fixed-action entry procedure at the end and withholds advancing', () => {
    const seed = buildStepDispatchSeed({ ...base, stepId: 'route', kind: 'entry' }).seed;
    expect(seed).toContain('`advance_task_step` is intentionally unavailable.');
    expect(
      seed.endsWith(
        "FIXED-ACTION ENTRY — call the procedure's named tool now. The runtime will end this turn and evaluate its durable evidence after the first successful action; do not narrate, repeat the call, or call `advance_task_step`:\nCall `list_gezels` once.",
      ),
    ).toBe(true);
  });

  it('names artifacts already written when a restarted service resumes the step', () => {
    const seed = buildStepDispatchSeed({
      ...base,
      resumedExisting: true,
      persistedArtifacts: ['tasks/3/draft.md'],
    }).seed;
    expect(seed).toMatch(/^The service restarted while task repair-day\/3/);
    expect(seed).toContain(
      'You have already written these artifacts for this task: `tasks/3/draft.md`.',
    );
  });

  // Told only "call `advance_task_step`", Codex models finished the work and
  // then ended the turn because nobody had supplied `ref` and `stepId`.
  it('spells out the advance call on every seed that asks for it', () => {
    const call = '`advance_task_step({ ref: "repair-day/3", stepId: "write" })`';
    for (const input of [
      { ...base, kind: 'entry' as const },
      { ...base, kind: 'retry' as const },
      { ...base, selfHandoff: true },
      { ...base, resumedExisting: true },
    ]) {
      expect(buildStepDispatchSeed(input).seed).toContain(call);
    }
  });
});
