import { MlxProvider } from '@bendyline/gezel-inference/internal/providers/mlx/provider';
import type { LLMSession } from '@bendyline/gezel-inference/internal/providers/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sessions: LLMSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.disconnect()));
});

const call = (path: string) =>
  `[TOOL_CALLS]write_file[ARGS]${JSON.stringify({ path, content: '/** A map. */\nconst m = new Map<string, A>();' })}`;

/** Runs one file-writing turn over the given model replies. */
async function run(
  replies: string[],
  refuse: (path: string, nth: number) => boolean,
  prompt = 'First step: create src/types.ts and src/store.ts from scratch using write_file.',
  create?: string,
) {
  const bodies: string[] = [];
  const provider = new MlxProvider({
    baseUrl: 'http://engine.test',
    messageFormat: 'mistral',
    fetchImpl: vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      const delta = { content: replies[bodies.length - 1] ?? 'Nothing left to do.' };
      const event = { choices: [{ index: 0, delta, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch,
  });
  const session = await provider.createSession({ systemMessage: 'system' });
  sessions.push(session);
  const writes: Array<{ path: string; content: string }> = [];
  (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
    isEmpty: () => false,
    getOpenAITools: () => [
      { name: 'write_file', description: 'Write a file.', parameters: { type: 'object' } },
    ],
    hasTool: (name: string) => name === 'write_file',
    hasCallableRestriction: () => false,
    isRestrictedFromCalling: () => false,
    callTool: async (_name: string, args: { path: string; content: string }) => {
      writes.push(args);
      const nth = writes.filter(({ path }) => path === args.path).length;
      return refuse(args.path, nth)
        ? `ERROR: ${args.path}: syntax error at line 10. THE FILE WAS NOT WRITTEN.`
        : `Wrote ${args.path}`;
    },
    stop: async () => {},
  };
  const answer = await session.sendAndWait(
    prompt,
    create ? { fileTurnIntent: { kind: 'create-file', path: create } } : undefined,
  );
  return { answer, bodies, writes };
}

describe('MLX file-writing turn', () => {
  it('keeps the turn open until a refused file lands', async () => {
    const { answer, bodies, writes } = await run(
      [call('src/types.ts') + call('src/store.ts'), call('src/store.ts')],
      (path, nth) => path === 'src/store.ts' && nth === 1,
    );
    expect(bodies[1]).toContain('THE FILE WAS NOT WRITTEN');
    expect(writes.map(({ path }) => path)).toEqual([
      'src/types.ts',
      'src/store.ts',
      'src/store.ts',
    ]);
    expect(answer).toBe('I wrote `src/types.ts`, `src/store.ts` to the workspace.');
  });

  it('stops asking after a few refusals and names the missing file', async () => {
    const { answer, bodies } = await run(
      [call('src/types.ts') + call('src/store.ts'), ...Array(6).fill(call('src/types.ts'))],
      (path) => path === 'src/store.ts',
    );
    expect(bodies).toHaveLength(3);
    expect(answer).toBe(
      'I wrote `src/types.ts` to the workspace. I could not write `src/store.ts`.',
    );
  });

  it('writes the angle brackets of a file that has a code comment', async () => {
    const { writes } = await run([call('src/types.ts')], () => false);
    expect(writes[0]?.content).toBe('/** A map. */\nconst m = new Map<string, A>();');
  });

  const create = 'src/server.ts';

  it('ends once the file lands when the prompt says to re-read it if it exists', async () => {
    const { answer, bodies } = await run(
      [call(create)],
      () => false,
      `Write \`${create}\` now. If \`${create}\` already exists, re-read \`${create}\` and patch it.`,
      create,
    );
    expect(bodies).toHaveLength(1);
    expect(answer).toBe(`I wrote \`${create}\` to the workspace.`);
  });

  it('counts a file written before the turn opened its inputs', async () => {
    const { answer, bodies, writes } = await run(
      [call(create), call('src/test.ts'), 'The server is written.'],
      () => false,
      `Read \`openapi.yaml\`, then write \`${create}\` now.`,
      create,
    );
    expect(writes.map(({ path }) => path)).toEqual([create]);
    expect(bodies[2]).toContain('the call gave `src/test.ts`. `src/server.ts` is already written');
    expect(answer).toBe('The server is written.');
    expect(bodies).toHaveLength(3);
  });

  it('asks for the file by name when a held turn only talks', async () => {
    const { bodies } = await run(
      ['I will write it.', call(create)],
      () => false,
      `Read \`openapi.yaml\`, then write \`${create}\` now.`,
      create,
    );
    expect(bodies[1]).toContain('The required output file is `src/server.ts`');
  });

  it('tells the model how to finish a file that was cut off before it closed', async () => {
    const provider = new MlxProvider({
      baseUrl: 'http://engine.test',
      fetchImpl: vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body));
        const content =
          bodies.length === 1
            ? '<tool_call>\n<function=write_file>\n<parameter=path>\nindex.html\n</parameter>\n<parameter=content>\n<!DOCTYPE html><html><body><p>Half a pa'
            : 'Done.';
        const finish_reason = bodies.length === 1 ? 'length' : 'stop';
        const event = { choices: [{ index: 0, delta: { content }, finish_reason }] };
        return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }) as typeof fetch,
    });
    const bodies: string[] = [];
    const session = await provider.createSession({ systemMessage: 'system' });
    sessions.push(session);
    (session as unknown as { deps: { bridges: unknown } }).deps.bridges = {
      isEmpty: () => false,
      getOpenAITools: () => [
        { name: 'write_file', description: 'Write a file.', parameters: { type: 'object' } },
      ],
      hasTool: (name: string) => name === 'write_file',
      hasCallableRestriction: () => false,
      isRestrictedFromCalling: () => false,
      callTool: async () => 'ERROR: index.html looks truncated.',
      stop: async () => {},
    };
    await session.sendAndWait('Tell me about the page.');
    expect(bodies[1]).toContain('Write a shorter complete version');
  });
});
