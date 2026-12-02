import { expect, it } from 'vitest';
import { transcriptionResult } from './transcription-result.js';

it('shows recorded offsets on request and retains words without timing evidence', () => {
  const result = {
    text: 'Hello. Meet at ten.',
    durationMs: 320,
    segments: [
      { start: 0, end: 1.5, text: 'Hello.' },
      { start: 1.5, end: 4, text: 'Meet at ten.' },
    ],
  };
  expect(transcriptionResult(result)).toBe('Transcribed in 0.3s.\n\nHello. Meet at ten.');
  expect(transcriptionResult(result, true)).toContain('[1.50s–4.00s] Meet at ten.');
  expect(transcriptionResult({ ...result, segments: result.segments.slice(0, 1) }, true)).toContain(
    'Hello. Meet at ten.',
  );
  expect(transcriptionResult({ ...result, segments: [] }, true)).toContain(
    'No recorded segment times were available.',
  );
});
