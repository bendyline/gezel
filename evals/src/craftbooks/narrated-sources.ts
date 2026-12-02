import { createHash } from 'node:crypto';
import type { CraftbookEvalWorkspace } from './gates.ts';

export async function checkNarratedSources(
  check: {
    file: string;
    artifact?: boolean;
    sources: { path: string; phrases: string[] }[];
    voice: string;
  },
  ws: CraftbookEvalWorkspace,
): Promise<string | null> {
  const text = await (check.artifact ? ws.readArtifact?.(check.file) : ws.read(check.file));
  if (text == null) return 'Missing narration manifest: ' + check.file;
  let tracks: unknown;
  try {
    tracks = JSON.parse(text)?.tracks;
  } catch {
    return 'The narration manifest must be valid JSON.';
  }
  if (!Array.isArray(tracks) || tracks.length !== check.sources.length)
    return 'List one track per requested source in the narration manifest.';
  const { readPcm16Wav } = await import('@bendyline/gezel/runtime');
  const pending = new Map(check.sources.map((s) => [s.path, s.phrases]));
  const words = (value: string) =>
    value
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  for (const track of tracks) {
    const phrases = pending.get(track?.source);
    if (!phrases || !pending.delete(track.source))
      return 'Missing or unexpected narration source: ' + track?.source;
    if (track.voice !== check.voice) return 'Wrong voice for ' + track.source;
    if (typeof track.audio !== 'string' || !/^audio\/[^/\\]+\.wav$/i.test(track.audio))
      return 'Expected a drawer WAV for ' + track.source;
    const wav = await ws.readArtifactBytes?.(track.audio);
    if (!wav) return 'Missing recorded audio for ' + track.source;
    try {
      const { data, channels, rate } = readPcm16Wav(wav);
      const duration = data.byteLength / (channels * 2 * rate);
      if (
        !Number.isFinite(track.durationSeconds) ||
        track.durationSeconds <= 0 ||
        Math.abs(duration - track.durationSeconds) > 0.11
      )
        return 'The stated duration differs from the recording for ' + track.source;
      const samples = new DataView(data.buffer, data.byteOffset, data.byteLength);
      let audible = 0;
      for (let i = 0; i < data.byteLength; i += 2) {
        if (Math.abs(samples.getInt16(i, true)) > 64) audible++;
      }
      if (audible < rate * channels * 0.05) return 'No audible speech found for ' + track.source;
    } catch {
      return 'Invalid or incomplete PCM WAV for ' + track.source;
    }
    if (!ws.transcribeWav)
      return 'Local speech recognition is unavailable for narration verification.';
    try {
      const heard =
        ' ' +
        words(await ws.transcribeWav(wav, createHash('sha256').update(wav).digest('hex'))) +
        ' ';
      for (const phrase of phrases) {
        if (!heard.includes(' ' + words(phrase) + ' '))
          return (
            'The recording for ' + track.source + ' is missing the spoken phrase “' + phrase + '”.'
          );
      }
    } catch (error) {
      return 'Could not verify spoken words for ' + track.source + ': ' + String(error);
    }
  }
  return null;
}
