import { describe, expect, it, vi } from 'vitest';
import {
  FOLD_KEEP_MIN_STEPS,
  type FoldableMessage,
  foldableMessageChars,
  makeRoomInLongTurn,
  planTurnStepFold,
  renderStepFoldNote,
  stepDigestLines,
} from './turn-step-fold.js';

function step(index: number, resultChars = 120): FoldableMessage[] {
  const id = `call-${index}`;
  return [
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id,
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: `make t${index}` }),
          },
        } as { id: string; function: { name: string; arguments: string } },
      ],
    },
    {
      role: 'tool',
      tool_call_id: id,
      content: `✓ $ make t${index} completed (exit 0)\nstdout:\n${'.'.repeat(resultChars)}\nbuilt t${index}`,
    },
  ];
}

function turn(steps: number, resultChars?: number): FoldableMessage[] {
  const messages: FoldableMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Build every target.' },
  ];
  for (let index = 0; index < steps; index++) messages.push(...step(index, resultChars));
  return messages;
}

describe('planTurnStepFold', () => {
  it('folds the older steps as whole groups and keeps the newest', () => {
    const messages = turn(12);
    const plan = planTurnStepFold(messages, 1, 0);
    expect(plan).toEqual({ from: 2, to: 2 + (12 - FOLD_KEEP_MIN_STEPS) * 2, steps: 9 });
    // The first kept message opens a step, so no tool result loses its call.
    expect(messages[plan!.to]!.role).toBe('assistant');
  });

  it('keeps more of the newest steps while they fit', () => {
    const messages = turn(12);
    const newest = messages.slice(-2);
    const perStep = foldableMessageChars(newest[0]!) + foldableMessageChars(newest[1]!);
    const plan = planTurnStepFold(messages, 1, perStep * 6);
    expect(plan!.steps).toBe(6);
  });

  it('declines a turn with too few steps to be worth a fold', () => {
    expect(planTurnStepFold(turn(6), 1, 0)).toBeNull();
    // Keeping everything that fits leaves fewer than four to fold.
    expect(planTurnStepFold(turn(12), 1, 1_000_000)).toBeNull();
  });

  it('declines when the turn does not open with the request', () => {
    const messages = turn(12);
    expect(planTurnStepFold(messages, 2, 0)).toBeNull();
  });
});

describe('stepDigestLines', () => {
  it('writes one line per call with the head and tail of its result, the command once', () => {
    const lines = stepDigestLines(step(3));
    expect(lines).toEqual(['- run_command: ✓ $ make t3 completed (exit 0) … built t3']);
  });

  it('summarizes a write by its path and size, and keeps what the model said', () => {
    const lines = stepDigestLines([
      {
        role: 'assistant',
        content: 'Writing the config now.',
        tool_calls: [
          {
            id: 'w1',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({ path: 'cfg.json', content: 'x'.repeat(2048) }),
            },
          } as { id: string; function: { name: string; arguments: string } },
        ],
      },
      { role: 'tool', tool_call_id: 'w1', content: 'Wrote 2048 bytes to cfg.json' },
      { role: 'user', content: 'Keep going.' },
    ]);
    expect(lines).toEqual([
      '- You said: Writing the config now.',
      '- write_file cfg.json (2,048 chars) → Wrote 2048 bytes to cfg.json',
      '- Note: Keep going.',
    ]);
  });

  it("reads Ollama's shape: object arguments, results answering their calls in order", () => {
    const lines = stepDigestLines([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { function: { name: 'read_file', arguments: { path: 'a.txt' } } },
          { function: { name: 'run_command', arguments: { command: 'make' } } },
        ],
      },
      { role: 'tool', content: 'alpha' },
      { role: 'tool', content: '✓ $ make completed (exit 0)' },
    ]);
    expect(lines).toEqual([
      '- read_file a.txt → alpha',
      '- run_command: ✓ $ make completed (exit 0)',
    ]);
    expect(
      foldableMessageChars({
        role: 'assistant',
        content: 'ok',
        tool_calls: [{ function: { name: 'f', arguments: { a: 1 } } }],
      }),
    ).toBe(2 + 1 + JSON.stringify({ a: 1 }).length);
  });
});

describe('renderStepFoldNote', () => {
  it('lists every line when they fit', () => {
    const note = renderStepFoldNote(['- a', '- b'], 2, 2_000);
    expect(note).toContain('first 2 steps');
    expect(note).toContain('- a\n- b');
    expect(note.endsWith(']')).toBe(true);
  });

  it('keeps the first and the most recent lines past the budget, and counts the rest', () => {
    const lines = Array.from({ length: 400 }, (_, index) => `- step ${index} ${'x'.repeat(60)}`);
    const note = renderStepFoldNote(lines, 400, 3_000);
    expect(note.length).toBeLessThanOrEqual(3_000);
    expect(note).toContain('- step 0 ');
    expect(note).toContain('- step 399 ');
    expect(note).toMatch(/- \(\d+ more lines left out here\)/);
  });
});

describe('makeRoomInLongTurn', () => {
  const numCtx = 4_000;
  const chars = (messages: FoldableMessage[]) =>
    messages.reduce((total, message) => total + foldableMessageChars(message), 0);

  it('does nothing while the prompt has a turn of room left', () => {
    const messages = turn(3, 50);
    const fold = vi.fn(() => null);
    const result = makeRoomInLongTurn({
      messages,
      turnStart: 1,
      numCtx,
      estimatePromptChars: () => chars(messages),
      presented: () => true,
      previousFold: null,
      fold,
    });
    expect(result).toEqual({ reclaimed: 0, shortened: 0, fold: null });
    expect(fold).not.toHaveBeenCalled();
  });

  it('shortens only long results the model has read, and never the newest two', () => {
    const messages = turn(8, 2_000);
    const results = messages.filter((message) => message.role === 'tool');
    // The first two results were sent to the model; the rest came back since.
    const presented = new Set(results.slice(0, 2));
    const result = makeRoomInLongTurn({
      messages,
      turnStart: 1,
      numCtx,
      estimatePromptChars: () => chars(messages),
      presented: (message) => presented.has(message),
      previousFold: null,
      fold: () => null,
    });
    expect(result.shortened).toBe(2);
    expect(results[0]!.content).toMatch(/^\[Earlier tool response shortened/);
    expect(results[1]!.content).toMatch(/^\[Earlier tool response shortened/);
    for (const unread of results.slice(2)) expect(unread.content!.length).toBeGreaterThan(2_000);
  });

  it('stops shortening once the room is back, without folding', () => {
    const messages = turn(8, 2_000);
    const fold = vi.fn(() => null);
    const result = makeRoomInLongTurn({
      messages,
      turnStart: 1,
      numCtx,
      estimatePromptChars: () => chars(messages),
      presented: () => true,
      previousFold: null,
      fold,
    });
    expect(result.shortened).toBeGreaterThan(0);
    expect(result.shortened).toBeLessThanOrEqual(6);
    expect(fold).not.toHaveBeenCalled();
    const results = messages.filter((message) => message.role === 'tool');
    expect(results.at(-1)!.content!.length).toBeGreaterThan(2_000);
    expect(results.at(-2)!.content!.length).toBeGreaterThan(2_000);
  });

  it('folds when the results are too short to shorten', () => {
    const messages = turn(60, 200);
    const fold = vi.fn(() => null);
    makeRoomInLongTurn({
      messages,
      turnStart: 1,
      numCtx,
      estimatePromptChars: () => chars(messages),
      presented: () => true,
      previousFold: null,
      fold,
    });
    expect(fold).toHaveBeenCalledOnce();
  });
});
