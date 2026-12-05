import { describe, expect, it } from 'vitest';
import type { TaskOpenQuestion } from '../schemas/api.js';
import { formatTaskLine, getTaskText } from '../tools/results.js';
import { type TaskStatusLeadFields, taskStatusLead } from './status-lead.js';

// The deck from 2026-12-04: the outline step stays Daouda's after the task
// was reassigned to Agathe, and it waits on Daouda's question to the person.
const deck: TaskStatusLeadFields & { ref: string; title: string } = {
  ref: 'default/22',
  title: 'Research presentation about the first military jetfighter aircraft',
  status: 'active',
  activeStepId: 'outline',
  assignee: { kind: 'gezel', gezelId: 'agathe' },
  craftbook: {
    steps: [
      { id: 'outline', name: 'Outline the deck', suggestedGezelId: 'daouda' },
      { id: 'slide-design', name: 'Design the slides' },
    ],
  },
};
const asked: TaskOpenQuestion = {
  id: 'q2',
  prompt: 'How should I handle the Century Series source?\n\nI can’t fetch URLs.',
  gezelId: 'daouda',
  gezelName: 'Daouda',
  stepId: 'outline',
  createdAt: '2026-12-04T22:30:06.281Z',
};
const names = new Map([
  ['daouda', 'Daouda'],
  ['agathe', 'Agathe'],
]);

describe('taskStatusLead', () => {
  it('names the step, who holds it, and the question it waits on', () => {
    const lines = taskStatusLead(deck, { openQuestions: [asked], names });
    expect(lines[0]).toBe(
      'Status: active. Active step: "Outline the deck" (outline), held by Daouda.',
    );
    expect(lines[1]).toBe(
      'The task is assigned to Agathe, but each step keeps its own owner, so Daouda still works this one.',
    );
    expect(lines[2]).toContain(
      'Waiting on the person: Daouda asked "How should I handle the Century Series source? I can’t fetch URLs."',
    );
    expect(lines[2]).toContain('does not move until they answer in Gezel');
    expect(lines[2]).toContain('A message to Daouda or to anyone else opens a separate chat');
  });

  it('leaves out a question an earlier step asked', () => {
    const stale = { ...asked, stepId: 'research' };
    expect(taskStatusLead(deck, { openQuestions: [stale], names }).join('\n')).not.toContain(
      'Waiting on the person',
    );
  });

  it('says nothing about reassignment when the step follows the task assignee', () => {
    const plain = { ...deck, assignee: { kind: 'gezel' as const, gezelId: 'daouda' } };
    expect(taskStatusLead(plain)).toEqual([
      'Status: active. Active step: "Outline the deck" (outline), held by daouda.',
    ]);
  });

  it('reports a settled task without an active step', () => {
    const { activeStepId: _, ...rest } = deck;
    expect(taskStatusLead({ ...rest, status: 'complete' })).toEqual([
      'Status: complete. No active step.',
    ]);
  });
});

describe('task tool text', () => {
  it('puts the status before the record', () => {
    const text = getTaskText(deck, ['Status: active.']);
    expect(text.startsWith('Loaded task default/22.\nStatus: active.\n{')).toBe(true);
  });

  it('lists a task under whoever holds its active step', () => {
    expect(formatTaskLine(deck)).toBe(
      '• default/22 [active] (→ daouda; task assigned to agathe) — "Research presentation about the first military jetfighter aircraft" · active step: Outline the deck',
    );
  });
});
