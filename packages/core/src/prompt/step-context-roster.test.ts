/**
 * A task step with an exact tool kit carries only the standing context it
 * can act on. A pull-request review's closing step (read two artifacts,
 * write a note) carried the shared-library listing and the read-only
 * workspace banner (2026-12-05).
 */
import { describe, expect, it } from 'vitest';
import type { ProjectDetail } from '../schemas/project.js';
import type { Task, TaskCraftbookStep } from '../schemas/task.js';
import { buildInstructions } from './instructions.js';

const tool = (name: string) => ({ name, description: '' });

const closingStep = {
  id: 'done',
  name: 'Deliver the verdict',
  prompt: 'Read the report with read_artifact, then write one task note.',
  toolPolicy: {
    outputMedium: 'task-note',
    allowTools: ['read_artifact', 'write_task_note', 'advance_task_step'],
  },
} as unknown as TaskCraftbookStep;

const reviewTask = {
  projectId: 'p',
  num: 44,
  ref: 'p/44',
  title: 'Pull Request Review',
  status: 'active',
  assignee: { kind: 'gezel', gezelId: 'ayza' },
  activeStepId: 'done',
  craftbook: { id: 'pull-request-review', name: 'Pull Request Review', steps: [closingStep] },
} as unknown as Task;

const base = {
  name: 'Reviewer',
  role: 'Reviewer',
  about: 'You review pull requests.',
  project: { id: 'p', name: 'Project', about: 'A project.' } as ProjectDetail,
  providerName: 'llama-cpp' as const,
  assignedTasks: [],
  documentFiles: [{ name: 'Style guide.md', path: 'Style guide.md', isDirectory: false }],
};

describe('standing context a task step cannot act on', () => {
  const kit = ['read_artifact', 'write_task_note', 'advance_task_step'].map(tool);

  it('leaves the shared-library listing out of a step with no document tool', () => {
    const step = buildInstructions({
      ...base,
      availableTools: kit,
      task: { task: reviewTask, step: closingStep },
    });
    expect(step.full).not.toContain('### Shared documents library');
    expect(step.full).not.toContain('Style guide.md');

    const chat = buildInstructions({ ...base, availableTools: kit });
    expect(chat.full).toContain('### Shared documents library');

    const reader = buildInstructions({
      ...base,
      availableTools: [...kit, tool('read_document')],
      task: { task: reviewTask, step: closingStep },
    });
    expect(reader.full).toContain('Style guide.md');
  });

  it('drops the read-only workspace banner for a step whose results never go to the workspace', () => {
    const step = buildInstructions({
      ...base,
      availableTools: kit,
      workspaceWritable: false,
      task: { task: reviewTask, step: closingStep },
    });
    expect(step.full).not.toContain('Built-in file tools are read-only for this session');

    const buildStep = {
      ...closingStep,
      id: 'build',
      toolPolicy: { outputMedium: 'workspace', allowTools: ['read_file', 'write_file'] },
    } as unknown as TaskCraftbookStep;
    const writer = buildInstructions({
      ...base,
      availableTools: [tool('read_file')],
      workspaceWritable: false,
      task: { task: { ...reviewTask, activeStepId: 'build' }, step: buildStep },
    });
    expect(writer.full).toContain('Built-in file tools are read-only for this session');
  });
});
