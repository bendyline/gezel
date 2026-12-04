import { describe, expect, it } from 'vitest';
import type { AppTurnEvent } from '../schemas/app-turn.js';
import {
  CallbackToolExecutor,
  type CallbackToolExecutorOptions,
  argumentIssues,
} from './callback-executor.js';
import type { ToolLoopCall, ToolLoopTool } from './contract.js';

const READ_NOTE: ToolLoopTool = {
  name: 'read_note',
  description: 'Read a note.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, lines: { type: 'array', items: { type: 'integer' } } },
    required: ['path'],
  },
};

function executor(overrides: Partial<CallbackToolExecutorOptions> = {}) {
  const events: AppTurnEvent[] = [];
  const calls: ToolLoopCall[] = [];
  const controller = new AbortController();
  const subject = new CallbackToolExecutor({
    tools: [READ_NOTE],
    run: async (call) => {
      calls.push(call);
      return { text: `contents of ${String(call.args.path)}` };
    },
    contextWindow: 32_768,
    signal: controller.signal,
    emit: (event) => events.push(event),
    ...overrides,
  });
  return { subject, events, calls, controller };
}

describe('argument checks', () => {
  it('names a missing required field and a field of the wrong type', () => {
    expect(argumentIssues({}, READ_NOTE.parameters)).toEqual([
      expect.objectContaining({ path: ['path'], received: 'undefined', expected: 'string' }),
    ]);
    expect(argumentIssues({ path: 7 }, READ_NOTE.parameters)).toEqual([
      expect.objectContaining({ path: ['path'], received: 'integer', expected: 'string' }),
    ]);
    expect(argumentIssues({ path: 'a.md', lines: [1, 2] }, READ_NOTE.parameters)).toEqual([]);
  });

  it('accepts an integer where a number is declared and leaves undeclared fields alone', () => {
    const schema = { type: 'object', properties: { size: { type: 'number' } } };
    expect(argumentIssues({ size: 3, extra: true }, schema)).toEqual([]);
  });
});

describe('CallbackToolExecutor', () => {
  it('runs a call and reports when it started and finished', async () => {
    const { subject, events, calls } = executor();
    const text = await subject.callTool('read_note', { path: 'Todo.md' }, { budgetChars: 9_000 });
    expect(text).toBe('contents of Todo.md');
    expect(calls[0]).toMatchObject({ callId: 'call_1', ordinal: 1, budgetChars: 9_000 });
    expect(events.map((event) => event.type)).toEqual(['tool.started', 'tool.finished']);
    expect(events[1]).toMatchObject({ isError: false, truncated: false, resultChars: 19 });
  });

  it('refuses a call with a missing field in words a model can act on, without running it', async () => {
    const { subject, events, calls } = executor();
    const text = await subject.callTool('read_note', {});
    expect(text.startsWith('ERROR:')).toBe(true);
    expect(text).toContain('path');
    expect(text).not.toContain('"code"');
    expect(calls).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it('repairs an argument a model flattened to JSON text', async () => {
    const { subject, calls } = executor();
    await subject.callTool('read_note', { path: 'Todo.md', lines: '[1, 20]' });
    expect(calls[0]?.args.lines).toEqual([1, 20]);
  });

  it('cuts a result to the room the window has, and says so', async () => {
    const { subject, events } = executor({ run: async () => ({ text: 'x'.repeat(5_000) }) });
    const text = await subject.callTool('read_note', { path: 'Long.md' }, { budgetChars: 1_000 });
    expect(text).toContain('tool output truncated');
    expect(text.length).toBeLessThan(1_400);
    expect(events[1]).toMatchObject({ truncated: true, resultChars: 5_000 });
  });

  it('reports a tool failure as an error result and keeps the turn going', async () => {
    const { subject, events } = executor({
      run: async () => {
        throw new Error('No note at that path.');
      },
    });
    expect(await subject.callToolRich('read_note', { path: 'Gone.md' })).toEqual({
      text: 'No note at that path.',
      isError: true,
    });
    expect(events[1]).toMatchObject({ type: 'tool.finished', isError: true });
  });

  it('stops a call that runs past its time and tells the model nothing came back', async () => {
    const seen: AbortSignal[] = [];
    const { subject } = executor({
      tools: [{ ...READ_NOTE, timeoutMs: 120 }],
      run: (call) => {
        seen.push(call.signal);
        return new Promise(() => undefined);
      },
    });
    const result = await subject.callToolRich('read_note', { path: 'Slow.md' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('did not finish');
    expect(seen[0]?.aborted).toBe(true);
  });

  it('rejects the call when the turn is cancelled while it runs', async () => {
    const { subject, controller, events } = executor({ run: () => new Promise(() => undefined) });
    const pending = subject.callToolRich('read_note', { path: 'Todo.md' });
    controller.abort(new Error('stopped'));
    await expect(pending).rejects.toThrow('stopped');
    expect(events.at(-1)).toMatchObject({ type: 'tool.finished', isError: true });
  });

  it('asks for an answer once the limit is reached, then closes the turn', async () => {
    const ended: Array<string | undefined> = [];
    const { subject, calls } = executor({ limits: { maxToolCalls: 1 } });
    const onEndTurn = (text?: string) => ended.push(text);
    await subject.callTool('read_note', { path: 'A.md' }, { onEndTurn });
    const refused = await subject.callTool('read_note', { path: 'B.md' }, { onEndTurn });
    expect(refused).toContain('answer now');
    expect(subject.turnEnd).toBeNull();
    await subject.callTool('read_note', { path: 'C.md' }, { onEndTurn });
    expect(subject.turnEnd).toBe('tool_limit');
    expect(ended).toEqual([undefined]);
    expect(calls).toHaveLength(1);
  });

  it('ends the turn when a result asks for it, with the reply it gives', async () => {
    const ended: Array<string | undefined> = [];
    const { subject } = executor({
      run: async () => ({ text: 'Staged.', endTurn: { text: 'I have proposed the change.' } }),
    });
    await subject.callTool(
      'read_note',
      { path: 'A.md' },
      { onEndTurn: (text) => ended.push(text) },
    );
    expect(ended).toEqual(['I have proposed the change.']);
    expect(subject.turnEnd).toBe('end_turn');
  });

  it('resolves a name through the host, and refuses one it does not offer', async () => {
    const { subject, calls } = executor({
      hooks: { resolveName: (name) => (name === 'open_note' ? 'read_note' : undefined) },
    });
    expect(subject.hasTool('open_note')).toBe(true);
    await subject.callTool('open_note', { path: 'A.md' });
    expect(calls[0]?.name).toBe('read_note');
    await expect(subject.callTool('delete_note', {})).rejects.toThrow('not available');
  });

  it('lets a host hook refuse a call before it runs', async () => {
    const { subject, calls } = executor({
      hooks: {
        beforeCall: async () => {
          throw new Error('AI is switched off.');
        },
      },
      run: async (call) => {
        calls.push(call);
        return { text: 'ran' };
      },
    });
    expect(await subject.callToolRich('read_note', { path: 'A.md' })).toEqual({
      text: 'AI is switched off.',
      isError: true,
    });
  });
});
