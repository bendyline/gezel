/**
 * A stand-in for the narration utility process: the same protocol, answering
 * each sentence with a short tone. Tests exercise the real process, IPC and
 * playback without a model or ONNX Runtime.
 */
import { splitSentences } from './frontend.js';
import { KOKORO_OUTPUT_SAMPLE_RATE, type KokoroReply, type KokoroRequest } from './protocol.js';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const port = (process as unknown as { parentPort: ParentPort }).parentPort;
const post = (reply: KokoroReply) => port.postMessage(reply);

function tone(seconds: number): Float32Array {
  return Float32Array.from(
    { length: Math.round(KOKORO_OUTPUT_SAMPLE_RATE * seconds) },
    (_, i) => 0.2 * Math.sin((2 * Math.PI * 440 * i) / KOKORO_OUTPUT_SAMPLE_RATE),
  );
}

port.on('message', ({ data }) => {
  const request = data as KokoroRequest;
  const { id } = request;
  if (request.type === 'cancel') return;
  if (request.type === 'prepare') {
    post({ type: 'done', id, durationSec: 0, chunks: 0 });
    return;
  }
  let durationSec = 0;
  const sentences = splitSentences(request.text);
  for (const [index, sentence] of sentences.entries()) {
    const seconds = Math.min(4, 0.15 + sentence.text.length * 0.04) / request.speed;
    post({
      type: 'chunk',
      id,
      index,
      pcm: tone(seconds),
      sampleRate: KOKORO_OUTPUT_SAMPLE_RATE,
      durationSec: seconds,
      textStart: sentence.start,
      textEnd: sentence.end,
    });
    durationSec += seconds;
  }
  post({ type: 'done', id, durationSec, chunks: sentences.length });
});
