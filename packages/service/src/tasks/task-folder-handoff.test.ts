import type { Question, Task } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { taskOpenQuestions } from './open-questions.js';
import { taskFolderHandoffRefusal } from './task-folder-handoff.js';

const task = {
  projectId: 'default',
  num: 22,
  ref: 'default/22',
  title: 'Research deck',
  status: 'active',
  activeStepId: 'outline',
  assignee: { kind: 'gezel', gezelId: 'agathe' },
  craftbookParams: { workPath: 'tasks/22' },
  craftbook: { steps: [{ id: 'outline', name: 'Outline the deck', suggestedGezelId: 'daouda' }] },
} as unknown as Task;

function question(over: Partial<Question>): Question {
  return {
    id: 'q',
    projectId: 'default',
    gezelId: 'daouda',
    sessionId: 's1',
    prompt: 'How should I handle the Century Series source?',
    taskRef: 'default/22',
    stepId: 'outline',
    createdAt: '2026-12-04T22:30:06.281Z',
    ...over,
  };
}

function storeWith(tasks: Task[], questions: Question[] = []) {
  return {
    async *iterateProjectTasksWithStatus(_projectId: string, status: string) {
      for (const t of tasks) if (t.status === status) yield t;
    },
    listProjectQuestions: async () => questions,
    getGezel: async (id: string) =>
      ({ daouda: { name: 'Daouda' }, agathe: { name: 'Agathe' } })[id] as never,
  };
}

describe('taskOpenQuestions', () => {
  it('lists only this task’s unanswered questions, with the asker’s name', async () => {
    const open = await taskOpenQuestions(
      storeWith(
        [task],
        [
          question({ id: 'open' }),
          question({ id: 'answered', answer: { writeIn: 'Use this', at: '2026-12-04T22:29:48Z' } }),
          question({ id: 'other', taskRef: 'default/21' }),
        ],
      ),
      task,
    );
    expect(open).toEqual([
      {
        id: 'open',
        prompt: 'How should I handle the Century Series source?',
        gezelId: 'daouda',
        gezelName: 'Daouda',
        stepId: 'outline',
        createdAt: '2026-12-04T22:30:06.281Z',
      },
    ]);
  });
});

describe('taskFolderHandoffRefusal', () => {
  it('refuses a file inside a running task’s folder and says what holds the task', async () => {
    const refusal = await taskFolderHandoffRefusal(storeWith([task], [question({})]), {
      projectId: 'default',
      filePath: 'tasks/22/outline.md',
      recipientName: 'Agathe',
    });
    expect(refusal).toContain(
      '"tasks/22/outline.md" is inside task default/22\'s artifacts folder',
    );
    expect(refusal).toContain('A message opens a separate chat for Agathe');
    expect(refusal).toContain('held by Daouda');
    expect(refusal).toContain('Waiting on the person: Daouda asked');
  });

  it('lets a file outside every live task folder through', async () => {
    expect(
      await taskFolderHandoffRefusal(storeWith([task]), {
        projectId: 'default',
        filePath: 'drafts/outline.md',
        recipientName: 'Agathe',
      }),
    ).toBeNull();
  });

  it('lets a settled task’s folder through', async () => {
    expect(
      await taskFolderHandoffRefusal(storeWith([{ ...task, status: 'complete' } as Task]), {
        projectId: 'default',
        filePath: 'tasks/22/outline.md',
        recipientName: 'Agathe',
      }),
    ).toBeNull();
  });
});
