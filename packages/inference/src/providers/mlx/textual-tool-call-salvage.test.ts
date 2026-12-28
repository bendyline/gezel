import { describe, expect, it } from 'vitest';
import { salvageTextualToolCalls } from './textual-tool-call-salvage.js';

function salvage(turnContent: string) {
  const truncatedCallIds = new Set<string>();
  const result = salvageTextualToolCalls({
    turnContent,
    knownToolNames: new Set(['write_file', 'read_file']),
    seq: 1,
    turn: 1,
    structuredCalls: [],
    repairedCalls: [],
    codeBlockRepaired: [],
    truncatedCallIds,
    droppedTruncatedPayloadCalls: [],
    emitWarning: () => {},
  });
  return { ...result, truncatedCallIds };
}

describe('a reply that ends inside a JSON object', () => {
  it('saves the part of a typed write_file call that arrived', () => {
    const result = salvage(
      'Writing it.\n{"tool":"write_file","args":{"path":"notes.md","content":"# Notes\\n\\nFirst',
    );
    const [call] = result.truncatedSalvage;
    expect(call?.function.name).toBe('write_file');
    expect(JSON.parse(call!.function.arguments)).toEqual({
      path: 'notes.md',
      content: '# Notes\n\nFirst',
    });
    expect(result.truncatedCallIds).toEqual(new Set([call!.id]));
    expect(result.turnContent).toBe('Writing it.');
    expect(result.envelopeTruncated).toBeNull();
  });

  it('still drops a cut-off call that writes nothing', () => {
    const result = salvage('Reading.\n{"tool":"read_file","args":{"path":"notes');
    expect(result.truncatedSalvage).toEqual([]);
    expect(result.envelopeTruncated?.wanted).toBe('read_file');
    expect(result.turnContent).toBe('Reading.');
  });

  it('keeps a reply that only shows some JSON', () => {
    const reply = 'Start with:\n```json\n{ "name": "demo",\n```\nThen add the script.';
    expect(salvage(reply)).toMatchObject({ turnContent: reply, envelopeTruncated: null });
  });
});
