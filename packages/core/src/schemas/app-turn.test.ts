import { describe, expect, it } from 'vitest';
import { AppToolDefinitionSchema } from './app-tools.js';
import {
  APP_TURN_MAX_TOOLS,
  AppTurnEventSchema,
  AppTurnRequestSchema,
  AppTurnToolResultSchema,
  AppTurnToolSchema,
} from './app-turn.js';

const tool = {
  name: 'read_note',
  description: 'Read a note.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
};

describe('app turn requests', () => {
  it('needs only a model, instructions and a message', () => {
    const request = AppTurnRequestSchema.parse({
      model: 'llama-cpp:gemma4-e4b-q4',
      instructions: 'You help with notes.',
      input: 'What is due?',
    });
    expect(request.messages).toEqual([]);
    expect(request.tools).toEqual([]);
  });

  it('takes the tool definition an app writes for project chats, unchanged', () => {
    expect(AppToolDefinitionSchema.parse(tool)).toEqual(tool);
    expect(AppTurnToolSchema.parse({ ...tool, core: true, timeoutMs: 5_000 })).toMatchObject({
      core: true,
      timeoutMs: 5_000,
    });
  });

  it('refuses fields it does not know, so a typo is not silently ignored', () => {
    const base = { model: 'm', instructions: '', input: 'hi' };
    expect(AppTurnRequestSchema.safeParse({ ...base, maxTokens: 10 }).success).toBe(false);
    expect(
      AppTurnRequestSchema.safeParse({ ...base, tools: [{ ...tool, parameters: {} }] }).success,
    ).toBe(false);
    expect(AppTurnRequestSchema.safeParse({ ...base, limits: { maxRounds: 3 } }).success).toBe(
      false,
    );
  });

  it('bounds the roster, the tool schema and the conversation id', () => {
    const base = { model: 'm', instructions: '', input: 'hi' };
    const many = Array.from({ length: APP_TURN_MAX_TOOLS + 1 }, (_unused, index) => ({
      ...tool,
      name: `tool_${index}`,
    }));
    expect(AppTurnRequestSchema.safeParse({ ...base, tools: many }).success).toBe(false);
    expect(
      AppTurnRequestSchema.safeParse({
        ...base,
        tools: [{ ...tool, inputSchema: { type: 'string' } }],
      }).success,
    ).toBe(false);
    expect(AppTurnRequestSchema.safeParse({ ...base, conversationId: 'short' }).success).toBe(
      false,
    );
    expect(
      AppTurnRequestSchema.safeParse({ ...base, conversationId: 'chat-2026-12-03-a1' }).success,
    ).toBe(true);
  });

  it('takes a whole-number seed, for runs that have to be repeatable', () => {
    const base = { model: 'm', instructions: '', input: 'hi' };
    expect(AppTurnRequestSchema.parse({ ...base, seed: 1001 }).seed).toBe(1001);
    expect(AppTurnRequestSchema.safeParse({ ...base, seed: 1.5 }).success).toBe(false);
    expect(AppTurnRequestSchema.safeParse({ ...base, seed: '1001' }).success).toBe(false);
  });

  it('carries a transcript back exactly as a turn returned it', () => {
    const messages = [
      { role: 'user', content: 'Read it.' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'read_note', arguments: '{"path":"Todo.md"}' }],
      },
      { role: 'tool', toolCallId: 'c1', content: '1: - [ ] milk' },
      { role: 'assistant', content: 'Milk.' },
    ];
    const request = AppTurnRequestSchema.parse({
      model: 'm',
      instructions: '',
      input: 'And?',
      messages,
    });
    expect(request.messages).toEqual(messages);
    expect(
      AppTurnRequestSchema.safeParse({
        model: 'm',
        instructions: '',
        input: 'x',
        messages: [{ role: 'system', content: 'no' }],
      }).success,
    ).toBe(false);
  });
});

describe('app turn events and results', () => {
  it('reads each event, and tolerates fields added later', () => {
    const started = AppTurnEventSchema.parse({
      type: 'turn.started',
      turnId: 'turn-0001',
      protocol: 1,
      model: 'm',
      contextWindow: 65_536,
      maxOutputTokens: null,
      toolListing: 'full',
      history: { kept: 4, trimmed: 0, condensed: 0 },
      addedLater: true,
    });
    expect(started.type).toBe('turn.started');
    expect(
      AppTurnEventSchema.safeParse({
        type: 'done',
        finishReason: 'end_turn',
        text: 'ok',
        usage: null,
        transcript: { append: [{ role: 'user', content: 'hi' }], complete: true },
      }).success,
    ).toBe(true);
    expect(AppTurnEventSchema.safeParse({ type: 'something.new' }).success).toBe(false);
  });

  it('takes a result, a failed result, or a report that the tool could not run', () => {
    expect(
      AppTurnToolResultSchema.parse({ callId: 'c1', ok: true, content: 'text' }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      AppTurnToolResultSchema.safeParse({
        callId: 'c1',
        ok: true,
        content: 'No such note.',
        isError: true,
        endTurn: { text: 'I could not find it.' },
      }).success,
    ).toBe(true);
    expect(
      AppTurnToolResultSchema.safeParse({ callId: 'c1', ok: false, error: 'handler threw' })
        .success,
    ).toBe(true);
    expect(AppTurnToolResultSchema.safeParse({ callId: 'c1', ok: false }).success).toBe(false);
  });
});
