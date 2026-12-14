import {
  type GezelSummary,
  OFFLINE_RUNTIME_CAPABILITIES,
  type Task,
  type TaskNote,
  initialPoppetjeForGezel,
} from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);

// The Squisq markdown editor doesn't load in jsdom — replace it with a
// tiny stand-in that exposes the initial content + an emit-change
// trigger so we can drive state without Monaco.
vi.mock('@bendyline/squisq-editor-react', () => ({
  EditorShell: ({
    initialMarkdown,
    onChange,
    readOnly,
    toolbarSlotAfterActions,
  }: {
    initialMarkdown: string;
    onChange?: (s: string) => void;
    readOnly?: boolean;
    toolbarSlotAfterActions?: React.ReactNode;
  }) => (
    <div data-testid="editor" data-readonly={readOnly ? 'true' : 'false'}>
      <div data-testid="editor-initial">{initialMarkdown}</div>
      <button type="button" data-testid="editor-emit" onClick={() => onChange?.('drafted text')}>
        emit
      </button>
      <button
        type="button"
        data-testid="editor-reserialize"
        onClick={() => onChange?.(`${initialMarkdown}\n`)}
      >
        reserialize
      </button>
      {toolbarSlotAfterActions}
    </div>
  ),
}));
vi.mock('@bendyline/squisq-editor-react/styles', () => ({}));

vi.mock('../components/transform/TransformToolbarButton.js', () => ({
  TransformToolbarButton: () => null,
}));
vi.mock('../components/PromptDialog.js', () => ({
  PromptDialog: () => null,
}));
vi.mock('../components/TaskChatPane.js', () => ({
  TaskChatPane: () => <div data-testid="task-chat-pane">chat-pane</div>,
}));
vi.mock('../components/TaskStepPanel.js', () => ({
  TaskStepPanel: () => <div data-testid="task-step-panel">step-panel</div>,
}));
vi.mock('../components/TaskStepTracker.js', () => ({
  TaskStepTracker: () => <div data-testid="task-step-tracker">tracker</div>,
}));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const { TaskDetail } = await import('./TaskDetail.js');
const { api } = await import('../api.js');

const TASK: Task = {
  projectId: 'pj-alpha',
  num: 42,
  ref: 'pj-alpha/42',
  title: 'Bake bread',
  status: 'active',
  assignee: { kind: 'gezel', gezelId: 'gz-maya' },
  description: 'Existing description body.',
  craftbook: {
    id: 'cb',
    name: 'cb',
    steps: [{ id: 's1', name: 'Main', createdAt: '2025-01-01T00:00:00Z' }],
    entryStepId: 's1',
    activeStepId: 's1',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  },
  activeStepId: 's1',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  createdBy: { kind: 'user' },
} as unknown as Task;

const GEZELS: GezelSummary[] = [
  {
    id: 'gz-maya',
    name: 'Maya',
    poppetje: initialPoppetjeForGezel('gz-maya', 'Maya'),
  } as GezelSummary,
  { id: 'noor', name: 'Noor', role: 'Boekwachter' } as GezelSummary,
];

const NOTE: TaskNote = {
  id: 'note-1',
  text: 'Initial findings.',
  at: new Date().toISOString(),
  author: { kind: 'user' },
} as TaskNote;

// A running gezel task opens on Chat; notes, the description and outputs are on Task.
function openTaskView() {
  const views = within(screen.getByRole('group', { name: 'Task view' }));
  fireEvent.click(views.getByRole('button', { name: 'Task' }));
}

describe('TaskDetail', () => {
  beforeEach(() => {
    vi.mocked(api.testProvider).mockResolvedValue({ ok: true, modelCount: 1 } as never);
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'android-mlkit' } as never);
    vi.mocked(api.listTaskNotes).mockResolvedValue({ notes: [NOTE] } as never);
    vi.mocked(api.listTaskSessions).mockResolvedValue({ sessions: [] } as never);
    vi.mocked(api.listTaskChildren).mockResolvedValue({ tasks: [] } as never);
    vi.mocked(api.appendTaskNote).mockImplementation(
      async (_pid, _num, body) =>
        ({
          note: {
            id: `note-${Math.random().toString(16).slice(2, 8)}`,
            text: body.text,
            at: new Date().toISOString(),
            author: { kind: 'user' },
          },
        }) as never,
    );
    vi.mocked(api.deleteTaskNote).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.setTaskStatus).mockImplementation(
      async (_pid, _num, status) => ({ ...TASK, status }) as never,
    );
    vi.mocked(api.updateTask).mockImplementation(
      async (_pid, _num, patch) => ({ ...TASK, ...patch }) as never,
    );
  });

  it('offers shared task editing and explicit foreground execution on the offline host', async () => {
    const previous = window.__GEZEL__;
    window.__GEZEL__ = { token: 'test', capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    try {
      render(
        <TaskDetail
          task={{ ...TASK, foregroundState: 'idle' }}
          gezels={GEZELS}
          projectName="Alpha"
          onChanged={vi.fn()}
        />,
      );
      openTaskView();
      await screen.findByText('Initial findings.');
      expect(screen.getByRole('button', { name: 'Post note' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit note' })).toBeInTheDocument();
      expect(screen.getByTitle('Remove this note')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      expect(screen.getAllByRole('combobox').length).toBeGreaterThan(0);
      expect(api.listTaskChildren).not.toHaveBeenCalled();
      vi.mocked(api.retryTask).mockResolvedValue({ task: TASK, dispatched: true } as never);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(api.retryTask).toHaveBeenCalledWith('pj-alpha', 42));
    } finally {
      window.__GEZEL__ = previous;
    }
  });

  it('renders the header with ref, project name, and title', async () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    expect(screen.queryByText('pj-alpha/42')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('pj-alpha/42')).toBeInTheDocument();
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Bake bread' })).toBeInTheDocument();
  });

  it('features the task deliverable and opens it in the project files', async () => {
    vi.mocked(api.getTaskOutputs).mockResolvedValue({
      deliverable: { kind: 'workspace', path: 'bread/recipe.pdf' },
      outputs: [{ kind: 'workspace', path: 'bread/recipe.pdf' }],
    } as never);
    let opened: unknown;
    const onOpenFile = (event: Event) => {
      opened = (event as CustomEvent).detail;
    };
    window.addEventListener('gezel:open-file', onOpenFile);
    try {
      render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
      openTaskView();
      const card = await screen.findByRole('region', { name: 'PDF · in progress' });
      expect(api.getTaskOutputs).toHaveBeenCalledWith('pj-alpha', 42);
      fireEvent.click(within(card).getByRole('button', { name: 'Open' }));
      expect(opened).toEqual({
        projectId: 'pj-alpha',
        path: 'bread/recipe.pdf',
        source: 'workspace',
      });
    } finally {
      window.removeEventListener('gezel:open-file', onOpenFile);
    }
  });

  it('loads notes/sessions/children on mount', async () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    openTaskView();
    await waitFor(() => {
      expect(api.listTaskNotes).toHaveBeenCalledWith('pj-alpha', 42);
    });
    expect(api.listTaskSessions).toHaveBeenCalledWith('pj-alpha', 42);
    // listTaskChildren only fires when spawnsCraftbook is set; not for this fixture.
    expect(api.listTaskChildren).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText('Initial findings.')).toBeInTheDocument();
    });
  });

  it('shows a schedule as its runs, opens on Task, and starts a run with Run now', async () => {
    // squisq/18 showed one "Wait for schedule" step with an Add step stop,
    // which read as a plan stuck before it began.
    const host = {
      ...TASK,
      num: 18,
      ref: 'pj-alpha/18',
      title: 'Night shift: Test Coverage Review',
      craftbook: {
        ...TASK.craftbook,
        steps: [{ id: 'wait', name: 'Wait for schedule', createdAt: '2025-01-01T00:00:00Z' }],
        entryStepId: 'wait',
      },
      activeStepId: 'wait',
      cron: { expression: '*/30 * * * *', overlap: 'skip' },
      nightShift: { enabled: true, onceADay: true },
      spawnsCraftbook: {
        id: 'test-coverage-review',
        name: 'Test Coverage Review',
        steps: [{ id: 'audit', name: 'Audit the test suite', createdAt: '2025-01-01T00:00:00Z' }],
        entryStepId: 'audit',
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z',
      },
    } as unknown as Task;
    vi.mocked(api.getNightShiftStatus).mockResolvedValue({ active: false, source: null } as never);
    vi.mocked(api.spawnTaskInstances).mockResolvedValue({ children: [] } as never);

    render(<TaskDetail task={host} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'Runs of this schedule' })).toBeInTheDocument();
    expect(screen.queryByTestId('task-step-tracker')).toBeNull();
    const views = within(screen.getByRole('group', { name: 'Task view' }));
    expect(views.getByRole('button', { name: 'Task' })).toHaveAttribute('aria-pressed', 'true');
    // The half-hourly check never reads as the schedule.
    expect(await screen.findByText('Once a night, during the Night Shift.')).toBeInTheDocument();
    expect(screen.queryByText('*/30 * * * *')).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Spawn instance' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() =>
      expect(api.spawnTaskInstances).toHaveBeenCalledWith('pj-alpha', 18, { count: 1 }),
    );
  });

  it('shows a gezel poppetje beside a gezel-authored note', async () => {
    vi.mocked(api.listTaskNotes).mockResolvedValue({
      notes: [
        {
          ...NOTE,
          author: { kind: 'gezel', gezelId: 'gz-maya', name: 'Maya' },
        },
      ],
    } as never);

    const { container } = render(
      <TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />,
    );
    openTaskView();

    await waitFor(() => {
      expect(container.querySelector('.task-note-author .gezel-icon-poppetje')).not.toBeNull();
    });
    expect(container.querySelector('.task-note-author')).toHaveTextContent('Maya');
  });

  it('picking a status key calls setTaskStatus and propagates via onChanged', async () => {
    const onChanged = vi.fn();
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={onChanged} />);

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const group = screen.getByRole('radiogroup', { name: 'Task status' });
    expect(within(group).getByRole('radio', { name: 'Active' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.click(within(group).getByRole('radio', { name: 'Paused' }));

    await waitFor(() => {
      expect(api.setTaskStatus).toHaveBeenCalledWith('pj-alpha', 42, 'paused');
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('reopens a finished task with a status change and retries only a paused one', async () => {
    const { rerender } = render(
      <TaskDetail
        task={{ ...TASK, status: 'complete' }}
        gezels={GEZELS}
        projectName="Alpha"
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Task status' })).getByRole('radio', {
        name: 'Active',
      }),
    );
    await waitFor(() => expect(api.setTaskStatus).toHaveBeenCalledWith('pj-alpha', 42, 'active'));
    expect(api.retryTask).not.toHaveBeenCalled();

    vi.mocked(api.retryTask).mockResolvedValue({ task: TASK, dispatched: true } as never);
    rerender(
      <TaskDetail
        task={{ ...TASK, status: 'paused' }}
        gezels={GEZELS}
        projectName="Alpha"
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Task status' })).getByRole('radio', {
        name: 'Active',
      }),
    );
    await waitFor(() => expect(api.retryTask).toHaveBeenCalledWith('pj-alpha', 42));
  });

  it('offers a system job only the active/paused keys', () => {
    const systemTask = {
      ...TASK,
      origin: { kind: 'system-job', jobId: 'boekwachter-indexing', managedByGezelId: 'noor' },
    } as Task;
    render(
      <TaskDetail task={systemTask} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const group = screen.getByRole('radiogroup', { name: 'Task status' });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((el) => el.textContent),
    ).toEqual(['Active', 'Paused']);
  });

  it('shows a child effective status without independent lifecycle controls', () => {
    const child = {
      ...TASK,
      parentTaskRef: 'pj-alpha/40',
      status: 'active',
      effectiveStatus: 'paused',
    } as Task;
    render(<TaskDetail task={child} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    expect(screen.getByText('paused · follows parent')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Task status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('links a child task to its parent by title in the header', async () => {
    vi.mocked(api.getTaskByRef).mockResolvedValue({
      ...TASK,
      ref: 'pj-alpha/40',
      num: 40,
      title: 'Proof every loaf',
    } as never);
    const opened = vi.fn();
    window.addEventListener('gezel:open-tab', opened);
    try {
      const child = { ...TASK, parentTaskRef: 'pj-alpha/40' } as Task;
      render(<TaskDetail task={child} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

      const link = await screen.findByRole('button', { name: 'Proof every loaf' });
      expect(link.closest('.task-detail-parent')).toHaveTextContent(
        'Part of Proof every loafpj-alpha/40',
      );
      expect(api.getTaskByRef).toHaveBeenCalledWith('pj-alpha/40', expect.any(AbortSignal));

      fireEvent.click(link);
      expect(opened).toHaveBeenCalledTimes(1);
      expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toMatchObject({
        kind: 'task',
        ref: 'pj-alpha/40',
      });
    } finally {
      window.removeEventListener('gezel:open-tab', opened);
    }
  });

  it('falls back to the parent ref when the parent cannot be read', async () => {
    vi.mocked(api.getTaskByRef).mockRejectedValue(new Error('gone'));
    const child = { ...TASK, parentTaskRef: 'pj-alpha/40' } as Task;
    render(<TaskDetail task={child} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    expect(await screen.findByRole('button', { name: 'pj-alpha/40' })).toHaveAttribute(
      'title',
      'View parent task pj-alpha/40',
    );
  });

  it('reassigning to user dispatches setTaskAssignee with kind:user', async () => {
    vi.mocked(api.setTaskAssignee).mockResolvedValue({ ...TASK } as never);
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const selects = screen.getAllByTestId('mock-select');
    const assigneeSelect = selects.find(
      (el) => within(el).queryByRole('option', { name: 'You' }) !== null,
    ) as HTMLSelectElement;
    fireEvent.change(assigneeSelect, { target: { value: '__user' } });

    await waitFor(() => {
      expect(api.setTaskAssignee).toHaveBeenCalledWith('pj-alpha', 42, { kind: 'user' });
    });
  });

  it('shows a system job as managed by its real gezel without a reassignment control', () => {
    const systemTask = {
      ...TASK,
      assignee: { kind: 'user' },
      origin: {
        kind: 'system-job',
        jobId: 'boekwachter-indexing',
        managedByGezelId: 'noor',
      },
    } as Task;
    render(
      <TaskDetail task={systemTask} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('Noor')).toBeInTheDocument();
    expect(screen.getByText('· system-run')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'You' })).not.toBeInTheDocument();
  });

  it('Post note calls appendTaskNote with the editor draft and current step id', async () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    openTaskView();
    await waitFor(() => {
      expect(screen.getByText('Initial findings.')).toBeInTheDocument();
    });

    // Emit a change in the composer (the first editor in the document).
    const editors = screen.getAllByTestId('editor-emit');
    // [0] is the description editor, [1] is the composer, [2..] are notes.
    // Both description and composer would call onChange — we want the composer.
    // Click the composer's emit button (it's the second editor).
    fireEvent.click(editors[1]!);

    fireEvent.click(screen.getByRole('button', { name: /Post note/ }));

    await waitFor(() => {
      expect(api.appendTaskNote).toHaveBeenCalledWith(
        'pj-alpha',
        42,
        expect.objectContaining({ text: 'drafted text', stepId: 's1' }),
      );
    });
  });

  it('autosaves the description with no Save button to press', async () => {
    // The Description editor used to require an explicit Save, and the panel
    // unmounts on a tab switch or step selection — so an edit that was never
    // committed was discarded with no warning. It now autosaves like every
    // other long-form editor in the app.
    const onChanged = vi.fn();
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={onChanged} />);
    openTaskView();

    expect(screen.queryByRole('button', { name: /^Save$/ })).not.toBeInTheDocument();

    // Emit a change in the description editor (first editor).
    const editors = screen.getAllByTestId('editor-emit');
    fireEvent.click(editors[0]!);

    await waitFor(() => {
      expect(api.updateTask).toHaveBeenCalledWith(
        'pj-alpha',
        42,
        expect.objectContaining({ description: 'drafted text' }),
      );
    });
  });

  // The editor's first emission is its re-serialization of the stored text.
  // Treated as an edit, an untouched description read "Unsaved changes".
  it('does not mark an untouched description unsaved when the editor re-serializes it', async () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    openTaskView();
    fireEvent.click(screen.getAllByTestId('editor-reserialize')[0]!);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it('opens a running gezel task on Chat, the first view, and switches to Task', async () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    const views = within(screen.getByRole('group', { name: 'Task view' }));
    const [first, second] = views.getAllByRole('button');
    expect(first).toHaveTextContent(/^Chat/);
    expect(second).toHaveTextContent('Task');
    expect(screen.getByTestId('task-chat-pane')).toBeInTheDocument();
    expect(first).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(second!);

    await waitFor(() => {
      expect(screen.queryByTestId('task-chat-pane')).not.toBeInTheDocument();
    });
    expect(second).toHaveAttribute('aria-pressed', 'true');
    expect(first).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens a draft or a task assigned to the person on Task, where Chat has nothing yet', () => {
    const draft = { ...TASK, status: 'draft' } as unknown as Task;
    const { unmount } = render(
      <TaskDetail task={draft} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />,
    );
    expect(screen.queryByTestId('task-chat-pane')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Description' })).toBeInTheDocument();
    unmount();

    const mine = { ...TASK, assignee: { kind: 'user' } } as Task;
    render(<TaskDetail task={mine} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);
    expect(screen.queryByTestId('task-chat-pane')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Description' })).toBeInTheDocument();
  });

  it('a catalog-craftbook draft shows the Start task button without plan guardrails', async () => {
    const draft = {
      ...TASK,
      status: 'draft',
      sourceCraftbookIds: [{ role: 'main', catalogId: 'code-review', sourceId: 'bundled' }],
    } as unknown as Task;
    vi.mocked(api.activateTask).mockResolvedValue({ ...draft, status: 'active' } as never);
    const onChanged = vi.fn();
    render(<TaskDetail task={draft} gezels={GEZELS} projectName="Alpha" onChanged={onChanged} />);

    expect(screen.getByText('Draft saved')).toBeInTheDocument();
    const start = screen.getByRole('button', { name: 'Start task' });
    // Curated recipes skip the readiness warnings a hand-authored plan gets.
    expect(start).not.toHaveAttribute('title');
    fireEvent.click(start);
    await waitFor(() => {
      expect(api.activateTask).toHaveBeenCalledWith('pj-alpha', 42, false);
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('a hand-authored draft keeps the guardrail warnings on its Review plan button', async () => {
    const draft = { ...TASK, status: 'draft' } as unknown as Task;
    render(<TaskDetail task={draft} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    expect(screen.getByText('Draft saved')).toBeInTheDocument();
    // The thin one-step fixture trips guardrails, shown in the button's hint.
    const start = screen.getByRole('button', { name: 'Review plan' });
    expect(start).toHaveAttribute('title', expect.stringContaining('Before running'));
    fireEvent.click(start);
    expect(screen.getByRole('button', { name: 'Start anyway' })).toBeInTheDocument();
    expect(api.activateTask).not.toHaveBeenCalled();
  });

  // Discard carried a class no stylesheet defined, so it drew as a second
  // filled primary beside Start task.
  it('gives a draft one primary action and keeps Discard inside Details', () => {
    const draft = { ...TASK, status: 'draft' } as unknown as Task;
    render(<TaskDetail task={draft} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    const start = screen.getByRole('button', { name: 'Review plan' });
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const discard = screen.getByRole('button', { name: 'Discard' });
    expect(start).toHaveClass('gz-key', 'gz-key--primary');
    expect(discard).toHaveClass('gz-key');
    expect(discard).not.toHaveClass('gz-key--primary');

    // A draft has no status to set, so no status tray either.
    expect(screen.queryByRole('radiogroup', { name: 'Task status' })).toBeNull();
  });

  it("seats a running task's status keys and assignee in one tray", () => {
    render(<TaskDetail task={TASK} gezels={GEZELS} projectName="Alpha" onChanged={vi.fn()} />);

    expect(screen.queryByRole('radiogroup', { name: 'Task status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const tray = screen.getByRole('group', { name: 'Status and assignee' });
    expect(tray).toHaveClass('gz-tray');
    const status = within(tray).getByRole('radiogroup', { name: 'Task status' });
    // The keys bring no tray of their own into the one that holds them.
    expect(status).not.toHaveClass('gz-tray');
    expect(tray.querySelector('.gz-tray-divider')).not.toBeNull();
  });
});
