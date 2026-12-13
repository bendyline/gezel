import { OFFLINE_RUNTIME_CAPABILITIES, type Task, initialPoppetjeForGezel } from '@bendyline/gezel';
import { GezelApiError } from '@bendyline/gezel-client';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_RAIL_MIN_SPLIT_PX, ChatReferences } from './ChatReferences.js';
import { DeliverableCard } from './DeliverableCard.js';

const apiMocks = vi.hoisted(() => ({
  getTaskByRef: vi.fn(),
  getConfig: vi.fn(),
  listGezels: vi.fn(),
  listTaskNotes: vi.fn(),
  getTaskOutputs: vi.fn(),
  setTaskStatus: vi.fn(),
  previewReference: vi.fn(),
  fetchProjectArtifactBlob: vi.fn(),
  fetchProjectWorkspaceBlob: vi.fn(),
  fetchDocumentBlob: vi.fn(),
  fetchProjectThumbnail: vi.fn(),
  readProjectArtifact: vi.fn(),
  readDocument: vi.fn(),
  readProjectWorkspaceFile: vi.fn(),
  getProjectSkills: vi.fn(),
  getProjectImportsPending: vi.fn(),
}));

vi.mock('../api.js', () => ({ api: apiMocks }));

// The global-HTML preview test exercises the inert source-code branch, not
// Squisq itself. Mounting the real EditorShell starts Monaco's uncancellable
// dynamic import, which can outlive this jsdom environment and race teardown.
vi.mock('@bendyline/squisq-editor-react', () => ({
  EditorShell: ({
    initialMarkdown,
    fileName,
    readOnly,
    showFormattingControls,
  }: {
    initialMarkdown: string;
    fileName?: string;
    readOnly?: boolean;
    showFormattingControls?: boolean;
  }) => (
    <pre
      data-testid="reference-code-preview"
      data-file={fileName}
      data-readonly={String(Boolean(readOnly))}
      data-formatting={String(showFormattingControls ?? true)}
    >
      {initialMarkdown}
    </pre>
  ),
}));
vi.mock('@bendyline/squisq-editor-react/styles', () => ({}));

// Capture the props: `data-section` and `data-stageable` are what stop the
// rail silently regaining commands/craftbooks or the terminal-staging hook.
vi.mock('./CommandsPanel.js', () => ({
  CommandsPanel: ({
    section,
    onStageCommand,
  }: {
    section?: string;
    onStageCommand?: unknown;
  }) => (
    <div
      data-testid="commands-panel"
      data-section={section}
      data-stageable={String(Boolean(onStageCommand))}
    />
  ),
}));

let activeWidth = 0;

beforeEach(() => {
  apiMocks.getConfig.mockResolvedValue({ showPoppetjes: true });
  apiMocks.listGezels.mockResolvedValue({ gezels: [] });
  apiMocks.listTaskNotes.mockResolvedValue({ notes: [] });
  apiMocks.getTaskOutputs.mockResolvedValue({ deliverable: null, outputs: [] });
  apiMocks.previewReference.mockImplementation(async (_projectId, request) => ({
    mode: 'text',
    content: `# ${request.path}`,
  }));
  apiMocks.fetchProjectArtifactBlob.mockResolvedValue(new Blob(['media']));
  apiMocks.fetchProjectWorkspaceBlob.mockResolvedValue(new Blob(['media']));
  apiMocks.fetchDocumentBlob.mockResolvedValue(new Blob(['media']));
  apiMocks.fetchProjectThumbnail.mockRejectedValue(new Error('no thumbnails in tests'));
  // A finished text result reads its opening for the card's cover.
  apiMocks.readProjectArtifact.mockResolvedValue({ content: '' });
  apiMocks.readProjectWorkspaceFile.mockResolvedValue({ content: '' });
  apiMocks.getProjectSkills.mockResolvedValue({
    skills: [{ name: 'summarize', source: '.claude/skills/summarize/SKILL.md' }],
  });
  apiMocks.getProjectImportsPending.mockResolvedValue({ items: [] });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:reference-preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => activeWidth,
  });
  (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver = class {
    constructor(private readonly cb: ResizeObserverCallback) {}
    observe(): void {
      queueMicrotask(() => this.cb([], this as unknown as ResizeObserver));
    }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  delete (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
  delete window.__GEZEL__;
});

function renderProjectRail() {
  return render(
    <ChatReferences chatKey="project-1" projectId="project-1" skillsProjectId="project-1">
      {() => <div data-testid="chat-main" />}
    </ChatReferences>,
  );
}

function task(ref: string, title: string): Task {
  const [projectId, rawNum] = ref.split('/');
  return {
    projectId,
    num: Number(rawNum),
    ref,
    title,
    status: 'active',
    assignee: { kind: 'user' },
    craftbook: {
      id: `craftbook-${rawNum}`,
      name: 'Review',
      steps: [{ id: 'step-1', name: 'Inspect', createdAt: '2026-07-26T00:00:00.000Z' }],
      entryStepId: 'step-1',
      activeStepId: 'step-1',
      createdAt: '2026-07-26T00:00:00.000Z',
      updatedAt: '2026-07-26T00:00:00.000Z',
    },
    activeStepId: 'step-1',
    createdAt: '2026-07-26T00:00:00.000Z',
    updatedAt: '2026-07-26T00:00:00.000Z',
    createdBy: { kind: 'user' },
  } as unknown as Task;
}

describe('ChatReferences responsive split', () => {
  it('does not probe workspace skill indexes just because portable scripts are available', async () => {
    window.__GEZEL__ = { token: 'test', capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    renderProjectRail();
    await screen.findByTestId('chat-main');
    expect(apiMocks.getProjectSkills).not.toHaveBeenCalled();
    expect(apiMocks.getProjectImportsPending).not.toHaveBeenCalled();
  });
  it('does not reserve a context pane when the project has no workspace skills or imports', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    apiMocks.getProjectSkills.mockResolvedValue({ skills: [] });
    apiMocks.getProjectImportsPending.mockResolvedValue({ items: [] });

    const { container } = renderProjectRail();

    await waitFor(() => {
      expect(apiMocks.getProjectSkills).toHaveBeenCalledWith('project-1');
      expect(apiMocks.getProjectImportsPending).toHaveBeenCalledWith('project-1');
    });
    expect(container.querySelector('.chat-rail-body-split')).toBeNull();
    expect(container.querySelector('.chat-rail-side')).toBeNull();
    expect(screen.queryByTestId('commands-panel')).not.toBeInTheDocument();
  });

  it('spends no row on a lone Chat tab when a narrow chat has nothing beside it', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX - 1;
    apiMocks.getProjectSkills.mockResolvedValue({ skills: [] });
    apiMocks.getProjectImportsPending.mockResolvedValue({ items: [] });

    const { container } = renderProjectRail();

    await waitFor(() => {
      expect(container.querySelector('.chat-rail-body-compact')).not.toBeNull();
      expect(apiMocks.getProjectSkills).toHaveBeenCalledWith('project-1');
    });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(container.querySelector('.chat-rail-compact-chat')).toBeVisible();
  });

  it('replaces the right pane with full-width tabs below the split threshold', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX - 1;
    const user = userEvent.setup();
    const { container } = renderProjectRail();

    await waitFor(() => {
      expect(container.querySelector('.chat-rail-body-compact')).not.toBeNull();
    });
    expect(container.querySelector('aside')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('tab', { name: 'Skills' })).toBeInTheDocument();
    expect(screen.queryByTestId('commands-panel')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Skills' }));

    const panel = screen.getByTestId('commands-panel');
    expect(panel).toBeVisible();
    expect(panel).toHaveAttribute('data-section', 'skills');
    expect(panel).toHaveAttribute('data-stageable', 'false');
    expect(screen.getByTestId('chat-main').closest('.gz-tabs-content')).toHaveAttribute(
      'data-state',
      'inactive',
    );
  });

  it('keeps the right pane at the minimum viable split width', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const { container } = renderProjectRail();

    await waitFor(() => {
      expect(container.querySelector('.chat-rail-body-split')).not.toBeNull();
    });
    expect(container.querySelector('aside')).not.toBeNull();
    const panel = await screen.findByTestId('commands-panel');
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveAttribute('data-section', 'skills');
    expect(panel).toHaveAttribute('data-stageable', 'false');
  });

  it('still splits at the width the output pane leaves on a laptop window', async () => {
    // 1512 px window − ~242 px Home sidebar − ~220 px output pane ≈ 1035 px
    // of rail. The threshold used to sit at 1100, so the split was
    // unreachable whenever the output pane was open, no matter how wide the
    // window. Pinned as a literal: a future bump past this fails here.
    activeWidth = 1035;
    const { container } = renderProjectRail();

    await waitFor(() => {
      expect(container.querySelector('.chat-rail-body-split')).not.toBeNull();
    });
    expect(container.querySelector('.chat-rail-body-compact')).toBeNull();
  });

  it('offers Chat, Task, and Skills as peer tabs when a narrow chat has a task', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX - 1;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue(task('project-1/1', 'First task'));

    const { container } = render(
      <ChatReferences
        chatKey="project-1"
        projectId="project-1"
        skillsProjectId="project-1"
        banner={() => <div data-testid="thread-task-bar">Thread/task bar</div>}
      >
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1', { scoped: true })}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task reference' }));

    await waitFor(() => {
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'Chat',
        'Task',
        'Skills',
      ]);
    });

    expect(
      Array.from(
        container.querySelectorAll('.chat-rail-banner, .chat-rail-compact-tabs'),
        (element) => (element.classList.contains('chat-rail-banner') ? 'banner' : 'tabs'),
      ),
    ).toEqual(['banner', 'tabs']);

    await user.click(screen.getByRole('tab', { name: 'Task' }));

    expect(await screen.findByRole('heading', { name: 'First task' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Task' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('thread-task-bar')).toBeVisible();
  });

  it('pulls the rail onto a task with `focus`, even while a reference is open', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue(task('project-1/2', 'Second task'));

    render(
      <ChatReferences chatKey="project-1" projectId="project-1" skillsProjectId="project-1">
        {({ onArtifactReference, onTaskReference }) => (
          <>
            <button type="button" onClick={() => onArtifactReference('notes.md')}>
              Add artifact
            </button>
            <button type="button" onClick={() => onTaskReference('project-1/2', { focus: true })}>
              Focus task
            </button>
          </>
        )}
      </ChatReferences>,
    );

    // A live reference normally wins the rail — the rising-edge effect
    // switches to References and the task effect holds back.
    await user.click(screen.getByRole('button', { name: 'Add artifact' }));
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
    });

    await user.click(screen.getByRole('button', { name: 'Focus task' }));

    expect(await screen.findByRole('heading', { name: 'Second task' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Task' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('ChatReferences task picker', () => {
  it('changes an active task status from the compact card', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const activeTask = task('project-1/1', 'First task');
    const completedTask = { ...activeTask, status: 'complete' } as Task;
    const onTaskChanged = vi.fn();
    apiMocks.getTaskByRef.mockResolvedValue(activeTask);
    apiMocks.setTaskStatus.mockResolvedValue(completedTask);

    render(
      <ChatReferences chatKey="project-1" projectId="project-1" onTaskChanged={onTaskChanged}>
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1')}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task reference' }));
    await user.click(
      await screen.findByRole('button', { name: 'Task status: Active. Change status' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Complete' }));

    await waitFor(() => {
      expect(apiMocks.setTaskStatus).toHaveBeenCalledWith('project-1', 1, 'complete');
      expect(onTaskChanged).toHaveBeenCalledWith(completedTask);
    });
    expect(
      screen.getByRole('button', { name: 'Task status: Complete. Change status' }),
    ).toBeVisible();
  });

  it('renders a child task status as read-only', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue({
      ...task('project-1/2', 'Child task'),
      parentTaskRef: 'project-1/1',
      effectiveStatus: 'canceled',
    } as Task);

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/2')}>
            Add child task
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add child task' }));
    expect(
      await screen.findByLabelText('Task status: Canceled. Follows parent task project-1/1'),
    ).toHaveTextContent('Canceled · follows parent');
    expect(
      screen.queryByRole('button', { name: /Task status: .*Change status/ }),
    ).not.toBeInTheDocument();
    expect(apiMocks.setTaskStatus).not.toHaveBeenCalled();
  });

  it('replaces legacy generated ISO titles with the craftbook name', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue(task('project-1/1', 'craftbook-1 — 2026-07-28T13:19'));

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1')}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task reference' }));

    expect(await screen.findByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(screen.queryByText('craftbook-1 — 2026-07-28T13:19')).not.toBeInTheDocument();
  });

  it('selects referenced tasks from a dropdown in the Tasks tab', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockImplementation(async (ref) =>
      ref === 'project-1/2'
        ? task('project-1/2', 'Second task')
        : task('project-1/1', 'First task'),
    );

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button
            type="button"
            onClick={() => {
              onTaskReference('project-1/1', { scoped: true });
              onTaskReference('project-1/2');
            }}
          >
            Add task references
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task references' }));

    const taskTab = await screen.findByRole('tab', { name: 'Task' });
    expect(taskTab).toHaveAttribute('aria-haspopup', 'menu');
    expect(container.querySelector('nav[aria-label="Tasks"]')).toBeNull();
    expect(await screen.findByText('First task')).toBeInTheDocument();

    await user.click(taskTab);
    await user.click(await screen.findByRole('menuitem', { name: '#2 Second task' }));

    expect(await screen.findByRole('heading', { name: 'Second task' })).toBeInTheDocument();
    expect(apiMocks.getTaskByRef).toHaveBeenLastCalledWith('project-1/2');
  });

  it('lists tasks most recently used first, by number and title', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const titles: Record<string, string> = {
      'project-1/34': 'Review batch 1',
      'project-1/40': 'Review batch 7',
      'project-1/45': 'Review batch 12',
    };
    apiMocks.getTaskByRef.mockImplementation(async (ref: string) =>
      task(ref, titles[ref] ?? 'Unknown'),
    );

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button
            type="button"
            onClick={() => {
              onTaskReference('project-1/34', { at: '2026-11-01T10:00:00.000Z' });
              onTaskReference('project-1/40', { at: '2026-11-01T10:02:00.000Z' });
              onTaskReference('project-1/45', { at: '2026-11-01T10:01:00.000Z' });
              // A later message showing #34 again makes it the newest.
              onTaskReference('project-1/34', { at: '2026-11-01T10:03:00.000Z' });
            }}
          >
            Add task references
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task references' }));
    const taskTab = await screen.findByRole('tab', { name: 'Task' });

    await user.click(taskTab);
    await screen.findByRole('menuitem', { name: '#45 Review batch 12' });
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      '#34 Review batch 1',
      '#40 Review batch 7',
      '#45 Review batch 12',
    ]);

    // Picking a task is a use of it: it leads the menu the next time.
    await user.click(screen.getByRole('menuitem', { name: '#45 Review batch 12' }));
    await user.click(taskTab);
    await screen.findByRole('menuitem', { name: '#45 Review batch 12' });
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      '#45 Review batch 12',
      '#34 Review batch 1',
      '#40 Review batch 7',
    ]);
  });

  it('puts the full-task action at the top and shows notes newest first', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue(task('project-1/1', 'First task'));
    apiMocks.listGezels.mockResolvedValue({
      gezels: [
        {
          id: 'maya',
          name: 'Maya',
          poppetje: initialPoppetjeForGezel('maya', 'Maya'),
        },
      ],
    });
    apiMocks.listTaskNotes.mockResolvedValue({
      notes: [
        {
          id: 'older',
          at: '2026-07-27T10:00:00.000Z',
          author: { kind: 'user' },
          text: 'Older note',
        },
        {
          id: 'newer',
          at: '2026-07-28T10:00:00.000Z',
          author: { kind: 'gezel', gezelId: 'maya', name: 'Maya' },
          stepId: 'step-1',
          text: 'Newest note',
        },
      ],
    });

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1')}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task reference' }));

    expect(await screen.findByRole('heading', { name: 'History & notes' })).toBeInTheDocument();
    await waitFor(() => {
      expect(apiMocks.listTaskNotes).toHaveBeenCalledWith('project-1', 1, undefined, {
        withFileReferences: true,
      });
    });

    const rail = container.querySelector('.chat-rail-task');
    // Progress first, then the identity/action bar: the tracker answers
    // "where is this task" before anything else in the preview.
    expect(rail?.firstElementChild).toHaveClass('chat-rail-task-track');
    const topbar = rail?.querySelector('.chat-rail-task-topbar');
    expect(topbar?.previousElementSibling).toHaveClass('chat-rail-task-track');
    expect(
      within(topbar as HTMLElement).getByRole('button', { name: 'Open full task' }),
    ).toBeVisible();

    const noteBodies = Array.from(container.querySelectorAll('.chat-rail-task-note'));
    expect(noteBodies).toHaveLength(2);
    expect(noteBodies[0]).toHaveTextContent('Newest note');
    expect(noteBodies[0]).toHaveTextContent('Maya');
    expect(noteBodies[0]?.querySelector('.gezel-icon-poppetje')).not.toBeNull();
    expect(noteBodies[0]).toHaveTextContent('Inspect');
    expect(noteBodies[1]).toHaveTextContent('Older note');
  });

  it('features the deliverable and opens it, and a note path, in the viewer', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.getTaskByRef.mockResolvedValue(task('project-1/1', 'First task'));
    apiMocks.getTaskOutputs.mockResolvedValue({
      deliverable: { kind: 'workspace', path: 'powerpoint/task-1/deck.pptx', bytes: 2048 },
      outputs: [{ kind: 'workspace', path: 'powerpoint/task-1/deck.pptx' }],
    });
    apiMocks.listTaskNotes.mockResolvedValue({
      notes: [
        {
          id: 'n1',
          at: '2026-07-28T10:00:00.000Z',
          author: { kind: 'user' },
          text: 'Outline at `tasks/1/outline.md`.',
          referencedFiles: [{ kind: 'artifact', path: 'tasks/1/outline.md' }],
        },
      ],
    });

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1')}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );
    await user.click(screen.getByRole('button', { name: 'Add task reference' }));

    const card = await screen.findByRole('region', { name: 'PowerPoint deck · in progress' });
    expect(within(card).getByText('deck.pptx')).toHaveAttribute(
      'title',
      'powerpoint/task-1/deck.pptx',
    );
    expect(card.querySelector('.deliverable-card-text')).not.toHaveTextContent(
      /In the project folder|powerpoint\/task-1/,
    );

    await user.click(within(card).getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(apiMocks.previewReference).toHaveBeenCalledWith('project-1', {
        kind: 'workspace',
        path: 'powerpoint/task-1/deck.pptx',
      });
    });

    await user.click(screen.getByRole('tab', { name: 'Task' }));
    await user.click(await screen.findByRole('link', { name: 'tasks/1/outline.md' }));
    await waitFor(() => {
      expect(apiMocks.previewReference).toHaveBeenCalledWith('project-1', {
        kind: 'artifact',
        path: 'tasks/1/outline.md',
      });
    });
  });

  it('tracks the task through its steps and opens the full task from one', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const base = task('project-1/1', 'First task');
    apiMocks.getTaskByRef.mockResolvedValue({
      ...base,
      activeStepId: 'step-2',
      craftbook: {
        ...base.craftbook,
        activeStepId: 'step-2',
        steps: [
          {
            id: 'step-1',
            name: 'Inspect',
            createdAt: '2026-07-26T00:00:00.000Z',
            completedAt: '2026-07-26T01:00:00.000Z',
          },
          { id: 'step-2', name: 'Repair', createdAt: '2026-07-26T00:00:00.000Z' },
          { id: 'step-3', name: 'Sign off', createdAt: '2026-07-26T00:00:00.000Z' },
        ],
      },
    } as unknown as Task);
    const opened = vi.fn();
    window.addEventListener('gezel:open-tab', opened);

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onTaskReference }) => (
          <button type="button" onClick={() => onTaskReference('project-1/1')}>
            Add task reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add task reference' }));

    const track = await screen.findByRole('group', { name: 'Task progress' });
    expect(Array.from(track.querySelectorAll('.step-dot-label'), (el) => el.textContent)).toEqual([
      'Inspect',
      'Repair',
      'Sign off',
    ]);
    expect(track.querySelector('.step-dot.status-done')).toHaveTextContent('Inspect');
    expect(track.querySelector('.step-dot.status-active')).toHaveTextContent('Repair');
    // The preview's steps lead to the full task — they are not tabs, and must
    // not join the rail's own tablist.
    expect(within(track).queryAllByRole('tab')).toHaveLength(0);
    expect(track.querySelector('[aria-current="step"]')).toHaveTextContent('Repair');

    await user.click(within(track).getByRole('button', { name: /Sign off/ }));
    expect(opened).toHaveBeenCalled();
    expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      kind: 'task',
      ref: 'project-1/1',
    });

    window.removeEventListener('gezel:open-tab', opened);
    expect(container.querySelector('.chat-rail-task-track')).not.toBeNull();
  });
});

describe('ChatReferences reference picker', () => {
  it('keeps the open preview mounted when history repeats the same file sighting', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactSeen }) => (
          <button type="button" onClick={() => onArtifactSeen('reports/status.md')}>
            Replay reference history
          </button>
        )}
      </ChatReferences>,
    );

    const replay = screen.getByRole('button', { name: 'Replay reference history' });
    await user.click(replay);
    await waitFor(() => expect(apiMocks.previewReference).toHaveBeenCalledTimes(1));

    // A timeline reconciliation used to replace the Reference object here.
    // ReferenceViewer depended on that object identity, cleared its content,
    // and fetched again — the visible flash reported by users.
    await user.click(replay);
    expect(apiMocks.previewReference).toHaveBeenCalledTimes(1);
  });

  it('exposes parsed and tool-backed files in most-recent-first order', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactSeen, onWorkspaceSeen, recentReferences }) => (
          <>
            <button type="button" onClick={() => onArtifactSeen('reports/first.md')}>
              See first
            </button>
            <button type="button" onClick={() => onWorkspaceSeen('security/review-scope.md')}>
              See scope
            </button>
            <output data-testid="recent-reference-paths">
              {recentReferences.map((reference) => reference.path).join('|')}
            </output>
          </>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'See first' }));
    await user.click(screen.getByRole('button', { name: 'See scope' }));
    expect(screen.getByTestId('recent-reference-paths')).toHaveTextContent(
      'security/review-scope.md|reports/first.md',
    );

    await user.click(screen.getByRole('button', { name: 'See first' }));
    expect(screen.getByTestId('recent-reference-paths')).toHaveTextContent(
      'reports/first.md|security/review-scope.md',
    );
  });

  it('collapses the drawer-prefixed spelling of an artifact onto one entry', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactSeen, onWorkspaceSeen, recentReferences }) => (
          <>
            <button type="button" onClick={() => onArtifactSeen('data/pr-46/files/008--api.md')}>
              See bare
            </button>
            <button
              type="button"
              onClick={() => onArtifactSeen('artifacts/data/pr-46/files/008--api.md')}
            >
              See prefixed
            </button>
            <button type="button" onClick={() => onWorkspaceSeen('artifacts/build.txt')}>
              See workspace
            </button>
            <output data-testid="recent-reference-paths">
              {recentReferences.map((reference) => reference.path).join('|')}
            </output>
          </>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'See bare' }));
    await user.click(screen.getByRole('button', { name: 'See prefixed' }));
    expect(screen.getByTestId('recent-reference-paths')).toHaveTextContent(
      'data/pr-46/files/008--api.md',
    );
    expect(screen.getByTestId('recent-reference-paths').textContent).not.toContain('artifacts/');

    // A workspace tree may own an `artifacts/` folder — that path stays whole.
    await user.click(screen.getByRole('button', { name: 'See workspace' }));
    expect(screen.getByTestId('recent-reference-paths')).toHaveTextContent(
      'artifacts/build.txt|data/pr-46/files/008--api.md',
    );
  });

  it('renders global HTML documents as inert source rather than srcDoc', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockResolvedValue({
      mode: 'text',
      content: '<meta http-equiv="refresh" content="0;url=https://attacker.test">',
    });

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onToolActivity }) => (
          <button
            type="button"
            onClick={() =>
              onToolActivity({
                name: 'read_document',
                path: 'remote.html',
                success: true,
                durationMs: 1,
              })
            }
          >
            Open global HTML
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open global HTML' }));
    await waitFor(() => expect(container.querySelector('.chat-rail-viewer-code')).not.toBeNull());
    const source = screen.getByTestId('reference-code-preview');
    expect(source).toHaveAttribute('data-file', 'remote.html');
    expect(source).toHaveAttribute('data-readonly', 'true');
    expect(source).toHaveAttribute('data-formatting', 'false');
    expect(source).toHaveTextContent(
      '<meta http-equiv="refresh" content="0;url=https://attacker.test">',
    );
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('shows a .txt file as typed, with its line breaks and no editor keys', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const policy = 'Catering policy\n\nMinimum order: $150.\nDeposit: 30%.';
    apiMocks.previewReference.mockResolvedValue({ mode: 'text', content: policy });

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onWorkspaceReference }) => (
          <button
            type="button"
            onClick={() => onWorkspaceReference('Catering/Catering policy.txt')}
          >
            Open policy
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open policy' }));
    await waitFor(() => expect(container.querySelector('.plain-text-file')).not.toBeNull());
    expect(container.querySelector('.plain-text-file')?.textContent).toBe(policy);
    expect(screen.queryByTestId('reference-code-preview')).toBeNull();
  });

  it('keeps the file name whole in the viewer header, the full path on hover', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockRejectedValue(new Error('Preview unavailable in header test'));
    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactReference }) => (
          <button
            type="button"
            onClick={() => onArtifactReference('drafts/harbor-books-reminder-nov12.md')}
          >
            Open draft
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open draft' }));
    const path = await waitFor(() => {
      const found = container.querySelector('.chat-rail-viewer-path');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(path).toHaveAttribute('title', 'drafts/harbor-books-reminder-nov12.md');
    expect(path.querySelector('.chat-rail-viewer-path-folder')).toHaveTextContent(/^drafts\/$/);
    expect(path.querySelector('.chat-rail-viewer-path-name')).toHaveTextContent(
      /^harbor-books-reminder-nov12\.md$/,
    );
  });

  it('offers native save-copy and containing-folder actions for the active file', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const saveReferenceCopy = vi.fn().mockResolvedValue({ ok: true });
    const showReferenceInFolder = vi.fn().mockResolvedValue({ ok: true });
    window.__GEZEL__ = {
      token: '',
      saveReferenceCopy,
      showReferenceInFolder,
    };
    apiMocks.previewReference.mockRejectedValue(
      new Error('Preview unavailable in native-action test'),
    );

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onToolActivity }) => (
          <button
            type="button"
            onClick={() =>
              onToolActivity({
                name: 'read_artifact',
                path: 'reports/final.md',
                success: true,
                durationMs: 1,
              })
            }
          >
            Add reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add reference' }));
    const actions = await screen.findByRole('button', { name: 'Actions for final.md' });

    await user.click(actions);
    await user.click(await screen.findByRole('menuitem', { name: 'Save copy as…' }));
    expect(saveReferenceCopy).toHaveBeenCalledWith({
      projectId: 'project-1',
      kind: 'artifact',
      path: 'reports/final.md',
    });

    await user.click(actions);
    await user.click(await screen.findByRole('menuitem', { name: 'Open containing folder' }));
    expect(showReferenceInFolder).toHaveBeenCalledWith({
      projectId: 'project-1',
      kind: 'artifact',
      path: 'reports/final.md',
    });
  });

  it('promotes a terminal workspace reference into the previewer', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockRejectedValue(
      new Error('Preview unavailable in workspace-reference test'),
    );

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onWorkspaceReference }) => (
          <button type="button" onClick={() => onWorkspaceReference('battle-research.md')}>
            Open workspace reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open workspace reference' }));

    await waitFor(() => {
      expect(apiMocks.previewReference).toHaveBeenCalledWith('project-1', {
        kind: 'workspace',
        path: 'battle-research.md',
      });
    });
  });

  it('presents a missing reference as an inline alert', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockRejectedValue(new GezelApiError('Missing', 404));

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onWorkspaceReference }) => (
          <button type="button" onClick={() => onWorkspaceReference('Issaquah.md')}>
            Open missing reference
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open missing reference' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass('chat-rail-viewer-error');
    expect(alert).toHaveTextContent(
      '"Issaquah.md" was not found in artifacts, workspace, or documents.',
    );
  });

  it('selects files from a dropdown under the Files tab', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    // Keep the viewer on its lightweight error path. This test exercises the
    // picker; rendering markdown would pull canvas/media behavior into jsdom
    // that belongs to the previewer's own coverage.
    apiMocks.previewReference.mockRejectedValue(new Error('Preview unavailable in picker test'));

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1" skillsProjectId="project-1">
        {({ onToolActivity }) => (
          <button
            type="button"
            onClick={() => {
              onToolActivity({
                name: 'read_artifact',
                path: 'outline.pptx',
                success: true,
                durationMs: 1,
              });
              onToolActivity({
                name: 'read_artifact',
                path: 'design.docx',
                success: true,
                durationMs: 1,
              });
            }}
          >
            Add references
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add references' }));

    const referencesTab = await screen.findByRole('tab', { name: 'Files' });
    expect(referencesTab).toHaveAttribute('aria-haspopup', 'menu');
    expect(container.querySelector('nav[aria-label="References"]')).toBeNull();

    await user.click(referencesTab);
    const wordItem = await screen.findByRole('menuitem', { name: 'design.docx' });
    const powerpointItem = screen.getByRole('menuitem', { name: 'outline.pptx' });
    expect(wordItem.querySelector('.chat-rail-reference-menu-icon')).toHaveClass('fa-file-word');
    expect(powerpointItem.querySelector('.chat-rail-reference-menu-icon')).toHaveClass(
      'fa-file-powerpoint',
    );
    await user.click(wordItem);

    await waitFor(() => {
      expect(apiMocks.previewReference).toHaveBeenLastCalledWith('project-1', {
        kind: 'artifact',
        path: 'design.docx',
      });
    });
  });

  it('shows image files as thumbnails in the Files dropdown', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockRejectedValue(new Error('Preview unavailable in picker test'));
    apiMocks.fetchProjectThumbnail.mockImplementation(async (_projectId, path: string) => {
      if (path.endsWith('broken.png')) throw new GezelApiError('no thumbnail', 404);
      return new Blob(['jpeg']);
    });

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onToolActivity }) => (
          <button
            type="button"
            onClick={() => {
              for (const path of ['sessions/run/tool-0-img-0.png', 'broken.png', 'outline.md']) {
                onToolActivity({ name: 'read_artifact', path, success: true, durationMs: 1 });
              }
            }}
          >
            Add references
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Add references' }));
    await user.click(await screen.findByRole('tab', { name: 'Files' }));

    const shot = await screen.findByRole('menuitem', { name: 'tool-0-img-0.png' });
    expect(shot.closest('.chat-rail-reference-menu')).toHaveClass('has-thumbs');
    await waitFor(() =>
      expect(shot.querySelector('.chat-rail-reference-menu-thumb img')).not.toBeNull(),
    );
    expect(apiMocks.fetchProjectThumbnail).toHaveBeenCalledWith(
      'project-1',
      'sessions/run/tool-0-img-0.png',
      160,
      expect.anything(),
      'artifact',
    );

    const broken = screen.getByRole('menuitem', { name: 'broken.png' });
    await waitFor(() =>
      expect(broken.querySelector('.chat-rail-reference-menu-icon')).toHaveClass('fa-file-image'),
    );
    expect(broken.querySelector('.chat-rail-reference-menu-thumb')).toBeNull();

    const outline = screen.getByRole('menuitem', { name: 'outline.md' });
    expect(outline.querySelector('.chat-rail-reference-menu-thumb')).toBeNull();
    expect(outline.querySelector('.chat-rail-reference-menu-icon')).not.toBeNull();
  });

  it('adds every successful path from a batched workspace read', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockRejectedValue(
      new Error('Preview unavailable in batch-reference test'),
    );

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onToolActivity }) => (
          <button
            type="button"
            onClick={() =>
              onToolActivity({
                name: 'read_files',
                paths: ['src/alpha.ts', 'src/beta.ts'],
                success: true,
                durationMs: 1,
              })
            }
          >
            Read batch
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Read batch' }));
    const referencesTab = await screen.findByRole('tab', { name: 'Files' });
    await user.click(referencesTab);
    expect(await screen.findByRole('menuitem', { name: 'alpha.ts' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'beta.ts' })).toBeVisible();
  });

  it.each([
    ['image', 'preview.png', 'img'],
    ['video', 'preview.mp4', 'video'],
    ['audio', 'preview.mp3', 'audio'],
  ] as const)('renders a %s reference with its native viewer', async (kind, path, selector) => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockResolvedValue({ mode: 'media', mediaKind: kind });

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactReference }) => (
          <button type="button" onClick={() => onArtifactReference(path)}>
            Open media
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open media' }));
    await waitFor(() => expect(container.querySelector(selector)).not.toBeNull());
    expect(apiMocks.fetchProjectArtifactBlob).toHaveBeenCalledWith('project-1', path);
  });

  it('renders a converted PPTX companion as a Squisq slideshow', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockResolvedValue({
      mode: 'markdown',
      content: '# Converted deck\n\nBattle overview',
      sidecarPath: 'battle-deck_files/battle-deck.md',
    });

    const { container } = render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactReference }) => (
          <button type="button" onClick={() => onArtifactReference('battle-deck.pptx')}>
            Open deck
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open deck' }));
    await waitFor(() => expect(container.querySelector('.doc-player')).not.toBeNull());
    expect(container.querySelector('.chat-rail-viewer-slideshow')).not.toBeNull();
    expect(container.querySelector('[data-testid="slideshow-controls"]')).not.toBeNull();
    expect(container.querySelector('.chat-rail-viewer-markdown')).toBeNull();
    expect(container.querySelector('.chat-rail-viewer-code')).toBeNull();
  });

  it('shows a machine-file card with direct native actions for unknown binary files', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    const saveReferenceCopy = vi.fn().mockResolvedValue({ ok: true });
    const showReferenceInFolder = vi.fn().mockResolvedValue({ ok: true });
    window.__GEZEL__ = {
      token: '',
      saveReferenceCopy,
      showReferenceInFolder,
    };
    apiMocks.previewReference.mockResolvedValue({ mode: 'binary' });

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactReference }) => (
          <button type="button" onClick={() => onArtifactReference('build/archive.bin')}>
            Open binary
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open binary' }));
    expect(await screen.findByText("Gezel can't show this kind of file here.")).toBeInTheDocument();
    expect(screen.getByText('File', { selector: '.chat-rail-machine-file-label' })).toBeTruthy();
    expect(screen.queryByText('<Machine File>')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save copy as…' }));
    await user.click(screen.getByRole('button', { name: 'Open containing folder' }));
    expect(saveReferenceCopy).toHaveBeenCalledWith({
      projectId: 'project-1',
      kind: 'artifact',
      path: 'build/archive.bin',
    });
    expect(showReferenceInFolder).toHaveBeenCalledWith({
      projectId: 'project-1',
      kind: 'artifact',
      path: 'build/archive.bin',
    });
  });

  it('names a deck it could not preview instead of a placeholder', async () => {
    activeWidth = CHAT_RAIL_MIN_SPLIT_PX;
    const user = userEvent.setup();
    apiMocks.previewReference.mockResolvedValue({ mode: 'binary' });

    render(
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactReference }) => (
          <button type="button" onClick={() => onArtifactReference('powerpoint/task-2/deck.pptx')}>
            Open deck
          </button>
        )}
      </ChatReferences>,
    );

    await user.click(screen.getByRole('button', { name: 'Open deck' }));
    expect(
      await screen.findByText("Gezel can't show a preview of this presentation here."),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Presentation', { selector: '.chat-rail-machine-file-label' }),
    ).toBeTruthy();
  });
});

describe('ChatReferences result stage', () => {
  const report = {
    kind: 'artifact' as const,
    path: 'tasks/2/report.md',
    projectId: 'project-1',
    modifiedAt: '2026-11-09T10:00:00.000Z',
  };
  const shownPath = (container: HTMLElement) =>
    container.querySelector('.chat-rail-viewer-path')?.textContent;

  /** A thread whose request finishes when "Finish the work" is pressed. */
  function Thread() {
    const [finished, setFinished] = useState(false);
    return (
      <ChatReferences chatKey="project-1" projectId="project-1">
        {({ onArtifactSeen, onArtifactReference }) => (
          <>
            <button type="button" onClick={() => onArtifactSeen('tasks/2/outline.md', 'project-1')}>
              See outline
            </button>
            <button type="button" onClick={() => onArtifactSeen('tasks/2/notes.md', 'project-1')}>
              See notes
            </button>
            <button
              type="button"
              onClick={() => onArtifactReference('tasks/2/outline.md', 'project-1')}
            >
              Follow the outline link
            </button>
            <button type="button" onClick={() => setFinished(true)}>
              Finish the work
            </button>
            {finished && (
              <DeliverableCard
                deliverable={report}
                projectId="project-1"
                onOpen={(file) => onArtifactReference(file.path, 'project-1')}
              />
            )}
          </>
        )}
      </ChatReferences>
    );
  }

  beforeEach(() => {
    activeWidth = 1200;
    window.localStorage.removeItem('gezel:chat-rail-side-fraction');
    // The stage is about which file and how wide, not about its rendering.
    apiMocks.previewReference.mockRejectedValue(new Error('Preview unavailable in stage test'));
  });

  afterEach(() => {
    window.localStorage.removeItem('gezel:chat-rail-side-fraction');
  });

  it('shows the file seen last when the person has chosen none', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);

    await user.click(screen.getByRole('button', { name: 'See outline' }));
    await waitFor(() => expect(shownPath(container)).toBe('tasks/2/outline.md'));
    // It used to stay on the first file of the visit.
    await user.click(screen.getByRole('button', { name: 'See notes' }));
    await waitFor(() => expect(shownPath(container)).toBe('tasks/2/notes.md'));
  });

  it('puts a finished result on the stage, ahead of working files seen after it', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);

    await user.click(screen.getByRole('button', { name: 'See outline' }));
    await user.click(screen.getByRole('button', { name: 'Finish the work' }));
    await waitFor(() => expect(shownPath(container)).toBe('tasks/2/report.md'));

    await user.click(screen.getByRole('button', { name: 'See notes' }));
    expect(shownPath(container)).toBe('tasks/2/report.md');
    // Arriving is not opening: the pane keeps the width the person stored.
    expect(container.querySelector('.chat-rail-body-wide')).toBeNull();
  });

  it('leaves a file the person picked by hand where it is', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);

    await user.click(screen.getByRole('button', { name: 'See outline' }));
    await user.click(screen.getByRole('button', { name: 'See notes' }));
    await user.click(await screen.findByRole('tab', { name: 'Files' }));
    await user.click(await screen.findByRole('menuitem', { name: 'outline.md' }));
    await waitFor(() => expect(shownPath(container)).toBe('tasks/2/outline.md'));

    // Neither a newer sighting nor the finished result takes the pane back.
    await user.click(screen.getByRole('button', { name: 'See notes' }));
    await user.click(screen.getByRole('button', { name: 'Finish the work' }));
    await screen.findByTestId('deliverable-card');
    expect(shownPath(container)).toBe('tasks/2/outline.md');
    // The result is still one click away in the list.
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    expect(await screen.findByRole('menuitem', { name: 'report.md' })).toBeVisible();
  });

  it('gives a result opened from its card most of the rail, for this visit', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);
    const rail = () => container.querySelector('.chat-rail-body') as HTMLElement;
    const fraction = () => rail().style.getPropertyValue('--chat-rail-side-fraction');

    await user.click(screen.getByRole('button', { name: 'Finish the work' }));
    const card = await screen.findByTestId('deliverable-card');
    await waitFor(() => expect(fraction()).toBe('0.3400'));
    expect(screen.getByRole('button', { name: 'Wider' })).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(rail()).toHaveClass('chat-rail-body-wide'));
    expect(fraction()).toBe('0.6200');
    // The conversation keeps a narrower floor so the grid can give the room.
    expect(rail().style.getPropertyValue('--chat-rail-min-main-width')).toBe('360px');
    expect(shownPath(container)).toBe('tasks/2/report.md');
    // Wide is never stored.
    expect(window.localStorage.getItem('gezel:chat-rail-side-fraction')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Narrower' }));
    expect(rail()).not.toHaveClass('chat-rail-body-wide');
    expect(fraction()).toBe('0.3400');
    expect(rail().style.getPropertyValue('--chat-rail-min-main-width')).toBe('480px');
    await user.click(screen.getByRole('button', { name: 'Wider' }));
    expect(fraction()).toBe('0.6200');
  });

  it('keeps the stored width for a link followed inside a message', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);

    await user.click(screen.getByRole('button', { name: 'Follow the outline link' }));
    await waitFor(() => expect(shownPath(container)).toBe('tasks/2/outline.md'));
    expect(container.querySelector('.chat-rail-body-wide')).toBeNull();
  });

  it('hands the width back to the person when they drag the grip', async () => {
    const user = userEvent.setup();
    const { container } = render(<Thread />);
    const rail = () => container.querySelector('.chat-rail-body') as HTMLElement;

    await user.click(screen.getByRole('button', { name: 'Finish the work' }));
    const card = await screen.findByTestId('deliverable-card');
    await user.click(within(card).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(rail()).toHaveClass('chat-rail-body-wide'));

    // A click on the grip that moves nothing changes nothing.
    const grip = screen.getByRole('separator', { name: 'Resize reference panel' });
    fireEvent.mouseDown(grip, { clientX: 500 });
    fireEvent.mouseUp(window);
    expect(rail()).toHaveClass('chat-rail-body-wide');

    // The drag starts from the width on screen: 60px right of a 1200px rail.
    fireEvent.mouseDown(grip, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 560 });
    fireEvent.mouseUp(window);
    expect(rail()).not.toHaveClass('chat-rail-body-wide');
    expect(rail().style.getPropertyValue('--chat-rail-side-fraction')).toBe('0.5700');
    expect(window.localStorage.getItem('gezel:chat-rail-side-fraction')).toBe('0.5700');
    expect(screen.getByRole('button', { name: 'Wider' })).toBeInTheDocument();
  });

  it('renders a document in the pane at document scale', async () => {
    const user = userEvent.setup();
    apiMocks.previewReference.mockResolvedValue({
      mode: 'text',
      content: '# Catering proposal\n\nFor Harbor Books.',
    });
    const { container } = render(<Thread />);

    await user.click(screen.getByRole('button', { name: 'Finish the work' }));
    await waitFor(() =>
      expect(container.querySelector('.chat-rail-viewer-markdown .squisq-page')).not.toBeNull(),
    );
    // Squisq's page register set this title at 44px in a pane under 400px.
    expect(container.querySelector('.chat-rail-viewer-markdown .squisq-page')).toHaveClass(
      'squisq-page--document',
    );
  });
});
