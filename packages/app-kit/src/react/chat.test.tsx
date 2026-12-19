import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_TURN_LIMITS, type AiTurnMessage } from '../port/chat.js';
import type { AiChatKnowledge } from '../port/knowledge.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import {
  type ChatRunEvent,
  type ChatRunOutcome,
  type ChatRunRequest,
  type ChatRunner,
  type ChatStore,
  createMemoryChatStore,
  fitHistory,
} from './chat-session.js';
import { Chat, ChatComposer, ChatPicker, ChatTranscript } from './chat.js';
import { AiProvider } from './context.js';
import { GenerationStatus } from './generation.js';
import { useAiKnowledge } from './use-ai-knowledge.js';

afterEach(cleanup);

const science: AiChatKnowledge = {
  outcome: 'used',
  sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
  evidence: [{ title: 'Roses', catalogId: 'science', text: 'Roses are red.' }],
};

function send(text: string) {
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('<Chat>', () => {
  it('runs a tool turn with the app’s tools and keeps the transcript for the next turn', async () => {
    const histories: unknown[] = [];
    const host = createFakeAiHost({
      preferences: { enabled: true },
      turn: async (request, run) => {
        histories.push(request.history);
        const result = await run.call('read_note', { path: 'todo.md' });
        run.delta(`It says ${result.text}`);
        return `It says ${result.text}`;
      },
    });
    const store = createMemoryChatStore();
    render(
      <AiProvider host={host}>
        <Chat
          instructions="You help with notes."
          knowledge={false}
          store={store}
          tools={[
            {
              definition: {
                name: 'read_note',
                description: 'Read a note.',
                parameters: { type: 'object', properties: { path: { type: 'string' } } },
              },
              run: async (args) => ({ text: `milk (from ${String(args.path)})` }),
            },
          ]}
        />
      </AiProvider>,
    );
    send('What is on my list?');
    await screen.findByText('It says milk (from todo.md)');
    expect(screen.getByText('Used 1 tool:')).toBeTruthy();
    expect(screen.getByText('Read note', { selector: '.gk-chat-steps-names' })).toBeTruthy();
    send('And after that?');
    await waitFor(() => expect(histories).toHaveLength(2));
    expect(histories[0]).toEqual([]);
    expect(histories[1]).toEqual([
      { role: 'user', content: 'What is on my list?' },
      { role: 'assistant', content: 'It says milk (from todo.md)' },
    ]);
    await waitFor(async () => expect(await store.list()).toHaveLength(1));
    expect((await store.list())[0]?.title).toBe('What is on my list?');
  });

  it('offers catalog passages to a turn, numbered, and shows the sources', async () => {
    const contexts: Array<string | undefined> = [];
    const host = createFakeAiHost({
      preferences: { enabled: true },
      knowledge: { found: science, articles: null },
      turn: async (request) => {
        contexts.push(request.context);
        return 'Red [1].';
      },
    });
    render(
      <AiProvider host={host}>
        <Chat instructions="Help." />
      </AiProvider>,
    );
    send('What color are roses?');
    await screen.findByText(/Knowledge: Science/);
    expect(contexts[0]).toContain('[1] Roses (Science)\nRoses are red.');
  });

  it('falls back to a plain chat where the host has no tool turns', async () => {
    const host = createFakeAiHost({ preferences: { enabled: true }, reply: () => 'Plain answer' });
    (host as { runTurn?: unknown }).runTurn = undefined;
    render(
      <AiProvider host={host}>
        <Chat instructions="Help." />
      </AiProvider>,
    );
    send('Hello?');
    await screen.findByText('Plain answer');
    expect(host.calls).toContain('chat');
  });

  it('stops a turn and says so', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      turn: (_request, run) =>
        new Promise((resolve) => {
          run.delta('Partly');
          run.signal.addEventListener('abort', () => resolve('Partly'));
        }),
    });
    render(
      <AiProvider host={host}>
        <Chat instructions="Help." />
      </AiProvider>,
    );
    send('Go');
    await screen.findByText('Partly');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    await screen.findByText('Stopped.');
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('lists conversations and opens an earlier one', async () => {
    const store: ChatStore = createMemoryChatStore();
    await store.save({
      id: 'chat-earlier-1',
      title: 'Earlier talk',
      turns: [
        {
          id: 't1',
          question: 'First question',
          answer: 'First answer',
          status: 'done',
          error: null,
          knowledge: null,
          steps: [],
          truncated: false,
        },
      ],
      transcript: [],
      updatedAt: 1,
    });
    const host = createFakeAiHost({ preferences: { enabled: true } });
    render(
      <AiProvider host={host}>
        <Chat instructions="Help." store={store} showChats />
      </AiProvider>,
    );
    const list = await screen.findByRole('navigation', { name: 'Chats' });
    await act(async () => {
      fireEvent.click(await within(list).findByRole('button', { name: 'Earlier talk' }));
    });
    expect(screen.getByText('First answer')).toBeTruthy();
  });
});

/** A runner whose turns the test ends by hand. */
function createTestRunner() {
  const started: { request: ChatRunRequest; emit: (event: ChatRunEvent) => void }[] = [];
  const endings: ((outcome: ChatRunOutcome) => void)[] = [];
  const cancelled: string[] = [];
  const detached: string[] = [];
  const run = (id: string) => {
    let end: (outcome: ChatRunOutcome) => void = () => undefined;
    const done = new Promise<ChatRunOutcome>((resolve) => {
      end = resolve;
    });
    endings.push(end);
    return {
      done,
      cancel: () => {
        cancelled.push(id);
        end({ status: 'stopped' });
      },
      detach: () => detached.push(id),
    };
  };
  let joinable: ((emit: (event: ChatRunEvent) => void) => void) | null = null;
  const runner: ChatRunner = {
    start(request, onEvent) {
      started.push({ request, emit: onEvent });
      return run(request.conversationId);
    },
    join(conversationId, onEvent) {
      if (!joinable) return null;
      joinable(onEvent);
      return run(conversationId);
    },
  };
  return {
    runner,
    started,
    cancelled,
    detached,
    end: (outcome: ChatRunOutcome) => endings.shift()?.(outcome),
    joinWith: (emit: typeof joinable) => {
      joinable = emit;
    },
  };
}

const earlierTurn = {
  id: 't1',
  question: 'First question',
  answer: 'Half',
  status: 'answering' as const,
  error: null,
  knowledge: null,
  steps: [],
  truncated: false,
};

describe('<Chat> with a runner', () => {
  it('sends only the text and its attachments, and shows the steps as they come', async () => {
    const test = createTestRunner();
    const sent = vi.fn();
    render(
      <Chat
        runner={test.runner}
        attachments={[{ id: 'a1', name: 'access.log', detail: '2 lines' }]}
        onSent={sent}
        renderTurnFooter={(turn) =>
          turn.data ? <p>Found {String((turn.data as { issues: number }).issues)}</p> : null
        }
      />,
    );
    send('What happened?');
    expect(sent).toHaveBeenCalledOnce();
    const [first] = test.started;
    expect(first?.request).toMatchObject({
      text: 'What happened?',
      attachments: [{ id: 'a1', name: 'access.log' }],
    });
    const running = {
      id: 's1',
      tool: 'grep',
      summary: 'Searched for export',
      state: 'running' as const,
      isError: false,
      durationMs: 0,
    };
    await act(async () => {
      first?.emit({ kind: 'step', step: running });
      first?.emit({ kind: 'delta', text: 'The log ' });
    });
    expect(screen.getByText('Searched for export', { selector: '.gk-chat-step-now' })).toBeTruthy();
    await act(async () => {
      first?.emit({ kind: 'step', step: { ...running, state: 'done', durationMs: 1200 } });
      first?.emit({ kind: 'delta', text: 'shows it.' });
      test.end({ status: 'done', data: { issues: 1 } });
    });
    await screen.findByText('Found 1');
    expect(screen.getByText('The log shows it.')).toBeTruthy();
    expect(screen.getByText('Used 1 tool:')).toBeTruthy();
    expect(screen.getAllByText('Searched for export')).toHaveLength(1);
    expect(screen.getByText('· 1.2 s')).toBeTruthy();
    const question = screen.getByText('What happened?').parentElement as HTMLElement;
    expect(within(question).getByText('access.log')).toBeTruthy();
  });

  it('picks a conversation from one line, starts another, and deletes the open one', () => {
    const onOpen = vi.fn();
    const onNew = vi.fn();
    const onRemove = vi.fn();
    const chats = [
      { id: 'a', title: 'Who can export?', updatedAt: 2, turns: 3 },
      { id: 'b', title: '', updatedAt: 1, turns: 0 },
    ];
    const picker = (current: string | null) => (
      <ChatPicker
        chats={chats}
        current={current}
        onOpen={onOpen}
        onNew={onNew}
        onRemove={onRemove}
        detail={({ turns }) => (turns > 0 ? String(turns) : null)}
      />
    );
    const { rerender } = render(picker(null));
    const select = screen.getByRole('combobox', { name: 'Conversation' }) as HTMLSelectElement;
    expect([...select.options].map(({ text }) => text)).toEqual([
      'Not started yet',
      'Who can export? (3)',
      'Untitled chat',
    ]);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    fireEvent.change(select, { target: { value: 'a' } });
    expect(onOpen).toHaveBeenCalledWith('a');

    rerender(picker('a'));
    expect(select.value).toBe('a');
    expect([...select.options].map(({ value }) => value)).toEqual(['a', 'b']);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onRemove).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it('says when each message was sent, in the corner of the question', () => {
    const at = Date.UTC(2026, 11, 19, 15, 42);
    const turn = {
      id: 't1',
      question: 'hey there',
      answer: 'Hey!',
      status: 'done' as const,
      error: null,
      knowledge: null,
      truncated: false,
      steps: [],
      askedAt: at,
    };
    const { container, rerender } = render(
      <ChatTranscript turns={[turn]} formatTime={(when) => `at ${when}`} />,
    );
    const head = container.querySelector('.gk-chat-question-head');
    const time = head?.querySelector('time');
    expect(head?.firstElementChild?.textContent).toBe('You');
    expect(time?.textContent).toBe(`at ${at}`);
    expect(time?.getAttribute('datetime')).toBe('2026-12-19T15:42:00.000Z');
    // Without a format of the app's, the time is written as this computer writes it.
    rerender(<ChatTranscript turns={[turn]} />);
    expect(container.querySelector('.gk-chat-time')?.textContent).toMatch(/\d/);
    // A turn that does not say when shows no time.
    const { askedAt: _askedAt, ...untimed } = turn;
    rerender(<ChatTranscript turns={[untimed]} />);
    expect(container.querySelector('.gk-chat-time')).toBeNull();
  });

  it('names the kinds of tool a turn used, once each, and who answered', () => {
    const step = (tool: string, label?: string) => ({
      tool,
      isError: false,
      durationMs: 1,
      ...(label ? { label } : {}),
    });
    const turn = {
      id: 't1',
      question: 'Where is login?',
      answer: 'In routes.',
      status: 'done' as const,
      error: null,
      knowledge: null,
      truncated: false,
      steps: [step('grep', 'Searched'), step('list_findings'), step('grep', 'Searched')],
    };
    const { container, rerender } = render(
      <ChatTranscript turns={[turn]} assistantName={() => 'Qwen 3.8 27B'} />,
    );
    const summary = container.querySelector('.gk-chat-steps summary');
    expect(summary?.textContent).toBe('Used 3 tools: Searched, List findings');
    const speaker = container.querySelector('.gk-chat-answer .gk-chat-speaker');
    expect(speaker?.textContent).toBe('Qwen 3.8 27B');
    rerender(<ChatTranscript turns={[turn]} assistantName={() => null} />);
    expect(container.querySelector('.gk-chat-answer .gk-chat-speaker')?.textContent).toBe(
      'Assistant',
    );
  });

  it('says on the closed line that calls failed, and why under each, and shows arguments by name', () => {
    const turn = {
      id: 't1',
      question: 'Note it',
      answer: 'Done.',
      status: 'done' as const,
      error: null,
      knowledge: null,
      truncated: false,
      steps: [
        {
          id: 's1',
          tool: 'note',
          label: 'Took notes',
          summary: 'Took a note',
          state: 'error' as const,
          isError: true,
          durationMs: 0,
          error: 'text has 812 characters, and at most 500 fit.',
          fields: [
            { label: 'Note', value: 'The export route checks no session.' },
            { label: 'Files', value: ['src/routes.js', 'src/app.js'], code: true },
            { label: 'Empty', value: [] },
          ],
          detail: '{"text":"The export route…"}',
        },
        {
          id: 's2',
          tool: 'note',
          label: 'Took notes',
          summary: 'Took a note',
          isError: false,
          durationMs: 0,
          error: 'Shown only when it failed.',
        },
      ],
    };
    const { container } = render(<ChatTranscript turns={[turn]} />);
    expect(container.querySelector('.gk-chat-steps summary')?.textContent).toBe(
      'Used 2 tools: Took notes 1 failed',
    );
    const [failed, done] = container.querySelectorAll('.gk-chat-step');
    expect(failed?.querySelector('.gk-chat-step-head')?.textContent).toBe(
      'Took a note · failedtext has 812 characters, and at most 500 fit.',
    );
    expect(done?.querySelector('.gk-chat-step-error')).toBeNull();
    // The arguments by name take the place of the raw detail; an empty one is left out.
    const fields = failed?.querySelector('.gk-chat-step-fields');
    expect(
      [...(fields?.querySelectorAll('dt') ?? [])].map(({ textContent }) => textContent),
    ).toEqual(['Note', 'Files']);
    expect(
      [...(fields?.querySelectorAll('li code') ?? [])].map(({ textContent }) => textContent),
    ).toEqual(['src/routes.js', 'src/app.js']);
    expect(failed?.querySelector('.gk-chat-step-detail')).toBeNull();
  });

  it('shows thoughts, text and tool calls in the order they came', async () => {
    const test = createTestRunner();
    const { container } = render(<Chat runner={test.runner} />);
    send('Is there login code?');
    const [first] = test.started;
    await act(async () => {
      first?.emit({ kind: 'reasoning', text: 'The person asks about login.\n' });
      first?.emit({ kind: 'reasoning', text: 'Search for it.' });
    });
    const thinking = screen.getByText('Thinking…').closest('summary') as HTMLElement;
    expect(within(thinking).getByText('Search for it.')).toBeTruthy();

    const step = {
      id: 's1',
      tool: 'grep',
      summary: 'Searched for login',
      state: 'running' as const,
      isError: false,
      durationMs: 0,
    };
    await act(async () => {
      first?.emit({ kind: 'delta', text: 'Let me search.' });
      first?.emit({ kind: 'step', step });
      first?.emit({ kind: 'step', step: { ...step, state: 'done', durationMs: 300 } });
      first?.emit({ kind: 'reasoning', text: 'Found one route.' });
      first?.emit({ kind: 'delta', text: '\n\n' });
      first?.emit({ kind: 'delta', text: 'The login route checks no password.' });
      test.end({ status: 'done' });
    });
    await screen.findByRole('button', { name: 'Send' });
    // Once the model has gone on, its thoughts say how long they are.
    const sizes = [...container.querySelectorAll('.gk-chat-thinking summary')].map(
      ({ textContent }) => textContent,
    );
    expect(sizes).toEqual(['Thoughts 8 words', 'Thoughts 3 words']);
    // The session notes when the person sent the message.
    expect(container.querySelector('.gk-chat-question time')?.getAttribute('datetime')).toMatch(
      /^\d{4}-/,
    );
    const answer = container.querySelector('.gk-chat-answer') as HTMLElement;
    const order = [...answer.children].map((child) =>
      child.classList.contains('gk-chat-thinking')
        ? `thought: ${child.querySelector('.gk-chat-thinking-text')?.textContent}`
        : child.classList.contains('gk-chat-steps')
          ? `tools: ${child.querySelector('summary')?.textContent}`
          : child.classList.contains('gk-chat-part')
            ? `text: ${child.textContent}`
            : null,
    );
    expect(order.filter(Boolean)).toEqual([
      'thought: The person asks about login.\nSearch for it.',
      'text: Let me search.',
      'tools: Used 1 tool: Grep',
      'thought: Found one route.',
      'text: The login route checks no password.',
    ]);
    expect(screen.queryByText('Thinking…')).toBeNull();
    expect(screen.getAllByText('Thoughts')).toHaveLength(2);
  });

  it('draws each text part with the app’s own answer renderer', async () => {
    const test = createTestRunner();
    render(
      <Chat runner={test.runner} renderAnswer={(turn) => <em>{turn.answer.toUpperCase()}</em>} />,
    );
    send('Go');
    const [first] = test.started;
    await act(async () => {
      first?.emit({ kind: 'delta', text: 'first' });
      first?.emit({
        kind: 'step',
        step: { id: 's1', tool: 'grep', isError: false, durationMs: 10 },
      });
      first?.emit({ kind: 'delta', text: 'second' });
      test.end({ status: 'done' });
    });
    await screen.findByText('SECOND');
    expect(screen.getByText('FIRST').tagName).toBe('EM');
  });

  it('stops a turn through the runner', async () => {
    const test = createTestRunner();
    render(<Chat runner={test.runner} />);
    send('Go');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    await screen.findByText('Stopped.');
    expect(test.cancelled).toHaveLength(1);
  });

  it('follows a turn that still runs when its conversation opens', async () => {
    const test = createTestRunner();
    const store = createMemoryChatStore();
    await store.save({
      id: 'c1',
      title: 'Running',
      turns: [earlierTurn],
      transcript: [],
      updatedAt: 1,
    });
    test.joinWith((emit) => emit({ kind: 'answer', text: 'Half an answer' }));
    render(<Chat runner={test.runner} store={store} showChats />);
    const list = await screen.findByRole('navigation', { name: 'Chats' });
    await act(async () => {
      fireEvent.click(await within(list).findByRole('button', { name: 'Running' }));
    });
    await screen.findByText('Half an answer');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    await act(async () => {
      test.end({ status: 'done', answer: 'Half an answer, whole.' });
    });
    await screen.findByText('Half an answer, whole.');
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('leaves a turn running when another conversation opens', async () => {
    const test = createTestRunner();
    render(<Chat runner={test.runner} showChats />);
    send('Take your time');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    });
    expect(test.detached).toHaveLength(1);
    expect(test.cancelled).toEqual([]);
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    // Its end no longer touches the conversation on screen.
    await act(async () => {
      test.end({ status: 'done', answer: 'Late' });
    });
    expect(screen.queryByText('Late')).toBeNull();
  });
});

describe('<ChatComposer>', () => {
  it('passes dropped files to the app, and attachments with the message', () => {
    const dropped = vi.fn();
    const sent = vi.fn();
    const removed = vi.fn();
    render(
      <ChatComposer
        onSend={sent}
        onStop={() => undefined}
        running={false}
        attachments={[{ id: 'a1', name: 'app.log' }]}
        onDropFiles={dropped}
        onRemoveAttachment={removed}
      />,
    );
    const file = new File(['GET /'], 'more.log');
    fireEvent.drop(screen.getByRole('textbox').closest('form') as HTMLFormElement, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(dropped).toHaveBeenCalledWith([file]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove app.log' }));
    expect(removed).toHaveBeenCalledWith('a1');
    send('Look at this');
    expect(sent).toHaveBeenCalledWith('Look at this', [{ id: 'a1', name: 'app.log' }]);
  });

  it('frames the app’s header with the message, and names its icon buttons', () => {
    const attach = vi.fn();
    const props = { onSend: () => undefined, onStop: () => undefined, onAttach: attach };
    const { container, rerender } = render(
      <ChatComposer {...props} running={false} header={<p>Which conversation</p>} />,
    );
    const form = container.querySelector('form.gk-chat-composer') as HTMLFormElement;
    expect(form.firstElementChild?.className).toBe('gk-chat-composer-header');
    expect(form.firstElementChild?.textContent).toBe('Which conversation');
    const clip = screen.getByRole('button', { name: 'Attach files' });
    expect(clip.getAttribute('title')).toBe('Attach files');
    expect(clip.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(clip);
    expect(attach).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    rerender(<ChatComposer {...props} running header={<p>Which conversation</p>} />);
    expect(screen.getByRole('button', { name: 'Stop' }).querySelector('svg')).toBeTruthy();
  });

  it('says why it cannot send', () => {
    render(
      <ChatComposer
        onSend={() => undefined}
        onStop={() => undefined}
        running={false}
        disabled
        disabledReason="Choose a model first."
      />,
    );
    expect(screen.getByRole('textbox').getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Choose a model first.')).toBeTruthy();
  });
});

describe('fitHistory', () => {
  it('keeps the latest entries the port takes, from a person’s message on', () => {
    const exchange = (n: number): AiTurnMessage[] => [
      { role: 'user', content: `q${n}` },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: `c${n}`, name: 'read', arguments: '{}' }],
      },
      { role: 'tool', toolCallId: `c${n}`, content: 'result' },
      { role: 'assistant', content: `a${n}` },
    ];
    const long = Array.from({ length: 200 }, (_, n) => exchange(n)).flat();
    const fitted = fitHistory(long);
    expect(fitted.length).toBeLessThanOrEqual(AI_TURN_LIMITS.historyEntries);
    expect(fitted[0]).toEqual({ role: 'user', content: 'q72' });
    expect(fitted.at(-1)).toEqual({ role: 'assistant', content: 'a199' });
    const short = exchange(1);
    expect(fitHistory(short)).toBe(short);
  });
});

describe('useAiKnowledge', () => {
  it('collects what a run cited and forgets it on reset', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      knowledge: { found: science },
    });
    const probe: { current: ReturnType<typeof useAiKnowledge> | null } = { current: null };
    function Probe() {
      probe.current = useAiKnowledge(host as Required<Pick<typeof host, 'chat'>>);
      return null;
    }
    render(<Probe />);
    await act(async () => {
      await probe.current?.ai.chat(
        { messages: [{ role: 'user', content: 'Roses?' }], purpose: 'chat' },
        () => undefined,
      ).done;
    });
    expect(probe.current?.knowledge).toEqual(science);
    act(() => probe.current?.reset());
    expect(probe.current?.knowledge).toBeNull();
  });
});

describe('<GenerationStatus>', () => {
  it('names the phase and the model, and what has arrived', () => {
    const now = Date.now();
    render(
      <GenerationStatus
        state={{
          progress: {
            phase: 'loading_model',
            percent: 40,
            outputTokens: null,
            tokensPerSecond: null,
          },
          startedAt: now,
          lastActivityAt: now,
        }}
        characters={12}
        model="Inkling 2 Mini (26B-A3B, NVFP4)"
      />,
    );
    expect(screen.getByText('Loading Inkling 2 Mini…')).toBeTruthy();
    expect(screen.getByText(/12 characters received/)).toBeTruthy();
  });
});
