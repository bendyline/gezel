import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkTranscriptWording',
  kind: 'gate',
  description: 'Compare the saved transcript with the speech captured from the recording.',
  inputs: {
    speechFile: {
      type: 'string',
      required: true,
      description: 'Drawer JSON containing the recognized text.',
    },
    file: { type: 'string', description: 'Edited workspace transcript.' },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction for the transcription step.' },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);

// Compare wording across punctuation, line wraps and scripts that use no word spaces.
// Four-character fragments tolerate small recognition corrections without allowing a
// summary or a paragraph of invented commentary to replace the original speech.
function letters(text: string) {
  return Array.from(
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ''),
  );
}

function fragments(chars: string[], n: number) {
  const counts = new Map<string, number>();
  for (let i = 0; i + n <= chars.length; i++) {
    const key = chars.slice(i, i + n).join('');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function seconds(clock: string) {
  const parts = clock.replace(',', '.').split(':').map(Number);
  return parts.slice(1).some((part) => part >= 60)
    ? Number.NaN
    : parts.reduce((sum, part) => sum * 60 + part, 0);
}

function verifyTimecodes(saved: string, segments: unknown) {
  const ends = Array.isArray(segments)
    ? segments
        .map((s) => s?.end)
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    : [];
  const duration = ends.reduce((last, end) => Math.max(last, end), -1);
  const clock = '(?:\\d{1,3}:)?\\d{1,3}:\\d{2}(?:[.,]\\d+)?';
  // Match transcript labels and standalone caption ranges. A time spoken in a
  // sentence (for example, “Meet at 10:00”) remains ordinary dialogue.
  const range = new RegExp(
    `(?:^\\s*|[[(])(${clock})\\s*(?:-->|[–—-])\\s*(${clock})(?=[)\\]\\s*]|$)`,
    'gm',
  );
  const starts = new RegExp(`^\\s*\\[(${clock})\\]`, 'gm');
  for (const pattern of [range, starts]) {
    let previous = 0;
    for (const match of saved.matchAll(pattern)) {
      const start = seconds(match[1]!);
      const end = match[2] ? seconds(match[2]) : start;
      if (duration < 0)
        return 'The recognition record has no segment times. Use plain text, or capture the recording with timestamps if the owner requested them.';
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < previous ||
        end < start ||
        end > duration + 1
      )
        return `Correct the timecode ${match[0].trim()} using the recorded segment times in seconds. The final segment ends at ${duration} seconds.`;
      previous = start;
    }
  }
  return null;
}

async function verify(): Promise<string | null> {
  let text: unknown;
  let segments: unknown;
  try {
    const recognition = JSON.parse(await gezel.artifacts.read(String(gezel.input.speechFile)));
    if (
      recognition?.text !== undefined &&
      recognition.transcript !== undefined &&
      recognition.text !== recognition.transcript
    )
      return 'The recognition record contains two different transcripts. Keep one complete copy of the words returned by the speech tool in the text field.';
    text = recognition?.text ?? recognition?.transcript;
    segments = recognition?.segments;
  } catch {
    return 'Save the recognition result in the drawer as JSON with its text field.';
  }
  if (typeof text !== 'string' || !text.trim())
    return 'Save the words returned by the speech tool as a nonempty JSON string named text, for example {"text":"words from the recording"}. If the recording is silent, ask for a usable recording.';
  if (!gezel.input.file) return null;
  const saved = await gezel.fs.read(String(gezel.input.file));
  const timeProblem = verifyTimecodes(saved, segments);
  if (timeProblem) return timeProblem;
  const body = saved
    .replace(/^\s{0,3}#{1,6}\s+[^\n]*$/gm, '')
    .replace(
      /^\s*(?:\[?(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?\]?(?:\s*(?:-->|[–-])\s*\[?(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?\]?)?\s*)/gm,
      '',
    )
    .replace(/^\s*(?:\*\*)?[^\n:]{1,32}:(?:\*\*)?[ \t]+/gm, '');
  const source = letters(text);
  const actual = letters(body);
  if (!source.length) return 'The recognition result contains no transcribed words.';
  const n = Math.min(4, source.length);
  const expected = fragments(source, n);
  const output = fragments(actual, n);
  let common = 0;
  for (const [key, count] of expected) common += Math.min(count, output.get(key) ?? 0);
  const retained = common / (source.length - n + 1);
  const supported = common / Math.max(1, actual.length - n + 1);
  if (retained < 0.7 || supported < 0.7)
    return 'Read the saved recognition text again. Restore the speaker’s words in order, including the opening and closing. Remove added explanations and keep only requested transcript labels.';
  return null;
}

const problem = await verify();
gezel.output(gateResult(!problem, problem ?? 'Saved wording matches the recognition record.'));
