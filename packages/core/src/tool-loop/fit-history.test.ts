import { describe, expect, it } from 'vitest';
import type { WireTranscriptEntry } from '../local-loop/provider-contract.js';
import { fitWireHistory, historyBudgetChars } from './fit-history.js';

function exchange(index: number, resultChars: number): WireTranscriptEntry[] {
  const id = `call_${index}`;
  return [
    { role: 'user', content: `Question ${index}` },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id, name: 'read_note', arguments: `{"path":"Note ${index}.md"}` }],
    },
    { role: 'tool', toolCallId: id, content: `RESULT ${index} ${'x'.repeat(resultChars)}` },
    { role: 'assistant', content: `Answer ${index}` },
  ];
}

const room = { contextWindow: 8_192, fixedChars: 2_000 };

describe('fitting a conversation to the window', () => {
  it('sends a conversation that fits exactly as it came', () => {
    const history = [...exchange(1, 200), ...exchange(2, 200)];
    const fit = fitWireHistory(history, room);
    expect(fit).toMatchObject({ kept: 8, trimmed: 0, condensed: 0 });
    expect(fit.entries).toEqual(history);
  });

  it('shortens old tool results before it drops anything', () => {
    const history = [...exchange(1, 6_000), ...exchange(2, 6_000), ...exchange(3, 300)];
    const fit = fitWireHistory(history, room);
    expect(fit.trimmed).toBe(0);
    expect(fit.condensed).toBe(2);
    expect(fit.entries).toHaveLength(history.length);
    expect(fit.entries[2]?.content).toContain('shortened for context');
    expect(fit.entries.at(-2)?.content).toContain('RESULT 3');
  });

  it('drops whole exchanges from the start, never a result without its call', () => {
    const history = Array.from({ length: 30 }, (_unused, index) => exchange(index, 300)).flat();
    const fit = fitWireHistory(history, room);
    expect(fit.trimmed).toBeGreaterThan(0);
    expect(fit.trimmed % 4).toBe(0);
    expect(fit.entries[0]?.role).toBe('user');
    expect(fit.entries.at(-1)).toEqual({ role: 'assistant', content: 'Answer 29' });
    expect(fit.kept + fit.trimmed).toBe(history.length);
  });

  it('cuts well under the limit, so the next turns reuse one prefix', () => {
    const history = Array.from({ length: 30 }, (_unused, index) => exchange(index, 300)).flat();
    const first = fitWireHistory(history, room);
    const used = first.entries.reduce((sum, entry) => sum + entry.content.length, 0);
    expect(used).toBeLessThan(historyBudgetChars(room) * 0.8);
    const next = fitWireHistory([...first.entries, ...exchange(30, 300)], room);
    expect(next.trimmed).toBe(0);
    expect(next.entries.slice(0, first.entries.length)).toEqual(first.entries);
  });

  it('keeps the latest exchange even when it alone is too large', () => {
    const history = [...exchange(1, 300), ...exchange(2, 90_000)];
    const fit = fitWireHistory(history, room);
    expect(fit.entries[0]).toEqual({ role: 'user', content: 'Question 2' });
    expect(fit.entries).toHaveLength(4);
  });

  it('does not change the history it was given', () => {
    const history = [...exchange(1, 6_000), ...exchange(2, 6_000), ...exchange(3, 300)];
    const copy = structuredClone(history);
    fitWireHistory(history, room);
    expect(history).toEqual(copy);
  });
});
