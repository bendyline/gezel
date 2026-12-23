/** Calculations and queries for a browser or WebView, each on a Web Worker of its own. */
import { ComputeHost } from './compute-host.js';
import type { ComputeWorkerMessage } from './compute-protocol.js';

export type {
  CalculationLimits,
  CalculationOptions,
  CalculationResult,
  SqlLimits,
  SqlOptions,
  SqlRequest,
  SqlResult,
} from './compute-host.js';

const START_TIMEOUT_MS = 10_000;

export class WebWorkerComputeHost extends ComputeHost {
  /** `createWorker` starts a module worker that runs `./compute-web-worker`. */
  constructor(
    createWorker: () => Worker,
    options: { compileModule?(path: string, source: string): Promise<string> } = {},
  ) {
    super(
      (events) => {
        const worker = createWorker();
        worker.onmessage = (event: MessageEvent<ComputeWorkerMessage>) =>
          events.message(event.data);
        worker.onerror = (event) => {
          event.preventDefault();
          events.failed(new Error(event.message || 'The calculation stopped early'));
        };
        worker.onmessageerror = () =>
          events.failed(new Error('The calculation sent an unreadable reply'));
        return {
          post: (message) => worker.postMessage(message),
          end: () => {
            worker.onmessage = null;
            worker.onerror = null;
            worker.onmessageerror = null;
            worker.terminate();
          },
        };
      },
      { ...options, startTimeoutMs: START_TIMEOUT_MS },
    );
  }
}
