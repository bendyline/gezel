// @vitest-environment jsdom

import type { GezelSummary, TurnIntentPlan } from '@bendyline/gezel';
import { OFFLINE_RUNTIME_CAPABILITIES } from '@bendyline/gezel';
import { GezelApiError, streamChatEvents } from '@bendyline/gezel-client';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { resetReads } from '../data/api-reads.js';
import { takePendingSettingsSection } from '../settings-nav.js';
import { ChatComposer } from './ChatComposer.js';
import { queueComposerPrefill } from './composer-prefill.js';
import { FirstRunProvider } from './first-run-context.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

vi.mock('@bendyline/gezel-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@bendyline/gezel-client')>()),
  streamChatEvents: vi.fn(),
}));
vi.mock('../api.js', async () => {
  const { createMockApi } = await import('../test-utils/mockApi.js');
  return { api: createMockApi() };
});
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'light' }));
const roleBasedNameOnly = vi.hoisted(() => ({ value: false }));
vi.mock('./useRoleBasedNameOnlyMode.js', () => ({
  useRoleBasedNameOnlyMode: () => roleBasedNameOnly.value,
}));
vi.mock('./GezelIcon.js', () => ({ GezelIcon: () => <span /> }));
// The compose-mode dialog has its own suite; here it only needs to exist.
vi.mock('../views/tasks/NewTaskDialog.js', () => ({ NewTaskDialog: () => null }));
vi.mock('./GezelMediaProvider.js', () => ({
  createGezelMediaProvider: () => ({ dispose: vi.fn() }),
}));
vi.mock('./PromptDraftMediaProvider.js', () => ({
  createPromptDraftMediaProvider: () => ({ dispose: vi.fn() }),
}));
vi.mock('./ChatNarrateButton.js', async () => {
  const { useState } = await import('react');
  return {
    ChatNarrateButton: ({ onTranscript }: { onTranscript: (text: string) => void }) => {
      const [recording, setRecording] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setRecording((current) => !current)}>
            {recording ? 'Stop narrating' : 'Narrate prompt'}
          </button>
          {recording && (
            <button type="button" onClick={() => onTranscript('dictated words')}>
              Emit narration chunk
            </button>
          )}
        </>
      );
    },
  };
});
vi.mock('@bendyline/squisq-editor-react', async () => {
  const { createContext, useContext, useState } = await import('react');
  const EditorTestContext = createContext({ replaceAll: (_source: string) => {} });
  return {
    useEditorContext: () => useContext(EditorTestContext),
    useEditorContextMenuItems: () => {},
    EditorShell: ({
      initialMarkdown = '',
      placeholder,
      toolbarSlotAfterActions,
      toolbarSlotRight,
      onChange,
      submitOnEnter,
      minHeight,
      maxHeight,
      toolbarPosition,
    }: {
      initialMarkdown?: string;
      placeholder?: string;
      toolbarSlotAfterActions?: React.ReactNode;
      toolbarSlotRight?: React.ReactNode;
      onChange?: (value: string) => void;
      submitOnEnter?: () => void;
      minHeight?: string;
      maxHeight?: string;
      toolbarPosition?: string;
    }) => {
      // Match Squisq's mount-time-only placeholder configuration so this
      // mock catches regressions where a recipient change merely updates a
      // prop without refreshing the underlying Tiptap editor.
      const [mountedPlaceholder] = useState(placeholder);
      const [draft, setDraft] = useState(initialMarkdown);
      return (
        <EditorTestContext.Provider value={{ replaceAll: (source) => setDraft(source) }}>
          <div>
            <textarea
              className="squisq-wysiwyg-editor"
              aria-label="Message"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                onChange?.(event.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== 'Enter' ||
                  event.shiftKey ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                submitOnEnter?.();
              }}
            />
            <span data-testid="editor-placeholder">{mountedPlaceholder}</span>
            <span data-testid="editor-heights">{`${minHeight ?? ''}/${maxHeight ?? ''}`}</span>
            <span data-testid="editor-toolbar-position">{toolbarPosition ?? 'top'}</span>
            <span data-testid="editor-draft">{draft}</span>
            <button
              type="button"
              onClick={() => {
                setDraft('Hello from the test');
                onChange?.('Hello from the test');
              }}
            >
              Fill draft
            </button>
            <div data-testid="editor-toolbar-after-actions">{toolbarSlotAfterActions}</div>
            {toolbarSlotRight}
          </div>
        </EditorTestContext.Provider>
      );
    },
  };
});

/**
 * The send gesture, fired the way a person makes it. Squisq owns the key
 * split, so the editor mock follows its Enter-to-submit contract too.
 */
function pressSendShortcut() {
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
}

describe('ChatComposer keyboard hints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
  });

  it('names the send gesture on the primary key', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    expect(screen.getByRole('button', { name: /^send$/i })).toHaveAttribute(
      'title',
      'Enter to send, Shift+Enter for newline',
    );
  });

  it('sends to a cloud model without asking again', async () => {
    vi.mocked(api.getChatSession).mockResolvedValue({
      providerName: 'openai',
      model: 'example',
    } as never);
    vi.mocked(api.sendToChatSession).mockResolvedValue(undefined as never);
    try {
      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
      pressSendShortcut();
      await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      vi.mocked(api.getChatSession).mockResolvedValue({ providerName: 'android-mlkit' } as never);
    }
  });
  // The editor links any bare word that could be a site, so a file name came
  // out as a web address in the chat and in what the model read.
  it('sends a file name the editor linked as the word that was typed', async () => {
    vi.mocked(api.sendToChatSession).mockResolvedValue(undefined as never);
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: {
        value:
          'Merge [tea-notes.md](http://tea-notes.md) with [the site](https://tea.example/list)',
      },
    });
    pressSendShortcut();
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
    expect(api.sendToChatSession).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        message: 'Merge tea-notes.md with [the site](https://tea.example/list)',
      }),
    );
  });

  it('sends on Enter and leaves Shift+Enter to the editor', async () => {
    vi.mocked(api.sendToChatSession).mockResolvedValue(undefined as never);
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));

    // Shift+Enter is a new line: the submit hook must not claim it, and the
    // editor must still see it.
    const shiftedEnter = fireEvent.keyDown(screen.getByLabelText('Message'), {
      key: 'Enter',
      shiftKey: true,
    });
    expect(shiftedEnter).toBe(true);
    expect(api.sendToChatSession).not.toHaveBeenCalled();

    pressSendShortcut();

    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
  });

  it('hands a fresh draft that starts with "> " to the terminal', () => {
    const onTerminalEscape = vi.fn();
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        onTerminalEscape={onTerminalEscape}
      />,
    );
    const editor = screen.getByLabelText('Message');

    // What Squisq reports for the two keys: an escaped `>`, then an empty quote.
    fireEvent.change(editor, { target: { value: '\\>\n' } });
    expect(onTerminalEscape).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: '>\n' } });

    expect(onTerminalEscape).toHaveBeenCalledExactlyOnceWith('');
  });

  it('keeps a quote added to a started draft in chat', () => {
    const onTerminalEscape = vi.fn();
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        onTerminalEscape={onTerminalEscape}
      />,
    );
    const editor = screen.getByLabelText('Message');

    fireEvent.change(editor, { target: { value: 'quote this' } });
    fireEvent.change(editor, { target: { value: '> quote this\n' } });

    expect(onTerminalEscape).not.toHaveBeenCalled();
  });

  it('leaves Enter alone outside the typing surface', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.keyDown(screen.getByRole('button', { name: /^send$/i }), {
      key: 'Enter',
    });

    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('focuses the editor when its focus request key changes', async () => {
    const { rerender } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        focusRequestKey={0}
      />,
    );

    const editor = screen.getByTestId('chat-composer').querySelector('.squisq-wysiwyg-editor');
    expect(document.activeElement).not.toBe(editor);

    rerender(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        focusRequestKey={1}
      />,
    );

    await waitFor(() => expect(document.activeElement).toBe(editor));
  });

  it('extends the draft without remounting and stopping active narration', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Narrate prompt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Emit narration chunk' }));

    expect(screen.getByTestId('editor-draft')).toHaveTextContent(
      'Hello from the test dictated words',
    );
    expect(screen.getByRole('button', { name: 'Stop narrating' })).toBeEnabled();
  });
});

describe('ChatComposer To line', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    roleBasedNameOnly.value = false;
  });

  it('shows the role under the recipient name', () => {
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        gezelRole="Scheepstimmerman"
        projectId="default"
        sessionId="session-1"
      />,
    );

    expect(screen.getByText('Tomas')).toBeTruthy();
    expect(screen.getByText('Scheepstimmerman')).toBeTruthy();
  });

  it('replaces the friendly name with the role-based name in boring mode', () => {
    roleBasedNameOnly.value = true;
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        gezelRoleBasedName="scheepstimmerman"
        gezelRole="Scheepstimmerman"
        projectId="default"
        sessionId="session-1"
      />,
    );

    expect(screen.getByText('scheepstimmerman')).toBeTruthy();
    expect(screen.queryByText('Tomas')).toBeNull();
    expect(screen.queryByText('Scheepstimmerman')).toBeNull();
  });
});

describe('ChatComposer thread bar placement', () => {
  let width = 0;
  const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    roleBasedNameOnly.value = false;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => width,
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly cb: ResizeObserverCallback) {}
        observe(): void {
          queueMicrotask(() => this.cb([], this as unknown as ResizeObserver));
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (realClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth);
    }
  });

  const composer = () => (
    <ChatComposer
      gezelId="tomas"
      gezelName="Tomas"
      projectId="default"
      sessionId="session-1"
      belowAddressLine={<div data-testid="thread-bar">threads</div>}
    />
  );

  it('keeps the thread bar open on the To line in a wide composer', async () => {
    width = 900;
    const { container } = render(composer());
    await act(async () => {});
    const threadBar = screen.getByTestId('thread-bar');
    expect(screen.getByTestId('editor-toolbar-after-actions')).not.toContainElement(threadBar);
    expect(container.querySelector('.chat-composer-to')).toContainElement(threadBar);
    expect(threadBar.closest('details')).toBeNull();
  });

  it('puts the recipient picker beside the recipient, before the thread bar', async () => {
    width = 900;
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        recipientGezels={[{ id: 'tomas', name: 'Tomas' } as GezelSummary]}
        onPrimaryRecipientChange={vi.fn()}
        belowAddressLine={<div data-testid="thread-bar">threads</div>}
      />,
    );
    await act(async () => {});
    const picker = screen.getByRole('button', { name: 'Choose recipients' });
    expect(
      picker.compareDocumentPosition(screen.getByTestId('thread-bar')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('moves the thread bar into the editor toolbar in a narrow composer', async () => {
    width = 380;
    render(composer());
    await waitFor(() =>
      expect(screen.getByTestId('editor-toolbar-after-actions')).toContainElement(
        screen.getByTestId('thread-bar'),
      ),
    );
    expect(screen.getAllByTestId('thread-bar')).toHaveLength(1);
  });
});

describe('ChatComposer attached task', () => {
  const powerpointPlan = {
    schemaVersion: 1,
    intent: 'artifact',
    route: 'craftbook',
    confidence: 'high',
    reason: 'exact-output-format',
    visible: true,
    display: {
      label: 'Planned: PowerPoint (.pptx)',
      detail: 'PowerPoint from Content',
      badges: ['PPTX', 'Plan'],
    },
    output: { format: 'pptx', label: 'PowerPoint (.pptx)' },
    craftbook: {
      id: 'powerpoint-deck',
      name: 'PowerPoint from Content',
      invocation: {
        description: 'Please make a PowerPoint about Mongolia.',
        params: { topic: 'Mongolia' },
      },
    },
    requiredTools: ['invoke_craftbook'],
  } satisfies TurnIntentPlan;
  const quietPlan: TurnIntentPlan = {
    schemaVersion: 1,
    intent: 'conversation',
    route: 'none',
    confidence: 'low',
    reason: 'no-strong-signal',
    visible: false,
    display: { label: 'Conversation', badges: [] },
    requiredTools: [],
  };
  const deckListing = {
    items: [
      {
        sourceId: 'bundled',
        kind: 'craftbook-template',
        manifest: {
          kind: 'craftbook-template',
          id: 'powerpoint-deck',
          name: 'PowerPoint from Content',
          description: 'A deck.',
          paramSchema: {
            type: 'object',
            properties: { topic: { type: 'string' }, audience: { type: 'string' } },
          },
          steps: [{ id: 'write', name: 'Write' }],
          entryStepId: 'write',
        },
      },
    ],
    missingToolsets: {},
  };
  // The mock API's default fresh draft; a PATCH echoes it back with the task.
  const draftMeta = {
    id: '2026-09-03-0001',
    projectId: 'default',
    gezelId: 'tomas',
    sessionId: null,
    createdAt: '2026-09-03T12:00:00.000Z',
    updatedAt: '2026-09-03T12:00:00.000Z',
    status: 'draft' as const,
    title: '',
    hasFiles: false,
    fileCount: 0,
    content: '',
  };
  const taskLaunch = { gezels: [], projects: [] };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.listProjectCraftbooks).mockResolvedValue(deckListing as never);
    vi.mocked(api.patchPromptDraft).mockImplementation(
      async (_p, _id, patch) =>
        ({
          ...draftMeta,
          ...(patch.taskLaunch ? { taskLaunch: patch.taskLaunch } : {}),
        }) as never,
    );
  });

  // `vi.clearAllMocks` clears calls, not implementations: hand the shared
  // mocks their defaults back so later suites see a plain composer.
  afterEach(() => {
    vi.mocked(api.listProjectCraftbooks)
      .mockReset()
      .mockResolvedValue({} as never);
    vi.mocked(api.patchPromptDraft)
      .mockReset()
      .mockResolvedValue({} as never);
    vi.mocked(api.getPromptDraft)
      .mockReset()
      .mockResolvedValue(draftMeta as never);
    vi.mocked(api.createChatSession)
      .mockReset()
      .mockResolvedValue({} as never);
  });

  it('offers Tonight on the attached task only while the Night Shift is on', async () => {
    vi.mocked(api.previewTurnIntent).mockResolvedValue(powerpointPlan);
    const { unmount } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia.' },
    });
    const strip = await screen.findByRole('group', { name: 'Attached task: Slide deck' });
    expect(await within(strip).findByRole('button', { name: /tonight/i })).toBeVisible();
    unmount();

    // A later visit reads config afresh (the first mount's answer is cached).
    resetReads();
    vi.mocked(api.getConfig).mockResolvedValueOnce({
      provider: 'mock',
      nightShift: { enabled: false },
    } as never);
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia.' },
    });
    const offStrip = await screen.findByRole('group', { name: 'Attached task: Slide deck' });
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    expect(within(offStrip).queryByRole('button', { name: /tonight/i })).toBeNull();
  });

  it('turns the daemon plan into a suggested task strip above the To line', async () => {
    vi.mocked(api.previewTurnIntent).mockResolvedValue(powerpointPlan);
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );

    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia.' },
    });

    const strip = await screen.findByRole('group', { name: 'Attached task: Slide deck' });
    expect(strip).toHaveAttribute('data-origin', 'suggested');
    expect(strip).toHaveTextContent('Suggested task');
    expect(strip).toHaveTextContent('topic: Mongolia');
    expect(screen.queryByRole('status')).toBeNull();
    expect(api.previewTurnIntent).toHaveBeenCalledWith({
      message: 'Please make a PowerPoint about Mongolia.',
      gezelId: 'tomas',
      projectId: 'default',
    });
    await waitFor(() =>
      expect(api.patchPromptDraft).toHaveBeenCalledWith(
        'default',
        draftMeta.id,
        expect.objectContaining({
          taskLaunch: expect.objectContaining({
            craftbookId: 'powerpoint-deck',
            origin: 'suggested',
          }),
        }),
      ),
    );
  });

  it('clears the suggestion when the plan goes quiet', async () => {
    const latestPreview = deferred<TurnIntentPlan>();
    vi.mocked(api.previewTurnIntent)
      .mockResolvedValueOnce(powerpointPlan)
      .mockReturnValueOnce(latestPreview.promise);
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );

    const editor = screen.getByLabelText('Message');
    fireEvent.change(editor, { target: { value: 'Can you create a PowerPoint' } });
    expect(await screen.findByRole('group', { name: /attached task/i })).toBeVisible();

    fireEvent.change(editor, { target: { value: 'Can you create a PowerPoint about Mongolia' } });
    expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull();
    await waitFor(() => expect(api.previewTurnIntent).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull();

    latestPreview.resolve(quietPlan);
    await waitFor(() => expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull());
  });

  it.each(['pending', 'failed'] as const)(
    'sends the edited message as chat while its new preview is %s',
    async (previewState) => {
      const latestPreview = deferred<TurnIntentPlan>();
      vi.mocked(api.previewTurnIntent)
        .mockResolvedValueOnce(powerpointPlan)
        .mockReturnValueOnce(latestPreview.promise);
      vi.mocked(api.createChatSession).mockResolvedValue({ id: 'session-1' } as never);
      vi.mocked(api.sendToChatSession).mockResolvedValue({
        accepted: true,
        sessionId: 'session-1',
      });
      vi.mocked(streamChatEvents).mockImplementation(async function* () {
        yield { type: 'done' } as never;
      });
      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId={undefined}
          taskLaunch={taskLaunch}
        />,
      );
      const editor = screen.getByLabelText('Message');
      fireEvent.change(editor, { target: { value: 'Please make a PowerPoint about Mongolia.' } });
      await screen.findByRole('group', { name: /attached task/i });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Start the task' })).toBeEnabled(),
      );

      fireEvent.change(editor, { target: { value: 'Ping from the write-flow spec' } });
      await waitFor(() => expect(api.previewTurnIntent).toHaveBeenCalledTimes(2));
      if (previewState === 'failed') {
        await act(async () => latestPreview.reject(new Error('preview unavailable')));
      }
      pressSendShortcut();

      await waitFor(() =>
        expect(api.sendToChatSession).toHaveBeenCalledWith(
          'session-1',
          expect.objectContaining({ message: 'Ping from the write-flow spec' }),
        ),
      );
      expect(api.launchTaskFromChatSession).not.toHaveBeenCalled();
      expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull();
      await act(async () => latestPreview.resolve(quietPlan));
    },
  );

  it('dismissing a suggestion keeps it away while the message is edited, and opts the send out of the route', async () => {
    vi.mocked(api.previewTurnIntent).mockResolvedValue(powerpointPlan);
    vi.mocked(api.createChatSession).mockResolvedValue({ id: 'session-1' } as never);
    vi.mocked(api.sendToChatSession).mockResolvedValue({ accepted: true, sessionId: 'session-1' });
    vi.mocked(streamChatEvents).mockImplementation(async function* () {
      yield { type: 'done' } as never;
    });
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia.' },
    });
    await screen.findByRole('group', { name: /attached task/i });

    fireEvent.click(screen.getByRole('button', { name: 'Remove the attached task' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull());
    await waitFor(() =>
      expect(api.patchPromptDraft).toHaveBeenLastCalledWith('default', draftMeta.id, {
        taskLaunch: null,
      }),
    );

    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia and its steppes.' },
    });
    await waitFor(() => expect(api.previewTurnIntent).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull();

    pressSendShortcut();
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalled());
    expect(api.sendToChatSession).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ turnIntent: 'off' }),
    );
    expect(api.launchTaskFromChatSession).not.toHaveBeenCalled();
  });

  it('sending with an attached task creates it instead of a chat turn', async () => {
    vi.mocked(api.previewTurnIntent).mockResolvedValue(powerpointPlan);
    vi.mocked(api.createChatSession).mockResolvedValue({ id: 'session-1' } as never);
    vi.mocked(api.launchTaskFromChatSession).mockResolvedValue({
      task: { ref: 'default/7', num: 7, projectId: 'default', title: 'Deck' },
      userMessage: { role: 'user', content: 'x', at: '2026-09-24T00:00:01.000Z' },
      receipt: { role: 'assistant', content: 'Started', at: '2026-09-24T00:00:01.000Z' },
      reused: false,
    } as never);
    const onLaunched = vi.fn();
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={{ ...taskLaunch, onLaunched }}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please make a PowerPoint about Mongolia.' },
    });
    await screen.findByRole('group', { name: /attached task/i });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start the task' })).toBeEnabled(),
    );

    pressSendShortcut();
    await waitFor(() => expect(api.launchTaskFromChatSession).toHaveBeenCalled());
    expect(api.launchTaskFromChatSession).toHaveBeenCalledWith('session-1', {
      message: 'Please make a PowerPoint about Mongolia.',
      draftId: draftMeta.id,
      launch: { craftbookId: 'powerpoint-deck', params: { topic: 'Mongolia' } },
    });
    expect(api.sendToChatSession).not.toHaveBeenCalled();
    expect(streamChatEvents).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(onLaunched).toHaveBeenCalledWith(expect.objectContaining({ ref: 'default/7' })),
    );
    await waitFor(() => expect(screen.getByTestId('editor-draft')).toHaveTextContent(''));
    await waitFor(() => expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull());
    // The stale plan must not resurrect the suggestion onto a fresh draft
    // after the message went out: exactly one draft was ever created.
    expect(api.createPromptDraft).toHaveBeenCalledTimes(1);
  });

  it('suggests nothing in an ongoing thread, where the words are a reply', async () => {
    vi.mocked(api.previewTurnIntent).mockResolvedValue(powerpointPlan);
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        taskLaunch={taskLaunch}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please turn this into a PowerPoint.' },
    });

    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(api.previewTurnIntent).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: /attached task/i })).toBeNull();
  });

  /** Mount empty, then pick a task-bearing draft — the way the thread picker hands one over. */
  async function openDraftWithTask() {
    vi.mocked(api.getPromptDraft).mockResolvedValue({
      ...draftMeta,
      taskLaunch: {
        craftbookId: 'powerpoint-deck',
        params: { topic: 'Delft', audience: 'new hires' },
        origin: 'user',
      },
    } as never);
    const { rerender } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );
    expect(screen.getByRole('button', { name: 'Attach a task' })).toBeVisible();
    rerender(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        draftId={draftMeta.id}
        taskLaunch={taskLaunch}
      />,
    );
    return screen.findByRole('group', { name: /attached task/i }, { timeout: 8_000 });
  }

  it('paints a strip from a draft that already carries a task', async () => {
    const strip = await openDraftWithTask();
    expect(strip).toHaveAttribute('data-origin', 'user');
    expect(strip).toHaveTextContent('topic: Delft · audience: new hires');
    expect(screen.getByRole('button', { name: 'Change the attached task' })).toBeVisible();
  }, 15_000);

  it('turns the empty-box hint into the attached task brief, and back when it is removed', async () => {
    await openDraftWithTask();
    await waitFor(() =>
      expect(screen.getByTestId('editor-placeholder').textContent).toBe(
        'Enter any further instructions here for your Slide deck. Click the ↑ icon to start.',
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove the attached task' }));
    await waitFor(() => expect(screen.getByTestId('editor-placeholder').textContent).toBe(''));
  }, 15_000);

  it('can start the attached task with no words, creating the thread first', async () => {
    vi.mocked(api.launchTaskFromChatSession).mockResolvedValue({
      task: { ref: 'default/8', num: 8, projectId: 'default', title: 'Deck' },
      userMessage: { role: 'user', content: '', at: '2026-09-24T00:00:01.000Z' },
      receipt: { role: 'assistant', content: 'Started', at: '2026-09-24T00:00:01.000Z' },
      reused: false,
    } as never);
    vi.mocked(api.createChatSession).mockResolvedValue({ id: 'session-new' } as never);
    await openDraftWithTask();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start the task' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start the task' }));
    await waitFor(() => expect(api.launchTaskFromChatSession).toHaveBeenCalled(), {
      timeout: 8_000,
    });
    expect(api.launchTaskFromChatSession).toHaveBeenCalledWith(
      'session-new',
      expect.objectContaining({ message: '' }),
    );
  }, 15_000);

  it('offers the Task key only on a fresh thread, and never inside a task thread', () => {
    const { rerender } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskLaunch={taskLaunch}
      />,
    );
    expect(screen.getByRole('button', { name: 'Attach a task' })).toBeVisible();
    rerender(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        taskLaunch={taskLaunch}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Attach a task' })).toBeNull();
    rerender(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        taskRef="default/3"
        taskLaunch={taskLaunch}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Attach a task' })).toBeNull();
  });
});

describe('ChatComposer /open command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.revealProject).mockResolvedValue({ ok: true, path: '/tmp/project' });
  });

  it.each(['workspace', 'artifacts'] as const)(
    'opens the project %s folder locally without sending a chat turn',
    async (folder) => {
      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="project-1"
          sessionId="session-1"
        />,
      );

      fireEvent.change(screen.getByLabelText('Message'), {
        target: { value: `/open ${folder}` },
      });
      expect(screen.getByRole('menuitem', { name: `Open ${folder} folder` })).toBeTruthy();
      pressSendShortcut();

      await waitFor(() => expect(api.revealProject).toHaveBeenCalledWith('project-1', folder));
      expect(api.sendToChatSession).not.toHaveBeenCalled();
      expect(api.createChatSession).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByTestId('editor-draft')).toHaveTextContent(''));
    },
  );

  it('offers and opens a recent chat file in the References viewer', async () => {
    const onOpenReference = vi.fn();
    const reference = {
      key: 'workspace:project-1:security/review-scope.md',
      kind: 'workspace' as const,
      path: 'security/review-scope.md',
      projectId: 'project-1',
    };
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="project-1"
        sessionId="session-1"
        recentReferences={[reference]}
        onOpenReference={onOpenReference}
      />,
    );

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '/open scope' } });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open security/review-scope.md' }));

    expect(onOpenReference).toHaveBeenCalledWith(reference);
    expect(api.revealProject).not.toHaveBeenCalled();
    expect(api.sendToChatSession).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('editor-draft')).toHaveTextContent(''));
  });

  it('keeps an unknown target in the editor and explains how to recover', async () => {
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="project-1"
        sessionId="session-1"
      />,
    );

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '/open missing.md' } });
    pressSendShortcut();

    expect(await screen.findByText(/no recent file matches/i)).toBeTruthy();
    expect(screen.getByTestId('editor-draft')).toHaveTextContent('/open missing.md');
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });
});

describe('ChatComposer new thread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.listChatSessions).mockResolvedValue({
      sessions: [{ id: 'old-thread', gezelId: 'tomas', projectId: 'default' } as never],
    });
    vi.mocked(api.createChatSession).mockResolvedValue({ id: 'new-thread' } as never);
    vi.mocked(api.sendToChatSession).mockImplementation(async (sessionId) => ({
      accepted: true,
      sessionId,
    }));
    vi.mocked(streamChatEvents).mockImplementation(() =>
      (async function* completedTurn() {
        yield { type: 'done' as const };
      })(),
    );
  });

  it('sends a quick first message into the new thread the person chose', async () => {
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        freshThread
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    await waitFor(() =>
      expect(api.sendToChatSession).toHaveBeenCalledWith('new-thread', expect.anything()),
    );
    expect(api.createChatSession).toHaveBeenCalledTimes(1);
    expect(api.listChatSessions).not.toHaveBeenCalled();
  });
});

describe('ChatComposer lossless draft submission', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.listChatSessions).mockResolvedValue({ sessions: [] });
    vi.mocked(streamChatEvents).mockImplementation(() =>
      (async function* completedTurn() {
        yield { type: 'done' as const };
      })(),
    );
  });

  it('keeps a locked composer on its recipient even when a pasted draft contains mentions', async () => {
    vi.mocked(api.sendToChatSession).mockResolvedValue({ accepted: true, sessionId: 'session-1' });
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        showAddress={false}
        features={{
          mentions: false,
          dictation: false,
          attachments: false,
          expand: false,
          promptAssist: false,
        }}
      />,
    );
    expect(screen.queryByText('To')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Narrate prompt' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-composer-expand')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Ask @[Ada](gezel:ada)' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.sendToChatSession).mock.lastCall?.[1]).not.toHaveProperty('mentions');
  });

  it('keeps the exact editor draft mounted until the daemon accepts it', async () => {
    const request = deferred<{ accepted: true; sessionId: string }>();
    vi.mocked(api.sendToChatSession).mockReturnValue(request.promise);
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    const editor = screen.getByLabelText<HTMLTextAreaElement>('Message');
    const source = '  Review this\n@[Ada](gezel:ada)\n![diagram](attachments/diagram.png)\n  ';
    fireEvent.change(editor, { target: { value: source } });
    editor.setSelectionRange(4, 10);
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(screen.getByRole('button', { name: /sending/i })).toBeDisabled();
    expect(screen.getByLabelText('Message')).toBe(editor);
    expect(editor.value).toBe(source);
    expect(editor.selectionStart).toBe(4);
    expect(editor.selectionEnd).toBe(10);

    await act(async () => {
      request.resolve({ accepted: true, sessionId: 'session-1' });
      await request.promise;
    });

    await waitFor(() => expect(screen.getByTestId('editor-draft').textContent).toBe(''));
    expect(api.sendToChatSession).toHaveBeenCalledWith('session-1', {
      message: source.trim(),
      mentions: ['ada'],
      draftId: '2026-09-03-0001',
    });
  });

  it('preserves the draft and editor instance when session creation fails', async () => {
    vi.mocked(api.createChatSession).mockRejectedValue(new Error('Failed to fetch'));
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId={undefined} />,
    );

    const editor = screen.getByLabelText<HTMLTextAreaElement>('Message');
    const source = 'A carefully written prompt for @[Ada](gezel:ada)';
    fireEvent.change(editor, { target: { value: source } });
    expect(screen.getByTitle('@Ada')).toBeTruthy();
    editor.setSelectionRange(2, 12);
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(await screen.findByText(/lost the connection to the gezel service/i)).toBeTruthy();
    expect(screen.getByLabelText('Message')).toBe(editor);
    expect(editor.value).toBe(source);
    expect(screen.getByTitle('@Ada')).toBeTruthy();
    expect(editor.selectionStart).toBe(2);
    expect(editor.selectionEnd).toBe(12);
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('shows the model setup explanation and opens setup without losing the unsent draft', async () => {
    const explanation =
      'No chat model is installed on this device. Download or import one in Settings → Artificial intelligence, then send your message again.';
    vi.mocked(api.createChatSession).mockRejectedValueOnce(
      new GezelApiError('Gezel API error 409 on POST /api/sessions', 409, { error: explanation }),
    );
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId={undefined} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(await screen.findByText(explanation)).toBeTruthy();
    expect(screen.queryByText(/Gezel API error 409/)).toBeNull();
    expect(api.sendToChatSession).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message')).toHaveValue('Hello from the test');
    const navigate = vi.fn();
    window.addEventListener('gezel:navigate', navigate);
    try {
      // With nothing installed, Home's first-run setup offers the one-click
      // download; Settings → General (where this used to land) offered nothing.
      fireEvent.click(screen.getByRole('button', { name: 'Set up a model' }));
      expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ detail: { view: 'home' } }));
      expect(takePendingSettingsSection()).toBeNull();
      expect(screen.getByLabelText('Message')).toHaveValue('Hello from the test');
    } finally {
      window.removeEventListener('gezel:navigate', navigate);
    }
  });

  it('shows the server explanation when sending to an existing session is rejected', async () => {
    vi.mocked(api.sendToChatSession).mockRejectedValueOnce(
      new GezelApiError('Gezel API error 409 on POST /api/sessions/session-1/send', 409, {
        error: 'Wait for speech to finish, or stop it first.',
      }),
    );
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    expect(await screen.findByText('Wait for speech to finish, or stop it first.')).toBeTruthy();
    expect(screen.getByLabelText('Message')).toHaveValue('Hello from the test');
    expect(screen.queryByRole('button', { name: 'Choose a model' })).toBeNull();
  });

  it.each([
    ['transport failure', new TypeError('Failed to fetch')],
    ['non-2xx response', new Error('Gezel API POST failed (503): service unavailable')],
    [
      'request cancellation',
      Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
    ],
  ])('preserves exact source after a %s', async (_label, failure) => {
    vi.mocked(api.sendToChatSession).mockRejectedValue(failure);
    vi.mocked(streamChatEvents).mockImplementation((opts) =>
      (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })(),
    );
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    const source = 'Draft with attachment ![x](attachments/x.png)  ';
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: source } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => expect(screen.getByRole('button', { name: /^send$/i })).toBeEnabled());
    expect(screen.getByTestId('editor-draft').textContent).toBe(source);
  });

  it('does not clear text typed while the acceptance response is pending', async () => {
    const request = deferred<{ accepted: true; sessionId: string }>();
    vi.mocked(api.sendToChatSession).mockReturnValue(request.promise);
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Original draft' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'New text typed while sending' },
    });

    await act(async () => {
      request.resolve({ accepted: true, sessionId: 'session-1' });
      await request.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId('editor-draft').textContent).toBe('New text typed while sending');
    });
  });

  it('locks synchronously so a double submission creates and sends only once', async () => {
    const creation = deferred<{ id: string }>();
    vi.mocked(api.createChatSession).mockReturnValue(creation.promise as never);
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'created-session',
    });
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId={undefined} />,
    );

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Send exactly once' } });
    const sendButton = screen.getByRole('button', { name: /^send$/i });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);

    await waitFor(() => expect(api.createChatSession).toHaveBeenCalledTimes(1));
    await act(async () => {
      creation.resolve({ id: 'created-session' });
      await creation.promise;
    });
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
  });
});

describe('ChatComposer server-authoritative cancellation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(streamChatEvents).mockImplementation((opts) =>
      (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })(),
    );
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({
      inflight: {
        userText: 'Create the deck',
        startedAt: Date.now() - 5_000,
        elapsedMs: 5_000,
      },
    });
    vi.mocked(api.cancelChatSessionTurn).mockResolvedValue({ cancelled: true });
  });

  it('shows Stop for a turn that is running on the service after a remount', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^send$/i })).toBeNull();
  });

  it('lets a fresh thread send while the previous thread keeps running', async () => {
    let sessionOneRunning = false;
    let firstStreamSignal: AbortSignal | undefined;
    vi.mocked(api.getChatSessionInflight).mockImplementation(async (sessionId) => ({
      inflight:
        sessionId === 'session-1' && sessionOneRunning
          ? {
              userText: 'Keep working on the first thread',
              startedAt: Date.now() - 5_000,
              elapsedMs: 5_000,
            }
          : null,
    }));
    vi.mocked(api.sendToChatSession).mockImplementation(async (sessionId) => {
      if (sessionId === 'session-1') sessionOneRunning = true;
      return { accepted: true, sessionId };
    });
    vi.mocked(api.createChatSession).mockResolvedValue({ id: 'session-2' } as never);
    vi.mocked(streamChatEvents).mockImplementation((opts) => {
      if (!firstStreamSignal) firstStreamSignal = opts.signal;
      return (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })();
    });

    const { rerender } = render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );
    await waitFor(() => expect(api.getChatSessionInflight).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();

    rerender(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId={undefined} />,
    );

    const sendButton = await screen.findByRole('button', { name: /^send$/i });
    expect(firstStreamSignal?.aborted).toBe(true);
    expect(api.cancelChatSessionTurn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(api.createChatSession).toHaveBeenCalledTimes(1);
      expect(api.sendToChatSession).toHaveBeenCalledWith('session-2', {
        message: 'Hello from the test',
        draftId: '2026-09-03-0001',
      });
    });

    rerender(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => {
      expect(api.cancelChatSessionTurn).toHaveBeenCalledWith('session-1', { stopTask: true });
    });
  });

  it('Escape cancels the service turn, not just the local event stream', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await screen.findByRole('button', { name: /stop/i });
    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(api.cancelChatSessionTurn).toHaveBeenCalledWith('session-1', { stopTask: true });
    });
  });

  it('returns to Send when the accepted turn is idle even if the local SSE misses done', async () => {
    let resolveAcceptedPoll: ((value: { inflight: null }) => void) | undefined;
    const acceptedPoll = new Promise<{ inflight: null }>((resolve) => {
      resolveAcceptedPoll = resolve;
    });
    vi.mocked(api.getChatSessionInflight)
      .mockResolvedValueOnce({ inflight: null })
      .mockReturnValueOnce(acceptedPoll);
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });

    let streamSignal: AbortSignal | undefined;
    vi.mocked(streamChatEvents).mockImplementation((opts) => {
      streamSignal = opts.signal;
      return (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })();
    });

    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await waitFor(() => {
      expect(api.getChatSessionInflight).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    await waitFor(() => {
      expect(api.sendToChatSession).toHaveBeenCalledWith('session-1', {
        message: 'Hello from the test',
        draftId: '2026-09-03-0001',
      });
      expect(api.getChatSessionInflight).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolveAcceptedPoll?.({ inflight: null });
      await acceptedPoll;
    });

    expect(await screen.findByRole('button', { name: /^send$/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull();
    expect(streamSignal?.aborted).toBe(true);
  });

  it('does not let an idle poll started before acceptance clear the new turn', async () => {
    let resolveStalePoll: ((value: { inflight: null }) => void) | undefined;
    const stalePoll = new Promise<{ inflight: null }>((resolve) => {
      resolveStalePoll = resolve;
    });
    vi.mocked(api.getChatSessionInflight)
      .mockReturnValueOnce(stalePoll)
      .mockResolvedValueOnce({
        inflight: {
          userText: 'Hello from the test',
          startedAt: Date.now(),
          elapsedMs: 0,
        },
      });
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });

    let streamSignal: AbortSignal | undefined;
    vi.mocked(streamChatEvents).mockImplementation((opts) => {
      streamSignal = opts.signal;
      return (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })();
    });

    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await waitFor(() => {
      expect(api.getChatSessionInflight).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    await waitFor(() => {
      expect(api.getChatSessionInflight).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolveStalePoll?.({ inflight: null });
      await stalePoll;
    });

    expect(screen.getByRole('button', { name: /stop/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^send$/i })).toBeNull();
    expect(streamSignal?.aborted).toBe(false);
  });
});

describe('ChatComposer mid-turn nudge + interrupt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({
      inflight: {
        userText: 'Create the deck',
        startedAt: Date.now() - 5_000,
        elapsedMs: 5_000,
      },
    });
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });
    vi.mocked(api.interruptChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });
  });

  it('shows only Stop while the draft is empty', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^nudge$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^interrupt$/i })).toBeNull();
  });

  it('offers Nudge and Interrupt on a phone, which queues sends like the desktop', async () => {
    const previousBridge = window.__GEZEL__;
    window.__GEZEL__ = { token: 'test', capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    try {
      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
        />,
      );
      await screen.findByRole('button', { name: /stop/i });
      fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
      expect(await screen.findByRole('button', { name: /^nudge$/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^interrupt$/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Narrate prompt' })).toBeNull();
    } finally {
      window.__GEZEL__ = previousBridge;
    }
  });

  it('keeps the draft editable without offering unavailable audio or queued sends', async () => {
    const previousBridge = window.__GEZEL__;
    window.__GEZEL__ = {
      token: 'test',
      capabilities: { ...OFFLINE_RUNTIME_CAPABILITIES, queuedChat: false },
    };
    try {
      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
        />,
      );
      await screen.findByRole('button', { name: /stop/i });
      fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
      expect(screen.queryByRole('button', { name: /^nudge$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^interrupt$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Narrate prompt' })).toBeNull();
      pressSendShortcut();
      expect(api.sendToChatSession).not.toHaveBeenCalled();
      expect(api.interruptChatSession).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Message')).toHaveValue('Hello from the test');
      expect(api.previewTurnIntent).not.toHaveBeenCalled();
    } finally {
      window.__GEZEL__ = previousBridge;
    }
  });

  it('typing mid-turn reveals Nudge + Interrupt, and Nudge queues with the flag', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await screen.findByRole('button', { name: /stop/i });
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));

    const nudgeBtn = await screen.findByRole('button', { name: /^nudge$/i });
    expect(screen.getByRole('button', { name: /^interrupt$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /stop/i })).toBeTruthy();

    fireEvent.click(nudgeBtn);
    await waitFor(() => {
      expect(api.sendToChatSession).toHaveBeenCalledWith('session-1', {
        message: 'Hello from the test',
        nudge: true,
        draftId: '2026-09-03-0001',
      });
    });
    // The draft cleared: the editor remounted empty and the mid-turn
    // action buttons folded back to Stop only.
    await waitFor(() => {
      expect(screen.getByTestId('editor-draft').textContent).toBe('');
    });
    expect(screen.queryByRole('button', { name: /^nudge$/i })).toBeNull();
  });

  it('Enter mid-turn queues a nudge instead of silently doing nothing', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await screen.findByRole('button', { name: /stop/i });
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    pressSendShortcut();

    await waitFor(() => {
      expect(api.sendToChatSession).toHaveBeenCalledWith('session-1', {
        message: 'Hello from the test',
        nudge: true,
        draftId: '2026-09-03-0001',
      });
    });
  });

  it('Interrupt sends the draft through the interrupt endpoint', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await screen.findByRole('button', { name: /stop/i });
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^interrupt$/i }));

    await waitFor(() => {
      expect(api.interruptChatSession).toHaveBeenCalledWith('session-1', {
        message: 'Hello from the test',
        draftId: '2026-09-03-0001',
      });
    });
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it.each([
    ['Nudge', 'sendToChatSession'],
    ['Interrupt', 'interruptChatSession'],
  ] as const)('keeps the live draft when %s submission fails', async (buttonName, method) => {
    vi.mocked(api[method]).mockRejectedValue(new Error('service unavailable'));
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    await screen.findByRole('button', { name: /stop/i });
    const editor = screen.getByLabelText<HTMLTextAreaElement>('Message');
    fireEvent.change(editor, { target: { value: 'Do not lose this steering note' } });
    editor.setSelectionRange(3, 11);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${buttonName}$`, 'i') }));

    expect(await screen.findByText('service unavailable')).toBeTruthy();
    expect(screen.getByLabelText('Message')).toBe(editor);
    expect(editor.value).toBe('Do not lose this steering note');
    expect(editor.selectionStart).toBe(3);
    expect(editor.selectionEnd).toBe(11);
  });
});

describe('ChatComposer recipient picker', () => {
  const gezels = [
    { id: 'tomas', name: 'Tomas', role: 'Meester', updatedAt: '2026-07-30T00:00:00.000Z' },
    { id: 'ada', name: 'Ada', role: 'Developer', updatedAt: '2026-07-30T00:00:00.000Z' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });
    vi.mocked(streamChatEvents).mockImplementation((opts) =>
      (async function* waitForAbort() {
        await new Promise<void>((_, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener('abort', abort, { once: true });
        });
      })(),
    );
  });

  it('uses the row action to replace the primary recipient', async () => {
    const onPrimaryRecipientChange = vi.fn();
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        recipientGezels={gezels}
        onPrimaryRecipientChange={onPrimaryRecipientChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose recipients' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Talk to Ada' }));

    expect(onPrimaryRecipientChange).toHaveBeenCalledWith('ada');
  });

  it('keeps the live editor when a late placeholder update arrives for the same recipient', () => {
    const { rerender } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        placeholder="Ask Tomas a question."
      />,
    );
    const editor = screen.getByLabelText<HTMLTextAreaElement>('Message');
    fireEvent.change(editor, { target: { value: 'Keep this draft while the crew loads' } });
    editor.focus();
    editor.setSelectionRange(5, 15);

    rerender(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId={undefined}
        placeholder="Talk with Tomas about project ideas."
      />,
    );

    expect(screen.getByLabelText('Message')).toBe(editor);
    expect(editor).toHaveFocus();
    expect(editor).toHaveValue('Keep this draft while the crew loads');
    expect(editor.selectionStart).toBe(5);
    expect(editor.selectionEnd).toBe(15);
  });

  it('refreshes the recipient placeholder without losing the current draft', () => {
    const { rerender } = render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        placeholder="Ask Tomas a question."
      />,
    );

    expect(screen.getByTestId('editor-placeholder').textContent).toBe('Ask Tomas a question.');
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    expect(screen.getByTestId('editor-draft').textContent).toBe('Hello from the test');

    rerender(
      <ChatComposer
        gezelId="ada"
        gezelName="Ada"
        projectId="default"
        sessionId="session-1"
        placeholder="Ask Ada a question."
      />,
    );

    expect(screen.getByTestId('editor-placeholder').textContent).toBe('Ask Ada a question.');
    expect(screen.getByTestId('editor-draft').textContent).toBe('Hello from the test');
  });

  it('adds a secondary recipient to the To line and fans the message out', async () => {
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        recipientGezels={gezels}
        onPrimaryRecipientChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose recipients' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Ada to recipients' }));

    expect(screen.getByRole('button', { name: 'Remove Ada from recipients' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Ada to recipients' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => {
      expect(api.sendToChatSession).toHaveBeenCalledWith('session-1', {
        message: 'Hello from the test',
        mentions: ['ada'],
        draftId: '2026-09-03-0001',
      });
    });
  });
});

describe('ChatComposer ordinary-session fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.listChatSessions).mockResolvedValue({
      sessions: [
        {
          id: 'night-shift-session',
          gezelId: 'tomas',
          projectId: 'default',
          title: 'Night-shift oversight',
          taskRef: 'default/1',
          archived: false,
          providerName: 'openai',
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
        },
        {
          id: 'ordinary-session',
          gezelId: 'tomas',
          projectId: 'default',
          title: 'Morning chat',
          archived: false,
          providerName: 'openai',
          createdAt: new Date(Date.now() - 1_000).toISOString(),
          lastActivityAt: new Date(Date.now() - 1_000).toISOString(),
        },
      ],
    });
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'ordinary-session',
    });
    vi.mocked(streamChatEvents).mockImplementation(() =>
      (async function* completedTurn() {
        yield { type: 'done' as const };
      })(),
    );
  });

  it('skips a newer task session when the switcher has not auto-picked yet', async () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId={undefined} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => {
      expect(api.sendToChatSession).toHaveBeenCalledWith('ordinary-session', {
        message: 'Hello from the test',
        draftId: '2026-09-03-0001',
      });
    });
    expect(api.createChatSession).not.toHaveBeenCalled();
  });
});

describe('ChatComposer transport resilience', () => {
  const toolEvent = (name: string) => ({
    type: 'tool' as const,
    name,
    durationMs: 10,
    success: true,
  });
  const transportError = () => {
    // Chromium's exact message when a fetch body stream dies mid-read —
    // the raw string that used to land verbatim in the composer.
    return new TypeError('network error');
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.sendToChatSession).mockResolvedValue({
      accepted: true,
      sessionId: 'session-1',
    });
  });

  it('reconnects after a mid-turn transport break and dedupes replayed tool events', async () => {
    // Mount poll idle; the post-send poll must report the turn still
    // running so it doesn't settle the turn before the reconnect fires;
    // later polls go idle again once the reconnected stream delivers done.
    vi.mocked(api.getChatSessionInflight)
      .mockResolvedValueOnce({ inflight: null })
      .mockResolvedValueOnce({
        inflight: { userText: 'Hello from the test', startedAt: Date.now(), elapsedMs: 0 },
      })
      .mockResolvedValue({ inflight: null });

    const onToolActivity = vi.fn();
    vi.mocked(streamChatEvents)
      .mockImplementationOnce(() =>
        (async function* firstConnection() {
          yield toolEvent('read_file');
          yield toolEvent('write_file');
          throw transportError();
        })(),
      )
      .mockImplementationOnce(() =>
        (async function* reconnectedWithReplay() {
          // The event bus replays the in-flight turn's history on
          // resubscribe — the composer must not re-emit these two.
          yield toolEvent('read_file');
          yield toolEvent('write_file');
          yield toolEvent('list_dir');
          yield { type: 'done' as const };
        })(),
      );

    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        onToolActivity={onToolActivity}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => expect(streamChatEvents).toHaveBeenCalledTimes(2), { timeout: 3_000 });
    expect(await screen.findByRole('button', { name: /^send$/i }, { timeout: 3_000 })).toBeTruthy();
    expect(onToolActivity).toHaveBeenCalledTimes(3);
    expect(onToolActivity.mock.calls.map(([tool]) => tool.name)).toEqual([
      'read_file',
      'write_file',
      'list_dir',
    ]);
    expect(screen.queryByText(/network error/i)).toBeNull();
  });

  it('leaves a failed turn to the timeline instead of repeating it under the composer', async () => {
    // The timeline shows a failed turn on the live bubble and again as the
    // "Last turn failed" card with Retry; a copy here put one engine-busy
    // sentence on screen three times. The plain wording and the setup button
    // live on that card now (ChatTimelineView.focus-error.test.tsx).
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(streamChatEvents).mockImplementation(() =>
      (async function* rejectedTurn() {
        yield {
          type: 'error' as const,
          error:
            'engine llama-cpp:qwen3.8-27b-q2:0 is busy serving requests and did not drain within 30s — not evicting.',
        };
        yield { type: 'done' as const };
      })(),
    );

    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => expect(streamChatEvents).toHaveBeenCalled(), { timeout: 3_000 });
    expect(await screen.findByRole('button', { name: /^send$/i }, { timeout: 3_000 })).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByText(/did not drain/)).toBeNull();
    expect(document.querySelector('.chat-composer-error')).toBeNull();
  });

  it('gives up after repeated transport failures with a readable message, not the raw error', async () => {
    vi.useFakeTimers();
    try {
      // Mount poll idle, then the daemon is unreachable — the inflight
      // poll rejecting must not mask or clear the transport failure.
      vi.mocked(api.getChatSessionInflight)
        .mockResolvedValueOnce({ inflight: null })
        .mockRejectedValue(new Error('Gezel API transport unavailable on GET: Failed to fetch'));
      vi.mocked(streamChatEvents).mockImplementation(() =>
        // biome-ignore lint/correctness/useYield: the stream dies before yielding any frame
        (async function* alwaysBroken() {
          throw transportError();
        })(),
      );

      render(
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
        />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
      fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

      // Walk through every reconnect backoff (500+1000+2000+4000+5000ms).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });

      expect(streamChatEvents).toHaveBeenCalledTimes(6);
      expect(screen.getByText(/lost the connection to the gezel service/i)).toBeTruthy();
      expect(screen.queryByText(/^network error$/i)).toBeNull();
      expect(screen.getByRole('button', { name: /^send$/i })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChatComposer expand toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
  });

  it('keeps trailing mode controls anchored after the expand toggle', () => {
    render(
      <ChatComposer
        gezelId="tomas"
        gezelName="Tomas"
        projectId="default"
        sessionId="session-1"
        addressLineTrailing={<span data-testid="address-line-trailing">Modes</span>}
      />,
    );

    const toggle = screen.getByTestId('chat-composer-expand');
    const trailing = screen.getByTestId('address-line-trailing');
    expect(toggle.nextElementSibling).toBe(trailing);
    expect(trailing.nextElementSibling).toBeNull();
  });

  it('asks for the toolbar under the draft', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    expect(screen.getByTestId('editor-toolbar-position').textContent).toBe('bottom');
  });

  it('hands the draft the chat window and gives it back', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    const composer = screen.getByTestId('chat-composer');
    const toggle = screen.getByTestId('chat-composer-expand');
    expect(composer.getAttribute('data-composer-expanded')).toBeNull();
    expect(screen.getByTestId('editor-heights').textContent).toBe('104px/50vh');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);

    expect(composer.getAttribute('data-composer-expanded')).toBe('true');
    // Expanded, the shell fills its frame rather than growing with the text.
    expect(screen.getByTestId('editor-heights').textContent).toBe('100%/100%');
    expect(screen.getByTestId('chat-composer-expand')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('chat-composer-expand'));

    expect(composer.getAttribute('data-composer-expanded')).toBeNull();
    expect(screen.getByTestId('editor-heights').textContent).toBe('104px/50vh');
  });

  it('stays reachable while a turn is running', () => {
    render(
      <ChatComposer gezelId="tomas" gezelName="Tomas" projectId="default" sessionId="session-1" />,
    );

    fireEvent.click(screen.getByTestId('chat-composer-expand'));
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));

    expect(screen.getByTestId('chat-composer').getAttribute('data-composer-expanded')).toBe('true');
    expect(screen.getByTestId('chat-composer-expand')).toBeTruthy();
  });
});

describe('ChatComposer before a model arrives', () => {
  const tomas = { id: 'tomas', name: 'Tomas' } as GezelSummary;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
  });

  it('holds the message and points at setup while no model can answer', async () => {
    vi.mocked(api.sendToChatSession).mockResolvedValue(undefined as never);
    const navigate = vi.fn();
    const onNavigate = (event: Event) => navigate((event as CustomEvent).detail);
    window.addEventListener('gezel:navigate', onNavigate);
    try {
      render(
        <FirstRunProvider value={true}>
          <ChatComposer
            gezelId="tomas"
            gezelName="Tomas"
            projectId="default"
            sessionId="session-1"
            recipientGezels={[tomas]}
          />
        </FirstRunProvider>,
      );

      expect(screen.getByTestId('chat-waiting-for-model')).toHaveTextContent(
        "Can't send yet: no AI model is downloaded",
      );
      const sendKey = screen.getByRole('button', { name: /^send$/i });
      expect(sendKey).toBeDisabled();
      expect(sendKey).toHaveAttribute('title', "Can't send yet: no AI model is downloaded");
      // The draft can still be written; Enter does not send it.
      fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
      pressSendShortcut();
      await act(async () => {});
      expect(api.sendToChatSession).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Get started' }));
      expect(navigate).toHaveBeenCalledWith({ view: 'home' });
    } finally {
      window.removeEventListener('gezel:navigate', onNavigate);
    }
  });

  // Home said "downloading the AI model · 0%" while a crew member's chat
  // said "no AI model is downloaded", about the same download.
  it("names the first model's download the way Home does", async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'llama-cpp',
      defaultModel: { 'llama-cpp': 'gemma4-e4b-q4' },
    } as never);
    vi.mocked(api.listLlamaCppActiveInstalls).mockResolvedValue({
      installs: [
        {
          catalogId: 'gemma4-e4b-q4',
          bytesWritten: 42,
          totalBytes: 100,
          phase: 'downloading',
        },
      ],
    } as never);
    try {
      render(
        <FirstRunProvider value={true}>
          <ChatComposer
            gezelId="tomas"
            gezelName="Tomas"
            projectId="default"
            sessionId="session-1"
            recipientGezels={[tomas]}
          />
        </FirstRunProvider>,
      );

      await waitFor(() =>
        expect(screen.getByTestId('chat-waiting-for-model')).toHaveTextContent(
          "Can't send yet: downloading the AI model · 42%",
        ),
      );
      expect(screen.getByRole('button', { name: /^send$/i })).toBeDisabled();
      // The download's progress lives on Home, so the way there stays.
      expect(screen.getByRole('button', { name: 'Get started' })).toBeInTheDocument();
    } finally {
      vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
      vi.mocked(api.listLlamaCppActiveInstalls).mockResolvedValue({ installs: [] } as never);
    }
  });

  it("names the setup's own state when the surface runs setup", () => {
    render(
      <FirstRunProvider value={true}>
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
          recipientGezels={[tomas]}
          waitingStatus="downloading the AI model · 42%"
        />
      </FirstRunProvider>,
    );

    expect(screen.getByTestId('chat-waiting-for-model')).toHaveTextContent(
      "Can't send yet: downloading the AI model · 42%",
    );
    expect(screen.queryByRole('button', { name: 'Get started' })).toBeNull();
    expect(screen.getByRole('button', { name: /^send$/i })).toBeDisabled();
  });

  it('does not hold a gezel with a provider of its own', () => {
    render(
      <FirstRunProvider value={true}>
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId="session-1"
          recipientGezels={[{ ...tomas, provider: 'anthropic' }]}
        />
      </FirstRunProvider>,
    );

    expect(screen.queryByTestId('chat-waiting-for-model')).toBeNull();
    expect(screen.getByRole('button', { name: /^send$/i })).not.toBeDisabled();
  });
});

// The welcome asks for a first request while the model downloads. Send used
// to be dead until it landed, so the person had to come back and press it.
describe('ChatComposer holding a first request until the model is ready', () => {
  const tomas = { id: 'tomas', name: 'Tomas' } as GezelSummary;
  const FLAG = 'gezel:home:send-when-ready';

  function Composer({
    firstRun,
    sendWhenReady = true,
    gezels = [tomas],
    sessionId = 'session-1',
  }: {
    firstRun: boolean;
    sendWhenReady?: boolean;
    gezels?: GezelSummary[];
    sessionId?: string;
  }) {
    return (
      <FirstRunProvider value={firstRun}>
        <ChatComposer
          gezelId="tomas"
          gezelName="Tomas"
          projectId="default"
          sessionId={sessionId}
          recipientGezels={gezels}
          waitingStatus="downloading the AI model · 42%"
          sendWhenReady={sendWhenReady}
        />
      </FirstRunProvider>
    );
  }

  const held = () => screen.getByTestId('chat-waiting-for-model');
  const sendKey = () => screen.getByRole('button', { name: /^send$/i });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.mocked(api.getChatSessionInflight).mockResolvedValue({ inflight: null });
    vi.mocked(api.sendToChatSession).mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('queues the request on Send rather than refusing it', async () => {
    render(<Composer firstRun />);

    // Send is live, so the line beside it cannot say "can't send".
    expect(held()).toHaveTextContent('Sends when ready: downloading the AI model · 42%');
    expect(sendKey()).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());
    await act(async () => {});

    expect(held()).toHaveTextContent(
      'Queued: sends when the AI model is ready · downloading the AI model · 42%',
    );
    expect(screen.getByRole('button', { name: "Don't send" })).toBeInTheDocument();
    expect(api.sendToChatSession).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(FLAG)).toBe('1');
    // Still a draft the person can change.
    expect(screen.getByTestId('editor-draft')).toHaveTextContent('Hello from the test');
  });

  it('queues on Enter as well', async () => {
    render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    pressSendShortcut();
    await act(async () => {});

    expect(held()).toHaveTextContent('Queued: sends when the AI model is ready');
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('has nothing to queue while the draft is empty', async () => {
    render(<Composer firstRun />);
    fireEvent.click(sendKey());
    await act(async () => {});

    expect(held()).toHaveTextContent('Sends when ready:');
    expect(window.localStorage.getItem(FLAG)).toBeNull();
  });

  it("takes the request back with Don't send", async () => {
    const { rerender } = render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());

    fireEvent.click(screen.getByRole('button', { name: "Don't send" }));

    expect(held()).toHaveTextContent('Sends when ready: downloading the AI model · 42%');
    expect(screen.queryByRole('button', { name: "Don't send" })).toBeNull();
    expect(window.localStorage.getItem(FLAG)).toBeNull();
    // The words stay; only the promise to send them is withdrawn.
    expect(screen.getByTestId('editor-draft')).toHaveTextContent('Hello from the test');

    rerender(<Composer firstRun={false} sendWhenReady={false} />);
    await act(async () => {});
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('withdraws a queued request the person erased', async () => {
    render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());
    expect(held()).toHaveTextContent('Queued:');

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '' } });

    expect(held()).toHaveTextContent('Sends when ready:');
    expect(window.localStorage.getItem(FLAG)).toBeNull();
  });

  it('sends the queued request once, the moment the model becomes ready', async () => {
    const { rerender } = render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());
    expect(held()).toHaveTextContent('Queued:');

    // The surface stops offering to queue a beat before the wait ends; the
    // request it already holds must survive that.
    rerender(<Composer firstRun sendWhenReady={false} />);
    expect(held()).toHaveTextContent('Queued:');
    expect(api.sendToChatSession).not.toHaveBeenCalled();

    rerender(<Composer firstRun={false} sendWhenReady={false} />);

    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.sendToChatSession).mock.calls[0]?.[0]).toBe('session-1');
    expect(vi.mocked(api.sendToChatSession).mock.calls[0]?.[1]).toMatchObject({
      message: 'Hello from the test',
    });
    expect(window.localStorage.getItem(FLAG)).toBeNull();
    expect(screen.queryByTestId('chat-waiting-for-model')).toBeNull();

    rerender(<Composer firstRun={false} sendWhenReady={false} />);
    await act(async () => {});
    expect(api.sendToChatSession).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the model becomes ready and nothing was queued', async () => {
    const { rerender } = render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));

    rerender(<Composer firstRun={false} sendWhenReady={false} />);
    await act(async () => {});

    expect(api.sendToChatSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('editor-draft')).toHaveTextContent('Hello from the test');
  });

  it('picks the queue back up after a reload during the download', async () => {
    window.localStorage.setItem(FLAG, '1');
    // A reloaded window first reads "not waiting", before the first-run
    // answer is in. That must not send, or the turn would only fail.
    const { rerender } = render(<Composer firstRun={false} sendWhenReady={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    await act(async () => {});
    expect(api.sendToChatSession).not.toHaveBeenCalled();

    rerender(<Composer firstRun />);
    expect(held()).toHaveTextContent('Queued: sends when the AI model is ready');

    rerender(<Composer firstRun={false} sendWhenReady={false} />);
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(FLAG)).toBeNull();
  });

  // The queue is for one request in one thread; nobody pressed Send on the
  // draft another thread brings up.
  it('drops the queue when the person moves to another thread', async () => {
    const { rerender } = render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());
    expect(held()).toHaveTextContent('Queued:');

    rerender(<Composer firstRun sessionId="session-2" />);
    expect(held()).toHaveTextContent('Sends when ready:');
    expect(window.localStorage.getItem(FLAG)).toBeNull();

    rerender(<Composer firstRun={false} sendWhenReady={false} sessionId="session-2" />);
    await act(async () => {});
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('does not let a starter ride out on a Send pressed for other words', async () => {
    const { rerender } = render(<Composer firstRun />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());
    expect(held()).toHaveTextContent('Queued:');

    // A first-project key replaces the draft with a sentence to edit.
    act(() => queueComposerPrefill('default', 'Plan a trip to…', undefined, { replace: true }));
    expect(held()).toHaveTextContent('Sends when ready:');

    rerender(<Composer firstRun={false} sendWhenReady={false} />);
    await act(async () => {});
    expect(api.sendToChatSession).not.toHaveBeenCalled();
  });

  it('leaves a helper with a provider of its own alone', async () => {
    render(<Composer firstRun gezels={[{ ...tomas, provider: 'anthropic' }]} />);

    expect(screen.queryByTestId('chat-waiting-for-model')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(sendKey());

    // It can answer now, so Send sends.
    await waitFor(() => expect(api.sendToChatSession).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(FLAG)).toBeNull();
  });
});
