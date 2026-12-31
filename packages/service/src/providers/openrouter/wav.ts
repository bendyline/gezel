/**
 * WAV bytes for hosted speech. Companies answer with bare samples, or with a
 * WAV written while streaming whose sizes were never filled in, and take only
 * so much of a long recording at once.
 */

export interface PcmAudio {
  /** Interleaved 16-bit little-endian samples. */
  data: Buffer;
  rate: number;
  channels: number;
}

export function pcmDurationSeconds(audio: PcmAudio): number {
  return audio.data.length / (audio.rate * audio.channels * 2);
}

export function encodePcm16Wav({ data, rate, channels }: PcmAudio): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/**
 * The samples of a 16-bit PCM WAV, or null for anything else. A `data` size
 * that runs past the end means a header written before the audio was done.
 */
export function decodePcm16Wav(wav: Buffer): PcmAudio | null {
  if (
    wav.length < 44 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return null;
  }
  let rate = 0;
  let channels = 0;
  for (let at = 12; at + 8 <= wav.length; ) {
    const tag = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const start = at + 8;
    if (tag === 'fmt ') {
      if (start + 16 > wav.length) return null;
      const format = wav.readUInt16LE(start);
      // 0xFFFE is the extended header, whose samples are plain PCM at 16 bits.
      if ((format !== 1 && format !== 0xfffe) || wav.readUInt16LE(start + 14) !== 16) return null;
      channels = wav.readUInt16LE(start + 2);
      rate = wav.readUInt32LE(start + 4);
    }
    if (tag === 'data') {
      if (rate === 0 || channels === 0) return null;
      const end = Math.min(wav.length, start + size);
      const whole = Math.floor((end - start) / (channels * 2)) * channels * 2;
      return { data: wav.subarray(start, start + whole), rate, channels };
    }
    at = start + size + (size % 2);
  }
  return null;
}

/** How far back from the limit to look for a pause, so a cut misses the words. */
const PAUSE_SEARCH_SECONDS = 10;
const PAUSE_WINDOW_SECONDS = 0.1;

/** Cut a long recording into pieces of at most `maxSeconds`, at the quietest moment near each end. */
export function splitPcm(
  audio: PcmAudio,
  maxSeconds: number,
): Array<{ startSeconds: number; audio: PcmAudio }> {
  const frameBytes = audio.channels * 2;
  const total = audio.data.length / frameBytes;
  const max = Math.floor(maxSeconds * audio.rate);
  const pieces: Array<{ startSeconds: number; audio: PcmAudio }> = [];
  for (let from = 0; from < total; ) {
    const to = total - from <= max ? total : quietestFrame(audio, from + max);
    pieces.push({
      startSeconds: from / audio.rate,
      audio: { ...audio, data: audio.data.subarray(from * frameBytes, to * frameBytes) },
    });
    from = to;
  }
  return pieces;
}

function quietestFrame(audio: PcmAudio, limit: number): number {
  const window = Math.max(1, Math.floor(PAUSE_WINDOW_SECONDS * audio.rate));
  const first = limit - PAUSE_SEARCH_SECONDS * audio.rate;
  let best = limit;
  let least = Number.POSITIVE_INFINITY;
  // From the limit back, so silence throughout still gives full-size pieces.
  for (let start = limit - window; start >= first && start > 0; start -= window) {
    let level = 0;
    for (let frame = start; frame < start + window; frame += 8) {
      level += Math.abs(audio.data.readInt16LE(frame * audio.channels * 2));
    }
    if (level < least) {
      least = level;
      best = start + Math.floor(window / 2);
    }
  }
  return best;
}
