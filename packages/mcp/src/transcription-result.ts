import type { AudioTranscribeResponse } from '@bendyline/gezel';

export function transcriptionResult(result: AudioTranscribeResponse, timestamps = false): string {
  const head = `Transcribed in ${(result.durationMs / 1000).toFixed(1)}s${result.language ? ` (${result.language})` : ''}.`;
  if (!timestamps) return `${head}\n\n${result.text}`;
  const segments = result.segments?.filter(
    (s) => s.start >= 0 && s.end >= s.start && s.text.trim(),
  );
  if (!segments?.length)
    return `${head}\nNo recorded segment times were available.\n\n${result.text}`;
  const timed = segments
    .map((s) => `[${s.start.toFixed(2)}s–${s.end.toFixed(2)}s] ${s.text.trim()}`)
    .join('\n');
  const compact = (s: string) => s.replace(/\s+/g, ' ').trim();
  const complete = compact(result.text) === compact(segments.map((s) => s.text.trim()).join(' '));
  return complete
    ? `${head}\n\n${timed}`
    : `${head}\n\n${result.text}\n\nRecorded segments\n${timed}`;
}
