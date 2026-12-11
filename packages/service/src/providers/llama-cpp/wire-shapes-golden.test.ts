import type { ResolvedTuning } from '@bendyline/gezel';
import { LlamaCppProvider } from '@bendyline/gezel-inference/internal/providers/llama-cpp/provider';
import type {
  LLMSession,
  SendAndWaitOpts,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * Every request shape the llama.cpp turn loop sends, pinned byte for byte with
 * its address and headers: the production llama-server settings, ds4's, each
 * tuning field, the cache adapter's slot fields, a prefill-only warm, and an
 * image turn. `wire-golden.test.ts` pins the loop's behavior over scenarios;
 * this pins what reaches the engine under each configuration, so a change to
 * how a request is built shows here before it reaches llama-server, ds4 or a
 * phone. The phone's session takes the default external deps plus tuning,
 * which `external-default` and `tuned-*` cover.
 *
 * Regenerate only when a wire change is intended:
 * `vitest run -u src/providers/llama-cpp/wire-shapes-golden.test.ts`.
 */

type Delta = Record<string, unknown>;
type Step = { deltas: Delta[]; finish?: string };

const text = (content: string, finish = 'stop'): Step => ({ deltas: [{ content }], finish });
const call = (name: string, args: unknown, id = 'call-1'): Step => ({
  deltas: [
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
  ],
  finish: 'tool_calls',
});
const reasoned = (reasoning: string, content: string): Step => ({
  deltas: [{ reasoning_content: reasoning }, { content }],
  finish: 'stop',
});

function sse(step: Step): Response {
  const frames = step.deltas.map(
    (delta, i) =>
      `data: ${JSON.stringify({
        choices: [
          {
            index: 0,
            delta,
            finish_reason: i === step.deltas.length - 1 ? (step.finish ?? 'stop') : null,
          },
        ],
      })}\n\n`,
  );
  return new Response(`${frames.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

const TOOLS = [
  {
    name: 'read_file',
    description: 'Read a workspace text file.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', pattern: '^[^/].*' } },
      required: ['path'],
    },
  },
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const EPOCH_MS = /\b1[6-9]\d{11}\b/g;
function normalize(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value).replace(UUID, '<uuid>').replace(EPOCH_MS, '<ms>'));
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init?.headers ?? {}).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

const sessions: LLMSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

const FULL_SAMPLING_TUNING: ResolvedTuning = {
  sampling: {
    temperature: 0.6,
    topP: 0.95,
    topK: 20,
    minP: 0.05,
    maxTokens: 4096,
    seed: 7,
    repetitionPenalty: 1.05,
    repetitionContext: 256,
    frequencyPenalty: 0.1,
    presencePenalty: 0.2,
    dry: { multiplier: 0.8, base: 1.75, allowedLength: 2 },
    xtc: { probability: 0.5, threshold: 0.1 },
  },
  reasoning: {
    enableThinking: true,
    thinkingBudget: 2048,
    templateKwargs: { reasoning_effort: 'high' },
  },
  output: {},
  toolChoice: 'auto',
  promptTags: {},
  wasThinking: true,
} as ResolvedTuning;

const STRUCTURED_TUNING: ResolvedTuning = {
  sampling: { temperature: 0 },
  reasoning: { enableThinking: false },
  output: {
    responseFormat: 'json_object',
    jsonSchema: {
      type: 'object',
      properties: { total: { type: 'number' } },
      required: ['total'],
    },
  },
  promptTags: {},
  wasThinking: false,
} as ResolvedTuning;

const GRAMMAR_TUNING: ResolvedTuning = {
  sampling: {},
  reasoning: {},
  output: { grammar: 'root ::= "yes" | "no"' },
  promptTags: {},
  wasThinking: false,
} as ResolvedTuning;

type ProviderOpts = ConstructorParameters<typeof LlamaCppProvider>[0];

interface ShapeCase {
  name: string;
  provider: Omit<ProviderOpts, 'baseUrl' | 'fetchImpl'>;
  session?: Partial<SessionOpts>;
  steps: Step[];
  prompt?: string;
  send?: SendAndWaitOpts;
  cacheAdapter?: 'slots' | 'pin-in-memory';
  /** Warm the cache instead of sending a turn. */
  prefillOnly?: boolean;
}

const PRODUCTION_LLAMA: ShapeCase['provider'] = {
  defaultModel: 'qwen3.8-27b-q4',
  numCtx: 65_536,
  includeUsageInStream: true,
  replayReasoningContent: false,
  concurrency: 2,
};

const DS4: ShapeCase['provider'] = {
  defaultModel: 'deepseek-v4-flash',
  numCtx: 65_536,
  includeUsageInStream: true,
  replayReasoningContent: true,
  disableThinkingRequestShape: 'deepseek',
  reasoningEffortRequestShape: 'ds4',
  reserveBackgroundSlot: false,
  concurrency: 1,
};

const READ_THEN_ANSWER = [call('read_file', { path: 'notes.md' }), text('It says: buy milk.')];
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const CASES: ShapeCase[] = [
  { name: 'external-default--read-then-answer', provider: {}, steps: READ_THEN_ANSWER },
  {
    name: 'production-llama--read-then-answer',
    provider: PRODUCTION_LLAMA,
    steps: READ_THEN_ANSWER,
  },
  {
    name: 'production-llama--reasoning-then-tool',
    provider: PRODUCTION_LLAMA,
    steps: [
      {
        deltas: [
          { reasoning_content: 'I should read the file first.' },
          {
            tool_calls: [
              {
                index: 0,
                id: 'call-1',
                type: 'function',
                function: { name: 'read_file', arguments: '{"path":"notes.md"}' },
              },
            ],
          },
        ],
        finish: 'tool_calls',
      },
      text('It says: buy milk.'),
    ],
  },
  {
    name: 'ds4--read-then-answer',
    provider: DS4,
    session: { reasoningEffort: 'high' },
    steps: READ_THEN_ANSWER,
  },
  {
    name: 'ds4--reasoning-replayed-on-next-turn',
    provider: DS4,
    session: { reasoningEffort: 'high' },
    steps: [
      {
        deltas: [
          { reasoning_content: 'Read it before answering.' },
          {
            tool_calls: [
              {
                index: 0,
                id: 'call-1',
                type: 'function',
                function: { name: 'read_file', arguments: '{"path":"notes.md"}' },
              },
            ],
          },
        ],
        finish: 'tool_calls',
      },
      text('It says: buy milk.'),
    ],
  },
  {
    // ds4 has no request budget, so the loop enforces it and retries the
    // iteration with DeepSeek's thinking-off fields.
    name: 'ds4--thinking-budget-retry',
    provider: DS4,
    session: {
      tuning: {
        sampling: {},
        reasoning: { thinkingBudget: 4 },
        output: {},
        promptTags: {},
        wasThinking: true,
      } as ResolvedTuning,
    },
    steps: [
      reasoned('Let me think about this at some length before I answer anything.', 'Draft.'),
      text('Forty-two.'),
    ],
  },
  {
    name: 'tuned-sampling--read-then-answer',
    provider: PRODUCTION_LLAMA,
    session: { tuning: FULL_SAMPLING_TUNING },
    steps: READ_THEN_ANSWER,
  },
  {
    name: 'tuned-structured--plain-reply',
    provider: PRODUCTION_LLAMA,
    session: { tuning: STRUCTURED_TUNING },
    steps: [text('{"total":28}')],
  },
  {
    name: 'tuned-grammar--plain-reply',
    provider: PRODUCTION_LLAMA,
    session: { tuning: GRAMMAR_TUNING },
    steps: [text('yes')],
  },
  {
    name: 'cache-slots--read-then-answer',
    provider: PRODUCTION_LLAMA,
    cacheAdapter: 'slots',
    send: { queue: { lane: 'interactive', sessionId: 'session-1' } },
    steps: READ_THEN_ANSWER,
  },
  {
    name: 'cache-pin-in-memory--plain-reply',
    provider: PRODUCTION_LLAMA,
    cacheAdapter: 'pin-in-memory',
    send: { cacheKey: 'app-turn-1' } as SendAndWaitOpts,
    steps: [text('Hello.')],
  },
  {
    name: 'prefill-only--no-adapter',
    provider: PRODUCTION_LLAMA,
    prefillOnly: true,
    steps: [],
  },
  {
    name: 'prefill-only--cache-slots',
    provider: PRODUCTION_LLAMA,
    cacheAdapter: 'slots',
    prefillOnly: true,
    steps: [],
  },
  {
    name: 'vision--image-turn',
    provider: { ...PRODUCTION_LLAMA, visionEnabled: true },
    prompt: 'What is in this picture?',
    send: { attachments: [{ base64: TINY_PNG, mimeType: 'image/png', filename: 'dot.png' }] },
    steps: [text('A single dot.')],
  },
];

describe('llama.cpp request shapes golden', () => {
  it.each(CASES)('$name', async (shape) => {
    const requests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: unknown;
    }> = [];
    let streamed = 0;
    const fetchImpl = async (url: unknown, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({
        url: String(url),
        method: init?.method ?? 'GET',
        headers: headersOf(init),
        body,
      });
      if (body && body.stream === false) {
        return new Response(JSON.stringify({ choices: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      const step = shape.steps[Math.min(streamed, shape.steps.length - 1)]!;
      streamed += 1;
      return sse(step);
    };
    const provider = new LlamaCppProvider({
      ...shape.provider,
      baseUrl: 'http://engine.test',
      fetchImpl: fetchImpl as typeof fetch,
    });
    if (shape.cacheAdapter) {
      const adapter = {
        prepareForSend: async () => {},
        buildRequestExtras: (sessionId: string) => ({
          cache_prompt: true,
          id_slot: sessionId === 'session-1' ? 1 : 0,
        }),
        ...(shape.cacheAdapter === 'pin-in-memory'
          ? { pinInMemory: async () => ({ cache_prompt: true, id_slot: 0 }) }
          : {}),
      };
      provider.setCacheAdapter(
        adapter as unknown as Parameters<typeof provider.setCacheAdapter>[0],
      );
    }
    const session = await provider.createSession({
      systemMessage: 'You are a careful assistant.',
      ...(shape.session ?? {}),
    });
    sessions.push(session);
    const executed: Array<[string, unknown]> = [];
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
      isEmpty: () => false,
      getOpenAITools: () => TOOLS,
      hasTool: (name: string) => TOOLS.some((tool) => tool.name === name),
      callTool: async (name: string, args: Record<string, unknown>) => {
        executed.push([name, args]);
        return 'buy milk';
      },
      stop: async () => {},
    };
    const deltas: string[] = [];
    const reasoning: string[] = [];
    const warnings: string[] = [];
    session.onDelta((chunk) => deltas.push(chunk));
    session.onReasoningDelta?.((chunk) => reasoning.push(chunk));
    session.onWarning?.((message) => warnings.push(message));
    let result: string | undefined;
    let error: string | undefined;
    try {
      if (shape.prefillOnly) {
        await (
          session as unknown as { prefillOnly(o: { sessionId?: string }): Promise<void> }
        ).prefillOnly({ sessionId: 'session-1' });
      } else {
        result = await session.sendAndWait(shape.prompt ?? 'What does notes.md say?', shape.send);
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const record = normalize({
      requests,
      executed,
      ...(result !== undefined ? { result } : {}),
      ...(error !== undefined ? { error } : {}),
      deltas: deltas.join(''),
      reasoning: reasoning.join(''),
      warnings,
    });
    await expect(`${JSON.stringify(record, null, 2)}\n`).toMatchFileSnapshot(
      `./__golden__/wire-shapes/${shape.name}.json`,
    );
  });
});
