import { describe, expect, it } from 'vitest';
import { wireTranscriptOf } from './wire-transcript.js';

describe('wire transcripts', () => {
  it('skips the leading system bands and keeps calls beside their results', () => {
    expect(
      wireTranscriptOf([
        { role: 'system', content: 'stable' },
        { role: 'system', content: 'volatile' },
        { role: 'user', content: 'Read it.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', function: { name: 'read_note', arguments: '{"path":"a"}' } }],
        },
        { role: 'tool', content: 'text', tool_call_id: 'c1' },
        { role: 'assistant', content: 'Done.' },
      ]),
    ).toEqual([
      { role: 'user', content: 'Read it.' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'read_note', arguments: '{"path":"a"}' }],
      },
      { role: 'tool', content: 'text', toolCallId: 'c1' },
      { role: 'assistant', content: 'Done.' },
    ]);
  });

  it('declines a list that could not be replayed as it was', () => {
    expect(
      wireTranscriptOf([{ role: 'user', content: 'Look.', attachments: [{}] }]),
    ).toBeUndefined();
    expect(
      wireTranscriptOf([
        { role: 'user', content: 'a' },
        { role: 'system', content: 'late' },
      ]),
    ).toBeUndefined();
    expect(wireTranscriptOf([{ role: 'tool', content: 'orphan' }])).toBeUndefined();
  });
});
