/** Calculations and queries for a Node host, each on a worker thread of its own. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  type CalculationOptions,
  type CalculationResult,
  ComputeHost,
  type SqlOptions,
  type SqlRequest,
  type SqlResult,
} from './compute-host.js';

export type { CalculationOptions, CalculationResult, SqlOptions, SqlRequest, SqlResult };

/** Beside this file when built, in `dist/` when a test runs the source. */
function workerEntry(): URL {
  const built = new URL('./compute-worker.js', import.meta.url);
  return existsSync(fileURLToPath(built))
    ? built
    : new URL('../dist/compute-worker.js', import.meta.url);
}

const host = new ComputeHost((events) => {
  const worker = new Worker(workerEntry(), {
    execArgv: [],
    // A stdio tool server speaks its protocol on stdout, and SQLite's
    // WebAssembly build logs to the console. Captured streams stay in here.
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.on('message', events.message);
  worker.on('error', events.failed);
  worker.on('exit', (code) =>
    events.failed(new Error(`The calculation stopped early (code ${code})`)),
  );
  return {
    post: (message) => worker.postMessage(message),
    end: () => {
      worker.removeAllListeners();
      // A guest can still throw while the thread is ending.
      worker.on('error', () => {});
      void worker.terminate();
    },
  };
});

export function runCalculation(
  code: string,
  options: CalculationOptions,
): Promise<CalculationResult> {
  return host.calculate(code, options);
}

export function runSqlQuery(request: SqlRequest, options: SqlOptions = {}): Promise<SqlResult> {
  return host.sql(request, options);
}
