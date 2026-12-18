import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiChatKnowledge } from '../port/knowledge.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import { type ChatStore, createMemoryChatStore } from './chat-session.js';
import { Chat } from './chat.js';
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
    expect(screen.getByText('Used 1 tool')).toBeTruthy();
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
