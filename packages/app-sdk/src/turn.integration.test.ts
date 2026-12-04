import { mkdtemp, rm } from 'node:fs/promises';
/**
 * `runTurn` against the inference host an app embeds, with a real llama.cpp
 * session behind it and only the model's replies scripted. What the SDK sends
 * and reads is checked against what the route actually serves, which the
 * SDK's unit tests (a hand-written fake) cannot do.
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from '@bendyline/gezel-inference';
import { LlamaCppProvider } from '@bendyline/gezel-inference/internal/providers/llama-cpp/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { GezelApp } from './client.js';
import type { AppTurnTool } from './turn.js';

type Chunk = Record<string, unknown> | '[DONE]';

function sse(events: Chunk[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          const payload = event === '[DONE]' ? '[DONE]' : JSON.stringify(event);
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const says = (content: string): Chunk[] => [
  { choices: [{ index: 0, delta: { content } }] },
  { choices: [{ index: 0, finish_reason: 'stop' }] },
  '[DONE]',
];

const calls = (id: string, name: string, args: Record<string, unknown>): Chunk[] => [
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
  },
  { choices: [{ index: 0, finish_reason: 'tool_calls' }] },
  '[DONE]',
];

let stop: (() => Promise<void>) | undefined;
let home: string | undefined;

afterEach(async () => {
  await stop?.();
  stop = undefined;
  if (home) await rm(home, { recursive: true, force: true });
});

async function hostWith(script: Chunk[][]) {
  const prompts: Array<Record<string, unknown>> = [];
  home = await mkdtemp(join(tmpdir(), 'gezel-sdk-turn-'));
  const running = await startService({
    home,
    providers: new Map([
      [
        'llama-cpp',
        new LlamaCppProvider({
          baseUrl: 'http://llama.test',
          defaultModel: 'fixture',
          fetchImpl: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            prompts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
            const next = script.shift();
            if (!next) throw new Error('The scripted engine has no more replies');
            return sse(next);
          }) as typeof fetch,
        }),
      ],
    ]),
  });
  stop = () => running.stop();
  const app = new GezelApp({
    baseUrl: 'http://gezel.local',
    token: running.clientToken,
    fetch: running.fetch,
  });
  return { app, prompts };
}

const notes: Record<string, string> = { 'Todo.md': '- [ ] buy milk\n- [x] call the bank' };

const readNote: AppTurnTool = {
  name: 'read_note',
  description: 'Read a note from the workspace by its path.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  handler: ({ path }) => {
    const text = notes[String(path)];
    return text === undefined ? { content: `No note at ${String(path)}.`, isError: true } : text;
  },
};

describe('runTurn against an embedded inference host', () => {
  it('runs a tool in this process and carries the conversation into the next turn', async () => {
    const { app, prompts } = await hostWith([
      calls('call_a', 'read_note', { path: 'Todo.md' }),
      says('Milk is still to buy.'),
      says('Yes: calling the bank is done.'),
    ]);

    const listed = (await app.models()).data.find((model) => model.id === 'llama-cpp:fixture');
    expect(listed?.tool_loop).toMatchObject({ supported: true, transcript: 'wire' });

    const seen: string[] = [];
    const first = await app.runTurn(
      {
        model: 'llama-cpp:fixture',
        instructions: 'You help with the notes in this workspace.',
        input: 'What is left on my list?',
        tools: [readNote],
      },
      { onEvent: (event) => seen.push(event.type) },
    );
    expect(first).toMatchObject({
      text: 'Milk is still to buy.',
      finishReason: 'stop',
      complete: true,
    });
    expect(seen.filter((type) => type !== 'progress')).toEqual([
      'turn.started',
      'tool.started',
      'tool.finished',
      'context',
      'delta',
      'done',
    ]);
    expect(first.transcript.map((entry) => entry.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    // The handler's own text is what the model read.
    expect(JSON.stringify(prompts[1]?.messages)).toContain('- [ ] buy milk');

    const second = await app.runTurn({
      model: 'llama-cpp:fixture',
      instructions: 'You help with the notes in this workspace.',
      messages: first.transcript,
      input: 'Is anything finished?',
      tools: [readNote],
    });
    expect(second.text).toBe('Yes: calling the bank is done.');
    // The earlier turn, tool call and result included, opens the next prompt unchanged.
    const before = prompts[1]!.messages as unknown[];
    const after = prompts[2]!.messages as unknown[];
    expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
  });

  it('lets the model read a failed call and answer from it', async () => {
    const { app, prompts } = await hostWith([
      calls('call_a', 'read_note', { path: 'Missing.md' }),
      says('There is no note called Missing.'),
    ]);
    const turn = await app.runTurn({
      model: 'llama-cpp:fixture',
      instructions: 'You help with notes.',
      input: 'Open Missing.',
      tools: [readNote],
    });
    expect(turn.text).toBe('There is no note called Missing.');
    expect(JSON.stringify(prompts[1]?.messages)).toContain('ERROR: No note at Missing.md.');
  });

  it('refuses a tool named like one of the engine own before running anything', async () => {
    const { app, prompts } = await hostWith([says('unreached')]);
    await expect(
      app.runTurn({
        model: 'llama-cpp:fixture',
        instructions: '',
        input: 'hi',
        tools: [{ ...readNote, name: 'read_file' }],
      }),
    ).rejects.toMatchObject({ code: 'tool_name_reserved', status: 400 });
    expect(prompts).toHaveLength(0);
  });
});
