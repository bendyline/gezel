import { resolveTuning } from '@bendyline/gezel-inference/internal/model-profile/tuning';
import { MlxProvider } from '@bendyline/gezel-inference/internal/providers/mlx/provider';
import type {
  LLMSession,
  WireTranscriptEntry,
} from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sessions: LLMSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

type Sent = { role: string; reasoning_content?: string; tool_calls?: unknown[] };

const READ =
  '<think>The notes decide this.</think><tool_call>\n<function=read_file>\n<parameter=path>\nnotes.txt\n</parameter>\n</function>\n</tool_call>';

/** A tool turn, a second turn, and a third from a session rebuilt out of the first two. */
async function conversation(replayHistory: boolean) {
  const replies = [READ, '<think>Now I know.</think>It is blue.', 'You are welcome.', 'Bye.'];
  const requests: Sent[][] = [];
  const provider = new MlxProvider({
    baseUrl: 'http://engine.test',
    fetchImpl: vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push((JSON.parse(String(init?.body)) as { messages: Sent[] }).messages);
      const delta = { content: replies[requests.length - 1] };
      const event = { choices: [{ index: 0, delta, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch,
  });
  const open = async (priorMessages: WireTranscriptEntry[] = []) => {
    const session = await provider.createSession({
      systemMessage: 'system',
      priorMessages,
      tuning: {
        sampling: {},
        reasoning: { replayHistory },
        output: {},
        promptTags: {},
        wasThinking: true,
      },
      profile: {
        catalogId: undefined,
        tier: 'medium',
        style: { family: 'nemotron', reasoningFormat: 'think', toolCallFormat: 'function-call' },
        behaviors: [],
      },
    });
    sessions.push(session);
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
      isEmpty: () => false,
      getOpenAITools: () => [
        { name: 'read_file', description: 'Read a file.', parameters: { type: 'object' } },
      ],
      hasTool: (name: string) => name === 'read_file',
      hasCallableRestriction: () => false,
      isRestrictedFromCalling: () => false,
      callTool: async () => 'The color is blue.',
      stop: async () => {},
    };
    return session;
  };
  const session = await open();
  const answer = await session.sendAndWait('What color do my notes name?');
  await session.sendAndWait('Thanks.');
  const restored = await open(session.getWireTranscript?.());
  await restored.sendAndWait('Goodbye.');
  const reasoning = (request: Sent[] | undefined) =>
    request?.filter((m) => m.role === 'assistant').map((m) => m.reasoning_content);
  return { answer, sent: requests.slice(1).map(reasoning) };
}

describe('MLX reasoning replay', () => {
  it('sends reasoning back for the whole conversation when the tuning asks for it', async () => {
    const { answer, sent } = await conversation(true);
    expect(answer).toBe('It is blue.');
    expect(sent).toEqual([
      ['The notes decide this.'],
      ['The notes decide this.', 'Now I know.'],
      ['The notes decide this.', 'Now I know.', undefined],
    ]);
  });

  it('keeps reasoning out of the transcript for every other model', async () => {
    const { sent } = await conversation(false);
    expect(sent.flat()).toEqual(Array(6).fill(undefined));
  });
});

/** The body of a turn that has to write one file. */
async function fileTurn(reasoning: { enableThinking: boolean; thinkOnFileTurns?: boolean }) {
  const bodies: Array<Record<string, unknown>> = [];
  const provider = new MlxProvider({
    baseUrl: 'http://engine.test',
    fetchImpl: vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const content =
        '<tool_call>\n<function=write_file>\n<parameter=path>\nindex.html\n</parameter>\n<parameter=content>\n<!doctype html><title>Hi</title>\n</parameter>\n</function>\n</tool_call>';
      const event = { choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch,
  });
  const session = await provider.createSession({
    systemMessage: 'system',
    tuning: resolveTuning({
      catalog: { sampling: { maxTokens: 2048 }, reasoning: { ...reasoning, thinkingBudget: 3000 } },
    }),
  });
  sessions.push(session);
  (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
    isEmpty: () => false,
    getOpenAITools: () => [
      { name: 'write_file', description: 'Write a file.', parameters: { type: 'object' } },
    ],
    hasTool: (name: string) => name === 'write_file',
    hasCallableRestriction: () => false,
    isRestrictedFromCalling: () => false,
    callTool: async () => 'Wrote index.html.',
    stop: async () => {},
  };
  await session.sendAndWait('Write index.html now.');
  return bodies[0];
}

describe('MLX thinking on file turns', () => {
  it('keeps the model thinking, with room for the file, when the tuning asks for it', async () => {
    const body = await fileTurn({ enableThinking: true, thinkOnFileTurns: true });
    expect(body).toMatchObject({
      chat_template_kwargs: { enable_thinking: true },
      max_thinking_tokens: 3000,
      max_tokens: 7096,
      temperature: 0.2,
    });
  });

  it.each([{ enableThinking: true }, { enableThinking: false, thinkOnFileTurns: true }])(
    'switches thinking off for $enableThinking/$thinkOnFileTurns',
    async (reasoning) => {
      const body = await fileTurn(reasoning);
      expect(body).toMatchObject({ chat_template_kwargs: { enable_thinking: false } });
    },
  );
});
