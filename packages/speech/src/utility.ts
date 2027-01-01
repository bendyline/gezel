/**
 * Entry point of the narration utility process (`utilityProcess.fork`).
 *
 * ONNX Runtime runs here rather than in main so a native fault or a runaway
 * inference costs a respawn, never the app. Main is the only peer: it sends
 * `KokoroRequest`s over `parentPort` and receives `KokoroReply`s.
 */
import { availableParallelism } from 'node:os';
import { disableOnnxRuntimeTelemetry } from '@bendyline/gezel/native';
import type { KokoroRequest } from './protocol.js';
import { KokoroRuntime, type OrtLike, kokoroIntraOpThreads } from './runtime.js';

/** Electron's utility-process port, typed here so the package needs no Electron. */
interface ParentPort {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

// ONNX Runtime decides about its telemetry as it loads, and a static import
// would load it before this line runs. This entry is built as CommonJS only.
disableOnnxRuntimeTelemetry();
const ort = require('onnxruntime-node') as OrtLike;

const runtime = new KokoroRuntime(ort, {
  intraOpNumThreads: kokoroIntraOpThreads(availableParallelism()),
});
const port = (process as unknown as { parentPort: ParentPort }).parentPort;

port.on('message', (event) => {
  const request = event.data as KokoroRequest;
  runtime.handle(request, (reply) => port.postMessage(reply));
});
