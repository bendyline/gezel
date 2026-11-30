import {
  type ActivityStatusResponse,
  type Question,
  type Task,
  isReadyQuestion,
} from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../shared-chat-events.js', () => ({ streamSharedAllChatEvents: async function* () {} }));
vi.mock('./chat-bubbles.js', () => ({
  RenderedMarkdown: ({ markdown }: { markdown: string }) => <p>{markdown}</p>,
}));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'light' }));
const { api } = await import('../api.js');
const { ActivityControl } = await import('./ActivityControl.js');
const { ActivityProvider } = await import('./activity-context.js');
const { openUpdates } = await import('./nav-actions.js');

const question = (id = 'q1', projectId = 'shop'): Question => ({
  id,
  projectId,
  gezelId: 'maya',
  sessionId: `s-${id}`,
  prompt: id === 'q1' ? 'Which discount should we offer?' : 'What should we call it?',
  choices: ['10%', '20%'],
  allowWriteIn: true,
  createdAt: '2026-10-02T12:00:00.000Z',
});
function snapshot(questions: Question[] = [question()]): ActivityStatusResponse {
  const at = '2026-10-02T12:00:00.000Z';
  return {
    at,
    questions,
    items: questions.map((q) => ({
      id: `question:${q.id}`,
      section: isReadyQuestion(q) ? 'ready' : 'needs-you',
      title: q.prompt,
      detail: 'Waiting for your response.',
      projectId: q.projectId,
      gezelId: q.gezelId,
      questionIds: [q.id],
    })),
    queues: {
      at,
      providers: {},
      sessions: [],
      cache: [],
      taskRunner: { pendingCount: 0, pendingByGezel: {}, pendingByProject: {} },
    },
  };
}
async function mount() {
  render(
    <ActivityProvider>
      <ActivityControl />
    </ActivityProvider>,
  );
  const trigger = await screen.findByRole('button', { name: /Activity — .*needs? you/ });
  await userEvent.click(trigger);
  await screen.findAllByRole('textbox');
  return screen.getByRole('dialog', { name: 'What’s going on' });
}
/** Announce a change and run Activity's 150ms coalescing delay on a fake clock. */
async function refresh() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    act(() => window.dispatchEvent(new Event('gezel:config-changed')));
    await act(() => vi.advanceTimersByTimeAsync(180));
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot());
  vi.mocked(api.answerQuestion).mockImplementation(async (id, answer) => ({
    ...question(id),
    answer: { ...answer, at: '2026-10-02T12:01:00Z' },
  }));
});

afterEach(() => vi.unstubAllGlobals());

describe('Activity', () => {
  it('opens Ready ahead of pending advice and follows new destinations without stealing focus on refresh', async () => {
    const finished: Question[] = [1, 2, 3].map((i) => ({
      ...question(`ready-${i}`),
      prompt: `Report ${i} is finished.`,
      intent: { kind: 'task-finished', taskRef: `shop/${i}` },
    }));
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot([question(), ...finished]));
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    const trigger = await screen.findByRole('button', { name: 'Activity — 1 needs you' });
    act(() => openUpdates({ section: 'ready' }));
    const ready = await screen.findByRole('heading', { name: 'Ready 3' });
    await waitFor(() => expect(ready).toHaveFocus());
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.instances.at(-1)).toBe(
      screen.getByRole('region', { name: 'Ready' }),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Needs you 1' }));
    const needs = screen.getByRole('heading', { name: 'Needs you 1' });
    await waitFor(() => expect(needs).toHaveFocus());
    await refresh();
    expect(needs).toHaveFocus();

    act(() => openUpdates({ section: 'ready' }));
    await waitFor(() => expect(ready).toHaveFocus());
    act(() => openUpdates({ section: 'needs-you' }));
    await waitFor(() => expect(needs).toHaveFocus());

    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    await userEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Close Activity' })).toHaveFocus();
  });

  it('keeps the requested section until Activity finishes loading', async () => {
    let finish!: (value: ActivityStatusResponse) => void;
    vi.mocked(api.getActivityStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    act(() => openUpdates({ section: 'ready' }));
    expect(await screen.findByText('Checking your work…')).toBeVisible();
    await act(async () => finish(snapshot()));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ready 0' })).toHaveFocus());
  });

  it('keeps Ready in view as cards load, then releases it when the user scrolls', async () => {
    let resized!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    await mount();
    act(() => openUpdates({ section: 'ready' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ready 0' })).toHaveFocus());
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    scroll.mockClear();
    act(() => resized());
    expect(scroll.mock.instances).toEqual([screen.getByRole('region', { name: 'Ready' })]);

    fireEvent.wheel(screen.getByRole('heading', { name: 'Ready 0' }));
    expect(disconnect).toHaveBeenCalledTimes(1);
    scroll.mockClear();
    await refresh();
    expect(scroll).not.toHaveBeenCalled();
  });

  it('keeps live work visible in the headline while automatic tasks are held', async () => {
    const current = snapshot([]);
    current.items = [
      {
        id: 'live',
        section: 'working',
        title: 'Write a reply',
        detail: 'Working on it.',
        questionIds: [],
      },
      {
        id: 'held',
        section: 'next',
        title: 'Newsletter',
        detail: 'Automatic work is paused.',
        heldByActivity: true,
        questionIds: [],
      },
    ];
    vi.mocked(api.getActivityStatus).mockResolvedValue(current);
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    const trigger = await screen.findByRole('button', {
      name: 'Activity — 1 working · automatic work paused',
    });
    expect(within(trigger).getByText('Working…')).toBeVisible();
    expect(within(trigger).queryByText('Activity')).toBeNull();
    expect(within(trigger).queryByText(/1 working/)).toBeNull();
  });
  it('lists scheduled work under Next without counting it on the key', async () => {
    const current = snapshot([]);
    current.items = [
      {
        id: 'task:default/1',
        section: 'next',
        title: 'Night-shift oversight: project review',
        detail: 'Scheduled for the next Night Shift.',
        taskRef: 'default/1',
        scheduled: true,
        questionIds: [],
      },
    ];
    vi.mocked(api.getActivityStatus).mockResolvedValue(current);
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    const trigger = await screen.findByRole('button', { name: 'Activity — All quiet' });
    expect(trigger).toHaveTextContent('·');
    await userEvent.click(trigger);
    const next = screen.getByRole('region', { name: 'Next' });
    expect(within(next).getByRole('heading', { name: 'Next 1' })).toBeVisible();
    expect(within(next).getByText('Night-shift oversight: project review')).toBeVisible();

    current.items.push({
      id: 'task:shop/2',
      section: 'next',
      title: 'Spring catalog',
      detail: 'Queued. Waiting for its gezel to be free.',
      taskRef: 'shop/2',
      questionIds: [],
    });
    await refresh();
    expect(screen.getByRole('button', { name: 'Activity — 1 waiting or scheduled' })).toBeVisible();
  });
  it('shows every question with answer controls already visible', async () => {
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot([question(), question('q2')]));
    const dialog = await mount();
    expect(within(dialog).getAllByRole('textbox', { name: 'Add a note (optional)' })).toHaveLength(
      2,
    );
    expect(within(dialog).getAllByRole('button', { name: '20%' })).toHaveLength(2);
    expect(within(dialog).queryByRole('button', { name: 'Answer' })).toBeNull();
    expect(within(dialog).getByRole('heading', { name: 'Needs you 2' })).toBeVisible();
  });
  it('keeps text and choices when closed, reopened, and refreshed', async () => {
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Use it through Sunday');
    await userEvent.click(screen.getByRole('button', { name: '20%' }));
    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Activity —/ }));
    await refresh();
    expect(screen.getByRole('textbox')).toHaveValue('Use it through Sunday');
    expect(screen.getByRole('button', { name: '20%' })).toHaveAttribute('aria-pressed', 'true');
  });
  it('preserves question order and the draft when snapshot order changes', async () => {
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot([question(), question('q2')]));
    await mount();
    await userEvent.type(screen.getAllByRole('textbox')[0]!, 'Draft');
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot([question('q2'), question()]));
    await refresh();
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('Draft');
  });
  it('keeps the panel open after answering, removes the count immediately, and ignores stale copies', async () => {
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'A weekend sale');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Activity — All quiet' })).toBeVisible(),
    );
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByText('Answered')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    await refresh();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(api.answerQuestion).toHaveBeenCalledWith('q1', { writeIn: 'A weekend sale' });
  });
  it('keeps the answer available to retry after a failed submission', async () => {
    vi.mocked(api.answerQuestion).mockRejectedValueOnce(new Error('Connection lost'));
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'A weekend sale');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    expect(screen.getByRole('textbox')).toHaveValue('A weekend sale');
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Answered')).toBeVisible();
  });
  it('does not allow a second submission after closing during an in-flight answer', async () => {
    let finish!: (question: Question) => void;
    vi.mocked(api.answerQuestion).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Weekend sale');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    await userEvent.click(screen.getByRole('button', { name: /Activity —/ }));
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(api.answerQuestion).toHaveBeenCalledTimes(1);
    await act(async () =>
      finish({ ...question(), answer: { writeIn: 'Weekend sale', at: '2026-10-02T12:01:00Z' } }),
    );
    expect(await screen.findByText('Answered')).toBeVisible();
  });
  it('opens project questions in this panel and preserves other project drafts', async () => {
    vi.mocked(api.getActivityStatus).mockResolvedValue(
      snapshot([question(), question('q2', 'cafe')]),
    );
    await mount();
    await userEvent.type(screen.getAllByRole('textbox')[0]!, 'Shop draft');
    act(() => openUpdates({ projectId: 'cafe' }));
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveTextContent('What should we call it?');
    await userEvent.click(screen.getByRole('button', { name: 'Show all projects' }));
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('Shop draft');
  });
  it('retains last known work and exposes refresh failures instead of reporting idle', async () => {
    await mount();
    vi.mocked(api.getActivityStatus).mockRejectedValue(new Error('Offline'));
    await refresh();
    expect(screen.getByRole('button', { name: 'Activity — Status unavailable' })).toBeVisible();
    expect(screen.getByText('Status could not be refreshed.')).toBeVisible();
    expect(screen.getByRole('textbox')).toBeVisible();
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot());
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Status could not be refreshed.')).toBeNull());
  });
  it('returns keyboard focus to Activity when Escape closes the panel', async () => {
    await mount();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /Activity —/ })).toHaveFocus();
  });
  it('keeps one-click choices direct and preserves the meaning of Skip', async () => {
    const choice = { ...question(), allowWriteIn: false };
    vi.mocked(api.getActivityStatus).mockResolvedValue(snapshot([choice, question('q2')]));
    await mount();
    const first = document.getElementById('activity-question-q1')!;
    expect(within(first).queryByRole('button', { name: 'Submit' })).toBeNull();
    await userEvent.click(within(first).getByRole('button', { name: '20%' }));
    expect(api.answerQuestion).toHaveBeenCalledWith('q1', { selectedChoices: [1] });
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(api.answerQuestion).toHaveBeenCalledWith('q2', { silentSkip: true });
    expect(screen.getByRole('dialog')).toBeVisible();
  });
});

describe('Activity human steps without a question card', () => {
  const task = (): Task =>
    ({
      ref: 'shop/1',
      projectId: 'shop',
      num: 1,
      title: 'Autumn newsletter',
      status: 'active',
      assignee: { kind: 'user' },
      activeStepId: 'brief',
      craftbook: {
        id: 'newsletter',
        name: 'Newsletter',
        steps: [
          {
            id: 'brief',
            name: 'Choose the offer',
            description: 'Tell Maya which offer to feature.',
            createdAt: '2026-10-02T12:00:00Z',
            lastActivatedAt: '2026-10-02T12:00:00Z',
          },
          {
            id: 'write',
            name: 'Write the newsletter',
            assignee: { kind: 'gezel', gezelId: 'maya' },
            createdAt: '2026-10-02T12:00:00Z',
          },
        ],
      },
      createdAt: '2026-10-02T12:00:00Z',
      updatedAt: '2026-10-02T12:00:00Z',
    }) as Task;
  beforeEach(() => {
    const current = snapshot([]);
    current.items = [
      {
        id: 'task:shop/1',
        section: 'needs-you',
        title: 'Autumn newsletter',
        detail: 'Your step is ready. Open the task to continue.',
        taskRef: 'shop/1',
        projectId: 'shop',
        questionIds: [],
      },
    ];
    vi.mocked(api.getActivityStatus).mockResolvedValue(current);
    vi.mocked(api.getTaskByRef).mockResolvedValue(task());
    vi.mocked(api.appendTaskNote).mockResolvedValue({ note: { id: 'note-1' } } as never);
    vi.mocked(api.completeTaskStep).mockResolvedValue({
      task: { ...task(), activeStepId: 'write' },
    });
  });
  it('shows the step and saves direction before advancing, with no navigation required', async () => {
    const dialog = await mount();
    expect(within(dialog).getByText('Current step: Choose the offer')).toBeVisible();
    expect(within(dialog).getByText('Tell Maya which offer to feature.')).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Open task' })).toBeNull();
    expect(within(dialog).queryByText(/Open the task to continue/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue task' })).toBeDisabled();
    await userEvent.type(
      screen.getByRole('textbox', { name: 'What should happen next?' }),
      'Use a 20% weekend offer.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Next step: Write the newsletter');
    expect(api.appendTaskNote).toHaveBeenCalledWith('shop', 1, {
      text: 'Use a 20% weekend offer.',
      stepId: 'brief',
    });
    expect(api.completeTaskStep).toHaveBeenCalledWith('shop', 1, 'brief');
    expect(vi.mocked(api.appendTaskNote).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api.completeTaskStep).mock.invocationCallOrder[0]!,
    );
    expect(dialog).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    await refresh();
    expect(screen.queryByRole('button', { name: 'Continue task' })).toBeNull();
  });
  it.each(['task', 'step'] as const)(
    'shows the %s assignment expectation ahead of general prose',
    async (scope) => {
      const current = task();
      const instructions = 'Add the launch date to the description, then confirm it here.';
      current.assignee = {
        kind: 'user',
        instructions: scope === 'task' ? instructions : 'General task instructions',
      };
      if (scope === 'step') current.craftbook.steps[0]!.assignee = { kind: 'user', instructions };
      vi.mocked(api.getTaskByRef).mockResolvedValue(current);
      const dialog = await mount();
      expect(within(dialog).getByText(instructions)).toBeVisible();
      expect(within(dialog).queryByText('Tell Maya which offer to feature.')).toBeNull();
      expect(within(dialog).queryByText('General task instructions')).toBeNull();
      expect(
        within(dialog).getByRole('textbox', { name: 'What should happen next?' }),
      ).toBeVisible();
    },
  );

  it.each([
    ['Pause task', 'paused', 'Task paused. You can resume it later.'],
    ['Cancel task', 'canceled', 'Task canceled. Its notes and files are kept.'],
  ] as const)(
    'can %s above the textbox without submitting a direction',
    async (label, status, receipt) => {
      vi.mocked(api.setTaskStatus).mockResolvedValue({ ...task(), status });
      const dialog = await mount();
      const button = within(dialog).getByRole('button', { name: label });
      const textbox = within(dialog).getByRole('textbox');
      expect(
        button.compareDocumentPosition(textbox) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await userEvent.click(button);
      expect(await screen.findByRole('status')).toHaveTextContent(receipt);
      expect(api.setTaskStatus).toHaveBeenCalledWith('shop', 1, status);
      expect(api.appendTaskNote).not.toHaveBeenCalled();
      expect(api.completeTaskStep).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(dialog).toBeVisible();
    },
  );

  it('keeps the draft after a failed pause and when the task is later resumed', async () => {
    vi.mocked(api.setTaskStatus)
      .mockRejectedValueOnce(new Error('Could not pause the task'))
      .mockResolvedValueOnce({ ...task(), status: 'paused' });
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Keep the subscriber offer');
    await userEvent.click(screen.getByRole('button', { name: 'Pause task' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not pause');
    expect(screen.getByRole('textbox')).toHaveValue('Keep the subscriber offer');
    expect(screen.getByRole('button', { name: 'Continue task' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Pause task' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Task paused');
    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    // The task has been resumed elsewhere, without advancing this human step.
    vi.mocked(api.getTaskByRef).mockResolvedValue(task());
    await userEvent.click(screen.getByRole('button', { name: /Activity —/ }));
    expect(await screen.findByRole('textbox')).toHaveValue('Keep the subscriber offer');
    expect(screen.getByRole('button', { name: 'Continue task' })).toBeEnabled();
  });

  it('blocks competing actions while a cancel request is pending', async () => {
    let finish!: (task: Task) => void;
    vi.mocked(api.setTaskStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
    expect(screen.getByRole('button', { name: 'Canceling…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pause task' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue task' })).toBeDisabled();
    expect(screen.getByRole('textbox')).toBeDisabled();
    await act(async () => finish({ ...task(), status: 'canceled' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Task canceled');
    expect(api.setTaskStatus).toHaveBeenCalledTimes(1);
    expect(api.completeTaskStep).not.toHaveBeenCalled();
  });

  it('keeps direction through close, refresh, and reopen', async () => {
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Only for subscribers');
    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    await refresh();
    await userEvent.click(screen.getByRole('button', { name: /Activity —/ }));
    expect(await screen.findByRole('textbox')).toHaveValue('Only for subscribers');
  });
  it('keeps the draft and retries completion without duplicating its saved note', async () => {
    vi.mocked(api.completeTaskStep).mockRejectedValueOnce(new Error('Connection lost'));
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    expect(screen.getByRole('textbox')).toHaveValue('Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Next step');
    expect(api.appendTaskNote).toHaveBeenCalledTimes(1);
    expect(api.completeTaskStep).toHaveBeenCalledTimes(2);
  });
  it('shows a completion check failure and updates the saved direction on retry', async () => {
    vi.mocked(api.completeTaskStep).mockResolvedValueOnce({
      task: task(),
      gate: {
        decision: 'reject',
        message: 'Choose an offer first.',
        attempt: 1,
        maxAttempts: 3,
        paused: false,
      },
    });
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Start the newsletter');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose an offer first.');
    expect(screen.queryByRole('status')).toBeNull();
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Next step');
    expect(api.updateTaskNote).toHaveBeenCalledWith('shop', 1, 'note-1', { text: 'Use 20%' });
    expect(api.appendTaskNote).toHaveBeenCalledTimes(1);
  });
  it('does not advance if saving the direction fails', async () => {
    vi.mocked(api.appendTaskNote).mockRejectedValueOnce(new Error('Could not save your direction'));
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
    expect(api.completeTaskStep).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('Use 20%');
  });
  it('refuses a stale step before writing or advancing anything', async () => {
    await mount();
    vi.mocked(api.getTaskByRef).mockResolvedValue({ ...task(), activeStepId: 'write' });
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This step has changed');
    expect(api.appendTaskNote).not.toHaveBeenCalled();
    expect(api.completeTaskStep).not.toHaveBeenCalled();
  });
  it('shows the next human step with a fresh textbox when the snapshot changes', async () => {
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'The previous direction');
    const nextTask = task();
    nextTask.activeStepId = 'write';
    nextTask.craftbook.steps[1]!.assignee = { kind: 'user' };
    vi.mocked(api.getTaskByRef).mockResolvedValue(nextTask);
    const nextSnapshot = snapshot([]);
    nextSnapshot.at = '2026-10-02T12:01:00Z';
    nextSnapshot.items = [
      {
        id: 'task:shop/1',
        section: 'needs-you',
        title: nextTask.title,
        detail: 'Waiting for your direction.',
        taskRef: nextTask.ref,
        projectId: nextTask.projectId,
        questionIds: [],
      },
    ];
    vi.mocked(api.getActivityStatus).mockResolvedValue(nextSnapshot);
    await refresh();
    expect(await screen.findByText('Current step: Write the newsletter')).toBeVisible();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
  it('prevents resubmission after closing during continuation', async () => {
    let finish!: (result: { task: Task }) => void;
    vi.mocked(api.completeTaskStep).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    await userEvent.type(screen.getByRole('textbox'), 'Use 20%');
    await userEvent.click(screen.getByRole('button', { name: 'Continue task' }));
    await waitFor(() => expect(api.completeTaskStep).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'Close Activity' }));
    await userEvent.click(screen.getByRole('button', { name: /Activity —/ }));
    expect(await screen.findByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continuing…' })).toBeDisabled();
    await act(async () =>
      finish({ task: { ...task(), status: 'complete', activeStepId: undefined } }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('This task is complete');
    expect(api.completeTaskStep).toHaveBeenCalledTimes(1);
  });
});

describe('Activity crew rows', () => {
  it.each([1, 4])(
    'names %i background workers before the panel opens, without chat sessions',
    async (count) => {
      const current = snapshot([]);
      const crew = ['Saara', 'Maya', 'Liesel', 'Dejan'].slice(0, count);
      const active = [...crew, 'Saara'].map((name) => ({
        gezelId: name.toLowerCase(),
        projectId: 'shop',
        job: 'Indexing e2e/document-import.spec.ts',
        runningForMs: 12_000,
      }));
      current.queues.providers = {
        'llama-cpp': {
          running: active.length,
          queuedInteractive: 0,
          queuedBackground: 1,
          concurrency: active.length,
          active,
          pending: [{ id: 1, lane: 'background', gezelId: 'noor', waitedMs: 1000 }],
        },
      };
      current.items = [
        {
          id: 'background:running',
          section: 'working',
          title: 'Background work',
          detail: `${active.length} background operations running.`,
          questionIds: [],
        },
      ];
      vi.mocked(api.getActivityStatus).mockResolvedValue(current);
      vi.mocked(api.listGezels).mockResolvedValue({
        gezels: [...crew, 'Noor'].map((name) => ({ id: name.toLowerCase(), name })),
      } as never);
      render(
        <ActivityProvider>
          <ActivityControl />
        </ActivityProvider>,
      );

      const trigger = await screen.findByRole('button', {
        name: `Activity — 1 working · ${crew.join(', ')}`,
      });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(trigger).getByText('Saara')).toBeVisible();
      expect(trigger.querySelectorAll('.activity-control-avatar')).toHaveLength(Math.min(3, count));
      expect(within(trigger).queryByText('Activity')).toBeNull();
      expect(within(trigger).queryByText('1 working')).toBeNull();
      expect(trigger).not.toHaveAccessibleName(/Noor/);
      if (count > 1) expect(within(trigger).getByText(`+${count - 1}`)).toBeVisible();
      else expect(within(trigger).queryByText(/^\+/)).toBeNull();

      await userEvent.click(trigger);
      const working = screen.getByRole('region', { name: 'Working' });
      expect(within(working).getAllByText('Saara')).toHaveLength(2);
      expect(within(trigger).getByText('Saara')).toBeVisible();

      current.items = [];
      current.queues.providers = {};
      await refresh();
      expect(trigger).toHaveAccessibleName('Activity — All quiet');
      expect(trigger.querySelector('.activity-control-avatar')).toBeNull();
    },
  );

  function crewSnapshot(): ActivityStatusResponse {
    const current = snapshot([]);
    current.queues.providers = {
      mlx: {
        running: 1,
        queuedInteractive: 2,
        queuedBackground: 0,
        concurrency: 2,
        maxConcurrency: 1,
        active: [
          {
            sessionId: 's-run',
            gezelId: 'maya',
            projectId: 'shop',
            job: 'shop/1 · write',
            runningForMs: 12_000,
          },
        ],
        pending: [
          {
            id: 7,
            lane: 'interactive',
            sessionId: 's-wait-a',
            gezelId: 'maya',
            projectId: 'shop',
            waitedMs: 4_000,
          },
          {
            id: 8,
            lane: 'interactive',
            sessionId: 's-wait-b',
            gezelId: 'maya',
            projectId: 'shop',
            waitedMs: 2_000,
          },
        ],
      },
    };
    current.items = [
      {
        id: 'task:shop/1',
        section: 'working',
        title: 'Autumn newsletter',
        detail: 'Working on it.',
        projectId: 'shop',
        gezelId: 'maya',
        taskRef: 'shop/1',
        sessionId: 's-run',
        questionIds: [],
      },
      {
        id: 'session:s-wait-a',
        section: 'next',
        title: 'Draft the welcome email',
        detail: 'Waiting for a free model slot.',
        projectId: 'shop',
        gezelId: 'maya',
        sessionId: 's-wait-a',
        questionIds: [],
      },
      {
        id: 'session:s-wait-b',
        section: 'next',
        title: 'Summarize the reviews',
        detail: 'Waiting for a free model slot.',
        projectId: 'shop',
        gezelId: 'maya',
        sessionId: 's-wait-b',
        questionIds: [],
      },
      {
        id: 'task:shop/2',
        section: 'next',
        title: 'Spring catalog',
        detail: 'Scheduled for the next Night Shift.',
        projectId: 'shop',
        taskRef: 'shop/2',
        questionIds: [],
      },
    ];
    return current;
  }
  async function openCrew() {
    vi.mocked(api.getActivityStatus).mockResolvedValue(crewSnapshot());
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'maya', name: 'Maya', role: 'Writer' }],
    } as never);
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    const trigger = await screen.findByRole('button', { name: 'Activity — 1 working · Maya' });
    expect(within(trigger).getByText('Maya')).toBeVisible();
    expect(within(trigger).queryByText('Activity')).toBeNull();
    expect(within(trigger).queryByText('1 working')).toBeNull();
    expect(trigger.querySelector('.activity-control-avatar')).not.toBeNull();
    await userEvent.click(trigger);
    return screen.getByRole('dialog', { name: 'What’s going on' });
  }

  it('lists the running gezel under Working with Stop, once', async () => {
    const dialog = await openCrew();
    const working = within(dialog).getByRole('region', { name: 'Working' });
    const stop = await within(working).findByRole('button', { name: 'Stop active chat with Maya' });
    expect(within(working).getByText(/Autumn newsletter/)).toBeVisible();
    expect(
      within(working).getByRole('button', { name: 'View task details for Autumn newsletter' }),
    ).toBeVisible();
    // The row stands in for the activity entry instead of repeating it.
    expect(within(working).queryByRole('button', { name: 'View task details' })).toBeNull();
    await userEvent.click(stop);
    expect(api.cancelChatSessionTurn).toHaveBeenCalledWith('s-run', { stopTask: true });
  });

  it('lists waiting gezels under Next with reorder and cancel, before scheduled work', async () => {
    const dialog = await openCrew();
    const next = within(dialog).getByRole('region', { name: 'Next' });
    const up = within(next).getAllByRole('button', { name: 'Move up' });
    const down = within(next).getAllByRole('button', { name: 'Move down' });
    expect(up).toHaveLength(2);
    expect(up[0]).toBeDisabled();
    expect(down[1]).toBeDisabled();
    expect(within(next).getByText(/Draft the welcome email/)).toBeVisible();
    expect(within(next).queryByText('Waiting for a free model slot.')).toBeNull();
    expect(within(next).getByText('Spring catalog')).toBeVisible();
    await userEvent.click(down[0]!);
    expect(api.moveProviderQueueItem).toHaveBeenCalledWith('mlx', 7, 'down');
    await userEvent.click(within(next).getAllByRole('button', { name: 'Cancel queued turn' })[1]!);
    expect(api.cancelProviderQueueItem).toHaveBeenCalledWith('mlx', 8);
  });
});

describe('Activity — a request is one row', () => {
  it('shows its tracker and opens the thread it was asked in', async () => {
    const base = snapshot([]);
    const track = {
      key: 'mees-thread@2026-10-02T11:58:00.000Z',
      sessionId: 'mees-thread',
      projectId: 'default',
      at: '2026-10-02T11:58:00.000Z',
      summary: 'Make my October invoices',
      kind: 'work' as const,
      leadGezelId: 'maya',
      stop: 'making' as const,
      state: 'working' as const,
      line: { gezelId: 'maya', doing: 'is drafting the invoices' },
      taskRefs: ['shop/1'],
      liveSessionIds: ['step-draft'],
      crew: [],
      questionIds: [],
    };
    const current = {
      ...base,
      items: [
        {
          id: `request:${track.key}`,
          section: 'working' as const,
          title: track.summary,
          detail: 'Drafting the invoices.',
          projectId: 'default',
          sessionId: 'mees-thread',
          taskRef: 'shop/1',
          gezelId: 'maya',
          questionIds: [],
          requestKey: track.key,
        },
      ],
      requests: [track],
    };
    vi.mocked(api.getActivityStatus).mockResolvedValue(current);
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Activity/ }));
    const dialog = await screen.findByRole('dialog', { name: 'What’s going on' });
    const tracker = await within(dialog).findByTestId('request-tracker');
    expect(within(tracker).getByText('Making it')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Open chat' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'View task details' })).toBeNull();

    // One request can have several cloud turns; repeated jobs by the same
    // gezel must not inflate the crew count or add duplicate portraits.
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: ['saara', 'maya', 'liesel', 'dejan'].map((id) => ({
        id,
        name: id[0]!.toUpperCase() + id.slice(1),
      })),
    } as never);
    current.queues.providers = {
      copilot: {
        running: 5,
        queuedInteractive: 0,
        queuedBackground: 0,
        concurrency: 5,
        active: ['saara', 'maya', 'liesel', 'dejan', 'saara'].map((gezelId, i) => ({
          gezelId,
          sessionId: `parallel-${i}`,
          runningForMs: 1000,
        })),
        pending: [],
      },
    };
    track.liveSessionIds = current.queues.providers.copilot!.active.map((row) => row.sessionId!);
    act(() => window.dispatchEvent(new Event('gezel:gezels-changed')));
    await refresh();
    const trigger = await screen.findByRole('button', {
      name: 'Activity — 1 working · Saara, Maya, Liesel, Dejan',
    });
    expect(within(trigger).getByText('Saara')).toBeVisible();
    expect(within(trigger).getByText('+3')).toBeVisible();
    expect(trigger.querySelectorAll('.activity-control-avatar')).toHaveLength(3);
    expect(within(trigger).queryByText('Activity')).toBeNull();
  });

  // 2026-11-29: a 167-part review read "0 of 167 done" under Working, with a
  // stopped run from another day under Next, and nothing said which part ran.
  it('names the part under way, and lists the parts still to start under Next', async () => {
    const base = snapshot([]);
    const part = (n: number) => ({ taskRef: `docblocks/${n}`, title: `Review batch ${n - 20}` });
    const track = {
      key: 'hieu-thread@2026-11-29T16:14:42.768Z',
      sessionId: 'hieu-thread',
      projectId: 'docblocks',
      at: '2026-11-29T16:14:42.768Z',
      summary: 'Pull Request Review',
      kind: 'work' as const,
      leadGezelId: 'koray',
      stop: 'making' as const,
      state: 'working' as const,
      line: { gezelId: 'koray', doing: 'is working through it in parts' },
      taskRefs: ['docblocks/20', 'docblocks/21', 'docblocks/22'],
      parts: { done: 0, total: 167, now: [part(21)], next: [22, 23, 24].map(part), queued: 166 },
      liveSessionIds: ['batch-1'],
      crew: [],
      questionIds: [],
    };
    vi.mocked(api.getActivityStatus).mockResolvedValue({
      ...base,
      items: [
        {
          id: `request:${track.key}`,
          section: 'working' as const,
          title: track.summary,
          detail: 'Working through it in parts.',
          projectId: 'docblocks',
          sessionId: 'hieu-thread',
          taskRef: 'docblocks/20',
          gezelId: 'koray',
          questionIds: [],
          requestKey: track.key,
        },
        {
          id: `request-next:${track.key}`,
          section: 'next' as const,
          title: track.summary,
          detail: '166 parts still to start.',
          projectId: 'docblocks',
          taskRef: 'docblocks/20',
          gezelId: 'koray',
          questionIds: [],
          upNextFor: track.key,
        },
      ],
      requests: [track],
    });
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Activity/ }));
    const dialog = await screen.findByRole('dialog', { name: 'What’s going on' });
    const working = within(dialog).getByRole('region', { name: 'Working' });
    expect(within(working).getByTestId('request-tracker-now')).toHaveTextContent(
      'NowReview batch 1',
    );
    const next = within(dialog).getByRole('region', { name: 'Next' });
    expect(within(next).queryByTestId('request-tracker')).toBeNull();
    const parts = within(next).getByTestId('activity-up-next-parts');
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Review batch 2', 'Review batch 3', 'Review batch 4']);
    expect(within(next).getByText('and 163 more after these')).toBeVisible();
    expect(
      within(next).getByRole('button', { name: 'View task details for Pull Request Review' }),
    ).toBeInTheDocument();
  });
});

// The panel once stacked four-line entries and full cards at one weight:
// sixteen things ran three screens deep, with the results at the bottom
// under every scheduled job.
describe('Activity reads as rows, with what is for the person first', () => {
  async function openPanel(current: ActivityStatusResponse) {
    vi.mocked(api.getActivityStatus).mockResolvedValue(current);
    render(
      <ActivityProvider>
        <ActivityControl />
      </ActivityProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Activity —/ }));
    return screen.findByRole('dialog', { name: 'What’s going on' });
  }
  const openFold = (region: HTMLElement, label: string) => {
    const fold = within(region).getByText(label).closest('details')!;
    act(() => {
      fold.open = true;
    });
    return fold;
  };

  it('orders the sections: decisions, running, waiting, results', async () => {
    const dialog = await openPanel(snapshot());
    expect(
      within(dialog)
        .getAllByRole('region')
        .map((region) => region.getAttribute('aria-label')),
    ).toEqual(['Needs you', 'Working', 'Next', 'Ready']);
  });

  it('folds a long schedule into one line and leaves a short one in view', async () => {
    const current = snapshot([]);
    const scheduled = (n: number) => ({
      id: `task:shop/${n}`,
      section: 'next' as const,
      title: `Nightly job ${n}`,
      detail: `Scheduled · 2026-10-0${n + 2}T06:00:00.000Z`,
      taskRef: `shop/${n}`,
      scheduled: true,
      questionIds: [],
    });
    current.items = [1, 2, 3, 4].map(scheduled);
    const dialog = await openPanel(current);
    const next = within(dialog).getByRole('region', { name: 'Next' });
    expect(within(next).getByRole('heading', { name: 'Next 4' })).toBeVisible();
    expect(within(next).getByText('Nightly job 1')).not.toBeVisible();
    const fold = openFold(next, 'Scheduled for later');
    expect(within(fold).getByText('4')).toBeVisible();
    expect(within(next).getByText('Nightly job 4')).toBeVisible();
    // A row says when, not "Scheduled · <timestamp>".
    expect(within(next).queryByText(/2026-10-0/)).toBeNull();
    await userEvent.click(
      within(next).getByRole('button', { name: 'View task details for Nightly job 2' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    current.items = [1, 2].map(scheduled);
    await userEvent.click(screen.getByRole('button', { name: /^Activity —/ }));
    await refresh();
    const short = screen.getByRole('region', { name: 'Next' });
    expect(within(short).queryByText('Scheduled for later')).toBeNull();
    expect(within(short).getByText('Nightly job 2')).toBeVisible();
  });

  it('shows finished work as one row with Open, and puts it away without losing it', async () => {
    const finished: Question = {
      ...question('ready-1'),
      prompt: '**Autumn flyer** is finished.\n\n- **`out/flyer.pdf`**\n- `notes.md`',
      taskRef: 'shop/1',
      referencedFiles: [{ kind: 'artifact', path: 'out/flyer.pdf' }],
      choices: ['Dismiss'],
      intent: { kind: 'task-finished', taskRef: 'shop/1' },
    };
    vi.mocked(api.answerQuestion).mockImplementationOnce(async (_id, answer) => ({
      ...finished,
      answer: { ...answer, at: '2026-10-02T12:01:00Z' },
    }));
    const dialog = await openPanel(snapshot([finished]));
    const ready = within(dialog).getByRole('region', { name: 'Ready' });
    expect(within(ready).getByText('Autumn flyer')).toBeVisible();
    expect(within(ready).getByText('flyer.pdf')).toBeVisible();
    expect(within(ready).getByText('+1 more')).toBeVisible();
    expect(within(ready).getByRole('button', { name: 'Open' })).toBeVisible();
    expect(
      within(ready).getByRole('button', { name: 'Open the chat for Autumn flyer' }),
    ).toBeVisible();
    // The card's task strip, status chip and second sentence are gone.
    expect(within(ready).queryByText(/is finished/)).toBeNull();
    expect(within(ready).queryByRole('button', { name: 'Open task' })).toBeNull();

    await userEvent.click(within(ready).getByRole('button', { name: 'Dismiss Autumn flyer' }));
    expect(api.answerQuestion).toHaveBeenCalledWith('ready-1', { selectedChoices: [0] });
    expect(screen.getByRole('dialog')).toBeVisible();
    await waitFor(() => expect(within(ready).queryByRole('button', { name: 'Open' })).toBeNull());
    // Put away means gone: no "Answered Dismiss" left behind in its place.
    expect(within(ready).queryByText('Autumn flyer')).toBeNull();
    expect(within(ready).queryByText('Answered')).toBeNull();
    expect(within(ready).queryByText('Dismiss')).toBeNull();
    await waitFor(() =>
      expect(within(ready).getByRole('heading', { name: 'Ready 0' })).toHaveFocus(),
    );
  });

  it('lets a dismissed paused-task card leave the panel', async () => {
    const paused: Question = {
      ...question('paused-2'),
      sessionId: '',
      prompt: '"Autumn newsletter" stopped at "Write it". Open the task to see what happened.',
      choices: ['Dismiss', 'Try again'],
      allowWriteIn: false,
      taskRef: 'shop/1',
      intent: { kind: 'task-paused', taskRef: 'shop/1', reason: 'gate_exhausted' },
    };
    vi.mocked(api.getTaskByRef).mockResolvedValue({
      ref: 'shop/1',
      title: 'Autumn newsletter',
      status: 'paused',
    } as Task);
    vi.mocked(api.answerQuestion).mockImplementationOnce(async (_id, answer) => ({
      ...paused,
      answer: { ...answer, at: '2026-10-02T12:01:00Z' },
    }));
    const dialog = await openPanel(snapshot([paused]));
    const needs = within(dialog).getByRole('region', { name: 'Needs you' });
    await userEvent.click(await within(needs).findByRole('button', { name: 'Dismiss' }));
    expect(api.answerQuestion).toHaveBeenCalledWith('paused-2', { selectedChoices: [0] });
    await waitFor(() =>
      expect(within(needs).queryByRole('button', { name: 'Try again' })).toBeNull(),
    );
    expect(within(needs).queryByText('Answered')).toBeNull();
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('keeps what was finished earlier on record under Ready, outside its count', async () => {
    const current = snapshot([]);
    current.earlier = [
      {
        key: 'thread@2026-10-01T09:00:00.000Z',
        sessionId: 'thread',
        projectId: 'shop',
        at: '2026-10-01T09:00:00.000Z',
        summary: 'Make a price list for the autumn range',
        title: 'Price list',
        kind: 'work',
        stop: 'ready',
        state: 'ready',
        taskRefs: ['shop/3'],
        liveSessionIds: [],
        crew: [],
        deliverable: {
          kind: 'artifact',
          path: 'prices/price-list.xlsx',
          modifiedAt: '2026-10-01T09:20:00.000Z',
        },
        questionIds: [],
      },
    ];
    const dialog = await openPanel(current);
    const ready = within(dialog).getByRole('region', { name: 'Ready' });
    expect(within(ready).getByRole('heading', { name: 'Ready 0' })).toBeVisible();
    expect(within(ready).getByText('New results will appear here.')).toBeVisible();
    expect(within(ready).getByText('Price list')).not.toBeVisible();
    openFold(ready, 'Finished earlier');
    expect(within(ready).getByText('Price list')).toBeVisible();
    expect(within(ready).getByText('price-list.xlsx')).toBeVisible();
    await userEvent.click(within(ready).getByRole('button', { name: 'Open Price list' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists a request once and stops its running work from its own row', async () => {
    const base = snapshot([]);
    const track = {
      key: 'mees-thread@2026-10-02T11:58:00.000Z',
      sessionId: 'mees-thread',
      projectId: 'default',
      at: '2026-10-02T11:58:00.000Z',
      summary: 'Make my October invoices',
      kind: 'work' as const,
      leadGezelId: 'mees',
      stop: 'making' as const,
      state: 'working' as const,
      line: { gezelId: 'mees', doing: 'is drafting the invoices' },
      taskRefs: ['shop/1'],
      liveSessionIds: ['step-draft'],
      crew: ['maya'],
      questionIds: [],
    };
    base.queues.providers = {
      mlx: {
        running: 1,
        queuedInteractive: 0,
        queuedBackground: 0,
        concurrency: 1,
        active: [
          {
            sessionId: 'step-draft',
            gezelId: 'maya',
            projectId: 'shop',
            job: 'shop/1 · draft',
            runningForMs: 9_000,
          },
        ],
        pending: [],
      },
    };
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [
        { id: 'maya', name: 'Maya', role: 'Writer' },
        { id: 'mees', name: 'Mees', role: 'Meester' },
      ],
    } as never);
    const dialog = await openPanel({
      ...base,
      items: [
        {
          id: `request:${track.key}`,
          section: 'working',
          title: track.summary,
          detail: 'Drafting the invoices.',
          projectId: 'default',
          sessionId: 'mees-thread',
          taskRef: 'shop/1',
          gezelId: 'mees',
          questionIds: [],
          requestKey: track.key,
        },
      ],
      requests: [track],
    });
    const working = within(dialog).getByRole('region', { name: 'Working' });
    expect(await within(working).findByTestId('request-tracker')).toBeVisible();
    // The engine's row for the step session ("Maya · shop/1 · draft") is not
    // listed beside the tracker that already stands for it.
    expect(within(working).queryByRole('button', { name: /Stop active chat/ })).toBeNull();
    expect(within(working).queryByText(/shop\/1 · draft/)).toBeNull();
    await userEvent.click(
      within(working).getByRole('button', { name: 'Stop work on Make my October invoices' }),
    );
    expect(api.cancelChatSessionTurn).toHaveBeenCalledWith('step-draft', { stopTask: true });
  });

  it('says where paused work stopped once, beside the title and the way in', async () => {
    const paused: Question = {
      ...question('paused-1'),
      sessionId: '',
      prompt:
        '"Autumn newsletter" stopped at "Write it". The work didn\'t pass its checks after several tries. Open the task to see what happened.',
      choices: ['Dismiss'],
      allowWriteIn: false,
      taskRef: 'shop/1',
      intent: { kind: 'task-paused', taskRef: 'shop/1', reason: 'gate_exhausted' },
    };
    vi.mocked(api.getTaskByRef).mockResolvedValue({
      ref: 'shop/1',
      title: 'Autumn newsletter',
      status: 'paused',
    } as Task);
    const dialog = await openPanel(snapshot([paused]));
    const needs = within(dialog).getByRole('region', { name: 'Needs you' });
    expect(
      await within(needs).findByText(
        'Stopped at "Write it". The work didn\'t pass its checks after several tries.',
      ),
    ).toBeVisible();
    expect(await within(needs).findByText('Autumn newsletter')).toBeVisible();
    // The way in is a key between the two moves, not a link in the title line.
    expect(within(needs).getAllByRole('button', { name: 'Open task' })).toHaveLength(1);
    const keys = within(needs)
      .getAllByRole('button')
      .map((key) => key.textContent)
      .filter((name) => name === 'Try again' || name === 'Open task' || name === 'Dismiss');
    expect(keys).toEqual(['Try again', 'Open task', 'Dismiss']);
  });
});
